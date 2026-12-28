// End-to-end for Music › Following (/music/for-you), the page with every artist
// (/music/artists) and an artist's page (/music/artist): layout A, 2026-12-25.
// See components/following-page.tsx and lib/new-music.ts.
//
// Usage:
//   npm run dev                                    # in another terminal
//   npm run e2e:newmusic                           # headless
//   APP_URL=http://127.0.0.1:3019 npm run e2e:newmusic -- --headed --keep
//   npm run e2e:newmusic -- --parts=2              # one part (1 to 5); the parts
//                                                  # share nothing, so they can run side by side
//
// WHAT IT PINS:
//
//   1. A first look at an artist shows ITS LATEST album only, and only when it
//      is under 90 days old; an artist whose newest album is old shows none, and
//      neither does one whose newest album is already a favorite (never the
//      second newest). Every listed album is remembered as seen. An artist whose
//      feed cannot be read is "could not check", and its seen list is not made.
//      Publisher reads go out ONE AT A TIME.
//   2. Inside the hour, a reload paints the stored list and asks nothing.
//   3. A later look shows what the artist ADDED: a dated new album, and an album
//      Podcast Index does not hold yet (no id, no date) — but not an OLD album
//      that is newly listed (a back catalogue moving hosts).
//   4. A row opens its album under the Music tab, by PI id, or by feed URL when
//      PI does not hold it, and its cover PLAYS it.
//   5. NEW and EARLIER: a row is new for the whole visit, moves to "earlier" on
//      the next one, and leaves 90 days after its date. No CLEAR and no ✕; what
//      an older build removed stays removed.
//   6. An unfavorited artist's rows and memory go.
//   7. No artist: how to follow one, and new albums to start with. No empty section.
//   8. 390px and 320px: no horizontal overflow, and every control is 44×44.
//   9. ♡ ARTIST on an album page follows its artist ON THIS DEVICE: it shows
//      for an artist feed Podcast Index does not hold, a press writes
//      `bmb:artists` and leaves the shared favorites list unchanged. An artist
//      already in favorites gets a stamp, not a control.
//  10. A first look whose dates do not come back is not spent.
//  11. A playlist maker's publisher feed (#586) is NOT an artist: its new
//      playlists make no row, it is not in the artist row, and with only makers
//      followed the page says how to follow an artist. A maker that starts to
//      list an album becomes an artist, with a first look.
//  12. THE UPDATE: storage as the build before layout A wrote it. No follow is
//      lost, nothing seen comes back as new, a CLEARed row stays gone, and an
//      artist's name and picture arrive with no look at the albums.
//  13. The artist row (new first, five fit, forty scroll) and the artists page:
//      search, and an unfollow that keeps its row so one press follows again.
//  14. The artist page: name, picture, FOLLOWING, the albums newest first; a dead
//      feed; Back; the old `/?publisher=` link; no request for a kept answer.
//  15. A new TRACK of a saved album is a row of the same list, and its cover
//      plays the FEED's record of it (the one that names who is paid).
//  16. ♡ ARTIST knows an artist by the feed's ADDRESS: an album that names a
//      followed artist's guid with another address never takes that follow away,
//      and both can be followed. A follow made before the update still counts.
//  17. AN ALBUM LEADS TO ITS ARTIST (Chad, 2026-12-28): the artist's name on the
//      album page is a link to the artist's page, by a press and by the keyboard,
//      at 390px and 1440px. Back returns to the album at its place, and the sound
//      goes on. An album named after its artist: the title is the link. No artist
//      feed: plain text. A feed that lists playlists or podcasts is a list of
//      them, never an empty page. An artist's OWN guid opens the artist's page;
//      a publisher of podcasts, and a listing nobody could read, open as before.
//
// Signed out: favorites live in `bmb:favorites:guest` and nothing reaches a
// relay. `/api/publisher`, `/api/new-episodes` and `/api/feed` are answered
// here, so the run does not depend on live Podcast Index data.
//
// NOT DRIVEN: signed in (the pass waits for the relay read to land, as NEW
// EPISODES does), and a following larger than one pass (20 artists).

import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { DOMAIN, fixedMedia } from './fixed-feeds.mjs';

const APP = process.env.APP_URL ?? 'http://127.0.0.1:3000';
await requireApp(APP, `Nothing is serving ${APP}. Start it with \`npm run dev\` in another terminal.`);

/** The sections in five parts that share nothing: 1-6, 7-11, 12-13, 14-16, 17. */
const PARTS = (process.argv.find((a) => a.startsWith('--parts='))?.slice('--parts='.length) ?? '1,2,3,4,5').split(',').map(Number);
const runs = (n) => PARTS.includes(n);

// ---- the fixture ----------------------------------------------------------
const DAY = 86_400;
const nowSec = () => Math.floor(Date.now() / 1000);
const guid = (p, i) => `${p}-${String(i).padStart(4, '0')}-4000-8000-000000000000`;
const pubUrl = (n) => `https://feeds.example.invalid/pub-${n}.xml`;
const albumUrl = (k) => `https://feeds.example.invalid/album-${k}.xml`;
const PUB = (n, title) => ({
  id: 8000 + n, podcastGuid: guid('pub', n), title, author: title, url: pubUrl(n),
  medium: 'publisher', addedAt: 1700000000000 + n,
});
const P1 = PUB(1, 'Artist One');
const P2 = PUB(2, 'Artist Two');
const P3 = PUB(3, 'Artist Unreadable');
// An album PI does not hold comes back from `/api/publisher`'s RSS read with a
// NEGATIVE id (`-fnvHash(url)`); pass `id: 0` to get that shape.
const album = (k, { id = 9000 + k, title = `Album ${k}` } = {}) => ({
  id: id > 0 ? id : -(100000 + k), podcastGuid: id > 0 ? guid('alb', k) : undefined, url: albumUrl(k), title, author: 'e2e',
  medium: 'music', ...(id > 0 ? {} : { isPreview: true }),
  // A full record carries more than the section keeps; none of it may reach storage.
  description: 'x'.repeat(2000),
});
// Days ago of each album's newest track, by PI id.
const AGE = { 9101: 10, 9102: 200, 9201: 400, 9202: 5, 9104: 2, 9106: 500 };
const listing = {
  [pubUrl(1)]: [album(101), album(102), album(103, { id: 0 })],
  [pubUrl(2)]: [album(201), album(202)],
};
// Album 202 is already in the library.
const FAV_ALBUM = { id: 9202, podcastGuid: guid('alb', 202), title: 'Album 202', url: albumUrl(202), medium: 'music', addedAt: 1700000000000 };

// Section 9: two album pages naming an artist feed (`publisherFeed`, which
// `/api/feed` attaches from either tag form). Artist nine is in Podcast Index;
// artist ten is not, like Wavlake's artist feeds on 2026-11-15.
const P9 = PUB(9, 'Artist Nine');
const P10 = PUB(10, 'Artist Ten Not In PI');
const ARTISTS_IN_PI = { [P9.podcastGuid]: { ...P9, addedAt: undefined } };
const track = (feedId, k) => ({
  id: feedId * 10 + k, guid: guid(`trk${feedId}`, k), feedId, title: `Track ${k}`,
  enclosureUrl: `https://feeds.example.invalid/t-${feedId}-${k}.mp3`, datePublished: 1790000000 + k,
});
const albumPage = (id, title, pub) => ({
  podcast: {
    id, podcastGuid: guid('page', id), title, author: pub.title, medium: 'music', url: albumUrl(id),
    publisherFeed: { feedGuid: pub.podcastGuid, feedUrl: pub.url },
  },
  episodes: [track(id, 1), track(id, 2)],
});
const ALBUM_PAGES = { 9401: albumPage(9401, 'Album By Nine', P9), 9402: albumPage(9402, 'Album By Ten', P10) };
listing[pubUrl(9)] = [album(901), album(902)];
AGE[9901] = 4;
listing[pubUrl(10)] = [album(1001)];
AGE[10001] = 6;
/** Section 17: what `/api/by-guid` answers, by guid. */
const BY_GUID = {};

// ---- the browser ----------------------------------------------------------
const media = await fixedMedia();
const { page } = await launchChrome({ name: 'newmusic', args: media.args });
const { send, js, until } = page;
const t = checker();
const pageErrors = [];
const asked = { publisher: [], face: [], latest: [], feed: [] };
// Section 15: Podcast Index's new rows for the saved albums, by feed id.
const fresh = {};
// What an artist's own feed says about itself, by feed URL.
const face = {};
// Milliseconds a listing takes, by feed URL.
const slow = {};
// Section 10: the date lookup answers 429, as Podcast Index does under load.
let latestRateLimited = false;
let inFlight = 0;
let maxInFlight = 0;
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64');
const fulfillJson = (requestId, body, responseCode = 200) => send('Fetch.fulfillRequest', {
  requestId, responseCode,
  responseHeaders: [{ name: 'content-type', value: 'application/json' }],
  body: b64(body),
});

