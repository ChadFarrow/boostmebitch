#!/usr/bin/env node
// npm run e2e:dbmove: the move of the community database (scripts/community-db-copy.mjs and
// community-db-switch.mjs) and community-db-tool.mjs end to end, against TWO Postgres 17 servers it starts itself on
// this machine, with password logins and, on the "Railway" one, TLS under its own root CA.
// The Keychain, the Railway CLI and the Vercel CLI are fakes in the same temporary folder;
// BMB_MOVE_TEST=1 also holds every address to loopback. Needs `initdb` 17 and `openssl`.
//
//   PG_BIN=/opt/homebrew/opt/postgresql@17/bin \
//     ~/Vibe/vibe-kit/test-net/local-only.sh --test node scripts/e2e-community-db-move.mjs
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { relayGuard } from './no-public-relays.mjs';
import pg from 'pg';

const BIN = process.env.PG_BIN || '/opt/homebrew/opt/postgresql@17/bin';
const ROOT = resolve(import.meta.dirname, '..');
const DIR = mkdtempSync(join(tmpdir(), 'bmb-dbmove-'));
const PORT = { neon: 54371, railway: 54372 };
const PW = { neon: 'npg_TestNeonSecret1', railway: 'TestRailwaySecret2' };
const SITES_PORT = 54373;
const VSTATE = join(DIR, 'vercel.json');
let failed = 0;
void relayGuard; // the fence every e2e script loads (check:testfence)
const check = (name, ok, extra = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` ${extra}`}`); if (!ok) failed++; };
const sh = (cmd, args, o = {}) => execFileSync(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'], encoding: 'utf8', ...o });

const started = [];
function startServer(name) {
  const data = join(DIR, name);
  writeFileSync(join(DIR, `${name}.pw`), PW[name]);
  sh(join(BIN, 'initdb'), ['-D', data, '-U', 'postgres', '--auth=scram-sha-256', `--pwfile=${join(DIR, `${name}.pw`)}`, '-E', 'UTF8', '--locale=C']);
  const conf = [`port = ${PORT[name]}`, `listen_addresses = '127.0.0.1'`, `unix_socket_directories = ''`, `timezone = 'America/New_York'`, `log_statement = 'all'`];
  if (name === 'railway') {
    // The Railway shape: a root CA, and a leaf for `localhost` whatever the address.
    const o = { cwd: DIR };
    sh('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=root-ca', '-keyout', 'ca.key', '-out', 'ca.crt'], o);
    sh('openssl', ['req', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=localhost', '-keyout', 'leaf.key', '-out', 'leaf.csr'], o);
    sh('openssl', ['x509', '-req', '-in', 'leaf.csr', '-CA', 'ca.crt', '-CAkey', 'ca.key', '-CAcreateserial', '-days', '2', '-out', 'leaf.crt'], o);
    sh('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=root-ca', '-keyout', 'other.key', '-out', 'other.crt'], o);
    chmodSync(join(DIR, 'leaf.key'), 0o600);
    conf.push('ssl = on', `ssl_cert_file = '${join(DIR, 'leaf.crt')}'`, `ssl_key_file = '${join(DIR, 'leaf.key')}'`);
  }
  writeFileSync(join(data, 'postgresql.auto.conf'), `${conf.join('\n')}\n`);
  started.push(data);
  sh(join(BIN, 'pg_ctl'), ['-D', data, '-l', join(DIR, `${name}.log`), '-w', 'start'], { stdio: 'ignore' });
}
const url = (name, db, user = 'postgres', pw = PW[name]) => `postgresql://${user}:${pw}@127.0.0.1:${PORT[name]}/${db}`;
async function on(u, fn) {
  const c = new pg.Client({ connectionString: u });
  await c.connect();
  try { return await fn(c); } finally { await c.end(); }
}
const rows = (u, text, v) => on(u, async (c) => (await c.query(text, v)).rows);

