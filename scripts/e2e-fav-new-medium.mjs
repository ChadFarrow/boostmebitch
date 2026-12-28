// End-to-end for the medium a NEW item favorite saves.
//
// Usage:
//   npm run dev                                   # in another terminal
//   APP_URL=http://127.0.0.1:3000 npm run e2e:favnewmedium
//
// THE BUG (Chad, 2026-11-26; roadmap "Favorites with no medium", 2026-12-15:
// "fav-medium: fix"). A song hearted from a `musicL` playlist row, or from a
// time-split track list, saved no medium: the playlist is not the track's
// parent, and the track heart read only the host's `remoteItem.medium`, which
// no measured marker carries. The song sat under MEDIUM UNKNOWN on /favorites
// and SHUFFLE skipped it. #706 groups such rows by their album's medium for
// DISPLAY; this pins the other half, that a NEW heart saves the medium when it
// is at hand, and never one that describes another feed.
//
// WHAT IT PINS:
//   1. Playlist row (stubbed fixture, phone 390 and desktop 1280): opening the
//      row's ⋯ menu reads the album's record once; the heart then saves the
//      album's `music`. An album Podcast Index does not hold, and a parent that
//      is a publisher feed, save NO medium. Never the playlist's `musicl`.
//   2. Time-split track (an invented episode with ten songs, through the app's own
//      routes: scripts/fixed-feeds.mjs): the track heart saves the remote feed's own medium from /api/value-splits.
//      Must still work: the episode heart on its own show saves the show's
//      medium, as before.
//   3. On the wire: a list another device left with two songs and NO medium,
//      then one new heart. The new event keeps every old tag, in order and
//      unchanged (no medium is written onto an existing entry), and adds only
//      the new song, under `['medium', 'music']`.
//
// Sections 1 and 2 are signed out: no key, so no relay write can happen.
// Section 1 answers every /api request here; section 2 asks the app's own API. Section 3 signs in with a throwaway key
// that lives in this process, publishes to a relay on 127.0.0.1 only, and
// Chrome resolves no host but this one.

import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { MUSIC_SHOW, itemOf } from './fixed-feeds.mjs';
import { createRelay } from './local-relay.mjs';
import { finalizeEvent, generateSecretKey, getPublicKey, nip19, nip44, nip04 } from 'nostr-tools';

const APP = process.env.APP_URL ?? 'http://127.0.0.1:3000';
await requireApp(`${APP}/privacy`, `Nothing is serving ${APP}. Start it with \`npm run dev\` in another terminal.`);

const t = checker();
const section = (s) => console.log(`\n${s}`);
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64');

// ---- the playlist fixture ---------------------------------------------------
const FEED_URL = 'https://playlists.e2e.invalid/fav-medium.xml';
const PLAYLIST = {
  id: 7072340, podcastGuid: 'e0e0e0e0-0000-4000-8000-0000000000f1', title: 'E2E Medium Playlist',
  author: 'A Curator', medium: 'musicl', url: FEED_URL,
};
const ALBUM = { id: 6100011, podcastGuid: 'a1a1a1a1-0000-4000-8000-000000000011', title: 'E2E Music Album', medium: 'music', url: 'https://feeds.e2e.invalid/a.xml' };
const UNKNOWN = 'a2a2a2a2-0000-4000-8000-000000000012'; // Podcast Index: not found
const PUB = { id: 6100013, podcastGuid: 'a3a3a3a3-0000-4000-8000-000000000013', title: 'E2E Publisher', medium: 'publisher', url: 'https://feeds.e2e.invalid/p.xml' };
const track = (L, podcastGuid, feedId) => ({
  id: 5300000 + L.charCodeAt(0), guid: `e2e-favmedium-${L}`, title: `Medium Track ${L}`, podcastGuid, feedId,
  enclosureUrl: `https://media.e2e.invalid/${L}.mp3`, enclosureType: 'audio/mpeg', duration: 30, datePublished: 1700000000,
});
const TRACKS = {
  M: track('M', ALBUM.podcastGuid, ALBUM.id),
  U: track('U', UNKNOWN, 6100012),
  P: track('P', PUB.podcastGuid, PUB.id),
};

