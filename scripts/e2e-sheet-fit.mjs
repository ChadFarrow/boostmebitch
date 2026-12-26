// e2e:sheetfit — a box on a phone shows all it holds, or says that it scrolls.
//
// THE REPORT. Chad, iPhone, Brave, 2026-12-09: "Does this need to be cut off or
// can we show all the options?" The Sign in with Nostr box stopped 112px above
// the browser toolbar (`<ModalShell>`'s `pb-28`, kept for a mini-player the
// overlay covers anyway) and cut "Continue with Google" in half at its edge,
// with nothing to say the list scrolled. The sweep that followed found the
// signed-out Sign in menu putting "Report a bug" under the tab bar at 375x667,
// where no scroll reached it.
//
// WHAT THIS PINS, each at a phone size with CDP `mobile: true`:
//   1. 390x664 with a 47px top inset (Brave's bars showing): every sign-in row
//      and CANCEL is inside the card and the viewport, and no cue shows.
//   2. 375x548 (an SE with Safari's bars): too short for all, so the MORE cue
//      shows; it is gone at the end of the scroll, where CANCEL is fully in the
//      card; it is back at the top, and after Bunker URI → Back.
//   3. 375x667 signed out: the Sign in menu ends above the dock, and scrolled to
//      its end, "Report a bug" is fully above the dock.
//   4. 390x844: a card that fits is centred where `pb-28` put it (the 7rem is a
//      shrink-first spacer now, and must not move a card that fits).
//   5. The boost modal at 390x844: the cue shows and ends at the top of the
//      sticky CANCEL / SEND footer, never over SEND.
// On the commit before the fix, 1, 2 and 3 fail.
//
// Signed out, with no wallet: nothing signs, nothing pays, nothing publishes.
// Every host but this machine is unreachable (`--host-resolver-rules`), so the
// iPhone's Clave pairing opens no public relay. Section 5 needs Podcast Index
// through the app's own server (`.env.local`).
//
//   APP_URL=http://127.0.0.1:3000 npm run e2e:sheetfit     # --headed to watch

import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';

const APP = process.env.APP_URL ?? 'http://127.0.0.1:3000';
await requireApp(`${APP}/privacy`, `Nothing is serving ${APP}. Start it with \`npm run dev\` in another terminal.`);

const SHOW = 'fafd2bfc-98ac-5010-9fcb-7403abfd420a'; // Two For Tunestr
const ITEM = 'f7cb78c5-c90b-4ace-a6a3-4b6ef01f9d9b'; // Open Range
const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';

const { page } = await launchChrome({
  name: 'sheetfit',
  args: ['--disable-gpu', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'],
});
const { send, js, until } = page;
const t = checker();
const section = (s) => console.log(`\n${s}`);
await send('Page.enable');
await send('Runtime.enable');

const TRIGGER = `document.querySelector('header button[aria-haspopup="menu"]')`;
const MENU = `document.querySelector('[role="menu"]')`;
const CARD = `document.querySelector('[role="dialog"]')`;
const CUE = `(${CARD}?.querySelector(':scope > [data-scroll-cue]')?.dataset.scrollCue ?? 'none')`;
const DOCK = `document.querySelector('nav[aria-label="Main"]')`;
const button = (root, re) => `[...(${root})?.querySelectorAll('button, a') ?? []].find((b) => b.offsetParent !== null && ${re}.test((b.innerText || '').trim()))`;

async function phone(w, h, top = 0) {
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile: true });
  await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await send('Network.setUserAgentOverride', { userAgent: IPHONE_UA, platform: 'iPhone' });
  await send('Emulation.setSafeAreaInsetsOverride', { insets: { top, bottom: 0, left: 0, right: 0 } }).catch(() => {});
}
/** A real mouse press at the middle of the element `expr` evaluates to. */
async function press(expr) {
  const at = await js(`(() => { const el = ${expr}; if (!el) return null; el.scrollIntoView({ block: 'nearest' });
    const r = el.getBoundingClientRect(); if (!r.width || !r.height) return null;
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; })()`);
  if (!at) return false;
  await wait(120);
  for (const type of ['mousePressed', 'mouseReleased']) {
    await send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'left', clickCount: 1 });
  }
  return true;
}
async function load(path) {
  await send('Page.navigate', { url: `${APP}/privacy` });
  await until('document.readyState === "complete"', 30000);
  await js(`localStorage.clear(); sessionStorage.clear(); 1`);
  await send('Page.navigate', { url: `${APP}${path}` });
  await until('document.readyState === "complete"', 30000);
}
async function openMenu() {
  await load('/listen');
  if (!(await until(`!!${TRIGGER}`, 30000))) return false;
  await press(TRIGGER);
  return until(`!!${MENU}`, 5000);
}
async function openSignIn() {
  if (!(await openMenu())) return false;
  await press(button(MENU, '/Sign in with Nostr/i'));
  if (!(await until(`!!${CARD}`, 8000))) return false;
  await wait(600); // the cue is set one frame after the content settles
  return true;
}
// What takes the tap: a sign-in row's button holds the title only, and its `::after` covers the row
// (<MethodRow>). `signer` is a link inside the sentence below a title, not a row (WCAG 2.5.8 exempts it).
const controls = () => js(`(() => { const c = ${CARD}.getBoundingClientRect();
  return [...${CARD}.querySelectorAll('a, button')].filter((b) => b.offsetParent !== null).map((b) => {
    const wide = getComputedStyle(b, '::after').position === 'absolute' && getComputedStyle(b, '::after').content !== 'none';
    const r = (wide && b.offsetParent !== ${CARD} ? b.offsetParent : b).getBoundingClientRect();
    return { signer: b.tagName === 'A' && getComputedStyle(b).display === 'inline', t: (b.innerText || b.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim(), top: Math.round(r.top), bottom: Math.round(r.bottom), h: Math.round(r.height),
      inside: r.top >= c.top - 0.5 && r.bottom <= c.bottom + 0.5 && r.bottom <= innerHeight + 0.5 }; }); })()`);

