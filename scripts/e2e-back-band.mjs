// The pinned "← back to …" of a pushed view (`<BackBand>`): never covered, and
// a view opens with nothing under it.
//
//   npm run build && npm run e2e:server -- start -p 4060 -H 127.0.0.1
//   APP_URL=http://127.0.0.1:4060 npm run e2e:backband
//   npm run e2e:backband -- --only=phone    # or short, or desktop: one size
//   SHOTS=<dir> … also writes pictures of each opened view
//
// Chad, 2026-12-21, the Home Screen app on an iPhone: "The return button is
// covered when I open this playlist". Two faults, both needed for the picture:
//
//   - the band and `<EpisodeList>`'s show header were both `z-10`, and the
//     header is later in the document, so it painted over the band. On a phone
//     that header scrolls, so a small scroll put it on the button;
//   - the phone scroll on open aimed at the "loading…" box, which carried no
//     `scroll-mt` (only the loaded list did), so the page went on past the band,
//     as far as the short loading page let it. That is 0px at 393x852 here and
//     76px at 393x667, so the opens run at both heights.
//
// WHAT IT PINS, at 393x852 with an iPhone's safe areas and at 1280x900 (and the
// opens at 393x667, see above):
//   - a playlist, an album and a podcast, opened from a list, from a link and
//     by Forward; an episode and a discussion, opened from the row and the menu,
//     and by Back and Forward: the view opens with its content clear of the band;
//   - a show found with Home's search, which opens on `/` UNDER the headline and
//     the box: a phone scrolls past them, as far as the band and no further;
//   - `elementFromPoint` answers with the back control on a grid over ALL of it
//     (`edge` to `edge`, not the centre), after the open and at every scroll
//     position on the way down, on a phone and on a desktop;
//   - on a desktop the show header still pins right under the band;
//   - opening and closing the player leaves the page where it was.
//
// The feeds answer after a delay, so the phone scroll runs on "loading…".
//
// Signed out, every request answered here, no public host. NOT DRIVEN: a real
// iPhone (WebKit's own scroll).

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checker, exit, launchChrome, MINI_BAR, requireApp, SEEN_WHATS_NEW, wait } from './cdp.mjs';

const APP = process.env.APP_URL ?? 'http://127.0.0.1:3000';
const SHOTS = process.env.SHOTS ?? '';
await requireApp(`${APP}/privacy`, `Nothing is serving ${APP}. Start it with \`npm run e2e:server\`.`);

// ---- the fixture ------------------------------------------------------------
const FEED_DELAY_MS = 700;
const nowSec = () => Math.floor(Date.now() / 1000);
const guid = (p, i) => `${p}-${String(i).padStart(4, '0')}-4000-8000-000000000000`;
const SHOWS = Array.from({ length: 30 }, (_, i) => ({
  id: 6100 + i, podcastGuid: guid('bbshow', i), title: `Band Show ${i}`, author: 'e2e',
  url: `https://feeds.e2e.invalid/bb-show-${i}.xml`, medium: 'podcast',
}));
const ALBUMS = Array.from({ length: 30 }, (_, i) => ({
  id: 6300 + i, podcastGuid: guid('bbalb', i), title: `Band Album ${i}`, author: 'e2e',
  url: `https://feeds.e2e.invalid/bb-album-${i}.xml`, medium: 'music',
}));
// Chad's: not in Podcast Index, so a preview with a synthetic id, and its rows
// come from `/api/playlist`.
const PLAYLISTS = Array.from({ length: 20 }, (_, i) => ({
  id: -(900 + i), podcastGuid: guid('bbpl', i), title: `Band Playlist ${i}`, author: 'ChadF',
  url: `https://feeds.e2e.invalid/bb-playlist-${i}.xml`, medium: 'musicL', isPreview: true,
}));
const ep = (f, i) => ({
  id: Math.abs(f.id) * 100 + i, guid: `${f.podcastGuid}-ep-${i}`, feedId: f.id, title: `${f.title} · Episode ${i}`,
  datePublished: nowSec() - 86400 * i, duration: 600, description: 'A line of notes. '.repeat(400),
  enclosureUrl: `${APP}/api/e2e-audio.wav?f=${f.id}&i=${i}`, enclosureType: 'audio/wav', enclosureLength: 4096,
  socialInteract: [{ protocol: 'activitypub', uri: 'https://social.e2e.invalid/@e2e/1' }],
});
const plTrack = (f, i) => ({ ...ep(f, i), podcastGuid: guid('bbother', i), feedId: 7700 + i, feedTitle: `Other album ${i}` });
const rows = (f, n, make = ep) => Array.from({ length: n }, (_, i) => make(f, i + 1));
const MF_ROW = (f, count) => ({ guid: f.podcastGuid, id: f.id, title: f.title, author: f.author, medium: f.medium, count });
const MOST_FAV = {
  countedAt: Date.now() - 60_000,
  podcasts: SHOWS.map((f, i) => MF_ROW(f, 60 - i)),
  music: ALBUMS.map((f, i) => MF_ROW(f, 60 - i)),
};
const ALL = [...SHOWS, ...ALBUMS, ...PLAYLISTS];

