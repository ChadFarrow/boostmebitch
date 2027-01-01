// End-to-end for the app's OWN relay (`OWN_RELAY`, lib/beta.ts; lib/nostr/own-relay.ts):
// boost notes and receipts, sent and read.
//
// Usage:
//   npm run e2e:ownrelay
//   OWN_RELAY_URL=ws://127.0.0.1:4071 npm run e2e:ownrelay     # its real rules, in Docker
//
// Needs no dev server and no browser: it drives the SHIPPING `mintSummaryReceipt`,
// `publishBoostNote`, `publishBoostNoteViaSite` and feed fetchers in this process, as a build of
// the ALPHA site. NOTHING LEAVES THIS MACHINE: each public address is MAPPED to a relay on
// 127.0.0.1, and the fence (no-public-relays.mjs) ends the run on an address with no map entry.
//
// With `OWN_RELAY_URL`, start the relay of the repo chadf-server with this script's site key:
//   SITE_KEY=c747dfad01fba87fd1fb8158c38b533ec40e0d538f4586cdb23f01e87109125e test/relay/local.sh serve
// It takes 10 new keys a day from one address: `docker restart relaytest-relay-1` sets that to zero.
//
// What it pins:
//   1. The receipt goes there first, and the note only after its OK. Both count.
//   2. Which boosts send nothing there: a named list, `bmb:relays`, no receipt, a one-time key.
//   3. The relay refuses, is silent, never opens or is gone: the boost ends as fast, and the
//      screen counts and names the other relays only.
//   4. Every other relay is down: the note counts as posted, with a link that names this relay.
//   5. A receipt that did not get there goes out again, right before the note.
//   6. The feeds show a boost that only this relay holds, with its amount, also in an outage. A
//      silent one costs one second once, not one second per read.
//   7. The main site and beta: not one socket to it.

// FIRST, before anything that imports nostr-tools. Moving it down disarms it.
import { relayGuard } from './no-public-relays.mjs';
import net from 'node:net';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { register } from 'node:module';
register('./e2e-resolve-hook.mjs', import.meta.url);

import { createRelay } from './local-relay.mjs';
import { checker, exit, wait } from './cdp.mjs';

/** `--site=www` and `--site=beta`: section 7 runs this file again as that site. */
const SITE = process.argv.find((a) => a.startsWith('--site='))?.slice(7) ?? 'alpha';
delete process.env.NEXT_PUBLIC_BETA;
delete process.env.NEXT_PUBLIC_ALPHA;
if (SITE !== 'www') process.env[`NEXT_PUBLIC_${SITE.toUpperCase()}`] = '1';

const OWN = 'wss://relay.boostmebitch.com';
const FOUR = ['wss://relay.damus.io', 'wss://relay.primal.net', 'wss://nos.lol', 'wss://relay.fountain.fm'];
const BESIDE = ['wss://relay.onlyboosts.social', 'wss://chadf.nostr1.com'];
const LIST = [...FOUR, 'wss://purplepag.es'];

// ---- the relays, all on this machine ------------------------------------------
const got = []; // { at, event, ms }
const asked = []; // the addresses that got a REQ
/** How `OWN` behaves: 'ok' | 'refuse' | 'silent' | 'never-opens' | 'gone'. */
let mode = 'ok';
/** Every relay but `OWN` is gone. */
let outage = false;
const local = new Map();
const stores = new Map();
for (const at of [...LIST, ...BESIDE]) {
  const r = createRelay({ port: 0, log: null, onReq: () => asked.push(at), onEvent: (event) => got.push({ at, event, ms: performance.now() }) });
  local.set(at, `ws://127.0.0.1:${await r.ready}`);
  stores.set(at, r.events);
}
const siteSk = new Uint8Array(createHash('sha256').update('boostmebitch own-relay test site key').digest());
const NO_TICKET = 'blocked: a boost note needs its own receipt from the site of its app, sent before it';
const values = (e, name) => e.tags.filter((x) => x[0] === name).map((x) => x[1]);
/** How long the stand-in waits before it answers a read. */
let ownDelay = 0;
/** The one rule of the real relay that the ORDER is for. The other rules: `OWN_RELAY_URL`. */
const standIn = createRelay({
  port: 0, log: null,
  onReq: () => asked.push(OWN),
  reqDelay: () => ownDelay,
  refuse: (e) => {
    if (e.kind !== 1 || e.pubkey === getPublicKey(siteSk)) return undefined;
    const receipts = values(e, 'q').map((id) => standIn.events.get(id)).filter((r) => r?.kind === 9735);
    return receipts.some((r) => values(r, 'P').includes(e.pubkey)) ? undefined : NO_TICKET;
  },
});
const refuses = createRelay({ port: 0, log: null, refuse: () => 'blocked: not on this relay' });
const REAL = process.env.OWN_RELAY_URL;
const ownOk = REAL || `ws://127.0.0.1:${await standIn.ready}`;
await standIn.ready;
const ownRefuse = `ws://127.0.0.1:${await refuses.ready}`;
// Opens nothing: it takes the TCP connection and never answers the handshake.
const mute = net.createServer(() => {});
await new Promise((r) => mute.listen(0, '127.0.0.1', r));
const GONE = 'ws://127.0.0.1:9';

