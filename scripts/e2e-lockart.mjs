// The lock screen (and the iPhone's Dynamic Island) shows the BRAND LOGO when
// the playing item has no art, and the item's own art when it has some.
//
// Usage:
//   npm run dev                                   # in another terminal
//   npm run e2e:lockart                           # headless
//   APP_URL=http://127.0.0.1:3019 npm run e2e:lockart -- --headed --keep
//   NEXT_PUBLIC_BRAND=buddy npm run dev  +  E2E_BRAND=buddy npm run e2e:lockart
//
// ASKED FOR (Chad, 2026-12-16): "Can we have the Boost Me Bitch logo show up
// in the island at the top of my iPhone?" On an iPhone this app is a web app,
// so the island shows the same `MediaMetadata` artwork as the lock screen,
// and an item with no art left it empty. Chad chose: the logo ONLY when there
// is no art; art that exists still wins.
//
// No browser here draws a lock screen, so this reads what the page hands
// `navigator.mediaSession.metadata`, which is the whole of what the OS reads.
// Every metadata the page sets is recorded too, so a logo that flashed for a
// moment before the real art is seen, not only the end state.
//
// WHAT IT PINS (every case: exactly ONE artwork entry — use-media-session.ts):
//   1. An album with no art: the brand logo, `${iconDir}/icon-512.png`, 512x512.
//   2. A show with art: the proxied copy (/api/art, w=1024), not the logo.
//   3. Offline, the show with art and no downloaded cover: the logo (its
//      /api/art entry cannot load offline). Online again: the proxied art.
//      (Offline WITH a downloaded cover stays the blob: e2e:downloads §10.)
//   4. Back to the album with no art: the logo again.
//   5. An episode whose ONLY art is chapter art: the chapter art, and the logo
//      is never handed over while that art settles (no 3 s logo flash).
//   6. An episode with chapters that carry NO art: the logo, once the wait for
//      chapter art is over — the wait must not hold it back for good.
//   7. A first chapter with no art and a later one with art: logo, then the
//      chapter art, with NO empty artwork between them (approver, PR #935).
//   8. A chapter picture that /api/art cannot serve (502), on an episode whose
//      cover works: the episode cover, not the dead chapter (Chad's iPhone,
//      2026-12-16: Bowl After Bowl 472, a podbean chapter image that 403s).
//   9. Every picture dead (chapter and episode cover, no show art): the logo.
//  10. A cover that /api/art answers 429 for once (our rate limit), then 200:
//      the cover stays. A 429 is about us, never about the picture.

import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';

const APP = process.env.APP_URL ?? 'http://127.0.0.1:3000';
const ICON_DIR = process.env.E2E_BRAND === 'buddy' ? '/icons/buddy' : '/icons/bmb';
const LOGO = `${ICON_DIR}/icon-512.png`;
await requireApp(APP, `Nothing is serving ${APP}. Start it with \`npm run dev\` in another terminal.`);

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

