// The episode page and the show header with only their primaries in sight and
// every other action in one ⋯ menu (`<ActionsMenu>`, components/actions-menu.tsx).
//
// ASKED FOR (Chad, 2026-12-05, a trial on ui-batch): "For the 3 dot menu on the
// episode page, let's see what just a play and boost button looks like, and
// then put queue, favorite, like, download and everything else behind the 3
// dots, to see if that simplified version looks better." The show header
// follows the same shape. docs/ui.md, "Episode detail view", holds the rules.
//
// WHAT IT PINS, at 390 x 844 and at 320 x 568 (CDP device emulation, mobile):
//   1. Closed, the episode page shows PLAY, BOOST and ⋯ on one line, each at
//      least 24 x 24 (the ⋯ the primaries' 44px tall), and no `.tile` outside
//      a menu. No sideways scroll.
//   2. Open, the menu holds QUEUE FIRST, then the other tiles, three to a row,
//      and "Boost all N tracks" as a row under them. The panel is wholly on
//      the screen, also at 320 x 568, where it must cap its height and scroll.
//   3. A press of QUEUE, FAV, PLAYED and SHARE changes that tile and leaves
//      the menu open (the tile's own state change is the answer).
//   4. STREAM, which opens a dialog, closes the menu; the dialog takes focus,
//      and DONE hands focus back to the ⋯. Pressed with a REAL tap (mousedown,
//      mouseup): a close in the click's capture phase passed a script's
//      `.click()` and opened no dialog on a tap.
//   5. Keys: the first tile has focus on open, ArrowDown moves, Escape closes
//      and focus returns to the ⋯. A press outside closes it.
//   6. The show page: BOOST and ⋯ on one line, no `.tile` in the header, and
//      the menu holds FAV and SHARE and stays open after the ♡.
//   7. Nothing throws.
// Not here: LIKE (signed out it opens the sign-in sheet, a real relay read),
// DOWNLOAD (a real file), SUPPORT and the "Open episode page" row (a new tab).
//
//   npm run dev                                       # in another terminal
//   APP_URL=http://127.0.0.1:3000 npm run e2e:actionsmenu     # --headed to watch
//
// It needs the network: the show comes from Podcast Index through the app's
// routes. Nothing is signed in, paid or published; the clipboard is a stub.
import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';

const APP = process.env.APP_URL ?? 'http://127.0.0.1:3000';
const HEADED = process.argv.includes('--headed');
const SHOW = 'fafd2bfc-98ac-5010-9fcb-7403abfd420a'; // Two For Tunestr — a value block and track splits
const ITEM = 'f7cb78c5-c90b-4ace-a6a3-4b6ef01f9d9b'; // Open Range
const EPISODE_URL = `${APP}/?podcast=${SHOW}&episode=${encodeURIComponent(ITEM)}`;
const SHOW_URL = `${APP}/?podcast=${SHOW}`;

await requireApp(`${APP}/privacy`,
  `Nothing is serving ${APP}. Start it with \`npm run dev\` (or \`npm run build && npm start\`) in another terminal.`);

const t = checker();
const section = (s) => console.log(`\n${s}`);
const { page } = await launchChrome({ name: 'actionsmenu', args: ['--disable-gpu'], headed: HEADED });
const { send, js, until } = page;
const exceptions = [];
page.on((m) => {
  if (m.method === 'Runtime.exceptionThrown') {
    exceptions.push((m.params.exceptionDetails?.exception?.description ?? 'exception').slice(0, 300));
  }
});
await send('Page.enable');
await send('Runtime.enable');
// The clipboard stub, before any page script runs: headless Chrome refuses a
// real write without a gesture it believes.
await send('Page.addScriptToEvaluateOnNewDocument', {
  source: `(() => {
    const clip = { writeText: (s) => { window.__copied = String(s); return Promise.resolve(); }, readText: () => Promise.resolve(window.__copied ?? '') };
    try { Object.defineProperty(navigator, 'clipboard', { value: clip, configurable: true }); } catch {}
  })();`,
});

// ---- helpers ----------------------------------------------------------------
const EP_MORE = `document.querySelector('button[aria-label="More actions"]')`;
const SHOW_MORE = `document.querySelector('button[aria-label="More for this show"]')`;
const MENU = `document.querySelector('[role="menu"]')`;
const BOOST = `document.querySelector('button[aria-label="Boost this episode"]')`;

