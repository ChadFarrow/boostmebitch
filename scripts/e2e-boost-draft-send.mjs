// The kept boostagram draft (components/boost-modal/draft.ts) through a REAL
// send, against nothing but this machine. e2e:boostdraft pins the closes; this
// pins what a send does to the draft.
//
// Usage:
//   npm run dev                                   # in another terminal
//   APP_URL=http://127.0.0.1:3000 npm run e2e:boostdraftsend
//
// THE FAULT IT WAS WRITTEN AGAINST (review of #886, 2026-12-11). The first
// version cleared the draft from a render effect when a leg showed PAID. HIDE
// unmounts the sheet while the legs still go out, so that effect never ran:
// the next open showed the sent text beside an armed SEND, and one tap paid
// every recipient again and posted a second note. The draft now goes AT THE
// PRESS, in `go()`, and comes back only when no leg went out.
//
// What it pins, at 390px, signed in with a throwaway key:
//   1. Every leg refused with a definite answer: CLOSE, reopen, the text is back.
//   2. HIDE while a leg is still paying: the leg pays in the background, and
//      the reopened sheet is EMPTY.
//   3. A send that pays, with the sheet open: CLOSE, reopen, the sheet is empty.
//   4. Every leg refused (the text is kept), then RETRY, then HIDE while the
//      retried leg pays: the reopened sheet is EMPTY (review of #886, round 2:
//      RETRY shows HIDE again, so the first fix had the same hole there).
// Not pinned: a `?` leg (an NWC wallet that does not answer) — it counts as
// gone out, by the same `r.ok || r.indeterminate` test as a paid leg.
//
// NOTHING LEAVES THE MACHINE, as in e2e:notewording: Chrome resolves no host
// but this one, the note goes to a relay on a free local port, the key is made
// per run, `/api/item-value` is answered here with one NODE payee, and the
// wallet is a WebLN stand-in that moves nothing. The SERVER still reads Podcast
// Index for the show and the episode.

import { createRelay } from './local-relay.mjs';
import { SEEN_WHATS_NEW, checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { finalizeEvent, generateSecretKey, getPublicKey, nip04, nip19, nip44 } from 'nostr-tools';

const APP = process.env.APP_URL ?? 'http://127.0.0.1:3000';
const SHOW = 'fafd2bfc-98ac-5010-9fcb-7403abfd420a'; // Two For Tunestr (medium podcast)
const ITEM = 'f7cb78c5-c90b-4ace-a6a3-4b6ef01f9d9b'; // Open Range
const EPISODE = `${APP}/?podcast=${SHOW}&episode=${encodeURIComponent(ITEM)}`;

await requireApp(`${APP}/privacy`, `Nothing is serving ${APP}. Start it with \`npm run dev\` and pass APP_URL.`);
const t = checker();

const sk = generateSecretKey();
const pk = getPublicKey(sk);
const npub = nip19.npubEncode(pk);
const PORT = await createRelay({ port: 0, log: null, onEvent: () => {} }).ready;
const RELAYS = [`ws://127.0.0.1:${PORT}`];

const { page } = await launchChrome({
  name: 'boost-draft-send',
  args: ['--disable-gpu', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'],
});
const { send, js, until } = page;
const exceptions = [];
page.on((m) => {
  if (m.method === 'Runtime.exceptionThrown') exceptions.push((m.params.exceptionDetails?.exception?.description ?? 'exception').slice(0, 300));
});
await send('Page.enable');
await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });

const PAYEE = `02${getPublicKey(generateSecretKey())}`;
const ITEM_VALUE = {
  read: true,
  value: { type: 'lightning', method: 'keysend', suggested: '0.00000005000', recipients: [{ name: 'e2e payee', type: 'node', address: PAYEE, split: 100 }] },
  valueTimeSplits: [],
};
await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/item-value*', requestStage: 'Request' }] });
page.on(async (m) => {
  if (m.method !== 'Fetch.requestPaused') return;
  await send('Fetch.fulfillRequest', {
    requestId: m.params.requestId, responseCode: 200,
    responseHeaders: [{ name: 'content-type', value: 'application/json' }],
    body: Buffer.from(JSON.stringify(ITEM_VALUE)).toString('base64'),
  }).catch(() => {});
});

