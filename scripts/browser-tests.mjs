// `npm run e2e -- set <money|signin> | only <names> | changed | all`: the one runner of the browser tests (`e2e:*`).
//
//   npm run e2e -- only queue,mutes           these tests, by name
//   npm run e2e -- set money                  the tests of a payment change; `set signin` those of a sign-in change
//   npm run e2e -- changed                    the tests that the change against origin/ui-batch touches
//   npm run e2e -- changed --base <commit>    the same against a commit: a fix after a review round
//   npm run e2e -- all                        every test; no merge needs it
//     --no-key        with `all`: leave out the tests that need the Podcast Index key, on purpose
//   npm run e2e -- clean                      deletes the copies and builds, here and in VIBE_TEMP_DIR
//     --list          prints the tests and why, and runs nothing
//     --at-once <n>   to measure; without it the number comes from the machine (`atOnce`)
//
// It builds each state of the code once, in a copy under .e2e/, or in a folder of its own in
// VIBE_TEMP_DIR when that is set and can be written (`workDirs`) (so an edit during the run, or a
// dev server in the worktree, changes nothing), starts fenced servers from that build, and runs
// a fixed number of tests at a time. One run per machine: the lock is `LOCK`; a long run gives
// it to short ones that wait, for `BACK_MS` in all, never to another long one.
// What it knows about single tests is in browser-tests-map.mjs, how `changed` picks in
// browser-tests-pick.mjs. Exit code: 0 all green; 1 something is red or did not run to its
// end; 3 nothing stayed red, but a test was red first and green alone; 2 no run.
// docs/testing.md, "The test runner".

import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { accessSync, closeSync, constants, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { cpus, freemem, homedir, loadavg, totalmem } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CANNOT, COMMUNITY_PORT, KNOWN_FIRST, KNOWN_RED, NOT_TESTS, PROFILES, SETS, TESTS } from './browser-tests-map.mjs';
import { heldUntil, withPiCache } from './pi-cache.mjs';
import { SENDING_ENV, testServerEnv } from './test-server.mjs';
import { webkitHere } from './webkit.mjs';

const SELF = fileURLToPath(import.meta.url);
const ROOT = resolve(dirname(SELF), '..');
/** Where the copies, the builds and the logs may be: `here`, and `there` in the folder for temporary files that
 *  the machine names (another disk, for example). `there` has the name of the worktree and a mark of its full
 *  path, so two worktrees never share one. `used` is `there` only when that folder exists and can be written:
 *  the runner never makes `temp` itself, because a disk that is away would then become a plain folder. The
 *  machine may delete `there` when nobody used it for some days: the next run makes it again. */
export function workDirs(root, temp = process.env.VIBE_TEMP_DIR) {
  const here = join(root, '.e2e');
  if (!temp || !isAbsolute(temp)) return { here, there: null, used: here };
  // macOS does not index a folder with this end of its name: Spotlight had read 49,945 script files of three builds (2026-12-26).
  const there = join(temp, 'e2e', `${basename(root)}-${createHash('sha256').update(root).digest('hex').slice(0, 8)}.noindex`);
  try { accessSync(temp, constants.W_OK | constants.X_OK); return { here, there, used: statSync(temp).isDirectory() ? there : here }; } catch { return { here, there, used: here }; }
}
const DIRS = workDirs(ROOT);
const WORK = DIRS.used;
/** `WORK` in what a person reads. */
const WORK_NAME = WORK === DIRS.here ? '.e2e' : WORK;
/** Podcast Index's answers, for all worktrees of this machine: it refuses the machine, not a worktree. */
const PI_KEPT = join(homedir(), '.cache', 'boostmebitch-e2e-pi');
const TIMES = join(homedir(), '.cache', 'boostmebitch-e2e-times.json');
const MAC = process.platform === 'darwin';
/** The one lock of the machine for heavy tests. Other repos' agents take the same file. */
const LOCK = process.env.BMB_E2E_LOCK || (MAC ? '/private/tmp/mac-full-suite.lock' : join(homedir(), '.sandbox-heavy.lock'));
const MIN = 60_000;
/** A run with less work left than this is short: a long one lets it go first. */
const SHORT_MS = 10 * MIN;
/** While a short run waits, a long one holds the lock this long at most. Then no test starts, and the running
 *  ones may end within END_MS. One that does not is stopped and runs again in the next turn; that happens to a
 *  test once. */
const HOLD_MS = 2 * MIN;
const END_MS = 2 * MIN;
/** A long run steps back for short ones this long in total. Then it keeps the lock to its end: with short runs
 *  that kept coming, one got 23 of 236 parts done in 2 hours, in turns of 2 minutes (2026-12-27). */
const BACK_MS = 20 * MIN;
/** So often a run that waits looks whether the one with the lock keeps it to its end. */
const ASK_MS = 20_000;
/** With nothing of its own running and no room for a test, a run ends after this. */
const STUCK_MS = 30 * MIN;
/** No new test starts with less free memory than this: a test's Chrome and its share of a server take up to 1 GB. */
const FREE_MB = 1500;
/** The same for the Mac, where the system says it in percent, and where other agents work too. */
const MAC_FREE = 35;
const MAC_LOAD = 10;
/** The free memory alone was not enough: on 2026-12-26 the Mac had 11.8 GB swapped out with 22% "free", and
 *  macOS stopped other agents' jobs. So from 8 GB of swap a new test needs more: half of the memory free, and
 *  next to nothing swapped OUT in the last 30 s. The swap in use alone would stop a run for nothing: macOS
 *  gives it back slowly. Measured the same day: it stood at 8.7 to 9.0 GB for two minutes in which only 83 MB
 *  went out, with up to 61% of the memory free. */
const MAC_SWAP_MB = 8 * 1024;
const SWAPPED_FREE = 50;
const SWAPPED_OUT_MB = 100;
/** Past these the newest running test ends too, and runs again when there is room (`macFull`). */
const FULL_FREE = 20;
const FULL_SWAP_MB = 11 * 1024;
/** A server that no test took again after this ends: the next test of its build starts its own in a second. */
const IDLE_MS = 5000;
/** So many tests that ask Podcast Index run at the same time: a machine that asks much gets 429 for a while,
 *  also for the other agents' tests. Their servers keep its answers (scripts/pi-cache.mjs). The other tests
 *  get a server without the key, so they ask nothing there. */
const PI_TESTS = 3;
const asksPi = (t) => (t.needs ?? []).includes('pi');
const keyOf = (profile, pi) => `${profile}${pi ? ' pi' : ''}`;
const NO_KEY = { PODCAST_INDEX_KEY: '', PODCAST_INDEX_SECRET: '' };
/** The Mac is Chad's until its keyboard and mouse were still for this long. */
const AWAY_MS = 60 * MIN;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const secs = (ms) => `${Math.round(ms / 1000)}s`;

// ── How many at a time, and when ─────────────────────────────────────────────

/** New York's weekday (0 = Sunday) and hour, for the rules about Chad's Mac. */
export function newYork(ms) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: 'numeric', hourCycle: 'h23' }).formatToParts(ms).map((x) => [x.type, x.value]));
  return { day: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday), hour: Number(p.hour) };
}

/**
 * How many tests at a time: `{ n, why }`, and n = 0 for "not now". Decided once, at the start of
 * a run. `idleMs` is how long the Mac's keyboard and mouse are still, null when nothing says so.
 */
/** How many more processes and threads this user may start. A test space sets a limit (1,650 on the
 *  laptop): at the limit Chrome does not fail, its pages just stop (2026-12-26). */
function freeTasks() {
  if (MAC) return Infinity;
  let least = Infinity;
  try {
    let at = join('/sys/fs/cgroup', /^0::(.*)$/m.exec(readFileSync('/proc/self/cgroup', 'utf8'))[1]);
    for (; at.startsWith('/sys/fs/cgroup'); at = dirname(at)) {
      const [max, now] = ['pids.max', 'pids.current'].map((f) => { try { return Number(readFileSync(join(at, f), 'utf8')); } catch { return NaN; } });
      if (max - now < least) least = max - now;
    }
  } catch { /* no limit that we can read */ }
  return least;
}

/** The threads of each process group, now. */
function threadsByGroup() {
  const by = new Map();
  if (!MAC) for (const p of readdirSync('/proc')) if (/^\d+$/.test(p)) {
    try { const f = readFileSync(`/proc/${p}/stat`, 'utf8').split(') ').pop().split(' '); by.set(Number(f[2]), (by.get(Number(f[2])) ?? 0) + Number(f[17])); } catch { /* it ended */ }
  }
  return by;
}