await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/*', requestStage: 'Request' }] });
page.on(async (m) => {
  if (m.method === 'Runtime.exceptionThrown') {
    pageErrors.push((m.params.exceptionDetails?.exception?.description ?? '').slice(0, 300));
    return;
  }
  if (m.method !== 'Fetch.requestPaused') return;
  const { requestId, request } = m.params;
  const u = new URL(request.url);
  const q = u.searchParams;
  try {
    if (u.pathname === '/api/publisher') {
      const feedUrl = q.get('feedUrl');
      if (q.get('face') === '1') {
        asked.face.push(feedUrl);
        if (!listing[feedUrl]) await fulfillJson(requestId, { error: 'could not read the publisher feed', upstream: 'feed' }, 502);
        else await fulfillJson(requestId, { ...face[feedUrl], listed: listing[feedUrl].length });
        return;
      }
      asked.publisher.push(feedUrl);
      if (slow[feedUrl]) await wait(slow[feedUrl]);
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await wait(150);
      inFlight -= 1;
      const feeds = listing[feedUrl];
      if (!feeds) {
        await fulfillJson(requestId, { error: 'could not read the publisher feed', upstream: 'feed' }, 502);
        return;
      }
      await fulfillJson(requestId, { ...face[feedUrl], feeds, listed: feeds.length, couldNotAskPi: false });
      return;
    }
    if (u.pathname === '/api/new-episodes' && q.get('latest') === '1' && latestRateLimited) {
      await fulfillJson(requestId, { error: 'rate limited' }, 429);
      return;
    }
    if (u.pathname === '/api/new-episodes' && q.get('latest') === '1') {
      const ids = (q.get('feeds') ?? '').split(',').map(Number);
      asked.latest.push(...ids);
      const episodes = ids.filter((id) => AGE[id] !== undefined).map((id) => ({
        id: id * 10, feedId: id, title: `newest of ${id}`, enclosureUrl: '', datePublished: nowSec() - AGE[id] * DAY,
      }));
      await fulfillJson(requestId, { episodes, covered: ids, truncated: false });
      return;
    }
    if (u.pathname === '/api/new-episodes') {
      // The tracks of saved albums: nothing new, but in section 15.
      const ids = (q.get('feeds') ?? '').split(',').map(Number).filter(Boolean);
      await fulfillJson(requestId, { episodes: ids.flatMap((id) => fresh[id] ?? []), covered: ids, truncated: false });
      return;
    }
    if (u.pathname === '/api/new-music') {
      await fulfillJson(requestId, { answered: true, albums: [1, 2, 3, 4, 5, 6, 7, 8].map((k) => ({
        id: 9700 + k, title: `Start ${k}`, author: 'e2e', url: albumUrl(700 + k), medium: 'music', newestItemPubdate: nowSec() - k * DAY, episodeCount: k,
      })) });
      return;
    }
    if (u.pathname === '/api/art') {
      if (/dead/.test(q.get('url') ?? '')) { await send('Fetch.fulfillRequest', { requestId, responseCode: 502 }); return; }
      await send('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders: [{ name: 'content-type', value: 'image/svg+xml' }],
        body: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"><rect width="96" height="96" fill="#456"/></svg>').toString('base64') });
      return;
    }
    // Section 9: the album pages and the artist lookups behind ♡ ARTIST.
    if (u.pathname === '/api/by-guid' && ARTISTS_IN_PI[q.get('guid')]) {
      await fulfillJson(requestId, { podcast: ARTISTS_IN_PI[q.get('guid')] });
      return;
    }
    if (u.pathname === '/api/by-guid' && [P9.podcastGuid, P10.podcastGuid].includes(q.get('guid'))) {
      await fulfillJson(requestId, { error: 'not found' }, 404);
      return;
    }
    // Section 17: albums by guid, and an artist's own guid.
    if (u.pathname === '/api/by-guid' && BY_GUID[q.get('guid')]) {
      await fulfillJson(requestId, { podcast: BY_GUID[q.get('guid')] });
      return;
    }
    if (u.pathname === '/api/feed' && ALBUM_PAGES[q.get('id')]) {
      await fulfillJson(requestId, ALBUM_PAGES[q.get('id')]);
      return;
    }
    if (u.pathname === '/api/feed') {
      asked.feed.push(q.get('id') ? `id=${q.get('id')}` : `url=${q.get('url')}`);
      const all = Object.values(listing).flat();
      const a = q.get('id') ? all.find((x) => String(x.id) === q.get('id')) : all.find((x) => x.url === q.get('url'));
      await fulfillJson(requestId, a ? { podcast: { ...a, description: '' }, episodes: [track(a.id, 1), track(a.id, 2)] } : { error: 'not found' }, a ? 200 : 404);
      return;
    }
    await send('Fetch.continueRequest', { requestId });
  } catch {
    // The page navigated away under a paused request. Nothing to answer.
  }
});
await send('Page.enable');
await send('Runtime.enable');

// ---- helpers --------------------------------------------------------------
const FAVS = (list) => JSON.stringify(Object.fromEntries(list.map((f) => [f.podcastGuid, f])));
async function seed(entries, { clear = true } = {}) {
  await send('Page.navigate', { url: `${APP}/privacy` });
  await until('document.readyState === "complete"');
  await js(`(() => { ${clear ? 'localStorage.clear();' : ''} const s = ${JSON.stringify(entries)};
    for (const k in s) { if (s[k] === null) localStorage.removeItem(k); else localStorage.setItem(k, s[k]); } return true; })()`);
}
async function openFollowing({ paint = true } = {}) {
  await send('Page.navigate', { url: `${APP}/music/for-you` });
  await until('document.readyState === "complete"');
  if (paint) await until(`!!document.querySelector('[data-following], [data-no-artists]')`, 15000);
}
const record = () => js(`JSON.parse(localStorage.getItem('bmb:newmusic:guest') || 'null')`);
const stored = (k) => js(`JSON.parse(localStorage.getItem(${JSON.stringify(k)}) || 'null')`);
const text = () => js(`document.querySelector('main')?.innerText ?? ''`);
/** The page asked and has its answer. */
const settle = () => until(`/Checked at/.test(document.querySelector('[data-following-checked]')?.textContent ?? '')`, 20000);
async function firstCheck() { await wait(2800); return settle(); } // SETTLE_MS
async function forcePass() {
  // Off the page first: the app's own check (`<NewCheckOnOpen>`, 3 s after an
  // open) would take the mark there, and the navigation would cut it off.
  await send('Page.navigate', { url: `${APP}/privacy` });
  await until('document.readyState === "complete"');
  await js(`(() => { const r = JSON.parse(localStorage.getItem('bmb:newmusic:guest')); r.checkedAt = 0;
    localStorage.setItem('bmb:newmusic:guest', JSON.stringify(r)); return true; })()`);
  await openFollowing();
  await firstCheck();
}
const titlesIn = (sel) => js(`[...document.querySelectorAll(${JSON.stringify(sel)} + ' li')].map((li) => li.querySelector('button .line-clamp-2')?.textContent ?? '')`);
const rowTitles = () => titlesIn('[data-following-group]');
const newTitles = () => titlesIn('[data-following-group="new"]');
const earlierTitles = () => titlesIn('[data-following-group="earlier"]');
/** Each artist in the row: its name, with NEW in front where it is marked. */
const strip = () => js(`[...document.querySelectorAll('[data-artist-strip] li')].map((li) => (/^new/i.test([...li.querySelectorAll('span')].find((x) => x.textContent === 'new')?.textContent ?? '') ? 'NEW ' : '') + li.querySelector('.line-clamp-2').textContent)`);
const pressRow = (title) => js(`[...document.querySelectorAll('[data-following-group] li button:not([data-cover-play])')].find((b) => b.textContent.includes(${JSON.stringify(title)}))?.click()`);
const clickText = (re) => js(`(() => { const b = [...document.querySelectorAll('main a, main button')].find((x) => ${re}.test(x.textContent.trim()) || ${re}.test(x.getAttribute('aria-label') ?? '')); b?.click(); return !!b; })()`);
/** Controls under 44×44, links inside a sentence apart; \`.hit-44\` grows the hit area with ::after. */
const small = () => js(`[...document.querySelectorAll('main a, main button, main input')].filter((e) => {
  const r = e.getBoundingClientRect();
  if (!r.width || e.closest('nav')) return false;
  const a = getComputedStyle(e, '::after');
  const w = Math.max(r.width, a.content !== 'none' ? parseFloat(a.width) || 0 : 0);
  const h = Math.max(r.height, a.content !== 'none' ? parseFloat(a.height) || 0 : 0);
  return w < 43.5 || h < 43.5;
}).map((e) => [(e.getAttribute('aria-label') || e.textContent).trim().slice(0, 40), Math.round(e.getBoundingClientRect().width), Math.round(e.getBoundingClientRect().height)])`);
const overflow = () => js(`document.documentElement.scrollWidth - document.documentElement.clientWidth`);

