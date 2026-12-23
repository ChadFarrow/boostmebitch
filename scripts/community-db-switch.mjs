#!/usr/bin/env node
// Step B of the move of the community database (docs/ops.md): point the four sites at the
// Railway database that scripts/community-db-copy.mjs made, then copy what came in between.
//
//   node scripts/community-db-switch.mjs           alpha first, then beta, www and Buddy
//   node scripts/community-db-switch.mjs --neon-stopped   the same, when Neon answers no more: no merge
//   node scripts/community-db-switch.mjs --back    all four back to Neon (docs/ops.md says what that loses)
//
// ORDER, and why it loses no write. Alpha goes first and is checked; only then the other
// three. A site writes Neon until its new deploy is live, so after each deploy the script
// merges Neon into Railway again (the three-way merge in community-db-move-lib.mjs). An open
// tab can reach an OLD deploy for 12 more hours (Vercel skew protection), so
// community-db-copy.mjs runs once more the next day.
//
// Safe to run again: a site whose live deploy is newer than its new setting is left alone.
// Both addresses come from the Keychain and go to Vercel on stdin. Nothing here prints one.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import {
  KEY_NEW, KEY_OLD, STATE_DIR, Stop, TEST, VERCEL, ask, connect, keychainGet, main, printReport, railwayCa,
  railwayTls, readSource, say, sync,
} from './community-db-move-lib.mjs';

const BACK = process.argv.includes('--back');
/** Rows saved on Neon after step A then wait there: run community-db-copy.mjs when it answers again. */
const MERGE = !BACK && !process.argv.includes('--neon-stopped');
const TEAM = 'chadfs-projects';
const SITES = [
  { name: 'alpha', host: 'alpha.boostmebitch.com', project: 'boostmebitch', env: ['-e', 'preview', '--git-branch', 'alpha'], where: 'boostmebitch, Preview, branch alpha' },
  { name: 'beta', host: 'beta.boostmebitch.com', project: 'boostmebitch', env: ['-e', 'preview', '--git-branch', 'beta'], where: 'boostmebitch, Preview, branch beta' },
  { name: 'www', host: 'www.boostmebitch.com', project: 'boostmebitch', env: ['-e', 'production'], where: 'boostmebitch, Production' },
  { name: 'Buddy', host: 'www.boostmebuddy.com', project: 'boostmebuddy', env: ['-e', 'production'], where: 'boostmebuddy, Production' },
];
const STATE = join(STATE_DIR, 'community-db-switch.json');
const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const USER_AGENT = `BoostMeBitch/${VERSION} (+https://www.boostmebitch.com)`;
const SETTLE_MS = TEST ? 0 : 60_000;
/** In the site's address, so `pg_stat_activity` names the site behind each connection. */
const appName = (s) => `bmb-${s.name.toLowerCase()}`;
/** With `sslmode` in the URL, `pg` checks Neon's public certificate and ignores COMMUNITY_DB_CA. */
function neonValue(url) {
  const u = new URL(url);
  if (!u.searchParams.has('sslmode')) u.searchParams.set('sslmode', 'require');
  return u.href;
}
const siteUrl = (s) => (TEST ? `${process.env.BMB_MOVE_SITES}/${s.name}` : `https://${s.host}`);

/** Chad's show: no change to a live site from Wednesday 15:00 (16:00 less the run) to Thursday 01:00. */
function showTime(now) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: '2-digit', hourCycle: 'h23' }).formatToParts(now).map((x) => [x.type, x.value]));
  return (p.weekday === 'Wed' && Number(p.hour) >= 15) || (p.weekday === 'Thu' && Number(p.hour) < 1);
}

// The direction is part of the state: a run back must not take the way out for its own.
const state = () => {
  const s = existsSync(STATE) ? JSON.parse(readFileSync(STATE, 'utf8')) : {};
  return s.to === (BACK ? 'neon' : 'railway') ? s : { to: BACK ? 'neon' : 'railway', setAt: {} };
};

/** The CLI with its output captured: it is never shown, because it could repeat an input. */
function vercel(args, input) {
  const r = spawnSync(VERCEL, [...args, '--scope', TEAM], { input: input ?? '', encoding: 'utf8', maxBuffer: 1 << 26 });
  return { ok: r.status === 0, out: r.stdout };
}

function live(site) {
  const r = vercel(['inspect', site.host, '--json']);
  let j = null;
  if (r.ok) try { j = JSON.parse(r.out); } catch { /* below */ }
  if (!j?.id || !j.url || !j.createdAt) throw new Stop(`Vercel did not name the live deploy of ${site.host} (is the vercel command logged in?)`);
  return j;
}

function setEnv(site, name, value) {
  const r = vercel(['env', 'add', name, '-p', site.project, ...site.env, '--sensitive', '--force', '-y'], value);
  if (!r.ok) throw new Stop(`Vercel did not take ${name} for ${site.name}. Sites that are not redeployed still use their old setting.`);
}

/** Rebuilds the site's live deploy with the new setting. True when the new one is live. */
async function redeploy(site) {
  const old = live(site);
  const code = await new Promise((done) => {
    const p = spawn(VERCEL, ['redeploy', old.url, '--scope', TEAM], { stdio: 'ignore' });
    p.on('error', () => done(-1));
    p.on('exit', done);
  });
  if (code !== 0) return false;
  for (let i = 0; i < 30; i++) {
    if (live(site).id !== old.id) return true;
    await wait(TEST ? 10 : 5_000);
  }
  return false;
}