export function atOnce({ mac, threads, totalMb, idleMs = null, now }) {
  if (!mac) {
    if (threads <= 4 || totalMb < 12_000) return { n: 1, why: `${threads} threads and ${Math.round(totalMb / 1024)} GB` };
    return { n: 3, why: `${threads} threads and ${Math.round(totalMb / 1024)} GB` };
  }
  const { day, hour } = newYork(now);
  if ((day === 3 && hour >= 16) || (day === 4 && hour < 1)) return { n: 0, why: 'the Mac runs no test from Wednesday 16:00 to Thursday 01:00 (America/New_York)' };
  if (idleMs === null || idleMs < AWAY_MS) return { n: 2, why: 'the keyboard or the mouse was used in the last hour' };
  return { n: 3, why: 'nobody was at the Mac for an hour' };
}

const ask = (cmd, args) => { const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 5000, maxBuffer: 64 * 2 ** 20 }); return r.status === 0 ? r.stdout : ''; };
function idleMs() {
  const m = /"HIDIdleTime" = (\d+)/.exec(ask('/usr/sbin/ioreg', ['-rd1', '-c', 'IOHIDSystem']));
  return m ? Number(m[1]) / 1e6 : null;
}
const machine = () => ({ mac: MAC, threads: cpus().length, totalMb: totalmem() / 2 ** 20, idleMs: MAC ? idleMs() : null, now: Date.now() });

/** Memory that a new program can have, in MB. */
function freeMb() {
  if (!MAC) return Number(/MemAvailable:\s+(\d+)/.exec(readFileSync('/proc/meminfo', 'utf8'))?.[1] ?? 0) / 1024;
  const t = ask('/usr/bin/vm_stat', []);
  const page = Number(/page size of (\d+)/.exec(t)?.[1] ?? 4096);
  const n = (k) => Number(new RegExp(`${k}:\\s+(\\d+)`).exec(t)?.[1] ?? 0);
  return t ? ((n('Pages free') + n('Pages inactive') + n('Pages speculative') + n('Pages purgeable')) * page) / 2 ** 20 : freemem() / 2 ** 20;
}

/**
 * Why no new test may start on the Mac now, or ''. The load number is an average that falls slowly:
 * one spike put it at 71, and it stood above 10 for minutes with 65 to 71% of the processor free
 * (2026-12-26). So above 10 the free part of the processor in the last 10 s counts, `cpuFree` (0 to 1,
 * null when it is not known). While Chad is at the Mac the load alone decides.
 */
export function macRoom({ memFree, swapMb, outMb, load, cpuFree, away }) {
  if (memFree < MAC_FREE) return `${memFree}% of the memory free, and a new test needs ${MAC_FREE}%`;
  const swap = `${(swapMb / 1024).toFixed(1)} GB of swap in use`;
  if (!(swapMb < FULL_SWAP_MB)) return `${swap}, and no test starts from ${FULL_SWAP_MB / 1024} GB`;
  if (swapMb >= MAC_SWAP_MB && !(memFree >= SWAPPED_FREE && outMb !== null && outMb < SWAPPED_OUT_MB)) return `${swap}: from ${MAC_SWAP_MB / 1024} GB a new test needs ${SWAPPED_FREE}% of the memory free (now ${memFree}%) and less than ${SWAPPED_OUT_MB} MB swapped out in 30 s (now ${outMb === null ? 'not known' : Math.round(outMb)})`;
  if (load <= MAC_LOAD || (away && cpuFree !== null && cpuFree >= 0.3)) return '';
  return `load ${load.toFixed(1)}, and a new test starts at ${MAC_LOAD} or less${away ? `, or with 30% of the processor free for 10 s (now ${cpuFree === null ? 'not known' : `${Math.round(cpuFree * 100)}%`})` : ''}`;
}

/** Is the Mac so full that a running test must give its memory back? */
export const macFull = ({ memFree, swapMb }) => memFree < FULL_FREE || swapMb >= FULL_SWAP_MB;

/** `memFree` in percent, `swapMb` in use, and `outMb`: what went out to swap in the last 30 s, null until
 *  the runner has looked for that long. */
let outs = [];
function macMemory() {
  const now = Date.now(); const vm = ask('/usr/bin/vm_stat', []);
  const mb = Number(/Swapouts:\s+(\d+)/.exec(vm)?.[1] ?? NaN) * Number(/page size of (\d+)/.exec(vm)?.[1] ?? NaN) / 2 ** 20;
  outs = [...outs.filter((x) => now - x.at < 60_000), ...(Number.isNaN(mb) ? [] : [{ at: now, mb }])];
  const old = outs.findLast((x) => now - x.at >= 30_000);
  return {
    memFree: Number(ask('/usr/sbin/sysctl', ['-n', 'kern.memorystatus_level'])) || 0,
    swapMb: Number(/used = ([\d.]+)M/.exec(ask('/usr/sbin/sysctl', ['-n', 'vm.swapusage']))?.[1] ?? NaN),
    outMb: old && !Number.isNaN(mb) ? mb - old.mb : null,
  };
}

/** The part of the processor that was free since the newest look that is 10 s old or more, and not older than `since`. */
let looks = [];
function cpuFree(since) {
  const sum = cpus().reduce((a, { times: t }) => ({ idle: a.idle + t.idle, all: a.all + t.user + t.nice + t.sys + t.irq + t.idle }), { idle: 0, all: 0 });
  const now = Date.now(); looks = [...looks.filter((x) => now - x.at < 30_000), { at: now, ...sum }];
  const old = looks.findLast((x) => now - x.at >= 10_000 && x.at >= since);
  return old ? (sum.idle - old.idle) / (sum.all - old.all) : null;
}

/** Why no new test may start now, or ''. `since` is the last start: what it costs must be in the look. */
function tight(mb, since) {
  if (!MAC) return mb < FREE_MB ? `${Math.round(mb)} MB of memory free, and a new test needs ${FREE_MB}` : '';
  const idle = idleMs();
  return macRoom({ ...macMemory(), load: loadavg()[0], cpuFree: cpuFree(since), away: idle !== null && idle >= AWAY_MS });
}

// ── The keeper: it holds the lock, and cleans up whatever happens to the run ──
//
// `flock <lock> node browser-tests.mjs --keeper <mark> <folder> <short|long>` (`lockf` on a Mac) runs in its own session, with the run's pipe as
// stdin. A waiting keeper is one sleeping `flock` process. When the pipe closes (the run ended,
// crashed, got Ctrl-C or SIGKILL), the keeper stops every process of the run, deletes its
// folders and its database, and ends. Only then is the lock free.

const signal = (pid, sig) => { try { process.kill(pid, sig); } catch { /* gone */ } };

/** null when the list could not be read. Processes that carry the run's mark in their environment, or (with `dir`) its folder in their command line; not this one, nor the `flock` above it. */
function strays(mark, dir) {
  const named = (l) => !!dir && l.includes(dir);
  const own = new Set([process.pid, process.ppid]);
  const out = [];
  if (!MAC) {
    for (const pid of readdirSync('/proc')) {
      if (!/^\d+$/.test(pid) || own.has(Number(pid))) continue;
      try { if (readFileSync(`/proc/${pid}/environ`, 'latin1').includes(mark) || named(readFileSync(`/proc/${pid}/cmdline`, 'latin1'))) out.push(Number(pid)); } catch { /* another user's, or gone */ }
    }
    return out;
  }
  const all = ask('/bin/ps', ['-axEww', '-o', 'pid=,command=']); // 0.7 MB on 2026-12-26: it holds every environment
  if (!all) return null;
  for (const l of all.split('\n')) {
    const pid = Number(/^\s*(\d+)/.exec(l)?.[1]);
    if (pid && !own.has(pid) && (l.includes(mark) || named(l))) out.push(pid);
  }
  return out;
}

/** Stops the process groups and every stray: first asked (a test then closes its Chrome), then forced. */
async function stopAll(groups, mark, dir) {
  for (const g of groups) signal(-g, 'SIGTERM');
  // A `ps` that hangs takes 5 s each time. Each loop has a clock of its own, so the forced kill always comes.
  const asked = Date.now();
  for (let i = 0; i < 40 && Date.now() - asked < 20_000 && strays(mark, dir)?.length !== 0; i++) { if (i === 5) for (const p of strays(mark, dir) ?? []) signal(p, 'SIGTERM'); await sleep(100); }
  for (const g of groups) signal(-g, 'SIGKILL');
  const forced = Date.now();
  for (let i = 0; i < 20 && Date.now() - forced < 20_000; i++) { const left = strays(mark, dir); if (left?.length === 0) return 0; for (const p of left ?? []) signal(p, 'SIGKILL'); await sleep(100); }
  return strays(mark, dir)?.length ?? 'an unknown number of processes: ps gave no list';
}

/** The folders of runs whose keeper is gone too: a tool that kills a whole tree of processes by force kills
 *  both (seen on 2026-12-26: three folders with a database, 420 MB). Ten minutes: a new run makes its folder
 *  a moment before its keeper starts. `dirs` is `[{ name, born }]`, `lines` the command lines of today. */
export const deadRuns = (dirs, lines, now) => dirs.flatMap(({ name, born }) => {
  const mark = /^be-([0-9a-f]{6})-\w{6}$/.exec(name)?.[1];
  return mark && now - born > 10 * MIN && !lines.some((l) => l.includes(` --keeper ${mark} `)) ? [{ mark, dir: `/tmp/${name}` }] : [];
});

