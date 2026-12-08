// Measures how much MEMORY a download costs, in a real browser, through the
// app's own download path: DOWNLOAD + QUEUE ALL on NEW EPISODES, the engine,
// `downloadBytes`, and the store.
//
//   npm run build && npx next start -p 4041              # in another terminal
//   APP_URL=http://127.0.0.1:4041 npm run e2e:dlmemory
//   SIZE_MB=300 ONLY=single,play,pair MEM_OUT=mem.json MAX_RENDERER_MB=64 MAX_TOTAL_MB=96
//   RATE_MBPS=2 ...                                       # the host's rate (default: full speed)
//
// WHY. `downloadBytes` held the whole file in memory (`chunks`), copied it into
// one Blob, and stored that with one `cache.put`, so a 222 MB episode cost about
// twice its size before it was saved (#813), and twice that with two downloads at
// once (the slow-host rule). iOS can close a tab that uses that much. The plan in
// https://github.com/ChadFarrow/boostmebitch/pull/821 writes the file in parts as
// it arrives (PR 3); this is the number it had to move, measured before and
// after on the same machine (docs/downloads.md, "What a download costs in
// memory"). Every case also checks that each file is 8 MiB PARTS that join to
// its size, and that no part is left without a record.
//
// HOW IT MEASURES. Linux only: every 250 ms it reads `Pss` for the run's Chrome
// and each of its descendants (`proc-memory.mjs`), and sums them by kind
// (renderer, browser, utility, gpu).
// A case's BASE is the mean over 2 s after a forced GC, before the press; PEAK is
// the highest sample while the case runs; AFTER is the mean over 2 s after a GC
// once it ended. The rise (peak - base) is the number that matters.
//
// THE CASES.
// - `single`: one file of SIZE_MB from a local host at full speed, or at
//             RATE_MBPS.
// - `play`:   that file played from /downloads, then a seek to 90%.
// - `pair`:   two files at once. B is slow (60 KB/s) for 32 s, so the slow-host
//             rule starts C beside it, then both arrive at 20 MB/s (or at
//             RATE_MBPS) and are held together, as Chad's 94 KB/s host and the
//             next row were.
// THE RATE. For the Cache path the rate changed only how long the file was held.
// For parts it changes the number: at full speed Chrome's network service reads
// ahead of a page that is busy writing, so the limits are judged at RATE_MBPS=2,
// a network's rate (docs/downloads.md), and the full-speed rise is reported.
//
// THE HOST is a local Node server with `Access-Control-Allow-Origin: *`, so the
// download takes the DIRECT path. The proxied path (`/api/audio`) runs the same
// buffering code, and the route refuses a loopback host (`safeFetch`), so it
// cannot be pointed here. Bodies are real WAV (silence), so the player decodes
// them. `/api/feed` and `/api/new-episodes` are answered by CDP, as in
// `e2e:slowdl`; nothing reaches Podcast Index. HOST_PORT picks its port (0 = any;
// the sandbox allows 4000-4099).
//
// It PASSES when every file is stored whole (its record's `sizeBytes`). With
// MAX_RENDERER_MB / MAX_TOTAL_MB set, a rise above either fails too.
import { writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { RESET_DOWNLOADS, storedFiles } from './dl-storage.mjs';
import { MB, chromeKind, chromeRootPid, procAvailable, sampleTree } from './proc-memory.mjs';

if (!procAvailable()) {
  console.error('e2e:dlmemory reads /proc/<pid>/smaps_rollup, so it runs on Linux only.');
  process.exit(2);
}

const APP = process.env.APP_URL ?? 'http://127.0.0.1:3000';
await requireApp(`${APP}/privacy`, `Nothing is serving ${APP}. Start it with \`npm run build && npx next start\` in another terminal.`);

const SIZE = Math.round(Number(process.env.SIZE_MB ?? 300) * MB);
/** The host's rate in bytes/s, or null for full speed. */
const RATE = process.env.RATE_MBPS ? Number(process.env.RATE_MBPS) * MB : null;
const ONLY = new Set((process.env.ONLY ?? 'single,play,pair').split(',').map((s) => s.trim()));
const LIMIT = {
  renderer: process.env.MAX_RENDERER_MB ? Number(process.env.MAX_RENDERER_MB) : null,
  total: process.env.MAX_TOTAL_MB ? Number(process.env.MAX_TOTAL_MB) : null,
};

// ---- the host ---------------------------------------------------------------
/** The 44-byte header of a WAV of exactly `size` bytes: 8 kHz mono 16-bit. */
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
const FULL = Infinity;
/** Per letter: the size, and the rate (bytes/s) until each time (ms after the request). */
const plan = {};
const log = [];
const T0 = Date.now();
const server = createServer((req, res) => {
  const cors = { 'Access-Control-Allow-Origin': '*' };
  const L = (req.url.match(/^\/ep-([A-Z])\.wav/) ?? [])[1];
  const p = L && plan[L];
  if (!p) { res.writeHead(404, cors); res.end('gone'); return; }
  const fetched = req.headers['sec-fetch-dest'] === 'empty';
  const rec = { L, fetched, start: (Date.now() - T0) / 1000, end: null };
  if (fetched) log.push(rec);
  res.writeHead(200, { ...cors, 'Content-Type': 'audio/wav', 'Content-Length': String(p.size) });
  const started = Date.now();
  let sent = 0;
  let closed = false;
  res.on('close', () => { closed = true; rec.end = (Date.now() - T0) / 1000; });
  const rateNow = () => (p.rates.find((r) => Date.now() - started < r.until) ?? { bps: FULL }).bps;
  const chunk = (n) => {
    const head = sent === 0 ? wavHeader(p.size) : null;
    const want = Math.min(n, p.size - sent);
    const parts = [];
    let left = want;
    if (head) { const h = head.subarray(0, Math.min(44, left)); parts.push(h); left -= h.length; }
    while (left > 0) { const z = ZEROS.subarray(0, Math.min(ZEROS.length, left)); parts.push(z); left -= z.length; }
    sent += want;
    return Buffer.concat(parts);
  };
  (async () => {
    while (!closed && sent < p.size) {
      const bps = rateNow();
      if (bps === FULL) {
        if (!res.write(chunk(ZEROS.length))) await new Promise((r) => res.once('drain', r));
      } else {
        res.write(chunk(Math.max(1, Math.round(bps / 10))));
        await wait(100);
      }
    }
    if (!closed) res.end();
  })();
});
const HOST_PORT = Number(process.env.HOST_PORT ?? 0);
await new Promise((resolve) => server.listen(HOST_PORT, '127.0.0.1', resolve));
const HOST = `http://127.0.0.1:${server.address().port}`;

// ---- the fixture (as e2e:slowdl) --------------------------------------------
const ids = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
const nowSec = () => Math.floor(Date.now() / 1000);
const showOf = (L) => ({
  id: 8200 + ids.indexOf(L), podcastGuid: `e2e-mem-show-${L}`, title: `Memory Show ${L}`,
  author: 'e2e', url: `https://feeds.e2e.invalid/mem-${L}.xml`, medium: 'podcast', addedAt: 1700000000000,
});
const row = (L, i) => ({
  id: 892000 + ids.indexOf(L), guid: `e2e-mem-ep-${L}`, feedId: showOf(L).id, title: `Episode ${L}`,
  datePublished: nowSec() - 3600 * (i + 1), duration: Math.round((plan[L].size - 44) / 16000),
  enclosureUrl: `${HOST}/ep-${L}.wav`, enclosureType: 'audio/wav', enclosureLength: plan[L].size,
});
const feedEpisode = (L) => ({ ...row(L, 0), id: 1892000 + ids.indexOf(L) });

const t = checker();
const chrome = await launchChrome({ name: 'dlmemory' });
const { page } = chrome;
const { send, js, on } = page;
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64');
on(async (m) => {
  if (m.method !== 'Fetch.requestPaused') return;
  const { requestId, request } = m.params;
  const u = new URL(request.url);
  try {
    if (u.pathname === '/api/feed' && u.searchParams.get('id')) {
      const L = ids[Number(u.searchParams.get('id')) - 8200];
      const ok = L && plan[L];
      const body = ok ? { podcast: { ...showOf(L), addedAt: undefined }, episodes: [feedEpisode(L)] } : { error: 'not found' };
      await send('Fetch.fulfillRequest', {
        requestId, responseCode: ok ? 200 : 404,
        responseHeaders: [{ name: 'content-type', value: 'application/json' }], body: b64(body),
      });
      return;
    }
    if (u.pathname === '/api/new-episodes') {
      const asked = (u.searchParams.get('feeds') ?? '').split(',').map(Number).filter(Boolean);
      await send('Fetch.fulfillRequest', {
        requestId, responseCode: 200,
        responseHeaders: [{ name: 'content-type', value: 'application/json' }],
        body: b64({ episodes: [], covered: asked, truncated: false }),
      });
      return;
    }
    await send('Fetch.continueRequest', { requestId });
  } catch {
    // The page navigated away under a paused request.
  }
});
await send('Page.enable');
await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
await send('Fetch.enable', { patterns: [
  { urlPattern: '*/api/feed*', requestStage: 'Request' },
  { urlPattern: '*/api/new-episodes*', requestStage: 'Request' },
] });

const until = async (expr, ms = 15000) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await js(expr).catch(() => null);
    if (v || Date.now() > end) return v;
    await wait(250);
  }
};
async function open(letters) {
  log.length = 0;
  await send('Page.navigate', { url: `${APP}/privacy` });
  await until('document.readyState === "complete"');
  const favs = Object.fromEntries(letters.map((L) => [showOf(L).podcastGuid, showOf(L)]));
  const marks = Object.fromEntries(letters.map((L) => [showOf(L).podcastGuid, nowSec()]));
  const rec = { checkedAt: Date.now(), marks, seeded: marks, rows: letters.map((L, i) => row(L, i)) };
  await js(`(async () => { localStorage.clear();
    ${RESET_DOWNLOADS}
    localStorage.setItem('bmb:favorites:guest', ${JSON.stringify(JSON.stringify(favs))});
    localStorage.setItem('bmb:newmarks:guest', ${JSON.stringify(JSON.stringify(rec))});
    return true; })()`);
  await send('Page.navigate', { url: `${APP}/podcasts` });
  if (!(await until(`!!document.querySelector('[data-batch="button"]')`, 45000))) {
    t.fail('the section rendered its button within 45 s', JSON.stringify(await js(`document.body.innerText.slice(0, 300)`)));
    await finish();
  }
  await wait(1600);
}
async function press(re) {
  const at = await js(`(() => {
    const b = [...document.querySelectorAll('button')]
      .find((x) => ${re}.test((x.textContent || '').trim()) || ${re}.test(x.getAttribute('aria-label') || ''));
    if (!b) return null;
    b.scrollIntoView({ block: 'center' });
    const r = b.getBoundingClientRect();
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
  })()`);
  if (!at) return false;
  await wait(250);
  for (const type of ['mousePressed', 'mouseReleased']) {
    await send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'left', clickCount: 1 });
  }
  return true;
}
const startRun = async () => {
  await press('/DOWNLOAD \\+ QUEUE ALL/');
  await until(`!!document.querySelector('[data-batch="ask"]')`, 5000);
  await press('/^DOWNLOAD \\+ QUEUE$/');
};
/** `L:sizeBytes` of every stored download record, sorted. */
const stored = () => js(`new Promise((resolve) => {
  const req = indexedDB.open('BmbDownloadsDB');
  req.onerror = () => resolve(null);
  req.onsuccess = () => {
    const db = req.result;
    if (![...db.objectStoreNames].includes('downloads')) { db.close(); resolve([]); return; }
    const all = db.transaction('downloads', 'readonly').objectStore('downloads').getAll();
    all.onsuccess = () => { db.close(); resolve(all.result.map((r) => (r.itemGuid || '').replace('e2e-mem-ep-', '') + ':' + r.sizeBytes).sort()); };
    all.onerror = () => { db.close(); resolve(null); };
  };
})`);
const storedAll = async (letters) => {
  const s = await stored();
  return !!s && letters.every((L) => s.includes(`${L}:${plan[L].size}`));
};

