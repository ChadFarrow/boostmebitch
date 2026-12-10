// The wallet modal's screens: one first screen (the balance, the rail card's
// warnings, Top up, Switch wallet and four rows), and each row its own screen.
// Drives the real modal in a real browser and pins that NO CONTROL WENT AWAY.
//
// THE RISK. Before 2026-12-05 the connected view was one long scroll: the rail
// card, Default amounts, Streaming sats, Streamed, Switch wallet. The rows move
// most of that behind a press, and two things can go wrong without a visible
// error. A control can be left out of every screen. And a rail card that
// unmounts on a screen change throws away what it holds: the top-up invoice,
// the one-time "Connection restored" notice, the read of the backup on Nostr.
// So the card is mounted ONCE and its halves are hidden, never unmounted.
//
// WHAT IT PINS, for each of eight states (NWC signed out with streaming on;
// NWC signed in with no backup, with this connection's backup, with a newer
// connection's backup, with a backup this device did not make, and with the
// backup flag on but no backup now; WebLN; NWC inside the iOS app, where the
// picker has one row):
//   1. Every control the old connected view showed (`EXPECTED`, a dump of
//      origin/main taken with BASELINE=1) is visible on some screen.
//   2. Each row opens its screen, the screen's "← Wallet" takes the focus, and
//      "← Wallet" gives the focus back to the row.
//   3. A hidden half of the card is `display: none` (a Tailwind display class
//      beats the `hidden` attribute, so this is measured, not assumed), and a
//      press on a control there is impossible: it has no box.
//   4. The rail card is mounted once: a Top up opened on the first screen is
//      still open after a visit to Wallet settings.
//   5. The Wallet settings row says "✓" only when the card says the backup on
//      Nostr is this connection, and marks the three warnings.
//   6. The Streaming, Default amounts and Streamed rows say what their screens
//      say, also in the first render after a return to the first screen.
//   7. A wallet notify on the Default amounts screen keeps the screen and a
//      half-typed field (a dev server only: it reaches `notifyNwc` through the
//      webpack runtime; a production build prints "skip").
//   8. A Disconnect from Wallet settings, then a new connection, opens on the
//      first screen, not on settings.
// Two more states pin the row values only: saved amounts with streaming per
// track, and streaming off with two shows on. With MOBILE=1, every row value
// fits at 320 x 568 too.
//
// NOTHING LEAVES THE MACHINE. The NWC wallet is a stub on a local relay, the
// Nostr account is a NIP-07 stand-in whose keys live in this script, the app's
// relay list is that local relay, and Chrome resolves no host but loopback. No
// payment is made: the stub wallet refuses every pay_* and the script fails if
// one is asked.
//
//   npm run dev -- -p 5131            (a dev server: the script reads no store)
//   BMB_APP=http://localhost:5131 npm run e2e:walletscreens
//   BASELINE=1 ... prints each state's controls on the old view and checks nothing.
//   MOBILE=1 ... runs it under phone emulation (390×844, mobile: true).
//   SHOTS=<dir> ... also saves a PNG of each screen of each state there.
//   ONLY=<text> ... runs only the states whose name holds <text>.
//   RECEIPTS=1 ... against a dev server started with NEXT_PUBLIC_STREAM_RECEIPTS=1:
//     the receipts switches are expected. Without it the app has them PARKED
//     (Chad, 2026-12-06), and no screen may show them.

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { finalizeEvent, generateSecretKey, getPublicKey, nip19, nip44 } from 'nostr-tools';
import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { createRelay } from './local-relay.mjs';

const APP = process.env.BMB_APP ?? process.env.E2E_APP ?? 'http://localhost:3000';
const BASELINE = process.env.BASELINE === '1';
const MOBILE = process.env.MOBILE === '1';
const SHOTS = process.env.SHOTS ?? null;

await requireApp(APP, `Nothing is serving ${APP}. Start it with \`npm run dev\`.`);
const t = checker();
const section = (s) => console.log(`\n${s}`);

// --- The relay: the app's whole relay list, and the stub wallet's relay --------------
const relay = createRelay({ port: 0, log: null });
const PORT = await relay.ready;
const RELAY = `ws://127.0.0.1:${PORT}`;

