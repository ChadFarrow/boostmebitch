// End-to-end for the tab detail routes (UI review finding 1, Chad, 2026-12-08):
// a show, album or episode opened from a Music or a Podcasts page opens UNDER
// that tab — `/music/view`, `/podcasts/view` — with the tab lit in the dock and
// no home hero or search above it. See lib/tabs.ts (`detailPathFor`,
// `DETAIL_PATHS`), components/home-page.tsx (`tab`) and docs/ui.md ("A show
// opened from a Music or a Podcasts page opens UNDER that tab").
//
// Usage:
//   npm run dev -- -p 5150                           # in another terminal
//   APP_URL=http://127.0.0.1:5150 npm run e2e:tabdetail
//
// NO ACCOUNT, NO PUBLIC HOST. Every host but this machine resolves to nothing,
// and the routes the pages read are answered here: `/api/most-favorited` lists
// 30 shows and 30 albums (so the lists scroll), `/api/feed` and `/api/by-guid`
// answer for each of them. Nothing is signed or published.
//
// Each section names the change it catches:
//   1. Podcasts › Top → a show: `/podcasts/view`, Podcasts lit, no hero, the
//      show near the top, an episode keeps both, Back returns to the list at
//      its place (a hand-off to `/` lit Home and put the show ~280px down).
//   2. Music › Top → an album: the same under Music.
//   3. Home or the wordmark from a show, then Back: the show again, not an empty
//      page (the mirror writing an empty view pushed a bare `/music/view`).
//   4. A second press on the lit tab: the tab's first page, at the top.
//   5. A reload keeps the show and the tab; its back control names the tab.
//   6. A bare `/music/view` replaces itself with `/music`; an old
//      `/?podcast=` link still opens on `/` with Home lit.
//   7. 1440px: the tab lit, no hero, nothing sideways.
import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';

const APP = process.env.APP_URL ?? 'http://127.0.0.1:3000';
await requireApp(`${APP}/privacy`, `Nothing is serving ${APP}. Start it with \`npm run dev\` in another terminal.`);

// ---- the fixture ------------------------------------------------------------
const nowSec = () => Math.floor(Date.now() / 1000);
const guid = (p, i) => `${p}-${String(i).padStart(4, '0')}-4000-8000-000000000000`;
const show = (k) => ({
  id: 7100 + k, podcastGuid: guid('tdshow', k), title: `Detail Show ${String(k).padStart(2, '0')}`, author: 'e2e',
  url: `https://feeds.e2e.invalid/td-show-${k}.xml`, medium: 'podcast',
});
const album = (k) => ({
  id: 7300 + k, podcastGuid: guid('tdalb', k), title: `Detail Album ${String(k).padStart(2, '0')}`, author: 'e2e',
  url: `https://feeds.e2e.invalid/td-album-${k}.xml`, medium: 'music',
});
const N = 30;
const SHOWS = Array.from({ length: N }, (_, i) => show(i + 1));
const ALBUMS = Array.from({ length: N }, (_, i) => album(i + 1));
const ep = (f, i) => ({
  id: f.id * 100 + i, guid: `${f.podcastGuid}-ep-${i}`, feedId: f.id, title: `${f.title} · Episode ${i}`,
  datePublished: nowSec() - 86400 * i, duration: 600,
  enclosureUrl: `https://media.e2e.invalid/${f.id}-${i}.mp3`, enclosureType: 'audio/mpeg', enclosureLength: 4096,
});
const MF_ROW = (f, count) => ({ guid: f.podcastGuid, id: f.id, title: f.title, author: f.author, medium: f.medium, count });
const MOST_FAV = {
  countedAt: Date.now() - 60_000,
  podcasts: SHOWS.map((f, i) => MF_ROW(f, N + 1 - i)),
  music: ALBUMS.map((f, i) => MF_ROW(f, N + 1 - i)),
};
const ALL = [...SHOWS, ...ALBUMS];