const AUDIO = (() => {
  const n = 8000 * 60;
  const b = Buffer.alloc(44 + n, 128);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n, 4); b.write('WAVE', 8);
  b.write('fmt ', 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(8000, 24); b.writeUInt32LE(8000, 28); b.writeUInt16LE(1, 32); b.writeUInt16LE(8, 34);
  b.write('data', 36); b.writeUInt32LE(n, 40);
  return b;
})();

// ---- the browser ------------------------------------------------------------
const { page } = await launchChrome({
  name: 'back-band',
  autoplay: true,
  args: ['--disable-gpu', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'],
});
const { send, js, tap, on } = page;
const t = checker();
const section = (s) => console.log(`\n${s}`);
const pageErrors = [];
const json = (requestId, body, responseCode = 200) => send('Fetch.fulfillRequest', {
  requestId, responseCode,
  responseHeaders: [{ name: 'content-type', value: 'application/json' }],
  body: Buffer.from(JSON.stringify(body)).toString('base64'),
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
  const byRef = ALL.find((x) => String(x.id) === q.get('id') || x.url === q.get('url'));
  try {
    switch (u.pathname) {
      case '/api/e2e-audio.wav':
        await send('Fetch.fulfillRequest', {
          requestId, responseCode: 200,
          responseHeaders: [{ name: 'content-type', value: 'audio/wav' }, { name: 'content-length', value: String(AUDIO.length) }],
          body: AUDIO.toString('base64'),
        });
        return;
      case '/api/search': await json(requestId, { feeds: [SHOWS[3]], total: 1 }); return;
      case '/api/most-favorited': await json(requestId, MOST_FAV); return;
      case '/api/curated-playlists': await json(requestId, { error: 'off' }, 404); return;
      case '/api/publisher': await json(requestId, { feeds: PLAYLISTS, listed: PLAYLISTS.length }); return;
      case '/api/by-guid': {
        const f = ALL.find((x) => x.podcastGuid === q.get('guid'));
        await json(requestId, f ? { podcast: f } : { error: 'not found' }, f ? 200 : 404);
        return;
      }
      case '/api/feed':
        await wait(FEED_DELAY_MS);
        await json(requestId, byRef ? { podcast: byRef, episodes: rows(byRef, 40) } : { error: 'not found' }, byRef ? 200 : 404);
        return;
      case '/api/playlist':
        await wait(FEED_DELAY_MS);
        await json(requestId, byRef ? {
          podcast: byRef, episodes: rows(byRef, 30, plTrack), total: 30, offset: 0, nextOffset: null,
          notFound: 0, couldNotAsk: 0, sourceShow: null,
        } : { error: 'not found' }, byRef ? 200 : 404);
        return;
      default: await json(requestId, {}, 404);
    }
  } catch {
    // The page navigated away under a paused request. Nothing to answer.
  }
});

await send('Page.enable');
await send('Runtime.enable');
await send('Page.addScriptToEvaluateOnNewDocument', { source: SEEN_WHATS_NEW });
await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/*', requestStage: 'Request' }] });

const until = async (expr, ms = 8000) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await js(expr).catch(() => null);
    if (v || Date.now() > end) return v;
    await wait(100);
  }
};
/** The page's scroll has not moved for 300 ms. */
const settled = async () => {
  let last = null; let same = 0;
  for (let i = 0; i < 120 && same < 6; i++) {
    const y = await js('window.scrollY');
    same = y === last ? same + 1 : 0;
    last = y;
    await wait(50);
  }
  return Math.round(last);
};
let sizeName = '';
let shot = 0;
const picture = async (name) => {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  const r = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(SHOTS, `${sizeName}-${String(++shot).padStart(2, '0')}-${name.replace(/[^a-z0-9]+/gi, '-')}.png`), Buffer.from(r.result.data, 'base64'));
};