/** What went to `OWN` and what it answered, in order: `{ sent }` or `{ ok, id, why }`. */
const wire = [];
const Fenced = globalThis.WebSocket;
globalThis.WebSocket = class Mapped extends Fenced {
  constructor(url, protocols) {
    const at = String(url).replace(/\/+$/, '').toLowerCase();
    const target = at === OWN
      ? { ok: ownOk, silent: ownOk, refuse: ownRefuse, 'never-opens': `ws://127.0.0.1:${mute.address().port}`, gone: GONE }[mode]
      : local.has(at) && (outage ? GONE : local.get(at));
    super(target || url, protocols); // no entry: the fence ends the run
    this.at = at;
    if (at === OWN) wire.push({ opened: true });
  }
  set onmessage(fn) {
    super.onmessage = fn && ((ev) => {
      if (this.at === OWN && String(ev.data).startsWith('["OK"')) {
        const [, id, ok, why] = JSON.parse(ev.data);
        wire.push({ id, ok, why });
      }
      fn.call(this, ev);
    });
  }
  send(data) {
    if (this.at === OWN && String(data).startsWith('["EVENT"')) wire.push({ sent: JSON.parse(data)[1] });
    if (this.at === OWN && mode === 'silent') return; // the relay never sees it, so it never answers
    super.send(data);
  }
};

// ---- the browser this code expects, after the socket class ---------------------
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
const said = [];
console.info = (...a) => said.push(a.join(' '));

const { publishBoostNote, publishBoostNoteViaSite } = await import('../lib/nostr/boost-notes.ts');
const { mintSummaryReceipt, siteHexPubkey } = await import('../lib/nostr/zap-summary-receipt.ts');
const { summaryReceiptTemplate, summaryRequestTemplateFromSpec } = await import('../lib/nostr/zap-request.ts');
const { fetchAllPodcastNotes, fetchBoostsSentBy, fetchEpisodeNotes, fetchPodcastNotes } = await import('../lib/nostr/discover.ts');
const { resolvePublishRelays } = await import('../lib/nostr/relays.ts');
const { withPool, withExtraRelays } = await import('../lib/nostr/pool.ts');
const { BRAND } = await import('../lib/brand.ts');

const t = checker();
const SHOW = 'fce40d63-ef30-5c85-af07-d99b3c759807';
const ITEM = `ep-${Date.now()}`; // the real relay keeps what an earlier run sent
const podcast = { id: 1, title: 'Homegrown Hits', podcastGuid: SHOW, url: 'https://example.com/feed.xml', medium: 'podcast' };
const episode = { id: 2, title: 'An Episode', guid: ITEM, enclosureUrl: 'https://example.com/a.mp3', datePublished: 1 };
const refs = { podcastGuid: SHOW, episodeGuid: ITEM };
const author = (writeRelays = []) => ({ pubkey: pk, npub: nip19.npubEncode(pk), writeRelays });
let n = 0;
const note = (more) => ({
  podcast, episode, results: [], ...more,
  boostagram: { podcast: podcast.title, episode: episode.title, action: 'boost', value_msat_total: 21_000, sender_name: 'Tester', app_name: BRAND.wireName, uuid: 'e2e', message: `note ${n += 1}` },
});

