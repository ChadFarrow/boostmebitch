// Drives a download that OUTLIVES ITS PAGE, in a real browser, against a real
// local host: the page closes, and on the next open the download goes on by
// itself (PR 4 of the plan in #821).
//
//   npm run dev                                          # in another terminal
//   npm run e2e:dlrestart                                # add --headed to watch
//   APP_URL=http://127.0.0.1:3809 npm run e2e:dlrestart
//   HOST_PORT=4043 npm run e2e:dlrestart                 # pin the local host's port
//
// WHY. Chad, 2026-12-06: "A reload, a reloaded app. When open backup should pick
// back up these downloads." Each download writes a `partials` row when it is
// QUEUED; on the next open the manager starts again every one that was waiting
// or running (`reopen`, `openVerdict`, `dueOnOpen`). `check:downloads` pins those
// rules; this checks the WIRING: that the rows are really written, that the open
// really starts them in the order pressed and one at a time, that a broken
// connection starts again, that two tabs download a file ONCE (the Web Lock),
// that a browser with no Web Locks starts nothing and shows the download paused,
// that CANCEL keeps nothing, and that a failure that waits for RETRY is listed in
// "Not finished" and left alone. `e2e:audiopieces` checks the other half: a
// proxied download that continues from its saved bytes.
//
// THE HOST is a local Node server, as in `e2e:slowdl`: it writes each file in
// 100 ms slices at the rate its row names, with `Access-Control-Allow-Origin: *`,
// so every download here is DIRECT — and a direct download starts again from
// byte 0 (the page sees no validator). `/api/feed` and `/api/new-episodes` are
// answered by CDP. Podcast Index is never asked.
//
// SHOTS=<dir> saves "Not finished" on /downloads with a failed row, a paused row
// and a row with saved bytes, at 390 and 1280; SHOTS_LIGHT=1 runs in the light
// theme and names them `-light`.
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { noSpaceMessage } from '../lib/downloads/download-rules.ts';
import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { RESET_DOWNLOADS, storedFiles } from './dl-storage.mjs';

const APP = process.env.APP_URL ?? 'http://127.0.0.1:3000';
await requireApp(`${APP}/privacy`, `Nothing is serving ${APP}. Start it with \`npm run dev\` in another terminal.`);

// ---- the host -----------------------------------------------------------------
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
/** One entry per request a download made (`Sec-Fetch-Dest: empty`). */
const log = [];
let mostOpen = 0;
const openNow = () => log.filter((r) => r.end === null).length;
const server = createServer((req, res) => {
  const cors = { 'Access-Control-Allow-Origin': '*' };
  const L = (req.url.match(/^\/ep-([A-Z])\.wav/) ?? [])[1];
  const p = L && plan[L];
  if (!p) { res.writeHead(404, cors); res.end('gone'); return; }
  const fetched = req.headers['sec-fetch-dest'] === 'empty';
  const rec = { L, start: (Date.now() - T0) / 1000, end: null, sent: 0, broke: false, range: req.headers.range ?? null };
  if (fetched) { log.push(rec); mostOpen = Math.max(mostOpen, openNow()); }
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
    if (rec.end === null) rec.end = (Date.now() - T0) / 1000;
  });
});
await new Promise((resolve) => server.listen(Number(process.env.HOST_PORT ?? 0), '127.0.0.1', resolve));
const HOST = `http://127.0.0.1:${server.address().port}`;
const asksFor = (L) => log.filter((r) => r.L === L).length;
const sentOf = (L) => log.filter((r) => r.L === L).at(-1)?.sent ?? 0;