/**
 * What lies on the back control, on a grid over all of it, and where the
 * view's content starts against the band's lower edge.
 */
const MEASURE = `(() => {
  const band = document.querySelector('[data-back-band]');
  const b = band?.querySelector('a, button');
  if (!b) return null;
  const r = b.getBoundingClientRect();
  const over = {};
  let miss = 0, n = 0;
  for (let i = 0; i <= 8; i++) for (let k = 0; k <= 8; k++) {
    const x = r.left + 1 + (r.width - 2) * i / 8, y = r.top + 1 + (r.height - 2) * k / 8;
    const el = document.elementFromPoint(x, y);
    n++;
    if (el && (el === b || b.contains(el))) continue;
    miss++;
    const who = el ? el.tagName.toLowerCase() + '.' + String(el.className?.baseVal ?? el.className).split(' ').slice(0, 3).join('.') : 'nothing';
    over[who] = (over[who] ?? 0) + 1;
  }
  const first = band.nextElementSibling;
  // The text, not the card's own padding: what a reader would miss.
  const title = first?.querySelector('header') ?? first?.querySelector('h1, h2') ?? first;
  const bandBox = band.getBoundingClientRect();
  return {
    label: b.textContent.trim(), miss, n, over, y: Math.round(window.scrollY),
    appHeader: Math.round(document.querySelector('header').getBoundingClientRect().bottom),
    bandTop: Math.round(bandBox.top), bandBottom: Math.round(bandBox.bottom),
    title: Math.round(title.getBoundingClientRect().top),
  };
})()`;
const measure = () => js(MEASURE);

/** A view that has just opened: clear of the band, its back control in the open. */
async function opened(what) {
  await settled();
  const m = await measure();
  await picture(what);
  t.ok(`${what}: the back control is not covered (scroll ${m?.y}px)`, m && m.miss === 0, JSON.stringify(m));
  t.ok(`${what}: the content starts under the band, not behind it (${m?.title}px, band to ${m?.bandBottom}px)`,
    m && m.title >= m.bandBottom - 1, JSON.stringify(m));
  return m;
}

/** Down the page: the back control on top at every stop. */
async function sweep(what) {
  const max = await js('document.documentElement.scrollHeight - innerHeight');
  const stops = [...Array.from({ length: 40 }, (_, i) => i * 6), 300, 400, 600, 900, 1400, max].filter((y) => y <= max);
  // In one call: `elementFromPoint` lays the page out itself, so no frame is needed.
  const bad = await js(`(() => {
    const bad = [];
    for (const y of ${JSON.stringify(stops)}) {
      window.scrollTo({ top: y, behavior: 'instant' });
      const m = ${MEASURE};
      if (!m || m.miss) bad.push({ y, miss: m?.miss, over: m?.over });
    }
    return bad;
  })()`);
  t.ok(`${what}: the back control is on top at ${stops.length} scroll positions, 0 to ${Math.max(...stops)}px`, stops.length > 20 && bad?.length === 0,
    `${bad?.length} covered, first ${JSON.stringify(bad?.slice(0, 3))}`);
  await js(`window.scrollTo({ top: 0, behavior: 'instant' }); true`);
}

