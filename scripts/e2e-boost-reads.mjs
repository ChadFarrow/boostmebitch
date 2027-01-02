// End-to-end for the boost READS: relay.onlyboosts.social is asked for boost notes
// beside the default relays, and for nothing else (`askBoostRelay`, lib/nostr/discover.ts).
//
// Usage:
//   npm run e2e:boostreads
//
// Needs no dev server and no browser: it drives the SHIPPING fetchers in this process,
// like e2e:boostrelay. NOTHING LEAVES THIS MACHINE: the public addresses are MAPPED to
// relays this script starts on 127.0.0.1, and the fence (no-public-relays.mjs) ends the
// run on an address with no map entry.
//
// What it pins, for the five reads (global, show, episode, sent by, received by):
//   1. A boost that only this relay holds is on the page. A boost on several relays is
//      there once.
//   2. This relay gets kind:1 boost queries only: no reply, profile, quote, deletion or
//      relay-list query. The default relays do get those (the control).
//   3. Silent, unreachable or stuck in the handshake, it costs the page no time, also a
//      page with no notes, where nothing else ends the read early.
//   4. A caller that names its relays gets exactly those.

// FIRST, before anything that imports nostr-tools. Moving it down disarms it.
import { relayGuard } from './no-public-relays.mjs';
import './own-relay-away.mjs';
import net from 'node:net';
import { register } from 'node:module';
register('./e2e-resolve-hook.mjs', import.meta.url);

import { createRelay } from './local-relay.mjs';
import { checker, exit, wait } from './cdp.mjs';

const BOOST = 'wss://relay.onlyboosts.social';
const DEFAULTS = ['wss://relay.damus.io', 'wss://relay.primal.net', 'wss://nos.lol', 'wss://relay.fountain.fm'];

/** Every filter each address was asked, and what the boost relay does now. */
const asked = [];
let boostDelay = 0;
const relays = new Map(); // public address -> { url, events }
for (const at of [...DEFAULTS, 'wss://purplepag.es', BOOST]) {
  const r = createRelay({
    port: 0, log: null,
    onReq: (filters) => { for (const f of filters) asked.push({ at, f }); },
    // The others need longer, as measured on the real ones: the main read never waits.
    reqDelay: () => (at === BOOST ? boostDelay : 40),
  });
  relays.set(at, { url: `ws://127.0.0.1:${await r.ready}`, events: r.events });
}
// Opens nothing: it takes the TCP connection and never answers the handshake.
const mute = net.createServer(() => {});
await new Promise((r) => mute.listen(0, '127.0.0.1', r));
let boostUrl = relays.get(BOOST).url;

const Fenced = globalThis.WebSocket;
globalThis.WebSocket = class Mapped extends Fenced {
  constructor(url, protocols) {
    const at = String(url).replace(/\/+$/, '').toLowerCase();
    super(at === BOOST ? boostUrl : relays.get(at)?.url ?? url, protocols); // no entry: the fence ends the run
  }
};

// ---- the browser this code expects, after the socket class ---------------------
const { finalizeEvent, generateSecretKey, getPublicKey } = await import('nostr-tools');
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => store.get(k) ?? null,
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
  clear: () => store.clear(),
  key: (i) => [...store.keys()][i] ?? null,
  get length() { return store.size; },
};
globalThis.window = globalThis;
const unhandled = [];
process.on('unhandledRejection', (e) => unhandled.push(String(e)));

const {
  fetchAllPodcastNotes, fetchBoostsReceivedBy, fetchBoostsSentBy, fetchEpisodeNotes, fetchPodcastNotes,
} = await import('../lib/nostr/discover.ts');
const { withPool } = await import('../lib/nostr/pool.ts');