async function sweepDead() {
  const dirs = readdirSync('/tmp').filter((n) => n.startsWith('be-')).map((name) => ({ name, s: lstatSync(`/tmp/${name}`) }))
    .filter(({ s }) => s.isDirectory() && s.uid === process.getuid()).map(({ name, s }) => ({ name, born: s.birthtimeMs || s.ctimeMs }));
  if (!dirs.length) return;
  const lines = ask('ps', ['-axww', '-o', 'command=']);
  if (!lines) return; // no list: nobody is known to be dead
  for (const { mark, dir } of deadRuns(dirs, lines.split('\n'), Date.now())) {
    await stopAll(new Set(), `BMB_E2E_RUN=${mark}`); // no folder: a shell that only names it is somebody's work
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    console.error(`e2e: deleted ${dir}, left by a run that was killed`);
  }
}

async function keeper([mark, dir]) {
  const groups = new Set(); let box = null;
  for (const s of ['SIGINT', 'SIGHUP', 'SIGTERM']) process.on(s, () => {}); // only the end of the run ends it
  process.stdout.on('error', () => {});
  try { await sweepDead(); } catch (e) { console.error(`e2e: could not look for old folders: ${e.message}`); }
  process.stdout.write('locked\n');
  for await (const l of createInterface({ input: process.stdin })) {
    const [what, v] = l.split(' ');
    if (what === 'group') groups.add(Number(v));
    if (what === 'done') groups.delete(Number(v));
    if (what === 'box') box = v;
  }
  const left = await stopAll(groups, `BMB_E2E_RUN=${mark}`, dir);
  if (box) spawnSync('docker', ['rm', '-f', box], { stdio: 'ignore' });
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  process.stdout.write(left ? `left ${left}\n` : 'clean\n');
}

/** One that waits for the lock, from its command line: `{ kind, begun }`. A keeper's line ends with both, so
 *  nothing is left to clean up. A waiter that is not this runner (`lockf <lock> npm run ...` of another agent)
 *  counts as short. */
export function waiterOf(line) {
  const m = / --keeper \S+ \S+ (short|long)(?: (\d+))?$/.exec(line.trim());
  return m ? { kind: m[1], begun: m[2] ? Number(m[2]) : Infinity } : { kind: 'short', begun: Infinity };
}

/** How long a run may still hold the lock. Only a long one ends its turn, only for a short one, and only until it
 *  stood back for BACK_MS in all: two long runs that took turns stopped each other's tests every 10 minutes, and
 *  both were slow (2026-12-26). */
export const mayHold = (kind, who, heldMs, backMs) => (kind === 'long' && backMs < BACK_MS && who.some((w) => w.kind === 'short') ? HOLD_MS - heldMs : Infinity);

/** Who goes before a run that just got the lock: '' for nobody. A long run lets a short one go first, for BACK_MS
 *  in all; and a long run that began before it, which gave the lock to a short one and wants to go on. */
export function goesFirst(kind, who, begun, backMs) {
  if (kind !== 'long') return '';
  if (backMs < BACK_MS && who.some((w) => w.kind === 'short')) return 'short';
  return who.some((w) => w.kind === 'long' && w.begun < begun) ? 'older' : '';
}

/**
 * The turns of a run with the lock, until nothing is `open()`. `run` counts: `waited` for the lock in all, and
 * `back`, how long it was without the lock each time after it gave it to a short run. Each of those counts, also
 * when no short run stands there at its end: with short runs one after the other none ever did, and the share
 * was never paid (2026-12-27). An older long run in the line takes its turn in that time too, and it counts as
 * well: the younger one then stood back long enough. `work` is one turn and says whether the run goes on.
 */
export async function turns(run, { begun, open, kind, take, who, work, now = Date.now, rest = () => sleep(3000), say = console.log }) {
  let gave = null; let told = false;
  while (open()) {
    const k = kind(); const lock = await take(k); run.waited += lock.waited;
    if (gave !== null) { run.back += now() - gave; gave = null; }
    const first = goesFirst(k, who(), begun, run.back);
    if (first) {
      say(first === 'short' ? 'e2e: a short run waits: it goes first' : 'e2e: a long run that began before this one waits: it goes on first');
      if (first === 'short') gave = now();
      await lock.release(); await rest(); run.waited += 3000;
      continue;
    }
    if (k === 'long' && !told && run.back >= BACK_MS) { told = true; say(`e2e: short runs went first for ${secs(run.back)} in all: this run keeps the lock to its end now`); }
    let on = false;
    try { on = await work(lock, k); if (on && open()) gave = now(); } finally { await lock.release(); }
    if (!on) break;
    if (gave !== null) say('e2e: a short run waits: it gets the lock now, then this one goes on');
  }
}

/** Who waits for the lock, looked at every 5 s at most. */
let look = { at: 0, who: [] };
function waiting(mark) {
  if (Date.now() - look.at > 5000) look = { at: Date.now(), who: waiters(mark) };
  return look.who;
}
const waiters = (mark) => lockLines(false).filter((l) => !l.includes(` --keeper ${mark} `)).map(waiterOf);

/** The command lines of the one that holds the lock (`held`), or of the ones that wait for it. */
function lockLines(held) {
  if (!existsSync(LOCK)) return [];
  if (MAC) {
    // `lockf` waits inside its open of the file, so `lsof` names only the one that holds it.
    const holds = new Set(ask('/usr/sbin/lsof', ['-t', LOCK]).split('\n').filter(Boolean));
    return ask('/bin/ps', ['-axo', 'pid=,command=']).split('\n').map((l) => /^\s*(\d+)\s+(\S*lockf\s.*)$/.exec(l))
      .filter((m) => m && holds.has(m[1]) === held && m[2].includes(LOCK.replace(/^\/private/, ''))).map((m) => m[2]);
  }
  const ino = statSync(LOCK).ino;
  return readFileSync('/proc/locks', 'utf8').split('\n').filter((l) => l.includes('->') !== held && l.includes(`:${ino} `))
    .map((l) => { try { return readFileSync(`/proc/${/(?:READ|WRITE)\s+(\d+)/.exec(l)[1]}/cmdline`, 'utf8').split('\0').join(' ').trim(); } catch { return ''; } });
}

/** What a run that waits says about the one with the lock, from that one's `left.json`: '' when it still lets
 *  short runs go first, or when nothing is known. */
export function whyWait(left) {
  if (left?.keeps !== true || ![left.parts, left.of, left.minutes].every(Number.isFinite)) return '';
  return `e2e: the long run with the lock let short runs go first for ${BACK_MS / MIN} minutes, so it keeps the lock to its end now: ${left.parts} of ${left.of} parts left, about ${left.minutes} minutes. Another machine may be free sooner.`;
}
function askHolder() {
  for (const l of lockLines(true)) {
    const dir = / --keeper (\w+) (\/tmp\/be-\1-\w+) /.exec(l)?.[2];
    try { if (dir) return whyWait(JSON.parse(readFileSync(join(dir, 'left.json'), 'utf8'))); } catch { /* it has no lock yet, or writes the file now */ }
  }
  return '';
}

async function takeLock(mark, dir, kind, begun) {
  if (!existsSync(LOCK)) closeSync(openSync(LOCK, 'a'));
  const cmd = MAC ? ['/usr/bin/lockf', '-k', LOCK] : ['flock', '-o', LOCK];
  const child = spawn(cmd[0], [...cmd.slice(1), process.execPath, SELF, '--keeper', mark, dir, kind, String(begun)], { detached: true, stdio: ['pipe', 'pipe', 'inherit'], env: { ...process.env, NODE_OPTIONS: '' } });
  child.stdin.on('error', () => {});
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const ended = new Promise((r) => { child.on('exit', () => r(null)); child.on('error', (e) => { console.error(`e2e: no lock: ${e.message}`); r(null); }); });
  const first = lines.next();
  const since = Date.now(); let asking;
  // A run that is stopped while it waits leaves no waiter in the line behind it. (After kill -9
  // the waiter stays, gets the lock once, sees that its run is gone, cleans and lets go.)
  const giveUp = () => { signal(-child.pid, 'SIGTERM'); rmSync(dir, { recursive: true, force: true }); };
  process.once('exit', giveUp);
  if (!(await Promise.race([first.then(() => true), sleep(700).then(() => false), ended.then(() => true)]))) {
    console.log(`e2e: another run holds ${LOCK}. This one waits for it.`);
    const say = () => { const why = askHolder(); if (why) { console.log(why); clearInterval(asking); } };
    asking = setInterval(say, ASK_MS); say();
  }
  const got = await Promise.race([first, ended]);
  clearInterval(asking);
  process.off('exit', giveUp);
  if (got?.value !== 'locked') throw new Error('could not take the machine lock');
  if (Date.now() - since > 700) console.log(`e2e: got the lock after ${secs(Date.now() - since)}`);
  return {
    at: Date.now(), waited: Date.now() - since,
    say: (l) => child.stdin.write(`${l}\n`),
    /** Everything of this run is stopped and deleted when this returns. */
    async release() { child.stdin.end(); const l = await lines.next(); await ended; if (l.value !== 'clean') console.log(`e2e: the clean-up says: ${l.value ?? 'nothing'}`); },
  };
}

