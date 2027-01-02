// End-to-end for WHERE a boost note goes, and in what ORDER: relay.onlyboosts.social
// first, then the person's relays and Chad's own relay (lib/nostr/boost-relay.ts).
//
// Usage:
//   npm run e2e:boostrelay
//
// Needs no dev server, no wallet and no Podcast Index key. It drives the SHIPPING
// `publishBoostNote` and `publishBoostNoteViaSite` in this process, like
// e2e:mentions. The two modals are in e2e:sitestamp.
//
// NOTHING LEAVES THIS MACHINE. Every note here is a throwaway one, and Reed COUNTS
// what reaches that relay. So the six public addresses are MAPPED to relays this
// script starts on 127.0.0.1, and the mapped socket is the fence's own
// (no-public-relays.mjs), which ends the run on any address that has no map entry.
//
// What it pins:
//   1. A note from the person's key, the site key and a one-time key reaches the
//      relay; a caller's own list and a `bmb:relays` override do not.
//   2. A list of 20 keeps all 20; a person who lists the relay gets one copy.
//   3. The relay refuses, answers nothing, never opens or is gone: the note is on the
//      others at once, or after BOOST_FIRST_WAIT_MS when it is silent, with the same
//      counts, and nothing is unhandled.
//   4. ONLY this relay takes the note: the site path throws (RETRY NOTE), and the
//      retry sends the SAME event id.
//   5. The order on real sockets, on both signing paths: no other relay holds the note
//      before that one answered. And what the screen waits for: one answer more, no
//      handshake more, also when a relay of the person's is dead.

// FIRST, before anything that imports nostr-tools. Moving it down disarms it.
import { relayGuard } from './no-public-relays.mjs';
import './own-relay-away.mjs';
import net from 'node:net';
import { register } from 'node:module';
register('./e2e-resolve-hook.mjs', import.meta.url);

import { createRelay } from './local-relay.mjs';
import { checker, exit, wait } from './cdp.mjs';

const FOUR = ['wss://relay.damus.io', 'wss://relay.primal.net', 'wss://nos.lol', 'wss://relay.fountain.fm'];
const BOOST = 'wss://relay.onlyboosts.social';
const OWNER = 'wss://chadf.nostr1.com';

// ---- six public addresses, all on this machine ------------------------------
const got = []; // { at, event, ms }
/** How `BOOST` behaves now: 'ok' | 'refuse' | 'silent' | 'never-opens' | 'gone'. */
let mode = 'ok';
/** What the "network" adds, per address: ms to open a socket, ms to hear an answer. */
let slow = { open: {}, answer: {} };
let defaultsRefuse = false;
const portOf = async (at, refuse) => {
  const r = createRelay({ port: 0, log: null, refuse: (e) => refuse(e) ?? (got.push({ at, event: e, ms: performance.now() }), undefined) });
  return `ws://127.0.0.1:${await r.ready}`;
};
const local = new Map();
const own = Array.from({ length: 20 }, (_, i) => `wss://own-${i}.example`);
for (const url of [...FOUR, ...own]) local.set(url, await portOf(url, () => (defaultsRefuse ? 'blocked: e2e' : undefined)));
/** A whitelist relay: `ownerRefuses` is a listener whose key is not on it. */
let ownerRefuses = false;
local.set(OWNER, await portOf(OWNER, () => (ownerRefuses ? 'blocked: not on the whitelist' : undefined)));
const boostOk = await portOf(BOOST, () => undefined);
const boostRefuse = await portOf('refused', () => 'blocked: excluded from the OnlyBoosts index');
// Opens nothing: it takes the TCP connection and never answers the handshake.
const mute = net.createServer(() => {});
await new Promise((r) => mute.listen(0, '127.0.0.1', r));
const neverOpens = `ws://127.0.0.1:${mute.address().port}`;