const t = checker();
const SHOW = 'fce40d63-ef30-5c85-af07-d99b3c759807';
const ITEM = 'ep-42';
const sk = generateSecretKey();
const sender = getPublicKey(sk);
const artist = getPublicKey(generateSecretKey());
let age = 0;
const boost = (content) => finalizeEvent({
  kind: 1, content, created_at: Math.floor(Date.now() / 1000) - (age += 10),
  tags: [['i', `podcast:guid:${SHOW}`], ['k', 'podcast:guid'], ['i', `podcast:item:guid:${ITEM}`], ['k', 'podcast:item:guid'],
    ['t', 'boostagram'], ['amount', '100000'], ['p', artist]],
}, sk);
const put = (e, ...at) => { for (const url of at) relays.get(url).events.set(e.id, e); };
put(boost('only on the boost relay'), BOOST);
put(boost('on every relay'), BOOST, ...DEFAULTS);
put(boost('only on a default relay'), DEFAULTS[1]);
const ALL = ['on every relay', 'only on a default relay', 'only on the boost relay'];

const READS = {
  'the global feed': (o) => fetchAllPodcastNotes(o),
  'a show': (o) => fetchPodcastNotes(SHOW, o),
  'an episode': (o) => fetchEpisodeNotes(ITEM, o),
  'boosts a person sent': (o) => fetchBoostsSentBy(sender, o),
  'boosts a person received': (o) => fetchBoostsReceivedBy(artist, o),
};
const said = (notes) => notes.map((n) => n.content).sort();
/** A new page load: every socket closed, the boost relay behaving as `url` and `delay` say. */
const load = async (url = relays.get(BOOST).url, delay = 0) => {
  await withPool([], async (pool) => pool.close([...relays.keys()]));
  await wait(50);
  asked.length = 0;
  boostUrl = url;
  boostDelay = delay;
};

console.log('\n--- 1 and 2. What each read shows, and what the boost relay is asked ---');
for (const [name, read] of Object.entries(READS)) {
  await load();
  t.equal(`${name}: every boost, each one once`, said(await read({})), ALL);
  const there = asked.filter((a) => a.at === BOOST).map((a) => a.f);
  t.ok(`...the boost relay got ${there.length} boost quer${there.length === 1 ? 'y' : 'ies'} and nothing else`,
    there.length === (name.endsWith('received') ? 2 : 1)
    && there.every((f) => f.kinds.join() === '1' && !f['#e'] && !f.ids && (f['#i'] || f['#k'] || f['#t'] || f.authors)));
}
const elsewhere = asked.filter((a) => a.at === DEFAULTS[0]).map((a) => a.f);
t.ok('...while a default relay did get the reply and deletion queries',
  elsewhere.some((f) => f['#e'] && f.kinds?.includes(1)) && elsewhere.some((f) => f.kinds?.includes(5)));

console.log('\n--- 3. It answers late, never, or is gone ---');
const EMPTY = 'e0000000-0000-4000-8000-000000000000';
const timed = async (read) => { const t0 = performance.now(); const notes = await read(); return [Math.round(performance.now() - t0), said(notes)]; };
for (const [what, url, delay] of [
  ['takes the socket and never answers', undefined, Infinity],
  ['never finishes the handshake', `ws://127.0.0.1:${mute.address().port}`, 0],
  ['refuses the connection', 'ws://127.0.0.1:9', 0],
]) {
  await load(url, delay);
  const [ms, notes] = await timed(() => fetchPodcastNotes(SHOW));
  t.equal(`it ${what}: the show has the boosts of the other relays`, notes, ALL.slice(0, 2));
  await load(url, delay);
  const [none, nothing] = await timed(() => fetchPodcastNotes(EMPTY));
  t.ok(`...in ${ms} ms, and a show with no notes answers in ${none} ms`, ms < 1000 && none < 1000 && nothing.length === 0);
}

console.log('\n--- 4. A named list ---');
await load();
t.equal('a caller that names its relays gets those', said(await fetchAllPodcastNotes({ relays: [DEFAULTS[1]] })), ALL.slice(0, 2));
t.equal('...and the boost relay is not asked', asked.filter((a) => a.at === BOOST), []);

console.log('\n--- 5. The run itself ---');
await wait(300);
t.equal('no unhandled rejection', unhandled, []);
t.equal('the fence refused nothing, so every address had a map entry', relayGuard.refused, []);
t.ok('...and the fence was in the path', relayGuard.opened.length > 5);

console.log(`\n${t.count - t.fails}/${t.count} passed`);
mute.close();
await exit(t.fails ? 1 : 0);