const envFile = (crt) => writeFileSync(join(DIR, 'envfile'), `OTHER=x\nPLAYLIST_DB_CA="${readFileSync(join(DIR, crt), 'utf8').trim().replace(/\n/g, '\\n')}"\n`);
function fakes() {
  mkdirSync(join(DIR, 'keys'), { recursive: true });
  // `security`: items as files; `-i` takes the add command with a hex value on stdin.
  writeFileSync(join(DIR, 'security'), `#!${process.execPath}
const fs = require('fs'); const a = process.argv.slice(2);
const f = (s) => ${JSON.stringify(join(DIR, 'keys'))} + '/' + s.replace(/\\//g, '_');
if (a[0] === '-i') { const m = fs.readFileSync(0, 'utf8').match(/-s "([^"]+)".* -X ([0-9a-f]+)\\n$/); fs.writeFileSync(f(m[1]), Buffer.from(m[2], 'hex')); }
else if (a[0] === 'delete-generic-password') fs.rmSync(f(a[a.indexOf('-s') + 1]));
else { const s = f(a[a.indexOf('-s') + 1]); if (!fs.existsSync(s)) process.exit(44); console.log(fs.readFileSync(s, 'utf8')); }
`, { mode: 0o755 });
  writeFileSync(join(DIR, 'railway-cli'), `#!${process.execPath}
console.log(JSON.stringify({ PGUSER: 'postgres', DATABASE_PUBLIC_URL: ${JSON.stringify(url('railway', 'railway'))} }));
`, { mode: 0o755 });
  // `vercel`: settings and live deploys in one JSON file. A deploy freezes the settings it finds,
  // as Vercel does; a name in `failing` fails to build. `db0` is the Neon address of day one.
  const hosts = { 'alpha.boostmebitch.com': 'alpha', 'beta.boostmebitch.com': 'beta', 'www.boostmebitch.com': 'www', 'www.boostmebuddy.com': 'Buddy' };
  const first = { env: {}, live: {}, failing: [], log: [] };
  for (const n of Object.values(hosts)) {
    first.env[n] = { COMMUNITY_DB_URL: `${url('neon', 'neondb')}?sslmode=disable` };
    first.live[n] = { id: `${n}-0`, url: `${n}-0.vercel.app`, createdAt: 1000, env: first.env[n] };
  }
  writeFileSync(VSTATE, JSON.stringify(first));
  writeFileSync(join(DIR, 'vercel'), `#!${process.execPath}
const fs = require('fs'); const a = process.argv.slice(2); const F = ${JSON.stringify(VSTATE)};
const hosts = ${JSON.stringify(hosts)}; const at = (f) => a[a.indexOf(f) + 1];
const lock = F + '.lock'; for (;;) { try { fs.mkdirSync(lock); break; } catch { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5); } }
let code = 0;
try {
  const s = JSON.parse(fs.readFileSync(F, 'utf8'));
  s.log.push(a.join(' '));
  if (at('--scope') !== 'chadfs-projects') code = 9;
  else if (a[0] === 'inspect') { const l = s.live[hosts[a[1]]]; console.log(JSON.stringify({ id: l.id, url: l.url, createdAt: l.createdAt })); }
  else if (a[0] === 'env') {
    const n = at('-e') === 'preview' ? at('--git-branch') : at('-p') === 'boostmebuddy' ? 'Buddy' : 'www';
    if (!a.includes('--sensitive') || !a.includes('--force')) code = 9;
    s.env[n] = { ...s.env[n], [a[2]]: fs.readFileSync(0, 'utf8') };
  } else if (a[0] === 'redeploy') {
    const n = Object.keys(s.live).find((k) => s.live[k].url === a[1]);
    if (s.failing.includes(n)) code = 1;
    else { const id = n + '-' + (Number(s.live[n].id.split('-')[1]) + 1); s.live[n] = { id, url: id + '.vercel.app', createdAt: Date.now() + 1, env: s.env[n] }; }
  }
  fs.writeFileSync(F, JSON.stringify(s));
} finally { fs.rmdirSync(lock); }
process.exit(code);
`, { mode: 0o755 });
  // The four sites: each reads its database with the `pg` settings of lib/community/store.ts, TLS from the real module.
  writeFileSync(join(DIR, 'sites.mjs'), `
import { createServer } from 'node:http'; import { readFileSync } from 'node:fs'; import { createRequire } from 'node:module';
import { communityDbSsl } from ${JSON.stringify(join(ROOT, 'lib/community/db-tls.ts'))};
const { Pool } = createRequire(${JSON.stringify(join(ROOT, 'package.json'))})('pg'); const pools = {};
createServer(async (req, res) => {
  const n = req.url.split('/')[1]; const l = JSON.parse(readFileSync(${JSON.stringify(VSTATE)}, 'utf8')).live[n];
  try {
    pools[l.id] ??= new Pool({ connectionString: l.env.COMMUNITY_DB_URL, max: 3, idleTimeoutMillis: 10000, ssl: communityDbSsl(l.env.COMMUNITY_DB_URL, l.env.COMMUNITY_DB_CA) });
    pools[l.id].on('error', () => {});
    const r = await pools[l.id].query('select id from community_playlists where deleted_at is null');
    res.end(JSON.stringify({ playlists: r.rows }));
  } catch (e) { console.error('fake site', n, e.code, e.message); res.statusCode = 500; res.end('{"error":"x"}'); }
}).listen(${SITES_PORT}, '127.0.0.1');
`);
  envFile('ca.crt');
}
const vstate = () => JSON.parse(readFileSync(VSTATE, 'utf8'));
const setFailing = (failing) => writeFileSync(VSTATE, JSON.stringify({ ...vstate(), failing, log: [] }));

