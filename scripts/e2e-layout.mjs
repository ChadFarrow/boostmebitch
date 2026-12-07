// End-to-end for the dock of layout E (Chad, 2026-12-05): Home · Live · New ·
// Up Next · Library, the New page and its badge, and the Library switch.
// See components/tab-bar.tsx, lib/tabs.ts, components/new-page.tsx and
// components/library-nav.tsx.
//
// Usage:
//   npm run dev -- -p 5150                           # in another terminal
//   APP_URL=http://127.0.0.1:5150 npm run e2e:layout
//
//   npm run build && npm start -- -p 5150            # for §8, the service worker
//   APP_URL=http://127.0.0.1:5150 npm run e2e:layout -- --offline
//
//   --sections=3,8   runs only those sections (§8 still needs --offline).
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
// neither section starts a pass on mount (the app checks when New opens and the
// last look is older than CHECK_MIN_MS). The three API routes the sections and
// the row handoff call are answered here anyway, so a pass that did start would
// find nothing new and never reach Podcast Index.
//
// Each section names the change it catches; the proofs that it bites are in the
// PR body (a bare prefix in `tabForPath`, a setter that stops notifying, and
// '/favorites' dropped from the worker's precache list).
import http from 'node:http';
import { WebSocketServer } from 'ws';
import { generateSecretKey, getPublicKey, nip19 } from 'nostr-tools';
import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';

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
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64');
const fulfillJson = (requestId, body, responseCode = 200) => send('Fetch.fulfillRequest', {
  requestId, responseCode,
  responseHeaders: [{ name: 'content-type', value: 'application/json' }],
  body: b64(body),
});

