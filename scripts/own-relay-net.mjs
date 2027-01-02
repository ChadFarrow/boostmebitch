// The relays and the browser of the tests of the app's own relay (`OWN_RELAY`, lib/beta.ts), for
// `e2e:ownlists` and `e2e:ownposts`: the shipping code runs in this process, as a build of the
// ALPHA site, which has the most lists (`--site=www` and `--site=beta` for the others), and each
// public address that it uses is MAPPED to a relay on 127.0.0.1. The fence ends the run on an address with no map entry.
//
// Import this FIRST, before anything that imports nostr-tools: it puts the fence and the map in
// the place of `WebSocket`.

// First of all here too. Moving it down disarms it.
import { relayGuard } from './no-public-relays.mjs';
import { register } from 'node:module';
register('./e2e-resolve-hook.mjs', import.meta.url);

import { createRelay } from './local-relay.mjs';
import { wait } from './cdp.mjs';

export { relayGuard };

export const SITE = process.argv.find((a) => a.startsWith('--site='))?.slice(7) ?? 'alpha';
delete process.env.NEXT_PUBLIC_BETA;
delete process.env.NEXT_PUBLIC_ALPHA;
if (SITE !== 'www') process.env[`NEXT_PUBLIC_${SITE.toUpperCase()}`] = '1';
export const REAL = process.env.OWN_RELAY_URL;

// ---- the relays, all on this machine ------------------------------------------
export const OWN = 'wss://relay.boostmebitch.com';
export const FOUR = ['wss://relay.damus.io', 'wss://relay.primal.net', 'wss://nos.lol', 'wss://relay.fountain.fm'];
/** More addresses that some list asks. They hold nothing and take nothing, like a relay that
 *  refuses the kind. */
export const MORE = ['wss://relay.ditto.pub', 'wss://chadf.nostr1.com', 'wss://purplepag.es', 'wss://relay.onlyboosts.social', 'wss://relay.zap.stream', 'wss://nostr.wine'];
const GONE = 'ws://127.0.0.1:9';
export const net = new Map(); // address → { url, relay, mode: 'ok' | 'gone' | 'silent' | 'late' | 'soon', got }
for (const at of [OWN, ...FOUR, ...MORE]) {
  const n = { mode: 'ok', no: MORE.includes(at) ? 'blocked: not this kind' : null, got: [], asked: 0 };
  n.relay = createRelay({
    port: 0, log: null,
    refuse: (e) => { heardAt = realNow(); n.got.push(e); return n.no ?? undefined; },
    reqDelay: () => { heardAt = realNow(); n.asked += 1; return { late: 2_500, soon: 200 }[n.mode] ?? 0; },
  });
  n.url = at === OWN && REAL ? REAL : `ws://127.0.0.1:${await n.relay.ready}`;
  net.set(at, n);
}
export const wire = []; // what the real relay answered
export const opened = []; // the address of each socket, in order
const Fenced = globalThis.WebSocket;
globalThis.WebSocket = class Mapped extends Fenced {
  constructor(url, protocols) {
    const n = net.get(String(url).replace(/\/+$/, '').toLowerCase());
    super(n ? (n.mode === 'gone' ? GONE : n.url) : url, protocols); // no entry: the fence ends the run
    this.net = n;
    opened.push(String(url).replace(/\/+$/, ''));
    if (n) n.opened = (n.opened ?? 0) + 1;
  }
  set onmessage(fn) {
    super.onmessage = fn && ((ev) => {
      if (this.net === net.get(OWN) && String(ev.data).startsWith('["OK"')) wire.push(JSON.parse(ev.data).slice(1));
      fn.call(this, ev);
    });
  }
  send(data) { if (this.net?.mode !== 'silent') super.send(data); }
};
export const slot = (e) => `${e.kind}:${e.pubkey}:${e.tags.find((x) => x[0] === 'd')?.[1] ?? ''}`;
export const inSlot = (at, e) => [...net.get(at).relay.events.values()].find((x) => slot(x) === slot(e)) ?? null;
export const hold = (at, e) => { const { events } = net.get(at).relay; const was = inSlot(at, e); if (was) events.delete(was.id); events.set(e.id, e); };