// ---------------------------------------------------------------------------
section('1. 390x664 + 47px top inset: every sign-in option shows');
await phone(390, 664, 47);
t.ok('the sign-in box opens', await openSignIn());
{
  const rows = await controls();
  t.ok('Continue with Google is listed', rows.some((r) => /Continue with Google/.test(r.t)), JSON.stringify(rows.map((r) => r.t)));
  t.ok('every row and CANCEL is fully inside the card and the screen', rows.length > 3 && rows.every((r) => r.inside), JSON.stringify(rows));
  t.ok('every method row is at least 44px tall', rows.filter((r) => !r.signer && !/^(×|cancel)$/i.test(r.t)).length >= 4 && rows.filter((r) => !r.signer && !/^(×|cancel)$/i.test(r.t)).every((r) => r.h >= 44), JSON.stringify(rows));
  t.equal('no cue: nothing is below the edge', await js(CUE), 'hidden');
}

// ---------------------------------------------------------------------------
section('2. 375x548: too short for all, so the box says it scrolls');
await phone(375, 548);
t.ok('the sign-in box opens', await openSignIn());
t.equal('the cue shows', await js(CUE), 'shown');
await js(`${CARD}.scrollTop = ${CARD}.scrollHeight; 1`);
await wait(400);
t.equal('scrolled to the end, the cue is gone', await js(CUE), 'hidden');
t.ok('at the end, CANCEL is fully inside the card', (await controls()).find((r) => /^cancel$/i.test(r.t))?.inside === true);
await js(`${CARD}.scrollTop = 0; 1`);
await wait(400);
t.equal('back at the top, the cue shows again', await js(CUE), 'shown');
await press(button(CARD, '/^Bunker URI/'));
await wait(600);
{
  const b = await js(`({ cue: ${CUE}, more: ${CARD}.scrollHeight - ${CARD}.clientHeight - ${CARD}.scrollTop > 8 })`);
  t.equal('on the Bunker screen, the cue says what the card holds', b.cue, b.more ? 'shown' : 'hidden');
}
await press(button(CARD, '/back/i'));
await wait(600);
t.equal('back on the list, the cue shows again (a view swap, not a resize)', await js(CUE), 'shown');

// ---------------------------------------------------------------------------
section('3. 375x667 signed out: the Sign in menu stays above the dock');
await phone(375, 667);
t.ok('the Sign in menu opens', await openMenu());
await wait(400);
{
  const m = await js(`(() => { const m = ${MENU}.getBoundingClientRect(), d = ${DOCK}.getBoundingClientRect(); return { bottom: Math.round(m.bottom), dock: Math.round(d.top) }; })()`);
  t.ok('the menu ends above the dock', m.bottom <= m.dock + 0.5, JSON.stringify(m));
  await js(`${MENU}.scrollTop = ${MENU}.scrollHeight; 1`);
  await wait(400);
  const bug = await js(`(() => { const b = ${button(MENU, '/Report a bug/i')}; if (!b) return null; const r = b.getBoundingClientRect(), d = ${DOCK}.getBoundingClientRect();
    return { bottom: Math.round(r.bottom), dock: Math.round(d.top) }; })()`);
  t.ok('scrolled to its end, "Report a bug" is fully above the dock', bug && bug.bottom <= bug.dock + 0.5, JSON.stringify(bug));
}

// ---------------------------------------------------------------------------
section('4. 390x844: a card that fits sits where it did');
await phone(390, 844);
t.ok('the sign-in box opens', await openSignIn());
{
  // The overlay's content box was 16 → 844 − 112 (pb-28): centre 374.
  const c = await js(`(() => { const r = ${CARD}.getBoundingClientRect(); return { centre: (r.top + r.bottom) / 2, sh: ${CARD}.scrollHeight, ch: ${CARD}.clientHeight }; })()`);
  t.ok('the card fits', c.sh <= c.ch + 1, JSON.stringify(c));
  t.ok('its centre is where pb-28 put it (374 ± 1)', Math.abs(c.centre - 374) <= 1, JSON.stringify(c));
}

// ---------------------------------------------------------------------------
section('5. The boost modal: the cue stays clear of CANCEL / SEND');
await load(`/?podcast=${SHOW}&episode=${encodeURIComponent(ITEM)}`);
const BOOST = `document.querySelector('button[aria-label="Boost this episode"]')`;
if (t.ok('the episode offers BOOST', await until(`!!${BOOST}`, 60000))) {
  await press(BOOST);
  t.ok('the boost modal opens', await until(`!!${CARD}`, 8000));
  await wait(800);
  const f = await js(`(() => { const cue = ${CARD}.querySelector(':scope > [data-scroll-cue]');
    const foot = [...${CARD}.children].find((c) => c !== cue && getComputedStyle(c).position === 'sticky');
    if (!cue || !foot) return null;
    return { cue: cue.dataset.scrollCue, cueBottom: Math.round(cue.getBoundingClientRect().bottom), footTop: Math.round(foot.getBoundingClientRect().top) }; })()`);
  t.equal('the cue shows', f?.cue, 'shown');
  t.ok('the cue ends at the footer top, not over SEND', f && Math.abs(f.cueBottom - f.footTop) <= 1, JSON.stringify(f));
}

console.log(`\n${t.count - t.fails} of ${t.count} passed`);
await exit(t.fails ? 1 : 0);