const asked = [];
function answer(u) {
  const q = u.searchParams;
  if (u.pathname === '/api/playlist' && q.get('url') === FEED_URL) {
    return { status: 200, body: { podcast: PLAYLIST, episodes: Object.values(TRACKS), total: 3, offset: 0, nextOffset: null, notFound: 0, couldNotAsk: 0, sourceShow: null } };
  }
  if (u.pathname === '/api/by-guid') {
    const g = q.get('guid');
    if (g === ALBUM.podcastGuid) return { status: 200, body: { podcast: ALBUM } };
    if (g === PUB.podcastGuid) return { status: 200, body: { podcast: PUB } };
    return { status: 404, body: { error: 'not found' } };
  }
  if (u.pathname === '/api/by-guid/batch') {
    // The heart's prefetch: the same answers, in the batch door's three-state form.
    const podcasts = {};
    for (const g of (q.get('guids') ?? '').split(',').filter(Boolean)) {
      podcasts[g] = g === ALBUM.podcastGuid ? ALBUM : g === PUB.podcastGuid ? PUB : null;
    }
    return { status: 200, body: { podcasts } };
  }
  if (u.pathname === '/api/item-value') return { status: 200, body: { read: true, value: null, valueTimeSplits: [] } };
  if (u.pathname === '/api/live-shows') return { status: 200, body: { items: [], unverifiedFeeds: 0, truncated: false } };
  if (u.pathname === '/api/feed') return { status: 404, body: { error: 'not found' } };
  return { status: 200, body: {} };
}

// ---- the browser ------------------------------------------------------------
const { page } = await launchChrome({ name: 'favnewmedium', args: ['--disable-gpu'] });
const { send, js, on, until } = page;
const exceptions = [];
let stub = true;          // section 1 answers /api here; section 2 passes through
on(async (m) => {
  if (m.method === 'Runtime.exceptionThrown') {
    exceptions.push((m.params.exceptionDetails?.exception?.description ?? 'exception').slice(0, 300));
    return;
  }
  if (m.method !== 'Fetch.requestPaused') return;
  const { requestId, request } = m.params;
  const u = new URL(request.url);
  try {
    if (u.hostname === 'media.e2e.invalid') {
      await send('Fetch.fulfillRequest', { requestId, responseCode: 404, responseHeaders: [], body: '' });
      return;
    }
    if (!stub) { await send('Fetch.continueRequest', { requestId }); return; }
    asked.push(`${u.pathname}${u.search}`);
    const { status, body } = answer(u);
    await send('Fetch.fulfillRequest', { requestId, responseCode: status, responseHeaders: [{ name: 'content-type', value: 'application/json' }], body: b64(body) });
  } catch {
    // The tab navigated away under a paused request.
  }
});
await send('Page.enable');
await send('Runtime.enable');
await send('Network.enable');
await send('Network.setCacheDisabled', { cacheDisabled: true });
await send('Network.setBypassServiceWorker', { bypass: true });