// ── The copy and the build ───────────────────────────────────────────────────

const gitLines = (args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 256 * 2 ** 20 }).split('\n').filter(Boolean);
const NOT_BUILT = /^(scripts|docs|android|services|brand|\.github|\.claude)\/|^[^/]+\.(md|sh|yaml)$/;

/** The files of the working tree, read once at the start: `{ files: Map path -> Buffer, tree, code }`. */
function snapshot() {
  const files = new Map();
  for (const f of gitLines(['ls-files', '-co', '--exclude-standard'])) { const p = join(ROOT, f); if (existsSync(p) && lstatSync(p).isFile()) files.set(f, readFileSync(p)); }
  const hash = (list) => { const h = createHash('sha256'); for (const f of list) h.update(f).update('\0').update(files.get(f)).update('\0'); return h.digest('hex').slice(0, 16); };
  const names = [...files.keys()].sort();
  // Only that the file is there and when it changed: its values are never read here.
  const local = existsSync(join(ROOT, '.env.local')) ? String(statSync(join(ROOT, '.env.local')).mtimeMs) : '';
  return { files, tree: hash(names), code: hash(names.filter((f) => !NOT_BUILT.test(f) || f === 'scripts/no-public-relays.mjs')) + local };
}

/** Makes `.e2e/<profile>/` equal to the snapshot. What is not in it (`.next`) stays. A dev server's copy never goes
 *  to the other disk: next dev names a file after its path to `node_modules`, and cuts a long name. From there Spark's
 *  file was `..._node_modules_buil-7c68af.js`, and `iosapp` could neither see nor block it (2026-12-26). */
function syncCopy(snap, profile) {
  const dir = join(PROFILES[profile].dev ? DIRS.here : WORK, profile);
  mkdirSync(dir, { recursive: true });
  const listFile = join(dir, '.e2e-files');
  for (const f of existsSync(listFile) ? JSON.parse(readFileSync(listFile, 'utf8')) : []) if (!snap.files.has(f)) rmSync(join(dir, f), { force: true });
  for (const [f, body] of snap.files) {
    const to = join(dir, f);
    if (existsSync(to) && readFileSync(to).equals(body)) continue;
    mkdirSync(dirname(to), { recursive: true });
    writeFileSync(to, body);
  }
  writeFileSync(listFile, JSON.stringify([...snap.files.keys()]));
  for (const l of ['node_modules', '.env.local']) {
    const to = join(dir, l); const from = join(ROOT, l);
    let old = null; try { old = readlinkSync(to); } catch { /* no link yet */ }
    if (old === from && existsSync(from)) continue;
    rmSync(to, { force: true });
    if (existsSync(from)) symlinkSync(from, to);
  }
  return dir;
}

// ── One run ──────────────────────────────────────────────────────────────────

const isFree = (p) => new Promise((r) => { const s = createServer().once('error', () => r(false)); s.listen(p, '127.0.0.1', () => s.close(() => r(true))); });

/** Every port that a test opens itself. One that is not here keeps its own fixed number, and a server of the run can
 *  have that: `latesplits` died on 4011 (2026-12-26). */
export const TEST_PORTS = ['AUDIO_PORT', 'MEDIA_PORT', 'HOST_PORT', 'E2E_PORT', 'E2E_CDN_PORT', 'BUDDY_PORT'];

class Run {
  constructor(tests, n) {
    this.id = randomBytes(3).toString('hex');
    this.dir = mkdtempSync(`/tmp/be-${this.id}-`); // short: a socket path in it may hold 104 characters
    this.siteKey = randomBytes(32).toString('hex');
    this.n = n;
    this.nextPort = 4000;
    ({ ms: this.times = {}, tasks: this.tasks = {} } = existsSync(TIMES) ? JSON.parse(readFileSync(TIMES, 'utf8')) : {});
    this.running = new Map();
    this.waited = 0; this.back = 0; // `turns`
    this.tests = tests;
    this.results = [];
    this.peak = 0;
    this.given = new Set();
    this.empty = { load: 0, memory: 0 }; // how long a free place stayed empty for it
    this.builds = {};
  }

  /** A port from 4000 to 4077 that nothing listens on and that no other test has. `mine` collects it for `test`,
   *  which gives it back at its end: a test can take minutes until it opens a port that it was given. */
  async port(mine = []) {
    for (let i = 0; i < COMMUNITY_PORT - 4000; i++) {
      const p = this.nextPort; this.nextPort = p + 1 >= COMMUNITY_PORT ? 4000 : p + 1;
      if (p === 4045 || this.given.has(p)) continue; // browsers and Next refuse 4045
      this.given.add(p);
      if (await isFree(p)) { mine.push(p); return p; }
      this.given.delete(p);
    }
    throw new Error('no free port from 4000 to 4077');
  }

  /** Two `next dev` in one copy write over each other's `.next`: the idle ones of this copy end first. */
  async alone(profile) {
    if (!PROFILES[profile].dev) return;
    const idle = this.servers.filter((x) => !x.busy && x.profile === profile);
    this.servers = this.servers.filter((x) => !idle.includes(x));
    await Promise.all(idle.map((x) => this.stop(x.child)));
  }

  /** How long a test takes: as it did the last time on this machine, else a guess. */
  long(t) { return this.times[t.id] ?? (t.minutes ?? 1) * 40_000; }

  /** 'short' when what is left takes a few minutes, else 'long'. */
  kind(left) { return this.work(left) < SHORT_MS ? 'short' : 'long'; }
  work(left) { return left.reduce((sum, t) => sum + this.long(t), 0) / this.n; }

  turn() { return mayHold(this.lock.kind, waiting(this.id), Date.now() - this.lock.at, this.back); }

  /** For the runs that wait (`whyWait`). The folder goes with the lock, so nobody reads an old one. */
  tell(left) {
    writeFileSync(join(this.dir, 'left.json'), JSON.stringify({ keeps: this.lock.kind === 'long' && this.back >= BACK_MS, parts: left.length, of: this.tests.length, minutes: Math.ceil(this.work(left) / MIN) }));
  }

  /** The processes and threads that a test needs at its peak: as the last time, else a guess. */
  need(t) { return this.tasks[t.id] ?? (t.none ? 40 : 40 + 170 * (t.chromes ?? 1)); }

  /** Is there room for one more test, with what the running ones still take? */
  roomFor(t) {
    const by = threadsByGroup(); let owed = 0;
    for (const [x, pid] of this.running) { const now = by.get(pid) ?? 0; x.tasks = Math.max(x.tasks ?? 0, now); owed += Math.max(0, this.need(x) - now); }
    const free = freeTasks(); this.leastTasks = Math.min(this.leastTasks ?? Infinity, free);
    return !t || free - owed >= this.need(t) + 60;
  }

  /** A process of the run, in a group of its own that the keeper knows. */
  start(cmd, args, { cwd, env, log }) {
    const out = openSync(log, 'a');
    // While Chad is at the Mac, all of it runs behind his apps. (`local-only.sh` does that by itself.)
    if (this.giveWay && cmd !== this.wrap[0]) { args = [cmd, ...args]; cmd = this.giveWay; }
    const child = spawn(cmd, args, { cwd, env: { ...env, BMB_E2E_RUN: this.id }, detached: true, stdio: ['ignore', out, out] });
    closeSync(out);
    child.on('error', () => {});
    if (child.pid) this.lock.say(`group ${child.pid}`);
    child.ended = new Promise((r) => { child.on('exit', (code, sig) => r({ code, sig })); child.on('error', (e) => r({ code: null, sig: e.message })); });
    return child;
  }

  async stop(child) {
    if (!child?.pid) return;
    signal(-child.pid, 'SIGTERM');
    await Promise.race([child.ended, sleep(6000)]);
    signal(-child.pid, 'SIGKILL');
    await child.ended;
    this.lock.say(`done ${child.pid}`);
  }

  async values(env, extra, cwd) {
    const out = {};
    for (const [k, v] of Object.entries(env)) {
      const cmd = /^\$\((.+)\)$/.exec(v)?.[1];
      out[k] = cmd ? execFileSync('sh', ['-c', `${cmd} | tail -1`], { cwd, encoding: 'utf8' }).trim() : v.replace('$SITE_KEY', extra.siteKey);
    }
    return out;
  }

