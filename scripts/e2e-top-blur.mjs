// The top of the screen: the solid header bars and <TopBlurGuard>
// (components/top-blur-guard.tsx). Run against a dev server:
//   APP_URL=http://127.0.0.1:3000 npm run e2e:topblur
//
// 1. Outside iOS Home Screen mode the guard renders NOTHING (phone and desktop).
// 2. <AppHeader> is solid: `rgb(10, 10, 8)`, no backdrop filter. The two other
//    pinned bars (the /favorites section row, the album header) are checked in
//    the source, because they need a library or a feed to render.
// 3. With `navigator.standalone` forced to true (iOS Home Screen mode), in each
//    of four media states (prefers-reduced-transparency and
//    prefers-reduced-motion, `reduce` and `no-preference`; Chad's iPhone runs
//    both on `reduce`, a stock phone runs neither), the guard is in the top
//    layer and changes nothing:
//    - open (`:popover-open`), zero-size, `inert`, `aria-hidden`, no content;
//    - `pointer-events: none` on it and on its transparent `::backdrop`;
//    - the screen is pixel-identical with it open and closed;
//    - a real mouse press opens the SIGN IN menu, and a press on "Report a bug"
//      and then on the modal's Close button opens and closes a <ModalShell>;
//    - focus does not move to it, on load or on Tab;
//    - a later top-layer element (a modal <dialog>; headless Chrome refuses
//      fullscreen) is above it, and a fullscreenchange opens it again.
// 4. No sideways overflow at 390.
//
// Chrome has no iOS system blur, so this proves the guard is harmless, not
// that iOS drops the blur. That needs an iOS 27 phone with Reduce Transparency
// OFF. Every /api/ request is answered 404 here, so the run sends nothing to
// Podcast Index.
import { readFileSync } from 'node:fs';
import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';

const APP = process.env.APP_URL ?? 'http://127.0.0.1:3000';
await requireApp(APP, `Nothing is serving ${APP}. Start it with \`npm run dev\` in another terminal.`);
const PAGE = `${APP}/favorites`;
const t = checker();

// ---- 2b. The pinned bars that need data, in the source ----
for (const [file, needle] of [
  ['components/app-header.tsx', 'sticky top-0 z-20 bg-ink '],
  ['components/favorites-page.tsx', 'sticky top-[var(--app-header-h)] z-10 flex gap-1 py-1 bg-ink"'],
  ['components/lists/episode-list.tsx', 'sm:sticky sm:top-[calc(var(--app-header-h)+var(--back-row-h))] z-[5] bg-ink '],
]) {
  const src = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
  t.ok(`${file}: the pinned bar is solid bg-ink`, src.includes(needle));
  t.ok(`${file}: no backdrop-blur left in a className`, !/className="[^"]*backdrop-blur/.test(src));
}

const GUARD = `document.querySelector('[data-top-blur-guard]')`;
const HEADER = `document.querySelector('header')`;
const SIGN_IN = `[...document.querySelectorAll('button[aria-haspopup="menu"]')].find((b) => b.textContent.trim().startsWith('Sign in'))`;
const REPORT = `[...document.querySelectorAll('[role="menu"] button[role="menuitem"]')].find((b) => b.textContent.includes('Report a bug'))`;
const DIALOG = `document.querySelector('[role="dialog"][aria-modal="true"]')`;
const CLOSE = `${DIALOG}?.querySelector('button[aria-label="Close"]')`;

async function open({ name, standalone, width, height, mobile, media = [] }) {
  const b = await launchChrome({ name: `topblur-${name}`, args: ['--disable-gpu'] });
  const { send, js, jsOrThrow, until } = b.page;
  const errors = [];
  b.page.on((m) => {
    if (m.method === 'Runtime.exceptionThrown') {
      errors.push(m.params.exceptionDetails?.exception?.description ?? m.params.exceptionDetails?.text ?? 'error');
    } else if (m.method === 'Fetch.requestPaused') {
      send('Fetch.fulfillRequest', {
        requestId: m.params.requestId, responseCode: 404,
        responseHeaders: [{ name: 'content-type', value: 'application/json' }],
        body: Buffer.from('{}').toString('base64'),
      }).catch(() => {});
    }
  });
  // Page.enable first: without it the init script below never runs.
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Fetch.enable', { patterns: [{ urlPattern: `${APP}/api/*` }] });
  if (standalone) {
    await send('Page.addScriptToEvaluateOnNewDocument', {
      source: `Object.defineProperty(Navigator.prototype, 'standalone', { get: () => true, configurable: true });`,
    });
  }
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: mobile ? 3 : 1, mobile });
  if (mobile) {
    await send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 47, topMax: 47, bottom: 34, bottomMax: 34, left: 0, leftMax: 0, right: 0, rightMax: 0 } });
  }
  if (media.length) await send('Emulation.setEmulatedMedia', { features: media });
  await send('Page.navigate', { url: PAGE });
  await until(`!!${HEADER} && document.readyState === 'complete'`, 20000);
  await wait(standalone ? 1500 : 2500);
  return { b, send, js, jsOrThrow, until, errors };
}

