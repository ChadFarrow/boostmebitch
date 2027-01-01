// Pins what happens to the wallet of an account when that account leaves: a sign-out, a switch to
// another account, a session that ends, Disconnect. The Spark wallet closes at once, and what was
// started for one account stays with that account.
//
// Usage:
//   npm run check:sparkclose
//
// Run it after ANY edit to `lib/v4v/spark.ts`, to the way `lib/v4v/boost.ts` hands a leg to a
// wallet, or to how `lib/v4v/streaming.ts` notices another account.
//
// THE REAL MODULES RUN HERE (spark.ts, boost.ts, streaming.ts, the store and the storage), so the
// wiring between them is tested and not a copy of it. Three things are stand-ins: the Spark SDK
// (`globalThis.__sdk`: its cleanup is as slow as a test wants, it can hang, fail, and open late), the
// NWC payment call, and `fetch` (two Lightning addresses that make an invoice). No socket opens, no
// wallet is real, and nothing is paid. Node loads the TypeScript with `--experimental-transform-types`.
//
// Time runs 100 times faster for `setTimeout`, so a wait of 30 s takes 0.3 s here.

import { registerHooks } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = new URL('../', import.meta.url);

// ── The browser that the modules expect ──────────────────────────────────────
const memory = () => {
  const m = new Map();
  const api = { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); }, key: (i) => [...m.keys()][i] ?? null, clear: () => m.clear() };
  // `Object.keys(localStorage)` lists the saved names, as in a browser.
  return new Proxy(api, {
    get: (t, k) => (k === 'length' ? m.size : t[k] ?? m.get(k)),
    ownKeys: () => [...m.keys()],
    getOwnPropertyDescriptor: (_, k) => (m.has(k) ? { value: m.get(k), enumerable: true, configurable: true } : undefined),
  });
};
globalThis.localStorage = memory();
globalThis.sessionStorage = memory();
globalThis.window = globalThis;
globalThis.addEventListener = () => {};
globalThis.removeEventListener = () => {};
const FASTER = 100;
const realTimeout = globalThis.setTimeout;
globalThis.setTimeout = (f, ms = 0, ...a) => realTimeout(f, ms / FASTER, ...a);
/** The one-second clock of the streaming engine: the test makes each second itself. */
let everySecond = null;
globalThis.setInterval = (f) => { everySecond = f; return 1; };
globalThis.clearInterval = () => {};
let later = 0;
const realNow = Date.now.bind(Date);
Date.now = () => realNow() + later;
/** Real milliseconds. */
const wait = (ms) => new Promise((r) => realTimeout(r, ms));
const until = async (is, ms = 2000) => { for (let t = 0; t < ms; t += 5) { if (is()) return true; await wait(5); } return is(); };
console.info = () => {}; // the payment code tells each leg's way
const warned = [];
console.warn = (...a) => { warned.push(a.join(' ')); };

// ── The Lightning addresses ──────────────────────────────────────────────────
/** Set: the callback of an address waits for it before it answers with an invoice. */
let invoiceHold = null;
/** What the callback of an address says in place of an invoice, by its name. */
let refuses = {};
const json = (x) => new Response(JSON.stringify(x), { status: 200, headers: { 'content-type': 'application/json' } });
globalThis.fetch = async (input) => {
  const u = String(input);
  const at = /^https:\/\/pay\.test\/\.well-known\/lnurlp\/(\w+)$/.exec(u);
  if (at) return json({ tag: 'payRequest', callback: `https://pay.test/cb/${at[1]}`, minSendable: 1000, maxSendable: 1e11, commentAllowed: 0, metadata: '[]' });
  const cb = /^https:\/\/pay\.test\/cb\/(\w+)\?amount=(\d+)/.exec(u);
  if (cb) {
    if (invoiceHold) await invoiceHold;
    if (refuses[cb[1]]) return json({ status: 'ERROR', reason: refuses[cb[1]] });
    return json({ pr: `lnbc${Number(cb[2]) / 100}n1${cb[1]}` });
  }
  return new Response('', { status: 404 });
};

// ── The Spark SDK ────────────────────────────────────────────────────────────
const gate = () => { let open; const p = new Promise((r) => { open = r; }); return { p, open }; };
/** Every wallet that was opened, in order. */
let wallets = [];
/** For the next wallet that opens: what its initialize, its cleanup and its payments wait for. */
let next = {};
globalThis.__sdk = {
  async initialize({ mnemonicOrSeed }) {
    const how = next; next = {};
    const w = {
      seed: mnemonicOrSeed, paid: [], cleaned: 0, closed: false,
      async payLightningInvoice({ invoice }) {
        w.paid.push(invoice);
        w.asked?.();
        await how.pay?.p;
        const no = w.says?.[invoice.split('n1').pop()];
        if (no) throw new Error(no);
        if (w.closed) throw new Error('Failed to fetch');
        return {};
      },
      async createLightningInvoice() { return { invoice: { encodedInvoice: 'lnbc1' } }; },
      async getBalance() { await how.balance?.p; if (w.closed) throw new Error('Failed to fetch'); return { satsBalance: { available: 21n } }; },
      async cleanup() {
        w.cleaned += 1;
        if (how.cleanup === 'fails') throw new Error('cleanup failed');
        await how.cleanup?.p;
        w.closed = true;
      },
      on() {}, off() {},
    };
    starts.push(mnemonicOrSeed);
    await how.open?.p;
    if (how.fails) throw new Error('Failed to fetch');
    wallets.push(w);
    return { wallet: w };
  },
};
/** The seeds that `initialize` was called with, in order: also one that did not open yet. */
let starts = [];

