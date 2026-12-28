// Drives the STORAGE-FULL paths of downloads in a real browser, against real
// local hosts and Chrome's real quota machinery.
//
//   npm run dev                                          # in another terminal
//   npm run e2e:storagefull                              # add --headed to watch
//   APP_URL=http://127.0.0.1:3809 npm run e2e:storagefull
//
// WHY. Chad, 2026-12-05: a download stopped, and the Library line read "699 MB
// of 123 GB used", so space looked plentiful. The 123 GB is the browser's LIMIT
// for this site, not free space: the estimate can say yes while the store
// refuses the bytes. Before this, every failed put said "Not enough space",
// with no numbers and no way to the downloads, and DOWNLOAD + QUEUE ALL went on
// spending a whole file per row to be refused again.
//
// TWO WAYS TO BE FULL, BOTH REAL:
// - EARLY: the estimate says no. `StorageManager.prototype.estimate` is stubbed
//   (as `e2e:album` does) to a 5.0 GB limit with 4.7 GB in use: the press and
//   a row's own download are refused BEFORE one byte is requested.
// - LATE: the estimate says yes and the store refuses. CDP
//   `Storage.overrideQuotaForOrigin` gives the origin a quota 5 MB above what it
//   already uses (`roomAbove`) while `estimate()` still reports the real one
//   (measured 2026-12-05: Cache Storage throws `QuotaExceededError` on the put;
//   `estimate()` is unchanged) — Chad's case, a limit with room on a device
//   without it. ABOVE WHAT IT USES, not a flat 5 MB: a production build's
//   service worker keeps about 8 MB of its own caches (measured 2026-12-06),
//   none on `npm run dev`, so a flat quota refused everything on a build. And
//   only once the figure is TODAY's: the reset keeps the service worker's
//   caches, and `roomAbove` waits for deleted IndexedDB data to leave the
//   figure (`scripts/dl-storage.mjs`, `resetDownloads` and `idbDrained`) —
//   without both, one run in three gave a case more room than it meant.
// - IN THE MIDDLE (section 5): the bytes go to disk a part at a time since PR 3
//   of #821, so a refusal arrives at the first part that does not fit.
//
// The hosts are `e2e:slowdl`'s local server (silent WAV, CORS allowed); only
// the requests the PRESS makes are counted (`Sec-Fetch-Dest: empty`).
//
// SHOTS=<dir> saves the states a review-gate UI reviewer reads, at 390 and
// 1280; SHOTS_LIGHT=1 runs in the light theme and names them `-light`.
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { idbDrained, resetDownloads, storedFiles } from './dl-storage.mjs';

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
const asksFor = (L) => log.filter((r) => r.L === L).length;

// ---- the fixture (as e2e:newbatch) ------------------------------------------
const ids = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
const nowSec = () => Math.floor(Date.now() / 1000);
const showOf = (L) => ({
  id: 8100 + ids.indexOf(L), podcastGuid: `e2e-full-show-${L}`, title: `Full Show ${L}`,
  author: 'e2e', url: `https://feeds.e2e.invalid/full-${L}.xml`, medium: 'podcast', addedAt: 1700000000000,
});
const row = (L, i) => ({
  id: 890000 + ids.indexOf(L), guid: `e2e-full-ep-${L}`, feedId: showOf(L).id, title: `Episode ${L}`,
  datePublished: nowSec() - 3600 * (i + 1), duration: 600,
  enclosureUrl: `${HOST}/ep-${L}.wav`, enclosureType: 'audio/wav', enclosureLength: plan[L].size,
});
const feedEpisode = (L) => ({ ...row(L, 0), id: 1890000 + ids.indexOf(L) });
// Section 4: a music album, opened at `/?feed=<id>`, whose tracks are letters
// served by the same host.
const ALBUM_ID = 8300;
const album = {
  id: ALBUM_ID, podcastGuid: 'e2e-full-album', title: 'Full Album', author: 'e2e',
  url: 'https://feeds.e2e.invalid/full-album.xml', medium: 'music',
};
let albumTracks = [];
const track = (L, i) => ({
  id: 1895000 + ids.indexOf(L), guid: `e2e-full-ep-${L}`, feedId: ALBUM_ID, title: `Track ${L}`,
  datePublished: nowSec() - 3600 * (i + 1), duration: 180, episode: i + 1,
  enclosureUrl: `${HOST}/ep-${L}.wav`, enclosureType: 'audio/wav', enclosureLength: plan[L].size,
});
/** While true, any other app route the album page asks is answered 404 here, so
 *  nothing reaches Podcast Index. */