/** A real mouse press at the middle of the element `expr` evaluates to. */
async function pressAt({ js, send }, expr) {
  const at = await js(`(() => {
    const el = ${expr}; if (!el) return null;
    const r = el.getBoundingClientRect(); if (!r.width || !r.height) return null;
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
  })()`);
  if (!at) return false;
  for (const type of ['mousePressed', 'mouseReleased']) {
    await send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'left', clickCount: 1 });
  }
  await wait(250);
  return true;
}

async function shot(send) {
  return (await send('Page.captureScreenshot', { format: 'png' })).result.data;
}

/** Two screenshots in a row that agree, so a test compares a still screen. */
async function stillShot(send) {
  let prev = await shot(send);
  for (let i = 0; i < 10; i++) {
    await wait(400);
    const next = await shot(send);
    if (next === prev) return next;
    prev = next;
  }
  return null;
}

// ---- 1, 2, 4. Outside Home Screen mode ----
for (const [w, h, mobile] of [[390, 844, true], [1280, 800, false]]) {
  const s = await open({ name: `plain-${w}`, standalone: false, width: w, height: h, mobile });
  t.equal(`${w}: no guard outside iOS Home Screen mode`, await s.js(`!!${GUARD}`), false);
  const head = await s.js(`(() => { const cs = getComputedStyle(${HEADER}); return { bg: cs.backgroundColor, bf: cs.backdropFilter }; })()`);
  t.equal(`${w}: the header is solid, with no backdrop filter`, head, { bg: 'rgb(10, 10, 8)', bf: 'none' });
  if (mobile) {
    const o = await s.js(`({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth })`);
    t.ok(`${w}: no sideways overflow`, o.sw <= o.cw, JSON.stringify(o));
  }
  t.equal(`${w}: no uncaught page errors`, s.errors, []);
  await s.b.close();
}