// ---- the fixture (as e2e:slowdl) ------------------------------------------------
const ids = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
const nowSec = () => Math.floor(Date.now() / 1000);
const showOf = (L) => ({
  id: 8200 + ids.indexOf(L), podcastGuid: `e2e-restart-show-${L}`, title: `Restart Show ${L}`,
  author: 'e2e', url: `https://feeds.e2e.invalid/restart-${L}.xml`, medium: 'podcast', addedAt: 1700000000000,
});
const row = (L, i) => ({
  id: 891000 + ids.indexOf(L), guid: `e2e-restart-ep-${L}`, feedId: showOf(L).id, title: `Episode ${L}`,
  datePublished: nowSec() - 3600 * (i + 1), duration: 600,
  enclosureUrl: `${HOST}/ep-${L}.wav`, enclosureType: 'audio/wav', enclosureLength: plan[L]?.size ?? 1_000_000,
});
const feedEpisode = (L) => ({ ...row(L, 0), id: 1891000 + ids.indexOf(L) });

// ---- the browser ------------------------------------------------------------------
const t = checker();
const section = (s) => console.log(`\n${s}`);
const chrome = await launchChrome({ name: 'dlrestart' });
const { page } = chrome;
const exceptions = [];
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64');
/** CDP answers `/api/feed` and `/api/new-episodes` in a tab: Podcast Index is never asked. */
async function wire(tab) {
  tab.on(async (m) => {
    if (m.method === 'Runtime.exceptionThrown') {
      exceptions.push((m.params.exceptionDetails?.exception?.description ?? 'exception').slice(0, 300));
      return;
    }
    if (m.method !== 'Fetch.requestPaused') return;
    const { requestId, request } = m.params;
    const u = new URL(request.url);
    try {
      if (u.pathname === '/api/feed' && u.searchParams.get('id')) {
        const L = ids[Number(u.searchParams.get('id')) - 8200];
        const body = L && plan[L] ? { podcast: { ...showOf(L), addedAt: undefined }, episodes: [feedEpisode(L)] } : { error: 'not found' };
        await tab.send('Fetch.fulfillRequest', {
          requestId, responseCode: L && plan[L] ? 200 : 404,
          responseHeaders: [{ name: 'content-type', value: 'application/json' }], body: b64(body),
        });
        return;
      }
      if (u.pathname === '/api/new-episodes') {
        const asked = (u.searchParams.get('feeds') ?? '').split(',').map(Number).filter(Boolean);
        await tab.send('Fetch.fulfillRequest', {
          requestId, responseCode: 200,
          responseHeaders: [{ name: 'content-type', value: 'application/json' }],
          body: b64({ episodes: [], covered: asked, truncated: false }),
        });
        return;
      }
      await tab.send('Fetch.continueRequest', { requestId });
    } catch {
      // The page navigated away under a paused request.
    }
  });
  await tab.send('Page.enable');
  await tab.send('Runtime.enable');
  await tab.send('Emulation.setDeviceMetricsOverride', PHONE);
  await tab.send('Fetch.enable', { patterns: [
    { urlPattern: '*/api/feed*', requestStage: 'Request' },
    { urlPattern: '*/api/new-episodes*', requestStage: 'Request' },
  ] });
}
const PHONE = { width: 390, height: 844, deviceScaleFactor: 3, mobile: true };
const DESKTOP = { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false };
await wire(page);
const { send, js } = page;

