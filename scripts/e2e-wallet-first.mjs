// BOOST with no wallet opens the wallet modal ON TOP of the boost modal, once
// per open — `useWalletFirst` (components/boost-modal/use-wallet-first.ts).
//
// Asked for on 2026-12-07 from an iPhone: "if my wallet's not connected and
// there's a boost option, if I just click boost, it takes me to the connect
// thing". The boost modal already carried "⚡ NO WALLET — CONNECT ONE", one
// press further in, and the owner had gone back to the home screen instead.
//
// What this drives, in a real browser (phone and desktop emulation):
//   1. Mini-bar BOOST, no wallet, signed out: two dialogs, the wallet on top
//      (`elementFromPoint` lands in it), the boost modal under it.
//   2. The wallet dismissed by its ×: the boost modal stays, and the wallet
//      does not come back by itself.
//   3. A new BOOST asks again; the browser's back closes the wallet only.
//   4. Connecting a stub NWC wallet from that wallet modal: it closes onto the
//      boost modal, which now names the wallet and its balance. Send is NEVER
//      pressed, and the stub counts every pay request (must stay 0).
//   5. With a wallet: BOOST opens the boost modal alone.
//   6. Desktop, the fullscreen player's BOOST: the same stack, and closing
//      both leaves the player open.
//   7. "Boost all N tracks" (`<BoostAllModal>`): the same stack, and its
//      "⚡ NO WALLET — CONNECT ONE" button (was a sentence pointing at the
//      header) opens the wallet again.
//   8. The show page's BOOST, phone and desktop: × then CANCEL, Escape twice
//      and back twice each leave the tab on the show's own history entry.
//
// NOTHING LEAVES THE MACHINE FOR MONEY OR FOR NOSTR. The wallet is a stub on
// `local-relay.mjs`; `bmb:share_nostr` is seeded off and both site-signing
// routes are blocked (the run fails if either is asked). Feeds are read from
// the real network through the dev server (GET only); every enclosure is
// rewritten to a silent WAV served from inside the tab.
//
//   npm run dev -- -p 3047                      # in another terminal
//   APP_URL=http://127.0.0.1:3047 npm run e2e:walletfirst
//
// Not driven: `walletRestoring` (the skip while a wallet comes back on page
// load; it needs a real Spark or NWC restore behind a signer) and `<ZapDialog>`
// (signed in, a recipient with a Lightning address). Both call the same hook.

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { finalizeEvent, generateSecretKey, getPublicKey, nip19, nip44 } from 'nostr-tools';
import { createRelay } from './local-relay.mjs';
import { MINI_BAR, checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';

const APP = process.env.APP_URL ?? 'http://127.0.0.1:3000';
// Bowl After Bowl: a value block on every item.
const BOWL = '2d418249-453a-5714-8abc-5b657570b641';
// Two For Tunestr, "Open Range": a value block and track splits (Boost all).
const TUNESTR = 'fafd2bfc-98ac-5010-9fcb-7403abfd420a';
const TUNESTR_ITEM = 'f7cb78c5-c90b-4ace-a6a3-4b6ef01f9d9b';
const HOST = 'https://wallet-first.e2e.invalid/';

await requireApp(APP, `Nothing is serving ${APP}. Start it with \`npm run dev\` in another terminal.`);

/** Silent 8 kHz mono WAV: real audio, so the element plays. */
function wav(sec, rate = 8000) {
  const n = sec * rate;
  const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVE', 8); b.write('fmt ', 12);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  return b;
}
const WAV = wav(600);

// --- A stub NIP-47 wallet on a local relay -----------------------------------
const relay = createRelay({ port: 0, log: null });
const relayPort = await relay.ready;
const walletSk = generateSecretKey();
const walletPub = getPublicKey(walletSk);
const clientSk = generateSecretKey();
const clientPub = getPublicKey(clientSk);
const conversation = nip44.getConversationKey(walletSk, clientPub);
const wallet = { sats: 12345, payRequests: [] };
const METHODS = ['get_info', 'get_balance', 'pay_keysend', 'pay_invoice'];
const walletWs = new WebSocket(`ws://127.0.0.1:${relayPort}`);
const signAndSend = (tmpl) => walletWs.send(JSON.stringify(['EVENT', finalizeEvent({ created_at: Math.floor(Date.now() / 1000), ...tmpl }, walletSk)]));
walletWs.onmessage = (m) => {
  const msg = JSON.parse(m.data);
  if (msg[0] !== 'EVENT' || msg[1] !== 'wallet') return;
  const e = msg[2];
  const { method } = JSON.parse(nip44.decrypt(e.content, conversation));
  let body;
  if (method === 'get_info') body = { result_type: method, result: { methods: METHODS, alias: 'stub', pubkey: walletPub, network: 'mainnet', block_height: 1, block_hash: '00', color: '#000000' } };
  else if (method === 'get_balance') body = { result_type: method, result: { balance: wallet.sats * 1000 } };
  else {
    // Never answered with a preimage: a pay request here is a test failure.
    if (/^pay_/.test(method)) wallet.payRequests.push(method);
    body = { result_type: method, result: null, error: { code: 'NOT_IMPLEMENTED', message: `${method} is not stubbed` } };
  }
  signAndSend({ kind: 23195, tags: [['p', clientPub], ['e', e.id]], content: nip44.encrypt(JSON.stringify(body), conversation) });
};
await new Promise((resolve, reject) => { walletWs.onopen = resolve; walletWs.onerror = reject; });
walletWs.send(JSON.stringify(['REQ', 'wallet', { kinds: [23194], '#p': [walletPub] }]));
signAndSend({ kind: 13194, tags: [['encryption', 'nip44_v2']], content: METHODS.join(' ') });
const URI = `nostr+walletconnect://${walletPub}?relay=ws://127.0.0.1:${relayPort}&secret=${Buffer.from(clientSk).toString('hex')}`;

// --- The browser --------------------------------------------------------------
const { page } = await launchChrome({ name: `walletfirst-${process.env.CLAUDE_CODE_SESSION_ID ?? 'run'}`, autoplay: true });
const { send, js, until, on, tap, historyRoom } = page;
const t = checker();
const exceptions = [];
const signingAsked = [];
on((m) => {
  if (m.method === 'Runtime.exceptionThrown') {
    exceptions.push(m.params.exceptionDetails?.exception?.description ?? JSON.stringify(m.params.exceptionDetails));
  }
});
const shot = async (name) => {
  if (!process.env.SHOTS) return;
  const r = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(process.env.SHOTS, name), Buffer.from(r.result.data, 'base64'));
};

