// End-to-end for a person's LISTS on the app's own relay (`OWN_RELAY`, lib/beta.ts;
// lib/nostr/own-list.ts): favorites, settings, the settings of the site, bookmarks, queue, place.
//
// Usage:
//   npm run e2e:ownlists                          # ONLY=queue,behind for some lists or cases
//   OWN_RELAY_URL=ws://127.0.0.1:4071 npm run e2e:ownlists   # does the real relay take each list?
//
// Needs no dev server and no browser: it drives the SHIPPING cycle of each list in this process,
// as a build of the ALPHA site, with a throwaway key per case. NOTHING LEAVES THIS MACHINE: each
// public address is MAPPED to a relay on 127.0.0.1, and the fence (no-public-relays.mjs) ends the
// run on an address with no map entry.
//
// WHY. On 2026-11-18 a sign-in put 2 favorites in the place of 81, because one relay said "none".
// This relay is one more that can say "none", or hold an old copy. So for each list:
//   behind    it holds an older version, or none: it gets the newest one, as it was signed.
//   ahead     only it has the newest version: the device shows that one, and the others get it.
//   silent    it does not answer: a change ends as fast, and nothing says that it failed.
//   refuses   the same when it says no.
//   outage    every other relay is gone: a new device gets the list from here, and a change is
//             saved here. When the others are back, they get it.
//   nolist    an outage, and it has no list: nothing new starts here, and the change waits.
//   old       an outage, and it holds an older version than this device saw: that one does not
//             win, and no change goes over it.
//   fork      an outage, it holds an older version, and this device is new, so it cannot know. A
//             change is saved over the old one. When the others are back with the newer list,
//             nothing of that one is lost, and the change is in it. the favorites have more
//             writers than this app, and the main site does not write here: an old copy here is normal.
//   mute      the same with relays that connect and say nothing.
//   undo      the same with a favorite that is taken back and one that is taken off.
//   after     a favorite of the outage is taken off when it is over, in the page that is still open:
//             it is gone from all, and stays so. After a page load, and after another heart (after2).
//   blind     it has an old copy, and the others say nothing at the read and are back at the
//             signature: a removal of the favorites is refused, and the newer list stands.
//   sealed    the same for a switch to Private, which must leave no entry in plain text anywhere.
//   dated     a removal over a version that it alone has is dated now, not right after that one.
//   late      it has a newer version than the others, and says so too late: that send does not go
//             over it.
//   slow      the same, but only its first answer is late: a change has all of its version.
//   removed   REMOVE FROM NOSTR while it is gone: it gets the empty version at the next page load.
//   again     the same, and the list is saved again before this relay is back.
//   notgone   the same in an outage: that is "not removed", because the others still have it.
// And: no wallet backup goes there, and on the main site nothing at all.

// FIRST, before anything that imports nostr-tools. Moving it down disarms it.
import { relayGuard } from './no-public-relays.mjs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { register } from 'node:module';
register('./e2e-resolve-hook.mjs', import.meta.url);

import { createRelay } from './local-relay.mjs';
import { checker, exit, wait } from './cdp.mjs';

const SITE = process.argv.find((a) => a.startsWith('--site='))?.slice(7) ?? 'alpha';
delete process.env.NEXT_PUBLIC_BETA;
delete process.env.NEXT_PUBLIC_ALPHA;
if (SITE !== 'www') process.env[`NEXT_PUBLIC_${SITE.toUpperCase()}`] = '1';
const ONLY = (process.env.ONLY ?? '').split(',').filter(Boolean);
const REAL = process.env.OWN_RELAY_URL;

// ---- the relays, all on this machine ------------------------------------------
const OWN = 'wss://relay.boostmebitch.com';
const FOUR = ['wss://relay.damus.io', 'wss://relay.primal.net', 'wss://nos.lol', 'wss://relay.fountain.fm'];
/** More addresses that some list asks. They hold nothing and take nothing, like a relay that
 *  refuses the kind. */