// --- A stub NIP-47 wallet ------------------------------------------------------------
const walletSk = generateSecretKey();
const walletPub = getPublicKey(walletSk);
const clientSk = generateSecretKey();
const clientPub = getPublicKey(clientSk);
const conversation = nip44.getConversationKey(walletSk, clientPub);
const METHODS = ['get_info', 'get_balance', 'pay_keysend', 'pay_invoice', 'make_invoice', 'notifications'];
const BALANCE = 41_200;
const walletWs = new WebSocket(RELAY);
const signAndSend = (tmpl) => walletWs.send(JSON.stringify(['EVENT', finalizeEvent({ created_at: Math.floor(Date.now() / 1000), ...tmpl }, walletSk)]));
const paid = [];
walletWs.onmessage = (m) => {
  const msg = JSON.parse(m.data);
  if (msg[0] !== 'EVENT' || msg[1] !== 'wallet') return;
  const e = msg[2];
  const { method } = JSON.parse(nip44.decrypt(e.content, conversation));
  let body;
  if (method === 'get_info') {
    body = { result_type: method, result: { methods: METHODS, notifications: ['payment_received', 'payment_sent'], alias: 'stub', pubkey: walletPub, network: 'mainnet', block_height: 1, block_hash: '00', color: '#000000' } };
  } else if (method === 'get_balance') {
    body = { result_type: method, result: { balance: BALANCE * 1000 } };
  } else {
    if (method.startsWith('pay_')) paid.push(method);
    body = { result_type: method, result: null, error: { code: 'NOT_IMPLEMENTED', message: 'e2e: this wallet pays nothing' } };
  }
  signAndSend({ kind: 23195, tags: [['p', clientPub], ['e', e.id]], content: nip44.encrypt(JSON.stringify(body), conversation) });
};
await new Promise((resolve, reject) => { walletWs.onopen = resolve; walletWs.onerror = reject; });
walletWs.send(JSON.stringify(['REQ', 'wallet', { kinds: [23194], '#p': [walletPub] }]));
signAndSend({ kind: 13194, tags: [['encryption', 'nip44_v2'], ['notifications', 'payment_received payment_sent']], content: METHODS.join(' ') });
const URI = `nostr+walletconnect://${walletPub}?relay=${RELAY}&secret=${Buffer.from(clientSk).toString('hex')}`;

// --- The Nostr account: a NIP-07 stand-in whose keys stay in this script -------------
const userSk = generateSecretKey();
const user = { sk: userSk, pk: getPublicKey(userSk), npub: nip19.npubEncode(getPublicKey(userSk)) };

/** A kind:30078 NWC backup at the user's coordinate, as the app writes one. The
 *  head read never decrypts, so the content only has to be non-empty. */
function backupEvent(createdAt) {
  return finalizeEvent({
    kind: 30078, created_at: createdAt, tags: [['d', 'boostmebitch:wallet:nwc']],
    content: nip44.encrypt(JSON.stringify({ uri: 'e2e' }), nip44.getConversationKey(user.sk, user.pk)),
  }, user.sk);
}

// --- The browser --------------------------------------------------------------------
const { page } = await launchChrome({
  name: 'wallet-screens',
  args: ['--disable-gpu', `--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost, EXCLUDE ${new URL(APP).hostname}`],
});
const { send, js, until } = page;
await send('Page.enable');
await send('Runtime.enable');
if (MOBILE) {
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
  await send('Emulation.setTouchEmulationEnabled', { enabled: true });
}
await send('Runtime.addBinding', { name: 'bmbSigner' });
page.on(async (m) => {
  if (m.method !== 'Runtime.bindingCalled' || m.params.name !== 'bmbSigner') return;
  const { rid, fn, args } = JSON.parse(m.params.payload);
  let out = null;
  let err = null;
  try {
    if (fn === 'getPublicKey') out = user.pk;
    else if (fn === 'signEvent') out = finalizeEvent(args[0], user.sk);
    else if (fn === 'nip44.encrypt') out = nip44.v2.encrypt(args[1], nip44.v2.utils.getConversationKey(user.sk, args[0]));
    else if (fn === 'nip44.decrypt') out = nip44.v2.decrypt(args[1], nip44.v2.utils.getConversationKey(user.sk, args[0]));
    else err = `no such method ${fn}`;
  } catch (e) { err = String(e?.message ?? e); }
  await js(`window.__bmbResolve?.(${JSON.stringify(rid)}, ${JSON.stringify({ out, err })})`).catch(() => {});
});
// The stand-ins are read from flags this script writes before each load: the
// NIP-07 extension (`e2e:nostr`), the iOS app's Capacitor bridge (`e2e:ios`) and a
// WebLN extension (`e2e:webln`). Each is installed before any page script runs.
await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
  let flags = {};
  try { flags = JSON.parse(localStorage.getItem('e2e:flags') || '{}'); } catch {}
  if (flags.ios) window.Capacitor = { getPlatform: () => 'ios', isNativePlatform: () => true };
  if (flags.webln) window.webln = {
    enable: async () => {}, isEnabled: async () => true,
    getInfo: async () => ({ node: { alias: 'e2e' }, methods: ['getInfo'] }),
    keysend: async () => { throw new Error('e2e: this wallet pays nothing'); },
    sendPayment: async () => { throw new Error('e2e: this wallet pays nothing'); },
    makeInvoice: async () => { throw new Error('e2e: this wallet pays nothing'); },
  };
  if (flags.nostr) {
    const waiting = new Map(); let n = 0;
    window.__bmbResolve = (rid, r) => { const p = waiting.get(rid); if (!p) return; waiting.delete(rid); r.err ? p.reject(new Error(r.err)) : p.resolve(r.out); };
    const call = (fn, ...args) => new Promise((resolve, reject) => { const rid = 'r' + (++n); waiting.set(rid, { resolve, reject }); window.bmbSigner(JSON.stringify({ rid, fn, args })); });
    window.nostr = {
      getPublicKey: () => call('getPublicKey'),
      signEvent: (e) => call('signEvent', e),
      nip44: { encrypt: (p, x) => call('nip44.encrypt', p, x), decrypt: (p, x) => call('nip44.decrypt', p, x) },
    };
  }
})();` });

const TOP = `[...document.querySelectorAll('[role="dialog"]')].at(-1)`;
const navigate = async (url) => {
  await send('Page.navigate', { url });
  await until(`document.readyState === 'complete'`, 30000);
};

/** Every control a person can see in the top dialog, by kind and name, each
 *  ELEMENT once: an element gets an id the first time it is seen, so the close
 *  button counted on every screen still counts once, and two switches with one
 *  name count twice. Numbers become `#` (a balance, a count). */
