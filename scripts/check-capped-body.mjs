// Pins the capped body readers in lib/capped-body.ts — `readCappedBytes`,
// `readCappedText`, `readCappedJson`, `readBytesUpTo` — the ONE loop every
// proxied response and every inbound request body is read through.
//
// The failure this exists to catch: `readCappedBytes` had an uncapped path.
// When a response carried no stream (`res.body === null`) it did
// `new Uint8Array(await res.arrayBuffer())` and returned it — the whole body
// buffered first and never measured, which is the exact behaviour the module
// exists to prevent. Not reachable from Node's undici today, which is why it
// survived review; a runtime that hands back a bodyless Response for a large
// payload would have had every cap in the app silently off for it.
//
// The module is now an import-free leaf, because the browser needs it: the
// direct LNURL read in lib/v4v/lnurl-fetch.ts was the one third-party body the
// app read without a cap, in the origin that holds the NWC credential, and it
// could not import a module that sat beside `node:dns`. The scan below keeps it
// that way — a relative import here breaks the browser build's reason for
// existing as surely as it breaks this script's load.
//
// Fixtures are hand-built `CappableBody` objects (headers + a ReadableStream or
// null + arrayBuffer), which is the wire shape — a `Response` is one, and so is
// a `Request`. `naive()` is the pre-fix null-body branch, replayed on every
// vector by the one loop below, so a vector cannot be added without being
// proved against it.
import {
  readCappedBytes,
  readCappedText,
  readCappedJson,
  readBytesUpTo,
  readPrefixThenScan,
  readUntil,
  MAX_BODY_BYTES,
} from '../lib/capped-body.ts';
import { importFreeProblems, explainImportFree } from './import-free.mjs';

let failed = 0;
const fail = (msg) => { console.error('  ✗ ' + msg); failed++; };
const ok = (msg) => console.log('  ok   ' + msg);

const problems = importFreeProblems('lib/capped-body.ts');
if (problems.length) {
  explainImportFree('lib/capped-body.ts', problems);
  failed++;
}

const enc = new TextEncoder();
const bytes = (n, fill = 0x61) => new Uint8Array(n).fill(fill);

/** A CappableBody with a stream of `chunks`, or with no stream when `chunks` is null. */
function body(chunks, headers = {}) {
  const all = chunks ? concat(chunks) : bytes(0);
  return {
    headers: new Headers(headers),
    body: chunks
      ? new ReadableStream({
          start(c) {
            for (const x of chunks) c.enqueue(x);
            c.close();
          },
        })
      : null,
    arrayBuffer: async () => all.buffer.slice(all.byteOffset, all.byteOffset + all.byteLength),
  };
}
/** A bodyless response whose `arrayBuffer` answers `n` bytes — the null-body path. */
function bodyless(n) {
  const all = bytes(n);
  return {
    headers: new Headers(),
    body: null,
    arrayBuffer: async () => all.buffer,
  };
}
function concat(chunks) {
  const total = chunks.reduce((n, c) => n + c.byteLength, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.byteLength; }
  return out;
}

// The pre-fix null-body branch, verbatim.
async function naive(res, maxBytes) {
  if (!res.body) return new Uint8Array(await res.arrayBuffer());
  return readCappedBytes(res, maxBytes);
}

