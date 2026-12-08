// Pins what one client may take through `/api/audio` in a minute.
//
// Usage:
//   npm run check:audiolimit
//
// Run it after ANY edit to lib/downloads/audio-limit.ts, lib/spend-window.ts,
// `spendLimit` in lib/rate-limit.ts, or the limits in app/api/audio/route.ts.
//
// THE FAILURE IT WAS WRITTEN AGAINST. Chad, 2026-12-08, iPhone, alpha: DOWNLOAD
// ALBUM on "Love In Its Purest Form" (Vance Latta, 10 tracks, about 10 MB each,
// from feed.falsefinish.club, which sends no CORS header, so every track goes
// through `/api/audio`). Six tracks came in under a minute; the last four were
// refused with "Too many downloads through this app in one minute", because the
// route allowed 6 requests a minute per client. CLAUDE.md already had the rule
// ("a per-IP limit that fans out per LIST ITEM must be sized against a real
// list"); a rule that came back becomes a check, so this file replays the list.
//
// THE MUST-STILL-WORK HALF IS THE BANDWIDTH BOUND. 6 requests a minute meant at
// most 6 whole `MAX_DOWNLOAD_BYTES` files a minute per client. The new limits
// keep exactly that bound as a byte budget (each answer is charged the length
// the host states, a whole file when it states none) and keep a request count,
// higher. So seven whole files in a minute are still refused, and those vectors
// are `{ alsoNaive: true }`: the old route refused them too, and must agree.
//
// WHAT IS MODELLED AND WHAT IS REAL. The decisions are the REAL modules:
// `createSpendWindow` (lib/spend-window.ts), `audioCharge` and the two limits
// (lib/downloads/audio-limit.ts), `MAX_DOWNLOAD_BYTES`. The route itself cannot
// load under plain Node (`next/server`), so `admit()` below replays its order —
// the count before the host is asked, the bytes once the host states a length —
// and the source scan at the foot pins that the route and `spendLimit` still
// call exactly these. The count step is `rateLimit` in the route; its rule
// ("admit while fewer than the limit are live; a refusal records nothing") is
// the spend window's at cost 1, which is how it is modelled here.
//
// `naive()` is the route before the fix: 6 requests a minute, no byte budget,
// and `Number(contentLength)` as the charge (the route's own `declared` line, for
// which a missing header is 0 — a file of unknown size that costs nothing — and
// which takes a gzip body's COMPRESSED length as its size: the hole the review
// of #844 found in the first version of this fix).

import { readFileSync } from 'node:fs';
import { createSpendWindow } from '../lib/spend-window.ts';
import { AUDIO_FULL_FILES_PER_MIN, AUDIO_REQUESTS_PER_MIN, audioCharge } from '../lib/downloads/audio-limit.ts';
import { MAX_DOWNLOAD_BYTES, proxyBodyLength } from '../lib/downloads/download-rules.ts';
import { replayVectors } from './replay-vectors.mjs';
import { importFreeProblems, explainImportFree } from './import-free.mjs';

const MAX = MAX_DOWNLOAD_BYTES;
const MB = 1024 * 1024;
// rate-limit.ts's GLOBAL_MULTIPLIER: the per-route bucket is the per-client
// limit times this. Pinned against the source below.
const GLOBAL_MULTIPLIER = 20;

let failures = 0;
const vectors = [];

function compare(label, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) {
    console.log(`  ok    ${label}`);
    return;
  }
  failures += 1;
  console.error(`  FAIL  ${label}\n          expected ${e}\n          actual   ${a}`);
}

const section = (name) => console.log(`\n${name}`);

for (const path of ['lib/spend-window.ts', 'lib/downloads/audio-limit.ts']) {
  const problems = importFreeProblems(path);
  if (problems.length) {
    explainImportFree(path, problems);
    failures += 1;
  }
}

// ---------------------------------------------------------------------------
// The route's admission, in its order. `requests` is a list of
// `{ at: seconds, ip, len: Content-Length string or null, enc?: Content-Encoding }`.
// Returns the indexes of the requests that got a 429.

/** The host's headers as the route reads them (`upstream.headers.get`). */
const hostHeaders = (len, enc) => ({
  get: (name) => (name === 'content-length' ? len ?? null : name === 'content-encoding' ? enc ?? null : null),
});

const REAL = {
  requests: AUDIO_REQUESTS_PER_MIN,
  bytes: AUDIO_FULL_FILES_PER_MIN * MAX,
  charge: (len, enc) => audioCharge(hostHeaders(len, enc), MAX),
  window: createSpendWindow,
};