/** The number of playlists the site lists, or null when it does not answer as it must. */
async function listed(site) {
  for (let i = 0; i < 5; i++) {
    try {
      const res = await fetch(`${siteUrl(site)}/api/community-playlists`, { headers: { 'user-agent': USER_AGENT }, signal: AbortSignal.timeout(20_000) });
      if (res.ok) {
        const j = await res.json();
        if (Array.isArray(j.playlists) && j.configured !== false) return j.playlists.length;
      }
    } catch { /* again */ }
    await wait(TEST ? 10 : 3_000);
  }
  return null;
}

main(async () => {
  if (showTime(TEST && process.env.BMB_MOVE_NOW ? new Date(process.env.BMB_MOVE_NOW) : new Date())) {
    throw new Stop('it is show time (Wednesday 15:00 to Thursday 01:00). Nothing changed. Run this on Thursday.');
  }
  const ca = railwayCa();
  const tls = railwayTls(ca);
  const target = keychainGet(KEY_NEW);
  const neon = keychainGet(KEY_OLD);
  if (!target || !neon) throw new Stop('step A did not run on this Mac (scripts/community-db-copy.mjs). Nothing changed.');
  const st = state();
  const save = () => writeFileSync(STATE, JSON.stringify(st), { mode: 0o600 });

  say(BACK ? 'PLAN (all four sites back to Neon)' : 'PLAN (step B: the four sites move to the Railway database)');
  say(`  For each site, set COMMUNITY_DB_URL${BACK ? '' : ' and COMMUNITY_DB_CA'} in Vercel (type sensitive), then deploy its live version again:`);
  for (const s of SITES) say(`    ${s.name.padEnd(5)}  ${s.host}  (${s.where})`);
  if (BACK) say('  Playlists, clips, bans and hides that were saved after the move are NOT on Neon. They stay on Railway.');
  else {
    say('  Alpha goes first. The other three go only when alpha answers from Railway.');
    say(MERGE ? '  After each step, copy the rows that came in on Neon in the meantime. Nothing changes on Neon.' : '  Neon is not read. What was saved there after step A comes later, with step A again.');
  }
  say('  It takes about 6 minutes. Do not save a playlist or a clip in that time.');
  say();
  if ((await ask('Type y to start: ')) !== 'y') { say('Nothing changed.'); return 1; }

  let clean = true;
  const merge = async (label, full = false) => {
    say(`${label}: copy what is new on Neon...`);
    const report = await sync(target, tls, await readSource(neon));
    printReport(report, full);
    clean = report.every((r) => !r.conflicts);
  };
  if (MERGE) await merge('Before the switch');

  /** Is this site's own session on the Railway server, and every one of them under TLS? */
  const seenOnRailway = async (site) => {
    const c = await connect(target, tls);
    try {
      const r = await c.query(`select count(*)::int as n, coalesce(bool_and(s.ssl), true) as tls from pg_stat_activity a join pg_stat_ssl s using (pid) where a.application_name = $1`, [appName(site)]);
      return r.rows[0];
    } finally { await c.end(); }
  };

  const move = async (sites) => {
    const todo = sites.filter((s) => {
      const done = st.setAt[s.name] && live(s).createdAt > st.setAt[s.name];
      if (done) say(`  ${s.name}: already moved.`);
      return !done;
    });
    for (const s of todo) {
      // The certificate first: with a Neon address it has no effect, and a Railway address
      // without it would be a connection with no TLS.
      if (!BACK) setEnv(s, 'COMMUNITY_DB_CA', ca);
      setEnv(s, 'COMMUNITY_DB_URL', BACK ? neonValue(neon) : `${target}?application_name=${appName(s)}`);
      st.setAt[s.name] = Date.now();
      save();
      say(`  ${s.name}: setting saved. Deploying...`);
    }
    const ok = await Promise.all(todo.map(redeploy));
    const bad = todo.filter((_, i) => !ok[i]);
    for (const s of bad) say(`  ! ${s.name}: the new deploy did NOT go live. The site still runs its old version, on the old database.`);
    // Every site, also one that an earlier run moved: a deploy alone does not say that it works.
    for (const s of sites.filter((x) => !bad.includes(x))) {
      const n = await listed(s);
      const seen = BACK ? null : await seenOnRailway(s);
      const wrong = n === null ? 'the list of playlists does not answer' : !seen ? null : seen.n < 1 ? 'its list does not come from Railway' : !seen.tls ? 'its connection has no TLS' : null;
      if (wrong) { bad.push(s); say(`  ! ${s.name}: it is deployed, but ${wrong}.`); continue; }
      say(`  ${s.name}: OK, ${n} playlists${seen ? ' from Railway, with TLS' : ''}.`);
    }
    return bad;
  };

  say('Alpha...');
  let bad = await move(SITES.slice(0, 1));
  if (bad.length && !BACK) throw new Stop('alpha did not move, so beta, www and Buddy were not touched. Tell the agent.');
  say('Beta, www and Buddy (2 to 4 minutes)...');
  bad = [...bad, ...await move(SITES.slice(1))];

  if (MERGE) {
    await merge('After the switch');
    if (SETTLE_MS) { say('Waiting one minute for the last requests on the old versions...'); await wait(SETTLE_MS); }
    await merge('Last copy', true);
  }
  say();
  if (bad.length) {
    say(`NOT DONE: ${bad.map((s) => s.name).join(', ')}. Run this same line again: it does only what is missing.`);
    if (bad.some((s) => s.name === 'beta')) say('For beta, first: Vercel > boostmebitch > the last beta deploy > Redeploy, with "Use existing Build Cache" off.');
    return 1;
  }
  if (!clean) { say('ALL FOUR SITES MOVED, but some rows changed on both sides. Tell the agent.'); return 4; }
  say(BACK ? 'ALL FOUR SITES ARE BACK ON NEON.' : 'STEP B OK: all four sites run on the Railway database.');
  say('Tell the agent: "switch done", with the lines above.');
  return 0;
});
