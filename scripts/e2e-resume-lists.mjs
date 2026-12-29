// End-to-end for a RESUME that keeps the list: the page is thrown away while a
// shuffle, an album or a playlist plays, and the next load must come back to
// the same list at the same track, with ⏮ and ⏭ working (docs/ui.md, "A resume
// keeps the list").
//
// Chad, iPhone, 2026-11-30: "I was shuffling an album … when I go back and hit
// play … it picks up the last track I was playing and I don't have Skip or back
// anymore … I'm no longer on the album, just the track. And I can't continue my
// shuffle." iOS discards a page in the background with no `pagehide`, so the
// next open is a fresh load at the start URL. Before this, `bmb:now_playing`
// brought the one song back and every list was gone with the old page.
//
// Usage:
//   npm run dev                                      # in another terminal
//   npm run e2e:resumelists                          # headless
//   APP_URL=http://127.0.0.1:3019 npm run e2e:resumelists -- --headed --keep
//
// WHAT IT PINS:
//
//   1. An album shuffle survives a discard (`Page.crash`, so no `pagehide` runs)
//      and a fresh load at `/`: the song comes back paused, ⏮/⏭ are the
//      shuffle's, Play resumes it, and ⏭/⏮ walk the order dealt before the
//      discard. The list was on disk BEFORE the discard (written when it
//      changed), and it holds no value block: the next track asks its own feed
//      who it pays, as after a tap.
//   2. The same under iPhone emulation (390×844, mobile, an iOS user agent,
//      touch). A frozen and resumed page (the background with no discard)
//      keeps the shuffle as it was.
//   3. The favorites shuffle comes back the same way.
//   4. A playlist shuffle comes back with the page that joined AFTER the press
//      (`extendShuffle`), and with REPEAT on: ⏭ walks all six tracks and wraps.
//   5. An album played IN ORDER comes back on its own list from another route:
//      ⏮/⏭ are "Previous/Next track", the song's end goes on to the next track
//      (`advance via=tracks`) and asks that track's feed who it pays, and the
//      now-playing screen lists the album. Resumed on ANOTHER show's page, the
//      album is kept beside that page's list (`keptQueue`); resumed on the
//      album's own page, the page's list is the one walked.
//   5b. A playlist played in order comes back on its rows.
//   6. A shuffle the listener ENDED before the discard does not come back: a row
//      tap played the album in order, and the album in order is what returns.
//   7. A podcast episode played after a shuffle leaves no list behind.
//   8. Up Next (already on disk) still owns ⏭ after a load.
//   9. Signing out forgets the stored list (a favorites shuffle is the
//      account's own list), and a later change to that shuffle (REPEAT, a page
//      joining late) does not write it back; the song comes back alone, as
//      before. A shuffle dealt after the sign-out is stored.
//  10. A favorites shuffle press whose lookup answers after a sign-out starts
//      nothing and stores nothing (the old account's favorites).
//
// Signed out: no key, so nothing reaches a relay. Every request the lists make
// is answered here.
//
// NOT DRIVEN: a real iPhone. Emulation is Chrome with an iPhone's screen and
// user agent; WebKit's discard, the home-screen app and the gesture rule for
// `play()` need the phone.

import { checker, exit, launchChrome, MINI_BAR, requireApp, wait } from './cdp.mjs';
import { createRelay } from './local-relay.mjs';
import { generateSecretKey, getPublicKey, nip19 } from 'nostr-tools';

const APP = process.env.APP_URL ?? 'http://127.0.0.1:3000';
await requireApp(APP, `Nothing is serving ${APP}. Start it with \`npm run dev\` in another terminal.`);

// The key the lists are kept under (lib/storage.ts `KEYS.playList`).
const LIST_KEY = 'bmb:play_list';

// ---- the audio ------------------------------------------------------------
// Thirty seconds of 8 kHz 8-bit silence, so a track never ends before the test
// asks it to. Ranges are answered, because the test seeks to the end.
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
const AUDIO = silentWav(30);

// ---- the fixture ----------------------------------------------------------
const guid = (prefix, i) => `${prefix}-${String(i).padStart(4, '0')}-4000-8000-000000000000`;
const VALUE = { model: { type: 'lightning', method: 'keysend' }, recipients: [{ name: 'album', type: 'node', address: '02albumvalue', split: 100 }] };