const NWC_STAND_IN = `data:text/javascript,${encodeURIComponent(`
  import { NwcNotAttemptedError, NwcIndeterminateError, routingFailureProvesUnpaid, shouldDemoteAddress } from '${new URL('lib/v4v/nwc-errors.ts', ROOT).href}';
  export { NwcNotAttemptedError, NwcIndeterminateError, routingFailureProvesUnpaid, shouldDemoteAddress };
  export const nwcPayInvoice = (i) => globalThis.__nwcPay(i);
  export const nwcKeysend = () => globalThis.__nwcPay('keysend');
  export const keysendPreimage = () => ({ preimage: 'aa', paymentHash: 'bb' });
  export const nwcFetchCapabilities = async () => [];
`)}`;
registerHooks({ resolve(name, ctx, go) {
  if (name === '@buildonspark/spark-sdk') return { url: 'data:text/javascript,export const SparkWallet = globalThis.__sdk;', shortCircuit: true };
  if (name === './nwc' && ctx.parentURL?.endsWith('/lib/v4v/boost.ts')) return { url: NWC_STAND_IN, shortCircuit: true };
  const base = name.startsWith('@/') ? new URL(name.slice(2), ROOT) : /^\.\.?\//.test(name) && ctx.parentURL?.startsWith('file:') ? new URL(name, ctx.parentURL) : null;
  if (base && !base.pathname.includes('/node_modules/')) {
    for (const end of ['', '.ts', '/index.ts', '.tsx']) {
      const url = base.href + end;
      if (/\.[mc]?[jt]sx?$/.test(url) && existsSync(fileURLToPath(url))) return go(url, ctx);
    }
  }
  return go(name, ctx);
} });
const load = (path) => import(new URL(path, ROOT).href);
const spark = await load('lib/v4v/spark.ts');
const { useApp } = await load('lib/store.ts');
const { storage } = await load('lib/storage.ts');
const { sendBoost, pickRail, payerOf, payStampInvoice } = await load('lib/v4v/boost.ts');
const { retryableLegs, explainPaymentError } = await load('lib/util.ts');

// ── The report ───────────────────────────────────────────────────────────────
let fails = 0;
let count = 0;
const eq = (label, got, want) => {
  count++;
  const [g, x] = [JSON.stringify(got), JSON.stringify(want)];
  if (g === x) console.log(`  ok    ${label}`);
  else { fails++; console.error(`  FAIL  ${label}\n          expected ${x}\n          actual   ${g}`); }
};

// ── Two accounts ─────────────────────────────────────────────────────────────
const A = { pubkey: 'a'.repeat(64), npub: 'npub1a' };
const B = { pubkey: 'b'.repeat(64), npub: 'npub1b' };
const SEED_A = 'seed of a';
const SEED_B = 'seed of b';
const signIn = (id) => { useApp.getState().setIdentity(id); if (id) storage.npub.set(id.npub); else storage.npub.clear(); };
const open = (id, mnemonic) => spark.sparkInitFromMnemonic({ mnemonic, ownerPubkey: id.pubkey });
const fresh = async (id = A) => {
  await spark.sparkDisconnect();
  await wait(20);
  wallets = []; starts = []; next = {}; invoiceHold = null; warned.length = 0;
  localStorage.clear(); sessionStorage.clear();
  signIn(id);
};
const block = (...names) => ({ type: 'lightning', method: 'keysend', recipients: names.map((n, i) => ({ name: n, type: 'lnaddress', address: `${n}@pay.test`, split: 50 - i })) });
const boost = (names, more = {}) => sendBoost({ value: block(...names), totalSats: 100 * names.length, boostagram: { action: 'boost', message: '' }, feedGuid: undefined, rail: 'spark', ...more });
const payees = (w) => w.paid.map((i) => i.split('n1').pop());
/** What the window says of a leg that did not pay. */
const why = (r) => { const { code, nothingSent, action } = explainPaymentError(r.error); return [code, nothingSent, action ?? null, !!r.stopped]; };
const CHANGED = ['wallet_changed', true, null, false];