  async build(name, snap) {
    const profile = PROFILES[name];
    const cwd = syncCopy(snap, name);
    const env = await this.values(profile.env, { siteKey: '' }, cwd);
    const key = createHash('sha256').update(snap.code).update(JSON.stringify([env, Object.entries(process.env).filter(([k]) => k.startsWith('NEXT_PUBLIC_')).sort()])).update(profile.dev ? 'dev' : 'build').digest('hex').slice(0, 16);
    const ready = () => { this.builds[name] = { cwd, env }; };
    const stamp = join(cwd, '.e2e-build');
    if (existsSync(stamp) && readFileSync(stamp, 'utf8') === key) { ready(); if (!profile.dev && !this.results.length) console.log(`build ${name}: the same code as last time, not built again`); return; }
    rmSync(stamp, { force: true });
    if (profile.dev) { rmSync(join(cwd, '.next'), { recursive: true, force: true }); writeFileSync(stamp, key); ready(); return; }
    const t0 = Date.now(); const log = join(WORK, `build-${name}.log`);
    writeFileSync(log, '');
    const child = this.start(process.execPath, ['node_modules/next/dist/bin/next', 'build', '--no-lint'], { cwd, log, env: { ...testServerEnv({ ...process.env, ...env }), NODE_ENV: 'production' } });
    const { code } = await child.ended; this.lock.say(`done ${child.pid}`);
    if (code !== 0) { console.log(readFileSync(log, 'utf8').split('\n').slice(-30).join('\n')); throw new Error(`the build "${name}" failed (${log})`); }
    // 760 of the 790 MB, and only the next build reads it: it stays on the disk that the machine gave for such
    // files, never in the worktree.
    if (WORK === DIRS.here) rmSync(join(cwd, '.next/cache'), { recursive: true, force: true });
    writeFileSync(stamp, key); ready();
    console.log(`build ${name}: ${secs(Date.now() - t0)}`);
  }

  async server(name, port, extra = {}) {
    const { cwd, env } = this.builds[name]; const dev = PROFILES[name].dev;
    const log = join(this.dir, `server-${port}-${randomBytes(2).toString('hex')}.log`);
    const child = this.start(process.execPath, ['node_modules/next/dist/bin/next', dev ? 'dev' : 'start', '-p', String(port), '-H', '127.0.0.1'], { cwd, log, env: withPiCache(testServerEnv({ ...process.env, NODE_ENV: dev ? 'development' : 'production', ...env, ...extra }), PI_KEPT) });
    child.log = log; child.port = port;
    let over = false; child.ended.then(() => { over = true; });
    for (let i = 0; i < 300; i++) {
      if (over) break;
      try { const r = await fetch(`http://127.0.0.1:${port}/robots.txt`, { signal: AbortSignal.timeout(dev ? 60_000 : 5000) }); await r.arrayBuffer(); return child; } catch { await sleep(200); }
    }
    const said = readFileSync(log, 'utf8').slice(-800);
    await this.stop(child);
    throw new Error(`the server "${name}" did not start: ${said}`);
  }

  /** Ends each server that no test uses: at once when no test is left for it or when there is no room
   *  (`full`), else after a few seconds in which the next test may take it. */
  sweep(left, full) {
    const over = this.servers.filter((x) => !x.busy && (full || Date.now() - x.since > IDLE_MS || !left.some((t) => x.key === keyOf(t.profile, asksPi(t)))));
    this.servers = this.servers.filter((x) => !over.includes(x));
    return Promise.all(over.map((x) => this.stop(x.child)));
  }

  /** A server of this build that no test uses now: they share, one test at a time, so that a red one names
   *  its own server's words. */
  async borrow(profile, pi) {
    const key = keyOf(profile, pi);
    // One that a test brought down is not lent again.
    this.servers = this.servers.filter((x) => x.busy || (x.child.exitCode === null && x.child.signalCode === null));
    let one = this.servers.find((x) => !x.busy && x.key === key);
    if (one) { one.busy = true; return one; }
    await this.alone(profile);
    one = { key, profile, busy: true, child: { exitCode: null, signalCode: null } }; this.servers.push(one);
    const mine = [];
    try { one.child = await this.server(profile, await this.port(mine), pi ? {} : NO_KEY); } catch (e) { this.servers.splice(this.servers.indexOf(one), 1); throw e; } finally { for (const p of mine) this.given.delete(p); }
    return one;
  }

  /** The Postgres of this run: started once, also when two tests ask at the same moment. The programs of
   *  this machine when it has them (a Mac: no virtual machine for one database), else a container. */
  async startPostgres() {
    const { default: pg } = await import('pg');
    this.pgword = randomBytes(12).toString('hex'); // of this run only: other programs of this machine reach the port too
    const at = (port) => async (db, sql) => { const c = new pg.Client({ connectionString: `postgres://postgres:${this.pgword}@localhost:${port}/${db}` }); c.on('error', () => {}); await c.connect(); try { await c.query(sql); } finally { await c.end(); } };
    if (PG_BIN) {
      const data = join(this.dir, 'pg'); const log = join(this.dir, 'pg.log'); const port = await this.port();
      const env = { ...process.env, LC_ALL: 'C' };
      const word = join(this.dir, 'pg.pw'); writeFileSync(word, this.pgword, { mode: 0o600 });
      execFileSync(join(PG_BIN, 'initdb'), ['-D', data, '-U', 'postgres', '-A', 'scram-sha-256', `--pwfile=${word}`, '-E', 'UTF8', '--no-sync'], { stdio: 'ignore', env });
      this.start(join(PG_BIN, 'postgres'), ['-D', data, '-p', String(port), '-c', 'listen_addresses=localhost', '-c', 'unix_socket_directories=', '-c', 'fsync=off', '-c', 'shared_buffers=32MB'], { cwd: this.dir, env, log });
      const query = at(port);
      for (let i = 0; i < 100; i++) { try { await query('postgres', 'select 1'); return { port, query }; } catch { await sleep(200); } }
      throw new Error(`the Postgres of this run did not start: ${readFileSync(log, 'utf8').slice(-300)}`);
    }
    const box = `bmb-e2e-${this.id}`;
    this.lock.say(`box ${box}`);
    const docker = (...args) => { const r = spawnSync('docker', args, { encoding: 'utf8' }); if (r.status !== 0) throw new Error(`no Postgres: ${r.stderr.trim().split('\n')[0]}`); return r.stdout; };
    docker('run', '--rm', '-d', '--name', box, '--memory', '512m', '--cpus', '1', '-e', `POSTGRES_PASSWORD=${this.pgword}`, '-p', '127.0.0.1::5432', 'postgres:17-alpine');
    const port = Number(/:(\d+)\s*$/.exec(docker('port', box, '5432/tcp').trim())[1]);
    const query = at(port);
    // The image starts the server twice: the first one, for its set-up, answers no TCP.
    for (let i = 0; i < 100; i++) { try { await query('postgres', 'select 1'); return { port, query }; } catch { await sleep(300); } }
    throw new Error('the Postgres of this run did not start');
  }

  /** An empty database with the schema, for one test. */
  async database(test) {
    const { port, query } = await (this.pg ??= this.startPostgres());
    const name = `t_${test.name.replace(/\W/g, '_')}_${randomBytes(2).toString('hex')}`.toLowerCase();
    await query('postgres', `create database ${name}`);
    await query(name, readFileSync(join(ROOT, 'scripts/community-schema.sql'), 'utf8'));
    return `postgres://postgres:${this.pgword}@localhost:${port}/${name}`;
  }