const IMG = (name) => `https://img.example.invalid/${name}.png`;
const ALBUM_GUID = 'b0a50000-0000-4000-8000-000000000001';
const SHOW_GUID = 'b0a50000-0000-4000-8000-000000000002';
const CHAP_GUID = 'b0a50000-0000-4000-8000-000000000003';
// No `image`, no `artwork`, on the album or its tracks.
const ALBUM = { id: 900981, podcastGuid: ALBUM_GUID, title: 'E2E Art-less Album', author: 'e2e', medium: 'music', url: 'https://feeds.example.invalid/lockart-album.xml' };
const SHOW = { id: 900982, podcastGuid: SHOW_GUID, title: 'E2E Art Show', author: 'e2e', medium: 'podcast', image: IMG('show'), artwork: IMG('show'), url: 'https://feeds.example.invalid/lockart-show.xml' };
// No show or episode art; the only picture is the first chapter's.
const CHAP = { id: 900983, podcastGuid: CHAP_GUID, title: 'E2E Chapter-art Show', author: 'e2e', medium: 'podcast', url: 'https://feeds.example.invalid/lockart-chap.xml' };
const TRACKS = [0, 1].map((k) => ({
  id: 9300 + k, guid: `b0a50000-0000-4000-8000-00000000010${k}`, podcastGuid: ALBUM_GUID, feedId: ALBUM.id,
  title: `Bare track ${k}`, episode: k + 1, duration: 30, enclosureUrl: `${APP}/api/e2e-audio.wav?k=${k}`,
}));
const EPISODES = [0, 1].map((k) => ({
  id: 9400 + k, guid: `b0a50000-0000-4000-8000-00000000020${k}`, podcastGuid: SHOW_GUID, feedId: SHOW.id,
  title: `Art episode ${k}`, image: IMG(`ep${k}`), duration: 30, enclosureUrl: `${APP}/api/e2e-audio.wav?p=${k}`,
  datePublished: 1700000000 + k,
}));
// Episode 0's chapters carry art; episode 1's carry none; episode 2's first
// chapter has none and its second, at 5 s, has some. Episode 3 has a cover
// that works and a chapter picture /api/art answers 502 for; episode 4's
// cover and chapter picture both fail. (A URL with `broken` in it is a 502.)
// Episode 5's cover gets a 429 the first time /api/art is asked for it.
const EP_IMAGE = { 3: IMG('ep-good'), 4: IMG('broken-ep'), 5: IMG('flaky-ep') };
const CHAP_EPISODES = [0, 1, 2, 3, 4, 5].map((k) => ({
  id: 9500 + k, guid: `b0a50000-0000-4000-8000-00000000030${k}`, podcastGuid: CHAP_GUID, feedId: CHAP.id,
  title: `Chapter episode ${k}`, duration: 30, enclosureUrl: `${APP}/api/e2e-audio.wav?c=${k}`,
  chaptersUrl: `https://chapters.example.invalid/lockart-${k}.json`, datePublished: 1700000000 + k,
  ...(EP_IMAGE[k] ? { image: EP_IMAGE[k] } : {}),
}));
const CHAPTERS = [
  { startTime: 0, title: 'Opening', img: IMG('chapter') },
  { startTime: 20, title: 'Later', img: IMG('chapter') },
];

const { page } = await launchChrome({ name: 'lockart', autoplay: true, args: ['--disable-gpu'] });
const { send, js, until } = page;
const t = checker();
const pageErrors = [];