console.log('1. Sign-out while the cleanup of the Spark SDK is slow');
await fresh();
next = { cleanup: gate() };
let slow = next.cleanup;
await open(A, SEED_A);
eq('the wallet is open', [spark.hasSpark(), pickRail()], [true, 'spark']);
void spark.sparkDisconnect();
signIn(null);
eq('no wallet at once', [spark.hasSpark(), spark.sparkOwner(), pickRail()], [false, null, null]);
signIn(B);
await spark.sparkPayInvoice('lnbc1x').catch(() => {});
eq('the closed wallet stays quiet', wallets[0].paid, []);
slow.open();
await until(() => wallets[0].closed);
eq('the SDK is cleaned up one time', [wallets[0].cleaned, wallets[0].closed], [1, true]);

console.log('\n2. A new sign-in while the old cleanup still runs');
await fresh();
next = { cleanup: gate() }; slow = next.cleanup;
await open(A, SEED_A);
void spark.sparkDisconnect();
signIn(B);
const opening = open(B, SEED_B);
await wait(10);
eq('the next wallet waits for the cleanup', starts, [SEED_A]);
slow.open();
await opening;
await wait(20);
eq('then it is open, and stays open', [starts, spark.hasSpark(), spark.sparkOwner()], [[SEED_A, SEED_B], true, B.pubkey]);

console.log('\n3. A cleanup that fails, and one that never ends');
for (const [how, cleanup] of [['fails', 'fails'], ['never ends', gate()]]) {
  await fresh();
  next = { cleanup };
  await open(A, SEED_A);
  const closed = await Promise.race([spark.sparkDisconnect().then(() => true), wait(200).then(() => false)]);
  eq(`${how}: Disconnect ends`, [closed, spark.hasSpark()], [true, false]);
  signIn(B);
  await open(B, SEED_B).catch(() => {});
  eq(`${how}: the next wallet opens`, [spark.hasSpark(), spark.sparkOwner()], [true, B.pubkey]);
}

console.log('\n4. Sign-out while a wallet is still opening');
for (const [who, id] of [['nobody signs in', null], ['another account signs in', B]]) {
  await fresh();
  next = { open: gate() };
  const late = next.open;
  const init = open(A, SEED_A).catch(() => {});
  await until(() => starts.length === 1);
  void spark.sparkDisconnect();
  signIn(id);
  late.open();
  await init;
  await wait(20);
  eq(`${who}: the late wallet does not open`, [spark.hasSpark(), pickRail()], [false, null]);
  eq(`${who}: ...and its SDK is cleaned up`, wallets[0].cleaned, 1);
}
await fresh();
next = { open: gate() };
const again = next.open;
const first = open(A, SEED_A).catch(() => {});
await until(() => starts.length === 1);
void spark.sparkDisconnect();
signIn(A);
const second = open(A, SEED_A);
again.open();
await first; await second;
eq('the same account signs in again: its wallet opens', [spark.hasSpark(), spark.sparkOwner()], [true, A.pubkey]);
await fresh();
signIn(B);
await open(A, SEED_A).catch(() => {});
signIn(null);
await open(A, SEED_A).catch(() => {});
eq('a restore that waited for a signer opens nothing after its account left', [starts, spark.hasSpark()], [[], false]);

console.log('\n4b. A sign-up starts its wallet before the account is in the store');
await fresh(null);
await spark.sparkInitFromMnemonic({ mnemonic: SEED_A, ownerPubkey: A.pubkey, signUp: true });
await spark.sparkPayInvoice('lnbc1x').catch((e) => { warned.push(e.message); });
eq('it pays nothing before its account is signed in', [wallets[0].paid, retryableLegs([{ ok: false, sats: 1, error: warned.pop() }])], [[], [0]]);
spark.sparkKeepOnly(A.pubkey);
signIn(A);
eq('its own sign-in keeps it', [spark.hasSpark(), spark.sparkOwner()], [true, A.pubkey]);
spark.sparkKeepOnly(B.pubkey);
eq("another account's sign-in closes it", spark.hasSpark(), false);
await fresh(null);
next = { open: gate() };
const signUp = next.open;
const half = spark.sparkInitFromMnemonic({ mnemonic: SEED_A, ownerPubkey: A.pubkey, signUp: true }).catch(() => {});
await until(() => starts.length === 1);
spark.sparkKeepOnly(B.pubkey);
signUp.open();
await half;
eq('...also while it is still opening', [spark.hasSpark(), wallets[0].cleaned], [false, 1]);

console.log('\n4c. A balance that is read while the wallet closes');
await fresh();
next = { balance: gate() };
const read = next.balance;
await open(A, SEED_A);
const info = spark.sparkGetInfo();
void spark.sparkDisconnect();
await until(() => wallets[0].closed);
read.open();
eq('no number, and no failure on the screen of the next account', [await info, spark.sparkLastFailure()], [null, null]);

console.log('\n4d. A wallet that did not open, and the next account');
await fresh();
next = { fails: true };
await open(A, SEED_A).catch(() => {});
eq('its own account reads why', spark.sparkLastFailure()?.op, 'connect');
spark.sparkKeepOnly(A.pubkey);
eq('...also after it signs in again', spark.sparkLastFailure()?.op, 'connect');
spark.sparkKeepOnly(B.pubkey);
eq("the next account does not read another account's failure", spark.sparkLastFailure(), null);

