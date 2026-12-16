// Drives the streaming-rate control in a real browser and asserts that the
// field, the line under it and the dollar figure after it always say the same
// number — while typing, after the unit changes, after a close with no blur —
// and that NO dollar figure shows when the price is unknown.
//
// THE REPORT (Chad, beta, 2026-12-16): the per-show field showed 25 while the
// line under it still said "Streams 10 sats/min"; and "Could we show how much
// $ per hour this setting is?", in Castamatic's style ("25 sats/min = USD
// 0.6/h"). The field held its typed text to itself, so the line read the
// STORED number until blur. Unit checks cannot see that: the parse was right,
// the wiring was not.
//
// NOTHING IS PAID. Nothing plays, no wallet is connected except, for the global
// control, a WebLN stand-in whose every payment method rejects. It writes
// streaming settings in its own throwaway Chrome profile only.
//
//   npm run dev -- -p 5150            # in another terminal (or npm start)
//   APP_URL=http://127.0.0.1:5150 npm run e2e:streamusd   # --headed to watch
//   SHOTS=<dir> also writes phone and desktop screenshots of the control.
//
// It needs the network: Tinderbox (a `music` album with a value block, so
// STREAM renders) comes from Podcast Index, and the price from mempool.space,
// both through the app's routes.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { streamUsdLabel } from '../lib/stream-cost.ts';

const APP = process.env.APP_URL ?? 'http://127.0.0.1:3000';
const SHOTS = process.env.SHOTS ?? '';
const ALBUM_GUID = '537df90e-0cc4-535b-84d0-dcb3ca87f1f8';

await requireApp(`${APP}/privacy`, `Nothing is serving ${APP}.`);
const price = (await (await fetch(`${APP}/api/btc-usd`)).json()).usd;
console.log(`price: ${price}`);

const t = checker();
const section = (s) => console.log(`\n${s}`);
const { page } = await launchChrome({ name: 'streamusd' });
const { send, js, on } = page;
const exceptions = [];
on((m) => {
  if (m.method === 'Runtime.exceptionThrown') {
    exceptions.push(m.params.exceptionDetails?.exception?.description ?? 'exception');
  }
});
await send('Page.enable');
await send('Runtime.enable');
// A WebLN stand-in that connects and pays nothing (the wallet modal's streaming
// screen is a row of the CONNECTED view).
await send('Page.addScriptToEvaluateOnNewDocument', { source: `
  window.webln = {
    enable: async () => {}, isEnabled: async () => true,
    getInfo: async () => ({ node: { alias: 'e2e' }, methods: ['getInfo', 'getBalance'] }),
    getBalance: async () => ({ balance: 0 }),
    keysend: async () => { throw new Error('e2e: pays nothing'); },
    sendPayment: async () => { throw new Error('e2e: pays nothing'); },
    makeInvoice: async () => { throw new Error('e2e: pays nothing'); },
  };
` });

const phone = (width = 390) =>
  send('Emulation.setDeviceMetricsOverride', { width, height: 844, deviceScaleFactor: 3, mobile: true });
const desktop = () =>
  send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
await phone();

