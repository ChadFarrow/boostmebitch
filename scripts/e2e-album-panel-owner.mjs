// The fullscreen player's Album / Playlist panel, when ONE SONG is a row of two
// lists: its album, and a playlist that names it. Driven in a real browser with
// in-app navigation (a `Page.navigate` would drop what is playing) against
// canned `/api/*` answers.
//
// THE BUG (full-code review 2026-11-19, components/fullscreen-player.tsx:1550).
// The panel lists `episodeQueue`, which is the list the listener OPENED LAST, not
// the list the playing track came from. #633 gated it on "the playing track is a
// row of `episodeQueue`" — but `isPlayingRow` matches on the Podcast Index id, and
// a playlist row for a song carries the same id as the album's row. So: play a
// song from its album, then open a playlist that holds it, and the panel read
// "Album · 3 tracks" over the PLAYLIST's rows, and a tap played another album's
// song under this album's show. The reverse (play from the playlist, open the
// album) labelled the album's rows "Playlist".
//
// WHAT IT PINS:
//   1. Album A plays a1, then playlist P (which holds a1) is opened: no panel.
//   2. P plays a1, then album A is opened: no panel.
//   3. (must still work) A plays a1, A stays open: the Album panel lists A.
//   4. (must still work) P plays b1, P stays open: the Playlist panel lists P.
//   5. Phone emulation (390×844): case 3, no sideways overflow.
//
// THE SECOND BUG (the same review; fixed 2026-11-28). #697 fixed
// the panel and left the STEP: ⏭, ⏮ and the end of a track (`stepTo`) still
// walked `episodeQueue`, the list opened last, under the playing song's show. So a
// song played from album A went on, after playlist P was opened, to P's next row
// — another album's song — and a song of A that P does not hold stopped at its
// end. The store now keeps the playing show's list when a page writes another
// show's list over it, and steps through the list of the show that plays only
// (`playingShowList`, `keepPlayingShowList` in lib/util.ts, pinned by
// `check:queue`).
//
//   6. A plays A1, P opened: ⏭ plays A2, ⏮ goes back to A1, and album B opened
//      after P changes nothing.
//   7. A plays A1, P opened: A1 ENDS, and A2 plays.
//   8. P plays A1, A opened: ⏭ plays P's next row, B2 — not A2.
//   9. A plays A2 (a song P does not hold), P opened: ⏭ is on and plays A3; on
//      A3, the last of A, ⏭ is off.
//  10. (must still work) A plays A1 with A open: ⏭ plays A2. P plays B1 with P
//      open: ⏭ plays P's next row, A1.
//  11. Phone emulation (390×844): case 6 through the fullscreen player's ⏭.
//
// Every `/api/*` request is answered from a canned body; the tab is muted.
//
//   npm run build && npm run start          (or any server on BMB_APP)
//   BMB_APP=http://localhost:3000 npm run e2e:albumpanel

import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';

const APP = process.env.BMB_APP ?? process.env.E2E_APP ?? 'http://localhost:3000';

const ALBUM = {
  id: 5001, podcastGuid: 'e2e-album-a', title: 'E2E Album A', author: 'Artist A',
  description: '', medium: 'music', url: 'https://example.com/e2e-album-a.xml', image: '',
};
const PLAYLIST = {
  id: 6001, podcastGuid: 'e2e-playlist-p', title: 'E2E Playlist P', author: 'Curator',
  description: '', medium: 'musicl', url: 'https://example.com/e2e-playlist-p.xml', image: '',
};
const song = (id, guid, feed, title, n) => ({
  id, guid, podcastGuid: feed.podcastGuid, feedId: feed.id, title, episode: n,
  enclosureUrl: `/api/e2e-audio.wav?t=${guid}`, datePublished: 1697414400 + n, duration: 120, feedTitle: feed.title,
});
const ALBUM_B = {
  id: 7001, podcastGuid: 'e2e-album-b', title: 'E2E Album B', author: 'Artist B',
  description: '', medium: 'music', url: 'https://example.com/e2e-album-b.xml', image: '',
};
const A1 = song(201, 'a1', ALBUM, 'Song A1', 1);
const A2 = song(202, 'a2', ALBUM, 'Song A2', 2);
const A3 = song(203, 'a3', ALBUM, 'Song A3', 3);
const B1 = song(301, 'b1', ALBUM_B, 'Song B1', 1);
const B2 = song(302, 'b2', ALBUM_B, 'Song B2', 2);
const ALBUM_ROWS = [A1, A2, A3];
// The playlist's copy of A1 carries A1's own ids, as `/api/playlist` resolves it.
const PLAYLIST_ROWS = [B1, { ...A1 }, B2];
// Two minutes of 8 kHz 8-bit silence, so a track cannot END mid-scenario and
// move on. A WAV, not copies of public/boost.mp3: its duration is exact, so case
// 7 can seek to the last moment and the track ends (the joined MP3s' estimate
// grew after the seek, and the element sat two seconds short of the end).
function silentWav(seconds) {
  const rate = 8000;
  const n = rate * seconds;
  const b = Buffer.alloc(44 + n, 128);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n, 4); b.write('WAVE', 8);
  b.write('fmt ', 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate, 28); b.writeUInt16LE(1, 32); b.writeUInt16LE(8, 34);
  b.write('data', 36); b.writeUInt32LE(n, 40);
  return b;
}
const AUDIO = silentWav(120);

