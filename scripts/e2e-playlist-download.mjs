// Drives DOWNLOAD PLAYLIST in a real browser, against canned `/api/*` answers
// and audio bytes answered here.
//
// WHY AN E2E AND NOT ONLY A `check:*`. `playlistPlan` is pinned by
// `npm run check:downloads`: which rows a press fetches, what it costs, and what
// it leaves out. Everything below is WIRING no pure function can see: that the
// press reads the pages the list has not loaded BEFORE it asks, that the
// question states the count, the size and the rows left out, that the first
// press spends nothing, that the playlist-wide room check runs before one
// request, that the queue still takes one track at a time, that STOP keeps what
// finished, that a video track is never requested, and that each record names
// the track's OWN album, never the playlist.
//
// THE REQUEST. Chad, 2026-12-10: "I should be able to download playlist also on
// boost me bitch".
//
// THE LIST'S OWN PAGES ARE HELD. Since 2026-12-10 the list loads every page by
// itself as soon as it opens (`limit=100` after page 0), and the control then
// uses those rows with no read (that path: `e2e:playlistall`, section 5). This
// script tests the press in the first seconds, while the list still loads: each
// list page request (`limit=100`) is left unanswered, so the list holds page 0
// only, and the control's own read (`limit=50`) is answered.
//
// THE FIXTURE. A `musicL` playlist of 9 rows in three pages of 3 (the real page
// is 50; the size does not matter to the wiring, the count of pages does). Six
// rows can download: 5 state 20 MB each and 1 states no size, so the question
// reads "6 tracks (100 MB+)". Three are left out: a row Podcast Index did not
// find, a row it could not be asked about, and a video track. Every `/api/*`
// request is answered from a canned body, so this needs no Podcast Index key.
// The enclosures live on `media.e2e.invalid`, and CDP answers each with a 4 KB
// silent WAV after 400 ms, so a parallel queue would show as two requests
// paused at once, and a run costs kilobytes. The tab is muted (`launchChrome`).
//
//   npm run build && npm start                     # in another terminal
//   APP_URL=http://127.0.0.1:3000 npm run e2e:playlistdl   # add --headed to watch
//   SHOTS=<dir> also saves the button and the question at 390 px, and the
//   question at 1280 px.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';

const APP = process.env.APP_URL ?? 'http://127.0.0.1:3000';
const SHOTS = process.env.SHOTS ?? null;
await requireApp(`${APP}/privacy`, `Nothing is serving ${APP}. Start it with \`npm start\` (after \`npm run build\`).`);

const HOLD_MS = 400;
/** Section 5: the enclosures after this many get no answer, so STOP always comes DURING a download. */
let answerOnly = Infinity;
let unanswered = 0;
/** 0.25 s of 8 kHz mono 16-bit silence: a 44-byte header + 4052 bytes = 4096. */
const BODY = (() => {
  const n = 2026;
  const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVE', 8); b.write('fmt ', 12);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(8000, 24); b.writeUInt32LE(16000, 28); b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  return b.toString('base64');
})();

// ---- the fixture ----------------------------------------------------------
const FEED_URL = 'https://feeds.e2e.invalid/e2e-download-playlist.xml';
const PLAYLIST_GUID = 'e2e-download-playlist-guid';
const PODCAST = {
  id: 7684100, podcastGuid: PLAYLIST_GUID, title: 'E2E Download Playlist', author: 'E2E',
  description: '', medium: 'musicL', url: FEED_URL, image: '',
};
const MB20 = 20_000_000;
const media = (n, ext = 'wav') => `https://media.e2e.invalid/t-${n}.${ext}`;
const track = (n, extra = {}) => ({
  id: 990000 + n, guid: `e2e-pl-item-${n}`, podcastGuid: `e2e-album-${n}`, feedId: 8800 + n,
  title: `Song ${n}`, feedTitle: `Album ${n}`, datePublished: 1700000000 + n, duration: 180,
  enclosureUrl: media(n), enclosureType: 'audio/wav', enclosureLength: MB20, ...extra,
});
/** `/api/playlist`'s placeholder for a row it could not resolve. */
const placeholder = (n, unresolved) => ({
  id: -(500 + n), guid: `e2e-pl-item-${n}`, podcastGuid: `e2e-album-${n}`, title: '', enclosureUrl: '',
  feedId: PODCAST.id, unresolved,
});
const ROWS = [
  track(0), placeholder(1, 'not-found'), track(2),
  track(3, { enclosureUrl: media(3, 'mp4'), enclosureType: 'video/mp4', enclosureLength: 900_000_000 }),
  track(4, { enclosureLength: 0 }), track(5),
  placeholder(6, 'could-not-ask'), track(7),
  // States no `podcastGuid`: its record must not take the playlist's.
  track(8, { podcastGuid: undefined }),
];
const DOWNLOADABLE = [0, 2, 4, 5, 7, 8];
const PAGE = 3;

