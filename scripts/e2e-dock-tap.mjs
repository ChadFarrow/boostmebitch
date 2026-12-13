// End-to-end for A DOCK TAP THAT ANSWERS AT ONCE: each tab of the dock lights
// on its click, before its page arrives, and opens its page from the router's
// prefetch with no request to the server.
//
// Usage (a PRODUCTION build: `next dev` prefetches nothing, so the second half
// cannot pass there):
//   npm run build && npx next start -p 5150 -H 127.0.0.1
//   APP_URL=http://127.0.0.1:5150 npm run e2e:docktap
//   APP_URL=https://alpha.boostmebitch.com npm run e2e:docktap
//
// WHY. Chad, 2026-12-13, on the alpha and beta PWAs: "when I switch tabs, it
// seems to take a little bit for it to even register that I hit the button".
// Since the CSP nonce (#880) the root layout reads `headers()`, so every route
// is dynamic, and Next's default prefetch of a dynamic route carries nothing
// usable: each tap fetched its page from a function, and the lit tab (which
// follows `usePathname`) waited for it — 230–830 ms under iPhone emulation with
// a warm function, more with a cold one. docs/ui.md, the dock section.
//
// The checks, per tab, from a phone viewport (390x844, touch, mobile):
//   1. The tapped cell is marked (`data-pressed` or `aria-current="page"`) in
//      the first animation frame after its click. Against the old code this
//      waited for the server.
//   2. The page arrives with NO `_rsc` request for its path after the tap:
//      the dock's full prefetch already holds it. Against the old code each
//      tap sent one.
//   3. The real `aria-current` lands on the tab and the mark is gone.
//   4. Press a tab, then the open page's own tab before the first page lands:
//      no mark stays on the first (the second press replaces the first).
// The Home tab is pressed last, from another page; on `/` it is a view change
// and never navigates (`onHomeTab`). Check 2 does not apply to it, and that is
// Next's, not ours: the first load of `/` seeds the router cache with an
// "auto" entry that holds the whole page, so a full prefetch of `/` sees full
// data and does nothing (prefetch-cache-utils.js, `switchedToFullPrefetch`),
// while a navigation treats the auto entry as stale after the dynamic stale
// time (0 s) and fetches. Home lights at once; its page still waits for the
// server. docs/ui.md, the dock section.
//
// It only reads: a press on a dock tab, never a button.

import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';

const APP = (process.env.APP_URL || 'http://127.0.0.1:5150').replace(/\/$/, '');
const ORIGIN = new URL(APP).origin;

await requireApp(APP, `No app at ${APP}. Start a production build (npm run build && npx next start -p 5150 -H 127.0.0.1) or set APP_URL.`);
const t = checker();
const b = await launchChrome({ name: 'docktap' });
const tab = b.page;
const { send, js, until } = tab;