const COLLECT = `(() => {
  const d = ${TOP}; if (!d) return null;
  window.__e2eN = window.__e2eN || 0;
  const seen = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
  const norm = (s) => (s || '').replace(/[▸▾]/g, '').replace(/\\s+/g, ' ').trim().replace(/\\d[\\d,.]*/g, '#');
  const out = [];
  for (const el of d.querySelectorAll('button, input, select, textarea, a[href], [role="switch"]')) {
    if (!seen(el)) continue;
    if (!el.dataset.e2eId) el.dataset.e2eId = String(++window.__e2eN);
    let name = el.getAttribute('aria-label') || '';
    if (!name && el.labels && el.labels[0]) name = el.labels[0].textContent;
    if (!name) name = el.getAttribute('placeholder') || el.textContent || el.getAttribute('type') || '';
    const kind = el.tagName === 'INPUT' ? 'input:' + el.type : el.getAttribute('role') === 'switch' ? 'switch' : el.tagName.toLowerCase();
    out.push({ id: el.dataset.e2eId, name: kind + ' ' + norm(name) });
  }
  return out;
})()`;
/** The names of a set of `{ id, name }`, each element once per name it wore
 *  (a Top up that became "Hide top up" counts under both), sorted. */
const names = (list) => [...new Map(list.map((c) => [`${c.id}|${c.name}`, c.name])).values()].sort();
const collect = () => js(COLLECT);

/** One state: storage seeded on this origin with no app running, then a load. */
async function load({ nwc = true, signedIn = false, flag = null, ios = false, webln = false, streaming = false, extra = {} }) {
  await navigate(`${APP}/manifest.json`);
  const seed = {
    'e2e:flags': JSON.stringify({ nostr: signedIn, ios, webln }),
    'bmb:relays': JSON.stringify([RELAY]),
    [`bmb:streamed:${signedIn ? user.npub : 'guest'}`]: JSON.stringify([
      { ts: Date.now() - 3_600_000, sats: 120, podcastTitle: 'Homegrown Hits', episodeTitle: 'Episode 113', ok: true },
      { ts: Date.now() - 86_400_000, sats: 0, podcastTitle: 'Bowl After Bowl', ok: false, error: 'e2e' },
    ]),
  };
  if (nwc) seed['bmb:nwc_uri'] = URI;
  if (streaming) Object.assign(seed, { 'bmb:stream_on': '1', 'bmb:stream_receipts': '1' });
  Object.assign(seed, extra);
  if (signedIn) seed['bmb:npub'] = user.npub;
  if (signedIn && flag) seed[`bmb:nwc_backup:${user.npub}`] = flag;
  await js(`(() => { localStorage.clear(); sessionStorage.clear();
    const s = ${JSON.stringify(seed)}; for (const k in s) localStorage.setItem(k, s[k]); return 1; })()`);
  await navigate(`${APP}/`);
  if (signedIn) {
    t.ok('signed in from the saved account', await until(`[...document.querySelectorAll('button[aria-haspopup="menu"]')].some((b) => /^Account:/.test(b.getAttribute('aria-label') || ''))`, 45000));
  }
}