// ---- the browser ----------------------------------------------------------
const t = checker();
const section = (s) => console.log(`\n${s}`);
const { page } = await launchChrome({ name: 'playlistdl' });
const { send, js, on } = page;

const exceptions = [];
const requests = [];       // enclosure requests, by track number, in the order paused
const pageAsks = [];       // [offset, time] of every /api/playlist request after page 0, the list's own held ones aside
const listAsks = [];       // offsets the LIST asked for itself (`limit=100`), held unanswered
let failOffset = null;     // an offset /api/playlist answers 500 for
let inFlight = 0;
let maxInFlight = 0;
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64');

function answer(pathname, q) {
  if (pathname === '/api/playlist') {
    const offset = Number(q.get('offset') ?? 0);
    if (offset) pageAsks.push([offset, Date.now()]);
    if (offset === failOffset) return [500, { error: 'Playlist failed' }];
    const rows = ROWS.slice(offset, offset + PAGE);
    const next = offset + PAGE < ROWS.length ? offset + PAGE : null;
    return [200, {
      podcast: PODCAST, episodes: rows, total: ROWS.length, offset, nextOffset: next,
      notFound: rows.filter((r) => r.unresolved === 'not-found').length,
      couldNotAsk: rows.filter((r) => r.unresolved === 'could-not-ask').length, sourceShow: null,
    }];
  }
  if (pathname === '/api/live-shows') return [200, { items: [], unverifiedFeeds: 0, truncated: false }];
  return [200, {}];
}

on((m) => {
  if (m.method === 'Runtime.exceptionThrown') {
    exceptions.push(m.params.exceptionDetails?.exception?.description ?? 'exception');
  }
  if (m.method !== 'Fetch.requestPaused') return;
  const { requestId, request } = m.params;
  const u = new URL(request.url);
  if (u.hostname === 'media.e2e.invalid') {
    const n = Number(/t-(\d+)\./.exec(u.pathname)?.[1]);
    requests.push(n);
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    if (requests.length > answerOnly) { unanswered += 1; return; }
    setTimeout(() => {
      inFlight -= 1;
      void send('Fetch.fulfillRequest', {
        requestId, responseCode: 200,
        responseHeaders: [
          { name: 'Content-Type', value: 'audio/wav' },
          { name: 'Content-Length', value: '4096' },
          { name: 'Access-Control-Allow-Origin', value: '*' },
        ],
        body: BODY,
      }).catch(() => {});
    }, HOLD_MS);
    return;
  }
  if (u.pathname === '/api/playlist' && u.searchParams.get('limit') === '100') {
    // The list's own next page: never answered, so the list stays at page 0.
    listAsks.push(Number(u.searchParams.get('offset') ?? 0));
    return;
  }
  if (u.pathname.startsWith('/api/')) {
    const [status, body] = answer(u.pathname, u.searchParams);
    void send('Fetch.fulfillRequest', {
      requestId, responseCode: status,
      responseHeaders: [{ name: 'content-type', value: 'application/json' }],
      body: b64(body),
    }).catch(() => {});
    return;
  }
  void send('Fetch.continueRequest', { requestId }).catch(() => {});
});