const until = async (expr, ms = 15000, tab = page) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await tab.js(expr).catch(() => null);
    if (v || Date.now() > end) return v;
    await wait(250);
  }
};
const LIGHT = process.env.SHOTS_LIGHT === '1';
/** A fresh library with these rows in NEW EPISODES, and /podcasts open. */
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
    return true; })()`);
  await reopenNew(letters);
}
/** /podcasts again, as a reload: the library and the rows stay. */
async function reopenNew(letters, tab = page) {
  await tab.send('Page.navigate', { url: `${APP}/podcasts` });
  const L = letters[letters.length - 1];
  if (!(await until(`!!document.querySelector('button[aria-label*="Episode ${L}"]')`, 45000, tab))) {
    t.fail('the rows rendered their download buttons within 45 s', JSON.stringify(await tab.js(`document.body.innerText.slice(0, 300)`)));
    await finish();
  }
  await wait(800);
}
/** The row's download control — never its queue button, whose label names the
 *  episode too: its label (its state), and a press on it. */
const IS_DL = (L) => `((a) => /download/i.test(a) && / Episode ${L}\\b/.test(a))`;
const labelOf = (L, tab = page) => tab.js(`[...document.querySelectorAll('#fav-new-list button[aria-label]')]
  .map((b) => b.getAttribute('aria-label')).find(${IS_DL(L)}) ?? null`);
const pressRow = (L) => js(`(() => {
  const b = [...document.querySelectorAll('#fav-new-list button[aria-label]')]
    .find((x) => ${IS_DL(L)}(x.getAttribute('aria-label')));
  b?.click();
  return !!b;
})()`);
/** Every stored file and every `partials` row (scripts/dl-storage.mjs). */
const storage = (tab = page) => tab.js(storedFiles({ hash: false }));
const recordsOf = async (tab = page) => ((await storage(tab))?.files ?? []).map((f) => `${f.key.replace(/^.*\/ep-([A-Z])\.wav$/, '$1')}:${f.size}`).sort();
const partialsOf = async (tab = page) => ((await storage(tab))?.partials ?? [])
  .map((p) => ({ L: p.key.replace(/^.*\/ep-([A-Z])\.wav$/, '$1').replace(/^.*\/(ep-H)\.mp3$/, 'H'), state: p.state, end: p.end, heldBytes: p.heldBytes }))
  .sort((a, b) => (a.L < b.L ? -1 : 1));
/** Client-side, so the page and its downloads stay: the app router's own push. */
const goClient = (path) => js(`(() => { if (!window.next?.router?.push) return false; window.next.router.push(${JSON.stringify(path)}); return true; })()`);
const unfinished = () => js(`[...document.querySelectorAll('[data-unfinished]')].map((li) => ({
  text: li.textContent.replace(/\\s+/g, ' ').trim(),
  status: li.querySelector('[data-unfinished-status]')?.textContent.trim() ?? null,
  buttons: [...li.querySelectorAll('button')].map((b) => b.textContent.trim()),
}))`);
/** `at` is a page expression for the element the shot scrolls to. */
async function shot(name, at = `document.querySelector('#dl-unfinished')`) {
  if (!process.env.SHOTS) return;
  mkdirSync(process.env.SHOTS, { recursive: true });
  for (const [size, m] of [['phone', PHONE], ['desktop', DESKTOP]]) {
    await send('Emulation.setDeviceMetricsOverride', m);
    await js(`(() => { (${at})?.scrollIntoView({ block: 'start' }); window.scrollBy(0, -80); return true; })()`);
    await wait(700);
    const r = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(`${process.env.SHOTS}/${name}-${size}${LIGHT ? '-light' : ''}.png`, Buffer.from(r.result.data, 'base64'));
  }
  await send('Emulation.setDeviceMetricsOverride', PHONE);
  await wait(400);
}
const overflow = () => js('document.documentElement.scrollWidth - document.documentElement.clientWidth');
/** [label, width, height] of each button `sel` finds, in CSS px; WCAG 2.5.8 asks 24 by 24. */
const targets = (sel) => js(`[...document.querySelectorAll(${JSON.stringify(sel)})].map((b) => {
  const r = b.getBoundingClientRect();
  return [b.getAttribute('aria-label') || b.textContent.trim(), Math.round(r.width), Math.round(r.height)];
})`);
const bigEnough = (list) => list.length > 0 && list.every(([, w, h]) => w >= 24 && h >= 24);
async function finish() {
  server.close();
  server.closeAllConnections?.();
  console.log(`\n${t.fails ? `${t.fails} of ${t.count} checks FAILED` : `All ${t.count} checks passed`}.`);
  await exit(t.fails ? 1 : 0);
}

// ---------------------------------------------------------------------------
section('1. The page closes while one downloads and two wait: on the next open all three go on by themselves, in the order pressed, one at a time');
// ---------------------------------------------------------------------------
// A: 2 MB at 250 KB/s (8 s), above the slow line, so the queue stays one at a
// time. B and C wait behind it.
Object.assign(plan, { A: { size: 2_000_000, bps: 250_000 }, B: { size: 600_000, bps: FAST }, C: { size: 600_000, bps: FAST } });
await open(['A', 'B', 'C']);
{
  for (const L of ['A', 'B', 'C']) { t.ok(`Episode ${L}'s ↓ is pressed`, await pressRow(L)); await wait(300); }
  const started = await (async () => { const end = Date.now() + 15000; while (Date.now() < end && sentOf('A') < 300_000) await wait(200); return sentOf('A'); })();
  t.ok('A is downloading', started >= 300_000, String(started));
  t.equal('B and C wait: only A was asked for', log.map((r) => r.L), ['A']);
  t.equal('each has a row on disk before its first byte', (await partialsOf()).map((p) => [p.L, p.state]), [['A', 'queued'], ['B', 'queued'], ['C', 'queued']]);

  // The page goes away: a reload, as a closed app.
  log.length = 0;
  mostOpen = 0;
  await reopenNew(['A', 'B', 'C']);
  const stored = await until(`(async () => {
    const r = await ${storedFiles({ hash: false })};
    return r.files.length === 3 ? true : null;
  })()`, 60000);
  t.ok('all three end stored, and nothing was pressed', !!stored);
  t.equal('they started in the order pressed', log.map((r) => r.L), ['A', 'B', 'C']);
  t.equal('one at a time', mostOpen, 1);
  t.equal('a direct download starts again from byte 0: no Range was asked', log.map((r) => r.range), [null, null, null]);
  t.equal('each file is whole', await recordsOf(), ['A:2000000', 'B:600000', 'C:600000']);
  t.equal('no row is left', await partialsOf(), []);
  t.equal('...and no part', (await storage())?.orphans, []);
  t.equal('each row reads downloaded', await Promise.all(['A', 'B', 'C'].map((L) => labelOf(L))),
    ['Remove the download of Episode A', 'Remove the download of Episode B', 'Remove the download of Episode C']);
}

