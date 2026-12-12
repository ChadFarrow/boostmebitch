// Every menu `useAnchoredMenu` places stays on the screen: at phone widths,
// with larger text, after a reopen, while the page scrolls, and when it opens
// upward.
//
// ASKED FOR (2026-12-05, Chad's iPhone, the episode page): his picture showed
// the ⋯ MORE menu cut off at the left edge. The hook clamped the panel with a
// width the CALLER stated (240px by default), and the panel is `w-64`
// (256px), so it opened 8px past the edge. Every panel width is in rem, so
// larger text widened each panel past any stated number too. The hook now
// measures the mounted panel and places it again before paint.
//
// WHAT IT PINS:
//   1. The episode page's MORE panel is inside the screen, 8px from each
//      edge, at 320, 390 and 414 wide and at a root font size of 100%, 125%
//      and 150%. Each case is a REOPEN after the last one: the hook keeps `at`
//      between opens, so a stale position must not survive one.
//   2. A resize with the panel open places it again inside the screen.
//   3. A scroll with the panel open: it follows the trigger and stays inside.
//   4. A trigger low on a short screen opens the panel UPWARD (the `bottom`
//      branch), inside the screen and below its top.
//   5. The episode row's ⋯ on the show page: the same edges, at every width
//      and text size.
//   6. No case scrolls the page sideways, and nothing throws.
// The player's ⋯ is the third caller; `npm run e2e:speed` pins its placement.
//
// LARGER TEXT here is a larger root font size, which is what grows a rem
// width. iOS Safari's page zoom narrows the viewport instead, and the 320px
// case covers that. A panel that runs off the BOTTOM with larger text is
// printed as a note, not failed: the panels have no height cap, and that is
// a separate change.
//
//   npm run dev                                  # in another terminal
//   APP_URL=http://127.0.0.1:3000 npm run e2e:menuedge     # add --headed to watch
//
// It needs the network: the show comes from Podcast Index through the app's
// routes. Nothing is signed in, paid or published.
import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';

const APP = process.env.APP_URL ?? 'http://127.0.0.1:3000';
const SHOW = 'fafd2bfc-98ac-5010-9fcb-7403abfd420a'; // Two For Tunestr — track splits, so MORE has "Boost all"
const ITEM = 'f7cb78c5-c90b-4ace-a6a3-4b6ef01f9d9b'; // Open Range
const EPISODE_URL = `${APP}/?podcast=${SHOW}&episode=${encodeURIComponent(ITEM)}`;
const SHOW_URL = `${APP}/?podcast=${SHOW}`;
const EDGE = 8; // the hook's margin from each side of the screen

await requireApp(`${APP}/privacy`,
  `Nothing is serving ${APP}. Start it with \`npm run dev\` (or \`npm run build && npm start\`) in another terminal.`);

const t = checker();
const section = (s) => console.log(`\n${s}`);
const note = (s) => console.log(`  note ${s}`);
const { page } = await launchChrome({ name: 'menuedge', args: ['--disable-gpu'] });
const { send, js, until } = page;
const exceptions = [];
page.on((m) => {
  if (m.method === 'Runtime.exceptionThrown') {
    exceptions.push((m.params.exceptionDetails?.exception?.description ?? 'exception').slice(0, 300));
  }
});
await send('Page.enable');
await send('Runtime.enable');

// ---- helpers ----------------------------------------------------------------
const MORE = `document.querySelector('button[aria-label="More actions"]')`;
const ROW_MORE = `document.querySelector('button[aria-label^="More actions for "]')`;
const MENU = `document.querySelector('[role="menu"]')`;
const WIDTHS = [320, 390, 414];
const FONTS = ['100%', '125%', '150%'];

async function viewport(width, height, font) {
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 3, mobile: true });
  if (font) await js(`document.documentElement.style.fontSize = ${JSON.stringify(font)}`);
  await wait(250);
}
async function load(url, ready) {
  await send('Page.navigate', { url });
  await until('document.readyState === "complete"');
  return until(`!!${ready}`, 60000);
}
async function key(name) {
  const keys = { Escape: { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 } };
  await send('Input.dispatchKeyEvent', { type: 'keyDown', ...keys[name] });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', ...keys[name] });
}
async function openMenu(trigger) {
  await js(`${trigger}?.scrollIntoView({ block: 'center' })`);
  await wait(150);
  await js(`${trigger}?.click()`);
  return until(`!!${MENU} && ${MENU}.getBoundingClientRect().width > 0`, 5000);
}
async function closeMenu() {
  await key('Escape');
  return until(`!${MENU}`, 5000);
}
/** The open panel's box, the trigger's, the screen, and any sideways overflow. */
async function measure(trigger) {
  return JSON.parse(await js(`(() => {
    const r = (el) => { const b = el.getBoundingClientRect(); return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, width: b.width }; };
    const m = ${MENU};
    const de = document.documentElement;
    const clipped = [...m.querySelectorAll('button, a')].filter((el) => el.scrollWidth > el.clientWidth + 1).length;
    return JSON.stringify({ menu: r(m), trigger: r(${trigger}), vw: de.clientWidth, vh: innerHeight, over: de.scrollWidth - de.clientWidth, clipped });
  })()`));
}
const box = (b) => `[${[b.left, b.top, b.right, b.bottom].map(Math.round).join(', ')}]`;
function inside(label, m) {
  t.ok(`${label}: inside the screen, ${EDGE}px from each edge`,
    m.menu.left >= EDGE - 0.5 && m.menu.right <= m.vw - EDGE + 0.5,
    `menu ${box(m.menu)} on a ${m.vw}px screen`);
  t.ok(`${label}: the page does not scroll sideways`, m.over <= 0, `overflow ${m.over}px`);
  if (m.menu.bottom > m.vh + 0.5) note(`${label}: the panel runs ${Math.round(m.menu.bottom - m.vh)}px off the bottom`);
  if (m.clipped) note(`${label}: ${m.clipped} item label(s) clipped`);
}

