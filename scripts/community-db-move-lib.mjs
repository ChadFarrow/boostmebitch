// The move of the community database from Neon to its own database on the Railway
// Postgres (docs/ops.md, "Community playlists database"). Shared by
// scripts/community-db-copy.mjs (make the database, copy, compare) and
// scripts/community-db-switch.mjs (point the four sites at it, copy what came in between).
//
// THE RULES.
// - No connection string, password or row value is ever printed, put in argv or written to a
//   file in clear: only names, counts and checksums. `why()` is the one way an error is shown,
//   because a Postgres `detail` and an "invalid input syntax" message carry row values.
// - The source is read in ONE read-only, repeatable-read transaction. Nothing changes there.
// - Every value travels as Postgres' own text output (`col::text`, UTC), so a timestamp keeps
//   its microseconds and a numeric its scale. A JS Date or Number would round them.
// - The target is written in ONE transaction, compared before the commit, by the new role.
//
// THE MERGE. Between the copy and the last site's deploy, some sites write Neon and some write
// Railway. So each run is a THREE-WAY merge per column against `bmb_move.base` (the Neon rows
// of the last run, kept in the target): a value that changed only on Neon is taken, one that
// changed only on Railway stays, a row deleted on Neon alone is deleted. When both changed one
// column, Railway's value stays and the run says so (CACHE_TABLES excepted: they refill
// themselves). The base row of such a conflict is not moved, so each later run names it again.
import { createHash, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import pg from 'pg';
import { localTarget } from './local-target.mjs';

export const DB = 'bmb_community';
export const ROLE = 'bmb_community';
/** Of the server's 500 (5 in use on 2026-12-23). The app's pool is 3 per serverless instance. */
export const CONNECTION_LIMIT = 100;
export const KEY_NEW = 'shared/boostmebitch-community-db-url';
export const KEY_OLD = 'shared/boostmebitch-community-neon-url';
/** Neon's own sample table, never ours. */
const SKIP = new Set(['playing_with_neon']);
/** Refilled by the crons and the hourly reads: Railway's row wins with no report. */
const CACHE_TABLES = new Set(['live_feeds', 'live_feeds_runs', 'playlist_feed_copies', 'playlist_collect_lists']);
const RAILWAY_PROJECT = '37c3f56e-78c1-4755-b525-1685966f0eff';
const RAILWAY_SERVICE = 'Postgres';

// Tests replace the outside world with local servers and fakes. Every address is then held to
// loopback (localTarget), so a test can never reach Neon, Railway or the real Keychain.
export const TEST = process.env.BMB_MOVE_TEST === '1';
const SECURITY = TEST ? process.env.BMB_MOVE_SECURITY : '/usr/bin/security';
const RAILWAY = TEST ? process.env.BMB_MOVE_RAILWAY : 'railway';
export const VERCEL = TEST ? process.env.BMB_MOVE_VERCEL : 'vercel';
const ENV_FILE = TEST ? process.env.BMB_MOVE_ENV_FILE : join(homedir(), 'Vibe/boostmebitch/.env.local');
export const STATE_DIR = TEST ? process.env.BMB_MOVE_STATE : join(homedir(), '.local/state/boostmebitch');
/** Which sites the switch script moved, and when. Without it, that script sends every address again. */
export const SWITCH_STATE = join(STATE_DIR ?? '', 'community-db-switch.json');

export class Stop extends Error {}
export const say = (s = '') => process.stdout.write(`${s}\n`);

/** The only text of an error that may show. */
export function why(e) {
  if (e instanceof Stop) return e.message;
  const quota = /quota|exceeded the .*limit/i.test(e?.message ?? '') ? ' - the server says a quota is used up' : '';
  const names = [e?.table, e?.column, e?.constraint].filter(Boolean).join(', ');
  return `${e?.code || e?.name || 'error'}${names ? ` (${names})` : ''}${quota}`;
}

export function main(fn) {
  process.on('uncaughtException', (e) => { say(`STOPPED: ${why(e)}`); process.exit(1); });
  process.on('unhandledRejection', (e) => { say(`STOPPED: ${why(e)}`); process.exit(1); });
  fn().then((code) => process.exit(code ?? 0), (e) => { say(`STOPPED: ${why(e)}`); process.exit(1); });
}

/** Chad's show: no change to a live site from Wednesday 15:00 (16:00 less the run) to Thursday 01:00. */
export function refuseShowTime(from = 15) {
  const now = TEST && process.env.BMB_MOVE_NOW ? new Date(process.env.BMB_MOVE_NOW) : new Date();
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: '2-digit', hourCycle: 'h23' }).formatToParts(now).map((x) => [x.type, x.value]));
  if ((p.weekday === 'Wed' && Number(p.hour) >= from) || (p.weekday === 'Thu' && Number(p.hour) < 1)) {
    throw new Stop(`it is show time (Wednesday ${from}:00 to Thursday 01:00). Nothing changed. Run this on Thursday.`);
  }
}

