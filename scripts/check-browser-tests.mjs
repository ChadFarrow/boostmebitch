// `npm run check:e2epick`: how `npm run e2e` decides (scripts/browser-tests*.mjs).
//
//   1. PICK    Real merged PRs, each on its own tree and with the history of BEFORE it: `changed`
//              must pick the tests that the PR's author named or changed. The upper limit is there
//              because "every test" passes that too.
//   2. PLANTED An old fix taken out again, in the tree of today: the test that saw the bug is picked.
//   3. MORE    A file that nothing links picks every test; so do the harness, the packages and
//              the build. MUST STILL WORK: docs, comments and a new npm script pick none.
//   4. NAMES   Every name in browser-tests-map.mjs is a test of package.json, so a renamed test
//              cannot keep a skip or lose its server.
//   5. AT ONCE How many tests at a time, and when the Mac runs none.
//   6. CACHE   Podcast Index is asked once for one question, and a refusal is never kept.
//
// It needs the commits below in the clone (they are on `main`); a shallow clone fails here.

import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CANNOT, KNOWN_FIRST, KNOWN_RED, NOT_TESTS, PROFILES, SETS, TESTS } from './browser-tests-map.mjs';
import { atOnce, deadRuns, goesFirst, KEY_AWAY, macFull, macRoom, mayHold, plan, redLine, TEST_PORTS, triesAgain, turns, waiterOf, whyWait, withoutKey, workDirs } from './browser-tests.mjs';
import { cachedFetch, heldUntil, withPiCache } from './pi-cache.mjs';
import { testServerEnv } from './test-server.mjs';
import { AREAS, changesSince, historyLinks, inArea, pick, readTree, testsOf } from './browser-tests-pick.mjs';

let failed = 0;
const ok = (name, good, more = '') => { if (!good) failed++; console.log(`${good ? 'ok   ' : 'FAIL '} ${name}${good || !more ? '' : `\n        ${more}`}`); };

// ── 1. Real PRs ──
const PRS = [
  [1057, '40eabc2d', 0.6, ['favprivate', 'favorites', 'signin-favorites', 'favrefusal']],
  [1028, 'f13a78a3', 0.1, ['dbmove']],
  [1019, '489fde83', 0.2, ['newmusiccopy', 'democopy']],
  [1014, '7a46fd05', 0.2, ['boostreads', 'yield', 'boostrelay']],
  [1013, '221c7510', 0.5, ['boostrelay', 'sitestamp']],
  [998, '3674cd00', 0.6, ['valuetotal', 'boostunpaid', 'unconfirmed']],
  [982, '019bc106', 0.8, ['coverladder', 'artgif', 'coverhold', 'coverrepair', 'artbytes', 'lockart', 'favsongart', 'addalbum']],
  [980, '5fbcbd61', 0.2, ['yield']],
  [976, '2f5e1930', 0.5, ['boostrelay', 'sitestamp', 'boostnote', 'notewording', 'mentions']],
  [975, '7cf9ab0c', 0.2, ['playlistpings']],
];
for (const [n, commit, most, want] of PRS) {
  let r;
  try { r = pick({ files: readTree(commit), changes: changesSince(`${commit}^`, commit).changes, history: historyLinks(`${commit}^`) }); } catch (e) {
    ok(`#${n}: its commit is in this clone`, false, `${commit}: ${String(e.message).split('\n')[0]} (a shallow clone? git fetch --unshallow)`); continue;
  }
  const miss = want.filter((w) => !r.picked.has(w));
  ok(`#${n} picks the ${want.length} tests it named (${r.picked.size} of ${r.total})`, !miss.length, `missed: ${miss.join(', ')}`);
  ok(`#${n} picks no more than ${most * 100}%`, r.picked.size <= r.total * most, `${r.picked.size} of ${r.total}`);
}