const NAIVE = {
  requests: 6,
  bytes: Number.POSITIVE_INFINITY,
  charge: (len) => Number(len),
  window: createSpendWindow,
};

function admit(config, requests) {
  const minute = 60_000;
  const count = { ip: config.window(minute, 20_000), route: config.window(minute, Number.POSITIVE_INFINITY) };
  const bytes = { ip: config.window(minute, 20_000), route: config.window(minute, Number.POSITIVE_INFINITY) };
  const step = (w, key, route, cost, budget, now) => {
    const routeBudget = budget * GLOBAL_MULTIPLIER;
    if (!w.ip.fits(key, cost, budget, now) || !w.route.fits(route, cost, routeBudget, now)) return false;
    w.ip.spend(key, cost, budget, now);
    w.route.spend(route, cost, routeBudget, now);
    return true;
  };
  const refused = [];
  requests.forEach((r, i) => {
    const now = 1_000_000 + Math.round(r.at * 1000);
    if (!step(count, `audio:${r.ip}`, 'audio', 1, config.requests, now)) { refused.push(i); return; }
    if (!step(bytes, `audio-bytes:${r.ip}`, 'audio-bytes', config.charge(r.len, r.enc), config.bytes, now)) refused.push(i);
  });
  return refused;
}

/** `n` requests from one listener, `gap` seconds apart, each stating `len`. */
function queue(n, gap, len, ip = 'listener', start = 0) {
  return Array.from({ length: n }, (_, i) => ({ at: start + i * gap, ip, len }));
}

function checkAdmit(label, requests, expected, { alsoNaive = false } = {}) {
  compare(label, admit(REAL, requests), expected);
  vectors.push({ label, kind: 'admit', args: [requests], alsoNaive });
}

section('What a listener presses: every request admitted');

// The album of the report, with each track's real `<enclosure length>`. The
// host's HEAD answered `content-length: 10810267` for track 1 (2026-12-08), the
// same number as the feed, so these are what the route reads.
const FALSEFINISH = ['10810267', '8302194', '10009016', '8969263', '10566022', '9231781', '9074769', '9354522', '9010397', '14148892'];
checkAdmit("Chad's album: 10 tracks from feed.falsefinish.club, 3 s apart (the last four were refused)",
  FALSEFINISH.map((len, i) => ({ at: i * 3, ip: 'listener', len })), []);
checkAdmit('an album of 20 tracks of 15 MB, 2 s apart', queue(20, 2, String(15 * MB)), []);
checkAdmit('20 tracks two at once (a slow one and the next beside it), a pair every 4 s',
  Array.from({ length: 20 }, (_, i) => ({ at: Math.floor(i / 2) * 4, ip: 'listener', len: String(12 * MB) })), []);
checkAdmit('DOWNLOAD + QUEUE ALL: 34 rows of 40 MB, 1.5 s apart', queue(34, 1.5, String(40 * MB)), []);
checkAdmit('an album whose host states no length: 5 tracks, each charged a whole file', queue(5, 3, null), [], { alsoNaive: true });
checkAdmit('a slow file in pieces: the first answer states the file, each piece 270 s later its rest',
  [{ at: 0, ip: 'listener', len: String(222 * MB) }, { at: 270, ip: 'listener', len: String(197 * MB) }, { at: 540, ip: 'listener', len: String(172 * MB) }],
  [], { alsoNaive: true });

section('The bandwidth bound is unchanged: 6 whole files a minute per client');

checkAdmit('7 whole files (600 MiB stated) in a minute: the 7th is refused', queue(7, 5, String(MAX)), [6], { alsoNaive: true });
checkAdmit('7 files that state no length in a minute: the 7th is refused', queue(7, 5, null), [6], { alsoNaive: true });
checkAdmit('6 files that state no length, then a 10 MB track: refused, the budget is spent',
  [...queue(6, 5, null), { at: 31, ip: 'listener', len: String(10 * MB) }], [6], { alsoNaive: true });
checkAdmit('6 whole files, then a file that states no length: refused',
  [...queue(6, 5, String(MAX)), { at: 31, ip: 'listener', len: null }], [6], { alsoNaive: true });
checkAdmit('6 small tracks, then 6 whole files: the 6th whole file is over the budget',
  [...queue(6, 2, String(10 * MB)), ...queue(6, 2, String(MAX), 'listener', 12)], [11]);
checkAdmit('the budget comes back: 6 whole files, then one more 61 s after the first',
  [...queue(6, 1, String(MAX)), { at: 61, ip: 'listener', len: String(MAX) }], [], { alsoNaive: true });
checkAdmit('a second listener is not charged for the first',
  [...queue(6, 1, String(MAX)), { at: 7, ip: 'neighbour', len: String(MAX) }], [], { alsoNaive: true });
