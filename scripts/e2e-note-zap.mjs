// e2e for ⚡ zap on a Nostr note card (components/nostr-note-card.tsx →
// `sendZap`, lib/v4v/zap.ts), up to the invoice and no further, in a real browser
// at 390 x 844 under CDP device emulation (mobile: true).
//
// Usage:
//   npm run dev -- -p 3127                                   # in another terminal
//   APP_URL=http://127.0.0.1:3127 npm run e2e:notezap
// APP_URL must name this machine (scripts/local-target.mjs).
//
// WHAT IT PINS. A zap request carries the recipient's LNURL-pay URL in its LUD-01
// bech32 form (`lnurl1…`), and every real Lightning address encodes past
// bech32's 90-character default: `sirtjthewrathful@getalby.com` is 100, Wallet of
// Satoshi 107, npub.cash 172. Until 2026-11-25 every such zap stopped in the
// dialog with "Length 100 exceeds limit 90" before it asked for an invoice. So
// BOTH authors here have a long address, and the script asserts that length
// itself: a short stub address (`maker@zap-stub.test` is 86) passes on the
// broken code.
//
//   1. An author with a long `lud16`: ⚡ zap opens the dialog, Send asks the
//      stub LNURL server for ONE invoice, the kind:9734 is signed by the viewer
//      with `e` the note and `p` the author, its `lnurl` tag equals the
//      callback's `lnurl` parameter AND the value computed here, and the stub
//      wallet is handed the invoice.
//   2. An author with only a long `lud06` (upper case, as LUD-01 writes it for a
//      QR code): the same, with the URL decoded from the lud06.
//   3. The zap never uses `/api/lnurl` (the server fallback): the stub server
//      answers with CORS, so the browser reads it directly. The /npub page itself
//      asks there once, for the key that signs the author's zap receipts
//      (lib/nostr/zap-signer.ts), so section 3 counts one request per page.
//   4. No wallet picked (the extension is present, but nobody pressed WebLN):
//      the dialog says "⚡ NO WALLET — CONNECT ONE" and Send stays off. That
//      button opens the wallet modal, its WebLN row picks the extension, and
//      Send arms. Nothing is asked for an invoice. The button is at least 24x24
//      (WCAG 2.5.8) and the page does not overflow at 390 px.
//   5. The signer DENIES the zap request: nothing is asked for an invoice,
//      nothing reaches the wallet, the dialog says so once in the quiet colour
//      ("Not sent: your signer did not sign the zap request …"), not as a red
//      failure, and Send arms again. One press asks the signer once.
//   6. The signer NEVER answers: Send reads "asking your signer…", Escape
//      closes the dialog, and the signature that arrives AFTER the close pays
//      nothing — no invoice request, no invoice to the wallet. 6b closes with
//      the × instead, which was live before too: before 2026-12-20 it left the
//      zap running, so a late approval paid a zap whose dialog was gone.
//      6c closes earlier, while the address is looked up: the signer is not
//      asked at all. 6d has no close: another page of the app comes under the
//      dialog, and it stays (components/pay-windows.tsx). The late signature pays,
//      and the dialog says so. A dialog that does go with its page pays nothing:
//      `e2e:playlistzap`, 1b.
//   7. A zap that is paid AFTER its dialog was closed does not close the dialog
//      that the reader opened next on the same note.
//
// E2E_SHOTS=<dir> also saves the dialog of 4, 5 and 6 at phone and desktop
// width, dark and light.
//
// NO SATS MOVE AND NOTHING REACHES A PUBLIC RELAY OR LNURL SERVER:
//   - every relay socket the page opens is redirected to a LOCAL relay, which
//     holds the two authors' kind:0 and one boost note each;
//   - the LNURL endpoints are a `.test` host answered by CDP Fetch interception,
//     and `/api/lnurl` is answered with the author's pay document and counted;
//   - the wallet is a stub `window.webln` that records the invoice it is handed
//     and pays nothing; the invoice is a stub string no node could pay;
//   - the viewer's favorites mode is `off`, so the signed-in page publishes
//     nothing, and the relays it would publish to are the local one anyway.
import { createRelay } from './local-relay.mjs';
import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { localAppUrl } from './local-target.mjs';
import { finalizeEvent, generateSecretKey, getPublicKey, nip19, verifyEvent } from 'nostr-tools';
import { bech32 } from '@scure/base';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';

