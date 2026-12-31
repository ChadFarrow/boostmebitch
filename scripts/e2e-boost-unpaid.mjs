// A boost that did not pay everyone, in a real browser, against a stub wallet.
//
// THE FAULT (Chad, 2026-12-18): a public boost note said 420 sats and its receipt
// 20. The two node payees, 95% of the block, had failed, and the window had shown
// their ✗ for 1.5 s and closed itself, with confetti and the chime, because one
// small leg had paid. Against the build before the fix, sections 2, 5, 6, 7 and 8
// fail (`ONLY=2` is the report itself).
//
// What it pins:
//   1. Everyone paid: no line, confetti and chime once, the window closes itself.
//      So too when a payee is listed at 0%, when the show's 5 sats cannot reach its
//      7 payees, and when the song takes 100%: those people are not legs.
//   2. Two legs failed for good (PAYMENT_FAILED, not retryable), 20 of 420 sats
//      paid: the window stays, the line at the top says the sats and the names,
//      the reason is still there, no RETRY, no confetti, no chime. On a phone, with
//      the sheet scrolled to its end, the line is in view and nothing overflows.
//   3. One retryable leg: the line, "Retry 1 unsent", and confetti (most of it was
//      paid). The retry pays only that leg; then the window closes itself. A
//      retry that brings the boost past half is what celebrates there.
//   4. One unanswered leg: the line never says "not paid" about it. The wallet then
//      says it paid: the line goes, and the confetti that was held back comes.
//      SLOW: the SDK waits 60 s for a reply.
//   5. Everyone failed: "0 of 420 sats paid", the window stays. A payment that
//      "timed out", or whose connection broke, may have gone through: unconfirmed,
//      never "not paid".
//   6. A wallet whose get_info lists no pay_keysend: before the press one line says
//      what it can pay and whom it cannot, SEND still works, and the ✗ has a
//      reason. A stored "no" is asked about again: once the wallet lists
//      pay_keysend the line is gone. A wallet that lists no methods: no line.
//      A WebLN extension with no keysend: the same line, read with no enable().
//   7. A boost that posts a note closes on a second path, after the note. With a
//      leg unpaid it stays too.
//   8. BOOST ALL: the same line over all tracks, "N of 100 sats" on a track that
//      paid in part (it showed ✓), the reasons, and no confetti under half.
//   9. BOOST ALL with an unanswered leg: `?` and "unconfirmed", never "not paid".
//      SLOW, as 4.
//  10. The person signs out while the window stands there with one retryable leg:
//      RETRY says that only the account of the boost can go on, and pays nothing.
//  11. The person signs out while the first payment is on its way. NWC closes its line then, so
//      that one is unconfirmed, never "failed". The others say that the wallet changed: not
//      "cancelled", and never "boost again". 55 of the 60 s are skipped, as in 4.
//
// Usage:
//   npm run build && npx next start -p 3418 -H 127.0.0.1
//   APP_URL=http://127.0.0.1:3418 npm run e2e:boostunpaid
// `ONLY=1,2` runs those sections alone. Runs side by side are safe, so `ONLY=4`
// and `ONLY=9` beside the rest is the fast way. `SHOTS=<dir>` saves the review-gate pictures.
//
// NOTHING LEAVES THE MACHINE. Every /api answer is written here, Chrome resolves no
// host but this one, the wallet is a NIP-47 stub on a local relay that pays nothing,
// the relays of section 7 are answered inside the page, and its signer is a key made
// for the run.