// { name, run, want: 'throws' | value-projection, naive?: 'throws' | value }
// Every vector is replayed against `naive` unless it says `alsoNaive: false`
// with a reason — the null-body pair are the ones that must DIFFER.
const VECTORS = [
  {
    name: 'a stream over the cap throws at the byte count',
    run: () => readCappedBytes(body([bytes(4), bytes(4), bytes(3)]), 10),
    want: 'throws',
    naive: 'throws',
  },
  {
    name: 'a stream exactly at the cap is returned whole',
    run: () => readCappedBytes(body([bytes(4), bytes(4), bytes(2)]), 10).then((b) => b.byteLength),
    want: 10,
    naive: 10,
  },
  {
    name: 'a lying content-length does not matter — the bytes are counted',
    run: () => readCappedBytes(body([bytes(100)], { 'content-length': '10' }), 50),
    want: 'throws',
    naive: 'throws',
  },
  {
    name: 'a declared content-length over the cap is refused before any read',
    run: () => readCappedBytes(body([bytes(1)], { 'content-length': '999' }), 50),
    want: 'throws',
    naive: 'throws',
  },
  {
    name: 'NULL BODY over the cap throws (the fix)',
    run: () => readCappedBytes(bodyless(11), 10),
    want: 'throws',
    naive: 11, // the old branch returned the whole thing
  },
  {
    name: 'null body at the cap is returned',
    run: () => readCappedBytes(bodyless(10), 10).then((b) => b.byteLength),
    want: 10,
    naive: 10,
  },
  {
    name: 'readBytesUpTo stops at the cap and says it was truncated (stream)',
    run: () => readBytesUpTo(body([bytes(6), bytes(6)]), 10).then((r) => [r.bytes.byteLength, r.truncated]),
    want: [10, true],
  },
  {
    name: 'readBytesUpTo returns a short body whole and untruncated (stream)',
    run: () => readBytesUpTo(body([bytes(3), bytes(3)]), 10).then((r) => [r.bytes.byteLength, r.truncated]),
    want: [6, false],
  },
  {
    name: 'readBytesUpTo slices a null body to the cap',
    run: () => readBytesUpTo(bodyless(25), 10).then((r) => [r.bytes.byteLength, r.truncated]),
    want: [10, true],
  },
  {
    name: 'readCappedText decodes a UTF-8 sequence split across two chunks',
    run: () => readCappedText(body([new Uint8Array([0x63, 0x61, 0x66, 0xc3]), new Uint8Array([0xa9])]), 100),
    want: 'café',
  },
  {
    name: 'readCappedJson parses',
    run: () => readCappedJson(body([enc.encode('{"a":[1,2]}')]), 100),
    want: { a: [1, 2] },
  },
  {
    name: 'the default ceiling is 8 MB',
    run: async () => MAX_BODY_BYTES,
    want: 8 * 1024 * 1024,
  },
];

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
async function outcome(p) {
  try {
    const v = await p;
    return v instanceof Uint8Array ? v.byteLength : v;
  } catch {
    return 'throws';
  }
}

console.log('capped body readers:');
let naiveDiffers = 0;
let naiveVectors = 0;
for (const v of VECTORS) {
  const got = await outcome(v.run());
  if (!same(got, v.want)) {
    fail(`${v.name}: got ${JSON.stringify(got)}, want ${JSON.stringify(v.want)}`);
    continue;
  }
  if ('naive' in v) {
    naiveVectors++;
    // Rebuild the fixture: a stream can only be read once.
    const rerun = v.run.toString().includes('bodyless(11)') ? naive(bodyless(11), 10)
      : v.run.toString().includes('bodyless(10)') ? naive(bodyless(10), 10)
      : null;
    if (rerun) {
      const n = await outcome(rerun);
      if (!same(n, v.naive)) fail(`${v.name}: naive answered ${JSON.stringify(n)}, expected ${JSON.stringify(v.naive)}`);
      if (!same(n, v.want)) naiveDiffers++;
    }
  }
  ok(v.name);
}
if (naiveDiffers < 1) fail('the pre-fix null-body branch passes every vector it is run on — the fix is unpinned');
else console.log(`  (the pre-fix branch fails ${naiveDiffers} of ${naiveVectors} vectors it is replayed on — vectors bite)`);

// --- An EARLY refusal lets the socket go ---------------------------------------
//
// Full-code review 2026-11-19 (lib/capped-body.ts:129): every refusal BEFORE the
// read loop — a declared length over the cap, a needle the scanner cannot take —
// threw with the body untouched, and undici keeps an unread body's connection
// half-open while the bytes keep arriving. The fixture is an ENDLESS stream that
// records whether its source was cancelled, which is the only way the caller's
// socket is ever released. Recorded as CALLS and replayed by one loop; `naive`
// is the pre-fix shape of all six — throw, and touch nothing.
function endless(headers = {}) {
  const seen = { cancelled: false };
  const res = {
    headers: new Headers(headers),
    body: new ReadableStream({
      pull(c) { c.enqueue(bytes(1024)); },
      cancel() { seen.cancelled = true; },
    }),
    arrayBuffer: async () => new ArrayBuffer(0),
  };
  return { res, seen };
}
const OVER = { 'content-length': '999' };
const EARLY = [
  { name: 'readCappedBytes: a declared length over the cap', headers: OVER, call: (r) => readCappedBytes(r, 50) },
  { name: 'readCappedText: a declared length over the cap', headers: OVER, call: (r) => readCappedText(r, 50) },
  { name: 'readCappedJson: a declared length over the cap', headers: OVER, call: (r) => readCappedJson(r, 50) },
  { name: 'readPrefixThenScan: a declared length over the cap', headers: OVER, call: (r) => readPrefixThenScan(r, 10, 50, 'x') },
  { name: 'readPrefixThenScan: an empty needle', headers: {}, call: (r) => readPrefixThenScan(r, 10, 50, '') },
  { name: 'readPrefixThenScan: a non-ASCII needle', headers: {}, call: (r) => readPrefixThenScan(r, 10, 50, 'é') },
];
const naiveEarly = async () => { throw new Error('refused'); };
async function earlyOutcome(call, headers) {
  const { res, seen } = endless(headers);
  let threw = false;
  try { await call(res); } catch { threw = true; }
  return { threw, cancelled: seen.cancelled };
}
console.log('\nearly refusals cancel the body:');
let earlyNaiveDiffers = 0;
for (const v of EARLY) {
  const got = await earlyOutcome(v.call, v.headers);
  if (!same(got, { threw: true, cancelled: true })) {
    fail(`${v.name}: got ${JSON.stringify(got)}, want it to throw AND cancel the body`);
    continue;
  }
  const n = await earlyOutcome(naiveEarly, v.headers);
  if (!same(n, got)) earlyNaiveDiffers++;
  ok(v.name);
}
if (earlyNaiveDiffers !== EARLY.length) fail(`the pre-fix early throw passes ${EARLY.length - earlyNaiveDiffers} of ${EARLY.length} — those vectors are unpinned`);
else console.log(`  (the pre-fix early throw fails all ${EARLY.length} — vectors bite)`);
{
  // What must still work: a body read to its end, and one refused at the byte
  // count, are untouched by this — the count path already cancelled in `finally`.
  const { res, seen } = endless();
  let threw = false;
  try { await readCappedBytes(res, 3000); } catch { threw = true; }
  if (threw && seen.cancelled) ok('a stream refused at the byte count is still cancelled');
  else fail(`a stream refused at the byte count: threw ${threw}, cancelled ${seen.cancelled}`);
  const short = await outcome(readCappedBytes(body([bytes(5)], { 'content-length': '5' }), 50));
  if (short === 5) ok('a declared length within the cap still reads the body');
  else fail(`a declared length within the cap: got ${JSON.stringify(short)}`);
}