await send('Page.enable');
await send('Runtime.enable');
await send('Network.enable');
await send('Network.setBypassServiceWorker', { bypass: true });
await send('Fetch.enable', { patterns: [
  { urlPattern: '*/api/feed?*', requestStage: 'Response' },
  { urlPattern: `${HOST}*`, requestStage: 'Request' },
  { urlPattern: '*/api/nostr/site-sign*', requestStage: 'Request' },
  { urlPattern: '*/api/nostr/zap-receipt-sign*', requestStage: 'Request' },
] });
on(async (m) => {
  if (m.method !== 'Fetch.requestPaused') return;
  const { requestId, request, responseStatusCode, responseHeaders } = m.params;
  const fulfill = (body, code, headers) =>
    send('Fetch.fulfillRequest', { requestId, responseCode: code, responseHeaders: headers, body: Buffer.from(body).toString('base64') });
  try {
    if (/\/api\/nostr\/(site-sign|zap-receipt-sign)/.test(request.url)) {
      signingAsked.push(request.url);
      await send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });
      return;
    }
    if (request.url.startsWith(HOST)) {
      const range = /bytes=(\d+)-(\d*)/.exec(request.headers?.Range ?? request.headers?.range ?? '');
      const base = [
        { name: 'content-type', value: 'audio/wav' },
        { name: 'accept-ranges', value: 'bytes' },
        { name: 'access-control-allow-origin', value: '*' },
      ];
      if (range) {
        const start = Number(range[1]);
        const end = range[2] ? Math.min(Number(range[2]), WAV.length - 1) : WAV.length - 1;
        const part = WAV.subarray(start, end + 1);
        await fulfill(part, 206, [...base,
          { name: 'content-range', value: `bytes ${start}-${end}/${WAV.length}` },
          { name: 'content-length', value: String(part.length) }]);
      } else {
        await fulfill(WAV, 200, [...base, { name: 'content-length', value: String(WAV.length) }]);
      }
      return;
    }
    const r = await send('Fetch.getResponseBody', { requestId });
    const raw = r.result.base64Encoded ? Buffer.from(r.result.body, 'base64').toString('utf8') : r.result.body;
    const data = JSON.parse(raw);
    if (Array.isArray(data.episodes)) {
      data.episodes = data.episodes.map((e) => {
        const out = { ...e, enclosureUrl: `${HOST}${encodeURIComponent(String(e.id))}.wav`, enclosureType: 'audio/wav', enclosureLength: WAV.length };
        delete out.alternateEnclosures;
        return out;
      });
    }
    await fulfill(JSON.stringify(data), responseStatusCode,
      (responseHeaders ?? []).filter((h) => !/^content-(length|encoding)$/i.test(h.name)));
  } catch (e) {
    console.log(`  (interception of ${request.url} failed: ${e.message})`);
    await send('Fetch.continueRequest', { requestId }).catch(() => {});
  }
});

