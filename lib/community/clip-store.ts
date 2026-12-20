import { communityPool, readQuery } from './store';
import { clipIdFrom, type ClipDraft, type ClipPatch, type ClipSnapshot, type StoredClip } from './clip-rules';

// SERVER-ONLY. Listener clips in the community database (table `community_clips`,
// scripts/community-schema.sql). Same pool and the same read retry as the playlists
// (lib/community/store.ts): a read tries twice, a write once.
//
// A delete never removes the row: `/clip/<id>` is a permanent public address, so a deleted
// clip answers 410 and its id is never handed out again.

interface Row {
  id: string;
  owner_pubkey: string;
  owner_name: string;
  feed_guid: string;
  item_guid: string;
  feed_id: string | null;
  item_id: string | null;
  enclosure_url: string;
  duration_sec: string | null;
  start_sec: string;
  end_sec: string;
  title: string;
  visibility: string;
  snapshot: unknown;
  hide_name: boolean | null;
  created_at: Date;
  updated_at: Date;
}

const COLS =
  'id, owner_pubkey, owner_name, feed_guid, item_guid, feed_id, item_id, enclosure_url, duration_sec, '
  + 'start_sec, end_sec, title, visibility, snapshot, hide_name, created_at, updated_at';

function db() {
  const p = communityPool();
  if (!p) throw new Error('community store is not configured');
  return p;
}

const num = (v: string | null): number | null => (v === null ? null : Number(v));

function toClip(r: Row): StoredClip {
  const c: StoredClip = {
    id: r.id,
    ownerPubkey: r.owner_pubkey,
    ownerName: r.owner_name,
    feedGuid: r.feed_guid,
    itemGuid: r.item_guid,
    enclosureUrl: r.enclosure_url,
    durationSec: num(r.duration_sec),
    startSec: Number(r.start_sec),
    endSec: Number(r.end_sec),
    title: r.title,
    visibility: r.visibility === 'link' ? 'link' : 'public',
    snapshot: (r.snapshot && typeof r.snapshot === 'object' ? r.snapshot : { episodeTitle: '', showTitle: '' }) as ClipSnapshot,
    hideName: r.hide_name === true,
    createdAt: r.created_at.toISOString(),
    updatedAt: r.updated_at.toISOString(),
  };
  const feedId = num(r.feed_id);
  if (feedId) c.feedId = feedId;
  const itemId = num(r.item_id);
  if (itemId) c.itemId = itemId;
  return c;
}

function newClipId(): string {
  for (;;) {
    const id = clipIdFrom(crypto.getRandomValues(new Uint8Array(32)));
    if (id) return id;
  }
}

const UNIQUE_VIOLATION = '23505';

/** `'banned'` when the owner is banned at the moment of the write (the test is inside the INSERT). */
export async function createClip(owner: string, d: ClipDraft): Promise<StoredClip | 'banned'> {
  for (let attempt = 0; ; attempt++) {
    try {
      const { rows } = await db().query<Row>(
        `insert into community_clips
           (id, owner_pubkey, owner_name, feed_guid, item_guid, feed_id, item_id, enclosure_url,
            duration_sec, start_sec, end_sec, title, visibility, snapshot, hide_name)
         select $1, $2::text, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14::jsonb, $15
          where not exists (select 1 from community_bans where pubkey = $2::text)
         returning ${COLS}`,
        [
          newClipId(), owner, d.ownerName, d.feedGuid, d.itemGuid, d.feedId ?? null, d.itemId ?? null,
          d.enclosureUrl, d.durationSec, d.startSec, d.endSec, d.title, d.visibility, JSON.stringify(d.snapshot),
          d.hideName === true,
        ],
      );
      return rows[0] ? toClip(rows[0]) : 'banned';
    } catch (e) {
      // A random 10-character id colliding is ~1 in 3.6e15; one retry is plenty.
      if (attempt === 0 && (e as { code?: string })?.code === UNIQUE_VIOLATION) continue;
      throw e;
    }
  }
}

/**
 * One clip by id. `hideBanned` (the public reads: `/clip/<id>` and `GET /api/clips/<id>`)
 * answers null for a banned owner's clip, so a ban takes down the links already shared, not
 * only the lists. The owner's and the admin's writes read without it, so an admin can still
 * delete a banned owner's clip.
 */
export async function getClip(id: string, o: { hideBanned?: boolean } = {}): Promise<StoredClip | 'gone' | null> {
  const { rows } = await readQuery<Row & { deleted_at: Date | null; banned: boolean }>(
    `select ${COLS}, deleted_at,
            exists (select 1 from community_bans b where b.pubkey = owner_pubkey) as banned
       from community_clips where id = $1`,
    [id],
  );
  const r = rows[0];
  if (!r || (o.hideBanned && r.banned)) return null;
  return r.deleted_at ? 'gone' : toClip(r);
}

/**
 * The owner's SAVE. Null when the clip is gone or unknown, or the owner is banned: the ban
 * test is inside the UPDATE, so a ban that lands after the route's own isBanned read still
 * stops this write (as `updatePlaylist`).
 */