const MORE = ['wss://relay.ditto.pub', 'wss://chadf.nostr1.com', 'wss://purplepag.es', 'wss://relay.onlyboosts.social'];
const GONE = 'ws://127.0.0.1:9';
const net = new Map(); // address → { url, relay, mode: 'ok' | 'gone' | 'silent' | 'late' | 'soon', got }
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
const wire = []; // what the real relay answered
const Fenced = globalThis.WebSocket;
globalThis.WebSocket = class Mapped extends Fenced {
  constructor(url, protocols) {
    const n = net.get(String(url).replace(/\/+$/, '').toLowerCase());
    super(n ? (n.mode === 'gone' ? GONE : n.url) : url, protocols); // no entry: the fence ends the run
    this.net = n;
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
const slot = (e) => `${e.kind}:${e.pubkey}:${e.tags.find((x) => x[0] === 'd')?.[1] ?? ''}`;
const inSlot = (at, e) => [...net.get(at).relay.events.values()].find((x) => slot(x) === slot(e)) ?? null;
const hold = (at, e) => { const { events } = net.get(at).relay; const was = inSlot(at, e); if (was) events.delete(was.id); events.set(e.id, e); };

// ---- the browser this code expects, after the socket class ---------------------
const { finalizeEvent, generateSecretKey, getPublicKey, nip19, nip44 } = await import('nostr-tools');
const disk = new Map();
const area = (m) => ({
  getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), clear: () => m.clear(),
  key: (i) => [...m.keys()][i] ?? null, get length() { return m.size; },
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
let who = null; // the account that is signed in
/** What was signed for the list of this case. The settings of the site go out beside any other. */
let signed = 0;
let ours = '';
/** Runs once, while the signer has the next request for the list of this case. */
let atSign = null;
/** The signer opens nothing now, as one that a page load does not ask. */
let locked = false;
const box = (sk) => nip44.v2.utils.getConversationKey(sk, getPublicKey(sk));
globalThis.nostr = {
  getPublicKey: async () => getPublicKey(who),
  signEvent: async (e) => { if (slot({ ...e, pubkey: getPublicKey(who) }) === ours) { signed += 1; const job = atSign; atSign = null; await job?.(); } said.push(`signed ${JSON.stringify(e).slice(0, 150)}`); return finalizeEvent(e, who); },
  nip44: { encrypt: async (_, text) => nip44.v2.encrypt(text, box(who)), decrypt: async (_, text) => { if (locked) throw new Error('the signer is locked'); return nip44.v2.decrypt(text, box(who)); } },
};
const guid = (n) => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`;
/** Podcast Index: it knows every show, and one episode in it. */
globalThis.fetch = async (url) => {
  const u = new URL(String(url), 'http://localhost');
  const g = u.searchParams.get('guid');
  const podcast = { id: 7, podcastGuid: g ?? guid(1), title: 'A Show', medium: 'podcast' };
  const body = u.pathname === '/api/by-guid' && g ? { podcast }
    : u.pathname === '/api/feed' ? { podcast, episodes: [{ id: 71, feedId: 7, guid: 'item-1', podcastGuid: podcast.podcastGuid, title: 'An Episode', enclosureUrl: 'http://localhost/a.mp3', enclosureType: 'audio/mpeg', duration: 3600 }] } : null;
  return new Response(JSON.stringify(body ?? { error: 'not found' }), { status: body ? 200 : 404 });
};
/** The time of the page moves on by hand: a return to the app is no look for five seconds. */
let ahead = 0;
const realNow = Date.now;
Date.now = () => realNow() + ahead;
const unhandled = [];
process.on('unhandledRejection', (e) => unhandled.push(e?.stack ?? String(e)));
const said = [];
for (const m of ['info', 'warn']) console[m] = (...a) => said.push(a.join(' '));

const { storage } = await import('../lib/storage.ts');
const { useApp } = await import('../lib/store.ts');
const { withPool } = await import('../lib/nostr/pool.ts');
const { hydrateSettings, removeSettingsFromNostr } = await import('../lib/nostr/settings-backup.ts');
const { hydrateFavorites } = await import('../lib/nostr/favorites-hydrator.ts');
const { encodePrivateFavorites } = await import('../lib/nostr/favorites-list.ts');
const { syncFavoritesNow, syncFavoritesNowDetailed, withdrawThisDevice } = await import('../lib/nostr/favorites-sync.ts');
const { sendRemovals } = await import('../lib/nostr/own-list.ts');
const site = await import('../lib/nostr/site-settings-run.ts');
const { changed } = await import('../lib/nostr/site-settings.ts');
const { removeNowPlaying } = await import('../lib/nostr/now-playing.ts');
const { startNowSync } = await import('../lib/now-sync-run.ts');
const { removeBookmarkList } = await import('../lib/nostr/bookmark-list.ts');
const marks = await import('../lib/bookmark-sync-run.ts');
const { takeClipBookmarks } = await import('../lib/clip-bookmarks.ts');
const queue = await import('../lib/queue-sync-run.ts');
const wallets = await import('../lib/nostr/wallet-backup.ts');

const t = checker();
const until = async (is, ms = 4_000) => { const end = realNow() + ms; while (!is() && realNow() < end) await wait(20); return !!is(); };
const nowSec = () => Math.floor(Date.now() / 1000);
const seq = (n) => [...Array(n).keys()];

// ---- the lists ------------------------------------------------------------------
// `text(n, at)`: the content of a version that says `n`. `says()`: the `n` that this device shows.
// `look()`: what a page load or a return to the app does. `change()`: the person changes
// something. `holds(e)`: the event has that change. `all(e)`: and all of version 5 too.
const back = () => { ahead += 6_000; document.dispatchEvent(new Event('visibilitychange')); };
const mark = (n, at) => ({ id: `mark-${n}`, at: at * 1000, t: 10 * n, feedGuid: guid(1), itemGuid: `item-${n}` });
const open = (e) => { try { return nip44.v2.decrypt(e.content, box(who)); } catch { return ''; } };
const LISTS = {
  favorites: {
    kind: 10333, tags: (n) => [['alt', 'PC 2.0 Favorites'], ['visibility', 'public'], ['medium', 'podcast'], ...seq(n).map((i) => ['i', `podcast:guid:${guid(i + 1)}`]), ['k', 'podcast:guid']],
    text: () => '', on: (npub) => storage.favPrivacy.set(npub, 'public'),
    look: (id) => hydrateFavorites(id), says: () => Object.keys(useApp.getState().favorites).length,
    change: (id) => {
      const s = useApp.getState();
      s.setFavorites({ ...s.favorites, [guid(99)]: { id: 7, podcastGuid: guid(99), title: 'New', medium: 'podcast', addedAt: nowSec() } });
      return syncFavoritesNow(id);
    },
    holds: (e) => e.tags.some((x) => x[1] === `podcast:guid:${guid(99)}`), all: (e) => e.tags.filter((x) => x[0] === 'i').length === 6,
    empty: (e) => !e.tags.some((x) => x[0] === 'i'),
    remove: async (id) => { const out = await withdrawThisDevice(id); if (out.kind === 'nothing-there' || out.kind === 'unchanged') return null; if (out.kind !== 'published') throw new Error(out.kind); return out.note; },
  },
  settings: {
    kind: 30078, d: 'boostmebitch:settings', text: (n) => JSON.stringify({ favPrivacy: n > 3 ? 'private' : 'public', railPref: n > 3 ? 'spark' : 'nwc' }), on: () => {},
    look: (id) => hydrateSettings(id), says: (npub) => ({ public: 3, private: 5 })[storage.favPrivacy.get(npub)] ?? 0,
    change: async (id) => { storage.favPrivacy.set(id.npub, 'off'); storage.settingsWaiting.add(id.npub, 'favPrivacy', 'private', false); await hydrateSettings(id, 'change'); },
    holds: (e) => open(e).includes('"off"'), all: (e) => JSON.parse(open(e)).railPref === 'spark',
    // No `remove`: on alpha REMOVE FROM NOSTR empties the event of this site (`site`), and the
    // shared one stays (`removeSettingsFromNostr`).
  },
  site: {
    kind: 30078, d: 'boostmebitch:settings:alpha', text: (n, at) => JSON.stringify({ v: 1, site: 'alpha', app: 'BoostMeBitch', set: { boost: [n * 100, at * 1000] } }),
    on: (npub) => { storage.siteSigner.set(npub, 'extension'); storage.siteSettings.set(npub, { ...storage.siteSettings.get(npub), joined: true }); },
    look: (id) => site.syncNow(id), says: () => (storage.amountDefault.get('boost') ?? 0) / 100,
    change: (id) => { storage.siteSettings.set(id.npub, changed(storage.siteSettings.get(id.npub), 'zap', 777, Date.now())); return site.syncNow(id); },
    holds: (e) => open(e).includes('777'), all: (e) => JSON.parse(open(e)).set.boost[0] === 500,
    remove: (id) => { storage.nostrSync.set('settings', id.npub, false); return removeSettingsFromNostr(id); },
  },
  place: {
    kind: 30078, d: 'boostmebitch:now-playing', text: (n, at) => JSON.stringify({ v: 1, feed: guid(1), item: 'item-1', t: n * 100, d: 3600, at, app: 'BoostMeBitch' }),
    on: (npub) => storage.nowSync.set(npub, 'extension'),
    look: back, says: () => (storage.heard.get()?.t ?? 0) / 100,
    change: (id) => { storage.heard.set({ feed: guid(1), item: 'item-1', t: 1234, d: 3600, at: nowSec(), by: id.npub }); back(); },
    holds: (e) => open(e).includes('1234'),
    remove: (id) => { storage.nowSync.set(id.npub, null); return removeNowPlaying(id); },
  },
  bookmarks: {
    kind: 30078, d: 'boostmebitch:bookmarks',
    text: (n, at) => JSON.stringify({ v: 1, app: 'BoostMeBitch', shows: [[guid(1), '']], marks: seq(n).map((i) => [`mark-${i}`, (at - i) * 1000, 0, 10 * i, 0, `item-${i}`, 0, '', '']), gone: [] }),
    on: (npub) => storage.bookmarkSync.set(npub, 'extension'),
    look: back, says: (npub) => storage.clipBookmarks.get(npub).marks.length,
    change: (id) => { takeClipBookmarks(id.npub, (s) => ({ ...s, marks: [mark(99, nowSec()), ...s.marks] })); back(); },
    holds: (e) => open(e).includes('mark-99'), all: (e) => JSON.parse(open(e)).marks.length === 6,
    remove: (id) => { marks.switchBookmarkSyncOff(id.npub); return removeBookmarkList(id); },
  },
  queue: {
    kind: 32334, d: 'boostmebitch', extra: [['alt', 'PC 2.0 Up Next queue (private)']],
    text: (n) => JSON.stringify(seq(n).map((i) => ['i', `podcast:item:guid:item-${i}`, '', `podcast:guid:${guid(1)}`])),
    on: (npub) => storage.queueSync.set(npub, 'extension'),
    look: () => queue.runQueueSync(), says: () => useApp.getState().listenQueue.length,
    change: (id) => {
      const q = storage.queueLog.get(id.npub);
      storage.queueLog.set(id.npub, { ...q, log: [...q.log, { id: `c-${ahead}`, op: 'add', item: { feedGuid: guid(1), itemGuid: 'item-99' }, at: nowSec() }] });
      return queue.runQueueSync();
    },
    holds: (e) => open(e).includes('item-99'), all: (e) => JSON.parse(open(e)).filter((x) => x[0] === 'i').length === 6,
    remove: (id) => { queue.switchQueueSyncOff(id.npub); return queue.removeQueueFromNostr(id); },
  },
};

/** When a relay last got something. */
let heardAt = 0;
const quiet = () => until(() => realNow() - heardAt > 200, 6_000);
/** The relays behave so from now on, with new sockets. What runs is done first. */
const network = async (modes) => {
  await quiet();
  await withPool([], async (pool) => pool.close([...net.keys()]));
  for (const [at, n] of net) n.mode = (at === OWN ? modes.own : modes.others) ?? 'ok';
  // The wait of a second for a slow one is off for a minute after it was late (`waitBeside`).
  ahead += 61_000;
};
const signIn = (id) => {
  if (id) { storage.npub.set(id.npub); storage.signer.set('extension'); }
  useApp.setState({ identity: id, favorites: {}, favoriteEpisodes: {}, favoritesSync: 'idle', listenQueue: [], listenQueueSaved: false, current: null, isPlaying: false, heardForeign: null });
};

/** One case of one list: a person of its own, with nothing on this device or on a relay. */
async function world(name) {
  const list = LISTS[name];
  signIn(null);
  await wait(30);
  disk.clear();
  await network({});
  for (const n of net.values()) { n.relay.events.clear(); n.got.length = 0; n.no = MORE.includes([...net].find(([, x]) => x === n)[0]) ? n.no : null; }
  who = generateSecretKey();
  const pubkey = getPublicKey(who);
  const id = { pubkey, npub: nip19.npubEncode(pubkey), writeRelays: [] };
  const start = nowSec();
  const version = (n, age) => finalizeEvent({
    kind: list.kind, created_at: start - age, tags: list.tags?.(n) ?? [['d', list.d], ...list.extra ?? []],
    content: n && list.text(n, start - age) ? nip44.v2.encrypt(list.text(n, start - age), box(who)) : '',
  }, who);
  const [v3, v5] = [version(3, 5_000), version(5, 1_000)];
  signed = 0;
  atSign = null;
  locked = false;
  ours = slot(v3);
  said.length = 0;
  let isIn = false;
  const w = {
    id, v3, v5, list, version,
    at: (relay) => inSlot(relay, v3),
    others: () => FOUR.map((r) => inSlot(r, v3)),
    everywhere: (e, on = [OWN, ...FOUR]) => until(() => on.every((r) => inSlot(r, v3)?.id === e.id)),
    /** Does each of these relays hold a version with the person's change in it? */
    changed: (on, ms) => until(() => on.every((r) => { const e = inSlot(r, v3); return !!e && list.holds(e); }), ms),
    all: (relay) => !list.all || list.all(inSlot(relay, v3)),
    /** Has this version nothing in it? */
    empty: (e) => (list.empty ?? ((x) => x.content === ''))(e),
    says: () => list.says(id.npub),
    shows: (n) => until(() => list.says(id.npub) === n),
    /** A page load of this person. The first one signs in. */
    look: async () => {
      if (!isIn) { isIn = true; list.on(id.npub); signIn(id); await wait(30); }
      await list.look(id);
    },
    /** The part of a page load that needs no switch of a list: after a removal it is off. */
    load: () => sendRemovals(pubkey),
    change: () => list.change(id),
    remove: () => list.remove(id),
    network: (modes) => network(modes),
    timed: async (job) => { const from = performance.now(); await job(); return Math.round(performance.now() - from); },
  };
  return w;
}

const CASES = {
  async behind(w) {
    for (const r of FOUR) hold(r, w.v5);
    hold(OWN, w.v3);
    await w.look();
    t.ok('an older version there: the device shows the newest one', await w.shows(5));
    t.equal('...and it gets that one, as it was signed', [await w.everywhere(w.v5), signed], [true, 0]);
    net.get(OWN).relay.events.clear();
    await w.network({});
    await w.look();
    // The tab sends one event one time, so a second look is no second send: `none` below.
    t.ok('...once', net.get(OWN).got.filter((e) => e.id === w.v5.id).length === 1);
  },
  async none(w) {
    for (const r of FOUR) hold(r, w.v5);
    await w.look();
    t.equal('no list there yet: it gets the newest version', [await w.everywhere(w.v5), signed], [true, 0]);
  },
  async ahead(w) {
    for (const r of FOUR) hold(r, w.v3);
    hold(OWN, w.v5);
    await w.look();
    t.ok('only it has the newest version: the device shows that one', await w.shows(5));
    t.equal('...and the others get it, as it was signed', [await w.everywhere(w.v5), signed], [true, 0]);
  },
  async silent(w) {
    for (const r of [OWN, ...FOUR]) hold(r, w.v5);
    await w.look();
    await w.shows(5);
    await w.network({ own: 'silent' });
    const ms = await w.timed(async () => { await w.change(); t.ok('it is silent: the change is on the others', await w.changed(FOUR)); });
    t.ok(`...in ${ms} ms`, ms < 2_800);
    t.ok('...with all that was in the list', w.all(FOUR[0]));
    await w.network({});
    await w.look();
    t.ok('...and it gets it at a later look', await w.changed([OWN]));
  },
  async refuses(w) {
    for (const r of FOUR) hold(r, w.v5);
    net.get(OWN).no = 'blocked: not on this relay';
    await w.look();
    await w.shows(5);
    await w.change();
    t.ok('it says no: the change is on the others', await w.changed(FOUR));
    const tries = net.get(OWN).got.length;
    await w.look();
    await wait(200);
    t.ok(`...and it is not asked again for the same version (${tries})`, new Set(net.get(OWN).got.map((e) => e.id)).size === net.get(OWN).got.length);
    if (w.list.kind === 10333) t.equal('...and no notice says that a relay failed', useApp.getState().favoritesSync, 'ok');
  },
  async outage(w) {
    hold(OWN, w.v5);
    for (const r of FOUR) hold(r, w.v3);
    await w.network({ others: 'gone' });
    await w.look();
    t.ok('the others are gone: a new device gets the list from here', await w.shows(5));
    await w.change();
    t.ok('...and a change is saved here', await w.changed([OWN], 8_000));
    t.ok('...with all that was in it', w.all(OWN));
    if (w.list.kind === 10333) t.equal('...and no notice says that it failed', useApp.getState().favoritesSync, 'ok');
    await w.network({});
    await w.look();
    t.ok('the others are back: they get that version', await w.changed(FOUR));
  },
  async nolist(w) {
    await w.network({ others: 'gone' });
    await w.look();
    await wait(100);
    await w.change();
    await wait(1_500);
    t.equal('the others are gone and it has no list: no new one starts here', w.at(OWN), null);
    await w.network({});
    ahead += 600_000; // a bookmark cycle waits for a minute after a few tries
    await w.look();
    await w.change();
    t.ok('...and the change goes out when they are back, to all', await w.changed([OWN, ...FOUR], 8_000));
  },
  async old(w) {
    for (const r of FOUR) hold(r, w.v5);
    await w.network({ own: 'gone' });
    await w.look();
    await w.shows(5);
    hold(OWN, w.v3);
    await w.network({ others: 'gone' });
    await w.look();
    await wait(300);
    t.equal('only an older version is left: the device keeps what it has', w.says(), 5);
    await w.change();
    await wait(1_500);
    t.equal('...and no change goes over that one', w.at(OWN)?.id, w.v3.id);
    await w.network({});
    ahead += 600_000;
    await w.look();
    await w.change();
    t.ok('...the others are back: the change is on all', await w.changed([OWN, ...FOUR], 8_000));
    t.ok('...with all that was in the newest version', w.all(OWN));
  },
  async fork(w, others = 'gone') {
    hold(OWN, w.v3);
    for (const r of FOUR) hold(r, w.v5);
    await w.network({ others });
    await w.look();
    t.ok('a new device shows the old version, the only one that is there', await until(() => w.says() === 3, 25_000)); // two looks of 8 s, when no relay says a word
    await w.change();
    t.ok('...and a change is saved here', await w.changed([OWN], others === 'gone' ? 8_000 : 40_000));
    // Two more looks, the second one long after: by then a change that stood counts as done.
    await w.look();
    ahead += 120_000;
    await w.look();
    await quiet();
    await w.network({});
    await w.look();
    const both = () => [OWN, ...FOUR].every((r) => { const e = w.at(r); return !!e && list(e); });
    const list = (e) => w.list.holds(e) && (!w.list.all || w.list.all(e));
    t.ok('the others are back with a newer one: all have the change, and all of the newer one', await until(both, 10_000));
    await w.look();
    await quiet();
    t.ok('...and it stays so', both());
    if (w.list.kind === 10333) t.equal('...on the device too', w.says(), 6);
  },
  mute: (w) => CASES.fork(w, 'silent'),
  async undo(w) {
    hold(OWN, w.v3);
    for (const r of FOUR) hold(r, w.v5);
    await w.network({ others: 'gone' });
    await w.look();
    await w.shows(3);
    await w.change();
    await w.changed([OWN], 8_000);
    const without = async (...gone) => {
      const s = useApp.getState();
      s.setFavorites(Object.fromEntries(Object.entries(s.favorites).filter(([g]) => !gone.includes(g))));
      await syncFavoritesNow(w.id);
    };
    const shows = (r) => w.at(r).tags.filter((x) => x[0] === 'i').map((x) => Number(x[1].slice(-36, -28))).sort((a, b) => a - b);
    await w.look();
    await without(guid(99));
    t.equal('a favorite of the outage is taken back in the outage', shows(OWN), [1, 2, 3]);
    await without(guid(1));
    t.equal('...and an older one is taken off', shows(OWN), [2, 3]);
    await w.network({});
    await w.look();
    await until(() => FOUR.every((r) => shows(r).length === 4), 8_000);
    t.equal('the others are back with five: they have the other four', [OWN, ...FOUR].map((r) => shows(r).join()), Array(5).fill('2,3,4,5'));
  },
  /** The heart of an outage, taken off after it, in the page that is still open. */
  async after(w, next = 'a page load') {
    const { list, id } = w;
    const names = (r) => list.holds(w.at(r));
    const off = async () => { const s = useApp.getState(); s.setFavorites(Object.fromEntries(Object.entries(s.favorites).filter(([g]) => g !== guid(99)))); await syncFavoritesNow(id); };
    hold(OWN, w.v5);
    for (const r of FOUR) hold(r, w.v3);
    await w.network({ others: 'gone' });
    await w.look(); await w.shows(5);
    await w.change(); await w.changed([OWN], 8_000);
    await w.network({});
    if (next === 'a page load') await w.look();
    else { const s = useApp.getState(); s.setFavorites({ ...s.favorites, [guid(98)]: { id: 7, podcastGuid: guid(98), title: 'Next', medium: 'podcast', addedAt: nowSec() } }); await syncFavoritesNow(id); }
    t.ok(`the outage is over, ${next}: its favorite is on all`, await w.changed([OWN, ...FOUR], 8_000));
    await off();
    t.ok('...it is taken off, and is gone from all', await until(() => ![OWN, ...FOUR].some(names)));
    await quiet(); await w.look(); await quiet();
    t.equal('...and stays so', [[OWN, ...FOUR].some(names), !!useApp.getState().favorites[guid(99)]], [false, false]);
  },
  after2: (w) => CASES.after(w, 'another heart'),
  /** This relay has an old copy, the others say nothing at the read, and are back at the signature. */
  async blind(w, name = 'a removal') {
    const out = (o) => (o.kind === 'published' ? 'done' : 'refused');
    const privately = async () => { storage.favPrivacy.set(w.id.npub, 'private'); const o = await syncFavoritesNowDetailed(w.id, 'user-initiated', 'private'); if (out(o) === 'refused') storage.favPrivacy.set(w.id.npub, 'public'); return out(o); };
    const press = { 'a removal': async () => out(await withdrawThisDevice(w.id)), 'a switch to Private': privately };
    const go = press[name];
    hold(OWN, w.v3);
    for (const r of FOUR) hold(r, w.v5);
    await w.network({ others: 'silent' });
    await w.look(); await w.shows(3);
    atSign = () => { for (const r of FOUR) net.get(r).mode = 'ok'; };
    t.equal(`${name} from an old copy: it says that it is not done`, await go(), 'refused');
    await quiet();
    t.equal('...and the newer list stands, and the old copy too', [w.at(OWN).id, ...w.others().map((e) => e.id)], [w.v3.id, ...FOUR.map(() => w.v5.id)]);
    await w.network({ others: 'gone' });
    t.equal('...the same with the others down', [await go(), w.at(OWN).id], ['refused', w.v3.id]);
    await w.network({ own: 'gone' });
    await w.look(); await w.shows(5);
    t.equal('...they are back, and this relay is down: it is done', await go(), 'done');
    t.ok('...no entry stands in plain text on them', await until(() => w.others().every(w.empty)));
    await w.network({});
    await w.load();
    t.ok('...nor here, after the next page load', await until(() => w.empty(w.at(OWN))));
  },
  sealed: (w) => CASES.blind(w, 'a switch to Private'),
  /** The list was removed, or made shorter, on a site that does not write here. */
  async elsewhere(w) {
    for (const r of [OWN, ...FOUR]) hold(r, w.v5);
    await w.look(); await w.shows(5);
    const [one, none] = [w.version(1, 500), w.version(0, 300)];
    for (const [what, e] of [['a much shorter one', one], ['an empty one', none]]) {
      for (const r of FOUR) hold(r, e);
      await w.network({});
      await w.look();
      // Bookmarks are joined, so there the device makes a newer version of both, for all.
      t.ok(`the others have ${what} from another site: a page load brings it here`, await until(() => { const h = w.at(OWN); return h.created_at >= e.created_at && w.others().every((o) => o.id === h.id); }));
      await wait(300); // the look goes on after that, and `network` closes its sockets
    }
    if (w.list.d !== 'boostmebitch:bookmarks') t.equal('...and it is that one, as it was signed', w.at(OWN).id, none.id);
  },
  /** Deleted by its address in another app: the relays dropped the list and keep the deletion. */
  async deleted(w) {
    const e = w.v5;
    const address = `${e.kind}:${e.pubkey}:${e.tags.find((x) => x[0] === 'd')[1]}`;
    const gone = finalizeEvent({ kind: 5, created_at: e.created_at + 1, content: '', tags: [['a', address]] }, who);
    hold(OWN, e);
    for (const r of FOUR) hold(r, gone);
    await w.look(); await quiet();
    t.equal('a look does not send the list to the others again', FOUR.filter((r) => net.get(r).got.some((x) => x.id === e.id)), []);
    t.ok('...and the deletion goes here too', net.get(OWN).got.some((x) => x.id === gone.id));
  },
  /** The same on a new device, and this relay says nothing at the page load. Then the press "Also
   *  remove my entries" finds nothing to remove. */
  async nothing(w) {
    // As this app writes it, or the press has something to write after all.
    const none = finalizeEvent({ kind: 10333, created_at: nowSec() - 300, tags: [['alt', 'PC 2.0 Favorites'], ['visibility', 'public']], content: '' }, who);
    for (const r of FOUR) hold(r, none);
    hold(OWN, w.v5);
    await w.network({ own: 'gone' });
    await w.look(); await w.shows(0);
    await w.network({});
    t.equal('a press with nothing left to remove: it says so', await w.remove(), null);
    t.ok('...and the old list goes from here too', await until(() => w.at(OWN).id === none.id));
  },
  /** A heart of an outage in a Private list. The signer opens nothing at the first look after it. */
  async hidden(w, twice = false) {
    const { id } = w;
    const [before, now] = [[1, 2, 3], [1, 2, 3, 4, 5]];
    const secret = (ns, age) => finalizeEvent({
      kind: 10333, created_at: nowSec() - age, tags: [['alt', 'PC 2.0 Favorites'], ['visibility', 'private']],
      content: nip44.v2.encrypt(encodePrivateFavorites([['medium', 'podcast'], ...ns.map((n) => ['i', `podcast:guid:${guid(n)}`]), ['k', 'podcast:guid']]), box(who)),
    }, who);
    const [old, newer] = [secret(before, 5_000), secret(now, 1_000)];
    const inside = (r) => [...open(w.at(r)).matchAll(/podcast:guid:0*(\d+)-/g)].map((x) => Number(x[1])).sort((a, b) => a - b).join();
    const plain = (r) => w.at(r).tags.filter((x) => x[0] === 'i').length;
    w.list.on = () => storage.favPrivacy.set(id.npub, 'private');
    try {
      hold(OWN, old);
      for (const r of FOUR) hold(r, newer);
      await w.network({ others: 'gone' });
      await w.look(); await w.shows(before.length);
      await w.change();
      t.ok('a heart in a Private list, in an outage: it is saved here', await until(() => inside(OWN) === [...before, 99].join(), 8_000));
      locked = true;
      await w.network({});
      await w.look(); await quiet();
      t.ok('the others are back, and the signer opens nothing: the device shows the heart still', !!useApp.getState().favorites[guid(99)]);
      locked = false;
      if (twice) {
        await w.network({ others: 'gone' });
        await w.look(); await quiet();
        t.ok('...they are gone again, and now it opens: the heart is on the device still', !!useApp.getState().favorites[guid(99)]);
        await w.network({});
      }
      await w.look(); await syncFavoritesNow(id);
      const want = [...now, 99].join();
      t.ok('...it opens the list: the heart is on all, with the newer list', await until(() => [OWN, ...FOUR].every((r) => inside(r) === want), 8_000));
      await quiet(); await w.look(); await quiet();
      t.equal('...and stays, also on the device', [inside(FOUR[0]), w.says()], [want, now.length + 1]);
      t.equal('...and nothing stands in plain text', [OWN, ...FOUR].map(plain), Array(5).fill(0));
    } finally { w.list.on = (npub) => storage.favPrivacy.set(npub, 'public'); }
  },
  hidden2: (w) => CASES.hidden(w, true),
  /** Taken off in an outage, and set again after it in the page that is still open. */
  async anew(w) {
    const { id } = w;
    const names = (r) => w.at(r).tags.some((x) => x[1] === `podcast:guid:${guid(1)}`);
    const set = async (on) => {
      const s = useApp.getState();
      const rest = Object.fromEntries(Object.entries(s.favorites).filter(([g]) => g !== guid(1)));
      s.setFavorites(on ? { ...rest, [guid(1)]: { id: 7, podcastGuid: guid(1), title: 'Again', medium: 'podcast', addedAt: nowSec() } } : rest);
      await syncFavoritesNow(id);
    };
    for (const r of [OWN, ...FOUR]) hold(r, w.v5);
    await w.look(); await w.shows(5);
    await w.network({ others: 'gone' });
    await set(false);
    t.ok('taken off in an outage', await until(() => !names(OWN), 8_000));
    await w.network({});
    await w.look();
    t.ok('...the others are back: it is off there too', await until(() => ![OWN, ...FOUR].some(names)));
    await set(true);
    t.ok('...and the heart again, in the same page, is on all at once', await until(() => [OWN, ...FOUR].every(names), 1_500));
  },
  async late(w) {
    for (const r of FOUR) hold(r, w.v3);
    hold(OWN, w.v5);
    await w.network({ own: 'late' });
    await w.look();
    await w.change();
    t.ok('it answers late: the change is on the others', await w.changed(FOUR));
    // The place is one value with the time of the listening: the later one is the right one.
    if (w.list.d === 'boostmebitch:now-playing') return t.ok('...and here too, since it is the later place', await w.changed([OWN]));
    await until(() => said.some((l) => l.includes('it holds a newer version')));
    t.ok('...and that send does not go over the newer version that it has', said.some((l) => l.includes('it holds a newer version')) && w.at(OWN).id === w.v5.id);
  },
  async slow(w) {
    for (const r of FOUR) hold(r, w.v3);
    hold(OWN, w.v5);
    await w.network({ own: 'late' });
    await w.look();
    await w.shows(3);
    // The socket is open now, and a phone's first answer is the slow one. Still later than the others.
    net.get(OWN).mode = 'soon';
    await wait(2_600);
    await w.change();
    t.ok('only its first answer was late: the change goes to all', await w.changed([OWN, ...FOUR]));
    t.ok('...with all that was in the version that only it had', w.all(OWN) && w.all(FOUR[0]));
  },
  async removed(w) {
    if (!w.list.remove) return;
    for (const r of [OWN, ...FOUR]) hold(r, w.v5);
    await w.look();
    await w.shows(5);
    await w.network({ own: 'gone' });
    await w.remove();
    t.ok('it is gone: the empty version is on the others', w.others().every(w.empty));
    t.equal('...and here is the list still', w.at(OWN).id, w.v5.id);
    await w.network({});
    await w.load();
    t.ok('...and the next page load empties it here too', await until(() => w.empty(w.at(OWN))));
    await quiet();
    hold(OWN, w.v5);
    await w.load(); await quiet();
    t.equal('...once: the device keeps nothing after that', w.at(OWN).id, w.v5.id);
  },
  /** The newest version is here alone: a newer one can stand on a relay that is down. */
  async dated(w) {
    if (!w.list.remove) return;
    hold(OWN, w.v5);
    for (const r of FOUR) hold(r, w.v3);
    await w.network({ others: 'gone' });
    await w.look(); await w.shows(5);
    await w.network({});
    const from = nowSec();
    await w.remove();
    t.ok('the removal is on all', await until(() => [OWN, ...FOUR].every((r) => w.empty(w.at(r)))));
    t.ok('...and is dated now, so it wins there too', w.at(FOUR[0]).created_at >= from);
  },
  /** The same, but the person saves the list again before this relay is back. */
  async again(w) {
    if (!w.list.remove) return;
    for (const r of [OWN, ...FOUR]) hold(r, w.v5);
    await w.look(); await w.shows(5);
    await w.network({ own: 'gone' });
    await w.remove();
    await w.network({});
    const newer = w.version(5, -600);
    for (const r of [OWN, ...FOUR]) hold(r, newer);
    await w.load(); await quiet();
    t.equal('a newer list that is here stays', w.at(OWN).id, newer.id);
    t.equal('...and the removal does not wait any more', storage.ownRemovals.get(w.id.pubkey), []);
  },
  async notgone(w) {
    if (!w.list.remove) return;
    for (const r of [OWN, ...FOUR]) hold(r, w.v5);
    await w.look();
    await w.shows(5);
    await w.network({ others: 'gone' });
    const press = () => w.remove().then((note) => (note ? 'removed' : 'there is none'), () => 'not removed');
    t.equal('the others are gone: the press says "not removed"', await press(), 'not removed');
    t.ok('...and the others have the list still', w.others().every((e) => e.id === w.v5.id));
    // With the empty version here alone, the next press took it for the newest one.
    t.equal('...and the next press says the same', await press(), 'not removed');
    t.equal('...and here is the list still', w.at(OWN).id, w.v5.id);
    await w.network({});
    t.equal('they are back: a press removes it', await press(), 'removed');
    t.ok('...there, and here', w.others().every(w.empty) && await until(() => w.empty(w.at(OWN))));
  },
};

const stops = [startNowSync(''), site.startSiteSettings(), marks.startBookmarkSync(), queue.startQueueSync()];

if (SITE !== 'alpha') {
  for (const name of ['favorites', 'settings']) {
    const w = await world(name);
    for (const r of FOUR) hold(r, r === FOUR[0] ? w.v3 : w.v5);
    await w.look();
    await w.shows(5);
    await quiet();
    t.equal(`${name}: a relay that is behind stays so, as before`, w.at(FOUR[0]).id, w.v3.id);
    await w.change();
    t.ok(`${name}: the change is on the four`, await w.changed(FOUR));
  }
  t.equal('no socket to the own relay', net.get(OWN).opened, undefined);
  t.equal('no version is kept', [...disk.keys()].filter((k) => k.startsWith('bmb:list_seen')), []);
  await exit(t.fails ? 1 : 0);
}

if (REAL) {
  console.log('\n--- The real relay takes each list ---');
  for (const name of Object.keys(LISTS)) {
    const w = await world(name);
    for (const r of FOUR) hold(r, w.v3);
    await w.look();
    await w.shows(3);
    await until(() => wire.some(([id]) => id === w.v3.id));
    t.equal(`${name}: the version of the others`, wire.find(([id]) => id === w.v3.id)?.slice(1, 2), [true]);
    wire.length = 0;
    await w.change();
    await w.changed(FOUR);
    await until(() => wire.length > 0);
    t.ok(`${name}: a change (${JSON.stringify(wire.at(-1))})`, wire.some(([id, ok]) => ok && id === w.others()[0].id));
  }
} else {
  for (const [name, run] of Object.entries(CASES)) {
    for (const list of Object.keys(LISTS)) {
      if (ONLY.length && !ONLY.includes(name) && !ONLY.includes(list)) continue;
      if (ONLY.some((o) => CASES[o]) && !ONLY.includes(name)) continue;
      if (ONLY.some((o) => LISTS[o]) && !ONLY.includes(list)) continue;
      if (!LISTS[list].remove && /removed|notgone/.test(name)) continue;
      if (['undo', 'after', 'after2', 'blind', 'sealed', 'nothing', 'hidden', 'hidden2', 'anew'].includes(name) && list !== 'favorites') continue;
      if (name === 'deleted' && list === 'favorites') continue; // no look sends the favorites to the others
      console.log(`\n--- ${name}: ${list} ---`);
      const before = t.fails;
      await run(await world(list));
      if (t.fails > before && process.env.VERBOSE) console.log(said.slice(-12).map((l) => `      | ${l.slice(0, 220)}`).join('\n'));
    }
  }
}

if (!ONLY.length) {
  console.log('\n--- No wallet backup goes there ---');
  const w = await world('settings');
  wire.length = 0;
  net.get(OWN).got.length = 0;
  await wallets.publishEncryptedMnemonic(w.id, 'abandon '.repeat(11) + 'about');
  await wallets.publishEncryptedNwc(w.id, `nostr+walletconnect://${'a'.repeat(64)}?relay=wss%3A%2F%2Frelay.example&secret=${'b'.repeat(64)}`);
  await wait(400);
  t.equal('(the others have both)', FOUR.map((r) => net.get(r).relay.events.size), [2, 2, 2, 2]);
  t.equal('nothing went to the own relay', [net.get(OWN).got.length, wire.length], [0, 0]);
  t.ok('...and nothing in an outage', await (async () => {
    await network({ others: 'gone' });
    const how = await wallets.publishEncryptedMnemonic(w.id, 'abandon '.repeat(11) + 'about').then((r) => (r?.acceptedRelays ?? []).length, () => 'failed');
    await wait(300);
    return net.get(OWN).got.length === 0 && wire.length === 0 && (how === 'failed' || how === 0);
  })());

  console.log('\n--- The main site and beta ---');
  for (const name of ['www', 'beta']) {
    const run = spawnSync(process.execPath, [...process.execArgv, fileURLToPath(import.meta.url), `--site=${name}`], { encoding: 'utf8', env: { ...process.env, ONLY: '', OWN_RELAY_URL: '' } });
    t.ok(`${name}: nothing goes there and nothing is read there${run.status ? `\n${run.stdout}${run.stderr}` : ''}`, run.status === 0 && /no socket to the own relay/.test(run.stdout));
  }
}

console.log('\n--- The run itself ---');
signIn(null);
stops.forEach((stop) => stop?.());
await wait(300);
t.equal('no unhandled rejection', unhandled, []);
t.equal('the fence refused nothing, so every address had a map entry', relayGuard.refused, []);
console.log(`\n${t.count - t.fails}/${t.count} passed`);
await exit(t.fails ? 1 : 0);