const phone = async () => {
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
  await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await send('Emulation.setSafeAreaInsetsOverride', { insets: { left: 0, right: 0, top: 59, bottom: 34 } });
};
const desktop = async () => {
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await send('Emulation.setTouchEmulationEnabled', { enabled: false });
  await send('Emulation.setSafeAreaInsetsOverride', { insets: {} });
};

/** A fresh page at `path`, storage cleared, then `seed`. Sharing to Nostr is off. */
async function go(path, seed = '') {
  await send('Page.navigate', { url: `${APP}/privacy` });
  await wait(800);
  await js(`(() => { localStorage.clear(); sessionStorage.clear(); localStorage.setItem('bmb:share_nostr', '0'); ${seed}; return 1; })()`);
  await send('Page.navigate', { url: `${APP}${path}` });
}
const playFirst = async () => {
  await until(`!!document.querySelector('li button[data-row-play][aria-label^="Play "]')`, 45000);
  await js(`[...document.querySelectorAll('li')]
    .find((li) => li.querySelector('button[data-row-play][aria-label^="Play "]') && !/PENDING|LIVE/.test(li.innerText))
    .querySelector('button[data-row-play][aria-label^="Play "]').click()`);
  return until(`(() => { const a = document.querySelector('${MINI_BAR} audio'); return !!a && a.src.startsWith(${JSON.stringify(HOST)}) && !a.paused; })()`, 15000);
};
const MINI_BOOST = `[...document.querySelectorAll('${MINI_BAR} button.btn-bolt')].at(-1)`;
const FULL_ROOT = `document.querySelector('button[aria-label="Close fullscreen player"]')?.closest('.z-50')`;
const FULL_BOOST = `[...(${FULL_ROOT}?.querySelectorAll('button.btn-bolt') ?? [])].find((b) => /BOOST/.test(b.textContent))`;
const fullOpen = `(() => { const c = document.querySelector('button[aria-label="Close fullscreen player"]'); return !!c && getComputedStyle(c).visibility === 'visible' && c.getBoundingClientRect().top >= 0 && c.getBoundingClientRect().top < innerHeight; })()`;