let rec;
const phone = (width) => send('Emulation.setDeviceMetricsOverride', { width, height: 844, deviceScaleFactor: 2, mobile: true });
const playlist = (k) => ({ ...album(k, { title: `Playlist ${k}` }), medium: 'musicL' });
face[pubUrl(1)] = { title: 'Artist One', image: 'https://art.example.invalid/one.jpg' };
face[pubUrl(5)] = { title: 'Five, As The Feed Says', image: 'https://art.example.invalid/five.jpg' };

if (runs(1)) {
// ---- 1. a first look ------------------------------------------------------
console.log('1. a first look');
await seed({ 'bmb:favorites:guest': FAVS([P1, P2, P3, FAV_ALBUM]) });
await openFollowing();
t.ok('the artist row shows', await until(`!!document.querySelector('[data-artist-strip="3"]')`, 10000));
await firstCheck();
t.equal('only artist one\'s latest album, under 90 days', await rowTitles(), ['Album 101']);
t.equal('and it is new', await newTitles(), ['Album 101']);
t.ok('the row names the artist', /e2e/.test(await text()));
t.ok('the unreadable artist is "could not check", not "nothing new"', /Could not check 1 of your artists/.test(await text()));
t.equal('the artist with something new is first, and marked', await strip(), ['NEW Artist One', 'Artist Two', 'Artist Unreadable']);
rec = await record();
t.equal('every listed album of artist one is seen (guid and url keys)', rec.seen[P1.podcastGuid].length, 5);
t.equal('artist two is seen too, though nothing showed', rec.seen[P2.podcastGuid].length, 4);
t.equal('the unreadable artist gets no seen list', P3.podcastGuid in rec.seen, false);
t.equal('the album with no PI id is never asked for a date', asked.latest.some((id) => id <= 0), false);
t.equal('publisher reads go out one at a time', maxInFlight, 1);
t.equal('every artist was asked', asked.publisher.length, 3);
t.equal('no description reached storage', JSON.stringify(rec).includes('xxxxxxxxxx'), false);
await wait(1500);
const faces = await stored('bmb:artist_faces:guest');
t.equal('the artist\'s name and picture are kept on the device', [faces[P1.podcastGuid].title, faces[P1.podcastGuid].image], ['Artist One', 'https://art.example.invalid/one.jpg']);
t.equal('the pass brought them: no second request for those it read', asked.face.filter((u) => u !== pubUrl(3)), []);

// ---- 2. the throttle ------------------------------------------------------
console.log('2. inside the hour');
const before = asked.publisher.length;
const facesBefore = asked.face.length;
await openFollowing();
await until(`!!document.querySelector('[data-following-group] li')`, 10000);
await wait(4000);
t.equal('a reload inside the hour asks no artist feed', asked.publisher.length, before);
t.equal('and asks nobody for a name or picture again', asked.face.slice(facesBefore).filter((u) => u !== pubUrl(3)), []);
t.equal('and paints the stored row', await rowTitles(), ['Album 101']);
t.equal('...as earlier: a reload is a new visit (memory only)', await earlierTitles(), ['Album 101']);

// ---- 3. a later look ------------------------------------------------------
console.log('3. a later look');
listing[pubUrl(1)] = [
  ...listing[pubUrl(1)],
  album(104),                     // new, two days old
  album(105, { id: 0 }),          // new, not in PI yet: no date
  album(106),                     // newly listed, but 500 days old
];
await forcePass();
t.equal('the new albums, undated first, then newest', await newTitles(), ['Album 105', 'Album 104']);
t.equal('and what was there before is earlier', await earlierTitles(), ['Album 101']);
t.equal('an old album newly listed is not news', (await rowTitles()).includes('Album 106'), false);
t.ok('an undated row says when it was found', /found /.test(await text()));

// ---- 4. a row opens its album, and its cover plays it ----------------------
console.log('4. open and play');
await pressRow('Album 104');
await until(`location.pathname === '/music/view'`, 8000);
await until(`/Album 104/.test(document.body.textContent)`, 8000);
t.ok('opens under the Music tab with the album on screen', await js(`location.pathname === '/music/view' && /Album 104/.test(document.body.textContent)`));
await wait(800);
t.ok('the album page loads by PI id', asked.feed.includes('id=9104'), JSON.stringify(asked.feed));
await clickText('/back to following/i');
t.ok('Back returns to Following', await until(`location.pathname === '/music/for-you' && !!document.querySelector('[data-following-group] li')`, 10000));
t.equal('...where the row is still new: the visit goes on', await newTitles(), ['Album 105', 'Album 104']);
await pressRow('Album 105');
await until(`location.pathname === '/music/view'`, 8000);
for (let i = 0; i < 40 && !asked.feed.includes(`url=${albumUrl(105)}`); i++) await wait(250);
t.ok('an album PI does not hold opens by its feed URL', asked.feed.includes(`url=${albumUrl(105)}`), JSON.stringify(asked.feed));
await openFollowing();
await until(`!!document.querySelector('[aria-label="Play Album 104"]')`, 10000);
await js(`document.querySelector('[aria-label="Play Album 104"]').click()`);
t.ok('a press on the cover plays the album, and the page stays', await until(`location.pathname === '/music/for-you' && /Track 1/.test(document.querySelector('[data-mini-player]')?.textContent ?? '')`, 10000));

// ---- 5. new, earlier, gone ------------------------------------------------
console.log('5. earlier, and gone after 90 days');
await openFollowing();
await until(`!!document.querySelector('[data-following-group] li')`, 10000);
t.equal('the next visit: everything is earlier', [await newTitles(), await earlierTitles()], [[], ['Album 105', 'Album 104', 'Album 101']]);
t.equal('there is no CLEAR and no ✕', await js(`[...document.querySelectorAll('main button')].some((b) => /^(clear|✕|×)$/i.test(b.textContent.trim()) || /^Remove /.test(b.getAttribute('aria-label') ?? ''))`), false);
await js(`(() => { const k = 'bmb:newmusic:guest'; const r = JSON.parse(localStorage.getItem(k));
  for (const x of r.rows) if (x.album.title === 'Album 101') x.date = Math.floor(Date.now() / 1000) - 91 * 86400;
  localStorage.setItem(k, JSON.stringify(r)); return true; })()`);
await openFollowing();
await until(`!!document.querySelector('[data-following-group] li')`, 10000);
t.equal('a row past 90 days is gone', await rowTitles(), ['Album 105', 'Album 104']);

// ---- 6. unfavorite --------------------------------------------------------
console.log('6. an unfavorited artist');
listing[pubUrl(1)] = [...listing[pubUrl(1)], album(107)];
AGE[9107] = 1;
await seed({ 'bmb:favorites:guest': FAVS([P2, P3, FAV_ALBUM]) }, { clear: false });
const askedBefore = asked.publisher.length;
await forcePass();
rec = await record();
t.equal('its seen list goes', P1.podcastGuid in rec.seen, false);
t.equal('its rows go', rec.rows.filter((r) => r.publisherGuid === P1.podcastGuid).length, 0);
t.equal('and it is not asked about', asked.publisher.slice(askedBefore).includes(pubUrl(1)), false);
t.ok('nothing to list, but one artist could not be read: the page does not claim "Nothing new"',
  !/Nothing new/.test(await text()) && /Could not check 1 of your artists/.test(await text()), await text());
t.equal('and no empty group shows', await js(`document.querySelectorAll('[data-following-group]').length`), 0);
// The last artist is unfollowed: nobody is left whom a check could ask.
await seed({ 'bmb:favorites:guest': FAVS([FAV_ALBUM]) }, { clear: false });
await openFollowing();
await until(`/You follow no artists yet/.test(document.querySelector('main').innerText)`, 8000);
t.equal('a stored failure does not outlive the last unfollow', [(await record()).uncovered, /of your artists/.test(await text())], [1, false]);
await seed({ 'bmb:favorites:guest': FAVS([P2]) });
await openFollowing();
t.ok('never checked: no claim before the answer', !/Nothing new/.test(await text()), await text());
await firstCheck();
await js(`(() => { const r = JSON.parse(localStorage.getItem('bmb:newmusic:guest')); r.rows = [];
  localStorage.setItem('bmb:newmusic:guest', JSON.stringify(r)); return true; })()`);
await openFollowing();
t.ok('every artist answered and nothing is new: the page says so', await until(`/Nothing new in the last 90 days\\./.test(document.querySelector('main').innerText)`, 8000), await text());
await seed({ 'bmb:favorites:guest': FAVS([P1, P2]) }, { clear: false });
await openFollowing();
t.ok('an artist followed since, inside the hourly pause: only "from the ones checked"',
  await until(`/Nothing new from the ones checked\\./.test(document.querySelector('main').innerText)`, 8000), await text());
await seed({ 'bmb:favorites:guest': FAVS([P2, FAV_ALBUM]), 'bmb:newmarks:guest': JSON.stringify({ checkedAt: Date.now(), marks: {}, rows: [] }) }, { clear: false });
await openFollowing();
t.ok('an album saved since, inside the pause: the same',
  await until(`/Nothing new from the ones checked\\./.test(document.querySelector('main').innerText)`, 8000), await text());
}