const heading = (title) => `[...document.querySelectorAll('main h2, main h1')].some((h) => h.textContent.includes(${JSON.stringify(title)}) && h.getBoundingClientRect().width > 0)`;
/** The show's loaded page: its title and its rows. */
const listed = (f) => `${heading(f.title)} && document.body.textContent.includes(${JSON.stringify(`${f.title} · Episode 1`)})`;
async function go(path) {
  await send('Page.navigate', { url: `${APP}${path}` });
  await until(`document.readyState === "complete" && !!document.querySelector('nav[aria-label="Main"] a')`, 30000);
}
const listRow = (title) => `[...document.querySelectorAll('main button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent).trim().includes(${JSON.stringify(title)}) && b.getBoundingClientRect().height > 0)`;

const KINDS = [
  { kind: 'a playlist', list: '/playlists', item: PLAYLISTS[13], link: `/?playlist=${encodeURIComponent(PLAYLISTS[13].url)}` },
  { kind: 'an album', list: '/music/most-favorited', item: ALBUMS[20], link: `/?album=${ALBUMS[20].podcastGuid}` },
  { kind: 'a podcast', list: '/podcasts/most-favorited', item: SHOWS[20], link: `/?podcast=${SHOWS[20].podcastGuid}` },
];

async function drive(size) {
  section(`${sizeName}: a show from Home's search`);
  await go('/');
  await js(`[...document.querySelectorAll('main input')].find((x) => x.getBoundingClientRect().height > 0).focus()`);
  await send('Input.insertText', { text: 'band show' });
  for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await until(`!!${listRow(SHOWS[3].title)}`);
  await tap(listRow(SHOWS[3].title));
  t.ok('it opens on /', await until(`location.pathname === '/' && ${listed(SHOWS[3])}`));
  const home = await opened("a show from Home's search");
  // At 852px the "loading…" page is too short to scroll that far; at 667 it is not.
  if (size === 'short') t.ok(`...at the band: it is under the app header (${home?.appHeader}px to ${home?.bandTop}px)`, home && home.bandTop - home.appHeader <= 24, JSON.stringify(home));

  for (const { kind, list, item, link } of KINDS) {
    section(`${sizeName}: ${kind}`);
    await go(list);
    const row = listRow(item.title);
    if (!t.ok(`${list} lists it`, await until(`!!${row}`))) continue;
    for (const from of ['deep in the list', 'the list scrolled 40px']) {
      await js(from === 'deep in the list'
        ? `${row}.scrollIntoView({ block: 'center', behavior: 'instant' }); true`
        : `window.scrollTo({ top: 40, behavior: 'instant' }); true`);
      await settled();
      await tap(row);
      t.ok(`${kind} opens from ${from}`, await until(listed(item)));
      await opened(`${kind} from ${from}`);
      await js('history.back(); true');
      await until(`location.pathname === ${JSON.stringify(list)} && !!${row}`);
      await settled();
    }
    if (size === 'short') continue;
    await js('history.forward(); true');
    t.ok(`Forward opens ${kind}`, await until(listed(item)));
    const m = await opened(`${kind} by Forward`);
    await sweep(kind);

    if (size === 'desktop') {
      await js(`window.scrollTo({ top: 700, behavior: 'instant' }); true`);
      const pinned = await measure();
      t.equal('the show header stays pinned right under the band', [pinned.bandTop, pinned.title], [pinned.appHeader, pinned.bandBottom]);
      await js(`window.scrollTo({ top: 0, behavior: 'instant' }); true`);
    }
    // The control works where it was covered: at its lower edge, by a real press.
    await js(`window.scrollTo({ top: 30, behavior: 'instant' }); true`);
    const at = await js(`(() => { const r = document.querySelector('[data-back-band] :is(a, button)').getBoundingClientRect(); return [r.left + r.width / 2, r.bottom - 4]; })()`);
    for (const type of ['mousePressed', 'mouseReleased']) {
      await send('Input.dispatchMouseEvent', { type, x: at[0], y: at[1], button: 'left', clickCount: 1 });
    }
    t.ok(`a press on the lower edge of "${m?.label}" goes back`, await until(`location.pathname === ${JSON.stringify(list)}`, 6000));

    await go(link);
    t.ok(`${kind} opens from a link`, await until(listed(item)));
    await opened(`${kind} from a link`);

    if (kind !== 'a podcast') continue;

    section(`${sizeName}: an episode, a discussion, the player`);
    const ep1 = `${item.title} · Episode 3`;
    const epRow = `[...document.querySelectorAll('main li button:not([aria-label])')].find((x) => x.textContent.includes(${JSON.stringify(ep1)}))`;
    await js(`${epRow}.scrollIntoView({ block: 'center', behavior: 'instant' }); true`);
    await tap(epRow);
    const epOpen = `new URLSearchParams(location.search).get('episode') !== null && ${heading(ep1)}`;
    t.ok('an episode opens from its row', await until(epOpen));
    await opened('an episode');
    await sweep('an episode');

    await tap(`document.querySelector('main button[aria-label="More actions"]')`);
    await until(`!!document.querySelector('[aria-label="Open episode discussion"]')`);
    await tap(`document.querySelector('[aria-label="Open episode discussion"]')`);
    const discussion = heading('Discussion');
    t.ok('its discussion opens from the ⋯ menu', await until(discussion));
    await opened('a discussion');
    await js('history.back(); true');
    t.ok('Back → the episode', await until(epOpen));
    await opened('an episode by Back');
    await js('history.forward(); true');
    t.ok('Forward → the discussion', await until(discussion));
    await opened('a discussion by Forward');
    await js('history.go(-2); true');
    t.ok('Back → the show', await until(`!new URLSearchParams(location.search).get('episode') && ${listed(item)}`));
    await opened('a podcast by Back from its episode');

    // The mini player's title opens the player, which is over the page: the page
    // under it must be where it was.
    await js(`(() => { const li = [...document.querySelectorAll('main li')].find((x) => x.textContent.includes(${JSON.stringify(ep1)})); li.querySelector('button[aria-label^="Play "]').click(); return 1; })()`);
    if (t.ok('an episode plays in the mini player', await until(`!!document.querySelector('${MINI_BAR} button[aria-label^="Open fullscreen player"]')`))) {
      await js(`window.scrollTo({ top: 150, behavior: 'instant' }); true`);
      const y0 = await settled();
      await tap(`document.querySelector('${MINI_BAR} button[aria-label^="Open fullscreen player"]')`);
      await until(`!!document.querySelector('[aria-label="Now playing"]')`);
      await wait(600);
      await js('history.back(); true');
      await until(`!document.querySelector('[aria-label="Now playing"]')`);
      const y1 = await settled();
      const after = await measure();
      t.ok('the player closed: the back control is not covered', after?.miss === 0, JSON.stringify(after));
      t.equal('...and the page is where it was', y1, y0);
      await tap(`document.querySelector('${MINI_BAR} button[aria-label^="Pause"]')`);
    }
  }
}

const ONLY = process.argv.find((a) => a.startsWith('--only='))?.slice(7);
const IPHONE = { top: 59, left: 0, bottom: 34, right: 0 };
for (const [name, width, height, insets] of [['phone', 393, 852, IPHONE], ['short', 393, 667, IPHONE], ['desktop', 1280, 900, {}]]) {
  if (ONLY && ONLY !== name) continue;
  sizeName = name;
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: name !== 'desktop' });
  await send('Emulation.setSafeAreaInsetsOverride', { insets });
  await drive(name);
}

section('Page errors');
t.equal('no uncaught exception in the page', pageErrors, []);

console.log(`\n${t.fails ? `${t.fails} of ${t.count} checks FAILED` : `all ${t.count} checks passed`}`);
await exit(t.fails ? 1 : 0);