export async function updateClip(id: string, p: ClipPatch): Promise<StoredClip | null> {
  const { rows } = await db().query<Row>(
    `update community_clips
        set start_sec = $2, end_sec = $3, title = $4, visibility = $5, owner_name = $6,
            hide_name = coalesce($7, hide_name),
            updated_at = greatest(date_trunc('milliseconds', now()), updated_at + interval '1 millisecond')
      where id = $1 and deleted_at is null
        and not exists (select 1 from community_bans b where b.pubkey = community_clips.owner_pubkey)
      returning ${COLS}`,
    [id, p.startSec, p.endSec, p.title, p.visibility, p.ownerName, p.hideName ?? null],
  );
  return rows[0] ? toClip(rows[0]) : null;
}

/**
 * The owner's "hide my name" switch alone (My clips): changes nothing else, so a row saved
 * before a rule (an empty title, a 'link' row) can still be switched without a full SAVE that
 * `validateClipPatch` would refuse. Null as `updateClip`, the ban test inside the UPDATE too.
 */
export async function setClipHideName(id: string, hide: boolean): Promise<StoredClip | null> {
  const { rows } = await db().query<Row>(
    `update community_clips
        set hide_name = $2,
            updated_at = greatest(date_trunc('milliseconds', now()), updated_at + interval '1 millisecond')
      where id = $1 and deleted_at is null
        and not exists (select 1 from community_bans b where b.pubkey = community_clips.owner_pubkey)
      returning ${COLS}`,
    [id, hide],
  );
  return rows[0] ? toClip(rows[0]) : null;
}

/** `by` is `'owner'` or the admin's pubkey. False when there was nothing live to delete. */
export async function deleteClip(id: string, by: 'owner' | string): Promise<boolean> {
  const { rowCount } = await db().query(
    `update community_clips set deleted_at = now(), deleted_by = $2 where id = $1 and deleted_at is null`,
    [id, by],
  );
  return (rowCount ?? 0) > 0;
}

export const MAX_CLIP_LIST = 100;

/**
 * Live clips, newest first. By item or feed: PUBLIC only. By owner: every visibility (the
 * route serves that list only to a request the owner signed).
 */
export async function listClips(q: { itemGuid?: string; feedGuid?: string; owner?: string; recent?: boolean; before?: string; limit?: number }): Promise<StoredClip[]> {
  const limit = Math.max(1, Math.min(MAX_CLIP_LIST, q.limit ?? 50));
  let where: string;
  let value: string;
  if (q.owner) { where = 'owner_pubkey = $1'; value = q.owner; }
  else if (q.itemGuid) { where = `item_guid = $1 and visibility = 'public'`; value = q.itemGuid; }
  else if (q.feedGuid) { where = `feed_guid = $1 and visibility = 'public'`; value = q.feedGuid; }
  // Every PUBLIC clip, newest first: `/clips` and the Podcasts tab (Chad, 2026-12-12). A
  // 'link' row from before 2026-12-12 is never listed here. `before` is the id of the last clip
  // the reader holds: the page after it. By the ROW (a deleted one stays, so its place does
  // too) and not by a time alone, which would skip a clip saved in the same millisecond.
  else if (q.recent) {
    where = `visibility = 'public' and ($1 = '' or (created_at, id) < (select b.created_at, b.id from community_clips b where b.id = $1))`;
    value = q.before ?? '';
  }
  else return [];
  const { rows } = await readQuery<Row>(
    `select ${COLS} from community_clips
      where ${where} and deleted_at is null
        and owner_pubkey not in (select pubkey from community_bans)
      order by created_at desc, id desc limit $2`,
    [value, limit],
  );
  return rows.map(toClip);
}

/** The most clips the public feed lists: the newest. The feed has a byte limit too
 *  (`CLIPS_FEED_MAX_BYTES`, lib/community/feed-doc.ts). */
export const CLIP_FEED_MAX = 2000;

/** Every public clip, newest first, for `/feeds/clips.xml`: `listClips` stops at 100, and a
 *  feed built on it would lose the older clips with no sign. The caller runs `publicClip`. */
export async function listClipFeedRows(limit = CLIP_FEED_MAX): Promise<StoredClip[]> {
  const { rows } = await readQuery<Row>(
    `select ${COLS} from community_clips
      where visibility = 'public' and deleted_at is null
        and owner_pubkey not in (select pubkey from community_bans)
      order by created_at desc, id desc limit $1`,
    [limit],
  );
  return rows.map(toClip);
}

/**
 * `/admin` › Clips: every LIVE clip, newest first, old 'link' rows and a banned owner's
 * too (an admin must reach a clip to delete it). Only `GET /api/clips/admin` calls this,
 * for a request an admin signed.
 */
export async function adminListClips(limit = 200): Promise<(StoredClip & { ownerBanned: boolean })[]> {
  const { rows } = await readQuery<Row & { banned: boolean }>(
    `select ${COLS},
            exists (select 1 from community_bans b where b.pubkey = owner_pubkey) as banned
       from community_clips
      where deleted_at is null
      order by created_at desc limit $1`,
    [Math.max(1, Math.min(500, limit))],
  );
  return rows.map((r) => ({ ...toClip(r), ownerBanned: r.banned }));
}

/** An admin's BAN AND DELETE ALL: soft-deletes every live clip of `owner`. Returns how many. */
export async function deleteClipsByOwner(owner: string, by: string): Promise<number> {
  const { rowCount } = await db().query(
    `update community_clips set deleted_at = now(), deleted_by = $2 where owner_pubkey = $1 and deleted_at is null`,
    [owner, by],
  );
  return rowCount ?? 0;
}
