// A boostagram typed and not sent comes back when the boost sheet opens again
// for the same item (components/boost-modal/draft.ts; Apple HIG check
// 2026-12-10, finding 3; Chad, 2026-12-11: "3 keep the text").
//
// WHAT IT PINS, at 390px, signed out, with no wallet (the wallet sheet that
// opens on top is closed with Escape each time):
//   1. CANCEL, x, Escape (a real key event) and a backdrop tap each close the
//      sheet, and the reopened sheet shows the text, with what was added.
//   2. Another item's sheet (an episode row's BOOST) opens empty.
//   3. A reload drops the draft, and no draft text is in localStorage: it is
//      memory only.
// NOT PINNED: a paid send clears the draft (it needs a real payment), and a
// mention coming back with its text (it needs a signer).
//
//   npm run dev                                   # in another terminal
//   APP_URL=http://127.0.0.1:3000 npm run e2e:boostdraft
//
// It needs the network: the show comes from Podcast Index through the app's
// routes. Nothing is signed in, paid or published.
import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
const APP = process.env.APP_URL ?? 'http://127.0.0.1:3000';
await requireApp(`${APP}/privacy`,
  `Nothing is serving ${APP}. Start it with \`npm run dev\` in another terminal, or set APP_URL.`);
const t = checker();
const { page } = await launchChrome({ name: 'boostdraft', args: ['--disable-gpu'] });
const { send, js, until, jsOrThrow } = page;
await send('Page.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
await send('Page.navigate', { url: `${APP}/podcasts/view?podcast=7c6f7875-2b73-491e-b32c-e2c8d6e91d53` });
await until('document.readyState === "complete"', 60000);
await until(`[...document.querySelectorAll('button')].some(b => b.textContent.trim() === 'BOOST')`, 60000);
await wait(1500);

const DIALOGS = `[...document.querySelectorAll('[role="dialog"][aria-modal="true"]')].filter(d => !d.matches('[data-fullscreen-player]'))`;
const BOOST_TA = `${DIALOGS}.map(d => d.querySelector('textarea')).find(Boolean)`;
async function key(k, code, vk) {
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk });
}
async function clickAt(expr) {
  const r = await jsOrThrow(`(() => { const r = (${expr}).getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
  for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: r[0], y: r[1], button: 'left', clickCount: 1 });
}
// Open a sheet; close the wallet sheet that opens on top with no wallet.
async function open(expr) {
  await clickAt(expr);
  await until(`!!(${BOOST_TA})`, 15000);
  await wait(800);
  const n = await js(`${DIALOGS}.length`);
  if (n > 1) { await key('Escape', 'Escape', 27); await wait(600); }
  return js(`${DIALOGS}.length`);
}
const SHOW_BOOST = `[...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'BOOST')`;
const ROW_BOOST = `document.querySelector('button.btn-bolt-soft[aria-label]')`;
const val = () => js(`(${BOOST_TA})?.value ?? null`);

t.equal('the boost sheet opens, the wallet sheet on top closes', await open(SHOW_BOOST), 1);
await jsOrThrow(`(() => { const a = ${BOOST_TA}; a.focus(); a.setSelectionRange(a.value.length, a.value.length); })()`);
await send('Input.insertText', { text: 'Great show, keep it up' });
await wait(300);
t.equal('the typed text is in the box', await val(), 'Great show, keep it up');

// CANCEL
await clickAt(`[...${DIALOGS}.at(-1).querySelectorAll('button')].find(b => /^(Cancel|Close)$/.test(b.textContent.trim()))`);
await wait(800);
t.equal('CANCEL closes the sheet', await js(`${DIALOGS}.length`), 0);
await open(SHOW_BOOST);
t.equal('after CANCEL, the reopened sheet shows the text', await val(), 'Great show, keep it up');

// Escape (a real key event)
await jsOrThrow(`(() => { const a = ${BOOST_TA}; a.focus(); a.setSelectionRange(a.value.length, a.value.length); })()`);
await send('Input.insertText', { text: '!' });
await wait(200);
await key('Escape', 'Escape', 27); await wait(800);
t.equal('Escape closes the sheet', await js(`${DIALOGS}.length`), 0);
await open(SHOW_BOOST);
t.equal('after Escape, the text is back with the new character', await val(), 'Great show, keep it up!');

// x
await clickAt(`${DIALOGS}.at(-1).querySelector('button[aria-label="Close"]')`);
await wait(800);
t.equal('x closes the sheet', await js(`${DIALOGS}.length`), 0);
await open(SHOW_BOOST);
t.equal('after x, the text is back', await val(), 'Great show, keep it up!');

// backdrop tap: top-left corner of the screen, outside the card
await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 4, y: 60, button: 'left', clickCount: 1 });
await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 4, y: 60, button: 'left', clickCount: 1 });
await wait(800);
const afterBackdrop = await js(`${DIALOGS}.length`);
t.equal('a backdrop tap closes the sheet', afterBackdrop, 0);
if (afterBackdrop) { await key('Escape', 'Escape', 27); await wait(600); }
await open(SHOW_BOOST);
t.equal('after a backdrop tap, the text is back', await val(), 'Great show, keep it up!');
await key('Escape', 'Escape', 27); await wait(800);

// another item: an episode row's BOOST opens empty
await open(ROW_BOOST);
t.equal("another item's sheet opens empty", await val(), '');
await key('Escape', 'Escape', 27); await wait(800);

// a reload drops it (memory only)
await send('Page.reload');
await until('document.readyState === "complete"', 60000);
await until(`!!(${SHOW_BOOST})`, 60000); await wait(1500);
await open(SHOW_BOOST);
t.equal('a reload drops the draft (memory only)', await val(), '');
t.equal('no draft text is in localStorage', await js(`Object.keys(localStorage).filter(k => (localStorage.getItem(k) || '').includes('Great show'))`), []);
console.log(`${t.count - t.fails}/${t.count} passed`); await exit(t.fails ? 1 : 0);