const Fenced = globalThis.WebSocket;
globalThis.WebSocket = class Mapped extends Fenced {
  constructor(url, protocols) {
    const asked = String(url).replace(/\/+$/, '').toLowerCase();
    const target = asked === BOOST
      ? { ok: boostOk, silent: boostOk, refuse: boostRefuse, 'never-opens': neverOpens, gone: 'ws://127.0.0.1:9' }[mode]
      : local.get(asked);
    super(target ?? url, protocols); // no entry: the fence ends the run
    this.askedFor = asked;
  }
  set onopen(fn) { super.onopen = fn && ((ev) => setTimeout(() => fn.call(this, ev), slow.open[this.askedFor] ?? 0)); }
  set onmessage(fn) { super.onmessage = fn && ((ev) => setTimeout(() => fn.call(this, ev), slow.answer[this.askedFor] ?? 0)); }
  send(data) {
    if (this.askedFor === BOOST && mode === 'silent') return; // the relay never sees it, so it never answers
    super.send(data);
  }
};

// ---- the browser this code expects --------------------------------------------
// After the socket class: nostr-tools keeps the one it finds when it loads.
const { finalizeEvent, generateSecretKey, getPublicKey, nip19 } = await import('nostr-tools');
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => store.get(k) ?? null,
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
  clear: () => store.clear(),
  key: (i) => [...store.keys()][i] ?? null,
  get length() { return store.size; },
};
const sk = generateSecretKey();
const pk = getPublicKey(sk);
globalThis.window = globalThis;
globalThis.window.nostr = { getPublicKey: async () => pk, signEvent: async (e) => finalizeEvent(e, sk) };
globalThis.window.location = { origin: 'http://localhost:3000' };
const unhandled = [];
process.on('unhandledRejection', (e) => unhandled.push(String(e)));

const { publishBoostNote, publishBoostNoteViaSite } = await import('../lib/nostr/boost-notes.ts');
const { withPool } = await import('../lib/nostr/pool.ts');
const { BOOST_FIRST_WAIT_MS } = await import('../lib/nostr/boost-relay.ts');

const t = checker();
const check = (l, a, b) => t.equal(l, a, b);
const podcast = { id: 1, title: 'Homegrown Hits', podcastGuid: 'fce40d63-ef30-5c85-af07-d99b3c759807', url: 'https://example.com/feed.xml', medium: 'podcast' };
const episode = { id: 2, title: 'An Episode', guid: 'ep-42', enclosureUrl: 'https://example.com/a.mp3', datePublished: 1 };
const boostagram = { podcast: podcast.title, episode: episode.title, action: 'boost', value_msat_total: 1_000_000, sender_name: 'Tester', app_name: 'BoostMeBitch', uuid: 'e2e' };
let n = 0;
/** A new note each time: two equal ones in one second have ONE id. */
const note = () => ({ podcast, episode, boostagram: { ...boostagram, message: `note ${n += 1}` }, results: [] });
const author = (writeRelays) => ({ pubkey: pk, npub: nip19.npubEncode(pk), writeRelays });

const siteSk = generateSecretKey();
/** `signs` false: both site routes fail, so the ladder signs with a one-time key. */
const siteRoutes = (signs) => {
  globalThis.fetch = async (url, init) => {
    if (!signs) return { ok: false, status: 599, json: async () => ({}) };
    if (String(url).endsWith('/site-stamp')) return { ok: true, status: 200, json: async () => ({ invoice: 'lnbc10n1e2e', stamp: 'e2e.stamp' }) };
    return { ok: true, status: 200, json: async () => ({ event: finalizeEvent({ ...JSON.parse(init.body).template }, siteSk) }) };
  };
};
const viaSite = (signs, opts = {}) => {
  siteRoutes(signs);
  return publishBoostNoteViaSite(note(), { payStamp: async () => {}, state: {}, ...opts });
};
/** Where one event landed, once each publish had time to finish. */
const landed = async (id) => { await wait(300); return got.filter((g) => g.event.id === id).map((g) => g.at).sort(); };
/** A new socket for the relay: the shared pool keeps the last one open. */
const setMode = async (m) => {
  await withPool([], async (pool) => pool.close([BOOST]));
  await wait(50);
  mode = m;
};
const ALL_SIX = [...FOUR, BOOST, OWNER].sort();