// ---- the meter --------------------------------------------------------------
const browserPid = chromeRootPid(chrome.profile);
if (!(browserPid > 0)) {
  console.error('Could not find the browser process of this run.');
  await chrome.close();
  process.exit(1);
}
const sample = () => sampleTree(browserPid, chromeKind);
const mean = (xs, k) => xs.reduce((a, x) => a + x[k], 0) / Math.max(1, xs.length);
async function settle() {
  await send('HeapProfiler.collectGarbage').catch(() => {});
  await wait(1000);
  const xs = [];
  for (let i = 0; i < 8; i++) { xs.push(sample()); await wait(250); }
  return { renderer: mean(xs, 'renderer'), total: mean(xs, 'total') };
}
/** Runs `act`, samples until `done()` answers true (or `ms` passes), and reports. */
async function measure(name, act, done, ms) {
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
  await act();
  const end = Date.now() + ms;
  let ok = false;
  while (Date.now() < end) {
    if (await done().catch(() => false)) { ok = true; break; }
    await wait(500);
  }
  const secs = (Date.now() - t0) / 1000;
  await wait(2000);
  running = false;
  await sampler;
  const after = await settle();
  const r = {
    name, ok, secs: Math.round(secs),
    renderer: { base: base.renderer, peak: peak.renderer, rise: peak.renderer - base.renderer, after: after.renderer },
    total: { base: base.total, peak: peak.total, rise: peak.total - base.total, after: after.total },
  };
  results.push(r);
  const f = (x) => x.toFixed(0).padStart(5);
  console.log(`  ${name.padEnd(7)} renderer ${f(r.renderer.base)} → ${f(r.renderer.peak)} MB (rise ${f(r.renderer.rise)}, after ${f(r.renderer.after)})`
    + ` · all ${f(r.total.base)} → ${f(r.total.peak)} MB (rise ${f(r.total.rise)}, after ${f(r.total.after)}) · ${r.secs} s`);
  return r;
}
const results = [];
function judge(r) {
  if (LIMIT.renderer !== null) t.ok(`${r.name}: the renderer rose ${r.renderer.rise.toFixed(0)} MB, at most ${LIMIT.renderer} MB`, r.renderer.rise <= LIMIT.renderer);
  if (LIMIT.total !== null) t.ok(`${r.name}: all processes rose ${r.total.rise.toFixed(0)} MB, at most ${LIMIT.total} MB`, r.total.rise <= LIMIT.total);
}