await requireApp(APP, `Nothing is serving ${APP}. Start it with \`npm run build && npm run start\`.`);
const t = checker();
const section = (s) => console.log(`\n${s}`);

const { page } = await launchChrome({ name: 'album-panel-owner', autoplay: true, args: ['--disable-gpu'] });
const { send, js, until } = page;

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64');
function answer(pathname, q) {
  if (pathname === '/api/by-guid') {
    return { podcast: q.get('guid') === PLAYLIST.podcastGuid ? PLAYLIST : ALBUM };
  }
  if (pathname === '/api/feed') {
    const isAlbum = q.get('id') === String(ALBUM.id) || q.get('url') === ALBUM.url;
    const isAlbumB = q.get('id') === String(ALBUM_B.id) || q.get('url') === ALBUM_B.url;
    if (isAlbumB) return { podcast: ALBUM_B, episodes: [B1, B2] };
    return isAlbum ? { podcast: ALBUM, episodes: ALBUM_ROWS } : { podcast: PLAYLIST, episodes: [] };
  }
  if (pathname === '/api/playlist') {
    return { podcast: PLAYLIST, episodes: PLAYLIST_ROWS, total: 3, offset: 0, nextOffset: null, notFound: 0, couldNotAsk: 0, sourceShow: null };
  }
  if (pathname === '/api/search') {
    const text = q.get('q') ?? '';
    const want = /playlist/i.test(text) ? PLAYLIST : /album b/i.test(text) ? ALBUM_B : ALBUM;
    return { feeds: [want], type: q.get('type') ?? 'all', total: 1 };
  }
  if (pathname === '/api/live-shows') return { items: [], unverifiedFeeds: 0, truncated: false };
  return {};
}
await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/*', requestStage: 'Request' }] });
page.on(async (m) => {
  if (m.method !== 'Fetch.requestPaused') return;
  const { requestId, request } = m.params;
  const u = new URL(request.url);
  if (u.pathname === '/api/e2e-audio.wav') {
    // Ranges answered as a host does, so case 7 can seek to a track's last
    // moment: with `accept-ranges: none` the element kept its place and the
    // track never ended.
    const range = /bytes=(\d+)-(\d*)/.exec(Object.entries(request.headers).find(([k]) => k.toLowerCase() === 'range')?.[1] ?? '');
    const start = range ? Number(range[1]) : 0;
    const end = range && range[2] ? Math.min(Number(range[2]), AUDIO.length - 1) : AUDIO.length - 1;
    await send('Fetch.fulfillRequest', {
      requestId, responseCode: range ? 206 : 200,
      responseHeaders: [
        { name: 'content-type', value: 'audio/wav' },
        { name: 'accept-ranges', value: 'bytes' },
        { name: 'content-length', value: String(end - start + 1) },
        ...(range ? [{ name: 'content-range', value: `bytes ${start}-${end}/${AUDIO.length}` }] : []),
      ],
      body: AUDIO.subarray(start, end + 1).toString('base64'),
    });
    return;
  }
  await send('Fetch.fulfillRequest', {
    requestId, responseCode: 200,
    responseHeaders: [{ name: 'content-type', value: 'application/json' }],
    body: b64(answer(u.pathname, u.searchParams)),
  });
});
await send('Page.enable');
await send('Runtime.enable');

const INPUT = `document.querySelector('input.input[enterkeyhint="search"]')`;
async function deepLink(feed, firstRow) {
  // The app restores the last-played item on load, so each case starts from an
  // empty origin — or a row press on that item would PAUSE it, not play it here.
  await send('Storage.clearDataForOrigin', { origin: new URL(APP).origin, storageTypes: 'local_storage,session_storage,indexeddb' });
  await send('Page.navigate', { url: `${APP}/?podcast=${feed.podcastGuid}` });
  await until(`document.readyState === 'complete'`, 30000);
  return until(`[...document.querySelectorAll('ul.divide-y > li')].some((el) => el.textContent.includes(${JSON.stringify(firstRow)}))`, 30000);
}
async function playRow(title, guid) {
  const clicked = await js(`(() => {
    const row = [...document.querySelectorAll('ul.divide-y > li')].find((el) => el.textContent.includes(${JSON.stringify(title)}));
    if (!row) return false;
    row.click();
    return true;
  })()`);
  return clicked && until(`(document.querySelector('audio')?.currentSrc ?? '').includes('t=${guid}')`, 10000);
}
/** Opens `feed` the way a listener does: the Home tab (a show opened by a link has no search box on its
 *  page), the search box, then its result row. All in the app, so the player plays on. */