if (runs(2)) {
// ---- 7. nobody followed ---------------------------------------------------
console.log('7. no artist');
await seed({});
await openFollowing();
t.ok('nothing at all: how to follow an artist', /You follow no artists yet\./.test(await text()), await text());
t.ok('...and new albums to start with', await until(`document.querySelectorAll('[data-start-albums] li').length === 6`, 8000));
t.equal('...and no artist row, no list, no "Checked at"', await js(`document.querySelectorAll('[data-following]').length`), 0);
await seed({ 'bmb:favorites:guest': FAVS([FAV_ALBUM]) });
await openFollowing();
await wait(2500);
t.ok('a saved album and no artist: the card, under the list', /You follow no artists yet\./.test(await text()));
t.equal('...with no albums to start with', await js(`!!document.querySelector('[data-start-albums]')`), false);

// ---- 8. a phone -----------------------------------------------------------
console.log('8. 390px and 320px');
listing[pubUrl(1)] = [album(301, { title: 'An Album With A Title Long Enough To Wrap Onto A Second Line On A Phone' }), album(302, { id: 0 })];
AGE[9301] = 3;
const LONG = { ...PUB(4, 'FRESH_BREWED_COFFEE_AND_A_VERY_LONG_NAME_WITH_NO_SPACE'), title: 'FRESH_BREWED_COFFEE_AND_A_VERY_LONG_NAME_WITH_NO_SPACE' };
for (const width of [390, 320]) {
  await phone(width);
  await seed({ 'bmb:favorites:guest': FAVS([P1, P3, LONG]) });
  await openFollowing();
  await firstCheck();
  t.equal(`${width}: a first look with a row to show`, (await rowTitles()).length, 1);
  t.equal(`${width}: Following has no horizontal overflow`, await overflow(), 0);
  t.equal(`${width}: Following's controls are 44×44`, await small(), []);
}
await phone(390);

// ---- 9. ♡ ARTIST on the album page ----------------------------------------
// A FOLLOW ON THIS DEVICE, never a favorite: the shared list must not change.
console.log('9. ♡ ARTIST');
await seed({ 'bmb:favorites:guest': FAVS([]) });
await send('Page.navigate', { url: `${APP}/?feed=9402` });
await until(`/Album By Ten/.test(document.body.textContent)`, 15000);
const chipShown = await until(`!!document.querySelector('[data-artist-follow] button')`, 8000);
t.ok('♡ ARTIST shows for an artist Podcast Index does not hold', chipShown);
const chip = await js(`(() => {
  const b = document.querySelector('[data-artist-follow] button');
  const r = b?.getBoundingClientRect();
  return b && { text: b.textContent.trim(), pressed: b.getAttribute('aria-pressed'), w: Math.round(r.width), h: Math.round(r.height),
    sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth };
})()`);
t.ok('the chip says ARTIST and is not pressed', /ARTIST/.test(chip?.text ?? '') && chip.pressed === 'false', JSON.stringify(chip));
t.ok('the chip is at least 24×24 on a phone', chip && chip.w >= 24 && chip.h >= 24, JSON.stringify(chip));
t.ok('the album page has no horizontal overflow', chip && chip.sw <= chip.cw, JSON.stringify(chip));
await js(`document.querySelector('[data-artist-follow] button').click()`);
await wait(500);
const follows = await js(`JSON.parse(localStorage.getItem('bmb:artists:guest') || '{}')`);
t.equal('a press follows the artist on this device, by its feed address and not by the guid the album names',
  Object.values(follows).map((f) => [f.feedGuid, f.feedUrl, f.title]), [[P10.url.replace('https://', 'at:'), P10.url, P10.title]]);
t.equal('the SHARED favorites list does not change', await js(`localStorage.getItem('bmb:favorites:guest')`), FAVS([]));
t.equal('the chip shows it is pressed', await js(`document.querySelector('[data-artist-follow] button').getAttribute('aria-pressed')`), 'true');
await openFollowing();
await firstCheck();
t.equal('Following lists the artist just followed', await rowTitles(), ['Album 1001']);
t.equal('...and shows the artist', await strip(), ['NEW Artist Ten Not In PI']);

// An artist already in the shared favorites: a stamp, never a control that
// could remove the shared favorite.
await seed({ 'bmb:favorites:guest': FAVS([P9]) });
await send('Page.navigate', { url: `${APP}/?feed=9401` });
await until(`/Album By Nine/.test(document.body.textContent)`, 15000);
await until(`/ARTIST IN FAVORITES/.test(document.body.textContent)`, 8000);
t.ok('an artist already in favorites shows the stamp', /ARTIST IN FAVORITES/.test(await js('document.body.textContent')));
t.equal('and no follow button', await js(`!!document.querySelector('[data-artist-follow]')`), false);

// ---- 10. a first look whose dates do not come back ------------------------
console.log('10. dates rate limited on a first look');
latestRateLimited = true;
await seed({ 'bmb:favorites:guest': FAVS([P9]) });
await openFollowing();
await firstCheck();
rec = await record();
t.ok('the artist is "could not check", not "nothing new"', /Could not check 1 of your artists/.test(await text()));
t.equal('and keeps no seen list, so the first look is not spent', P9.podcastGuid in rec.seen, false);
latestRateLimited = false;
await forcePass();
t.equal('the next check names the latest album', await rowTitles(), ['Album 901']);

// ---- 11. a playlist maker is not an artist --------------------------------
// The owner's choice, 2026-11-17. A maker's publisher feed lists playlists
// (`medium="musicL"`), and nothing but those children tells it from an artist's.
console.log('11. a playlist maker');
const P11 = PUB(11, 'A Playlist Maker');
listing[pubUrl(11)] = [playlist(1101), playlist(1102)];
AGE[10101] = 1;
AGE[10102] = 3;
await seed({ 'bmb:favorites:guest': FAVS([P9, P11]) });
const latestBefore = asked.latest.length;
await openFollowing();
await firstCheck();
rec = await record();
t.equal('the maker\'s new playlists make no row', await rowTitles(), ['Album 901']);
t.equal('the artist row has the artist and not the maker', await strip(), ['NEW Artist Nine']);
t.equal('the record names the maker', rec.makers, [P11.podcastGuid]);
t.equal('a maker keeps no seen list', P11.podcastGuid in rec.seen, false);
t.equal('no playlist is asked for a date', asked.latest.slice(latestBefore).some((id) => id === 10101 || id === 10102), false);
t.equal('a maker is not "could not check"', /Could not check/.test(await text()), false);

await seed({ 'bmb:favorites:guest': FAVS([P11]) }, { clear: false });
await openFollowing();
await wait(3500);
t.equal('with only a maker followed, there is no artist row', await js(`!!document.querySelector('[data-artist-strip]')`), false);

// The maker lists an album one day: it is an artist from then on.
listing[pubUrl(11)] = [...listing[pubUrl(11)], album(1103)];
AGE[10103] = 2;
await js(`(() => { const r = JSON.parse(localStorage.getItem('bmb:newmusic:guest')); r.checkedAt = 0;
  localStorage.setItem('bmb:newmusic:guest', JSON.stringify(r)); return true; })()`);
await openFollowing({ paint: false });
await until(`!!document.querySelector('[data-following-group] li')`, 20000);
rec = await record();
t.equal('a maker that lists an album becomes an artist, with a first look', await rowTitles(), ['Album 1103']);
t.equal('and leaves the makers', rec.makers, []);
}

