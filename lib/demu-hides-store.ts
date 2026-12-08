import type { Pool } from 'pg';
import { communityPool } from './community/store';
import { demuTagGroup, type DemuAdminOrphan, type DemuHideKind, type DemuHides } from './demu-admin';
import { DEMU_PLATFORM_GENERATORS, DEMU_TOOL_GENERATORS, generatorMatches } from './demu-generators';

// SERVER-ONLY. Chad's red X's on /admin (lib/demu-admin.ts): the tags and albums
// he hides from /demu, in the community database (COMMUNITY_DB_URL), so a click
// saves with no PR and no deploy. Beta and production share that database, so
// an X saved on beta hides the album on every deploy that reads it.
//
// The table is made by the first X (`ensureDemuHidesSchema`, the LIVE_FEEDS_SCHEMA
// pattern of lib/live-feeds.ts): a signed admin write, never the public read. Until
// then a read finds no table (Postgres 42P01), which is a true "no X yet".
// `scripts/community-schema.sql` carries the same text for a manual run, and
// `check:demuadmin` holds the two equal.

export const DEMU_HIDES_SCHEMA = `
create table if not exists demu_hides (
  kind text not null check (kind in ('tag', 'album')),
  key text not null check (char_length(key) between 1 and 200),
  label text not null default '',
  hidden_by text not null,
  hidden_at timestamptz not null default now(),
  primary key (kind, key)
);
`;

/** Any fixed number, other than lib/live-feeds.ts's: two first X's make the table once. */
const SCHEMA_LOCK = 762_916_934;

async function ensureDemuHidesSchema(pool: Pool): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('begin');
    await client.query('select pg_advisory_xact_lock($1)', [SCHEMA_LOCK]);
    await client.query(DEMU_HIDES_SCHEMA);
    await client.query('commit');
  } catch (e) {
    await client.query('rollback').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

/** Postgres "relation does not exist": no X was ever saved. */
const MISSING_TABLE = '42P01';

function pgCode(e: unknown): string | undefined {
  return typeof e === 'object' && e !== null && 'code' in e ? String((e as { code: unknown }).code) : undefined;
}

/** One saved X, as /admin shows it. */
export interface DemuHideRow extends DemuAdminOrphan {
  hiddenAt: string;
}

const DEMU_LINES = [...DEMU_TOOL_GENERATORS, ...DEMU_PLATFORM_GENERATORS];

/**
 * The tag group of one generator text, with Chad's code lists: the ONE grouping
 * that both `/api/demu` (which X's apply) and `/api/demu/admin` (what the list
 * shows and saves) use.
 */
export const demuTagGroupOf = (generator: string) => demuTagGroup(generator, DEMU_LINES, generatorMatches);

const NONE: DemuHides = { tags: new Set(), albums: new Set() };

/** The saved rows as the two key sets. */
export function demuHidesOf(rows: readonly { kind: DemuHideKind; key: string }[]): DemuHides {
  const tags = new Set<string>();
  const albums = new Set<string>();
  for (const r of rows) (r.kind === 'tag' ? tags : albums).add(r.key);
  return { tags, albums };
}

/**
 * Every saved X, read now (the admin list). THROWS on a failure other than "no
 * table": /admin must say it could not read, never draw an X it did not read.
 * With no database configured: none.
 */
export async function readDemuHideRows(): Promise<DemuHideRow[]> {
  const pool = communityPool();
  if (!pool) return [];
  try {
    const r = await pool.query<{ kind: DemuHideKind; key: string; label: string; hidden_at: Date }>(
      'select kind, key, label, hidden_at from demu_hides order by hidden_at',
    );
    return r.rows.map((x) => ({ kind: x.kind, key: x.key, label: x.label, hiddenAt: x.hidden_at.toISOString() }));
  } catch (e) {
    if (pgCode(e) === MISSING_TABLE) return [];
    throw e;
  }
}

/**
 * Saves one X (`hidden`) or takes it off. Makes the table on the first X. Never
 * retried after the query was sent: the caller reads the list again for the
 * truth. Throws when no database is configured.
 */
export async function setDemuHide(
  kind: DemuHideKind,
  key: string,
  hidden: boolean,
  label: string,
  by: string,
): Promise<void> {
  const pool = communityPool();
  if (!pool) throw new Error('community store is not configured');
  if (!hidden) {
    try {
      await pool.query('delete from demu_hides where kind = $1 and key = $2', [kind, key]);
    } catch (e) {
      if (pgCode(e) !== MISSING_TABLE) throw e;
    }
    forgetPageHides();
    return;
  }
  const upsert = () => pool.query(
    `insert into demu_hides (kind, key, label, hidden_by) values ($1, $2, $3, $4)
     on conflict (kind, key) do update
       set label = excluded.label, hidden_by = excluded.hidden_by, hidden_at = now()`,
    [kind, key, label, by],
  );
  try {
    await upsert();
  } catch (e) {
    if (pgCode(e) !== MISSING_TABLE) throw e;
    await ensureDemuHidesSchema(pool);
    await upsert();
  }
  forgetPageHides();
}

// ─── The read behind the public /api/demu ────────────────────────────────────

/** How long one /api/demu request WAITS for the X's; the read goes on and fills the copy. */
const READ_WAIT_MS = 2_000;
/** How long an instance reuses the X's it read. */
const READ_CACHE_MS = 60_000;
/** After a failed read, how long an instance answers from what it has without asking. */
const FAIL_BACKOFF_MS = 30_000;

let pageCopy: { at: number; hides: DemuHides } | null = null;
let pageInFlight: Promise<DemuHides> | null = null;
let lastFailAt = 0;

/** An X saved or removed on THIS instance shows at once here; other instances wait for their copy to age. */
function forgetPageHides(): void {
  pageCopy = null;
}

function waitAtMost<T>(p: Promise<T>, ms: number): Promise<T | 'timeout'> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => resolve('timeout'), ms);
    p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}