async function openBySearch(feed, query, firstRow) {
  await js(`[...document.querySelectorAll('nav[aria-label="Main"] a')].find((el) => el.getAttribute('href') === '/')?.click()`);
  await until(`!!${INPUT}`, 15000);
  await js(`(() => { const i = ${INPUT}; i.focus(); i.select(); return 1; })()`);
  await send('Input.insertText', { text: query });
  const listed = await until(`[...document.querySelectorAll('button, a')].some((el) => el.textContent.includes(${JSON.stringify(feed.title)}))`, 10000);
  await js(`[...document.querySelectorAll('button, a')].find((el) => el.textContent.includes(${JSON.stringify(feed.title)}))?.click()`);
  return listed && until(`[...document.querySelectorAll('ul.divide-y > li')].some((el) => el.textContent.includes(${JSON.stringify(firstRow)}))`, 15000);
}
async function panel() {
  await js(`document.querySelector('[aria-label^="Open fullscreen player"]')?.click()`);
  await until(`!!document.querySelector('[aria-label="Close fullscreen player"]')`, 5000);
  await wait(500);
  const p = await js(`(() => {
    const el = document.querySelector('[data-track-panel]');
    if (!el) return null;
    return { kind: el.getAttribute('data-track-panel'), head: el.querySelector('p')?.textContent ?? '', rows: [...el.querySelectorAll('li')].map((li) => li.textContent) };
  })()`);
  const overflow = await js('document.documentElement.scrollWidth - document.documentElement.clientWidth');
  await js(`document.querySelector('[aria-label="Close fullscreen player"]')?.click()`);
  await wait(300);
  return { p, overflow };
}

// ------------------------------------------------------------------------------------
section('1. Album A plays A1, then playlist P (which holds A1) is opened');
t.ok('album A is listed', await deepLink(ALBUM, 'Song A1'));
t.ok('A1 plays', await playRow('Song A1', 'a1'));
t.ok('P is opened from the search box', await openBySearch(PLAYLIST, 'e2e playlist', 'Song B1'));
{
  const { p } = await panel();
  t.ok('the fullscreen player shows no track panel (P is not where A1 came from)', p === null, JSON.stringify(p));
}

// ------------------------------------------------------------------------------------
section('2. Playlist P plays A1, then album A is opened');
t.ok('playlist P is listed', await deepLink(PLAYLIST, 'Song B1'));
t.ok('A1 plays from P', await playRow('Song A1', 'a1'));
t.ok('A is opened from the search box', await openBySearch(ALBUM, 'e2e album', 'Song A2'));
{
  const { p } = await panel();
  t.ok('the fullscreen player shows no track panel (A is not where A1 came from)', p === null, JSON.stringify(p));
}