// `window.__mode`: 'fail' refuses every keysend, 'slow' pays after 4 s, 'ok'
// pays after 300 ms. Nothing moves either way.
await send('Page.addScriptToEvaluateOnNewDocument', { source: `
  window.__paid = []; window.__mode = 'ok';
  // The picked wallet: a present extension is no wallet until a press picks it
  // (Chad, 2026-12-17); without the pick the wallet modal opens over the sheet.
  try { localStorage.setItem('bmb:webln_picked', 'balance'); } catch {}
  ${SEEN_WHATS_NEW}
  window.webln = {
    enable: async () => {},
    isEnabled: async () => true,
    getInfo: async () => ({ node: { alias: 'e2e' }, methods: ['getInfo', 'getBalance', 'keysend'] }),
    getBalance: async () => ({ balance: 1000000 }),
    keysend: async (a) => {
      // A refusal the app reads as "nothing was sent" (explainPaymentError's
      // allowlist), so it offers RETRY on the leg — case 4 needs that.
      if (window.__mode === 'fail') throw new Error('e2e: WebLN provider not found');
      await new Promise((r) => setTimeout(r, window.__mode === 'slow' ? 4000 : 300));
      window.__paid.push({ at: Date.now(), amount: a.amount });
      return { preimage: '00'.repeat(32) };
    },
    sendPayment: async () => { throw new Error('e2e: keysend only'); },
    makeInvoice: async () => { throw new Error('e2e: keysend only'); },
  };
` });

// An extension signer (NIP-07) backed by the throwaway key, over a CDP binding.
const convo = nip44.v2.utils.getConversationKey(sk, pk);
await send('Runtime.addBinding', { name: 'bmbSigner' });
page.on(async (m) => {
  if (m.method !== 'Runtime.bindingCalled' || m.params.name !== 'bmbSigner') return;
  const { rid, fn, args } = JSON.parse(m.params.payload);
  let out, err = null;
  try {
    if (fn === 'getPublicKey') out = pk;
    else if (fn === 'signEvent') out = finalizeEvent(args[0], sk);
    else if (fn === 'nip44.encrypt') out = nip44.v2.encrypt(args[1], convo);
    else if (fn === 'nip44.decrypt') out = nip44.v2.decrypt(args[1], convo);
    else if (fn === 'nip04.encrypt') out = await nip04.encrypt(sk, args[0], args[1]);
    else if (fn === 'nip04.decrypt') out = await nip04.decrypt(sk, args[0], args[1]);
    else err = `no such method ${fn}`;
  } catch (e) { err = String(e?.message ?? e); }
  await js(`window.__bmbResolve(${JSON.stringify(rid)}, ${JSON.stringify({ out, err })})`);
});
await send('Page.addScriptToEvaluateOnNewDocument', { source: `
  (() => {
    const waiting = new Map(); let n = 0;
    window.__bmbResolve = (rid, r) => { const p = waiting.get(rid); waiting.delete(rid); r.err ? p.reject(new Error(r.err)) : p.resolve(r.out); };
    const call = (fn, ...args) => new Promise((resolve, reject) => {
      const rid = 'r' + (++n); waiting.set(rid, { resolve, reject });
      window.bmbSigner(JSON.stringify({ rid, fn, args }));
    });
    window.nostr = {
      getPublicKey: () => call('getPublicKey'),
      signEvent: (e) => call('signEvent', e),
      nip44: { encrypt: (p, t) => call('nip44.encrypt', p, t), decrypt: (p, c) => call('nip44.decrypt', p, c) },
      nip04: { encrypt: (p, t) => call('nip04.encrypt', p, t), decrypt: (p, c) => call('nip04.decrypt', p, c) },
    };
  })();
` });

const DIALOG = `document.querySelector('[role="dialog"][aria-modal="true"]:not([data-fullscreen-player])')`;
const FIELD = `${DIALOG}?.querySelector('input[inputmode="numeric"], input[type="number"]')`;
const TEXT = `${DIALOG}?.querySelector('textarea')`;
const buttonIn = (re) => `[...(${DIALOG}?.querySelectorAll('button') ?? [])].find((b) => ${re}.test(b.textContent.trim()))`;
const SEND = buttonIn(/^send [\d,]+ sats?$/i);
const BOOST_EPISODE = `document.querySelector('button[aria-label="Boost this episode"]')`;
const SESSION = `localStorage.clear();
  localStorage.setItem('bmb:relays', ${JSON.stringify(JSON.stringify(RELAYS))});
  localStorage.setItem('bmb:npub', ${JSON.stringify(npub)});
  localStorage.setItem('bmb:signer', 'nip07');
  localStorage.setItem('bmb:rail_pref', 'webln');`;

