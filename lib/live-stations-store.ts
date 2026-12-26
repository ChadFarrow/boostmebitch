import type { Pool } from 'pg';
import { communityPool } from './community/store';
import { stationsFromRows, type OwnStation, type SavedStations, type StationDecision, type StationRow } from './live-stations';
import { vercelRuntime, type VercelRuntime } from './vercel-runtime';

// SERVER-ONLY. What Chad saved on /admin's Stations section: his own entries of the 24/7 tab,
// and the feed stations he hid or shows again (lib/live-stations.ts has the rules). In the
// community database, so a save needs no PR and no deploy, and www, alpha, beta and Boost Me
// Buddy read the same rows.
//
// The table is made by the first save, a signed admin write, never by the public read. Until
// then a read finds no table (Postgres 42P01), a true "nothing saved". The same text is in
// scripts/community-schema.sql (`check:livestations`).
//
// THE PAGE DOES NOT WAKE THE DATABASE: `/live` polls, and each wake costs compute
// (lib/live-feeds.ts). A save writes the rows into the Runtime Cache, and the page reads that.

export const LIVE_STATIONS_SCHEMA = `
create table if not exists live_stations (
  kind text not null check (kind in ('own', 'feed')),
  id text not null check (char_length(id) between 1 and 600),
  body jsonb not null,
  saved_by text not null,
  saved_at timestamptz not null default now(),
  added_at timestamptz not null default now(),
  primary key (kind, id)
);
`;

/** Any fixed number that no other table's lock uses: two first saves make the table once. */
const SCHEMA_LOCK = 762_916_938;

/** Postgres "relation does not exist": nothing was ever saved. */
const isMissingTable = (e: unknown) => typeof e === 'object' && e !== null && (e as { code?: unknown }).code === '42P01';

async function ensureSchema(pool: Pool): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('begin');
    await client.query('select pg_advisory_xact_lock($1)', [SCHEMA_LOCK]);
    await client.query(LIVE_STATIONS_SCHEMA);
    await client.query('commit');
  } catch (e) {
    await client.query('rollback').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

async function queryRows(pool: Pool): Promise<StationRow[]> {
  try {
    // His own entries stand in the order he added them; a change keeps the place.
    return (await pool.query<StationRow>('select kind, id, body from live_stations order by added_at, id')).rows;
  } catch (e) {
    if (isMissingTable(e)) return [];
    throw e;
  }
}

function needPool(): Pool {
  const pool = communityPool();
  if (!pool) throw new Error('community store is not configured');
  return pool;
}

/** The rows as they are now, for /admin. THROWS when they cannot be read: the page must say so. */
export async function readStationsNow(): Promise<SavedStations> {
  const pool = communityPool();
  return stationsFromRows(pool ? await queryRows(pool) : []);
}

/** `null` takes the row away. Never sent twice: the caller reads the rows again for the truth. */
async function saveRow(kind: 'own' | 'feed', id: string, body: object | null, by: string): Promise<void> {
  const pool = needPool();
  const send = () => body
    ? pool.query(
        `insert into live_stations (kind, id, body, saved_by) values ($1, $2, $3, $4)
         on conflict (kind, id) do update set body = excluded.body, saved_by = excluded.saved_by, saved_at = now()`,
        [kind, id, JSON.stringify(body), by],
      )
    : pool.query('delete from live_stations where kind = $1 and id = $2', [kind, id]);
  try {
    await send();
  } catch (e) {
    if (!isMissingTable(e)) throw e;
    await ensureSchema(pool);
    await send();
  }
}

export const saveOwnStation = ({ id, ...body }: OwnStation, by: string) => saveRow('own', id, body, by);
/** A start entry lives in the code, so its row says that it is out; any other row goes away. */
export const removeOwnStation = (id: string, isStart: boolean, by: string) => saveRow('own', id, isStart ? { removed: true } : null, by);
export const saveStationDecision = (key: string, d: StationDecision, by: string) => saveRow('feed', key, d, by);

// ─── The read behind the public /api/live-shows ──────────────────────────────

// One key for every site of the project, as the known-live list has. The time covers a save on
// the other project (Boost Me Buddy keeps its own copy) and a copy that was never written.
const SHARED_KEY = 'live-stations:v1';
const SHARED_TTL_S = 135 * 60;
/** How long one request WAITS; the read goes on and fills the copy. */
const WAIT_MS = 2_000;
const INSTANCE_MS = 60_000;
/** After a failed read, how long an instance does not ask again. */
const BACKOFF_MS = 30_000;

let copy: { at: number; saved: SavedStations } | null = null;
let inFlight: Promise<SavedStations> | null = null;
let lastFailAt = 0;

const isRow = (r: unknown): r is StationRow =>
  typeof r === 'object' && r !== null && typeof (r as StationRow).id === 'string' && typeof (r as StationRow).kind === 'string';

async function readShared(pool: Pool, rt: VercelRuntime): Promise<StationRow[]> {
  const held = async () => {
    const shared = await rt.read(SHARED_KEY);
    return Array.isArray(shared) && shared.every(isRow) ? shared : null;
  };
  const shared = await held();
  if (shared) return shared;
  const rows = await queryRows(pool);
  // A save may have written the copy during that query, and its rows are newer.
  const saved = await held();
  if (saved) return saved;
  await rt.write(SHARED_KEY, rows, SHARED_TTL_S);
  return rows;
}

/** After a save: the rows as they are now, for the answer, for this instance and for the shared copy. */
export async function publishStations(): Promise<SavedStations> {
  const rows = await queryRows(needPool());
  await vercelRuntime(true).write(SHARED_KEY, rows, SHARED_TTL_S);
  const saved = stationsFromRows(rows);
  copy = { at: Date.now(), saved };
  return saved;
}

/**
 * His list for the page. Never throws and never waits longer than `WAIT_MS`: with no answer it
 * is this instance's last copy, else the start entries, so a database that is down costs the
 * tab his later changes and nothing more.
 */
export async function readStationsForPage(now = Date.now()): Promise<SavedStations> {
  const pool = communityPool();
  const fallback = () => copy?.saved ?? stationsFromRows([]);
  if (!pool || (copy && now - copy.at < INSTANCE_MS) || (!inFlight && now - lastFailAt < BACKOFF_MS)) return fallback();
  if (!inFlight) {
    const startedAt = Date.now();
    inFlight = readShared(pool, vercelRuntime(true))
      .then((rows) => {
        const saved = stationsFromRows(rows);
        // A save that finished during this read is newer than what it read.
        if (!copy || copy.at < startedAt) copy = { at: Date.now(), saved };
        return copy.saved;
      })
      .catch((e) => {
        lastFailAt = Date.now();
        console.warn('[live-stations] read failed:', e instanceof Error ? e.message : 'error');
        return fallback();
      })
      .finally(() => { inFlight = null; });
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<SavedStations>((resolve) => { timer = setTimeout(() => resolve(fallback()), WAIT_MS); });
  return Promise.race([inFlight, late]).finally(() => clearTimeout(timer));
}