const click = (selector) => js(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.scrollIntoView({ block: 'center' }); el.click(); return true; })()`);
const saved = async () => JSON.parse((await js(`localStorage.getItem('bmb:favepisodes:guest')`)) || '{}');

async function freshPage(path) {
  await send('Page.navigate', { url: `${APP}/privacy` });
  await until('document.readyState === "complete"');
  await js(`localStorage.clear(); localStorage.setItem('bmb:favorites:guest', '{}'); localStorage.setItem('bmb:favepisodes:guest', '{}'); 1`);
  await send('Page.navigate', { url: `${APP}${path}` });
  await until('document.readyState === "complete"');
}

/** Open the row's ⋯ menu, wait for the album read, press its heart. */
async function heartFromMenu(L, albumGuid) {
  const title = TRACKS[L].title;
  await js(`document.querySelector('[role="menu"]') && document.body.click(); 1`);
  const opened = await click(`button[aria-label="More actions for ${title}"]`)
    && await until(`!!document.querySelector('[role="menu"][aria-label="Actions for ${title}"]')`, 5000);
  if (!opened) return { opened };
  let read = false;
  for (let i = 0; i < 50 && !read; i++) {
    read = asked.some((a) => /^\/api\/by-guid(\/batch)?\?/.test(a) && a.includes(encodeURIComponent(albumGuid)));
    if (!read) await wait(100);
  }
  await wait(400); // the answer lands in the cache
  const pressed = await click(`[role="menu"] button[aria-label="Favorite episode"]`);
  await until(`(JSON.parse(localStorage.getItem('bmb:favepisodes:guest') || '{}'))[${JSON.stringify(TRACKS[L].guid)}] !== undefined`, 5000);
  return { opened, read, pressed, row: (await saved())[TRACKS[L].guid] };
}

// ---- 1. playlist rows ---------------------------------------------------------
await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/*', requestStage: 'Request' }, { urlPattern: 'https://media.e2e.invalid/*', requestStage: 'Request' }] });
for (const vp of [
  { name: 'phone 390', width: 390, height: 844, deviceScaleFactor: 3, mobile: true },
  { name: 'desktop 1280', width: 1280, height: 900, deviceScaleFactor: 1, mobile: false },
]) {
  section(`1. A heart on a playlist row (${vp.name})`);
  await send('Emulation.setDeviceMetricsOverride', vp);
  asked.length = 0;
  await freshPage(`/?playlist=${encodeURIComponent(FEED_URL)}`);
  const ready = await until(`document.body.innerText.includes('Medium Track P')`, 90000);
  t.ok('the playlist lists its three tracks', ready);
  t.equal('nothing asks for an album before a menu opens',
    asked.filter((a) => /^\/api\/by-guid(\/batch)?\?/.test(a)).length, 0);

  const m = await heartFromMenu('M', ALBUM.podcastGuid);
  t.ok('opening the menu reads the album record', m.read);
  t.equal('the song saves its album\'s medium', m.row?.medium ?? null, 'music');
  t.equal('...under its album\'s guid, never the playlist\'s', m.row?.feedGuid ?? null, ALBUM.podcastGuid);

  const u = await heartFromMenu('U', UNKNOWN);
  t.ok('an album Podcast Index does not hold is asked about too', u.read);
  t.equal('...and the song saves no medium (unknown, never a guess)', u.row ? (u.row.medium ?? null) : 'no row', null);

  const p = await heartFromMenu('P', PUB.podcastGuid);
  t.equal('a publisher parent is never saved as a song\'s medium', p.row ? (p.row.medium ?? null) : 'no row', null);

  const rows = Object.values(await saved());
  t.ok('no row carries the playlist\'s medium', rows.every((r) => (r.medium ?? '').toLowerCase() !== 'musicl'));
  t.equal('one album read per album, no more',
    [ALBUM.podcastGuid, UNKNOWN, PUB.podcastGuid].map((g) => asked.filter((a) => /^\/api\/by-guid(\/batch)?\?/.test(a) && a.includes(g)).length),
    [1, 1, 1]);
  t.equal('no horizontal overflow', await js(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`), true);
}
await send('Fetch.disable');