// The newest "What's new" entry, marked seen, or its dialog (ui-batch) opens
// over the page and takes the presses. main has none.
const WHATS_NEW = new URL('../lib/whats-new.ts', import.meta.url);
const WHATS_NEW_ID = existsSync(WHATS_NEW) ? (/id: '([^']+)'/.exec(readFileSync(WHATS_NEW, 'utf8'))?.[1] ?? '') : '';
const APP = localAppUrl('http://127.0.0.1:3000');
await requireApp(APP, `Nothing is serving ${APP}. Start the dev server (see the top of this file).`);

// ---- keys, addresses, profiles ------------------------------------------------
const key = () => { const sk = generateSecretKey(); const pk = getPublicKey(sk); return { sk, pk, npub: nip19.npubEncode(pk) }; };
const viewer = key();
const lud16Author = key();
const lud06Author = key();
const STUB = 'zap-stub.test';
const LUD16_NAME = 'a-listener-with-a-long-lightning-name';
const LUD16 = `${LUD16_NAME}@${STUB}`;
const LUD16_URL = `https://${STUB}/.well-known/lnurlp/${LUD16_NAME}`;
const LUD06_URL = `https://${STUB}/lnurlp/an-older-profile-with-only-a-lud06?tag=payRequest`;
// Computed here with the unlimited encoder, NOT with the app's: an independent
// value, so the comparison below means something.
const lnurlOf = (url) => bech32.encode('lnurl', bech32.toWords(new TextEncoder().encode(url)), false);
const LUD16_LNURL = lnurlOf(LUD16_URL);
const LUD06 = lnurlOf(LUD06_URL).toUpperCase();

const relay = createRelay({ port: 0, log: null });
const PORT = await relay.ready;
const LIVE = `ws://127.0.0.1:${PORT}`;
const now = Math.floor(Date.now() / 1000);
const put = (k, kind, content, tags = []) => {
  const e = finalizeEvent({ kind, created_at: now - 60, tags, content }, k.sk);
  relay.events.set(e.id, e);
  return e;
};
put(lud16Author, 0, JSON.stringify({ name: 'longlud16', display_name: 'Long Lud16', lud16: LUD16 }));
put(lud06Author, 0, JSON.stringify({ name: 'longlud06', display_name: 'Long Lud06', lud06: LUD06 }));
// A boost note each, so `/npub/<npub>` lists it under "sent".
const boostTags = [['t', 'boostagram'], ['amount', '100000']];
const lud16Note = put(lud16Author, 1, 'e2e boost note for the long lud16 zap', boostTags);
const lud06Note = put(lud06Author, 1, 'e2e boost note for the long lud06 zap', boostTags);

// ---- the stub LNURL server -----------------------------------------------------
const callbacks = [];
// Section 6c: the address lookup waits on this until the test lets it go.
let lookupGate = null;
let lookups = 0;
const proxyHits = [];
const ZAPPER = getPublicKey(generateSecretKey());
const payRequest = (name) => ({
  tag: 'payRequest', callback: `https://${STUB}/cb/${name}`, minSendable: 1000, maxSendable: 100_000_000_000,
  metadata: JSON.stringify([['text/plain', `${name} e2e`]]), commentAllowed: 200,
  allowsNostr: true, nostrPubkey: ZAPPER,
});

// ---- the browser ----------------------------------------------------------------
const { page } = await launchChrome({ name: `notezap-${process.env.CLAUDE_CODE_SESSION_ID || 'local'}`, args: ['--disable-gpu'] });
const { send, js } = page;
await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
await send('Network.setCacheDisabled', { cacheDisabled: true });
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });

await send('Fetch.enable', { patterns: [
  { urlPattern: '*/api/lnurl*', requestStage: 'Request' },
  { urlPattern: `https://${STUB}/*`, requestStage: 'Request' },
] });
let npubPages = 0; // full loads of /npub/…: each asks once for the key of the zap receipts
page.on((m) => {
  if (m.method === 'Page.frameNavigated' && !m.params.frame.parentId && m.params.frame.url.includes('/npub/')) npubPages += 1;
});
page.on(async (m) => {
  if (m.method !== 'Fetch.requestPaused') return;
  const { requestId, request } = m.params;
  const u = new URL(request.url);
  let status = 200;
  let body;
  if (u.hostname === STUB) {
    if (u.pathname === `/.well-known/lnurlp/${LUD16_NAME}`) { lookups += 1; await lookupGate; body = payRequest('lud16'); }
    else if (u.pathname === '/lnurlp/an-older-profile-with-only-a-lud06') body = payRequest('lud06');
    else if (u.pathname.startsWith('/cb/')) {
      callbacks.push(request.url);
      const sats = Number(u.searchParams.get('amount')) / 1000;
      body = { pr: `lnbc${sats * 10}n1pe2estubinvoice`, routes: [] };
    } else { status = 404; body = { status: 'ERROR', reason: 'no such stub' }; }
  } else {
    // An answer with a key, so that the page does not ask again after 15 s.
    proxyHits.push(JSON.parse(request.postData ?? '{}').url);
    body = { status: 200, text: JSON.stringify(payRequest('proxy')) };
  }
  await send('Fetch.fulfillRequest', {
    requestId, responseCode: status,
    responseHeaders: [{ name: 'Content-Type', value: 'application/json' }, { name: 'Access-Control-Allow-Origin', value: '*' }],
    body: Buffer.from(JSON.stringify(body)).toString('base64'),
  });
});

// The signer: the viewer's key behind a NIP-07 `window.nostr`, signed in Node.
// `zapSign` (sections 5 and 6) changes what it does with a kind:9734 only:
// 'deny' rejects it as an extension does, 'hold' answers nothing until
// `releaseHeld()` signs it late.
let zapSign = 'sign';
const zapSignCalls = [];
const held = [];
const answer = (rid, r) => js(`window.__bmbResolve(${JSON.stringify(rid)}, ${JSON.stringify(r)})`).catch(() => {});
const releaseHeld = async () => {
  for (const { rid, tmpl } of held.splice(0)) await answer(rid, { out: finalizeEvent(tmpl, viewer.sk), err: null });
};
await send('Runtime.addBinding', { name: 'bmbSigner' });
page.on(async (m) => {
  if (m.method !== 'Runtime.bindingCalled' || m.params.name !== 'bmbSigner') return;
  const { rid, fn, args } = JSON.parse(m.params.payload);
  if (fn === 'signEvent' && args[0]?.kind === 9734) {
    zapSignCalls.push(zapSign);
    if (zapSign === 'deny') return answer(rid, { out: null, err: 'User rejected' });
    if (zapSign === 'hold') { held.push({ rid, tmpl: args[0] }); return; }
  }
  let out, err = null;
  try {
    if (fn === 'getPublicKey') out = viewer.pk;
    else if (fn === 'signEvent') out = finalizeEvent(args[0], viewer.sk);
    else err = `no such method ${fn}`;
  } catch (e) { err = String(e?.message ?? e); }
  await answer(rid, { out, err });
});
await send('Page.addScriptToEvaluateOnNewDocument', { source: `
  try { if (${JSON.stringify(WHATS_NEW_ID)}) localStorage.setItem('bmb:whats_new', ${JSON.stringify(WHATS_NEW_ID)}); } catch {}
  (() => {
    const waiting = new Map(); let n = 0;
    window.__bmbResolve = (rid, r) => { const p = waiting.get(rid); waiting.delete(rid); if (!p) return; r.err ? p.reject(new Error(r.err)) : p.resolve(r.out); };
    const call = (fn, ...args) => new Promise((resolve, reject) => {
      const rid = 'r' + (++n); waiting.set(rid, { resolve, reject });
      window.bmbSigner(JSON.stringify({ rid, fn, args }));
    });
    window.nostr = { getPublicKey: () => call('getPublicKey'), signEvent: (e) => call('signEvent', e) };
    // The stub wallet. It pays nothing: it records the invoice and hands back a
    // preimage, so the test ends at the invoice. It is the PICKED wallet
    // (\`bmb:webln_picked\`; a present extension is no wallet without a pick,
    // Chad 2026-12-17), except where section 4 sets 'e2e:unpicked'.
    window.__invoices = [];
    try { if (localStorage.getItem('e2e:unpicked') !== '1') localStorage.setItem('bmb:webln_picked', 'balance'); } catch {}
    window.webln = {
      enable: async () => {}, getInfo: async () => ({ node: { alias: 'e2e stub' } }), getBalance: async () => ({ balance: 0 }),
      sendPayment: async (pr) => { window.__invoices.push(pr); await window.__walletGate; return { preimage: 'ab'.repeat(32) }; },
    };
    // Every relay socket goes to the local relay. The dev server's own socket stays.
    const Real = window.WebSocket;
    function Redirected(url, protocols) {
      const u = String(url);
      const own = /^wss?:\\/\\/(localhost|127\\.0\\.0\\.1)(:\\d+)?\\/_next\\//.test(u);
      const target = own ? u : ${JSON.stringify(LIVE)};
      return protocols === undefined ? new Real(target) : new Real(target, protocols);
    }
    Redirected.prototype = Real.prototype;
    Object.assign(Redirected, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 });
    window.WebSocket = Redirected;
  })();
` });