async function finish() {
  if (process.env.MEM_OUT) {
    writeFileSync(process.env.MEM_OUT, JSON.stringify({ sizeBytes: SIZE, app: APP, at: new Date().toISOString(), results }, null, 2));
  }
  server.close();
  await chrome.close();
  console.log(`\n${t.count - t.fails}/${t.count} passed`);
  await exit(t.fails ? 1 : 0);
}

console.log(`File size ${SIZE / MB} MB, host ${RATE ? `${RATE / MB} MB/s` : "at full speed"}. PSS in MB (1 MB = 1,000,000 bytes).`);

/**
 * After a case is measured: every stored file is PARTS of at most 8 MiB that
 * join to its size, and no run is left without a record. Read without hashing
 * (`storedFiles({ hash: false })`), so nothing here is counted in a case.
 */
async function checkParts(name, files) {
  // `open` empties the storage first, so a case holds only its own files.
  const PART = 8 * 1024 * 1024;
  const s = await js(storedFiles({ hash: false }));
  const got = (s?.files ?? []).map((f) => ({ store: f.store, size: f.size, parts: f.parts }));
  t.equal(`${name}: each file is stored as 8 MiB parts in IndexedDB, joined to its size`, got,
    Array.from({ length: files }, () => ({ store: 'parts', size: SIZE, parts: Math.ceil(SIZE / PART) })));
  t.equal(`${name}: no parts are left without a record`, s?.orphans ?? null, []);
}