async function viewport(width, height) {
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 3, mobile: true });
  await wait(250);
}
async function load(url, ready) {
  await send('Page.navigate', { url });
  await until('document.readyState === "complete"');
  return until(`!!(${ready})`, 60000);
}
/** A real press at the element's middle: mousedown and mouseup, as a finger. */
async function tap(find) {
  const at = await js(`(() => { const el = ${find}; if (!el) return null;
    const r = el.getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; })()`);
  if (!at) return false;
  for (const type of ['mousePressed', 'mouseReleased']) {
    await send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'left', clickCount: 1 });
  }
  return true;
}
async function key(name) {
  const keys = {
    Escape: { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 },
    ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 },
  };
  await send('Input.dispatchKeyEvent', { type: 'keyDown', ...keys[name] });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', ...keys[name] });
}
async function openWith(trigger) {
  await js(`${trigger}?.scrollIntoView({ block: 'center' })`);
  await wait(150);
  await tap(trigger);
  return until(`!!${MENU} && ${MENU}.getBoundingClientRect().width > 0`, 5000);
}
const menuOpen = () => js(`!!${MENU}`);
/** Each tile of the open menu: its last word, its box. */
const tiles = () => js(`(() => {
  const m = ${MENU};
  if (!m) return [];
  return [...m.querySelectorAll('.grid > *')].map((c) => { const r = c.getBoundingClientRect();
    return { word: c.innerText.trim().split(/\\s+/).pop(), w: Math.round(r.width), h: Math.round(r.height), top: Math.round(r.top) }; });
})()`);
const panel = () => js(`(() => { const m = ${MENU}; if (!m) return null; const b = m.getBoundingClientRect();
  return { left: Math.round(b.left), top: Math.round(b.top), right: Math.round(b.right), bottom: Math.round(b.bottom), vw: innerWidth, vh: innerHeight,
    scrolls: m.scrollHeight > m.clientHeight + 1 }; })()`);
const onScreen = (p) => !!p && p.left >= 0 && p.top >= 0 && p.right <= p.vw && p.bottom <= p.vh;
const overflow = () => js(`document.documentElement.scrollWidth - document.documentElement.clientWidth`);
/** `.tile`s that are not inside a menu: none, on both pages. */
const looseTiles = () => js(`[...document.querySelectorAll('main .tile')].filter((x) => !x.closest('[role="menu"]')).map((x) => x.innerText.trim())`);
const tileIn = (re) => `[...(${MENU}?.querySelectorAll('.tile') ?? [])].find((x) => ${re}.test(x.innerText))`;

// ---------------------------------------------------------------------------
for (const [w, h] of [[390, 844], [320, 568]]) {
  section(`1. The episode page, closed, at ${w} x ${h}`);
  await viewport(w, h);
  if (!t.ok(`${w}: the episode page loads with BOOST and its ⋯`, await load(EPISODE_URL, `${BOOST} && ${EP_MORE}`))) continue;
  await wait(1200);
  const row = await js(`(() => { const m = ${EP_MORE}; const cells = [...m.parentElement.children];
    return cells.map((c) => { const r = c.getBoundingClientRect(); return { label: c.getAttribute('aria-label') || c.innerText.trim(), w: Math.round(r.width), h: Math.round(r.height), top: Math.round(r.top) }; }); })()`);
  t.equal(`${w}: the row is PLAY, BOOST, ⋯`, row.map((c) => /Play|Resume|Pause/.test(c.label) ? 'PLAY' : /Boost/.test(c.label) ? 'BOOST' : c.label === 'More actions' ? '⋯' : c.label), ['PLAY', 'BOOST', '⋯']);
  t.equal(`${w}: on one line`, new Set(row.map((c) => c.top)).size, 1);
  t.ok(`${w}: each at least 24 x 24, the ⋯ 44 tall`, row.every((c) => c.w >= 24 && c.h >= 24) && row[2]?.h >= 44, JSON.stringify(row));
  t.equal(`${w}: no tile outside a menu`, await looseTiles(), []);
  t.equal(`${w}: no sideways scroll`, await overflow(), 0);

  section(`2. The episode menu, open, at ${w} x ${h}`);
  t.ok(`${w}: the ⋯ opens the menu`, await openWith(EP_MORE));
  await wait(300);
  t.equal(`${w}: it is the episode's menu`, await js(`${MENU}.getAttribute('aria-label')`), "This episode's actions");
  t.equal(`${w}: the ⋯ says it is open`, await js(`${EP_MORE}.getAttribute('aria-expanded')`), 'true');
  const ts = await tiles();
  const words = ts.map((c) => c.word);
  t.equal(`${w}: QUEUE is the first tile`, words[0], 'QUEUE');
  t.ok(`${w}: it holds FAV, PLAYED and SHARE too`, ['FAV', 'PLAYED', 'SHARE'].every((x) => words.some((y) => y.includes(x))), JSON.stringify(words));
  t.ok(`${w}: three tiles to a row`, ts.length >= 3 && ts[0].top === ts[2].top && (ts.length < 4 || ts[3].top > ts[0].top), JSON.stringify(ts));
  t.ok(`${w}: every tile at least 24 x 24`, ts.every((c) => c.w >= 24 && c.h >= 24), JSON.stringify(ts));
  t.ok(`${w}: "Boost all N tracks" is a row under the tiles`, await js(`[...${MENU}.querySelectorAll('[role="menuitem"]')].some((b) => /^⚡\\s*Boost all \\d+ tracks$/.test(b.innerText.trim()))`));
  const p = await panel();
  t.ok(`${w}: the panel is wholly on the screen`, onScreen(p), JSON.stringify(p));
  if (h < 700) t.ok(`${w} x ${h}: the panel caps its height and scrolls`, p?.scrolls || (p && p.bottom - p.top < h), JSON.stringify(p));
  t.equal(`${w}: no sideways scroll with it open`, await overflow(), 0);
  await key('Escape');
  t.ok(`${w}: Escape closes it`, await until(`!${MENU}`, 3000));
}