const until = async (fn, ms) => {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (v || Date.now() > end) return v; await wait(250); }
};
const tap = async (find) => {
  const at = await js(`(() => { const el = ${find}; if (!el) return null; el.scrollIntoView({ block: 'center' });
    const r = el.getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; })()`);
  if (!at) return false;
  for (const type of ['mousePressed', 'mouseReleased']) {
    await send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'left', clickCount: 1 });
  }
  return true;
};
const key = async (k, code = k, vk = 0) => {
  for (const type of ['keyDown', 'keyUp']) {
    await send('Input.dispatchKeyEvent', { type, key: k, code, windowsVirtualKeyCode: vk });
  }
};
const TOP = `[...document.querySelectorAll('[role="dialog"]:not([data-fullscreen-player])')].at(-1)`;
const FIELD = `${TOP}?.querySelector('input[aria-label^="Sats per"]')`;
const UNIT = `${TOP}?.querySelector('select[aria-label="Streaming unit"]')`;
/** What the control says, all at once. */
const view = () => js(`(() => {
  const d = ${TOP}; if (!d) return null;
  const f = d.querySelector('input[aria-label^="Sats per"]');
  const usd = d.querySelector('[data-stream-usd]');
  const line = [...d.querySelectorAll('p')].find((p) => /stream|sends|follows|off/i.test(p.textContent) && !/^stream this show$|^streaming sats$/i.test(p.textContent.trim()));
  return { field: f?.value ?? null, unit: d.querySelector('select[aria-label="Streaming unit"]')?.value ?? null,
    usd: usd ? usd.textContent.trim() : null, line: line ? line.textContent.replace(/\\s+/g, ' ').trim() : null };
})()`);
/** Type one character at a time into the field, without leaving it. */
async function typeInto(text, { clear = true } = {}) {
  await js(`(() => { const f = ${FIELD}; f.focus();
    if (${clear}) f.select(); else f.setSelectionRange(f.value.length, f.value.length); })()`);
  if (clear) await key('Backspace', 'Backspace', 8);
  for (const ch of text) { await send('Input.insertText', { text: ch }); await wait(30); }
  await wait(150);
}
const setUnit = (v) => js(`(() => { const s = ${UNIT};
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, ${JSON.stringify(v)});
  s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
const stored = () => js(`JSON.stringify(Object.fromEntries(Object.keys(localStorage).filter((k) => k.startsWith('bmb:stream')).sort().map((k) => [k, localStorage.getItem(k)])))`);
const overflow = () => js(`(() => { const d = ${TOP}; const card = d?.querySelector('[tabindex="-1"]') || d;
  return { page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    card: card ? card.scrollWidth - card.clientWidth : null }; })()`);
const label = (mode, sats) => streamUsdLabel(mode, sats, price);
const shot = async (name) => {
  if (!SHOTS) return;
  const r = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(SHOTS, `${name}.png`), Buffer.from((r.result ?? r).data, 'base64'));
};

const SHOW_MORE = `document.querySelector('button[aria-label="More for this show"]')`;
const STREAM_TILE = `[...document.querySelectorAll('button[aria-haspopup="dialog"]')].find((b) => /STREAM/.test(b.textContent))`;
async function openShowDialog() {
  await until(() => js(`!!(${SHOW_MORE})`), 30000);
  await tap(SHOW_MORE);
  await until(() => js(`!!(${STREAM_TILE})`), 15000);
  await tap(STREAM_TILE);
  return until(() => js(`!!(${FIELD})`), 10000);
}
const noDialog = () => js(`document.querySelectorAll('[role="dialog"]:not([data-fullscreen-player])').length === 0`);
async function closeDialog() {
  await js(`document.activeElement?.blur?.()`);
  await key('Escape', 'Escape', 27);
  if (!(await until(noDialog, 3000))) {
    await js(`${TOP}?.querySelector('button[aria-label="Close"]')?.click()`);
  }
  t.ok('the dialog closes', await until(noDialog, 5000));
}

await send('Page.navigate', { url: `${APP}/?podcast=${ALBUM_GUID}` });

// ---------------------------------------------------------------------------
section('1. Per show, following the default: the inherited rate and its cost, muted');
// ---------------------------------------------------------------------------
t.ok('STREAM opens the per-show control', await openShowDialog());
let v = await until(async () => { const x = await view(); return x?.usd ? x : null; }, 15000) ?? await view();
console.log(`  ${JSON.stringify(v)}`);
t.equal('the field shows the default 10', v.field, '10');
t.equal('...and its cost after the unit', v.usd, label('rate', 10));
t.ok('...in Castamatic\'s short form', /^≈ USD [\d.,]+\/h$/.test(v.usd ?? ''), v.usd);

// ---------------------------------------------------------------------------
section('2. Per show, ON: the line and the cost follow every keystroke (the screenshot)');
// ---------------------------------------------------------------------------
await tap(`${TOP}.querySelector('button[role="switch"][aria-checked="false"]')`);
await until(async () => /overriding/.test((await view())?.line ?? ''), 5000);
await typeInto('2');
v = await view();
t.equal('typed "2": the line says 2 before any blur', v.line?.match(/Streams ([\d,]+) sats\/min/)?.[1], '2');
t.equal('...and the cost is for 2', v.usd, label('rate', 2));
await typeInto('5', { clear: false });
v = await view();
console.log(`  ${JSON.stringify(v)}`);
t.equal('typed "25": the field says 25', v.field, '25');
t.equal('...the line says 25, not the stored 10', v.line?.match(/Streams ([\d,]+) sats\/min/)?.[1], '25');
t.equal('...the cost is for 25', v.usd, label('rate', 25));
await shot('stream-show-typing-phone');
const keyNow = JSON.parse(await stored());
t.ok('...and nothing is stored until the blur', !Object.values(keyNow).includes('25'), JSON.stringify(keyNow));
await key('Enter', 'Enter', 13);
await wait(300);
t.ok('Enter stores 25 for this show', Object.entries(JSON.parse(await stored())).some(([k, x]) => /^bmb:stream_rate:/.test(k) && x === '25'), await stored());
v = await view();
t.equal('...and all three still agree', [v.field, v.line?.match(/Streams ([\d,]+)/)?.[1], v.usd], ['25', '25', label('rate', 25)]);

section('   no overflow at phone width');
for (const w of [390, 320]) {
  await phone(w);
  await wait(400);
  const o = await overflow();
  t.equal(`${w} px: no sideways overflow of the page or the card`, o, { page: 0, card: 0 });
}
await phone();
await wait(300);
await shot('stream-show-phone');
await desktop();
await wait(500);
await shot('stream-show-desktop');
await phone();
await wait(300);

// ---------------------------------------------------------------------------
section('3. The unit: per track shows the cost of one payment, never an hour');
// ---------------------------------------------------------------------------
await setUnit('track');
await wait(300);
v = await view();
console.log(`  ${JSON.stringify(v)}`);
t.equal('track: the field shows the per-track amount', v.field, '100');
t.equal('...and the cost per track', v.usd, label('track', 100));
t.ok('...never per hour', !/\/h$/.test(v.usd ?? ''), v.usd);
await typeInto('5');
v = await view();
t.equal('typed "5" per track: the line previews the 100 floor the blur will store', v.line?.match(/Sends ([\d,]+) sats/)?.[1], '100');
t.equal('...and the cost is for 100', v.usd, label('track', 100));
await typeInto('250');
v = await view();
t.equal('typed "250": the cost is for 250', v.usd, label('track', 250));
await key('Enter', 'Enter', 13);
await wait(200);
await setUnit('rate');
await wait(300);
v = await view();
t.equal('back to minute: 25 comes back, with its cost', [v.field, v.usd], ['25', label('rate', 25)]);

// ---------------------------------------------------------------------------
section('4. Edge cases: empty, over the ceiling, a close with no blur');
// ---------------------------------------------------------------------------
await typeInto('');
v = await view();
t.equal('an empty field previews the stored 25 (what a blur reverts to)', [v.line?.match(/Streams ([\d,]+)/)?.[1], v.usd], ['25', label('rate', 25)]);
await key('Enter', 'Enter', 13);
await wait(200);
t.equal('...and the blur puts 25 back', (await view()).field, '25');
await typeInto('99999');
v = await view();
t.equal('99999 previews the 10,000 ceiling', [v.line?.match(/Streams ([\d,]+)/)?.[1], v.usd], ['10,000', label('rate', 10000)]);
const showRate = async () => Object.entries(JSON.parse(await stored())).find(([k]) => /^bmb:stream_rate:/.test(k))?.[1] ?? null;
// With the focus STILL in the field: no blur runs before the dialog goes, so
// only the unmount can store what the line promised.
await typeInto('30');
t.equal('typed 30, focus still in the field: nothing stored yet', await showRate(), '25');
await key('Escape', 'Escape', 27);
t.ok('Escape with the focus in the field closes the dialog', await until(noDialog, 5000));
t.equal('...and 30 is stored, as the line promised', await showRate(), '30');
await openShowDialog();
t.equal('...and the reopened control says 30', (await view()).field, '30');
await typeInto('31');
await js(`history.back()`);
t.ok('Back with the focus in the field closes the dialog', await until(noDialog, 5000));
t.equal('...and 31 is stored', await showRate(), '31');
await openShowDialog();

// ---------------------------------------------------------------------------
section('5. Following the default: the number and the unit are the default\'s, read-only');
// ---------------------------------------------------------------------------
// Editable there, a typed number either hid as a bare per-show rate behind
// "Follows your default", or (as an override) pinned the show ON past a later
// global OFF from one keystroke. The switch gives a show its own setting.
const showKeys = async () => Object.keys(JSON.parse(await stored())).filter((k) => /^bmb:stream_[a-z]+:/.test(k));
const locked = () => js(`(() => { const f = ${FIELD}, u = ${UNIT}; return !!f && !!u && f.disabled && u.disabled; })()`);
async function followingCase(defaultOn) {
  const word = defaultOn ? 'ON' : 'OFF';
  await tap(`[...${TOP}.querySelectorAll('button')].find((b) => b.textContent.trim().toUpperCase() === 'USE DEFAULT')`);
  await wait(300);
  v = await view();
  console.log(`  ${JSON.stringify(v)}`);
  t.ok(`default ${word}, USE DEFAULT: the field and the unit cannot be edited`, await locked());
  t.ok(`...the line says "Follows your default"`, /^Follows your default/.test(v.line ?? ''), v.line);
  t.ok(`...${defaultOn ? 'and names the default\'s 10 sats/min' : 'streaming off'}`,
    defaultOn ? /10 sats\/min/.test(v.line ?? '') : /streaming off/.test(v.line ?? ''), v.line);
  t.equal('...the field shows the default\'s 10, with its cost', [v.field, v.usd], ['10', label('rate', 10)]);
  t.equal('...and no per-show key is stored', await showKeys(), []);
  await js(`(() => { const f = ${FIELD}; f.focus(); })()`);
  await send('Input.insertText', { text: '7' });
  await wait(200);
  t.equal('...typing there changes nothing', [(await view()).field, await showKeys()], ['10', []]);
}
// A typed number still in the field when USE DEFAULT is pressed, with no blur
// (an iOS tap may not blur), then a close with no blur either. Per track, with
// the DEFAULT also per track at the same amount, so after USE DEFAULT the unit
// and the number in force are unchanged and nothing else resets the text.
await setUnit('track');
await wait(300);
await typeInto('100');
await key('Enter', 'Enter', 13);
await wait(200);
await closeDialog();
await js(`localStorage.setItem('bmb:stream_mode', 'track')`);
await send('Page.navigate', { url: `${APP}/?podcast=${ALBUM_GUID}` });
await openShowDialog();
t.equal('the show per track at 100, the default per track at 100', [(await view()).unit, (await view()).field], ['track', '100']);
await typeInto('500');
await js(`[...${TOP}.querySelectorAll('button')].find((b) => b.textContent.trim().toUpperCase() === 'USE DEFAULT').click()`);
await wait(300);
t.equal('USE DEFAULT pressed with 500 still in the field: the field shows the default\'s 100', (await view()).field, '100');
await js(`${TOP}.querySelector('button[aria-label="Close"]').click()`);
t.ok('...the × closes it with no blur', await until(noDialog, 5000));
t.equal('...and NOTHING is stored for the show: no per-show amount under "Follows your default"', await showKeys(), []);
await js(`localStorage.removeItem('bmb:stream_mode')`);
await send('Page.navigate', { url: `${APP}/?podcast=${ALBUM_GUID}` });
await openShowDialog();
await followingCase(false);
await shot('stream-show-following-phone');
await desktop();
await wait(500);
await shot('stream-show-following-desktop');
await phone();
await wait(300);
await closeDialog();
// The default ON, written the way the wallet's switch writes it, then a reload
// so the page reads it.
await js(`localStorage.setItem('bmb:stream_on', '1')`);
await send('Page.navigate', { url: `${APP}/?podcast=${ALBUM_GUID}` });
await openShowDialog();
await followingCase(true);
await closeDialog();
await js(`localStorage.removeItem('bmb:stream_on')`);
await send('Page.navigate', { url: `${APP}/?podcast=${ALBUM_GUID}` });
await until(() => js(`!!(${SHOW_MORE})`), 30000);

// ---------------------------------------------------------------------------
section('6. The global default, in the wallet: the same figure');
// ---------------------------------------------------------------------------
// Signed out, the wallet opens from the Sign in menu's "Connect wallet" row.
const SIGN_IN = `[...document.querySelectorAll('button')].find((b) => /^Sign in/.test(b.textContent.trim()))`;
const CONNECT_ROW = `[...document.querySelectorAll('[role="menuitem"]')].find((b) => /Connect wallet/.test(b.textContent))`;
const WALLET_BTN = `document.querySelector('button[aria-label="Manage Lightning wallet"], button[aria-label="Connect Lightning wallet"], button[aria-label="Wallet connecting"]')`;
async function openWallet() {
  await js(`scrollTo(0, 0)`);
  await wait(300);
  if (await tap(WALLET_BTN)) return;
  await tap(SIGN_IN);
  await until(() => js(`!!(${CONNECT_ROW})`), 5000);
  await tap(CONNECT_ROW);
}
await openWallet();
const connected = `!!${TOP}?.querySelector('[data-wallet-row="streaming"]')`;
await until(() => js(`[...(${TOP}?.querySelectorAll('button') ?? [])].some((b) => /webln/i.test(b.textContent)) || ${connected}`), 10000);
if (!(await js(connected))) {
  await js(`[...${TOP}.querySelectorAll('button')].find((b) => /webln/i.test(b.textContent))?.click()`);
  await until(noDialog, 10000);
  await openWallet();
  await until(() => js(connected), 10000);
}
await js(`${TOP}?.querySelector('[data-wallet-row="streaming"]')?.click()`);
t.ok('the wallet\'s Streaming screen opens, with the GLOBAL control',
  await until(() => js(`!!(${FIELD}) && /Streaming sats/i.test(${TOP}.textContent) && !/Stream this show/i.test(${TOP}.textContent)`), 5000));
await typeInto('25');
v = await view();
console.log(`  ${JSON.stringify(v)}`);
t.equal('global, typed 25: the cost is for 25 before the blur', v.usd, label('rate', 25));
await key('Enter', 'Enter', 13);
await wait(200);
for (const w of [390, 320]) {
  await phone(w);
  await wait(400);
  t.equal(`${w} px: no sideways overflow`, await overflow(), { page: 0, card: 0 });
}
await phone();
await wait(300);
await shot('stream-global-phone');
await desktop();
await wait(500);
await shot('stream-global-desktop');
v = await view();
t.equal('desktop: the same figure', v.usd, label('rate', 25));
await phone();
await closeDialog();

// ---------------------------------------------------------------------------
section('7. No price: no figure anywhere, never a guess');
// ---------------------------------------------------------------------------
await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/btc-usd*' }] });
on(async (m) => {
  if (m.method !== 'Fetch.requestPaused') return;
  await send('Fetch.fulfillRequest', { requestId: m.params.requestId, responseCode: 503,
    responseHeaders: [{ name: 'Content-Type', value: 'application/json' }, { name: 'Cache-Control', value: 'no-store' }],
    body: Buffer.from('{"error":"price unavailable"}').toString('base64') });
});
await send('Page.navigate', { url: `${APP}/?podcast=${ALBUM_GUID}` });
t.ok('STREAM opens with the price route failing', await openShowDialog());
await wait(2000);
v = await view();
console.log(`  ${JSON.stringify(v)}`);
t.equal('no dollar figure', v.usd, null);
t.ok('...the rest of the control still works (the show follows the default 25 set in section 6)', v.field === '25' && /^Follows your default/.test(v.line ?? ''), JSON.stringify(v));
await send('Fetch.disable');
await closeDialog();

// ---------------------------------------------------------------------------
section('8. The player: the active rate carries the same short figure');
// ---------------------------------------------------------------------------
// Streaming ON for this show at 25 and a track playing (muted). The only wallet
// is the stand-in, which rejects every payment, and the first batch would not
// settle for 10 minutes anyway: nothing can be paid. A fresh load, so the
// failed price ask of section 7 is not what this tab remembers.
await send('Page.navigate', { url: `${APP}/?podcast=${ALBUM_GUID}` });
await openShowDialog();
// Following, the switch is how the show gets its own setting: ON seeds the
// default's 25, which the field then shows, editable.
await tap(`${TOP}.querySelector('button[role="switch"][aria-checked="false"]')`);
await wait(300);
await typeInto('25');
await key('Enter', 'Enter', 13);
await wait(300);
t.ok('this show streams at 25', /Streams 25 sats\/min/.test((await view())?.line ?? ''), (await view())?.line);
await closeDialog();
await tap(`document.querySelector('button[aria-label="Play album from the start"]')`);
const meter = () => js(`(() => { const u = [...document.querySelectorAll('[data-stream-usd]')].find((e) => !e.closest('[role=dialog]:not([data-fullscreen-player])'));
  return u ? u.parentElement.textContent.replace(/\\s+/g, ' ').trim() : null; })()`);
const pulse = () => js(`[...document.querySelectorAll('[title^="Streaming "]')].map((e) => e.title)[0] ?? null`);
const p8 = await until(pulse, 20000);
console.log(`  pulse title: ${p8}`);
t.ok('the mini-bar\'s ≋ title reads "25 sats/min ≈ USD 0.6/h"', (p8 ?? '').includes(`25 sats/min ${label('rate', 25)}`), p8);
// Open the full player: a press left of centre on the bar lands on the title.
const at = await js(`(() => { const r = document.querySelector('[data-mini-player]').getBoundingClientRect();
  return { x: Math.round(r.x + r.width * 0.45), y: Math.round(r.y + 22) }; })()`);
for (const type of ['mousePressed', 'mouseReleased']) {
  await send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'left', clickCount: 1 });
}
const m = await until(meter, 15000);
console.log(`  meter: ${m}`);
t.ok('...and the full player\'s meter says the same after the rate', (m ?? '').includes(`25 sats/min ${label('rate', 25)}`), m);
await wait(800);
await js(`document.querySelector('[data-stream-usd]')?.scrollIntoView({ block: 'center' })`);
await wait(300);
await shot('player-meter-phone');
await desktop();
await wait(800);
await js(`document.querySelector('[data-stream-usd]')?.scrollIntoView({ block: 'center' })`);
await wait(300);
await shot('player-meter-desktop');
t.equal('desktop player: the same figure', await until(meter, 5000).then((x) => (x ?? '').includes(`25 sats/min ${label('rate', 25)}`)), true);
await phone();
await js(`document.querySelectorAll('audio,video').forEach((a) => a.pause())`);

t.equal('no uncaught exceptions', exceptions, []);
console.log(t.fails ? `\n${t.fails} of ${t.count} stream-usd checks FAILED.` : `\nAll ${t.count} stream-usd checks passed.`);
await exit(t.fails ? 1 : 0);