// ---- single, then play ------------------------------------------------------
if (ONLY.has('single') || ONLY.has('play')) {
  plan.A = { size: SIZE, rates: RATE ? [{ until: Infinity, bps: RATE }] : [] };
  await open(['A']);
  const r = await measure('single', startRun, () => storedAll(['A']), 600_000);
  t.ok(`single: Episode A is stored whole (${SIZE} bytes)`, r.ok);
  if (ONLY.has('single')) judge(r);
  await checkParts('single', 1);
}
if (ONLY.has('play')) {
  await send('Page.navigate', { url: `${APP}/downloads` });
  await until(`!!document.querySelector('[aria-label="Play Episode A"]')`, 20000);
  await wait(1000);
  const r = await measure('play', async () => {
    await press('/^Play Episode A$/');
    await until(`(() => { const a = document.querySelector('audio'); return !!a && a.src.startsWith('blob:') && a.readyState >= 1 && a.duration > 0; })()`, 30000);
    await js(`(() => { const a = document.querySelector('audio'); a.currentTime = a.duration * 0.9; return true; })()`);
  }, () => js(`(() => { const a = document.querySelector('audio'); return !!a && a.currentTime > a.duration * 0.85 && a.readyState >= 2; })()`), 30_000);
  t.ok('play: the stored file plays from a blob: source and seeks to 90%', r.ok);
  judge(r);
}

// ---- pair -------------------------------------------------------------------
if (ONLY.has('pair')) {
  plan.B = { size: SIZE, rates: [{ until: 32_000, bps: 60_000 }, { until: Infinity, bps: RATE ?? 20_000_000 }] };
  plan.C = { size: SIZE, rates: [{ until: Infinity, bps: RATE ?? 20_000_000 }] };
  await open(['B', 'C']);
  const r = await measure('pair', startRun, () => storedAll(['B', 'C']), 900_000);
  t.ok(`pair: Episodes B and C are stored whole (${SIZE} bytes each)`, r.ok);
  const b = log.find((x) => x.L === 'B' && x.fetched);
  const c = log.find((x) => x.L === 'C' && x.fetched);
  t.ok('pair: C was downloading while B still was (two at once)', !!b && !!c && c.start < (b.end ?? Infinity));
  judge(r);
  await checkParts('pair', 2);
}

await finish();