// ---- the browser this code expects, after the socket class ---------------------
const { finalizeEvent, getPublicKey, nip44 } = await import('nostr-tools');
export const disk = new Map();
/** `Object.keys` of it are the stored keys, as in a browser. */
const area = (m) => new Proxy({
  getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), clear: () => m.clear(),
  key: (i) => [...m.keys()][i] ?? null, get length() { return m.size; },
}, {
  ownKeys: () => [...m.keys()],
  getOwnPropertyDescriptor: (_, k) => (m.has(k) ? { value: m.get(k), enumerable: true, configurable: true } : undefined),
});
globalThis.localStorage = area(disk);
globalThis.sessionStorage = area(new Map());
const events = new EventTarget();
for (const m of ['addEventListener', 'removeEventListener', 'dispatchEvent']) globalThis[m] = events[m].bind(events);
globalThis.window = globalThis;
globalThis.location = { origin: 'http://localhost:3000', href: 'http://localhost:3000/', search: '', pathname: '/' };
globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
const element = () => ({ style: { setProperty() {} }, classList: { add() {}, remove() {}, toggle() {} }, dataset: {}, setAttribute() {}, removeAttribute() {}, getAttribute: () => null, hasAttribute: () => false, append() {}, appendChild() {}, remove() {} });
globalThis.document = Object.assign(new EventTarget(), {
  visibilityState: 'visible', documentElement: element(), body: element(), cookie: '', querySelector: () => null, querySelectorAll: () => [], createElement: element,
});
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { onLine: true, userAgent: 'e2e' } });
/** The account that is signed in. */
export let who = null;
export const beWho = (sk) => { who = sk; };
/** What was signed for the list of this case. The settings of the site go out beside any other. */
export let signed = 0;
let ours = '';
export const countFor = (e) => { ours = slot(e); signed = 0; atSign = null; };
/** `job` runs once, while the signer has the next request for that list. */
export const atNextSign = (job) => { atSign = job; };
let atSign = null;
/** The signer opens nothing now, as one that a page load does not ask. */
export const lock = (on) => { locked = on; };
let locked = false;
export const box = (sk) => nip44.v2.utils.getConversationKey(sk, getPublicKey(sk));
globalThis.nostr = {
  getPublicKey: async () => getPublicKey(who),
  signEvent: async (e) => { if (slot({ ...e, pubkey: getPublicKey(who) }) === ours) { signed += 1; const job = atSign; atSign = null; await job?.(); } said.push(`signed ${JSON.stringify(e).slice(0, 150)}`); return finalizeEvent(e, who); },
  nip44: { encrypt: async (_, text) => nip44.v2.encrypt(text, box(who)), decrypt: async (_, text) => { if (locked) throw new Error('the signer is locked'); return nip44.v2.decrypt(text, box(who)); } },
};

/** The time of the page moves on by hand: a return to the app is no look for five seconds. */
export let ahead = 0;
export const later = (ms) => { ahead += ms; };
export const realNow = Date.now;
Date.now = () => realNow() + ahead;
export const unhandled = [];
process.on('unhandledRejection', (e) => unhandled.push(e?.stack ?? String(e)));
export const said = [];
for (const m of ['info', 'warn']) console[m] = (...a) => said.push(a.join(' '));

export const until = async (is, ms = 4_000) => { const end = realNow() + ms; while (!is() && realNow() < end) await wait(20); return !!is(); };
/** When a relay last got something. */
let heardAt = 0;
export const quiet = () => until(() => realNow() - heardAt > 200, 6_000);
const { withPool } = await import('../lib/nostr/pool.ts');
/** The relays behave so from now on, with new sockets. What runs is done first. */
export const network = async (modes) => {
  await quiet();
  await withPool([], async (pool) => pool.close([...net.keys()]));
  for (const [at, n] of net) n.mode = (at === OWN ? modes.own : at !== modes.but && modes.others) || 'ok';
  // The wait of a second for a slow one is off for a minute after it was late (`waitBeside`).
  later(61_000);
};
/** Every relay is empty and takes what it takes on a good day. */
export const emptyRelays = () => {
  for (const [at, n] of net) { n.relay.events.clear(); n.got.length = 0; n.no = MORE.includes(at) ? 'blocked: not this kind' : null; }
};
