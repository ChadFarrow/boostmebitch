#!/usr/bin/env node
// psql and pg_dump against the live community database (docs/ops.md, "Where the database is"),
// without its password on a command line and with Railway's certificate checked.
//
//   node scripts/community-db-tool.mjs schema   apply scripts/community-schema.sql (idempotent)
//   node scripts/community-db-tool.mjs backup   one dump file, mode 600, on this Mac
//
// WHY NOT `psql "$URL"`: the address is then an argument, and `ps` shows it to every process.
// And `PGSSLMODE=require` does not check the certificate. Here the parts go in the environment
// of the one child, and `verify-ca` holds the server to the pinned root CA (PLAYLIST_DB_CA).
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { KEY_NEW, STATE_DIR, Stop, ask, fields, keychainGet, main, railwayCa, say } from './community-db-move-lib.mjs';

const BIN = process.env.PG_BIN || '/opt/homebrew/opt/postgresql@17/bin';
const what = process.argv[2];

main(async () => {
  if (what !== 'schema' && what !== 'backup') throw new Stop('say what to do: schema or backup');
  const url = keychainGet(KEY_NEW);
  if (!url) throw new Stop(`${KEY_NEW} is not in the Keychain of this Mac`);
  const f = fields(url);
  if (what === 'schema') {
    say('This applies scripts/community-schema.sql to the LIVE community database.');
    if ((await ask('Type y to start: ')) !== 'y') { say('Nothing changed.'); return 1; }
  }
  const dir = mkdtempSync(join(tmpdir(), 'bmb-db-')); // mode 700
  try {
    writeFileSync(join(dir, 'ca.crt'), railwayCa(), { mode: 0o600 });
    const env = {
      PATH: process.env.PATH, HOME: process.env.HOME, PGHOST: f.host, PGPORT: String(f.port), PGUSER: f.user,
      PGPASSWORD: f.password, PGDATABASE: f.database, PGSSLMODE: 'verify-ca', PGSSLROOTCERT: join(dir, 'ca.crt'), PGCONNECT_TIMEOUT: '20',
    };
    process.umask(0o077);
    if (what === 'schema') {
      const r = spawnSync(join(BIN, 'psql'), ['-X', '-q', '-v', 'ON_ERROR_STOP=1', '-f', fileURLToPath(new URL('community-schema.sql', import.meta.url))], { env, stdio: ['ignore', 'ignore', 'pipe'] });
      if (r.status !== 0) throw new Stop(`psql failed (exit ${r.status}). A second run is safe.`);
      say('OK: the schema is applied.');
      return 0;
    }
    const out = join(STATE_DIR, 'backup');
    mkdirSync(out, { recursive: true, mode: 0o700 });
    const file = join(out, `community-${new Date().toISOString().replace(/[:.]/g, '-')}.dump`);
    const r = spawnSync(join(BIN, 'pg_dump'), ['-Fc', '-f', file], { env, stdio: ['ignore', 'ignore', 'pipe'] });
    if (r.status !== 0) { rmSync(file, { force: true }); throw new Stop(`pg_dump failed (exit ${r.status}). No file is left.`); }
    say(`OK: ${file}`);
    return 0;
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