// ---- 2. a time-split track, through the app's own routes ----------------------
section('2. A heart on a time-split track');
stub = false;
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
const SHOW_GUID = MUSIC_SHOW.guid;
const HOUR = itemOf(MUSIC_SHOW, 'Music Hour 3');
const EP_GUID = HOUR.guid;
await freshPage(`/?podcast=${SHOW_GUID}&episode=${encodeURIComponent(EP_GUID)}`);
const trackHeart = `[...document.querySelectorAll('button[aria-label^="Favorite track "]')]`;
// The tracks are on their own tab ("Tracks N" or "Chapters N", `episodeContentsLabel`).
const contentsTab = `[...document.querySelectorAll('[role="tab"]')].find((b) => /^(tracks|chapters) \\d/i.test(b.innerText.trim()))`;
t.ok('the episode has a tab for its tracks', await until(`!!(${contentsTab})`, 20000) && await js(`(${contentsTab}).click(), true`));
const hasTracks = await until(`${trackHeart}.length > 0`, 20000);
t.ok('the episode lists its tracks with hearts', hasTracks);
// The same read the page made, asked again here (the route's CDN cache makes it
// the same answer): the episode's id from its feed, then its splits.
let splits = [];
try {
  const feed = await (await fetch(`${APP}/api/feed?id=${MUSIC_SHOW.id}`)).json();
  const ep = feed.episodes.find((e) => e.guid === EP_GUID);
  splits = (await (await fetch(`${APP}/api/value-splits?feedId=${MUSIC_SHOW.id}&episodeId=${ep.id}`)).json()).splits ?? [];
} catch { /* stays empty: the checks below fail and say so */ }
const title = await js(`(${trackHeart})[0]?.getAttribute('aria-label').replace(/^Favorite track /, '') ?? null`);
const split = splits.find((s) => s.title === title);
t.equal('all ten songs are read', splits.length, HOUR.windows.length);
t.equal('the value-splits answer names that track\'s remote feed medium', split?.feedMedium ?? null, 'music');
t.equal('the host wrote no remoteItem.medium on it (the case this fixes)', split?.remoteItem?.medium ?? null, null);
await js(`(${trackHeart})[0].click()`);
await until(`Object.keys(JSON.parse(localStorage.getItem('bmb:favepisodes:guest') || '{}')).length > 0`, 5000);
const trackRow = (await saved())[split?.remoteItem?.itemGuid];
t.equal('the track saves its remote feed\'s own medium', trackRow?.medium ?? null, split?.feedMedium ?? 'no split');

// Must still work: the episode heart on its own show.
const epHeart = `[...document.querySelectorAll('button[aria-label="Favorite episode"]')].find((b) => b.offsetParent !== null)`;
// It is in the page's own ⋯ menu.
const more = `[...document.querySelectorAll('button[aria-label="More actions"]')].find((b) => b.offsetParent !== null)`;
t.ok('the episode has its ⋯ menu', await until(`!!(${more})`, 10000) && await js(`(${more}).click(), true`));
const epPressed = await until(`!!(${epHeart})`, 10000) && await js(`(${epHeart}).click(), true`);
await until(`!!JSON.parse(localStorage.getItem('bmb:favepisodes:guest') || '{}')[${JSON.stringify(EP_GUID)}]`, 5000);
const showMedium = await js(`fetch('/api/by-guid?guid=${SHOW_GUID}').then((r) => r.json()).then((j) => j.podcast?.medium ?? null)`);
t.ok('the episode heart is there', epPressed);
t.equal('must still work: the episode saves its own show\'s medium', (await saved())[EP_GUID]?.medium ?? null, showMedium);
t.equal('...which is a podcast', showMedium, 'podcast');

section('2b. The page');
t.equal('no uncaught exception', exceptions, []);