import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { finalizeEvent, generateSecretKey, getPublicKey, nip19, nip44 } from 'nostr-tools';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { SEEN_WHATS_NEW, checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { createRelay } from './local-relay.mjs';
import { fakeBolt11 } from './fake-bolt11.mjs';

const APP = process.env.APP_URL ?? 'http://127.0.0.1:3418';
const SHOTS = process.env.SHOTS;
const ONLY = (process.env.ONLY ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const t = checker();
const section = (n, name) => {
  if (ONLY.length && !ONLY.includes(String(n))) return false;
  console.log(`\n--- ${n}. ${name} ---`);
  return true;
};
await requireApp(`${APP}/privacy`, `Nothing is serving ${APP}. Start it as the header says.`);

// ---- the show: every answer of /api comes from here ---------------------------
const node = () => `02${getPublicKey(generateSecretKey())}`;
const LNURL_HOST = 'lnurl.e2e.invalid';
const P = { city: node(), dv: node(), artists: [node(), node(), node()], host: node() };
const GUID = 'c0de5000-0000-4000-8000-0000000c4b01';
const ID = 900801;
const block = (recipients) => ({ type: 'lightning', method: 'keysend', suggested: '0.00000005000', recipients });
// The shape of the reported feed: 90/10/5, and the second node is labelled
// "lnaddress" there. Here it is a plain node, so section 2 fails it in the wallet.
const REPORTED = block([
  { name: 'CityBeach', type: 'node', address: P.city, split: 90 },
  { name: 'DV', type: 'node', address: P.dv, split: 10 },
  { name: 'App fee', type: 'lnaddress', address: `leg@${LNURL_HOST}`, split: 5, fee: true },
]);
const SHOW = {
  id: ID, podcastGuid: GUID, title: 'E2E Unpaid Show', author: 'e2e', medium: 'podcast',
  image: 'https://img.e2e.invalid/a.png', artwork: 'https://img.e2e.invalid/a.png', url: 'https://feeds.e2e.invalid/unpaid.xml', value: REPORTED,
};
const ep = (n, title, extra) => ({
  id: 8940 + n, guid: `c0de5000-0000-4000-8000-00000000020${n}`, podcastGuid: GUID, feedId: ID, title,
  description: 'e2e', image: 'https://img.e2e.invalid/a.png', enclosureUrl: 'https://img.e2e.invalid/a.mp3', enclosureType: 'audio/mpeg',
  duration: 600, datePublished: 1763800000 - n, value: REPORTED, ...extra,
});
// BOOST ALL: the song takes 90, the show's one payee 10.
const SPLITS = P.artists.map((address, i) => ({
  startTime: i * 100, duration: 100, remotePercentage: 90, title: `Song ${i + 1}`,
  remoteItem: { feedGuid: `c0de5000-0000-4000-8000-00000000030${i}`, itemGuid: `song-${i + 1}` },
  value: block([{ name: `Artist ${i + 1}`, type: 'node', address, split: 100 }]),
}));
const WHOLE = SPLITS.map((s) => ({ ...s, remotePercentage: 100 }));
const HOST = block([{ name: 'The Show', type: 'node', address: P.host, split: 100 }]);
const MOST = SPLITS.map((s) => ({ ...s, remotePercentage: 99 }));
const EPISODES = [
  ep(0, 'The reported block'),
  ep(1, 'Three songs', { value: HOST, valueTimeSplits: SPLITS }),
  ep(2, 'A payee at 0%', { value: block([
    { name: 'CityBeach', type: 'node', address: P.city, split: 90 },
    { name: 'DV', type: 'node', address: P.dv, split: 10 },
    { name: 'No weight', type: 'node', address: node(), split: 0 },
  ]) }),
  ep(3, 'One song takes it all', { value: HOST, valueTimeSplits: WHOLE }),
  ep(4, 'Mostly one address', { value: block([
    { name: 'The Band', type: 'lnaddress', address: `band@${LNURL_HOST}`, split: 90 },
    { name: 'DV', type: 'node', address: P.dv, split: 10 },
  ]) }),
  ep(5, 'A small share for a big crew', { value: block(Array.from({ length: 7 }, (_, i) => ({ name: `Crew ${i + 1}`, type: 'node', address: node(), split: 10 }))), valueTimeSplits: MOST }),
];
let lnurlRefuses = false;
let lnurlAsked = 0;
function api(u) {
  if (u.pathname === '/api/by-guid') return { podcast: SHOW };
  if (u.pathname === '/api/feed') return { podcast: SHOW, episodes: EPISODES };
  if (u.pathname === '/api/episode-by-guid') return { episode: EPISODES.find((e) => e.guid === u.searchParams.get('episodeguid')) ?? EPISODES[0] };
  if (u.pathname === '/api/value-splits') return { splits: EPISODES.find((e) => e.id === Number(u.searchParams.get('episodeId')))?.valueTimeSplits ?? [] };
  if (u.pathname === '/api/live-shows') return { items: [], unverifiedFeeds: 0, truncated: false };
  return null;
}

// ---- the browser ---------------------------------------------------------------
const { page } = await launchChrome({
  name: 'boost-unpaid',
  clock: true, // for `boostUnanswered` alone: every payment runs on the real clock
  autoplay: true,
  args: ['--disable-gpu', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'],
});
const { send, js, until } = page;
const pageErrors = [];
/** Ninety silent seconds, so that a song window covers the position. */
const SILENCE = (() => {
  const n = 8000 * 90;
  const b = Buffer.alloc(44 + n, 128);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(8000, 24); b.writeUInt32LE(8000, 28); b.writeUInt16LE(1, 32); b.writeUInt16LE(8, 34); b.write('data', 36); b.writeUInt32LE(n, 40);
  return b;
})();
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
page.on(async (m) => {
  if (m.method === 'Runtime.exceptionThrown') pageErrors.push((m.params.exceptionDetails?.exception?.description ?? 'exception').slice(0, 300));
  if (m.method !== 'Fetch.requestPaused') return;
  const { requestId, request } = m.params;
  const u = new URL(request.url);
  const answer = (code, body, type = 'application/json') => send('Fetch.fulfillRequest', {
    requestId, responseCode: code,
    responseHeaders: [{ name: 'content-type', value: type }, { name: 'access-control-allow-origin', value: '*' }, { name: 'cache-control', value: 'no-store' }],
    body: type === 'image/png' ? body : Buffer.from(JSON.stringify(body)).toString('base64'),
  }).catch(() => {});
  if (u.pathname === '/a.mp3') {
    return send('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders: [{ name: 'content-type', value: 'audio/wav' }, { name: 'access-control-allow-origin', value: '*' }], body: SILENCE.toString('base64') }).catch(() => {});
  }
  if (u.host === 'img.e2e.invalid' || u.pathname === '/api/art') return answer(200, PNG, 'image/png');
  if (u.host === LNURL_HOST && u.pathname.startsWith('/.well-known/')) {
    return answer(200, { tag: 'payRequest', callback: `https://${LNURL_HOST}/cb`, minSendable: 1000, maxSendable: 1e9, metadata: '[["text/plain","e2e"]]', commentAllowed: 255 });
  }
  if (u.host === LNURL_HOST) {
    lnurlAsked += 1;
    if (lnurlRefuses) return answer(200, { status: 'ERROR', reason: 'down for e2e' });
    const hash = bytesToHex(sha256(new TextEncoder().encode(`e2e-${lnurlAsked}`)));
    return answer(200, { pr: fakeBolt11({ amountMsat: Number(u.searchParams.get('amount')), fields: [{ tag: 's', hex: '22'.repeat(32) }, { tag: 'p', hex: hash }, { tag: 'd', text: 'e2e' }] }), routes: [] });
  }
  const body = api(u);
  return body ? answer(200, body) : answer(404, { error: 'e2e: not here' });
});
await send('Page.enable');
await send('Runtime.enable');
await send('Network.enable');
await send('Network.setBypassServiceWorker', { bypass: true });
await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/*' }, { urlPattern: 'https://*.e2e.invalid/*' }] });

const userSk = generateSecretKey();
const userPk = getPublicKey(userSk);
const convo = nip44.getConversationKey(userSk, userPk);
await send('Runtime.addBinding', { name: 'bmbSigner' });
page.on(async (m) => {
  if (m.method !== 'Runtime.bindingCalled' || m.params.name !== 'bmbSigner') return;
  const { rid, fn, args } = JSON.parse(m.params.payload);
  const out = fn === 'getPublicKey' ? userPk
    : fn === 'signEvent' ? finalizeEvent(args[0], userSk)
      : fn === 'encrypt' ? nip44.encrypt(args[1], convo) : nip44.decrypt(args[1], convo);
  await js(`window.__bmbResolve(${JSON.stringify(rid)}, ${JSON.stringify(out)})`);
});
const RELAYS = ['wss://relay.damus.io', 'wss://relay.primal.net', 'wss://nos.lol', 'wss://relay.fountain.fm'];
await send('Page.addScriptToEvaluateOnNewDocument', { source: `
  (() => {
    ${SEEN_WHATS_NEW}
    // A WebLN extension with no keysend, for section 6 only. It pays nothing.
    window.__enabled = 0;
    const no = async () => { window.__enabled++; throw new Error('e2e: pays nothing'); };
    if (localStorage.getItem('e2e:webln')) window.webln = { enable: no, getInfo: no, getBalance: no, sendPayment: no };
    // The celebration, recorded (scripts/e2e-playlist-zap.mjs): a ping is a play()
    // of boost.mp3 not paused in the same turn, confetti is a canvas added.
    window.__pings = 0; window.__confetti = 0;
    const play = HTMLMediaElement.prototype.play, pause = HTMLMediaElement.prototype.pause;
    HTMLMediaElement.prototype.play = function (...a) {
      const el = this; el.__justPlayed = true;
      queueMicrotask(() => { if (el.__justPlayed && /boost\\.mp3/.test(el.currentSrc || el.src || '')) window.__pings++; el.__justPlayed = false; });
      return play.apply(el, a);
    };
    HTMLMediaElement.prototype.pause = function (...a) { this.__justPlayed = false; return pause.apply(this, a); };
    new MutationObserver((ms) => { for (const m of ms) for (const n of m.addedNodes) if (n.nodeName === 'CANVAS') window.__confetti++; })
      .observe(document, { childList: true, subtree: true });

    // The public relays, answered in the page: they take every event and hold none.
    const STAND_IN = new Set(${JSON.stringify(RELAYS)});
    const Real = window.WebSocket;
    window.__notes = [];
    class StandIn extends EventTarget {
      constructor(url) {
        super();
        Object.assign(this, { url, readyState: 0, protocol: '', extensions: '', bufferedAmount: 0, binaryType: 'blob' });
        setTimeout(() => { this.readyState = 1; this.emit(new Event('open')); }, 5);
      }
      emit(ev) { try { this['on' + ev.type]?.(ev); } finally { this.dispatchEvent(ev); } }
      reply(a) { setTimeout(() => this.readyState === 1 && this.emit(new MessageEvent('message', { data: JSON.stringify(a) })), 5); }
      send(d) {
        const m = JSON.parse(d);
        if (m[0] === 'EVENT') { if (m[1].kind === 1) window.__notes.push(m[1].id); this.reply(['OK', m[1].id, true, '']); }
        if (m[0] === 'REQ') this.reply(['EOSE', m[1]]);
      }
      close() { if (this.readyState < 2) { this.readyState = 3; this.emit(new CloseEvent('close', { code: 1000 })); } }
    }
    function WS(url, p) { return STAND_IN.has(String(url).replace(/\\/+$/, '')) ? new StandIn(String(url)) : new Real(url, p); }
    Object.assign(WS, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 });
    WS.prototype = Real.prototype;
    window.WebSocket = WS;

    const pending = new Map(); let k = 0;
    window.__bmbResolve = (rid, out) => { pending.get(rid)(out); pending.delete(rid); };
    const call = (fn, ...args) => new Promise((resolve) => { const rid = 'r' + (++k); pending.set(rid, resolve); window.bmbSigner(JSON.stringify({ rid, fn, args })); });
    window.nostr = {
      getPublicKey: () => call('getPublicKey'), signEvent: (e) => call('signEvent', e),
      nip44: { encrypt: (p, x) => call('encrypt', p, x), decrypt: (p, x) => call('decrypt', p, x) },
    };
  })();
` });

// ---- a NIP-47 wallet on a local relay -------------------------------------------
const ALL_METHODS = ['get_info', 'get_balance', 'pay_keysend', 'pay_invoice', 'lookup_invoice'];
const WALLET_ERROR = {
  fail: { code: 'PAYMENT_FAILED', message: 'could not complete the payment' },
  none: { code: 'NOT_IMPLEMENTED', message: 'unknown method' },
  late: { code: 'OTHER', message: 'payment timed out' },
  lost: { code: 'OTHER', message: 'Failed to contact SSP' },
};
/** `keysend[pubkey]` is 'fail', 'none', 'late', 'lost' or 'silent'; a key not named is paid. */
async function stubWallet({ methods = ALL_METHODS, keysend = {}, lookup = null } = {}) {
  const relay = createRelay({ port: 0, log: null });
  const port = await relay.ready;
  const walletSk = generateSecretKey();
  const walletPub = getPublicKey(walletSk);
  const clientSk = generateSecretKey();
  const clientPub = getPublicKey(clientSk);
  const key = nip44.getConversationKey(walletSk, clientPub);
  const w = { methods, keysend, lookup, asked: [], silentAt: 0, uri: `nostr+walletconnect://${walletPub}?relay=ws://127.0.0.1:${port}&secret=${bytesToHex(clientSk)}` };
  const ws = new WebSocket(`ws://127.0.0.1:${port}`);
  const publish = (e) => ws.send(JSON.stringify(['EVENT', finalizeEvent({ created_at: Math.floor(time() / 1000), ...e }, walletSk)]));
  ws.onmessage = (msg) => {
    const m = JSON.parse(msg.data);
    if (m[0] !== 'EVENT') return;
    const { method, params } = JSON.parse(nip44.decrypt(m[2].content, key));
    w.asked.push({ method, params });
    let body;
    if (method === 'get_info') body = { result: { methods: w.methods, alias: 'stub', pubkey: walletPub, network: 'mainnet', block_height: 1, block_hash: '00', color: '#000000' } };
    else if (method === 'get_balance') body = { result: { balance: 1e9 } };
    else if (method === 'pay_invoice') body = { result: { preimage: '11'.repeat(32) } };
    else if (method === 'pay_keysend') {
      const how = w.keysend[params.pubkey];
      if (how === 'silent') { w.silentAt = time(); return; }
      body = how ? { error: WALLET_ERROR[how] } : { result: { preimage: params.preimage } };
    } else if (method === 'lookup_invoice' && w.lookup) body = { result: w.lookup(params.payment_hash) };
    else body = { error: WALLET_ERROR.none };
    publish({ kind: 23195, tags: [['p', clientPub], ['e', m[2].id]], content: nip44.encrypt(JSON.stringify({ result_type: method, result: null, ...body }), key) });
  };
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  ws.send(JSON.stringify(['REQ', 'wallet', { kinds: [23194], '#p': [walletPub] }]));
  publish({ kind: 13194, tags: [['encryption', 'nip44_v2']], content: ALL_METHODS.join(' ') });
  w.keysends = () => w.asked.filter((a) => a.method === 'pay_keysend');
  w.close = () => { ws.close(); relay.close(); };
  return w;
}

// ---- the boost window ------------------------------------------------------------
const DIALOG = `document.querySelector('[role="dialog"]')`;
const button = (re) => `[...(${DIALOG}?.querySelectorAll('button') ?? [])].find((b) => ${re}.test(b.textContent.trim()))`;
const FIELD = `${DIALOG}?.querySelector('input[inputmode="numeric"]')`;
const SEND = button(/^(send [\d,]+ sats?|boost \d+ tracks?)$/i);
const text = async (sel) => String(await js(`(${DIALOG}?.querySelector(${JSON.stringify(sel)})?.innerText ?? '').trim()`));
const line = () => text('[data-boost-outcome]');
const notice = () => text('[data-keysend-notice]');
const sheet = async () => String(await js(`${DIALOG}?.innerText ?? ''`));
const isOpen = async () => (await js(`!!${DIALOG}`)) === true;
const party = () => js('[window.__confetti, window.__pings]');

async function view(width) {
  if (width >= 1000) return send('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: false });
  return send('Emulation.setDeviceMetricsOverride', { width, height: 844, deviceScaleFactor: 3, mobile: true });
}
/** `end`: with the sheet scrolled to its end, at each width. */
async function shot(name, end = false) {
  if (!SHOTS) return;
  for (const [suffix, width] of [['phone', 390], ['desktop', 1280]]) {
    await view(width);
    if (end) await js(`(() => { const c = ${DIALOG}; c.scrollTop = c.scrollHeight; return 1; })()`);
    await wait(400);
    const r = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(SHOTS, `${name}-${suffix}.png`), Buffer.from(r.result.data, 'base64'));
  }
}
/** Load the app with `wallet`, open the sheet, type `sats`. `keep` leaves the storage as it is. */
async function open(wallet, { sats = 420, episode = 0, all = false, play = false, note = false, keep = false, width = 1280, store = {} } = {}) {
  await view(width);
  if (!keep) {
    await send('Page.navigate', { url: `${APP}/privacy` });
    await until('document.readyState === "complete"', 20000);
    const set = {
      'bmb:rail_pref': 'nwc', 'bmb:nwc_uri': wallet.uri, 'bmb:share_nostr': note ? '1' : '0', 'bmb:relays': JSON.stringify(RELAYS),
      ...(note ? { 'bmb:npub': nip19.npubEncode(userPk), 'bmb:signer': 'nip07' } : {}), ...store,
    };
    await js(`(() => { localStorage.clear(); for (const [k, v] of Object.entries(${JSON.stringify(set)})) localStorage.setItem(k, v); return 1; })()`);
  }
  const e = EPISODES[all ? 1 : episode];
  await send('Page.navigate', { url: `${APP}/?podcast=${GUID}&episode=${encodeURIComponent(e.guid)}` });
  await until('document.readyState === "complete"', 20000);
  const BOOST = `document.querySelector('button[aria-label="Boost this episode"]')`;
  await until(`!!${BOOST}`, 30000);
  await wait(400);
  if (play) {
    await js(`[...document.querySelectorAll('button')].find((b) => /^(▶\\s*)?play$/i.test(b.textContent.trim()))?.click()`);
    if (!(await until(`(document.querySelector('audio')?.currentTime ?? 0) > 1`, 15000))) return false;
  }
  if (all) {
    const ITEM = `[...document.querySelectorAll('[role="menuitem"]')].find((b) => /boost all \\d+ tracks/i.test(b.textContent))`;
    await js(`document.querySelector('button[aria-label="More actions"]')?.click()`);
    await until(`!!${ITEM}`, 10000);
    await js(`${ITEM}?.click()`);
  } else await js(`${BOOST}.click()`);
  await until(`!!(${FIELD})`, 20000);
  await js(`(() => { const f = ${FIELD}; f.focus(); f.select(); return 1; })()`);
  await send('Input.insertText', { text: String(sats) });
  return until(`!!(${SEND}) && !(${SEND}).disabled`, 20000);
}
/** Press SEND and wait until every leg has settled. */
const SETTLED = `!${DIALOG} || (!!${button(/^close$/i)} && !/sending…|retrying…/i.test(${DIALOG}.innerText))`;
const pressSend = async () => {
  await js(`(${SEND}).click()`);
  await until(`!!${button(/^(hide|cancel)$/i)} && !(${SEND})`, 5000);
};
async function boost(ms = 30000) {
  await pressSend();
  return until(SETTLED, ms);
}
/** The page's time in ms, which is ahead of this process after a skip. */
const time = () => Date.now() + page.ahead();
/**
 * The same with a leg that the wallet never answers: the app gives it 60 s from the request. `quiet` is
 * true when the wallet has every request that comes before those 60 s; then nothing moves, and their
 * first 55 s are skipped. The end of them, and each payment after it, is on the real clock again.
 */
async function boostUnanswered(w, quiet) {
  await pressSend();
  for (const end = Date.now() + 20000; !quiet() && Date.now() < end;) await wait(100);
  await wait(1500);
  await page.skip(w.silentAt + 55000 - time());
  t.ok('55 s after the request the app still waits for the wallet', !(await js(SETTLED)), await sheet());
  await until(SETTLED, 35000);
  const took = time() - w.silentAt;
  t.ok('...and it gives up at about 60 s', took >= 59000 && took < 75000, `${took} ms`);
}
const closed = (ms = 6000) => until(`!${DIALOG}`, ms);
/** Still there well past the 1.5 s after which a paid boost closes. */
const stays = async () => { await wait(3500); return isOpen(); };
const layout = () => js(`(() => {
  const card = ${DIALOG}, l = card.querySelector('[data-boost-outcome]').getBoundingClientRect(), c = card.getBoundingClientRect();
  const x = card.querySelector('[data-modal-close]').getBoundingClientRect();
  const d = document.documentElement;
  return {
    inView: l.height > 20 && l.top >= c.top - 1 && l.bottom <= c.bottom, atTop: Math.round(l.top - c.top),
    onX: x.bottom > l.top && x.top < l.bottom && x.right > l.left && x.bottom > c.top,
    card: [card.scrollWidth, card.clientWidth], page: [d.scrollWidth, d.clientWidth], scrolled: card.scrollTop > 0,
  };
})()`);

// =================================================================================
if (section(1, 'everyone paid: it closes itself')) {
  const w = await stubWallet();
  t.ok('the sheet opens and can send', await open(w));
  t.equal('a wallet that lists pay_keysend: no line before the press', await notice(), '');
  await js(`(${SEND}).click()`);
  t.ok('the window closes itself', await closed(30000));
  await wait(300);
  t.equal('confetti and one chime', await party().then(([c, p]) => [c > 0, p]), [true, 1]);
  t.equal('two keysends and one invoice were paid', [w.keysends().length, w.asked.filter((a) => a.method === 'pay_invoice').length], [2, 1]);

  await open(w, { episode: 2 });
  t.ok('a payee listed at 0%: the sheet says so before the press', /1 of 3 in .* is listed at 0%/.test(await sheet()), await sheet());
  await js(`(${SEND}).click()`);
  t.ok('...and with everyone else paid, it closes itself', await closed(30000), await line());

  await open(w, { episode: 5, play: true });
  t.ok('a show whose 5 sats cannot reach its 7 payees: the sheet says so', await until(`/5 sats reach 5 of 7 in/.test(${DIALOG}?.innerText ?? '')`, 10000), await sheet());
  await js(`(${SEND}).click()`);
  t.ok('...and with the song and the 5 paid, it closes itself', await closed(30000), await line());

  // "This boost leaves it 0 sats" is an answer about an amount: 1 sat of which the song's share is
  // under one. Before an amount is typed there is nothing to say (2026-12-26).
  await open(w, { episode: 5, play: true });
  await until(`/of 7 in/.test(${DIALOG}?.innerText ?? '')`, 10000);
  const typed = async (n) => { await js(`(() => { const e = ${FIELD}; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(e, '${n}'); e.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`); await wait(300); };
  const nothing = async () => /Nothing goes to .*this boost leaves it 0 sats/.test(await sheet());
  await typed('1'); t.equal('1 sat: the window says that nothing goes to the song', await nothing(), true);
  await typed(''); t.equal('an empty amount: it does not', await nothing(), false);

  t.ok('a song that takes 100% of the boost is playing', await open(w, { episode: 3, play: true }));
  t.ok('...the sheet pays the song', await until(`/Song 1/.test(${DIALOG}?.innerText ?? '')`, 10000), await sheet());
  await js(`(${SEND}).click()`);
  t.ok('...and it closes itself: the show had no share to send', await closed(30000), await line());
  t.equal('...one keysend, to the artist', w.keysends().slice(-1).map((k) => [k.params.pubkey === P.artists[0], k.params.amount]), [[true, 420000]]);
  w.close();
}

if (section(2, 'two legs failed for good, 20 of 420 sats paid')) {
  const w = await stubWallet({ keysend: { [P.city]: 'fail', [P.dv]: 'fail' } });
  t.ok('the sheet opens on a phone', await open(w, { width: 390 }));
  // SEND is in the sticky footer: press it from the end of the sheet.
  await js(`(() => { const c = ${DIALOG}; c.scrollTop = c.scrollHeight; return 1; })()`);
  await boost();
  t.ok('the window stays open', await stays(), 'it closed itself');
  t.equal('the line says the sats and the names', await line(), '20 of 420 sats paid. CityBeach and DV were not paid.');
  t.ok('the reason is still there', /2 failed — why/.test(await sheet()) && /The payment did not go through\./.test(await sheet()), await sheet());
  t.equal('...and what a new boost would do', await text('[data-pays-again]'), 'A new boost pays everyone again, also the ones who were paid.');
  t.ok('no RETRY: a wallet that said PAYMENT_FAILED proves nothing', !(await js(`!!${button(/^retry/i)}`)));
  t.equal('no confetti and no chime over 20 of 420 sats', await party(), [0, 0]);
  t.ok('the amount is locked: the line and the rows are about what was sent', await js(`${FIELD}.disabled`));
  for (const width of [390, 320]) {
    await view(width);
    await wait(300);
    const end = await js(`(() => { const c = ${DIALOG}; c.scrollTop = c.scrollHeight; return 1; })()`) && await wait(200).then(layout);
    t.ok(`${width} px, sheet at its end: the line is in view at the top`, end?.inView && end.scrolled && Math.abs(end.atTop) <= 2, JSON.stringify(end));
    t.ok(`${width} px: no sideways overflow`, end && end.card[0] <= end.card[1] && end.page[0] <= end.page[1], JSON.stringify(end));
    await js(`(() => { ${DIALOG}.scrollTop = 0; return 1; })()`);
    const top = await wait(200).then(layout);
    t.ok(`${width} px, sheet at its start: the line is in view, clear of the ×`, top?.inView && !top.onX, JSON.stringify(top));
  }
  await shot('boost-failed');
  await shot('boost-failed-scrolled', true);
  await js(`(${button(/^close$/i)}).click()`);
  t.ok('CLOSE closes it', await closed());
  w.close();
}

if (section(3, 'one retryable leg')) {
  const w = await stubWallet();
  lnurlRefuses = true;
  await open(w);
  await boost();
  t.ok('the window stays open', await stays());
  t.equal('the line names the one', await line(), '400 of 420 sats paid. App fee was not paid.');
  t.equal('confetti and one chime: most of it was paid', await party().then(([c, p]) => [c > 0, p]), [true, 1]);
  t.equal('no word about a new boost: RETRY pays only the one', await text('[data-pays-again]'), '');
  t.ok('RETRY offers that leg', await js(`!!${button(/^retry 1 unsent$/i)}`), await sheet());
  await shot('boost-retryable');
  lnurlRefuses = false;
  await js(`(${button(/^retry 1 unsent$/i)}).click()`);
  t.ok('the retry pays it, and the window closes itself', await closed(20000), await line());
  t.equal('nobody was paid twice', [w.keysends().length, w.asked.filter((a) => a.method === 'pay_invoice').length], [2, 1]);
  t.equal('a retry that pays celebrates too', (await party())[1], 2);

  lnurlRefuses = true;
  await open(w, { episode: 4 });
  await boost();
  t.equal('a tenth was paid', await line(), '42 of 420 sats paid. The Band was not paid.');
  t.equal('...no confetti and no chime', await party(), [0, 0]);
  lnurlRefuses = false;
  await js(`(${button(/^retry 1 unsent$/i)}).click()`);
  t.ok('the retry pays the rest, and the window closes itself', await closed(20000), await line());
  t.equal('...and celebrates now', await party().then(([c, p]) => [c > 0, p]), [true, 1]);
  w.close();
}

if (section(4, 'one leg the wallet never answers (60 s)')) {
  let late = 'pending';
  const w = await stubWallet({
    keysend: { [P.city]: 'silent', [P.dv]: 'fail' },
    lookup: (hash) => {
      const preimage = w.keysends().map((k) => k.params.preimage).find((p) => bytesToHex(sha256(hexToBytes(p))) === hash) ?? '';
      return { type: 'outgoing', invoice: '', description: '', description_hash: '', payment_hash: hash, amount: 1000, fees_paid: 0, created_at: 1, expires_at: null, preimage, state: late, ...(late === 'settled' ? { settled_at: 2 } : {}) };
    },
  });
  await open(w);
  await boostUnanswered(w, () => w.keysends().length === 2 && w.asked.some((a) => a.method === 'pay_invoice'));
  t.ok('the window stays open', await stays());
  t.equal('the line calls the failed one unpaid, and the silent one unconfirmed', await line(),
    '20 of 420 sats confirmed as paid. DV was not paid. CityBeach is unconfirmed: look below before you boost again.');
  t.equal('no confetti yet', await party(), [0, 0]);
  await shot('boost-unanswered');
  late = 'settled';
  // The app asks again by itself, 15 s after a "pending".
  t.ok('the wallet then says it paid: the line follows', await until(`!/CityBeach/.test(${DIALOG}?.querySelector('[data-boost-outcome]')?.innerText ?? 'CityBeach')`, 30000), await line());
  t.equal('...with the sats that are now known', await line(), '380 of 420 sats paid. DV was not paid.');
  await wait(300);
  t.equal('...and the confetti that was held back', await party().then(([c, p]) => [c > 0, p]), [true, 1]);
  t.ok('...with the window still open', await isOpen());
  w.close();
}

if (section(5, 'everyone failed')) {
  const w = await stubWallet({ keysend: { [P.city]: 'fail', [P.dv]: 'fail' } });
  lnurlRefuses = true;
  await open(w);
  await boost();
  t.ok('the window stays open', await stays());
  t.equal('the line', await line(), '0 of 420 sats paid. CityBeach · DV · App fee were not paid.');
  t.equal('no confetti and no chime', await party(), [0, 0]);
  t.equal('nobody was paid, so a new boost pays nobody twice', await text('[data-pays-again]'), '');
  lnurlRefuses = false;

  w.keysend = { [P.city]: 'late', [P.dv]: 'fail' };
  await open(w);
  await boost();
  t.equal('a payment that timed out may have gone through', await line(),
    '20 of 420 sats confirmed as paid. DV was not paid. CityBeach is unconfirmed: look below before you boost again.');
  t.ok('...and below it says to check the wallet', /did not respond in time\.\s*Check your wallet before you boost again\./.test(await sheet()), await sheet());
  t.ok('...with no RETRY', !(await js(`!!${button(/^retry/i)}`)));

  w.keysend = { [P.city]: 'lost', [P.dv]: 'fail' };
  await open(w);
  await boost();
  t.equal('a connection that broke proves as little', await line(),
    '20 of 420 sats confirmed as paid. DV was not paid. CityBeach is unconfirmed: look below before you boost again.');
  t.ok('...and below it says to check the wallet', /connection broke before your wallet confirmed this payment\.\s*Check your wallet before you boost again\./.test(await sheet()), await sheet());
  w.close();
}

if (section(6, 'a wallet with no keysend')) {
  const w = await stubWallet({ methods: ['get_info', 'get_balance', 'pay_invoice'], keysend: { [P.city]: 'none', [P.dv]: 'none' } });
  t.ok('SEND works as before', await open(w, { width: 390 }));
  const said = () => until(`!!${DIALOG}?.querySelector('[data-keysend-notice]')`, 10000);
  t.ok('a line shows before the press', await said());
  t.equal('it says what this wallet can pay, and whom it cannot', await notice(),
    'This wallet can pay 20 of 420 sats. It has no keysend, so it cannot pay CityBeach and DV.');
  const fit = await js(`(() => { const c = ${DIALOG}; return [c.scrollWidth, c.clientWidth]; })()`);
  t.ok('390 px: no sideways overflow', fit[0] <= fit[1], JSON.stringify(fit));
  await shot('boost-no-keysend');
  await boost();
  t.ok('the window stays open', await stays());
  t.equal('the line at the top agrees', await line(), '20 of 420 sats paid. CityBeach and DV were not paid.');
  t.ok('the reason names the wallet', /Your wallet does not support this kind of payment\./.test(await sheet()), await sheet());
  t.ok('...and no RETRY', !(await js(`!!${button(/^retry/i)}`)));
  t.equal('the line before the press is gone', await notice(), '');

  // The stored list says "no"; the wallet has keysend now.
  w.methods = ALL_METHODS;
  await open(w, { keep: true });
  t.ok('a stored "no" is asked about again, and the line goes', await until(`!${DIALOG}.querySelector('[data-keysend-notice]')`, 10000), await notice());
  w.close();

  const quiet = await stubWallet({ methods: [] });
  await open(quiet);
  await wait(2500);
  t.ok('a wallet that lists no methods was asked', quiet.asked.some((a) => a.method === 'get_info'));
  t.equal('...and the sheet says nothing about it', await notice(), '');

  await open(quiet, { store: { 'bmb:rail_pref': 'webln', 'bmb:webln_picked': 'balance', 'bmb:nwc_uri': '', 'e2e:webln': '1' } });
  t.equal('a WebLN extension with no keysend: the same line', await notice(),
    'This wallet can pay 20 of 420 sats. It has no keysend, so it cannot pay CityBeach and DV.');
  t.equal('...and the extension was not called', await js('window.__enabled'), 0);
  quiet.close();
}

if (section(7, 'a boost that posts a note')) {
  const w = await stubWallet({ keysend: { [P.dv]: 'fail' } });
  await open(w, { note: true });
  await boost();
  t.ok('the note is posted', await until('window.__notes.length > 0', 20000), await sheet());
  t.ok('the window stays open after it', await stays());
  t.equal('the line', await line(), '380 of 420 sats paid. DV was not paid.');
  w.keysend = {};
  await open(w, { note: true });
  await js(`(${SEND}).click()`);
  t.ok('with everyone paid it closes itself after the note', await closed(30000));
  w.close();
}

if (section(8, 'BOOST ALL')) {
  const low = { methods: ['get_info', 'get_balance', 'pay_invoice'], keysend: { [P.artists[1]]: 'fail' } };
  const w = await stubWallet(low);
  t.ok('the sheet opens', await open(w, { all: true, sats: 100 }));
  t.ok('the line before the press counts every track', await until(`!!${DIALOG}?.querySelector('[data-keysend-notice]')`, 10000));
  t.equal('...', await notice(), 'This wallet can pay 0 of 300 sats. It has no keysend, so it cannot pay Artist 1 · Artist 2 · Artist 3 · The Show.');
  await boost();
  t.ok('the window stays open', await stays());
  t.equal('the line at the top', await line(), '210 of 300 sats paid. Artist 2 was not paid.');
  t.equal('the track that paid in part says so, with ✗', await js(`[...${DIALOG}.querySelectorAll('li')].filter((li) => li.querySelector('[data-track-outcome]')).map((li) => li.innerText.replace(/\\s+/g, ' '))`)
    .then((r) => r.map((x) => [/Song 2/.test(x), /10 of 100 sats paid/.test(x), /✗/.test(x)])), [[true, true, true]]);
  t.ok('the count is of tracks paid in full', /2 of 3 tracks paid in full\./.test(await sheet()), await sheet());
  t.ok('the reason is on the sheet', /The payment did not go through\./.test(await sheet()));
  t.equal('confetti and one chime: most of it was paid', await party().then(([c, p]) => [c > 0, p]), [true, 1]);
  t.equal('it says what a new boost would do', await text('[data-pays-again]'), 'A new boost pays everyone again, also the ones who were paid.');
  await shot('boostall-part');
  await shot('boostall-part-scrolled', true);

  w.keysend = Object.fromEntries(P.artists.map((a) => [a, 'fail']));
  await open(w, { all: true, sats: 100 });
  await boost();
  t.equal('every artist failed, the show was paid', await line(), '30 of 300 sats paid. Artist 1 · Artist 2 · Artist 3 were not paid.');
  t.equal('no confetti and no chime', await party(), [0, 0]);

  w.keysend = { [P.host]: 'fail' };
  await open(w, { all: true, sats: 100 });
  await boost();
  t.equal('the show failed on every track: named once', await line(), '270 of 300 sats paid. The Show was not paid.');
  // Every row is ✗ and every artist was paid: advice to boost a ✗ track again
  // would pay the artists twice.
  t.equal('...and it advises no second boost', await text('[data-pays-again]'), 'A new boost pays everyone again, also the ones who were paid.');
  t.ok('...and once under the reason, with a count', /The Show ×3/.test(await sheet()), await sheet());

  w.keysend = {};
  w.methods = ALL_METHODS;
  await open(w, { all: true, sats: 100 });
  await boost();
  t.equal('everyone paid: no line', await line(), '');
  t.ok('...and every track counted', /3 of 3 tracks paid in full\./.test(await sheet()), await sheet());
  w.close();
}

if (section(9, 'BOOST ALL with a leg the wallet never answers (60 s)')) {
  const w = await stubWallet({ keysend: { [P.artists[1]]: 'silent' } });
  await open(w, { all: true, sats: 100 });
  await boostUnanswered(w, () => w.keysends().some((k) => k.params.pubkey === P.artists[1]));
  t.equal('the line', await line(), '210 of 300 sats confirmed as paid. Artist 2 is unconfirmed: look below before you boost again.');
  const row = String(await js(`[...${DIALOG}.querySelectorAll('li')].find((li) => li.querySelector('[data-track-outcome]'))?.innerText ?? ''`)).replace(/\s+/g, ' ');
  t.ok('the track shows ?, with the sats that are known', /Song 2/.test(row) && /10 of 100 sats confirmed as paid/.test(row) && /\?/.test(row) && !/✗/.test(row), row);
  t.ok('below, it says what to do, and names the artist', /1 unconfirmed — your wallet didn.t answer in time\. These may already have been paid; check your wallet before boosting again\.\s*· Artist 2 \(90 sats\)/.test(await sheet()), await sheet());
  t.equal('it says what a new boost would do', await text('[data-pays-again]'), 'A new boost pays everyone again, also the ones who were paid.');
  t.ok('nothing says "not paid"', !/not paid/i.test(await sheet()));
  w.close();
}

/** Signed in. The WebLN extension is picked too, so a wallet is there after the sign-out and RETRY stays. */
const SIGNED_IN = { 'bmb:npub': nip19.npubEncode(userPk), 'bmb:signer': 'nip07', 'bmb:webln_picked': 'quiet', 'e2e:webln': '1' };
async function signOut() {
  // Under the window, where a session can end by itself: the account menu in the page.
  const MENU = `[...document.querySelectorAll('[role="menu"]')].find((m) => /sign out/i.test(m.innerText || ''))`;
  await js(`[...document.querySelectorAll('button[aria-haspopup="menu"]')].find((b) => /^Account:/.test(b.getAttribute('aria-label') || ''))?.click()`);
  await until(`!!${MENU}`, 5000);
  await js(`[...${MENU}.querySelectorAll('button')].find((b) => /^sign out$/i.test(b.textContent.trim()))?.click()`);
  await until(`!localStorage.getItem('bmb:npub') || [...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Sign out anyway')`, 5000);
  await js(`[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Sign out anyway')?.click()`);
}

if (section(10, 'a sign-out while the window is open')) {
  const w = await stubWallet();
  lnurlRefuses = true;
  await open(w, { store: SIGNED_IN });
  await boost();
  t.equal('one leg waits for a retry', await line(), '400 of 420 sats paid. App fee was not paid.');
  const RETRY = button(/^retry 1 unsent$/i);
  const paid = () => w.asked.filter((a) => /^pay_/.test(a.method)).length;
  const before = [paid(), lnurlAsked];
  await signOut();
  t.ok('the account is signed out, and the window still stands', await until(`!localStorage.getItem('bmb:npub')`, 5000) && await isOpen());
  t.ok('RETRY is there', await until(`!!${RETRY} && !${RETRY}.disabled`, 5000), await sheet());
  lnurlRefuses = false;
  await js(`${RETRY}?.click()`);
  const said = `(${DIALOG}?.querySelector('[role="alert"]')?.innerText ?? '')`;
  await until(`!!${said}`, 5000);
  t.equal('it says whose boost it is, and never to boost again', await js(said), 'Only the account that made this boost can send the rest.');
  await wait(1500);
  t.equal('nothing is asked of a wallet or of an address', [paid(), lnurlAsked, await js('window.__enabled')], [...before, 0]);
  await wait(3000); // the confetti of the 400 sats has landed
  await shot('boost-other-account', true);
  await view(390);
  const wide = await wait(300).then(layout);
  t.ok('390 px: no sideways overflow', wide.card[0] <= wide.card[1] && wide.page[0] <= wide.page[1], JSON.stringify(wide));
  if (SHOTS) console.log(`       390 px: card ${wide.card}, page ${wide.page}`);
  w.close();
}

if (section(11, 'a sign-out while a payment is on its way')) {
  const w = await stubWallet({ keysend: { [P.city]: 'silent' } });
  await open(w, { store: SIGNED_IN });
  await pressSend();
  for (const end = Date.now() + 15000; !w.silentAt && Date.now() < end;) await wait(50);
  t.ok('the first payment is on its way', !!w.silentAt);
  await signOut();
  t.ok('the account is signed out', await until(`!localStorage.getItem('bmb:npub')`, 5000));
  await page.skip(w.silentAt + 55000 - time());
  await until(SETTLED, 35000);
  t.equal('the line', await line(), '0 of 420 sats confirmed as paid. DV and App fee were not paid. CityBeach is unconfirmed: look below before you boost again.');
  const said = (await sheet()).replace(/\s+/g, ' ');
  t.ok('the first one is unconfirmed', /1 unconfirmed — your wallet didn.t answer in time\./.test(said), said);
  t.ok('the others say why', said.includes('2 failed — why The wallet changed before this was paid. Nothing was sent to these recipients.'), said);
  t.ok('nothing says "cancelled"', !/cancelled/i.test(said), said);
  t.ok('RETRY is there for the two', await until(`!!${button(/^retry 2 unsent$/i)}`, 5000), said);
  t.equal('the wallet was asked for one payment', w.asked.filter((x) => /^pay_/.test(x.method)).length, 1);
  await shot('boost-wallet-changed', true);
  w.close();
}

t.equal('no page errors', pageErrors, []);
console.log(`\n${t.count - t.fails}/${t.count} passed`);
await exit(t.fails ? 1 : 0);