// ---------------------------------------------------------------------------
section('2. A download that broke off on the connection is listed as not finished, and goes on at the next open');
// ---------------------------------------------------------------------------
Object.assign(plan, { D: { size: 1_000_000, bps: 500_000, breakAt: 400_000 } });
await open(['D']);
{
  await pressRow('D');
  const failed = await until(`(() => { const a = [...document.querySelectorAll('#fav-new-list button[aria-label]')].map((b) => b.getAttribute('aria-label')).find((x) => /Episode D failed/.test(x)); return a ?? null; })()`, 30000);
  t.ok('the row fails', !!failed, failed);
  t.equal('the row on disk says so, with nothing saved (a direct download cannot go on)', await partialsOf(), [{ L: 'D', state: 'failed', end: 'connection', heldBytes: 0 }]);
  t.ok('...and no part is kept', ((await storage())?.orphans ?? [null]).length === 0);

  t.ok('/downloads opens in the same page', await goClient('/downloads'));
  const list = await until(`document.querySelectorAll('[data-unfinished]').length === 1 || null`, 15000);
  t.ok('"Not finished" lists it', !!list);
  const [u] = await unfinished();
  t.ok('...with its failure', /broke off|connection|stopped/i.test(u?.status ?? ''), u?.status);
  t.equal('...and RETRY and DELETE', u?.buttons, ['RETRY', 'DELETE']);
  t.equal('the header counts it, and gives no size: nothing is saved', await js(`document.querySelector('h1')?.nextElementSibling?.textContent?.trim()`), '1 not finished');
  t.equal('no horizontal overflow at 390px', await overflow(), 0);
  await shot('downloads-unfinished-failed');

  // MAX_RESTARTS (#825 review): a host that always breaks late cost the file
  // on every open, for ever. Three opens in a row start it again by itself,
  // each from byte 0 (a direct download), and it breaks each time.
  const rowOnDisk = `(async () => (await ${storedFiles({ hash: false })}).partials[0] ?? null)()`;
  const breaks = async (n) => {
    log.length = 0;
    await reopenNew(['D']);
    const end = Date.now() + 30000;
    while (Date.now() < end && !log.some((r) => r.L === 'D' && r.broke)) await wait(200);
    const failedAgain = await until(`(async () => { const p = await ${rowOnDisk}; return p && p.state === 'failed' && p.restarts === ${n} ? true : null; })()`, 15000);
    return log.length === 1 && log[0].range === null && log[0].broke && !!failedAgain;
  };
  for (const n of [1, 2, 3]) t.ok(`open ${n} starts it again by itself, from byte 0; it breaks, and ${n} is counted`, await breaks(n), JSON.stringify(log.map((r) => [r.L, r.range, r.broke])));
  log.length = 0;
  await reopenNew(['D']);
  await wait(3000);
  t.equal('the fourth open starts nothing', asksFor('D'), 0);
  t.ok('...and the row shows its failure, for a press', /^Download of Episode D failed/.test(await labelOf('D') ?? ''), await labelOf('D'));

  log.length = 0;
  t.ok('a press is RETRY', await pressRow('D'));
  const end = Date.now() + 30000;
  while (Date.now() < end && !log.some((r) => r.L === 'D' && r.broke)) await wait(200);
  const reset = await until(`(async () => { const p = await ${rowOnDisk}; return p && p.state === 'failed' ? { restarts: p.restarts } : null; })()`, 15000);
  t.equal('...it breaks again, and the press started the count again', reset, { restarts: 0 });

  delete plan.D.breakAt;
  log.length = 0;
  await reopenNew(['D']);
  const stored = await until(`(async () => (await ${storedFiles({ hash: false })}).files.length === 1 || null)()`, 30000);
  t.ok('so the next open downloads it, with no press', !!stored);
  t.equal('it was asked for once, from byte 0', log.map((r) => [r.L, r.range]), [['D', null]]);
  t.equal('no row is left', await partialsOf(), []);
}