const DIALOGS = `[...document.querySelectorAll('[role="dialog"][aria-modal="true"]:not([data-fullscreen-player])')]`;
const dialogCount = () => js(`${DIALOGS}.length`);
const WALLET_STAMP = '⚡ LIGHTNING WALLET';
/** What is stacked, top last, and whether a tap in the middle of the screen lands in the top one. */
const stack = () => js(`(() => {
  const ds = ${DIALOGS};
  const kind = (d) => d.innerText.includes(${JSON.stringify(WALLET_STAMP)}) ? 'wallet'
    : /BOOST ALL TRACKS/.test(d.innerText) ? 'boostall'
    : /NO WALLET — CONNECT ONE|⚡ WALLET/.test(d.innerText) ? 'boost' : 'other';
  const top = ds.at(-1);
  const hit = top ? document.elementFromPoint(innerWidth / 2, innerHeight / 2) : null;
  return { kinds: ds.map(kind), topHit: !!(top && hit && top.contains(hit)) };
})()`);
const closeTop = async () => {
  const before = await dialogCount();
  await js(`${DIALOGS}.at(-1)?.querySelector('button[aria-label="Close"]')?.click()`);
  return until(`${DIALOGS}.length === ${before - 1}`, 5000);
};
const closeAll = async () => {
  for (let i = 0; i < 4 && (await dialogCount()) > 0; i++) await closeTop();
  return (await dialogCount()) === 0;
};
const stackIs = (want, ms = 8000) => until(`(() => {
  const ds = ${DIALOGS};
  const kind = (d) => d.innerText.includes(${JSON.stringify(WALLET_STAMP)}) ? 'wallet'
    : /BOOST ALL TRACKS/.test(d.innerText) ? 'boostall'
    : /NO WALLET — CONNECT ONE|⚡ WALLET/.test(d.innerText) ? 'boost' : 'other';
  return JSON.stringify(ds.map(kind)) === ${JSON.stringify(JSON.stringify(want))};
})()`, ms);
/** A React-controlled field takes a value only through the native setter. */
const typeInto = (sel, value) => js(`(() => {
  const el = ${sel};
  if (!el) return false;
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(value)});
  el.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
})()`);