const feed = (n, medium, title, rows, rowTitle) => {
  const podcastGuid = guid('rfeed', n);
  const id = 910000 + n;
  return {
    podcast: { id, podcastGuid, title, author: 'e2e', medium, addedAt: 1700000000000 },
    episodes: Array.from({ length: rows }, (_, k) => ({
      id: 8000 + n * 100 + k, guid: guid(`r${n}t`, k), podcastGuid, feedId: id,
      title: `${rowTitle} ${k}`, episode: k + 1,
      enclosureUrl: `${APP}/api/e2e-audio.wav?f${n}=${k}`,
      value: VALUE,
    })),
  };
};
const ALBUM = feed(1, 'music', 'E2E Resume Album', 6, 'Resume track');
const TALK = feed(2, 'podcast', 'E2E Resume Talk', 3, 'Resume talk');

// A musicL playlist of two pages, three tracks each, every track from another
// feed (its own `podcastGuid`), as `/api/playlist` answers.
const PLAYLIST_GUID = guid('rplaylist', 0);
const PLAYLIST_URL = 'https://feeds.example.invalid/resume-playlist.xml';
const PLAYLIST = { id: 920001, podcastGuid: PLAYLIST_GUID, title: 'E2E Resume Playlist', author: 'e2e', medium: 'musicL', url: PLAYLIST_URL };
const PL_TRACKS = Array.from({ length: 6 }, (_, k) => ({
  id: 8500 + k, guid: guid('plt', k), podcastGuid: guid('plalbum', k), feedId: 930000 + k,
  title: `List track ${k}`, enclosureUrl: `${APP}/api/e2e-audio.wav?pl=${k}`,
  feedTitle: `List album ${k}`, duration: 30,
}));

// Favorites singles, each with the enclosure it was hearted with and nothing
// cached — the usual phone.
const SINGLES = Array.from({ length: 5 }, (_, i) => ({
  itemGuid: guid('rsingle', i), feedGuid: guid('rsfeed', i),
  title: `Resume single ${i}`, podcastTitle: `Single album ${i}`, medium: 'music',
  addedAt: 1700000000000 + i, enclosureUrl: `${APP}/api/e2e-audio.wav?s=${i}`,
}));

// Favorites singles hearted with NO enclosure and nothing cached: the shuffle
// press has to ask `/api/episode-by-guid/batch` first (the cold case), and the
// script holds that answer while `batchGate` is set.
const COLD = Array.from({ length: 3 }, (_, i) => ({
  itemGuid: guid('rcold', i), feedGuid: guid('rcfeed', i),
  title: `Cold single ${i}`, podcastTitle: `Cold album ${i}`, medium: 'music',
  addedAt: 1700000100000 + i,
}));
let batchGate = null;

// ---- the browser ----------------------------------------------------------
const { page } = await launchChrome({ name: 'resumelists', autoplay: true, args: ['--disable-gpu'] });
const { send, js, until } = page;
const t = checker();
const itemValueAsked = [];
const pageErrors = [];

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64');
const fulfillJson = (requestId, body, responseCode = 200) => send('Fetch.fulfillRequest', {
  requestId, responseCode,
  responseHeaders: [{ name: 'content-type', value: 'application/json' }],
  body: b64(body),
});