  /** Runs one test to its end: `{ ok, ms, why, log }`. */
  async test(t) {
    const tmp = join(this.dir, `${this.results.length}${randomBytes(2).toString('hex')}`); mkdirSync(tmp);
    const log = join(WORK, 'logs', `${t.id.replace(' ', '-')}.log`); writeFileSync(log, '');
    const t0 = Date.now(); let own = null; let why = ''; let back = false; let late = false; let lent = null; const ports = [];
    try {
      const extra = { siteKey: this.siteKey }; const cwd = this.builds[t.profile].cwd;
      const db = t.db ? await this.database(t) : null;
      let port = null;
      if (!t.none) {
        if (t.db || t.server) {
          await this.alone(t.profile);
          port = t.feed ? COMMUNITY_PORT : await this.port(ports);
          own = await this.server(t.profile, port, { ...(asksPi(t) ? {} : NO_KEY), ...(await this.values(t.server ?? {}, extra, cwd)), ...(db ? { COMMUNITY_DB_URL: db } : {}) });
        } else {
          lent = await this.borrow(t.profile, asksPi(t)); port = lent.child.port;
        }
      }
      const server = own ?? lent?.child ?? null; const from = server ? statSync(server.log).size : 0;
      const url = port === COMMUNITY_PORT ? `http://localhost:${port}` : `http://127.0.0.1:${port}`;
      const env = {
        ...process.env, TMPDIR: tmp, ...this.chrome,
        ...(port ? { APP_URL: url, BMB_APP: url, E2E_APP: url } : {}),
        ...(db ? { COMMUNITY_DB_URL: db } : {}),
        ...(own ? { SERVER_LOG: own.log } : {}),
        ...(PG_BIN ? { PG_BIN } : {}),
        ...(await this.values(t.env ?? {}, extra, cwd)),
      };
      for (const k of TEST_PORTS) { let p = await this.port(ports); if (k === 'E2E_PORT') for (let q; (q = await this.port(ports)) !== p + 1;) p = q; env[k] = String(p); } // a test takes the port after E2E_PORT too
      // The command of package.json itself, so its own flags count here too.
      const line = `exec ${t.command.replace(/^node /, `"${process.execPath}" `)} ${(t.args ?? '').replace('$APP_URL', url)}`;
      const [cmd, ...args] = [...this.wrap.map((x) => (x === '--test' && t.reads ? '--read' : x)), 'sh', '-c', line];
      const child = this.start(cmd, args, { cwd, env, log }); this.running.set(t, child.pid);
      const limit = (t.minutes ?? 6) * MIN;
      const end = await Promise.race([child.ended, sleep(limit).then(() => null), new Promise((r) => { t.putBack = () => { t.wasBack = true; r('back'); }; })]);
      delete t.putBack; // it was for this process; the next run of the test makes its own
      if (end === 'back') back = true;
      else if (!end) why = `over its limit of ${t.minutes ?? 6} minutes`;
      else if (end.code !== 0) why = lastWords(readFileSync(log, 'utf8')) || `exit ${end.code ?? end.sig}`;
      if (why && readFileSync(log, 'utf8').includes('no more processes or threads')) why += '  [no more processes or threads on this machine]';
      const said = server ? readFileSync(server.log).subarray(from).toString() : '';
      if (why && server) {
        writeFileSync(log, `${readFileSync(log, 'utf8')}\n--- the app server, during this test ---\n${said}`);
        // Podcast Index had enough of this key for a moment, so the test saw an app with no data.
        if (/PI 429/.test(said)) { why += '  [Podcast Index answered 429, too many requests]'; if (asksPi(t) && (t.limited = (t.limited ?? 0) + 1) <= 2) late = true; }
        if (/Missing PODCAST_INDEX_KEY/.test(said)) why += `  [the server asked Podcast Index and had no key${asksPi(t) ? '' : ": if the test needs it, give it needs: ['pi'] in browser-tests-map.mjs"}]`;
      }
      await this.stop(child);
      for (const p of strays('\0none\0', tmp) ?? []) signal(p, 'SIGKILL');
    } catch (e) { why = `the runner: ${e.message}`; } finally { await this.stop(own); if (lent) { lent.busy = false; lent.since = Date.now(); } for (const p of ports) this.given.delete(p); }
    this.running.delete(t);
    rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
    return { ok: !why, back, late, ms: Date.now() - t0, why, log };
  }

  /**
   * Runs `queue` with `n` at a time until it is empty, or until another run should have the lock.
   * The tests of a build that is ready run while the next build is made; a build takes the place of two.
   */
  async pool(queue, n, onEnd, toBuild = [], snap = null) {
    const busy = new Set(); let building = 0; let broken = null; const lanes = new Set(); let yielded = false; let started = 0; let still = 0; let said = 0; let full = 0; let was = Date.now();
    while (queue.length || busy.size) {
      if (this.stopped || broken) break;
      yielded ||= queue.length > 0 && this.turn() < 0;
      if (yielded && !busy.size) break;
      if (yielded && this.turn() < -END_MS) for (const t of this.running.keys()) if (t.putBack && !t.wasBack) { console.log(`e2e: ${t.id} ends now and runs again later, because a short run waits`); t.putBack(); }
      this.roomFor(null);
      const mb = freeMb(); this.peak = Math.max(this.peak, this.startMb - mb);
      let cap = n;
      if (MAC) { const now = atOnce(machine()); if (now.n === 0) { this.stopped = now.why; for (const t of this.running.keys()) t.putBack?.(); continue; } if (now.n < this.most) cap = Math.min(n, now.n); } // Chad came back
      if (MAC && Date.now() - full > 10_000 && this.running.size && macFull(macMemory())) {
        full = Date.now(); // one, then a look at what it gave back
        const newest = [...this.running.keys()].filter((t) => t.putBack && (t.backs ?? 0) < 3).at(-1);
        if (newest) { newest.backs = (newest.backs ?? 0) + 1; console.log(`e2e: ${newest.id} ends now and runs again later: the memory of this Mac is full`); newest.putBack(); }
      }
      if (busy.size) still = 0; else still ||= Date.now();
      // One start every 2 s: at its start a Chrome takes the most, and then its need is counted.
      const may = !yielded && (toBuild.length > 0 || queue.length > 0) && Date.now() - started >= 2000;
      const no = may ? tight(mb, started) : '';
      void this.sweep(queue, !!no && !/^load/.test(no));
      const reason = /^load/.test(no) ? 'load' : no ? 'memory' : ''; const gone = Date.now() - was;
      was = Date.now(); if (reason && busy.size - (building ? 1 : 0) + building < cap) this.empty[reason] += gone;
      if (no && Date.now() - said > 5 * MIN) { console.log(`e2e: no new test now: ${no}`); said = Date.now(); }
      if (still && Date.now() - still > STUCK_MS) { this.stopped = `no room for a test for ${STUCK_MS / MIN} minutes: ${no || 'not enough memory, processes or threads'}`; continue; }
      if (may && !no && toBuild.length && !building && mb >= 2 * FREE_MB) {
        const name = toBuild.shift(); building = n >= 3 ? 2 : 1; started = Date.now();
        const job = this.build(name, snap).catch((e) => { broken = e; }).then(() => { busy.delete(job); building = 0; });
        busy.add(job);
        continue;
      }
      if (may && !no && queue.length && busy.size - (building ? 1 : 0) + building < cap) {
        // While a short run waits, nothing starts that would end long after its turn.
        const room = this.turn() + MIN;
        const askers = [...this.running.keys()].filter(asksPi).length;
        const i = queue.findIndex((t) => this.builds[t.profile] && !lanes.has(t.lane) && (!asksPi(t) || (askers < PI_TESTS && Date.now() >= heldUntil(PI_KEPT))) && (!busy.size || (this.long(t) <= room && this.roomFor(t))));
        if (i >= 0) {
          const [t] = queue.splice(i, 1); if (t.lane) lanes.add(t.lane);
          this.running.set(t, 0);
          started = Date.now();
          const job = this.test(t).then((r) => { busy.delete(job); lanes.delete(t.lane); if (r.back) queue.unshift(t); else if (r.late) { queue.push(t); console.log(`e2e: ${t.id} runs again at the end: Podcast Index answered 429, too many requests`); } else onEnd(t, r); });
          busy.add(job);
          continue;
        }
      }
      await Promise.race([...busy, sleep(1000)]);
    }
    await Promise.all(busy);
    if (broken) throw broken;
    return yielded;
  }

  async all(snap) {
    // An answer of yesterday serves nobody.
    for (const f of existsSync(PI_KEPT) ? readdirSync(PI_KEPT) : []) if (Date.now() - statSync(join(PI_KEPT, f)).mtimeMs > 24 * 60 * MIN) rmSync(join(PI_KEPT, f), { force: true });
    mkdirSync(join(WORK, 'logs'), { recursive: true }); mkdirSync(dirname(TIMES), { recursive: true });
    let queue = [...this.tests].sort((a, b) => this.long(b) - this.long(a)); let again = []; let alone = false; let done = 0;
    const t0 = Date.now();
    const left = () => [...queue, ...again, ...this.running.keys()];
    const onEnd = (t, r) => { record(t, r); this.tell(left()); };
    const record = (t, r) => {
      this.times[t.id] = r.ok || !this.times[t.id] ? r.ms : this.times[t.id];
      if (t.tasks) this.tasks[t.id] = Math.max(t.tasks, r.ok ? 0 : this.tasks[t.id] ?? 0);
      writeFileSync(TIMES, JSON.stringify({ ms: this.times, tasks: this.tasks }, null, 1));
      if (alone) { const first = this.results.find((x) => x.id === t.id); Object.assign(first, { state: r.ok ? 'flaky' : 'red', alone: r }); console.log(`${r.ok ? 'GREEN ALONE' : 'RED AGAIN'} ${t.id} ${secs(r.ms)}${r.ok ? '' : `: ${r.why}`}`); return; }
      this.results.push({ id: t.id, name: t.name, state: r.ok ? 'pass' : 'red', ms: r.ms, why: r.why });
      if (!r.ok && triesAgain(t.name, r.why)) { again.push(t); writeFileSync(`${r.log}.first`, readFileSync(r.log)); }
      console.log(`${r.ok ? 'PASS' : 'RED '} ${t.id} ${secs(r.ms)}  [${++done}/${this.tests.length}, ${secs(Date.now() - t0 - this.waited)}]${r.ok ? '' : `  ${r.why}`}`);
    };
    const profiles = [...new Set(this.tests.map((t) => t.profile))];
    const work = async (lock, kind) => {
      this.lock = lock; lock.kind = kind;
      mkdirSync(this.dir, { recursive: true, mode: 0o700 }); this.pg = null; this.servers = [];
      this.tell(left());
      this.startMb = freeMb();
      utimesSync(WORK, new Date(), new Date()); // in use: the machine cleans that place by age
      const mark = join(WORK, '.tree'); const now = existsSync(mark) ? readFileSync(mark, 'utf8') : '';
      if (this.held && now !== snap.tree) throw new Error(`another run in this worktree changed ${WORK_NAME}/ while this one waited for the lock: start it again`);
      writeFileSync(mark, snap.tree); this.held = true;
      // What holds the most tests is built first. A copy is looked at again after each wait for the lock.
      const open = (p) => [...queue, ...again].filter((t) => t.profile === p).length;
      this.builds = {};
      const yielded = await this.pool(queue, this.n, onEnd, profiles.filter(open).sort((x, y) => open(y) - open(x)), snap);
      if (!yielded && !queue.length && again.length && !this.stopped) {
        alone = true;
        for (const p of new Set(again.map((t) => t.profile))) if (!this.builds[p]) await this.build(p, snap);
        await this.pool(again, 1, onEnd);
        alone = false;
      }
      return !this.stopped;
    };
    await turns(this, {
      begun: t0, work, open: () => queue.length + again.length > 0, kind: () => this.kind([...queue, ...again]),
      take: async (kind) => { const lock = await takeLock(this.id, this.dir, kind, t0); look.at = 0; return lock; }, who: () => waiting(this.id),
    });
    this.left = queue; this.ms = Date.now() - t0 - this.waited;
  }
}