const t = checker();
const waitFor = async (expr, ms = 20000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await js(`!!(${expr})`)) return true; await wait(250); }
  return false;
};
const zapDialog = `[...document.querySelectorAll('[role=dialog]')].find((d) => (document.getElementById(d.getAttribute('aria-labelledby'))?.textContent ?? '').includes('Zap '))`;
const ZAP_ACTION = `document.querySelector('article button[aria-label=Zap]')`;

await send('Page.navigate', { url: APP });
await wait(800);
await js(`(() => {
  localStorage.clear();
  localStorage.setItem('bmb:relays', ${JSON.stringify(JSON.stringify([LIVE]))});
  localStorage.setItem('bmb:npub', ${JSON.stringify(viewer.npub)});
  localStorage.setItem('bmb:signer', 'nip07');
  localStorage.setItem('bmb:fav_privacy:${viewer.npub}', 'off');
  return 1; })()`);

t.ok(`the lud16's LNURL is past bech32's 90-character default (${LUD16_LNURL.length})`, LUD16_LNURL.length > 90);
t.ok(`the lud06 is past it too (${LUD06.length})`, LUD06.length > 90);

const zapOnce = async (label, author, note, expectLnurl) => {
  console.log(`--- ${label} ---`);
  const before = callbacks.length;
  await send('Page.navigate', { url: `${APP}/npub/${author.npub}` });
  t.ok('the boost note shows, with ⚡ zap', await waitFor(ZAP_ACTION, 45000));
  t.ok('⚡ zap opens the dialog', (await js(`(() => { ${ZAP_ACTION}.click(); return 1; })()`)) && await waitFor(zapDialog, 8000));
  const sendBtn = `[...(${zapDialog}?.querySelectorAll('button') ?? [])].find((b) => b.textContent.trim() === 'Send 100 sats')`;
  t.ok('the dialog offers Send 100 sats', await waitFor(sendBtn, 8000), await js(`${zapDialog}?.innerText`));
  // Send is off for 0.7 s after it shows (the tap guard, lib/use-pay-arm.ts):
  // a press waits for it to arm, as a reader does.
  t.ok('Send arms', await waitFor(`${sendBtn} && !${sendBtn}.disabled`, 5000));
  await js(`${sendBtn}?.click()`);
  const done = await waitFor(`!${zapDialog} || /zapped/.test(${zapDialog}.innerText) || ${zapDialog}.querySelector('.text-red-400')`, 15000);
  const error = await js(`${zapDialog}?.querySelector('.text-red-400')?.textContent ?? null`);
  t.ok('the zap reaches the invoice with no error', done && !error, error ?? 'timed out');
  t.equal('ONE invoice request to the stub LNURL server', callbacks.length - before, 1);
  const cb = new URL(callbacks[before] ?? `https://${STUB}/none`);
  const zr = JSON.parse(cb.searchParams.get('nostr') ?? '{}');
  const tag = (n) => (zr.tags ?? []).filter((x) => x[0] === n).map((x) => x[1]);
  t.equal('the request is a kind:9734', zr.kind, 9734);
  t.ok('signed by the viewer, and the signature verifies', zr.pubkey === viewer.pk && verifyEvent(zr), zr.pubkey);
  t.equal('the e tag is the note', tag('e'), [note.id]);
  t.equal('the p tag is its author', tag('p'), [author.pk]);
  t.equal('the amount tag', tag('amount'), ['100000']);
  t.equal('the lnurl tag is the long LNURL, in full', tag('lnurl'), [expectLnurl]);
  t.equal('the callback\'s lnurl parameter agrees', cb.searchParams.get('lnurl'), expectLnurl);
  // `window.__invoices` is per page, and each section navigates afresh.
  t.equal('the stub wallet got the invoice, once', await js('window.__invoices'), ['lnbc1000n1pe2estubinvoice']);
};