await send('Page.enable');
await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
await send('Fetch.enable', { patterns: [
  { urlPattern: '*/api/*', requestStage: 'Request' },
  { urlPattern: '*media.e2e.invalid/*', requestStage: 'Request' },
] });

/** The control's state, read as a person would: its visible words. */
const control = () => js(`(() => {
  const root = document.querySelector('[data-playlist-actions]');
  if (!root) return {};
  const btn = [...root.querySelectorAll('button')].find((b) => /DOWNLOAD (PLAYLIST|[\\d,]+ MORE)/.test(b.textContent || ''));
  const text = (re) => { const el = [...root.querySelectorAll('span,p')].find((s) => re.test(s.textContent || '') && s.children.length < 6); return el ? el.textContent.trim().replace(/\\s+/g, ' ') : null; };
  const box = btn ? btn.getBoundingClientRect() : null;
  return {
    button: btn ? btn.innerText.trim().replace(/\\s+/g, ' ') : null,
    label: btn ? btn.getAttribute('aria-label') : null,
    w: box ? Math.round(box.width) : null,
    h: box ? Math.round(box.height) : null,
    reading: text(/^Reading the playlist/),
    ask: text(/^Download (the )?[\\d,]+ tracks?/),
    progress: text(/Playlist: \\d+ of \\d+ downloaded/),
    done: text(/All \\d+ tracks downloaded/),
    alert: [...root.querySelectorAll('[role=alert]')].map((a) => a.textContent.trim()).join(' | ') || null,
    overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  };
})()`).then((v) => v ?? {}, () => ({}));

/** A real pointer press on the first button in the playlist row whose text matches. It waits until
 *  the button stands still under the point: on a busy machine the row still moved, and the press hit
 *  a track, which then played (2026-12-26). */
const press = async (re) => {
  const find = (scroll) => js(`(() => {
    const root = document.querySelector('[data-playlist-actions]');
    const b = root && [...root.querySelectorAll('button')].find((x) => ${re}.test((x.textContent || '').trim()));
    if (!b) return null;
    if (${scroll}) b.scrollIntoView({ block: 'center', behavior: 'instant' });
    const r = b.getBoundingClientRect();
    const x = Math.round(r.x + r.width / 2); const y = Math.round(r.y + r.height / 2);
    return { x, y, on: b.contains(document.elementFromPoint(x, y)) };
  })()`);
  let at = await find(true);
  for (let i = 0; at && i < 30; i++) {
    await wait(300);
    const now = await find(false);
    if (now?.on && now.x === at.x && now.y === at.y) break;
    at = await find(true);
  }
  if (!at) return false;
  for (const type of ['mousePressed', 'mouseReleased']) {
    await send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'left', clickCount: 1 });
  }
  return true;
};

/** This playlist's records in the app's downloads database, read by NAME. */
const stored = () => js(`new Promise((resolve) => {
  const req = indexedDB.open('BmbDownloadsDB');
  req.onerror = () => resolve(null);
  req.onsuccess = () => {
    const db = req.result;
    if (![...db.objectStoreNames].includes('downloads')) { resolve([]); return; }
    const all = db.transaction('downloads', 'readonly').objectStore('downloads').getAll();
    all.onsuccess = () => resolve(all.result.filter((r) => /e2e-pl-item-/.test(r.itemGuid || ''))
      .map((r) => ({ guid: r.itemGuid, feedGuid: r.feedGuid, feedTitle: r.feedTitle ?? null, feedMedium: r.feedMedium ?? null })));
    all.onerror = () => resolve(null);
  };
})`);

const until = async (fn, ms) => {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (v || Date.now() > end) return v; await wait(250); }
};

const open = async () => {
  await send('Page.navigate', { url: `${APP}/?playlist=${encodeURIComponent(FEED_URL)}` });
  const shown = await until(async () => (await control()).button, 45000);
  if (!shown) {
    const why = await js(`({ url: location.href, text: document.body.innerText.slice(0, 400) })`);
    t.fail('the playlist page rendered DOWNLOAD PLAYLIST within 45 s', JSON.stringify(why));
    console.log(`\nStopped: every later section needs that page. ${t.fails} of ${t.count} checks FAILED.`);
    await exit(1);
  }
  return shown;
};