let albumMode = false;
const otherAsks = [];
// One episode ahead in the queue, so the PLAYER loads that one and not a row's.
const head = [{
  episode: { id: 993000, guid: 'filler-head', title: 'Filler head', enclosureUrl: `${HOST}/filler-head.wav`, feedId: 1 },
  podcast: { id: 1, title: 'Filler', podcastGuid: 'filler-show' },
}];

// ---- the browser ------------------------------------------------------------
const t = checker();
const section = (s) => console.log(`\n${s}`);
const chrome = await launchChrome({ name: 'storagefull' });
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
    if (u.pathname === '/api/feed' && Number(u.searchParams.get('id')) === ALBUM_ID) {
      await send('Fetch.fulfillRequest', {
        requestId, responseCode: 200,
        responseHeaders: [{ name: 'content-type', value: 'application/json' }],
        body: b64({ podcast: album, episodes: albumTracks.map(track) }),
      });
      return;
    }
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
    if (albumMode && u.pathname.startsWith('/api/')) {
      otherAsks.push(u.pathname);
      await send('Fetch.fulfillRequest', {
        requestId, responseCode: 404,
        responseHeaders: [{ name: 'content-type', value: 'application/json' }], body: b64({ error: 'e2e' }),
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
  { urlPattern: '*/api/*', requestStage: 'Request' },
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
    ${resetDownloads({ keepServiceWorker: true })}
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
const done = (ms) => until(`document.querySelector('[data-batch="done"]')?.textContent?.replace(/\\s+/g, ' ').trim() ?? null`, ms);
/** Parts that no record names: what a failed or cancelled download left behind (scripts/dl-storage.mjs). */
const leftovers = async () => (await js(storedFiles({ hash: false })))?.orphans ?? null;
/** The `partials` rows (PR 4 of #821): a download that goes on at the next open, or waits for RETRY. */
const unfinishedRows = async () => (await js(storedFiles({ hash: false })))?.partials?.map((p) => p.key.replace(/^.*\/ep-([A-Z])\.wav$/, '$1')) ?? null;
const stored = () => js(`new Promise((resolve) => {
  const req = indexedDB.open('BmbDownloadsDB');
  req.onerror = () => resolve(null);
  req.onsuccess = () => {
    const db = req.result;
    if (![...db.objectStoreNames].includes('downloads')) { resolve([]); return; }
    const all = db.transaction('downloads', 'readonly').objectStore('downloads').getAll();
    all.onsuccess = () => resolve(all.result.map((r) => (r.itemGuid || '').replace('e2e-full-ep-', '') + ':' + r.sizeBytes).sort());
    all.onerror = () => resolve(null);
  };
})`);

const LIGHT = process.env.SHOTS_LIGHT === '1';
const PHONE = { width: 390, height: 844, deviceScaleFactor: 3, mobile: true };
const DESKTOP = { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false };
async function shot(name, scrollTo) {
  if (!process.env.SHOTS) return;
  mkdirSync(process.env.SHOTS, { recursive: true });
  for (const [size, m] of [['phone', PHONE], ['desktop', DESKTOP]]) {
    await send('Emulation.setDeviceMetricsOverride', m);
    await js(`(() => { ${scrollTo}?.scrollIntoView({ block: 'center' }); return true; })()`);
    await wait(700);
    const r = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(`${process.env.SHOTS}/${name}-${size}${LIGHT ? '-light' : ''}.png`, Buffer.from(r.result.data, 'base64'));
  }
  await send('Emulation.setDeviceMetricsOverride', PHONE);
  await wait(400);
}
const ORIGIN = new URL(APP).origin;
/**
 * How long Chrome keeps an origin's free-space figure for IndexedDB after a
 * write that it let through. A write inside that time is checked against the
 * figure, not against a quota set since: measured 2026-12-06 against a quota
 * 5 MB above use, three 3 MB files were all stored when the quota came 6 s or
 * 20 s after the last write, and the second was refused at 35 s. Since PR 4 of
 * #821 every press writes its `partials` row first, so section 1's refused
 * press is such a write, and section 2's quota came inside its time.
 *
 * Only after a write that was LET THROUGH (`afterWrite`): every other case
 * follows a refusal, which makes Chrome read the figure again. And not
 * everywhere: the same wait before section 3's quota made its RETRY after a
 * delete refused (measured 2026-12-06, with 3 MB files; likely the double count
 * below), so the cases keep the timing they were written with.
 */
const SPACE_FIGURE_MS = 31_000;
/**
 * The sizes that make a refusal certain, and a save too. Chrome counts the space at the write, when
 * the new file is on the disk already: it counts that file TWICE, unless something asked for the
 * usage since the last change (then it has a figure from before the file). Measured 2026-12-27, 3 MB
 * with 5 MB of room: 12 of 12 refused with nobody asking, 12 of 12 stored with a page that asks. So
 * one that fits must fit twice, and one that does not must not fit once. Before, both were 3 MB, and
 * a run was green or red by who had asked.
 */
const ROOM = 5_000_000;
const FITS = 2_000_000;
const TOO_MUCH = 4_000_000;
/** A quota `bytes` above what the origin uses now (the header says why). */
const roomAbove = async (bytes, { afterWrite = false } = {}) => {
  // Not while the last case's deleted data is still counted (`idbDrained`).
  await js(idbDrained());
  const used = await js(`navigator.storage.estimate().then((e) => e.usage)`);
  const r = await send('Storage.overrideQuotaForOrigin', { origin: ORIGIN, quotaSize: used + bytes });
  if (afterWrite) await wait(SPACE_FIGURE_MS);
  return r;
};
const rowOf = (L) => `[...document.querySelectorAll('#fav-new-list li')].find((x) => x.textContent.includes('Episode ${L}'))`;
/** What a row shows under itself: its message, and whether the link is there. */
const rowSays = (L) => js(`(() => {
  const li = ${rowOf(L)};
  const a = li?.querySelector('[role="alert"]');
  const link = a?.querySelector('[data-no-space-link]');
  return li ? { text: a ? a.textContent.replace(/\\s+/g, ' ').trim() : null, link: link ? link.getAttribute('href') : null } : 'gone';
})()`);
const overflow = () => js('document.documentElement.scrollWidth - document.documentElement.clientWidth');
async function pressRowDownload(L) {
  return js(`(() => {
    const b = ${rowOf(L)}?.querySelector('button[aria-label^="Download Episode ${L}"]');
    if (!b) return false;
    b.click();
    return true;
  })()`);
}

async function finish() {
  await send('Storage.overrideQuotaForOrigin', { origin: ORIGIN }).catch(() => {});
  server.close();
  server.closeAllConnections?.();
  console.log(`\n${t.fails ? `${t.fails} of ${t.count} checks FAILED` : `All ${t.count} checks passed`}.`);
  await exit(t.fails ? 1 : 0);
}

// ---------------------------------------------------------------------------
section('1. EARLY: the estimate says no — refused with the numbers and the way out, before one request');
// ---------------------------------------------------------------------------
// 60 MB each: one alone does not fit either (4.7 GB + 60 MB + the 250 MB
// headroom passes 5.0 GB), so a row's own ↓ is refused too.
Object.assign(plan, { A: { size: 60_000_000, bps: FAST }, B: { size: 60_000_000, bps: FAST } });
const stub = await send('Page.addScriptToEvaluateOnNewDocument', {
  source: 'StorageManager.prototype.estimate = async () => ({ usage: 4_700_000_000, quota: 5_000_000_000 });',
});
await open(['A', 'B']);
{
  await startRun();
  const refused = await until(`(() => {
    const p = [...document.querySelectorAll('p[role="alert"]')].find((x) => /No space/.test(x.textContent));
    return p ? { text: p.textContent.replace(/\\s+/g, ' ').trim(), link: p.querySelector('[data-no-space-link]')?.getAttribute('href') ?? null } : null;
  })()`, 10000);
  t.equal('the press is refused with this browser\'s numbers, for BOTH episodes', refused, {
    text: 'No space: this browser lets this site keep up to 5.0 GB, 4.7 GB is in use, and these episodes need 120 MB. Remove a download, then retry. Downloads',
    link: '/downloads',
  });
  t.equal('no run started', await js(`!!document.querySelector('[data-batch="running"]')`), false);
  t.equal('no overflow at 390', await overflow(), 0);
  await shot('new-refused-early', `document.querySelector('p[role="alert"]')`);

  t.ok('a row\'s own download can be pressed', await pressRowDownload('A'));
  const a = await until(`(() => { const t = ${rowOf('A')}?.querySelector('[role="alert"]')?.textContent; return t || null; })()`, 10000);
  t.equal('...and is refused the same way, for THIS episode', await rowSays('A'), {
    text: 'No space: this browser lets this site keep up to 5.0 GB, 4.7 GB is in use, and this episode needs 60 MB. Remove a download, then retry. Downloads',
    link: '/downloads',
  });
  t.ok('(it said something)', !!a);
  t.equal('NOT ONE byte was requested', log.length, 0);
}
{
  const gone = await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: stub.result?.identifier });
  t.ok('the estimate stub is removed for what follows', !!stub.result?.identifier && !gone.error, JSON.stringify(gone.error ?? stub));
}

// ---------------------------------------------------------------------------
section('2. LATE: the limit has room, the store refuses — the run stops at that row, and asks for nothing more');
// ---------------------------------------------------------------------------
// A fits in the room, B does not.
Object.assign(plan, {
  A: { size: FITS, bps: FAST }, B: { size: TOO_MUCH, bps: FAST }, C: { size: FITS, bps: FAST },
});
await open(['A', 'B', 'C']);
{
  // Section 1's refused press wrote its `partials` row, and Chrome let it through.
  const q = await roomAbove(ROOM, { afterWrite: true });
  t.ok('Chrome takes a quota 5 MB above what the site uses', !q.error, q.error);
  const est = await js(`navigator.storage.estimate().then((e) => e.quota)`);
  // The real limit: not the 5 MB, and not section 1's stub either.
  t.ok('...and estimate() still reports the real limit, as on a full device', est > 1e9 && est !== 5_000_000_000, est);
  await startRun();
  const end = await done(60_000);
  t.ok('the run ends', !!end, end);
  t.ok('it says NO SPACE, and that the DEVICE may be full', /^No space: this device refused to save it\. This site uses .* of the .* this browser allows it, so the device itself may be full\. Free some space, then retry\./.test(end ?? ''), end);
  t.equal('...with the way to the downloads', await js(`document.querySelector('[data-batch="done"] [data-no-space-link]')?.getAttribute('href') ?? null`), '/downloads');
  t.equal('A is on the device; B is not (nothing partial)', await stored(), [`A:${FITS}`]);
  t.equal('...and no part of B is left behind', await leftovers(), []);
  t.equal('A and B were each requested once, and C NEVER: the run stopped', ['A', 'B', 'C'].map(asksFor), [1, 1, 0]);
  const b = await rowSays('B');
  t.ok('B keeps its row, with the no-space message and the link', /^No space: this device refused to save it\./.test(b?.text ?? '') && b?.link === '/downloads', b);
  t.equal('C keeps its row, untouched', await rowSays('C'), { text: null, link: null });
  t.equal('A left the list (stored and queued)', await rowSays('A'), 'gone');
  t.equal('no overflow at 390', await overflow(), 0);
  await shot('new-run-no-space', `document.querySelector('[data-batch="done"]')`);
}

// ---------------------------------------------------------------------------
section('3. Downloads waiting behind a refused one are refused UNSTARTED; after a delete, RETRY works');
// ---------------------------------------------------------------------------
Object.assign(plan, {
  A: { size: FITS, bps: FAST }, B: { size: TOO_MUCH, bps: FAST },
  C: { size: FITS, bps: FAST }, D: { size: FITS, bps: FAST },
});
await open(['A', 'B', 'C', 'D']);
{
  await roomAbove(ROOM);
  t.ok('A can be pressed', await pressRowDownload('A'));
  await until(`!!${rowOf('A')}?.querySelector('button[aria-label^="Remove the download"]')`, 20000);
  t.equal('A is stored by its own button', await stored(), [`A:${FITS}`]);
  log.length = 0;
  // One at a time: B runs, C and D wait in the manager's queue.
  for (const L of ['B', 'C', 'D']) await pressRowDownload(L);
  await until(`(() => ['B', 'C', 'D'].every((L) => !!document.querySelector('#fav-new-list')?.querySelector('[aria-label^="Download of Episode ' + L + ' failed"]')))()`, 30000);
  const says = { B: await rowSays('B'), C: await rowSays('C'), D: await rowSays('D') };
  t.ok('B, which ran, says no space', /^No space: this device refused to save it\./.test(says.B?.text ?? '') && says.B?.link === '/downloads', JSON.stringify(says.B));
  t.equal('C and D, which waited, are refused without spending anything', { C: says.C, D: says.D }, {
    C: { text: 'Not started: no space for downloads. Remove a download, then retry. Downloads', link: '/downloads' },
    D: { text: 'Not started: no space for downloads. Remove a download, then retry. Downloads', link: '/downloads' },
  });
  t.equal('only B was requested: C and D never were', ['B', 'C', 'D'].map(asksFor), [1, 0, 0]);
  // A direct download cannot go on from saved bytes, so a refusal keeps no row:
  // nothing starts at the next open, and RETRY starts from 0.
  t.equal('no row is kept for B, C or D', await unfinishedRows(), []);
  t.equal('no overflow at 390', await overflow(), 0);
  await shot('new-rows-no-space', rowOf('C'));

  // The link is how the listener makes room: a client-side move, so the
  // rows' states stay for the way back.
  await js(`(() => { ${rowOf('C')}.querySelector('[data-no-space-link]').click(); return true; })()`);
  t.ok('the link opens the downloads', await until(`location.pathname === '/downloads' && !!document.querySelector('[aria-label="Delete the download of Episode A"]')`, 15000));
  // The line renders after the browser's estimate answers, which can trail the
  // list under load (one parallel run read it as missing, 2026-12-06).
  await until(`!!document.querySelector('[data-storage-line]')`, 10000);
  const line = await js(`document.querySelector('[data-storage-line]')?.textContent.replace(/\\s+/g, ' ').trim() ?? null`);
  t.ok('the Library line names the limit as a limit', /^\S+ \S+ stored by this site\. This browser lets it keep up to .+; the device can fill up first\.$/.test(line ?? ''), line);
  t.equal('no overflow at 390 on the downloads page', await overflow(), 0);
  await shot('downloads-line', `document.querySelector('[data-storage-line]')`);
  await js(`(() => { document.querySelector('[aria-label="Delete the download of Episode A"]').click(); return true; })()`);
  await until(`!document.querySelector('[aria-label="Delete the download of Episode A"]')`, 10000);
  t.equal('A is deleted', await stored(), []);
  // Chrome gives A's space back seconds after the delete: RETRY before that
  // would be refused under this tight quota (a test's timing, not the app's).
  await js(idbDrained());

  await js(`history.back(); true`);
  await until(`location.pathname === '/podcasts' && !!(${rowOf('C')})`, 15000);
  await wait(800);
  log.length = 0;
  const retried = await js(`(() => { const b = ${rowOf('C')}?.querySelector('[data-download-retry]'); if (!b) return false; b.click(); return true; })()`);
  t.ok('C still shows RETRY after the trip', retried);
  await until(`!!${rowOf('C')}?.querySelector('button[aria-label^="Remove the download"]')`, 20000);
  t.equal('RETRY stores C now that there is room', await stored(), [`C:${FITS}`]);
  t.equal('...with one request', asksFor('C'), 1);
}

// ---------------------------------------------------------------------------
section('4. DOWNLOAD ALBUM: the same sentence, numbers and way out, early and late');
// ---------------------------------------------------------------------------
async function openAlbum(letters) {
  log.length = 0;
  albumTracks = letters;
  albumMode = true;
  await send('Page.navigate', { url: `${APP}/privacy` });
  await until('document.readyState === "complete"');
  await js(`(async () => { localStorage.clear();
    ${resetDownloads({ keepServiceWorker: true })}
    ${LIGHT ? "localStorage.setItem('bmb:theme', 'light');" : ''}
    localStorage.setItem('bmb:listen_queue:guest', ${JSON.stringify(JSON.stringify(head))});
    return true; })()`);
  await send('Page.navigate', { url: `${APP}/?feed=${ALBUM_ID}` });
  if (!(await until(`!!document.querySelector('button[aria-label^="Download the whole album"]')`, 45000))) {
    t.fail('the album page rendered DOWNLOAD ALBUM within 45 s', JSON.stringify(await js(`document.body.innerText.slice(0, 300)`)));
    await finish();
  }
  await wait(800);
}
/** An expression for `until`: the album's alert whose text matches `re`. */
const albumAlert = (re) => `(() => {
  const p = [...document.querySelectorAll('p[role="alert"]')].find((x) => ${re}.test(x.textContent));
  return p ? { text: p.textContent.replace(/\\s+/g, ' ').trim(), link: p.querySelector('[data-no-space-link]')?.getAttribute('href') ?? null, stop: p.classList.contains('text-stop') } : null;
})()`;
const pressAlbum = async () => {
  t.ok('DOWNLOAD ALBUM can be pressed', await press('/^Download the whole album/'));
  await until(`[...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'DOWNLOAD')`, 5000);
  t.ok('...and its DOWNLOAD answer', await press('/^DOWNLOAD$/'));
};

// EARLY: the estimate stub again, two 60 MB tracks.
Object.assign(plan, { X: { size: 60_000_000, bps: FAST }, Y: { size: 60_000_000, bps: FAST } });
const albumStub = await send('Page.addScriptToEvaluateOnNewDocument', {
  source: 'StorageManager.prototype.estimate = async () => ({ usage: 4_700_000_000, quota: 5_000_000_000 });',
});
await openAlbum(['X', 'Y']);
{
  await pressAlbum();
  const refused = await until(albumAlert('/No space/'), 10000);
  t.equal('the album press is refused with the numbers, for "these tracks", the way out, in the stop red', refused, {
    text: 'No space: this browser lets this site keep up to 5.0 GB, 4.7 GB is in use, and these tracks need 120 MB. Remove a download, then retry. Downloads',
    link: '/downloads',
    stop: true,
  });
  t.equal('NOT ONE byte was requested', log.length, 0);
  t.equal('no overflow at 390', await overflow(), 0);
  await shot('album-refused-early', `[...document.querySelectorAll('p[role="alert"]')].find((x) => /No space/.test(x.textContent))`);
}
await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: albumStub.result?.identifier });