// ---- 3. on the wire ---------------------------------------------------------------
section('3. On the wire: one new heart changes only its own entry');
{
  const published = [];
  const relay = createRelay({ port: 0, log: null, onEvent: (e) => { if (e.kind === 10333) published.push(e); } });
  const PORT = await relay.ready;
  const sk = generateSecretKey();
  const pk = getPublicKey(sk);
  const npub = nip19.npubEncode(pk);
  const convo = nip44.v2.utils.getConversationKey(sk, pk);
  // What another device left: two songs, no medium anywhere. Signed here, as
  // that device would have, and put straight into the relay.
  const OLD_A = ['i', 'podcast:guid:b1b1b1b1-0000-4000-8000-0000000000b1', 'podcast:item:guid:e2e-old-song-a'];
  const OLD_B = ['i', 'podcast:guid:b2b2b2b2-0000-4000-8000-0000000000b2', 'podcast:item:guid:e2e-old-song-b'];
  const seed = finalizeEvent({
    kind: 10333, created_at: Math.floor(Date.now() / 1000) - 60,
    tags: [['alt', 'PC 2.0 Favorites'], OLD_A, OLD_B, ['k', 'podcast:item:guid']], content: '',
  }, sk);
  relay.events.set(seed.id, seed);

  const appHost = new URL(APP).hostname;
  const { page: p3 } = await launchChrome({
    name: 'favnewmedium-wire',
    args: ['--disable-gpu', `--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1, EXCLUDE ${appHost}`],
  });
  const opened = [];
  const sockets = new Map();
  p3.on(async (m) => {
    if (m.method === 'Network.webSocketCreated') { sockets.set(m.params.requestId, m.params.url); return; }
    if (m.method === 'Network.webSocketHandshakeResponseReceived') { opened.push(sockets.get(m.params.requestId)); return; }
    if (m.method === 'Runtime.bindingCalled' && m.params.name === 'bmbSigner') {
      const { rid, fn, args } = JSON.parse(m.params.payload);
      let out, err = null;
      try {
        if (fn === 'getPublicKey') out = pk;
        else if (fn === 'signEvent') out = finalizeEvent(args[0], sk);
        else if (fn === 'nip44.encrypt') out = nip44.v2.encrypt(args[1], convo);
        else if (fn === 'nip44.decrypt') out = nip44.v2.decrypt(args[1], convo);
        else if (fn === 'nip04.encrypt') out = await nip04.encrypt(sk, args[0], args[1]);
        else if (fn === 'nip04.decrypt') out = await nip04.decrypt(sk, args[0], args[1]);
        else err = `no such method ${fn}`;
      } catch (e) { err = String(e?.message ?? e); }
      await p3.js(`window.__bmbResolve(${JSON.stringify(rid)}, ${JSON.stringify({ out, err })})`).catch(() => {});
      return;
    }
    if (m.method !== 'Fetch.requestPaused') return;
    const { requestId, request } = m.params;
    const u = new URL(request.url);
    try {
      if (u.pathname.startsWith('/api/nostr/')) {
        await p3.send('Fetch.fulfillRequest', { requestId, responseCode: 403, responseHeaders: [], body: '' });
        return;
      }
      asked.push(`${u.pathname}${u.search}`);
      const { status, body } = answer(u);
      await p3.send('Fetch.fulfillRequest', { requestId, responseCode: status, responseHeaders: [{ name: 'content-type', value: 'application/json' }], body: b64(body) });
    } catch { /* navigated away */ }
  });
  await p3.send('Runtime.enable');
  await p3.send('Network.enable');
  await p3.send('Network.setCacheDisabled', { cacheDisabled: true });
  await p3.send('Network.setBypassServiceWorker', { bypass: true });
  await p3.send('Fetch.enable', { patterns: [{ urlPattern: '*/api/*', requestStage: 'Request' }] });
  await p3.send('Runtime.addBinding', { name: 'bmbSigner' });
  await p3.send('Page.addScriptToEvaluateOnNewDocument', { source: `
    (() => {
      const waiting = new Map(); let n = 0;
      window.__bmbResolve = (rid, r) => { const p = waiting.get(rid); waiting.delete(rid); r.err ? p.reject(new Error(r.err)) : p.resolve(r.out); };
      const call = (fn, ...args) => new Promise((resolve, reject) => {
        const rid = 'r' + (++n); waiting.set(rid, { resolve, reject });
        window.bmbSigner(JSON.stringify({ rid, fn, args }));
      });
      window.nostr = {
        getPublicKey: () => call('getPublicKey'),
        signEvent: (e) => call('signEvent', e),
        nip44: { encrypt: (p, t) => call('nip44.encrypt', p, t), decrypt: (p, c) => call('nip44.decrypt', p, c) },
        nip04: { encrypt: (p, t) => call('nip04.encrypt', p, t), decrypt: (p, c) => call('nip04.decrypt', p, c) },
      };
    })();
  ` });
  await p3.send('Page.enable');
  await p3.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
  await p3.send('Page.navigate', { url: `${APP}/privacy` });
  await p3.until('document.readyState === "complete"');
  await p3.js(`(() => { localStorage.clear();
    localStorage.setItem('bmb:relays', ${JSON.stringify(JSON.stringify([`ws://127.0.0.1:${PORT}`]))});
    localStorage.setItem('bmb:npub', ${JSON.stringify(npub)});
    localStorage.setItem('bmb:signer', 'nip07');
    localStorage.setItem('bmb:fav_privacy:' + ${JSON.stringify(npub)}, 'public');
    localStorage.setItem('bmb:share_nostr', '0');
    return 1; })()`);
  asked.length = 0;
  await p3.send('Page.navigate', { url: `${APP}/?playlist=${encodeURIComponent(FEED_URL)}` });
  await p3.until('document.readyState === "complete"');
  const listed = await p3.until(`document.body.innerText.includes('Medium Track M')`, 90000);
  // The hydrate reads the seeded list before the press.
  const hydrated = await p3.until(`Object.keys(JSON.parse(localStorage.getItem('bmb:favepisodes:${npub}') || '{}')).length >= 2`, 30000);
  t.ok('signed in, the playlist lists its tracks and the old list is read', listed && hydrated);
  const before = published.length;
  const title = TRACKS.M.title;
  await p3.js(`document.querySelector('button[aria-label="More actions for ${title}"]').click(), 1`);
  await p3.until(`!!document.querySelector('[role="menu"] button[aria-label="Favorite episode"]')`, 5000);
  for (let i = 0; i < 50 && !asked.some((a) => /^\/api\/by-guid(\/batch)?\?/.test(a) && a.includes(ALBUM.podcastGuid)); i++) await wait(100);
  await wait(400);
  await p3.js(`document.querySelector('[role="menu"] button[aria-label="Favorite episode"]').click(), 1`);
  for (let i = 0; i < 60 && published.length === before; i++) await wait(250);
  await wait(1500);
  const after = published.slice(before);
  const last = after.at(-1);
  const NEW = ['i', `podcast:guid:${ALBUM.podcastGuid}`, `podcast:item:guid:${TRACKS.M.guid}`];
  const tags = last?.tags ?? [];
  const idx = (tag) => tags.findIndex((x) => JSON.stringify(x) === JSON.stringify(tag));
  t.equal('the press publishes once', after.length, 1);
  t.ok('every old tag is still there, unchanged', seed.tags.every((tag) => idx(tag) >= 0), JSON.stringify(tags));
  t.ok('...and in the same order', idx(OLD_A) < idx(OLD_B));
  t.ok('the old songs stay ahead of every medium tag (no medium written onto them)',
    tags.findIndex((x) => x[0] === 'medium') > idx(OLD_B), JSON.stringify(tags));
  const added = tags.filter((tag) => !seed.tags.some((o) => JSON.stringify(o) === JSON.stringify(tag)));
  t.equal('the only new tags are the song and its medium', added.filter((x) => x[0] !== 'visibility'),
    [['medium', 'music'], NEW]);
  t.ok('the medium run starts right before the new song', idx(NEW) === idx(['medium', 'music']) + 1, JSON.stringify(tags));
  t.ok('every socket that opened is on this machine',
    opened.every((u) => /^wss?:\/\/(127\.0\.0\.1|localhost)[:/]/.test(u ?? '')), JSON.stringify(opened));
  await relay.close?.();
}

console.log(t.fails ? `\n${t.fails} of ${t.count} checks FAILED.` : `\nAll ${t.count} checks passed.`);
await exit(t.fails ? 1 : 0);
