// One tap may open the boost sheet, and never also pay it.
//
// THE REPORT. Chad, iPhone, beta, 2026-12-16: "when you click the boost button
// and the boost model comes up the send boost button is right in the same spot
// because I accidentally clicked boost without filling anything out". A saved
// default amount and a connected wallet open the sheet with SEND live, and the
// sheet's footer is pinned to the bottom of the card, at the right. On a phone
// that is where a track row's BOOST sits: at 390 x 844 the album page's second
// row BOOST (x 265-309, y 672-716) lies inside SEND (x 178-345, y 673-711).
// A double tap, or a second tap that lands as the sheet appears, paid.
//
// WHAT IT PINS, with real touch input (Input.synthesizeTapGesture, never
// el.click()) and the CPU slowed 4x, so a tap can queue behind the render:
//   1. The hazard is real: a row BOOST is scrolled under SEND, and the script
//      fails if it is not — unless fixed chrome (the dock) covers SEND's spot,
//      so that no row can be there; then it says what covers it. On ui-batch
//      the sheet's SEND sits 96 px lower, under the dock's line.
//   2. On each opener (the album row, the episode page's BOOST, the mini bar's
//      BOOST and the fullscreen player's BOOST): a double tap 150 ms apart at
//      the opener, and a tap ON SEND the moment the sheet exists — the finger
//      that lands a little lower. That second case does not depend on where
//      the opener is, so the script fails on an unguarded SEND in any layout.
//      Nothing is asked of the wallet and no leg reaches the server.
//   3. A deliberate tap on SEND once it is armed DOES pay, so a dead SEND
//      fails this script too.
//   4. BOOST ALL (the album's ⋯ menu), which opens payable with no saved
//      default at all: a tap on BOOST N TRACKS the moment it exists pays
//      nothing, and a deliberate tap on it armed pays. The zap dialog's guard
//      is pinned in `npm run e2e:playlistzap` (its harness signs and serves
//      LNURL), on the playlist ZAP and a note's ⚡ zap.
//
// NOTHING IS PAID OR PUBLISHED. The wallet is a WebLN stand-in whose keysend
// and sendPayment never answer until the script fails them. `/api/lnurl`,
// `/api/lightning/*` and `/api/nostr/site-*` are answered 503 and counted, and
// Chrome resolves no host but this one, so an LNURL leg cannot reach a
// provider either.
//
//   npx next dev -p 5143 -H 127.0.0.1      # or a built server
//   APP_URL=http://127.0.0.1:5143 npm run e2e:boosttap    # --headed to watch
//
// It needs the network on the SERVER side: the album and the episode come from
// Podcast Index through the app's routes.
import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { existsSync, readFileSync } from 'node:fs';

const APP = process.env.APP_URL ?? 'http://127.0.0.1:3000';
const ALBUM = '2c49f6b7-65bc-5f03-b69d-bbef10f46d2f'; // Vertical EP — a track list, a BOOST per row
const SHOW = 'fafd2bfc-98ac-5010-9fcb-7403abfd420a'; // Two For Tunestr — node payees only
const ITEM = 'f7cb78c5-c90b-4ace-a6a3-4b6ef01f9d9b'; // Open Range
const EPISODE_URL = `${APP}/?podcast=${SHOW}&episode=${encodeURIComponent(ITEM)}`;
const ROW_SIZES = [[390, 844], [414, 896]];
// The newest "What's new" entry, marked seen, or its dialog (ui-batch) opens
// over the page and takes the taps. main has none.
const WHATS_NEW = new URL('../lib/whats-new.ts', import.meta.url);
const WHATS_NEW_ID = existsSync(WHATS_NEW) ? (/id: '([^']+)'/.exec(readFileSync(WHATS_NEW, 'utf8'))?.[1] ?? '') : '';

await requireApp(`${APP}/privacy`, `Nothing is serving ${APP}. Start a server and pass APP_URL.`);