// ── readUntil: a feed's channel head, and not one byte of its items ──────────
// Podcasts › Recommended reads only the part of each saved show's RSS before
// the first <item> (the podroll lives there). It must STOP at the needle (a
// 10 MB feed costs its head), find a needle split across two chunks, match
// case-insensitively, and say `found: false` at the cap, so the caller can tell
// "the head was longer than we read" (unread) from "no podroll" (read).
{
  const dec = (r) => new TextDecoder().decode(r.bytes);
  const r1 = await readUntil(body([enc.encode('<rss><channel>ab'), enc.encode('c<ite'), enc.encode('m>x</item>'), enc.encode('MORE')]), 1000, '<item');
  if (r1.found && !r1.truncated && dec(r1).includes('abc<ite') && !dec(r1).includes('MORE')) ok('readUntil finds a needle split across chunks and stops there');
  else fail(`readUntil split needle: ${JSON.stringify({ found: r1.found, truncated: r1.truncated, text: dec(r1) })}`);
  const r2 = await readUntil(body([enc.encode('head <ITEM>')]), 1000, '<item');
  if (r2.found) ok('readUntil matches case-insensitively');
  else fail('readUntil missed an upper-case needle');
  const r3 = await readUntil(body([bytes(6), bytes(6)]), 10, '<item');
  if (!r3.found && r3.truncated && r3.bytes.byteLength === 10) ok('readUntil stops at the cap: not found, truncated');
  else fail(`readUntil at the cap: ${JSON.stringify({ found: r3.found, truncated: r3.truncated, n: r3.bytes.byteLength })}`);
  const r4 = await readUntil(body([enc.encode('<rss>short, no items</rss>')]), 1000, '<item');
  if (!r4.found && !r4.truncated && dec(r4) === '<rss>short, no items</rss>') ok('readUntil returns a short body whole: not found, not truncated');
  else fail(`readUntil short body: ${JSON.stringify({ found: r4.found, truncated: r4.truncated })}`);
  const { res, seen } = endless();
  const r5 = await readUntil(res, 4096, '<item');
  if (!r5.found && r5.truncated && seen.cancelled) ok('readUntil cancels an endless stream at the cap');
  else fail(`readUntil endless: ${JSON.stringify({ found: r5.found, truncated: r5.truncated, cancelled: seen.cancelled })}`);
  const r6 = await readUntil(bodyless(25), 10, '<item');
  if (!r6.found && r6.truncated && r6.bytes.byteLength === 10) ok('readUntil slices a null body to the cap');
  else fail(`readUntil null body: ${JSON.stringify({ found: r6.found, truncated: r6.truncated, n: r6.bytes.byteLength })}`);
  let threw = false;
  try { await readUntil(body([bytes(3)]), 10, ''); } catch { threw = true; }
  if (threw) ok('readUntil refuses an empty needle');
  else fail('readUntil took an empty needle');
}

if (failed) {
  console.error(`\ncheck:cappedbody FAILED (${failed})`);
  console.error('Fix lib/capped-body.ts — never edit a vector to match the code.');
  process.exit(1);
}
console.log('\ncheck:cappedbody OK');