console.log('\n4e. Two wallets of one account: the one of the key, then the one of the backup or a pasted seed');
await fresh();
await open(A, SEED_A);
next = { open: gate() };
const pasted = next.open;
const paste = open(A, SEED_B).then(() => 'open', (e) => e.message);
await until(() => starts.length === 2);
void spark.sparkDisconnect({ onlyOpen: true });
eq('the open one can close alone', spark.hasSpark(), false);
pasted.open();
eq('...and the one that was still opening opens', [await paste, spark.sparkSeedIsActive(SEED_B)], ['open', true]);
await fresh();
next = { pay: gate() };
const swap = next.pay;
await open(A, SEED_A);
const across = boost(['x', 'y']);
await until(() => wallets[0].paid.length === 1);
await open(A, SEED_B);
eq('a wallet that was replaced pays its payment first', wallets[0].cleaned, 0);
swap.open();
const two = await across;
eq('a boost stays with the wallet that it started on', [payees(wallets[0]), wallets[1].paid, two[0].ok, why(two[1])], [['x'], [], true, CHANGED]);
await until(() => wallets[0].cleaned === 1);
eq('...and that one is cleaned up then', [wallets[0].cleaned, wallets[1].cleaned, spark.hasSpark()], [1, 0, true]);

console.log('\n5. A payment that already started when the person signs out');
await fresh();
next = { pay: gate() };
const pays = next.pay;
await open(A, SEED_A);
const one = boost(['x']);
await until(() => wallets[0].paid.length === 1);
void spark.sparkDisconnect();
signIn(null);
await wait(20);
pays.open();
const [r1] = await one;
eq('it keeps its own result: paid', [r1.ok, r1.error ?? null], [true, null]);
eq('it was sent one time', wallets[0].paid.length, 1);
await until(() => wallets[0].cleaned === 1);
eq('the SDK is cleaned up after it', wallets[0].cleaned, 1);

console.log('\n6. A boost with more legs, and another account in the middle of it');
await fresh();
next = { pay: gate() };
const legs = next.pay;
await open(A, SEED_A);
const run = boost(['x', 'y', 'z']);
await until(() => wallets[0].paid.length === 1);
void spark.sparkDisconnect();
signIn(B);
legs.open();
await open(B, SEED_B);
const out = await run;
eq('the first leg is paid from the wallet that it started on', [payees(wallets[0]), out[0].ok], [['x'], true]);
eq('the boost stops there', wallets.slice(1).flatMap(payees), []);
eq('the legs that did not start say that nothing was sent', [out.map((r) => r.ok), retryableLegs(out)], [[true, false, false], [1, 2]]);
eq('...because the wallet changed: nobody pressed Cancel, and a new boost pays the first one twice', out.slice(1).map(why), [CHANGED, CHANGED]);

console.log('\n7. Another account while an invoice is on its way');
await fresh();
await open(A, SEED_A);
const inv = gate(); invoiceHold = inv.p;
const mid = boost(['x']);
await wait(20);
void spark.sparkDisconnect();
signIn(B);
await open(B, SEED_B);
inv.open();
const [r7] = await mid;
eq('the leg stops, and says that nothing was sent', [wallets.map((w) => w.paid.length), r7.ok, retryableLegs([r7]), why(r7)], [[0, 0], false, [0], CHANGED]);

console.log('\n7b. The stamp of a site note');
await fresh();
await open(A, SEED_A);
const ofBoost = payerOf('spark');
await payStampInvoice('spark', 'lnbc50n1stamp', 5, ofBoost);
eq('the wallet that paid the boost pays it', payees(wallets[0]), ['stamp']);
eq('with another payer it stops', [await payStampInvoice('spark', 'lnbc50n1stamp', 5, B.pubkey).then(() => 'paid', () => 'refused'), wallets[0].paid.length], ['refused', 1]);

console.log('\n8. The same on NWC');
const NWC_A = `nostr+walletconnect://${'a1'.repeat(32)}?relay=wss://localhost&secret=${'2'.repeat(64)}`;
const NWC_B = `nostr+walletconnect://${'b3'.repeat(32)}?relay=wss://localhost&secret=${'4'.repeat(64)}`;
const nwc = await load('lib/v4v/nwc-state.ts');
await fresh();
void nwc.saveNwcUri(NWC_A);
const asked = [];
const nwcGate = gate();
globalThis.__nwcPay = async (i) => { asked.push([nwc.loadNwcUri() === NWC_A ? 'a' : 'b', i.split('n1').pop()]); await nwcGate.p; return 'preimage'; };
const onNwc = boost(['x', 'y'], { rail: 'nwc' });
await until(() => asked.length === 1);
nwc.clearNwcUri();
signIn(B);
void nwc.saveNwcUri(NWC_B);
nwcGate.open();
const n = await onNwc;
eq('the boost stops after the first leg', asked, [['a', 'x']]);
eq('...and the second leg may be sent again', [n[0].ok, n[1].ok, retryableLegs(n)], [true, false, [1]]);
nwc.clearNwcUri();
void nwc.saveNwcUri(NWC_A);
asked.length = 0;
eq('a boost with no change of wallet pays each leg', [(await boost(['x', 'y'], { rail: 'nwc' })).map((r) => r.ok), asked.length], [[true, true], 2]);
nwc.clearNwcUri();