// ---------------------------------------------------------------------------
section('3. Two tabs: the second waits for the first, and the file is downloaded ONCE');
// ---------------------------------------------------------------------------
Object.assign(plan, { E: { size: 2_000_000, bps: 300_000 } });
await open(['E']);
{
  await pressRow('E');
  const end = Date.now() + 15000;
  while (Date.now() < end && sentOf('E') < 200_000) await wait(200);
  t.ok('tab 1 downloads E', sentOf('E') >= 200_000);
  const tab2 = await chrome.openTab();
  await wire(tab2);
  await reopenNew(['E'], tab2);
  const waiting = await until(`(() => [...document.querySelectorAll('#fav-new-list button[aria-label]')].map((b) => b.getAttribute('aria-label')).find(${IS_DL('E')}) ?? null)()`, 5000, tab2);
  t.equal('tab 2 shows it waiting for its turn', waiting, 'Cancel the queued download of Episode E');
  const done2 = await until(`(() => [...document.querySelectorAll('#fav-new-list button[aria-label]')].some((b) => b.getAttribute('aria-label') === 'Remove the download of Episode E') || null)()`, 40000, tab2);
  t.ok('tab 2 then shows it downloaded', !!done2);
  t.equal('the host was asked for it ONCE', asksFor('E'), 1);
  t.equal('one file, whole', await recordsOf(), ['E:2000000']);
  t.equal('no row is left', await partialsOf(), []);
  await tab2.close();
}

