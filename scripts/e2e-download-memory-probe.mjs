// Measures the two ways to store a download, in Chrome or in WebKit, with no app:
// a page of its own runs each storage path on a local file and plays it back.
//
//   npm run e2e:dlprobe                                  # Chrome
//   BROWSER=webkit PLAYWRIGHT_MODULE=~/tools/playwright/node_modules/playwright/index.mjs npm run e2e:dlprobe
//   SIZE_MB=300 RATE_MBPS=2 ONLY=parts HOST_PORT=4043 MEM_OUT=probe.json
//
// ONLY=today or ONLY=parts runs one path in a fresh browser. Use it for WebKit's
// numbers: WebKit lets no script force a GC, so a second path starts on a base
// that still holds the first one's memory.
//
// WHY. `e2e:dlmemory` measures the app, in Chrome. The plan in
// https://github.com/ChadFarrow/boostmebitch/pull/821 moves the bytes
// from one Cache API entry to 8 MiB Blob parts in IndexedDB, and three WebKit
// questions decide whether that helps an iPhone at all, before any app code
// changes: how much today's path costs there, whether an IndexedDB Blob stays
// on disk when it is read back, and whether a Blob joined from parts plays and
// seeks. iOS itself cannot be measured here (no jetsam, other limits); WebKit on
// Linux is the nearest engine.
//
// THE PATHS, each on one file of SIZE_MB, with its own peak:
// - `today`:      fetch → every chunk in an array → one Blob → one `cache.put`
//                 (what `downloadBytes` does).
// - `today-play`: `cache.match` → `.blob()` → a blob: URL → <audio> → seek to 90%
//                 (what `getObjectUrl` does).
// - `parts`:      fetch → an 8 MiB buffer → one Blob per part, each `put` into
//                 IndexedDB and awaited to its commit (the planned writer).
// - `parts-play`: one primary-key range `getAll` → `new Blob(parts)` → <audio> →
//                 seek to 90% (the planned reader; no index, WebKit bug 292142).
//
// THE BROWSERS. Chrome through `scripts/cdp.mjs` (muted by `--mute-audio`).
// WebKit through Playwright, which this repo does not depend on: a local or
// global install (`scripts/playwright-global.mjs`), or the index.mjs that
// PLAYWRIGHT_MODULE names, plus `npx playwright install webkit`. WebKit has no mute flag, so the context
// gets vibe-kit's MUTE_MEDIA init script before the page loads (the file is WAV
// silence in any case). It runs on a normal profile, as Safari and the Home
// Screen app do; PRIVATE=1 runs a private context, where WebKit can refuse a Blob
// in IndexedDB (bug 268037 on Safari 17.0-17.3; Playwright's WPE build still did
// on 2026-12-06), which is reported as a note. Chrome's base and after are taken
// after a forced GC; WebKit offers none to a script, so its base is a 3 s rest.
//
// It PASSES when each path stores the whole file and each play reaches 90%.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { checker, exit, launchChrome, wait } from './cdp.mjs';
import { PAGE_FENCE } from './no-public-relays.mjs';
import { loadPlaywright } from './playwright-global.mjs';
import { MB, childPid, chromeKind, chromeRootPid, procAvailable, sampleTree, webkitKind } from './proc-memory.mjs';

if (!procAvailable()) {
  console.error('e2e:dlprobe reads /proc/<pid>/smaps_rollup, so it runs on Linux only.');
  process.exit(2);
}
const BROWSER = process.env.BROWSER ?? 'chrome';
const PRIVATE = BROWSER === 'webkit' && process.env.PRIVATE === '1';
const SIZE = Math.round(Number(process.env.SIZE_MB ?? 300) * MB);
const PART_BYTES = 8 * 1024 * 1024;
const ONLY = new Set((process.env.ONLY ?? 'today,parts').split(',').map((x) => x.trim()));
/** Bytes per second the host sends; 0 = as fast as the socket takes them. */
const RATE = Math.round(Number(process.env.RATE_MBPS ?? 0) * MB);