on(async (m) => {
  if (m.method === 'Runtime.exceptionThrown') {
    pageErrors.push((m.params.exceptionDetails?.exception?.description ?? 'exception').slice(0, 300));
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
      const body = L ? { podcast: { ...showOf(L), addedAt: undefined }, episodes: [row(L, 0)] }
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
async function go(path) {
  await send('Page.navigate', { url: `${APP}${path}` });
  await until(`document.readyState === "complete" && !!document.querySelector('nav[aria-label="Main"] a')`, 30000);
  await wait(600);
}
const DOCK = `[...document.querySelectorAll('nav[aria-label="Main"] a')]`;
const dock = () => js(`${DOCK}.map((a) => [a.children[1]?.textContent ?? '', a.getAttribute('href')])`);
const current = () => js(`(() => { const a = document.querySelector('nav[aria-label="Main"] a[aria-current="page"]'); return a ? a.children[1].textContent : null; })()`);
const badge = () => js(`document.querySelector('nav[aria-label="Main"] a[href="/new"] .bg-bolt')?.textContent ?? null`);
/** The New tab's text WITHOUT its aria-hidden parts: what a screen reader names it. */
const newName = () => js(`(() => {
  const a = document.querySelector('nav[aria-label="Main"] a[href="/new"]');
  if (!a) return null;
  const c = a.cloneNode(true);
  c.querySelectorAll('[aria-hidden="true"], [aria-hidden=""]').forEach((x) => x.remove());
  return c.textContent.replace(/\\s+/g, ' ').trim(); })()`);
const libraryCurrent = () => js(`document.querySelector('nav[aria-label="Library"] a[aria-current="page"]')?.textContent?.trim() ?? null`);
/** The one VISIBLE button whose text or label matches — `/new` keeps both halves mounted. */
const pressVisible = (re) => js(`(() => {
  const b = [...document.querySelectorAll('button')].find((x) => x.offsetParent !== null
    && (${re}.test((x.textContent || '').trim()) || ${re}.test(x.getAttribute('aria-label') || '')));
  if (!b) return false; b.click(); return true; })()`);
/** What the open half of /new shows: `innerText` leaves out the `hidden` one. */
const panelText = () => js(`document.querySelector('[role="tabpanel"]')?.innerText ?? ''`);
const openHalf = (word) => js(`(() => { const b = [...document.querySelectorAll('[role="tab"]')].find((x) => x.textContent.trim().startsWith(${JSON.stringify(word)})); b?.click(); return !!b; })()`);

// ---------------------------------------------------------------------------
if (runs(1)) {
  section('1. Five tabs, in order, each to its page');
  // ---------------------------------------------------------------------------
  // Catches a tab dropped, renamed or reordered, and Library pointing anywhere
  // but /favorites while online.
  await seed({});
  await go('/');
  t.equal('Home · Live · New · Up Next · Library, and where each goes', await dock(),
    [['Home', '/'], ['Live', '/live'], ['New', '/new'], ['Up Next', '/listen'], ['Library', '/favorites']]);
}

// ---------------------------------------------------------------------------
if (runs(2)) {
  section('2. The lit tab follows the route');
  // ---------------------------------------------------------------------------
  // Catches a bare prefix in `tabForPath` — /newsletter and /livestream are not
  // routes, but the dock still renders on the 404 page, and a prefix lights New
  // and Live there — and a Library page that lights no tab.
  const CASES = [
    ['/', 'Home'], ['/live', 'Live'], ['/new', 'New'], ['/listen', 'Up Next'],
    ['/favorites', 'Library'], ['/downloads', 'Library'], ['/playlists', 'Library'],
    ['/playlists/make', 'Library'], ['/demu', null], ['/newsletter', null], ['/livestream', null],
  ];
  for (const [path, want] of CASES) {
    await go(path);
    t.equal(`${path} lights ${want ?? 'no tab'}`, await current(), want);
  }
  await go('/queue');
  await until(`location.pathname === '/listen'`, 10000);
  await wait(400);
  t.equal('/queue lands on /listen with Up Next lit', [await js('location.pathname'), await current()], ['/listen', 'Up Next']);
}

// ---------------------------------------------------------------------------
if (runs(3)) {
  section('3. The New badge counts what New has not shown; opening New clears it and keeps the rows');
  // ---------------------------------------------------------------------------
  // Chad, 2026-12-07: "When I click the new tab can the notification clear?"
  // Catches a badge that stays after New opens, rows that go with it, a reload
  // that brings it back, a new row after the look that never shows (or counts
  // the old rows again), a setter that stops notifying (✕ and CLEAR would
  // leave the half labels stale until a reload), a count that ignores
  // `dismissed`, and a badge that reads another account's list.
  const NEW_BADGE = `document.querySelector('nav[aria-label="Main"] a[href="/new"] .bg-bolt')`;
  const halves = () => js(`[...document.querySelectorAll('[role="tab"]')].map((b) => b.textContent.trim())`);
  const rowsOnNew = () => js(`[document.querySelectorAll('#fav-new-list li').length, document.querySelectorAll('[data-new-music] li').length]`);
  const seenOnDisk = (who = 'guest') => js(`(() => { const v = JSON.parse(localStorage.getItem('bmb:new_seen:${who}') ?? 'null'); return v && [v.episodes.length, v.music.length]; })()`);
  await seed(GUEST_SIX);
  await go('/listen');
  t.equal('4 episodes + 2 albums: the badge says 6', await badge(), '6');
  t.equal('...and the tab is named with it', await newName(), 'New, 6 new');
  t.equal('...nothing is marked seen before New opens', await seenOnDisk(), null);

  await go('/new');
  await until(`!!document.querySelector('#fav-new-list li')`, 20000);
  await js('window.__sameDocument = true');
  t.equal('opening New clears the badge', await until(`!${NEW_BADGE}`, 5000), true);
  t.equal('...and the tab is named plainly', await newName(), 'New');
  t.equal('...every row is still on New, both halves', await rowsOnNew(), [4, 2]);
  t.equal('...and the halves still carry their counts', await halves(), ['Episodes · 4', 'Music · 2']);
  t.equal('...both halves are marked seen on this device', await seenOnDisk(), [4, 2]);
  t.ok('✕ on one episode', await pressVisible('/^Remove Episode A from new episodes$/'));
  t.equal('...the half says 3, with no reload', await until(`[...document.querySelectorAll('[role="tab"]')][0]?.textContent.trim() === 'Episodes · 3'`, 5000), true);
  t.ok('CLEAR the episodes', await pressVisible('/^CLEAR$/'));
  t.equal('...the half carries no count', await until(`[...document.querySelectorAll('[role="tab"]')][0]?.textContent.trim() === 'Episodes'`, 5000), true);
  t.ok('open the Music half', await openHalf('Music'));
  await until(`!!document.querySelector('[data-new-music] li')`, 5000);
  t.ok('CLEAR the albums', await pressVisible('/^CLEAR$/'));
  t.equal('...both halves carry no count', await until(`[...document.querySelectorAll('[role="tab"]')].map((b) => b.textContent.trim()).join() === 'Episodes,Music'`, 5000), true);
  t.equal('...no badge came back on the way', await badge(), null);
  t.equal('...all of it with no reload', await js('window.__sameDocument === true'), true);

  // A reload keeps it cleared; a row found after the look brings it back,
  // counting only itself, while New still lists every row waiting.
  await seed(GUEST_SIX);
  await go('/new');
  await until(`!!document.querySelector('#fav-new-list li')`, 20000);
  t.equal('a fresh look at New clears the badge', await until(`!${NEW_BADGE}`, 5000), true);
  await go('/listen');
  await wait(1500);
  t.equal('a reload on another page keeps it cleared', await badge(), null);
  await go('/new');
  await until(`!!document.querySelector('#fav-new-list li')`, 20000);
  await wait(800);
  t.equal('a reload on New keeps it cleared, rows and all', [await badge(), await rowsOnNew()], [null, [4, 2]]);
  await js(`(() => {
    localStorage.setItem('bmb:favorites:guest', ${JSON.stringify(JSON.stringify(favs([...L4, 'E'].map(showOf).concat(PUB))))});
    localStorage.setItem('bmb:newmarks:guest', ${JSON.stringify(JSON.stringify(episodeRecord(['E', ...L4])))});
    return 1; })()`);
  await go('/listen');
  t.equal('one new episode after the look: the badge says 1, not 7', await until(`${NEW_BADGE}?.textContent === '1'`, 5000) && await badge(), '1');
  t.equal('...and the tab is named with it', await newName(), 'New, 1 new');
  await go('/new');
  await until(`!!document.querySelector('#fav-new-list li')`, 20000);
  t.equal('...New lists all 5 with the albums, and the badge goes again', [await until(`!${NEW_BADGE}`, 5000), await rowsOnNew(), await halves()],
    [true, [5, 2], ['Episodes · 5', 'Music · 2']]);
  t.equal('...and the new row joins the marks', await seenOnDisk(), [5, 2]);

  // The menu switch OFF still counts a look: turning it on must not put a
  // number back over rows already looked at.
  await seed({ ...GUEST_SIX, 'bmb:new_badge_off': '1' });
  await go('/listen');
  t.equal('the switch off: no number', await badge(), null);
  await go('/new');
  await until(`!!document.querySelector('#fav-new-list li')`, 20000);
  t.equal('...New opened with the switch off marks the rows seen', await until(`(() => { const v = JSON.parse(localStorage.getItem('bmb:new_seen:guest') ?? 'null'); return !!v && v.episodes.length === 4 && v.music.length === 2; })()`, 5000), true);
  await js(`localStorage.removeItem('bmb:new_badge_off'), 1`);
  await go('/listen');
  await wait(1500);
  t.equal('...the switch on again: still no number', await badge(), null);

  // The badge counts what /new can SHOW, never the rows on disk: a section
  // hides rows it cannot clear, and a badge over them could never go away.
  await seed({ 'bmb:favorites:guest': pending(L4), 'bmb:newmarks:guest': episodeRecord(L4), 'bmb:newmusic:guest': musicRecord(ALBUMS) });
  await go('/listen');
  await wait(2000);
  t.equal('rows on disk, but no resolved show and no artist followed: no badge', await badge(), null);

  // One resolved show with nothing new keeps the tabs on the page after the
  // follow goes; with nothing at all left, the empty card is right instead.
  await seed({ 'bmb:favorites:guest': favs([showOf('A')]), 'bmb:artists:guest': FOLLOW_PUB, 'bmb:newmusic:guest': musicRecord(ALBUMS) });
  await go('/listen');
  t.equal('an artist followed on this device, 2 albums: the badge says 2',
    await until(`${NEW_BADGE}?.textContent === '2'`, 10000), true);
  await go('/new');
  t.equal('...New lists them and clears the badge', [await until(`${NEW_BADGE} === null && document.querySelectorAll('[data-new-music] li').length === 2`, 10000), await halves()],
    [true, ['Episodes', 'Music · 2']]);
  t.ok('open the Music half', await openHalf('Music'));
  t.ok('Stop following the artist, on /new itself', await pressVisible(`/^Stop following ${PUB.title}$/`));
  t.equal('...the Music tab carries no count', await js(`[...document.querySelectorAll('[role="tab"]')].map((b) => b.textContent.trim())`), ['Episodes', 'Music']);
  t.ok('...and the half says how to get one back', /Follow an artist with ♡ ARTIST/.test(await panelText()));

  // Two accounts on one device, each with its own list. Nothing is fetched for
  // them: the relay holds every read, and the badge reads the device.
  await seed({
    ...signedIn(BOB),
    [`bmb:favorites:${BOB.npub}`]: favs(['A', 'B', 'C'].map(showOf)),
    [`bmb:newmarks:${BOB.npub}`]: episodeRecord(['A', 'B', 'C']),
    [`bmb:favorites:${ALICE.npub}`]: favs([PUB]),
    [`bmb:newmusic:${ALICE.npub}`]: musicRecord([album(1)]),
    'bmb:newmarks:guest': episodeRecord(L4),
  });
  await go('/listen');
  t.equal('signed in as one account: its own 3', await until(`document.querySelector('nav[aria-label="Main"] a[href="/new"] .bg-bolt')?.textContent === '3'`, 15000) && await badge(), '3');
  await js(`(() => { localStorage.setItem('bmb:npub', ${JSON.stringify(ALICE.npub)}); localStorage.setItem('e2e:pk', ${JSON.stringify(ALICE.pk)}); return 1; })()`);
  await go('/listen');
  t.equal('signed in as the other: its own 1', await until(`document.querySelector('nav[aria-label="Main"] a[href="/new"] .bg-bolt')?.textContent === '1'`, 15000) && await badge(), '1');
  // A look is per account, as the lists are.
  await go('/new');
  t.equal('...New opened as that account clears its badge', await until(`${NEW_BADGE} === null && document.querySelectorAll('[data-new-music] li').length === 1`, 15000), true);
  await js(`(() => { localStorage.setItem('bmb:npub', ${JSON.stringify(BOB.npub)}); localStorage.setItem('e2e:pk', ${JSON.stringify(BOB.pk)}); return 1; })()`);
  await go('/listen');
  t.equal('...the first account still shows its own 3', await until(`${NEW_BADGE}?.textContent === '3'`, 15000) && await badge(), '3');
}

// ---------------------------------------------------------------------------
if (runs(4)) {
  section('4. What is opened from New comes back to New');
  // ---------------------------------------------------------------------------
  // Catches the handoff losing its origin: the show page would say "back to
  // favorites" and return to the wrong page. An EPISODE opens its own page
  // first, whose back link goes to the show, as it did from /favorites; the
  // show page is where the origin is named. An ALBUM opens the show page.
  const backTo = (re) => `[...document.querySelectorAll('button,a')].find((x) => ${re}.test(x.textContent.trim()))`;
  await seed(GUEST_SIX);
  await go('/new');
  await until(`!!document.querySelector('#fav-new-list li')`, 20000);
  const opened = await js(`(() => {
    const li = [...document.querySelectorAll('#fav-new-list li')].find((x) => /Episode B/.test(x.textContent));
    const b = li && [...li.querySelectorAll('button')].find((x) => /Episode B/.test(x.textContent));
    b?.click(); return !!b; })()`);
  t.ok('open Episode B', opened);
  t.ok('...its page opens', await until(`location.pathname === '/' && !!${backTo('/^← back to episodes$/i')}`, 15000));
  await js(`${backTo('/^← back to episodes$/i')}?.click()`);
  const back = await until(`${backTo('/^← back to new$/')}?.textContent.trim()`, 15000);
  t.equal('...its show offers the way back to New', back, '← back to new');
  await js(`${backTo('/^← back to new$/')}?.click()`);
  t.equal('...and it lands on /new', await until(`location.pathname === '/new' && /^new\\.$/.test(document.querySelector('h1')?.textContent ?? '')`, 10000), true);

  // From a plain /new: the tab click is the only thing that says Music, so the
  // way back must land on the Music half again, not on Episodes.
  await go('/new');
  t.ok('open the Music half by its tab', await openHalf('Music'));
  await until(`!!document.querySelector('[data-new-music] li')`, 15000);
  const album = await js(`(() => {
    const b = [...document.querySelectorAll('[data-new-music] li button')].find((x) => /Layout Album 2/.test(x.textContent));
    b?.click(); return !!b; })()`);
  t.ok('open Layout Album 2 from the Music half', album);
  t.equal('...its page offers the way back to New', await until(`${backTo('/^← back to new$/')}?.textContent.trim()`, 15000), '← back to new');
  await js(`${backTo('/^← back to new$/')}?.click()`);
  t.equal('...back on /new, the Music half is open again',
    await until(`location.pathname === '/new' && document.querySelector('[role="tab"][aria-selected="true"]')?.textContent.trim().startsWith('Music')`, 10000), true);
  t.equal('...and the address says so', await js('location.search'), '?view=music');
  // The dock's New is a link to the plain /new: the same page, so nothing
  // remounts, and the half must follow the address, not only the first load.
  await js(`document.querySelector('nav[aria-label="Main"] a[href="/new"]')?.click(); true`);
  t.equal('a tap on the dock\'s New from the Music half opens the plain /new on Episodes',
    await until(`location.search === '' && document.querySelector('[role="tab"][aria-selected="true"]')?.textContent.trim().startsWith('Episodes')`, 10000), true);
  t.ok('...and Music again for the next check', await openHalf('Music'));
  t.ok('the Episodes tab takes the word out of the address', await openHalf('Episodes'));
  t.equal('...so a reload opens Episodes', await until(`location.search === ''`, 3000), true);
}

// ---------------------------------------------------------------------------
if (runs(5)) {
  section('5. New with nothing to check, and New while the read is held');
  // ---------------------------------------------------------------------------
  // Catches an empty card shown before the relay answered, a held read that
  // blanks a device's own lists, and an empty page with no way on.
  await seed({});
  await go('/new');
  t.ok('signed out, no favorites: it says so', await until(`/Nothing to check yet\\./.test(document.body.innerText)`, 10000));
  t.equal('...and offers a way home', await js(`(() => { const a = [...document.querySelectorAll('main a')].find((x) => /FIND SOMETHING TO PLAY/.test(x.textContent)); return a ? a.getAttribute('href') : null; })()`), '/');

  await seed(signedIn(ALICE));
  await go('/new');
  await wait(3000);
  t.ok('signed in, nothing on the device, the read held: it waits', /loading your favorites…/.test(await js('document.body.innerText')));
  t.equal('...and does not claim there is nothing', /Nothing to check yet/.test(await js('document.body.innerText')), false);

  await seed({ ...signedIn(ALICE), [`bmb:favorites:${ALICE.npub}`]: favs(L4.map(showOf)), [`bmb:newmarks:${ALICE.npub}`]: episodeRecord(L4) });
  await go('/new');
  // At the same 3 s as above, where the empty case proved the read still held:
  // the relay read gives up later and goes 'degraded', and a list that shows
  // only then is the regression this pins.
  await wait(3000);
  t.equal('signed in, favorites on the device, the read held: the list shows anyway',
    await js(`document.querySelectorAll('#fav-new-list li').length`), 4);
  t.equal('...with no loading line', /loading your favorites…/.test(await js('document.body.innerText')), false);

  // Favorites that Podcast Index has not resolved are still favorites: no
  // empty card and no "favorite a show" over a library that has 4.
  await seed({ 'bmb:favorites:guest': pending(L4) });
  await go('/new');
  await wait(2000);
  const unresolved = await js('document.body.innerText');
  t.equal('signed out, 4 favorites not resolved: no "Nothing to check yet"', /Nothing to check yet/.test(unresolved), false);
  t.equal('...and no "Favorite a show"', /Favorite a show/.test(unresolved), false);
  t.ok('...the Episodes half says there is nothing to show yet', /No new episodes to show yet\./.test(await panelText()));

  // A half with nothing of its own while the read is held waits, as the page does.
  await seed({ ...signedIn(ALICE), [`bmb:artists:${ALICE.npub}`]: FOLLOW_PUB });
  await go('/new');
  await wait(3000);
  const held = await panelText();
  t.ok('signed in, one artist followed, the read held: the Episodes half waits', /loading your favorites…/.test(held));
  t.equal('...and does not say "Favorite a show"', /Favorite a show/.test(held), false);

  // A playlist maker is not an artist: the Music half must not go blank.
  await seed({ 'bmb:favorites:guest': favs([PUB]), 'bmb:newmusic:guest': { ...musicRecord([]), makers: [PUB.podcastGuid] } });
  await go('/new');
  t.ok('signed out, the only publisher is a playlist maker: open Music', await openHalf('Music'));
  await wait(1000);
  t.ok('...the half says how to follow an artist', /Follow an artist with ♡ ARTIST/.test(await panelText()));
}

// ---------------------------------------------------------------------------
if (runs(6)) {
  section('6. The Library switch, and what stayed where it was');
  // ---------------------------------------------------------------------------
  // Catches a Library page without the switch, the wrong half marked current,
  // the new lists left behind on /favorites, and Home losing its playlists.
  await seed(GUEST_SIX);
  for (const [path, want] of [['/favorites', 'Favorites'], ['/downloads', 'Downloaded'], ['/playlists', 'Playlists']]) {
    await go(path);
    t.equal(`${path}: the switch, with ${want} current`, [
      await js(`[...document.querySelectorAll('nav[aria-label="Library"] a')].map((a) => [a.textContent.trim(), a.getAttribute('href')])`),
      await libraryCurrent(),
    ], [[['Favorites', '/favorites'], ['Downloaded', '/downloads'], ['Playlists', '/playlists']], want]);
  }
  await go('/favorites');
  await wait(1500);
  // On these pages `main li` is the rows, and e2e:favorites counts them so.
  t.equal('the switch adds nothing to the page\'s `main li` rows', await js(`document.querySelectorAll('nav[aria-label="Library"] li').length`), 0);
  t.equal('/favorites holds no new-episodes or new-music list', await js(`!!document.querySelector('#fav-new-list, [data-new-music]')`), false);
  await go('/');
  t.ok('Home keeps its ♫ Music playlists section', await until(`[...document.querySelectorAll('main h2, main h3, main button, main a')].some((x) => /♫\\s*Music playlists/.test(x.textContent))`, 15000));
}

// ---------------------------------------------------------------------------
if (runs(7)) {
  section('7. 390px: nothing overflows, and every target is at least 24 by 24');
  // ---------------------------------------------------------------------------
  // WCAG 2.5.8. A tab or switch link under 24px is a miss a thumb pays for.
  await seed(GUEST_SIX);
  for (const path of ['/', '/new', '/listen', '/favorites', '/downloads', '/playlists']) {
    await go(path);
    await wait(800);
    const m = await js(`(() => {
      const de = document.documentElement;
      const small = [...document.querySelectorAll('nav[aria-label="Main"] a, nav[aria-label="Library"] a, [role="tab"]')]
        .map((e) => { const r = e.getBoundingClientRect(); return [e.textContent.trim().slice(0, 20), Math.round(r.width), Math.round(r.height)]; })
        .filter(([, w, h]) => w < 24 || h < 24);
      return { over: de.scrollWidth > de.clientWidth, small };
    })()`);
    t.equal(`${path}: no sideways scroll, no small target`, m, { over: false, small: [] });
  }

  // 320px, the narrowest phone still in use: the five dock labels and the
  // three Library labels must all be whole on screen. The switch scrolls
  // sideways when it must, but a cut "PLAYLIS" at rest is a label nobody reads.
  await send('Emulation.setDeviceMetricsOverride', { width: 320, height: 640, deviceScaleFactor: 3, mobile: true });
  for (const path of ['/new', '/favorites', '/downloads', '/playlists']) {
    await go(path);
    await wait(800);
    const m = await js(`(() => {
      const de = document.documentElement;
      // The dock label is a link's second child; the last is the sr-only count.
      const labels = [...document.querySelectorAll('nav[aria-label="Main"] a')].map((a) => a.children[1]).filter(Boolean);
      const cut = [...labels, ...document.querySelectorAll('nav[aria-label="Library"] a, [role="tab"]')]
        .filter((e) => { const r = e.getBoundingClientRect(); return r.left < -0.5 || r.right > de.clientWidth + 0.5 || e.scrollWidth > e.clientWidth + 1; })
        .map((e) => e.textContent.trim());
      return { over: de.scrollWidth > de.clientWidth, cut };
    })()`);
    t.equal(`320px ${path}: no sideways scroll, every label whole`, m, { over: false, cut: [] });
  }
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
}

// ---------------------------------------------------------------------------
if (runs(8)) {
  section('8. Offline: the Library tab opens Downloaded, and /favorites has its own document');
  // ---------------------------------------------------------------------------
  // Catches '/favorites' dropped from the worker's precache list (a direct
  // load offline would land on the home shell, with no switch) and a Library
  // tab that keeps pointing at /favorites with the network gone.
  if (!OFFLINE) {
    console.log('  NOT RUN: needs a production build. Run `npm run build && npm start`, then pass --offline.');
  } else {
    // A fresh origin, the proxy's: only `/` is ever loaded online there, so
    // every other document the worker can give back offline is one it
    // PRECACHED.
    await send('Page.navigate', { url: `${OFFLINE_APP}/` });
    await until(`document.readyState === "complete" && !!document.querySelector('nav[aria-label="Main"] a')`, 30000);
    const ready = await until(`(async () => {
      await navigator.serviceWorker.ready;
      for (const n of await caches.keys()) {
        if (!n.startsWith('bmb-sw-pages-')) continue;
        if (await (await caches.open(n)).match('/favorites')) return true;
      }
      return false; })()`, 30000);
    t.ok('the worker installed and kept a /favorites document', ready);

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

    // The page's emulation sets `navigator.onLine`, which the Library tab
    // reads; the cut proxy is what makes the worker's own requests fail.
    await send('Network.enable');
    await send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
    cutNetwork(true);
    t.equal('the network is gone for the worker too: a request it never cached fails',
      await js(`fetch('/privacy?offline-probe=' + Date.now()).then((r) => r.status, () => 'failed')`), 'failed');
    t.equal('offline, the Library tab points at /downloads',
      await until(`document.querySelector('nav[aria-label="Main"] a:last-child')?.getAttribute('href') === '/downloads'`, 5000), true);
    await js(`document.querySelector('nav[aria-label="Main"] a:last-child')?.click(); true`);
    await wait(5000);
    t.equal('...and a tap opens Downloads with Downloaded current',
      [await js('location.pathname'), await libraryCurrent()], ['/downloads', 'Downloaded']);

    await send('Page.navigate', { url: `${OFFLINE_APP}/favorites` });
    await wait(6000);
    t.equal('a direct load of /favorites offline opens its own page, with the switch',
      [await js('location.pathname'), await libraryCurrent()], ['/favorites', 'Favorites']);
    await js(`[...document.querySelectorAll('nav[aria-label="Library"] a')].find((a) => a.getAttribute('href') === '/downloads')?.click(); true`);
    await wait(5000);
    t.equal('...and Downloaded opens /downloads from there',
      [await js('location.pathname'), await libraryCurrent()], ['/downloads', 'Downloaded']);

    // A captive portal: the browser says it is ONLINE (`navigator.onLine` is
    // true), so the Library tab still points at /favorites, and every request
    // fails. The tap must still reach the precached /favorites document, and
    // Downloaded must be one more tap.
    await send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    await send('Page.navigate', { url: `${OFFLINE_APP}/` });
    await wait(6000);
    t.equal('a captive portal: online to the browser, no request gets through',
      [await js('navigator.onLine'), await js(`fetch('/privacy?portal-probe=' + Date.now()).then((r) => r.status, () => 'failed')`)], [true, 'failed']);
    t.equal('...the Library tab points at /favorites',
      await until(`document.querySelector('nav[aria-label="Main"] a:last-child')?.getAttribute('href') === '/favorites'`, 5000), true);
    await js(`document.querySelector('nav[aria-label="Main"] a:last-child')?.click(); true`);
    t.equal('...a tap still opens /favorites, with the switch',
      await until(`location.pathname === '/favorites' && document.querySelector('nav[aria-label="Library"] a[aria-current="page"]')?.textContent?.trim() === 'Favorites'`, 15000), true);
    await js(`[...document.querySelectorAll('nav[aria-label="Library"] a')].find((a) => a.getAttribute('href') === '/downloads')?.click(); true`);
    t.equal('...and Downloaded is one more tap',
      await until(`location.pathname === '/downloads' && document.querySelector('nav[aria-label="Library"] a[aria-current="page"]')?.textContent?.trim() === 'Downloaded'`, 15000), true);
    cutNetwork(false);
  }
}

// ---------------------------------------------------------------------------
if (runs(9)) {
  section('9. New shows every row: no page of 12, no SHOW MORE');
  // ---------------------------------------------------------------------------
  // Chad, 2026-12-05, after a sign-in showed 35 new episodes: "it might as well
  // just load the whole list since that's on one page now." Catches a page cap
  // put back on either half.
  const L14 = 'ABCDEFGHIJKLMN'.split('');
  const A14 = Array.from({ length: 14 }, (_, k) => album(k + 1));
  await seed({ 'bmb:favorites:guest': favs([...L14.map(showOf), PUB]), 'bmb:newmarks:guest': episodeRecord(L14), 'bmb:newmusic:guest': musicRecord(A14) });
  await go('/new');
  t.equal('Episodes: all 14 rows', await until(`document.querySelectorAll('#fav-new-list li').length === 14`, 20000), true);
  t.equal('Music: all 14 rows', await until(`document.querySelectorAll('[data-new-music] li').length === 14`, 20000), true);
  t.equal('no SHOW MORE on either half', await js(`[...document.querySelectorAll('button')].some((b) => /^SHOW MORE/.test(b.textContent.trim()))`), false);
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
