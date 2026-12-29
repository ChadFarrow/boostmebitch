// check:clipread — how much a clip's video may take from the podcast host (lib/clip-video/part-reader.ts).
//
// WHY THIS EXISTS. On Chad's iPhone a clip that needs 71 MB had read 730 MB of his mobile data
// (2026-12-29). WebKit lost the range on a redirect, the host sent the whole episode of 6 GB, and the
// reader went on up to the clip. A mistake here costs a person real money and is seen by nobody on a Mac.
// The browser's own half (WebKit, a service worker, a redirect) is `npm run e2e:clipread`.
//
// WHAT IT PINS, against real local servers:
//   - every request is a closed part; an open one from the library becomes 4 MB;
//   - a 200 of a large file is not read: the end address is asked, once, and then never the first one
//     again. A host that sends no parts at all is asked no more. A small file is read whole;
//   - an end address that ran out: the first address is asked again, for a new one;
//   - the limit holds for all reads together, tries and a host that sends more than was asked too, and
//     then every running read is ended and none begins;
//   - the library is not told the length of a part as the length of the file.
import { createServer } from 'node:http';
import { PART_BYTES, SMALL_FILE, partReader } from '../lib/clip-video/part-reader.ts';
import { readLimit } from '../lib/clip-video/looks.ts';
import { explainImportFree, importFreeProblems } from './import-free.mjs';

globalThis.document = { hidden: false, addEventListener() {}, removeEventListener() {} };
let fails = 0;
let count = 0;
let problem;
let tries;
const equal = (name, got, want) => {
  count += 1;
  if (JSON.stringify(got) !== JSON.stringify(want)) { fails += 1; console.error(`FAIL ${name}\n  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`); }
};
const problems = importFreeProblems('lib/clip-video/part-reader.ts');
if (problems.length) { explainImportFree('lib/clip-video/part-reader.ts', problems); fails += 1; }

const BIG = 6_000_000_000;
let sent = 0;
let asked = [];
const seen = {};
/** What the host does: `size`, `whole` (no parts), `gone` (status after n asks), `cut` (bytes, then the line breaks), `more` (ignores the end). */
let host = {};
const file = createServer((q, r) => {
  asked.push(`file ${q.headers.range ?? '-'}`);
  const size = host.size ?? BIG;
  if (host.gone?.(q.url)) { r.writeHead(403); if (host.sorry) { const more = () => { while (!r.destroyed && r.write(Buffer.alloc(65536))) sent += 65536; }; r.on('drain', more); more(); } else r.end(); return; }
  // Good for the 200 that names it and for one part, then gone.
  if (host.once && (seen[q.url] = (seen[q.url] ?? 0) + 1) > 2) { r.writeHead(403); r.end(); return; }
  const m = host.whole ? null : /^bytes=(\d+)-(\d*)$/.exec(q.headers.range ?? '');
  const from = m ? Number(m[1]) : 0;
  const to = Math.min(m?.[2] && !host.more ? Number(m[2]) : size - 1, size - 1);
  if (from >= size) { r.writeHead(416, { 'content-range': `bytes */${size}` }); r.end(); return; }
  r.writeHead(m ? 206 : 200, { 'content-length': to - from + 1, ...(m ? { 'content-range': `bytes ${from + (host.shift ?? 0)}-${to}/${size}` } : {}) });
  let left = to - from + 1;
  let gave = 0;
  const go = () => {
    while (left > 0 && !r.destroyed) {
      if (host.cut && gave >= host.cut) { r.destroy(); return; }
      const n = Math.min(left, 65536);
      left -= n; gave += n; sent += n;
      if (!r.write(Buffer.alloc(n, 7))) { r.once('drain', go); return; }
    }
    if (!r.destroyed) r.end();
  };
  go();
});
let turn = 0;
const door = createServer((q, r) => { asked.push(`door ${q.headers.range ?? '-'}`); turn += 1; r.writeHead(302, { location: `http://127.0.0.1:${file.address().port}/f${turn}` }); r.end(); });
await Promise.all([file, door].map((s) => new Promise((r) => { s.listen(0, '127.0.0.1', r); })));
const DOOR = `http://127.0.0.1:${door.address().port}/e/f`;
const DIRECT = `http://127.0.0.1:${file.address().port}/f`;