await zapOnce('1. an author with a long lud16', lud16Author, lud16Note, LUD16_LNURL);
await zapOnce('2. an author with only a long lud06 (upper case)', lud06Author, lud06Note, LUD06.toLowerCase());
console.log('--- 3. the server fallback ---');
t.equal('/api/lnurl got one request per page, for the key of the zap receipts, and none for a zap', proxyHits, [
  `https://${STUB}/.well-known/lnurlp/${LUD16_NAME}`, LUD06_URL,
]);

console.log('--- 4. no wallet picked: Send stays off, and the dialog leads to the wallet ---');
{
  const before = callbacks.length;
  await js(`localStorage.setItem('e2e:unpicked', '1'); localStorage.removeItem('bmb:webln_picked'); 1`);
  await send('Page.navigate', { url: `${APP}/npub/${lud16Author.npub}` });
  t.ok('the boost note shows, with ⚡ zap', await waitFor(ZAP_ACTION, 45000));
  t.ok('⚡ zap opens the dialog', (await js(`(() => { ${ZAP_ACTION}.click(); return 1; })()`)) && await waitFor(zapDialog, 8000));
  const sendBtn = `[...(${zapDialog}?.querySelectorAll('button') ?? [])].find((b) => b.textContent.trim() === 'Send 100 sats')`;
  const noWallet = `[...(${zapDialog}?.querySelectorAll('button') ?? [])].find((b) => /no wallet/i.test(b.textContent))`;
  t.ok('the dialog says NO WALLET — CONNECT ONE', await waitFor(noWallet, 8000), await js(`${zapDialog}?.innerText`));
  await wait(1200);
  t.ok('Send stays off', await js(`!!${sendBtn} && ${sendBtn}.disabled`), await js(`${zapDialog}?.innerText`));
  const dim = Number(await js(`getComputedStyle(${sendBtn}).opacity`));
  t.ok('...and looks off (dimmed), not like a live button', dim < 0.6, `opacity ${dim}`);
  const box = JSON.parse(await js(`(() => { const r = ${noWallet}.getBoundingClientRect(); return JSON.stringify({ w: Math.round(r.width), h: Math.round(r.height) }); })()`));
  t.ok('the NO WALLET button is at least 24x24 (WCAG 2.5.8)', box.w >= 24 && box.h >= 24, JSON.stringify(box));
  const fit = JSON.parse(await js(`JSON.stringify({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth })`));
  t.ok('the page does not overflow at 390 px', fit.scroll <= fit.client, JSON.stringify(fit));
  await shots('zap-no-wallet');
  await js(`${noWallet}.click()`);
  const TOP = `[...document.querySelectorAll('[role=dialog]')].at(-1)`;
  t.ok('the button opens the wallet modal over the dialog', await waitFor(`document.querySelectorAll('[role=dialog]').length === 2`, 8000));
  t.ok('the wallet modal lists WebLN', await waitFor(`[...(${TOP}?.querySelectorAll('button') ?? [])].some((b) => /webln/i.test(b.textContent))`, 8000));
  await js(`[...(${TOP}?.querySelectorAll('button') ?? [])].find((b) => /webln/i.test(b.textContent)).click()`);
  t.ok('the WebLN row connects and closes the wallet modal; the zap dialog stays', await waitFor(`document.querySelectorAll('[role=dialog]').length === 1 && !!(${zapDialog})`, 8000),
    `dialogs: ${await js(`document.querySelectorAll('[role=dialog]').length`)}`);
  t.equal('the row stored the pick', await js(`localStorage.getItem('bmb:webln_picked')`), 'balance');
  t.ok('the NO WALLET button is gone', !(await js(`!!${noWallet}`)));
  t.ok('Send arms', await waitFor(`${sendBtn} && !${sendBtn}.disabled`, 5000));
  // .btn-bolt has `transition`: the opacity fades back over 150 ms.
  t.ok('...in full colour again', await waitFor(`getComputedStyle(${sendBtn}).opacity === '1'`, 2000),
    `opacity ${await js(`getComputedStyle(${sendBtn}).opacity`)}`);
  t.equal('nothing asked for an invoice', callbacks.length - before, 0);
  await js(`localStorage.removeItem('e2e:unpicked'); 1`);
}