// ---------------------------------------------------------------------------
section('3b. DELETE in one tab waits for the file\'s lock: a download another tab runs is deleted when it ends, not under it');
// ---------------------------------------------------------------------------
// Tab 2 shows K as failed (a stale view) while tab 1 presses RETRY on it. A
// DELETE outside the lock deleted the row under tab 1's writer, which then
// wrote its part and its record anyway: the file DELETE was pressed for stayed
// (#825 review). Inside the lock, DELETE waits for tab 1, then takes the file.
Object.assign(plan, { K: { size: 2_000_000, bps: 300_000, breakAt: 300_000 } });
await open(['K']);
{
  await pressRow('K');
  const failed = await until(`(() => [...document.querySelectorAll('#fav-new-list button[aria-label]')].map((b) => b.getAttribute('aria-label')).find((x) => /^Download of Episode K failed/.test(x)) ?? null)()`, 30000);
  t.ok('K fails on the connection in tab 1', !!failed, failed);
  // At the restart limit, so tab 2's open does not start it: it lists it.
  const capped = await js(`(async () => {
    const db = await new Promise((res, rej) => { const r = indexedDB.open('BmbDownloadPartsDB'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    await new Promise((res, rej) => {
      const tx = db.transaction('partials', 'readwrite');
      const st = tx.objectStore('partials');
      const all = st.getAll();
      all.onsuccess = () => { for (const row of all.result) st.put({ ...row, restarts: 3 }); };
      tx.oncomplete = res; tx.onerror = () => rej(tx.error);
    });
    db.close();
    return true;
  })()`);
  t.equal('its row is set at the restart limit', capped, true);
  const tab2 = await chrome.openTab();
  await wire(tab2);
  await tab2.send('Page.navigate', { url: `${APP}/downloads` });
  const listed = await until(`(() => { const li = document.querySelector('[data-unfinished]'); return li ? [...li.querySelectorAll('button')].map((b) => b.textContent.trim()) : null; })()`, 30000, tab2);
  t.equal('tab 2 lists it failed, with RETRY and DELETE', listed, ['RETRY', 'DELETE']);

  delete plan.K.breakAt;
  log.length = 0;
  t.ok('tab 1 presses RETRY', await pressRow('K'));
  const end = Date.now() + 15000;
  while (Date.now() < end && sentOf('K') < 300_000) await wait(200);
  t.ok('tab 1 downloads K', sentOf('K') >= 300_000);
  await tab2.js(`(() => { [...document.querySelectorAll('[data-unfinished] button')].find((b) => b.textContent.trim() === 'DELETE')?.click(); return true; })()`);
  t.equal('tab 2 takes the row off its page at once', await until(`document.querySelectorAll('[data-unfinished]').length === 0 || null`, 5000, tab2), true);
  const done1 = await until(`(() => [...document.querySelectorAll('#fav-new-list button[aria-label]')].some((b) => b.getAttribute('aria-label') === 'Remove the download of Episode K') || null)()`, 30000);
  t.ok('tab 1 finishes its download (DELETE did not take the run under it)', !!done1);
  const gone = await until(`(async () => { const s = await ${storedFiles({ hash: false })}; return s.files.length === 0 && s.partials.length === 0 && s.orphans.length === 0 ? true : null; })()`, 10000);
  t.ok('...and then DELETE takes the file: no record, no row, no part', !!gone, JSON.stringify(await storage()));
  t.equal('the host was asked for it once', asksFor('K'), 1);
  await tab2.close();
}