// ── The tree of today, with one change laid on it ──
const files = readTree(); const history = historyLinks('HEAD');
const total = testsOf(files).length;
/** What `changed` answers when `from` in the file becomes `to`. */
function edit(path, from, to) {
  const before = files.get(path);
  if (!before?.includes(from)) throw new Error(`${path} no longer holds ${JSON.stringify(from)}: give this check another line of it`);
  const line = before.slice(0, before.indexOf(from)).split('\n').length;
  const span = [[line, line + from.split('\n').length - 1]];
  const now = new Map(files).set(path, before.replace(from, () => to));
  return pick({ files: now, history, changes: [{ path, before, added: [[line, line + to.split('\n').length - 1]], removed: span }] });
}
const touch = (path, before = null) => pick({ files, history, changes: [{ path, before, added: [[1, 1e9]], removed: [] }] });

// ── 2. Planted faults: an old fix taken out. The first two were also built, and their tests turned red (2026-12-26). ──
for (const [what, path, from, to, want] of [
  ['#1064, what plays is on top of Up Next', 'lib/store.ts', 'const rows = moveRow(s.listenQueue, at, 0);', 'const rows = s.listenQueue;', 'queueorder'],
  ['a zap on a zap receipt pays the Lightning server', 'lib/nostr/zap-receipt.ts', 'return e.kind === 9735 ? parseZapReceipt(e)?.sender ?? null : e.pubkey;', 'return e.pubkey;', 'zappayee'],
  ['#600, a sign-in makes a new favorites list with no question', 'lib/nostr/favorites-hydrator.ts', 'if (plan.publish && !read.exists) {', 'if (plan.publish && !read) {', 'signin-favorites'],
]) {
  const r = edit(path, from, to);
  ok(`the fix of "${what}" taken out picks ${want} (${r.picked.size} of ${r.total})`, r.picked.has(want));
}

// ── 3. More, never fewer ──
for (const p of ['scripts/cdp.mjs', 'scripts/no-public-relays.mjs', 'scripts/pi-cache.mjs', 'scripts/page-clock.mjs', 'next.config.mjs', 'package-lock.json', 'middleware.ts', 'app/globals.css']) ok(`${p} picks every test`, touch(p).picked.size === total);
{
  // The area takes every test that signs in, not only those with a link of their own to the file.
  const ends = touch('lib/nostr/session-end.ts').picked; const signs = touch('lib/nostr/signer.ts').picked;
  ok('the file that ends a session picks the tests of the sign-in', ['twosigners', 'bunkerrestore', 'extrecheck', 'favprivate'].every((t) => ends.has(t) && signs.has(t)));
}
{
  const lone = new Map(files).set('lib/zz-nobody.ts', 'export const zzNobodyUsesThis = 1;\n');
  const r = pick({ files: lone, history, changes: [{ path: 'lib/zz-nobody.ts', before: null, added: [[1, 1]], removed: [] }] });
  ok('a file that nothing links: every test, and it is named', r.picked.size === total && r.unknown[0] === 'lib/zz-nobody.ts');
  const pkg = files.get('package.json');
  const version = pkg.replace(/"next": "[^"]+"/, '"next": "0.0.1"');
  ok('another version of a package picks every test', pick({ files: new Map(files).set('package.json', version), history, changes: [{ path: 'package.json', before: pkg, added: [[1, 1]], removed: [[1, 1]] }] }).picked.size === total);
  const script = pkg.replace('"scripts": {', '"scripts": {\n    "zz": "true",');
  ok('a new npm script picks none', pick({ files: new Map(files).set('package.json', script), history, changes: [{ path: 'package.json', before: pkg, added: [[1, 1]], removed: [] }] }).picked.size === 0);
}
ok('docs pick none', touch('docs/ui.md').picked.size === 0);
{
  const store = files.get('lib/store.ts');
  ok('a new comment in the store picks none', edit('lib/store.ts', store.split('\n')[0], `// zz\n${store.split('\n')[0]}`).picked.size === 0);
}
const money = inArea(AREAS.find((a) => a.name === 'a money path'), testsOf(files), files);
ok(`the money tests are a group of some size (${money.length})`, money.length > 30 && money.length < total * 0.6);
for (const p of ['lib/v4v/keysend-lookup.ts', 'components/boost-modal/index.tsx', 'lib/v4v/streaming.ts']) {
  const r = touch(files.has(p) ? p : 'lib/v4v/boost.ts'); const miss = money.filter((m) => !r.picked.has(m));
  ok(`${p} picks every money test`, !miss.length, `missed: ${miss.join(', ')}`);
}

