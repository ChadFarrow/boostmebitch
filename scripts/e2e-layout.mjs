// End-to-end for the dock of layout B (Chad, 2026-12-08): Home · Music ·
// Podcasts · Live · Up Next (no Library tab since the Saved pages, mockup B),
// the two New lists (Podcasts and Music › For you) and their badges, the
// Music, Podcasts and Library switches, and Music › Saved and Podcasts › Saved.
// See components/tab-bar.tsx, lib/tabs.ts, components/new-lists.tsx,
// components/music-nav.tsx, components/podcasts-nav.tsx,
// components/library-nav.tsx, components/saved-page.tsx and lib/land-at-top.ts.
//
// Usage:
//   npm run dev -- -p 5150                           # in another terminal
//   APP_URL=http://127.0.0.1:5150 npm run e2e:layout
//
//   npm run build && npm start -- -p 5150            # for §8, the service worker
//   APP_URL=http://127.0.0.1:5150 npm run e2e:layout -- --offline
//
//   --sections=3,8   runs only those sections (§8 still needs --offline).
//   §10 is the Saved pages, §12 the pinned switches and a press that opens
//   its page at the top, §13 the bottom bar at every width and the list
//   panel from lg:.
//
// §8 NEEDS A PRODUCTION BUILD: <ServiceWorkerRegister> registers the worker
// only when NODE_ENV is production, so on `npm run dev` there is nothing to go
// offline with. Without `--offline` the script says it did not run §8, rather
// than passing it.
//
// NO ACCOUNT, NO PUBLIC HOST. Every host but this machine resolves to nothing
// (`--host-resolver-rules`), so no relay outside this process is reachable from
// the page. The signed-in sections use throwaway keys made here, a stub
// `window.nostr` that signs and decrypts NOTHING, and one local relay that
// accepts a socket and never answers — so the favorites read is held, which is
// exactly the state §5 needs, and nothing can be published anywhere.
//
// THE NEW LISTS ARE SEEDED, NOT CHECKED. Each record's `checkedAt` is now, so
// neither section starts a pass on mount (the app checks when a New list opens
// and the last look is older than CHECK_MIN_MS). The three API routes the sections and
// the row handoff call are answered here anyway, so a pass that did start would
// find nothing new and never reach Podcast Index.
//
// Each section names the change it catches; the proofs that it bites are in the
// PR body (a bare prefix in `tabForPath`, a setter that stops notifying, and
// '/favorites' dropped from the worker's precache list; for the Saved pages, a
// list that draws only the page's first row of tiles).
import http from 'node:http';
import { WebSocketServer } from 'ws';
import { generateSecretKey, getPublicKey, nip19 } from 'nostr-tools';
import { MINI_BAR, SEEN_WHATS_NEW, checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';

const APP = process.env.APP_URL ?? 'http://127.0.0.1:3000';
const OFFLINE = process.argv.includes('--offline');
const ONLY = (process.argv.find((a) => a.startsWith('--sections='))?.slice('--sections='.length) ?? '')
  .split(',').filter(Boolean).map(Number);
const runs = (n) => ONLY.length === 0 || ONLY.includes(n);
await requireApp(`${APP}/privacy`, `Nothing is serving ${APP}. Start it with \`npm run dev\` in another terminal.`);

// ---- a relay that holds every read ------------------------------------------
const silent = new WebSocketServer({ host: '127.0.0.1', port: 0 });
silent.on('connection', () => { /* connects, says nothing, ever */ });
await new Promise((resolve, reject) => { silent.once('listening', resolve); silent.once('error', reject); });
const RELAY = `ws://127.0.0.1:${silent.address().port}`;

// ---- an origin §8 can take off the network ----------------------------------
// CDP's offline emulation is per target, and the page's does not reach the
// service worker's own fetch(): measured, the worker still read the live
// server, so a direct load passed with '/favorites' out of the precache list.
// A worker target is no handle either — an idle worker stops, and the one that
// starts again is a new target with no emulation. So §8 reaches the app
// through this proxy, and `cutNetwork(true)` drops every connection to it:
// every request from any target fails, as on a plane.
let cut = false;
const proxySockets = new Set();
const proxy = http.createServer((req, res) => {
  // Origin-form paths only: an absolute-form request line (`GET http://…`)
  // would make this an open proxy for as long as the test runs.
  // And the resolved target must be the app itself: `//other-host/x` is a
  // path to startsWith('/') and still names another host.
  const target = req.url?.startsWith('/') ? new URL(req.url, APP) : null;
  if (cut || !target || target.origin !== new URL(APP).origin) { req.socket.destroy(); return; }
  const up = http.request(target, { method: req.method, headers: req.headers }, (r) => {
    res.writeHead(r.statusCode ?? 502, r.headers);
    r.pipe(res);
  });
  up.on('error', () => res.destroy());
  req.pipe(up);
});
proxy.on('connection', (sock) => { proxySockets.add(sock); sock.on('close', () => proxySockets.delete(sock)); });
await new Promise((resolve, reject) => { proxy.once('error', reject); proxy.listen(0, '127.0.0.1', resolve); });
const OFFLINE_APP = `http://127.0.0.1:${proxy.address().port}`;
const cutNetwork = (on) => { cut = on; if (on) for (const sock of proxySockets) sock.destroy(); };

const account = () => {
  const pk = getPublicKey(generateSecretKey());
  return { pk, npub: nip19.npubEncode(pk) };
};
const ALICE = account();
const BOB = account();

// ---- the fixture ------------------------------------------------------------
const nowSec = () => Math.floor(Date.now() / 1000);
const L4 = ['A', 'B', 'C', 'D'];
const showOf = (L) => ({
  id: 7700 + L.charCodeAt(0), podcastGuid: `e2e-layout-show-${L}`, title: `Layout Show ${L}`,
  author: 'e2e', url: `https://feeds.e2e.invalid/layout-${L}.xml`, medium: 'podcast', addedAt: 1700000000000,
});
const row = (L, i) => ({
  id: 770000 + L.charCodeAt(0), guid: `e2e-layout-ep-${L}`, feedId: showOf(L).id, title: `Episode ${L}`,
  datePublished: nowSec() - 3600 * (i + 1), duration: 600,
  enclosureUrl: `https://media.e2e.invalid/layout-${L}.mp3`, enclosureType: 'audio/mpeg', enclosureLength: 4096,
});
const guid = (p, i) => `${p}-${String(i).padStart(4, '0')}-4000-8000-000000000000`;
const PUB = {
  id: 8801, podcastGuid: guid('lpub', 1), title: 'Layout Artist', author: 'Layout Artist',
  url: 'https://feeds.e2e.invalid/layout-pub.xml', medium: 'publisher', addedAt: 1700000000001,
};
const album = (k) => ({
  id: 9900 + k, podcastGuid: guid('lalb', k), url: `https://feeds.e2e.invalid/layout-album-${k}.xml`,
  title: `Layout Album ${k}`, author: 'e2e', medium: 'music',
});
const ALBUMS = [album(1), album(2)];
/** `/api/most-favorited`'s answer: totals only (a feed and how many people), never who. */
const MF_ROW = (f, count) => ({ guid: f.podcastGuid, id: f.id, title: f.title, author: f.author, medium: f.medium, count });
const MF_OK = {
  countedAt: Date.UTC(2026, 11, 8, 16, 0, 0),
  podcasts: [MF_ROW(showOf('A'), 5), MF_ROW(showOf('B'), 4)],
  music: [MF_ROW(album(2), 3), MF_ROW(album(1), 2)],
};
let mostFav = { status: 200, body: MF_OK };
let mostFavAsks = 0;
/**
 * PR 3b: a SAVED album (a music favorite Podcast Index resolved) and one new
 * track on it. Its row is in the same `bmb:newmarks` list as the podcast
 * episodes — one record, one check — and For you paints it, not Podcasts.
 */
const SAVED_ALBUM = {
  id: 9800, podcastGuid: guid('lsav', 1), title: 'Layout Saved Album', author: 'e2e',
  url: 'https://feeds.e2e.invalid/layout-saved-album.xml', medium: 'music', addedAt: 1700000000020,
};
const TRACK = {
  id: 980001, guid: 'e2e-layout-track-T', feedId: SAVED_ALBUM.id, title: 'Track T',
  datePublished: nowSec() - 1800, duration: 200,
  enclosureUrl: 'https://media.e2e.invalid/layout-track-T.mp3', enclosureType: 'audio/mpeg', enclosureLength: 4096,
};

const favs = (list) => Object.fromEntries(list.map((f) => [f.podcastGuid, f]));
const episodeRecord = (letters) => {
  const marks = Object.fromEntries(letters.map((L) => [showOf(L).podcastGuid, nowSec()]));
  return { checkedAt: Date.now(), marks, seeded: marks, rows: letters.map((L, i) => row(L, i)) };
};
const musicRecord = (albums) => ({
  checkedAt: Date.now(),
  seen: { [PUB.podcastGuid]: albums.map((a) => `guid:${a.podcastGuid}`) },
  checked: { [PUB.podcastGuid]: Date.now() },
  rows: albums.map((a) => ({ album: a, publisherGuid: PUB.podcastGuid, publisherTitle: PUB.title, date: nowSec() - 3600, foundAt: Date.now() })),
  dismissed: [],
});
/** Four shows with a new episode each, and one artist with two new albums: 6. */
const GUEST_SIX = {
  'bmb:favorites:guest': favs([...L4.map(showOf), PUB]),
  'bmb:newmarks:guest': episodeRecord(L4),
  'bmb:newmusic:guest': musicRecord(ALBUMS),
};
const withTrack = (rec) => ({
  ...rec,
  marks: { ...rec.marks, [SAVED_ALBUM.podcastGuid]: nowSec() },
  seeded: { ...rec.seeded, [SAVED_ALBUM.podcastGuid]: nowSec() },
  rows: [TRACK, ...rec.rows],
});
/** GUEST_SIX plus the saved album and its new track: Podcasts 4, Music 3 (2 albums + 1 track). */
const GUEST_TRACK = {
  'bmb:favorites:guest': favs([...L4.map(showOf), PUB, SAVED_ALBUM]),
  'bmb:newmarks:guest': withTrack(episodeRecord(L4)),
  'bmb:newmusic:guest': musicRecord(ALBUMS),
};
/**
 * A library for the Saved pages (§10): what GUEST_SIX favorites, plus the two
 * albums, a playlist (and one on this device only), a video feed, a feed and a
 * track with no medium yet, three tracks, two episodes, and an artist followed
 * on this device. Music › Saved: albums 2, tracks 3, playlists 2, artists 2.
 * Podcasts › Saved: shows 4, episodes 2, video 1. No known type: 2.
 */
const MLIST = { id: 9950, podcastGuid: guid('lml', 1), title: 'Layout Playlist', author: 'e2e', url: 'https://feeds.e2e.invalid/layout-list.xml', medium: 'musicL', addedAt: 1700000000010 };
const VID = { id: 9960, podcastGuid: guid('lvid', 1), title: 'Layout Video', author: 'e2e', url: 'https://feeds.e2e.invalid/layout-video.xml', medium: 'video', addedAt: 1700000000011 };
const UNK = { id: 0, podcastGuid: guid('lunk', 1), addedAt: 1700000000012 };
const item = (k, feed, medium) => ({
  itemGuid: `e2e-layout-item-${k}`, feedGuid: feed.podcastGuid, feedId: feed.id || undefined,
  title: `Layout Item ${k}`, podcastTitle: feed.title, medium, addedAt: 1700000000100 + k,
});
const SAVED_ITEMS = [
  item(1, ALBUMS[0], 'music'), item(2, ALBUMS[0], 'music'), item(3, ALBUMS[1], 'music'),
  item(4, showOf('A'), 'podcast'), item(5, showOf('B'), 'podcast'),
  { itemGuid: 'e2e-layout-item-6', feedGuid: guid('lorphan', 1), title: 'Layout Orphan', addedAt: 1700000000106 },
];
const FOLLOW = (k) => ({ feedGuid: guid('lart', k), feedUrl: `https://feeds.e2e.invalid/layout-artist-${k}.xml`, title: `Layout Followed ${String(k).padStart(2, '0')}`, addedAt: 1700000000200 + k });
const SAVED = {
  'bmb:favorites:guest': favs([...L4.map(showOf), PUB, ...ALBUMS.map((a, k) => ({ ...a, addedAt: 1700000000003 + k })), MLIST, VID, UNK]),
  'bmb:favepisodes:guest': Object.fromEntries(SAVED_ITEMS.map((i) => [i.itemGuid, i])),
  'bmb:devfavs:guest': { 'https://feeds.e2e.invalid/layout-devlist.xml': { feedUrl: 'https://feeds.e2e.invalid/layout-devlist.xml', title: 'Layout Device Playlist', medium: 'musicL', addedAt: 1700000000013 } },
  'bmb:artists:guest': { [guid('lart', 1)]: FOLLOW(1) },
};
/** Favorited shows Podcast Index has not resolved yet: no feed id to ask about. */
const pending = (letters) => favs(letters.map((L) => ({ ...showOf(L), id: 0 })));
/** The artist followed on this device only, with ♡ ARTIST. */
const FOLLOW_PUB = { [PUB.podcastGuid]: { feedGuid: PUB.podcastGuid, feedUrl: PUB.url, title: PUB.title, addedAt: 1700000000002 } };
const signedIn = (who) => ({
  'bmb:npub': who.npub,
  'bmb:signer': 'nip07',
  'bmb:relays': [RELAY],
  'e2e:pk': who.pk,
});

// ---- the browser ------------------------------------------------------------
const { page } = await launchChrome({
  name: 'layout',
  args: ['--disable-gpu', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'],
});
const { send, js, on } = page;
const t = checker();
const section = (s) => console.log(`\n${s}`);
const pageErrors = [];
/** The page on screen, so an error in a long run names the one it came from. */
let at = '';
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64');
const fulfillJson = (requestId, body, responseCode = 200) => send('Fetch.fulfillRequest', {
  requestId, responseCode,
  responseHeaders: [{ name: 'content-type', value: 'application/json' }],
  body: b64(body),
});

on(async (m) => {
  const url = m.method === 'Page.frameNavigated' && !m.params.frame.parentId ? m.params.frame.url : m.method === 'Page.navigatedWithinDocument' ? m.params.url : null;
  if (url) at = url.replace(APP, '');
  if (m.method === 'Runtime.exceptionThrown') {
    pageErrors.push(`${at}: ${(m.params.exceptionDetails?.exception?.description ?? 'exception').slice(0, 300)}`);
    return;
  }
  if (m.method !== 'Fetch.requestPaused') return;
  const { requestId, request } = m.params;
  const u = new URL(request.url);
  const q = u.searchParams;
  try {
    if (u.pathname === '/api/new-episodes') {
      const ids = (q.get('feeds') ?? '').split(',').map(Number).filter(Boolean);
      await fulfillJson(requestId, { episodes: [], covered: ids, truncated: false });
      return;
    }
    if (u.pathname === '/api/most-favorited') {
      // The count is the server's (relays + Podcast Index); the page only reads it.
      await fulfillJson(requestId, mostFav.body, mostFav.status);
      mostFavAsks++;
      return;
    }
    if (u.pathname === '/api/publisher') {
      await fulfillJson(requestId, { feeds: ALBUMS, listed: ALBUMS.length, couldNotAskPi: false });
      return;
    }
    if (u.pathname === '/api/by-guid') {
      // Every favorite here is made up: Podcast Index does not hold it.
      await fulfillJson(requestId, { error: 'not found' }, 404);
      return;
    }
    if (u.pathname === '/api/feed') {
      const L = L4.find((x) => String(showOf(x).id) === q.get('id'));
      const a = ALBUMS.find((x) => String(x.id) === q.get('id') || x.url === q.get('url'));
      const saved = String(SAVED_ALBUM.id) === q.get('id') || SAVED_ALBUM.url === q.get('url');
      const body = L ? { podcast: { ...showOf(L), addedAt: undefined }, episodes: [row(L, 0)] }
        : saved ? { podcast: { ...SAVED_ALBUM, addedAt: undefined, description: '' }, episodes: [TRACK] }
          : a ? { podcast: { ...a, description: '' }, episodes: [] } : null;
      await fulfillJson(requestId, body ?? { error: 'not found' }, body ? 200 : 404);
      return;
    }
    await send('Fetch.continueRequest', { requestId });
  } catch {
    // The page navigated away under a paused request. Nothing to answer.
  }
});

await send('Page.enable');
await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
// The What's new note opens over a page 1.5 s after a load, holds its scroll and takes the
// next Back, as it must (docs/ui.md). Four checks here measured a page under it.
await send('Page.addScriptToEvaluateOnNewDocument', { source: SEEN_WHATS_NEW });
// A NIP-07 extension that knows the account in `e2e:pk` and does nothing else:
// every sign, encrypt and decrypt is refused, so no event can leave the page.
await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
  const no = () => Promise.reject(new Error('e2e: refused'));
  window.nostr = {
    getPublicKey: async () => localStorage.getItem('e2e:pk') || no(),
    signEvent: no,
    nip04: { encrypt: no, decrypt: no },
    nip44: { encrypt: no, decrypt: no },
  };
})();` });
await send('Fetch.enable', { patterns: [
  { urlPattern: '*/api/new-episodes*', requestStage: 'Request' },
  { urlPattern: '*/api/publisher*', requestStage: 'Request' },
  { urlPattern: '*/api/most-favorited*', requestStage: 'Request' },
  { urlPattern: '*/api/feed*', requestStage: 'Request' },
  { urlPattern: '*/api/by-guid*', requestStage: 'Request' },
] });

const until = async (expr, ms = 15000) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await js(expr).catch(() => null);
    if (v || Date.now() > end) return v;
    await wait(200);
  }
};
/** Clear the origin's storage and write `entries` (a non-string value is JSON). */
async function seed(entries) {
  await send('Page.navigate', { url: `${APP}/privacy` });
  await until('document.readyState === "complete"');
  await js(`(() => { localStorage.clear(); sessionStorage.clear();
    const s = ${JSON.stringify(entries)};
    for (const [k, v] of Object.entries(s)) localStorage.setItem(k, typeof v === 'string' ? v : JSON.stringify(v));
    return 1; })()`);
}
/** The requests that are out, by id, each with the time it began. */
const out = new Map();
on((m) => {
  if (m.method === 'Network.requestWillBeSent') out.set(m.params.requestId, Date.now());
  if (m.method === 'Network.loadingFinished' || m.method === 'Network.loadingFailed') out.delete(m.params.requestId);
  // Next reads no body of a page it only prefetches, so Chrome never calls that request finished.
  if (m.method === 'Network.responseReceived' && m.params.response.url.includes('_rsc=')) out.delete(m.params.requestId);
});
await send('Network.enable');
/** The page is ready: React has the dock (its props are on the link), no request is out, and nothing
 *  in the document changed for 150 ms. A read that hangs, or a page that never stops changing, holds
 *  this for 3 s at most: some sections hold a read on purpose. */
async function settled() {
  await until(`Object.keys(document.querySelector('nav[aria-label="Main"] a') ?? {}).some((k) => k.startsWith('__reactProps'))`, 15000);
  const end = Date.now() + 3000;
  while (Date.now() < end) {
    const quiet = await js(`new Promise((done) => {
      let timer; const o = new MutationObserver(() => { clearTimeout(timer); timer = setTimeout(end, 150, true); });
      const end = (v) => { o.disconnect(); clearTimeout(timer); clearTimeout(cap); done(v); };
      const cap = setTimeout(end, 1000, false); timer = setTimeout(end, 150, true);
      o.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
    })`).catch(() => false);
    if (quiet && ![...out.values()].some((since) => Date.now() - since < 3000)) return;
  }
}
async function go(path) {
  await send('Page.navigate', { url: `${APP}${path}` });
  await until(`document.readyState === "complete" && !!document.querySelector('nav[aria-label="Main"] a')`, 30000);
  await settled();
}
const DOCK = `[...document.querySelectorAll('nav[aria-label="Main"] a')]`;
const dock = () => js(`${DOCK}.map((a) => [a.children[1]?.textContent ?? '', a.getAttribute('href')])`);
const current = () => js(`(() => { const a = document.querySelector('nav[aria-label="Main"] a[aria-current="page"]'); return a ? a.children[1].textContent : null; })()`);
/** A dock tab's badge, by the tab's href ('/music' or '/podcasts'). */
const badgeOf = (href) => js(`document.querySelector('nav[aria-label="Main"] a[href="${href}"] .bg-bolt')?.textContent ?? null`);
const badges = async () => [await badgeOf('/music'), await badgeOf('/podcasts')];
/** A tab's text WITHOUT its aria-hidden parts: what a screen reader names it. */
const tabName = (href) => js(`(() => {
  const a = document.querySelector('nav[aria-label="Main"] a[href="${href}"]');
  if (!a) return null;
  const c = a.cloneNode(true);
  c.querySelectorAll('[aria-hidden="true"], [aria-hidden=""]').forEach((x) => x.remove());
  return c.textContent.replace(/\\s+/g, ' ').trim(); })()`);
const libraryCurrent = () => js(`document.querySelector('nav[aria-label="Library"] a[aria-current="page"]')?.textContent?.trim() ?? null`);
const musicCurrent = () => js(`document.querySelector('nav[aria-label="Music"] a[aria-current="page"]')?.textContent?.trim() ?? null`);
const podcastsCurrent = () => js(`document.querySelector('nav[aria-label="Podcasts"] a[aria-current="page"]')?.textContent?.trim() ?? null`);
/** A switch's links, as [text without the aria-hidden mark, href]. */
const switchLinks = (label) => js(`[...document.querySelectorAll('nav[aria-label="${label}"] a')].map((a) => {
  const c = a.cloneNode(true); c.querySelectorAll('[aria-hidden="true"], [data-new-mark]').forEach((x) => x.remove());
  return [c.textContent.replace(/\\s+/g, ' ').replace(/, \\d+ new$/, '').trim(), a.getAttribute('href')]; })`);
const tapDock = (label) => js(`(() => { const a = ${DOCK}.find((x) => x.children[1]?.textContent === '${label}'); a?.click(); return !!a; })()`);
/** The one VISIBLE button whose text or label matches. */
const pressVisible = (re) => js(`(() => {
  const b = [...document.querySelectorAll('button')].find((x) => x.offsetParent !== null
    && (${re}.test((x.textContent || '').trim()) || ${re}.test(x.getAttribute('aria-label') || '')));
  if (!b) return false; b.click(); return true; })()`);
const mainText = () => js(`document.querySelector('main')?.innerText ?? ''`);
const BADGE = (href) => `document.querySelector('nav[aria-label="Main"] a[href="${href}"] .bg-bolt')`;
const episodeRows = () => js(`document.querySelectorAll('#fav-new-list li').length`);
/** Following is ONE list since 2026-12-25: an album row's opener is not a track's. */
const FOLLOWING_ROWS = `[...document.querySelectorAll('[data-following-group] li')]`;
const IS_TRACK = `(li) => /new track/.test(li.textContent)`;
const trackRows = () => js(`${FOLLOWING_ROWS}.filter(${IS_TRACK}).length`);
const diskTitles = () => js(`(JSON.parse(localStorage.getItem('bmb:newmarks:guest') || '{}').rows || []).map((r) => r.title)`);
const seenOnDisk = (who = 'guest') => js(`(() => { const v = JSON.parse(localStorage.getItem('bmb:new_seen:${who}') ?? 'null'); return v && [v.episodes.length, v.music.length]; })()`);

// ---------------------------------------------------------------------------
if (runs(1)) {
  section('1. Five tabs, in order, each to its page');
  // ---------------------------------------------------------------------------
  // Catches a tab dropped, renamed or reordered, the Library tab put back, and
  // Music or Podcasts pointing at Saved while online.
  await seed({});
  await go('/');
  t.equal('Home · Music · Podcasts · Live · Up Next, and where each goes', await dock(),
    [['Home', '/'], ['Music', '/music'], ['Podcasts', '/podcasts'], ['Live', '/live'], ['Up Next', '/listen']]);
}

// ---------------------------------------------------------------------------
if (runs(2)) {
  section('2. The lit tab follows the route; /new lands on its new page');
  // ---------------------------------------------------------------------------
  // Catches a bare prefix in `tabForPath` — /musical and /livestream are not
  // routes, but the dock still renders on the 404 page, and a prefix lights
  // Music and Live there — and a Music or Podcasts page that lights no tab.
  // /favorites and /downloads light none since the Library tab went: each is
  // reached from Saved, and lighting Music or Podcasts there would be a guess.
  const CASES = [
    ['/', 'Home'], ['/music', 'Music'], ['/music/for-you', 'Music'], ['/music/saved', 'Music'], ['/demu', 'Music'], ['/demu/about', 'Music'],
    ['/playlists', 'Music'], ['/playlists/make', 'Music'], ['/podcasts', 'Podcasts'], ['/podcasts/recommended', 'Podcasts'], ['/podcasts/saved', 'Podcasts'], ['/live', 'Live'],
    ['/listen', 'Up Next'], ['/favorites', null], ['/downloads', null],
    ['/musical', null], ['/newsletter', null], ['/livestream', null],
  ];
  for (const [path, want] of CASES) {
    await go(path);
    t.equal(`${path} lights ${want ?? 'no tab'}`, await current(), want);
  }
  await go('/queue');
  await until(`location.pathname === '/listen'`, 10000);
  await settled();
  t.equal('/queue lands on /listen with Up Next lit', [await js('location.pathname'), await current()], ['/listen', 'Up Next']);
  // The old New tab of layout E: a bookmark or an installed app's page.
  await go('/new');
  t.equal('/new lands on /podcasts with Podcasts lit', [await until(`location.pathname === '/podcasts'`, 10000), await current()], [true, 'Podcasts']);
  await go('/new?view=music');
  t.equal('/new?view=music lands on /music/for-you with Music lit',
    [await until(`location.pathname === '/music/for-you'`, 10000), await current(), await musicCurrent()], [true, 'Music', 'Following']);
}

// ---------------------------------------------------------------------------
if (runs(3)) {
  section('3. Each tab counts what its page has not shown; opening one clears only its own');
  // ---------------------------------------------------------------------------
  // Chad, 2026-12-07: "When I click the new tab can the notification clear?";
  // layout B (2026-12-08) split the one New tab into Music and Podcasts.
  // Catches a badge that stays after its page opens, a page that clears the
  // OTHER tab's badge too, rows that go with the number, a reload that brings
  // it back, a new row after the look that never shows (or counts the old rows
  // again), a setter that stops notifying, a count that ignores `dismissed`, and
  // a badge that reads another account's list.
  await seed(GUEST_SIX);
  await go('/listen');
  t.equal('4 episodes + 2 albums: Music says 2, Podcasts says 4', await badges(), ['2', '4']);
  t.equal('...and each tab is named with its number', [await tabName('/music'), await tabName('/podcasts')], ['Music, 2 new', 'Podcasts, 4 new']);
  t.equal('...nothing is marked seen before a page opens', await seenOnDisk(), null);

  await go('/podcasts');
  await until(`!!document.querySelector('#fav-new-list li')`, 20000);
  await js('window.__sameDocument = true');
  t.equal('opening Podcasts clears its badge', await until(`!${BADGE('/podcasts')}`, 5000), true);
  t.equal('...and leaves the Music badge at 2', await badgeOf('/music'), '2');
  t.equal('...the tab is named plainly', await tabName('/podcasts'), 'Podcasts');
  t.equal('...every episode row is still there', await episodeRows(), 4);
  t.equal('...only the episodes are marked seen', await seenOnDisk(), [4, 0]);
  t.ok('✕ on one episode', await pressVisible('/^Remove Episode A from new episodes$/'));
  t.equal('...3 rows, with no reload', await until(`document.querySelectorAll('#fav-new-list li').length === 3`, 5000), true);
  t.ok('CLEAR the episodes', await pressVisible('/^CLEAR$/'));
  t.equal('...no row left', await until(`document.querySelectorAll('#fav-new-list li').length === 0`, 5000), true);

  await js(`document.querySelector('nav[aria-label="Main"] a[href="/music"]')?.click(); true`);
  await until(`location.pathname === '/music'`, 10000);
  t.equal('the Music tab opens New music, and its badge stays: For you was not shown', await badgeOf('/music'), '2');
  // The number is For you's, so the switch must say where it is (final review
  // of layout B: a badge with no pointer on the page it opens never goes away).
  const FOR_YOU = `document.querySelector('nav[aria-label="Music"] a[href="/music/for-you"]')`;
  const forYouName = () => js(`(() => { const a = ${FOR_YOU}?.cloneNode(true); if (!a) return null;
    a.querySelectorAll('[aria-hidden="true"]').forEach((x) => x.remove()); return a.textContent.replace(/\\s+/g, ' ').trim(); })()`);
  t.equal('...and the switch marks Following, named with the count',
    [await js(`!!${FOR_YOU}?.querySelector('[data-new-mark]')`), await forYouName()], [true, 'Following, 2 new']);
  await js(`${FOR_YOU}?.click(); true`);
  t.equal('For you clears the Music badge', await until(`location.pathname === '/music/for-you' && !${BADGE('/music')}`, 10000), true);
  t.equal('...and its mark in the switch', [await until(`!${FOR_YOU}?.querySelector('[data-new-mark]')`, 5000), await forYouName()], [true, 'Following']);
  t.equal('...with its 2 rows still there', await until(`document.querySelectorAll('[data-following-group] li').length === 2`, 5000), true);
  t.equal('...no badge came back on the way', await badges(), [null, null]);
  t.equal('...all of it with no reload', await js('window.__sameDocument === true'), true);

  // A reload keeps it cleared; a row found after the look brings it back,
  // counting only itself, while the page still lists every row waiting.
  await seed(GUEST_SIX);
  await go('/podcasts');
  await until(`!!document.querySelector('#fav-new-list li')`, 20000);
  await go('/music/for-you');
  await until(`!!document.querySelector('[data-following-group] li')`, 20000);
  t.equal('a fresh look at both pages clears both badges', await until(`!${BADGE('/podcasts')} && !${BADGE('/music')}`, 5000), true);
  await go('/listen');
  await wait(1500);
  t.equal('a reload on another page keeps them cleared', await badges(), [null, null]);
  await go('/podcasts');
  await until(`!!document.querySelector('#fav-new-list li')`, 20000);
  await wait(800);
  t.equal('a reload on Podcasts keeps it cleared, rows and all', [await badges(), await episodeRows()], [[null, null], 4]);
  await js(`(() => {
    localStorage.setItem('bmb:favorites:guest', ${JSON.stringify(JSON.stringify(favs([...L4, 'E'].map(showOf).concat(PUB))))});
    localStorage.setItem('bmb:newmarks:guest', ${JSON.stringify(JSON.stringify(episodeRecord(['E', ...L4])))});
    return 1; })()`);
  await go('/listen');
  t.equal('one new episode after the look: Podcasts says 1, not 5; Music stays clear',
    await until(`${BADGE('/podcasts')}?.textContent === '1'`, 5000) && await badges(), [null, '1']);
  t.equal('...and the tab is named with it', await tabName('/podcasts'), 'Podcasts, 1 new');
  await go('/podcasts');
  await until(`!!document.querySelector('#fav-new-list li')`, 20000);
  t.equal('...Podcasts lists all 5, and the badge goes again', [await until(`!${BADGE('/podcasts')}`, 5000), await episodeRows()], [true, 5]);
  t.equal('...and the new row joins the marks', await seenOnDisk(), [5, 2]);

  // The menu switch OFF still counts a look: turning it on must not put a
  // number back over rows already looked at.
  await seed({ ...GUEST_SIX, 'bmb:new_badge_off': '1' });
  await go('/listen');
  t.equal('the switch off: no number on either tab', await badges(), [null, null]);
  await go('/podcasts');
  await until(`!!document.querySelector('#fav-new-list li')`, 20000);
  await go('/music/for-you');
  await until(`!!document.querySelector('[data-following-group] li')`, 20000);
  t.equal('...both pages opened with the switch off mark their rows seen', await until(`(() => { const v = JSON.parse(localStorage.getItem('bmb:new_seen:guest') ?? 'null'); return !!v && v.episodes.length === 4 && v.music.length === 2; })()`, 5000), true);
  await js(`localStorage.removeItem('bmb:new_badge_off'), 1`);
  await go('/listen');
  await wait(1500);
  t.equal('...the switch on again: still no number', await badges(), [null, null]);

  // A badge counts what its page can SHOW, never the rows on disk: a section
  // hides rows it cannot clear, and a badge over them could never go away.
  await seed({ 'bmb:favorites:guest': pending(L4), 'bmb:newmarks:guest': episodeRecord(L4), 'bmb:newmusic:guest': musicRecord(ALBUMS) });
  await go('/listen');
  await wait(2000);
  t.equal('rows on disk, but no resolved show and no artist followed: no badge', await badges(), [null, null]);

  await seed({ 'bmb:favorites:guest': favs([showOf('A')]), 'bmb:artists:guest': FOLLOW_PUB, 'bmb:newmusic:guest': musicRecord(ALBUMS) });
  await go('/listen');
  t.equal('an artist followed on this device, 2 albums: Music says 2',
    await until(`${BADGE('/music')}?.textContent === '2'`, 10000), true);
  await go('/music/for-you');
  t.equal('...For you lists them and clears the badge', await until(`${BADGE('/music')} === null && document.querySelectorAll('[data-following-group] li').length === 2`, 10000), true);
  await js(`localStorage.setItem('bmb:artists:guest', '{}'), 1`);
  await go('/music/for-you');
  t.ok('...with no artist left, the page says how to follow one', await until(`/You follow no artists yet/.test(document.querySelector('main')?.innerText ?? '')`, 5000));

  // PR 3b (Chad, Telegram 368): a new track of a saved album is For you's, not
  // Podcasts'. One record and one check, split at paint time — so each page
  // counts, clears and CLEARs only its own rows, and neither number comes back
  // when the other page opens. Catches a split that leaves the track on
  // Podcasts, a Podcasts look that drops For you's track mark (a stored list
  // too narrow for nextNewSeen), and a CLEAR that empties the other page's rows.
  await seed(GUEST_TRACK);
  await go('/listen');
  t.equal('a saved album with a new track: Music says 3 (2 albums + 1 track), Podcasts 4',
    await until(`${BADGE('/music')}?.textContent === '3'`, 10000) && await badges(), ['3', '4']);
  await go('/podcasts');
  await until(`!!document.querySelector('#fav-new-list li')`, 20000);
  t.equal('Podcasts lists its 4 episodes and not the track', [await episodeRows(), /Track T/.test(await mainText())], [4, false]);
  t.equal('...clears its own badge; Music stays 3', await until(`!${BADGE('/podcasts')}`, 5000) && await badgeOf('/music'), '3');
  await go('/music/for-you');
  await until(`${FOLLOWING_ROWS}.length === 3`, 20000);
  t.equal('For you lists the new track and the 2 new albums in one list',
    [await trackRows(), await js(`${FOLLOWING_ROWS}.length`)], [1, 3]);
  t.equal('...and clears the Music badge', await until(`!${BADGE('/music')}`, 5000), true);
  t.equal('...the track mark sits in the episodes half (4 + 1), the albums in the music half', await seenOnDisk(), [5, 2]);
  await go('/podcasts');
  await until(`!!document.querySelector('#fav-new-list li')`, 20000);
  await wait(800);
  t.equal('Podcasts again: the Music number does not come back', await badges(), [null, null]);
  t.equal('...and the track mark is kept', await js(`JSON.parse(localStorage.getItem('bmb:new_seen:guest')).episodes.includes(${JSON.stringify(TRACK.guid)})`), true);
  t.ok('CLEAR the episodes on Podcasts', await pressVisible('/^CLEAR$/'));
  t.equal('...the track stays on disk for For you',
    await until(`document.querySelectorAll('#fav-new-list li').length === 0`, 5000) && await diskTitles(), ['Track T']);

  await seed(GUEST_TRACK);
  await go('/music/for-you');
  await until(`${FOLLOWING_ROWS}.some(${IS_TRACK})`, 20000);
  t.equal('For you first: Music clears, Podcasts stays 4', await until(`!${BADGE('/music')}`, 5000) && await badges(), [null, '4']);
  await go('/podcasts');
  await until(`!!document.querySelector('#fav-new-list li')`, 20000);
  t.equal('...then Podcasts: both clear', await until(`!${BADGE('/podcasts')}`, 5000) && await badges(), [null, null]);
  await go('/listen');
  await wait(1500);
  t.equal('...and both stay clear on another page', await badges(), [null, null]);
  await go('/music/for-you');
  await until(`${FOLLOWING_ROWS}.some(${IS_TRACK})`, 20000);
  t.equal('For you has no CLEAR', await js(`[...document.querySelectorAll('main button')].some((b) => /^clear/i.test(b.textContent.trim()))`), false);

  await seed({ ...GUEST_TRACK, 'bmb:new_seen:guest': { episodes: [TRACK.guid], music: [] } });
  await go('/listen');
  t.equal('a device that already showed the track: Music counts the 2 albums only',
    await until(`${BADGE('/music')}?.textContent === '2'`, 10000) && await badges(), ['2', '4']);

  await seed({ 'bmb:favorites:guest': favs([SAVED_ALBUM]), 'bmb:newmarks:guest': withTrack({ checkedAt: Date.now(), marks: {}, seeded: {}, rows: [] }) });
  await go('/listen');
  t.equal('only an album saved, with a new track: Music 1, no Podcasts number',
    await until(`${BADGE('/music')}?.textContent === '1'`, 10000) && await badges(), ['1', null]);
  await go('/podcasts');
  t.ok('...Podcasts says how to get a show, with no list and no "No new episodes to show yet"',
    await until(`/Favorite a show, and its new episodes show up here/.test(document.querySelector('main')?.innerText ?? '') && !document.querySelector('#fav-new-list')`, 10000));

  // Two accounts on one device, each with its own list. Nothing is fetched for
  // them: the relay holds every read, and the badges read the device.
  await seed({
    ...signedIn(BOB),
    [`bmb:favorites:${BOB.npub}`]: favs(['A', 'B', 'C'].map(showOf)),
    [`bmb:newmarks:${BOB.npub}`]: episodeRecord(['A', 'B', 'C']),
    [`bmb:favorites:${ALICE.npub}`]: favs([PUB]),
    [`bmb:newmusic:${ALICE.npub}`]: musicRecord([album(1)]),
    'bmb:newmarks:guest': episodeRecord(L4),
  });
  await go('/listen');
  t.equal('signed in as one account: its own 3 episodes, no music', await until(`${BADGE('/podcasts')}?.textContent === '3'`, 15000) && await badges(), [null, '3']);
  await js(`(() => { localStorage.setItem('bmb:npub', ${JSON.stringify(ALICE.npub)}); localStorage.setItem('e2e:pk', ${JSON.stringify(ALICE.pk)}); return 1; })()`);
  await go('/listen');
  t.equal('signed in as the other: its own 1 album, no episodes', await until(`${BADGE('/music')}?.textContent === '1'`, 15000) && await badges(), ['1', null]);
  // A look is per account, as the lists are.
  await go('/music/for-you');
  t.equal('...For you opened as that account clears its badge', await until(`${BADGE('/music')} === null && document.querySelectorAll('[data-following-group] li').length === 1`, 15000), true);
  await js(`(() => { localStorage.setItem('bmb:npub', ${JSON.stringify(BOB.npub)}); localStorage.setItem('e2e:pk', ${JSON.stringify(BOB.pk)}); return 1; })()`);
  await go('/listen');
  t.equal('...the first account still shows its own 3', await until(`${BADGE('/podcasts')}?.textContent === '3'`, 15000) && await badgeOf('/podcasts'), '3');
}

// ---------------------------------------------------------------------------
if (runs(4)) {
  section('4. What is opened from a New list comes back to that list');
  // ---------------------------------------------------------------------------
  // Catches the handoff losing its origin: the show page would say "back to
  // favorites" and return to the wrong page. An EPISODE opens its own page
  // first, whose back link goes to the show; the show page is where the origin
  // is named. An ALBUM opens the show page.
  const backTo = (re) => `[...document.querySelectorAll('button,a')].find((x) => ${re}.test(x.textContent.trim()))`;
  await seed(GUEST_SIX);
  await go('/podcasts');
  await until(`!!document.querySelector('#fav-new-list li')`, 20000);
  // A tap carries user activation, and this click must too: Chrome keeps 50
  // history entries, and when full it drops the oldest SKIPPABLE one first —
  // an entry that added another with no activation. By this section the run
  // is at 50, so a bare `.click()` lost /podcasts from history and "← back to
  // podcasts" stepped back to /privacy (measured 2026-12-08, sections 1–4).
  const opened = (await send('Runtime.evaluate', { userGesture: true, returnByValue: true, expression: `(() => {
    const li = [...document.querySelectorAll('#fav-new-list li')].find((x) => /Episode B/.test(x.textContent));
    const b = li && [...li.querySelectorAll('button')].find((x) => /Episode B/.test(x.textContent));
    b?.click(); return !!b; })()` })).result?.result?.value;
  t.ok('open Episode B', opened);
  t.ok('...its page opens', await until(`location.pathname === '/podcasts/view' && !!${backTo('/^← back to episodes$/i')}`, 15000));
  await js(`${backTo('/^← back to episodes$/i')}?.click()`);
  const back = await until(`${backTo('/^← back to podcasts$/')}?.textContent.trim()`, 15000);
  t.equal('...its show offers the way back to Podcasts', back, '← back to podcasts');
  await js(`${backTo('/^← back to podcasts$/')}?.click()`);
  t.equal('...and it lands on /podcasts', await until(`location.pathname === '/podcasts' && /^following\\.$/.test(document.querySelector('h1')?.textContent ?? '')`, 10000), true);

  await go('/music/for-you');
  await until(`!!document.querySelector('[data-following-group] li')`, 15000);
  const album = await js(`(() => {
    const b = [...document.querySelectorAll('[data-following-group] li button:not([data-cover-play])')].find((x) => /Layout Album 2/.test(x.textContent));
    b?.click(); return !!b; })()`);
  t.ok('open Layout Album 2 from For you', album);
  t.equal('...its page offers the way back to Following', await until(`${backTo('/^← back to following$/')}?.textContent.trim()`, 15000), '← back to following');
  await js(`${backTo('/^← back to following$/')}?.click()`);
  t.equal('...back on /music/for-you, with Following current in the Music switch',
    await until(`location.pathname === '/music/for-you' && document.querySelector('nav[aria-label="Music"] a[aria-current="page"]')?.textContent.trim() === 'Following'`, 10000), true);

  // PR 3b: a TRACK opens from the list on For you and comes back there.
  await seed(GUEST_TRACK);
  await go('/music/for-you');
  await until(`${FOLLOWING_ROWS}.some(${IS_TRACK})`, 15000);
  const track = await js(`(() => {
    const b = [...document.querySelectorAll('[data-following-group] li button:not([data-cover-play])')].find((x) => /Track T/.test(x.textContent));
    b?.click(); return !!b; })()`);
  t.ok('open Track T from the list on For you', track);
  t.ok('...its page opens', await until(`location.pathname === '/music/view' && !!${backTo('/^← back to episodes$/i')}`, 15000));
  await js(`${backTo('/^← back to episodes$/i')}?.click()`);
  t.equal('...its album offers the way back to Following', await until(`${backTo('/^← back to following$/')}?.textContent.trim()`, 15000), '← back to following');
  await js(`${backTo('/^← back to following$/')}?.click()`);
  t.equal('...and it lands on /music/for-you', await until(`location.pathname === '/music/for-you'`, 10000), true);
}

// ---------------------------------------------------------------------------
if (runs(5)) {
  section('5. A New list with nothing to check, and while the read is held');
  // ---------------------------------------------------------------------------
  // Catches an empty card shown before the relay answered, a held read that
  // blanks a device's own lists, and an empty page with no way on.
  await seed({});
  // Each page names its own way to fill it: following an artist puts nothing on
  // /podcasts (final review of layout B).
  await go('/music/for-you');
  t.ok('/music/for-you, signed out, nothing followed: how to follow an artist', await until(`/You follow no artists yet\\.[\\s\\S]*Open an album and press/.test(document.querySelector('main')?.innerText ?? '')`, 10000), (await mainText()).slice(0, 300));
  for (const [path, how] of [['/podcasts', /Favorite a show, and its new episodes show up here\./]]) {
    await go(path);
    t.ok(`${path}, signed out, no favorites: it says so`, await until(`/Nothing to check yet\\./.test(document.body.innerText)`, 10000));
    t.ok('...with this page\'s own way to fill it', how.test(await mainText()), (await mainText()).slice(0, 300));
    t.equal('...and offers a way home', await js(`(() => { const a = [...document.querySelectorAll('main a')].find((x) => /FIND SOMETHING TO PLAY/.test(x.textContent)); return a ? a.getAttribute('href') : null; })()`), '/');
  }

  await seed(signedIn(ALICE));
  await go('/podcasts');
  await wait(3000);
  t.ok('signed in, nothing on the device, the read held: it waits', /loading your favorites…/.test(await js('document.body.innerText')));
  t.equal('...and does not claim there is nothing', /Nothing to check yet/.test(await js('document.body.innerText')), false);

  await seed({ ...signedIn(ALICE), [`bmb:favorites:${ALICE.npub}`]: favs(L4.map(showOf)), [`bmb:newmarks:${ALICE.npub}`]: episodeRecord(L4) });
  await go('/podcasts');
  // At the same 3 s as above, where the empty case proved the read still held:
  // the relay read gives up later and goes 'degraded', and a list that shows
  // only then is the regression this pins.
  await wait(3000);
  t.equal('signed in, favorites on the device, the read held: the list shows anyway', await episodeRows(), 4);
  t.equal('...with no loading line', /loading your favorites…/.test(await js('document.body.innerText')), false);

  // Favorites that Podcast Index has not resolved are still favorites: no
  // empty card and no "favorite a show" over a library that has 4.
  await seed({ 'bmb:favorites:guest': pending(L4) });
  await go('/podcasts');
  await wait(2000);
  const unresolved = await mainText();
  t.equal('signed out, 4 favorites not resolved: no "Nothing to check yet"', /Nothing to check yet/.test(unresolved), false);
  t.equal('...and no "Favorite a show"', /Favorite a show/.test(unresolved), false);
  t.ok('...Podcasts says there is nothing to show yet', /No new episodes to show yet\./.test(unresolved));

  // A page with nothing of its own while the read is held waits.
  await seed({ ...signedIn(ALICE), [`bmb:artists:${ALICE.npub}`]: FOLLOW_PUB });
  await go('/podcasts');
  await wait(3000);
  const held = await mainText();
  t.ok('signed in, one artist followed, the read held: Podcasts waits', /loading your favorites…/.test(held));
  t.equal('...and does not say "Favorite a show"', /Favorite a show/.test(held), false);

  // A playlist maker is not an artist: For you must not go blank.
  await seed({ 'bmb:favorites:guest': favs([PUB]), 'bmb:newmusic:guest': { ...musicRecord([]), makers: [PUB.podcastGuid] } });
  await go('/music/for-you');
  await wait(1000);
  t.ok('signed out, the only publisher is a playlist maker: For you says how to follow an artist', /You follow no artists yet/.test(await mainText()));
}

// ---------------------------------------------------------------------------
if (runs(6)) {
  section('6. The Music, Podcasts and Library switches, and what left Home');
  // ---------------------------------------------------------------------------
  // Catches a Music, Podcasts or Library page without its switch, the wrong
  // page marked current, the new lists left behind on /favorites, and Home
  // keeping the links that moved to the Music tab.
  await seed(GUEST_SIX);
  const MUSIC = [['New', '/music'], ['DeMu', '/demu'], ['Playlists', '/playlists'], ['Top', '/music/most-favorited'], ['Following', '/music/for-you'], ['Library', '/music/saved']];
  for (const [path, want] of [['/music', 'New'], ['/demu', 'DeMu'], ['/playlists', 'Playlists'], ['/music/most-favorited', 'Top'], ['/music/saved', 'Library'], ['/music/for-you', 'Following']]) {
    await go(path);
    t.equal(`${path}: the Music switch, with ${want} current`, [await switchLinks('Music'), await musicCurrent()], [MUSIC, want]);
  }
  for (const [path, want] of [['/podcasts/most-favorited', 'Top'], ['/podcasts/recommended', 'Recommended'], ['/podcasts/saved', 'Library'], ['/podcasts', 'Following']]) {
    await go(path);
    t.equal(`${path}: the Podcasts switch, with ${want} current`, [await switchLinks('Podcasts'), await podcastsCurrent()],
      [[['Recommended', '/podcasts/recommended'], ['Top', '/podcasts/most-favorited'], ['Following', '/podcasts'], ['Library', '/podcasts/saved']], want]);
  }
  for (const [path, want] of [['/favorites', 'Favorites'], ['/downloads', 'Downloaded']]) {
    await go(path);
    t.equal(`${path}: the Library switch, with ${want} current`, [
      await js(`[...document.querySelectorAll('nav[aria-label="Library"] a')].map((a) => [a.textContent.trim(), a.getAttribute('href')])`),
      await libraryCurrent(),
    ], [[['Favorites', '/favorites'], ['Downloaded', '/downloads']], want]);
  }
  await go('/favorites');
  await wait(1500);
  // On these pages `main li` is the rows, and e2e:favorites counts them so.
  t.equal('the switches add nothing to the page\'s `main li` rows', await js(`document.querySelectorAll('nav[aria-label="Library"] li, nav[aria-label="Music"] li, nav[aria-label="Podcasts"] li').length`), 0);
  t.equal('/favorites holds no new-episodes or new-music list', await js(`!!document.querySelector('#fav-new-list, [data-following]')`), false);
  await go('/');
  await wait(2000);
  t.equal('Home has no ♫ Music playlists section and no BROWSE DEMU: both are in the Music tab',
    await js(`[...document.querySelectorAll('main h2, main h3, main button, main a')].some((x) => /♫\\s*Music playlists|BROWSE DEMU|BROWSE PLAYLISTS/.test(x.textContent))`), false);
}

// ---------------------------------------------------------------------------
if (runs(7)) {
  section('7. 390px: nothing overflows, and every target is at least 24 by 24');
  // ---------------------------------------------------------------------------
  // WCAG 2.5.8. A tab or switch link under 24px is a miss a thumb pays for.
  const SWITCH = 'nav[aria-label="Main"] a, nav[aria-label="Library"] a, nav[aria-label="Music"] a, nav[aria-label="Podcasts"] a, [data-saved-page] a, [data-saved-page] button';
  await seed({ ...GUEST_SIX, ...SAVED });
  // The Saved pages' whole lists too: every tile and the "← saved" link.
  const LISTS = ['/music/saved?list=music&split=feeds', '/music/saved?list=music&split=items', '/music/saved?list=musicl&split=feeds',
    '/podcasts/saved?list=podcast&split=feeds', '/podcasts/saved?list=podcast&split=items', '/podcasts/saved?list=downloaded'];
  for (const path of ['/', '/music', '/music/for-you', '/music/most-favorited', '/music/saved', '/podcasts', '/podcasts/most-favorited', '/podcasts/recommended', '/podcasts/saved', '/demu', '/listen', '/favorites', '/downloads', '/playlists', ...LISTS]) {
    await go(path);
    await wait(800); // one element of /podcasts comes after the page is quiet (measured 2026-12-27)
    const m = await js(`(() => {
      const de = document.documentElement;
      const small = [...document.querySelectorAll('${SWITCH}')]
        .map((e) => { const r = e.getBoundingClientRect(); return [e.textContent.trim().slice(0, 20), Math.round(r.width), Math.round(r.height)]; })
        .filter(([, w, h]) => w < 24 || h < 24);
      return { over: de.scrollWidth > de.clientWidth, small };
    })()`);
    t.equal(`${path}: no sideways scroll, no small target`, m, { over: false, small: [] });
  }

  // 320px, the narrowest phone still in use: the five dock labels and the
  // switch labels must all be whole on screen. A switch scrolls sideways when
  // it must, but a cut "PLAYLIS" at rest is a label nobody reads. Each dock
  // cell must also keep the 44px floor. 360px and 390px too: the switch steps
  // its padding at 360px and 430px, and the six Music links fill each step
  // (a strip of six is drawn one size denser, `<SectionNav>`). 430px and 440px
  // too (the Pro Max phones): the full padding at 430 left six links 30px short.
  for (const [W, H] of [[320, 640], [360, 780], [390, 844], [430, 932], [440, 956]]) {
  await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 3, mobile: true });
  for (const path of ['/music', '/music/for-you', '/music/most-favorited', '/music/saved', '/podcasts', '/podcasts/most-favorited', '/podcasts/recommended', '/podcasts/saved', '/favorites', '/downloads', '/playlists']) {
    await go(path);
    const m = await js(`(() => {
      const de = document.documentElement;
      // The dock label is a link's second child; the last is the sr-only count.
      const tabs = [...document.querySelectorAll('nav[aria-label="Main"] a')];
      const labels = tabs.map((a) => a.children[1]).filter(Boolean);
      // A switch link is measured against its STRIP's box, which clips it: the
      // page edge said nothing about a fifth Music link cut at the strip's edge
      // (round 1 of #852 shot "SAVEI" at 390px with this check green).
      const SW = 'nav[aria-label="Library"] a, nav[aria-label="Music"] a, nav[aria-label="Podcasts"] a';
      const cut = [...labels, ...document.querySelectorAll(SW)]
        .filter((e) => {
          const r = e.getBoundingClientRect();
          const box = e.closest('nav')?.getBoundingClientRect() ?? { left: 0, right: de.clientWidth };
          return r.left < Math.max(0, box.left) - 0.5 || r.right > Math.min(de.clientWidth, box.right) + 0.5 || e.scrollWidth > e.clientWidth + 1;
        })
        .map((e) => e.textContent.trim());
      const narrow = tabs.filter((a) => a.getBoundingClientRect().width < 44).map((a) => a.textContent.trim());
      // A visible divider between each pair of switch links. Without one the
      // gap between two links is about one word space, so "FOR YOU NEW TOP
      // DEMU" read as one line of words (Chad, 2026-12-08, iPhone at 390px).
      const unsplit = [];
      for (const nav of document.querySelectorAll('nav[aria-label="Library"], nav[aria-label="Music"], nav[aria-label="Podcasts"]')) {
        const links = [...nav.querySelectorAll('a')];
        for (let i = 1; i < links.length; i++) {
          const a = links[i - 1].getBoundingClientRect();
          const b = links[i].getBoundingClientRect();
          const ok = [...nav.querySelectorAll('[data-switch-sep]')].some((s) => {
            const r = s.getBoundingClientRect();
            return r.width >= 1 && r.height >= 8 && r.left >= a.right - 0.5 && r.right <= b.left + 0.5 && getComputedStyle(s).visibility === 'visible';
          });
          if (!ok) unsplit.push(links[i - 1].textContent.trim() + '|' + links[i].textContent.trim());
        }
      }
      return { over: de.scrollWidth > de.clientWidth, cut, narrow, unsplit };
    })()`);
    t.equal(`${W}px ${path}: no sideways scroll, every label whole, every tab 44px wide, a divider between switch links`, m, { over: false, cut: [], narrow: [], unsplit: [] });
  }
  }
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
}

// ---------------------------------------------------------------------------
if (runs(8)) {
  section('8. Offline: Music and Podcasts open Saved, and each page has its own document');
  // ---------------------------------------------------------------------------
  // Catches a document dropped from the worker's precache list (a direct load
  // offline would land on the home shell, with no switch), a Music or Podcasts
  // tab that keeps pointing at its first page with the network gone, and
  // DOWNLOADED not first on Saved offline.
  if (!OFFLINE) {
    console.log('  NOT RUN: needs a production build. Run `npm run build && npm start`, then pass --offline.');
  } else {
    // A fresh origin, the proxy's: only `/` is ever loaded online there, so
    // every other document the worker can give back offline is one it
    // PRECACHED.
    await send('Page.navigate', { url: `${OFFLINE_APP}/` });
    await until(`document.readyState === "complete" && !!document.querySelector('nav[aria-label="Main"] a')`, 30000);
    const PRECACHED = ['/downloads', '/favorites', '/music', '/podcasts', '/music/saved', '/podcasts/saved', '/music/view', '/podcasts/view', '/music/for-you', '/music/artists', '/music/artist', '/settings'];
    const kept = await until(`(async () => {
      await navigator.serviceWorker.ready;
      for (const n of await caches.keys()) {
        if (!n.startsWith('bmb-sw-pages-')) continue;
        const c = await caches.open(n);
        const has = await Promise.all(${JSON.stringify(PRECACHED)}.map((p) => c.match(p).then(Boolean)));
        if (has.every(Boolean)) return true;
      }
      return false; })()`, 30000);
    t.ok(`the worker installed and kept ${PRECACHED.join(', ')}`, kept);

    // Headless Chrome prefetches every dock <Link> on the first load, and the
    // worker keeps those RSC payloads (`?_rsc=`). Offline, the router can
    // rebuild a page from one over the home shell, which a phone does not
    // always have (docs/downloads.md, the /downloads report). Drop every page
    // entry with a query, so the page offline is the DOCUMENT.
    await js(`(async () => {
      for (const n of await caches.keys()) {
        if (!n.startsWith('bmb-sw-pages-')) continue;
        const c = await caches.open(n);
        for (const req of await c.keys()) if (new URL(req.url).search) await c.delete(req);
      }
      return 1; })()`);

    // The page's emulation sets `navigator.onLine`, which the dock reads; the
    // cut proxy is what makes the worker's own requests fail.
    await send('Network.enable');
    await send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
    cutNetwork(true);
    t.equal('the network is gone for the worker too: a request it never cached fails',
      await js(`fetch('/privacy?offline-probe=' + Date.now()).then((r) => r.status, () => 'failed')`), 'failed');
    t.equal('offline, Music points at /music/saved and Podcasts at /podcasts/saved',
      await until(`(() => { const h = (l) => ${DOCK}.find((a) => a.children[1]?.textContent === l)?.getAttribute('href');
        return h('Music') === '/music/saved' && h('Podcasts') === '/podcasts/saved'; })()`, 5000), true);
    await tapDock('Podcasts');
    t.equal('...a tap on Podcasts opens Saved, with DOWNLOADED the first section',
      await until(`location.pathname === '/podcasts/saved'
        && document.querySelector('nav[aria-label="Podcasts"] a[aria-current="page"]')?.textContent?.trim() === 'Library'
        && document.querySelector('[data-saved-section]')?.getAttribute('data-saved-section') === 'podcasts-downloaded'`, 15000), true);

    // DOWNLOADED's ALL opens its whole list on the same page: offline, the
    // router's fetch fails and the worker serves '/podcasts/saved' by its path.
    await js(`document.querySelector('[data-saved-section="podcasts-downloaded"] a[data-saved-all]')?.click(); true`);
    t.equal('...and its ALL opens the DOWNLOADED list there, not the home shell',
      await until(`location.pathname === '/podcasts/saved' && location.search === '?list=downloaded'
        && !!document.querySelector('[data-saved-list="downloaded"]')
        && document.querySelector('nav[aria-label="Podcasts"] a[aria-current="page"]')?.textContent?.trim() === 'Library'`, 15000), true);

    for (const [path, nav, want] of [['/music/saved', 'Music', 'Library'], ['/podcasts/saved', 'Podcasts', 'Library'], ['/favorites', 'Library', 'Favorites']]) {
      await send('Page.navigate', { url: `${OFFLINE_APP}${path}` });
      t.equal(`a direct load of ${path} offline opens its own page, with the ${nav} switch`,
        await until(`location.pathname === '${path}' && document.querySelector('nav[aria-label="${nav}"] a[aria-current="page"]')?.textContent?.trim() === '${want}'`, 15000), true);
    }
    // Music › Following and the two artist pages (2026-12-25) draw what the
    // device holds: the follow, the album found before, the artist's name.
    const put = (o) => js(`(() => { const s = ${JSON.stringify(o)}; for (const k in s) localStorage.setItem(k, typeof s[k] === 'string' ? s[k] : JSON.stringify(s[k])); return 1; })()`);
    await put({ 'bmb:artists:guest': FOLLOW_PUB, 'bmb:newmusic:guest': musicRecord([album(1)]) });
    const mainHas = (re) => `${re}.test(document.querySelector('main')?.innerText ?? '')`;
    await send('Page.navigate', { url: `${OFFLINE_APP}/music/for-you` });
    t.equal('Following offline: the artist, the album, and that there is no connection',
      await until(`location.pathname === '/music/for-you' && !!document.querySelector('[data-artist-strip="1"]')
        && document.querySelectorAll('[data-following-group] li').length === 1 && ${mainHas('/No connection\\./')}`, 15000), true);
    const born = await js('performance.timeOrigin');
    await js(`document.querySelector('[data-artist-strip] li a')?.click(); true`);
    // The router has no copy of that page here, so it loads the document at the
    // bare path. (`/api/publisher` is still answered: the harness does that.)
    t.equal('...a press on the artist opens THEIR page, by a page load',
      await until(`location.pathname === '/music/artist' && location.search.startsWith('?feed=')
        && document.querySelector('h1')?.textContent === ${JSON.stringify(PUB.title)}`, 15000) && await js('performance.timeOrigin') !== born, true);
    await js(`[...document.querySelectorAll('a')].find((e) => /back to following/.test(e.textContent))?.click(); true`);
    t.equal('...and back returns to Following', await until(`location.pathname === '/music/for-you' && !!document.querySelector('[data-artist-strip="1"]')`, 15000), true);
    await send('Page.navigate', { url: `${OFFLINE_APP}/music/artists` });
    t.equal('a direct load of the artists page offline lists the artist',
      await until(`location.pathname === '/music/artists' && document.querySelectorAll('[data-artist-row]').length === 1`, 15000), true);
    await send('Page.navigate', { url: `${OFFLINE_APP}/music/artist?feed=${encodeURIComponent(PUB.url)}` });
    t.equal('a direct load of an artist offline names them, with FOLLOWING',
      await until(`document.querySelector('h1')?.textContent === ${JSON.stringify(PUB.title)} && !!document.querySelector('[data-artist-follow-button]')`, 15000), true);
    // A Saved page's ALL link carries a query, so it never matches the
    // precached '/music/saved' exactly; the worker must serve that document,
    // not the home shell. The same for '/favorites?tab=' (code review of #852).
    await send('Page.navigate', { url: `${OFFLINE_APP}/music/saved?list=music&split=feeds` });
    t.equal('a direct load of an ALL list offline (/music/saved?list=…) opens that list, not the home shell',
      // The list page itself ("← library" in a list), whatever it holds: this
      // section seeds no albums, so the list may say "Nothing saved here now."
      await until(`location.pathname === '/music/saved' && location.search === '?list=music&split=feeds'
        && !!document.querySelector('[data-saved-list] a[data-saved-back]')
        && document.querySelector('nav[aria-label="Music"] a[aria-current="page"]')?.textContent?.trim() === 'Library'`, 15000), true);
    // A show opened from a Music or a Podcasts page is on its tab's detail
    // route (detailPathFor). Offline, its own document must answer, never the
    // home shell: the shell draws the home hero ("search. listen. boost.")
    // over the show. The show itself does not resolve with no network, so the
    // page then goes to the tab's first page; either way, no home hero.
    await send('Page.navigate', { url: `${OFFLINE_APP}/podcasts/view?podcast=layout-offline-0000-4000-8000-000000000000` });
    await wait(1500);
    const HOME_HERO = `[...document.querySelectorAll('h1')].some((h) => /search\\.\\s*listen\\./.test(h.textContent))`;
    t.ok('a direct load of a detail link offline (/podcasts/view?podcast=…) gets its own document, not the home shell',
      await until(`!${HOME_HERO}
        && document.querySelector('nav[aria-label="Main"] a[aria-current="page"]')?.children[1]?.textContent === 'Podcasts'
        && (document.querySelector('h1.sr-only')?.textContent === 'Podcasts' || location.pathname === '/podcasts')`, 15000),
      await js(`JSON.stringify({ path: location.pathname + location.search, h1: [...document.querySelectorAll('h1')].map((h) => h.className.slice(0, 30) + '|' + h.textContent.slice(0, 30)), lit: document.querySelector('nav[aria-label="Main"] a[aria-current="page"]')?.children[1]?.textContent ?? null })`));
    // An OLD link offline (`/?podcast=…`, from a share or a boost note): the
    // worker answers `/` with the home shell, the landing moves it under its
    // tab (`landingTabFor`), and with no network the router's fetch of the
    // detail route fails, so the browser loads `/podcasts/view` itself, which
    // the worker precached. The home hero must not stay on screen.
    await send('Page.navigate', { url: `${OFFLINE_APP}/?podcast=layout-offline-0000-4000-8000-000000000000` });
    await wait(1500);
    t.ok('an old link offline (/?podcast=…) moves under Podcasts, not the home shell',
      await until(`!${HOME_HERO}
        && location.pathname.startsWith('/podcasts')
        && document.querySelector('nav[aria-label="Main"] a[aria-current="page"]')?.children[1]?.textContent === 'Podcasts'`, 20000),
      await js(`JSON.stringify({ path: location.pathname + location.search, lit: document.querySelector('nav[aria-label="Main"] a[aria-current="page"]')?.children[1]?.textContent ?? null })`));
    // The settings (2026-12-27): one saved page for the list and for every group.
    await send('Page.navigate', { url: `${OFFLINE_APP}/settings/wallet` });
    t.equal('a direct load of a settings group offline opens that group, not the home shell',
      await until(`location.pathname === '/settings/wallet' && !!document.querySelector('[data-settings-group="wallet"] [data-menu-row="wallet"]')`, 15000), true);
    await js(`[...document.querySelectorAll('main a')].find((a) => /back to settings/.test(a.textContent))?.click(); true`);
    t.equal('...its back button opens the list',
      await until(`location.pathname === '/settings' && document.querySelector('main')?.dataset.settings === 'list' && !!document.querySelector('[data-menu-row="group-general"]')`, 15000), true);
    await js(`document.querySelector('[data-menu-row="group-general"]').click(); true`);
    t.equal('...and a press there opens another group',
      await until(`location.pathname === '/settings/general' && document.querySelector('main')?.dataset.settings === 'general' && !!document.querySelector('[data-settings-group="general"] [data-menu-row="spam"]')`, 15000), true);
    await send('Page.navigate', { url: `${OFFLINE_APP}/favorites?tab=music&split=feeds` });
    t.equal('a link with a query offline (/favorites?tab=…) opens /favorites, not the home shell',
      await until(`location.pathname === '/favorites' && document.querySelector('nav[aria-label="Library"] a[aria-current="page"]')?.textContent?.trim() === 'Favorites'`, 15000), true);
    await js(`[...document.querySelectorAll('nav[aria-label="Library"] a')].find((a) => a.getAttribute('href') === '/downloads')?.click(); true`);
    t.equal('...and Downloaded opens /downloads from /favorites',
      await until(`location.pathname === '/downloads' && document.querySelector('nav[aria-label="Library"] a[aria-current="page"]')?.textContent?.trim() === 'Downloaded'`, 15000), true);

    // A captive portal: the browser says it is ONLINE (`navigator.onLine` is
    // true), so Music still points at /music, and every request fails. The
    // tap must still reach the precached /music document, and Saved must be
    // one more tap.
    await send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    await send('Page.navigate', { url: `${OFFLINE_APP}/` });
    await wait(6000);
    t.equal('a captive portal: online to the browser, no request gets through',
      [await js('navigator.onLine'), await js(`fetch('/privacy?portal-probe=' + Date.now()).then((r) => r.status, () => 'failed')`)], [true, 'failed']);
    t.equal('...Music points at /music', await until(`${DOCK}.find((a) => a.children[1]?.textContent === 'Music')?.getAttribute('href') === '/music'`, 5000), true);
    await tapDock('Music');
    t.equal('...a tap still opens /music, with the switch',
      await until(`location.pathname === '/music' && document.querySelector('nav[aria-label="Music"] a[aria-current="page"]')?.textContent?.trim() === 'New'`, 15000), true);
    await js(`document.querySelector('nav[aria-label="Music"] a[href="/music/saved"]')?.click(); true`);
    t.equal('...and Saved is one more tap',
      await until(`location.pathname === '/music/saved' && document.querySelector('nav[aria-label="Music"] a[aria-current="page"]')?.textContent?.trim() === 'Library'`, 15000), true);
    cutNetwork(false);
  }
}

// ---------------------------------------------------------------------------
if (runs(9)) {
  section('9. Each New list shows every row: no page of 12, no SHOW MORE');
  // ---------------------------------------------------------------------------
  // Chad, 2026-12-05, after a sign-in showed 35 new episodes: "it might as well
  // just load the whole list since that's on one page now." Catches a page cap
  // put back on either half.
  const L14 = 'ABCDEFGHIJKLMN'.split('');
  const A14 = Array.from({ length: 14 }, (_, k) => album(k + 1));
  await seed({ 'bmb:favorites:guest': favs([...L14.map(showOf), PUB]), 'bmb:newmarks:guest': episodeRecord(L14), 'bmb:newmusic:guest': musicRecord(A14) });
  await go('/podcasts');
  t.equal('Podcasts: all 14 rows', await until(`document.querySelectorAll('#fav-new-list li').length === 14`, 20000), true);
  t.equal('...no SHOW MORE', await js(`[...document.querySelectorAll('button')].some((b) => /^SHOW MORE/.test(b.textContent.trim()))`), false);
  await go('/music/for-you');
  t.equal('For you: all 14 rows', await until(`document.querySelectorAll('[data-following-group] li').length === 14`, 20000), true);
  t.equal('...no SHOW MORE', await js(`[...document.querySelectorAll('button')].some((b) => /^SHOW MORE/.test(b.textContent.trim()))`), false);
}

// ---------------------------------------------------------------------------
if (runs(10)) {
  section('10. Music › Library and Podcasts › Library (/music/saved, /podcasts/saved)');
  // ---------------------------------------------------------------------------
  // Catches a favorite on the wrong page, an ALL that opens the old
  // /favorites page or a list with a count other than its section's, a list
  // that draws only the page's first row, a tile that does not open its show
  // or comes back elsewhere, the +N chip, the empty states, and a Saved page
  // that clears the Podcasts badge.
  const SECTIONS = `[...document.querySelectorAll('[data-saved-section]')].map((e) => [e.getAttribute('data-saved-section'), Number(e.getAttribute('data-saved-count'))])`;
  await seed(SAVED);
  await go('/music/saved');
  const MUSIC_WANT = [['music|feeds', 2], ['music|items', 3], ['musicl|feeds', 2], ['artists', 2]];
  t.equal('Music › Saved: albums 2, tracks 3, playlists 2 (one on this device only), artists 2; no DOWNLOADED at 0',
    await until(`JSON.stringify(${SECTIONS}) === ${JSON.stringify(JSON.stringify(MUSIC_WANT))}`, 20000) && await js(SECTIONS), MUSIC_WANT);
  t.equal('...and the line for the 2 favorites with no known type',
    await until(`document.querySelector('[data-saved-unknown]')?.getAttribute('data-saved-unknown')`, 10000), '2');
  await go('/podcasts/saved');
  const POD_WANT = [['podcast|feeds', 4], ['podcast|items', 2], ['video|feeds', 1], ['podcasts-downloaded', 0]];
  t.equal('Podcasts › Saved: shows 4, episodes 2, video 1, then DOWNLOADED at 0 (online: last)',
    await until(`JSON.stringify(${SECTIONS}) === ${JSON.stringify(JSON.stringify(POD_WANT))}`, 20000) && await js(SECTIONS), POD_WANT);
  t.equal('...DOWNLOADED at 0 still links to its list (the DELETE AFTER PLAYING switch is there)',
    await js(`(() => { const a = document.querySelector('[data-saved-section="podcasts-downloaded"] a[data-saved-all]'); return a && [a.getAttribute('href'), a.textContent.trim()]; })()`),
    ['/podcasts/saved?list=downloaded', 'downloads →']);
  t.equal('...and the footer link to All favorites', await js(`document.querySelector('[data-saved-all-favorites]')?.getAttribute('href')`), '/favorites');
  t.equal('each ALL link is named for its list, not "ALL N →" alone',
    await js(`[...document.querySelectorAll('a[data-saved-all]')].map((a) => a.getAttribute('aria-label'))`),
    ['All 4 shows', 'All 2 episodes', 'All 1 video feeds', null]);

  // A link may only set a tab shaped like a medium key: bmb:fav_view is a
  // setting, and a setting displaces caches when space is short.
  await go('/privacy');
  await js(`localStorage.setItem('bmb:fav_view', JSON.stringify({ tab: 'podcast', sort: 'az', split: 'all' })); 1`);
  await go(`/favorites?tab=${'x'.repeat(600)}&split=items`);
  t.equal('an over-long ?tab= is not stored, and the address drops it anyway',
    await until(`!location.search && JSON.parse(localStorage.getItem('bmb:fav_view')).tab === 'podcast' ? JSON.parse(localStorage.getItem('bmb:fav_view')) : null`, 10000),
    { tab: 'podcast', sort: 'az', split: 'all' });

  // Every ALL → opens that section's whole list on the same Saved page (Chad,
  // 2026-12-08: "a page that just has the albums and not the old library
  // page"): N entries drawn, every one visible, the Saved switch still lit, a
  // way back, and none of /favorites' controls. A tab reload between.
  const LIST_STATE = (nav) => `(() => {
    const l = document.querySelector('[data-saved-list]');
    if (!l) return null;
    const lis = [...l.querySelectorAll('ul > li')];
    return {
      list: l.getAttribute('data-saved-list'),
      count: Number(l.getAttribute('data-saved-count')),
      drawn: lis.length,
      visible: lis.filter((li) => li.getBoundingClientRect().height > 0).length,
      lit: document.querySelector('nav[aria-label="${nav}"] a[aria-current="page"]')?.textContent?.trim(),
      back: l.querySelector('a[data-saved-back]')?.getAttribute('href'),
      old: !!document.querySelector('nav[aria-label="Library"], input[aria-label="Filter favorites"], [data-saved-list] button[aria-haspopup="menu"]'),
    }; })()`;
  for (const [page, want, nav] of [['/music/saved', MUSIC_WANT, 'Music'], ['/podcasts/saved', POD_WANT, 'Podcasts']]) {
    for (const [id, n] of want) {
      if (id === 'artists') continue;
      await go(page);
      await until(`!!document.querySelector('[data-saved-section="${id}"] a[data-saved-all]')`, 20000);
      await js(`document.querySelector('[data-saved-section="${id}"] a[data-saved-all]').click(); true`);
      const [medium, split] = id.split('|');
      const search = id.endsWith('-downloaded') ? '?list=downloaded' : `?list=${encodeURIComponent(medium)}&split=${split}`;
      await until(`location.pathname === '${page}' && location.search === '${search}' && ${LIST_STATE(nav)}?.count === ${n}`, 20000);
      const st = await js(LIST_STATE(nav));
      const listId = id.endsWith('-downloaded') ? 'downloaded' : id;
      t.equal(`${page} ${id} · ${n}: ALL opens ${page}${search}, ${n} drawn and visible, Library lit, a way back, no /favorites controls`,
        st && [st.list, st.count, id.endsWith('-downloaded') ? n : st.drawn, id.endsWith('-downloaded') ? n : st.visible, st.lit, st.back, st.old],
        [listId, n, n, n, 'Library', page, false]);
    }
  }

  // Catches a Library page that React draws a second time (error #418): on a slow phone the
  // downloads are read before React takes the server's markup over. Also the list of a medium
  // that the server has no word for.
  await send('Emulation.setCPUThrottlingRate', { rate: 6 });
  const AUDIOBOOK = { ...showOf('A'), id: 4242, podcastGuid: guid('book', 1), title: 'Layout Audiobook', medium: 'audiobook' };
  for (const path of ['/music/saved', '/podcasts/saved', '/podcasts/saved?list=downloaded', '/podcasts/saved?list=audiobook&split=feeds']) {
    await seed({ ...SAVED, 'bmb:favorites:guest': { ...SAVED['bmb:favorites:guest'], ...favs([AUDIOBOOK]) } });
    const before = pageErrors.length;
    await go(path);
    const drawn = await until(`!!document.querySelector('[data-saved-page]') && !/loading your favorites|Reading your downloads/.test(document.querySelector('[data-saved-page]').innerText)`, 20000);
    await wait(500);
    t.equal(`${path} on a slow phone: the page is drawn, and React keeps what the server drew`, [drawn, pageErrors.slice(before)], [true, []]);
  }
  await send('Emulation.setCPUThrottlingRate', { rate: 1 });

  // A long list draws every tile at phone width: the page shows one row of 4,
  // the list all of them. Twelve more albums than the library has.
  const many = Array.from({ length: 12 }, (_, k) => ({ ...album(20 + k), addedAt: 1700000001000 + k }));
  await seed({ ...SAVED, 'bmb:favorites:guest': { ...SAVED['bmb:favorites:guest'], ...favs(many) } });
  await go('/music/saved');
  t.equal('14 albums: the page draws 8 tiles and shows 4 at 390px',
    await until(`(() => { const lis = [...document.querySelectorAll('[data-saved-section="music|feeds"] li')];
      return lis.length === 8 ? [lis.length, lis.filter((li) => li.getBoundingClientRect().height > 0).length] : null; })()`, 20000), [8, 4]);
  await go('/music/saved?list=music&split=feeds');
  t.equal('...its list draws and shows all 14, newest first',
    await until(`(() => { const st = ${LIST_STATE('Music')}; return st?.drawn === 14 ? [st.drawn, st.visible, document.querySelector('[data-saved-list] li')?.textContent.includes('Layout Album 31')] : null; })()`, 20000),
    [14, 14, true]);
  t.ok('...under "14 saved, newest first."', /14 saved, newest first\./.test(await js(`document.querySelector('[data-saved-list]').innerText`)));

  // Back from a show opened deep in the list lands where the reader was, not
  // at the top: `listScroll` is saved at the press and restored once the
  // tiles are drawn (`useHydrated` draws them in the first commit).
  await js(`document.querySelectorAll('[data-saved-list] li')[13].scrollIntoView({ block: 'center' }); true`);
  await wait(500);
  const deep = await js('Math.round(scrollY)');
  await js(`document.querySelectorAll('[data-saved-list] li')[13].querySelector('button').click(); true`);
  await until(`location.pathname === '/music/view' && [...document.querySelectorAll('button, a')].some((b) => /back to albums/.test(b.textContent))`, 15000);
  await js(`[...document.querySelectorAll('button, a')].find((b) => /back to albums/.test(b.textContent))?.click(); true`);
  await until(`location.search === '?list=music&split=feeds' && document.querySelectorAll('[data-saved-list] li').length === 14`, 15000);
  await wait(800);
  const backY = await js('Math.round(scrollY)');
  t.ok(`...back from a show opened at the end of it lands at the same place (${deep} px, then ${backY} px)`, deep > 100 && Math.abs(backY - deep) <= 2);

  // A list the library does not hold, or a value that is no medium: "nothing
  // here", once the read is known, and the value is never written on the page.
  await go('/music/saved?list=zz-no-such-medium&split=feeds');
  t.equal('an unknown list says "Nothing saved here now." and does not echo the value',
    await until(`/Nothing saved here now/.test(document.querySelector('[data-saved-list]')?.innerText ?? '') && !document.body.innerText.includes('zz-no-such-medium')
      && ![...document.querySelectorAll('body *')].some((e) => [...e.attributes].some((a) => a.value.includes('zz-no-such-medium')))`, 15000), true);
  await go('/podcasts/saved?list=music&split=feeds');
  t.equal('...and so does a Music list asked for on Podcasts › Saved',
    await until(`/Nothing saved here now/.test(document.querySelector('[data-saved-list]')?.innerText ?? '')`, 15000), true);
  await go(`/music/saved?list=${'x'.repeat(600)}&split=feeds`);
  t.equal('...an over-long ?list= is the Saved page itself', await until(`!!document.querySelector('[data-saved-section]') && !document.querySelector('[data-saved-list]')`, 15000), true);

  // Signed in, nothing on the device, and the relay never answers: the read
  // goes degraded, and the list says so as the Saved page does, not a bare
  // "Nothing saved here now." that reads as a library gone.
  await seed(signedIn(ALICE));
  await go('/music/saved?list=music&split=feeds');
  t.ok('signed in, the favorites read degraded: a list loaded directly shows the sync notice',
    await until(`/couldn.t confirm|No relay returned|No favorites list was found/i.test(document.querySelector('[data-saved-list]')?.innerText ?? '')`, 45000),
    await js(`document.querySelector('[data-saved-list]')?.innerText.slice(0, 300) ?? null`));

  // A tile opens its show under the Podcasts tab, and the show's back control comes back here.
  await seed(SAVED);
  await go('/podcasts/saved');
  await until(`!!document.querySelector('[data-saved-section="podcast|feeds"] li button')`, 20000);
  await js(`document.querySelector('[data-saved-section="podcast|feeds"] li button').click(); true`);
  t.equal('a show tile opens the show under the Podcasts tab, with "← back to library"',
    await until(`location.pathname === '/podcasts/view' && [...document.querySelectorAll('button, a')].some((b) => /back to library/.test(b.textContent))`, 15000), true);
  await js(`[...document.querySelectorAll('button, a')].find((b) => /back to library/.test(b.textContent))?.click(); true`);
  t.equal('...and back lands on Podcasts › Library', await until(`location.pathname === '/podcasts/saved'`, 15000), true);

  // From a whole list, the show's back control names the list and returns to
  // it, query and all; "← library" there goes to the Library page.
  await go('/podcasts/saved?list=podcast&split=feeds');
  await until(`!!document.querySelector('[data-saved-list="podcast|feeds"] li button')`, 20000);
  await js(`document.querySelector('[data-saved-list="podcast|feeds"] li button').click(); true`);
  t.equal('a tile on the shows list opens the show, with "← back to shows"',
    await until(`location.pathname === '/podcasts/view' && [...document.querySelectorAll('button, a')].some((b) => /back to shows/.test(b.textContent))`, 15000), true);
  await js(`[...document.querySelectorAll('button, a')].find((b) => /back to shows/.test(b.textContent))?.click(); true`);
  t.equal('...and back lands on the shows list',
    await until(`location.pathname === '/podcasts/saved' && location.search === '?list=podcast&split=feeds' && !!document.querySelector('[data-saved-list="podcast|feeds"]')`, 15000), true);
  await js(`document.querySelector('a[data-saved-back]').click(); true`);
  t.equal('...whose "← library" opens Podcasts › Library',
    await until(`location.pathname === '/podcasts/saved' && !location.search && !!document.querySelector('[data-saved-section="podcast|feeds"]')`, 15000), true);

  // Ten followed artists: eight chips and +2, which shows the rest in place.
  await seed({ 'bmb:artists:guest': Object.fromEntries(Array.from({ length: 10 }, (_, k) => [guid('lart', k + 1), FOLLOW(k + 1)])) });
  await go('/music/saved');
  const chips = () => js(`[...document.querySelectorAll('[data-saved-section="artists"] li')].map((li) => li.textContent.replace('♡', '').trim())`);
  await until(`document.querySelectorAll('[data-saved-section="artists"] li').length === 9`, 20000);
  t.equal('ten artists: eight chips, A to Z, then +2', await chips(),
    [...Array.from({ length: 8 }, (_, k) => `Layout Followed ${String(k + 1).padStart(2, '0')}`), '+2']);
  await js(`[...document.querySelectorAll('[data-saved-section="artists"] button')].find((b) => b.textContent.trim() === '+2')?.click(); true`);
  t.equal('...+2 shows the other two in place', await until(`document.querySelectorAll('[data-saved-section="artists"] li').length === 10`, 5000) && (await chips()).slice(-2),
    ['Layout Followed 09', 'Layout Followed 10']);
  // The artist's own page, by feed address (2026-12-25).
  t.equal('...a followed artist opens the artist page, under Music', await js(`document.querySelector('[data-saved-section="artists"] a')?.getAttribute('href')`),
    `/music/artist?feed=${encodeURIComponent(FOLLOW(1).feedUrl)}`);

  // Nothing saved.
  await seed({});
  await go('/music/saved');
  t.equal('nothing saved: Music › Saved says so, with no sections',
    [await until(`/Nothing saved yet/.test(document.querySelector('[data-saved-page]')?.innerText ?? '')`, 15000), await js(`${SECTIONS}.length`)], [true, 0]);
  await go('/podcasts/saved');
  t.equal('...Podcasts › Saved says so, and keeps DOWNLOADED',
    [await until(`/Nothing saved yet/.test(document.querySelector('[data-saved-page]')?.innerText ?? '')`, 15000), await js(SECTIONS)], [true, [['podcasts-downloaded', 0]]]);

  // A Saved page is not a look at the new list: the badge stays, and the
  // switch points at For you.
  await seed({ ...SAVED, 'bmb:newmarks:guest': episodeRecord(L4) });
  await go('/podcasts/saved');
  await wait(1500);
  t.equal('Podcasts › Saved leaves the Podcasts badge, and the switch marks For you',
    [await until(`${BADGE('/podcasts')}?.textContent`, 10000), await js(`!!document.querySelector('nav[aria-label="Podcasts"] a[href="/podcasts"] [data-new-mark]')`)], ['4', true]);
}

// ---------------------------------------------------------------------------
if (runs(11)) {
  section('11. Most favorited: Podcasts › Top and Music › Top');
  // ---------------------------------------------------------------------------
  // Catches a list in the wrong order or on the wrong page, a count not shown, a
  // row that does not open its show or comes back elsewhere, an empty count shown
  // as a blank page, and a failed count with no way to try again. The rules that
  // decide WHAT is listed are pure and pinned in `check:mostfav`.
  const ROWS = (side) => js(`[...document.querySelectorAll('[data-most-favorited="${side}"] li')].map((li) => [li.querySelector('[data-most-favorited-title]')?.textContent, li.querySelector('[data-most-favorited-count]')?.textContent])`);
  const backTo = (re) => `[...document.querySelectorAll('button,a')].find((x) => ${re}.test(x.textContent.trim()))`;
  await seed({});
  mostFav = { status: 200, body: MF_OK };
  await go('/podcasts/most-favorited');
  t.equal('Podcasts › Top lists the shows, most people first, each with its count',
    await until(`document.querySelectorAll('[data-most-favorited="podcasts"] li').length === 2`, 15000) && await ROWS('podcasts'),
    [['Layout Show A', '5'], ['Layout Show B', '4']]);
  t.equal('...Top is the current page of the Podcasts switch, and the Podcasts tab is lit',
    await js(`[document.querySelector('nav[aria-label="Podcasts"] a[aria-current="page"]')?.textContent.trim(), document.querySelector('nav[aria-label="Main"] a[aria-current="page"]')?.getAttribute('href')]`),
    ['Top', '/podcasts']);
  t.equal('...a row is named with its count', await js(`document.querySelector('[data-most-favorited="podcasts"] li button')?.getAttribute('aria-label')`), 'Layout Show A, 5 people');
  t.equal('...and says when it was counted', await js(`/^Counted /.test([...document.querySelectorAll('[data-most-favorited="podcasts"] p')].pop()?.textContent ?? '')`), true);
  t.equal('...with no heart on a row (this page writes no favorite)', await js(`document.querySelectorAll('[data-most-favorited] li button').length`), 2);

  await js(`document.querySelector('[data-most-favorited="podcasts"] li button')?.click()`);
  t.equal('a row opens its show, which offers the way back', await until(`location.pathname === '/podcasts/view' && ${backTo('/^← back to most favorited$/')}?.textContent.trim()`, 15000), '← back to most favorited');
  await js(`${backTo('/^← back to most favorited$/')}?.click()`);
  t.equal('...and lands on /podcasts/most-favorited', await until(`location.pathname === '/podcasts/most-favorited' && !!document.querySelector('[data-most-favorited="podcasts"] li')`, 15000), true);

  await go('/music/most-favorited');
  t.equal('Music › Top lists the albums, most people first',
    await until(`document.querySelectorAll('[data-most-favorited="music"] li').length === 2`, 15000) && await ROWS('music'),
    [['Layout Album 2', '3'], ['Layout Album 1', '2']]);
  t.equal('...Top is current in the Music switch, and the Music tab is lit',
    await js(`[document.querySelector('nav[aria-label="Music"] a[aria-current="page"]')?.textContent.trim(), document.querySelector('nav[aria-label="Main"] a[aria-current="page"]')?.getAttribute('href')]`),
    ['Top', '/music']);
  await js(`document.querySelector('[data-most-favorited="music"] li button')?.click()`);
  t.equal('an album opens, and its page goes back to Music › Top', await until(`location.pathname === '/music/view' && ${backTo('/^← back to most favorited$/')}?.textContent.trim()`, 15000), '← back to most favorited');
  await js(`${backTo('/^← back to most favorited$/')}?.click()`);
  t.equal('...on /music/most-favorited', await until(`location.pathname === '/music/most-favorited'`, 15000), true);

  mostFav = { status: 200, body: { ...MF_OK, podcasts: [] } };
  await go('/podcasts/most-favorited');
  t.ok('no show with enough people: the page says so, with a way home',
    await until(`document.querySelector('[data-most-favorited-state="empty"]')?.innerText.includes('No show has enough favorites') && !!document.querySelector('[data-most-favorited-state="empty"] a[href="/"]')`, 15000));

  mostFav = { status: 503, body: { error: 'not counted yet' } };
  await go('/music/most-favorited');
  t.ok('no count yet: "Could not load the counts." with RETRY',
    await until(`!!document.querySelector('[data-most-favorited-state="failed"]') && /^RETRY$/.test(document.querySelector('[data-most-favorited-state="failed"] button')?.textContent.trim() ?? '')`, 15000));
  mostFav = { status: 200, body: MF_OK };
  const asked = mostFavAsks;
  await js(`document.querySelector('[data-most-favorited-state="failed"] button')?.click()`);
  t.equal('...RETRY asks again and shows the list', await until(`document.querySelectorAll('[data-most-favorited="music"] li').length === 2`, 10000) && mostFavAsks > asked, true);

  mostFav = { status: 200, body: { countedAt: 'soon', podcasts: 'x', music: null } };
  await go('/music/most-favorited');
  t.ok('an answer that is not a count is "Could not load", not an empty list', await until(`!!document.querySelector('[data-most-favorited-state="failed"]')`, 15000));
  mostFav = { status: 200, body: MF_OK };
}

// ---------------------------------------------------------------------------
if (runs(12)) {
  section('12. The Music and Podcasts switches stay pinned, and a dock or switch press opens its page at the top');
  // ---------------------------------------------------------------------------
  // Chad, 2026-12-08 (iPhone, alpha): back on Music from another dock tab, the
  // switch was under the app header with only its yellow bar showing. Two
  // causes, and each check below names the one it catches:
  // - the switch scrolled away with the page (it was not pinned);
  // - Next keeps the old page's scroll when the new `<main>` still has its top
  //   on screen: its scroll check skips the sticky header, so a scroll of up to
  //   the header's height (71px here, about 118px on a notched iPhone) carried
  //   over to the new page, with the switch under the header.
  // THE PAGES ARE MADE LONG BY ONE STYLE RULE, `main::after`, not by rows: the
  // rule lives in <head>, so it survives the client navigations and the Back
  // this section drives, and every page is long enough to scroll 2000px.
  const TALL = `(() => { if (!document.querySelector('style[data-e2e-tall]')) { const s = document.createElement('style'); s.dataset.e2eTall = ''; s.textContent = 'main::after { content: ""; display: block; height: 3000px; }'; document.head.append(s); } return true; })()`;
  /**
   * Where a switch sits: its gap under the app header's bottom (0 when pinned
   * flush), and whether a tap at the middle of each link lands inside the
   * switch (nothing paints over it). Null when the page has no such switch.
   */
  const PIN = (label) => js(`(() => {
    const nav = document.querySelector('nav[aria-label="${label}"]');
    const head = document.querySelector('[aria-label="Go to home"]')?.closest('header');
    if (!nav || !head) return null;
    const n = nav.getBoundingClientRect();
    const y = n.top + n.height / 2;
    const hit = [...nav.querySelectorAll('a')].every((a) => {
      const r = a.getBoundingClientRect();
      const x = Math.min(Math.max(r.left + r.width / 2, 1), innerWidth - 1);
      return nav.contains(document.elementFromPoint(x, y));
    });
    return { gap: Math.round((n.top - head.getBoundingClientRect().bottom) * 2) / 2, hit };
  })()`);
  const scrollTo = async (y) => { await js(`(window.scrollTo(0, ${y}), true)`); await wait(250); return js('Math.round(scrollY)'); };
  const PAGES = [
    ['/music', 'Music'], ['/music/for-you', 'Music'], ['/music/most-favorited', 'Music'], ['/demu', 'Music'],
    ['/playlists', 'Music'], ['/music/saved', 'Music'],
    ['/podcasts', 'Podcasts'], ['/podcasts/most-favorited', 'Podcasts'], ['/podcasts/recommended', 'Podcasts'], ['/podcasts/saved', 'Podcasts'],
  ];

  // Catches a switch that is not pinned, a pinned one off by a gap or under the
  // header, and a row that paints over it. 300px puts the first rows under it.
  await seed({ ...GUEST_SIX, ...SAVED });
  for (const [W, H] of [[390, 844], [320, 640]]) {
    await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 3, mobile: true });
    for (const [path, label] of PAGES) {
      await go(path);
      await js(TALL);
      const got = [];
      // At least `y`, not exactly: rows that load above move the place by
      // scroll anchoring (2000 read 2052 on For you), and only ever down.
      for (const y of [300, 2000]) got.push([(await scrollTo(y)) >= y, await PIN(label)]);
      t.equal(`${W}px ${path}: scrolled 300 and 2000px, the ${label} switch sits flush under the header, and a tap on each link lands on it`,
        got, [[true, { gap: 0, hit: true }], [true, { gap: 0, hit: true }]]);
    }
  }
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });

  // Catches a dock press that keeps the old page's scroll: 40 and 65px are
  // under the header's 71px, where Next keeps it; 2000px is where Next resets.
  for (const [from, tab, to, label] of [['/podcasts', 'Music', '/music', 'Music'], ['/music', 'Podcasts', '/podcasts', 'Podcasts']]) {
    for (const y of [40, 65, 2000]) {
      await go(from);
      await js(TALL);
      await scrollTo(y);
      await tapDock(tab);
      await until(`location.pathname === '${to}' && !!document.querySelector('nav[aria-label="${label}"]')`, 15000);
      await wait(400);
      t.equal(`from ${from} scrolled ${y}px, the ${tab} tab opens ${to} at the top, with its switch in view`,
        [await js('location.pathname'), await js('Math.round(scrollY)'), (await PIN(label))?.gap > 0], [to, 0, true]);
    }
  }

  // Catches a switch press that keeps the scroll: the page title would start
  // under the pinned switch.
  for (const y of [40, 65, 2000]) {
    await go('/music');
    await js(TALL);
    await scrollTo(y);
    await js(`document.querySelector('nav[aria-label="Music"] a[href="/music/most-favorited"]')?.click(); true`);
    await until(`location.pathname === '/music/most-favorited' && document.querySelector('nav[aria-label="Music"] a[aria-current="page"]')?.textContent.trim() === 'Top'`, 15000);
    await wait(400);
    t.equal(`scrolled ${y}px on New, a press on Top opens it at the top, its title under the switch`,
      [await js('Math.round(scrollY)'), await js(`(() => { const h = document.querySelector('main h1'); const n = document.querySelector('nav[aria-label="Music"]'); return !!h && h.getBoundingClientRect().top >= n.getBoundingClientRect().bottom; })()`)],
      [0, true]);
  }

  // Catches a press on the tab that is open doing nothing: it goes to the top
  // of its page, and stays on it. On /podcasts, whose rows are the seeded ones:
  // New music's real rows load INTO the tall page, and scroll anchoring with its
  // auto-reveal ran the place away to 67326px before the press.
  await go('/podcasts');
  await js(TALL);
  await scrollTo(1500);
  await tapDock('Podcasts');
  await until(`scrollY === 0`, 5000);
  t.equal('on /podcasts scrolled 1500px, a press on the Podcasts tab goes to the top of the same page', [await js('location.pathname'), await js('Math.round(scrollY)')], ['/podcasts', 0]);

  // Catches a reset that also fires on Back: Back keeps the place it left.
  await go('/podcasts');
  await js(TALL);
  await scrollTo(1200);
  await tapDock('Music');
  await until(`location.pathname === '/music'`, 15000);
  await wait(400);
  await js('history.back(); true');
  await until(`location.pathname === '/podcasts'`, 15000);
  await wait(800);
  // Not an exact 1200: rows that load above the place move it by scroll
  // anchoring (measured 1606 on a page that kept it). A reset reads 0.
  t.ok('Back from Music returns to /podcasts near the place it left (1200px), not the top', await js('scrollY > 600'), `scrollY ${await js('Math.round(scrollY)')}`);

  // Catches a pinned Library switch: /favorites pins its own "Go to section" row
  // at the same place, and two pinned rows would cover each other.
  await go('/favorites');
  await js(TALL);
  await until(`!!document.querySelector('[role="group"][aria-label="Go to section"]')`, 15000);
  await scrollTo(1500);
  t.equal('/favorites scrolled 1500px: its "Go to section" row is flush under the header, and nothing covers it', await js(`(() => {
    const g = document.querySelector('[role="group"][aria-label="Go to section"]');
    const head = document.querySelector('[aria-label="Go to home"]').closest('header');
    const r = g.getBoundingClientRect();
    return [Math.round((r.top - head.getBoundingClientRect().bottom) * 2) / 2, g.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))];
  })()`), [0, true]);

  // Signed in, the header holds the account menu: the switch still meets it.
  await seed({ ...signedIn(ALICE), [`bmb:favorites:${ALICE.npub}`]: favs(L4.map(showOf)), [`bmb:newmarks:${ALICE.npub}`]: episodeRecord(L4) });
  await go('/podcasts');
  await js(TALL);
  await scrollTo(1500);
  t.equal('signed in, /podcasts scrolled 1500px: the switch is flush under the header', await PIN('Podcasts'), { gap: 0, hit: true });

  // Desktop: the same, at 1280px.
  await seed({ ...GUEST_SIX, ...SAVED });
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  for (const [path, label] of [['/music', 'Music'], ['/podcasts/saved', 'Podcasts']]) {
    await go(path);
    await js(TALL);
    await scrollTo(1500);
    t.equal(`1280px ${path} scrolled 1500px: the ${label} switch is flush under the header`, await PIN(label), { gap: 0, hit: true });
  }
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
}

// ---------------------------------------------------------------------------
if (runs(13)) {
  section('13. The dock is the bottom bar at every width, and from lg: (1024px) a list sits on a panel');
  // ---------------------------------------------------------------------------
  // Chad, 2026-12-11: "I think we'll just leave it at the bottom for
  // everything." #869 made the dock a left rail from lg:; it was removed.
  // UI review 2026-12-08, finding 9 (the list panel) stays. Each check names
  // what it catches:
  // - the bar is not on the bottom edge across the width (a rail or any `lg:`
  //   layout came back), the cells are not one row, or the page is pushed
  //   right (a left padding for a rail);
  // - the current tab lost its 32 x 3 top bar at a width (HIG finding 11);
  // - the mini-bar is not flush above the bar, or not as wide as the screen;
  // - the pinned switch band's ink layer does not cover the screen edge to edge;
  // - the last row of the list ends under the mini-bar;
  // - the list panel is missing from lg:, or shows below it;
  // - a header menu caps itself at the 160px floor.
  const BAR = `(() => {
    const n = document.querySelector('nav[aria-label="Main"]');
    const r = n.getBoundingClientRect();
    const a = [...n.querySelectorAll('a')].map((x) => x.getBoundingClientRect());
    const head = document.querySelector('[aria-label="Go to home"]').closest('header').getBoundingClientRect();
    const d = document.documentElement;
    return {
      nav: [Math.round(r.left), Math.round(innerHeight - r.bottom), Math.round(r.width) === d.clientWidth],
      columns: new Set(a.map((b) => Math.round(b.left))).size,
      rows: new Set(a.map((b) => Math.round(b.top))).size,
      cellsAtLeast44: a.every((b) => b.width >= 44 && b.height >= 44),
      label: getComputedStyle(n.querySelector('a > span:nth-child(2)')).fontSize,
      headerLeft: Math.round(head.left),
      overflow: d.scrollWidth > d.clientWidth,
    };
  })()`;
  const TOP_MARK = `(() => {
    const a = document.querySelector('nav[aria-label="Main"] a[aria-current="page"]');
    if (!a) return null;
    const b = getComputedStyle(a, '::before');
    return { tab: a.children[1].textContent, w: b.width, h: b.height, top: b.top, position: b.position };
  })()`;
  const MINI = `(() => {
    const m = document.querySelector('${MINI_BAR}');
    if (!m) return null;
    const r = m.getBoundingClientRect();
    // The cells' top, not the nav's: the mini-bar covers the bar's 1px
    // hairline, as it always has on a phone.
    const n = document.querySelector('nav[aria-label="Main"] a').getBoundingClientRect();
    return { flushOnBar: Math.round(r.bottom) === Math.round(n.top), left: Math.round(r.left), fullWidth: Math.round(r.width) === document.documentElement.clientWidth };
  })()`;
  // The band's ink is a centred `before:` layer, so its box is computed from
  // the band's centre and the layer's width.
  const BAND = `(() => {
    const band = document.querySelector('nav[aria-label="Music"]')?.closest('.sticky');
    if (!band) return null;
    const r = band.getBoundingClientRect();
    const w = parseFloat(getComputedStyle(band, '::before').width);
    const left = r.left + r.width / 2 - w / 2;
    return [Math.round(left), Math.round(left + w) === innerWidth];
  })()`;
  const LAST_ROW_CLEAR = `(() => {
    window.scrollTo(0, document.documentElement.scrollHeight);
    const rows = document.querySelectorAll('.list-panel li');
    const last = rows[rows.length - 1].getBoundingClientRect();
    const top = Math.min(...[...document.querySelectorAll('${MINI_BAR}, nav[aria-label="Main"]')].map((e) => e.getBoundingClientRect().top));
    return Math.round(last.bottom) <= Math.round(top);
  })()`;
  const PANEL = `(() => { const p = document.querySelector('.list-panel'); return p ? getComputedStyle(p).backgroundColor : 'none'; })()`;
  // Something in the player, so the mini-bar is up: the reload reopens it
  // paused (`bmb:now_playing`). Its audio host resolves to nothing.
  await seed({ ...GUEST_SIX, 'bmb:now_playing': { episode: row('A', 0), podcast: showOf('A') } });
  for (const [width, height, mobile] of [[1920, 1000, false], [1440, 800, false], [1280, 800, false], [1024, 768, false], [390, 844, true]]) {
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: mobile ? 3 : 1, mobile });
    await go('/music/most-favorited');
    await until(`!!document.querySelector('.list-panel li') && !!document.querySelector('${MINI_BAR}')`, 15000);
    t.equal(`${width}px: the five tabs are one row on the bottom edge, across the width, each cell 44 x 44 or more, 11px labels; the page starts at 0 and does not overflow`,
      await js(BAR), { nav: [0, 0, true], columns: 5, rows: 1, cellsAtLeast44: true, label: '11px', headerLeft: 0, overflow: false });
    t.equal(`${width}px: the current tab (Music) has the 32 x 3 bar on its top edge`, await js(TOP_MARK), { tab: 'Music', w: '32px', h: '3px', top: '0px', position: 'absolute' });
    t.equal(`${width}px: the mini-bar sits flush on the bar, as wide as the screen`, await js(MINI), { flushOnBar: true, left: 0, fullWidth: true });
    t.equal(`${width}px: the pinned Music switch's ink runs from the left edge to the right edge`, await js(BAND), [0, true]);
    t.equal(`${width}px: ${width >= 1024 ? 'the Top list sits on the ink panel at 90%' : 'no panel under the list'}`, await js(PANEL), width >= 1024 ? 'rgba(10, 10, 8, 0.9)' : 'rgba(0, 0, 0, 0)');
    t.ok(`${width}px: scrolled to the end, the last row ends above the mini-bar`, await js(LAST_ROW_CLEAR));
    await js('(window.scrollTo(0, 0), true)');
    await wait(250);
    // The header's Sign in menu caps its height at the room above the dock
    // (`useRoomAboveDock`, #868): down to the mini-bar's top, never the 160px
    // floor on a desktop screen.
    if (!mobile) {
      await js(`[...document.querySelectorAll('header button')].find((b) => /sign in/i.test(b.textContent))?.click(); true`);
      await until(`!!document.querySelector('header [role="menu"]')?.style.maxHeight`, 5000);
      t.equal(`${width}px: the Sign in menu gets the room down to the mini-bar, not the 160px floor`, await js(`(() => {
        const m = document.querySelector('header [role="menu"]');
        const t = document.querySelector('header button[aria-haspopup="menu"]').getBoundingClientRect().bottom;
        const dock = document.querySelector('${MINI_BAR}').getBoundingClientRect().top;
        return parseInt(m.style.maxHeight, 10) === Math.max(160, Math.floor(dock - (t + 8) - 8));
      })()`), true);
      await js(`document.querySelector('header button[aria-haspopup="menu"]').click(); true`);
    }
  }
  // One pixel under lg: no panel.
  await send('Emulation.setDeviceMetricsOverride', { width: 1023, height: 800, deviceScaleFactor: 1, mobile: false });
  await go('/music/most-favorited');
  await until(`!!document.querySelector('.list-panel li')`, 15000);
  t.equal('1023px: no panel under the list', await js(PANEL), 'rgba(0, 0, 0, 0)');
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
}

// ---------------------------------------------------------------------------
section('Page errors');
// ---------------------------------------------------------------------------
t.equal('no uncaught exception in the page', pageErrors, []);

silent.close();
cutNetwork(true);
proxy.close();
console.log(`\n${t.fails ? `${t.fails} of ${t.count} checks FAILED` : `all ${t.count} checks passed`}`);
await exit(t.fails ? 1 : 0);
