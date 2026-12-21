import type { Pool } from 'pg';
import { communityPool } from './store';
import { ALLOWED_SITES_MAX, COLLECT_DECISIONS_SCHEMA, COLLECT_SITES_SCHEMA, type AllowedSite, type CollectDecision, type CollectSource, type PointerTie } from './collect-rules';

// SERVER-ONLY. The admin words on found playlists (lib/community/collect.ts): a yes
// shows a find, a no hides it, and the ALLOWED SITES, whose finds need no yes. In the community database
// (COMMUNITY_DB_URL), so a word saves with no deploy; beta and production share it.
//
// The table is made by the first word (`ensureCollectSchema`, the DEMU_HIDES_SCHEMA pattern of
// lib/demu-hides-store.ts): a signed admin write, never a public read. Until then a read
// finds no table (Postgres 42P01), which is a true "no word yet".

/** Any fixed number other than the other schema locks: two first words make the table once. */
const SCHEMA_LOCK = 762_916_946;

/** Postgres "relation does not exist": no word was ever saved. */
const MISSING_TABLE = '42P01';
/** True when a read failed only because its table was never made. */
export const isMissingTable = (e: unknown): boolean => pgCode(e) === MISSING_TABLE;
/** Postgres "column does not exist": the table is from before a column. The next admin word adds it. */
const MISSING_COLUMN = '42703';

function pgCode(e: unknown): string | undefined {
  return typeof e === 'object' && e !== null && 'code' in e ? String((e as { code: unknown }).code) : undefined;
}