// ------------------------------------------------------------------------------------
section('3. A plays A1 and A stays open (must still work)');
t.ok('album A is listed', await deepLink(ALBUM, 'Song A1'));
t.ok('A1 plays', await playRow('Song A1', 'a1'));
{
  const { p } = await panel();
  t.ok('the Album panel shows', p?.kind === 'album', JSON.stringify(p));
  t.ok('...listing A\'s three songs', p?.rows?.length === 3 && ['Song A1', 'Song A2', 'Song A3'].every((s, i) => p.rows[i].includes(s)), JSON.stringify(p));
}

// ------------------------------------------------------------------------------------
section('4. P plays B1 and P stays open (must still work)');
t.ok('playlist P is listed', await deepLink(PLAYLIST, 'Song B1'));
t.ok('B1 plays', await playRow('Song B1', 'b1'));
{
  const { p } = await panel();
  t.ok('the Playlist panel shows', p?.kind === 'playlist', JSON.stringify(p));
  t.ok('...listing P\'s three rows', p?.rows?.length === 3 && ['Song B1', 'Song A1', 'Song B2'].every((s, i) => p.rows[i].includes(s)), JSON.stringify(p));
}

/** The guid of the item in the player, from the element's source. */
const playingGuid = () => js(`(document.querySelector('audio')?.currentSrc ?? '').match(/[?&]t=([^&]+)/)?.[1] ?? null`);
/** The visible ⏮/⏭ of the given label — the mini-bar's, or the open fullscreen player's. */
const visibleButton = (label) => `[...document.querySelectorAll('[aria-label=${JSON.stringify(label)}]')].find((b) => b.offsetParent !== null)`;
async function press(label) {
  return js(`(() => { const b = ${visibleButton(label)}; if (!b || b.disabled) return false; b.click(); return true; })()`);
}
const isOff = (label) => js(`(() => { const b = ${visibleButton(label)}; return !b ? 'missing' : b.disabled; })()`);
/** Press ⏭ (or ⏮) and wait for `guid` to load; the guid that plays either way. */
async function stepTo(label, guid) {
  const pressed = await press(label);
  await until(`(document.querySelector('audio')?.currentSrc ?? '').includes('t=${guid}')`, 5000);
  return { pressed, now: await playingGuid() };
}
/** Let the playing track END: seek to its last moment once the file is buffered. */
async function endTrack() {
  await until(`(() => { const a = document.querySelector('audio'); return !!a && a.readyState >= 1 && isFinite(a.duration) && a.seekable.length > 0; })()`, 15000);
  await js(`(() => { const a = document.querySelector('audio'); a.currentTime = Math.max(0, a.duration - 0.3); if (a.paused) a.play(); return true; })()`);
}

// ------------------------------------------------------------------------------------
section('6. A plays A1, then P (which holds A1) is opened: ⏭ and ⏮ walk A');
t.ok('album A is listed', await deepLink(ALBUM, 'Song A1'));
t.ok('A1 plays', await playRow('Song A1', 'a1'));
t.ok('P is opened from the search box', await openBySearch(PLAYLIST, 'e2e playlist', 'Song B1'));
t.ok('⏭ is on', (await isOff('Next track')) === false);
{
  const { pressed, now } = await stepTo('Next track', 'a2');
  t.ok('⏭ plays A2, the next song of the album that plays (not P\'s next row, B2)', pressed && now === 'a2', `now ${now}`);
}
{
  const { pressed, now } = await stepTo('Previous track', 'a1');
  t.ok('⏮ goes back to A1', pressed && now === 'a1', `now ${now}`);
}
t.ok('album B is opened from the search box', await openBySearch(ALBUM_B, 'e2e album b', 'Song B1'));
{
  const { pressed, now } = await stepTo('Next track', 'a2');
  t.ok('a second list opened after P changes nothing: ⏭ plays A2', pressed && now === 'a2', `now ${now}`);
}

// ------------------------------------------------------------------------------------
section('7. A plays A1, then P is opened: the END of A1 plays A2');
t.ok('album A is listed', await deepLink(ALBUM, 'Song A1'));
t.ok('A1 plays', await playRow('Song A1', 'a1'));
t.ok('P is opened from the search box', await openBySearch(PLAYLIST, 'e2e playlist', 'Song B1'));
await endTrack();
await until(`!(document.querySelector('audio')?.currentSrc ?? '').includes('t=a1')`, 8000);
{
  const now = await playingGuid();
  const el = await js(`(() => { const a = document.querySelector('audio'); return { t: a.currentTime, d: a.duration, ended: a.ended, paused: a.paused }; })()`);
  t.ok('A1 ends, and A2 plays (not B2)', now === 'a2', `now ${now} ${JSON.stringify(el)}`);
}