/** The header's ⚡ (a connected wallet). */
async function openWallet() {
  await until(`!!document.querySelector('button[aria-label="Manage Lightning wallet"]')`, 30000);
  await js(`document.querySelector('button[aria-label="Manage Lightning wallet"]').click(), 1`);
  return until(`${TOP} !== undefined`, 10000);
}

// The backup on Nostr, for the states that need one: `mine` is the event this
// device wrote (its flag names it), `other` one it did not write.
const NOW = Math.floor(Date.now() / 1000);
const mine = backupEvent(NOW - 600);
const newer = backupEvent(NOW - 60);
// Only the backup is replaced: the stub wallet's kind:13194 info event, which a
// new connection's probe reads, stays on the relay.
const putBackup = (e) => {
  for (const [id, ev] of relay.events) if (ev.kind === 30078) relay.events.delete(id);
  if (e) relay.events.set(e.id, e);
};

/** Opens the wallet on the state's connected card. WebLN is enabled per page
 *  load, by its picker row, and has no balance chip to press afterwards. */
async function openFor(opts) {
  if (!opts.webln) return openWallet();
  await js(`[...document.querySelectorAll('button[aria-haspopup="menu"]')].find((b) => /sign in/i.test(b.textContent ?? ''))?.click(), 1`);
  await until(`[...document.querySelectorAll('[role="menuitem"]')].some((b) => /connect wallet/i.test(b.textContent ?? ''))`, 5000);
  await js(`[...document.querySelectorAll('[role="menuitem"]')].find((b) => /connect wallet/i.test(b.textContent ?? ''))?.click(), 1`);
  await until(`${TOP} !== undefined`, 10000);
  await js(`[...${TOP}.querySelectorAll('button')].find((b) => /webln/i.test(b.textContent ?? ''))?.click(), 1`);
  await until(`document.querySelectorAll('[role="dialog"]').length === 0`, 10000);
  // Signed out with WebLN only, the header offers the wallet as a plain button.
  await js(`(document.querySelector('button[aria-label="Manage Lightning wallet"]')
    ?? [...document.querySelectorAll('button')].find((b) => /wallet/i.test(b.textContent ?? '') || /wallet/i.test(b.getAttribute('aria-label') ?? '')))?.click(), 1`);
  return until(`${TOP} !== undefined`, 10000);
}

const ONLY = process.env.ONLY ?? null;
const STATES = [
  { name: 'nwc signed out, streaming on, receipts on', opts: { streaming: true } },
  { name: 'nwc signed in, no backup', opts: { signedIn: true }, backup: null },
  { name: 'nwc signed in, backup is this connection', opts: { signedIn: true, flag: `${mine.id}@${mine.created_at}` }, backup: mine },
  { name: 'nwc signed in, backup is a newer connection', opts: { signedIn: true, flag: `${mine.id}@${mine.created_at}` }, backup: newer },
  { name: 'nwc signed in, a backup this device did not make', opts: { signedIn: true }, backup: mine },
  { name: 'nwc signed in, flag on, no backup now', opts: { signedIn: true, flag: `${mine.id}@${mine.created_at}` }, backup: null },
  { name: 'webln', opts: { nwc: false, webln: true } },
  { name: 'nwc in the iOS app', opts: { ios: true } },
  // Two more for the row VALUES only (not in the baseline): long values must fit
  // a phone, and "off" must say when shows stream under a global off.
  { name: 'nwc signed out, saved amounts, streaming per track', opts: { extra: {
    'bmb:boost_default': '21000', 'bmb:boost_all_default': '1000', 'bmb:zap_default': '2100',
    'bmb:stream_on': '1', 'bmb:stream_mode': 'track', 'bmb:stream_amount': '250',
  } }, rows: { streaming: 'on · 250 sats/track', amounts: 'Boost 21,000 · All 1,000 · Zap 2,100' } },
  { name: 'nwc signed out, streaming off, two shows on', opts: { extra: {
    'bmb:stream_on:show-a': '1', 'bmb:stream_on:show-b': '1',
  } }, rows: { streaming: 'off · 2 shows on' } },
];

if (BASELINE) {
  const dump = {};
  for (const s of STATES) {
    section(s.name);
    if ('backup' in s) putBackup(s.backup);
    await load(s.opts);
    await openFor(s.opts);
    await wait(4000); // the card's reads (methods, budget, the backup head) answer
    dump[s.name] = names(await collect());
    console.log(JSON.stringify(dump[s.name], null, 1));
  }
  console.log('\nBASELINE ' + JSON.stringify(dump));
  walletWs.close();
  await relay.close();
  await exit(0);
}