async function answer(m) {
  if (m.method === 'Runtime.exceptionThrown') {
    pageErrors.push((m.params.exceptionDetails?.exception?.description ?? '').slice(0, 300));
    return;
  }
  if (m.method !== 'Fetch.requestPaused') return;
  const { requestId, request } = m.params;
  const u = new URL(request.url);
  const q = u.searchParams;
  try {
    if (u.pathname === '/api/e2e-audio.wav') {
      const range = Object.entries(request.headers).find(([k]) => k.toLowerCase() === 'range')?.[1];
      const r = range && /bytes=(\d+)-(\d*)/.exec(range);
      const start = r ? Number(r[1]) : 0;
      const end = r && r[2] ? Math.min(Number(r[2]), AUDIO.length - 1) : AUDIO.length - 1;
      const body = AUDIO.subarray(start, end + 1);
      await send('Fetch.fulfillRequest', {
        requestId, responseCode: r ? 206 : 200,
        responseHeaders: [
          { name: 'content-type', value: 'audio/wav' },
          { name: 'accept-ranges', value: 'bytes' },
          { name: 'content-length', value: String(body.length) },
          ...(r ? [{ name: 'content-range', value: `bytes ${start}-${end}/${AUDIO.length}` }] : []),
        ],
        body: body.toString('base64'),
      });
      return;
    }
    if (u.pathname === '/api/audio-probe') { await fulfillJson(requestId, { status: 206 }); return; }
    if (u.pathname === '/api/item-value') {
      itemValueAsked.push(q.get('itemGuid'));
      await fulfillJson(requestId, { read: true, value: { ...VALUE, recipients: [{ ...VALUE.recipients[0], name: `artist ${q.get('itemGuid')}` }] } });
      return;
    }
    if (u.pathname === '/api/playlist') {
      const offset = Number(q.get('offset') ?? 0);
      const rows = PL_TRACKS.slice(offset, offset + 3);
      await fulfillJson(requestId, {
        podcast: PLAYLIST, episodes: rows, total: PL_TRACKS.length, offset,
        nextOffset: offset + 3 < PL_TRACKS.length ? offset + 3 : null,
        notFound: 0, couldNotAsk: 0, sourceShow: null,
      });
      return;
    }
    if (u.pathname === '/api/by-guid' && q.get('guid') === PLAYLIST_GUID) { await fulfillJson(requestId, { podcast: PLAYLIST }); return; }
    if (u.pathname === '/api/feed' && q.get('id') === String(PLAYLIST.id)) { await fulfillJson(requestId, { podcast: PLAYLIST, episodes: [] }); return; }
    const f = u.pathname === '/api/feed' ? [ALBUM, TALK].find((x) => String(x.podcast.id) === q.get('id'))
      : u.pathname === '/api/by-guid' ? [ALBUM, TALK].find((x) => x.podcast.podcastGuid === q.get('guid'))
      : null;
    if (f) {
      await fulfillJson(requestId, u.pathname === '/api/feed'
        ? { podcast: { ...f.podcast, url: `https://feeds.example.invalid/${f.podcast.id}.xml` }, episodes: f.episodes }
        : { podcast: f.podcast });
      return;
    }
    // Nothing else of the app is under test; an empty answer keeps every
    // request off the network.
    if (u.pathname === '/api/episode-by-guid/batch') {
      let refs = [];
      try { refs = JSON.parse(request.postData ?? '{}').refs ?? []; } catch { /* no body */ }
      const episodes = {};
      for (const r of refs) {
        const k = COLD.findIndex((c) => c.itemGuid === r.itemGuid);
        if (k >= 0) {
          episodes[`${r.feedGuid}:${r.itemGuid}`] = {
            id: 8700 + k, guid: r.itemGuid, podcastGuid: r.feedGuid, title: COLD[k].title,
            enclosureUrl: `${APP}/api/e2e-audio.wav?c=${k}`, duration: 30,
          };
        }
      }
      // Not awaited: a held answer must not hold up the others.
      void (batchGate ?? Promise.resolve()).then(() => fulfillJson(requestId, { episodes })).catch(() => {});
      return;
    }
    await send('Fetch.continueRequest', { requestId });
  } catch {
    // The page navigated away or crashed under a paused request.
  }
}
page.on(answer);
async function enableDomains() {
  await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/*', requestStage: 'Request' }] });
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Inspector.enable'); // it says when the page has crashed (docs/testing.md)
}
await enableDomains();

// ---- helpers --------------------------------------------------------------
const src = () => js(`document.querySelector('audio')?.currentSrc ?? ''`);
const paused = () => js(`document.querySelector('audio')?.paused ?? null`);
const waitSrc = (re, ms = 10000) => until(`${re}.test(document.querySelector('audio')?.currentSrc ?? '')`, ms);
const tag = (s) => (s.match(/[?&](f\d+|pl|s)(?:=|%3D)(\d+)/) ?? []).slice(1, 3).join('=') || s;
const mini = (re) => js(`(() => { const b = [...document.querySelectorAll('${MINI_BAR} button')].find((x) => ${re}.test(x.getAttribute('aria-label') ?? '')); return b ? { label: b.getAttribute('aria-label'), disabled: b.disabled } : null; })()`);
const miniNext = () => mini('/^Next/');
const miniPrev = () => mini('/^Previous/');
const pressMini = (re) => js(`(() => { const b = [...document.querySelectorAll('${MINI_BAR} button')].find((x) => ${re}.test(x.getAttribute('aria-label') ?? '')); if (!b || b.disabled) return false; b.click(); return true; })()`);
const stored = () => js(`localStorage.getItem(${JSON.stringify(LIST_KEY)})`);
const playing = () => until(`!(document.querySelector('audio')?.paused ?? true)`, 6000);
const lastAdvance = () => js(`(JSON.parse(localStorage.getItem('bmb:plog:device') ?? '[]').filter((l) => / advance /.test(l)).pop() ?? '').replace(/^\\S+ /, '')`);

/** A fresh profile: nothing stored, nothing playing. */
async function fresh(seed = {}) {
  await send('Page.navigate', { url: `${APP}/privacy` });
  await until('document.readyState === "complete"');
  await js(`(() => { localStorage.clear(); sessionStorage.clear(); const s = ${JSON.stringify(seed)};
    for (const k in s) localStorage.setItem(k, s[k]); return true; })()`);
}
async function openShow(guidOrUrl, text) {
  await send('Page.navigate', { url: `${APP}/?podcast=${guidOrUrl}` });
  await until('document.readyState === "complete"');
  const ok = await until(`document.body.textContent.includes(${JSON.stringify(text)})`, 15000);
  await wait(600);
  return ok;
}
let crashed = false;
page.on((m) => { if (m.method === 'Inspector.targetCrashed') crashed = true; });
/**
 * What iOS does to a page in the background: the process goes, with no
 * `pagehide` and no `visibilitychange`, and the next open is a fresh load at
 * the start URL. `Page.crash` ends the renderer the same way.
 */
async function discard(url = `${APP}/`) {
  // The renderer dies before it can answer, so the reply never comes; Chrome says when it is
  // gone. After a fixed second, on a busy machine, the next command can go to the page that
  // is going, and is never answered.
  crashed = false;
  void send('Page.crash').catch(() => {});
  for (let i = 0; i < 300 && !crashed; i++) await wait(50);
  if (!crashed) throw new Error('the page did not end after Page.crash');
  await send('Page.navigate', { url });
  await enableDomains();
  await until('document.readyState === "complete"');
  await until(`!!document.querySelector('${MINI_BAR}')`, 10000);
  await wait(800);
}
/** ⏭ or ⏮ in the mini player, then the src it lands on. */
async function step(dir) {
  const before = await src();
  if (!await pressMini(dir > 0 ? '/^Next/' : '/^Previous/')) return null;
  await until(`(document.querySelector('audio')?.currentSrc ?? '') !== ${JSON.stringify(before)}`, 6000);
  return src();
}
async function endTrack() {
  await js(`(() => { const a = document.querySelector('audio'); a.currentTime = Math.max(0, a.duration - 0.3); return true; })()`);
}
async function rowPlay(title) {
  return js(`(() => { const li = [...document.querySelectorAll('ul > li')].find((x) => x.textContent.includes(${JSON.stringify(title)}));
    const b = li?.querySelector('button[data-row-play][aria-label^="Play "]'); b?.click(); return !!b; })()`);
}
async function openPanel() {
  await js(`document.querySelector('[aria-label^="Open fullscreen player"]')?.click()`);
  await wait(700);
}
const panelLabel = () => js(`(() => { const p = document.querySelector('[data-shuffle-panel], [data-track-panel]');
  return p ? (p.hasAttribute('data-shuffle-panel') ? 'shuffle' : 'tracks') : null; })()`);
async function closePanel() {
  await js(`document.querySelector('[aria-label="Close player"], [aria-label="Minimize player"]')?.click()`);
  await wait(500);
}

/**
 * Deal an album shuffle and walk it: ⏭, ⏭, ⏮. Returns the first three tracks
 * of the order, with the second one playing and then paused.
 */
async function shuffleAlbumAndWalk(label) {
  t.ok(`${label}: the album opens`, await openShow(ALBUM.podcast.podcastGuid, 'Resume track 5'));
  await js(`document.querySelector('button[data-album-shuffle]')?.click()`);
  t.ok(`${label}: SHUFFLE starts a track`, await waitSrc(/f1(=|%3D)\d/), await src());
  t.ok(`${label}: the list is on disk at the press, before any page event`, !!(await stored()));
  const a = await src();
  const b = await step(1);
  const c = await step(1);
  const back = await step(-1);
  t.ok(`${label}: ⏭ ⏭ ⏮ walks the shuffle`, !!a && !!b && !!c && back === b, JSON.stringify([a, b, c, back].map(tag)));
  await pressMini('/^Pause$/');
  await until(`document.querySelector('audio')?.paused === true`, 5000);
  return [a, b, c];
}

/** After a discard: the song, paused, with the shuffle's ⏮/⏭, and the walk. */
async function expectShuffleBack(label, [a, b, c]) {
  t.ok(`${label}: the song comes back, paused`, await waitSrc(new RegExp(tag(b).replace('=', '(=|%3D)') + '(\\D|$)')) && await paused() === true,
    JSON.stringify({ src: tag(await src()), paused: await paused() }));
  t.equal(`${label}: ⏭ is the shuffle's and is on`, await miniNext(), { label: 'Next in shuffle', disabled: false });
  t.equal(`${label}: ⏮ is the shuffle's and is on`, await miniPrev(), { label: 'Previous in shuffle', disabled: false });
  await pressMini('/^Play$/');
  t.ok(`${label}: Play resumes the song`, await playing() && await src() === b, tag(await src()));
  const asked = itemValueAsked.length;
  const next = await step(1);
  t.equal(`${label}: ⏭ plays the track dealt after it`, tag(next ?? ''), tag(c));
  await wait(800);
  t.ok(`${label}: …and asks that track's feed who it pays (no stored value block)`,
    itemValueAsked.length > asked, JSON.stringify(itemValueAsked.slice(asked)));
  t.equal(`${label}: ⏮ goes back to the song`, tag(await step(-1) ?? ''), tag(b));
  t.equal(`${label}: ⏮ again goes to the track before it`, tag(await step(-1) ?? ''), tag(a));
  await pressMini('/^Pause$/');
}

// ---------------------------------------------------------------------------
console.log('\n1. An album shuffle survives a discard');
await fresh();
const order1 = await shuffleAlbumAndWalk('1');
const raw1 = await stored();
t.ok('1: the stored list holds no value block', !!raw1 && !raw1.includes('02albumvalue'), raw1?.slice(0, 200));
console.log(`       (stored list: ${raw1?.length ?? 0} bytes)`);
await discard();
await expectShuffleBack('1', order1);
await openPanel();
t.equal('1: the now-playing screen lists the shuffle', await panelLabel(), 'shuffle');
await closePanel();

// ---------------------------------------------------------------------------
console.log('\n2. The same on an emulated iPhone');
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
await send('Emulation.setUserAgentOverride', {
  userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
  platform: 'iPhone',
});
await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
await fresh();
const order2 = await shuffleAlbumAndWalk('2');
// The background with no discard: the page is frozen and comes back as it was.
await send('Page.setWebLifecycleState', { state: 'frozen' });
await wait(500);
await send('Page.setWebLifecycleState', { state: 'active' });
await wait(500);
t.equal('2: a frozen and resumed page keeps the shuffle', await miniNext(), { label: 'Next in shuffle', disabled: false });
await discard();
await expectShuffleBack('2', order2);
const overflow = await js(`document.documentElement.scrollWidth - document.documentElement.clientWidth`);
t.equal('2: no horizontal overflow at 390', overflow, 0);
await send('Emulation.clearDeviceMetricsOverride');
await send('Emulation.setUserAgentOverride', { userAgent: '' });
await send('Emulation.setTouchEmulationEnabled', { enabled: false });

// ---------------------------------------------------------------------------
console.log('\n3. The favorites shuffle comes back');
await fresh({ 'bmb:favepisodes:guest': JSON.stringify(Object.fromEntries(SINGLES.map((s) => [s.itemGuid, s]))) });
await send('Page.navigate', { url: `${APP}/favorites` });
await until('document.readyState === "complete"');
await until(`!!document.querySelector('section button[data-shuffle]')`, 15000);
await js(`document.querySelector('section button[data-shuffle]')?.click()`);
t.ok('3: SHUFFLE starts a single', await waitSrc(/[?&]s(=|%3D)\d/), await src());
const s3a = await src();
const s3b = await step(1);
const s3c = await step(1);
t.ok('3: ⏮ walks back', await step(-1) === s3b);
await pressMini('/^Pause$/');
await until(`document.querySelector('audio')?.paused === true`, 5000);
await discard();
await expectShuffleBack('3', [s3a, s3b, s3c]);

// ---------------------------------------------------------------------------
console.log('\n4. A playlist shuffle, with a page that joined after the press, and REPEAT');
await fresh();
t.ok('4: the playlist opens', await openShow(PLAYLIST_GUID, 'List track 2'));
await js(`document.querySelector('button[aria-label="Repeat this playlist"]')?.click()`);
await js(`document.querySelector('button[aria-label="Shuffle this playlist"]')?.click()`);
t.ok('4: SHUFFLE starts a track', await waitSrc(/[?&]pl(=|%3D)\d/), await src());
// The second page joins `SHUFFLE_PAGE_GAP_MS` (3 s) after the press.
const joined = await until(`(() => { const r = JSON.parse(localStorage.getItem(${JSON.stringify(LIST_KEY)}) ?? 'null'); return (r?.items?.length ?? 0) === 6; })()`, 12000);
t.ok('4: the page that joined after the press is on disk too', joined, (await stored())?.slice(0, 200));
await step(1);
await pressMini('/^Pause$/');
await until(`document.querySelector('audio')?.paused === true`, 5000);
const before4 = await src();
await discard();
t.ok('4: the song comes back, paused', await waitSrc(new RegExp(tag(before4).replace('=', '(=|%3D)') + '(\\D|$)')) && await paused() === true, tag(await src()));
t.equal('4: ⏭ is the shuffle\'s and is on', await miniNext(), { label: 'Next in shuffle', disabled: false });
await pressMini('/^Play$/');
await playing();
const seen4 = new Set([tag(await src())]);
let off4 = false;
for (let i = 0; i < 8 && seen4.size < 6; i++) {
  const n = await miniNext();
  if (!n || n.disabled) { off4 = true; break; }
  seen4.add(tag(await step(1) ?? ''));
}
t.ok('4: ⏭ walks all six tracks and wraps (REPEAT came back with the list)', seen4.size === 6 && !off4, JSON.stringify([...seen4]));
t.equal('4: ⏭ is still on at the end — it wraps', (await miniNext())?.disabled, false);
await pressMini('/^Pause$/');

// ---------------------------------------------------------------------------
console.log('\n5. An album in order comes back on its list, from another route');
await fresh();
t.ok('5: the album opens', await openShow(ALBUM.podcast.podcastGuid, 'Resume track 5'));
t.ok('5: a row tap plays track 1', await rowPlay('Resume track 1') && await waitSrc(/f1(=|%3D)1(\D|$)/), tag(await src()));
t.ok('5: ⏭ plays track 2', tag(await step(1) ?? '') === 'f1=2');
await pressMini('/^Pause$/');
await until(`document.querySelector('audio')?.paused === true`, 5000);
await discard();
t.ok('5: track 2 comes back, paused', await waitSrc(/f1(=|%3D)2(\D|$)/) && await paused() === true, tag(await src()));
t.equal('5: ⏭ is the album\'s and is on', await miniNext(), { label: 'Next track', disabled: false });
t.equal('5: ⏮ is the album\'s and is on', await miniPrev(), { label: 'Previous track', disabled: false });
await pressMini('/^Play$/');
await playing();
const asked5 = itemValueAsked.length;
await endTrack();
t.ok('5: when it ends, the album goes on to track 3', await waitSrc(/f1(=|%3D)3(\D|$)/, 10000), tag(await src()));
await wait(800);
t.ok('5: …and asks track 3\'s feed who it pays (no stored value block)',
  itemValueAsked.slice(asked5).includes(ALBUM.episodes[3].guid), JSON.stringify(itemValueAsked.slice(asked5)));
t.equal('5: the playback log says the album moved it', await lastAdvance(), 'advance via=tracks');
t.equal('5: ⏮ goes back to track 2', tag(await step(-1) ?? ''), 'f1=2');
await openPanel();
t.equal('5: the now-playing screen lists the album', await panelLabel(), 'tracks');
await closePanel();
await pressMini('/^Pause$/');
await until(`document.querySelector('audio')?.paused === true`, 5000);

// Resumed on ANOTHER show's page: that page writes its own list, and the
// album is kept beside it (`keptQueue`), whichever of the two came first.
await discard(`${APP}/?podcast=${TALK.podcast.podcastGuid}`);
t.ok('5: on the talk show\'s page, the album\'s song comes back', await waitSrc(/f1(=|%3D)2(\D|$)/), tag(await src()));
t.ok('5: …and the talk show\'s own list loads', await until(`document.body.textContent.includes('Resume talk 2')`, 15000));
await wait(600);
t.equal('5: ⏭ is still the album\'s and is on', await miniNext(), { label: 'Next track', disabled: false });
await pressMini('/^Play$/');
await playing();
t.equal('5: ⏭ plays the album\'s track 3, never a talk episode', tag(await step(1) ?? ''), 'f1=3');
await pressMini('/^Pause$/');
await until(`document.querySelector('audio')?.paused === true`, 5000);

// Resumed on the album's OWN page: its own write is the list walked.
await discard(`${APP}/?podcast=${ALBUM.podcast.podcastGuid}`);
t.ok('5: on the album\'s own page, track 3 comes back', await waitSrc(/f1(=|%3D)3(\D|$)/), tag(await src()));
await until(`document.body.textContent.includes('Resume track 5')`, 15000);
await wait(600);
t.equal('5: ⏮ is the album\'s and is on', await miniPrev(), { label: 'Previous track', disabled: false });
await pressMini('/^Play$/');
await playing();
t.equal('5: ⏭ plays track 4', tag(await step(1) ?? ''), 'f1=4');
await pressMini('/^Pause$/');
await until(`document.querySelector('audio')?.paused === true`, 5000);

// ---------------------------------------------------------------------------
console.log('\n5b. A playlist played in order comes back on its rows');
await fresh();
t.ok('5b: the playlist opens', await openShow(PLAYLIST_GUID, 'List track 2'));
t.ok('5b: a row tap plays list track 0', await rowPlay('List track 0') && await waitSrc(/[?&]pl(=|%3D)0(\D|$)/), tag(await src()));
t.equal('5b: ⏭ plays list track 1', tag(await step(1) ?? ''), 'pl=1');
await pressMini('/^Pause$/');
await until(`document.querySelector('audio')?.paused === true`, 5000);
await discard();
t.ok('5b: list track 1 comes back, paused', await waitSrc(/[?&]pl(=|%3D)1(\D|$)/) && await paused() === true, tag(await src()));
t.equal('5b: ⏭ is the playlist\'s and is on', await miniNext(), { label: 'Next track', disabled: false });
await pressMini('/^Play$/');
await playing();
t.equal('5b: ⏭ plays list track 2', tag(await step(1) ?? ''), 'pl=2');
t.equal('5b: ⏮ goes back to list track 1', tag(await step(-1) ?? ''), 'pl=1');
await pressMini('/^Pause$/');

// ---------------------------------------------------------------------------
console.log('\n6. A shuffle ended before the discard does not come back');
await fresh();
await shuffleAlbumAndWalk('6');
// A row that is not the song the shuffle stands on: that one's row says "Resume", and keeps the shuffle.
const row6 = tag(await src()) === 'f1=0' ? 1 : 0;
const onRow6 = new RegExp(`f1(=|%3D)${row6}(\\D|$)`);
t.ok('6: a row tap plays the album in order (and ends the shuffle)', await rowPlay(`Resume track ${row6}`) && await waitSrc(onRow6), tag(await src()));
t.equal('6: ⏭ is the album\'s now', (await miniNext())?.label, 'Next track');
await pressMini('/^Pause$/');
await until(`document.querySelector('audio')?.paused === true`, 5000);
await discard();
t.ok('6: the track of that row comes back', await waitSrc(onRow6), tag(await src()));
t.equal('6: ⏭ is the album\'s, never the old shuffle\'s', await miniNext(), { label: 'Next track', disabled: false });

// ---------------------------------------------------------------------------
console.log('\n7. A podcast episode played after a shuffle leaves no list behind');
await fresh();
await shuffleAlbumAndWalk('7');
t.ok('7: the talk show opens', await openShow(TALK.podcast.podcastGuid, 'Resume talk 2'));
t.ok('7: a row tap plays an episode', await rowPlay('Resume talk 1') && await waitSrc(/f2(=|%3D)1(\D|$)/), tag(await src()));
await pressMini('/^Pause$/');
await until(`document.querySelector('audio')?.paused === true`, 5000);
t.equal('7: no list is stored for it', await stored(), null);
await discard();
t.ok('7: the episode comes back', await waitSrc(/f2(=|%3D)1(\D|$)/), tag(await src()));
t.ok('7: ⏭ is not the old shuffle\'s', (await miniNext())?.label !== 'Next in shuffle', JSON.stringify(await miniNext()));

// ---------------------------------------------------------------------------
console.log('\n8. Up Next still owns ⏭ after a load');
const queued = TALK.episodes.map((e) => ({ episode: e, podcast: { ...TALK.podcast, url: 'https://feeds.example.invalid/talk.xml' } }));
await fresh({
  'bmb:listen_queue:guest': JSON.stringify(queued),
  'bmb:now_playing': JSON.stringify(queued[1]),
});
await send('Page.navigate', { url: `${APP}/` });
await until('document.readyState === "complete"');
t.ok('8: the queued episode comes back', await waitSrc(/f2(=|%3D)1(\D|$)/), tag(await src()));
t.equal('8: ⏭ is the queue\'s and is on', await miniNext(), { label: 'Next in queue', disabled: false });

// ---------------------------------------------------------------------------
// Signed in with a stub NIP-07 extension (it answers `getPublicKey` and signs
// nothing) against a local relay only, as `e2e:bunkerstale` does: no key is
// reused and nothing reaches a public relay. The sign-in and the sign-out run
// in the same document: a navigation loses the stub.
const relayPort = await createRelay({ port: 0, log: null }).ready;
const RELAY = `ws://127.0.0.1:${relayPort}`;
const clickButton = (re) => js(`(() => { const b = [...document.querySelectorAll('button')].find((x) => ${re}.test((x.innerText || '').trim())); if (!b || b.disabled) return false; b.click(); return true; })()`);
async function signInWithStub(label) {
  const extPk = getPublicKey(generateSecretKey());
  await js(`(() => { window.nostr = {
    async getPublicKey() { return ${JSON.stringify(extPk)}; },
    async signEvent() { throw new Error('e2e: this stub signs nothing'); },
  }; return 1; })()`);
  const opened = await until(`(() => { const b = [...document.querySelectorAll('button')].find((x) => /^Sign in\\s*[▾▴]?$/i.test((x.innerText || '').trim())); if (!b) return false; b.click(); return true; })()`, 15000)
    && (await wait(400), await until(`(() => { const b = [...document.querySelectorAll('button')].find((x) => /Sign in with Nostr/i.test((x.innerText || '').trim())); if (!b) return false; b.click(); return true; })()`, 5000))
    && await until(`/Browser Extension/i.test(document.body.innerText || '')`, 10000);
  t.ok(`${label}: the sign-in sheet opens`, opened);
  await clickButton('/^Browser Extension/i');
  const npub = nip19.npubEncode(extPk);
  t.ok(`${label}: signed in with the extension`, await until(`localStorage.getItem('bmb:npub') === ${JSON.stringify(npub)}`, 15000));
}
async function signOutViaMenu(label) {
  let menu = false;
  for (let round = 0; round < 20 && !menu; round += 1) {
    const n = await js(`document.querySelectorAll('button[aria-haspopup="menu"]').length`);
    for (let i = 0; i < n && !menu; i += 1) {
      await js(`(() => { const b = document.querySelectorAll('button[aria-haspopup="menu"]')[${i}]; b && b.click(); return 1; })()`);
      await wait(300);
      menu = await js(`[...document.querySelectorAll('[role="menu"]')].some((el) => /sign out/i.test(el.innerText || ''))`);
    }
    if (!menu) await wait(500);
  }
  t.ok(`${label}: the account menu opens`, menu);
  await clickButton('/^sign out$/i');
  t.ok(`${label}: signed out`, await until(`localStorage.getItem('bmb:npub') === null`, 10000));
}

console.log('\n9. Signing out forgets the stored list');
{
  await fresh({ 'bmb:relays': JSON.stringify([RELAY]) });
  // A PLAYLIST shuffle, so the old account's shuffle can still change after
  // the sign-out (REPEAT here; a page joining late does the same).
  t.ok('9: the playlist opens', await openShow(PLAYLIST_GUID, 'List track 2'));
  await js(`document.querySelector('button[aria-label="Shuffle this playlist"]')?.click()`);
  t.ok('9: SHUFFLE starts a track', await waitSrc(/[?&]pl(=|%3D)\d/), await src());
  t.ok('9: the list is stored', !!(await until(`!!localStorage.getItem(${JSON.stringify(LIST_KEY)})`, 5000)));
  await pressMini('/^Pause$/');
  await signInWithStub('9');
  t.ok('9: signing in keeps the list', !!(await stored()));
  await signOutViaMenu('9');
  t.equal('9: signing out removes the stored list', await stored(), null);
  t.equal('9: …and the song keeps its shuffle until the page goes', (await miniNext())?.label, 'Next in shuffle');
  // The race the review named: the old account's shuffle changes AFTER the
  // sign-out. It must not be written back.
  t.ok('9: REPEAT is there to press', await js(`(() => { const b = document.querySelector('button[aria-label="Repeat this playlist"]'); b?.click(); return !!b; })()`));
  await wait(800);
  t.equal('9: a later change to the old account\'s shuffle writes nothing', await stored(), null);
  await discard();
  t.ok('9: after a load, ⏭ is not the old shuffle\'s', (await miniNext())?.label !== 'Next in shuffle', JSON.stringify(await miniNext()));
  // A shuffle dealt after the sign-out is this person's own: it is stored.
  t.ok('9: the playlist opens again', await openShow(PLAYLIST_GUID, 'List track 2'));
  await js(`document.querySelector('button[aria-label="Shuffle this playlist"]')?.click()`);
  t.ok('9: a new shuffle after the sign-out is stored', !!(await until(`!!localStorage.getItem(${JSON.stringify(LIST_KEY)})`, 5000)));
  await pressMini('/^Pause$/');
}

// ---------------------------------------------------------------------------
console.log('\n10. A favorites press still loading at sign-out starts nothing');
// The cold case: nothing could start in the press, so the shuffle is dealt when
// the lookup answers — after the sign-out here. It would be a NEW shuffle, so
// `forgetPlayList` cannot know it; the press itself must drop it.
{
  await fresh({
    'bmb:relays': JSON.stringify([RELAY]),
    'bmb:favepisodes:guest': JSON.stringify(Object.fromEntries(COLD.map((c) => [c.itemGuid, c]))),
  });
  await send('Page.navigate', { url: `${APP}/favorites` });
  await until('document.readyState === "complete"');
  await signInWithStub('10');
  t.ok('10: the favorites section is there, signed in', !!(await until(`!!document.querySelector('section button[data-shuffle]')`, 15000)));
  let release;
  batchGate = new Promise((r) => { release = r; });
  await js(`document.querySelector('section button[data-shuffle]')?.click()`);
  t.ok('10: the press waits on the lookup', !!(await until(`/SHUFFLING/.test(document.querySelector('section button[data-shuffle]')?.innerText ?? '')`, 5000)));
  await signOutViaMenu('10');
  release();
  batchGate = null;
  await wait(2500);
  t.ok('10: no old favorite starts after the sign-out', !/[?&]c(=|%3D)\d/.test(await src()), await src());
  t.equal('10: …and no list is stored', await stored(), null);
}

// ---------------------------------------------------------------------------
t.equal('no page errors', pageErrors, []);
console.log(`\n${t.count - t.fails}/${t.count} passed`);
await exit(t.fails ? 1 : 0);