// ==============================================================================
console.log('\n--- 1. Which notes go there ---');
{
  const self = await publishBoostNote({ ...note(), author: author([]) });
  check('the person\'s key: the four defaults and the two beside them', await landed(self.id), ALL_SIX);
  check('...signed by the person', self.event.pubkey, pk);
  check('...and the count names the person\'s relays only', [self.acceptedRelays.length, self.failedRelays.length], [4, 0]);

  const site = await viaSite(true);
  check('the site key: the same six', await landed(site.note.id), ALL_SIX);
  check('...signed by the site', [site.signer, site.note.event.pubkey], ['site', getPublicKey(siteSk)]);
  const once = await viaSite(false);
  check('a one-time key: the same six', await landed(once.note.id), ALL_SIX);
  check('...signed by neither', [once.signer, [pk, getPublicKey(siteSk)].includes(once.note.event.pubkey)], ['one-time', false]);

  const named = await publishBoostNote({ ...note(), author: author([]), relays: [FOUR[0]] });
  check('a caller that names its relays gets exactly those', await landed(named.id), [FOUR[0]]);
  const namedSite = await viaSite(true, { relays: [FOUR[0]] });
  check('...on the site path too', await landed(namedSite.note.id), [FOUR[0]]);
  store.set('bmb:relays', JSON.stringify([FOUR[1]]));
  const over = await publishBoostNote({ ...note(), author: author([]) });
  check('a bmb:relays override is used as it is', await landed(over.id), [FOUR[1]]);
  store.delete('bmb:relays');
}

console.log('\n--- 2. The person\'s own list ---');
{
  const full = await publishBoostNote({ ...note(), author: author(own) });
  check('a list at the cap of 20 keeps all 20, and the two are beside it', await landed(full.id), [...own, BOOST, OWNER].sort());
  check('...20 of 20 counted', [full.acceptedRelays.length, full.failedRelays.length], [20, 0]);
  const has = await publishBoostNote({ ...note(), author: author([BOOST]) });
  check('a person who lists the relay sends one copy', await landed(has.id), ALL_SIX);
  check('...and it counts, as any relay of theirs', has.acceptedRelays.length, 5);
}

console.log('\n--- 3. The relay is bad, the boost does not notice ---');
for (const m of ['refuse', 'silent', 'never-opens', 'gone']) {
  await setMode(m);
  for (const [who, run] of [
    ['the person\'s key', () => publishBoostNote({ ...note(), author: author([]) })],
    ['the site key', async () => (await viaSite(true)).note],
  ]) {
    const t0 = Date.now();
    const r = await run();
    const ms = Date.now() - t0;
    check(`${m}, ${who}: 4 of 4`, [r.acceptedRelays.length, r.failedRelays.length], [4, 0]);
    // A silent one costs the short wait, never nostr-tools' own 4.4 s. A refusal costs nothing.
    const most = m === 'refuse' || m === 'gone' ? BOOST_FIRST_WAIT_MS - 100 : BOOST_FIRST_WAIT_MS + 400;
    t.ok(`...in ${ms} ms, at most ${most}`, ms < most);
    check('...and the note is on the four and on Chad\'s relay', await landed(r.id), [...FOUR, OWNER].sort());
  }
}

console.log('\n--- 3b. The signer is not on the whitelist of Chad\'s relay ---');
{
  await setMode('ok');
  ownerRefuses = true;
  const r = await publishBoostNote({ ...note(), author: author([]) });
  check('the boost does not notice: 4 of 4', [r.acceptedRelays.length, r.failedRelays.length], [4, 0]);
  check('...and the note is everywhere else', await landed(r.id), [...FOUR, BOOST].sort());
  ownerRefuses = false;
}