// ---- the browser ------------------------------------------------------------
const { page } = await launchChrome({
  name: 'tab-detail',
  args: ['--disable-gpu', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'],
});
const { send, js, on, tap } = page;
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
    if (u.pathname === '/api/most-favorited') { await fulfillJson(requestId, MOST_FAV); return; }
    // Home's search, for a show opened ON `/` (§6): any query finds Show 04.
    if (u.pathname === '/api/search') { await fulfillJson(requestId, { feeds: [SHOWS[3]], total: 1 }); return; }
    if (u.pathname === '/api/by-guid') {
      const f = ALL.find((x) => x.podcastGuid === q.get('guid'));
      await fulfillJson(requestId, f ? { podcast: f } : { error: 'not found' }, f ? 200 : 404);
      return;
    }
    if (u.pathname === '/api/feed') {
      const f = ALL.find((x) => String(x.id) === q.get('id') || x.url === q.get('url'));
      const body = f ? { podcast: { ...f, description: '' }, episodes: [ep(f, 1), ep(f, 2), ep(f, 3)] } : null;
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
const PHONE = { width: 390, height: 844, deviceScaleFactor: 3, mobile: true };
await send('Emulation.setDeviceMetricsOverride', PHONE);
await send('Fetch.enable', { patterns: [
  { urlPattern: '*/api/most-favorited*', requestStage: 'Request' },
  { urlPattern: '*/api/search*', requestStage: 'Request' },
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
async function fresh() {
  await send('Page.navigate', { url: `${APP}/privacy` });
  await until('document.readyState === "complete"');
  await js('(() => { localStorage.clear(); sessionStorage.clear(); return 1; })()');
}
async function go(path) {
  await send('Page.navigate', { url: `${APP}${path}` });
  await until(`document.readyState === "complete" && !!document.querySelector('nav[aria-label="Main"] a')`, 30000);
  await wait(600);
}
const lit = () => js(`document.querySelector('nav[aria-label="Main"] a[aria-current="page"]')?.children[1]?.textContent ?? null`);
const BACK = `document.querySelector('main [aria-label="Back"]')`;
/** What a detail view looks like from the top: the hero, the search, and where the show starts. */
const detailState = () => js(`(() => {
  const h = document.querySelector('h1.headline');
  const back = ${BACK};
  return {
    path: location.pathname,
    hero: !!h && h.getBoundingClientRect().height > 0,
    search: [...document.querySelectorAll('main input')].some((i) => i.getBoundingClientRect().height > 0),
    feed: !!document.querySelector('[data-global-feed], section [aria-label="Nostr feed"]'),
    back: back?.textContent.trim() ?? null,
    backTop: back ? Math.round(back.getBoundingClientRect().top) : null,
    h1: document.querySelector('h1')?.textContent.trim() ?? null,
  };
})()`);
const showTitleOnScreen = (title) => `[...document.querySelectorAll('main h2, main h1')].some((h) => h.textContent.includes(${JSON.stringify(title)}) && h.getBoundingClientRect().width > 0)`;
const rowButton = (side, title) => `[...document.querySelectorAll('[data-most-favorited="${side}"] li button')].find((b) => (b.getAttribute('aria-label') ?? '').startsWith(${JSON.stringify(title)}))`;

const MENU = `[...document.querySelectorAll('header button')].find((b) => /^Sign in/.test(b.textContent))`;
const REPORT = `[...document.querySelectorAll('[role="menu"] button, [role="menuitem"]')].find((b) => /Report a bug/.test(b.textContent))`;
const WINDOW = `document.querySelector('[role="dialog"][aria-modal="true"]:not([data-fullscreen-player])')`;

/**
 * Sections 1 and 2: open a row deep in a Top list, check the detail view, open
 * an episode, and come back with the browser's Back to the list at its place.
 */
async function driveTop({ side, tab, listPath, detailPath, item, kind, episode }) {
  await go(listPath);
  t.ok(`${listPath} listed ${N} rows`, await until(`document.querySelectorAll('[data-most-favorited="${side}"] li').length === ${N}`, 20000));
  await js(`${rowButton(side, item.title)}.scrollIntoView({ block: 'center' }); true`);
  await wait(500);
  const deep = await js('Math.round(scrollY)');
  await js(`${rowButton(side, item.title)}.click(); true`);
  t.ok(`the ${kind} opens on ${detailPath}`, await until(`location.pathname === ${JSON.stringify(detailPath)} && ${showTitleOnScreen(item.title)}`, 20000),
    JSON.stringify(await detailState()));
  const s = await detailState();
  t.equal(`...with ${tab} lit in the dock`, await lit(), tab);
  t.equal('...no home hero, no search box, no Nostr feed above it', [s.hero, s.search, s.feed], [false, false, false]);
  t.ok(`...its back control at the top of the page (${s.backTop}px), not ~280px down`, s.backTop !== null && s.backTop < 140, JSON.stringify(s));
  t.equal('...naming the list it came from', s.back, '← back to most favorited');
  t.equal('...in the address, the same param as on /', await js(`new URLSearchParams(location.search).get(${JSON.stringify(kind === 'album' ? 'album' : 'podcast')})`), item.podcastGuid);
  t.equal(`...and one heading level 1, naming the tab`, s.h1, tab);

  // An episode inside the show keeps the route and the tab. (An album's track
  // row plays the track; it has no episode page to open.)
  if (episode) {
  const epTitle = `${item.title} · Episode 1`;
  // The row's open control is the button that carries the title (the cover's
  // ▶ and the row's BOOST are labelled buttons beside it).
  const opened = await until(`(() => { const b = [...document.querySelectorAll('main li button:not([aria-label])')].find((x) => x.textContent.includes(${JSON.stringify(epTitle)})); b?.click(); return !!b; })()`, 15000);
  t.ok('an episode row was there to open', opened);
  t.ok('...the episode opens on the same route, the tab still lit',
    await until(`location.pathname === ${JSON.stringify(detailPath)} && new URLSearchParams(location.search).get('episode') === ${JSON.stringify(`${item.podcastGuid}-ep-1`)}`, 15000)
      && (await lit()) === tab);

  await js('history.back(); true');
  t.ok('Back → the show', await until(`location.pathname === ${JSON.stringify(detailPath)} && !new URLSearchParams(location.search).get('episode') && ${showTitleOnScreen(item.title)}`, 15000));
  }

  // Back: the list at the reader's place.
  await js('history.back(); true');
  t.ok(`Back → ${listPath}`, await until(`location.pathname === ${JSON.stringify(listPath)} && document.querySelectorAll('[data-most-favorited="${side}"] li').length === ${N}`, 15000));
  await wait(1200);
  const backY = await js('Math.round(scrollY)');
  t.ok(`...at the place the reader left (${deep}px, then ${backY}px)`, deep > 300 && Math.abs(backY - deep) <= 40, `deep ${deep}, back ${backY}`);
  t.equal(`...with ${tab} still lit`, await lit(), tab);

  // A Back keeps the place: Forward to the show and Back again gives it again.
  await js('history.forward(); true');
  t.ok('Forward → the show', await until(`location.pathname === ${JSON.stringify(detailPath)} && ${showTitleOnScreen(item.title)}`, 15000));
  await js('history.back(); true');
  await until(`location.pathname === ${JSON.stringify(listPath)} && document.querySelectorAll('[data-most-favorited="${side}"] li').length === ${N}`, 15000);
  await wait(1200);
  const againY = await js('Math.round(scrollY)');
  t.ok(`...and Back again: the same place (${againY}px)`, Math.abs(againY - backY) <= 40, `expected ~${backY}, got ${againY}`);

  // The place follows the reader: scroll on, leave by the Home tab, come Back.
  await js(`window.scrollTo(0, ${backY} - 400); true`);
  await wait(500);
  const movedY = await js('Math.round(scrollY)');
  await js(`document.querySelector('nav[aria-label="Main"] a[href="/"]').click(); true`);
  await until(`location.pathname === '/'`, 15000);
  await wait(800);
  await js('history.back(); true');
  await until(`location.pathname === ${JSON.stringify(listPath)} && document.querySelectorAll('[data-most-favorited="${side}"] li').length === ${N}`, 15000);
  await wait(1200);
  const followY = await js('Math.round(scrollY)');
  t.ok(`scrolled to ${movedY}px, Home, Back: the list at ${movedY}px, not the old place (${followY}px)`, Math.abs(followY - movedY) <= 40, `expected ~${movedY}, got ${followY}`);
  await js(`window.scrollTo(0, ${backY}); true`);
  await wait(500);

  // A window that closes on the list steps back in the history too (components/use-modal-history.ts).
  // That is no arrival: the place still follows the reader after it.
  await js(`${MENU}?.click(); true`);
  await until(`!!${REPORT}`, 5000);
  await js(`${REPORT}?.click(); true`);
  t.ok('a window opens over the list', await until(`!!${WINDOW}`, 10000));
  await wait(400);
  await js(`${WINDOW}?.querySelector('button[aria-label="Close"]')?.click(); true`);
  t.ok('...and closes', await until(`!${WINDOW}`, 5000));
  await wait(600);
  await js(`window.scrollTo(0, ${backY} - 250); true`);
  await wait(500);
  const readOn = await js('Math.round(scrollY)');
  await tap(`document.querySelector('nav[aria-label="Main"] a[href="/"]')`);
  await until(`location.pathname === '/'`, 15000);
  await wait(800);
  await js('history.back(); true');
  await until(`location.pathname === ${JSON.stringify(listPath)} && document.querySelectorAll('[data-most-favorited="${side}"] li').length === ${N}`, 15000);
  await wait(1200);
  const readOnY = await js('Math.round(scrollY)');
  t.ok(`...scrolled on to ${readOn}px, Home, Back: the list at ${readOn}px (${readOnY}px)`, Math.abs(readOnY - readOn) <= 40, `expected ~${readOn}, got ${readOnY}`);
  await js(`window.scrollTo(0, ${backY}); true`);
  await wait(500);

  // The page's own "← back to most favorited" does the same (it steps back).
  await js(`${rowButton(side, item.title)}.click(); true`);
  t.ok(`the ${kind} again`, await until(`location.pathname === ${JSON.stringify(detailPath)} && ${showTitleOnScreen(item.title)}`, 20000));
  await js(`${BACK}.click(); true`);
  t.ok(`"← back to most favorited" → ${listPath}`, await until(`location.pathname === ${JSON.stringify(listPath)} && document.querySelectorAll('[data-most-favorited="${side}"] li').length === ${N}`, 15000));
  await wait(1200);
  const ctlY = await js('Math.round(scrollY)');
  t.ok(`...at the same place (${backY}px, then ${ctlY}px)`, Math.abs(ctlY - backY) <= 40, `before ${backY}, after ${ctlY}`);

  // Episode → Back → the show → "← back to …": still the list at its place.
  if (episode) {
    await js(`${rowButton(side, item.title)}.click(); true`);
    await until(`location.pathname === ${JSON.stringify(detailPath)} && ${showTitleOnScreen(item.title)}`, 20000);
    await until(`(() => { const b = [...document.querySelectorAll('main li button:not([aria-label])')].find((x) => x.textContent.includes(${JSON.stringify(`${item.title} · Episode 1`)})); b?.click(); return !!b; })()`, 15000);
    await until(`new URLSearchParams(location.search).get('episode') !== null`, 15000);
    await js('history.back(); true');
    await until(`!new URLSearchParams(location.search).get('episode') && ${showTitleOnScreen(item.title)}`, 15000);
    await js(`${BACK}.click(); true`);
    const back2 = await until(`location.pathname === ${JSON.stringify(listPath)} && document.querySelectorAll('[data-most-favorited="${side}"] li').length === ${N}`, 15000);
    await wait(1200);
    const y3 = await js('Math.round(scrollY)');
    t.ok(`episode, Back, then "← back to most favorited": the list at its place (${y3}px)`, back2 && Math.abs(y3 - backY) <= 40, `expected ~${backY}, got ${y3}`);
  }
}

// ---------------------------------------------------------------------------
section('1. Podcasts › Top → a show opens under Podcasts');
// ---------------------------------------------------------------------------
await fresh();
await driveTop({ side: 'podcasts', tab: 'Podcasts', listPath: '/podcasts/most-favorited', detailPath: '/podcasts/view', item: SHOWS[20], kind: 'show', episode: true });

// ---------------------------------------------------------------------------
section('2. Music › Top → an album opens under Music');
// ---------------------------------------------------------------------------
await driveTop({ side: 'music', tab: 'Music', listPath: '/music/most-favorited', detailPath: '/music/view', item: ALBUMS[20], kind: 'album', episode: false });

// ---------------------------------------------------------------------------
section('3. Home or the wordmark from a show, then Back: the show, not an empty page');
// ---------------------------------------------------------------------------
async function openFromTop(side, item) {
  await go(side === 'music' ? '/music/most-favorited' : '/podcasts/most-favorited');
  await until(`!!${rowButton(side, item.title)}`, 20000);
  // From where the reader would tap it, so the place remembered is not 0.
  await js(`${rowButton(side, item.title)}.scrollIntoView({ block: 'center' }); true`);
  await wait(400);
  await js(`${rowButton(side, item.title)}.click(); true`);
  return until(`location.pathname !== '/${side}/most-favorited' && ${showTitleOnScreen(item.title)}`, 20000);
}
for (const [how, press] of [
  ['the Home tab', `document.querySelector('nav[aria-label="Main"] a[href="/"]').click()`],
  ['the wordmark', `document.querySelector('header a[aria-label="Go to home"], a[aria-label="Go to home"]').click()`],
]) {
  t.ok(`an album open on /music/view (for ${how})`, await openFromTop('music', ALBUMS[3]));
  const hist = await js('history.length');
  await js(`${press}; true`);
  t.ok(`${how} → /, the home page with nothing selected`, await until(`location.pathname === '/' && !location.search && !!document.querySelector('h1.headline')`, 15000),
    JSON.stringify({ href: await js('location.href'), ...(await detailState()) }));
  t.equal(`...Home lit`, await lit(), 'Home');
  t.equal('...one entry pushed, no empty detail entry under it', await js('history.length'), hist + 1);
  await js('history.back(); true');
  t.ok('Back → the album again, on /music/view', await until(`location.pathname === '/music/view' && ${showTitleOnScreen(ALBUMS[3].title)}`, 15000),
    JSON.stringify(await detailState()));
  t.equal('...Music lit', await lit(), 'Music');
}

// ---------------------------------------------------------------------------
section('4. A second press on the lit tab: the tab\'s first page, at the top');
// ---------------------------------------------------------------------------
t.ok('a show open on /podcasts/view', await openFromTop('podcasts', SHOWS[25]));
await js('window.scrollTo(0, 50); true');
await wait(300);
await js(`document.querySelector('nav[aria-label="Main"] a[href="/podcasts"]').click(); true`);
t.ok('the lit Podcasts tab → /podcasts', await until(`location.pathname === '/podcasts'`, 15000));
await wait(800);
t.equal('...at the top, Podcasts lit', [await js('Math.round(scrollY)'), await lit()], [0, 'Podcasts']);
t.equal('...its landing page, Following, current in the switch',
  await js(`document.querySelector('nav[aria-label="Podcasts"] a[aria-current="page"]')?.textContent.trim() ?? null`), 'Following');
// The show was handed over by Top, so Top's place is remembered; a PUSH to Top
// (the switch's own link) still opens it at the top.
await js(`[...document.querySelectorAll('nav[aria-label="Podcasts"] a')].find((a) => a.textContent.trim() === 'Top').click(); true`);
t.ok('the switch\'s Top → /podcasts/most-favorited',
  await until(`location.pathname === '/podcasts/most-favorited' && document.querySelectorAll('[data-most-favorited="podcasts"] li').length === ${N}`, 15000));
await wait(1200);
t.equal('...at the top: a push never puts a remembered place back', await js('Math.round(scrollY)'), 0);

// ---------------------------------------------------------------------------
section('5. A reload keeps the show and the tab');
// ---------------------------------------------------------------------------
t.ok('an album open on /music/view', await openFromTop('music', ALBUMS[7]));
const albumUrl = await js('location.href');
await send('Page.reload', {});
t.ok('after a reload, the same album on the same address', await until(`location.href === ${JSON.stringify(albumUrl)} && ${showTitleOnScreen(ALBUMS[7].title)}`, 20000));
t.equal('...Music lit', await lit(), 'Music');
t.equal('...its back control names the tab: the origin is not in the address', (await detailState()).back, '← back to music');
await js(`${BACK}.click(); true`);
t.ok('...and it opens /music', await until(`location.pathname === '/music'`, 15000));

// ---------------------------------------------------------------------------
section('6. A bare detail route, and an old link moves under its tab');
// ---------------------------------------------------------------------------
await fresh();
await go('/music/view');
t.ok('a bare /music/view is replaced by /music', await until(`location.pathname === '/music'`, 15000));
t.equal('...Music lit', await lit(), 'Music');
await go(`/podcasts/view?podcast=${encodeURIComponent(guid('nosuch', 1))}`);
t.ok('a detail link that resolves no show lands on /podcasts', await until(`location.pathname === '/podcasts'`, 20000));
// An old or shared link that LANDS on `/` goes on under its tab, by a
// replace: no extra history entry, the whole query carried.
const lenBefore = await js('history.length');
await go(`/?podcast=${encodeURIComponent(SHOWS[2].podcastGuid)}`);
t.ok('an old /?podcast= link opens its show on /podcasts/view', await until(`location.pathname === '/podcasts/view' && new URLSearchParams(location.search).get('podcast') === ${JSON.stringify(SHOWS[2].podcastGuid)} && ${showTitleOnScreen(SHOWS[2].title)}`, 20000));
t.equal('...Podcasts lit', await lit(), 'Podcasts');
t.equal('...by a replace (one entry for the one load)', await js('history.length'), lenBefore + 1);
const back2 = await detailState();
t.equal('...no hero, no search, and the back control names the tab', [back2.hero, back2.search, back2.back], [false, false, '← back to podcasts']);
const albEp = `${ALBUMS[2].podcastGuid}-ep-2`;
await go(`/?album=${encodeURIComponent(ALBUMS[2].podcastGuid)}&episode=${encodeURIComponent(albEp)}`);
t.ok('an old /?album=…&episode= link opens that track on /music/view', await until(`location.pathname === '/music/view' && new URLSearchParams(location.search).get('episode') === ${JSON.stringify(albEp)} && ${showTitleOnScreen(`${ALBUMS[2].title} · Episode 2`)}`, 20000));
t.equal('...Music lit', await lit(), 'Music');
// An album shared before albums wrote `?album=` says `?podcast=`: Podcasts is
// a guess, and the show's medium moves it on to Music, one way.
await go(`/?podcast=${encodeURIComponent(ALBUMS[3].podcastGuid)}`);
t.ok('an old /?podcast= link to an ALBUM ends on /music/view?album=', await until(`location.pathname === '/music/view' && new URLSearchParams(location.search).get('album') === ${JSON.stringify(ALBUMS[3].podcastGuid)} && ${showTitleOnScreen(ALBUMS[3].title)}`, 20000));
t.equal('...Music lit', await lit(), 'Music');
await go('/?publisher=https%3A%2F%2Ffeeds.e2e.invalid%2Fpub.xml');
await wait(2500);
t.equal('a /?publisher= link stays on / (the aside is Home\'s)', [await js('location.pathname'), await lit()], ['/', 'Home']);
// A show opened ON `/` (Home's search) is stamped by the mirror, and a
// reload keeps it there: only a link nobody in this tab opened moves.
await go('/');
await js(`(() => { const i = [...document.querySelectorAll('main input')].find((x) => x.getBoundingClientRect().height > 0); i.focus(); return 1; })()`);
await send('Input.insertText', { text: 'detail show' });
await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
const hit = `[...document.querySelectorAll('main button')].find((b) => b.textContent.includes(${JSON.stringify(SHOWS[3].title)}) && b.getBoundingClientRect().height > 0)`;
t.ok('Home search finds a show', await until(`!!${hit}`, 15000));
await js(`${hit}.click()`);
t.ok('...it opens on /', await until(`location.pathname === '/' && new URLSearchParams(location.search).get('podcast') === ${JSON.stringify(SHOWS[3].podcastGuid)} && ${showTitleOnScreen(SHOWS[3].title)}`, 20000));
await send('Page.reload');
await until('document.readyState === "complete"', 30000);
await wait(3000);
t.ok('...and a reload keeps it on /, Home lit', await until(`location.pathname === '/' && ${showTitleOnScreen(SHOWS[3].title)}`, 20000) && await lit() === 'Home', JSON.stringify(await js('location.pathname + location.search')));
await go(`/podcasts/view?podcast=${encodeURIComponent(SHOWS[2].podcastGuid)}`);
t.ok('the address of a detail route is a link too', await until(`location.pathname === '/podcasts/view' && ${showTitleOnScreen(SHOWS[2].title)}`, 20000));
t.equal('...Podcasts lit', await lit(), 'Podcasts');

// ---------------------------------------------------------------------------
section('7. The fullscreen player opened and closed on a list, then Back to that list');
// ---------------------------------------------------------------------------
// The player's close steps off its own history entry, as a window's does (`lib/list-place.ts`).
{
  await fresh();
  const LIST = `location.pathname === '/music/most-favorited' && document.querySelectorAll('[data-most-favorited="music"] li').length === ${N}`;
  const album = ALBUMS[12];
  await go('/music/most-favorited');
  await until(LIST, 20000);
  await js(`${rowButton('music', album.title)}.scrollIntoView({ block: 'center' }); true`);
  await wait(500);
  const left = await js('Math.round(scrollY)');
  await tap(rowButton('music', album.title));
  await until(`location.pathname === '/music/view' && !!document.querySelector('li button[data-row-play]')`, 20000);
  await tap(`document.querySelector('li button[data-row-play]')`);
  const BAR = `document.querySelector('[aria-label^="Open fullscreen player"]')`;
  t.ok('a track plays from the album', await until(`!!${BAR}`, 10000));
  await js('history.back(); true');
  await until(LIST, 15000);
  await wait(1200);
  await tap(BAR);
  const CLOSE = `document.querySelector('[data-fullscreen-player] [aria-label="Close fullscreen player"]')`;
  const OPEN = `!!${CLOSE} && getComputedStyle(${CLOSE}).visibility !== 'hidden'`;
  t.ok('the player opens over the list', await until(OPEN, 8000));
  await wait(600);
  await tap(CLOSE);
  t.ok('...and closes', await until(`!(${OPEN})`, 8000));
  await wait(600);
  await js(`window.scrollTo(0, ${left} - 250); true`);
  await wait(500);
  const readOn = await js('Math.round(scrollY)');
  await tap(`document.querySelector('nav[aria-label="Main"] a[href="/"]')`);
  await until(`location.pathname === '/'`, 15000);
  await wait(800);
  await js('history.back(); true');
  await until(LIST, 15000);
  await wait(1200);
  const y = await js('Math.round(scrollY)');
  t.ok(`scrolled on to ${readOn}px, Home, Back: the list at ${readOn}px (${y}px)`, readOn > 300 && Math.abs(y - readOn) <= 40, `expected ~${readOn}, got ${y}`);
}

// ---------------------------------------------------------------------------
section('8. 1440px');
// ---------------------------------------------------------------------------
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
t.ok('an album opens from Music › Top', await openFromTop('music', ALBUMS[1]));
const wide = await detailState();
t.equal('...Music lit, no hero, no search', [await lit(), wide.hero, wide.search], ['Music', false, false]);
t.ok(`...the back control near the top (${wide.backTop}px)`, wide.backTop !== null && wide.backTop < 140, JSON.stringify(wide));
t.equal('...nothing sideways', await js('document.documentElement.scrollWidth <= document.documentElement.clientWidth'), true);
await send('Emulation.setDeviceMetricsOverride', PHONE);

// ---------------------------------------------------------------------------
section('Page errors');
// ---------------------------------------------------------------------------
t.equal('no uncaught exception in the page', pageErrors, []);

console.log(`\n${t.fails ? `${t.fails} of ${t.count} checks FAILED` : `all ${t.count} checks passed`}`);
await exit(t.fails ? 1 : 0);