// ── 4. The map ──
const { scripts } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
for (const [what, map] of Object.entries({ TESTS, NOT_TESTS, CANNOT, KNOWN_RED })) {
  const wrong = Object.keys(map).filter((k) => !scripts[`e2e:${k}`]);
  ok(`${what} names tests that exist`, !wrong.length, wrong.join(', '));
}
// The two sets of docs/testing.md. A name that the runner would skip makes the set smaller, and nobody sees it.
ok('the sets are money and signin, each a handful', Object.keys(SETS).join() === 'money,signin' && Object.values(SETS).every((l) => l.length >= 8 && l.length <= 20));
for (const [name, list] of Object.entries(SETS)) {
  const wrong = list.filter((t, i) => !scripts[`e2e:${t}`] || NOT_TESTS[t] || CANNOT[t] || list.indexOf(t) !== i);
  ok(`the set ${name} names tests that exist and can run, each once`, !wrong.length, wrong.join(', '));
}
ok('every profile that a test asks for exists', Object.values(TESTS).every((t) => !t.profile || PROFILES[t.profile]));
for (const [name, m] of Object.entries(TESTS)) if (m.parts) {
  const src = files.get(testsOf(files).find((x) => x.name === name).script);
  const want = [...new Set([...src.matchAll(m.parts.found)].map((x) => x[1] ?? x[2]))].sort().join(); const have = m.parts.lists.join(',').split(',').sort().join();
  ok(`the parts of ${name} hold each section once`, want.length > 0 && want === have, `the script has ${want}, the map has ${have}`);
}
{
  const every = testsOf(files).map((t) => t.name); const p = plan(every, scripts, false); const run = new Set(p.run.map((t) => t.name));
  ok('each test of package.json is run, or skipped with a reason', run.size + p.skipped.length === Object.keys(scripts).filter((k) => /^e2e:(?!server$)/.test(k)).length && p.skipped.every((s) => s.why));
  ok('a red test is never skipped for being red', Object.keys(KNOWN_RED).every((k) => run.has(k)));

  // No Podcast Index key here (2026-12-27: `all` ran without 90 tests and looked like a full run).
  const wants = every.filter((n) => TESTS[n]?.needs?.includes('pi') && !CANNOT[n] && !NOT_TESTS[n]); const others = every.filter((n) => !wants.includes(n));
  const here = (pi) => ({ ffmpeg: () => '', webkit: () => '', pgbin: () => '', pi: () => pi });
  const skips = plan(wants, scripts, true, here(KEY_AWAY)).skipped;
  ok(`with no key, each test that needs one is left out for the key (${wants.length})`, wants.length > 50 && skips.length === wants.length && skips.every((s) => s.key));
  const two = plan(wants, scripts, true, { ...here(KEY_AWAY), ffmpeg: () => 'no ffmpeg' }).skipped;
  ok('...also one that lacks ffmpeg too, and is named for that', two.every((s) => s.key) && two.some((s) => s.why === 'no ffmpeg'));
  ok('...`all` does not start, and says how to get the key', /^e2e: no run: .*no Podcast Index key/.test(withoutKey('all', skips).stop) && withoutKey('all', skips).stop.includes('.env.local .env.local'));
  const meant = withoutKey('all', skips, true);
  ok('...`all --no-key` starts, and writes no proof file', !meant.stop && !meant.red && meant.noProof.startsWith('e2e: no proof file'));
  const some = withoutKey('only', skips.slice(0, 2));
  ok('...`only` and `changed` run the rest, name what is missing, and are not green', !some.stop && some.red.includes('NOT GREEN') && skips.slice(0, 2).every((s) => some.red.includes(s.name)) && withoutKey('changed', skips.slice(0, 1)).red.includes(skips[0].name));
  const noFfmpeg = plan(SETS.money, scripts, true, { ...here(''), ffmpeg: () => 'no ffmpeg' }).skipped;
  ok('a set with a test left out for any reason is not green, and names it', noFfmpeg.length > 0 && withoutKey('set', noFfmpeg).red.includes(`${noFfmpeg[0].name} (no ffmpeg)`) && withoutKey('set', skips.slice(0, 1)).red.includes(skips[0].name) && withoutKey('only', noFfmpeg).red === '' && withoutKey('set', []).red === '');
  const quiet = (mode, list) => Object.values(withoutKey(mode, list)).every((x) => x === '');
  ok('MUST STILL WORK: with a key, or with a skip for another reason, nothing changes', quiet('all', plan(wants, scripts, true, here('')).skipped) && quiet('only', []) && ['all', 'only', 'changed'].every((m) => quiet(m, plan(others.filter((n) => CANNOT[n] || NOT_TESTS[n]), scripts, true, here(KEY_AWAY)).skipped)));
}