// ---- the host: the page, and one WAV of SIZE bytes --------------------------
function wavHeader(size) {
  const b = Buffer.alloc(44);
  const data = size - 44;
  b.write('RIFF', 0); b.writeUInt32LE(36 + data, 4); b.write('WAVE', 8); b.write('fmt ', 12);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(8000, 24); b.writeUInt32LE(16000, 28); b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(data, 40);
  return b;
}
const ZEROS = Buffer.alloc(1 << 20);
const PAGE = `<!doctype html><meta charset="utf-8"><title>download memory probe</title>
<script>
const PART_BYTES = ${PART_BYTES};
const TYPE = 'audio/wav';
async function readAll(url, onChunk) {
  const res = await fetch(url, { cache: 'no-store' });
  const reader = res.body.getReader();
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return n;
    n += value.byteLength;
    await onChunk(value);
  }
}
function openDb() {
  return new Promise((resolve, reject) => {
    const q = indexedDB.open('probe-parts', 1);
    q.onupgradeneeded = () => q.result.createObjectStore('parts', { keyPath: ['k', 'i'] });
    q.onsuccess = () => resolve(q.result);
    q.onerror = () => reject(q.error);
  });
}
function inTx(db, mode, fn) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction('parts', mode);
    let out;
    const req = fn(tx.objectStore('parts'));
    if (req) req.onsuccess = () => { out = req.result; };
    tx.oncomplete = () => resolve(out);
    tx.onabort = () => reject(tx.error || new Error('aborted'));
  });
}
// Plays a Blob in a fresh <audio>, seeks to 90%, and plays 2 s. A second try in a
// new element when the first fails: WebKit's Linux media backend (WPE, GStreamer)
// answered error 4 now and then for a Blob that played on the next try, on the
// Cache path that ships today as well as on joined parts (2026-12-06). Two
// failures in a row are a real one.
async function playOnce(blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('audio');
  a.preload = 'auto';
  document.body.append(a);
  const failed = () => new Error('media error ' + (a.error && a.error.code));
  try {
    a.src = url;
    await new Promise((resolve, reject) => { a.onloadedmetadata = resolve; a.onerror = () => reject(failed()); setTimeout(() => reject(new Error('no metadata in 20 s')), 20000); });
    a.currentTime = a.duration * 0.9;
    await new Promise((resolve, reject) => { a.onseeked = resolve; a.onerror = () => reject(failed()); setTimeout(() => reject(new Error('no seek in 20 s')), 20000); });
    await a.play().catch(() => {});
    await new Promise((r) => setTimeout(r, 2000));
    return { duration: a.duration, at: a.currentTime };
  } finally {
    a.removeAttribute('src');
    a.load();
    a.remove();
    URL.revokeObjectURL(url);
  }
}
async function play(blob) {
  try {
    return { ...(await playOnce(blob)), tries: 1 };
  } catch (first) {
    return { ...(await playOnce(blob)), tries: 2, firstError: String(first.message || first) };
  }
}
window.probe = {
  async today(url) {
    const chunks = [];
    const n = await readAll(url, (v) => { chunks.push(v); });
    const blob = new Blob(chunks, { type: TYPE });
    chunks.length = 0;
    const cache = await caches.open('probe');
    await cache.put('/stored.wav', new Response(blob, { headers: { 'content-type': TYPE } }));
    const back = await cache.match('/stored.wav');
    return { bytes: n, stored: Number((await back.blob()).size) };
  },
  async todayPlay() {
    const res = await (await caches.open('probe')).match('/stored.wav');
    return play(await res.blob());
  },
  async parts(url) {
    const db = await openDb();
    let buf = [];
    let held = 0;
    let start = 0;
    let i = 0;
    const flush = async () => {
      if (!held) return;
      const blob = new Blob(buf);
      buf = [];
      await inTx(db, 'readwrite', (s) => s.put({ k: 'stored', i, start, bytes: held, blob }));
      i += 1;
      start += held;
      held = 0;
    };
    // Exact PART_BYTES parts, whatever size the stream's chunks are: WebKit's
    // reader gave about 16.7 MB chunks where Chrome's gave 64 KB (2026-12-06).
    const n = await readAll(url, async (v) => {
      for (let at = 0; at < v.byteLength;) {
        const take = Math.min(PART_BYTES - held, v.byteLength - at);
        buf.push(v.subarray(at, at + take));
        held += take;
        at += take;
        if (held === PART_BYTES) await flush();
      }
    });
    await flush();
    const rows = await inTx(db, 'readonly', (s) => s.getAll(IDBKeyRange.bound(['stored', 0], ['stored', Infinity])));
    db.close();
    return { bytes: n, parts: rows.length, stored: rows.reduce((a, r) => a + r.blob.size, 0) };
  },
  async partsPlay() {
    const db = await openDb();
    const rows = await inTx(db, 'readonly', (s) => s.getAll(IDBKeyRange.bound(['stored', 0], ['stored', Infinity])));
    db.close();
    return play(new Blob(rows.map((r) => r.blob), { type: TYPE }));
  },
  async clear() {
    await caches.delete('probe');
    await new Promise((r) => { const d = indexedDB.deleteDatabase('probe-parts'); d.onsuccess = d.onerror = d.onblocked = () => r(); });
    return true;
  },
};
</script>`;
const server = createServer((req, res) => {
  if (req.url === '/' || req.url === '/probe.html') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(PAGE);
    return;
  }
  if (req.url.startsWith('/file.wav')) {
    res.writeHead(200, { 'Content-Type': 'audio/wav', 'Content-Length': String(SIZE), 'Cache-Control': 'no-store' });
    let sent = 0;
    let closed = false;
    res.on('close', () => { closed = true; });
    (async () => {
      res.write(wavHeader(SIZE));
      sent = 44;
      while (!closed && sent < SIZE) {
        const z = ZEROS.subarray(0, Math.min(RATE ? Math.max(1, Math.round(RATE / 10)) : ZEROS.length, SIZE - sent));
        sent += z.length;
        if (RATE) { res.write(z); await wait(100); } else if (!res.write(z)) await new Promise((r) => res.once('drain', r));
      }
      if (!closed) res.end();
    })();
    return;
  }
  res.writeHead(404);
  res.end();
});
await new Promise((resolve) => server.listen(Number(process.env.HOST_PORT ?? 0), '127.0.0.1', resolve));
const ORIGIN = `http://127.0.0.1:${server.address().port}`;

