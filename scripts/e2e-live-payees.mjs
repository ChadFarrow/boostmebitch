// WHO A BOOST ON A NOSTR LIVE STREAM PAYS, in a real browser: it presses BOOST and
// SEND on real pages and records which address each invoice came from.
//
// THE RULE (Chad, 2026-12-19): the `zap` splits of a stream count when the host
// signed the event, when the host's NIP-53 proof is on it, or when a platform in
// `LIVE_PLATFORMS` published it. Otherwise the boost goes to the host. One function
// decides, `liveHosting` (lib/nostr/live-payees.ts, pinned by `check:livepayees`);
// this script pins the wiring: both pages, the /live list, and which broadcast
// `/live/<npub>` opens.
//
// WHAT IT PINS:
//   1. /live/<npub>, the host signed the event: the splits are paid, by weight.
//   2. /live/<npub>, published by another key with the host's proof: the splits too.
//   3. The same with a proof that is for another broadcast: the host alone.
//   4. /live/<npub> and /stream/<naddr>, published by another key with no proof: the
//      host alone.
//   5. The host has no Lightning address: BOOST is closed with "Stream has no value
//      block" in words, and nobody is paid.
//   6. A broadcast with two hosts: `/live/<npub>` pays the host of the link.
//   7. Which broadcast `/live/<npub>` opens: the host's own, then one with the host's
//      proof, then any other, whatever started last. A live one opens ahead of a
//      planned one.
//   8. The /live list: the card pays the same, and a broadcast that names other
//      payees while the page is open pays the new ones.
//   9. One payee of a split cannot be read: BOOST is closed on the page and on the
//      card, so nobody gets that person's share, and the card opens at the refresh
//      after the relay answers.
//  10. The address is the one of the newest profile on the relays, also when the read index
//      and the names on the device have an earlier one. When the relays say nothing, it is
//      the one that they told this device before (`e2e:payeeread` has every such case).
//  11. PLAY, or a press on the title, before the card has its BOOST, and a player that closes
//      before its page has it: the BOOST of the player opens when the relays answer.
//  12. The list refreshes while the pass before still waits for a slow relay: a newer version of
//      a show stays on the card when that pass ends.
//  13. The last show leaves the list while the wallet still has a boost: its window stays, with
//      the answer, and no window opens by itself when the show comes back.
//  14. Two presses of one BOOST open one window. Two cards pressed before a window is drawn
//      open two: SEND of the one below starts its tap guard when the one on top closes.
// A platform's event cannot be made here (its key is its own): `check:livepayees`.
//
// Usage:
//   npm run build && npm run e2e:server -- start -p 4090 -H 127.0.0.1
//   APP_URL=http://127.0.0.1:4090 npm run e2e:livepayees
// `ONLY=1,4` runs those sections alone. `SHOTS=<dir>` saves the review-gate pictures.
//
// NOTHING LEAVES THE MACHINE, and nothing is paid. Every relay socket of the page goes
// to one local relay, the Lightning addresses are answered here, the wallet is a WebLN
// stand-in that moves nothing, "Don't post" is set, and every key is made for the run.

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PICK_WEBLN, SEEN_WHATS_NEW, checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { createRelay } from './local-relay.mjs';
import { fakeBolt11 } from './fake-bolt11.mjs';
import { finalizeEvent, generateSecretKey, getPublicKey, nip19 } from 'nostr-tools';
import { schnorr } from '@noble/curves/secp256k1';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';

