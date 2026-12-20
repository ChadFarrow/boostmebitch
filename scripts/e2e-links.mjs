// End-to-end for WHERE A LINK LANDS: every same-origin link on the app's pages,
// pressed the way a person presses it, ends on the page its `href` names — not
// on the home page, not on the 404 page, not on the page it started from.
//
// Usage (any server; this script only reads — it presses links, never a button):
//   npx next dev -p 5150 -H 127.0.0.1
//   APP_URL=http://127.0.0.1:5150 npm run e2e:links
//   APP_URL=https://alpha.boostmebitch.com npm run e2e:links -- --desktop
//
// Flags: `--desktop` (1280x800; the default is a 390x844 phone, where the dock
// and the full player live), `--max=<n>` presses (default 150), `--depth=<n>`
// (default 2), `--page=<path>` (repeatable) to start from these pages only,
// `--headed`, `--keep`.
//
// WHY. On 2026-12-13 Chad pressed "See all my clips" after saving a clip and
// landed on the page under the player, not on My clips (#904). The press closed
// the clip sheet in the same handler as the `<Link>`'s push, and the sheet's
// close steps back off its history entry, which discarded the push. Nothing
// failed: the link's `href` was right, the page existed, and no test pressed it.
// The same fault had shipped once before (the account menu's "my boosts",
// 117cb8ad). `check:landing` finds that pattern in the source; this script is
// the other half, for any cause: it presses the links and reads the address.
//
// How:
//   1. Pages: `/`, then every same-origin page a link on it names, then the
//      pages those link to (`--depth=2`, at most 40 pages; `--page` replaces
//      the list). Each page is loaded and left until the
//      address has not changed for 1.5 s (`/` may replace itself with a tab's
//      address), and that settled address is the page a press starts from.
//   2. Links: every visible `a[href]` on that page whose origin is the app's,
//      with no `target` and no `download`, not `/api/` and not a `#` on the same
//      page. One press per (href, text) over the whole run: the dock's tabs are on
//      every page and are pressed once.
//   3. Each press starts from a fresh load of its page: the link is scrolled to
//      the middle, and if another element covers its centre (the dock, a sheet)
//      the press is SKIPPED and counted, never forced with `el.click()` — a person
//      cannot press it either. Then a real mouse press (CDP Input) at its centre,
//      and the address is read until it has not changed for 1.5 s (a modal's
//      step back comes one task after its close; Next's push is a transition).
//   4. The check: the settled pathname equals the href's, every query parameter
//      the href names is there with its value, and the page is not the 404 page
//      ("Nothing here"). `ALLOWED` below lists the redirects that are the
//      design, each with its reason; it starts empty.
//   5. No press may write: every request that is not GET/HEAD/OPTIONS fails the
//      run (a link reads a page; it never posts).
//
//   6. First, with plain requests: `/playlist` is a permanent redirect to `/playlists`.
//
// What it does not reach: a control that exists only after a flow (a saved clip,
// a signed-in menu, the full player). Those need their own e2e step that
// presses the control and reads the address, as `e2e:clips` 6 does — and
// `check:landing` covers their handlers in the source. Buttons are never
// pressed here: on this app a button can pay, publish, delete or sign out.

import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';

const APP = (process.env.APP_URL || 'http://127.0.0.1:5150').replace(/\/$/, '');
const ORIGIN = new URL(APP).origin;
const argv = process.argv.slice(2);
const DESKTOP = argv.includes('--desktop');
const MAX = Number(argv.find((a) => a.startsWith('--max='))?.slice(6) || 150);
const ONLY = argv.filter((a) => a.startsWith('--page=')).map((a) => a.slice(7));
const DEPTH = Number(argv.find((a) => a.startsWith('--depth='))?.slice(8) || 2);
const MAX_PAGES = 40;

await requireApp(APP, `Nothing is serving ${APP}. Start the app (npx next dev -p 5150 -H 127.0.0.1) or set APP_URL.`);

const VIEW = DESKTOP
  ? { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false }
  : { width: 390, height: 844, deviceScaleFactor: 3, mobile: true };