// ---- the browser --------------------------------------------------------------
// One shape for both: `run(expr)` evaluates in the page and resolves its value,
// `gc()` collects when the browser lets a script ask, `root` is the process tree.
let run;
let gc;
let root;
let close;
if (BROWSER === 'chrome') {
  const chrome = await launchChrome({ name: 'dlprobe' });
  const { send, js } = chrome.page;
  await send('Page.enable');
  await send('Page.navigate', { url: `${ORIGIN}/probe.html` });
  for (let i = 0; i < 100 && !(await js('!!window.probe').catch(() => false)); i++) await wait(100);
  run = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description ?? 'page threw');
    return r.result?.result?.value;
  };
  gc = () => send('HeapProfiler.collectGarbage').catch(() => {});
  root = chromeRootPid(chrome.profile);
  close = () => chrome.close();
} else if (BROWSER === 'webkit') {
  // Playwright is not a dependency of this repo (scripts/playwright-global.mjs);
  // PLAYWRIGHT_MODULE names an install that is neither local nor global.
  const where = (process.env.PLAYWRIGHT_MODULE ?? '').replace(/^~(?=\/)/, homedir());
  let pw;
  try {
    pw = where ? await import(pathToFileURL(where).href) : await loadPlaywright();
  } catch (e) {
    console.error(`BROWSER=webkit needs Playwright and its WebKit (npx playwright install webkit): ${e.message}`);
    server.close();
    process.exit(2);
  }
  const webkit = pw.webkit ?? pw.default?.webkit;
  // A normal profile by default, as Safari and the Home Screen app have. PRIVATE=1
  // runs a private (ephemeral) context, where WebKit may refuse a Blob in IndexedDB.
  const profile = PRIVATE ? null : mkdtempSync(join(tmpdir(), 'bmb-e2e-dlprobe-webkit-'));
  let browser = null;
  const context = PRIVATE
    ? await (browser = await webkit.launch({ headless: true })).newContext()
    : await webkit.launchPersistentContext(profile, { headless: true });
  root = childPid(process.pid, /pw_run\.sh/);
  await context.addInitScript(PAGE_FENCE);
  // vibe-kit's MUTE_MEDIA (docs/claude-reference/mute-chrome.md), before any page loads.
  await context.addInitScript(() => {
    const P = HTMLMediaElement.prototype;
    const m = Object.getOwnPropertyDescriptor(P, 'muted');
    const v = Object.getOwnPropertyDescriptor(P, 'volume');
    const hush = (el) => { m.set.call(el, true); v.set.call(el, 0); };
    Object.defineProperty(P, 'muted', { ...m, set() { m.set.call(this, true); } });
    Object.defineProperty(P, 'volume', { ...v, set() { v.set.call(this, 0); } });
    const play = P.play;
    P.play = function () { hush(this); return play.call(this); };
    for (const e of ['loadstart', 'play', 'playing']) {
      document.addEventListener(e, (ev) => { if (ev.target instanceof HTMLMediaElement) hush(ev.target); }, true);
    }
  });
  const page = context.pages()[0] ?? await context.newPage();
  await page.goto(`${ORIGIN}/probe.html`);
  await page.waitForFunction(() => !!window.probe);
  run = (expr) => page.evaluate(expr);
  gc = async () => {};
  close = async () => {
    await context.close().catch(() => {});
    if (browser) await browser.close().catch(() => {});
    if (profile) rmSync(profile, { recursive: true, force: true });
  };
} else {
  console.error(`BROWSER must be chrome or webkit, not ${BROWSER}.`);
  process.exit(2);
}
if (!(root > 0)) {
  console.error(`Could not find the ${BROWSER} process of this run.`);
  server.close();
  await close();
  process.exit(1);
}
const kindOf = BROWSER === 'chrome' ? chromeKind : webkitKind;
const sample = () => sampleTree(root, kindOf);