// ---- 3. Home Screen mode, in four media states ----
const STATES = [
  ['stock', 'no-preference', 'no-preference'],
  ['Chad', 'reduce', 'reduce'],
  ['transparency only', 'reduce', 'no-preference'],
  ['motion only', 'no-preference', 'reduce'],
];
for (const [label, transparency, motion] of STATES) {
  const media = [
    { name: 'prefers-reduced-transparency', value: transparency },
    { name: 'prefers-reduced-motion', value: motion },
  ];
  const s = await open({ name: `standalone-${transparency}-${motion}`, standalone: true, width: 390, height: 844, mobile: true, media });
  const p = `standalone, ${label}`;
  const mq = await s.js(`({ t: matchMedia('(prefers-reduced-transparency: reduce)').matches, m: matchMedia('(prefers-reduced-motion: reduce)').matches })`);
  t.equal(`${p}: Chrome applies the media state`, mq, { t: transparency === 'reduce', m: motion === 'reduce' });

  const g = await s.js(`(() => {
    const el = ${GUARD}; if (!el) return null;
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el), bd = getComputedStyle(el, '::backdrop');
    return {
      open: el.matches(':popover-open'), w: r.width, h: r.height,
      inert: el.inert, hidden: el.getAttribute('aria-hidden'), kids: el.childNodes.length,
      pe: cs.pointerEvents, bg: cs.backgroundColor, border: cs.borderTopWidth,
      bdPe: bd.pointerEvents, bdBg: bd.backgroundColor, bdDisplay: bd.display,
    };
  })()`);
  t.equal(`${p}: the guard is open, empty, zero-size, inert and hidden`, g && {
    open: g.open, w: g.w, h: g.h, inert: g.inert, hidden: g.hidden, kids: g.kids, pe: g.pe, bg: g.bg, border: g.border,
  }, { open: true, w: 0, h: 0, inert: true, hidden: 'true', kids: 0, pe: 'none', bg: 'rgba(0, 0, 0, 0)', border: '0px' });
  t.equal(`${p}: its ::backdrop is there, transparent, and takes no hit`, g && { bdPe: g.bdPe, bdBg: g.bdBg, bdDisplay: g.bdDisplay },
    { bdPe: 'none', bdBg: 'rgba(0, 0, 0, 0)', bdDisplay: 'block' });
  t.ok(`${p}: focus is not on it after load`, await s.js(`document.activeElement !== ${GUARD}`));

  if (!g) {
    t.fail(`${p}: the remaining checks need the guard`);
    await s.b.close();
    continue;
  }

  // Pixels: the same screen with the guard open and closed. jsOrThrow, so a
  // failed close fails the run instead of comparing two open screens.
  const withGuard = await stillShot(s.send);
  await s.jsOrThrow(`${GUARD}.hidePopover()`);
  const closed = await s.js(`!${GUARD}.matches(':popover-open')`);
  await wait(300);
  const without = await stillShot(s.send);
  t.ok(`${p}: the screen is pixel-identical with the guard open and closed`, closed && withGuard && withGuard === without,
    !closed ? 'the guard did not close' : withGuard ? 'the two screenshots differ' : 'the screen never stood still');
  await s.jsOrThrow(`${GUARD}.showPopover()`);
  t.ok(`${p}: open again`, await s.js(`${GUARD}.matches(':popover-open')`));

  // Taps reach the page and a modal.
  const hit = await s.js(`(() => { const b = ${SIGN_IN}; const r = b.getBoundingClientRect(); return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest('button') === b; })()`);
  t.ok(`${p}: the point under SIGN IN hits SIGN IN`, hit);
  await pressAt(s, SIGN_IN);
  t.equal(`${p}: a real press opens the SIGN IN menu`, await s.js(`${SIGN_IN}?.getAttribute('aria-expanded')`), 'true');
  await pressAt(s, REPORT);
  t.ok(`${p}: a real press on "Report a bug" opens a <ModalShell>`, await s.until(`!!${DIALOG}`, 5000));
  await pressAt(s, CLOSE);
  t.ok(`${p}: a real press on its Close button closes it`, await s.until(`!${DIALOG}`, 5000));

  // Focus: Tab moves to a control, never to the guard.
  await s.js(`document.activeElement?.blur()`);
  for (const type of ['keyDown', 'keyUp']) await s.send('Input.dispatchKeyEvent', { type, key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
  await wait(150);
  const f = await s.js(`(() => { const a = document.activeElement; return { onGuard: a === ${GUARD}, tag: a?.tagName ?? null }; })()`);
  t.ok(`${p}: Tab goes to a control, not to the guard`, !f.onGuard && f.tag && f.tag !== 'BODY', JSON.stringify(f));

  // Top-layer order. Headless Chrome refuses the Fullscreen API, also after a
  // real press ("TypeError: not granted", measured 2026-12-05), so a modal
  // <dialog> stands in: it enters the top layer later, as a fullscreen element
  // does, and must be above the guard and take the taps.
  if (label === 'stock') {
    await s.jsOrThrow(`(() => {
      const d = document.createElement('dialog');
      d.id = 'e2e-top-dialog';
      d.innerHTML = '<button id="e2e-top-dialog-btn" style="width:120px;height:48px">in dialog</button>';
      d.querySelector('button').onclick = () => { window.__dialogPress = true; };
      document.body.append(d);
      d.showModal();
    })()`);
    await wait(200);
    await pressAt(s, `document.getElementById('e2e-top-dialog-btn')`);
    t.ok(`${p}: a later top-layer element is above the guard and takes the press`, await s.js(`window.__dialogPress === true`));
    await s.jsOrThrow(`(() => { const d = document.getElementById('e2e-top-dialog'); d.close(); d.remove(); })()`);
    t.ok(`${p}: the guard is still open after the dialog`, await s.js(`${GUARD}.matches(':popover-open')`));
    // The re-show path: if a fullscreen change closed it, the event opens it again.
    await s.jsOrThrow(`${GUARD}.hidePopover()`);
    await s.js(`document.dispatchEvent(new Event('fullscreenchange'))`);
    t.ok(`${p}: a fullscreenchange opens a closed guard again`, await s.js(`${GUARD}.matches(':popover-open')`));
  }
  t.equal(`${p}: no uncaught page errors`, s.errors, []);
  await s.b.close();
}

console.log(`\n${t.count - t.fails} of ${t.count} passed`);
await exit(t.fails ? 1 : 0);