// ── 5. At once. December: New York is UTC-5; in July it is UTC-4. ──
{
  const temp = mkdtempSync(join(tmpdir(), 'e2epick-')); const file = join(temp, 'file'); writeFileSync(file, '');
  const a = workDirs('/w/one/app', temp); const b = workDirs('/w/two/app', temp); const away = join(temp, 'away');
  ok('VIBE_TEMP_DIR: the copies go in a folder of the worktree there', a.used === a.there && a.there.startsWith(join(temp, 'e2e', 'app-')) && a.there.endsWith('.noindex'));
  ok('...and two worktrees of one name do not share it', a.there !== b.there);
  ok('...not set, relative, a file or away: .e2e in the worktree', [undefined, '', 'tmp', file, away].every((t) => workDirs('/w/one/app', t ?? '').used === '/w/one/app/.e2e'));
  ok('...and a disk that is away does not become a folder, but `clean` still knows its place', !existsSync(away) && workDirs('/w/one/app', away).there !== null);
  rmSync(temp, { recursive: true, force: true });
}
{
  const line = (end) => waiterOf(`/usr/bin/lockf -k /tmp/lock /bin/node /w/scripts/browser-tests.mjs --keeper ab12cd /tmp/be-ab12cd-x ${end}`);
  const short = line('short 5000'); const long = line('long 2000'); const plain = waiterOf('/usr/bin/lockf -k /tmp/lock npm run test');
  ok('the lock: a waiter says what it is and when it began', long.kind === 'long' && long.begun === 2000 && short.kind === 'short' && plain.kind === 'short');
  ok('...a long run keeps it while another long run waits', mayHold('long', [long], 9e9, 0) === Infinity);
  ok('...and gives it to a short one after 2 minutes, also with a long one in the line', mayHold('long', [long, short], 0, 0) === 120_000 && mayHold('long', [long, short], 120_001, 0) < 0 && mayHold('long', [plain], 120_001, 0) < 0);
  ok('...a short run gives it to nobody', mayHold('short', [short, long], 9e9, 0) === Infinity && goesFirst('short', [short, long], 3000, 0) === '');
  ok('...a long run that gets it lets a short one go first, for 20 minutes in all', goesFirst('long', [short], 3000, 0) === 'short' && goesFirst('long', [short], 3000, 1_199_999) === 'short' && goesFirst('long', [short], 3000, 1_200_000) === '');
  ok('...after those 20 minutes it keeps the lock to its end, whoever waits', mayHold('long', [short, plain, long], 9e9, 1_200_000) === Infinity);
  ok('...and a second before that it gives way as before', mayHold('long', [short], 120_001, 1_199_000) < 0 && mayHold('long', [short], 0, 1_199_000) === 120_000);
  // A run with a clock of its own: short runs come one after the other and have the lock for 8 minutes each.
  const drive = async (at) => {
    const run = { waited: 0, back: 0 }; const min = 60_000; let clock = 0; let left = 1; let n = 0; const log = [];
    await turns(run, {
      begun: 3000, now: () => clock, rest: async () => {}, say: (l) => log.push(l), open: () => left > 0, kind: () => 'long', who: () => at(log.length),
      take: async () => { if (n++ === 9) throw new Error('it never keeps the lock'); if (n > 1) clock += 8 * min; return { waited: 0, release: async () => {} }; },
      work: async (_, k) => { if (mayHold(k, [short], 3 * min, run.back) === Infinity) { left = 0; log.push('done'); } return true; },
    }).catch((e) => log.push(e.message));
    return { back: run.back / min, log };
  };
  const gone = await drive(() => []); const there = await drive(() => [short]); const older = await drive((n) => (n < 3 ? [long] : []));
  ok('...each time without the lock counts, also when no short run stands there at its end', gone.back === 24 && gone.log.length === 5 && gone.log.at(-1) === 'done', JSON.stringify(gone));
  ok('...and when one stands there each time', there.back === 24 && there.log.at(-1) === 'done', JSON.stringify(there));
  ok('...a turn of an older long run is no part of it', older.back === 24 && older.log.filter((l) => l.includes('began before')).length === 3 && older.log.at(-1) === 'done', JSON.stringify(older));
  const said = whyWait({ keeps: true, parts: 213, of: 236, minutes: 74 });
  ok('...a run that waits for one that keeps it says so in one line, with what is left', /213 of 236 parts left, about 74 minutes/.test(said) && !said.includes('\n'), said);
  ok('...and nothing when that one still gives way, or when nothing is known', [{ keeps: false, parts: 1, of: 2, minutes: 3 }, { keeps: true, parts: '1', of: 2, minutes: 3 }, {}, null].every((x) => whyWait(x) === ''));
  ok('...and a long one that began earlier, never one that began later', goesFirst('long', [long], 3000, 0) === 'older' && goesFirst('long', [long], 1000, 0) === '' && goesFirst('long', [line('long')], 1000, 0) === '');
}
{
  const old = { name: 'be-0a872a-vm9Z8M', born: 0 }; const live = { name: 'be-ab12cd-x1Y2z3', born: 0 }; const now = 3_600_000;
  const lines = ['/bin/node /w/scripts/browser-tests.mjs --keeper ab12cd /tmp/be-ab12cd-x1Y2z3 long 5'];
  ok('a run whose keeper was killed too: the next run deletes its folder', JSON.stringify(deadRuns([old, live], lines, now)) === '[{"mark":"0a872a","dir":"/tmp/be-0a872a-vm9Z8M"}]');
  ok('...never one that just began, nor a folder with another kind of name', deadRuns([{ ...old, born: now - 60_000 }, { name: 'be-mine', born: 0 }, { name: 'be-0a872a-..', born: 0 }], lines, now).length === 0);
}
{
  const here = new URL('./', import.meta.url); const asked = new Set();
  for (const f of readdirSync(here).filter((x) => /^e2e-.*\.mjs$/.test(x))) {
    for (const [, n] of readFileSync(new URL(f, here), 'utf8').matchAll(/process\.env\.([A-Z0-9_]*PORT)\b/g)) asked.add(n);
  }
  const missing = [...asked].filter((n) => !TEST_PORTS.includes(n));
  ok(`every port that a test can be given, it is given (${asked.size})`, asked.size > 4 && !missing.length, missing.join(', '));
}
// The lists can be empty, so these checks bring an entry of their own, and take it out again.
const MADE_UP = 'queue';
const had = [KNOWN_RED[MADE_UP], KNOWN_FIRST[MADE_UP]];
KNOWN_RED[MADE_UP] = 'a fault that is known'; KNOWN_FIRST[MADE_UP] = 'and tall (';
ok('a red test gets a second try alone, one that is red as the known list says does not', triesAgain('heart', 'FAIL x') && Object.keys(KNOWN_RED).every((n) => !triesAgain(n, `FAIL ${[KNOWN_FIRST[n]].flat()[0]} and more`)));
ok('...and one that is red at another check is no known one', triesAgain(MADE_UP, 'FAIL the row and the payment name the same payees') && triesAgain(MADE_UP, 'over its limit of 12 minutes'));
{
  const first = { id: MADE_UP, name: MADE_UP, why: 'over its limit of 12 minutes' }; const known = `FAIL ${KNOWN_FIRST[MADE_UP]}438px)`;
  const both = redLine({ ...first, alone: { why: known } });
  ok('...its line shows the new fault and the log of it, also when the second try ends at the known check', /over its limit.*NEW.*queue\.log\.first\).*alone: FAIL/.test(both) && !both.includes('on the known list:'), both);
  ok('...with no second try it names the one log', redLine(first).endsWith('queue.log)'), redLine(first));
  ok('...and a known one says why it is known', redLine({ ...first, why: known }).includes('[on the known list: '));
}
for (const [i, list] of [KNOWN_RED, KNOWN_FIRST].entries()) { if (had[i] === undefined) delete list[MADE_UP]; else list[MADE_UP] = had[i]; }
ok('...the two lists have the same names', Object.keys(KNOWN_FIRST).sort().join() === Object.keys(KNOWN_RED).sort().join());
const mac = (iso, idleMin) => atOnce({ mac: true, threads: 10, totalMb: 16_384, idleMs: idleMin === null ? null : idleMin * 60_000, now: Date.parse(iso) }).n;
ok('the Ubuntu sandbox (3 CPUs, 9 GB): 1', atOnce({ mac: false, threads: 3, totalMb: 8800, now: 0 }).n === 1);
ok('the laptop space (6 threads, 15 GB): more than 1', atOnce({ mac: false, threads: 6, totalMb: 15_500, now: 0 }).n > 1);
ok('the Mac, nobody there for an hour: 3', mac('2026-12-22T15:00:00Z', 61) === 3);
ok('...on any day and at any hour: Friday 18:00, Sunday 05:00', mac('2026-12-25T23:00:00Z', 61) > 2 && mac('2026-12-27T10:00:00Z', 61) > 2);
ok('...but with the mouse 59 minutes ago: 2', mac('2026-12-22T15:00:00Z', 59) === 2);
ok('...and with no answer about the mouse: 2', mac('2026-12-22T15:00:00Z', null) === 2);
ok('the Mac, Wednesday 15:59: more than 2', mac('2026-12-23T20:59:00Z', 61) > 2);
ok('the Mac, Wednesday 16:00: none', mac('2026-12-23T21:00:00Z', 600) === 0);
ok('the Mac, Thursday 00:59: none', mac('2026-12-24T05:59:00Z', 600) === 0);
ok('the Mac, Thursday 01:00: more than 2', mac('2026-12-24T06:00:00Z', 61) > 2);
ok('the Mac, a Wednesday in July at 16:00: none', mac('2026-07-08T20:00:00Z', 600) === 0);

