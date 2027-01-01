// The "What's new" note (`<WhatsNew>`, lib/whats-new.ts; docs/ui.md "The What's
// new note") in a real browser, at 390 x 844 `mobile: true` and at 1280 x 800.
//
// Usage:
//   npm run dev            # in another terminal
//   npm run e2e:whatsnew   # APP_URL=http://127.0.0.1:3000 by default
//   SHOTS=<dir> npm run e2e:whatsnew   # also saves screenshots there
//
// What it drives:
//   1. A FIRST visit (empty storage): no note, on this load or the next; the
//      newest id is stored silently.
//   2. A RETURNING visitor (a `bmb:*` setting, no id): the note opens after the
//      page paints, inside the screen, Got it at least 44 px tall. A reload
//      while it is open shows it again (nothing stored yet). Got it closes it
//      and stores the id; a reload shows nothing.
//   3. Escape and the Back button close it and store the id too.
//   4. It never opens over another dialog, and opens once that one closes.
//   5. Never on /privacy, /admin or /amber-callback.
//   6. An id this build does not know: no note, and the id stays.
//   7. The light theme, 200% text (the card scrolls, Got it is reachable),
//      safe-area insets, and 1280 x 800.
//   8. An old `/?podcast=` link: the landing moves to the tab route and the
//      note still opens; closing it leaves the page where it is.
//   9. A device that closed the entry before the newest: it gets the newest, once, with its own words.
//
// Signed out the whole way; nothing is published. Chrome resolves no host but
// this machine, so no relay or feed host is reached from the page (the dev
// server's own API routes still read Podcast Index for section 8).
//
// NOT DRIVEN: a real phone's safe area.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { WHATS_NEW } from '../lib/whats-new.ts';

const APP = process.env.APP_URL ?? 'http://127.0.0.1:3000';
const SHOTS = process.env.SHOTS ?? '';
await requireApp(APP, `Nothing is serving ${APP}. Start it with \`npm run dev\` in another terminal.`);
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

const NOTE = '[data-whats-new]';
const KEY = 'bmb:whats_new';
// A setting a returning visitor has and a first visit never writes.
const PAST = ['bmb:volume', '0.5'];
const SHOW = '7c6f7875-2b73-491e-b32c-e2c8d6e91d53';

const { page } = await launchChrome({
  name: 'whatsnew',
  whatsNew: true,
  args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'],
});
const { send, js, until } = page;
const t = checker();
const pageErrors = [];
page.on((m) => {
  if (m.method === 'Runtime.exceptionThrown') pageErrors.push(m.params.exceptionDetails?.exception?.description ?? 'exception');
});
await send('Runtime.enable');
await send('Page.enable');

const phone = () => send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
const desktop = () => send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
const go = async (path) => {
  await send('Page.navigate', { url: `${APP}${path}` });
  await until(`document.readyState === 'complete'`, 30000);
};
/** Fresh storage on the app's origin, then `entries` written, then a load. */
const fresh = async (path, entries = []) => {
  await go('/privacy'); // the note never opens here, so it cannot store anything
  await js(`localStorage.clear(); sessionStorage.clear(); ${entries.map(([k, v]) => `localStorage.setItem(${JSON.stringify(k)}, ${JSON.stringify(v)});`).join(' ')} true`);
  await go(path);
};
const noteShown = () => js(`!!document.querySelector('${NOTE}')`);
const stored = () => js(`localStorage.getItem('${KEY}')`);
const shot = async (name) => {
  if (!SHOTS) return;
  const r = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(r.result.data, 'base64'));
};
const box = (sel) => js(`(() => { const r = document.querySelector(${JSON.stringify(sel)})?.getBoundingClientRect(); return r ? { x: r.x, y: r.y, w: r.width, h: r.height, b: r.bottom, r: r.right, vw: innerWidth, vh: innerHeight } : null; })()`);
const gotIt = `[...document.querySelectorAll('${NOTE} button')].find((b) => b.textContent.trim() === 'Got it')`;

await phone();