// The receipts and totals switches are parked unless the app was built with
// NEXT_PUBLIC_STREAM_RECEIPTS=1: the pin drops them, and a parked app must not show them.
const RECEIPTS = process.env.RECEIPTS === '1';
const PARKED = RECEIPTS ? [] : ['switch Public record of my streaming payments', 'switch Also publish a total per show or album'];

// --- The pin -------------------------------------------------------------------------
// What the old connected view showed, per state: `BASELINE=1` against origin/main
// (f23ac5bc), 2026-12-05. A control may be ADDED; none may go missing.
// 2026-12-06: the receipts and totals switches are named by their own titles
// (all three switches said "Streaming payments" until then). Same controls,
// right names: the second and third entries of each run were those two.
const EXPECTED = {
  "nwc signed out, streaming on, receipts on": [
    "button Close",
    "button Disconnect",
    "button Streamed (#) \u00b7 # sats",
    "button Switch wallet \u2192",
    "button \u2193 Top up",
    "input:checkbox Encrypt & back up this connection to NostrSign in with Nostr to enable.",
    "input:text Boost",
    "input:text Boost all, per track",
    "input:text Sats per minute",
    "input:text Zap",
    "select Streaming unit",
    "switch Streaming payments",
    "switch Public record of my streaming payments",
    "switch Also publish a total per show or album",
  ],
  "nwc signed in, no backup": [
    "button Close",
    "button Disconnect",
    "button Streamed (#) \u00b7 # sats",
    "button Switch wallet \u2192",
    "button \u2193 Top up",
    "input:checkbox Encrypt & back up this connection to NostrRestores automatically when you sign in on another device. Removed from Nostr if you turn this off or disconnect.",
    "input:text Boost",
    "input:text Boost all, per track",
    "input:text Sats per minute",
    "input:text Zap",
    "select Streaming unit",
    "switch Streaming payments",
    "switch Public record of my streaming payments",
  ],
  "nwc signed in, backup is this connection": [
    "button Close",
    "button Disconnect",
    "button Streamed (#) \u00b7 # sats",
    "button Switch wallet \u2192",
    "button \u2193 Top up",
    "button \u21bb Back up again",
    "input:checkbox Encrypt & back up this connection to NostrRestores automatically when you sign in on another device. Removed from Nostr if you turn this off or disconnect.",
    "input:text Boost",
    "input:text Boost all, per track",
    "input:text Sats per minute",
    "input:text Zap",
    "select Streaming unit",
    "switch Streaming payments",
    "switch Public record of my streaming payments",
  ],
  "nwc signed in, backup is a newer connection": [
    "button Close",
    "button Disconnect",
    "button Streamed (#) \u00b7 # sats",
    "button Switch wallet \u2192",
    "button \u2193 Top up",
    "button \u21bb Back up again",
    "input:checkbox Encrypt & back up this connection to NostrRestores automatically when you sign in on another device. Removed from Nostr if you turn this off or disconnect.",
    "input:text Boost",
    "input:text Boost all, per track",
    "input:text Sats per minute",
    "input:text Zap",
    "select Streaming unit",
    "switch Streaming payments",
    "switch Public record of my streaming payments",
  ],
  "nwc signed in, a backup this device did not make": [
    "button Close",
    "button Disconnect",
    "button Streamed (#) \u00b7 # sats",
    "button Switch wallet \u2192",
    "button \u2193 Top up",
    "button \u21a9 Use the backup instead",
    "input:checkbox Encrypt & back up this connection to NostrRestores automatically when you sign in on another device. Removed from Nostr if you turn this off or disconnect.",
    "input:text Boost",
    "input:text Boost all, per track",
    "input:text Sats per minute",
    "input:text Zap",
    "select Streaming unit",
    "switch Streaming payments",
    "switch Public record of my streaming payments",
  ],
  "nwc signed in, flag on, no backup now": [
    "button Close",
    "button Disconnect",
    "button Streamed (#) \u00b7 # sats",
    "button Switch wallet \u2192",
    "button \u2193 Top up",
    "button \u21bb Back up again",
    "input:checkbox Encrypt & back up this connection to NostrRestores automatically when you sign in on another device. Removed from Nostr if you turn this off or disconnect.",
    "input:text Boost",
    "input:text Boost all, per track",
    "input:text Sats per minute",
    "input:text Zap",
    "select Streaming unit",
    "switch Streaming payments",
    "switch Public record of my streaming payments",
  ],
  "webln": [
    "button Close",
    "button Disconnect",
    "button Streamed (#) \u00b7 # sats",
    "button Switch wallet \u2192",
    "input:text Boost",
    "input:text Boost all, per track",
    "input:text Sats per minute",
    "input:text Zap",
    "select Streaming unit",
    "switch Streaming payments",
    "switch Public record of my streaming payments",
  ],
  "nwc in the iOS app": [
    "button Close",
    "button Disconnect",
    "button Streamed (#) \u00b7 # sats",
    "button \u2193 Top up",
    "input:checkbox Encrypt & back up this connection to NostrSign in with Nostr to enable.",
    "input:text Boost",
    "input:text Boost all, per track",
    "input:text Sats per minute",
    "input:text Zap",
    "select Streaming unit",
    "switch Streaming payments",
    "switch Public record of my streaming payments",
  ],
};