checkAdmit('the route-wide budget: 21 clients with 6 whole files each, the 121st file is refused',
  Array.from({ length: 21 * 6 }, (_, i) => ({ at: i * 0.1, ip: `c${Math.floor(i / 6)}`, len: String(MAX) })),
  [120, 121, 122, 123, 124, 125], { alsoNaive: true });

checkAdmit('7 gzip answers that state 600 KB each (each may decode to a whole file): the 7th is refused',
  Array.from({ length: 7 }, (_, i) => ({ at: i * 2, ip: 'listener', len: String(600 * 1024), enc: 'gzip' })), [6], { alsoNaive: true });
checkAdmit('12 gzip answers that state 600 KB each, 4 s apart: everything past 6 whole files is refused',
  Array.from({ length: 12 }, (_, i) => ({ at: i * 4, ip: 'listener', len: String(600 * 1024), enc: 'gzip' })), [6, 7, 8, 9, 10, 11], { alsoNaive: true });

section('The request count still bounds the fetches one client starts');

checkAdmit('61 tiny files in a minute: the 61st is refused', queue(61, 0.5, '1024'), [60]);

section('audioCharge: what an answer costs');

const chargeCases = [];
function checkCharge(label, len, expected, { alsoNaive = false, enc = null } = {}) {
  compare(label, audioCharge(hostHeaders(len, enc), MAX), expected);
  vectors.push({ label, kind: 'charge', args: [len, enc], alsoNaive });
  chargeCases.push([len, enc]);
}
checkCharge('a stated length is charged as stated', '10810267', 10810267, { alsoNaive: true });
checkCharge('no Content-Length: a whole file', null, MAX);
checkCharge('an empty header: a whole file', '', MAX);
checkCharge('a word: a whole file', 'abc', MAX);
checkCharge('a negative length: a whole file', '-5', MAX);
checkCharge('an exponent is not a length: a whole file', '1e3', MAX);
checkCharge('spaces around the digits are read', ' 123 ', 123, { alsoNaive: true });
checkCharge('over the cap: a whole file, never more', String(MAX + 1), MAX);
checkCharge('beyond a safe integer: a whole file', '99999999999999999999', MAX);
checkCharge('a zero length is no claim: a whole file (as proxyBodyLength)', '0', MAX);
checkCharge('a gzip body states its COMPRESSED size: a whole file', String(600 * 1024), MAX, { enc: 'gzip' });
checkCharge('a br body: a whole file', '10810267', MAX, { enc: 'br' });
checkCharge('any encoding at all, identity included: a whole file (as proxyBodyLength)', '10810267', MAX, { enc: 'identity' });
checkCharge('an encoding header that is only spaces is no encoding', '10810267', 10810267, { enc: '  ', alsoNaive: true });

// ONE RULE, TWO READERS. `proxyBodyLength` decides the length the route
// PROMISES; `audioCharge` what it CHARGES. They must agree on every case above:
// the charge is the promise, or a whole file when there is none (or it is over
// the cap).
for (const [len, enc] of chargeCases) {
  const promised = proxyBodyLength(hostHeaders(len, enc));
  const expected = promised === null || promised > MAX ? MAX : promised;
  compare(`audioCharge agrees with proxyBodyLength: ${JSON.stringify([len, enc])}`, audioCharge(hostHeaders(len, enc), MAX), expected);
}

section('createSpendWindow: a cost per call, and a refusal records nothing');

/** Runs `calls` ([key, cost, budget, atMs]) through one window; returns what
 *  each `fits` said (a yes is then spent). `maxKeys` as the window takes it. */
function runWindow(maxKeys, calls, window = createSpendWindow) {
  const w = window(60_000, maxKeys);
  return calls.map(([key, cost, budget, at]) => {
    const ok = w.fits(key, cost, budget, at);
    if (ok) w.spend(key, cost, budget, at);
    return ok;
  });
}
function checkWindow(label, maxKeys, calls, expected, { alsoNaive = false } = {}) {
  compare(label, runWindow(maxKeys, calls), expected);
  vectors.push({ label, kind: 'window', args: [maxKeys, calls], alsoNaive });
}
checkWindow('each call costs its own cost: 6 + 6 is over 10', 10, [['k', 6, 10, 0], ['k', 6, 10, 1]], [true, false]);
checkWindow('a refusal records nothing: 6, then 6 refused, then 4 fits', 10, [['k', 6, 10, 0], ['k', 6, 10, 1], ['k', 4, 10, 2]], [true, false, true]);
checkWindow('a cost that is not a number is charged the whole budget', 10, [['k', Number.NaN, 10, 0], ['k', 1, 10, 1]], [true, false]);
checkWindow('the window slides: what was spent 60 s ago is free again', 10, [['k', 10, 10, 0], ['k', 10, 10, 59_999], ['k', 10, 10, 60_000]], [true, false, true]);
checkWindow('at its key ceiling it forgets the oldest key', 2, [['a', 10, 10, 0], ['b', 10, 10, 1], ['c', 10, 10, 2], ['a', 10, 10, 3]], [true, true, true, true], { alsoNaive: true });
checkWindow('below its key ceiling it forgets nothing', 3, [['a', 10, 10, 0], ['b', 10, 10, 1], ['c', 10, 10, 2], ['a', 10, 10, 3]], [true, true, true, false]);