const ENV = {
  PATH: process.env.PATH, HOME: DIR, NODE_OPTIONS: process.env.NODE_OPTIONS ?? '', BMB_MOVE_TEST: '1',
  BMB_MOVE_SECURITY: join(DIR, 'security'), BMB_MOVE_RAILWAY: join(DIR, 'railway-cli'),
  BMB_MOVE_ENV_FILE: join(DIR, 'envfile'), BMB_MOVE_STATE: join(DIR, 'state'),
  BMB_MOVE_VERCEL: join(DIR, 'vercel'), BMB_MOVE_SITES: `http://127.0.0.1:${SITES_PORT}`, BMB_MOVE_NOW: '2026-12-23T15:00:00Z', PG_BIN: BIN,
};
const outputs = [];
function run(script, input, env = {}, args = []) {
  const r = spawnSync(process.execPath, [join(ROOT, 'scripts', script), ...args], { input, encoding: 'utf8', env: { ...ENV, ...env } });
  outputs.push(r.stdout + r.stderr);
  return { code: r.status, out: r.stdout + r.stderr };
}
const keyFile = (n) => join(DIR, 'keys', `shared_boostmebitch-community-${n}-url`);
const key = (n) => (existsSync(keyFile(n)) ? readFileSync(keyFile(n), 'utf8') : null);

const SONGS = JSON.stringify([{ t: `It's "quoted" \\ back`, e: '🎸⚡️ é', n: null, x: 1.50, deep: { a: [1, 2, { b: "''" }] } }]);
async function seed(u) {
  await on(u, async (c) => {
    await c.query(readFileSync(join(ROOT, 'scripts/community-schema.sql'), 'utf8'));
    // Later tables of `beta`, and a table with every value that is easy to round or to quote badly.
    await c.query(`
      create table if not exists live_stations (kind text not null check (kind in ('own','feed')), id text not null, body jsonb not null, saved_by text not null,
        saved_at timestamptz not null default now(), added_at timestamptz not null default now(), primary key (kind, id));
      create table odd_values (id int primary key, tags text[] not null default '{}'::text[], nums numeric(10,2)[], at timestamptz, day date, raw bytea, f double precision, big bigint, n numeric, "Mixed Case" text);
      create table playing_with_neon (id serial primary key, name text not null, value real);
      insert into playing_with_neon (name) values ('x');`);
    for (let i = 1; i <= 9; i++) {
      await c.query('insert into community_playlists (id, owner_pubkey, title, songs, podcast_guid, deleted_at, owner_name) values ($1, $2, $3, $4, $5, $6, $7)',
        [`00000000-0000-4000-8000-00000000000${i}`, `pk${i}`, i % 2 ? `Ünï "q" 'a' 🎧 ${i}` : '', SONGS, `guid-${i}`, i === 9 ? '2026-12-01T01:02:03.456789Z' : null, i % 3 ? null : 'null']);
    }
    await c.query(`insert into community_bans values ('bad1', '2026-11-30 23:59:59.999999+00', 'admin'), ('bad2', now(), 'admin')`);
    await c.query(`insert into demu_hides (kind, key, hidden_by) values ('tag', 'a,b{}"', 'x'), ('album', 'NULL', 'x')`);
    await c.query(`insert into community_clips (id, owner_pubkey, feed_guid, item_guid, enclosure_url, start_sec, end_sec, snapshot) values ('c1', 'p', 'f', 'i', 'https://x/y?a=1&b=2', 0.10, 12.30, '{"a": 1e2, "b": "\\u2028"}')`);
    await c.query(`insert into live_feeds (feed_id, url, source) select g, 'https://f/' || g, 'roster' from generate_series(1, 250) g`);
    await c.query(`insert into odd_values values
      (1, array['a,b', 'c"d', 'NULL', '', null, '🎸', 'line'||chr(10)||'two', 'back\\slash'], array[1.10, null, 3.00], '2026-12-23 07:55:42.123456-05', '1999-12-31', '\\xdeadbeef00', 0.1::float8 + 0.2::float8, 9223372036854775807, 1.2300, 'x'),
      (2, '{}', null, '2026-03-08 02:30:00.000001-05', null, '', 'NaN', -9223372036854775808, 12345678901234567890.123456789, ''),
      (3, array[]::text[], array[]::numeric[], 'infinity', 'infinity', null, 1e-300, null, null, null)`);
  });
}