// ---------------------------------------------------------------------------
section('3. A tile press changes the tile and keeps the menu open (390 x 844)');
await viewport(390, 844);
await load(EPISODE_URL, `${BOOST} && ${EP_MORE}`);
await wait(1200);
t.ok('the ⋯ opens the menu', await openWith(EP_MORE));
{
  const QUEUE = `${MENU}?.querySelector('button[aria-label$=" to the queue"], button[aria-label$=" from the queue"]')`;
  const before = await js(`${QUEUE}?.getAttribute('aria-label')`);
  await tap(QUEUE);
  t.ok('QUEUE: its label turns to Remove', await until(`/^Remove /.test(${QUEUE}?.getAttribute('aria-label') ?? '')`, 3000), String(before));
  t.ok('...and the menu stays open', await menuOpen());

  const FAV = `${MENU}?.querySelector('button[aria-label^="Favorite "], button[aria-label^="Unfavorite "]')`;
  await tap(FAV);
  t.ok('FAV: the heart is pressed', await until(`/^Unfavorite /.test(${FAV}?.getAttribute('aria-label') ?? '')`, 3000), String(await js(`${FAV}?.getAttribute('aria-label')`)));
  t.ok('...and the menu stays open', await menuOpen());

  const PLAYED = `${MENU}?.querySelector('button[aria-label="Mark as played"], button[aria-label="Mark as not played"]')`;
  await tap(PLAYED);
  t.ok('PLAYED: it marks the episode played', await until(`${PLAYED}?.getAttribute('aria-label') === 'Mark as not played'`, 3000));
  t.ok('...and the menu stays open', await menuOpen());

  await js('window.__copied = undefined; 1');
  await tap(tileIn('/SHARE/'));
  t.ok('SHARE: it copies a link to this site', await until(`typeof window.__copied === 'string' && window.__copied.startsWith(location.origin)`, 3000), String(await js('window.__copied ?? null')));
  t.ok('...says COPIED', await until(`/COPIED/.test(${tileIn('/COPIED|SHARE/')}?.innerText ?? '')`, 3000));
  t.ok('...and the menu stays open', await menuOpen());
}