// LATE: three tracks in the same room. X fits; the store refuses Y;
// Z, waiting behind it, is refused unstarted.
Object.assign(plan, {
  X: { size: FITS, bps: FAST }, Y: { size: TOO_MUCH, bps: FAST }, Z: { size: FITS, bps: FAST },
});
await openAlbum(['X', 'Y', 'Z']);
{
  await roomAbove(ROOM);
  await pressAlbum();
  const failed = await until(albumAlert('/could not download/'), 30000);
  t.ok('the album says 2 tracks could not download, with the no-space sentence, the way out and the stop red',
    /^2 tracks could not download: No space: this device refused to save it\. .* Downloads$/.test(failed?.text ?? '')
      && failed?.link === '/downloads' && failed?.stop === true, JSON.stringify(failed));
  t.equal('X is on the device; Y is not (nothing partial)', await stored(), [`X:${FITS}`]);
  t.equal('...and no part of Y is left behind', await leftovers(), []);
  t.equal('X and Y were each requested once, and Z NEVER', ['X', 'Y', 'Z'].map(asksFor), [1, 1, 0]);
  t.equal('no overflow at 390', await overflow(), 0);
  await shot('album-no-space', `[...document.querySelectorAll('p[role="alert"]')].find((x) => /could not download/.test(x.textContent))`);
}
albumMode = false;
console.log(`  (album page: other app routes answered 404 here: ${[...new Set(otherAsks)].join(', ') || 'none'})`);

