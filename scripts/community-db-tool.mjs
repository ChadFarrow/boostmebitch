#!/usr/bin/env node
// The live community database (docs/ops.md, "Where the database is"): schema, backup, password.
//
//   npm run community:schema                     apply scripts/community-schema.sql (idempotent):
//        to the LOCAL database in COMMUNITY_DB_URL, or, with that unset, to the live one
//   node scripts/community-db-tool.mjs backup    one dump file, mode 600, on this Mac
//   node scripts/community-db-tool.mjs password  a new password for the role. It cuts off the live
//        sites until `community-db-switch.mjs --neon-stopped` has run. It does not need Neon.
//
// WHY NOT `psql "$URL"`: the address is then an argument, and `ps` shows it to every process.
// And `PGSSLMODE=require` does not check the certificate. Here the parts go in the environment
// of the one child, and `verify-ca` holds the server to the pinned root CA (PLAYLIST_DB_CA).
import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { localDbUrl } from './local-target.mjs';
import {
  KEY_NEW, STATE_DIR, SWITCH_STATE, Stop, ask, connect, fields, keychainGet, keychainPut, keychainRemove, main, makeDatabase,
  railwayAdminUrl, railwayCa, railwayTls, refuseShowTime, say, scramVerifier, urlFor, why,
} from './community-db-move-lib.mjs';

const BREW = '/opt/homebrew/opt/postgresql@17/bin';
const bin = (name) => (process.env.PG_BIN ? join(process.env.PG_BIN, name) : existsSync(join(BREW, name)) ? join(BREW, name) : name);
const SCHEMA = fileURLToPath(new URL('community-schema.sql', import.meta.url));
const what = process.argv[2];

/** One child with the address in its environment. Of its errors only the codes show: a message can carry a row. */
function child(name, args, url, ca) {
  const f = fields(url);
  const dir = mkdtempSync(join(tmpdir(), 'bmb-db-')); // mode 700
  try {
    const env = {
      PATH: process.env.PATH, HOME: process.env.HOME, PGHOST: f.host.replace(/^\[|\]$/g, ''), PGPORT: String(f.port),
      PGUSER: f.user, PGPASSWORD: f.password, PGDATABASE: f.database, PGCONNECT_TIMEOUT: '20',
    };
    if (ca) {
      writeFileSync(join(dir, 'ca.crt'), ca, { mode: 0o600 });
      Object.assign(env, { PGSSLMODE: 'verify-ca', PGSSLROOTCERT: join(dir, 'ca.crt') });
    }
    const r = spawnSync(bin(name), args, { env, stdio: ['ignore', 'ignore', 'pipe'], encoding: 'utf8' });
    if (r.status === 0) return;
    const codes = [...(r.stderr ?? '').matchAll(/\.sql:(\d+): ERROR: +([0-9A-Z]{5})/g)].map((m) => `line ${m[1]}: ${m[2]}`);
    throw new Stop(`${name} failed (${r.error?.code ?? `exit ${r.status}`}${codes.length ? `, ${codes.join(', ')}` : ''}).`);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
const applySchema = (url, ca) => child('psql', ['-X', '-q', '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=sqlstate', '-f', SCHEMA], url, ca);

function liveUrl() {
  const url = keychainGet(KEY_NEW);
  if (!url) throw new Stop(`${KEY_NEW} is not in the Keychain of this Mac`);
  return url;
}

async function newPassword() {
  refuseShowTime(14); // an hour early: the switch run after it must still be allowed
  const old = keychainGet(KEY_NEW); // may be gone: this command is then the way to a new one
  const tls = railwayTls(railwayCa());
  say('PLAN (a new password for the live community database)');
  say('  All four sites lose the database until community-db-switch.mjs has run (about 6 minutes).');
  say('  Published feeds stay up. Run the line that this prints right after it.');
  if ((await ask('Type y to start: ')) !== 'y') { say('Nothing changed.'); return 1; }
  const adminUrl = await railwayAdminUrl();
  const password = randomBytes(32).toString('hex');
  const next = urlFor(adminUrl, password);
  const admin = await connect(adminUrl, tls);
  // Both BEFORE the change: a run that stops half-way must not lose the new address, and the
  // switch script must send it to every site.
  rmSync(SWITCH_STATE, { force: true });
  keychainPut(KEY_NEW, 'Boost Me Bitch community database (Railway, role bmb_community)', next);
  try {
    await makeDatabase(admin, scramVerifier(password), true);
  } catch (e) {
    // The server may have taken it before the connection broke: ask it. 28P01 says that the
    // new password is not in use. No other answer says so.
    const login = await connect(next, tls).then((c) => c.end().then(() => 'in'), (x) => x.code);
    if (login === '28P01') {
      if (old) keychainPut(KEY_NEW, 'Boost Me Bitch community database (Railway, role bmb_community)', old);
      else keychainRemove(KEY_NEW);
      throw new Stop(`the password did not change: ${why(e)}. The sites keep working. Tell the agent.`);
    }
    if (login !== 'in') {
      throw new Stop(`the connection broke (${why(e)}), so it is NOT KNOWN if the password changed. The sites may have no database. Run this same line again now, then the switch line that it prints. Tell the agent.`);
    }
    say(`  The password changed, but a later step failed: ${why(e)}. Tell the agent.`);
  } finally { await admin.end().catch(() => {}); }
  say('OK: the role has a new password, and it is in the Keychain.');
  say('NOW RUN: node scripts/community-db-switch.mjs --neon-stopped');
  say('The sites have no database until it is done.');
  return 0;
}

main(async () => {
  if (what === 'password') return newPassword();
  if (what === 'backup') {
    const out = join(STATE_DIR, 'backup');
    mkdirSync(out, { recursive: true, mode: 0o700 });
    const file = join(out, `community-${new Date().toISOString().replace(/[:.]/g, '-')}.dump`);
    process.umask(0o077);
    try { child('pg_dump', ['-Fc', '-f', file], liveUrl(), railwayCa()); } catch (e) { rmSync(file, { force: true }); throw e; }
    say(`OK: ${file}`);
    return 0;
  }
  if (what !== 'schema') throw new Stop('say what to do: schema, backup or password');
  const local = localDbUrl(); // ends the process when COMMUNITY_DB_URL is not this machine
  if (local) applySchema(local);
  else {
    const url = liveUrl();
    say('COMMUNITY_DB_URL is not set. This applies scripts/community-schema.sql to the LIVE community database.');
    if ((await ask('Type y to start: ')) !== 'y') { say('Nothing changed.'); return 1; }
    applySchema(url, railwayCa());
  }
  say(`OK: the schema is applied to the ${local ? 'local' : 'LIVE'} database.`);
  return 0;
});