console.log('1. a first visit');
await fresh('/');
await wait(4500);
t.ok('no note on a first visit', !(await noteShown()));
const newest = await stored();
t.ok('the newest id is stored silently', typeof newest === 'string' && newest.length > 0, `stored ${newest}`);
await go('/');
await wait(4000);
t.ok('no note on the second load either', !(await noteShown()));

console.log('2. a returning visitor');
await fresh('/', [PAST]);
t.ok('opens after the page paints (within 6 s)', await until(`!!document.querySelector('${NOTE}')`, 6000));
t.equal('nothing stored while it is open', await stored(), null);
const card = await box('[role="dialog"]');
t.ok('the card is inside the screen', card && card.x >= 0 && card.y >= 0 && card.r <= card.vw && card.b <= card.vh, JSON.stringify(card));
const btn = await js(`(() => { const r = (${gotIt})?.getBoundingClientRect(); return r ? { w: r.width, h: r.height } : null; })()`);
t.ok('Got it is at least 44 px tall', btn && btn.h >= 44, JSON.stringify(btn));
t.ok('the dialog is named', (await js(`document.getElementById(document.querySelector('[role="dialog"]').getAttribute('aria-labelledby'))?.textContent`))?.length > 0);
t.ok('focus is inside the card', await js(`document.querySelector('[role="dialog"]').contains(document.activeElement)`));
t.equal('no horizontal overflow', await js('document.documentElement.scrollWidth <= document.documentElement.clientWidth'), true);
await shot('phone-dark');
await go('/');
t.ok('a reload while open shows it again', await until(`!!document.querySelector('${NOTE}')`, 6000));
t.ok('Got it pressed', await page.tap(gotIt));
await wait(300);
t.ok('Got it closes it', !(await noteShown()));
t.equal('the id is stored on close', await stored(), newest);
await go('/');
await wait(4000);
t.ok('a reload after closing shows nothing', !(await noteShown()));

console.log('3. Escape and Back');
await fresh('/', [PAST]);
await until(`!!document.querySelector('${NOTE}')`, 6000);
await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
await wait(300);
t.ok('Escape closes it', !(await noteShown()));
t.equal('Escape stores the id', await stored(), newest);
await fresh('/', [PAST]);
await until(`!!document.querySelector('${NOTE}')`, 6000);
const pathBefore = await js('location.pathname + location.search');
await js('history.back(), true');
await wait(800);
t.ok('Back closes it', !(await noteShown()));
t.equal('Back stores the id', await stored(), newest);
t.equal('Back leaves the page where it was', await js('location.pathname + location.search'), pathBefore);

console.log('4. never over another dialog');
await go('/privacy');
await js(`localStorage.clear(); localStorage.setItem('${PAST[0]}', '${PAST[1]}'); true`);
const blocker = await send('Page.addScriptToEvaluateOnNewDocument', {
  source: `document.addEventListener('DOMContentLoaded', () => { const d = document.createElement('div'); d.id = 'e2e-blocker'; d.setAttribute('role', 'dialog'); d.setAttribute('aria-modal', 'true'); document.body.appendChild(d); });`,
});
await go('/');
await wait(4000);
t.ok('not opened while another dialog is open', !(await noteShown()));
await js(`document.getElementById('e2e-blocker')?.remove(), true`);
t.ok('opens once that dialog closes', await until(`!!document.querySelector('${NOTE}')`, 4000));
await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: blocker.result.identifier });

console.log('5. the routes it skips');
for (const path of ['/privacy', '/admin', '/amber-callback']) {
  await fresh(path, [PAST]);
  await wait(3500);
  t.ok(`no note on ${path}`, !(await noteShown()));
}

console.log('6. an id this build does not know');
await fresh('/', [PAST, [KEY, '2099-01-01-from-a-newer-build']]);
await wait(4000);
t.ok('no note', !(await noteShown()));
t.equal('the unknown id stays', await stored(), '2099-01-01-from-a-newer-build');