const shoot = async (name) => {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  const { result } = await send('Page.captureScreenshot', { format: 'png' });
  const { writeFileSync } = await import('node:fs');
  writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(result.data, 'base64'));
};

// ---------------------------------------------------------------------------
section('1. Before the press: the count, and nothing spent');
// ---------------------------------------------------------------------------
{
  await open();
  const c = await control();
  t.ok('the button states the whole playlist\'s count (9), not the 3 rows loaded',
    c.button === '↓ DOWNLOAD PLAYLIST 9 TRACKS', JSON.stringify(c));
  t.ok('...and its name says the size comes before any download',
    /9 tracks/.test(c.label ?? '') && /size is stated before/.test(c.label ?? ''), c.label);
  t.ok('the button is at least 24×24 (WCAG 2.5.8)', c.w >= 24 && c.h >= 24, `${c.w}×${c.h}`);
  t.equal('no page beyond the first was asked for', pageAsks.length, 0);
  t.equal('no enclosure was requested', requests.length, 0);
  await shoot('playlist-download-button-390');
}

// ---------------------------------------------------------------------------
section('2. A page that fails: said, nothing downloaded, TRY AGAIN goes on');
// ---------------------------------------------------------------------------
{
  failOffset = 6;
  await press('/DOWNLOAD PLAYLIST/');
  const failed = await until(async () => (await control()).alert, 15000);
  t.ok('the failure is a sentence with what was read', /Could not read the whole playlist \(6 of 9 tracks\)/.test(failed ?? ''), failed);
  t.ok('...and says nothing was downloaded', /Nothing was downloaded/.test(failed ?? ''), failed);
  t.equal('no enclosure was requested', requests.length, 0);
  await shoot('playlist-download-failed-390');
  failOffset = null;
  const asksBefore = pageAsks.length;
  await press('/TRY AGAIN/');
  const ask = await until(async () => (await control()).ask, 15000);
  t.ok('TRY AGAIN asks only the page that failed', pageAsks.slice(asksBefore).map(([o]) => o).join() === '6',
    JSON.stringify(pageAsks.slice(asksBefore)));
  t.ok('...and the question opens by itself when the list is known', !!ask, JSON.stringify(await control()));
  await press('/^CANCEL$/');
  await wait(400);
}

// ---------------------------------------------------------------------------
section('3. The press reads the rest, one page at a time, then asks');
// ---------------------------------------------------------------------------
{
  // A fresh page: the module's read is gone with the document.
  pageAsks.length = 0;
  await open();
  await press('/DOWNLOAD PLAYLIST/');
  const reading = await until(async () => (await control()).reading, 5000);
  t.ok('a "Reading the playlist" line shows while the pages load', /^Reading the playlist: \d+ of 9 tracks/.test(reading ?? ''), reading);
  const c = await until(async () => { const x = await control(); return x.ask ? x : null; }, 20000) ?? await control();
  t.ok('the pages after the first were asked for, in order', pageAsks.map(([o]) => o).join() === '3,6', JSON.stringify(pageAsks));
  const gap = pageAsks.length === 2 ? pageAsks[1][1] - pageAsks[0][1] : 0;
  t.ok('...with the rate-limit gap between them (≥ 2.5 s)', gap >= 2500, `${gap} ms`);
  t.ok('the question states the count and the size', /^Download 6 tracks \(100 MB\+\)\?/.test(c.ask ?? ''), c.ask);
  t.ok('...says the unsized track', /Podcast Index gives no size for 1 track\./.test(c.ask ?? ''), c.ask);
  t.ok('...and how many are left out, and why',
    /3 tracks are left out: 1 not in Podcast Index, 1 could not be looked up, 1 video\./.test(c.ask ?? ''), c.ask);
  t.ok('...and that the app must stay open', /Keep the app open until it is done\./.test(c.ask ?? ''), c.ask);
  t.equal('the question requested no enclosure', requests.length, 0);
  t.equal('no sideways overflow at 390 px', c.overflow, 0);
  await shoot('playlist-download-question-390');
  await press('/^CANCEL$/');
  await wait(400);
  const after = await control();
  t.ok('CANCEL leaves the button with the size now known', after.button === '↓ DOWNLOAD PLAYLIST 100 MB+', JSON.stringify(after));
  t.equal('...and spends nothing', requests.length, 0);
}

