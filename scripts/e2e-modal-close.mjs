// e2e:modalclose — the × of a <ModalShell> card: no focus ring after a tap,
// and a whole ring, inside the button, for the keyboard.
//
// THE REPORT. Chad, iPhone, alpha, 2026-12-15, of the BOOST sheet: "Looks good
// but the x in the upper right needs fixed". A bolt "L" sat round the × and ran
// off the card's corner. The shell focused its × on every open (the card's
// first control); iOS Safari paints `:focus-visible` on a script focus after a
// tap; the global ring sits 2px OUTSIDE the button, and the card's
// `overflow-y-auto` cut its top and right sides off.
//
// Headless Chrome paints no ring on a script focus after a CLICK, so a picture
// of a clicked open shows nothing wrong. What this pins instead is where focus
// goes and where the ring would be drawn, at 390x844 (CDP `mobile: true`,
// touch) and 1280x800:
//   1. A pointer open (a real press with nothing focused, as an iPhone tap
//      leaves it): focus is on the card itself, not on the ×.
//   2. One Tab: focus on the ×, `:focus-visible`, and its whole ring (computed
//      outline width and offset) inside the card's padding box, which is
//      what the card clips to. The × keeps a 44x44 box.
//   3. Shift+Tab right after a pointer open stays inside the dialog.
//   4. Escape closes the dialog with focus on the card.
//   5. A keyboard open (Tab to BOOST, Enter): focus on the ×, `:focus-visible`,
//      and its whole ring inside the card. This is the open that draws, in
//      Chrome, the clipped "L" the iPhone showed.
//   6. THE IPHONE PATH (Chad, beta, 2026-12-15: "The x is off center", the
//      day after the fix for 1-5). A tap focuses no button in Safari, so the
//      control that already held focus stays the "opener"; the fullscreen
//      player puts focus on its root by script, and iOS matches
//      `:focus-visible` there. Emulated: focus held on a `:focus-visible`
//      control, then a real tap on BOOST with its `mousedown` default
//      prevented. Focus must go to the card. The shell used to read the
//      opener's `:focus-visible` and put focus, and the ring, on the ×.
//   7. Where the × sits: a 44x44 box whose right edge, and the glyph's, are
//      on the content's right edge, and whose centre is on the badge row's.
//      It sat in the card's corner, 20px right of the rows and 11px above the
//      badge.
// On the commit before the first fix (ui-batch 026f1c5f) 1, 2, 4 and 5 fail
// (14 of 24 pass): focus sat on the ×, so Tab left it, and Tab never got back
// to BOOST. On 538137b6 (#917) 6 and 7 fail.
//
// Every open here is a real CDP mouse press: the shell tells a keyboard open
// from a tap by the last input event, and a script `.click()` sends none.
//
// Signed out. A WebLN stand-in is present so BOOST opens its own sheet, not the
// wallet modal; nothing is ever sent (SEND is never pressed). Needs Podcast
// Index through the app's own server (`.env.local`).
//
//   APP_URL=http://127.0.0.1:3000 npm run e2e:modalclose     # --headed to watch