console.log('7. light theme, 200% text, safe area, desktop');
await fresh('/', [PAST, ['bmb:theme', 'light']]);
await until(`!!document.querySelector('${NOTE}')`, 6000);
const colors = await js(`(() => { const c = getComputedStyle(document.querySelector('[role="dialog"]')); const h = getComputedStyle(document.querySelector('${NOTE} h2')); return { bg: c.backgroundColor, fg: h.color }; })()`);
t.ok('the light theme paints the card light', /^rgb\((2[0-9]{2}|1[89][0-9])/.test(colors?.bg ?? ''), JSON.stringify(colors));
await shot('phone-light');
await fresh('/', [PAST]);
await until(`!!document.querySelector('${NOTE}')`, 6000);
await js(`document.documentElement.style.fontSize = '200%'; true`);
await wait(300);
const big = await js(`(() => { const d = document.querySelector('[role="dialog"]'); const r = d.getBoundingClientRect(); return { fits: r.bottom <= innerHeight && r.top >= 0, scrolls: d.scrollHeight > d.clientHeight }; })()`);
t.ok('at 200% text the card stays inside the screen', big?.fits, JSON.stringify(big));
await js(`(${gotIt}).scrollIntoView({ block: 'nearest' }); true`);
const reach = await js(`(() => { const b = ${gotIt}; const r = b.getBoundingClientRect(); return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === b; })()`);
t.ok('at 200% text Got it can be reached and pressed', reach);
await shot('phone-200pct');
await js(`document.documentElement.style.fontSize = ''; true`);
const inset = await send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 59, bottom: 34, left: 0, right: 0 } });
if (inset.error) {
  t.pass(`safe-area override not offered by this Chrome (${inset.error.message}); skipped`);
} else {
  await fresh('/', [PAST]);
  await until(`!!document.querySelector('${NOTE}')`, 6000);
  const c = await box('[role="dialog"]');
  t.ok('with a 59/34 inset the card clears the notch and the home bar', c && c.y >= 59 && c.b <= c.vh - 34, JSON.stringify(c));
  await send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 0, bottom: 0, left: 0, right: 0 } });
}
await desktop();
await fresh('/', [PAST]);
await until(`!!document.querySelector('${NOTE}')`, 6000);
const d = await box('[role="dialog"]');
t.ok('at 1280 the card is centred and narrow', d && d.w <= 400 && Math.abs((d.x + d.w / 2) - d.vw / 2) < 2, JSON.stringify(d));
await shot('desktop-dark');
await phone();

console.log('8. an old /?podcast= link');
await fresh(`/?podcast=${SHOW}`, [PAST]);
t.ok('the note opens on a landing link', await until(`!!document.querySelector('${NOTE}')`, 8000));
await wait(1500);
const landed = await js('location.pathname');
t.ok('the landing still moved to the tab route', landed === '/podcasts/view', `at ${landed}`);
await page.tap(gotIt);
await wait(800);
t.ok('closed', !(await noteShown()));
t.equal('closing leaves the show page in place', await js('location.pathname'), landed);

console.log('9. a device that closed the entry before this one');
const [latest, before] = WHATS_NEW;
await phone();
await fresh('/', [PAST, [KEY, before.id]]);
t.ok('the new entry opens', await until(`!!document.querySelector('${NOTE}')`, 6000));
await wait(400);
const words = await js(`document.querySelector('${NOTE}').textContent`);
t.ok('with its title and every line', [latest.title, ...latest.lines].every((x) => words.includes(x)), words);
t.ok('…and none of the older one', !before.lines.some((x) => words.includes(x)));
await shot('whats-new-after-last');
await page.tap(gotIt);
await wait(500);
t.ok('Got it stores the new id', (await stored()) === latest.id, await stored());
for (const path of ['/', '/music']) {
  await go(path);
  await wait(3500);
  t.ok(`not again on ${path}`, !(await noteShown()));
}

t.equal('no uncaught page errors', pageErrors, []);
console.log(`\n${t.count - t.fails}/${t.count} checks passed`);
await exit(t.fails ? 1 : 0);