if (runs(3)) {
await phone(390);
// ---- 12. the update -------------------------------------------------------
// Storage exactly as the build before layout A wrote it: follows, rows with no
// track count, the seen marks, one CLEARed row, and no `bmb:artist_faces`.
console.log('12. storage from the build before');
{
  const follow = (p, title) => ({ feedGuid: p.podcastGuid, feedUrl: p.url, title, addedAt: 1700000000000 });
  const row = (k, days, p) => ({ publisherGuid: p.podcastGuid, publisherTitle: p.title, date: nowSec() - days * DAY, foundAt: Date.now() - days * DAY * 1000,
    album: { id: 9000 + k, podcastGuid: guid('alb', k), url: albumUrl(k), title: `Album ${k}`, author: 'e2e', medium: 'music' } });
  const P5 = PUB(5, 'Old Five');
  const P6 = PUB(6, 'Old Six');
  listing[pubUrl(5)] = [501, 502, 503].map((k) => ({ ...album(k), episodeCount: 7 }));
  listing[pubUrl(6)] = [album(601)];
  const keysOf = (k) => [`guid:${guid('alb', k)}`, `url:${albumUrl(k)}`];
  const checkedAt = Date.now() - 10 * 60 * 1000;
  await seed({
    'bmb:artists:guest': JSON.stringify({ [P5.podcastGuid]: follow(P5, 'Old Five'), [P6.podcastGuid]: follow(P6, 'Old Six') }),
    'bmb:newmusic:guest': JSON.stringify({
      checkedAt, rows: [row(501, 10, P5), row(502, 30, P5), row(601, 20, P6)],
      seen: { [P5.podcastGuid]: [501, 502, 503].flatMap(keysOf), [P6.podcastGuid]: keysOf(601) }, dismissed: [keysOf(502)[0]],
    }),
    'bmb:new_seen:guest': JSON.stringify({ podcasts: [], music: [keysOf(501)[0], keysOf(601)[0]], episodes: [] }),
  });
  const pubs = asked.publisher.length;
  await openFollowing();
  await until(`!!document.querySelector('[data-following-group] li')`, 10000);
  t.equal('both follows are there', (await strip()).length, 2);
  t.equal('nothing already seen comes back as new', [await newTitles(), await earlierTitles()], [[], ['Album 501', 'Album 601']]);
  t.ok('the name and the picture arrive', await until(`/Five, As The Feed Says/.test(document.querySelector('[data-artist-strip]')?.textContent ?? '')`, 12000));
  t.equal('...with no look at the albums: the hour is not over', asked.publisher.length, pubs);
  await wait(1000);
  const n = asked.face.length;
  await openFollowing();
  await wait(4500);
  t.equal('...and once: the next open asks for no name', asked.face.length, n);
  await forcePass();
  t.equal('a full check finds nothing "new" in the old list', [await newTitles(), await earlierTitles()], [[], ['Album 501', 'Album 601']]);
  t.ok('...and gives the old row its track count', /7 tracks/.test(await text()));
  t.equal('no follow was lost', Object.keys(await stored('bmb:artists:guest')).length, 2);
}

// ---- 13. forty artists ----------------------------------------------------
console.log('13. forty artists, and the page with all of them');
{
  const many = Array.from({ length: 40 }, (_, i) => PUB(100 + i, `${String.fromCharCode(65 + (i % 26))} Artist ${i}`));
  many[3].title = 'Beyoncé Test';
  const follows = Object.fromEntries(many.map((p) => [p.podcastGuid, { feedGuid: p.podcastGuid, feedUrl: p.url, title: p.title, addedAt: 1700000000000 }]));
  for (const p of many) { listing[p.url] = [album(2000 + p.id)]; AGE[9000 + 2000 + p.id] = 5; }
  await seed({ 'bmb:artists:guest': JSON.stringify(follows) });
  const n = asked.publisher.length;
  await openFollowing();
  t.ok('forty artists scroll sideways in their own row', await until(`(() => { const u = document.querySelector('[data-artist-strip="40"] ul'); return !!u && u.scrollWidth > u.clientWidth; })()`, 10000));
  t.equal('the page does not', await overflow(), 0);
  await wait(2800);
  await until(`/have not been checked yet/.test(document.querySelector('[data-following-checked]')?.textContent ?? '')`, 30000);
  t.equal('a pass asks 20 artists, not 40', asked.publisher.length - n, 20);
  t.ok('and says who is left', /20 more artists have not been checked yet\. Check the rest/.test(await text()));
  maxInFlight = 0;
  await clickText('/^all 40/i');
  t.ok('ALL 40 opens the artists page', await until(`location.pathname === '/music/artists' && document.querySelectorAll('[data-artist-row]').length === 40`, 10000));
  t.ok('it counts them, on this device', /You follow 40 artists on this device\./.test(await text()));
  t.equal('no horizontal overflow', await overflow(), 0);
  t.equal('every control is 44×44', await small(), []);
  const type = (v) => js(`(() => { const i = document.querySelector('#find-artist'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${JSON.stringify(v)}); i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  await type('beyonce');
  await wait(200);
  t.equal('search finds a name without its accent', await js(`[...document.querySelectorAll('[data-artist-row]')].length`), 1);
  await clickText('/^Following Beyoncé Test/');
  await wait(300);
  t.equal('an unfollow is written', Object.keys(await stored('bmb:artists:guest')).length, 39);
  t.equal('...and the row stays, with FOLLOW', await js(`document.querySelector('[data-artist-row] button')?.getAttribute('aria-label')`), 'Follow Beyoncé Test');
  await clickText('/^Follow Beyoncé Test/');
  await wait(300);
  t.equal('one more press follows again', Object.keys(await stored('bmb:artists:guest')).length, 40);
  await type('zzzz');
  await wait(200);
  t.ok('no match says so', /No artist matches/.test(await text()));
  await type('');
  await clickText('/back to following/i');
  t.ok('Back returns to Following', await until(`location.pathname === '/music/for-you'`, 8000));
  // A favorited playlist maker is no artist.
  const MAKER = PUB(150, 'A Playlist Maker');
  listing[MAKER.url] = [playlist(1501)];
  await seed({ 'bmb:favorites:guest': FAVS([P1, MAKER]) });
  await openFollowing();
  await firstCheck();
  await clickText('/^all 1/i');
  await until(`location.pathname === '/music/artists' && !!document.querySelector('[data-artist-row]')`, 10000);
  await wait(500);
  t.equal('a playlist maker has no row among the artists', await js(`[...document.querySelectorAll('[data-artist-row]')].map((r) => r.textContent.includes('Maker'))`), [false]);
  t.ok('...and is not counted', /You follow 1 artist\./.test(await text()), await text());
}
}

if (runs(4)) {
await phone(390);
// ---- 14. the artist page --------------------------------------------------
console.log('14. an artist');
{
  listing[pubUrl(5)] = [album(502), album(501), album(503), album(504, { id: 0 })];
  AGE[9501] = 10; AGE[9502] = 30; AGE[9503] = 2;
  await seed({ 'bmb:artists:guest': JSON.stringify({ [guid('pub', 5)]: { feedGuid: guid('pub', 5), feedUrl: pubUrl(5), title: 'Old Five', addedAt: 1 } }) });
  await openFollowing();
  await firstCheck();
  await js(`document.querySelector('[data-artist-strip] li a').click()`);
  t.ok('a picture opens the artist\'s page', await until(`location.pathname === '/music/artist' && new URLSearchParams(location.search).get('feed') === ${JSON.stringify(pubUrl(5))}`, 10000));
  await until(`document.querySelectorAll('[data-artist-page] li').length === 4`, 10000);
  t.equal('the name', await js(`document.querySelector('h1').textContent`), 'Five, As The Feed Says');
  t.equal('the albums, newest first, the undated one last', await titlesIn('[data-artist-page]'), ['Album 503', 'Album 501', 'Album 502', 'Album 504']);
  t.ok('4 albums', /4 albums/.test(await text()));
  t.equal('no horizontal overflow', await overflow(), 0);
  t.equal('every control is 44×44', await small(), []);
  await js(`document.querySelector('[data-artist-follow-button]').click()`);
  await wait(300);
  t.equal('FOLLOWING stops the follow', await stored('bmb:artists:guest'), {});
  t.equal('...and stays, to follow again', await js(`document.querySelector('[data-artist-follow-button]').getAttribute('aria-label')`), 'Follow Five, As The Feed Says');
  await js(`document.querySelector('[data-artist-follow-button]').click()`);
  await wait(300);
  t.equal('...which writes the feed\'s guid and address', Object.values(await stored('bmb:artists:guest')).map((f) => [f.feedGuid, f.feedUrl]), [[guid('pub', 5), pubUrl(5)]]);
  const n = asked.publisher.length;
  await js(`[...document.querySelectorAll('[data-artist-page] li button:not([data-cover-play])')].find((b) => /Album 501/.test(b.textContent)).click()`);
  await until(`location.pathname === '/music/view'`, 8000);
  await clickText('/back to artist/i');
  t.ok('an album opens, and Back returns to the artist', await until(`location.pathname === '/music/artist' && document.querySelectorAll('[data-artist-page] li').length === 4`, 10000));
  t.equal('...with no new request', asked.publisher.length, n);
  await clickText('/back to following/i');
  t.ok('and Back again to Following, not to the album', await until(`location.pathname === '/music/for-you'`, 8000));

  // A feed that states a followed artist's guid is not that artist: guids are
  // public, and nobody checks who states one.
  const COPY = pubUrl(66);
  listing[COPY] = [album(6601)];
  face[COPY] = { guid: guid('pub', 5), title: 'A Copy', image: 'https://art.example.invalid/copy.jpg' };
  await seed({ 'bmb:artists:guest': JSON.stringify({ [guid('pub', 5)]: { feedGuid: guid('pub', 5), feedUrl: pubUrl(5), title: 'Five', addedAt: 1 } }),
    'bmb:artist_faces:guest': JSON.stringify({ [guid('pub', 5)]: { title: 'Five', at: 1 } }) });
  await send('Page.navigate', { url: `${APP}/music/artist?feed=${encodeURIComponent(COPY)}` });
  await until(`document.querySelectorAll('[data-artist-page] li').length === 1`, 15000);
  await wait(400);
  t.equal('a copied guid does not rename the followed artist on this device', await stored('bmb:artist_faces:guest'), { [guid('pub', 5)]: { title: 'Five', at: 1 } });
  t.equal('...the page offers no button for them', await js(`document.querySelectorAll('[data-artist-page] [data-artist-follow-button]').length`), 0);
  t.ok('...but says where they are', /^You follow Five at another address\./.test(await js(`document.querySelector('[data-artist-elsewhere]')?.textContent ?? ''`)));
  await js(`window.__same = true; document.querySelector('[data-artist-elsewhere] a').click()`);
  t.ok('...and leads to all artists, with no page load (the music plays on)', await until(`location.pathname === '/music/artists' && window.__same === true && /Following Five/.test(document.querySelector('[data-artist-row] button')?.getAttribute('aria-label') ?? '')`, 10000));
  await clickText('/back to artist/i');
  t.ok('...and Back returns', await until(`location.pathname === '/music/artist' && !!document.querySelector('[data-artist-elsewhere]')`, 10000));
  // The same copy, of an artist in the shared FAVORITES.
  face[COPY] = { guid: P1.podcastGuid, title: 'A Copy' };
  await seed({ 'bmb:favorites:guest': FAVS([P1, FAV_ALBUM]) });
  await send('Page.navigate', { url: `${APP}/music/artist?feed=${encodeURIComponent(COPY)}` });
  t.ok('a copy of a favorite artist: the same line', await until(`/You follow .*Artist One at another address/.test(document.querySelector('[data-artist-elsewhere]')?.textContent ?? '')`, 15000));
  t.equal('...and no heart in the page\'s head', await js(`document.querySelector('[data-artist-page]').firstElementChild.querySelectorAll('button').length`), 0);
  // A favorite another app wrote in the half this device does not write: maybe a
  // PRIVATE entry. A control could publish it in the open.
  await seed({ 'bmb:favorites:guest': FAVS([{ ...P1, carried: true }]) });
  await send('Page.navigate', { url: `${APP}/music/artists` });
  t.ok('a carried favorite: its row says so', await until(`!!document.querySelector('[data-artist-row] [data-artist-carried]')`, 15000));
  t.equal('...with no control', await js(`document.querySelectorAll('[data-artist-row] button').length`), 0);
  await send('Page.navigate', { url: `${APP}/music/artist?feed=${encodeURIComponent(pubUrl(1))}` });
  t.ok('...and so does its page', await until(`!!document.querySelector('[data-artist-page] [data-artist-carried]')`, 15000));
  t.equal('...with no control', await js(`document.querySelector('[data-artist-page]').firstElementChild.querySelectorAll('button').length`), 0);
  // Any other favorite: stop and follow again puts the entry back as it was.
  const HINT = { id: 0, podcastGuid: P1.podcastGuid, title: 'Artist One', url: pubUrl(1), medium: 'publisher', addedAt: 1700000000000 };
  await seed({ 'bmb:favorites:guest': FAVS([HINT]) });
  await send('Page.navigate', { url: `${APP}/music/artists` });
  await until(`!!document.querySelector('[data-artist-row] button')`, 15000);
  for (const want of [0, 1]) {
    await js(`document.querySelector('[data-artist-row] button').click()`);
    await wait(400);
    t.equal(`the heart of an unresolved favorite, ${want ? 'again' : 'once'}`, Object.values(await stored('bmb:favorites:guest')).map((f) => f.medium), want ? ['publisher'] : []);
  }
  // An artist feed that states the guid of a SHOW in the favorites.
  const SHOW = { id: 77001, podcastGuid: guid('show', 1), title: 'A Show', url: 'https://feeds.example.invalid/show.xml', medium: 'podcast', addedAt: 1700000000000 };
  face[COPY] = { guid: SHOW.podcastGuid, title: 'Borrowed Guid' };
  await seed({ 'bmb:favorites:guest': FAVS([SHOW]) });
  const favsBefore = Object.keys(await stored('bmb:favorites:guest'));
  await send('Page.navigate', { url: `${APP}/music/artist?feed=${encodeURIComponent(COPY)}` });
  await until(`!!document.querySelector('[data-artist-follow-button]')`, 15000);
  for (const want of [1, 0]) {
    await js(`document.querySelector('[data-artist-follow-button]')?.click()`);
    await wait(400);
    t.equal(`a guid borrowed from a favorite show: ${want ? 'FOLLOW follows' : 'the next press stops'}, on this device`, Object.keys(await stored('bmb:artists:guest')).length, want);
    t.equal('...and the show stays a favorite', Object.keys(await stored('bmb:favorites:guest')), favsBefore);
  }

  // A dead feed.
  await send('Page.navigate', { url: `${APP}/music/artist?feed=${encodeURIComponent(pubUrl(3))}` });
  t.ok('a feed that does not answer says so, with a retry', await until(`/Could not load the albums\\./.test(document.querySelector('main').innerText) && /try again/i.test(document.querySelector('main').innerText)`, 15000));
  await send('Page.navigate', { url: `${APP}/music/artist?feed=${encodeURIComponent('javascript:alert(1)')}` });
  t.ok('an address that is not http(s) is no artist', await until(`/This link names no artist/.test(document.querySelector('main')?.innerText ?? '')`, 10000));

  // The link that existed before.
  await send('Page.navigate', { url: `${APP}/?publisher=${encodeURIComponent(pubUrl(5))}` });
  t.ok('the old /?publisher= link goes on to the artist\'s page', await until(`location.pathname === '/music/artist' && document.querySelectorAll('[data-artist-page] li').length === 4`, 20000));
  slow[pubUrl(5)] = 2500;
  await send('Page.navigate', { url: `${APP}/?publisher=${encodeURIComponent(pubUrl(5))}` });
  await until(`/loading albums/i.test(document.body.textContent)`, 15000);
  await js(`document.querySelector('nav a[href="/podcasts"]').click()`);
  t.ok('a reader who left while it loaded', await until(`location.pathname === '/podcasts'`, 2000));
  await wait(3500);
  t.equal('...is not pulled to the artist', await js(`location.pathname`), '/podcasts');
  delete slow[pubUrl(5)];
  listing[pubUrl(12)] = [playlist(1201)];
  listing[pubUrl(13)] = [{ ...album(1301, { title: 'A Podcast' }), medium: 'podcast' }];
  await send('Page.navigate', { url: `${APP}/?publisher=${encodeURIComponent(pubUrl(13))}` });
  t.ok('a podcast publisher\'s old link stays on Home: it is no artist', await until(`/A Podcast/.test(document.body.textContent)`, 20000) && await js(`location.pathname === '/'`));
  await send('Page.navigate', { url: `${APP}/?publisher=${encodeURIComponent(pubUrl(12))}` });
  t.ok('a playlist maker\'s old link still opens on Home', await until(`/Playlist 1201/.test(document.body.textContent)`, 20000) && await js(`location.pathname === '/'`));
}

// ---- 15. a new track of a saved album -------------------------------------
console.log('15. a new track');
{
  const SAVED = { id: 9501, podcastGuid: guid('alb', 501), title: 'Album 501', author: 'e2e', url: albumUrl(501), medium: 'music', addedAt: 1700000000000 };
  const newTrack = { ...track(9501, 2), datePublished: nowSec() - DAY };
  fresh[9501] = [];
  await seed({ 'bmb:favorites:guest': FAVS([SAVED]) });
  await openFollowing();
  await wait(3500);
  fresh[9501] = [newTrack];
  await js(`(() => { for (const k of Object.keys(localStorage)) if (k.startsWith('bmb:newmarks')) { const r = JSON.parse(localStorage.getItem(k)); r.checkedAt = 0;
    for (const f in r.marks ?? {}) r.marks[f] = { ...r.marks[f], since: 1, newest: 1 }; localStorage.setItem(k, JSON.stringify(r)); } return true; })()`);
  await openFollowing();
  t.ok('the track is a row of the list', await until(`/Track 2/.test(document.querySelector('[data-following-group]')?.textContent ?? '')`, 12000), JSON.stringify(await js(`Object.fromEntries(Object.keys(localStorage).filter((k) => k.startsWith('bmb:newmarks')).map((k) => [k, localStorage.getItem(k)]))`)));
  t.ok('...that says it is a track, and of which album', /new track · /.test(await text()) && /Album 501/.test(await text()));
  for (const w of [320, 360, 390]) {
    await phone(w);
    await wait(200);
    t.ok(`${w}px: the track's line stays left of its ♡`, await js(`(() => { const li = [...document.querySelectorAll('[data-following-group] li')].find((e) => /Track 2/.test(e.textContent));
      const heart = [...li.querySelectorAll('button')].at(-1).getBoundingClientRect();
      return [...li.querySelectorAll('span')].filter((s) => /new track/.test(s.textContent)).every((s) => [...s.getClientRects()].every((r) => r.right <= heart.left)); })()`));
  }
  await js(`document.querySelector('[aria-label="Play Track 2"]')?.click()`);
  t.ok('its cover plays the track from its feed', await until(`/Track 2/.test(document.querySelector('[data-mini-player]')?.textContent ?? '')`, 10000));
  t.ok('...whose record was read, not the list\'s row', asked.feed.includes('id=9501'));
}

// ---- 16. an album names an artist, and the artist's address says who it is --
// `16a` and `16b` are one guid at two addresses: only one is the followed artist.
console.log('16. ♡ ARTIST goes by the address');
{
  const real = PUB(16, 'Artist Sixteen');
  const other = { ...PUB(17, 'Another Artist'), podcastGuid: real.podcastGuid };
  listing[real.url] = [album(1601)];
  listing[other.url] = [album(1701)];
  AGE[10601] = 3;
  AGE[10701] = 4;
  // The other artist's own feed says the same guid: it proves nothing.
  face[real.url] = { guid: real.podcastGuid, title: real.title };
  face[other.url] = { guid: real.podcastGuid, title: other.title };
  ALBUM_PAGES[9416] = albumPage(9416, 'Album By Sixteen', { ...real, url: `${real.url.replace('https:', 'http:')}/` });
  ALBUM_PAGES[9417] = albumPage(9417, 'Album By Another', other);
  const OLD = { [real.podcastGuid]: { feedGuid: real.podcastGuid, feedUrl: real.url, title: real.title, addedAt: 1700000000000 } };
  const held = async () => Object.values(await stored('bmb:artists:guest') ?? {}).map((f) => [f.title, f.feedUrl]).sort();
  const openAlbum = async (id, name) => {
    await send('Page.navigate', { url: `${APP}/?feed=${id}` });
    await until(`${name}.test(document.body.textContent) && !!document.querySelector('[data-artist-follow] button')`, 15000);
    await wait(300);
  };
  const lit = () => js(`document.querySelector('[data-artist-follow] button')?.getAttribute('aria-pressed')`);
  const press = async () => { await js(`document.querySelector('[data-artist-follow] button').click()`); await wait(300); };

  await seed({ 'bmb:favorites:guest': FAVS([]), 'bmb:artists:guest': JSON.stringify(OLD) });
  await openAlbum(9417, '/Album By Another/');
  t.equal('another artist under the same guid is not the one followed', await lit(), 'false');
  const both = [[other.title, other.url], [real.title, real.url]];
  await press();
  t.equal('one press: both are followed, each at its own address', await held(), both);
  t.equal('...and the chip is on', await lit(), 'true');
  await press();
  const { feedGuid, feedUrl, title, addedAt, ...more } = (await stored('bmb:artists:guest'))[real.podcastGuid] ?? {};
  t.equal('two presses: the first follow is as it was', [await held(), { feedGuid, feedUrl, title, addedAt }, more], [[[real.title, real.url]], OLD[real.podcastGuid], {}]);
  await press();
  t.equal('three presses: both again', await held(), both);
  await openFollowing();
  await firstCheck();
  t.equal('Following shows both artists', (await strip()).map((n) => n.replace(/^NEW /, '')).sort(), [other.title, real.title]);
  t.equal('...with the newest album of each', (await rowTitles()).sort(), ['Album 1601', 'Album 1701']);

  // The followed artist's own album, whose feed spells the address another way.
  await openAlbum(9416, '/Album By Sixteen/');
  t.equal('the artist followed before the update is still followed', await lit(), 'true');
  await press();
  t.equal('a press stops that one only', await held(), [[other.title, other.url]]);
  await press();
  t.equal('the next press brings it back', (await held()).map(([n]) => n), [other.title, real.title]);

  // The first artist is a shared favorite: the stamp stands for that one alone.
  await seed({ 'bmb:favorites:guest': FAVS([real]), 'bmb:artists:guest': '{}' });
  await openAlbum(9417, '/Album By Another/');
  t.equal('the other artist, under the guid of a favorite, still has the chip', [await lit(), await js(`/ARTIST IN FAVORITES/.test(document.body.textContent)`)], ['false', false]);
  await send('Page.navigate', { url: `${APP}/?feed=9416` });
  t.equal('...and the favorite itself has the stamp', [await until(`/ARTIST IN FAVORITES/.test(document.body.textContent)`, 15000), await js(`!!document.querySelector('[data-artist-follow]')`)], [true, false]);
  await seed({ 'bmb:favorites:guest': FAVS([]), 'bmb:artists:guest': JSON.stringify({ ...OLD, 'at:x': { feedGuid: 'at:x', feedUrl: other.url, title: other.title, addedAt: 5 } }) });

  // Their own pages: each says and stops its own follow.
  await send('Page.navigate', { url: `${APP}/music/artist?feed=${encodeURIComponent(other.url)}` });
  await until(`/^following/i.test(document.querySelector('[data-artist-follow-button]')?.textContent.replace(/[♥♡\\s]/g, '') ?? '')`, 15000);
  await js(`document.querySelector('[data-artist-follow-button]')?.click()`);
  await wait(300);
  t.equal('the other artist\'s page stops that follow, and not the first', (await held()).map(([n]) => n), [real.title]);
}
}

if (runs(5)) {
// ---- 17. an album leads to its artist -------------------------------------
console.log('17. an album leads to its artist');
{
  const long = 'An Artist With A Very Long Name Who Plays With Everybody In The Whole Of The Harbour';
  const make = (id, title, pub, more = {}) => {
    const a = albumPage(id, title, pub);
    Object.assign(a.podcast, more);
    a.episodes = Array.from({ length: 24 }, (_, i) => ({ ...track(id, i + 1), duration: 240, enclosureUrl: `http://media.${DOMAIN}/t-${id}-${i + 1}.wav?s=240` }));
    ALBUM_PAGES[id] = a;
    const record = { ...a.podcast };
    delete record.publisherFeed; // from RSS only
    BY_GUID[record.podcastGuid] = record;
    return a.podcast;
  };
  const ART = PUB(20, 'Artist Twenty');
  const demos = make(9420, 'Harbour Demos', ART);
  const same = make(9421, 'Artist Twenty', ART);
  const longs = make(9422, 'Long Names', { ...ART, title: long });
  const none = make(9423, 'No Artist Feed', ART, { publisherFeed: undefined });
  const byMaker = make(9424, 'Names A Maker', PUB(24, 'A Maker'));
  const byPods = make(9425, 'Names A Podcast Network', PUB(25, 'A Network'));
  const short = make(9426, 'Short Name', { ...ART, title: 'X' });
  listing[ART.url] = [album(2001), album(2002)];
  listing[pubUrl(24)] = [playlist(2401), playlist(2402)];
  listing[pubUrl(25)] = [{ ...album(2501, { title: 'A Podcast' }), medium: 'podcast' }];
  AGE[11001] = 3;
  AGE[11002] = 9;
  for (const [n, title] of [[20, 'Artist Twenty'], [24, 'A Maker'], [25, 'A Network'], [27, 'Dead Artist']]) {
    BY_GUID[guid('pub', n)] = { id: 8000 + n, podcastGuid: guid('pub', n), title, author: title, url: pubUrl(n), medium: 'publisher' };
    face[pubUrl(n)] = { guid: guid('pub', n), title };
  }

  const LINK = '[data-artist-link]';
  const open = async (p) => {
    await send('Page.navigate', { url: `${APP}/?album=${p.podcastGuid}` });
    await until(`location.pathname === '/music/view' && document.querySelectorAll('h2').length > 0 && /Track 24/.test(document.body.textContent)`, 20000);
    await wait(200);
  };
  const link = () => js(`(() => { const a = document.querySelector('${LINK}'); if (!a) return null;
    const r = a.getBoundingClientRect(); const chip = document.querySelector('[data-artist-follow] button').getBoundingClientRect();
    return { tag: a.tagName, href: a.getAttribute('href'), text: a.textContent, label: a.getAttribute('aria-label'), w: r.width, h: r.height,
      line: getComputedStyle(a).textDecorationLine, inTitle: !!a.closest('h2'), clearOfChip: r.bottom <= chip.top, right: r.right <= innerWidth,
      hit: document.elementFromPoint(r.left + r.width / 2, r.top + 2) === a && document.elementFromPoint(r.left + r.width / 2, r.bottom - 2) === a }; })()`);
  const onArtist = (n) => `location.pathname === '/music/artist' && new URLSearchParams(location.search).get('feed') === ${JSON.stringify(pubUrl(n))}`;
  const sound = () => js(`(() => { const a = document.querySelector('audio'); return a && !a.paused ? a.currentTime : -1; })()`);

  await seed({ 'bmb:favorites:guest': FAVS([]) });
  for (const [width, name] of [[390, 'phone'], [1440, 'desktop']]) {
    if (width === 390) await phone(390);
    else await send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
    await open(demos);
    const a = await link();
    t.equal(`${name}: the artist's name is a link to the artist's page`, a && [a.tag, a.href, a.text, a.label, a.line, a.inTitle],
      ['A', `/music/artist?feed=${encodeURIComponent(ART.url)}`, 'Artist Twenty', 'Artist Twenty, artist page', 'underline', false]);
    t.ok('...24×24 or more, all of it to press, and clear of ♡ ARTIST', a && a.w >= 24 && a.h >= 24 && a.hit && a.clearOfChip, JSON.stringify(a));
    t.equal('...no horizontal overflow', await overflow(), 0);

    // The sound, then the press.
    // A real press: Chrome plays nothing on a scripted click. Not `autoplay` for the
    // whole browser: section 4's album then fails on its dead sound and skips a track.
    const at = await js(`(() => { window.__same = true; const r = document.querySelector('button[aria-label="Play album from the start"]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: 1 });
    t.ok('the album plays', await until(`(() => { const a = document.querySelector('audio'); return !!a && !a.paused && a.currentTime > 0.3; })()`, 15000));
    await js(`window.scrollTo(0, 60)`);
    await wait(200);
    const was = await js(`[location.pathname + location.search, scrollY]`);
    const before = await sound();
    if (name === 'phone') await js(`document.querySelector('${LINK}').click()`);
    else {
      // By the keyboard: Tab to it, see the ring, Enter.
      await js(`document.querySelector('[aria-label="Play album from the start"]').focus()`);
      const key = async (k, code) => { for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: k, code: k, windowsVirtualKeyCode: code, ...(k === 'Enter' && type === 'keyDown' && { text: '\r' }) }); };
      await key('Tab', 9);
      t.equal('Tab reaches the name, with a focus ring', await js(`(() => { const a = document.activeElement; const c = getComputedStyle(a); return [a.matches('${LINK}'), c.outlineStyle, c.outlineWidth]; })()`), [true, 'solid', '2px']);
      await key('Enter', 13);
    }
    t.ok('a press opens the artist\'s page', await until(`${onArtist(20)} && document.querySelectorAll('[data-artist-page] li').length === 2`, 10000));
    t.equal('...with the name', await js(`document.querySelector('h1').textContent`), 'Artist Twenty');
    await wait(600);
    const there = await sound();
    t.ok('...and the sound goes on, with no page load', there > before && await js(`window.__same === true`), `${before} → ${there}`);
    t.ok('"back to album"', await clickText('/back to album/i'));
    t.ok('...returns to the album', await until(`location.pathname + location.search === ${JSON.stringify(was[0])} && /Track 24/.test(document.body.textContent) && !!document.querySelector('${LINK}')`, 10000));
    t.ok('...at its place', await until(`Math.abs(scrollY - ${was[1]}) <= 2`, 5000), `${was[1]} → ${await js('scrollY')}`);
    await wait(400);
    const back = await sound();
    t.ok('...and the sound goes on', back > there && await js(`window.__same === true`), `${there} → ${back}`);
    // The browser's own Back does the same.
    await js(`document.querySelector('${LINK}').click()`);
    await until(onArtist(20), 10000);
    await js(`history.back()`);
    t.ok('the browser\'s Back returns to the album too', await until(`location.pathname + location.search === ${JSON.stringify(was[0])} && !!document.querySelector('${LINK}')`, 10000));

    await open(same);
    const b = await link();
    t.equal('an album named after its artist: the title is the link, and the name stands once', b && [b.inTitle, b.text, b.label, b.line, await js(`(document.querySelector('header h2').parentElement.innerText.match(/Artist Twenty/g) ?? []).length`)],
      [true, 'Artist Twenty', 'Artist Twenty, artist page', 'underline', 1]);
    t.ok('...24×24 or more, clear of ♡ ARTIST', b && b.w >= 24 && b.h >= 24 && b.clearOfChip, JSON.stringify(b));
    await open(short);
    const x = await link();
    t.ok('a name of one letter is 24×24 too', x && x.text === 'X' && x.w >= 24 && x.h >= 24, JSON.stringify(x));
    await open(longs);
    const l = await link();
    t.ok('a long name stays on the screen, clear of ♡ ARTIST', l && l.text === long && l.right && l.clearOfChip && await overflow() === 0, JSON.stringify(l));
  }

  await phone(390);
  await open(none);
  t.equal('an album with no artist feed: the name is plain text', await js(`[!!document.querySelector('${LINK}'), document.querySelector('header h2').nextElementSibling?.textContent]`), [false, 'Artist Twenty']);
  await open(byMaker);
  await js(`document.querySelector('${LINK}').click()`);
  t.ok('a feed of playlists is a list of playlists', await until(`${onArtist(24)} && /2 playlists/.test(document.querySelector('[data-artist-page]').innerText) && document.querySelectorAll('[data-artist-page] li').length === 2`, 10000));
  await open(byPods);
  await js(`document.querySelector('${LINK}').click()`);
  t.ok('a publisher of podcasts is a list of feeds, not "1 album"', await until(`${onArtist(25)} && /1 feed\\b/.test(document.querySelector('[data-artist-page]').innerText) && /A Podcast/.test(document.querySelector('[data-artist-page]').innerText)`, 10000));

  // An artist's own guid.
  slow[ART.url] = 1200;
  await send('Page.navigate', { url: `${APP}/?album=${ART.podcastGuid}` });
  t.ok('an artist\'s own guid says that it loads', await until(`/loading the artist/.test(document.body.textContent)`, 10000));
  t.ok('...and opens the artist\'s page, with the albums', await until(`${onArtist(20)} && document.querySelectorAll('[data-artist-page] li').length === 2`, 15000));
  delete slow[ART.url];
  await send('Page.navigate', { url: `${APP}/?podcast=${ART.podcastGuid}` });
  t.ok('...by ?podcast= too', await until(`${onArtist(20)} && document.querySelectorAll('[data-artist-page] li').length === 2`, 15000));
  for (const [n, title, why] of [[25, 'A Network', 'a publisher of podcasts'], [27, 'Dead Artist', 'a listing nobody could read']]) {
    ALBUM_PAGES[8000 + n] = { podcast: BY_GUID[guid('pub', n)], episodes: [] };
    await send('Page.navigate', { url: `${APP}/?album=${guid('pub', n)}` });
    t.ok(`${why} opens as before`, await until(`location.pathname === '/music/view' && document.querySelector('header h2')?.textContent === ${JSON.stringify(title)}`, 15000), await js('location.href'));
  }
}
}
media.close();

t.equal('no uncaught page errors', pageErrors, []);
console.log(`\n${t.count - t.fails}/${t.count} passed`);
await exit(t.fails ? 1 : 0);