console.log('\n--- 4. Only the two beside them take the note ---');
{
  defaultsRefuse = true;
  const state = {};
  const first = await viaSite(true, { state }).then(() => 'posted', (e) => e.message);
  check('the site path says it is not published, so the modal offers RETRY NOTE', first, 'no relay accepted the note');
  check('...though the two have it', await landed(state.signed.id), [BOOST, OWNER].sort());
  const self = await publishBoostNote({ ...note(), author: author([]) });
  check('the person\'s own note says 0 of 4', [self.acceptedRelays.length, self.failedRelays.length], [0, 4]);
  defaultsRefuse = false;
  const again = await viaSite(true, { state });
  check('RETRY NOTE posts', again.note.acceptedRelays.length, 4);
  check('...the SAME event, so the boost relay counts one boost', again.note.id, state.signed.id);
  const ids = new Set(got.filter((g) => g.at === BOOST && g.event.content === again.note.event.content).map((g) => g.event.id));
  check('...and it holds no other event of that boost', [...ids], [state.signed.id]);
}

console.log('\n--- 5. The order, and what the screen waits for ---');
{
  const DEAD = own[0];
  const all = [...FOUR, ...own, BOOST, OWNER];
  /** Close every socket, then set the "network". */
  const network = async (s) => { await withPool([], async (pool) => pool.close(all)); await wait(50); slow = s; };
  const times = (id) => Object.fromEntries(got.filter((g) => g.event.id === id).map((g) => [g.at, g.ms]));
  const answerAfter = 80;
  for (const [who, run] of [
    ['the person\'s key', () => publishBoostNote({ ...note(), author: author([]) })],
    ['the site key', async () => (await viaSite(true)).note],
  ]) {
    await network({ open: {}, answer: { [BOOST]: answerAfter } });
    const r = await run();
    await landed(r.id);
    const at = times(r.id);
    const lead = Math.min(...[...FOUR, OWNER].map((u) => at[u])) - at[BOOST];
    t.ok(`${who}: the relay has the note first, and its answer comes before any other send (${Math.round(lead)} ms)`, lead >= answerAfter - 5 && lead < BOOST_FIRST_WAIT_MS);
  }
  // A signer that takes 300 ms, as a prompt does: the relay's slow handshake is over by then.
  const quick = window.nostr.signEvent;
  window.nostr.signEvent = async (e) => { await wait(300); return quick(e); };
  await network({ open: { [BOOST]: 200 }, answer: { [BOOST]: 50, [FOUR[0]]: 150 } });
  let signedAt = 0;
  const self = await publishBoostNote({ ...note(), author: author([]) }, { onSigned: () => { signedAt = performance.now(); } });
  const waited = performance.now() - signedAt;
  check('a slow handshake: 4 of 4', self.acceptedRelays.length, 4);
  // 50 for the first answer, 150 for the slowest of the four.
  t.ok(`...and the screen waits for one answer more, not for the handshake (${Math.round(waited)} ms after the signature)`, waited >= 195 && waited < 330);
  window.nostr.signEvent = quick;
  // A dead relay on the person's own list: its 4.4 s runs while the first relay is asked.
  local.set(DEAD, neverOpens);
  await network({ open: {}, answer: { [BOOST]: 300 } });
  const t0 = performance.now();
  const dead = await publishBoostNote({ ...note(), author: author([DEAD]) });
  const ms = performance.now() - t0;
  check('a dead relay on the person\'s own list: 4 of 5', [dead.acceptedRelays.length, dead.failedRelays], [4, [DEAD]]);
  t.ok(`...in the 4.4 s that it cost before, not 4.4 s and the first answer (${Math.round(ms)} ms)`, ms < 4400 + 200);
  slow = { open: {}, answer: {} };
}

// Section 5 took more than the 4.4 s after which a slow relay gives up, so by now every
// late rejection of the run has happened.
await wait(500);
console.log('\n--- 6. The run itself ---');
check('no unhandled rejection', unhandled, []);
check('the fence refused nothing, so every address had a map entry', relayGuard.refused, []);
t.ok('...and the fence was in the path', relayGuard.opened.length > 5);

console.log(`\n${t.count - t.fails}/${t.count} passed`);
mute.close();
await exit(t.fails ? 1 : 0);