async function openPage() {
  await send('Page.navigate', { url: `${APP}/privacy` });
  await until('document.readyState === "complete"');
  await js(`(() => { ${SESSION} return 1; })()`);
  await send('Page.navigate', { url: EPISODE });
  await until('document.readyState === "complete"');
  const ok = await until(`!!(${BOOST_EPISODE})`, 60000);
  await until(`!!window.nostr && typeof window.nostr.signEvent === 'function'`, 20000);
  await wait(800);
  return ok;
}
async function openSheet() {
  await js(`${BOOST_EPISODE}?.click()`);
  return until(`!!(${TEXT}) && !!(${FIELD})`, 20000);
}
async function typeInto(sel, text) {
  await js(`(() => { const f = ${sel}; f.blur(); f.focus(); f.select(); return 1; })()`);
  await wait(50);
  await send('Input.insertText', { text });
  await wait(200);
}
async function pressSend() {
  await until(`!!(${SEND}) && !(${SEND}).disabled`, 20000);
  await js(`(${SEND}).click()`);
}
const closeAfterSend = async () => {
  await until(`!!(${buttonIn(/^close$/i)})`, 20000);
  await js(`(${buttonIn(/^close$/i)}).click()`);
  return until(`!(${DIALOG})`, 5000);
};
const textNow = () => js(`(${TEXT})?.value ?? null`);

console.log('\n1. Every leg refused: the text comes back');
t.ok('the episode page opens', await openPage());
await js(`window.__mode = 'fail'`);
t.ok('the boost sheet opens', await openSheet());
await typeInto(TEXT, 'Refused draft');
await typeInto(FIELD, '100');
await pressSend();
t.ok('...the send ends and the sheet offers CLOSE', await closeAfterSend());
t.equal('...nothing was paid', await js('window.__paid.length'), 0);
await openSheet();
t.equal('...the reopened sheet shows the text', await textNow(), 'Refused draft');
await js(`(${buttonIn(/^cancel$/i)})?.click()`);
await until(`!(${DIALOG})`, 5000);

console.log('\n2. HIDE while a leg is paying: the reopened sheet is empty');
t.ok('the episode page opens', await openPage());
await js(`window.__mode = 'slow'`);
await openSheet();
await typeInto(TEXT, 'Hidden draft');
await typeInto(FIELD, '100');
await pressSend();
t.ok('...HIDE shows while the leg is out', await until(`!!(${buttonIn(/^hide$/i)})`, 10000));
await js(`(${buttonIn(/^hide$/i)}).click()`);
t.ok('...HIDE closes the sheet', await until(`!(${DIALOG})`, 5000));
t.ok('...the leg still pays in the background', await until('window.__paid.length === 1', 15000));
await wait(1500);
await openSheet();
t.equal('...the reopened sheet is EMPTY, not the sent text', await textNow(), '');
await js(`(${buttonIn(/^cancel$/i)})?.click()`);
await until(`!(${DIALOG})`, 5000);

console.log('\n3. A paid send with the sheet open: the reopened sheet is empty');
t.ok('the episode page opens', await openPage());
await js(`window.__mode = 'ok'`);
await openSheet();
await typeInto(TEXT, 'Paid draft');
await typeInto(FIELD, '100');
await pressSend();
t.ok('...the leg pays', await until('window.__paid.length === 1', 15000));
t.ok('...the sheet offers CLOSE', await closeAfterSend());
await openSheet();
t.equal('...the reopened sheet is empty', await textNow(), '');

console.log('\n4. Refused, then RETRY, then HIDE while the retried leg pays: empty');
t.ok('the episode page opens', await openPage());
await js(`window.__mode = 'fail'`);
await openSheet();
await typeInto(TEXT, 'Retried draft');
await typeInto(FIELD, '100');
await pressSend();
const RETRY = buttonIn(/^retry \d+ unsent$/i);
t.ok('...every leg is refused and RETRY is offered', await until(`!!(${RETRY}) && !(${RETRY}).disabled`, 20000));
t.equal('...nothing was paid', await js('window.__paid.length'), 0);
await js(`window.__mode = 'slow'`);
await js(`(${RETRY}).click()`);
t.ok('...HIDE shows while the retried leg is out', await until(`!!(${buttonIn(/^hide$/i)})`, 10000));
await js(`(${buttonIn(/^hide$/i)}).click()`);
t.ok('...HIDE closes the sheet', await until(`!(${DIALOG})`, 5000));
t.ok('...the retried leg still pays in the background', await until('window.__paid.length === 1', 15000));
await wait(1500);
await openSheet();
t.equal('...the reopened sheet is EMPTY, not the sent text', await textNow(), '');

t.equal('no uncaught page errors', exceptions, []);
console.log(`\n${t.count - t.fails} of ${t.count} passed`);
await exit(t.fails ? 1 : 0);