console.log('\n8b. NWC: another connection while the string of this one is still read');
const real = await load('lib/v4v/nwc.ts');
const dials = [];
globalThis.WebSocket = class { constructor(u) { dials.push(String(u)); setTimeout(() => this.onerror?.(new Error('no network')), 1); } close() {} addEventListener() {} removeEventListener() {} send() {} };
for (const [how, pay] of [['an invoice', () => real.nwcPayInvoice('lnbc1x')], ['a keysend', () => real.nwcKeysend({ pubkey: 'c'.repeat(66), amount_msat: 1000 })]]) {
  await fresh();
  storage.nwcId.set('the-connection-of-a');
  const paid = pay().then(() => 'paid', (e) => e);
  void nwc.saveNwcUri(NWC_B);
  const e = await paid;
  eq(`${how} is not sent`, [dials.length, why({ error: e.message }), e.name], [0, CHANGED, 'NwcNotAttemptedError']);
  nwc.clearNwcUri();
}

console.log('\n9. Streaming: another account while an item plays');
const { startStreamingEngine, stopStreamingEngine, settlePlayedOut, streamingStatus, tryMissedAgain, missedStatus } = await load('lib/v4v/streaming.ts');
const item = {
  podcast: { id: 7, podcastGuid: 'feed-7', title: 'Show', value: block('x') },
  episode: { id: 70, guid: 'ep-70', feedId: 7, podcastGuid: 'feed-7', title: 'Episode', value: block('x') },
};
/** `n` seconds of sound. */
const hear = async (n) => {
  for (let i = 0; i < n; i++) {
    later += 1000;
    useApp.setState({ positionSec: useApp.getState().positionSec + 1 });
    everySecond();
    await null;
  }
};
/** What waits on the disk: whose, and how many sats. */
const saved = () => storage.streamPending.list().map(({ balance: b }) => [b.npub ?? null, Math.round(Object.values(b.buckets).reduce((n, m) => n + m, 0) / 1000)]).sort();
const listen = async () => {
  storage.streaming.setRate(60);
  storage.streaming.setOn(true);
  useApp.setState({ current: item, positionSec: 0, isPlaying: false });
  startStreamingEngine();
  useApp.setState({ isPlaying: true });
};
await fresh();
await open(A, SEED_A);
await listen();
await hear(31);
eq('the item streams, and nothing is due yet', [streamingStatus().active, wallets[0].paid.length], [true, 0]);
void spark.sparkDisconnect();
signIn(null);
signIn(B);
await open(B, SEED_B);
await hear(590);
await wait(30);
eq('the ten minutes to a payment start again for the next account', wallets[1].paid, []);
await hear(20);
await until(() => wallets[1].paid.length > 0);
const heardByA = saved().find(([who]) => who === A.npub)?.[1] ?? 0;
eq('what the first account heard waits for it on the disk', heardByA >= 28 && heardByA <= 31, true);
const sentByB = wallets[1].paid.reduce((n, i) => n + Number(/^lnbc(\d+)n/.exec(i)[1]) / 10, 0);
eq('each account has its own count', [wallets[0].paid.length, sentByB > 590 && sentByB <= 610], [0, true]);
stopStreamingEngine();

console.log('\n10. Streaming: a payment that stands in line while the account changes');
await fresh();
next = { pay: gate() };
const line = next.pay;
await open(A, SEED_A);
useApp.setState({ isPlaying: false });
await listen();
await hear(1300);
await until(() => wallets[0].paid.length === 1);
eq('one payment is on its way, and one stands in line', wallets[0].paid.length, 1);
void spark.sparkDisconnect();
signIn(null);
signIn(B);
await open(B, SEED_B);
line.open();
await wait(30);
await hear(2);
eq('the one in line does not start', [wallets[0].paid.length, wallets[1].paid.length], [1, 0]);
eq('its sats wait for the account that heard them', saved().filter(([who]) => who === A.npub).reduce((n, [, x]) => n + x, 0) > 500, true);
eq('the log of the payment that was on its way is its own account\'s', [storage.streamed.get(A.npub).filter((e) => e.ok).length, storage.streamed.get(B.npub).length], [1, 0]);
stopStreamingEngine();