const room = (memFree, load, cpuFree, away = true, swapMb = 1000, outMb = 0) => macRoom({ memFree, swapMb, outMb, load, cpuFree, away }) === '';
ok('a new test on the Mac: load 10 or less, and 35% of the memory free', room(35, 10, null) && room(35, 10, null, false) && !room(34, 1, 1));
ok('...below 8 GB of swap in use, whatever went out', room(35, 1, 1, true, 8191, 900) && room(35, 1, 1, true, 8191, null));
ok('...from 8 GB with 50% free and less than 100 MB out in 30 s', room(50, 1, 1, true, 8192, 99) && !room(49, 1, 1, true, 8192, 0) && !room(70, 1, 1, true, 8192, 100) && !room(70, 1, 1, true, 8192, null));
ok('...and never from 11 GB, or with no answer about the swap', !room(90, 1, 1, true, 11_264, 0) && !room(90, 1, 1, true, NaN, 0));
ok('a running test gives its memory back only when the Mac is far too full', !macFull({ memFree: 20, swapMb: 11_000 }) && macFull({ memFree: 19, swapMb: 0 }) && macFull({ memFree: 60, swapMb: 11_264 }) && !macFull({ memFree: 60, swapMb: NaN }));
ok('...above load 10 only with 30% of the processor free for 10 s', room(50, 71, 0.65) && !room(50, 71, 0.29) && !room(50, 71, null) && !room(34, 71, 0.65));
ok('...and never above load 10 while Chad is at the Mac', !room(50, 10.1, 0.9, false));