const t = checker();
const section = (s) => console.log(`\n${s}`);
const { page } = await launchChrome({
  name: 'boosttap',
  args: ['--disable-gpu', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'],
});
const { send, js, until } = page;
const exceptions = [];
page.on((m) => {
  if (m.method === 'Runtime.exceptionThrown') {
    exceptions.push((m.params.exceptionDetails?.exception?.description ?? 'exception').slice(0, 300));
  }
});
await send('Page.enable');
await send('Runtime.enable');

// Every route a leg or a note could reach on the server: answered 503, counted.
// `/api/value-splits` joins the list only in the BOOST ALL section, and is
// passed on after `splitsDelay` ms, never answered here.
const blocked = [];
const MONEY_ROUTES = ['*/api/nostr/site-*', '*/api/lnurl*', '*/api/lightning/*'];
let splitsDelay = 0;
await send('Fetch.enable', { patterns: MONEY_ROUTES.map((urlPattern) => ({ urlPattern, requestStage: 'Request' })) });
page.on(async (m) => {
  if (m.method !== 'Fetch.requestPaused') return;
  if (m.params.request.url.includes('/api/value-splits')) {
    await wait(splitsDelay);
    await send('Fetch.continueRequest', { requestId: m.params.requestId }).catch(() => {});
    return;
  }
  blocked.push(m.params.request.url.replace(/^https?:\/\/[^/]+/, '').split('?')[0]);
  await send('Fetch.fulfillRequest', { requestId: m.params.requestId, responseCode: 503, body: '' }).catch(() => {});
});

await send('Page.addScriptToEvaluateOnNewDocument', { source: `
  window.__pending = [];
  window.__asked = 0;
  window.__failAll = () => {
    const p = window.__pending; window.__pending = [];
    for (const r of p) r(new Error('WebLN provider not found'));
    return p.length;
  };
  const hold = () => { window.__asked++; return new Promise((_, reject) => window.__pending.push(reject)); };
  // The picked wallet: a present extension is no wallet until a press picks it (Chad, 2026-12-17).
  try { localStorage.setItem('bmb:webln_picked', 'balance'); } catch {}
  window.webln = {
    enable: async () => {},
    isEnabled: async () => true,
    getInfo: async () => ({ node: { alias: 'e2e' }, methods: ['getInfo', 'getBalance', 'keysend', 'sendPayment'] }),
    getBalance: async () => ({ balance: 13784 }),
    keysend: hold,
    sendPayment: hold,
    makeInvoice: async () => { throw new Error('WebLN provider not found'); },
  };
` });

// ---- helpers ----------------------------------------------------------------
// The boost sheet, not the fullscreen player (a dialog too): the one with the amount field.
const DIALOG = `[...document.querySelectorAll('[role="dialog"]')].find((d) => d.querySelector('input[inputmode="numeric"], input[type="number"]'))`;
const buttonIn = (re) =>
  `[...(${DIALOG}?.querySelectorAll('button') ?? [])].find((b) => ${re}.test(b.textContent.trim()))`;
const SEND = buttonIn(/^send [\d,]+ sats?$/i);
// The opener a finger would hit: the topmost visible match.
const topmost = (selector, textRe) => `[...document.querySelectorAll(${JSON.stringify(selector)})].find((b) => {
  if (!b.getClientRects().length || b.disabled) return false;
  ${textRe ? `if (!${textRe}.test(b.textContent.trim())) return false;` : ''}
  const r = b.getBoundingClientRect();
  const x = r.left + r.width / 2; const y = r.top + r.height / 2;
  if (y < 0 || y > innerHeight) return false;
  return b.contains(document.elementFromPoint(x, y));
})`;
const rectOf = async (expr) => {
  const s = await js(`(() => { const el = ${expr}; if (!el) return ''; const r = el.getBoundingClientRect();
    return JSON.stringify({ x: r.left, y: r.top, w: r.width, h: r.height, cx: r.left + r.width / 2, cy: r.top + r.height / 2 }); })()`);
  return s ? JSON.parse(s) : null;
};
/** The opener's box once it has not moved for `stillMs`: the mini bar slides
 *  in, and a tap aimed at where it was a moment ago misses it. */
const settled = async (expr, stillMs = 250) => {
  let last = null; let since = Date.now();
  const end = Date.now() + 20000;
  while (Date.now() < end) {
    const r = await rectOf(expr);
    const same = !!r && !!last && Math.abs(r.x - last.x) < 0.5 && Math.abs(r.y - last.y) < 0.5;
    if (!same) { last = r; since = Date.now(); } else if (Date.now() - since >= stillMs) return r;
    await wait(100);
  }
  return last;
};
const inside = (p, r) => !!p && !!r && p.cx >= r.x && p.cx <= r.x + r.w && p.cy >= r.y && p.cy <= r.y + r.h;
const fmt = (r) => r ? `x ${Math.round(r.x)}-${Math.round(r.x + r.w)}, y ${Math.round(r.y)}-${Math.round(r.y + r.h)}` : 'none';
const tap = (x, y) => send('Input.synthesizeTapGesture', { x, y, duration: 50, tapCount: 1, gestureSourceType: 'touch' });
const money = async () => ({ asked: await js('window.__asked'), server: blocked.length });

async function load(url) {
  await send('Page.navigate', { url: `${APP}/privacy` });
  await until('document.readyState === "complete"');
  await js(`localStorage.clear(); localStorage.setItem('bmb:rail_pref', 'webln');
    localStorage.setItem('bmb:boost_default', '100');
    if (${JSON.stringify(WHATS_NEW_ID)}) localStorage.setItem('bmb:whats_new', ${JSON.stringify(WHATS_NEW_ID)});`);
  await send('Page.navigate', { url });
  await until('document.readyState === "complete"');
}
/**
 * Close the sheet from whatever state it is in. CANCEL first while legs run,
 * so no further leg starts, then fail what the wallet holds, then CLOSE.
 * Never the ×: that is HIDE, and the legs would go on behind the next trial.
 */
async function closeSheet() {
  for (let i = 0; i < 60 && (await js(`!!(${DIALOG})`)); i++) {
    await js(`(${buttonIn(/^(cancel|close)$/i)})?.click()`);
    await js('window.__failAll()');
    await wait(500);
  }
  return !(await js(`!!(${DIALOG})`));
}

/**
 * Tap `opener`, tap the same spot again (`mode`), and report whether the
 * second tap paid. The sheet must be open afterwards: a second tap that
 * landed on the sheet's backdrop and closed it again proves nothing.
 */
async function secondTap(label, opener, mode) {
  const o = await settled(opener);
  if (!o) return t.fail(`${label}: the opener is on screen`);
  const before = await money();
  await send('Emulation.setCPUThrottlingRate', { rate: 4 });
  await tap(o.cx, o.cy);
  if (mode === 'double') {
    await wait(150);
    await tap(o.cx, o.cy);
  } else {
    // As soon as SEND is in the DOM, before the sheet has painted for long:
    // a tap ON SEND, wherever the layout put it.
    await until(`!!(${SEND})`, 60000, 5);
    const at = await rectOf(SEND);
    await tap(at?.cx ?? o.cx, at?.cy ?? o.cy);
  }
  await send('Emulation.setCPUThrottlingRate', { rate: 1 });
  let open = await until(`!!(${DIALOG})`, 15000);
  await wait(1500);
  const after = await money();
  const paidNothing = after.asked === before.asked && after.server === before.server;
  open = open && !!(await js(`!!(${DIALOG})`));
  if (!open && mode === 'double' && paidNothing) {
    // The sheet had painted before the second tap, and the opener lies below
    // the card (the mini bar's BOOST): that tap met the backdrop and closed
    // the sheet. Prove it, then say so: the case proves nothing about SEND
    // here, and the tap ON SEND below is the one that pins the guard.
    await js(`(${opener})?.click()`);
    await until(`!!(${SEND})`, 60000);
    await wait(400);
    const backdrop = await js(`(() => { const el = document.elementFromPoint(${o.cx}, ${o.cy}); const d = ${DIALOG}; return !!el && !!d && !d.contains(el) && getComputedStyle(el).position === 'fixed'; })()`);
    t.ok(`${label}, a double tap 150 ms apart: nothing was paid, and the second tap closed the sheet from its backdrop (the opener ${fmt(o)} lies outside the card)`,
      backdrop, JSON.stringify({ before, after }));
    t.ok(`${label}: closes`, await closeSheet());
    return;
  }
  const s = await rectOf(SEND);
  t.ok(`${label}, ${mode === 'double' ? 'a double tap 150 ms apart' : 'a tap on SEND as the sheet appears'}: the sheet is open and NOTHING was paid (opener ${fmt(o)}, Send ${fmt(s)})`,
    open && paidNothing,
    JSON.stringify({ open, before, after, server: blocked.slice(before.server) }));
  t.ok(`${label}: closes`, await closeSheet());
}

/** A deliberate tap once SEND is armed pays: the guard must not kill SEND. */
async function deliberate(label, opener) {
  const o = await settled(opener);
  if (!o) return t.fail(`${label}: the opener is on screen`);
  const before = await money();
  await tap(o.cx, o.cy);
  t.ok(`${label}: SEND arms`, await until(`!!(${SEND}) && !(${SEND}).disabled`, 60000));
  await wait(150);
  const s = await rectOf(SEND);
  await tap(s.cx, s.cy);
  // A leg to a Lightning address fails at once here (no host resolves and
  // `/api/lnurl` is answered 503), so the proof is a wallet call OR a counted
  // server request, polled from this side.
  let paid = false;
  for (let i = 0; i < 80 && !paid; i++) {
    const now = await money();
    paid = now.asked > before.asked || now.server > before.server;
    if (!paid) await wait(250);
  }
  t.ok(`${label}: a deliberate tap on the armed SEND pays`, paid);
  await closeSheet();
}

// ---- 1. The album row: the opener that lies under SEND ------------------------
// The row BOOST whose centre is nearest `p`: after the scroll below, the one under SEND.
const rowNear = (p) => `[...document.querySelectorAll('button[aria-label^="Boost this track"]')]
  .filter((b) => b.getClientRects().length)
  .map((b) => { const r = b.getBoundingClientRect(); return [Math.hypot(r.left + r.width / 2 - ${p.cx}, r.top + r.height / 2 - ${p.cy}), b]; })
  .sort((a, b) => a[0] - b[0])[0]?.[1]`;
const FIRST_ROW = `document.querySelector('button[aria-label^="Boost this track"]')`;
for (const [width, height] of ROW_SIZES) {
  section(`Album row BOOST at ${width} x ${height}`);
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 3, mobile: true });
  await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await load(`${APP}/?album=${ALBUM}`);
  t.ok(`${width}px: the album lists its tracks, each with a BOOST`,
    await until(`document.querySelectorAll('button[aria-label^="Boost this track"]').length >= 3`, 60000));
  await wait(1000);

  // Where SEND sits, from one ordinary open (it also warms the sheet's chunk).
  await js(`(${FIRST_ROW})?.click()`);
  t.ok(`${width}px: the sheet opens from a row`, await until(`!!(${SEND}) && !(${SEND}).disabled`, 60000));
  const sendBox = await rectOf(SEND);
  await closeSheet();

  // Scroll a row's BOOST under SEND's centre — where Chad's finger was.
  await js(`(() => { const rows = [...document.querySelectorAll('button[aria-label^="Boost this track"]')];
    const b = rows[1] ?? rows[0]; const r = b.getBoundingClientRect();
    window.scrollBy(0, (r.top + r.height / 2) - ${sendBox.cy}); })()`);
  await wait(800);
  const ROW = rowNear(sendBox);
  const row = await rectOf(ROW);
  if (inside(row, sendBox)) {
    t.ok(`${width}px: the hazard is real — a row's BOOST (${fmt(row)}) lies under SEND (${fmt(sendBox)})`, true);
  } else {
    // No row there. Only fixed chrome over SEND's spot may excuse it: then no
    // row CAN be under SEND, and the tap on SEND below still pins the guard.
    const cover = await js(`(() => {
      for (let el = document.elementFromPoint(${sendBox.cx}, ${sendBox.cy}); el && el !== document.body; el = el.parentElement) {
        if (getComputedStyle(el).position === 'fixed') return el.tagName.toLowerCase() + '.' + String(el.className).trim().split(/\\s+/).slice(0, 4).join('.');
      }
      return null;
    })()`);
    if (cover) console.log(`         ${width}px: no row can lie under SEND (${fmt(sendBox)}): fixed ${cover} covers that spot; nearest row ${fmt(row)}`);
    else t.ok(`${width}px: the hazard is real — a row's BOOST (${fmt(row)}) lies under SEND (${fmt(sendBox)})`, false);
  }

  await secondTap(`${width}px row`, ROW, 'double');
  await secondTap(`${width}px row`, ROW, 'as-it-appears');
  await deliberate(`${width}px row`, ROW);
}