/** E2E_SHOTS=<dir>: the page as it stands, at phone and desktop width, dark and light. */
async function shots(name) {
  const dir = process.env.E2E_SHOTS;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  for (const theme of ['dark', 'light']) {
    await js(`(() => { if (${JSON.stringify(theme)} === 'light') document.documentElement.setAttribute('data-theme', 'light'); else document.documentElement.removeAttribute('data-theme'); return 1; })()`);
    for (const [size, width, height, mobile] of [['phone', 390, 844, true], ['desktop', 1280, 800, false]]) {
      await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: mobile ? 3 : 1, mobile });
      await wait(500);
      const fit = JSON.parse(await js(`JSON.stringify({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth })`));
      t.ok(`${name} at ${size} width, ${theme}: no sideways scroll`, fit.scroll <= fit.client, JSON.stringify(fit));
      const { data } = (await send('Page.captureScreenshot', { format: 'png' })).result;
      writeFileSync(`${dir}/${name}-${size}${theme === 'light' ? '-light' : ''}.png`, Buffer.from(data, 'base64'));
    }
  }
  await js(`(() => { document.documentElement.removeAttribute('data-theme'); return 1; })()`);
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await wait(300);
}

const openZap = async () => {
  await send('Page.navigate', { url: `${APP}/npub/${lud16Author.npub}` });
  t.ok('the boost note shows, with ⚡ zap', await waitFor(ZAP_ACTION, 45000));
  // Two presses in a row, as a finger does when nothing shows at once.
  t.ok('⚡ zap opens the dialog', (await js(`(() => { const b = ${ZAP_ACTION}; b.click(); b.click(); return 1; })()`)) && await waitFor(zapDialog, 8000));
  const sendBtn = `[...(${zapDialog}?.querySelectorAll('button') ?? [])].find((b) => b.textContent.trim() === 'Send 100 sats')`;
  t.ok('Send arms', await waitFor(`${sendBtn} && !${sendBtn}.disabled`, 8000), await js(`${zapDialog}?.innerText`));
  t.equal('...in one dialog, for two presses', await js(`document.querySelectorAll('[role="dialog"]').length`), 1);
  return sendBtn;
};