/** The server's three signing routes. `stamps` false: the note is signed with a one-time key. */
let stamps = true;
globalThis.fetch = async (url, init) => {
  const reply = (body) => ({ ok: true, status: 200, json: async () => body });
  const body = JSON.parse(init.body);
  const now = Math.floor(Date.now() / 1000);
  if (String(url).endsWith('/zap-receipt-sign')) {
    const site = siteHexPubkey();
    const request = body.request ?? finalizeEvent(summaryRequestTemplateFromSpec(body.spec, site, now), siteSk);
    return reply({ event: finalizeEvent(summaryReceiptTemplate(request, site, now), siteSk) });
  }
  if (!stamps) return { ok: false, status: 599, json: async () => ({}) };
  if (String(url).endsWith('/site-stamp')) return reply({ invoice: 'lnbc10n1e2e', stamp: 'e2e.stamp' });
  return reply({ event: finalizeEvent({ ...body.template }, siteSk) });
};
const mint = (as, relays = resolvePublishRelays(author())) => mintSummaryReceipt({ paidSats: 21, refs, relays, as, brand: BRAND });
/** One whole boost, as the boost window does it. */
const boost = async (as = 'self', more = {}) => {
  const from = performance.now();
  const summaryReceipt = await mint(as) ?? undefined;
  const r = as === 'self'
    ? await publishBoostNote({ ...note({ summaryReceipt }), author: author(), ...more })
    : (await publishBoostNoteViaSite(note({ summaryReceipt }), { payStamp: async () => {}, state: {}, ...more })).note;
  return { r, receipt: summaryReceipt, ms: Math.round(performance.now() - from) };
};
/** The relays behave so from now on, with new sockets. */
const network = async (m, down = false) => {
  await wait(50);
  await withPool([], async (pool) => pool.close([...LIST, ...BESIDE, OWN]));
  await wait(50);
  mode = m;
  outage = down;
  wire.length = 0;
  got.length = 0;
  asked.length = 0;
  said.length = 0;
};
const sentThere = () => wire.filter((w) => w.sent).map((w) => w.sent.id);
const tookThere = () => wire.filter((w) => w.ok).map((w) => w.id);
/** Nobody waits for this relay, so a boost can end before its answers. */
const answers = async (count) => { for (let i = 0; i < 150 && tookThere().length < count; i += 1) await wait(20); };

if (SITE !== 'alpha') {
  for (const as of ['self', 'site']) t.equal(`${as}: on the four, and no other counts`, (await boost(as)).r.acceptedRelays.sort(), [...FOUR].sort());
  t.ok('the feed reads', (await fetchEpisodeNotes(ITEM)).length === 2);
  await wait(200);
  t.equal('no socket to the own relay', wire, []);
  mute.close();
  await exit(t.fails ? 1 : 0);
}

console.log(`\n--- 1. The receipt first, then the note (${REAL ? 'the real rules' : 'a stand-in'}) ---`);
for (const as of ['self', 'site']) {
  await network('ok');
  const { r, receipt } = await boost(as);
  await answers(2);
  t.equal(`${as}: it got the receipt, then the note, once each`, sentThere(), [receipt.id, r.id]);
  t.equal('...and took both', tookThere().sort(), [receipt.id, r.id].sort());
  if (as === 'self') {
    const at = (f) => wire.findIndex(f);
    t.ok('...the note only after the OK for the receipt', at((w) => w.ok && w.id === receipt.id) < at((w) => w.sent?.id === r.id));
  }
  t.ok('the other relays have the note too', FOUR.every((u) => got.some((g) => g.at === u && g.event.id === r.id)));
  t.equal('the screen counts the four, whatever this one said by then', [r.acceptedRelays.sort(), r.failedRelays], [[...FOUR].sort(), []]);
  t.ok('the link names a relay of the list first', FOUR.includes(nip19.decode(r.nevent).data.relays[0]));
}

console.log('\n--- 2. Which boosts send nothing there ---');
{
  await network('ok');
  const receipt = await mint('self');
  await wait(100);
  wire.length = 0;
  await publishBoostNote({ ...note({ summaryReceipt: receipt }), relays: [FOUR[0]] });
  await publishBoostNoteViaSite(note(), { payStamp: async () => {}, state: {}, relays: [FOUR[0]] });
  await publishBoostNote({ ...note(), author: author() });
  stamps = false;
  const once = await publishBoostNoteViaSite(note(), { payStamp: async () => {}, state: {} });
  stamps = true;
  t.equal('(the one-time key signed it)', once.signer, 'one-time');
  await wait(300);
  t.equal('a named list, a note with no receipt, a one-time key: nothing', sentThere(), []);
  store.set('bmb:relays', JSON.stringify([FOUR[1]]));
  await boost('self');
  await boost('site');
  await fetchEpisodeNotes(ITEM);
  await wait(300);
  store.delete('bmb:relays');
  t.equal('a person\'s own list in `bmb:relays`: no receipt, no note, on both paths', sentThere(), []);
  const listed = resolvePublishRelays(author(['wss://Relay.BoostMeBitch.com/', 'wss://nos.lol']));
  t.equal('a person whose NIP-65 list names it: it is not in the list twice', listed.filter((u) => /boostmebitch/i.test(u)), []);
}

console.log('\n--- 3. The relay is bad, the boost does not notice ---');
const quick = {};
for (const as of ['self', 'site']) { await network('ok'); quick[as] = (await boost(as)).ms; }
for (const m of ['refuse', 'silent', 'never-opens', 'gone']) {
  for (const as of ['self', 'site']) {
    await network(m);
    const { r, ms } = await boost(as);
    t.equal(`${m}, ${as}: 4 of 4, and nothing failed`, [r.acceptedRelays.sort(), r.failedRelays], [[...FOUR].sort(), []]);
    t.ok(`...in ${ms} ms, and ${quick[as]} ms with a good one`, ms < quick[as] + 250);
  }
}

