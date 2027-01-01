// `npm run check` — every `check:*` script in package.json, a few at a time, with one
// line each in the order of package.json, and the full output of anything that failed.
//
// A few at a time is safe because no check writes a file or takes a fixed port (the
// ones that listen ask for port 0): keep a new check so. The number is half of the
// machine's threads, 4 at most; `CHECKS_AT_ONCE=1` runs them one by one.
//
// The list is READ from package.json, never written out here: a second list
// is a place a new check can be added to one and not the other, and then it
// sits unrun behind a green summary.
//
// `check:conformance` is REPORTED, never gating. It runs the PC20-Nostr spec's
// vectors, which are red on purpose where the spec is ahead of this app (see
// scripts/conformance.mjs), and it exits 2 when the sibling checkout is absent.
// Gating on it would make this command red on every run, which teaches people
// to stop reading it. `check:playlistconformance` (the kind 32333 vectors) is
// reported the same way: its suite is on an open spec branch.

import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';

// `check:queuevectors` (the kind 32334 queue, PC20-Nostr#55) is reported only too.
const REPORTED_ONLY = new Set(['check:conformance', 'check:playlistconformance', 'check:queuevectors']);

// These have a real time limit of under a second in them, so the work of a neighbour can
// turn them red (measured: `check:relayreq` waits 700 ms). They run first, one by one.
const ALONE = new Set(['check:relayreq']);

const { scripts } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const names = Object.keys(scripts).filter((n) => n.startsWith('check:'));

/** Runs one check to its end: `{ status, signal, out, secs }`. A check that cannot start is a failed one. */
function run(name) {
  return new Promise((done) => {
    const t0 = Date.now(); const stdout = []; const stderr = [];
    const child = spawn('npm', ['run', '-s', name], { stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', (d) => stdout.push(d));
    child.stderr.on('data', (d) => stderr.push(d));
    const end = (status, signal, more = '') => done({ status, signal, out: Buffer.concat([...stdout, ...stderr]).toString('utf8') + more, secs: ((Date.now() - t0) / 1000).toFixed(1) });
    child.on('error', (e) => end(null, 'no start', String(e)));
    child.on('close', end);
  });
}

const wanted = Number(process.env.CHECKS_AT_ONCE);
const atOnce = Number.isInteger(wanted) && wanted > 0 ? wanted : Math.max(1, Math.min(4, Math.floor(availableParallelism() / 2)));

let failed = 0;
const started = Date.now();
const results = new Map(names.map((n) => { let done; const p = new Promise((r) => { done = r; }); return [n, { p, done }]; }));
(async () => {
  for (const n of names) if (ALONE.has(n)) results.get(n).done(await run(n));
  const rest = names.filter((n) => !ALONE.has(n));
  for (let i = 0; i < atOnce; i++) (async () => { while (rest.length) { const n = rest.shift(); results.get(n).done(await run(n)); } })();
})();

for (const name of names) {
  const r = await results.get(name).p;
  const { secs, out } = r;
  if (REPORTED_ONLY.has(name)) {
    if (r.status === 2) {
      console.log(`SKIP      ${name} (${secs} s) — ${out.trim().split('\n')[0]}`);
    } else {
      const tally = [...out.matchAll(/^# (pass|fail) (\d+)$/gm)].map((m) => `${m[1]} ${m[2]}`).join(', ');
      console.log(`REPORTED  ${name} (${secs} s) — ${tally || `exit ${r.status}`}; never gating`);
      // A stale spec checkout makes the tally meaningless; pass its warning on.
      const warn = out.match(/^conformance: WARNING .*$/m);
      if (warn) console.log(`          ${warn[0]}`);
    }
    continue;
  }
  if (r.status === 0) {
    console.log(`PASS      ${name} (${secs} s)`);
  } else {
    failed++;
    console.log(`FAIL      ${name} (${secs} s, exit ${r.status ?? r.signal})`);
    console.log(out.trimEnd().split('\n').map((l) => `    ${l}`).join('\n'));
  }
}

const total = ((Date.now() - started) / 1000).toFixed(1);
const gating = names.filter((n) => !REPORTED_ONLY.has(n)).length;
console.log(failed
  ? `\n${failed} of ${gating} checks FAILED (${total} s)`
  : `\nall ${gating} checks passed (${total} s)`);
process.exit(failed ? 1 : 0);