// ---------------------------------------------------------------------------
section('4. A playlist that cannot fit is refused WHOLE, before one request');
// ---------------------------------------------------------------------------
{
  // 90 MB: each 20 MB track fits with the 64 MB reserve; the 100 MB playlist
  // does not. Only the playlist-wide check can refuse here.
  const added = await send('Page.addScriptToEvaluateOnNewDocument', {
    source: `StorageManager.prototype.estimate = async () => ({ usage: 0, quota: 90 * 1024 * 1024 });`,
  });
  await open();
  await press('/DOWNLOAD PLAYLIST/');
  await until(async () => (await control()).ask, 20000);
  await press('/^DOWNLOAD$/');
  const alert = await until(async () => (await control()).alert, 5000);
  // `noSpaceMessage`, the sentence every refusal for space uses, with the
  // fake quota's numbers and the tracks this press fetches.
  t.ok('the refusal is the shared no-space sentence, for these tracks',
    /^No space: .*these tracks need/.test(alert ?? ''), alert);
  t.equal('...and not one enclosure was requested', requests.length, 0);
  await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: added.result?.identifier });
}

// ---------------------------------------------------------------------------
section('5. DOWNLOAD, then STOP: what finished stays, nothing more is asked');
// ---------------------------------------------------------------------------
{
  await open();
  await press('/DOWNLOAD PLAYLIST/');
  await until(async () => (await control()).ask, 20000);
  // The fourth track never ends by itself. With an answer after 400 ms, a busy machine
  // finished it before the press on STOP arrived, and "2 or 3 are stored" was red (2026-12).
  answerOnly = requests.length + 3;
  await press('/^DOWNLOAD$/');
  const prog = await until(async () => (await control()).progress, 5000);
  t.ok('a progress line counts the playlist', /Playlist: \d+ of 6 downloaded/.test(prog ?? ''), prog);
  await until(async () => requests.length >= 3, 10000);
  await press('/^STOP$/');
  await wait(1500);
  await wait(2000);
  // Only the held fourth one may have been asked for: a fifth means that STOP ended one download and not the list.
  t.ok('after STOP no further enclosure is requested', requests.length <= answerOnly + 1, JSON.stringify(requests));
  answerOnly = Infinity;
  inFlight -= unanswered; // STOP ended them
  const rec = await stored();
  t.ok('what finished stays on the device', rec && rec.length >= 2 && rec.length <= 3, JSON.stringify(rec));
  const c = await control();
  const left = 6 - (rec?.length ?? 0);
  t.ok('the button offers the rest by count', c.button?.startsWith(`↓ DOWNLOAD ${left} MORE`), JSON.stringify(c));
}

// ---------------------------------------------------------------------------
section('6. The rest: only what is missing, never two at once, never the video');
// ---------------------------------------------------------------------------
{
  const before = requests.length;
  const had = new Set((await stored() ?? []).map((r) => Number(r.guid.replace('e2e-pl-item-', ''))));
  await press('/DOWNLOAD \\d+ MORE/');
  const ask = await until(async () => (await control()).ask, 5000);
  t.ok('the question names the tracks not on this device', /^Download the \d tracks? not on this device/.test(ask ?? ''), ask);
  await press('/^DOWNLOAD$/');
  const done = await until(async () => (await control()).done, 30000);
  t.ok('it ends with every track downloaded, and the left-out sentence',
    /All 6 tracks downloaded/.test(done ?? '') && /3 tracks are left out/.test(done ?? ''), done);
  t.equal('never more than one download at a time', maxInFlight, 1);
  // A track STOP cut off is not stored, so it is fetched again: only the
  // tracks with a record are never asked twice.
  t.equal('the second press fetched exactly the tracks not stored',
    requests.slice(before).sort().join(), DOWNLOADABLE.filter((n) => !had.has(n)).join());
  t.ok('the video track was never requested', !requests.includes(3), JSON.stringify(requests));
  t.equal('every downloadable track was requested, and nothing else', [...new Set(requests)].sort().join(), DOWNLOADABLE.join());
  const rec = await stored();
  t.equal('6 records in BmbDownloadsDB', rec?.length, 6);
  t.ok('each record names the track\'s OWN album, never the playlist',
    rec?.every((r) => (r.guid === 'e2e-pl-item-8' ? r.feedGuid == null : r.feedGuid === r.guid.replace('e2e-pl-item-', 'e2e-album-'))
      && r.feedTitle?.startsWith('Album ')), JSON.stringify(rec));
  t.ok('...also a track that states no guid: it gets none, not the playlist\'s',
    rec?.some((r) => r.guid === 'e2e-pl-item-8') && !rec.some((r) => r.feedGuid === PLAYLIST_GUID), JSON.stringify(rec));
  t.ok('...and no record carries the playlist\'s medium', rec?.every((r) => r.feedMedium == null), JSON.stringify(rec));
}