console.log('\n10b. Streaming: a sign-out with no wallet after it, and then another item');
const other = {
  podcast: { id: 8, podcastGuid: 'feed-8', title: 'Other show', value: block('y') },
  episode: { id: 80, guid: 'ep-80', feedId: 8, podcastGuid: 'feed-8', title: 'Other episode', value: block('y') },
};
/** The records of A: how many sats, and if only its own item can send them. */
const ofA = () => storage.streamPending.list().filter(({ balance: b }) => b.npub === A.npub).map(({ balance: b }) => [Math.round(Object.values(b.buckets).reduce((n, m) => n + m, 0) / 1000), !!b.itemOnly]);
await fresh();
await open(A, SEED_A);
useApp.setState({ isPlaying: false });
await listen();
await hear(61);
void spark.sparkDisconnect();
signIn(null);
await hear(20);
const [left] = ofA();
eq('what A heard with a wallet waits as such', [left?.[0] >= 58 && left?.[0] <= 61, left?.[1]], [true, false]);
useApp.setState({ current: other, positionSec: 0 });
await hear(20);
signIn(B);
await hear(20);
eq('another item does not remove it', ofA(), [left]);
signIn(A);
await open(A, SEED_A);
useApp.setState({ isPlaying: false });
await hear(1);
useApp.setState({ isPlaying: true });
await hear(5);
await until(() => wallets[1].paid.length > 0);
eq('A signs in again and presses play: it goes to the show that A heard', [payees(wallets[1]).includes('x'), ofA().filter(([n]) => n === left?.[0])], [true, []]);
stopStreamingEngine();

console.log('\n10c. Streaming: the account changes while the invoice of a payment is on its way');
await fresh();
await open(A, SEED_A);
useApp.setState({ isPlaying: false, current: item });
await listen();
const due = gate(); invoiceHold = due.p;
await hear(615);
await wait(20);
void spark.sparkDisconnect();
signIn(null);
signIn(B);
await open(B, SEED_B);
await hear(2);
due.open(); invoiceHold = null;
await wait(40);
await hear(2);
eq('nothing is paid, and the sats wait for A as they were', [wallets.map((w) => w.paid.length), ofA().reduce((n, [x]) => n + x, 0) > 580, ofA().some(([, only]) => only)], [[0, 0], true, false]);
eq('the next account reads no failure of it', [streamingStatus().lastError ?? null, streamingStatus().stopped, storage.streamed.get(B.npub).length], [null, false, 0]);
stopStreamingEngine();

console.log('\n10d. Streaming: another tab signs in as another account');
await fresh();
await open(A, SEED_A);
useApp.setState({ isPlaying: false });
await listen();
await hear(300);
storage.npub.set(B.npub); // the other tab: the disk says B, and this page still holds A and its wallet
await hear(310);
await until(() => wallets[0].paid.length > 0);
await hear(1);
eq('this page goes on as its own account', [storage.streamed.get(A.npub).filter((e) => e.ok).length, storage.streamed.get(B.npub).length, storage.streamPending.list().some(({ balance: b }) => b.npub === B.npub)], [1, 0, false]);
stopStreamingEngine();

console.log('\n10e. Streaming: another tab signs in and connects its own NWC wallet');
await fresh();
void nwc.saveNwcUri(NWC_A);
const sent = [];
const inLine = gate();
globalThis.__nwcPay = async () => { sent.push(nwc.loadNwcUri() === NWC_A ? 'a' : 'b'); await inLine.p; return 'preimage'; };
useApp.setState({ isPlaying: false, current: item });
await listen();
await hear(1300);
await until(() => sent.length === 1);
storage.npub.set(B.npub); // the other tab: one NWC connection for the whole device
void nwc.saveNwcUri(NWC_B);
inLine.open();
await wait(20);
await hear(700);
useApp.setState({ isPlaying: false });
await hear(1);
useApp.setState({ isPlaying: true });
await hear(30);
await wait(20);
eq('this page asks that wallet for nothing', sent, ['a']);
eq('...and what it heard waits for its own account', [ofA().reduce((n, [x]) => n + x, 0) > 1300, ofA().some(([, only]) => only), streamingStatus().lastError ?? null], [true, false, null]);
stopStreamingEngine();
nwc.clearNwcUri();

console.log('\n10f. Streaming per track: the account changes in the middle of a song');
const song = {
  podcast: { id: 9, podcastGuid: 'feed-9', title: 'Album', medium: 'music', value: block('x') },
  episode: { id: 90, guid: 'song-90', feedId: 9, podcastGuid: 'feed-9', title: 'Song', duration: 60, value: block('x') },
};
const nextSong = { podcast: song.podcast, episode: { ...song.episode, id: 91, guid: 'song-91', title: 'Next song' } };
/** Sats that a wallet was asked for. */
const paidBy = (w) => w.paid.map((i) => Number(/^lnbc(\d+)n/.exec(i)[1]) / 10);
/** `current` plays to its end, and then the next one is in the player, as `<Player>` does it. */
const endsAt = async (current, sec, after) => { settlePlayedOut(current, sec); useApp.setState({ current: after, positionSec: 0 }); await hear(1); await wait(30); };
const perTrack = async () => {
  await listen();
  storage.streaming.setMode('track');
  storage.streaming.setAmount(100);
  useApp.setState({ current: song });
};
await fresh();
await open(A, SEED_A);
useApp.setState({ isPlaying: false });
await perTrack();
await hear(40);
void spark.sparkDisconnect();
signIn(B);
await open(B, SEED_B);
await hear(20);
await endsAt(song, 60, nextSong);
eq('the one who hears it end pays it, once; the other pays nothing for it', [paidBy(wallets[0]), paidBy(wallets[1]), ofA().reduce((n, [x]) => n + x, 0)], [[], [100], 0]);
void spark.sparkDisconnect();
signIn(A);
await open(A, SEED_A);
useApp.setState({ current: song, positionSec: 0 });
await hear(60);
await endsAt(song, 60, nextSong);
eq('the first account plays it whole later: one amount from its own wallet', [paidBy(wallets[0]), paidBy(wallets[1]), paidBy(wallets[2])], [[], [100], [100]]);
stopStreamingEngine();