// ── 6. What Podcast Index answered ──
{
  const dir = mkdtempSync(join(tmpdir(), 'bmb-pi-')); const asked = []; let status = 200; let at = Date.now(); let open = 0; let most = 0;
  const real = async (url, init) => { asked.push(`${init?.method ?? 'GET'} ${url} ${init?.body ?? ''}`); most = Math.max(most, ++open); await new Promise((r) => { setTimeout(r, 5); }); open--; return new Response(`{"n":${asked.length}}`, { status, headers: status === 429 ? { 'retry-after': '121' } : {} }); };
  const get = cachedFetch(real, dir, () => at); const PI = 'https://api.podcastindex.org/api/1.0'; const n = async (...a) => (await (await get(...a)).json()).n;
  const headers = { Authorization: 'one' };
  ok('Podcast Index: the same question at the same time and later is asked once', String(await Promise.all([n(`${PI}/podcasts/byfeedid?id=1`, { headers }), n(`${PI}/podcasts/byfeedid?id=1`, { headers: { Authorization: 'two' } })])) === '1,1' && await n(`${PI}/podcasts/byfeedid?id=1`) === 1);
  await Promise.all([2, 3, 4].map((i) => get(`${PI}/podcasts/byfeedid?id=${i}`)));
  ok('...different ones go one at a time', asked.length === 4 && most === 1);
  ok('...another body is another question', await n(`${PI}/podcasts/batch/byguid`, { method: 'POST', body: '["a"]' }) === 5 && await n(`${PI}/podcasts/batch/byguid`, { method: 'POST', body: '["b"]' }) === 6);
  status = 429; const refused = [await get(`${PI}/search?q=x`), await get(`${PI}/search?q=y`)]; status = 200;
  ok('...a 429 reaches the app, and nothing more is asked', refused.every((r) => r.status === 429) && asked.length === 7);
  at += 120_000; await get(`${PI}/search?q=x`);
  ok('...for as long as the refusal said', asked.length === 7 && heldUntil(dir) > at);
  at += 2000;
  ok('...and it is not kept', (await get(`${PI}/search?q=x`)).status === 200 && asked.length === 8);
  status = 400; await get(`${PI}/podcasts/byguid?guid=none`); status = 200;
  ok('...a miss (400) is an answer, and is kept with its status', (await get(`${PI}/podcasts/byguid?guid=none`)).status === 400);
  await n(`${PI}/episodes/live`); at += 11 * 60_000; const before = asked.length; await n(`${PI}/episodes/live`); await n(`${PI}/podcasts/byfeedid?id=1`);
  ok('...the live list is asked again after 10 minutes, a show is not', asked.length === before + 1);
  at += 180 * 60_000; await n(`${PI}/podcasts/byfeedid?id=1`);
  ok('...a show is asked again after 3 hours', asked.length === before + 2);
  at += 200 * 60_000; status = 429; const old = await get(`${PI}/podcasts/byfeedid?id=1`); status = 200;
  ok('...an older answer serves only while Podcast Index refuses', old.status === 200);
  const env = withPiCache(testServerEnv({ NODE_OPTIONS: '--no-warnings' }), dir);
  ok('a server has one preload, which loads the fence', env.NODE_OPTIONS.match(/--import/g).length === 1 && /--no-warnings --import file:\S+\/pi-cache\.mjs$/.test(env.NODE_OPTIONS) && /BMB_TEST_SERVER\) \{\n {2}await import\('\.\/no-public-relays\.mjs'\);/.test(readFileSync('scripts/pi-cache.mjs', 'utf8')) && env.BMB_TEST_SERVER === '1' && env.BMB_PI_CACHE === dir);
  const here = asked.length; await get('http://127.0.0.1:1/api'); await get('http://127.0.0.1:1/api');
  ok('any other host is asked each time', asked.length === here + 2);
  rmSync(dir, { recursive: true, force: true });
}

console.log(failed ? `\n${failed} FAILED` : '\nall ok');
process.exit(failed ? 1 : 0);