// ---------------------------------------------------------------------------
section('7. /downloads shows the tracks, under their own albums');
// ---------------------------------------------------------------------------
{
  await send('Page.navigate', { url: `${APP}/downloads` });
  const listed = await until(() => js(`['Song 0','Song 8'].every((s) => document.body.innerText.includes(s)) || ['Album 0','Album 8'].every((s) => document.body.innerText.includes(s))`), 15000);
  t.ok('/downloads lists the playlist\'s tracks', listed, (await js('document.body.innerText')).slice(0, 500));
  t.ok('...and never the playlist as their show', !(await js(`document.body.innerText.includes('E2E Download Playlist')`)));
  t.equal('no sideways overflow on /downloads at 390 px', await js('document.documentElement.scrollWidth - document.documentElement.clientWidth'), 0);
}

// ---------------------------------------------------------------------------
section('8. Desktop width');
// ---------------------------------------------------------------------------
{
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  // The records stay; clear them so the question shows again at this width.
  await js(`new Promise((r) => { const q = indexedDB.deleteDatabase('BmbDownloadsDB'); q.onsuccess = q.onerror = q.onblocked = () => r(true); })`);
  await js(`caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith('bmb-downloads')).map((k) => caches.delete(k))))`);
  await open();
  await press('/DOWNLOAD PLAYLIST/');
  const c = await until(async () => { const x = await control(); return x.ask ? x : null; }, 20000) ?? await control();
  t.ok('the question shows at 1280 px', /^Download 6 tracks \(100 MB\+\)\?/.test(c.ask ?? ''), JSON.stringify(c));
  t.equal('no sideways overflow at 1280 px', c.overflow, 0);
  await shoot('playlist-download-question-1280');
  await press('/^CANCEL$/');
}

// ---------------------------------------------------------------------------
section('9. Inside the iOS app (a `window.Capacitor` stub, as e2e:iosapp uses)');
// ---------------------------------------------------------------------------
{
  // The iOS app is a Capacitor shell over the live site. Nothing in the
  // download path asks for it, and this proves the control is not hidden there.
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
  const added = await send('Page.addScriptToEvaluateOnNewDocument', {
    source: `window.Capacitor = { getPlatform: () => 'ios', isNativePlatform: () => true };`,
  });
  await open();
  t.ok('the page sees the Capacitor stub', await js(`window.Capacitor?.getPlatform?.() === 'ios'`));
  await press('/DOWNLOAD PLAYLIST/');
  const ask = await until(async () => (await control()).ask, 20000);
  t.ok('the question opens in the app too', /^Download 6 tracks \(100 MB\+\)\?/.test(ask ?? ''), ask);
  await press('/^CANCEL$/');
  await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: added.result?.identifier });
}

t.equal('no uncaught exception in the page', exceptions.length, 0);
console.log(`\n${t.fails ? `${t.fails} of ${t.count} checks FAILED.` : `All ${t.count} checks passed.`}`);
await exit(t.fails ? 1 : 0);