/** WebKit's fault 1: with a service worker the range is gone after a redirect to another origin. */
const real = globalThis.fetch;
const webkit = async (u, init) => {
  const first = await real(u, { ...init, redirect: 'manual' });
  if (first.status !== 302) return first;
  const res = await real(first.headers.get('location'), { signal: init.signal });
  Object.defineProperty(res, 'redirected', { value: true });
  return res;
};
const start = (h = {}, f = real) => { host = h; sent = 0; asked = []; turn = 0; globalThis.fetch = f; };
const range = (r, signal) => ({ headers: { Range: r }, signal });
const bytes = async (res) => (await res.arrayBuffer()).byteLength;
const fault = async (p) => { try { await p; return 'none'; } catch (e) { return e.problem ?? 'other'; } };

// ---- parts ---------------------------------------------------------------------------------------
start();
let got = 0;
let reader = partReader(DIRECT, 100e6, (n) => { got += n; });
let res = await reader.fetch(DIRECT, range('bytes=1000-'));
equal('an open range becomes one part of 4 MB', [await bytes(res), asked], [PART_BYTES, [`file bytes=1000-${1000 + PART_BYTES - 1}`]]);
equal('...every byte is told', got, PART_BYTES);
equal('...the length of the part is not told as the length of the file, and the range is', [res.headers.get('content-length'), res.headers.get('content-range')], [null, `bytes 1000-${1000 + PART_BYTES - 1}/${BIG}`]);
start();
equal('a closed range stays as it is', [await bytes(await reader.fetch(DIRECT, range('bytes=5-104'))), asked], [100, ['file bytes=5-104']]);
start({ size: 5000 });
equal('after the end of the file: the 416 itself', (await reader.fetch(DIRECT, range('bytes=5000-'))).status, 416);
start({ more: true });
reader = partReader(DIRECT, 100e6, () => {});
equal('a host that ignores the end of a range: only the part is given', await bytes(await reader.fetch(DIRECT, range('bytes=0-99999'))), 100_000);
equal('...and the rest is not taken', sent < 30e6, true);

// ---- the redirect --------------------------------------------------------------------------------
for (const [name, f, first] of [['a browser that keeps the range', real, [`door bytes=0-9`, `file bytes=0-9`]], ['WebKit, which loses it', webkit, ['door bytes=0-9', 'file -', 'file bytes=0-9']]]) {
  start({}, f);
  reader = partReader(DOOR, 100e6, () => {});
  equal(`${name}: the right bytes`, await bytes(await reader.fetch(DOOR, range('bytes=0-9'))), 10);
  equal('...with these requests', asked, first);
  equal('...the next part goes straight to the end address', [await bytes(await reader.fetch(DOOR, range('bytes=2800000000-2800000009'))), asked.slice(first.length)], [10, ['file bytes=2800000000-2800000009']]);
  equal('...and little more than the parts was sent', sent < 30e6, true);
  host = { gone: (u) => u === '/f1' };
  asked = [];
  equal('...an end address that ran out: a new one', [await bytes(await reader.fetch(DOOR, range('bytes=20-29'))), asked.filter((a) => a.startsWith('door')).length, asked.at(-1)], [10, 1, 'file bytes=20-29']);
}
start({ gone: () => true });
reader = partReader(DOOR, 100e6, () => {});
equal('an address that is gone for good: the status, and no loop', [(await reader.fetch(DOOR, range('bytes=0-9'))).status, asked.length], [403, 2]);