export async function ensureCollectSchema(pool: Pool, schema: string): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('begin');
    await client.query('select pg_advisory_xact_lock($1)', [SCHEMA_LOCK]);
    await client.query(schema);
    await client.query('commit');
  } catch (e) {
    await client.query('rollback').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

/** A GUID as the column takes it: lower case, 1 to 200 characters, else none. */
function guidColumn(guid: string | null | undefined): string | null {
  return typeof guid === 'string' && guid.length >= 1 && guid.length <= 200 ? guid.toLowerCase() : null;
}

/** A bigint column, which `pg` gives as text. */
const seconds = (v: string | null | undefined): number | null => (v == null ? null : Number(v));

/** One saved word. Its `PointerTie` is null on a word with no pointer. */
export interface CollectDecisionRow extends PointerTie {
  feedUrl: string;
  decision: CollectDecision;
  source: CollectSource;
  title: string;
  /**
   * The GUID the feed had when the admin gave the word (lower case), or null. A yes
   * counts only while the feed still says it (`effectiveDecision`).
   */
  feedGuid: string | null;
  /** When the source found the feed, as the word saved it (ISO), or null. */
  foundAt: string | null;
  decidedAt: string;
}

/**
 * Every saved word. THROWS on a failure other than "no table": a caller must not show a
 * find it could not check for a yes or a no. With no database configured: none.
 * `select *`: a table from before the pointer columns answers without them, and a named
 * column that is missing would hide every playlist until the next admin word.
 */
export async function readCollectDecisions(): Promise<CollectDecisionRow[]> {
  const pool = communityPool();
  if (!pool) return [];
  try {
    const r = await pool.query<{ feed_url: string; decision: CollectDecision; source: CollectSource; title: string; feed_guid: string | null; found_at: Date | null; decided_at: Date; pointer_address?: string | null; pointer_at?: string | null; pointer_deleted_at?: string | null }>(
      'select * from playlist_collect_decisions order by decided_at',
    );
    return r.rows.map((x) => ({
      feedUrl: x.feed_url,
      decision: x.decision,
      source: x.source,
      title: x.title,
      feedGuid: x.feed_guid,
      foundAt: x.found_at ? x.found_at.toISOString() : null,
      decidedAt: x.decided_at.toISOString(),
      pointerAddress: x.pointer_address ?? null,
      pointerAt: seconds(x.pointer_at),
      pointerDeletedAt: seconds(x.pointer_deleted_at),
    }));
  } catch (e) {
    if (pgCode(e) === MISSING_TABLE) return [];
    throw e;
  }
}

/**
 * Saves one word, or takes it off (`decision` null). Makes the table on the first word.
 * Throws when no database is configured. `find` comes from the server's own scan, never
 * from the request: its `feedGuid` is what a yes is bound to. A no with none (the feed did
 * not answer, or no source names it now) keeps the GUID of the word before it, because a no
 * holds for that GUID under another URL too (`hiddenElsewhere`); a yes never keeps one.
 * `pointer` ties a yes to the maker's pointer. The find of a podping or a list has none, so
 * its yes keeps the address of the yes before it. A new yes outlives the delete that ended
 * the old one: it counts deletes from just after that one. A no forgets the pointer.
 */
export async function setCollectDecision(
  find: { feedUrl: string; source: CollectSource; title: string | null; foundAt: string | null; feedGuid?: string | null; pointer?: { address: string; at: number } | null },
  decision: CollectDecision | null,
  by: string,
): Promise<void> {
  const pool = communityPool();
  if (!pool) throw new Error('community store is not configured');
  if (decision === null) {
    try {
      await pool.query('delete from playlist_collect_decisions where feed_url = $1', [find.feedUrl]);
    } catch (e) {
      if (pgCode(e) !== MISSING_TABLE) throw e;
    }
    return;
  }
  const tie = decision === 'yes' ? find.pointer ?? null : null;
  const upsert = () => pool.query(
    `insert into playlist_collect_decisions (feed_url, decision, source, title, found_at, decided_by, feed_guid, pointer_address, pointer_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     on conflict (feed_url) do update
       set decision = excluded.decision, source = excluded.source, title = excluded.title,
           feed_guid = case when excluded.decision = 'no'
             then coalesce(excluded.feed_guid, playlist_collect_decisions.feed_guid) else excluded.feed_guid end,
           found_at = coalesce(playlist_collect_decisions.found_at, excluded.found_at),
           decided_by = excluded.decided_by, decided_at = now(),
           pointer_address = case when excluded.decision = 'yes'
             then coalesce(excluded.pointer_address, playlist_collect_decisions.pointer_address) end,
           pointer_at = case when excluded.decision = 'yes'
             then coalesce(excluded.pointer_at, playlist_collect_decisions.pointer_deleted_at + 1, playlist_collect_decisions.pointer_at) end,
           pointer_deleted_at = null`,
    [find.feedUrl, decision, find.source, (find.title ?? '').slice(0, 200), find.foundAt, by, guidColumn(find.feedGuid), tie?.address ?? null, tie?.at ?? null],
  );
  try {
    await upsert();
  } catch (e) {
    const code = pgCode(e);
    if (code !== MISSING_TABLE && code !== MISSING_COLUMN) throw e;
    await ensureCollectSchema(pool, COLLECT_DECISIONS_SCHEMA);
    await upsert();
  }
}

/**
 * Saves that the maker deleted the pointer of a yes. Not an admin's press: a run saw the
 * signed delete. Only on the yes that the run read (the same pointer and version), so a run
 * that started before a new yes never ends that one. Makes no table and no column.
 */
export async function saveMakerDelete(word: { feedUrl: string } & PointerTie): Promise<void> {
  const pool = communityPool();
  if (!pool) return;
  await pool.query(
    `update playlist_collect_decisions set pointer_deleted_at = $4
     where feed_url = $1 and decision = 'yes' and pointer_address = $2 and pointer_at = $3 and (pointer_deleted_at is null or pointer_deleted_at < $4)`,
    [word.feedUrl, word.pointerAddress, word.pointerAt, word.pointerDeletedAt],
  );
}

/**
 * Ties a yes that has no pointer (a podping or an app's list found the feed first) to the
 * maker's pointer, once a run trusts one for the same feed and GUID. The same limits as
 * `saveMakerDelete`; on a table from before the columns it waits for the next admin word.
 */
export async function tiePointer(feedUrl: string, feedGuid: string, pointer: { address: string; at: number }): Promise<void> {
  const pool = communityPool();
  if (!pool) return;
  try {
    await pool.query(
      `update playlist_collect_decisions set pointer_address = $3, pointer_at = $4
       where feed_url = $1 and decision = 'yes' and feed_guid = $2 and pointer_address is null`,
      [feedUrl, feedGuid, pointer.address, pointer.at],
    );
  } catch (e) {
    if (pgCode(e) !== MISSING_COLUMN && pgCode(e) !== MISSING_TABLE) throw e;
  }
}

/**
 * Every allowed site. THROWS on a failure other than "no table", as the words do. With no
 * database configured: none.
 */
export async function readAllowedSites(): Promise<AllowedSite[]> {
  const pool = communityPool();
  if (!pool) return [];
  try {
    const r = await pool.query<{ host: string; path: string }>('select host, path from playlist_collect_sites order by host, path');
    return r.rows.map(({ host, path }) => ({ host, path }));
  } catch (e) {
    if (pgCode(e) === MISSING_TABLE) return [];
    throw e;
  }
}

/** Adds one allowed site (`site` from `parseAllowedSite`). Makes the table on the first. False: the list is full. */
export async function addAllowedSite(site: AllowedSite, by: string): Promise<boolean> {
  const pool = communityPool();
  if (!pool) throw new Error('community store is not configured');
  const list = await readAllowedSites();
  if (list.some((s) => s.host === site.host && s.path === site.path)) return true;
  if (list.length >= ALLOWED_SITES_MAX) return false;
  const insert = () => pool.query(
    'insert into playlist_collect_sites (host, path, added_by) values ($1, $2, $3) on conflict do nothing',
    [site.host, site.path, by],
  );
  try {
    await insert();
  } catch (e) {
    if (pgCode(e) !== MISSING_TABLE) throw e;
    await ensureCollectSchema(pool, COLLECT_SITES_SCHEMA);
    await insert();
  }
  return true;
}

/** Takes one allowed site off. Its playlists wait for a yes again. */
export async function removeAllowedSite(site: AllowedSite): Promise<void> {
  const pool = communityPool();
  if (!pool) throw new Error('community store is not configured');
  try {
    await pool.query('delete from playlist_collect_sites where host = $1 and path = $2', [site.host, site.path]);
  } catch (e) {
    if (pgCode(e) !== MISSING_TABLE) throw e;
  }
}