// ---------------------------------------------------------------------------
section('4. A browser with no Web Locks starts nothing by itself: the download waits, paused, for a press');
// ---------------------------------------------------------------------------
Object.assign(plan, { F: { size: 2_000_000, bps: 250_000 } });
const noLocks = await send('Page.addScriptToEvaluateOnNewDocument', {
  source: "Object.defineProperty(Navigator.prototype, 'locks', { configurable: true, get() { return undefined; } });",
});
await open(['F']);
{
  t.equal('this page has no Web Locks', await js('typeof navigator.locks'), 'undefined');
  await pressRow('F');
  const end = Date.now() + 15000;
  while (Date.now() < end && sentOf('F') < 200_000) await wait(200);
  t.ok('F downloads (a press needs no lock)', sentOf('F') >= 200_000);

  log.length = 0;
  await reopenNew(['F']);
  await wait(4000);
  t.equal('the next open does not start it', asksFor('F'), 0);
  t.equal('the row reads paused, for a press', await labelOf('F'), 'Continue the download of Episode F');
  const rowButton = (await targets('#fav-new-list button[aria-label]')).filter(([a]) => a === 'Continue the download of Episode F');
  t.ok('the paused button is at least 24 by 24 px at 390', bigEnough(rowButton), JSON.stringify(rowButton));
  console.log('  targets, paused row at 390:', JSON.stringify(rowButton));
  t.equal('its row on disk is kept', (await partialsOf()).map((p) => p.L), ['F']);
  await shot('new-row-paused', `[...document.querySelectorAll('#fav-new-list li')].find((li) => /Episode F/.test(li.textContent))`);

  t.ok('/downloads opens in the same page', await goClient('/downloads'));
  await until(`document.querySelectorAll('[data-unfinished]').length === 1 || null`, 15000);
  const [u] = await unfinished();
  t.equal('"Not finished" says it stopped, and offers CONTINUE', [u?.status, u?.buttons], ['Stopped when the page closed. Press CONTINUE.', ['CONTINUE', 'DELETE']]);
  t.equal('no horizontal overflow at 390px', await overflow(), 0);
  const paused = await targets('[data-unfinished] button');
  t.ok('CONTINUE and DELETE are at least 24 by 24 px at 390', bigEnough(paused), JSON.stringify(paused));
  console.log('  targets, "Not finished" paused at 390:', JSON.stringify(paused));
  await shot('downloads-unfinished-paused');

  await js(`(() => { [...document.querySelectorAll('[data-unfinished] button')].find((b) => b.textContent.trim() === 'CONTINUE')?.click(); return true; })()`);
  const stored = await until(`(async () => (await ${storedFiles({ hash: false })}).files.length === 1 || null)()`, 30000);
  t.ok('CONTINUE downloads it', !!stored);
  t.equal('...whole', await recordsOf(), ['F:2000000']);
  t.equal('"Not finished" is gone', await until(`document.querySelectorAll('[data-unfinished]').length === 0 || null`, 5000), true);
  t.equal('no row is left', await partialsOf(), []);
}
await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: noLocks.result.identifier });

// ---------------------------------------------------------------------------
section('5. CANCEL keeps nothing, and nothing starts at the next open');
// ---------------------------------------------------------------------------
Object.assign(plan, { G: { size: 2_000_000, bps: 250_000 } });
await open(['G']);
{
  await pressRow('G');
  const end = Date.now() + 15000;
  while (Date.now() < end && sentOf('G') < 200_000) await wait(200);
  t.ok('G downloads', sentOf('G') >= 200_000);
  t.ok('its control is pressed again: CANCEL', /^Downloading Episode G/.test(await labelOf('G') ?? '') && await pressRow('G'));
  await until(`(() => [...document.querySelectorAll('#fav-new-list button[aria-label]')].some((b) => /^Download Episode G/.test(b.getAttribute('aria-label'))) || null)()`, 5000);
  await wait(500);
  t.equal('no row is kept', await partialsOf(), []);
  t.equal('...and no part', (await storage())?.orphans, []);
  log.length = 0;
  await reopenNew(['G']);
  await wait(4000);
  t.equal('the next open does not start it', asksFor('G'), 0);
  t.ok('...and the row reads as never downloaded', /^Download Episode G/.test(await labelOf('G') ?? ''), await labelOf('G'));
}