/**
 * The X's for `/api/demu`. `known: false` means NOT READ — a failure, or a read
 * slower than the wait, with no earlier copy on this instance — and the route
 * then answers `no-store`, so no CDN keeps a list that may show what Chad hid.
 * A failure never turns into "could not load": the list goes out without X's.
 *
 * - No database configured: known, none (nothing can be saved there).
 * - No table yet: known, none (no X was ever saved).
 * - A failure after an earlier read: that earlier copy, `known: true`.
 */
export async function readDemuHidesForPage(now = Date.now()): Promise<{ hides: DemuHides; known: boolean }> {
  const pool = communityPool();
  if (!pool) return { hides: NONE, known: true };
  if (pageCopy && now - pageCopy.at < READ_CACHE_MS) return { hides: pageCopy.hides, known: true };
  if (now - lastFailAt < FAIL_BACKOFF_MS) return pageCopy ? { hides: pageCopy.hides, known: true } : { hides: NONE, known: false };
  if (!pageInFlight) {
    pageInFlight = (async () => {
      try {
        const r = await pool.query<{ kind: DemuHideKind; key: string }>('select kind, key from demu_hides');
        return demuHidesOf(r.rows);
      } catch (e) {
        if (pgCode(e) === MISSING_TABLE) return NONE;
        throw e;
      }
    })()
      .then((hides) => {
        pageCopy = { at: Date.now(), hides };
        return hides;
      })
      .catch((e) => {
        lastFailAt = Date.now();
        console.warn('[demu-hides] read failed:', e instanceof Error ? e.message : e);
        throw e;
      })
      .finally(() => { pageInFlight = null; });
  }
  try {
    const got = await waitAtMost(pageInFlight, READ_WAIT_MS);
    if (got !== 'timeout') return { hides: got, known: true };
  } catch {
    // logged above
  }
  return pageCopy ? { hides: pageCopy.hides, known: true } : { hides: NONE, known: false };
}