await send('Page.enable');
await send('Network.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });

const rsc = [];
tab.on((m) => {
  if (m.method !== 'Network.requestWillBeSent') return;
  const u = new URL(m.params.request.url);
  // Every RSC request is counted, a prefetch included: Next 15 sends no
  // `Next-Router-Prefetch` header on a FULL prefetch, so the two cannot be told
  // apart here, and check 2 does not need to.
  if (u.origin === ORIGIN && u.searchParams.has('_rsc')) rsc.push({ path: u.pathname, at: Date.now() });
});

await send('Page.navigate', { url: `${APP}/` });
const hydrated = await until(`(() => { const a = document.querySelector('nav[aria-label="Main"] a'); return !!a && Object.keys(a).some((k) => k.startsWith('__reactProps')); })()`, 30000, 100);
t.ok('the dock hydrated', hydrated);
const hrefs = await js(`[...document.querySelectorAll('nav[aria-label="Main"] a')].map((a) => new URL(a.href).pathname)`);
t.ok('the dock has five tabs', hrefs?.length === 5, JSON.stringify(hrefs));
const order = [...hrefs.filter((h) => h !== '/'), '/'];

/** Wait until every dock path has a prefetch request that has had time to land. */
async function prefetched(paths, ms = 15000) {
  for (let w = 0; w < ms; w += 250) {
    if (paths.every((p) => rsc.some((r) => r.path === p))) { await wait(1500); return true; }
    await wait(250);
  }
  return false;
}

for (const target of order) {
  const home = target === '/';
  if (!home) {
    const ready = await prefetched([target]);
    t.ok(`${target}: the dock prefetched it before the tap`, ready, JSON.stringify(rsc.map((r) => r.path)));
  }
  const box = await js(`(() => {
    const a = [...document.querySelectorAll('nav[aria-label="Main"] a')].find((x) => new URL(x.href).pathname === ${JSON.stringify(target)});
    if (!a) return null;
    window.__dock = { click: null, marked: null };
    a.addEventListener('click', () => {
      const R = window.__dock;
      R.click = performance.now();
      // The first frame after the click: what a person sees next. React
      // commits a click's own state before this; a page that has to come from
      // a server does not, even from a local one (about 100 ms here).
      requestAnimationFrame(() => {
        R.marked = a.hasAttribute('data-pressed') || a.getAttribute('aria-current') === 'page';
      });
    }, { once: true });
    const r = a.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  })()`);
  if (!box) { t.fail(`${target}: no dock link`); continue; }
  const before = rsc.length;
  await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x, y: box.y }] });
  await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  const marked = await until('window.__dock && window.__dock.marked !== null', 5000, 20);
  t.ok(`${target}: the tapped tab is marked in the frame after its click`, marked && await js('window.__dock.marked'));
  const landed = await until(`location.pathname === ${JSON.stringify(target)} && document.querySelector('nav[aria-label="Main"] a[aria-current="page"]')?.getAttribute('href') === ${JSON.stringify(target)}`, 15000, 50);
  t.ok(`${target}: the page opened and its tab is current`, landed);
  if (!home) {
    const fetched = rsc.slice(before).filter((r) => r.path === target);
    t.ok(`${target}: no _rsc request for the page after the tap (it came from the prefetch)`, fetched.length === 0, JSON.stringify(fetched));
  }
  const stale = await js(`document.querySelectorAll('nav[aria-label="Main"] a[data-pressed]').length`);
  t.equal(`${target}: no tab still carries the press mark`, stale, 0);
  await wait(1000);
}

// 4. A press on the open page's tab after an unfinished press (the reader who
//    thinks the first tap missed) leaves only the real tab lit. Every RSC
//    request is held and the worker bypassed, so no prefetch lands and the
//    first press stays unfinished, as on a cold function.
{
  await send('Network.setBypassServiceWorker', { bypass: true });
  const held = [];
  const offHeld = tab.on((m) => { if (m.method === 'Fetch.requestPaused') held.push(m.params.requestId); });
  await send('Fetch.enable', { patterns: [{ urlPattern: '*_rsc=*' }] });
  await send('Page.navigate', { url: `${APP}/listen` });
  await until(`location.pathname === '/listen' && (() => { const a = document.querySelector('nav[aria-label="Main"] a'); return !!a && Object.keys(a).some((k) => k.startsWith('__reactProps')); })()`, 30000, 100);
  await wait(1000);
  const centre = (path) => js(`(() => { const r = document.querySelector('nav[aria-label="Main"] a[href="${path}"]').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
  const press = async (p) => {
    await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [p] });
    await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  const dock = () => js(`[...document.querySelectorAll('nav[aria-label="Main"] a')].map((a) => a.getAttribute('href') + (a.hasAttribute('data-pressed') ? '[pressed]' : '') + (a.getAttribute('aria-current') ? '[current]' : '')).join(' ')`);
  await press(await centre('/music'));
  await wait(300);
  const first = await dock();
  t.ok('a press whose page has not arrived marks its tab', first?.includes('/music[pressed]') && first?.includes('/listen[current]'), first);
  await press(await centre('/listen'));
  await wait(300);
  const second = await dock();
  t.equal('...then a press on the open page\'s tab leaves no mark on the first one', second?.includes('[pressed]'), false);
  for (const id of held) await send('Fetch.continueRequest', { requestId: id }).catch(() => {});
  await send('Fetch.disable');
  offHeld();
  await wait(1500);
  const after = await dock();
  t.ok('...and once the held requests finish, Up Next is the one lit tab', after?.includes('/listen[current]') && !after?.includes('[pressed]'), `${after} at ${await js('location.pathname')}`);
}

await b.close();
console.log(`${t.count - t.fails}/${t.count} ok`);
await exit(t.fails ? 1 : 0);