const APP = process.env.APP_URL ?? 'http://127.0.0.1:4090';
const SHOTS = process.env.SHOTS;
const ONLY = (process.env.ONLY ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const LNURL_HOST = 'pay.e2e.invalid';
await requireApp(`${APP}/privacy`, `Nothing is serving ${APP}. Start it as the header says.`);
const t = checker();
const section = (n, name) => {
  if (ONLY.length && !ONLY.includes(String(n))) return false;
  console.log(`\n--- ${n}. ${name} ---`);
  return true;
};
const now = () => Math.floor(Date.now() / 1000);

// ---- people and events -----------------------------------------------------------
/** A key whose kind:0 the relay takes the question for and never answers. */
let silent = null;
const relay = createRelay({
  port: 0, log: null,
  reqDelay: (filters) => (silent && filters.some((f) => f.kinds?.includes(0) && f.authors?.includes(silent)) ? Infinity : 0),
});
const RELAY = `ws://127.0.0.1:${await relay.ready}`;
const seeder = new WebSocket(RELAY);
await new Promise((r, j) => { seeder.onopen = r; seeder.onerror = j; });
const put = (e) => seeder.send(JSON.stringify(['EVENT', e]));

const profile = (sk, name, pays, age) => finalizeEvent({
  kind: 0, created_at: now() - age, tags: [],
  content: JSON.stringify({ name, display_name: name, ...(pays ? { lud16: `${name}@${LNURL_HOST}` } : {}) }),
}, sk);
/** A key with a kind:0; `pays` gives it the address `<name>@pay.e2e.invalid`. */
function person(name, pays = true) {
  const sk = generateSecretKey();
  const pk = getPublicKey(sk);
  put(profile(sk, name, pays, 100));
  return { name, sk, pk, npub: nip19.npubEncode(pk) };
}
/** NIP-53: the participant signs sha256 of the event's address. */
const proofOf = (who, publisher, d) => bytesToHex(schnorr.sign(sha256(utf8ToBytes(`30311:${publisher.pk}:${d}`)), who.sk));
const hostTag = (who, proof) => ['p', who.pk, '', 'Host', ...(proof ? [proof] : [])];
const split = (who, weight) => ['zap', who.pk, '', String(weight)];
/** Publishes one version of a broadcast and answers its page's address. */
function stream(publisher, d, { title, status = 'live', starts = now() - 600, at = now(), tags = [] }) {
  put(finalizeEvent({
    kind: 30311, created_at: at, content: '',
    tags: [['d', d], ['title', title], ['status', status], ['starts', String(starts)], ['streaming', `https://${LNURL_HOST}/${d}.m3u8`], ...tags],
  }, publisher.sk));
  return `/stream/${nip19.naddrEncode({ kind: 30311, pubkey: publisher.pk, identifier: d, relays: [] })}`;
}

// ---- the browser -----------------------------------------------------------------
const { page } = await launchChrome({
  name: 'live-payees',
  args: ['--disable-gpu', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'],
});
const { send, js, until } = page;
const invoices = new Map(); // bolt11 -> { name, sats }
const paid = [];
/** What the read index says about the live shows. Null: there is no index. */
let indexed = null;
let indexAsks = 0;
page.on(async (m) => {
  if (process.env.DEBUG && m.method === 'Runtime.consoleAPICalled') {
    console.log(`  [page] ${m.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 300)}`);
  }
  if (m.method === 'Runtime.bindingCalled' && m.params.name === 'bmbPaid') paid.push(invoices.get(m.params.payload) ?? { name: 'UNKNOWN', sats: 0 });
  if (m.method !== 'Fetch.requestPaused') return;
  const { requestId, request } = m.params;
  const u = new URL(request.url);
  const answer = (code, body) => send('Fetch.fulfillRequest', {
    requestId, responseCode: code,
    responseHeaders: [{ name: 'content-type', value: 'application/json' }, { name: 'access-control-allow-origin', value: '*' }, { name: 'cache-control', value: 'no-store' }],
    body: Buffer.from(JSON.stringify(body)).toString('base64'),
  }).catch(() => {});
  const wellKnown = /^\/\.well-known\/lnurlp\/([\w-]+)$/.exec(u.pathname);
  if (u.host === LNURL_HOST && wellKnown) {
    return answer(200, { tag: 'payRequest', callback: `https://${LNURL_HOST}/cb/${wellKnown[1]}`, minSendable: 1000, maxSendable: 1e9, metadata: '[["text/plain","e2e"]]', commentAllowed: 255 });
  }
  if (u.host === LNURL_HOST && u.pathname.startsWith('/cb/')) {
    const amountMsat = Number(u.searchParams.get('amount'));
    const hash = bytesToHex(sha256(utf8ToBytes(`e2e-${invoices.size}`)));
    const pr = fakeBolt11({ amountMsat, fields: [{ tag: 's', hex: '22'.repeat(32) }, { tag: 'p', hex: hash }, { tag: 'd', text: 'e2e' }] });
    invoices.set(pr, { name: u.pathname.slice(4), sats: amountMsat / 1000 });
    return answer(200, { pr, routes: [] });
  }
  if (indexed && u.pathname === '/api/nostr/index' && u.searchParams.get('path') === '/feed/live') { indexAsks++; return answer(200, indexed); }
  // No keysend well-known, no BoostBox: each leg is a plain LNURL one.
  return answer(404, { error: 'e2e: not here' });
});
await send('Page.enable');
await send('Runtime.enable');
await send('Network.enable');
await send('Network.setBypassServiceWorker', { bypass: true });
await send('Runtime.addBinding', { name: 'bmbPaid' });
await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/*' }, { urlPattern: `https://${LNURL_HOST}/*` }] });
await send('Page.addScriptToEvaluateOnNewDocument', { source: `
  (() => {
    ${SEEN_WHATS_NEW}
    ${PICK_WEBLN}
    try { localStorage.setItem('bmb:rail_pref', 'webln'); localStorage.setItem('bmb:share_nostr', '0'); } catch {}
    window.webln = {
      enable: async () => {}, getBalance: async () => ({ balance: 5000 }),
      getInfo: async () => ({ node: { alias: 'e2e' }, methods: ['getInfo', 'getBalance', 'sendPayment'] }),
      sendPayment: async (pr) => {
        window.bmbPaid(pr);
        // Section 13: a wallet that answers when the test says so, and how.
        if (window.__walletWaits) { const say = await new Promise((r) => { window.__walletSays = r; }); window.__walletSays = null; if (say !== 'paid') throw new Error(say); }
        return { preimage: '00'.repeat(32) };
      },
    };
    // Section 8 moves the page's clock past the list's 45 s refresh floor.
    const realNow = Date.now.bind(Date);
    window.__skew = 0;
    Date.now = () => realNow() + window.__skew;
    const Real = window.WebSocket;
    function WS(url, p) {
      const own = /^wss?:\\/\\/(localhost|127\\.0\\.0\\.1)(:\\d+)?\\/_next\\//.test(String(url));
      return new Real(own ? url : ${JSON.stringify(RELAY)}, p);
    }
    WS.prototype = Real.prototype;
    Object.assign(WS, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 });
    window.WebSocket = WS;
  })();
` });

const FIELD = `document.querySelector('[role="dialog"] input[inputmode="numeric"], [role="dialog"] input[type="number"]')`;
const BOOST = `[...document.querySelectorAll('button')].filter((b) => /BOOST$/.test(b.textContent.trim()) && b.getClientRects().length && !b.closest('[data-mini-player]')).at(-1)`;
const SEND = `[...document.querySelectorAll('[role="dialog"] button')].find((b) => /^send [\\d,]+ sats?$/i.test(b.textContent.trim()))`;
const CLOSED = `document.querySelector('[data-boost-closed]')?.textContent.trim() ?? null`;
const text = async () => String(await js('document.body.innerText')).replace(/\s+/g, ' ').slice(0, 300);
const shot = async (name) => {
  if (!SHOTS) return;
  for (const [kind, width, height, deviceScaleFactor, mobile] of [['phone', 390, 844, 3, true], ['desktop', 1280, 800, 1, false]]) {
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor, mobile });
    await wait(400);
    const r = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(SHOTS, `${name}-${kind}.png`), Buffer.from(r.result?.data ?? r.data, 'base64'));
    if (mobile) console.log(`  ${name}: scrollWidth ${await js('document.documentElement.scrollWidth')} clientWidth ${await js('document.documentElement.clientWidth')}`);
  }
  await send('Emulation.clearDeviceMetricsOverride');
};

async function open(path) {
  await send('Page.navigate', { url: `${APP}${path}` });
  await until('document.readyState === "complete"', 30000);
}
/** 100 sats through the open modal → who was paid, biggest first. */
async function sendHundred() {
  if (!(await until(`!!(${FIELD})`, 15000))) return `no boost window: ${await text()}`;
  const mark = paid.length;
  await js(`(() => { const f = ${FIELD}; f.focus(); f.select(); return 1; })()`);
  await send('Input.insertText', { text: '100' });
  // The tap guard on SEND, then the press.
  if (!(await until(`!!(${SEND}) && !(${SEND}).disabled`, 15000))) return `SEND stays off: ${await text()}`;
  await wait(700);
  await js(`(${SEND}).click()`);
  let last = -1;
  for (let i = 0; i < 40; i++) {
    const n = paid.length;
    if (n > mark && n === last) break;
    last = n;
    await wait(300);
  }
  return paid.slice(mark).map((p) => `${p.name} ${p.sats}`).join(', ') || 'nobody';
}
/** Opens a page of the player and boosts 100 sats. */
async function boostAt(path, title) {
  await open(path);
  if (!(await until(`document.body.innerText.includes(${JSON.stringify(title)})`, 30000))) return `not open: ${await text()}`;
  if (!(await until(`(!!(${BOOST}) && !(${BOOST}).disabled) || !!document.querySelector('[data-boost-closed]')`, 20000))) return `BOOST never settled: ${await text()}`;
  const closed = await js(CLOSED);
  if (closed) return `closed: ${closed}`;
  await js(`(${BOOST}).click()`);
  return sendHundred();
}
const live = (who) => `/live/${who.npub}`;
/** The BOOST of one card on /live, and 100 sats through it. */
const card = (title) => `[...document.querySelectorAll('button[aria-label="Boost this stream"]')].find((b) => { let n = b; while ((n = n.parentElement) && n !== document.body) { const s = n.innerText; if (s.includes(${JSON.stringify(title)})) return !/Eight|Nine|Ten|Eleven/.test(s.replace(${JSON.stringify(title)}, '')); } return false; })`;
const boostCard = async (title) => {
  if (!(await until(`!!(${card(title)})`, 30000))) return `no boost on the card: ${await text()}`;
  await js(`(${card(title)}).click()`);
  return sendHundred();
};
/** The list's next refresh: the page's clock goes past its 45 s floor. */
const refreshList = () => js(`(() => { window.__skew += 50000; window.dispatchEvent(new Event('focus')); return 1; })()`);

// ----------------------------------------------------------------------------------
if (section(1, 'The host signed the event: its splits are paid')) {
  const host = person('host1');
  const guest = person('guest1');
  stream(host, 's1', { title: 'One own show', tags: [split(host, 80), split(guest, 20)] });
  await wait(150);
  t.equal('80 to the host, 20 to the guest', await boostAt(live(host), 'One own show'), 'host1 80, guest1 20');
}

if (section(2, 'Another key published it, and the host\'s proof is on it: its splits are paid')) {
  const host = person('host2');
  const studio = person('studio2');
  stream(studio, 's2', { title: 'Two proof show', tags: [hostTag(host, proofOf(host, studio, 's2')), split(host, 70), split(studio, 30)] });
  await wait(150);
  t.equal('70 to the host, 30 to the studio', await boostAt(live(host), 'Two proof show'), 'host2 70, studio2 30');
}

if (section(3, 'A proof for another broadcast: the host alone')) {
  const host = person('host3');
  const studio = person('studio3');
  stream(studio, 's3', { title: 'Three old proof', tags: [hostTag(host, proofOf(host, studio, 'last-week')), split(studio, 100)] });
  await wait(150);
  t.equal('100 to the host', await boostAt(live(host), 'Three old proof'), 'host3 100');
}

if (section(4, 'Another key published it, with no proof: the host alone')) {
  const host = person('host4');
  const publisher = person('publisher4');
  const addr = stream(publisher, 's4', { title: 'Four no proof', tags: [hostTag(host), split(publisher, 100)] });
  await wait(150);
  t.equal('/live/<npub>: 100 to the host', await boostAt(live(host), 'Four no proof'), 'host4 100');
  for (const [path, name] of SHOTS ? [[live(host), 'live-npub'], [addr, 'stream-naddr']] : []) {
    await open(path);
    await until(`!!(${BOOST}) && !(${BOOST}).disabled`, 20000);
    await shot(name);
  }
  t.equal('/stream/<naddr>: 100 to the host', await boostAt(addr, 'Four no proof'), 'host4 100');
}

if (section(5, 'The host has no Lightning address: BOOST is closed')) {
  const host = person('host5', false);
  const publisher = person('publisher5');
  const addr = stream(publisher, 's5', { title: 'Five no address', tags: [hostTag(host)] });
  const other = person('host5b', false);
  stream(publisher, 's5b', { title: 'Five with splits', tags: [hostTag(other), split(publisher, 100)] });
  await wait(150);
  const none = /^closed: .*no value block/i;
  const a = await boostAt(live(host), 'Five no address');
  t.ok('/live/<npub> says there is no value block', none.test(a), a);
  await shot('live-npub-closed');
  const b = await boostAt(addr, 'Five no address');
  t.ok('/stream/<naddr> says so too', none.test(b), b);
  const c = await boostAt(live(other), 'Five with splits');
  t.ok('a split of the publisher does not open it', none.test(c), c);
}

if (section(6, 'Two hosts: /live/<npub> pays the host of the link')) {
  const first = person('first6');
  const second = person('second6');
  const addr = stream(first, 's6', { title: 'Six two hosts', tags: [hostTag(first), hostTag(second), split(first, 100)] });
  await wait(150);
  t.equal('the second host\'s link pays the second host', await boostAt(live(second), 'Six two hosts'), 'second6 100');
  t.equal('the broadcast\'s own link pays its splits', await boostAt(addr, 'Six two hosts'), 'first6 100');
}

if (section(7, 'Which broadcast /live/<npub> opens')) {
  const host = person('host7');
  const studio = person('studio7');
  const publisher = person('publisher7');
  const opened = async (titles) => {
    await open(live(host));
    const has = (x) => `document.body.innerText.includes(${JSON.stringify(x)})`;
    await until(titles.map(has).join(' || '), 30000);
    for (const x of titles) if (await js(has(x))) return x;
    return `none: ${await text()}`;
  };
  const ALL = ['Seven other key', 'Seven with proof', 'Seven own show'];
  stream(host, 's7-planned', { title: 'Seven planned', status: 'planned', starts: now() - 86400 * 30 });
  stream(publisher, 's7-other', { title: ALL[0], starts: now() - 10, tags: [hostTag(host)] });
  await wait(150);
  t.equal('alone on the air, beside a planned one: it opens', await opened(ALL), ALL[0]);
  stream(studio, 's7-proof', { title: ALL[1], starts: now() - 900, tags: [hostTag(host, proofOf(host, studio, 's7-proof'))] });
  await wait(150);
  t.equal('the one with the host\'s proof goes first', await opened(ALL), ALL[1]);
  stream(host, 's7-own', { title: ALL[2], starts: now() - 7200 });
  await wait(150);
  t.equal('the host\'s own goes before both', await opened(ALL), ALL[2]);
}

if (section(8, 'The /live list')) {
  const host = person('host8');
  const guest = person('guest8');
  const publisher = person('publisher8');
  stream(publisher, 's8', { title: 'Eight list show', tags: [hostTag(host), split(publisher, 100)] });
  stream(publisher, 's8b', { title: 'Eight changing show', at: now() - 60, tags: [split(publisher, 100)] });
  await wait(150);
  await open('/live');
  t.equal('another key published it: the card pays the host', await boostCard('Eight list show'), 'host8 100');
  await open('/live');
  await until(`!!(${card('Eight list show')})`, 30000);
  await shot('live-list');
  t.equal('a show with no host tag pays its own splits', await boostCard('Eight changing show'), 'publisher8 100');
  // The next version of the same broadcast names a host, with the page open.
  await open('/live');
  await until(`!!(${card('Eight changing show')})`, 30000);
  stream(publisher, 's8b', { title: 'Eight changing show', tags: [hostTag(guest), split(publisher, 100)] });
  await wait(300);
  await refreshList();
  await wait(6000);
  t.equal('a new version that names a host: the card pays that host', await boostCard('Eight changing show'), 'guest8 100');
}

if (section(9, 'One payee of a split cannot be read: nobody gets that share')) {
  const host = person('host9');
  const guest = person('guest9');
  const addr = stream(host, 's9', { title: 'Nine own show', tags: [split(host, 80), split(guest, 20)] });
  await wait(150);
  silent = host.pk;
  await open(addr);
  await until(`document.body.innerText.includes('Nine own show')`, 30000);
  const why = `document.querySelector('[data-boost-closed]')?.dataset.boostClosed`;
  await until(`${why} || (!!(${BOOST}) && !(${BOOST}).disabled)`, 60000);
  t.equal('the page: BOOST is closed, because the read failed', (await js(`${why} ?? null`)) ?? 'BOOST is open', 'unread');
  await open('/live');
  await until(`document.body.innerText.includes('Nine own show')`, 30000);
  // The read of the card gives up before this; an open ⚡ would show by then.
  const opened = await until(`!!(${card('Nine own show')})`, 20000);
  t.ok('the card has no boost', !opened);
  silent = null;
  await refreshList();
  t.equal('the relay answers: the card opens, and pays both', await boostCard('Nine own show'), 'host9 80, guest9 20');
}

if (section(10, 'The relays, the read index and the device have two versions of a profile')) {
  const host = person('host10');
  const addr = stream(host, 's10', { title: 'Ten own show' });
  await wait(150);
  const early = profile(host.sk, 'early10', true, 30 * 86400);
  const names = () => js(`JSON.parse(localStorage.getItem('bmb:profile4:${host.pk}') ?? 'null')?.v?.name ?? null`);
  await js(`(() => { localStorage.setItem('bmb:profile4:${host.pk}', JSON.stringify({ t: Date.now(), v: ${early.content} })); return 1; })()`);
  t.equal('the page pays as the relays say', await boostAt(addr, 'Ten own show'), 'host10 100');
  indexed = { streams: [...relay.events.values()].filter((e) => e.kind === 30311 && e.pubkey === host.pk), profiles: [early] };
  await open('/live');
  t.equal('the card pays as the relays say', await boostCard('Ten own show'), 'host10 100');
  t.ok('...and the list had asked the index', indexAsks > 0);
  silent = host.pk;
  await open('/live');
  t.ok('the relays say nothing: the list has the name of the index', await until(`JSON.parse(localStorage.getItem('bmb:profile4:${host.pk}') ?? 'null')?.v?.name === 'early10'`, 15000), await names());
  t.equal('...and its card pays as the relays told this device', await boostCard('Ten own show'), 'host10 100');
  t.equal('...and so does the page', await boostAt(live(host), 'Ten own show'), 'host10 100');
  silent = null;
  indexed = null;
}

if (section(11, 'A press before the card has its BOOST')) {
  const host = person('host11');
  const addr = stream(host, 's11', { title: 'Eleven own show' });
  await wait(150);
  const boostOf = (bar) => `[...document.querySelectorAll('button')].find((b) => /BOOST/i.test(b.textContent + (b.getAttribute('aria-label') ?? '')) && b.getClientRects().length && ${bar ? '' : '!'}b.closest('[data-mini-player]'))`;
  const press = async (which) => {
    silent = host.pk;
    await open('/live');
    const at = `[...document.querySelectorAll('button')].filter((b) => ${which}).find((b) => { let n = b; while ((n = n.parentElement) && n !== document.body) { const x = n.innerText; if (x.includes('Eleven own show')) return !/Eight|Nine|Ten /.test(x); } return false; })`;
    if (!(await until(`!!(${at})`, 30000))) return `no card: ${await text()}`;
    if (await js(`!!(${card('Eleven own show')})`)) return 'the card had its BOOST before the press';
    await js(`(${at}).click()`);
    return null;
  };
  const pays = async (bar, had) => {
    if (had) return had;
    if (!(await until(`!!(${boostOf(bar)})`, 15000))) return `no BOOST in the player: ${await text()}`;
    if (!(await js(`(${boostOf(bar)}).disabled`))) return 'BOOST was open before the relays answered';
    silent = null;
    if (!(await until(`!(${boostOf(bar)})?.disabled`, 20000))) return `BOOST stays closed: ${await js(`(${boostOf(bar)})?.title ?? ''`)}`;
    await js(`(${boostOf(bar)}).click()`);
    return sendHundred();
  };
  t.equal('PLAY: the bar pays when the relays answered', await pays(true, await press(`/PLAY$/.test(b.textContent.trim())`)), 'host11 100');
  t.equal('the title: the page of the show does too', await pays(false, await press(`b.title === 'Open Eleven own show'`)), 'host11 100');
  // The show plays on in the bar when the listener closes the player, and that leaves the page.
  const closed = async (path) => {
    silent = host.pk;
    await open(path);
    if (!(await until(`!!(${boostOf(false)})`, 30000))) return `no BOOST in the player: ${await text()}`;
    if (!(await js(`(${boostOf(false)}).disabled`))) return 'BOOST was open before the relays answered';
    await js(`document.querySelector('[aria-label="Close fullscreen player"]').click()`);
    if (!(await until(`location.pathname !== ${JSON.stringify(path)}`, 10000))) return 'the page is still there';
    return null;
  };
  t.equal('the player of /live/<npub> closed: the bar pays too', await pays(true, await closed(live(host))), 'host11 100');
  t.equal('...and of /stream/<naddr>', await pays(true, await closed(addr)), 'host11 100');
  silent = null;
}

if (section(12, 'Two passes of the list at once')) {
  const [host, slow] = [person('host12'), person('slow12')];
  const at = now() - 60;
  const shows = (version) => `document.body.innerText.includes('Twelve ${version} version')`;
  stream(host, 's12', { title: 'Twelve first version', at, tags: [split(slow, 1)] });
  await wait(150);
  silent = slow.pk; // the first pass waits about 4 s for this payee
  await open('/live');
  t.ok('the list has the first version', await until(shows('first'), 30000), await text());
  const from = Date.now();
  stream(host, 's12', { title: 'Twelve second version', at: at + 30, tags: [split(host, 1)] });
  await wait(150);
  await refreshList();
  t.ok('a refresh brings the second one, while the first pass still waits', (await until(shows('second'), 3000)) && Date.now() - from < 3500, `${Date.now() - from} ms`);
  await js(`(() => { window.__back = 0; window.__watch = setInterval(() => { if (${shows('first')}) window.__back += 1; }, 20); return 1; })()`);
  await wait(8000);
  t.equal('...and it stays when that pass ends', [await js('window.__back'), await js(shows('second'))], [0, true]);
  await js('clearInterval(window.__watch)');
  t.equal('its card pays its own payee', await boostCard('Twelve second version'), 'host12 100');
  silent = null;
}

if (section(13, 'The list gets empty while a boost window is open')) {
  const host = person('host13');
  const DIALOG = `document.querySelector('[role="dialog"]')`;
  const said = async () => String(await js(`${DIALOG}?.innerText ?? 'no window'`)).replace(/\s+/g, ' ');
  const at = now() - 120;
  let version = 0;
  /** The next version of the one show that the relay has. */
  const show = async (status) => { stream(host, 's13', { title: 'Thirteen own show', status, at: at + ++version, tags: [split(host, 1)] }); await wait(150); };
  /** /live with this show alone, and its boost window open. */
  const opens = async () => {
    for (const [id, e] of relay.events) if (e.kind === 30311) relay.events.delete(id);
    await show('live');
    await open('/live');
    if (!(await until(`!!(${card('Thirteen own show')})`, 30000))) return `no boost on the card: ${await text()}`;
    await js(`(${card('Thirteen own show')}).click()`);
    return '';
  };
  /** ...with 100 sats sent: the wallet has it, and waits. */
  const sending = async () => {
    const shut = await opens();
    if (shut) return shut;
    await js('window.__walletWaits = true');
    const sent = await sendHundred();
    return (await until('!!window.__walletSays', 5000)) ? sent : `the wallet was not asked: ${sent}`;
  };
  const gone = `!document.body.innerText.includes('Live on Nostr')`;
  const ends = async () => { await show('ended'); await refreshList(); await wait(2500); };
  const returns = async () => { await show('live'); await refreshList(); await wait(2500); };

  t.equal('before Send: the window is open', await opens(), '');
  await until(`!!(${FIELD})`, 15000);
  await ends();
  t.ok('the show ends: the list is empty, and the window is still there for the same payee', (await js(gone)) && (await said()).includes('Thirteen own show'), await said());
  t.equal('...and Send pays that payee', await sendHundred(), 'host13 100');

  t.equal('a boost is on its way, and the wallet has not answered', await sending(), 'host13 100');
  await ends();
  t.ok('the show ends: the window of the boost stays', (await said()).includes('host13'), await said());
  await shot('held-sending');
  await js(`window.__walletSays?.('the wallet said no')`);
  await wait(1500);
  await shot('held-answered');
  t.ok('...and says what came of it', /0 of 100 sats paid|host13 was not paid/.test(await said()), await said());
  await returns();
  t.ok('the show comes back: it is the same window, with the same answer', /0 of 100 sats paid|host13 was not paid/.test(await said()), await said());

  t.equal('the same again, and this one is paid', await sending(), 'host13 100');
  const mark = paid.length;
  await ends();
  await js(`window.__walletSays?.('paid')`);
  await wait(4000);
  t.ok('a boost that paid everybody closes its own window', !(await js(`!!${DIALOG}`)), await said());
  t.ok('...and the list is empty', await js(gone), await text());
  await returns();
  t.ok('the show comes back: no window opens by itself', !(await js(`!!${DIALOG}`)), await said());
  t.equal('...and nothing was paid a second time', paid.length - mark, 0);
}

if (section(14, 'Two presses before a window is drawn')) {
  const a = person('host14a');
  const b = person('host14b');
  for (const [id, e] of relay.events) if (e.kind === 30311) relay.events.delete(id);
  stream(a, 's14a', { title: 'Fourteen first show', tags: [split(a, 1)] });
  stream(b, 's14b', { title: 'Fourteen second show', tags: [split(b, 1)] });
  await wait(150);
  await open('/live');
  await js(`localStorage.setItem('bmb:boost_default', '100')`);
  // The closest box around the button that names a show of this section: its own card.
  const [first, second] = ['Fourteen first show', 'Fourteen second show'].map((title) => `[...document.querySelectorAll('button[aria-label="Boost this stream"]')].find((b) => { let n = b; while (n && !n.innerText.includes('Fourteen')) n = n.parentElement; return !!n && n.innerText.includes(${JSON.stringify(title)}) && (n.innerText.match(/Fourteen/g).length === 1); })`);
  t.ok('both cards have a BOOST', await until(`!!(${first}) && !!(${second})`, 30000), await text());
  const windows = () => js(`document.querySelectorAll('[role="dialog"]').length`);
  const CLOSE = `.querySelector('button[aria-label="Close"]')`;
  const armed = (n) => `(() => { const b = [...(document.querySelectorAll('[role="dialog"]')[${n}]?.querySelectorAll('button') ?? [])].find((x) => /^send 100 sats$/i.test(x.textContent.trim())); return !!b && !b.disabled; })()`;
  await js(`(() => { const b = ${first}; b.click(); b.click(); return 1; })()`);
  t.ok('two presses of one BOOST: the window opens', await until(armed(0), 15000), await text());
  t.equal('...one window', await windows(), 1);
  await js(`document.querySelector('[role="dialog"]')${CLOSE}.click()`);
  await wait(800);
  t.equal('...and nothing is under it', await windows(), 0);

  await js(`(() => { const a = ${first}, b = ${second}; a.click(); b.click(); return 1; })()`);
  t.ok('two cards: SEND of the window on top is ready', await until(armed(1), 15000), await text());
  await wait(1500);
  t.equal('...SEND of the one under it is not', await js(armed(0)), false);
  const ms = await js(`(async () => {
    const t0 = performance.now();
    document.querySelectorAll('[role="dialog"]')[1]${CLOSE}.click();
    while (document.querySelectorAll('[role="dialog"]').length > 1 || !${armed(0)}) { if (performance.now() - t0 > 8000) return -1; await new Promise((r) => setTimeout(r, 20)); }
    return Math.round(performance.now() - t0);
  })()`);
  t.ok('the one on top closes: SEND under it is ready 0.7 s later, not at once', ms >= 650, `${ms} ms`);
  const left = String(await js(`document.querySelector('[role="dialog"]')?.innerText ?? 'no window'`)).replace(/\s+/g, ' ');
  t.ok('...and that window is the one of the first card', left.includes('Fourteen first show') && !left.includes('Fourteen second show'), left.slice(0, 300));
  await js(`localStorage.removeItem('bmb:boost_default')`);
}

seeder.close();
await relay.close();
console.log(`\n${t.count} checks, ${t.fails} failed`);
await exit(t.fails ? 1 : 0);