// Every metadata the page hands the OS, recorded before any app script runs.
await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
  const d = Object.getOwnPropertyDescriptor(MediaSession.prototype, 'metadata');
  if (!d) return;
  window.__mdLog = [];
  Object.defineProperty(MediaSession.prototype, 'metadata', {
    configurable: true,
    get() { return d.get.call(this); },
    set(v) {
      window.__mdLog.push(v ? { title: v.title, art: (v.artwork || []).map((a) => a.src) } : null);
      d.set.call(this, v);
    },
  });
})();` });

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64');
let flakyAsked = 0;
const PNG_1PX = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
function answer(u) {
  const q = u.searchParams;
  const which = [ALBUM, SHOW, CHAP].find((p) => q.get('guid') === p.podcastGuid || q.get('id') === String(p.id)) ?? ALBUM;
  const items = which === SHOW ? EPISODES : which === CHAP ? CHAP_EPISODES : TRACKS;
  if (u.pathname === '/api/by-guid') return { podcast: which };
  if (u.pathname === '/api/feed') return { podcast: which, episodes: items };
  if (u.pathname === '/api/chapters') {
    const url = q.get('url') ?? '';
    if (url.includes('lockart-3')) return { chapters: [{ startTime: 0, title: 'Dead picture', img: IMG('broken-chapter') }] };
    if (url.includes('lockart-4')) return { chapters: [{ startTime: 0, title: 'Dead picture', img: IMG('broken-chapter-2') }] };
    if (url.includes('lockart-2')) return { chapters: [{ startTime: 0, title: 'Bare opening' }, { startTime: 5, title: 'Pictured', img: IMG('later') }] };
    const bare = url.includes('lockart-1') || url.includes('lockart-5');
    return { chapters: bare ? CHAPTERS.map(({ img: _img, ...c }) => c) : CHAPTERS };
  }
  if (u.pathname === '/api/live-shows') return { items: [], unverifiedFeeds: 0, truncated: false };
  return {};
}
await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/*', requestStage: 'Request' }] });
page.on(async (m) => {
  if (m.method === 'Runtime.exceptionThrown') {
    pageErrors.push((m.params.exceptionDetails?.exception?.description ?? '').slice(0, 300));
    return;
  }
  if (m.method !== 'Fetch.requestPaused') return;
  const { requestId, request } = m.params;
  const u = new URL(request.url);
  try {
    if (u.pathname === '/api/e2e-audio.wav') {
      const range = Object.entries(request.headers).find(([k]) => k.toLowerCase() === 'range')?.[1];
      const mm = range && /bytes=(\d+)-(\d*)/.exec(range);
      const start = mm ? Number(mm[1]) : 0;
      const end = mm && mm[2] ? Math.min(Number(mm[2]), AUDIO.length - 1) : AUDIO.length - 1;
      const body = AUDIO.subarray(start, end + 1);
      await send('Fetch.fulfillRequest', {
        requestId, responseCode: mm ? 206 : 200,
        responseHeaders: [
          { name: 'content-type', value: 'audio/wav' },
          { name: 'accept-ranges', value: 'bytes' },
          { name: 'content-length', value: String(body.length) },
          ...(mm ? [{ name: 'content-range', value: `bytes ${start}-${end}/${AUDIO.length}` }] : []),
        ],
        body: body.toString('base64'),
      });
      return;
    }
    // /api/art answers a real PNG, because the page now loads the picture it
    // hands the OS and skips one that fails; a URL with `broken` gets a 502,
    // as a host that refuses /api/art does (podbean's 403, Bowl After Bowl).
    if (u.pathname === '/api/art') {
      const target = u.searchParams.get('url') ?? '';
      const broken = target.includes('broken');
      // Only the lock screen's own width, so an in-app tile does not take the 429.
      const limited = target.includes('flaky') && u.searchParams.get('w') === '1024' && (flakyAsked += 1) === 1;
      await send('Fetch.fulfillRequest', broken
        ? { requestId, responseCode: 502, responseHeaders: [{ name: 'content-type', value: 'application/json' }], body: b64({ error: 'upstream' }) }
        : limited
          ? { requestId, responseCode: 429, responseHeaders: [{ name: 'content-type', value: 'application/json' }], body: b64({ error: 'rate limited' }) }
          : { requestId, responseCode: 200, responseHeaders: [{ name: 'content-type', value: 'image/png' }], body: PNG_1PX });
      return;
    }
    await send('Fetch.fulfillRequest', {
      requestId, responseCode: 200,
      responseHeaders: [{ name: 'content-type', value: 'application/json' }],
      body: b64(answer(u)),
    });
  } catch {
    // The page navigated away under a paused request.
  }
});
await send('Page.enable');
await send('Runtime.enable');
await send('Network.enable');
// Past the service worker (a production build registers one). It leaves a
// non-navigation /api/ request alone anyway (`cacheable`, app/sw.js); the
// bypass only makes sure every /api/* request reaches the stubs above.
await send('Network.setBypassServiceWorker', { bypass: true });

/** What the OS holds now: the title and every artwork entry. */
const meta = async () => JSON.parse(await js(`JSON.stringify((() => {
  const m = navigator.mediaSession.metadata;
  return m ? { title: m.title, art: [...m.artwork].map((a) => ({ src: a.src, sizes: a.sizes, type: a.type })) } : null;
})())`));
/** Wait until the metadata names `title` and its one entry passes `test`. */
async function metaFor(title, test, ms = 15000) {
  const end = Date.now() + ms;
  let m = null;
  while (Date.now() < end) {
    m = await meta();
    if (m && m.title === title && m.art.length === 1 && test(m.art[0])) return m;
    await wait(150);
  }
  return m;
}
const isLogo = (a) => new URL(a.src).pathname === LOGO;
const isProxied = (img) => (a) => {
  const u = new URL(a.src);
  return u.pathname === '/api/art' && u.searchParams.get('w') === '1024' && u.searchParams.get('url') === IMG(img);
};
const playingSrc = (re) => until(`(() => { const a = document.querySelector('audio'); return !!a && !a.paused && a.currentTime > 0.2 && ${re}.test(a.currentSrc); })()`, 15000);
async function openFeed(guid, text) {
  await send('Page.navigate', { url: `${APP}/?podcast=${guid}` });
  await until(`[...document.querySelectorAll('ul > li')].some((li) => li.textContent.includes(${JSON.stringify(text)}))`, 20000);
  await wait(600);
}
const playRow = (text, podcast) => js(`(() => {
  const li = [...document.querySelectorAll('ul > li')].find((l) => l.textContent.includes(${JSON.stringify(text)}));
  ${podcast ? `li.querySelector('button[data-row-play][aria-label^="Play "]').click();` : 'li.click();'}
})()`);
const oneEntry = (m) => !!m && m.art.length === 1;

// ---------------------------------------------------------------------------
console.log(`\n1. An album with no art: the brand logo (${LOGO})`);
await openFeed(ALBUM_GUID, 'Bare track 1');
await playRow('Bare track 0', false);
t.ok('track 0 plays', await playingSrc('/[?&]k=0(\\D|$)/'));
const m1 = await metaFor('Bare track 0', isLogo);
t.ok('one artwork entry', oneEntry(m1), JSON.stringify(m1));
t.ok('it is the brand logo', !!m1 && isLogo(m1.art[0]), JSON.stringify(m1));
t.equal('…with its measured size and type', m1 && { sizes: m1.art[0].sizes, type: m1.art[0].type }, { sizes: '512x512', type: 'image/png' });
const logoRes = await fetch(new URL(LOGO, APP));
t.equal('the app serves the logo as a PNG', { status: logoRes.status, type: logoRes.headers.get('content-type') }, { status: 200, type: 'image/png' });

// ---------------------------------------------------------------------------
console.log('\n2. A show with art: its own art, not the logo');
await openFeed(SHOW_GUID, 'Art episode 1');
await playRow('Art episode 0', true);
t.ok('the episode plays', await playingSrc('/[?&]p=0(\\D|$)/'));
const m2 = await metaFor('Art episode 0', isProxied('ep0'));
t.ok('one artwork entry', oneEntry(m2), JSON.stringify(m2));
t.ok('it is the episode art, proxied at w=1024', !!m2 && isProxied('ep0')(m2.art[0]), JSON.stringify(m2));
t.ok('…with its 1024 size', m2?.art[0]?.sizes === '1024x1024', JSON.stringify(m2));

// ---------------------------------------------------------------------------
console.log('\n3. Offline with no downloaded cover: the logo; online again: the art');
await send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
t.ok('the page sees it is offline', await until('navigator.onLine === false', 5000));
const m4 = await metaFor('Art episode 0', isLogo, 5000);
t.ok('offline: one entry, the logo', oneEntry(m4) && isLogo(m4.art[0]), JSON.stringify(m4));
await send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
t.ok('the page sees it is online', await until('navigator.onLine === true', 5000));
const m4b = await metaFor('Art episode 0', isProxied('ep0'), 5000);
t.ok('online again: one entry, the proxied art', oneEntry(m4b) && isProxied('ep0')(m4b.art[0]), JSON.stringify(m4b));

// ---------------------------------------------------------------------------
console.log('\n4. Back to the album with no art: the logo again');
await openFeed(ALBUM_GUID, 'Bare track 1');
await playRow('Bare track 1', false);
t.ok('track 1 plays', await playingSrc('/[?&]k=1(\\D|$)/'));
const m3 = await metaFor('Bare track 1', isLogo);
t.ok('one entry, the logo', oneEntry(m3) && isLogo(m3.art[0]), JSON.stringify(m3));

// ---------------------------------------------------------------------------
console.log('\n5. Only chapter art: the chapter art, and no logo while it settles');
await openFeed(CHAP_GUID, 'Chapter episode 1');
const logFrom = Number(await js('window.__mdLog.length'));
await playRow('Chapter episode 0', true);
t.ok('the episode plays', await playingSrc('/[?&]c=0(\\D|$)/'));
const m5 = await metaFor('Chapter episode 0', isProxied('chapter'), 15000);
t.ok('one entry, the chapter art, proxied', oneEntry(m5) && isProxied('chapter')(m5.art[0]), JSON.stringify(m5));
const sets = JSON.parse(await js(`JSON.stringify(window.__mdLog.slice(${logFrom}))`));
const forEp = sets.filter((s) => s && s.title === 'Chapter episode 0');
t.ok('every metadata it set had at most one entry', forEp.every((s) => s.art.length <= 1), JSON.stringify(forEp));
t.ok('the logo was never handed over for it', !forEp.some((s) => s.art.some((src) => new URL(src).pathname === LOGO)), JSON.stringify(forEp));

// ---------------------------------------------------------------------------
console.log('\n6. Chapters with no art: the logo, after the wait');
await playRow('Chapter episode 1', true);
t.ok('the episode plays', await playingSrc('/[?&]c=1(\\D|$)/'));
const m6 = await metaFor('Chapter episode 1', isLogo, 10000);
t.ok('one entry, the logo', oneEntry(m6) && isLogo(m6.art[0]), JSON.stringify(m6));

// ---------------------------------------------------------------------------
console.log('\n7. A bare first chapter, then one with art: logo, then the art, no gap');
const logFrom7 = Number(await js('window.__mdLog.length'));
await playRow('Chapter episode 2', true);
t.ok('the episode plays', await playingSrc('/[?&]c=2(\\D|$)/'));
const m7a = await metaFor('Chapter episode 2', isLogo, 10000);
t.ok('first the logo', oneEntry(m7a) && isLogo(m7a.art[0]), JSON.stringify(m7a));
const m7b = await metaFor('Chapter episode 2', isProxied('later'), 15000);
t.ok('then the 5 s chapter art, proxied', oneEntry(m7b) && isProxied('later')(m7b.art[0]), JSON.stringify(m7b));
const sets7 = JSON.parse(await js(`JSON.stringify(window.__mdLog.slice(${logFrom7}))`)).filter((x) => x && x.title === 'Chapter episode 2');
const firstLogo = sets7.findIndex((x) => x.art.length === 1 && new URL(x.art[0]).pathname === LOGO);
t.ok('no empty artwork after the logo went out', firstLogo >= 0 && sets7.slice(firstLogo).every((x) => x.art.length === 1), JSON.stringify(sets7));

// ---------------------------------------------------------------------------
console.log('\n8. A dead chapter picture over a working cover: the cover');
await playRow('Chapter episode 3', true);
t.ok('the episode plays', await playingSrc('/[?&]c=3(\\D|$)/'));
// Wait past the 3 s settle, so the dead chapter picture has been tried.
await wait(5000);
const m8 = await metaFor('Chapter episode 3', isProxied('ep-good'), 10000);
t.ok('one entry, the episode cover, proxied', oneEntry(m8) && isProxied('ep-good')(m8.art[0]), JSON.stringify(m8));
await wait(1500);
const m8b = await meta();
t.ok('…and it stays (the dead chapter does not come back)', oneEntry(m8b) && isProxied('ep-good')(m8b.art[0]), JSON.stringify(m8b));

// ---------------------------------------------------------------------------
console.log('\n9. Every picture dead: the logo');
await playRow('Chapter episode 4', true);
t.ok('the episode plays', await playingSrc('/[?&]c=4(\\D|$)/'));
const m9 = await metaFor('Chapter episode 4', isLogo, 15000);
t.ok('one entry, the logo', oneEntry(m9) && isLogo(m9.art[0]), JSON.stringify(m9));

// ---------------------------------------------------------------------------
console.log('\n10. A 429 from /api/art once, then 200: the cover stays');
await playRow('Chapter episode 5', true);
t.ok('the episode plays', await playingSrc('/[?&]c=5(\\D|$)/'));
await wait(5000);
t.ok('the probe met the 429', flakyAsked >= 1, `asked ${flakyAsked}`);
const m10 = await meta();
t.ok('one entry, still the cover — not the logo', oneEntry(m10) && isProxied('flaky-ep')(m10.art[0]), JSON.stringify(m10));

t.equal('no uncaught page errors', pageErrors, []);
console.log(`\n${t.count - t.fails} of ${t.count} passed`);
await exit(t.fails ? 1 : 0);
