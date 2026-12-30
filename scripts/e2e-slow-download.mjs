// Drives DOWNLOAD + QUEUE ALL against REAL throttled hosts in a real browser:
// a slow one, fast ones, one that breaks the connection mid-file.
//
//   npm run dev                                          # in another terminal
//   npm run e2e:slowdl                                   # add --headed to watch
//   APP_URL=http://127.0.0.1:3809 npm run e2e:slowdl
//
// WHY. Chad, 2026-12-05, on the ui-batch preview: DOWNLOAD + QUEUE ALL took 14
// of 34 episodes, then sat at 10-15% of one self-hosted 222 MB episode at about
// 94 KB/s with twenty behind it — *"let's apply that fix where we just start
// moving on to the next one also"*. `check:downloads` drives the engine's gate
// (`DownloadSlots`) with a fake clock; this checks the WIRING above it, with the
// real constants and the real clock: that the meter really sees the bytes, that
// the run really goes on to the next row, that the slow row still ends stored
// and queued, that a broken connection leaves its row with a message and a
// RETRY that works, and that hiding the tab stops nothing.
//
// THE HOSTS ARE A LOCAL NODE SERVER, NOT CDP. `Fetch.fulfillRequest` answers a
// body all at once, so it cannot be slow; this server writes each file in 100 ms
// slices at the rate its row names, with `Access-Control-Allow-Origin: *` as a
// host that allows downloads does. It counts only the requests the PRESS makes
// (`Sec-Fetch-Dest: empty`, a `fetch()`), never the player's own load of a
// queue head. The bodies are real silent WAV, because a file the player cannot
// decode is drained from the queue as a dead track. `/api/feed` and
// `/api/new-episodes` are answered by CDP as in `e2e:newbatch`.
//
// It takes about four minutes, because the window is 30 s and it runs with the
// real constants: a shortcut for tests would be a production code path that
// only tests use.
//
// SHOTS=<dir> also saves the states a review-gate UI reviewer reads (they open
// no browser): the slow line on the running card, a failed row with RETRY, and
// the episode page's DOWNLOAD tile with the same error, at 390 and 1280.
// SHOTS_LIGHT=1 runs it all in the light theme and names the shots `-light`.
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { RESET_DOWNLOADS, storedFiles } from './dl-storage.mjs';

const APP = process.env.APP_URL ?? 'http://127.0.0.1:3000';
await requireApp(`${APP}/privacy`, `Nothing is serving ${APP}. Start it with \`npm run dev\` in another terminal.`);