/** The line of a test's output that says best what went wrong. */
function lastWords(text) {
  const l = text.split('\n').map((x) => x.trim()).filter(Boolean);
  const bad = l.filter((x) => /^(FAIL|✗|✘|not ok|×)|\bFAIL\b/.test(x));
  return (bad[0] ?? l.at(-1) ?? '').slice(0, 160) + (bad.length > 1 ? ` (+${bad.length - 1} more)` : '');
}

// ── What this machine has ────────────────────────────────────────────────────

const has = (cmd) => (process.env.PATH ?? '').split(delimiter).some((d) => existsSync(join(d, cmd)));
export const KEY_AWAY = 'needs a Podcast Index key (.env.local), and this machine has none';
const HAVE = {
  ffmpeg: () => (has('ffmpeg') ? '' : 'needs ffmpeg, which is not on this machine'),
  pi: () => (existsSync(join(ROOT, '.env.local')) || process.env.PODCAST_INDEX_KEY ? '' : KEY_AWAY),
  webkit: () => (webkitHere() ? '' : 'needs playwright-core and its WebKit, which are not on this machine'),
  pgbin: () => (PG_BIN ? '' : 'needs the programs of Postgres 17: set PG_BIN to their folder'),
};
/** The programs of Postgres 17: `PG_BIN`, or where Homebrew and Debian put them. */
const PG_BIN = [process.env.PG_BIN, '/opt/homebrew/opt/postgresql@17/bin', '/usr/lib/postgresql/17/bin'].find((d) => d && existsSync(join(d, 'initdb'))) ?? '';
let docker;
const noPostgres = () => (docker ??= PG_BIN ? '' : spawnSync('docker', ['info'], { stdio: 'ignore', timeout: 15_000 }).status === 0 ? '' : 'needs a Postgres, and Docker does not run here');

/** The tests with all that the map says, and the ones that cannot run here with the reason. */
export function plan(names, scripts, here = true, have = HAVE) {
  const run = []; const skipped = [];
  for (const name of names) {
    const m = TESTS[name] ?? {};
    const profile = m.profile ?? 'plain';
    const leaves = here && !NOT_TESTS[name] && !CANNOT[name]; // left out for what this machine lacks; it can lack two things
    const why = NOT_TESTS[name] ? `no test: ${NOT_TESTS[name]}` : CANNOT[name] ?? (here ? [...(m.needs ?? []).map((n) => have[n]()), m.db ? noPostgres() : ''].find(Boolean) : '');
    if (why) { skipped.push({ name, why, ...(leaves && m.needs?.includes('pi') && have.pi() ? { key: true } : {}) }); continue; }
    // One port for the community feeds, and one `next dev` at a time: it takes up to 1 GB.
    const lane = PROFILES[profile].dev && !m.none ? 'dev' : m.feed ? 'feed' : undefined;
    const one = { name, id: name, ...m, profile, lane, command: scripts[`e2e:${name}`] };
    if (!m.parts) [{}, ...(m.also ?? [])].forEach((x, i) => run.push({ ...one, ...x, id: i ? `${name} ${i + 1}` : name }));
    else {
      m.parts.lists.forEach((l, i) => run.push({ ...one, id: `${name} ${i + 1}of${m.parts.lists.length}`, ...(m.parts.by.startsWith('-') ? { args: `${m.args ?? ''} ${m.parts.by}${l}` } : { env: { ...m.env, [m.parts.by]: l } }) }));
      (m.also ?? []).forEach((x, i) => run.push({ ...one, ...x, id: `${name} also${i + 1}` }));
    }
  }
  return { run, skipped };
}

/**
 * What the tests that were left out for the Podcast Index key mean for a run. `all` does not start: 82 of 224
 * tests need the key, and a run without them looked like a full one (2026-12-27, 25 minutes). `wanted` (`--no-key`)
 * says that it is meant so, and then there is no proof file. `changed` and `only` run the rest and are not green.
 * A `set` is not green when a test of it was left out for ANY reason: it would be a smaller set, and nobody sees it.
 */
export function withoutKey(mode, skipped, wanted = false) {
  if (mode === 'set' && skipped.length) return { stop: '', red: `e2e: NOT GREEN: the set is not whole, these did not run: ${skipped.map((s) => `${s.name} (${s.why})`).join(', ')}`, noProof: '' };
  const names = skipped.filter((s) => s.key).map((s) => s.name);
  if (!names.length) return { stop: '', red: '', noProof: '' };
  const many = `${names.length} test${names.length === 1 ? '' : 's'}`;
  if (mode !== 'all') return { stop: '', red: `e2e: NOT GREEN: ${many} did not run, for want of the Podcast Index key: ${names.join(', ')}`, noProof: '' };
  if (wanted) return { stop: '', red: '', noProof: `e2e: no proof file: ${many} were left out for want of the Podcast Index key (--no-key)` };
  return { stop: `e2e: no run: there is no Podcast Index key here, and ${many} need it. On the Mac: ln -s ~/Vibe/boostmebitch/.env.local .env.local (rm .env.local after the work: only the link)\n`
    + '     To run the others on purpose: npm run e2e -- all --no-key (it writes no proof file)', red: '', noProof: '' };
}

// ── The command ──────────────────────────────────────────────────────────────

const usage = () => { console.error(`Usage: npm run e2e -- only <name,name> | set <${Object.keys(SETS).join('|')}> | changed [--base <commit>] | all [--no-key] | clean   [--list] [--at-once <n>]`); process.exit(2); };

