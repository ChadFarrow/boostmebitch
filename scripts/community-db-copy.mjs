#!/usr/bin/env node
// Step A of the move of the community database (docs/ops.md): make a separate database with
// its own role on the Railway Postgres of StableKraft, copy the data from Neon, compare it.
// No site changes. Safe to run again: a second run copies only what is new.
//
//   node scripts/community-db-copy.mjs
//   node scripts/community-db-copy.mjs --new-password   also give the role a new password. It cuts
//        off the live sites until community-db-switch.mjs has run, so run that right after it.
//
// WITHOUT THAT FLAG NO PASSWORD CHANGES. A database that does not answer (a timeout, the role
// at its connection limit) stops the run: it is not a half-made one, because its address goes
// to the Keychain only when it is complete.
//
// It asks once, hidden, for the Neon address. It prints names, counts and checksums only.
import { randomBytes } from 'node:crypto';
import { rmSync } from 'node:fs';
import {
  CONNECTION_LIMIT, DB, KEY_NEW, KEY_OLD, ROLE, STATE_DIR, Stop, ask, askHidden, connect, isNeon,
  keychainGet, keychainPut, main, makeDatabase, printReport, railwayAdminUrl, railwayCa, railwayTls, reachElsewhere,
  readSource, refuseShowTime, saveSnapshot, say, scramVerifier, SWITCH_STATE, sync, urlFor, urlIn, why,
} from './community-db-move-lib.mjs';

const NEW_PASSWORD = process.argv.includes('--new-password');

main(async () => {
  if (NEW_PASSWORD) refuseShowTime();
  const tls = railwayTls(railwayCa());
  let neon = keychainGet(KEY_OLD);
  let target = keychainGet(KEY_NEW);

  say('PLAN (step A: copy only, no site changes)');
  say('  1. Read all tables of the Neon project bmb-community-test. Read only: nothing changes there.');
  say(`  2. Keep a private copy of that data on this Mac: ${STATE_DIR}`);
  if (NEW_PASSWORD) say(`  3. Give the role ${ROLE} a NEW PASSWORD. All four sites lose the database until\n     community-db-switch.mjs has run (about 6 minutes). Run it right after this.`);
  else if (target) say(`  3. Use the Railway database ${DB} that an earlier run made.`);
  else say(`  3. On the Railway server "Postgres" (StableKraft's), make the database ${DB} and the role ${ROLE}\n     (at most ${CONNECTION_LIMIT} connections, no superuser). StableKraft's own database is not touched.`);
  say('  4. Copy the data into it and compare each table.');
  say('  5. Keep two addresses in the login Keychain of this Mac (account "shared"):');
  say(`       ${KEY_NEW} (the new database)`);
  say(`       ${KEY_OLD} (Neon, for step B and for a way back)`);
  say();
  if (!neon) {
    neon = urlIn(await askHidden('Paste the Neon address (Neon > bmb-community-test > Connect > Copy). It does not show. Then Enter: '));
    if (!neon || !isNeon(neon)) throw new Stop('that is not a Neon address. Nothing changed.');
    say('  Got the Neon address.');
  }
  if ((await ask('Type y to start: ')) !== 'y') { say('Nothing changed.'); return 1; }

  say('Reading Neon...');
  let src;
  try { src = await readSource(neon); } catch (e) {
    throw new Stop(`Neon could not be read: ${why(e)}. Nothing changed. Tell the agent.`);
  }
  say(`  ${Object.keys(src).length} tables, ${Object.values(src).reduce((n, t) => n + t.rows.length, 0)} rows.`);
  saveSnapshot(src);
  say('  A private copy is on this Mac. The data is safe now, also if Neon stops.');
  keychainPut(KEY_OLD, 'Boost Me Bitch community database, the old one (Neon)', neon);

  if (NEW_PASSWORD) target = null;
  if (target) {
    try { await (await connect(target, tls)).end(); } catch (e) {
      throw new Stop(`the Railway database did not answer: ${why(e)}. Nothing changed there. Run this again later, or tell the agent.`);
    }
  }
  if (!target) {
    say('Making the database on Railway...');
    let adminUrl = railwayAdminUrl();
    if (!adminUrl) {
      say('  The railway command gave no address (is it logged in?).');
      adminUrl = urlIn(await askHidden('Paste DATABASE_PUBLIC_URL (Railway > project Postgres > Postgres > Variables). It does not show: '));
      if (!adminUrl) throw new Stop('no Railway address. No site changed. Run this again.');
    }
    const password = randomBytes(32).toString('hex');
    target = urlFor(adminUrl, password);
    const admin = await connect(adminUrl, tls);
    try {
      const n = await admin.query(`select count(*)::int as used, current_setting('max_connections') as max from pg_stat_activity where backend_type = 'client backend'`);
      say(`  The server has ${n.rows[0].used} of ${n.rows[0].max} connections in use.`);
      // First, so a run that stops half-way still makes the switch script send the new address.
      if (NEW_PASSWORD) rmSync(SWITCH_STATE, { force: true });
      await makeDatabase(admin, scramVerifier(password), NEW_PASSWORD);
    } finally { await admin.end(); }
    keychainPut(KEY_NEW, 'Boost Me Bitch community database (Railway, role bmb_community)', target);
    say(`  Done: database ${DB}, role ${ROLE}.`);
  }

  say('Copying and comparing...');
  const report = await sync(target, tls, src);
  const allSame = printReport(report);
  const clash = report.some((r) => r.conflicts);

  say(`What the role ${ROLE} can do in the other databases of the server:`);
  for (const d of await reachElsewhere(target, tls)) {
    say(d.connects ? `  ${d.name}: it can connect. Tables it can read: ${d.reads}${d.reads ? ` (${d.names.slice(0, 10).join(', ')})` : ''}, write: ${d.writes}. Can make tables: ${d.creates ? 'YES' : 'no'}.` : `  ${d.name}: it cannot connect.`);
  }
  say();
  say(clash ? 'COPIED, but some rows changed on both sides (the lines with !). Tell the agent.'
    : allSame ? 'STEP A OK: every table on Railway is the same as on Neon. No site changed.'
      : 'COPY OK: Railway has everything from Neon, and newer rows of its own. That is normal after the move.');
  if (NEW_PASSWORD) say('NOW RUN: node scripts/community-db-switch.mjs. The sites have no database until it is done.');
  say('Tell the agent: "copy done", with the table above.');
  return clash ? 4 : 0;
});