console.log('\n10g. Streaming per track: the amount of a song stands in line while the account changes');
await fresh();
next = { pay: gate() };
const songLine = next.pay;
await open(A, SEED_A);
useApp.setState({ isPlaying: false });
await perTrack();
await hear(60);
await endsAt(song, 60, nextSong);
await hear(59);
await endsAt(nextSong, 60, other);
eq('the amount of the first song is on its way, and that of the second stands in line', paidBy(wallets[0]), [100]);
void spark.sparkDisconnect();
signIn(B);
await open(B, SEED_B);
songLine.open();
await wait(30);
await hear(5);
eq('the second one waits whole for the account that heard it, and the next account pays nothing', [paidBy(wallets[0]), paidBy(wallets[1]), ofA().filter(([n]) => n > 0)], [[100], [], [[100, false]]]);
stopStreamingEngine();

console.log('\n10h. Streaming: "Try all again once" is for the account that missed the shares');
/** One share of `sats` for `who`, as the engine puts it on the list. */
const missed = (who, sats) => {
  const value = { ...block(who), recipients: [{ ...block(who).recipients[0], split: 100 }] };
  const now = Date.now();
  return { id: who, why: 'no_route', times: 1, alone: true, balance: { key: 'feed-7::ep-70', buckets: { '': sats * 1000 }, creditedAt: {}, anonMsat: {}, noneMsat: {}, lastPositionSec: 30, lastTickMs: now, lastSettleMs: now, savedMs: now, item: { episode: { ...item.episode, value: undefined }, podcast: { ...item.podcast, value: undefined } }, payees: { '': { value } } } };
};
const listOf = (id) => storage.streamMissed.list(id.npub).map((m) => [m.id, m.balance.buckets['']]);
await fresh();
storage.streamMissed.add(A.npub, [missed('x', 30), missed('y', 20)]);
eq('the list is on the disk', listOf(A).sort(), [['x', 30_000], ['y', 20_000]]);
void spark.sparkDisconnect();
signIn(B);
await open(B, SEED_B);
tryMissedAgain(A.npub);
tryMissedAgain(B.npub);
await wait(40);
eq('another account on this browser cannot pay it, and does not take it away', [paidBy(wallets[0]), listOf(A).length, listOf(B), missedStatus()], [[], 2, [], { trying: false, said: null }]);
void spark.sparkDisconnect();
signIn(A);
tryMissedAgain(A.npub);
eq('no wallet: the press is not the one try', [missedStatus().said, listOf(A).length], ['No wallet is connected, so nothing was sent. The list stays.', 2]);
storage.npub.set(B.npub); // another tab: one NWC connection for the whole device, and it is B's now
void nwc.saveNwcUri(NWC_B);
sent.length = 0;
tryMissedAgain(A.npub);
await wait(40);
eq('another tab signed in with its own NWC wallet: neither', [missedStatus().said, listOf(A).length, sent], ['Another tab signed in with another account, so nothing was sent. The list stays.', 2, []]);
nwc.clearNwcUri();
storage.npub.set(A.npub);
const firstTry = gate();
next = { pay: firstTry };
await open(A, SEED_A);
tryMissedAgain(A.npub);
tryMissedAgain(A.npub);
const mine = wallets[1];
await until(() => mine.paid.length === 1);
eq('the list is off the disk when the first payment goes out', [listOf(A), missedStatus().trying], [[], true]);
void spark.sparkDisconnect();
signIn(null);
signIn(B);
await open(B, SEED_B);
firstTry.open();
await until(() => !missedStatus().trying);
const [firstPaid] = payees(mine);
eq('the account changes in the middle: the wallet of the next one pays nothing', [payees(mine).length, paidBy(wallets[2])], [1, []]);
eq('...what was not tried goes back to its own account, and the next one reads nothing of it', [listOf(A).map(([who]) => who), listOf(B), missedStatus().said], [['x', 'y'].filter((who) => who !== firstPaid), [], null]);
void spark.sparkDisconnect();
signIn(A);
await open(A, SEED_A);
tryMissedAgain(A.npub);
await until(() => !missedStatus().trying);
eq('the next press of that account pays the rest, once', [payees(wallets[3]), listOf(A), /^Sent all \d\d sats\.$/.test(missedStatus().said)], [['x', 'y'].filter((who) => who !== firstPaid), [], true]);
eq('both count as sent, in its own log', [storage.streamed.get(A.npub).reduce((n, e) => n + (e.ok ? e.sats : 0), 0), storage.streamed.get(B.npub)], [50, []]);