// ---------------------------------------------------------------------------
section('1. Episode page MORE: every width and text size, each a reopen');
await viewport(390, 844, '100%');
t.ok('the episode page loads with its MORE tile', await load(EPISODE_URL, MORE));
for (const width of WIDTHS) {
  for (const font of FONTS) {
    const label = `${width}px, text ${font}`;
    await viewport(width, 844, font);
    t.ok(`${label}: MORE opens its menu`, await openMenu(MORE));
    inside(label, await measure(MORE));
    t.ok(`${label}: Escape closes it`, await closeMenu());
  }
}

// ---------------------------------------------------------------------------
section('2. A resize with the panel open');
await viewport(414, 844, '100%');
t.ok('MORE opens at 414px', await openMenu(MORE));
await viewport(320, 844, '150%');
inside('resized to 320px and 150% while open', await measure(MORE));
t.ok('Escape closes it', await closeMenu());

// ---------------------------------------------------------------------------
section('3. A scroll with the panel open');
await viewport(390, 844, '100%');
t.ok('MORE opens', await openMenu(MORE));
const before = await measure(MORE);
await js('window.scrollBy(0, 40)');
await wait(300);
const after = await measure(MORE);
t.ok('the page scrolled', Math.abs(after.trigger.top - before.trigger.top) > 1,
  `trigger top ${Math.round(before.trigger.top)} then ${Math.round(after.trigger.top)}`);
t.ok('the panel follows the trigger (8px under it)', Math.abs(after.menu.top - (after.trigger.bottom + 8)) < 1,
  `menu top ${Math.round(after.menu.top)}, trigger bottom ${Math.round(after.trigger.bottom)}`);
inside('after the scroll', after);
t.ok('Escape closes it', await closeMenu());

// ---------------------------------------------------------------------------
section('4. A trigger low on a short screen opens the panel upward');
for (const font of ['100%', '150%']) {
  await viewport(390, 844, font);
  await js(`window.scrollTo(0, 0)`);
  // A screen that ends just under the trigger leaves less than `roomBelow`.
  const bottom = Math.ceil(await js(`${MORE}.getBoundingClientRect().bottom`));
  await viewport(390, bottom + 40, font);
  await js(`window.scrollTo(0, 0)`);
  await js(`${MORE}?.click()`);
  t.ok(`text ${font}: MORE opens on a ${bottom + 40}px tall screen`, await until(`!!${MENU} && ${MENU}.getBoundingClientRect().width > 0`, 5000));
  const m = await measure(MORE);
  t.ok(`text ${font}: it opens upward, 8px over the trigger`, Math.abs(m.menu.bottom - (m.trigger.top - 8)) < 1,
    `menu ${box(m.menu)}, trigger top ${Math.round(m.trigger.top)}`);
  t.ok(`text ${font}: its top is on the screen`, m.menu.top >= -0.5, `menu top ${Math.round(m.menu.top)}`);
  inside(`text ${font}, upward`, m);
  t.ok(`text ${font}: Escape closes it`, await closeMenu());
}

// ---------------------------------------------------------------------------
section('5. The episode row ⋯ on the show page');
await viewport(390, 844, '100%');
t.ok('the show page loads with its episode rows', await load(SHOW_URL, ROW_MORE));
for (const width of WIDTHS) {
  for (const font of FONTS) {
    const label = `row ⋯, ${width}px, text ${font}`;
    await viewport(width, 844, font);
    t.ok(`${label}: it opens its menu`, await openMenu(ROW_MORE));
    inside(label, await measure(ROW_MORE));
    t.ok(`${label}: Escape closes it`, await closeMenu());
  }
}
await js(`document.documentElement.style.fontSize = ''`);
await send('Emulation.clearDeviceMetricsOverride');

// ---------------------------------------------------------------------------
section('6. Page health');
t.equal('no page exceptions', exceptions, []);

console.log(`\n${t.count - t.fails}/${t.count} passed`);
await exit(t.fails ? 1 : 0);