import { WEBLN_PRESENT, checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';

const APP = process.env.APP_URL ?? 'http://127.0.0.1:3000';
await requireApp(`${APP}/privacy`, `Nothing is serving ${APP}. Start it with \`npm run dev\` in another terminal.`);

const SHOW = 'fafd2bfc-98ac-5010-9fcb-7403abfd420a'; // Two For Tunestr
const ITEM = 'f7cb78c5-c90b-4ace-a6a3-4b6ef01f9d9b'; // Open Range
const EPISODE_URL = `${APP}/?podcast=${SHOW}&episode=${encodeURIComponent(ITEM)}`;

const t = checker();
const { page } = await launchChrome({ name: 'modalclose', args: ['--disable-gpu'] });
const { send, js, until } = page;
await send('Page.enable');
await send('Runtime.enable');
await send('Page.addScriptToEvaluateOnNewDocument', { source: WEBLN_PRESENT });

const BOOST = `document.querySelector('button[aria-label="Boost this episode"]')`;
const CARD = `document.querySelector('[role="dialog"][aria-modal="true"]')`;
const X = `${CARD}?.querySelector('button[aria-label="Close"]')`;

/** Where focus is, and the ×'s ring against the card's clip box. */
const state = () => js(`(() => {
  const card = ${CARD}, x = ${X};
  if (!card || !x) return null;
  const a = document.activeElement;
  const r = x.getBoundingClientRect(), c = card.getBoundingClientRect();
  // The ring is drawn round the glyph span, not the 44px box.
  const ringEl = x.querySelector('[data-modal-close-glyph]') ?? x;
  const cs = getComputedStyle(ringEl), ccs = getComputedStyle(card);
  const rr = ringEl.getBoundingClientRect();
  const ow = cs.outlineStyle === 'none' ? 0 : parseFloat(cs.outlineWidth) || 0;
  const off = parseFloat(cs.outlineOffset) || 0;
  const reach = off + ow; // how far the ring reaches outside the box
  const clip = {
    top: c.top + parseFloat(ccs.borderTopWidth), right: c.right - parseFloat(ccs.borderRightWidth),
    bottom: c.bottom - parseFloat(ccs.borderBottomWidth), left: c.left + parseFloat(ccs.borderLeftWidth),
  };
  return {
    active: a === card ? 'card' : a === x ? 'x' : card.contains(a) ? 'inside' : 'outside',
    xFocusVisible: x.matches(':focus-visible'),
    ring: ow > 0,
    ringInside: rr.top - reach >= clip.top - 0.5 && rr.right + reach <= clip.right + 0.5
      && rr.bottom + reach <= clip.bottom + 0.5 && rr.left - reach >= clip.left - 0.5,
    w: Math.round(r.width), h: Math.round(r.height),
  };
})()`);

async function key(name, modifiers = 0) {
  const k = {
    Tab: { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 },
    Enter: { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' },
    Escape: { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 },
  }[name];
  await send('Input.dispatchKeyEvent', { type: 'keyDown', modifiers, ...k });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', modifiers, ...k, text: undefined });
  await wait(80);
}

async function openEpisode() {
  await send('Page.navigate', { url: `${APP}/privacy` });
  await until('document.readyState === "complete"');
  await js('localStorage.clear()');
  await send('Page.navigate', { url: EPISODE_URL });
  await until('document.readyState === "complete"');
  return until(`!!${BOOST}`, 60000);
}
/** A real press at the centre of `expr`, as a tap or a mouse click. */
async function press(expr) {
  const p = await js(`(() => { const b = ${expr}; b.scrollIntoView({ block: 'center' }); const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
  for (const type of ['mousePressed', 'mouseReleased']) {
    await send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', clickCount: 1 });
  }
}
async function pointerOpen() {
  await js('document.activeElement?.blur?.()');
  await press(BOOST);
  const open = await until(`!!(${X})`, 15000);
  await wait(300);
  return open;
}
async function closeByEscape() {
  await key('Escape');
  return until(`!${CARD}`, 5000);
}

/** The ×'s box and glyph against the first content block's right edge and badge. */
const geometry = () => js(`(() => {
  const card = ${CARD}, x = ${X};
  if (!card || !x) return null;
  const glyph = x.querySelector('[data-modal-close-glyph]') ?? x;
  const blk = x.nextElementSibling, bs = getComputedStyle(blk), br = blk.getBoundingClientRect();
  const contentRight = br.right - parseFloat(bs.paddingRight) - parseFloat(bs.borderRightWidth);
  const badge = blk.querySelector('.stamp')?.getBoundingClientRect();
  const r = x.getBoundingClientRect(), g = glyph.getBoundingClientRect();
  const n = (v) => Math.round(v * 10) / 10;
  return {
    w: n(r.width), h: n(r.height),
    // The glyph's own box, inside the span's padding (the padding is where its ring goes).
    boxRight: n(r.right - contentRight), glyphRight: n(g.right - parseFloat(getComputedStyle(glyph).paddingRight) - contentRight),
    centre: badge ? n(r.top + r.height / 2 - (badge.top + badge.height / 2)) : null,
  };
})()`);

for (const [name, metrics] of [
  ['390x844 phone', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true }],
  ['1280x800 desktop', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false }],
]) {
  console.log(`\n${name}`);
  await send('Emulation.setDeviceMetricsOverride', metrics);
  await send('Emulation.setTouchEmulationEnabled', { enabled: metrics.mobile });
  if (!t.ok('the episode offers BOOST', await openEpisode())) continue;

  // 1. Pointer open.
  t.ok('BOOST opens its sheet', await pointerOpen());
  let s = await state();
  t.equal('1. after a pointer open, focus is on the card, not the ×', s?.active, 'card');

  // 2. One Tab.
  await key('Tab');
  s = await state();
  t.equal('2. one Tab puts focus on the ×, with its ring', [s?.active, s?.xFocusVisible, s?.ring], ['x', true, true]);
  t.ok('2. …and the whole ring is inside the card (not cut to an "L")', s?.ringInside, JSON.stringify(s));
  t.ok('2. …and the × is at least 44x44', s && s.w >= 44 && s.h >= 44, JSON.stringify(s));

  // 3 and 4. Shift+Tab right after a pointer open, then Escape from the card.
  t.ok('closes with Escape', await closeByEscape());
  await pointerOpen();
  await key('Tab', 8);
  s = await state();
  t.ok('3. Shift+Tab right after a pointer open stays inside the dialog', s && s.active !== 'outside' && s.active !== 'card', JSON.stringify(s));
  await closeByEscape();
  await pointerOpen();
  t.ok('4. Escape closes it with focus on the card', (await state())?.active === 'card' && await closeByEscape());

  // 5. Keyboard open.
  await js('document.activeElement?.blur?.()');
  let n = 0;
  while (n < 150 && !(await js(`document.activeElement === ${BOOST}`))) { await key('Tab'); n++; }
  t.ok('Tab reaches BOOST', await js(`document.activeElement === ${BOOST}`));
  await key('Enter');
  await until(`!!(${X})`, 15000);
  await wait(300);
  s = await state();
  t.equal('5. a keyboard open puts focus on the ×, with its ring', [s?.active, s?.xFocusVisible, s?.ring], ['x', true, true]);
  t.ok('5. …and the whole ring is inside the card (not cut to an "L")', s?.ringInside, JSON.stringify(s));
  await closeByEscape();

  // 6. The iPhone path: a tap that leaves a `:focus-visible` control holding focus.
  await js('document.activeElement?.blur?.()');
  await key('Tab');
  const held = await js('document.activeElement?.matches(":focus-visible") && document.activeElement !== document.body');
  t.ok('6. a Tab leaves a control holding focus with :focus-visible', held);
  await js(`${BOOST}.addEventListener('mousedown', (e) => e.preventDefault(), { once: true })`);
  await press(BOOST);
  await until(`!!(${X})`, 15000);
  await wait(300);
  s = await state();
  t.equal('6. a tap that moves no focus (Safari) still puts focus on the card, not the ×', [s?.active, s?.xFocusVisible], ['card', false]);

  // 7. Where the × sits.
  const g = await geometry();
  t.ok('7. the × is a 44x44 box', g && g.w === 44 && g.h === 44, JSON.stringify(g));
  t.ok('7. …its right edge is on the content\'s right edge (within 1px)', g && Math.abs(g.boxRight) <= 1, JSON.stringify(g));
  t.ok('7. …and so is the glyph\'s', g && Math.abs(g.glyphRight) <= 1, JSON.stringify(g));
  t.ok('7. …and its centre is on the badge row\'s (within 1.5px)', g && g.centre !== null && Math.abs(g.centre) <= 1.5, JSON.stringify(g));
  await closeByEscape();
}

console.log(`\n${t.count - t.fails} of ${t.count} passed`);
await exit(t.fails ? 1 : 0);