// --- input -----------------------------------------------------------------------------

let piped = null;
function pipedLine() {
  piped ??= createInterface({ input: process.stdin })[Symbol.asyncIterator]();
  return piped.next().then((r) => (r.done ? '' : r.value));
}

/**
 * `y` or `n`. In a terminal it asks again after anything else: a copied address often ends
 * in a line break, so the Enter typed after the paste arrives here as an empty answer.
 */
export async function ask(question) {
  if (!process.stdin.isTTY) { process.stdout.write(question); const l = await pipedLine(); say(); return l.trim().toLowerCase(); }
  for (let q = question; ; q = 'Type y to start, or n to stop: ') {
    const a = (await rawLine(q, true)).toLowerCase();
    if (a === 'y' || a === 'yes') return 'y';
    if (a === 'n' || a === 'no') return 'n';
  }
}

/** A line that never shows on the screen. */
export async function askHidden(question) {
  if (process.stdin.isTTY) return rawLine(question, false);
  process.stdout.write(question);
  const l = await pipedLine();
  say();
  return l.trim();
}

/** A line from the terminal. With `echo`, a typed key shows; a paste (many at once) never does. */
async function rawLine(question, echo) {
  const { stdin } = process;
  // The echo goes off BEFORE the prompt shows, so a fast paste cannot land in front of it.
  stdin.setRawMode(true);
  process.stdout.write(question);
  stdin.resume();
  stdin.setEncoding('utf8');
  try {
    return await new Promise((resolve, reject) => {
      let buf = '';
      const on = (chunk) => {
        for (const ch of chunk.replace(/\x1b\[20[01]~/g, '')) {
          if (ch === '\r' || ch === '\n') { if (!buf.trim() && !echo) continue; stdin.off('data', on); say(); resolve(buf.trim()); return; }
          if (ch === '\x03') { stdin.off('data', on); say(); reject(new Stop('you pressed Ctrl-C. Nothing changed.')); return; }
          if (ch === '\x7f') { if (echo && buf) process.stdout.write('\b \b'); buf = buf.slice(0, -1); } else { buf += ch; if (echo && chunk.length === 1) process.stdout.write(ch); }
        }
      };
      stdin.on('data', on);
    });
  } finally {
    stdin.setRawMode(false);
    stdin.pause();
  }
}

/** The postgres URL in a paste: bare, a `psql '…'` line or a `DATABASE_URL=…` line. */
export function urlIn(text) {
  return text.match(/postgres(?:ql)?:\/\/[^\s'"]+/)?.[0] ?? null;
}

// --- connections -------------------------------------------------------------------------

export function fields(url) {
  if (TEST && localTarget(url, 'db') === null) throw new Stop('a test may only use a database on this machine');
  let u;
  try { u = new URL(url); } catch { throw new Stop('that is not a Postgres address'); }
  return {
    host: u.hostname, port: Number(u.port || 5432), user: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password), database: decodeURIComponent(u.pathname.slice(1)),
  };
}

export async function connect(url, ssl) {
  const c = new pg.Client({ ...fields(url), ssl, connectionTimeoutMillis: 20_000, query_timeout: 90_000 });
  c.on('error', () => {});
  await c.connect();
  return c;
}

/** Neon has a public certificate: the default check, host name included. */
export const NEON_TLS = TEST ? false : { rejectUnauthorized: true };

/** The Railway server's own root CA, pinned, as lib/playlist-db.ts does. Not a secret. */
export function railwayCa() {
  let ca;
  try { ca = parseEnv(readFileSync(ENV_FILE, 'utf8')).PLAYLIST_DB_CA; } catch { /* below */ }
  ca = ca?.replace(/\\n/g, '\n').trim();
  if (!ca?.includes('BEGIN CERTIFICATE')) throw new Stop('PLAYLIST_DB_CA (the certificate of the Railway server) is not in boostmebitch/.env.local');
  return ca;
}
export const railwayTls = (ca) => ({ ca, rejectUnauthorized: true, checkServerIdentity: () => undefined });

export function isNeon(url) {
  if (TEST) return localTarget(url, 'db') !== null;
  try { return new URL(url).hostname.endsWith('.neon.tech'); } catch { return false; }
}

// --- the Keychain and Railway, both through captured pipes ---------------------------------

export function keychainGet(service) {
  const r = spawnSync(SECURITY, ['find-generic-password', '-a', 'shared', '-s', service, '-w'], { encoding: 'utf8' });
  if (r.status === 44) return null;
  if (r.status !== 0) throw new Stop(`the Keychain did not answer (exit ${r.status})`);
  return r.stdout.replace(/\n$/, '') || null;
}

/** On stdin, as hex: the value is never in argv. Read back, so a silent failure stops the run. */
export function keychainPut(service, comment, value) {
  const hex = Buffer.from(value, 'utf8').toString('hex');
  const r = spawnSync(SECURITY, ['-i'], {
    encoding: 'utf8',
    input: `add-generic-password -U -a "shared" -s "${service}" -l "${service}" -j "${comment}" -X ${hex}\n`,
  });
  if (r.status !== 0 || keychainGet(service) !== value) throw new Stop(`the Keychain did not keep ${service}`);
}

export function keychainRemove(service) {
  spawnSync(SECURITY, ['delete-generic-password', '-a', 'shared', '-s', service], { stdio: 'ignore' });
}

/** The server's admin address, from Railway to this process and nowhere else. */
export async function railwayAdminUrl() {
  const url = fromRailway();
  if (url) return url;
  say('  The railway command gave no address (is it logged in?).');
  const typed = urlIn(await askHidden('Paste DATABASE_PUBLIC_URL (Railway > project Postgres > Postgres > Variables). It does not show: '));
  if (!typed) throw new Stop('no Railway address. Nothing changed on Railway. Run this again.');
  return typed;
}

function fromRailway() {
  const cwd = mkdtempSync(join(tmpdir(), 'bmb-move-'));
  try {
    const r = spawnSync(RAILWAY, ['variable', 'list', '-p', RAILWAY_PROJECT, '-s', RAILWAY_SERVICE, '-e', 'production', '--json'], { cwd, encoding: 'utf8', maxBuffer: 1 << 24 });
    let vars = null;
    if (r.status === 0) try { vars = JSON.parse(r.stdout); } catch { /* below */ }
    return urlIn(String(vars?.DATABASE_PUBLIC_URL ?? ''));
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

// --- the new role and database ---------------------------------------------------------------

/**
 * The SCRAM verifier Postgres stores, made here. `create role … password '<clear>'` would put
 * the password in the server's log and in pg_stat_statements, which Railway's page shows.
 */
export function scramVerifier(password, salt = randomBytes(16), iterations = 4096) {
  const salted = pbkdf2Sync(password, salt, iterations, 32, 'sha256');
  const hmac = (k, s) => createHmac('sha256', k).update(s).digest();
  const stored = createHash('sha256').update(hmac(salted, 'Client Key')).digest('base64');
  return `SCRAM-SHA-256$${iterations}:${salt.toString('base64')}$${stored}:${hmac(salted, 'Server Key').toString('base64')}`;
}

export function urlFor(adminUrl, password) {
  const u = new URL(adminUrl);
  // No sslmode: in `pg` one in the URL replaces the pinned CA (COMMUNITY_DB_CA).
  return `postgresql://${ROLE}:${password}@${u.host}/${DB}`;
}

/**
 * Makes the role and the database, or finishes a half-made pair. Touches no other database.
 * An existing role gets a new password only with `replace` (community-db-tool.mjs password):
 * the live sites may be using it.
 */
export async function makeDatabase(admin, verifier, replace = false) {
  // The StableKraft server, and no other one, has the read-only role of lib/playlist-db.ts.
  const known = await admin.query(`select 1 from pg_roles where rolname = 'boostmebitch_ro'`);
  if (!known.rowCount) throw new Stop('this is not the StableKraft server (no role boostmebitch_ro). Nothing changed.');
  const role = await admin.query('select rolsuper from pg_roles where rolname = $1', [ROLE]);
  if (role.rows[0]?.rolsuper) throw new Stop(`the role ${ROLE} is a superuser. Nothing changed.`);
  if (role.rowCount && !replace) {
    throw new Stop(`the role ${ROLE} exists already, and its address is not in the Keychain. Nothing changed. Tell the agent (a new password cuts off the live sites: community-db-tool.mjs password).`);
  }
  const attrs = `login nosuperuser nocreatedb nocreaterole noreplication nobypassrls connection limit ${CONNECTION_LIMIT} password '${verifier}'`;
  await admin.query(`${role.rowCount ? 'alter' : 'create'} role ${ROLE} ${attrs}`);
  const db = await admin.query('select pg_get_userbyid(datdba) as owner from pg_database where datname = $1', [DB]);
  if (db.rowCount && db.rows[0].owner !== ROLE) throw new Stop(`the database ${DB} belongs to another role`);
  if (!db.rowCount) {
    // Neon's own collation, so every `order by` answers the same. `builtin` does not follow the
    // system's C library, and template0 avoids a collation-version refusal of template1.
    await admin.query(`create database ${DB} owner ${ROLE} template template0 encoding 'UTF8' locale_provider builtin builtin_locale 'C.UTF-8' locale 'C'`);
  }
  await admin.query(`revoke all on database ${DB} from public`);
  // A frozen serverless instance never closes its socket. Neon cut idle ones at 5 minutes too.
  await admin.query(`alter role ${ROLE} in database ${DB} set idle_session_timeout = '5min'`);
  await admin.query(`alter role ${ROLE} in database ${DB} set idle_in_transaction_session_timeout = '30s'`);
}

/** What the new role can do in the OTHER databases of the server, measured by its own login. */
export async function reachElsewhere(newUrl, tls) {
  const own = await connect(newUrl, tls);
  let names;
  try {
    names = (await own.query('select datname from pg_database where datallowconn and datname <> $1 order by 1', [DB])).rows.map((r) => r.datname);
  } finally { await own.end(); }
  const out = [];
  for (const name of names) {
    const u = new URL(newUrl);
    u.pathname = `/${encodeURIComponent(name)}`;
    let c;
    try { c = await connect(u.href, tls); } catch { out.push({ name, connects: false }); continue; }
    try {
      const r = await c.query(`
        select count(*) filter (where has_table_privilege(k.oid, 'select') or has_any_column_privilege(k.oid, 'select'))::int as reads,
               count(*) filter (where has_table_privilege(k.oid, 'insert,update,delete,truncate') or has_any_column_privilege(k.oid, 'insert,update'))::int as writes,
               array_agg(k.relname::text order by k.relname) filter (where has_table_privilege(k.oid, 'select') or has_any_column_privilege(k.oid, 'select')) as names,
               (select bool_or(has_schema_privilege(oid, 'create')) from pg_namespace where nspname !~ '^pg_' and nspname <> 'information_schema') as creates
          from pg_class k join pg_namespace n on n.oid = k.relnamespace
         where k.relkind in ('r', 'p', 'v', 'm', 'f') and n.nspname !~ '^pg_' and n.nspname <> 'information_schema'`);
      out.push({ name, connects: true, ...r.rows[0] });
    } finally { await c.end(); }
  }
  return out;
}

// --- reading a database ------------------------------------------------------------------------

const q = (name) => `"${name.replace(/"/g, '""')}"`;

async function catalog(c) {
  const cols = await c.query(`
    select k.relname as tbl, a.attname as name, format_type(a.atttypid, a.atttypmod) as type, a.attnotnull as notnull,
           pg_get_expr(d.adbin, d.adrelid) as def, a.attidentity as ident, a.attgenerated as gen
      from pg_attribute a join pg_class k on k.oid = a.attrelid join pg_namespace n on n.oid = k.relnamespace
      left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
     where n.nspname = 'public' and k.relkind = 'r' and a.attnum > 0 and not a.attisdropped
     order by k.relname, a.attnum`);
  // 'n' is Postgres 18's row for NOT NULL, which the column list above already has.
  const cons = await c.query(`
    select k.relname as tbl, o.conname as name, o.contype as type, pg_get_constraintdef(o.oid) as def,
           (select json_agg(a.attname order by x.ord) from unnest(o.conkey) with ordinality x(num, ord)
              join pg_attribute a on a.attrelid = o.conrelid and a.attnum = x.num) as cols
      from pg_constraint o join pg_class k on k.oid = o.conrelid join pg_namespace n on n.oid = k.relnamespace
     where n.nspname = 'public' and o.contype <> 'n' order by k.relname, o.conname`);
  const idx = await c.query(`
    select k.relname as tbl, i.relname as name, pg_get_indexdef(x.indexrelid) as def
      from pg_index x join pg_class i on i.oid = x.indexrelid join pg_class k on k.oid = x.indrelid
      join pg_namespace n on n.oid = k.relnamespace
     where n.nspname = 'public' and not exists (select 1 from pg_constraint o where o.conindid = x.indexrelid and o.contype in ('p', 'u', 'x'))
     order by k.relname, i.relname`);
  const tables = {};
  for (const { tbl, ...col } of cols.rows) if (!SKIP.has(tbl)) (tables[tbl] ??= { cols: [], cons: [], idx: [] }).cols.push(col);
  for (const { tbl, ...o } of cons.rows) tables[tbl]?.cons.push(o);
  for (const { tbl, ...i } of idx.rows) tables[tbl]?.idx.push(i);
  return tables;
}

const pkOf = (t) => t.cons.find((o) => o.type === 'p')?.cols ?? [];

async function rowsOf(c, name, cols) {
  const r = await c.query({ text: `select ${cols.map((n) => `${q(n)}::text`).join(', ')} from public.${q(name)}`, rowMode: 'array' });
  return r.rows.map((v) => Object.fromEntries(cols.map((n, i) => [n, v[i]])));
}

const SETTINGS = `set local timezone = 'UTC'; set local datestyle = 'ISO, YMD'; set local intervalstyle = 'postgres'; set local bytea_output = 'hex'; set local extra_float_digits = 1`;

/** Everything in the source, as of one moment. Refuses what the copy would not carry. */
export async function readSource(url) {
  const c = await connect(url, NEON_TLS);
  try {
    await c.query('begin transaction isolation level repeatable read read only');
    await c.query(SETTINGS);
    const tables = await catalog(c);
    if (!tables.community_playlists) throw new Stop('that database has no table community_playlists: it is not the community database');
    const odd = await c.query(`
      select 'view or foreign table' as what, k.relname as name from pg_class k join pg_namespace n on n.oid = k.relnamespace
       where n.nspname = 'public' and k.relkind in ('v', 'm', 'f', 'p')
      union all select 'function', p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public'
      union all select 'trigger', tgname from pg_trigger where not tgisinternal
      union all select 'type', t.typname from pg_type t join pg_namespace n on n.oid = t.typnamespace where n.nspname = 'public' and t.typtype in ('e', 'd', 'r')
      union all select 'row security', k.relname from pg_class k join pg_namespace n on n.oid = k.relnamespace where n.nspname = 'public' and k.relrowsecurity`);
    const problems = odd.rows.map((r) => `${r.what} ${r.name}`);
    for (const [name, t] of Object.entries(tables)) {
      if (!pkOf(t).length) problems.push(`table ${name} has no primary key`);
      for (const col of t.cols) if (col.ident || col.gen || /nextval\(/.test(col.def ?? '')) problems.push(`column ${name}.${col.name} is a sequence or generated`);
    }
    if (problems.length) throw new Stop(`this script does not copy: ${problems.join('; ')}. Nothing changed.`);
    for (const [name, t] of Object.entries(tables)) t.rows = await rowsOf(c, name, t.cols.map((x) => x.name));
    await c.query('commit');
    return tables;
  } finally { await c.end(); }
}

/** A private copy of what was read, so the data is safe on this Mac if Neon stops now. */
export function saveSnapshot(tables) {
  mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 });
  const file = join(STATE_DIR, `community-db-neon-${new Date().toISOString().replace(/[:.]/g, '-')}.json.gz`);
  writeFileSync(file, gzipSync(JSON.stringify(tables)), { mode: 0o600, flag: 'wx' });
  return file;
}

// --- the merge ----------------------------------------------------------------------------------

const keyOf = (row, pk) => JSON.stringify(pk.map((n) => row[n]));
const byKey = (rows, pk) => new Map(rows.map((r) => [keyOf(r, pk), r]));
const same = (a, b, cols) => cols.every((n) => (a[n] ?? null) === (b[n] ?? null));

/**
 * One table. `base` = Neon at the last run, `src` = Neon now, `tgt` = Railway now (maps by key).
 * `want` is what Railway must hold after, `conflicts` the keys where Railway's own change won.
 */
export function merge3(base, src, tgt, cols) {
  const out = { insert: [], update: [], remove: [], conflicts: [], want: new Map(tgt) };
  for (const [k, s] of src) {
    const b = base.get(k);
    const t = tgt.get(k);
    if (!t) {
      if (!b) { out.insert.push(s); out.want.set(k, s); } // new on Neon
      else if (!same(b, s, cols)) out.conflicts.push(k); // deleted on Railway, changed on Neon
      continue; // else deleted on Railway alone: stays deleted
    }
    const next = { ...t };
    let changed = false;
    let clash = false;
    for (const n of cols) {
      const [sv, tv, bv] = [s[n] ?? null, t[n] ?? null, b ? b[n] ?? null : undefined];
      if (sv === tv || sv === bv) continue;
      if (b && tv === bv) { next[n] = sv; changed = true; } else clash = true;
    }
    if (changed) { out.update.push(next); out.want.set(k, next); }
    if (clash) out.conflicts.push(k);
  }
  for (const [k, b] of base) {
    if (src.has(k)) continue; // deleted on Neon
    const t = tgt.get(k);
    if (!t) continue;
    if (same(b, t, cols)) { out.remove.push(t); out.want.delete(k); } else out.conflicts.push(k);
  }
  return out;
}

/** The same rows give the same sum on any server: values as text, rows in byte order. */
export function checksum(rows, cols) {
  const lines = rows.map((r) => JSON.stringify(cols.map((n) => r[n] ?? null))).map((s) => Buffer.from(s)).sort(Buffer.compare);
  const h = createHash('sha256');
  for (const l of lines) h.update(l).update('\n');
  return h.digest('hex').slice(0, 16);
}

async function ensureSchema(c, src, have) {
  for (const [name, t] of Object.entries(src)) {
    const colDef = (x) => `${q(x.name)} ${x.type}${x.def === null ? '' : ` default ${x.def}`}${x.notnull ? ' not null' : ''}`;
    const old = have[name];
    if (!old) await c.query(`create table public.${q(name)} (${t.cols.map(colDef).join(', ')})`);
    for (const x of t.cols) if (old && !old.cols.some((y) => y.name === x.name)) await c.query(`alter table public.${q(name)} add column ${colDef(x)}`);
    for (const o of t.cons) if (!old?.cons.some((y) => y.name === o.name)) await c.query(`alter table public.${q(name)} add constraint ${q(o.name)} ${o.def}`);
    for (const i of t.idx) if (!old?.idx.some((y) => y.name === i.name)) await c.query(i.def);
  }
}

/** Every column, constraint and index of the source stands in the target, word for word. */
function schemaGaps(src, tgt) {
  const gaps = [];
  for (const [name, t] of Object.entries(src)) {
    for (const kind of ['cols', 'cons', 'idx']) {
      for (const x of t[kind]) {
        const y = tgt[name]?.[kind].find((z) => z.name === x.name);
        if (JSON.stringify(x) !== JSON.stringify(y)) gaps.push(`${name}.${x.name}`);
      }
    }
  }
  return gaps;
}

const CHUNK = 100;

async function insertRows(c, name, t, rows) {
  const list = t.cols.map((x) => q(x.name)).join(', ');
  const vals = t.cols.map((x, i) => `(r ->> ${i})::${x.type}`).join(', ');
  for (let i = 0; i < rows.length; i += CHUNK) {
    const part = rows.slice(i, i + CHUNK).map((r) => t.cols.map((x) => r[x.name] ?? null));
    await c.query(`insert into public.${q(name)} (${list}) select ${vals} from json_array_elements($1::json) r`, [JSON.stringify(part)]);
  }
}

/**
 * Bring Railway up to date with a source snapshot. One transaction: the tables are locked
 * against other writers, merged, read back and compared, then committed.
 */
export async function sync(newUrl, tls, src) {
  const c = await connect(newUrl, tls);
  try {
    await c.query('begin');
    await c.query(SETTINGS);
    await c.query('select pg_advisory_xact_lock(74201223)');
    await c.query('create schema if not exists bmb_move');
    await c.query('create table if not exists bmb_move.base (tbl text, pk text, body json not null, primary key (tbl, pk))');
    await ensureSchema(c, src, await catalog(c));
    const now = await catalog(c);
    const gaps = schemaGaps(src, now);
    if (gaps.length) throw new Stop(`the tables on Railway differ from Neon: ${gaps.join(', ')}. Nothing changed.`);
    await c.query(`lock table ${Object.keys(src).map((n) => `public.${q(n)}`).join(', ')} in share row exclusive mode`);

    const report = [];
    for (const [name, t] of Object.entries(src)) {
      const pk = pkOf(t);
      const cols = t.cols.map((x) => x.name);
      const srcMap = byKey(t.rows, pk);
      const tgtMap = byKey(await rowsOf(c, name, cols), pk);
      const baseRows = await c.query('select pk, body from bmb_move.base where tbl = $1', [name]);
      const baseMap = new Map(baseRows.rows.map((r) => [r.pk, r.body]));
      const m = merge3(baseMap, srcMap, tgtMap, cols);

      const where = pk.map((n, i) => `${q(n)} = $${i + 1}::${t.cols.find((x) => x.name === n).type}`).join(' and ');
      for (const r of m.remove) await c.query(`delete from public.${q(name)} where ${where}`, pk.map((n) => r[n]));
      for (const r of m.update) {
        const set = t.cols.map((x, i) => `${q(x.name)} = $${pk.length + i + 1}::${x.type}`).join(', ');
        await c.query(`update public.${q(name)} set ${set} where ${where}`, [...pk.map((n) => r[n]), ...cols.map((n) => r[n])]);
      }
      await insertRows(c, name, t, m.insert);

      const held = new Set(CACHE_TABLES.has(name) ? [] : m.conflicts);
      await c.query('delete from bmb_move.base where tbl = $1 and not (pk = any($2::text[]))', [name, [...held]]);
      const moved = [...srcMap].filter(([k]) => !held.has(k)).map(([k, r]) => [k, r]);
      for (let i = 0; i < moved.length; i += CHUNK) {
        await c.query(`insert into bmb_move.base (tbl, pk, body) select $1, r ->> 0, r -> 1 from json_array_elements($2::json) r`, [name, JSON.stringify(moved.slice(i, i + CHUNK))]);
      }

      const after = await rowsOf(c, name, cols);
      const got = checksum(after, cols);
      if (got !== checksum([...m.want.values()], cols)) throw new Stop(`${name}: the rows read back are not the rows written. Nothing changed.`);
      report.push({
        name, neon: t.rows.length, railway: after.length, neonSum: checksum(t.rows, cols), railwaySum: got,
        added: m.insert.length, changed: m.update.length, removed: m.remove.length, conflicts: held.size,
      });
    }
    await c.query('commit');
    return report;
  } finally { await c.end(); }
}

/** The tables of a run. `true` when every table holds exactly Neon's rows. */
export function printReport(report, full = true) {
  const w = Math.max(...report.map((r) => r.name.length));
  if (full) say(`  ${'table'.padEnd(w)}  Neon  Railway  checksum Neon     checksum Railway`);
  for (const r of full ? report : []) {
    const verdict = r.neonSum === r.railwaySum ? 'SAME' : 'Railway has newer rows';
    say(`  ${r.name.padEnd(w)}  ${String(r.neon).padStart(4)}  ${String(r.railway).padStart(7)}  ${r.neonSum}  ${r.railwaySum}  ${verdict}`);
  }
  const sum = (k) => report.reduce((n, r) => n + r[k], 0);
  say(`  This run: ${sum('added')} rows added, ${sum('changed')} changed, ${sum('removed')} removed on Railway.`);
  for (const r of report) if (r.conflicts) say(`  ! ${r.name}: ${r.conflicts} row(s) changed on BOTH sides. Railway's stays. Tell the agent.`);
  return report.every((r) => r.neonSum === r.railwaySum);
}