console.log('--- 5. the signer DENIES the zap request ---');
{
  zapSign = 'deny';
  zapSignCalls.length = 0;
  const before = callbacks.length;
  const sendBtn = await openZap();
  await js(`${sendBtn}?.click()`);
  const NOT_SIGNED = `${zapDialog}?.querySelector('[data-zap-not-signed]')`;
  t.ok('the dialog says it was not sent', await waitFor(NOT_SIGNED, 10000), await js(`${zapDialog}?.innerText`));
  const said = await js(`${NOT_SIGNED}?.textContent ?? ''`);
  console.log(`        says: ${said}`);
  t.ok('...that the signer did not sign, in its words, and that nothing was paid',
    /did not sign the zap request/.test(said) && /User rejected/.test(said) && /nothing was paid/.test(said), said);
  t.ok('...in the quiet colour, with no red failure line', !(await js(`!!${zapDialog}?.querySelector('.text-red-400')`)));
  await shots('zap-denied');
  t.equal('nothing asked for an invoice', callbacks.length - before, 0);
  t.equal('nothing reached the wallet', await js('window.__invoices'), []);
  t.equal('one press asked the signer once', zapSignCalls.length, 1);
  t.ok('Send arms again', await waitFor(`${sendBtn} && !${sendBtn}.disabled`, 5000));
  await wait(3000);
  t.equal('...and nothing asked the signer again on its own', zapSignCalls.length, 1);
}

console.log('--- 6. the signer NEVER answers: the dialog closes, a late signature pays nothing ---');
{
  zapSign = 'hold';
  zapSignCalls.length = 0;
  const before = callbacks.length;
  const sendBtn = await openZap();
  await js(`${sendBtn}?.click()`);
  const asking = `[...(${zapDialog}?.querySelectorAll('button') ?? [])].find((b) => b.textContent.trim() === 'asking your signer…')`;
  t.ok('Send reads "asking your signer…"', await waitFor(asking, 8000), await js(`${zapDialog}?.innerText`));
  t.equal('...and a screen reader is told the same', await js(`${zapDialog}?.querySelector('[data-zap-status]')?.textContent`), 'Asking your signer…');
  t.equal('the signer was asked', zapSignCalls.length, 1);
  await shots('zap-asking');
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  t.ok('Escape closes the dialog while the signer is asked', await waitFor(`!${zapDialog}`, 5000));
  // The user approves in their signer after closing: the signature arrives.
  await releaseHeld();
  await wait(4000);
  t.equal('the late signature asked for no invoice', callbacks.length - before, 0);
  t.equal('...and nothing reached the wallet', await js('window.__invoices'), []);
}

console.log('--- 6b. the same, closed with the × ---');
{
  // The × was always live (ModalShell), so this is the close that reached the
  // fault: before 2026-12-20 it closed the dialog and the zap went on, and the
  // late signature below asked for an invoice and paid it.
  zapSign = 'hold';
  zapSignCalls.length = 0;
  const before = callbacks.length;
  const sendBtn = await openZap();
  await js(`${sendBtn}?.click()`);
  let asked = false;
  for (let i = 0; i < 32 && !asked; i += 1) { asked = zapSignCalls.length === 1; if (!asked) await wait(250); }
  t.ok('the signer is asked', asked);
  await js(`(() => { ${zapDialog}?.querySelector('button[aria-label="Close"]')?.click(); return 1; })()`);
  t.ok('the × closes the dialog', await waitFor(`!${zapDialog}`, 5000));
  await releaseHeld();
  await wait(4000);
  t.equal('the late signature asked for no invoice', callbacks.length - before, 0);
  t.equal('...and nothing reached the wallet', await js('window.__invoices'), []);
}