const COPY = 'community-db-copy.mjs';
const SWITCH = 'community-db-switch.mjs';
const TOOL = 'community-db-tool.mjs';
let sites = null;
try {
  startServer('neon');
  startServer('railway');
  fakes();
  await rows(url('neon', 'postgres'), 'create database neondb');
  await seed(url('neon', 'neondb'));
  await rows(url('railway', 'postgres'), 'create database railway');
  await rows(url('railway', 'railway'), `create role boostmebitch_ro login; create table "Track" (id text primary key); insert into "Track" values ('t1');
    create extension pg_stat_statements`); // as on the real server: it opens its two views to PUBLIC
  const neon = url('neon', 'neondb');
  const PASTE = `psql '${neon}?sslmode=require&channel_binding=require'\n`;
  const newDb = () => key('db');
  const all = async (u) => {
    const names = (await rows(u, `select relname from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r' and relname <> 'playing_with_neon' order by 1`)).map((r) => r.relname);
    const out = {};
    for (const n of names) out[n] = (await rows(u, `select md5(string_agg(t::text, '|' order by t::text collate "C")) as h, count(*)::int as n from "${n}" t`))[0];
    return JSON.stringify(out);
  };

  // --- refusals: nothing is made
  let r = run(COPY, 'hello\n');
  check('a paste that is no address stops', r.code === 1 && /not a Neon address/.test(r.out), r.out);
  r = run(COPY, `${PASTE}n\n`);
  check('any answer but y stops', r.code === 1 && /Nothing changed/.test(r.out), r.out);
  r = run(COPY, `${url('railway', 'railway')}\ny\n`);
  check('a database that is not the community one stops', r.code === 1 && /not the community database/.test(r.out), r.out);
  r = run(COPY, `${url('neon', 'neondb', 'postgres', 'wrongpass9')}\ny\n`);
  check('a wrong password stops with a code only', r.code === 1 && /28P01/.test(r.out) && !r.out.includes('wrongpass9'), r.out);
  await rows(neon, 'create view v as select 1');
  r = run(COPY, `${PASTE}y\n`);
  check('an object the copy does not carry is named', r.code === 1 && /view or foreign table v/.test(r.out), r.out);
  await rows(neon, 'drop view v');
  envFile('other.crt');
  r = run(COPY, `${PASTE}y\n`);
  check('another root CA is refused (TLS is checked)', r.code === 1 && /CERT|SELF_SIGNED|UNABLE_TO_VERIFY/.test(r.out), r.out);
  envFile('ca.crt');
  const none = await rows(url('railway', 'postgres'), `select 1 from pg_roles where rolname = 'bmb_community' union all select 1 from pg_database where datname = 'bmb_community'`);
  check('after every refusal: no role, no database, no address of a new one', none.length === 0 && newDb() === null);
  check('but the data is already safe on this machine', readdirSync(join(DIR, 'state')).length === 1);

  // --- the copy
  const before = await all(neon);
  r = run(COPY, 'y\n'); // the Neon address is in the Keychain since the last run
  const copyOut = r.out;
  check('the copy says OK', r.code === 0 && /STEP A OK/.test(r.out), r.out);
  check("every table is the same by Postgres' own text", (await all(newDb())) === before, r.out);
  check('Neon is unchanged', (await all(neon)) === before);
  check('the sample table stays behind', (await rows(newDb(), `select to_regclass('public.playing_with_neon') as t`))[0].t === null);
  const snap = readdirSync(join(DIR, 'state')).map((f) => join(DIR, 'state', f));
  check('the private copy is mode 600 and holds the rows', snap.every((f) => (statSync(f).mode & 0o777) === 0o600) && JSON.parse(gunzipSync(readFileSync(snap[0]))).community_playlists.rows.length === 9);
  const defs = (u) => rows(u, `select indexdef as d from pg_indexes where schemaname = 'public' and tablename <> 'playing_with_neon'
    union all select conrelid::regclass::text || pg_get_constraintdef(oid) from pg_constraint where connamespace = 'public'::regnamespace and conrelid::regclass::text <> 'playing_with_neon' order by 1`);
  check('the same indexes and constraints', JSON.stringify(await defs(neon)) === JSON.stringify(await defs(newDb())));

  // --- the role
  const role = (await rows(url('railway', 'postgres'), `select rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls, rolconnlimit from pg_roles where rolname = 'bmb_community'`))[0];
  check('the role has no power and 100 connections', JSON.stringify(role) === '{"rolsuper":false,"rolcreatedb":false,"rolcreaterole":false,"rolreplication":false,"rolbypassrls":false,"rolconnlimit":100}', JSON.stringify(role));
  check('its tables are its own', (await rows(newDb(), `select distinct tableowner from pg_tables where schemaname in ('public', 'bmb_move')`)).map((x) => x.tableowner).join() === 'bmb_community');
  check('the report says what it reaches elsewhere', /railway: it can connect\. Tables it can read: 2 \(pg_stat_statements, pg_stat_statements_info\), write: 0\. Can make tables: no\./.test(r.out), r.out);
  const refused = await rows(newDb().replace(/bmb_community$/, 'railway'), 'select * from "Track"').then(() => null, (e) => e.code);
  check('it cannot read a StableKraft table', refused === '42501', String(refused));
  await rows(url('railway', 'postgres'), `alter role boostmebitch_ro password 'ropass'`);
  const ro = await rows(url('railway', 'bmb_community', 'boostmebitch_ro', 'ropass'), 'select 1').then(() => 'in', (e) => e.code);
  check('another role does not get into the new database', ro === '42501', ro);
  check("StableKraft's table is untouched", (await rows(url('railway', 'railway'), 'select * from "Track"')).length === 1);
  const pw = new URL(newDb()).password;
  check('the server log never saw the new password', pw.length === 64 && !readFileSync(join(DIR, 'railway.log'), 'utf8').includes(pw));

  // --- again
  r = run(COPY, 'y\n');
  check('a second run changes nothing', r.code === 0 && /0 rows added, 0 changed, 0 removed/.test(r.out) && (await all(newDb())) === before, r.out);
  await rows(newDb(), `insert into community_bans values ('only-railway', now(), 'admin')`);
  r = run(COPY, 'y\n');
  check('newer rows on Railway are normal, not a fault', r.code === 0 && /COPY OK: Railway has everything from Neon/.test(r.out), r.out);
  await rows(newDb(), `delete from community_bans where pubkey = 'only-railway'`);

  // --- the password that the live sites use never changes by accident
  const stored = async () => (await rows(url('railway', 'postgres'), `select rolpassword as p from pg_authid where rolname = 'bmb_community'`))[0].p;
  const held = [await stored(), newDb()];
  const kept = async () => (await stored()) === held[0] && (newDb() ?? held[1]) === held[1];
  await rows(url('railway', 'postgres'), 'alter role bmb_community connection limit 0');
  r = run(COPY, 'y\n');
  check('the role at its connection limit: the run stops, the password stays', r.code === 1 && /did not answer: 53300/.test(r.out) && (await kept()), r.out);
  await rows(url('railway', 'postgres'), 'alter role bmb_community connection limit 100');
  rmSync(keyFile('db'));
  r = run(COPY, 'y\n');
  check('a lost new address: the run stops, the password stays', r.code === 1 && /exists already/.test(r.out) && newDb() === null && (await kept()), r.out);
  writeFileSync(keyFile('db'), held[1]);
  r = run(TOOL, 'y\n', { BMB_MOVE_NOW: '2026-12-23T19:00:00Z' }, ['password']); // 14:00: the switch is refused from 15:00
  check('password: refused at show time', r.code === 1 && /show time/.test(r.out) && (await kept()), r.out);
  r = run(TOOL, 'n\n', {}, ['password']);
  check('password: it says what it costs, and asks', r.code === 1 && /All four sites lose the database/.test(r.out) && (await kept()), r.out);
  await rows(url('railway', 'postgres'), 'alter role boostmebitch_ro rename to ro_gone');
  r = run(TOOL, 'y\n', {}, ['password']);
  check('password: a refusal by the server puts the old address back', r.code === 1 && /The sites keep working/.test(r.out) && newDb() === held[1] && (await kept()), r.out);
  await rows(url('railway', 'postgres'), 'alter role ro_gone rename to boostmebitch_ro');
  // A step after the change fails, and the server lets nobody in: the script cannot know the result.
  await rows(url('railway', 'postgres'), 'alter database bmb_community owner to postgres');
  await rows(url('railway', 'postgres'), 'alter database bmb_community allow_connections false');
  r = run(TOOL, 'y\n', {}, ['password']);
  check('password: an unknown result is said, and the new address is kept', r.code === 1 && /NOT KNOWN if the password changed/.test(r.out) && !/keep working/.test(r.out) && newDb() !== held[1] && (await stored()) !== held[0], r.out);
  await rows(url('railway', 'postgres'), 'alter database bmb_community allow_connections true');
  await rows(url('railway', 'postgres'), 'alter database bmb_community owner to bmb_community');
  rmSync(keyFile('db'));
  r = run(TOOL, 'y\n', {}, ['password']);
  check('password: a new one with no Keychain item, the same data', r.code === 0 && new URL(newDb()).password !== pw && (await all(newDb())) === before, r.out);

  // --- writes on both sides
  const P = (i) => `00000000-0000-4000-8000-00000000000${i}`;
  await rows(neon, `
    insert into community_playlists (id, owner_pubkey, title, songs, podcast_guid) values ('${P(0)}', 'new', 'made on Neon', '[]', 'guid-0');
    update community_playlists set title = 'edited on Neon', updated_at = now() where id = '${P(1)}';
    update community_playlists set title = 'both N', updated_at = now() where id = '${P(2)}';
    update community_playlists set deleted_at = now(), deleted_by = 'owner' where id = '${P(3)}';
    update community_playlists set podping_at = now() where id = '${P(4)}';
    delete from community_bans where pubkey = 'bad1';
    insert into community_bans values ('bad3', now(), 'admin');
    delete from demu_hides where kind = 'tag';
    update live_feeds set etag = 'neon' where feed_id = 7;
    create table late_table (id int primary key, v text); insert into late_table values (1, 'made after the copy');
    alter table community_clips add column late text;`);
  await rows(newDb(), `
    insert into community_playlists (id, owner_pubkey, title, songs, podcast_guid) values ('00000000-0000-4000-8000-0000000000aa', 'new', 'made on Railway', '[]', 'guid-aa');
    update community_playlists set title = 'both R', updated_at = now() where id = '${P(2)}';
    update community_playlists set title = 'edited on Railway', updated_at = now() where id = '${P(4)}';
    update community_playlists set title = 'only Railway', updated_at = now() where id = '${P(5)}';
    update live_feeds set etag = 'railway' where feed_id = 7;
    delete from community_bans where pubkey = 'bad2';`);
  r = run(COPY, 'y\n');
  const t = Object.fromEntries((await rows(newDb(), 'select id, title, deleted_by, podping_at from community_playlists')).map((x) => [x.id.slice(-2), x]));
  check('new on Neon arrives, new on Railway stays', t['00']?.title === 'made on Neon' && t.aa?.title === 'made on Railway');
  check('an edit and a delete on Neon arrive', t['01'].title === 'edited on Neon' && t['03'].deleted_by === 'owner');
  check('an edit on Railway stays', t['05'].title === 'only Railway');
  check('one row, two different columns: both stay', t['04'].title === 'edited on Railway' && t['04'].podping_at !== null);
  check('the same column on both sides: Railway stays, and the run says so', t['02'].title === 'both R' && r.code === 4 && /! community_playlists: 1 row\(s\) changed on BOTH/.test(r.out), r.out);
  check('a cache table never reports a clash', !/! live_feeds/.test(r.out) && (await rows(newDb(), 'select etag from live_feeds where feed_id = 7'))[0].etag === 'railway');
  check('bans: an unban on either side holds, a new ban arrives', (await rows(newDb(), 'select pubkey from community_bans order by 1')).map((x) => x.pubkey).join() === 'bad3');
  check('a removed hide is removed', (await rows(newDb(), 'select kind from demu_hides')).map((x) => x.kind).join() === 'album');
  check('a table and a column made after the copy arrive', (await rows(newDb(), 'select v from late_table'))[0].v.startsWith('made') && (await rows(newDb(), 'select late from community_clips')).length === 1);
  const merged = await all(newDb());
  r = run(COPY, 'y\n');
  check('the next run changes nothing and still names the clash', (await all(newDb())) === merged && r.code === 4 && /changed on BOTH/.test(r.out), r.out);

  // --- a failure in the middle rolls back
  await rows(neon, `insert into community_playlists (id, owner_pubkey, title, songs, podcast_guid) values ('00000000-0000-4000-8000-0000000000bb', 'z', 'z', '[]', 'guid-aa');
    insert into community_bans values ('bad4', now(), 'admin')`);
  r = run(COPY, 'y\n');
  check('an error in the middle leaves Railway as it was', r.code === 1 && /STOPPED: 23505 \(community_playlists, community_playlists_podcast_guid_key\)/.test(r.out) && (await all(newDb())) === merged, r.out);

  // --- step B
  await rows(neon, `delete from community_playlists where podcast_guid = 'guid-aa'`);
  const all4 = ['alpha', 'beta', 'www', 'Buddy'];
  const onRailway = () => all4.filter((n) => vstate().live[n].env.COMMUNITY_DB_URL.includes('bmb_community'));
  for (const [when, at] of [['Wednesday 15:00', '2026-12-23T20:00:00Z'], ['Thursday 00:59', '2026-12-24T05:59:00Z']]) {
    r = run(SWITCH, 'y\n', { BMB_MOVE_NOW: at });
    check(`${when}: refused, no call to Vercel`, r.code === 1 && /show time/.test(r.out) && vstate().log.length === 0, r.out);
  }
  r = run(SWITCH, 'n\n');
  check('step B: any answer but y changes nothing', r.code === 1 && vstate().log.length === 0, r.out);
  setFailing(['alpha']);
  r = run(SWITCH, 'y\n');
  check('alpha fails: the other three are not touched', r.code === 1 && /beta, www and Buddy were not touched/.test(r.out) && onRailway().length === 0 && !vstate().log.some((l) => /beta|production/.test(l)), r.out);
  setFailing([]);
  for (const time of ['first', 'second']) { // the second run finds alpha "already moved"
    r = run(SWITCH, 'y\n');
    check(`alpha deploys but does not answer (${time} run): the others are not touched`, r.code === 1 && /alpha: it is deployed, but the list of playlists does not answer/.test(r.out) && onRailway().join() === 'alpha' && !vstate().log.some((l) => /--git-branch beta|-e production/.test(l)), r.out);
  }
  sites = spawn(process.execPath, [join(DIR, 'sites.mjs')], { stdio: 'inherit', env: { ...ENV } });
  setFailing(['beta']);
  await rows(neon, `insert into community_playlists (id, owner_pubkey, title, songs, podcast_guid) values ('00000000-0000-4000-8000-0000000000cc', 'late', 'made between A and B', '[]', 'guid-cc')`);
  r = run(SWITCH, 'y\n');
  check('beta fails: the others move, and the run says how to go on', r.code === 1 && /NOT DONE: beta/.test(r.out) && onRailway().join() === 'alpha,www,Buddy', r.out);
  check('each moved site answers from Railway, with TLS', ['alpha', 'www', 'Buddy'].every((n) => new RegExp(`${n}: OK, \\d+ playlists from Railway, with TLS`).test(r.out)), r.out);
  check('a playlist made between A and B is on Railway', (await rows(newDb(), `select 1 from community_playlists where podcast_guid = 'guid-cc'`)).length === 1);
  setFailing([]);
  await rows(neon, `insert into community_playlists (id, owner_pubkey, title, songs, podcast_guid) values ('00000000-0000-4000-8000-0000000000dd', 'late', 'beta still wrote Neon', '[]', 'guid-dd')`);
  const wwwDeploy = vstate().live.www.id;
  r = run(SWITCH, 'y\n');
  const switchOut = r.out;
  check('the next run does beta only', onRailway().length === 4 && vstate().live.www.id === wwwDeploy && /www: already moved/.test(r.out), r.out);
  check('and brings what beta wrote on Neon', (await rows(newDb(), `select 1 from community_playlists where podcast_guid = 'guid-dd'`)).length === 1);
  check('the one clash from above is still named', r.code === 4 && /changed on both sides/.test(r.out), r.out);
  check('no address in a Vercel command line', !vstate().log.some((l) => /postgres|CERTIFICATE/.test(l)));
  check('each site has its own application_name', all4.every((n) => new URL(vstate().live[n].env.COMMUNITY_DB_URL).searchParams.get('application_name') === `bmb-${n.toLowerCase()}`));
  const noCa = new pg.Client({ connectionString: newDb(), ssl: true }); // what db-tls.ts gives a hosted database with no CA
  check('a deploy that lost its certificate setting is refused, not in clear text', /^(UNABLE_TO_VERIFY_LEAF_SIGNATURE|SELF_SIGNED_CERT_IN_CHAIN)$/.test(await noCa.connect().then(() => 'in', (e) => e.code)));
  await noCa.end().catch(() => {});
  // The way back. The local source has no TLS, so its sites need sslmode=disable in the address.
  writeFileSync(keyFile('neon'), `${neon}?sslmode=disable`);
  r = run(SWITCH, 'y\n', {}, ['--back']);
  check('--back: all four on Neon again', r.code === 0 && /BACK ON NEON/.test(r.out) && onRailway().length === 0 && /NOT on Neon/.test(r.out), r.out);
  check('--back leaves Railway as it is', (await rows(newDb(), `select 1 from community_playlists where podcast_guid = 'guid-aa'`)).length === 1);
  r = run(SWITCH, 'y\n');
  check('and forward again', onRailway().length === 4, r.out);
  const oldUrl = newDb();
  rmSync(keyFile('neon')); // as after the end of the Neon project
  r = run(TOOL, 'y\n', {}, ['password']);
  check('a new password after the move says to run the switch', r.code === 0 && /NOW RUN: node scripts\/community-db-switch\.mjs --neon-stopped/.test(r.out) && newDb() !== oldUrl, r.out);
  r = run(SWITCH, 'y\n');
  check('with no Neon address, a plain switch stops before any site', r.code === 1 && /Nothing changed/.test(r.out), r.out);
  r = run(SWITCH, 'y\n', {}, ['--neon-stopped']);
  check('and the switch sends it to all four', all4.every((n) => vstate().live[n].env.COMMUNITY_DB_URL.startsWith(newDb())) && !/already moved/.test(r.out) && all4.every((n) => new RegExp(`${n}: OK`).test(r.out)), r.out);

  writeFileSync(keyFile('neon'), `${neon}?sslmode=disable`);

  // --- psql and pg_dump on the live database
  r = run(TOOL, 'n\n', {}, ['schema']);
  check('schema: any answer but y changes nothing', r.code === 1 && /Nothing changed/.test(r.out), r.out);
  await rows(newDb(), 'alter table community_playlists drop column maker_ln');
  r = run(TOOL, 'y\n', {}, ['schema']);
  check('schema: applied, over checked TLS', r.code === 0 && (await rows(newDb(), `select 1 from information_schema.columns where table_name = 'community_playlists' and column_name = 'maker_ln'`)).length === 1, r.out);
  await rows(url('neon', 'postgres'), 'create database fresh');
  await rows(url('neon', 'fresh'), 'create view community_playlists as select 1 as x');
  r = run(TOOL, '', { COMMUNITY_DB_URL: url('neon', 'fresh') }, ['schema']);
  check('schema: a failure names the line and the code only', r.code === 1 && /psql failed \(exit 3, line \d+: \w{5}\)/.test(r.out), r.out);
  await rows(url('neon', 'fresh'), 'drop view community_playlists');
  r = run(TOOL, '', { COMMUNITY_DB_URL: url('neon', 'fresh') }, ['schema']);
  check('schema: a local database, with no question', r.code === 0 && /the local database/.test(r.out) && (await rows(url('neon', 'fresh'), `select to_regclass('community_playlists') as t`))[0].t !== null, r.out);
  r = run(TOOL, 'y\n', { COMMUNITY_DB_URL: 'postgresql://u:secretpw@db.example.com/x' }, ['schema']);
  check('schema: any other address is refused', r.code === 2 && !r.out.includes('secretpw'), r.out);
  r = run(TOOL, '', {}, ['backup']);
  const dumps = readdirSync(join(DIR, 'state/backup')).map((f) => join(DIR, 'state/backup', f));
  check('backup: one file, mode 600, with the tables', r.code === 0 && dumps.length === 1 && (statSync(dumps[0]).mode & 0o777) === 0o600 && /TABLE DATA public community_playlists/.test(sh(join(BIN, 'pg_restore'), ['-l', dumps[0]])), r.out);
  envFile('other.crt');
  r = run(TOOL, '', {}, ['backup']);
  check('backup: a server with another root CA gets no password', r.code === 1 && /pg_dump failed/.test(r.out) && readdirSync(join(DIR, 'state/backup')).length === 1, r.out);
  envFile('ca.crt');
  run(SWITCH, 'y\n', {}, ['--back']);
  spawnSync(join(BIN, 'pg_ctl'), ['-D', join(DIR, 'neon'), '-m', 'immediate', 'stop'], { stdio: 'ignore' });
  r = run(SWITCH, 'y\n');
  check('Neon stopped: the plain run stops before any site', r.code === 1 && /STOPPED/.test(r.out) && onRailway().length === 0, r.out);
  r = run(SWITCH, 'y\n', {}, ['--neon-stopped']);
  check('Neon stopped: --neon-stopped moves all four', r.code === 0 && onRailway().length === 4, r.out);

  // --- nothing secret, and no row, was ever shown
  const shown = outputs.join('\n');
  const secrets = [PW.neon, PW.railway, pw, new URL(oldUrl).password, new URL(newDb()).password, 'postgresql://', 'pk1', 'guid-1', 'bad1'];
  check('no secret and no row value in any output', secrets.every((s) => !shown.includes(s)), String(secrets.filter((s) => shown.includes(s)).length));
  if (process.argv.includes('--show')) console.log(copyOut + switchOut);
} catch (e) {
  check('the test itself ran', false, e.stack);
} finally {
  sites?.kill();
  for (const d of started) spawnSync(join(BIN, 'pg_ctl'), ['-D', d, '-m', 'immediate', 'stop'], { stdio: 'ignore' });
  rmSync(DIR, { recursive: true, force: true });
}
console.log(failed ? `${failed} FAILED` : 'all passed');
process.exit(failed ? 1 : 0);