// ---------------------------------------------------------------------------
section('5. IN THE MIDDLE: the store refuses a part — the download stops THERE, says no space, and keeps nothing');
// ---------------------------------------------------------------------------
// Since PR 3 of #821 the bytes go to disk 8 MiB at a time as they arrive, so
// the space decision arrives at the first part that does not fit — not after
// the whole file came in (it did before: the Cache path's one `put`). M is 40
// MB at 2 MB/s (20 s); the quota leaves 20 MB of room, so the refusal lands
// at the second or the third part (`FITS` says why not always at one), with the host still sending.
Object.assign(plan, { M: { size: 40_000_000, bps: FAST } });
await open(['M']);
{
  const q = await roomAbove(20_000_000);
  t.ok('Chrome takes a quota 20 MB above what the site uses', !q.error, q.error);
  t.ok('M\'s own download can be pressed', await pressRowDownload('M'));
  await until(`!!${rowOf('M')}?.querySelector('[role="alert"]')`, 60_000);
  const said = await rowSays('M');
  const m = log.find((r) => r.L === 'M');
  console.log(`  host sent ${m ? (m.sent / 1e6).toFixed(1) : '?'} MB of 40 MB; row: ${JSON.stringify(said)}`);
  t.ok('the row says NO SPACE, with the way to the downloads', /^No space: this device refused to save it\./.test(said?.text ?? '') && said?.link === '/downloads', said);
  t.equal('M was requested once', asksFor('M'), 1);
  // At 2 MB/s, a refusal only at the END (the Cache path's) would have read all
  // 40 MB. Which part is refused varies (`FITS`); that the host still had
  // seconds of file to send does not.
  t.ok('the download stopped in the middle: the host still had over 2 MB to send', !!m && m.sent <= 38_000_000, m && m.sent);
  t.ok('...and the connection is closed, not left reading', !!m && m.end !== null, m);
  t.equal('M is not on the device', await stored(), []);
  t.equal('...and the parts written before the refusal are deleted', await leftovers(), []);
  t.equal('no overflow at 390', await overflow(), 0);
  await shot('new-row-mid-file-no-space', rowOf('M'));
  await send('Storage.overrideQuotaForOrigin', { origin: ORIGIN }).catch(() => {});
  t.equal('...and no row is kept: a direct download cannot go on', await unfinishedRows(), []);
  log.length = 0;
  await send('Page.navigate', { url: `${APP}/podcasts` });
  await until(`!!document.querySelector('[data-batch="button"]')`, 45000);
  await wait(4000);
  t.equal('the next open does not start it again', asksFor('M'), 0);
}

t.equal('no page exceptions', exceptions, []);
await finish();