// ---- no parts ------------------------------------------------------------------------------------
for (const [name, at, f, asks] of [['a host with no parts', DIRECT, real, 1], ['...behind a redirect', DOOR, real, 3], ['...in WebKit', DOOR, webkit, 3]]) {
  start({ whole: true }, f);
  got = 0;
  reader = partReader(at, 100e6, (n) => { got += n; });
  equal(`${name}: refused, and not one byte is read`, [await fault(reader.fetch(at, range('bytes=2800000000-'))), got, asked.length, reader.over?.problem], ['no-parts', 0, asks, 'no-parts']);
  await new Promise((r) => { setTimeout(r, 100); });
  equal('...the download is ended', sent < 30e6, true);
  asked = [];
  equal('...and nothing more is asked', [await fault(reader.fetch(at, range('bytes=0-'))), asked], ['no-parts', []]);
}
start({ whole: true, size: 300_000 });
reader = partReader(DIRECT, 100e6, () => {});
res = await reader.fetch(DIRECT, range('bytes=0-'));
equal('a small file with no parts is read whole', [res.status, await bytes(res), res.headers.get('content-length')], [200, 300_000, '300000']);
equal('...and small is under 30 MB', SMALL_FILE < 30e6, true);
start({ shift: 7 });
reader = partReader(DIRECT, 100e6, () => {});
equal('other bytes than were asked: refused', await fault(reader.fetch(DIRECT, range('bytes=100-199'))), 'no-parts');

// ---- an error answer -----------------------------------------------------------------------------
start({ gone: () => true, sorry: true });
reader = partReader(DIRECT, 100e6, () => {});
res = await reader.fetch(DIRECT, range('bytes=0-9'));
await new Promise((r) => { setTimeout(r, 100); });
equal('an error with words that have no end: the status, and the words are not read', [res.status, res.body, sent < 30e6], [403, null, true]);
start({ once: true });
turn = 0;
reader = partReader(DOOR, 10e6, () => {});
globalThis.fetch = webkit;
problem = 'none';
tries = 0;
for (; problem === 'none' && tries < 30; tries += 1) problem = await fault(reader.fetch(DOOR, range(`bytes=${tries * 100}-${tries * 100 + 99}`)).then(bytes));
equal('a host whose end address is good for one part, in WebKit: each refused answer counts, so it ends', [problem !== 'none', tries < 12], [true, true]);

// ---- the limit -----------------------------------------------------------------------------------
start();
got = 0;
reader = partReader(DIRECT, 10e6, (n) => { got += n; });
const idle = await reader.fetch(DIRECT, range('bytes=900000000-'));
const idleBody = idle.body.getReader();
await idleBody.read();
problem = 'none';
for (let at = 0; problem === 'none' && at < 100e6; at += PART_BYTES) problem = await fault(reader.fetch(DIRECT, range(`bytes=${at}-`)).then(bytes));
equal('the limit ends it', [problem, reader.over?.problem], ['too-much', 'too-much']);
equal('...at once', got > 9e6 && got < 10.2e6, true);
equal('...with the other read that ran', await fault((async () => { for (;;) if ((await idleBody.read()).done) return; })()), 'too-much');
asked = [];
equal('...and no request goes out after it', [await fault(reader.fetch(DIRECT, range('bytes=0-9'))), asked], ['too-much', []]);
start({ cut: 1_000_000 });
got = 0;
reader = partReader(DIRECT, 10e6, (n) => { got += n; });
tries = 0;
for (problem = 'other'; problem === 'other' && tries < 100; tries += 1) problem = await fault(reader.fetch(DIRECT, range('bytes=0-')).then(bytes));
equal('tries count too: a line that breaks again and again', [problem, tries < 30, got < 10.2e6], ['too-much', true, true]);

// ---- how much ------------------------------------------------------------------------------------
equal('the limit: about twice what the screen said, never 100 MB over it, never 900 MB', [readLimit(120, 71e6), readLimit(30, 11e6), readLimit(120, 700e6), readLimit(120, 6e9), readLimit(120, null, 10_000_000)], [158e6, 38e6, 800e6, 900e6, 900e6]);
equal('...with nothing said, 10 Mbit a second', [readLimit(120, null), readLimit(10, undefined)], [180e6, 42.5e6]);
// An MP3 joined from parts is read from its start: 192 kbit a second up to a clip at 2:58:00 is 257 MB.
equal('...the sound alone, late in a long MP3: enough for the read from its start', readLimit(120, null, 10_800) > 10_800 * 24e3, true);
equal('...and of a video file: as much as with the picture', [readLimit(120, 120e6, 6236), readLimit(120, null, 200)], [readLimit(120, 120e6), readLimit(120, null)]);

for (const s of [file, door]) { s.closeAllConnections(); s.close(); }
console.log(fails ? `check:clipread — ${fails} failed` : `check:clipread — all ${count} ok`);
process.exit(fails ? 1 : 0);