// ---------------------------------------------------------------------------
section('6. A failure that waits for RETRY stays as it is on open; an old one goes; DELETE takes its saved bytes');
// ---------------------------------------------------------------------------
// Seeded as a proxied download refused for space after 4.5 MB of 8.9 MB: the
// state `e2e:storagefull` leaves when the device fills mid-file on a host with
// no CORS, which a local host cannot be. Nothing here may start it: the
// enclosure is on a host that does not exist.
await open(['G']);
{
  const H = 'https://media.e2e.invalid/ep-H.mp3';
  const HALF = 4_472_614;
  const record = {
    key: H, enclosureUrl: H, enclosureType: 'audio/mpeg', itemGuid: 'e2e-restart-ep-H', feedGuid: 'e2e-restart-show-H',
    feedId: 8299, episodeId: 891099, title: 'Episode H', feedTitle: 'Restart Show H', enclosureLength: 8_945_229,
  };
  const now = Date.now();
  const failedRow = {
    key: H, record, state: 'failed', end: 'no-space', reason: 'no-space', error: noSpaceMessage(null, 8_945_229 - HALF),
    queuedAt: now - 60_000, updatedAt: now - 30_000, run: 'e2e-run-h', proxied: true, total: 8_945_229, validator: '"e2e-h"', heldBytes: HALF,
  };
  const OLD = 'https://media.e2e.invalid/ep-OLD.mp3';
  const oldRow = { ...failedRow, key: OLD, record: { ...record, key: OLD, enclosureUrl: OLD, title: 'Episode Old' }, run: 'e2e-run-old', heldBytes: 1000, updatedAt: now - 8 * 24 * 3600 * 1000 };
  const seeded = await js(`(async () => {
    const db = await new Promise((res, rej) => { const r = indexedDB.open('BmbDownloadPartsDB'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    if (![...db.objectStoreNames].includes('partials')) { db.close(); return 'no partials store'; }
    await new Promise((res, rej) => {
      const tx = db.transaction(['parts', 'partials'], 'readwrite');
      tx.objectStore('parts').put({ key: ${JSON.stringify(H)}, run: 'e2e-run-h', index: 0, start: 0, bytes: ${HALF}, blob: new Blob([new Uint8Array(${HALF})]), writtenAt: Date.now() });
      tx.objectStore('parts').put({ key: ${JSON.stringify(OLD)}, run: 'e2e-run-old', index: 0, start: 0, bytes: 1000, blob: new Blob([new Uint8Array(1000)]), writtenAt: Date.now() });
      tx.objectStore('partials').put(${JSON.stringify(failedRow)});
      tx.objectStore('partials').put(${JSON.stringify(oldRow)});
      tx.oncomplete = res; tx.onerror = () => rej(tx.error);
    });
    db.close();
    return true;
  })()`);
  t.equal('a saved, failed download and an 8-day-old one are seeded', seeded, true);

  await send('Page.navigate', { url: `${APP}/downloads` });
  const list = await until(`document.querySelectorAll('[data-unfinished]').length === 1 || null`, 30000);
  t.ok('"Not finished" lists the failed one', !!list);
  await wait(2000);
  const [u] = await unfinished();
  t.ok('...with its failure, still: the open did not start it', u?.status === failedRow.error, u?.status);
  t.ok('...and its saved bytes', /4\.5 MB of 8\.9 MB saved/.test(u?.text ?? ''), u?.text);
  const savedLine = await js(`(() => { const e = document.querySelector('[data-unfinished-saved]'); return e && { text: e.textContent, cut: e.scrollWidth > e.clientWidth } })()`);
  t.equal('...on a line of their own, not cut at 390', savedLine, { text: '4.5 MB of 8.9 MB saved', cut: false });
  t.equal('...and RETRY and DELETE', u?.buttons, ['RETRY', 'DELETE']);
  t.equal('the 8-day-old one is gone, with its parts', (await partialsOf()).map((p) => p.L), ['H']);
  const s = await storage();
  t.equal('...and only the failed one\'s run is on disk (a row names it: not an orphan)', [s?.orphans, s?.partials?.map((p) => p.bytesHeld)], [[], [HALF]]);
  t.ok('the header counts it, with its bytes', /1 not finished · 4\.5 MB/.test(await js(`document.body.innerText`)), await js(`document.querySelector('h1')?.parentElement?.textContent?.replace(/\\s+/g, ' ')`));
  t.equal('no horizontal overflow at 390px', await overflow(), 0);
  const failed = await targets('[data-unfinished] button');
  t.ok('RETRY and DELETE are at least 24 by 24 px at 390', bigEnough(failed), JSON.stringify(failed));
  console.log('  targets, "Not finished" failed at 390:', JSON.stringify(failed));
  await shot('downloads-unfinished-saved');

  await js(`(() => { [...document.querySelectorAll('[data-unfinished] button')].find((b) => b.textContent.trim() === 'DELETE')?.click(); return true; })()`);
  t.equal('DELETE takes the row off the page', await until(`document.querySelectorAll('[data-unfinished]').length === 0 || null`, 5000), true);
  await wait(500);
  const after = await storage();
  t.equal('...and its saved bytes off the device', [after?.partials, after?.orphans], [[], []]);
}

section('7. No page errors');
t.equal('no uncaught exception in the page', exceptions, []);
await finish();