// ---- 2. The other openers: the episode page, the mini bar, fullscreen ---------
section('Episode page, mini bar and fullscreen BOOST at 390 x 844');
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
await load(EPISODE_URL);
t.ok('the episode offers BOOST', await until(`!!document.querySelector('button[aria-label="Boost this episode"]')`, 60000));
const EPISODE = topmost('button[aria-label="Boost this episode"]');
await secondTap('episode page', EPISODE, 'double');
await secondTap('episode page', EPISODE, 'as-it-appears');

await js(`document.querySelector('button[aria-label="Play"], button[aria-label^="Resume"]')?.click()`);
const MINI = topmost('[data-mini-player] button.btn-bolt');
t.ok('the mini bar shows its BOOST', await until(`!!(${MINI})`, 60000));
// It rises about 10 px a few seconds after it shows. Its BOOST lies below the
// sheet's card at both heights, so a double tap's second tap closes the sheet
// from its backdrop whenever the sheet painted first (secondTap says so).
await settled(MINI, 3000);
await secondTap('mini bar', MINI, 'double');
await secondTap('mini bar', MINI, 'as-it-appears');

await js(`document.querySelector('button[aria-label^="Open fullscreen player"]')?.click()`);
const FULL = topmost('button.btn-bolt', '/^BOOST$/');
t.ok('the fullscreen player shows its BOOST', await until(`!!(${FULL}) && !document.querySelector('button[aria-label="Boost this episode"]')?.contains(${FULL})`, 20000));
await secondTap('fullscreen', FULL, 'double');
await secondTap('fullscreen', FULL, 'as-it-appears');
await deliberate('fullscreen', FULL);