/** A real press at the element's centre: an element with no box cannot be pressed,
 *  which is the point (a JS `.click()` fires on a `display: none` button). */
async function press(sel) {
  const at = await js(`(() => {
    const el = ${TOP}?.querySelector(${JSON.stringify(sel)}); if (!el) return null;
    el.scrollIntoView({ block: 'center' });
    const r = el.getBoundingClientRect(); if (!r.width || !r.height) return null;
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
  })()`);
  if (!at) return false;
  await wait(150);
  for (const type of ['mousePressed', 'mouseReleased']) {
    await send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'left', clickCount: 1 });
  }
  return true;
}
/** The selector of the first button in the top dialog whose text matches. */
async function buttonByText(re) {
  return js(`(() => { const b = [...${TOP}.querySelectorAll('button')].find((x) => ${re}.test(x.textContent ?? ''));
    if (!b) return null; b.dataset.e2ePick = String(Date.now()); return '[data-e2e-pick="' + b.dataset.e2ePick + '"]'; })()`);
}
const display = (sel) => js(`(() => { const el = ${TOP}?.querySelector(${JSON.stringify(sel)}); return el ? getComputedStyle(el).display : null; })()`);
const hasBox = (re) => js(`[...${TOP}.querySelectorAll('button')].some((b) => ${re}.test(b.textContent ?? '') && b.getClientRects().length > 0)`);
const rowValue = (key) => js(`${TOP}?.querySelector('[data-wallet-row="${key}"] [data-row-value]')?.textContent ?? null`);
const backupLine = () => js(`(() => { const p = ${TOP}?.querySelector('[data-card-part="settings"]'); if (!p) return null;
  const d = [...p.querySelectorAll('div')].find((x) => /backup on Nostr|own connection/.test(x.textContent ?? '') && !x.querySelector('div'));
  return d ? d.textContent : null; })()`);
const ROWS = ['streaming', 'amounts', 'streamed', 'settings'];
async function shot(stateName, screen) {
  if (!SHOTS) return;
  await wait(300);
  const { data } = (await send('Page.captureScreenshot', { format: 'png' })).result;
  const slug = stateName.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase();
  writeFileSync(join(SHOTS, `${slug}-${screen}-${MOBILE ? 'phone' : 'desktop'}.png`), Buffer.from(data, 'base64'));
}