/** Pages a press never starts from: they need a key, a callback or a secret. */
const NOT_A_START = [/^\/admin/, /^\/amber-callback/, /^\/api\//];

/**
 * Redirects that are the design: `{ from: RegExp on the href's path+search,
 * to: RegExp on the landed path+search, why }`. Add one only with its reason.
 */
const ALLOWED = [];

/** `/playlist` goes to `/playlists` with its query, and takes no other address with it. */
async function redirects(t) {
  const ask = async (p) => { const r = await fetch(APP + p, { redirect: 'manual' }); return [r.status, r.headers.get('location')?.replace(ORIGIN, '') ?? null]; };
  t.equal('/playlist is a permanent redirect', await ask('/playlist'), [308, '/playlists']);
  t.equal('...and keeps the query', await ask('/playlist?a=1&b=x%20y'), [308, '/playlists?a=1&b=x%20y']);
  for (const p of ['/playlists', '/playlists?a=1', '/playlists/make', '/playlist/make', '/feeds/playlist', '/feeds/directory.opml', '/feeds/playlists/00000000-0000-4000-8000-000000000000.xml']) {
    const [status, to] = await ask(p);
    t.ok(`${p} is not redirected to the playlists page (${status})`, to !== '/playlists' && status !== 308);
  }
}

const SETTLE_MS = 1500;
const LAND_MS = 15000;

const t = checker();
await redirects(t);
const b = await launchChrome({ name: `links-${process.env.CLAUDE_CODE_SESSION_ID || 'local'}`, args: ['--disable-gpu'] });
const tab = b.page;
for (const d of ['Page', 'Runtime', 'Network']) await tab.send(`${d}.enable`);
await tab.send('Emulation.setDeviceMetricsOverride', VIEW);
if (VIEW.mobile) await tab.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });

// `next dev` draws its indicator over the bottom-left corner (the dock's first
// tab), and its error overlay POSTs to `/__nextjs_*`. Neither is the app.
await tab.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
  const s = document.createElement('style');
  s.textContent = 'nextjs-portal { display: none !important; }';
  document.addEventListener('DOMContentLoaded', () => document.head.appendChild(s));
})()` });

let pressing = false;
const writes = [];
tab.on((m) => {
  const r = m.method === 'Network.requestWillBeSent' ? m.params.request : null;
  if (pressing && r && !['GET', 'HEAD', 'OPTIONS'].includes(r.method) && !new URL(r.url).pathname.startsWith('/__nextjs')) {
    writes.push(`${r.method} ${r.url}`);
  }
});

const here = () => tab.js('location.pathname + location.search');

/** Wait until the address has not changed for SETTLE_MS (at most `ms`). */
async function settle(ms = LAND_MS) {
  let last = await here();
  let since = Date.now();
  const end = Date.now() + ms;
  while (Date.now() < end) {
    await wait(100);
    const now = await here();
    if (now !== last) { last = now; since = Date.now(); continue; }
    if (Date.now() - since >= SETTLE_MS && (await tab.js('document.readyState')) === 'complete') return now;
  }
  return last;
}

async function load(path) {
  await tab.send('Page.navigate', { url: `${APP}${path}` });
  await tab.until('document.readyState === "complete"', 30000, 100);
  return settle();
}

/** The links on the page now, as `{ href, path, text, nth }`. */
const COLLECT = `(() => {
  const out = [];
  const seen = new Map();
  for (const a of document.querySelectorAll('a[href]')) {
    let u;
    try { u = new URL(a.getAttribute('href'), location.href); } catch { continue; }
    if (u.origin !== location.origin || a.target || a.hasAttribute('download')) continue;
    if (u.pathname.startsWith('/api/')) continue;
    if (u.hash && u.pathname === location.pathname && u.search === location.search) continue;
    const text = (a.getAttribute('aria-label') || a.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 60);
    const key = u.pathname + u.search + '|' + text;
    const nth = seen.get(key) ?? 0;
    seen.set(key, nth + 1);
    const r = a.getBoundingClientRect();
    const cs = getComputedStyle(a);
    if (!r.width || !r.height || cs.visibility === 'hidden' || a.closest('[inert],[aria-hidden="true"]')) continue;
    out.push({ path: u.pathname + u.search, text, nth });
  }
  return out;
})()`;

const find = (l) => `(() => {
  const want = ${JSON.stringify(l)};
  let n = 0;
  for (const a of document.querySelectorAll('a[href]')) {
    let u;
    try { u = new URL(a.getAttribute('href'), location.href); } catch { continue; }
    const text = (a.getAttribute('aria-label') || a.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 60);
    if (u.pathname + u.search !== want.path || text !== want.text) continue;
    if (n++ === want.nth) return a;
  }
  return null;
})()`;

/** Centre of the link after scrolling it to the middle, or why it cannot be pressed. */
async function aim(l) {
  return tab.js(`(async () => {
    const a = ${find(l)};
    if (!a) return { why: 'gone after the reload' };
    a.scrollIntoView({ block: 'center', inline: 'center' });
    await new Promise((r) => setTimeout(r, 250));
    const r = a.getBoundingClientRect();
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) return { why: 'off screen' };
    const top = document.elementFromPoint(x, y);
    if (!top || !(top === a || a.contains(top))) {
      const d = top ? (top.closest('[data-tab-bar],nav,header,[role="dialog"]')?.tagName ?? top.tagName) : 'nothing';
      return { why: 'covered by ' + d.toLowerCase() };
    }
    return { x, y };
  })()`);
}

async function press(x, y) {
  if (VIEW.mobile) {
    const pt = [{ x, y }];
    await tab.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pt });
    await tab.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  } else {
    await tab.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await tab.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await tab.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  }
}

function landedRight(href, landed) {
  const want = new URL(href, ORIGIN);
  const got = new URL(landed, ORIGIN);
  const strip = (p) => (p.length > 1 ? p.replace(/\/$/, '') : p);
  if (strip(want.pathname) !== strip(got.pathname)) return false;
  for (const [k, v] of want.searchParams) if (got.searchParams.get(k) !== v) return false;
  return true;
}

// ---- 1. the pages ----------------------------------------------------------
console.log(`e2e:links on ${APP} (${DESKTOP ? 'desktop 1280x800' : 'phone 390x844'})`);
const starts = [];
const startSeen = new Set();
const addStart = (p) => {
  const path = new URL(p, ORIGIN).pathname;
  if (NOT_A_START.some((re) => re.test(path)) || startSeen.has(path)) return;
  startSeen.add(path);
  starts.push(path);
};
if (ONLY.length) ONLY.forEach(addStart);
else addStart('/');

// ---- 2. the links ----------------------------------------------------------
// Breadth first: the pages `/` links to are depth 1, the pages THEY link to depth 2.
const depthOf = new Map(starts.map((p) => [p, 0]));
const todo = [];
const pressedOnce = new Set();
for (let i = 0; i < starts.length && i < MAX_PAGES; i++) {
  const start = starts[i];
  const at = await load(start);
  const links = (await tab.js(COLLECT)) ?? [];
  if (!ONLY.length && depthOf.get(start) < DEPTH) {
    for (const l of links) {
      const before = starts.length;
      addStart(l.path);
      if (starts.length > before) depthOf.set(starts.at(-1), depthOf.get(start) + 1);
    }
  }
  let added = 0;
  for (const l of links) {
    const k = `${l.path}|${l.text}`;
    if (pressedOnce.has(k)) continue;
    pressedOnce.add(k);
    todo.push({ start, at, ...l });
    added++;
  }
  console.log(`  page ${start}${at !== start ? ` (settles on ${at})` : ''}: ${links.length} links, ${added} new`);
}
if (todo.length > MAX) console.log(`  pressing the first ${MAX} of ${todo.length} (--max)`);

// ---- 3 + 4. press each one --------------------------------------------------
const skipped = [];
for (const l of todo.slice(0, MAX)) {
  const label = `"${l.text || '(no text)'}" on ${l.at} → ${l.path}`;
  const from = await load(l.start);
  if (from !== l.at) {
    skipped.push(`${label}: the page settled on ${from} this time`);
    continue;
  }
  const spot = await aim(l);
  if (!spot || spot.why) {
    skipped.push(`${label}: ${spot?.why ?? 'not found'}`);
    continue;
  }
  writes.length = 0;
  pressing = true;
  await press(spot.x, spot.y);
  const landed = await settle();
  pressing = false;
  const is404 = await tab.js(`[...document.querySelectorAll('h1')].some((h) => h.textContent.trim() === 'Nothing here')`);
  const allowed = ALLOWED.find((a) => a.from.test(l.path) && a.to.test(landed));
  t.ok(`${label}${allowed ? ` (lands on ${landed}: ${allowed.why})` : ''}`,
    !is404 && (allowed || landedRight(l.path, landed)),
    is404 ? `the 404 page at ${landed}` : `landed on ${landed}`);
  if (writes.length) t.fail(`${label}: the press wrote`, writes.join(', '));
}

console.log(`\n${t.count} presses, ${t.fails} failed, ${skipped.length} skipped`);
for (const s of skipped) console.log(`  skipped ${s}`);
if (t.count === 0) t.fail('no link was pressed', 'the run proved nothing');
await exit(t.fails ? 1 : 0);