// ---------------------------------------------------------------------------
section('4. STREAM opens its dialog, closes the menu, and DONE returns focus to the ⋯');
{
  const STREAM = `[...(${MENU}?.querySelectorAll('button[aria-haspopup="dialog"]') ?? [])].find((b) => /STREAM/.test(b.innerText))`;
  if (t.ok('the menu offers STREAM (a value show)', await js(`!!(${STREAM})`))) {
    await tap(STREAM);
    t.ok('a dialog opens', await until(`!!document.querySelector('[role="dialog"]')`, 5000));
    await wait(300);
    t.ok('...the menu closed', !(await menuOpen()));
    t.ok('...and focus is in the dialog', await js(`!!document.querySelector('[role="dialog"]')?.contains(document.activeElement)`));
    await tap(`[...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent.trim().toUpperCase() === 'DONE')`);
    t.ok('DONE closes it', await until(`!document.querySelector('[role="dialog"]')`, 3000));
    t.ok('...and focus is back on the ⋯', await until(`document.activeElement === ${EP_MORE}`, 2000), String(await js(`document.activeElement?.outerHTML?.slice(0, 120)`)));
  }
}

// ---------------------------------------------------------------------------
section('5. Keys, and a press outside');
{
  await js(`${EP_MORE}.focus()`);
  await js(`${EP_MORE}.click()`);
  await until(`!!${MENU}`, 3000);
  t.ok('the first tile has focus on open', await until(`document.activeElement === ${MENU}?.querySelector('button')`, 2000));
  const first = await js('document.activeElement?.getAttribute("aria-label")');
  await key('ArrowDown');
  t.ok('ArrowDown moves to the next tile', await js(`!!${MENU}?.contains(document.activeElement) && document.activeElement.getAttribute('aria-label') !== ${JSON.stringify(first)}`));
  await key('Escape');
  t.ok('Escape closes it', await until(`!${MENU}`, 3000));
  t.ok('...and focus is back on the ⋯', await js(`document.activeElement === ${EP_MORE}`));
  t.ok('the ⋯ opens it again', await openWith(EP_MORE));
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 20, y: 300, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 20, y: 300, button: 'left', clickCount: 1 });
  t.ok('a press outside closes it', await until(`!${MENU}`, 3000));
}

// ---------------------------------------------------------------------------
section('6. The show page: BOOST and ⋯ (390 x 844)');
{
  t.ok('the show page loads with its ⋯', await load(SHOW_URL, SHOW_MORE));
  await wait(1500);
  const head = await js(`(() => { const m = ${SHOW_MORE}, b = document.querySelector('button[title="Boost the show"]'); if (!m || !b) return null;
    const x = b.getBoundingClientRect(), y = m.getBoundingClientRect();
    return { boost: [Math.round(x.top), Math.round(x.width), Math.round(x.height)], more: [Math.round(y.top), Math.round(y.width), Math.round(y.height)], leftOf: x.right <= y.left }; })()`);
  t.ok('the header is BOOST then ⋯, on one line, each at least 24 x 24', head && head.leftOf && head.boost[0] === head.more[0]
    && head.boost[1] >= 24 && head.boost[2] >= 24 && head.more[1] >= 24 && head.more[2] >= 24, JSON.stringify(head));
  t.equal('no tile outside a menu', await looseTiles(), []);
  t.equal('no sideways scroll', await overflow(), 0);
  t.ok('the ⋯ opens the show menu', await openWith(SHOW_MORE));
  await wait(300);
  t.equal("it is the show's menu", await js(`${MENU}.getAttribute('aria-label')`), "This show's actions");
  const words = (await tiles()).map((c) => c.word);
  t.ok('it holds FAV and SHARE', ['FAV', 'SHARE'].every((x) => words.some((y) => y.includes(x))), JSON.stringify(words));
  t.ok('...every tile at least 24 x 24', (await tiles()).every((c) => c.w >= 24 && c.h >= 24));
  t.ok('...wholly on the screen', onScreen(await panel()), JSON.stringify(await panel()));
  const HEART = `${MENU}?.querySelector('button[aria-label^="Favorite "], button[aria-label^="Unfavorite "]')`;
  const was = await js(`${HEART}?.getAttribute('aria-label')`);
  await tap(HEART);
  t.ok('the ♡ toggles', await until(`(${HEART}?.getAttribute('aria-label') ?? '') !== ${JSON.stringify(was)}`, 3000), String(was));
  t.ok('...and the menu stays open', await menuOpen());
  await key('Escape');
  t.ok('Escape closes it', await until(`!${MENU}`, 3000));
}

// ---------------------------------------------------------------------------
section('7. Nothing threw');
t.equal('no uncaught exception', exceptions, []);

console.log(`\n${t.count - t.fails}/${t.count} passed`);
await exit(t.fails ? 1 : 0);