// ------------------------------------------------------------------------------------
section('8. P plays A1, then album A is opened: ⏭ walks P');
t.ok('playlist P is listed', await deepLink(PLAYLIST, 'Song B1'));
t.ok('A1 plays from P', await playRow('Song A1', 'a1'));
t.ok('A is opened from the search box', await openBySearch(ALBUM, 'e2e album', 'Song A2'));
{
  const { pressed, now } = await stepTo('Next track', 'b2');
  t.ok('⏭ plays B2, P\'s next row (not A2)', pressed && now === 'b2', `now ${now}`);
}

// ------------------------------------------------------------------------------------
section('9. A plays A2, a song P does not hold, then P is opened');
t.ok('album A is listed', await deepLink(ALBUM, 'Song A2'));
t.ok('A2 plays', await playRow('Song A2', 'a2'));
t.ok('P is opened from the search box', await openBySearch(PLAYLIST, 'e2e playlist', 'Song B1'));
t.ok('⏭ is on', (await isOff('Next track')) === false);
{
  const { pressed, now } = await stepTo('Next track', 'a3');
  t.ok('⏭ plays A3', pressed && now === 'a3', `now ${now}`);
}
t.ok('on A3, the last song of A, ⏭ is off', (await isOff('Next track')) === true);

// ------------------------------------------------------------------------------------
section('10. The list on screen is the list that plays (must still work)');
t.ok('album A is listed', await deepLink(ALBUM, 'Song A1'));
t.ok('A1 plays', await playRow('Song A1', 'a1'));
{
  const { pressed, now } = await stepTo('Next track', 'a2');
  t.ok('A open: ⏭ plays A2', pressed && now === 'a2', `now ${now}`);
}
t.ok('playlist P is listed', await deepLink(PLAYLIST, 'Song B1'));
t.ok('B1 plays', await playRow('Song B1', 'b1'));
{
  const { pressed, now } = await stepTo('Next track', 'a1');
  t.ok('P open: ⏭ plays P\'s next row, A1', pressed && now === 'a1', `now ${now}`);
}

// ------------------------------------------------------------------------------------
section('5. Phone emulation (390×844): case 3');
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
t.ok('album A is listed', await deepLink(ALBUM, 'Song A1'));
t.ok('A1 plays', await playRow('Song A1', 'a1'));
{
  const { p, overflow } = await panel();
  t.ok('the Album panel shows', p?.kind === 'album', JSON.stringify(p));
  t.ok('the page does not overflow sideways', overflow <= 0, `overflow ${overflow}`);
}

// ------------------------------------------------------------------------------------
section('11. Phone emulation (390×844): case 6 through the fullscreen player\'s ⏭');
t.ok('album A is listed', await deepLink(ALBUM, 'Song A1'));
t.ok('A1 plays', await playRow('Song A1', 'a1'));
t.ok('P is opened from the search box', await openBySearch(PLAYLIST, 'e2e playlist', 'Song B1'));
await js(`document.querySelector('[aria-label^="Open fullscreen player"]')?.click()`);
t.ok('the fullscreen player opens', await until(`!!document.querySelector('[aria-label="Close fullscreen player"]')`, 5000));
await wait(400);
{
  const { pressed, now } = await stepTo('Next track', 'a2');
  t.ok('its ⏭ plays A2', pressed && now === 'a2', `now ${now}`);
  const overflow = await js('document.documentElement.scrollWidth - document.documentElement.clientWidth');
  t.ok('the page does not overflow sideways', overflow <= 0, `overflow ${overflow}`);
}
await js(`document.querySelector('[aria-label="Close fullscreen player"]')?.click()`);
await send('Emulation.clearDeviceMetricsOverride');

console.log(`\n${t.count} checks, ${t.fails} failed`);
if (t.fails === 0) console.log('all end-to-end checks passed — nothing left this machine');
await exit(t.fails ? 1 : 0);