console.log('\n--- 4. Every other relay is down ---');
for (const as of ['self', 'site']) {
  await network('ok', true);
  const { r, receipt } = await boost(as);
  t.equal(`${as}: the receipt and the note are there, and it counts as posted`, [tookThere(), r.acceptedRelays], [[receipt.id, r.id], [OWN]]);
  t.equal('...the link names it, and so does the quote of the receipt', [nip19.decode(r.nevent).data.relays, receipt.relays], [[OWN], [OWN]]);
  const read = (await fetchEpisodeNotes(ITEM)).find((x) => x.id === r.id);
  t.equal('...and after a reload the feed shows it, as a boost with its amount', [read?.isBoost, read?.amountMsat], [true, 21_000]);
}
{
  await network('silent', true);
  const from = performance.now();
  const { r } = await boost('self');
  t.equal('it is silent too: not posted, on no relay', r.acceptedRelays, []);
  t.ok(`...and the wait ends (${Math.round(performance.now() - from)} ms)`, performance.now() - from < 11_000);
}

console.log('\n--- 5. A receipt that did not get there ---');
{
  await network('refuse');
  const receipt = await mint('self');
  t.ok('the other relays took the receipt, so the note can quote it', !!receipt);
  await network('ok');
  const r = await publishBoostNote({ ...note({ summaryReceipt: receipt }), author: author() });
  await answers(2);
  t.equal('it goes out again before the note, and both are there', tookThere(), [receipt.id, r.id]);
}

console.log('\n--- 6. The feeds ---');
{
  // The boosts of section 4 are on no other relay.
  await network('ok');
  const elsewhere = (id) => [...stores.values()].some((held) => held.has(id));
  const own = (notes) => notes.filter((x) => !elsewhere(x.id) && x.episodeGuids?.includes(ITEM)).length;
  for (const [name, read] of [['the home feed', () => fetchAllPodcastNotes()], ['a show', () => fetchPodcastNotes(SHOW)], ['an episode', () => fetchEpisodeNotes(ITEM)]]) {
    t.equal(`${name} has the two boosts that only this relay holds`, own(await read()), 2);
  }
  t.equal('the boosts that a person sent: one of the two is theirs', own(await fetchBoostsSentBy(pk)), 1);
  asked.length = 0;
  t.equal('a caller that names its relays gets those', own(await fetchEpisodeNotes(ITEM, { relays: FOUR })), 0);
  if (!REAL) t.ok('...and this relay is not asked', !asked.includes(OWN));
  await withPool([], (pool) => pool.ensureRelay(OWN));
  const opened = wire.filter((w) => w.opened).length;
  await withPool([], (pool) => withExtraRelays(pool, FOUR, ['wss://relay.boostmebitch.com/'], async (all) => t.equal('a link that names it adds no relay', all, FOUR)));
  await withPool([], (pool) => pool.ensureRelay(OWN));
  t.equal('...and its socket stays open', wire.filter((w) => w.opened).length, opened);

  const timed = async () => { const from = performance.now(); const notes = await fetchEpisodeNotes(ITEM); return [Math.round(performance.now() - from), notes.length]; };
  const [well] = await timed();
  await network('silent');
  const [first, held] = await timed();
  const [second] = await timed();
  t.ok(`silent: the page has the other relays' boosts (${held})`, held > 0);
  t.ok(`...one second more, once (${well} ms, then ${first} and ${second} ms)`, first < well + 1300 && second < well + 250);
  if (!REAL) {
    // From here it answers in 200 ms: later than the others, and not slow.
    const { now } = Date;
    let ahead = 0;
    Date.now = () => now() + ahead;
    await network('ok');
    ownDelay = 200;
    ahead = 40_000;
    t.equal('40 seconds after the slow answer a read still does not wait for it', own(await fetchEpisodeNotes(ITEM)), 0);
    ahead = 70_000;
    t.equal('...and that read does not start the minute again: the next one has its boosts', own(await fetchEpisodeNotes(ITEM)), 2);
    ownDelay = 0;
    Date.now = now;
  }
}

console.log('\n--- 7. The main site and beta ---');
for (const site of ['www', 'beta']) {
  const run = spawnSync(process.execPath, [...process.execArgv, fileURLToPath(import.meta.url), `--site=${site}`], { encoding: 'utf8', env: process.env });
  t.ok(`${site}: nothing goes there and nothing is read there${run.status ? `\n${run.stdout}${run.stderr}` : ''}`, run.status === 0 && /no socket to the own relay/.test(run.stdout));
}

console.log('\n--- 8. The run itself ---');
await wait(500);
t.equal('no unhandled rejection', unhandled, []);
t.equal('the fence refused nothing, so every address had a map entry', relayGuard.refused, []);
console.log(`\n${t.count - t.fails}/${t.count} passed`);
mute.close();
await exit(t.fails ? 1 : 0);