// ---- 3. BOOST ALL: opens payable with no default at all --------------------
// 100 sats per track, every track. Its pay button renders only once the splits
// are read, so the guard counts from that button's first frame, and the tap
// here lands ON it the moment it exists. The opener is a row of the episode
// page's ⋯ menu (an episode with track splits), so a double tap on the opener
// is not this sheet's hazard. The splits are read 2 s late here, as on a slow
// phone, so BOOST N TRACKS shows long after the sheet: counted from the sheet,
// the guard would let it appear armed (measured: the run then pays).
section('BOOST ALL at 390 x 844');
const PAY_ALL = buttonIn(/^boost \d+ tracks$/i);
const MORE = `document.querySelector('button[aria-label="More actions"]')`;
const ALL_ITEM = `[...document.querySelectorAll('[role="menuitem"]')].find((b) => /boost all \\d+ tracks/i.test(b.textContent))`;
async function openMenu() {
  await js(`(${MORE})?.click()`);
  return until(`!!(${ALL_ITEM})`, 10000);
}
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
await load(EPISODE_URL);
t.ok('the episode offers ⋯ More actions', await until(`!!(${MORE})`, 60000));
t.ok('the ⋯ menu offers BOOST ALL', await openMenu());
await send('Network.enable');
await send('Network.setCacheDisabled', { cacheDisabled: true });
await send('Fetch.enable', { patterns: [...MONEY_ROUTES, '*/api/value-splits*'].map((urlPattern) => ({ urlPattern, requestStage: 'Request' })) });
splitsDelay = 2000;
{
  const before = await money();
  const item = await settled(ALL_ITEM);
  if (!item) throw new Error('BOOST ALL: the ⋯ menu row is not on screen');
  await send('Emulation.setCPUThrottlingRate', { rate: 4 });
  await tap(item.cx, item.cy);
  await until(`!!(${DIALOG})`, 60000, 5);
  const sheetAt = Date.now();
  // The tap on BOOST N TRACKS as soon as it is in the DOM.
  const appeared = await until(`!!(${PAY_ALL})`, 60000, 5);
  const late = Date.now() - sheetAt;
  const at = await rectOf(PAY_ALL);
  if (at) await tap(at.cx, at.cy);
  await send('Emulation.setCPUThrottlingRate', { rate: 1 });
  await wait(1500);
  const after = await money();
  t.ok(`BOOST ALL, a tap on BOOST N TRACKS as it appears, ${late} ms after the sheet: the sheet is open and NOTHING was paid (button ${fmt(at)})`,
    appeared && late > 700 && !!(await js(`!!(${DIALOG})`)) && after.asked === before.asked && after.server === before.server,
    JSON.stringify({ appeared, late, before, after, server: blocked.slice(before.server) }));
  t.ok('BOOST ALL: closes', await closeSheet());
}
splitsDelay = 0;
{
  t.ok('the ⋯ menu offers BOOST ALL again', await openMenu());
  const before = await money();
  await js(`(${ALL_ITEM})?.click()`);
  t.ok('BOOST ALL: BOOST N TRACKS arms', await until(`!!(${PAY_ALL}) && !(${PAY_ALL}).disabled`, 60000));
  await wait(150);
  const s = await rectOf(PAY_ALL);
  await tap(s.cx, s.cy);
  let paid = false;
  for (let i = 0; i < 80 && !paid; i++) {
    const now = await money();
    paid = now.asked > before.asked || now.server > before.server;
    if (!paid) await wait(250);
  }
  t.ok('BOOST ALL: a deliberate tap on the armed button pays', paid);
  await closeSheet();
}

section('Page health');
t.equal('no page exceptions', exceptions, []);

console.log(`\n${t.count - t.fails}/${t.count} passed`);
await exit(t.fails ? 1 : 0);