// ---- the meter ------------------------------------------------------------------
const mean = (xs, k) => xs.reduce((a, x) => a + x[k], 0) / Math.max(1, xs.length);
async function settle() {
  await gc();
  await wait(BROWSER === 'chrome' ? 1000 : 3000);
  const xs = [];
  for (let i = 0; i < 8; i++) { xs.push(sample()); await wait(250); }
  return { renderer: mean(xs, 'renderer'), total: mean(xs, 'total') };
}
const results = [];
const t = checker();
async function measure(name, expr) {
  const base = await settle();
  const peak = { renderer: 0, total: 0 };
  let running = true;
  const sampler = (async () => {
    while (running) {
      const s = sample();
      peak.renderer = Math.max(peak.renderer, s.renderer);
      peak.total = Math.max(peak.total, s.total);
      await wait(250);
    }
  })();
  const t0 = Date.now();
  let value = null;
  let error = null;
  try { value = await run(expr); } catch (e) { error = String(e.message ?? e).slice(0, 200); }
  const secs = (Date.now() - t0) / 1000;
  await wait(1500);
  running = false;
  await sampler;
  const after = await settle();
  const r = {
    name, value, error, secs: Math.round(secs * 10) / 10,
    renderer: { base: base.renderer, peak: peak.renderer, rise: peak.renderer - base.renderer, after: after.renderer },
    total: { base: base.total, peak: peak.total, rise: peak.total - base.total, after: after.total },
  };
  results.push(r);
  const f = (x) => x.toFixed(0).padStart(5);
  console.log(`  ${name.padEnd(10)} page ${f(r.renderer.base)} → ${f(r.renderer.peak)} MB (rise ${f(r.renderer.rise)}, after ${f(r.renderer.after)})`
    + ` · all ${f(r.total.base)} → ${f(r.total.peak)} MB (rise ${f(r.total.rise)}, after ${f(r.total.after)}) · ${r.secs} s`
    + (value?.tries === 2 ? ` · played on the second try (${value.firstError})` : '')
    + (error ? ` · ERROR ${error}` : ''));
  return r;
}

console.log(`${BROWSER}${PRIVATE ? ' (private context)' : ''}, ${RATE ? `${RATE / MB} MB/s` : 'full speed'}, file ${SIZE / MB} MB, parts of ${PART_BYTES} bytes. PSS in MB (1 MB = 1,000,000 bytes).`);
await run('window.probe.clear()');
if (ONLY.has('today')) {
  const today = await measure('today', `window.probe.today('${ORIGIN}/file.wav')`);
  t.ok(`today: the whole file is stored (${SIZE} bytes)`, today.value?.stored === SIZE);
  const todayPlay = await measure('today-play', 'window.probe.todayPlay()');
  t.ok('today-play: plays and seeks to 90%', todayPlay.value && todayPlay.value.at >= todayPlay.value.duration * 0.89);
  await run('window.probe.clear()');
}
if (ONLY.has('parts')) {
const parts = await measure('parts', `window.probe.parts('${ORIGIN}/file.wav')`);
const partsStored = parts.value?.stored === SIZE && parts.value?.parts === Math.ceil(SIZE / PART_BYTES);
if (PRIVATE && !partsStored) {
  // What the plan's probe is for: this context refuses a Blob in IndexedDB, so the
  // app must keep the in-memory path here. Reported, not failed.
  console.log(`  note a private WebKit context refused the parts: ${parts.error ?? JSON.stringify(parts.value)}`);
} else {
  t.ok(`parts: the whole file is stored in ${Math.ceil(SIZE / PART_BYTES)} parts`, partsStored);
  const partsPlay = await measure('parts-play', 'window.probe.partsPlay()');
  t.ok('parts-play: the joined Blob plays and seeks to 90%', partsPlay.value && partsPlay.value.at >= partsPlay.value.duration * 0.89);
}
}
await run('window.probe.clear()');

if (process.env.MEM_OUT) {
  writeFileSync(process.env.MEM_OUT, JSON.stringify({ browser: BROWSER, private: PRIVATE, rateBytesPerSec: RATE, sizeBytes: SIZE, partBytes: PART_BYTES, at: new Date().toISOString(), results }, null, 2));
}
server.close();
await close();
console.log(`\n${t.count - t.fails}/${t.count} passed`);
await exit(t.fails ? 1 : 0);