{
  const w = createSpendWindow(60_000, 100);
  for (let i = 0; i < 50; i += 1) w.spend(`k${i}`, 1, 10, 0);
  w.spend('late', 1, 10, 60_001);
  compare('a sweep a window later drops every key that spent nothing since', w.size, 1);
}

// ---------------------------------------------------------------------------
// The wrong versions, and the replay.

/** The old route's window: every call costs 1, whatever it states. */
const naiveWindow = (windowMs, maxKeys) => {
  const w = createSpendWindow(windowMs, maxKeys);
  return {
    fits: (key, _cost, budget, now) => w.fits(key, 1, budget, now),
    spend: (key, _cost, budget, now) => w.spend(key, 1, budget, now),
    get size() { return w.size; },
  };
};

const repr = (v) => JSON.stringify(v);
const call = (which, v) => {
  try {
    if (v.kind === 'admit') return repr(admit(which === 'real' ? REAL : NAIVE, ...v.args));
    if (v.kind === 'charge') return repr(which === 'real' ? audioCharge(hostHeaders(...v.args), MAX) : Number(v.args[0]));
    if (v.kind === 'window') return repr(runWindow(...v.args, which === 'real' ? createSpendWindow : naiveWindow));
    return `unknown kind ${v.kind}`;
  } catch (e) {
    return `threw ${(e && e.message) || e}`;
  }
};

section('naive() replay');
replayVectors({ vectors, invoke: call, fail: (msg) => { failures += 1; console.error(`  FAIL  ${msg}`); } });

// ---------------------------------------------------------------------------
// The wiring this script cannot import: the route and `spendLimit` must still
// call exactly what `admit()` replays.

section('Source: the route and spendLimit use these limits');

const route = readFileSync('app/api/audio/route.ts', 'utf8');
const rate = readFileSync('lib/rate-limit.ts', 'utf8');
const has = (label, text, re) => compare(label, re.test(text), true);
has('route: the count is AUDIO_REQUESTS_PER_MIN', route, /const AUDIO_LIMIT_PER_MIN = AUDIO_REQUESTS_PER_MIN;/);
has('route: rateLimit is its first step, with that count', route, /GET\(req: Request\) \{[\s\S]{0,200}?rateLimit\(req, 'audio', AUDIO_LIMIT_PER_MIN\)/);
has('route: the bytes are charged by audioCharge of the host\'s headers, a whole file at most', route,
  /spendLimit\(\s*req,\s*'audio-bytes',\s*audioCharge\(upstream\.headers, MAX_DOWNLOAD_BYTES\),\s*AUDIO_FULL_FILES_PER_MIN \* MAX_DOWNLOAD_BYTES,?\s*\)/);
has('route: a refusal of the bytes is returned', route, /if \(overBudget\) \{[\s\S]{0,120}?return overBudget;/);
has('rate-limit: GLOBAL_MULTIPLIER is the 20 modelled here', rate, /const GLOBAL_MULTIPLIER = 20;/);
has('rate-limit: spendLimit uses a spend window per client and one per route', rate,
  /const ipSpend = createSpendWindow\(WINDOW_MS, MAX_BUCKETS\);[\s\S]*const routeSpend = createSpendWindow\(WINDOW_MS, Number\.POSITIVE_INFINITY\);/);
has('rate-limit: spendLimit asks both windows before it spends in either', rate,
  /if \(!ipSpend\.fits\(key, cost, budget, now\) \|\| !routeSpend\.fits\(route, cost, routeBudget, now\)\)[\s\S]{0,300}?ipSpend\.spend\(key, cost, budget, now\);\s*routeSpend\.spend\(route, cost, routeBudget, now\);/);

if (failures) {
  console.error(`\n${failures} audio limit check(s) FAILED.`);
  process.exit(1);
}
console.log('\nAll audio limit checks passed.');
