// e2e for adding a WHOLE ALBUM to a playlist (Chad, 2026-12-03: "i want to be able to
// add an entire album to a playlist"): "+ ALBUM TO PLAYLIST" on the album page
// (components/community/save-to-playlist.tsx) and "+ ADD ALL" in the maker's Add songs
// search (components/community/add-songs-sheet.tsx).
//
//   NEXT_PUBLIC_COMMUNITY_PLAYLISTS=on npx next dev -p 5123 -H 127.0.0.1
//   APP_URL=http://127.0.0.1:5123 npm run e2e:addalbum      (E2E_SHOTS=<folder> saves pictures)
//
// EVERY /api/* ANSWER COMES FROM THIS FILE (CDP Fetch), because no live feed is sure to
// have a song with no guid, a dead file, 510 songs or a closed host. Nothing is
// published: every non-GET request is recorded and must be zero, and no WebSocket but
// this server's own may open, so no relay is asked or told anything.
//
// What it pins:
//  - the NEW and DEMU tabs (Chad, 2026-12-20): one list request each, at the first visit;
//    a single goes in with one press; the filter, the place and the opened album are kept
//  - the songs land in ALBUM order, at the end, also with the page's order reversed
//  - ONE write of the draft per add (localStorage writes are counted), never one per song
//  - a song already there is skipped and counted; a song that cannot go in is named
//  - all or nothing: no room, or a browser that refuses the write, changes nothing
//    (the in-memory copy `safeSet` keeps after a refused write included)
//  - the maker with the same draft open in another tab keeps every song
//  - no control for a podcast show, a playlist or a one-song page

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { generateSecretKey, getPublicKey, nip19 } from 'nostr-tools';
import { SEEN_WHATS_NEW, checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { localAppUrl } from './local-target.mjs';

const APP = localAppUrl('http://127.0.0.1:5123');
await requireApp(APP, `Nothing is serving ${APP}. Start it with NEXT_PUBLIC_COMMUNITY_PLAYLISTS=on.`);
if ((await fetch(`${APP}/playlists/make`)).status !== 200) {
  console.error(`${APP}/playlists/make is off: start the server with NEXT_PUBLIC_COMMUNITY_PLAYLISTS=on.`);
  process.exit(2);
}
const t = checker();
const b = await launchChrome({ name: `addalbum-${process.env.CLAUDE_CODE_SESSION_ID || 'local'}`, args: ['--disable-gpu'] });

// ---- the albums ---------------------------------------------------------------
const FEED = (n) => `feed0000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const song = (feed, n, over = {}) => ({
  id: feed * 1000 + n, guid: `a${feed}-s${n}`, title: `Song ${n}`, enclosureUrl: `https://audio.example.invalid/${feed}/${n}.mp3`,
  duration: 180, datePublished: 1700000000 + n, feedId: feed, podcastGuid: FEED(feed), episode: n, season: 1, ...over,
});
const many = (feed, count) => Array.from({ length: count }, (_, i) => song(feed, i + 1));
const pod = (feed, title, over = {}) => ({
  id: feed, title, author: 'The Band', url: `https://feeds.example.invalid/${feed}.xml`, podcastGuid: FEED(feed),
  medium: 'music', image: `https://art.example.invalid/${feed}.jpg`, ...over,
});
const ALBUMS = {
  101: { podcast: pod(101, 'Nine Lives'), episodes: [...many(101, 9), song(101, 99, { title: 'Live now', liveStatus: 'pending', liveStartTime: 1900000000 })] },
  102: {
    podcast: pod(102, 'A very long album title that has to be cut off on a phone screen'),
    episodes: [
      song(102, 1), song(102, 2, { guid: undefined, title: 'No ID song' }),
      song(102, 3, { title: 'Dead file song', enclosureUrl: 'https://audio.example.invalid/gone.mp3' }),
      song(102, 4, { title: 'Closed host song', enclosureUrl: 'https://media.rssblue.com/x/4.mp3' }),
      song(102, 5, { title: 'Long ID song', guid: 'x'.repeat(2100) }), song(102, 6), song(102, 6, { id: 999, title: 'Song 6 again' }),
    ],
  },
  103: { podcast: pod(103, 'No Guid', { podcastGuid: undefined }), episodes: many(103, 4).map((e) => ({ ...e, podcastGuid: undefined })) },
  104: { podcast: pod(104, 'One Song'), episodes: many(104, 1) },
  105: { podcast: pod(105, 'Too Long'), episodes: many(105, 510) },
  106: { podcast: pod(106, 'A Podcast', { medium: 'podcast' }), episodes: many(106, 3) },
  107: { podcast: pod(107, 'Cut Off'), episodes: many(107, 3), truncated: true },
  // Song 2 is a row read from the feed (a negative id), newer than Podcast Index's copy.
  108: { podcast: pod(108, 'New Song'), episodes: many(108, 3).map((e) => (e.episode === 2 ? { ...e, id: -e.id } : e)) },
  // Not in Podcast Index at all: a preview record, which never carries a feed guid.
  110: { podcast: pod(110, 'Not In Index', { isPreview: true, podcastGuid: undefined }), episodes: many(110, 3).map((e) => ({ ...e, podcastGuid: undefined, id: -e.id })) },
  109: { podcast: pod(109, 'Forty'), episodes: many(109, 40) },
  111: { podcast: pod(111, 'Big One'), episodes: many(111, 150) },
  // What a hostile feed can carry: text with no limit, and an item named like an object's prototype.
  112: { podcast: pod(112, 'Hostile', { author: 'A'.repeat(5000) }), episodes: many(112, 2).map((e) => ({
    ...e, title: `${e.title} ${'x'.repeat(5000)}`, image: `https://img.example.invalid/${'y'.repeat(5000)}`, ...(e.episode === 2 ? { guid: '__proto__' } : {}) })) },
};
const byGuid = (g) => Object.values(ALBUMS).find((a) => a.podcast.podcastGuid === g);

// ---- the stubbed store ---------------------------------------------------------
const STUB_ID = 'e2e00000-0000-4000-8000-0000000000a1';
const store = { owner: null };
const storedSongs = Array.from({ length: 10 }, (_, i) => ({ feedGuid: `stub-feed-${i}`, itemGuid: `stub-item-${i}` }));
const summary = () => ({
  id: STUB_ID, title: 'Stub published', description: '', feedUrl: `https://www.boostmebuddy.com/feeds/playlists/${STUB_ID}.xml`,
  podcastGuid: 'e2e00000-0000-4000-8000-0000000000b2', ownerPubkey: store.owner, ownerNpub: 'npub1stub', ownerName: null,
  coverUrl: '', songCount: storedSongs.length, createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
});