for (const s of STATES.filter((x) => !ONLY || x.name.includes(ONLY))) {
  section(`${s.name}${MOBILE ? ' (phone emulation)' : ''}`);
  if ('backup' in s) putBackup(s.backup);
  await load(s.opts);
  t.ok('the wallet opens on its first screen, with four rows', await openFor(s.opts)
    && await until(`${TOP}?.querySelectorAll('[data-wallet-row]').length === 4`, 15000));
  await wait(4000); // the card's reads (methods, budget, the backup head) answer
  const seenAll = [...await collect()];
  await shot(s.name, 'main');

  // The halves: on the first screen the settings half has no box, and a
  // Disconnect there cannot be pressed.
  t.equal('first screen: the settings half of the card is display: none', await display('[data-card-part="settings"]'), 'none');
  t.ok('first screen: Disconnect has no box', !(await hasBox('/^\\s*Disconnect\\s*$/')));

  // The card is mounted once: a Top up opened here survives a visit to settings.
  const nwc = s.opts.nwc !== false;
  let typed = false;
  if (nwc) {
    const topUp = await buttonByText('/Top up/');
    t.ok('first screen: Top up opens its panel', !!topUp && await press(topUp) && await until(`!!${TOP}.querySelector('input[aria-label="Amount in sats"]')`, 5000));
    await js(`${TOP}.querySelector('input[aria-label="Amount in sats"]').focus(), 1`);
    await send('Input.insertText', { text: '777' });
    typed = await until(`${TOP}.querySelector('input[aria-label="Amount in sats"]').value === '777'`, 3000);
    seenAll.push(...await collect());
  }

  for (const key of ROWS) {
    t.ok(`${key}: the row opens its screen`, await press(`[data-wallet-row="${key}"]`)
      && await until(`!!${TOP}.querySelector('[data-wallet-back]') && !${TOP}.querySelector('[data-wallet-row]')`, 5000));
    t.ok(`${key}: "← Wallet" has the focus`, await until(`document.activeElement?.hasAttribute('data-wallet-back') === true`, 2000));
    if (key === 'settings') {
      t.equal('settings: the first-screen half of the card is display: none', await display('[data-card-part="main"]'), 'none');
      t.ok('settings: Disconnect is on screen', await hasBox('/^\\s*(Disconnect|Working…)\\s*$/'));
    } else {
      t.equal(`${key}: the whole card is hidden`, await display('[data-card-part="settings"]') === 'none' && await display('[data-card-part="main"]') === 'none', true);
    }
    if (key === 'amounts') {
      // A wallet notify while a field is half typed: the screen and the typed
      // text stay (useWalletChange keeps the same view object while connected).
      // Reached through the dev build's webpack runtime, as e2e:extrecheck does.
      const field = `[...${TOP}.querySelectorAll('label')].find((l) => l.textContent.trim() === 'Boost')?.control`;
      const before = await js(`(${field})?.value ?? ''`);
      await js(`(() => { const f = ${field}; f.focus(); f.select(); return 1; })()`);
      await send('Input.insertText', { text: '4321' });
      const fired = await js(`(() => { try { let req = null; self.webpackChunk_N_E.push([[Symbol('e2e')], {}, (r) => { req = r; }]);
        const k = Object.keys(req.c).find((x) => /lib\\/v4v\\/nwc-state\\.ts$/.test(x)); if (!k) return false;
        req.c[k].exports.notifyNwc(); return true; } catch { return false; } })()`);
      if (fired) {
        await wait(500);
        t.ok('amounts: a wallet notify keeps the screen and the half-typed field',
          await js(`!!${TOP}.querySelector('[data-wallet-back]') && (${field})?.value === '4321' && document.activeElement === (${field})`));
      } else {
        console.log('  skip amounts: a wallet notify (no dev webpack runtime: a production build)');
      }
      // Put the first value back before the field blurs (a blur commits it;
      // blank clears the saved default), so nothing changes.
      await js(`(() => { const f = ${field}; f.focus(); f.select(); return 1; })()`);
      if (before) await send('Input.insertText', { text: before });
      else {
        for (const type of ['keyDown', 'keyUp']) {
          await send('Input.dispatchKeyEvent', { type, key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 });
        }
      }
    }
    if (key === 'streamed') {
      t.ok('streamed: the log is open, with its two entries', await until(`/Homegrown Hits/.test(${TOP}.textContent) && /Bowl After Bowl/.test(${TOP}.textContent)`, 3000));
    }
    seenAll.push(...await collect());
    await shot(s.name, key);
    t.ok(`${key}: "← Wallet" goes back`, await press('[data-wallet-back]') && await until(`${TOP}?.querySelectorAll('[data-wallet-row]').length === 4`, 5000));
    t.ok(`${key}: the focus is back on its row`, await until(`document.activeElement?.dataset?.walletRow === '${key}'`, 2000));
  }
  if (nwc) {
    t.ok('the card was not remounted: the Top up is still open, still holding 777', typed
      && await js(`${TOP}.querySelector('input[aria-label="Amount in sats"]')?.value === '777'`));
  }

  // No control went away.
  if (EXPECTED[s.name]) {
    const have = names(seenAll);
    const missing = EXPECTED[s.name].filter((n) => !PARKED.includes(n));
    for (const n of have) { const i = missing.indexOf(n); if (i >= 0) missing.splice(i, 1); }
    t.equal('every control of the old view is on some screen', missing, []);
    if (!RECEIPTS) t.ok('parked: no receipts switch on any screen', !have.some((n) => PARKED.includes(n)));
  }

  // The rows say what their screens say.
  t.ok('the Streamed row counts the log, in the first render after a return', /^2 · 120 sats$/.test(await rowValue('streamed') ?? ''), await rowValue('streamed'));
  t.equal('the Default amounts row says what each surface opens with', await rowValue('amounts'), s.rows?.amounts ?? 'Boost — · All 100 · Zap 100');
  t.equal('the Streaming row says what the switch says', await rowValue('streaming'), s.rows?.streaming ?? (s.opts.streaming ? 'on · 10 sats/min' : 'off'));
  if (s.opts.signedIn) {
    await press('[data-wallet-row="settings"]');
    await until(`!!${TOP}.querySelector('[data-wallet-back]')`, 5000);
    const line = await backupLine();
    await press('[data-wallet-back]');
    await until(`${TOP}?.querySelectorAll('[data-wallet-row]').length === 4`, 5000);
    const v = await rowValue('settings');
    const ok = /^✓ The backup on Nostr is this connection/.test(line ?? '');
    t.ok(`the Wallet settings row: ${ok ? '"backed up ✓", as settings says' : line ? 'a warning mark, as settings warns' : 'no value, as settings says nothing'}`,
      ok ? v === 'backed up ✓' : line ? v === '⚠ check the backup' : v === null, `row: ${v} · settings: ${line}`);
  } else {
    t.equal('the Wallet settings row claims nothing signed out', await rowValue('settings'), null);
  }

  if (MOBILE) {
    const fit = await js(`(() => { const d = ${TOP}; const pane = [...d.querySelectorAll('*')].find((x) => getComputedStyle(x).overflowY === 'auto' || getComputedStyle(x).overflowY === 'scroll') ?? d;
      return { doc: document.documentElement.scrollWidth <= document.documentElement.clientWidth, pane: pane.scrollWidth <= pane.clientWidth };
    })()`);
    t.ok('phone: nothing overflows sideways', fit.doc && fit.pane, JSON.stringify(fit));
    const small = await js(`[...${TOP}.querySelectorAll('[data-wallet-row]')].map((r) => r.getBoundingClientRect()).filter((r) => r.height < 44 || r.width < 24).length`);
    t.equal('phone: every row is at least 44px tall', small, 0);
    // The narrowest phone: no row value is cut or pushes the row wider.
    await send('Emulation.setDeviceMetricsOverride', { width: 320, height: 568, deviceScaleFactor: 3, mobile: true });
    await wait(400);
    const narrow = await js(`(() => { const de = document.documentElement;
      const rows = [...${TOP}.querySelectorAll('[data-wallet-row]')].filter((r) => r.scrollWidth > r.clientWidth || [...r.children].some((c) => c.scrollWidth > c.clientWidth + 1)).map((r) => r.dataset.walletRow);
      return JSON.stringify({ page: de.scrollWidth - de.clientWidth, rows }); })()`);
    t.equal('320 x 568: nothing overflows, and every row value fits', narrow, JSON.stringify({ page: 0, rows: [] }));
    await shot(s.name, 'main-320');
    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
    await wait(300);
  }
}