const until = async (test, ms = 8000) => {
  for (const end = Date.now() + ms; Date.now() < end; await wait(100)) if (test()) return true;
  return false;
};
const CLOSE = `(() => { ${zapDialog}?.querySelector('button[aria-label="Close"]')?.click(); return 1; })()`;

console.log('--- 6c. closed while the address is looked up: the signer is not asked ---');
{
  zapSign = 'sign';
  zapSignCalls.length = 0;
  const before = callbacks.length;
  const sendBtn = await openZap();
  let letGo;
  lookupGate = new Promise((r) => { letGo = r; });
  lookups = 0;
  await js(`${sendBtn}?.click()`);
  t.ok('the address is looked up', await until(() => lookups === 1));
  t.equal('...and the signer is not asked yet', zapSignCalls.length, 0);
  await js(CLOSE);
  t.ok('the × closes the dialog', await waitFor(`!${zapDialog}`, 5000));
  letGo();
  lookupGate = null;
  await wait(4000);
  t.equal('the signer was not asked for the closed zap', zapSignCalls.length, 0);
  t.equal('nothing asked for an invoice', callbacks.length - before, 0);
}

console.log('--- 6d. another page comes under the dialog, and nobody pressed close ---');
{
  zapSign = 'hold';
  zapSignCalls.length = 0;
  const before = callbacks.length;
  const sendBtn = await openZap();
  await js(`window.__samePage = 1; ${sendBtn}?.click()`);
  t.ok('the signer is asked', await until(() => zapSignCalls.length === 1));
  t.ok('a link of the app is on the page', await js(`(() => { const a = document.querySelector('a[href="/"]'); a?.click(); return !!a; })()`));
  t.ok('the page changes', await waitFor(`location.pathname === '/'`, 60000));
  t.equal('...with no reload', await js('window.__samePage'), 1);
  await wait(1500);
  t.ok('...and the dialog stays over it', await js(`!!${zapDialog}`));
  await releaseHeld();
  t.ok('the signature comes, and the dialog says that it zapped', await waitFor(`/zapped 100 sats/i.test(${zapDialog}?.innerText ?? '')`, 15000), await js(`${zapDialog}?.innerText`));
  t.ok('...and closes itself', await waitFor(`!${zapDialog}`, 8000));
  await wait(500);
  t.equal('...with the page left where it was', await js('location.pathname'), '/');
  t.equal('one invoice request', callbacks.length - before, 1);
  t.equal('one payment', await js('window.__invoices.length'), 1);
  zapSign = 'sign';
}

console.log('--- 7. a payment that ends after its dialog was closed ---');
{
  const before = callbacks.length;
  const sendBtn = await openZap();
  await js(`window.__walletGate = new Promise((r) => { window.__walletPays = r; }); ${sendBtn}?.click()`);
  t.ok('the invoice is with the wallet', await waitFor(`window.__invoices.length === 1`, 10000));
  await js(CLOSE);
  t.ok('the × closes the dialog', await waitFor(`!${zapDialog}`, 5000));
  await js(`${ZAP_ACTION}.click()`);
  t.ok('⚡ zap opens a new dialog on the same note', await waitFor(zapDialog, 8000));
  await js(`window.__walletPays(); 1`);
  await wait(5000);
  t.ok('the first zap is paid, and the new dialog stays open', await js(`!!${zapDialog}`));
  t.equal('one invoice request', callbacks.length - before, 1);
  t.equal('one payment', await js('window.__invoices.length'), 1);
}

console.log('--- the server fallback, over the whole run ---');
t.ok('no invoice was asked through /api/lnurl', !proxyHits.some((u) => u.includes('/cb/')), JSON.stringify(proxyHits));
t.ok('...and it got at most the one key request per /npub page', proxyHits.length <= npubPages, `${proxyHits.length} requests, ${npubPages} pages`);

console.log(`\n${t.count - t.fails}/${t.count} passed`);
relay.close();
await exit(t.fails ? 1 : 0);