const writes = [];
// The one PUBLISH of section 11: held here until the test answers it, never sent.
const held = { post: null };
let probeDelay = 0;
let probes = 0;
// While true, `/api/episode-by-guid` never answers.
let lookupHangs = false;
// The NEW and DEMU lists: albums of this file among 40 fillers, the newest first. The
// routes send no particular order, so the list goes out the wrong way round.
const listed = { new: 0, demu: 0, demuFails: true };
const NOW_S = Math.floor(Date.now() / 1000);
const rosterRow = (feed, daysAgo, over = {}) => ({ ...ALBUMS[feed].podcast, episodeCount: ALBUMS[feed].episodes.length, newestItemPubdate: NOW_S - daysAgo * 86400, ...over });
for (let i = 0; i < 40; i++) ALBUMS[200 + i] = { podcast: pod(200 + i, `Filler ${i}`, { author: 'Filler Band' }), episodes: many(200 + i, 2) };
const NEW_LIST = [
  ...Array.from({ length: 40 }, (_, i) => rosterRow(200 + i, 10 + i)),
  rosterRow(102, 3), rosterRow(101, 2), rosterRow(104, 1),
];
const DEMU_LIST = [rosterRow(107, 400), rosterRow(101, 2)];
function answer(url) {
  const u = new URL(url);
  const p = u.pathname;
  const q = u.searchParams;
  if (p === '/api/feed') {
    const a = ALBUMS[q.get('id')] ?? Object.values(ALBUMS).find((x) => x.podcast.url === q.get('url'));
    return a ? [200, { podcast: a.podcast, episodes: a.episodes, truncated: !!a.truncated }] : [404, { error: 'not found' }];
  }
  if (p === '/api/by-guid') { const a = byGuid(q.get('guid')); return a ? [200, { podcast: a.podcast }] : [404, { error: 'not found' }]; }
  if (p === '/api/search') {
    const term = (q.get('q') || '').toLowerCase();
    const feeds = Object.values(ALBUMS).map((a) => a.podcast).filter((x) => term === 'all' || x.title.toLowerCase().includes(term));
    return [200, { feeds, total: feeds.length, type: 'music' }];
  }
  if (p === '/api/new-music') { listed.new += 1; return [200, { answered: true, albums: NEW_LIST }]; }
  // The first answer is "not loaded": the tab must say so, never show an empty list.
  if (p === '/api/demu') { listed.demu += 1; return [200, listed.demuFails ? { answered: false, albums: [] } : { answered: true, albums: DEMU_LIST }]; }
  if (p === '/api/audio-probe') { probes += 1; return [200, { status: q.get('url').includes('gone') ? 404 : 206 }]; }
  if (p === '/api/episode-by-guid') return q.get('itemGuid') === 'a108-s2' ? [404, { error: 'not found' }] : [200, { episode: song(108, 1) }];
  if (p === '/api/community-playlists' && q.get('owner')) {
    // One owner, the first that asks: a playlist two keys both own does not exist.
    // The all-zero key only asks whether the store is there: nobody's.
    if (/^0+$/.test(q.get('owner'))) return [200, { playlists: [] }];
    store.owner ??= q.get('owner');
    return [200, { playlists: store.owner === q.get('owner') ? [summary()] : [] }];
  }
  if (p === '/api/community-playlists') return [200, { playlists: [] }];
  if (p === `/api/community-playlists/${STUB_ID}`) return [200, { playlist: {
    id: STUB_ID, title: 'Stub published', description: '', ownerName: '', artUrl: null, songs: storedSongs,
    ownerPubkey: store.owner, createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z' } }];
  return [200, {}];
}
const PIC = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="160" height="160"><rect width="160" height="160" fill="#3c7ad8"/></svg>').toString('base64');

const PHONE = { width: 390, height: 844, deviceScaleFactor: 3, mobile: true };
const DESKTOP = { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false };
const errors = [];
async function setup(tab, { signedInAs = null } = {}) {
  for (const d of ['Page', 'Runtime', 'Network']) await tab.send(`${d}.enable`);
  await tab.send('Page.addScriptToEvaluateOnNewDocument', { source: SEEN_WHATS_NEW });
  await tab.send('Emulation.setDeviceMetricsOverride', PHONE);
  tab.on((m) => {
    if (m.method === 'Runtime.exceptionThrown') errors.push((m.params.exceptionDetails?.exception?.description ?? '').slice(0, 200));
    const r = m.method === 'Network.requestWillBeSent' ? m.params.request : null;
    // `/__nextjs_`: the dev server's own error overlay, about a socket the fence refused.
    if (r && !['GET', 'HEAD', 'OPTIONS'].includes(r.method) && !r.url.startsWith(`${APP}/__nextjs_`)) writes.push(`${r.method} ${r.url}`);
  });
  // No socket but the dev server's own (HMR): nothing reaches a relay. The draft's
  // writes are counted, and refused while `__refuse` is set, as a full disk refuses.
  await tab.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
    const Real = window.WebSocket;
    window.WebSocket = new Proxy(Real, { construct(T, a) {
      if (new URL(a[0], location.href).host === location.host) return new T(...a);
      window.__refused = (window.__refused || 0) + 1;
      const dead = new EventTarget(); dead.readyState = 3; dead.send = () => {}; dead.close = () => {};
      setTimeout(() => { const e = new Event('error'); dead.onerror?.(e); dead.dispatchEvent(e); const c = new Event('close'); dead.onclose?.(c); dead.dispatchEvent(c); }, 0);
      return dead;
    } });
    const set = Storage.prototype.setItem;
    window.__draftWrites = [];
    Storage.prototype.setItem = function (k, v) {
      if (String(k).startsWith('bmb:playlist_draft')) {
        if (window.__refuse) throw new DOMException('full', 'QuotaExceededError');
        window.__draftWrites.push(k);
      }
      return set.call(this, k, v);
    };
    ${signedInAs ? `window.nostr = { getPublicKey: async () => ${JSON.stringify(signedInAs)}, signEvent: () => new Promise(() => {}) };` : ''}
  })();` });
  await tab.send('Fetch.enable', { patterns: [{ urlPattern: '*/api/*', requestStage: 'Request' }, { urlPattern: '*example.invalid*', requestStage: 'Request' }] });
  tab.on(async (m) => {
    if (m.method !== 'Fetch.requestPaused') return;
    const { requestId, request } = m.params;
    if (request.url.includes('example.invalid') && !request.url.includes('/api/audio-probe') || request.url.includes('/api/art')) {
      return void tab.send('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders: [{ name: 'content-type', value: 'image/svg+xml' }], body: PIC }).catch(() => {});
    }
    if (request.method === 'POST' && new URL(request.url).pathname === '/api/community-playlists') { held.post = { tab, requestId }; return; }
    if (lookupHangs && request.url.includes('/api/episode-by-guid')) return;
    const [code, body] = answer(request.url);
    if (request.url.includes('/api/audio-probe') && probeDelay) await wait(probeDelay);
    await tab.send('Fetch.fulfillRequest', {
      requestId, responseCode: code, responseHeaders: [{ name: 'Content-Type', value: 'application/json' }, { name: 'Cache-Control', value: 'no-store' }],
      body: Buffer.from(JSON.stringify(body)).toString('base64'),
    }).catch(() => {});
  });
}

// ---- helpers --------------------------------------------------------------------
const key = (slot, owner = 'guest') => `bmb:playlist_draft:${owner}${slot ? `:${slot}` : ''}`;
const read = async (tab, slot, owner) => JSON.parse(await tab.js(`localStorage.getItem(${JSON.stringify(key(slot, owner))}) || 'null'`));
const guids = (d) => (d?.draft?.songs ?? []).map((s) => s.itemGuid);
const ids = (feed, from, to) => Array.from({ length: to - from + 1 }, (_, i) => `a${feed}-s${from + i}`);
const draft = (title, songs = []) => JSON.stringify({
  draft: { title, description: '', ownerName: '', artUrl: null, songs }, editingId: null, expectedUpdatedAt: null,
  labels: Object.fromEntries(songs.map((s) => [s.itemGuid, { title: `Seed ${s.itemGuid}` }])), createdAt: Date.now(),
});
const seed = (tab, slot, title, songs, owner) => tab.js(`(localStorage.setItem(${JSON.stringify(key(slot, owner))}, ${JSON.stringify(draft(title, songs))}), 1)`);
const filler = (n) => Array.from({ length: n }, (_, i) => ({ feedGuid: 'fill', itemGuid: `fill-${i}` }));
const overflow = (tab) => tab.js(`document.documentElement.scrollWidth - document.documentElement.clientWidth`);
const SHEET = `[...document.querySelectorAll('[role="dialog"]')].at(-1)`;
const text = (tab) => tab.js(`${SHEET}?.innerText ?? ''`);
async function press(tab, sel) {
  if (!await tab.until(`!!document.querySelector(${JSON.stringify(sel)})`, 20000)) throw new Error(`no ${sel}`);
  await tab.js(`document.querySelector(${JSON.stringify(sel)}).click()`);
}
const size = (tab, sel) => tab.js(`(() => { const r = document.querySelector(${JSON.stringify(sel)})?.getBoundingClientRect(); return r ? { w: Math.round(r.width), h: Math.round(r.height), left: Math.round(r.left), right: Math.round(r.right) } : null; })()`);
/** Controls inside the open dialog (or `root`) smaller than 24 x 24. */
const small = (tab, root = SHEET) => tab.js(`[...(${root}?.querySelectorAll('button, a[href]') ?? [])].filter((e) => !e.classList.contains('btn-inline'))
  .map((e) => { const r = e.getBoundingClientRect(); return [(e.getAttribute('aria-label') || e.textContent).trim().slice(0, 30), Math.round(r.width), Math.round(r.height)]; })
  .filter(([, w, h]) => w > 0 && (w < 24 || h < 24))`);
async function escape(tab) {
  await tab.send('Page.bringToFront');
  for (let i = 0; i < 6 && await tab.js(`!!document.querySelector('[role="dialog"]')`); i++) {
    await tab.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await tab.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await wait(300);
  }
}
async function shot(tab, name) {
  if (!process.env.E2E_SHOTS) return;
  mkdirSync(process.env.E2E_SHOTS, { recursive: true });
  await tab.js(`(() => { const st = document.createElement('style'); st.textContent = 'nextjs-portal { display: none !important; }'; document.head.appendChild(st); return 1; })()`);
  await wait(300);
  const s = await tab.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(process.env.E2E_SHOTS, `${name}.png`), Buffer.from(s.result?.data ?? '', 'base64'));
}
const metrics = (tab, m) => tab.send('Emulation.setDeviceMetricsOverride', m);
const ALBUM_BTN = '[data-save-album]';
async function openAlbum(tab, feed) {
  // Some albums here have no feed guid: the page opens by feed id.
  await tab.send('Page.navigate', { url: `${APP}/?feed=${feed}` });
  if (!await tab.until(`[...document.querySelectorAll('h2')].some((h) => h.textContent.trim() === ${JSON.stringify(ALBUMS[feed].podcast.title)}) && document.querySelectorAll('main li').length > 0`, 40000)) throw new Error(`album ${feed} never opened`);
  await wait(300);
}
async function openSheet(tab) {
  await tab.send('Page.bringToFront');
  await press(tab, ALBUM_BTN);
  if (!await tab.until(`!!${SHEET}`, 10000)) throw new Error('the sheet never opened');
  await wait(300);
}
const ROW = (title) => `[...document.querySelectorAll('[role="dialog"] li')].find((l) => l.querySelector('p')?.textContent === ${JSON.stringify(title)})`;
const rowText = (tab, title) => tab.js(`${ROW(title)}?.innerText ?? null`);
/** Press + ADD on a playlist row and wait for its outcome. */
async function addTo(tab, title) {
  if (!await tab.until(`!!${ROW(title)}?.querySelector('button')`, 15000)) throw new Error(`no row ${title}`);
  await tab.js(`${ROW(title)}.querySelector('button').click()`);
  await tab.until(`/Added |Nothing added|Not saved|No song/.test(${ROW(title)}?.querySelector('[role=status]')?.textContent ?? '')`, 30000);
  return tab.js(`${ROW(title)}?.querySelector('[role=status]')?.textContent ?? ''`);
}
async function typeIn(tab, sel, value) {
  await tab.js(`(() => { const i = document.querySelector(${JSON.stringify(sel)}); i.focus(); i.setSelectionRange?.(i.value.length, i.value.length); return 1; })()`);
  await tab.send('Input.insertText', { text: value });
}
const makerSongs = (tab) => tab.js(`[...document.querySelectorAll('[data-songs-panel] p')].map((x) => x.textContent).find((x) => /^\\d+ songs?$/.test(x || '')) ?? null`);
const panelTitles = (tab) => tab.js(`[...document.querySelectorAll('[data-song-row]')].map((r) => r.querySelector('p.text-sm')?.textContent)`);

try {
  const A = b.page;
  await setup(A);

  // ---- 1. the album page ---------------------------------------------------------
  console.log('\n1. album page: a new playlist holding the whole album, in album order');
  await A.send('Page.navigate', { url: `${APP}/privacy` });
  await A.until(`document.readyState === 'complete'`, 30000);
  await A.js(`(localStorage.clear(), 1)`);
  await openAlbum(A, 101);
  t.ok('+ ALBUM TO PLAYLIST is on the album page', await A.until(`!!document.querySelector('${ALBUM_BTN}')`, 15000));
  const box = await size(A, ALBUM_BTN);
  t.ok('phone: at least 24 x 24, inside the screen', !!box && box.w >= 24 && box.h >= 24 && box.left >= 0 && box.right <= 390, JSON.stringify(box));
  t.equal('phone: no sideways scroll', await overflow(A), 0);
  await A.js(`(document.querySelector('${ALBUM_BTN}').scrollIntoView({ block: 'center' }), 1)`); await wait(200);
  await shot(A, 'album-page-phone');
  // The page's order toggle, so the rows read 9..1.
  await A.js(`([...document.querySelectorAll('button')].find((x) => /newest first|oldest first/.test(x.textContent))?.click(), 1)`);
  await wait(400);
  await openSheet(A);
  const head = await text(A);
  t.ok('the sheet names the album and its 9 songs (the live item is not one)', head.replace(/\s+/g, ' ').includes('Nine Lives · 9 songs'), head.slice(0, 120));
  t.equal('phone: the sheet does not scroll sideways', await overflow(A), 0);
  await press(A, '[data-new-playlist]');
  await A.until(`!!${SHEET}.querySelector('input')`, 5000);
  await typeIn(A, '[role="dialog"] input', 'Road trip');
  await A.js(`(window.__draftWrites = [], [...${SHEET}.querySelectorAll('button')].find((x) => x.textContent.trim() === 'CREATE').click(), 1)`);
  t.ok('CREATE: the row says Added 9 songs', await A.until(`${ROW('Road trip')}?.innerText.includes('Added 9 songs')`, 20000), await text(A));
  await shot(A, 'album-sheet-added-phone');
  const slot = await A.js(`Object.keys(localStorage).find((k) => k.startsWith('bmb:playlist_draft:guest:new-'))?.split(':').pop()`);
  const made = await read(A, slot);
  t.equal('the draft holds the 9 songs in ALBUM order', guids(made), ids(101, 1, 9));
  t.equal('one write of the draft, not nine', await A.js(`window.__draftWrites.length`), 1);
  t.equal('each song has its name and the band', made.labels['a101-s3'], { title: 'Song 3', artist: 'The Band', image: 'https://art.example.invalid/101.jpg' });
  t.equal('only the two ids are stored for a song', made.draft.songs[0], { feedGuid: FEED(101), itemGuid: 'a101-s1' });
  t.equal('every control in the sheet is at least 24 x 24', await small(A), []);
  await escape(A);

  console.log('\n2. songs already there are skipped and counted');
  await openSheet(A);
  t.equal('the same album again', await addTo(A, 'Road trip'), 'Nothing added: all 9 songs were already there');
  await escape(A);
  await seed(A, 'new-two', 'Has two', [{ feedGuid: FEED(101), itemGuid: 'a101-s4' }, { feedGuid: 'other', itemGuid: 'a101-s5' }]);
  await openSheet(A);
  const t2 = await addTo(A, 'Has two');
  t.equal('one was already there (the same item id under ANOTHER feed is another song)', t2, '✓ Added 8 songs, 1 was already there');
  t.equal('the new songs follow the ones that were there, in album order', guids(await read(A, 'new-two')), ['a101-s4', 'a101-s5', ...ids(101, 1, 3), ...ids(101, 5, 9)]);
  await escape(A);

  // ---- 3. all or nothing -----------------------------------------------------------
  console.log('\n3. all or nothing: no room, and a browser that refuses the write');
  await seed(A, 'new-full', 'Nearly full', filler(495));
  await openSheet(A);
  t.equal('no room: says why', await addTo(A, 'Nearly full'), 'Nothing added: a playlist holds up to 500 songs. This one has room for 5, and the album has 9');
  t.equal('no room: nothing went in', guids(await read(A, 'new-full')).length, 495);
  await escape(A);
  await seed(A, 'new-edge', 'Just fits', filler(491));
  await openSheet(A);
  t.equal('room for exactly 9', await addTo(A, 'Just fits'), '✓ Added 9 songs');
  t.equal('500 songs', guids(await read(A, 'new-edge')).length, 500);
  await escape(A);
  await seed(A, 'new-refuse', 'Refused', filler(1));
  await openSheet(A);
  await A.js(`(window.__refuse = true, 1)`);
  t.equal('a refused write: says so', await addTo(A, 'Refused'), 'Not saved: this browser refused to store it');
  t.equal('a refused write: the draft on disk is as it was', guids(await read(A, 'new-refuse')).length, 1);
  await escape(A);
  await openSheet(A);
  t.ok('and in memory: the list still says 1 song', (await rowText(A, 'Refused'))?.includes('1 of 10 songs'), await rowText(A, 'Refused'));
  await press(A, '[data-new-playlist]');
  await A.until(`!!${SHEET}.querySelector('input')`, 5000);
  await typeIn(A, '[role="dialog"] input', 'Never stored');
  await A.js(`([...${SHEET}.querySelectorAll('button')].find((x) => x.textContent.trim() === 'CREATE').click(), 1)`);
  t.ok('a refused CREATE: says so', await A.until(`${SHEET}.innerText.includes('Not saved: this browser refused to store it')`, 15000));
  await A.js(`(window.__refuse = false, 1)`);
  t.equal('a refused CREATE: no such playlist', await A.js(`Object.values(localStorage).some((v) => v.includes('Never stored'))`), false);
  await escape(A);
  await openSheet(A);
  t.equal('a refused CREATE: not in the list either', await rowText(A, 'Never stored'), null);
  await escape(A);

  // ---- 4. songs that cannot go in ----------------------------------------------------
  console.log('\n4. songs that cannot go in are named');
  await openAlbum(A, 102);
  await seed(A, 'new-mixed', 'Mixed', []);
  await seed(A, 'new-mixed', 'Mixed', [{ feedGuid: 's', itemGuid: 's' }]);
  await openSheet(A);
  let s4 = await text(A);
  t.ok('before the check: the two with no usable ID are named', s4.includes('2 songs cannot go in a playlist') && s4.includes('No ID song: The song has no ID.') && s4.includes('Long ID song: The song has an ID that is too long.'), s4);
  t.equal('the rest goes in (a song listed twice goes in once)', await addTo(A, 'Mixed'), '✓ Added 2 songs');
  s4 = await text(A);
  t.ok('after the check: four named, three shown and "and 1 more"', s4.includes('4 songs cannot go in a playlist') && s4.includes('and 1 more'), s4);
  t.equal('the draft holds songs 1 and 6', guids(await read(A, 'new-mixed')), ['s', 'a102-s1', 'a102-s6']);
  t.equal('phone: a long title does not scroll the sheet sideways', await overflow(A), 0);
  t.ok('a long title does not push the song count off the line', await A.js(`(() => { const e = [...${SHEET}.querySelectorAll('span')].find((x) => x.textContent === '· 6 songs'); return !!e && e.getBoundingClientRect().right <= 390 && e.scrollWidth <= e.clientWidth + 1; })()`));
  await shot(A, 'album-sheet-cannot-phone');
  await escape(A);
  await openAlbum(A, 103);
  await openSheet(A);
  const s103 = await text(A);
  t.ok('no feed guid: the sheet says no song can go in, and why', s103.includes('No song of this album can go in a playlist. Reason: The album has no ID (podcast:guid).') && !s103.includes('Song 1') && s103.replace(/\s+/g, ' ').includes('No Guid · 4 songs'), s103);
  t.equal('no feed guid: no playlist to press', await A.js(`${SHEET}.querySelectorAll('li button, [data-new-playlist]').length`), 0);
  await shot(A, 'album-sheet-no-guid-phone');
  await escape(A);
  await openAlbum(A, 105);
  await openSheet(A);
  probes = 0;
  t.ok('510 songs: refused before any check', (await text(A)).includes('This album has 510 songs. A playlist holds up to 500, so the whole album cannot go in one.'), (await text(A)).slice(0, 200));
  t.equal('510 songs: no file was asked about', probes, 0);
  await escape(A);
  await openAlbum(A, 107);
  await openSheet(A);
  t.ok('a feed the app could not load whole: says the last songs are not included', (await text(A)).includes('longer than the app can load'));
  await escape(A);
  await openAlbum(A, 108);
  await seed(A, 'new-index', 'Index', [{ feedGuid: 's', itemGuid: 's' }]);
  await openSheet(A);
  t.equal('a song Podcast Index does not have yet stays out', await addTo(A, 'Index'), '✓ Added 2 songs');
  t.ok('and it is named', (await text(A)).includes('Song 2: Podcast Index does not have this song.'), await text(A));
  await escape(A);

  await openAlbum(A, 111);
  await seed(A, 'new-big', 'Big', [{ feedGuid: 's', itemGuid: 's' }]);
  await openSheet(A);
  probes = 0;
  t.equal('150 songs: all go in', await addTo(A, 'Big'), '✓ Added 150 songs');
  t.equal('150 songs: at most 100 files are asked about', probes, 100);
  t.equal('150 songs: in album order', guids(await read(A, 'new-big')).slice(1), ids(111, 1, 150));
  await escape(A);

  console.log('\n4b. the sheet closed while the album is checked');
  await openAlbum(A, 109);
  await seed(A, 'new-late', 'Late', filler(490));
  await openSheet(A);
  probeDelay = 150;
  await A.until(`!!${ROW('Late')}`, 5000);
  await A.js(`(${ROW('Late')}.querySelector('button').click(), 1)`);
  t.ok('the row counts the songs it checks', await A.until(`/Checking \\d+ of 40/.test(${ROW('Late')}.innerText)`, 10000));
  await shot(A, 'album-sheet-checking-phone');
  await escape(A);
  t.ok('a failure after the close is said on the page', await A.until(`document.querySelector('[data-album-late]')?.textContent === 'Late: Nothing added: a playlist holds up to 500 songs. This one has room for 10, and the album has 40'`, 20000), await A.js(`document.querySelector('[data-album-late]')?.textContent`));
  t.equal('and nothing went in', guids(await read(A, 'new-late')).length, 490);
  t.equal('phone: the line does not scroll the page sideways', await overflow(A), 0);
  probeDelay = 0;

  console.log('\n4c. the playlist is deleted while the album is checked');
  await openAlbum(A, 109);
  await seed(A, 'new-gone', 'Gone', filler(2));
  await openSheet(A);
  probeDelay = 150;
  await A.until(`!!${ROW('Gone')}`, 5000);
  await A.js(`(${ROW('Gone')}.querySelector('button').click(), 1)`);
  await A.until(`/Checking \\d+ of 40/.test(${ROW('Gone')}.innerText)`, 10000);
  await A.js(`(localStorage.removeItem(${JSON.stringify(key('new-gone'))}), 1)`);
  t.ok('the row says it is gone', await A.until(`${ROW('Gone')}.querySelector('[role=status]').textContent === 'Nothing added: this playlist is no longer on this device'`, 20000), await A.js(`${ROW('Gone')}.innerText`));
  t.equal('no empty playlist was started in its place', await read(A, 'new-gone'), null);
  await escape(A);
  probeDelay = 0;

  console.log('\n4d. a lookup that never answers, and a hostile feed');
  await openAlbum(A, 108);
  await seed(A, 'new-hang', 'Hang', filler(2));
  await openSheet(A);
  lookupHangs = true;
  const t0 = Date.now();
  t.equal('the check still ends, and the songs go in', await addTo(A, 'Hang'), '✓ Added 3 songs');
  t.ok('within 15 s', Date.now() - t0 < 15000, `${Date.now() - t0} ms`);
  lookupHangs = false;
  await escape(A);
  await openAlbum(A, 112);
  await seed(A, 'new-hostile', 'Hostile list', filler(2));
  await openSheet(A);
  t.equal('both songs go in', await addTo(A, 'Hostile list'), '✓ Added 2 songs');
  const hostile = (await read(A, 'new-hostile')).labels;
  t.ok('the stored text has a limit, and a long image address is left out', JSON.stringify(hostile).length < 2000, `${JSON.stringify(hostile).length} characters`);
  t.ok('a song named __proto__ keeps its own label', Object.hasOwn(hostile, '__proto__') && hostile.__proto__.title.startsWith('Song 2'));
  await escape(A);
  // The maker reads the draft back and writes it again after an edit.
  await A.send('Page.navigate', { url: `${APP}/playlists/make?draft=new-hostile` });
  if (!await A.until(`!!document.querySelector('[data-songs-panel]')`, 30000)) throw new Error('the maker never opened');
  await wait(800); await escape(A);
  t.ok('the maker shows its name', (await panelTitles(A)).at(-1)?.startsWith('Song 2'), JSON.stringify((await panelTitles(A)).map((x) => x?.slice(0, 20))));
  await typeIn(A, '#pl-title', '!');
  await wait(800);
  const again = await read(A, 'new-hostile');
  t.ok('and keeps it over an edit', again.draft.title === 'Hostile list!' && Object.hasOwn(again.labels, '__proto__'));

  console.log('\n5. no control where it does not belong');
  await openAlbum(A, 106);
  t.equal('a podcast show: no control', await A.js(`document.querySelectorAll('${ALBUM_BTN}').length`), 0);
  await openAlbum(A, 104);
  t.equal('a one-song page: no control (its row has + PLAYLIST)', await A.js(`document.querySelectorAll('${ALBUM_BTN}').length`), 0);
  await metrics(A, DESKTOP);
  await openAlbum(A, 101);
  t.equal('desktop: no sideways scroll', await overflow(A), 0);
  await shot(A, 'album-page-desktop');
  await openSheet(A);
  await shot(A, 'album-sheet-desktop');
  await escape(A);
  await metrics(A, PHONE);

  // ---- 6. the same playlist open in two tabs --------------------------------------------
  console.log('\n6. the same playlist open in the maker in another tab');
  await seed(A, 'new-tabs', 'Two tabs', [{ feedGuid: 's', itemGuid: 's' }]);
  await A.send('Page.navigate', { url: `${APP}/playlists/make?draft=new-tabs` });
  if (!await A.until(`!!document.querySelector('[data-songs-panel]')`, 30000)) throw new Error('the maker never opened');
  await wait(800); await escape(A);
  const B = await b.openTab();
  await setup(B);
  await openAlbum(B, 101);
  await openSheet(B);
  t.equal('tab B adds the album', await addTo(B, 'Two tabs'), '✓ Added 9 songs');
  t.ok('tab A shows all ten at once', await A.until(`[...document.querySelectorAll('[data-songs-panel] p')].some((x) => x.textContent === '10 songs')`, 8000), await makerSongs(A));
  await A.send('Page.bringToFront');
  await typeIn(A, '#pl-title', '!');
  await wait(800);
  const s6 = await read(A, 'new-tabs');
  t.equal('after an edit in tab A every song is still there, in order', guids(s6), ['s', ...ids(101, 1, 9)]);
  t.equal('and the edit landed', s6.draft.title, 'Two tabs!');
  await B.close();

  // ---- 7. the maker's Add songs ----------------------------------------------------------
  console.log('\n7. the maker: + ADD ALL on a search result and in the opened album');
  const openMaker = async (slotName, title, songs) => {
    await seed(A, slotName, title, songs);
    await A.send('Page.navigate', { url: `${APP}/playlists/make?draft=${slotName}` });
    if (!await A.until(`!!document.querySelector('[data-songs-panel]')`, 30000)) throw new Error('the maker never opened');
    await wait(800); await escape(A);
    await A.js(`([...document.querySelectorAll('main button')].find((x) => x.textContent.trim() === '+ ADD SONGS').click(), 1)`);
    await A.until(`!!${SHEET}?.querySelector('[data-add-songs-search]')`, 10000);
  };
  const search = async (term) => {
    await A.js(`(() => { const i = ${SHEET}.querySelector('[data-add-songs-search]'); i.focus(); i.select(); return 1; })()`);
    await A.send('Input.insertText', { text: term });
    await A.until(`document.querySelectorAll('[data-add-album]').length > 0`, 10000);
    await wait(600);
  };
  const ITEM = (title) => `[...document.querySelectorAll('[data-album-item]')].find((l) => l.querySelector('[data-album-row]')?.textContent.includes(${JSON.stringify(title)}))`;
  const addAll = async (title) => {
    await A.js(`(${ITEM(title)}.querySelector('[data-add-album]').click(), 1)`);
    await A.until(`!!${ITEM(title)}.querySelector('[data-album-result]')`, 30000);
    return A.js(`${ITEM(title)}.querySelector('[data-album-result]')?.textContent ?? null`);
  };
  /** A press on a row that has a result already: wait for the new one. */
  const addAll2 = async (title) => {
    await A.js(`(${ITEM(title)}.querySelector('[data-add-album]').click(), 1)`);
    await A.until(`${ITEM(title)}.querySelector('[data-album-result]')?.textContent.startsWith('✓')`, 30000, 20);
    return A.js(`${ITEM(title)}.querySelector('[data-album-result]')?.textContent ?? null`);
  };
  await openMaker('new-maker', 'Maker list', [{ feedGuid: FEED(101), itemGuid: 'a101-s2' }, { feedGuid: 'z', itemGuid: 'z' }]);
  t.ok('the old "a whole album cannot go in" line is gone', !(await text(A)).includes('cannot go in.'));
  await search('all');
  t.equal('phone: the results do not scroll sideways', await overflow(A), 0);
  t.equal('phone: every control in the sheet is at least 24 x 24', await small(A), []);
  t.equal('every control sits inside the sheet', await A.js(`(() => { const d = ${SHEET}.getBoundingClientRect(); return [...document.querySelectorAll('[data-add-album]')].filter((e) => e.getBoundingClientRect().right > d.right).length; })()`), 0);
  t.ok('the row with the long title still shows its name', (await A.js(`${ITEM('A very long album')}.querySelector('[data-album-row] .truncate').getBoundingClientRect().width`)) > 90);
  t.equal('+ ADD ALL is beside the row button, never inside it', await A.js(`document.querySelectorAll('button button').length`), 0);
  await shot(A, 'maker-results-phone');
  await A.js(`(window.__draftWrites = [], 1)`);
  t.equal('+ ADD ALL: the result', await addAll('Nine Lives'), '✓ Added 8 songs, 1 was already there');
  await wait(500);
  t.equal('the draft: what was there first, then the album in order', guids(await read(A, 'new-maker')), ['a101-s2', 'z', 'a101-s1', ...ids(101, 3, 9)]);
  t.equal('one write of the draft', await A.js(`window.__draftWrites.length`), 1);
  t.ok('the sheet counts 10', (await A.js(`document.querySelector('[data-testid=add-count]').textContent`)).startsWith('10 in Maker list'));
  // UNDO (Chad, 2026-12-19): only what this press put in. `a101-s2` was there before.
  const albumBtn = (title) => A.js(`(() => { const b = ${ITEM(title)}.querySelector('[data-add-album]'); return [b.textContent, b.getAttribute('aria-label')]; })()`);
  t.equal('the button is UNDO now, and names what it takes out', await albumBtn('Nine Lives'), ['UNDO', 'UNDO: take 8 songs of Nine Lives out again']);
  t.ok('phone: the button is 44 px high', (await A.js(`${ITEM('Nine Lives')}.querySelector('[data-add-album]').getBoundingClientRect().height`)) >= 44);
  await wait(400);
  await A.js(`(window.__draftWrites = [], ${ITEM('Nine Lives')}.querySelector('[data-add-album]').focus(), ${ITEM('Nine Lives')}.querySelector('[data-add-album]').click(), 1)`);
  await wait(500);
  t.equal('UNDO: the album is out, the song that was there before stays', guids(await read(A, 'new-maker')), ['a101-s2', 'z']);
  t.equal('...in one write, said on the row', [await A.js(`window.__draftWrites.length`), await A.js(`${ITEM('Nine Lives')}.querySelector('[data-album-result]').textContent`)], [1, 'Took 8 songs out again']);
  t.ok('...and the focus stays on the button', await A.js(`document.activeElement === ${ITEM('Nine Lives')}.querySelector('[data-add-album]')`));
  t.equal('it can go in again', await addAll2('Nine Lives'), '✓ Added 8 songs, 1 was already there');
  // A quick double tap: the second one lands on UNDO, and must not undo.
  await A.js(`(${ITEM('Nine Lives')}.querySelector('[data-add-album]').click(), 1)`);
  await wait(400);
  t.equal('the second tap of a double tap undoes nothing', guids(await read(A, 'new-maker')).length, 10);
  t.equal('no guid: a reason on the row', await addAll('No Guid'), 'No song of this album can go in a playlist. Reason: The album has no ID (podcast:guid).');
  t.equal('510 songs: a reason on the row', await addAll('Too Long'), 'This album has 510 songs. A playlist holds up to 500, so the whole album cannot go in one.');
  t.equal('not in Podcast Index: nothing goes in, and the row says why', await addAll('Not In Index'), 'No song of this album can go in a playlist. Reason: The app has no confirmed ID for this album.');
  t.equal('a podcast: a reason on the row', await addAll('A Podcast'), 'That feed is not a music album.');
  t.equal('a one-song album goes in', await addAll('One Song'), '✓ Added 1 song');
  t.equal('a cut-off album goes in', await addAll('Cut Off'), '✓ Added 3 songs');
  t.ok('and says its last songs are not included', (await A.js(`${ITEM('Cut Off')}.innerText`)).includes('longer than the app can load'));
  t.equal('a mixed album: the good songs go in', await addAll('A very long album'), '✓ Added 2 songs');
  t.ok('and the others are named', (await A.js(`${ITEM('A very long album')}.innerText`)).includes('4 songs cannot go in a playlist'));
  t.equal('phone: still no sideways scroll', await overflow(A), 0);
  await A.js(`(${ITEM('A very long album')}.scrollIntoView({ block: 'center' }), 1)`); await wait(200);
  await shot(A, 'maker-results-added-phone');
  await metrics(A, DESKTOP); await wait(300);
  t.equal('desktop: no sideways scroll', await overflow(A), 0);
  await shot(A, 'maker-results-desktop');
  await metrics(A, PHONE); await wait(300);

  console.log('\n8. the opened album, and closing the sheet while it is checked');
  await openMaker('new-open', 'Opened', []);
  await search('Nine');
  await A.js(`(document.querySelector('[data-album-row]').click(), 1)`);
  await A.until(`document.querySelectorAll('[data-add-row]').length >= 9`, 15000);
  t.equal('the opened album offers all 9', await A.js(`${SHEET}.querySelector('[data-add-album]').textContent`), '+ ADD ALL 9');
  await shot(A, 'maker-album-phone');
  await A.js(`(${SHEET}.querySelector('[data-add-album]').click(), 1)`);
  t.ok('the result', await A.until(`${SHEET}.querySelector('[data-album-result]')?.textContent === '✓ Added 9 songs'`, 20000));
  // The live item is not a song of the album, so it keeps its own + ADD.
  t.equal('its rows read ADDED too', await A.js(`document.querySelectorAll('[data-add-row] [data-added]').length`), 9);
  await shot(A, 'maker-album-added-phone');
  // One song out again, by the keyboard, on the button that added it.
  const ADDED = `[...document.querySelectorAll('[data-add-row] [data-added]')]`;
  t.equal('a row\'s button says what a press does', await A.js(`${ADDED}[1].getAttribute('aria-label')`), '✓ ADDED. Remove Song 2');
  t.equal('phone: each is at least 44 px high', await A.js(`${ADDED}.filter((b) => b.getBoundingClientRect().height < 44).length`), 0);
  await wait(700);
  await A.js(`(${ADDED}[1].focus(), 1)`);
  for (const type of ['keyDown', 'keyUp']) await A.send('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, ...(type === 'keyDown' ? { text: '\r' } : {}) });
  await wait(500);
  t.equal('Enter on ✓ ADDED takes that song out, and no other', guids(await read(A, 'new-open')), ids(101, 1, 9).filter((g) => g !== 'a101-s2'));
  t.ok('...the row offers + ADD, with the focus on it', await A.js(`document.activeElement?.getAttribute('aria-label') === 'Add Song 2'`), await A.js(`document.activeElement?.outerHTML.slice(0, 200)`));
  t.equal('...and UNDO counts what is left of its press', await A.js(`${SHEET}.querySelector('[data-add-album]').getAttribute('aria-label')`), 'UNDO: take 8 songs of Nine Lives out again');
  await A.js(`(document.activeElement.click(), 1)`);
  t.ok('+ ADD puts it back, at the end', await A.until(`${ADDED}.length === 9`, 10000) && (await wait(400), guids(await read(A, 'new-open')).at(-1) === 'a101-s2'));
  await A.js(`([...${SHEET}.querySelectorAll('button')].find((x) => x.textContent.includes('RESULTS')).click(), 1)`);
  await A.until(`!!${ITEM('Nine Lives')}`, 5000);
  t.ok('back on the results, the row says the same', (await A.js(`${ITEM('Nine Lives')}.innerText`)).includes('✓ Added 9 songs'));
  probeDelay = 250;
  await openMaker('new-close', 'Closed early', []);
  await search('Forty');
  await A.js(`(${ITEM('Forty')}.querySelector('[data-add-album]').click(), 1)`);
  t.ok('a long album shows its progress', await A.until(`/Checking \\d+ of 40/.test(${ITEM('Forty')}.innerText)`, 10000));
  t.equal('nothing is saved while it is checked', guids(await read(A, 'new-close')).length, 0);
  await shot(A, 'maker-checking-phone');
  await A.js(`([...${SHEET}.querySelectorAll('button')].find((x) => x.textContent.trim() === 'DONE').click(), 1)`);
  t.ok('DONE pressed early: the album still goes in, whole', await A.until(`[...document.querySelectorAll('[data-songs-panel] p')].some((x) => x.textContent === '40 songs')`, 20000), await makerSongs(A));
  probeDelay = 0;
  t.ok('and the page says so', await A.until(`document.querySelector('[data-album-late]')?.textContent === 'Forty: Added 40 songs'`, 5000), await A.js(`document.querySelector('[data-album-late]')?.textContent`));
  await wait(500);
  t.equal('in order', guids(await read(A, 'new-close')), ids(109, 1, 40));
  t.equal('the maker names them', (await panelTitles(A)).slice(0, 2), ['Song 1', 'Song 2']);

  console.log('\n9. the maker: no room, and a browser that refuses the write');
  await openMaker('new-mfull', 'Maker full', filler(495));
  await search('Nine');
  t.equal('no room: says why, adds nothing', await addAll('Nine Lives'), 'Nothing added: a playlist holds up to 500 songs. This one has room for 5, and the album has 9');
  t.equal('no room: still 495', guids(await read(A, 'new-mfull')).length, 495);
  await openMaker('new-mref', 'Maker refused', filler(1));
  await search('Nine');
  await A.js(`(window.__refuse = true, 1)`);
  await addAll('Nine Lives');
  t.ok('a refused write is said in the sheet', await A.until(`document.querySelector('[data-testid=add-unsaved]')?.textContent.includes('not being saved')`, 5000));
  t.equal('a refused write: the draft on disk is as it was, not half', guids(await read(A, 'new-mref')).length, 1);
  await A.js(`(window.__refuse = false, 1)`);

  await openMaker('new-two', 'Maker two', filler(1));
  probes = 0;
  await search('Big One');
  t.equal('two long albums: the first goes in', await addAll('Big One'), '✓ Added 150 songs');
  await search('Forty');
  t.equal('two long albums: the second goes in', await addAll('Forty'), '✓ Added 40 songs');
  t.equal('two long albums: they share one limit of 100 file checks', probes, 100);

  // ---- 10. a guest with a published playlist, and a signed-in maker ----------------------
  console.log('\n10. a published playlist: guest key, then a signed-in account');
  const C = await b.openTab();
  await setup(C);
  await C.send('Page.navigate', { url: `${APP}/playlists/make` });
  await press(C, '[data-start-guest]');
  if (!await C.until(`!document.querySelector('[data-start-guest]')`, 20000)) throw new Error("I DON'T HAVE NOSTR made no key");
  await openAlbum(C, 101);
  await openSheet(C);
  t.equal('guest: the album goes into the published playlist', await addTo(C, 'Stub published'), '✓ Added 9 songs');
  t.ok('guest: the row says +9 not saved', (await rowText(C, 'Stub published')).includes('+9 not saved'), await rowText(C, 'Stub published'));
  const guestNpub = await C.js(`Object.keys(localStorage).find((k) => k.endsWith(':${STUB_ID}'))?.split(':')[2] ?? null`);
  const g = await read(C, STUB_ID, guestNpub);
  t.equal('guest: its 10 songs, then the album', [guids(g).length, guids(g).slice(10)], [19, ids(101, 1, 9)]);
  t.equal('guest: held at the version it was read at (the 409 rule)', g?.expectedUpdatedAt, '2026-12-01T00:00:00.000Z');
  await C.close();

  // ---- 11. PUBLISH while an album is being checked ---------------------------------------
  console.log('\n11. the maker: PUBLISH pressed while an album is being checked');
  await openMaker('new-race', 'Race', [...filler(10), { feedGuid: FEED(101), itemGuid: 'a101-s2' }]);
  await search('Forty');
  probeDelay = 200;
  await A.js(`(${ITEM('Forty')}.querySelector('[data-add-album]').click(), 1)`);
  await A.until(`/Checking \\d+ of 40/.test(${ITEM('Forty')}.innerText)`, 10000);
  await A.js(`([...${SHEET}.querySelectorAll('button')].find((x) => x.textContent.trim() === 'DONE').click(), 1)`);
  await A.until(`!document.querySelector('[role="dialog"]')`, 5000);
  await A.js(`(document.querySelector('[data-publish]').click(), 1)`);
  // Section 10 made this browser's guest key, so PUBLISH asks nothing first.
  for (let i = 0; i < 40 && !held.post; i++) await wait(250);
  t.ok('PUBLISH is out (held here, never sent)', !!held.post);
  // ✓ ADDED in the same moment: the list may not change, and the row says so.
  await A.js(`([...document.querySelectorAll('main button')].find((x) => x.textContent.trim() === '+ ADD SONGS').click(), 1)`);
  await A.until(`!!${SHEET}?.querySelector('[data-add-songs-search]')`, 10000);
  await search('Nine');
  await A.js(`(document.querySelector('[data-album-row]').click(), 1)`);
  await A.until(`!!document.querySelector('[data-added]')`, 15000);
  await A.js(`(document.querySelector('[data-added]').click(), 1)`);
  t.ok('✓ ADDED while a PUBLISH is out: not taken out, in words', await A.until(`document.querySelector('[data-remove-refused]')?.textContent === 'Not taken out: the playlist is being sent. Press it again.'`, 5000) && await A.js(`!!document.querySelector('[data-added]')`));
  await A.js(`([...${SHEET}.querySelectorAll('button')].find((x) => x.textContent.trim() === 'DONE').click(), 1)`);
  await A.until(`!document.querySelector('[role="dialog"]')`, 5000);
  await wait(4500);
  probeDelay = 0;
  t.equal('the album is refused, in words', await A.js(`document.querySelector('[data-album-late]')?.textContent`), 'Forty: Not added: the playlist was being sent. Add the album again.');
  if (held.post) {
    await held.post.tab.send('Fetch.fulfillRequest', { requestId: held.post.requestId, responseCode: 201,
      responseHeaders: [{ name: 'Content-Type', value: 'application/json' }],
      body: Buffer.from(JSON.stringify({ id: STUB_ID, feedUrl: `https://www.boostmebuddy.com/feeds/playlists/${STUB_ID}.xml` })).toString('base64') });
  }
  t.ok('the published screen still says it', await A.until(`!document.querySelector('#pl-title') && (document.querySelector('[data-album-late]')?.textContent ?? '').includes('Not added')`, 10000));
  t.equal('no draft holds any of the album', await A.js(`Object.entries(localStorage).filter(([k, v]) => k.startsWith('bmb:playlist_draft') && !k.endsWith(':new-close') && !k.endsWith(':new-two') && v.includes('a109-')).length`), 0);
  t.equal('the default draft was not written', await read(A), null);


  const pk = getPublicKey(generateSecretKey());
  const npub = nip19.npubEncode(pk);
  const D = await b.openTab();
  await setup(D, { signedInAs: pk });
  await D.send('Page.navigate', { url: `${APP}/privacy` });
  await D.until(`document.readyState === 'complete'`, 30000);
  await D.js(`(localStorage.setItem('bmb:npub', ${JSON.stringify(npub)}), localStorage.setItem('bmb:signer', 'nip07'), localStorage.setItem('bmb:relays', '["ws://127.0.0.1:9"]'), 1)`);
  await seed(D, 'new-mine', 'My own', [{ feedGuid: 's', itemGuid: 's' }], npub);
  await openAlbum(D, 101);
  await openSheet(D);
  t.ok('signed in: the account\'s draft is listed', await D.until(`!!${ROW('My own')}`, 15000), await text(D));
  t.equal('signed in: the album goes into it', await addTo(D, 'My own'), '✓ Added 9 songs');
  t.equal('signed in: in the account\'s own slot', guids(await read(D, 'new-mine', npub)), ['s', ...ids(101, 1, 9)]);
  t.ok('signed in: two fast presses add once', await (async () => {
    await seed(D, 'new-fast', 'Fast', [{ feedGuid: 's', itemGuid: 's' }], npub);
    await escape(D); await openSheet(D);
    await D.until(`!!${ROW('Fast')}`, 10000);
    await D.js(`(() => { const x = ${ROW('Fast')}.querySelector('button'); x.click(); x.click(); return 1; })()`);
    await D.until(`/Added/.test(${ROW('Fast')}.querySelector('[role=status]').textContent)`, 15000);
    await wait(400);
    return guids(await read(D, 'new-fast', npub)).length === 10 && (await rowText(D, 'Fast')).includes('Added 9 songs');
  })());
  // Signing out while CREATE checks the album: a draft under the account of the press, or
  // under `:guest` for the next sign-in to take, is the wrong place for it.
  await escape(D);
  await openAlbum(D, 109);
  await openSheet(D);
  await D.until(`!!${ROW('My own')}`, 15000);
  const draftsNow = () => D.js(`Object.keys(localStorage).filter((k) => k.startsWith('bmb:playlist_draft')).length`);
  const before = await draftsNow();
  probeDelay = 300;
  await press(D, '[data-new-playlist]');
  await D.until(`!!${SHEET}.querySelector('input')`, 5000);
  await typeIn(D, '[role="dialog"] input', 'Wrong account');
  await D.js(`([...${SHEET}.querySelectorAll('button')].find((x) => x.textContent === 'CREATE').click(), 1)`);
  await wait(300);
  await D.js(`(document.querySelector('header [aria-haspopup="menu"]').click(), 1)`);
  t.ok('signed out during the check', await D.until(`[...document.querySelectorAll('button')].some((x) => x.textContent.trim().toLowerCase() === 'sign out')`, 5000)
    && await D.js(`([...document.querySelectorAll('button')].find((x) => x.textContent.trim().toLowerCase() === 'sign out').click(), true)`)
    && await D.until(`!localStorage.getItem('bmb:npub')`, 5000));
  t.ok('CREATE is refused, in words', await D.until(`/Not added: the account changed\\. Press CREATE again\\./.test(document.body.innerText)`, 20000), await text(D));
  t.equal('and no draft was made', await draftsNow(), before);
  probeDelay = 0;
  await D.close();

  // ---- 12. the NEW and DEMU tabs -----------------------------------------------------
  console.log('\n12. the NEW and DEMU tabs');
  await metrics(A, PHONE);
  const tabBtn = (name) => `[...${SHEET}.querySelectorAll('[role=tab]')].find((x) => x.textContent.trim() === '${name}')`;
  const goTab = async (name) => { await A.js(`(${tabBtn(name)}.click(), 1)`); await wait(150); };
  const titles = (src) => A.js(`[...document.querySelectorAll('[data-browse="${src}"] [data-album-row] .text-sm')].map((e) => e.textContent)`);
  const IN = (src, title) => `[...document.querySelectorAll('[data-browse="${src}"] [data-album-item]')].find((l) => l.querySelector('[data-album-row]')?.textContent.includes(${JSON.stringify(title)}))`;
  const top = () => A.js(`${SHEET}.scrollTop`);
  listed.new = 0; listed.demu = 0;
  await openMaker('new-browse', 'Browse', []);
  t.equal('the tabs, in order', await A.js(`[...${SHEET}.querySelectorAll('[role=tab]')].map((x) => x.textContent.trim())`), ['SEARCH', 'NEW', 'DEMU', 'FAVORITES']);
  await wait(300);
  t.equal('no list is asked for before its tab is opened', [listed.new, listed.demu], [0, 0]);
  await goTab('NEW');
  t.ok('NEW lists albums', await A.until(`document.querySelectorAll('[data-browse=new] [data-album-item]').length > 0`, 10000));
  t.equal('phone: no date is cut off', await A.js(`[...document.querySelectorAll('[data-browse=new] [data-album-detail]')].filter((e) => e.scrollWidth > e.clientWidth).length`), 0);
  // React's dev StrictMode runs the first load twice, so the count is held, not "1".
  const asked = listed.new;
  t.equal('newest first', (await titles('new')).slice(0, 4), ['One Song', 'Nine Lives', 'A very long album title that has to be cut off on a phone screen', 'Filler 0']);
  t.equal('12 rows first, not the whole list', (await titles('new')).length, 12);
  const btnOf = (src, title) => A.js(`(() => { const b = ${IN(src, title)}.querySelector('[data-add-album]'); return [b.textContent, b.getAttribute('aria-label')]; })()`);
  t.equal('a single says + ADD', await btnOf('new', 'One Song'), ['+ ADD', '+ ADD One Song']);
  t.equal('an album says + ADD ALL', await btnOf('new', 'Nine Lives'), ['+ ADD ALL', '+ ADD ALL songs of Nine Lives']);
  const det = await A.js(`${IN('new', 'One Song')}.querySelector('[data-album-detail]').textContent`);
  t.ok('a row shows what it is and its date', /^\w{3} \d{1,2}(, \d{4})? · single$/.test(det), det);
  t.equal('phone: no sideways scroll', await overflow(A), 0);
  t.equal('phone: every control is at least 24 x 24', await small(A), []);
  t.equal('phone: the tabs fit with no scroll', await A.js(`(() => { const l = ${SHEET}.querySelector('[role=tablist]'); return l.scrollWidth - l.clientWidth; })()`), 0);
  t.ok('phone: the add button is 44 px high', (await A.js(`${IN('new', 'One Song')}.querySelector('[data-add-album]').getBoundingClientRect().height`)) >= 44);
  await shot(A, 'browse-new-phone');
  await A.js(`(window.__draftWrites = [], ${IN('new', 'One Song')}.querySelector('[data-add-album]').click(), 1)`);
  t.ok('one press adds the single', await A.until(`${IN('new', 'One Song')}.querySelector('[data-album-result]')?.textContent === '✓ Added 1 song'`, 20000));
  await wait(500);
  t.equal('...its song is in the draft, in one write', [guids(await read(A, 'new-browse')), await A.js(`window.__draftWrites.length`)], [['a104-s1'], 1]);
  await wait(400);
  await A.js(`(${IN('new', 'One Song')}.querySelector('[data-add-album]').click(), 1)`); await wait(500);
  t.equal('UNDO takes it out, and the button says + ADD again', [guids(await read(A, 'new-browse')), (await btnOf('new', 'One Song'))[0]], [[], '+ ADD']);
  // The place: scroll until more rows came, open one, and come back.
  for (let i = 0; i < 20 && (await titles('new')).length < 30; i++) { await A.js(`(${SHEET}.scrollTop = ${SHEET}.scrollHeight, 1)`); await wait(200); }
  const shownRows = (await titles('new')).length;
  t.ok('more rows come while it scrolls', shownRows >= 30, String(shownRows));
  await A.js(`(${IN('new', 'Filler 20')}.scrollIntoView({ block: 'center' }), 1)`); await wait(200);
  const placeWas = await top();
  await A.js(`(() => { const x = ${IN('new', 'Filler 20')}.querySelector('[data-album-row]'); x.focus(); x.click(); return 1; })()`);
  t.ok('an album opens from NEW', await A.until(`document.querySelectorAll('[data-add-row]').length === 2 && ${SHEET}.querySelector('[data-album-back]')?.textContent === '← NEW'`, 10000));
  t.equal('the opened album starts at its top, with the focus on the back button', [await top(), await A.js(`document.activeElement?.hasAttribute('data-album-back')`)], [0, true]);
  await shot(A, 'browse-opened-phone');
  await goTab('SEARCH');
  t.ok('the opened album belongs to NEW: SEARCH shows its box', await A.js(`!!${SHEET}.querySelector('[data-add-songs-search]') && !${SHEET}.querySelector('[data-album-back]')`));
  await goTab('NEW');
  t.ok('...and NEW still shows the album', await A.js(`!!${SHEET}.querySelector('[data-album-back]')`));
  await A.js(`(() => { const x = ${SHEET}.querySelector('[data-album-back]'); x.focus(); x.click(); return 1; })()`); await wait(300);
  t.ok('back: the same place', placeWas > 500 && Math.abs((await top()) - placeWas) <= 2, `${placeWas} -> ${await top()}`);
  t.equal('...the same rows, and the focus on the album that was opened', [(await titles('new')).length >= shownRows, await A.js(`document.activeElement?.getAttribute('data-album-row')`)], [true, '220']);
  t.equal('the list is not asked for again, whatever was opened', listed.new, asked);
  // The filter.
  await A.js(`(${SHEET}.scrollTop = 0, document.querySelector('[data-browse=new] [data-browse-filter]').focus(), 1)`);
  await A.send('Input.insertText', { text: 'nine' }); await wait(300);
  t.equal('the filter reads the title', await titles('new'), ['Nine Lives']);
  await A.js(`(document.querySelector('[data-browse=new] [data-search-clear]').click(), 1)`); await wait(200);
  t.equal('its × brings the list back', (await titles('new')).length, 12);
  await A.send('Input.insertText', { text: 'filler band' }); await wait(300);
  t.ok('the filter reads the artist', (await titles('new')).length === 12 && (await titles('new')).every((x) => x.startsWith('Filler')));
  await A.js(`(document.querySelector('[data-browse=new] [data-search-clear]').click(), 1)`);
  await A.send('Input.insertText', { text: 'zzz' }); await wait(300);
  t.ok('no match says so', (await text(A)).includes('match “zzz”'));
  await A.js(`(document.querySelector('[data-browse=new] [data-search-clear]').click(), 1)`); await wait(200);
  // A song that cannot play: the same answer as in SEARCH.
  await A.js(`(${IN('new', 'A very long album')}.querySelector('[data-add-album]').click(), 1)`);
  t.ok('songs that cannot play are named, as in SEARCH', await A.until(`${IN('new', 'A very long album')}.innerText.includes('4 songs cannot go in a playlist')`, 20000));
  // DEMU: not loaded, then loaded.
  await goTab('DEMU');
  t.ok('DEMU that did not load says so', await A.until(`document.querySelector('[data-browse=demu] [data-browse-failed]')?.textContent.includes('Could not load DeMu albums')`, 10000));
  await shot(A, 'browse-failed-phone');
  listed.demuFails = false;
  await A.js(`(document.querySelector('[data-browse=demu] [data-browse-failed] button').click(), 1)`);
  t.ok('TRY AGAIN keeps the focus in the sheet', await A.js(`document.activeElement === ${SHEET}`));
  t.ok('TRY AGAIN loads it', await A.until(`document.querySelectorAll('[data-browse=demu] [data-album-item]').length === 2`, 10000));
  t.equal('newest first', await titles('demu'), ['Nine Lives', 'Cut Off']);
  await A.js(`(${IN('demu', 'Nine Lives')}.querySelector('[data-add-album]').click(), 1)`);
  await A.until(`!!${IN('demu', 'Nine Lives')}.querySelector('[data-album-result]')`, 20000);
  // An album that does not open says so on its own row.
  const gone = ALBUMS[107]; delete ALBUMS[107];
  await A.js(`(${IN('demu', 'Cut Off')}.querySelector('[data-album-row]').click(), 1)`);
  t.ok('an album that does not open says so on its row', await A.until(`${IN('demu', 'Cut Off')}.querySelector('[data-open-error]')?.textContent === 'Could not open that album. Try again.'`, 15000));
  t.equal('...and on no other', await A.js(`document.querySelectorAll('[data-open-error]').length`), 1);
  ALBUMS[107] = gone;
  await goTab('NEW');
  t.equal('an album on both lists has one state', await btnOf('new', 'Nine Lives'), ['UNDO', 'UNDO: take 9 songs of Nine Lives out again']);
  await metrics(A, { ...PHONE, width: 320, height: 568 }); await wait(300);
  t.equal('320 px: no sideways scroll', await overflow(A), 0);
  await shot(A, 'browse-new-320');
  await metrics(A, DESKTOP); await wait(300);
  t.equal('desktop: no sideways scroll', await overflow(A), 0);
  await shot(A, 'browse-new-desktop');
  await goTab('DEMU'); await wait(200); await shot(A, 'browse-demu-desktop');
  await metrics(A, PHONE);

  console.log('\nan add sends nothing');
  t.equal('no POST, PUT or DELETE left any tab but the one PUBLISH held here', writes.filter((w) => w !== `POST ${APP}/api/community-playlists`), []);
  t.equal('and that one was pressed once', writes.length, 1);
  t.equal('no uncaught error on any page', errors, []);
} catch (e) {
  t.fail('run', e?.stack || String(e));
}
console.log(`\n${t.count - t.fails}/${t.count} passed`);
await exit(t.fails ? 1 : 0);