console.log('\n10i. …and what stops it, or keeps a share on the list, is a word of our own wallet');
/** One press of A on a list of 30 for x, 20 for y and 10 for z. What the wallet paid, what stays, and the words. */
const press = async () => {
  const w = wallets.at(-1);
  w.paid.length = 0;
  tryMissedAgain(A.npub);
  await until(() => !missedStatus().trying);
  return { asked: payees(w).sort(), stays: listOf(A).map(([who]) => who).sort(), said: missedStatus().said };
};
const three = () => storage.streamMissed.add(A.npub, [missed('x', 30), missed('y', 20), missed('z', 10)]);
for (const words of ['No payment provider available', 'the wallet changed before this was paid', 'payment engine failed to load', 'insufficient balance']) {
  three();
  refuses = { x: `Sorry.\n${words}` };
  eq(`an address that refuses with "${words}" holds nobody up`, await press(), { asked: ['y', 'z'], stays: [], said: 'Sent 30 of 60 sats. 30 sats did not reach x: the address gave no invoice.' });
}
refuses = {};
three();
// The real words of the SDK (0.16.0, `SparkValidationError`), from before it asks for the payment of the invoice.
const TOO_FEW = 'Total target amount exceeds available balance [field: targetAmounts, value: 30, expected: less than or equal to 2, clientEnv: js-spark-sdk/0.16.0 browser]';
wallets.at(-1).says = { x: TOO_FEW, y: TOO_FEW };
const onDisk = [];
wallets.at(-1).asked = () => onDisk.push(listOf(A).map(([who]) => who).sort());
eq('too few sats in the wallet: those shares stay, and the small one goes out', await press(), { asked: ['x', 'y', 'z'], stays: ['x', 'y'], said: 'Sent 10 sats. 50 sats stay on the list: not enough sats in your wallet.' });
const firstKept = payees(wallets.at(-1)).filter((who) => who !== 'z')[0];
eq('...and each one is on the disk again before the next payment, for a page that closes', [onDisk[0], onDisk[payees(wallets.at(-1)).indexOf(firstKept) + 1]], [[], [firstKept]]);
wallets.at(-1).says.y = 'PAYMENT_FAILED';
eq('an error that nobody knows may have paid: it is off the list', await press(), { asked: ['x', 'y'], stays: ['x'], said: 'Sent 0 of 20 sats. 20 sats to y may or may not have arrived (no clear answer came). 30 sats stay on the list: not enough sats in your wallet.' });
eq('an empty wallet: nothing was sent, and the list stays', await press(), { asked: ['x'], stays: ['x'], said: 'Nothing was sent. 30 sats stay on the list: not enough sats in your wallet.' });
wallets.at(-1).says = {};
eq('sats in the wallet again: the next press pays it', await press(), { asked: ['x'], stays: [], said: 'Sent all 30 sats.' });

console.log('\n11. The callers, read from their source');
const source = (path) => readFileSync(new URL(path, ROOT), 'utf8');
for (const [path, sends] of [['components/boost-modal/index.tsx', 3], ['components/boost-all-modal.tsx', 2]]) {
  const calls = source(path).split('await sendBoost({').slice(1).map((s) => /^\s+payer(: sent\.payer)?,$/m.test(s.slice(0, s.indexOf('});'))));
  eq(`${path}: each payment of a press names the wallet of that press`, calls, Array(sends).fill(true));
}
for (const path of ['components/nwc-wallet.tsx', 'components/nostr-auth/index.tsx']) {
  // `sessionUri` is the one that a sign-in on the same tab reads back, for its own account, at once.
  const saves = source(path).split(/saveNwcUri\((?:uri)\)/).slice(0, -1).map((s) => /storage\.npub\.get\(\) [!=]== id(entity)?\.npub\)/.test(s.slice(-160)));
  eq(`${path}: a connection that was waited for comes back only for its own account`, saves.length > 0 && saves.every(Boolean), true);
}
const auth = source('components/nostr-auth/index.tsx');
const complete = auth.slice(auth.indexOf('function completeSignIn('));
eq('each sign-in closes the wallet of another account, also when nobody was signed in', complete.indexOf('sparkKeepOnly(id.pubkey);') > 0 && complete.indexOf('sparkKeepOnly(id.pubkey);') < complete.indexOf('if (identity && identity.pubkey'), true);

console.log(`\n${fails ? `${fails} of ${count} checks FAILED.` : `All ${count} checks passed.`}`);
process.exit(fails ? 1 : 0);
