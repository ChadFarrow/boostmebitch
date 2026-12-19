import type { Pool } from 'pg';
import { communityPool } from './store';
import { ALLOWED_SITES_MAX, COLLECT_DECISIONS_SCHEMA, COLLECT_SITES_SCHEMA, type AllowedSite, type CollectDecision, type CollectSource } from './collect-rules';

// SERVER-ONLY. The admin words on found playlists (lib/community/collect.ts): a yes
// shows a find, a no hides it, and the ALLOWED SITES, whose finds need no yes. In the community database
// (COMMUNITY_DB_URL), so a word saves with no deploy; beta and production share it.
//
// The table is made by the first word (`ensureSchema`, the DEMU_HIDES_SCHEMA pattern of
// lib/demu-hides-store.ts): a signed admin write, never a public read. Until then a read
// finds no table (Postgres 42P01), which is a true "no word yet".

/** Any fixed number other than the other schema locks: two first words make the table once. */
const SCHEMA_LOCK = 762_916_946;

/** Postgres "relation does not exist": no word was ever saved. */
const MISSING_TABLE = '42P01';

function pgCode(e: unknown): string | undefined {
  return typeof e === 'object' && e !== null && 'code' in e ? String((e as { code: unknown }).code) : undefined;
}

async function ensureSchema(pool: Pool, schema: string): Promise<void> {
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

/** One saved word. */
export interface CollectDecisionRow {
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
 */
export async function readCollectDecisions(): Promise<CollectDecisionRow[]> {
  const pool = communityPool();
  if (!pool) return [];
  try {
    const r = await pool.query<{ feed_url: string; decision: CollectDecision; source: CollectSource; title: string; feed_guid: string | null; found_at: Date | null; decided_at: Date }>(
      'select feed_url, decision, source, title, feed_guid, found_at, decided_at from playlist_collect_decisions order by decided_at',
    );
    return r.rows.map((x) => ({
      feedUrl: x.feed_url,
      decision: x.decision,
      source: x.source,
      title: x.title,
      feedGuid: x.feed_guid,
      foundAt: x.found_at ? x.found_at.toISOString() : null,
      decidedAt: x.decided_at.toISOString(),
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
 */
export async function setCollectDecision(
  find: { feedUrl: string; source: CollectSource; title: string | null; foundAt: string | null; feedGuid?: string | null },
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
  const upsert = () => pool.query(
    `insert into playlist_collect_decisions (feed_url, decision, source, title, found_at, decided_by, feed_guid)
     values ($1, $2, $3, $4, $5, $6, $7)
     on conflict (feed_url) do update
       set decision = excluded.decision, source = excluded.source, title = excluded.title,
           feed_guid = case when excluded.decision = 'no'
             then coalesce(excluded.feed_guid, playlist_collect_decisions.feed_guid) else excluded.feed_guid end,
           found_at = coalesce(playlist_collect_decisions.found_at, excluded.found_at),
           decided_by = excluded.decided_by, decided_at = now()`,
    [find.feedUrl, decision, find.source, (find.title ?? '').slice(0, 200), find.foundAt, by, guidColumn(find.feedGuid)],
  );
  try {
    await upsert();
  } catch (e) {
    if (pgCode(e) !== MISSING_TABLE) throw e;
    await ensureSchema(pool, COLLECT_DECISIONS_SCHEMA);
    await upsert();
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
    await ensureSchema(pool, COLLECT_SITES_SCHEMA);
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