async function main(argv) {
  // What this shell holds to send or to sign reaches no build, server or test: each gets the runner's own values.
  for (const k of SENDING_ENV) delete process.env[k];
  const opt = (k) => { const i = argv.indexOf(k); if (i < 0) return null; const [, v] = argv.splice(i, 2); if (v === undefined) usage(); return v; };
  const flag = (k) => { const i = argv.indexOf(k); if (i >= 0) argv.splice(i, 1); return i >= 0; };
  const base = opt('--base') ?? 'origin/ui-batch'; const force = opt('--at-once'); const list = flag('--list'); const noKey = flag('--no-key');
  const [mode, ...given] = argv;
  if (given.some((x) => x.startsWith('-')) || !['changed', 'all', 'only', 'set', 'clean'].includes(mode) || ['only', 'set'].includes(mode) !== given.length > 0 || (noKey && mode !== 'all')) usage();
  if (force !== null && !/^[1-8]$/.test(force)) usage();
  if (mode === 'clean') {
    for (const d of [DIRS.here, DIRS.there].filter((x) => x && existsSync(x))) { rmSync(d, { recursive: true, force: true }); console.log(`e2e: deleted ${d}`); }
    return 0;
  }

  const { scripts } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  const every = Object.keys(scripts).filter((k) => k.startsWith('e2e:') && k !== 'e2e:server').map((k) => k.slice(4));
  let names = every; let blind = [];
  let asked = given.flatMap((x) => x.split(',')).filter(Boolean);
  if (mode === 'set') {
    const wrong = asked.filter((x) => !Object.hasOwn(SETS, x));
    if (wrong.length || !asked.length) { console.error(`e2e: no such set: ${wrong.join(', ')}. The sets: ${Object.keys(SETS).join(', ')}`); return 2; }
    asked = asked.flatMap((x) => SETS[x]);
  }
  if (mode === 'only' || mode === 'set') {
    names = [...new Set(asked.map((x) => x.replace(/^e2e:/, '')))];
    const wrong = names.filter((x) => !every.includes(x));
    if (wrong.length) { console.error(`e2e: no such test: ${wrong.join(', ')}`); return 2; }
  }
  if (mode === 'changed') {
    const { changesSince, historyLinks, pick, readTree } = await import('./browser-tests-pick.mjs');
    const { from, changes } = changesSince(base, null, ROOT);
    if (!changes.length) { console.log(`e2e: nothing differs from ${base}: no test to run`); return 0; }
    const r = pick({ files: readTree(null, ROOT), changes, history: historyLinks('HEAD', ROOT) });
    console.log(`e2e: ${changes.length} changed files since ${from.slice(0, 8)} (${base}) touch ${r.picked.size} of ${r.total} tests`);
    for (const g of r.groups) console.log(`  the whole group of ${g}`);
    for (const u of r.unknown) console.log(`  CANNOT TELL what ${u} touches, so every test runs`);
    if (r.quiet.length) console.log(`  no browser sees: ${r.quiet.join(', ')}`);
    for (const [name, why] of [...r.picked].sort()) console.log(`  ${name}: ${why[0]}${why.length > 1 ? ` (+${why.length - 1} more)` : ''}`);
    names = every.filter((x) => r.picked.has(x)); blind = r.unknown;
  }
  const { run: tests, skipped } = plan(names, scripts);
  for (const s of skipped) console.log(`SKIPPED ${s.name}: ${s.why}`);
  if (list) { console.log(`e2e: ${names.length - skipped.length} would run, ${skipped.length} skipped`); return 0; }
  const key = withoutKey(mode, skipped, noKey);
  if (key.stop) { console.error(key.stop); return 2; }
  if (!tests.length) { console.log(`e2e: no test runs${key.red ? `\n${key.red}` : ''}`); return key.red ? 1 : 0; }

  const at = atOnce(machine());
  if (at.n === 0) { console.error(`e2e: no run now: ${at.why}`); return 2; }
  const n = Math.min(force ? Number(force) : at.n, tests.length);
  if (!existsSync(join(ROOT, 'node_modules'))) { console.error('e2e: no node_modules: run npm ci first'); return 2; }
  console.log(`e2e: ${names.length - skipped.length} tests, ${n} at a time (${force ? '--at-once' : at.why})`);

  if (DIRS.there) console.log(WORK === DIRS.there ? `e2e: the builds and logs are in ${WORK}` : 'e2e: VIBE_TEMP_DIR is not there or cannot be written: the builds are in .e2e');

  const run = new Run(tests, n); run.most = at.n;
  const head = cleanHead(); const snap = snapshot();
  run.started = new Date().toISOString();
  // The kit of this machine, when it is there: a Chrome that posts nowhere, and a guard around each script.
  const kit = join(homedir(), 'Vibe', 'vibe-kit', 'test-net');
  run.chrome = !process.env.CHROME_PATH && existsSync(join(kit, 'test-chrome')) ? { CHROME_PATH: join(kit, 'test-chrome') } : {};
  run.wrap = existsSync(join(kit, 'local-only.sh')) ? [join(kit, 'local-only.sh'), '--test'] : [];
  run.giveWay = MAC && existsSync(join(kit, 'give-way.sh')) ? join(kit, 'give-way.sh') : '';
  // Ctrl-C and a kill: the pipe to the keeper closes with this process, and the keeper cleans up.
  for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, () => { console.log(`\ne2e: stopped (${s}); the clean-up runs now`); process.exit(130); });
  try { await run.all(snap); } catch (e) { console.error(`e2e: ${e.message}`); run.stopped ??= e.message; run.left ??= []; }
  const code = report(run, skipped, blind);
  if (mode === 'all') console.log(key.noProof || proof(run, skipped, head));
  if (key.red) console.log(key.red);
  return key.red ? 1 : code;
}

/** The commit that the checkout is at, exactly: null when a file differs from it or is not in it. */
function cleanHead() {
  if (gitLines(['status', '--porcelain', '--untracked-files=all']).length) return null;
  return { commit: gitLines(['rev-parse', 'HEAD'])[0], tree: gitLines(['rev-parse', 'HEAD^{tree}'])[0] };
}

/** Writes what a finished full run of one commit found, for the review gate. Says what it did. */
function proof(run, skipped, head) {
  if (run.stopped || run.results.length !== run.tests.length) return 'e2e: no proof file: the run did not go to its end';
  if (!head) return 'e2e: no proof file: the checkout was not a clean commit when the run started';
  const dir = join(homedir(), '.local', 'state', 'vibe-kit', 'e2e', 'boostmebitch'); const file = join(dir, `${head.commit}.json`);
  const names = countTests(run);
  mkdirSync(dir, { recursive: true });
  writeFileSync(`${file}.new`, `${JSON.stringify({ ...head, mode: 'all', started: run.started, finished: new Date().toISOString(), passed: names('pass').length, red: names('red'), newRed: [...new Set(run.results.filter((r) => r.state === 'red' && !isKnown(r.name, r.why)).map((r) => r.name))], flaky: names('flaky'), skipped: skipped.map((s) => ({ name: s.name, reason: s.why })) }, null, 1)}\n`);
  renameSync(`${file}.new`, file);
  return `e2e: the proof of this run is ${file}`;
}

/** The names in one state, a test with parts counted once: red when a part is red. */
const countTests = (run) => (state) => {
  const rank = ['pass', 'flaky', 'red']; const worst = new Map();
  for (const r of run.results) worst.set(r.name, Math.max(worst.get(r.name) ?? 0, rank.indexOf(r.state)));
  return [...worst].filter(([, w]) => rank[w] === state).map(([n]) => n);
};

/** A red test runs once more alone, but for one that is red at the check that the known list names: 17 of them, one after
 *  another, were half an hour of a full run and told nothing new. */
export const isKnown = (name, why) => Object.hasOwn(KNOWN_RED, name) && [KNOWN_FIRST[name]].flat().some((l) => why.replace(/^FAIL\s+/, '').startsWith(l));
export const triesAgain = (name, why) => !isKnown(name, why);

/** The line of a red test. A known test that was red at another check: the line shows that first fault and its log, for the
 *  second try can end at the known check and say nothing of it. */
export function redLine(r) {
  const log = `${WORK_NAME}/logs/${r.id.replace(' ', '-')}.log`; const known = Object.hasOwn(KNOWN_RED, r.name);
  if (known && !isKnown(r.name, r.why)) return `RED ${r.id}: ${r.why}   [NEW: this test is on the known list, but it failed at another check than the list says]   (${log}${r.alone ? '.first' : ''})${r.alone ? `   alone: ${r.alone.why}   (${log})` : ''}`;
  return `RED ${r.id}: ${r.alone?.why ?? r.why}${known ? `   [on the known list: ${KNOWN_RED[r.name]}]` : ''}   (${log})`;
}

/** The table and the last lines. Every test that is not a pass is named here. */
function report(run, skipped, blind) {
  const by = (s) => run.results.filter((r) => r.state === s);
  const red = by('red'); const flaky = by('flaky'); const count = countTests(run);
  const done = new Set(run.results.map((r) => r.id)); const left = run.tests.filter((t) => !done.has(t.id));
  console.log(`\npassed ${count('pass').length}   red ${count('red').length}   red, then green alone ${count('flaky').length}   skipped ${skipped.length}   not run ${new Set(left.map((t) => t.name)).size}   ${((run.ms ?? 0) / MIN).toFixed(1)} min${run.waited > 1000 ? ` (and ${(run.waited / MIN).toFixed(1)} min waiting for the lock)` : ''}   ${run.n} at a time   up to ${Math.round(run.peak)} MB of memory   a place stood empty ${secs(run.empty.load)} for the load and ${secs(run.empty.memory)} for the memory${Number.isFinite(run.leastTasks) ? `, ${run.leastTasks} processes and threads left at the worst moment` : ''}`);
  const slow = [...run.results].sort((a, b) => b.ms - a.ms).slice(0, 10);
  if (run.results.length > 10) console.log(`slowest: ${slow.map((r) => `${r.id} ${secs(r.ms)}`).join(', ')}`);
  for (const s of skipped) console.log(`SKIPPED ${s.name}: ${s.why}`);
  for (const t of left) console.log(`NOT RUN ${t.id}: ${run.stopped ?? 'the run stopped before it'}`);
  if (blind.length) console.log(`CANNOT TELL what ${blind.join(', ')} touches`);
  for (const r of flaky) console.log(`RED, THEN GREEN ALONE ${r.id}: ${r.why}   (${WORK_NAME}/logs/${r.id.replace(' ', '-')}.log.first)`);
  for (const r of red) console.log(redLine(r));
  return red.length || left.length ? 1 : flaky.length ? 3 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] === '--keeper') await keeper(process.argv.slice(3));
  else process.exit(await main(process.argv.slice(2)));
}