// A Disconnect from Wallet settings, then a new connection: the first screen.
section('Disconnect from Wallet settings, connect again: the first screen');
await load({});
await openWallet();
await until(`${TOP}?.querySelectorAll('[data-wallet-row]').length === 4`, 15000);
await press('[data-wallet-row="settings"]');
await until(`!!${TOP}.querySelector('[data-wallet-back]')`, 5000);
const disc = await buttonByText('/^\\s*Disconnect\\s*$/');
t.ok('Disconnect is pressed', !!disc && await press(disc));
t.ok('the picker comes back', await until(`!${TOP}?.querySelector('[data-card-part]') && /NWC/.test(${TOP}?.textContent ?? '')`, 10000));
await js(`[...${TOP}.querySelectorAll('button')].find((b) => /^\\s*⚡ NWC/.test(b.textContent ?? ''))?.click(), 1`);
await until(`!!${TOP}.querySelector('input[aria-label^="NWC connection string"]')`, 5000);
await js(`${TOP}.querySelector('input[aria-label^="NWC connection string"]').focus(), 1`);
await send('Input.insertText', { text: URI });
const connectBtn = await buttonByText('/^\\s*Connect\\s*$/');
await press(connectBtn);
t.ok('the connect closes the window', await until(`document.querySelectorAll('[role="dialog"]').length === 0`, 20000),
  await js(`${TOP}?.textContent?.slice(0, 400) ?? ''`));
await openWallet();
t.ok('opening it again shows the first screen, not settings',
  await until(`${TOP}?.querySelectorAll('[data-wallet-row]').length === 4 && !${TOP}.querySelector('[data-wallet-back]')`, 15000));

t.equal('no payment was asked of the NWC wallet', paid, []);

walletWs.close();
await relay.close();
console.log(`\n${t.count} checks, ${t.fails} failed`);
if (t.fails === 0) console.log('all end-to-end checks passed — nothing left this machine');
await exit(t.fails ? 1 : 0);