// ---- the hosts ------------------------------------------------------------
/** A WAV of exactly `size` bytes: 8 kHz mono 16-bit silence. */
function wav(size) {
  const b = Buffer.alloc(size);
  const data = size - 44;
  b.write('RIFF', 0); b.writeUInt32LE(36 + data, 4); b.write('WAVE', 8); b.write('fmt ', 12);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(8000, 24); b.writeUInt32LE(16000, 28); b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(data, 40);
  return b;
}
const SLOW = 60_000;      // bytes/s: under the 200 KB/s line, like the 94 KB/s host
const FAST = 2_000_000;
/** Per letter: its size, its rate, and where it breaks the connection. */
const plan = {};
const bodies = new Map();
const T0 = Date.now();
const log = [];           // one entry per request the press made
let openNow = 0;
let mostOpen = 0;
const HEAD = wav(4096);
const server = createServer((req, res) => {
  const cors = { 'Access-Control-Allow-Origin': '*' };
  if (req.url === '/filler-head.wav') {
    res.writeHead(200, { ...cors, 'Content-Type': 'audio/wav', 'Content-Length': HEAD.length });
    res.end(HEAD);
    return;
  }
  const L = (req.url.match(/^\/ep-([A-Z])\.wav/) ?? [])[1];
  const p = L && plan[L];
  if (!p) { res.writeHead(404, cors); res.end('gone'); return; }
  const fetched = req.headers['sec-fetch-dest'] === 'empty';
  const rec = { L, fetched, start: (Date.now() - T0) / 1000, end: null, sent: 0, broke: false };
  if (fetched) { log.push(rec); openNow += 1; mostOpen = Math.max(mostOpen, openNow); }
  if (!bodies.has(p.size)) bodies.set(p.size, wav(p.size));
  const body = bodies.get(p.size);
  res.writeHead(200, { ...cors, 'Content-Type': 'audio/wav', 'Content-Length': String(p.size) });
  const slice = Math.max(1, Math.round(p.bps / 10));
  const timer = setInterval(() => {
    if (p.breakAt !== undefined && rec.sent >= p.breakAt) {
      rec.broke = true;
      clearInterval(timer);
      res.socket?.destroy();
      return;
    }
    const n = Math.min(slice, p.size - rec.sent);
    res.write(body.subarray(rec.sent, rec.sent + n));
    rec.sent += n;
    if (rec.sent >= p.size) { clearInterval(timer); res.end(); }
  }, 100);
  res.on('close', () => {
    clearInterval(timer);
    if (rec.end === null) {
      rec.end = (Date.now() - T0) / 1000;
      if (fetched) openNow -= 1;
    }
  });
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const PORT = server.address().port;
const HOST = `http://127.0.0.1:${PORT}`;
const firstOf = (L) => log.find((r) => r.L === L);
const asksFor = (L) => log.filter((r) => r.L === L).length;

// ---- the fixture (as e2e:newbatch) ------------------------------------------
const ids = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
const nowSec = () => Math.floor(Date.now() / 1000);
const showOf = (L) => ({
  id: 8100 + ids.indexOf(L), podcastGuid: `e2e-slow-show-${L}`, title: `Slow Show ${L}`,
  author: 'e2e', url: `https://feeds.e2e.invalid/slow-${L}.xml`, medium: 'podcast', addedAt: 1700000000000,
});
const row = (L, i) => ({
  id: 890000 + ids.indexOf(L), guid: `e2e-slow-ep-${L}`, feedId: showOf(L).id, title: `Episode ${L}`,
  datePublished: nowSec() - 3600 * (i + 1), duration: 600,
  enclosureUrl: `${HOST}/ep-${L}.wav`, enclosureType: 'audio/wav', enclosureLength: plan[L].size,
});
const feedEpisode = (L) => ({ ...row(L, 0), id: 1890000 + ids.indexOf(L) });
// One episode ahead in the queue, so the PLAYER loads that one and not a row's.
const head = [{
  episode: { id: 993000, guid: 'filler-head', title: 'Filler head', enclosureUrl: `${HOST}/filler-head.wav`, feedId: 1 },
  podcast: { id: 1, title: 'Filler', podcastGuid: 'filler-show' },
}];

// ---- the browser ------------------------------------------------------------
const t = checker();
const section = (s) => console.log(`\n${s}`);
const chrome = await launchChrome({ name: 'slowdl' });
const { page } = chrome;
const { send, js, on } = page;
const exceptions = [];
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64');
on(async (m) => {
  if (m.method === 'Runtime.exceptionThrown') {
    exceptions.push((m.params.exceptionDetails?.exception?.description ?? 'exception').slice(0, 300));
    return;
  }
  if (m.method !== 'Fetch.requestPaused') return;
  const { requestId, request } = m.params;
  const u = new URL(request.url);
  try {
    if (u.pathname === '/api/feed' && u.searchParams.get('id')) {
      const L = ids[Number(u.searchParams.get('id')) - 8100];
      const body = L && plan[L] ? { podcast: { ...showOf(L), addedAt: undefined }, episodes: [feedEpisode(L)] } : { error: 'not found' };
      await send('Fetch.fulfillRequest', {
        requestId, responseCode: L && plan[L] ? 200 : 404,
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
  mostOpen = 0;
  await send('Page.navigate', { url: `${APP}/privacy` });
  await until('document.readyState === "complete"');
  const favs = Object.fromEntries(letters.map((L) => [showOf(L).podcastGuid, showOf(L)]));
  const marks = Object.fromEntries(letters.map((L) => [showOf(L).podcastGuid, nowSec()]));
  const rec = { checkedAt: Date.now(), marks, seeded: marks, rows: letters.map((L, i) => row(L, i)) };
  await js(`(async () => { localStorage.clear();
    ${RESET_DOWNLOADS}
    ${LIGHT ? "localStorage.setItem('bmb:theme', 'light');" : ''}
    localStorage.setItem('bmb:favorites:guest', ${JSON.stringify(JSON.stringify(favs))});
    localStorage.setItem('bmb:newmarks:guest', ${JSON.stringify(JSON.stringify(rec))});
    localStorage.setItem('bmb:listen_queue:guest', ${JSON.stringify(JSON.stringify(head))});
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
const card = () => js(`document.querySelector('[data-batch="running"]')?.textContent?.replace(/\\s+/g, ' ').trim() ?? null`);
const done = (ms) => until(`document.querySelector('[data-batch="done"]')?.textContent?.replace(/\\s+/g, ' ').trim() ?? null`, ms);
const queueOnDisk = `JSON.parse(localStorage.getItem('bmb:listen_queue:guest') || '[]').map((i) => (i.episode.guid || '').replace('e2e-slow-ep-', ''))`;
/** Parts that no record names: what a failed or cancelled download left behind (scripts/dl-storage.mjs). */
const leftovers = async () => (await js(storedFiles({ hash: false })))?.orphans ?? null;
const stored = () => js(`new Promise((resolve) => {
  const req = indexedDB.open('BmbDownloadsDB');
  req.onerror = () => resolve(null);
  req.onsuccess = () => {
    const db = req.result;
    if (![...db.objectStoreNames].includes('downloads')) { resolve([]); return; }
    const all = db.transaction('downloads', 'readonly').objectStore('downloads').getAll();
    all.onsuccess = () => resolve(all.result.map((r) => (r.itemGuid || '').replace('e2e-slow-ep-', '') + ':' + r.sizeBytes).sort());
    all.onerror = () => resolve(null);
  };
})`);
/** Sample, every 500 ms until `stop()` is true, what the card says. */
async function watchCard(stopExpr, ms) {
  const seen = [];
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const c = await card();
    if (c && seen[seen.length - 1] !== c) seen.push(c);
    if (await js(stopExpr).catch(() => false)) break;
    await wait(500);
  }
  return seen;
}
/** SHOTS_LIGHT=1: the whole run in the light theme, its shots named `-light`. */
const LIGHT = process.env.SHOTS_LIGHT === '1';
const PHONE = { width: 390, height: 844, deviceScaleFactor: 3, mobile: true };
const DESKTOP = { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false };
async function shot(name, scrollTo, metrics = PHONE) {
  if (!process.env.SHOTS) return;
  if (metrics !== PHONE) await send('Emulation.setDeviceMetricsOverride', metrics);
  await js(`(() => { ${scrollTo}?.scrollIntoView({ block: 'center' }); return true; })()`);
  await wait(700);
  const r = await send('Page.captureScreenshot', { format: 'png' });
  mkdirSync(process.env.SHOTS, { recursive: true });
  writeFileSync(`${process.env.SHOTS}/${name}${LIGHT ? '-light' : ''}.png`, Buffer.from(r.result.data, 'base64'));
  if (metrics !== PHONE) { await send('Emulation.setDeviceMetricsOverride', PHONE); await wait(400); }
}
const ROW_G = `[...document.querySelectorAll('#fav-new-list li')].find((x) => /Episode G/.test(x.textContent))`;

async function finish() {
  server.close();
  server.closeAllConnections?.();
  console.log(`\n${t.fails ? `${t.fails} of ${t.count} checks FAILED` : `All ${t.count} checks passed`}.`);
  await exit(t.fails ? 1 : 0);
}

// ---------------------------------------------------------------------------
section('1. A slow host: the next row starts beside it after 30 s, never a third, and the slow one still ends stored and queued');
// ---------------------------------------------------------------------------
// A: 6 MB at 60 KB/s (100 s). B: 3 MB at 60 KB/s (50 s). C and D: fast.
// Expected: B starts beside A at ~30 s; at ~60 s both are slow and C must WAIT
// (never three); B ends at ~80 s, then C starts beside A, then D.
Object.assign(plan, {
  A: { size: 6_000_000, bps: SLOW }, B: { size: 3_000_000, bps: SLOW },
  C: { size: 2_000_000, bps: FAST }, D: { size: 2_000_000, bps: FAST },
});
await open(['A', 'B', 'C', 'D']);
{
  await startRun();
  if (process.env.SHOTS) {
    await until(`!!document.querySelector('[data-batch-beside]')`, 60_000);
    await shot('new-running-slow-phone', `document.querySelector('[data-batch="running"]')`);
    await shot('new-running-slow-desktop', `document.querySelector('[data-batch="running"]')`, DESKTOP);
  }
  const cards = await watchCard(`!!document.querySelector('[data-batch="done"]')`, 150_000);
  const end = await done(5000);
  const A = firstOf('A'); const B = firstOf('B'); const C = firstOf('C'); const D = firstOf('D');
  console.log(`  (starts: A ${A?.start.toFixed(1)}  B ${B?.start.toFixed(1)}  C ${C?.start.toFixed(1)}  D ${D?.start.toFixed(1)}; ends: A ${A?.end?.toFixed(1)}  B ${B?.end?.toFixed(1)})`);
  t.ok('the run ends', !!end, end);
  t.ok('B started only after A had been slow for a whole window (≥ 29 s)', B && A && B.start - A.start >= 29, `${B?.start - A?.start}`);
  t.ok('...and before A ended: beside it', B && A && B.start < A.end, `${B?.start} < ${A?.end}`);
  t.ok('C waited while two slow downloads ran: it started when B ended', C && B && C.start >= B.end - 0.5, `${C?.start} >= ${B?.end}`);
  t.ok('...and beside A, which was still slow', C && A && C.start < A.end, `${C?.start} < ${A?.end}`);
  t.ok('D started when C ended (A still slow)', D && C && D.start >= C.end - 0.5 && D.start < A.end, `${D?.start}`);
  t.equal('never more than 2 downloads at once', mostOpen, 2);
  t.equal('each episode was requested ONCE — the slow one was never restarted', ['A', 'B', 'C', 'D'].map(asksFor), [1, 1, 1, 1]);
  t.equal('all four are on the device, whole', await stored(), ['A:6000000', 'B:3000000', 'C:2000000', 'D:2000000']);
  t.equal('each joined the queue when its download ended, the slow ones last', await js(queueOnDisk), ['filler-head', 'B', 'C', 'D', 'A']);
  t.ok('the card named the slow row while the run worked on a later one',
    cards.some((c) => /Slow host, still downloading: Episode A/.test(c)), cards.join(' | '));
  t.ok('the closing sentence counts all four', /4 episodes downloaded and added to the queue/.test(end ?? ''), end);
}

// ---------------------------------------------------------------------------
section('2. A fast first download keeps the queue one at a time, however long it runs');
// ---------------------------------------------------------------------------
// E: 12 MB at 300 KB/s — above the line, and 40 s long, longer than a window.
Object.assign(plan, { E: { size: 12_000_000, bps: 300_000 }, F: { size: 1_000_000, bps: FAST } });
await open(['E', 'F']);
{
  await startRun();
  const end = await done(90_000);
  const E = firstOf('E'); const F = firstOf('F');
  console.log(`  (E ${E?.start.toFixed(1)}-${E?.end?.toFixed(1)}  F ${F?.start.toFixed(1)})`);
  t.ok('the run ends', !!end, end);
  t.ok('F started only when E ended', F && E && F.start >= E.end - 0.5, `${F?.start} >= ${E?.end}`);
  t.equal('one at a time', mostOpen, 1);
  t.equal('both on the device', await stored(), ['E:12000000', 'F:1000000']);
}

// ---------------------------------------------------------------------------
section('3. A connection that breaks mid-file: the run goes on, the row says how far it got, and RETRY works');
// ---------------------------------------------------------------------------
Object.assign(plan, { G: { size: 2_000_000, bps: 500_000, breakAt: 1_000_000 }, H: { size: 1_000_000, bps: FAST } });
await open(['G', 'H']);
{
  await startRun();
  const end = await done(60_000);
  t.ok('the run ends', !!end, end);
  t.ok('the run went on to H after G broke', !!firstOf('H') && firstOf('H').start >= firstOf('G').end - 0.5);
  t.equal('H is on the device; G is not', await stored(), ['H:1000000']);
  t.equal('...and no part of G is left behind', await leftovers(), []);
  t.ok('the closing sentence names G\'s failure in words a person can use',
    /1 could not be done and stays on the list: The connection broke after 1\.0 MB of 2\.0 MB\. Retry it\./.test(end ?? ''), end);
  const rowError = await js(`(() => { const li = [...document.querySelectorAll('#fav-new-list li')].find((x) => /Episode G/.test(x.textContent));
    const a = li?.querySelector('[role="alert"]'); const r = li?.querySelector('[data-download-retry]')?.getBoundingClientRect();
    return { text: a?.textContent ?? null, retry: r ? { w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10 } : null }; })()`);
  t.equal('G\'s row shows the same sentence in red', rowError.text, 'The connection broke after 1.0 MB of 2.0 MB. Retry it.');
  t.ok(`...with a RETRY button beside it, at least 24×24 (${rowError.retry?.w}×${rowError.retry?.h})`, rowError.retry && rowError.retry.w >= 24 && rowError.retry.h >= 24, JSON.stringify(rowError.retry));
  t.equal('no horizontal overflow at 390px with the message and RETRY', await js('document.documentElement.scrollWidth - document.documentElement.clientWidth'), 0);
  await shot('new-failed-row-phone', ROW_G);
  await shot('new-failed-row-desktop', ROW_G, DESKTOP);

  // The same error on the episode page's DOWNLOAD tile: the chip sizes put
  // RETRY under the message, inside the 22ch column the message always had.
  await js(`(() => { ${ROW_G}?.querySelector('button')?.click(); return true; })()`);
  // The tile is in the episode page's ⋯ menu.
  await until(`!!document.querySelector('button[aria-label="More actions"]')`, 20000);
  await js(`(() => { document.querySelector('button[aria-label="More actions"]')?.click(); return true; })()`);
  const tile = await until(`(() => {
    const r = [...document.querySelectorAll('[data-download-retry]')].find((b) => !b.closest('#fav-new-list'));
    if (!r) return null;
    const box = r.getBoundingClientRect(); const msg = r.parentElement.querySelector('[role="alert"]').getBoundingClientRect();
    return { text: r.parentElement.querySelector('[role="alert"]').textContent, w: Math.round(box.width * 10) / 10, h: Math.round(box.height * 10) / 10,
      under: box.top >= msg.bottom - 1, overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth };
  })()`, 20000);
  t.equal('the episode page\'s DOWNLOAD tile shows the same sentence', tile?.text, 'The connection broke after 1.0 MB of 2.0 MB. Retry it.');
  t.ok(`...with RETRY under it, at least 24×24 (${tile?.w}×${tile?.h}), and no overflow at 390px`, tile && tile.under && tile.w >= 24 && tile.h >= 24 && tile.overflow === 0, JSON.stringify(tile));
  const RETRY_TILE = `[...document.querySelectorAll('[data-download-retry]')].find((b) => !b.closest('#fav-new-list'))`;
  await shot('episode-tile-error-phone', RETRY_TILE);
  await shot('episode-tile-error-desktop', RETRY_TILE, DESKTOP);
  await js(`(() => { document.querySelector('button[aria-label="More actions"][aria-expanded="true"]')?.click(); return true; })()`);
  // The episode lies on top of its show, and the show on top of the list (docs/ui.md, "Show-page URL
  // contract"): both back controls, as `e2e:layout` section 4 presses them. One step back is the show.
  const BACK = (words) => `[...document.querySelectorAll('main button, main a')].find((b) => b.textContent.trim() === ${JSON.stringify(words)})`;
  for (const words of ['← back to episodes', '← back to podcasts']) {
    await until(`!!${BACK(words)}`, 10000);
    await js(`(() => { ${BACK(words)}?.click(); return true; })()`);
  }
  await until(`location.pathname === '/podcasts' && !!(${ROW_G})`, 20000);

  delete plan.G.breakAt;
  const shown = await until(`!!(${ROW_G})?.querySelector('[data-download-retry]')`, 10000);
  t.ok('back on the list, the row still offers RETRY', shown, await js(`JSON.stringify({ at: location.pathname + location.search, nav: performance.getEntriesByType('navigation')[0]?.name, row: (${ROW_G})?.innerText ?? null })`));
  t.ok('RETRY is pressed', await press('/^Retry the download of Episode G(,|$)/'));
  const ok = await until(`(() => { const li = [...document.querySelectorAll('#fav-new-list li')].find((x) => /Episode G/.test(x.textContent));
    return li && !li.querySelector('[role="alert"]') && /Remove the download/.test(li.innerHTML); })()`, 20000);
  t.ok('RETRY downloads G again, and the error goes', !!ok);
  t.equal('G is on the device now, whole', await stored(), ['G:2000000', 'H:1000000']);
  t.equal('RETRY downloaded the FEED\'s episode (its id), not Podcast Index\'s record',
    await js(`new Promise((resolve) => { const r = indexedDB.open('BmbDownloadsDB'); r.onsuccess = () => {
      const all = r.result.transaction('downloads', 'readonly').objectStore('downloads').getAll();
      all.onsuccess = () => resolve(all.result.find((x) => x.itemGuid === 'e2e-slow-ep-G')?.episodeId ?? null); }; })`),
    feedEpisode('G').id);
}

// ---------------------------------------------------------------------------
section('4. Hiding the tab, and going to another tab of the app, stop nothing');
// ---------------------------------------------------------------------------
// I: 3 MB at 60 KB/s (50 s), slow, so its overlap rule must still work hidden.
Object.assign(plan, { I: { size: 3_000_000, bps: SLOW }, J: { size: 1_000_000, bps: FAST } });
await open(['I', 'J']);
{
  await startRun();
  await until(`/Downloading/.test(document.querySelector('[data-batch="running"]')?.textContent ?? '')`, 10000);
  // Another browser tab in front: this one is hidden.
  const list = await (await fetch(`http://127.0.0.1:${chrome.port}/json/list`)).json();
  const mine = list.find((x) => x.type === 'page' && x.url.startsWith(APP));
  const other = await (await fetch(`http://127.0.0.1:${chrome.port}/json/new?about:blank`, { method: 'PUT' })).json();
  await fetch(`http://127.0.0.1:${chrome.port}/json/activate/${other.id}`);
  await wait(1500);
  const hidden = await js('document.visibilityState');
  const before = firstOf('I')?.sent ?? 0;
  await wait(10_000);
  const after = firstOf('I')?.sent ?? 0;
  console.log(`  (visibilityState while the other tab was in front: ${hidden})`);
  t.ok('while the tab was in the background, the download kept receiving bytes', after - before >= 400_000, `${after - before} bytes in 10 s`);
  await fetch(`http://127.0.0.1:${chrome.port}/json/activate/${mine.id}`);
  await fetch(`http://127.0.0.1:${chrome.port}/json/close/${other.id}`);
  // A client navigation to another tab of the app, and back.
  await js(`(() => { const a = [...document.querySelectorAll('a')].find((x) => x.getAttribute('href') === '/'); a?.click(); return !!a; })()`);
  await until(`location.pathname === '/'`, 10000);
  const onHome = await js('location.pathname');
  await wait(3000);
  await js(`(() => { const a = [...document.querySelectorAll('a')].find((x) => x.getAttribute('href') === '/podcasts'); a?.click(); return !!a; })()`);
  await until(`location.pathname === '/podcasts'`, 10000);
  t.equal('the app went to Home and back with a client navigation', onHome, '/');
  const end = await done(90_000);
  t.ok('the run ends', !!end, end);
  t.equal('I was requested once: nothing restarted it', asksFor('I'), 1);
  t.ok('J started beside the slow I (the rule kept working through it all)', firstOf('J') && firstOf('J').start < firstOf('I').end, `${firstOf('J')?.start} < ${firstOf('I')?.end}`);
  t.equal('both on the device', await stored(), ['I:3000000', 'J:1000000']);
}

// ---------------------------------------------------------------------------
section('5. A browser that cannot keep a Blob in IndexedDB downloads the old way, whole');
// ---------------------------------------------------------------------------
// A PRIVATE WebKit context refuses a Blob in IndexedDB (measured 2026-12-06,
// docs/downloads.md). `partsStoreMode` asks once per page with one byte, and on
// that refusal the page downloads into memory and one `cache.put`, as before
// PR 3 of #821. Here every Blob `put` into the parts database fails with
// WebKit's own words, before the app loads.
Object.assign(plan, { K: { size: 2_000_000, bps: FAST } });
{
  const inject = await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value, key) {
      if (this.transaction.db.name === 'BmbDownloadPartsDB' && value && value.blob instanceof Blob) {
        throw new DOMException('Error preparing Blob/File data to be stored in object store', 'UnknownError');
      }
      return key === undefined ? put.call(this, value) : put.call(this, value, key);
    };
  })()` });
  await open(['K']);
  await startRun();
  const end = await done(60_000);
  t.ok('the run ends', !!end, end);
  t.equal('K is on the device, whole', await stored(), ['K:2000000']);
  const files = (await js(storedFiles({ hash: false })))?.files ?? [];
  t.equal('...in the Cache API, not as parts', files.map((f) => ({ store: f.store, size: f.size })), [{ store: 'cache', size: 2_000_000 }]);
  t.equal('...and nothing is left in the parts database', await leftovers(), []);
  t.equal('K was requested once', asksFor('K'), 1);
  await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: inject.result?.identifier });
}

section('6. No page errors');
t.equal('no uncaught exception in the page', exceptions, []);
await finish();