// -----------------------------------------------------------------------------
console.log('\n1. Mini-bar BOOST with no wallet, signed out — 390x844');
// -----------------------------------------------------------------------------
await phone();
await go(`/?podcast=${BOWL}`);
t.ok('an episode plays', await playFirst());
t.ok('the mini-bar BOOST is open', await until(`(() => { const b = ${MINI_BOOST}; return !!b && !b.disabled; })()`, 20000));
await js(`${MINI_BOOST}.click()`);
t.ok('one press: the boost modal, and the wallet modal over it', await stackIs(['boost', 'wallet']), JSON.stringify(await stack()));
t.ok('a tap in the middle of the screen lands in the wallet modal', (await stack()).topHit);
t.ok('the wallet offers NWC', await js(`${DIALOGS}.at(-1).innerText.includes('NWC')`));
t.equal('no horizontal overflow', await js(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`), true);
await shot('wallet-first-phone.png');

// -----------------------------------------------------------------------------
console.log('\n2. The wallet dismissed by its ×');
// -----------------------------------------------------------------------------
t.ok('× closes the wallet only', await closeTop());
t.ok('the boost modal is still open, offering the wallet', await stackIs(['boost']));
t.ok('its button says there is no wallet', await js(`${DIALOGS}.at(-1).innerText.includes('NO WALLET — CONNECT ONE')`));
await wait(1500);
t.equal('the wallet does not come back by itself', await dialogCount(), 1);
await shot('wallet-first-dismissed-phone.png');
t.ok('the boost modal closes', await closeAll());

// -----------------------------------------------------------------------------
console.log('\n3. A new BOOST asks again; back closes the wallet only');
// -----------------------------------------------------------------------------
await js(`${MINI_BOOST}.click()`);
t.ok('the second open stacks the wallet again', await stackIs(['boost', 'wallet']), JSON.stringify(await stack()));
await js(`history.back()`);
t.ok('back closes the wallet, and the boost modal stays', await stackIs(['boost']), JSON.stringify(await stack()));
await wait(1200);
t.equal('and stays', JSON.stringify((await stack()).kinds), JSON.stringify(['boost']));
t.ok('the boost modal closes', await closeAll());

// -----------------------------------------------------------------------------
console.log('\n4. Connecting a (stub) wallet from that wallet modal');
// -----------------------------------------------------------------------------
await js(`${MINI_BOOST}.click()`);
t.ok('the wallet is on top', await stackIs(['boost', 'wallet']));
await js(`[...${DIALOGS}.at(-1).querySelectorAll('button')].find((b) => /^\\s*⚡?\\s*NWC/.test(b.innerText) || b.innerText.includes('Connect a Lightning wallet you already have')).click()`);
const NWC_FIELD = `${DIALOGS}.at(-1).querySelector('[aria-label="NWC connection string (nostr+walletconnect://)"]')`;
t.ok('the NWC form opens', await until(`!!(${NWC_FIELD})`, 8000));
t.ok('the connection string goes in', await typeInto(NWC_FIELD, URI));
await js(`[...${DIALOGS}.at(-1).querySelectorAll('button')].find((b) => /^connect$/i.test(b.innerText.trim())).click()`);
t.ok('the wallet connects and closes onto the boost modal', await stackIs(['boost'], 20000),
  JSON.stringify({ ...(await stack()), top: (await js(`${DIALOGS}.at(-1)?.innerText`))?.slice(0, 600), field: await js(`(${NWC_FIELD})?.value?.slice(0, 30)`) }));
t.ok('the boost modal now names the wallet', await until(`${DIALOGS}.at(-1).innerText.includes('⚡ WALLET') && !${DIALOGS}.at(-1).innerText.includes('NO WALLET')`, 10000));
t.ok('and shows its balance', await until(`${DIALOGS}.at(-1).innerText.includes('12,345')`, 15000));
await shot('wallet-first-connected-phone.png');
t.ok('the boost modal closes (Send never pressed)', await closeAll());

// -----------------------------------------------------------------------------
console.log('\n5. With a wallet, BOOST opens the boost modal alone');
// -----------------------------------------------------------------------------
await js(`${MINI_BOOST}.click()`);
t.ok('the boost modal opens', await stackIs(['boost']));
await wait(1500);
t.equal('no wallet modal over it', JSON.stringify((await stack()).kinds), JSON.stringify(['boost']));
t.ok('the boost modal closes', await closeAll());

// -----------------------------------------------------------------------------
console.log('\n6. Desktop: the fullscreen player\'s BOOST, no wallet');
// -----------------------------------------------------------------------------
await desktop();
await go(`/?podcast=${BOWL}`);
t.ok('an episode plays', await playFirst());
await js(`document.querySelector('${MINI_BAR} button[aria-label^="Open fullscreen player"]').click()`);
t.ok('the player opens', await until(fullOpen, 5000));
await wait(900);
t.ok('its BOOST is enabled', await until(`(() => { const b = ${FULL_BOOST}; return !!b && !b.disabled; })()`, 20000));
await js(`${FULL_BOOST}.click()`);
t.ok('the boost modal, and the wallet over it', await stackIs(['boost', 'wallet']), JSON.stringify(await stack()));
t.ok('a click in the middle lands in the wallet modal', (await stack()).topHit);
await shot('wallet-first-desktop.png');
t.ok('both close', await closeAll());
t.ok('the player is still open under them', await js(fullOpen));

// -----------------------------------------------------------------------------
console.log('\n7. "Boost all N tracks", no wallet — 390x844');
// -----------------------------------------------------------------------------
await phone();
await go(`/?podcast=${TUNESTR}&episode=${encodeURIComponent(TUNESTR_ITEM)}`);
const MORE = `document.querySelector('button[aria-label="More actions"]')`;
t.ok('the episode page has its ⋯', await until(`!!(${MORE})`, 45000));
await js(`${MORE}.click()`);
const BOOST_ALL = `[...(document.querySelector('[role="menu"]')?.querySelectorAll('[role="menuitem"]') ?? [])].find((b) => /Boost all \\d+ tracks/.test(b.innerText))`;
t.ok('the menu offers Boost all', await until(`!!(${BOOST_ALL})`, 8000));
await js(`(${BOOST_ALL}).click()`);
t.ok('Boost all, and the wallet over it', await stackIs(['boostall', 'wallet']), JSON.stringify(await stack()));
t.ok('× closes the wallet only', await closeTop());
const ALL_CONNECT = `[...${DIALOGS}.at(-1).querySelectorAll('button')].find((b) => /^⚡ NO WALLET — CONNECT ONE$/i.test(b.innerText.trim()))`;
t.ok('Boost all says so with a button, not a sentence about the header', await js(`!!(${ALL_CONNECT}) && !${DIALOGS}.at(-1).innerText.includes('top right')`));
const btn = await js(`(() => { const r = (${ALL_CONNECT}).getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height) }; })()`);
t.ok('the button is at least 24x24', btn.w >= 24 && btn.h >= 24, JSON.stringify(btn));
await shot('wallet-first-boostall-phone.png');
await js(`(${ALL_CONNECT}).click()`);
t.ok('the button opens the wallet over it', await stackIs(['boostall', 'wallet']), JSON.stringify(await stack()));
t.ok('both close', await closeAll());

// -----------------------------------------------------------------------------
console.log('\n7b. Amber, browser: a tap on NWC as the wallet appears is not consent to read the backup');
// -----------------------------------------------------------------------------
// The wallet now opens by itself, so the second tap of a double-tap on BOOST
// can land on a picker row. Under a signer that may not decrypt unattended,
// the NWC form reads the backup on mount only after a CHOSEN tap, and Amber
// shows that read in clear (PICK_SETTLE_MS, components/wallet-modal.tsx). No
// Amber exists here and none is asked: the read is a REQ for the NWC d-tag on
// the local relay, which holds no backup, so nothing is decrypted.
const amberNpub = nip19.npubEncode(getPublicKey(generateSecretKey()));
const nwcReqs = [];
const stopReqWatch = on((m) => {
  if (m.method === 'Network.webSocketFrameSent' && (m.params.response?.payloadData ?? '').includes('boostmebitch:wallet:nwc')) nwcReqs.push(1);
});
await phone();
await go(`/?podcast=${BOWL}`, `
  localStorage.setItem('bmb:relays', ${JSON.stringify(JSON.stringify([`ws://127.0.0.1:${relayPort}`]))});
  localStorage.setItem('bmb:npub', ${JSON.stringify(amberNpub)});
  localStorage.setItem('bmb:signer', 'amber')`);
t.ok('an episode plays', await playFirst());
await until(`(() => { const b = ${MINI_BOOST}; return !!b && !b.disabled; })()`, 20000);
await wait(2000);
nwcReqs.length = 0;
const NWC_ROW = `[...(${DIALOGS}.at(-1)?.querySelectorAll('button') ?? [])].find((b) => b.innerText.includes('Connect a Lightning wallet you already have'))`;
// BOOST, then the NWC row the moment it exists: one evaluation, so no CDP
// round trip sits between the wallet appearing and the tap.
const tapAfter = await js(`new Promise((done) => {
  ${MINI_BOOST}.click();
  const t0 = performance.now();
  const tick = () => {
    const row = ${NWC_ROW};
    if (row && ${DIALOGS}.length === 2) { row.click(); done(Math.round(performance.now() - t0)); }
    else if (performance.now() - t0 > 8000) done(null);
    else requestAnimationFrame(tick);
  };
  tick();
})`);
t.ok('the wallet stacked and the NWC row was tapped within 500 ms', tapAfter !== null && tapAfter < 500, String(tapAfter));
const WITHHELD = `(() => { const d = ${DIALOGS}.at(-1); return !!d && /read\\s+automatically/.test(d.innerText) && /Restore from Nostr backup/.test(d.innerText); })()`;
t.ok('the NWC form opens, saying the backup was not read', await until(`!!(${NWC_FIELD}) && ${WITHHELD}`, 8000),
  (await js(`${DIALOGS}.at(-1)?.innerText`))?.slice(0, 400));
await shot('wallet-first-amber-fasttap-phone.png');
await wait(3000);
t.equal('the fast tap read no backup (no signer request)', nwcReqs.length, 0);
// The same tap, made after the picker settled, is a choice: the read starts.
await js(`[...${DIALOGS}.at(-1).querySelectorAll('button')].find((b) => /back/i.test(b.innerText)).click()`);
await until(`!!(${NWC_ROW})`, 5000);
await wait(800);
await js(`(${NWC_ROW}).click()`);
t.ok('a settled tap opens the form with no note', await until(`!!(${NWC_FIELD}) && !${WITHHELD}`, 8000));
const readStarted = async () => {
  for (let i = 0; i < 40; i++) { if (nwcReqs.length > 0) return true; await wait(250); }
  return false;
};
t.ok('and reads the backup (so the check above measured something)', await readStarted());
stopReqWatch();
t.ok('both close', await closeAll());

// -----------------------------------------------------------------------------
console.log('\n8. Closing the two stacked sheets leaves the show where it was');
// -----------------------------------------------------------------------------
// The show page's BOOST, no wallet: the boost modal pushes one history entry and
// the wallet modal a second (components/use-modal-history.ts). However the two
// close — × then CANCEL, Escape twice, back twice — the tab must end on the show
// page's own entry, with the same entry behind it.
//
// A HIG check on 2026-12-10 reported this path landing one or two PAGES too
// far. It was the harness, not the app: that run reused one tab for 14 scripts
// (Chrome caps a tab at 50 entries) and clicked with `el.click()`, which carries
// no user activation. At the cap, Chrome prunes the oldest "skippable" entry to
// make room, and an entry the page pushed over without activation is skippable
// — so the wallet modal's push deleted the show's entry, and the app's correct
// `go(-1)` landed on the page before it. So these clicks carry a user gesture
// (`tap`, a real tap always does), and the check refuses to measure in a full
// tab (`historyRoom`). docs/testing.md, the 50-entry cap.
const pressEscape = async () => {
  for (const type of ['rawKeyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
};
const navHistory = async () => (await send('Page.getNavigationHistory')).result;
const stepBack = async () => {
  const h = await navHistory();
  await send('Page.navigateToHistoryEntry', { entryId: h.entries[h.currentIndex - 1].id });
};
const where = async () => {
  const h = await navHistory();
  return { index: h.currentIndex, url: h.entries[h.currentIndex]?.url, behind: h.entries[h.currentIndex - 1]?.url ?? null, entries: h.entries.length };
};
const SHOW_BOOST = `[...document.querySelectorAll('main button')].find((b) => b.textContent.trim() === 'BOOST' && !b.disabled)`;
const CANCEL = `[...(${DIALOGS}.at(-1)?.querySelectorAll('button') ?? [])].find((b) => /^cancel$/i.test(b.textContent.trim()))`;
const WAYS = {
  '× then CANCEL': [() => tap(`${DIALOGS}.at(-1)?.querySelector('button[aria-label="Close"]')`), () => tap(CANCEL)],
  'Escape, Escape': [pressEscape, pressEscape],
  'back, back': [stepBack, stepBack],
};
for (const [size, setSize] of [['390x844', phone], ['1280x800', desktop]]) {
  await setSize();
  await go(`/?podcast=${BOWL}`);
  t.ok(`${size}: the show page offers BOOST`, await until(`!!(${SHOW_BOOST})`, 45000));
  await wait(1500);
  const base = await where();
  t.ok(`${size}: the tab has room under Chrome's 50-entry cap (full, a click with no user activation prunes pages — docs/testing.md)`,
    (await historyRoom()) >= 6, JSON.stringify(base));
  for (const [way, [first, second]] of Object.entries(WAYS)) {
    await tap(SHOW_BOOST);
    t.ok(`${size}, ${way}: BOOST stacks the wallet over the boost modal`, await stackIs(['boost', 'wallet']), JSON.stringify(await stack()));
    await wait(500);
    t.equal(`${size}, ${way}: …two entries above the show`, (await where()).index, base.index + 2);
    await first();
    t.ok(`${size}, ${way}: the first close takes the wallet only`, await stackIs(['boost']), JSON.stringify(await stack()));
    await wait(800);
    await second();
    t.ok(`${size}, ${way}: the second close takes the boost modal`, await stackIs([]), JSON.stringify(await stack()));
    await wait(1200);
    const now = await where();
    t.equal(`${size}, ${way}: back on the show's own entry, the same entry behind it`,
      [now.index, now.url, now.behind], [base.index, base.url, base.behind]);
    t.ok(`${size}, ${way}: the show page is still up`, await until(`!!(${SHOW_BOOST})`, 5000));
  }
}

// -----------------------------------------------------------------------------
console.log('\n9. Nothing paid, nothing signed');
// -----------------------------------------------------------------------------
t.equal('the stub wallet got no pay request', wallet.payRequests, []);
t.equal('no site-signing route was asked', signingAsked, []);
t.equal('no uncaught exceptions', exceptions, []);

walletWs.close();
console.log(t.fails ? `\n${t.fails} of ${t.count} wallet-first check(s) FAILED.` : `\nAll ${t.count} wallet-first checks passed.`);
await exit(t.fails ? 1 : 0);
