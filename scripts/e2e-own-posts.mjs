// End-to-end for what a person POSTS, on the app's own relay (`OWN_RELAY`, lib/beta.ts;
// lib/nostr/own-relay.ts): comments, replies, quotes, likes, playlists, clips, the records of
// streamed sats (kind 3369), and the removals. Boost notes have `e2e:ownrelay`, lists `e2e:ownlists`.
//
// Usage:
//   npm run e2e:ownposts                          # ONLY=clip,outage for some posts or cases
//   ONLY=good OWN_RELAY_URL=ws://127.0.0.1:4071 npm run e2e:ownposts   # does the real relay take
//       each one? Then `outage`, `removal` and `elsewhere`. It takes 10 new keys a day from one
//       address: `docker restart relaytest-relay-1` before each run, one case in a run, and one post
//       at a time for `elsewhere`. It takes no date that is 15 minutes ahead, and the clock of this
//       test goes on by a minute at each step: `record,outage` in a run of its own.
//
// Needs no dev server and no browser, and NOTHING LEAVES THIS MACHINE: own-relay-net.mjs.
//
// For each post:
//   good      it goes there and to the four, and a page shows it.
//   bad       this relay refuses, is silent or is gone: the post ends as fast, and nothing failed.
//   outage    every other relay is gone: it is posted, and a new device shows it. When the others
//             are back, a playlist, a clip and a record go there too, as they were signed.
//   removal   an outage: a playlist or a clip is NOT removed, because the others still have it.
//             This relay was gone at a removal: it gets the removal at the next page load.
//   fork      an outage, and this relay holds an old version of a playlist: a save over that one
//             does not win over the newer one of the others.
//   hidden    a clip saved in an outage, then hidden, deleted or changed on the site: the others never
//             hear of it, and its removal goes to this relay alone.
//   asked     ...or that its maker asked to remove in the outage: it stays where it is.
//   unseen    ...and a DELETE as the first press after the outage sends nothing to them first.
//   quietly   ...and this relay is silent at the removal: nobody says that it was not on Nostr.
//   twice     two outages in one tab.   named: a link that names this relay as a source.
//   stranger  a playlist of a stranger that a visitor opens is not sent there.
// And: what is not about a podcast, and a repost, never go there; the names come from the read
// index in an outage and at no other time; on the main site nothing goes there at all.

// FIRST, before anything that imports nostr-tools. Moving it down disarms it.
import {
  FOUR, OWN, REAL, SITE, beWho, countFor, disk, emptyRelays, hold, inSlot, later, net, network, opened, quiet, relayGuard, said, signed,
  unhandled, until, wire,
} from './own-relay-net.mjs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checker, exit } from './cdp.mjs';

const { finalizeEvent, generateSecretKey, getPublicKey, nip19 } = await import('nostr-tools');
const ONLY = (process.env.ONLY ?? '').split(',').filter(Boolean);
const modSk = generateSecretKey();
for (const name of ['CLIPS', 'CLIP_EVENTS', 'NOSTR_PLAYLISTS']) process.env[`NEXT_PUBLIC_${name}`] = 'on';
process.env.NEXT_PUBLIC_PLAYLIST_MODERATORS_TEST = getPublicKey(modSk);

const guid = (n) => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`;
const ITEM = `item-${process.pid}-${Date.now()}`; // the real relay keeps what an earlier run sent
const clips = new Map(); // the site's own copies
const kind0 = new Map(); // what the read index knows
const indexAsked = [];
globalThis.fetch = async (url) => {
  const u = new URL(String(url), 'http://localhost');
  const g = u.searchParams.get('guid');
  const podcast = { id: 7, podcastGuid: g ?? guid(1), title: 'A Show', medium: 'podcast' };
  const clip = clips.get(u.pathname.split('/')[3]);
  let body = null;
  if (u.pathname === '/api/by-guid' && g) body = { podcast };
  else if (u.pathname.startsWith('/api/clips/') && clip) body = { clip };
  else if (u.pathname === '/api/nostr/index' && u.searchParams.get('path') === '/profiles') {
    const keys = u.searchParams.get('pubkeys').split(',');
    indexAsked.push(...keys);
    body = { profiles: keys.map((k) => kind0.get(k)).filter(Boolean) };
  }
  return new Response(JSON.stringify(body ?? { error: 'not found' }), { status: body ? 200 : 404 });
};

const { storage } = await import('../lib/storage.ts');
const { useApp } = await import('../lib/store.ts');
const { clientTag } = await import('../lib/brand.ts');
const post = await import('../lib/nostr/interactions.ts');
const { fetchEpisodeLikes, publishEpisodeLike, publishEpisodeUnlike } = await import('../lib/nostr/likes.ts');
const { tallyLikes } = await import('../lib/nostr/like-tally.ts');
const { fetchEpisodeNotes, fetchProfilesFor } = await import('../lib/nostr/discover.ts');
const { fetchProfile, fetchProfileDetailed } = await import('../lib/nostr/profile.ts');
const { resolveStreamV4V } = await import('../lib/nostr/live-streams.ts');
const { sendRemovals } = await import('../lib/nostr/own-list.ts');
const { besideOwn } = await import('../lib/nostr/relays.ts');
const pl = await import('../lib/nostr/playlists.ts');
const cl = await import('../lib/nostr/clips.ts');
const { buildClipTombstone, clipAddress } = await import('../lib/nostr/clip-event.ts');
const records = await import('../lib/nostr/quiet-record-run.ts');

const t = checker();
const nowSec = () => Math.floor(Date.now() / 1000);
const FIVE = [OWN, ...FOUR];
/** The events that a relay got, an id once. The real one: what it said OK to. */
/** What the real relay refused in the cases that are done. */
const refusals = [];
/** `deleted:` is the right answer to a version that its author removed. */
const refusedNow = () => wire.filter(([, ok, why]) => !ok && !/^deleted:/.test(why));
const has = (at, id) => (at === OWN && REAL ? wire.some(([w, ok]) => w === id && ok) : net.get(at).relay.events.has(id));
const got = (at, kind) => net.get(at).got.filter((e) => e.kind === kind);
const on = (relays, id, ms) => until(() => relays.every((r) => has(r, id)), ms);
const nowhere = async (id) => { await quiet(); return !net.get(OWN).got.some((e) => e.id === id) && !wire.some(([w]) => w === id); };
const person = () => { const sk = generateSecretKey(); const pubkey = getPublicKey(sk); return { sk, id: { pubkey, npub: nip19.npubEncode(pubkey), writeRelays: [] } }; };
let me = null;
/** A person of its own at a device of its own: nothing is stored on it. */
const device = (p) => {
  useApp.setState({ identity: null });
  disk.clear();
  me = p;
  beWho(p.sk);
  storage.npub.set(p.id.npub);
  storage.signer.set('extension');
  useApp.setState({ identity: p.id });
};
const song = (n) => ({ feedGuid: guid(1), itemGuid: `song-${n}` });
const draft = (title) => ({ title, description: '', ownerName: '', artUrl: null, songs: [song(1), song(2)] });
const clipOf = (p, id, title = 'A good part') => ({
  id, ownerPubkey: p.id.pubkey, createdAt: '2026-12-31T12:00:00Z', updatedAt: '2026-12-31T12:00:00Z',
  feedGuid: guid(1), itemGuid: ITEM, enclosureUrl: 'https://example.com/a.mp3', durationSec: 3600, startSec: 10, endSec: 40,
  title, visibility: 'public', ownerName: 'Tester', snapshot: { showTitle: 'A Show', episodeTitle: 'An Episode', artUrl: null },
});
const parent = () => finalizeEvent({
  kind: 1, created_at: nowSec() - 60, content: 'First', tags: [['i', `podcast:guid:${guid(1)}`], ['i', `podcast:item:guid:${ITEM}`], ['k', 'podcast:guid'], ['k', 'podcast:item:guid'], clientTag()],
}, generateSecretKey());
/** `e` on the relays before the person comes. The real own relay gets it as a post. */
const there = async (e) => {
  for (const r of FIVE) hold(r, e);
  if (!REAL) return;
  const { withPool } = await import('../lib/nostr/pool.ts');
  await withPool([OWN], (pool) => pool.publish([OWN], e)[0]);
};
/** Does the real relay give none of these events any more? It is asked, for four seconds at most. */
const realLost = async (ids) => {
  const { withPool } = await import('../lib/nostr/pool.ts');
  for (let i = 0; i < 20; i++) {
    if (!(await withPool([OWN], (pool) => pool.querySync([OWN], { ids }))).length) return true;
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
};
const uuid = () => crypto.randomUUID();

// ---- the posts --------------------------------------------------------------------
// `send(w)`: the person's press, and the id of the event. `shows(w)`: a page of anybody has it.
const inThread = (notes, id) => notes.some((n) => n.id === id || inThread(n.replies ?? [], id));
const shown = (id) => fetchEpisodeNotes(ITEM).then((notes) => inThread(notes, id));
const POSTS = {
  comment: {
    send: () => post.publishEpisodeComment({ feedGuid: guid(1), itemGuid: ITEM, content: 'Good one', relays: FOUR }),
    shows: (w) => shown(w.note.id),
  },
  reply: {
    before: async (w) => { w.parent = parent(); await there(w.parent); },
    send: (w) => post.publishReply({ parent: w.parent, content: 'I say so too', relays: FOUR }),
    shows: (w) => shown(w.note.id),
  },
  quote: {
    before: async (w) => { w.parent = parent(); await there(w.parent); },
    send: (w) => post.publishQuoteRepost({ parent: w.parent, comment: 'Hear this', relays: FOUR }),
    shows: (w) => shown(w.note.id),
  },
  like: {
    send: () => publishEpisodeLike({ itemGuid: ITEM, feedGuid: guid(1), relays: FOUR }),
    shows: async (w) => tallyLikes((await fetchEpisodeLikes(ITEM, null)).events, ITEM, me.id.pubkey).viewerLikeIds.includes(w.note.id),
    // Every reader of this app counts the removal that this relay has, so with it alone it is one.
    remove: (w) => publishEpisodeUnlike({ itemGuid: ITEM, likeIds: [w.note.id], relays: FOUR }).then((n) => n.id),
  },
  playlist: {
    kept: 32333,
    send: async (w) => { const r = await pl.publishNostrPlaylist(draft('My songs'), me.id); Object.assign(w, r); return { id: r.base.id }; },
    shows: async (w) => (await pl.fetchNostrPlaylist(w.naddr, { fresh: true })).state === 'found',
    remove: (w) => pl.deleteNostrAddress(w.d, me.id),
  },
  clip: {
    kept: 35333,
    before: (w) => { w.clip = uuid(); clips.set(w.clip, clipOf(me, w.clip)); },
    send: async (w) => {
      const r = await cl.sendClip(w.clip, me.id, ['clip', 'note'], { fresh: true });
      if (r.clip?.did !== 'sent' || r.note?.did !== 'sent') throw new Error(`clip ${r.clip?.error ?? r.clip?.did}, note ${r.note?.error ?? r.note?.did}`);
      w.words = r.note.event;
      return { id: r.clip.event.id };
    },
    shows: async (w) => { const { own, notes } = await cl.readClipEvents(me.id); return !!own.get(w.clip)?.event && notes.get(w.clip)?.length === 1; },
    remove: (w) => cl.removeClipEvent(w.clip, me.id),
  },
  record: {
    kept: 3369,
    before: () => { storage.streamRecordAs.set(me.id.npub, 'self'); storage.streamName.set('name'); },
    send: async () => {
      const was = new Set(FIVE.flatMap((r) => got(r, 3369).map((e) => e.id)).concat(wire.map(([id]) => id)));
      records.keepQuietRecord({ as: 'self', ...me.id, at: nowSec(), start: nowSec() - 60, end: nowSec(), msat: 21_000, action: 'stream', feed: guid(1), item: ITEM, title: 'An Episode', app: 'BoostMeBitch', session: uuid() });
      const seen = () => FIVE.flatMap((r) => got(r, 3369)).find((e) => !was.has(e.id))?.id ?? storage.streamRecords.list(me.id.npub)[0]?.record.signed?.id;
      if (!await until(() => !!seen(), 8_000)) throw new Error('no record went out');
      return { id: seen() };
    },
    shows: null, // no page shows one
  },
};

const CASES = {
  async good(w) {
    const [ms] = await w.send();
    t.ok(`it is on this relay and on the four (${ms} ms)`, await on(FIVE, w.note.id));
    if (w.note.acceptedRelays) t.ok('...and the count names the list, never this relay beside it', !w.note.acceptedRelays.includes(OWN) || w.note.acceptedRelays.length === 1);
    if (w.shows) t.ok('...and a page shows it', await w.shows());
    if (w.words) t.ok('...the note of the clip too', await on(FIVE, w.words.id));
  },
  async bad(w) {
    const [well] = await w.send();
    for (const mode of ['refuses', 'silent', 'gone']) {
      await w.fresh();
      if (mode === 'refuses') net.get(OWN).no = 'blocked: not on this relay';
      else await network({ own: mode });
      const [ms] = await w.send();
      t.ok(`${mode}: it is on the four, in ${ms} ms (${well} ms with a good one)`, await on(FOUR, w.note.id) && ms < well + 1_400);
      net.get(OWN).no = null;
      await network({});
    }
  },
  async outage(w) {
    await network({ others: 'gone' });
    await w.send();
    t.ok('it is posted, on this relay', await on([OWN], w.note.id));
    device(me);
    if (w.shows) t.ok('...and a new device shows it', await w.shows());
    if (!w.post.kept || w.post.kept === 3369) return; // `waits`
    await network({});
    await w.shows();
    t.equal('the others are back: a look sends it to them, as it was signed', [await on(FOUR, w.note.id), signed], [true, 0]);
    if (w.words) t.ok('...the note of the clip too', await on(FOUR, w.words.id));
  },
  async waits(w) {
    if (w.post.kept !== 3369) return 'only a record';
    await network({ others: 'gone' });
    await w.send();
    await quiet();
    t.ok('an outage: this relay has it', await on([OWN], w.note.id));
    t.equal('...and it waits on the device, signed, for the relays that other apps read', storage.streamRecords.list(me.id.npub).map((r) => r.record.signed?.id), [w.note.id]);
    await network({});
    document.dispatchEvent(new Event('visibilitychange'));
    t.ok('they are back: they get the same one', await on(FOUR, w.note.id));
    t.ok('...and nothing waits', await until(() => !storage.streamRecords.list(me.id.npub).length));
  },
  async removal(w) {
    if (!w.post.remove) return 'nothing removes one';
    await w.send();
    await on(FIVE, w.note.id);
    await w.post.remove(w);
    t.ok('it is gone from the page', !(await w.shows()));
    t.ok('...and this relay has the removal', await until(() => got(OWN, 5).length > 0 || wire.filter(([, ok]) => ok).length > 1));
    if (REAL) return;

    if (w.post.kept) {
      await w.fresh();
      await w.send();
      await on(FIVE, w.note.id);
      await network({ others: 'gone' });
      const threw = await w.post.remove(w).then((r) => `no error: ${JSON.stringify(r)}`, () => 'an error');
      t.equal('an outage: the person hears that it is not removed', threw, 'an error');
      t.ok('...and it is still here, as on the others', w.serves(OWN));
      await network({});
      await w.post.remove(w);
      t.ok('...and a press removes it from all when they are back', await until(() => FIVE.every((r) => !w.serves(r))));
    } else {
      await w.fresh();
      await w.send();
      await on(FIVE, w.note.id);
      await network({ others: 'gone' });
      const threw = await w.post.remove(w).then(() => null, (e) => e.message);
      t.equal('an outage: it is taken back with this relay alone', [threw, await w.shows()], [null, false]);
    }

    await w.fresh();
    await w.send();
    await on(FIVE, w.note.id);
    await network({ own: 'gone' });
    await w.post.remove(w);
    await network({});
    t.ok('this relay was gone at the removal: it still has it', w.serves(OWN));
    await sendRemovals(me.id.pubkey);
    t.ok('...and the next page load sends it the removal', await until(() => !w.serves(OWN)));
    t.equal('...once', storage.ownRemovals.get(me.id.pubkey), []);
  },
  /** Removed on the main site or in another app, which do not write here. No page may show it. A
   *  look brings the removal here for what it reads by its maker; the relay's own job, each hour,
   *  for all. `late`: one relay of the list says nothing at that look. */
  async elsewhere(w) {
    if (!w.shows) return 'no page shows one';
    for (const [how, late] of [['with the empty version of this app'], ['with a deletion only'], ['the same, and one relay is silent', true]]) {
      await w.fresh();
      await w.send();
      await on(FIVE, w.note.id);
      if (w.words) await on(FIVE, w.words.id);
      await quiet();
      const at = nowSec() + 1;
      const old = [w.note.id, ...(w.words ? [w.words.id] : [])];
      const d = w.d ?? w.clip;
      const gone = finalizeEvent({ kind: 5, created_at: at, content: '', tags: [...old.map((id) => ['e', id]), ...(w.post.kept ? [['a', `${w.post.kept}:${me.id.pubkey}:${d}`]] : []), ['k', String(w.post.kept ?? net.get(FOUR[0]).relay.events.get(w.note.id).kind)]] }, me.sk);
      const empty = finalizeEvent({ kind: w.post.kept ?? 1, created_at: at, content: '', tags: [['d', d ?? ''], ['deleted', '']] }, me.sk);
      for (const r of FOUR) {
        for (const id of old) net.get(r).relay.events.delete(id);
        hold(r, gone);
        if (w.post.kept && !how.includes('deletion') && !late) hold(r, empty);
      }
      device(me); // another device of theirs, or this one later
      if (late) net.get(FOUR[3]).mode = 'silent';
      t.ok(`${how}: no page shows it`, !(await w.shows()));
      if (w.post.kept) t.ok('...and that look removes it here too', REAL ? await realLost(old)
        : await until(() => !w.serves(OWN) && (!w.words || got(OWN, 5).some((e) => e.tags.some((x) => x[1] === w.words.id)))));
      if (late) { await quiet(); await network({}); }
    }
  },
  /** Saved in an outage, so on this relay alone. Then the maker hides their name on the site, or
   *  deletes the clip there, and the others come back: they never hear of it. */
  async hidden(w) {
    if (!w.words && w.post.kept !== 35333) return 'only a clip has a copy on the site';
    if (REAL) return;
    for (const [how, change] of [['hidden', (c) => clips.set(c.id, { ...c, ownerPubkey: null, ownerName: null })], ['deleted', (c) => clips.delete(c.id)], ['changed', (c) => clips.set(c.id, { ...c, title: 'Other words' })]]) {
      await w.fresh();
      await network({ others: 'gone' });
      await w.send();
      await on([OWN], w.words.id);
      change(clips.get(w.clip));
      await network({});
      const theirs = () => FOUR.flatMap((r) => net.get(r).got.filter((e) => e.pubkey === me.id.pubkey)).length;
      const before = theirs(); // a relay that is gone gets nothing, so this is 0
      await w.shows();
      await quiet();
      t.equal(`${how} on the site since: a look sends it to nobody`, [before, theirs()], [0, 0]);
      const r = await w.post.remove(w);
      await quiet();
      t.equal('...and its removal goes to this relay alone', [r.state, theirs(), w.serves(OWN)], ['removed', 0, false]);
      if (how === 'hidden') t.ok('...the note too', !(await w.shows()) && got(OWN, 5).some((e) => e.tags.some((x) => x[1] === w.words.id)));
      await quiet();
      t.equal('...and nothing follows it', theirs(), 0);
    }
  },
  /** Asked to go while every other relay was gone: "Still on Nostr". The app does not hand it on after that. */
  async asked(w) {
    if (![32333, 35333].includes(w.post.kept) || REAL) return 'only a playlist or a clip goes to the others later';
    const theirs = () => FOUR.flatMap((r) => net.get(r).got.filter((e) => e.pubkey === me.id.pubkey)).length;
    await network({ others: 'gone' });
    await w.send();
    await on([OWN], w.note.id);
    t.equal('an outage: the person hears that it is not removed', await w.post.remove(w).then(() => null, () => 'an error'), 'an error');
    await network({});
    await w.shows();
    await quiet();
    t.equal('the others are back: a look sends it to nobody', theirs(), 0);
    if (w.words) await cl.sendClip(w.clip, me.id, ['clip', 'note']);
    else {
      const { event } = await pl.fetchNostrPlaylist(w.naddr, { fresh: true });
      await pl.saveNostrPlaylist(w.naddr, draft('Kept after all'), { createdAt: event.created_at, id: event.id }, me.id);
    }
    t.ok('...until the person sends it again', await until(() => FOUR.every((r) => w.serves(r))));
  },
  /** Four things that a removal or a look must not get wrong about a clip. */
  async clipwise(w) {
    if (w.post.kept !== 35333 || REAL) return 'only a clip';
    const theirs = (kind) => FOUR.flatMap((r) => net.get(r).got.filter((e) => e.pubkey === me.id.pubkey && e.kind === kind)).length;
    await network({ others: 'gone' });
    await w.send();
    await on([OWN], w.words.id);
    await network({ own: 'silent' });
    t.equal('this relay does not answer: nobody says that the clip is not on Nostr', (await w.post.remove(w)).state, 'unknown');
    // The screen of a DELETE says nothing when an earlier read found none.
    t.ok('...also not by the read before the press', !cl.noneInRead(await cl.readClipEvents(me.id), w.clip));
    await network({});
    t.ok('...and it does answer: a clip that is nowhere is on no relay', cl.noneInRead(await cl.readClipEvents(me.id), crypto.randomUUID()));
    const never = crypto.randomUUID();
    t.equal('...and a removal of it is not remembered as one that failed', [(await cl.removeClipEvent(never, me.id)).state, storage.askedGone.has(clipAddress(me.id.pubkey, never))], ['absent', false]);

    await w.fresh();
    await network({ others: 'gone' });
    await w.send();
    await on([OWN], w.words.id);
    await network({ others: 'gone', but: FOUR[0] });
    await w.post.remove(w);
    await quiet();
    t.ok('one relay is back and has none, three are gone: the removal goes out to all that are there', net.get(FOUR[0]).got.some((e) => e.kind === 5));

    await w.fresh();
    await w.send();
    await on(FIVE, w.words.id);
    const v1 = net.get(OWN).relay.events.get(w.note.id);
    const v2 = finalizeEvent({ kind: v1.kind, created_at: v1.created_at + 60, content: v1.content, tags: v1.tags.map((x) => (x[0] === 'title' ? ['title', 'Second'] : x)) }, me.sk);
    for (const r of FOUR) hold(r, v2);
    const before = theirs(35333);
    await w.shows();
    t.equal('this relay has an older one: it gets the newest, and nobody else does', [await on([OWN], v2.id), theirs(35333) - before], [true, 0]);

    await w.fresh();
    await network({ others: 'gone' });
    await w.send();
    await on([OWN], w.words.id);
    const tomb = finalizeEvent(buildClipTombstone(w.clip, nowSec() + 1, clientTag()), me.sk);
    for (const r of FIVE) hold(r, tomb);
    net.get(OWN).relay.events.delete(w.note.id); // a real relay keeps the newest only
    await network({});
    t.equal('the clip is removed', (await cl.readClipEvents(me.id)).own.get(w.clip).event, null);
    await quiet();
    t.equal('...and its note stayed: it goes to nobody', theirs(1), 0);
  },
  /** Saved in an outage, so on this relay alone, and this one is silent at the removal. */
  async quietly(w) {
    if (w.post.kept !== 32333 || REAL) return 'only a playlist (`clipwise` has the clip)';
    const press = (unread) => pl.deleteNostrAddress(w.d, me.id, undefined, { onlyIfPresent: true, unread });
    await network({ others: 'gone' });
    await w.send();
    await on([OWN], w.note.id);
    await network({ own: 'silent' });
    t.equal('the edit form cannot say that it is not on Nostr', await pl.playlistOnNostr(me.id.pubkey, w.d), 'unknown');
    t.equal('...nor can its DELETE', await press('skip'), 'unknown');
    const opened = async () => (await pl.loadNostrPlaylistPage({ feedUrl: w.naddr })).error;
    const saved = () => pl.saveNostrPlaylist(w.naddr, draft('Edited'), { createdAt: w.note.created_at ?? nowSec(), id: w.note.id }, me.id).then(() => 'saved', (e) => e.name);
    t.equal('...nor the playlist when somebody opens it, and a SAVE does not say that it is gone', [await opened(), await saved()], ['The relays did not answer. Try again.', 'PlaylistUnreadableError']);
    t.equal('REMOVE IT FROM NOSTR: the others take the removal', [await press('delete'), FOUR.every((r) => got(r, 5).length > 0)], ['sent', true]);
    await network({});
    await sendRemovals(me.id.pubkey);
    t.ok('...and this relay gets it when it is back', await until(() => !w.serves(OWN)));
    await w.fresh();
    t.equal('all answer, and it is nowhere: both say so', [await opened(), await saved()], ['This playlist was not found on the relays', 'PlaylistGoneError']);
    t.equal('...and nothing is signed', [await press('delete'), FIVE.flatMap((r) => net.get(r).got).length], ['none', 0]);
    t.ok('...nor remembered as a removal that failed', !storage.askedGone.has(`32333:${me.id.pubkey}:${w.d}`));

    // Removed everywhere, then saved again in an outage: this relay alone has the new version, and is silent.
    await w.fresh();
    await w.send();
    await on(FIVE, w.note.id);
    const v1 = net.get(OWN).relay.events.get(w.note.id);
    await w.post.remove(w);
    await until(() => FOUR.every((r) => !w.serves(r)));
    const v2 = finalizeEvent({ kind: v1.kind, created_at: v1.created_at + 600, content: v1.content, tags: v1.tags }, me.sk);
    hold(OWN, v2);
    await network({ own: 'silent' });
    await press('skip');
    await network({});
    await w.shows();
    await quiet();
    t.equal('asked to go while this relay is silent: a look does not send its version to the others', FOUR.filter((r) => net.get(r).got.some((e) => e.id === v2.id)), []);
  },
  /** Two outages in one tab: what was saved in the second one goes to the others too. */
  async twice(w) {
    if (w.post.kept !== 32333 || REAL) return 'only a playlist';
    for (const title of ['One', 'Two']) {
      await network({ others: 'gone' });
      if (title === 'One') await w.send();
      else {
        const { event } = await pl.fetchNostrPlaylist(w.naddr, { fresh: true });
        w.note = { id: (await pl.saveNostrPlaylist(w.naddr, draft(title), { createdAt: event.created_at, id: event.id }, me.id)).base.id };
      }
      await network({});
      await w.shows();
      t.ok(`outage ${title}: a look sends it to the others`, await on(FOUR, w.note.id));
    }
  },
  /** A link can name this relay as a source. Its "none" is still no answer. */
  async named(w) {
    if (w.post.kept !== 32333 || REAL) return 'only a playlist has a link with relays in it';
    const link = pl.encodePlaylistNaddr(me.id.pubkey, uuid(), [`${OWN}/`]);
    t.equal('a link that names this relay: there is none', (await pl.fetchNostrPlaylist(link, { fresh: true })).state, 'missing');
    for (const u of [`${OWN}/?x=1`, OWN]) t.equal(`...${u} is no relay of the list`, besideOwn([u, FOUR[0]]), [FOUR[0]]);
    await network({ others: 'gone' });
    t.equal('...and in an outage nobody knows', (await pl.fetchNostrPlaylist(link, { fresh: true })).state, 'unreadable');
  },
  /** On this relay alone, and the first thing after the outage is DELETE. */
  async unseen(w) {
    if (![32333, 35333].includes(w.post.kept) || REAL) return 'only a playlist or a clip goes to the others later';
    await network({ others: 'gone' });
    await w.send();
    await on([OWN], w.note.id);
    await network({});
    await w.post.remove(w);
    await quiet();
    t.equal('a press of DELETE does not send it to the others first', FOUR.filter((r) => net.get(r).got.some((e) => e.id === w.note.id)), []);
    t.ok('...and it is gone from here', !w.serves(OWN));
  },
  /** An outage, and this relay holds an old version: the newer one, from a site that does not write
   *  here, wins over a save that a new device made from the old one. */
  async fork(w) {
    if (w.post.kept !== 32333 || REAL) return 'only a playlist is edited over what a relay holds';
    await w.send();
    await on(FIVE, w.note.id);
    const old = net.get(OWN).relay.events.get(w.note.id);
    const newer = finalizeEvent({ kind: old.kind, created_at: old.created_at + 60, content: old.content, tags: old.tags.map((x) => (x[0] === 'title' ? ['title', 'Newer'] : x)) }, me.sk);
    for (const r of FOUR) hold(r, newer);
    await network({ others: 'gone' });
    device(me);
    later(120_000);
    const { event } = await pl.fetchNostrPlaylist(w.naddr, { fresh: true });
    await pl.saveNostrPlaylist(w.naddr, draft('Edited'), { createdAt: event.created_at, id: event.id }, me.id);
    t.ok('an outage: the save is on this relay', await until(() => inSlot(OWN, old)?.tags.some((x) => x[1] === 'Edited')));
    await network({});
    await w.shows();
    t.ok('the others are back: the newer version is on all', await on(FIVE, newer.id));
  },
};
if (REAL) for (const name of ['bad', 'waits']) delete CASES[name];

/** One case of one post: people, relays and a device of their own. */
async function world(name) {
  const p = POSTS[name];
  const w = {
    post: p,
    fresh: async () => {
      await quiet();
      await network({});
      emptyRelays();
      refusals.push(...refusedNow());
      wire.length = 0;
      device(person());
      await p.before?.(w);
    },
    send: async () => { const from = performance.now(); w.note = await p.send(w); countFor({ kind: p.kept ?? 1, pubkey: me.id.pubkey, tags: p.kept === 3369 ? [] : [['d', w.d ?? w.clip ?? '']] }); return [Math.round(performance.now() - from)]; },
    shows: p.shows && (() => p.shows(w)),
    /** Does a reader that knows no removal by kind 5 find it on this relay? */
    serves: (at) => {
      const { events } = net.get(at).relay;
      if (!p.kept) return events.has(w.note.id) && ![...events.values()].some((e) => e.kind === 5 && e.tags.some((x) => x[1] === w.note.id));
      const all = [...events.values()].filter((e) => e.pubkey === me.id.pubkey);
      return all.some((e) => e.kind === p.kept && !e.tags.some((x) => x[0] === 'deleted'))
        && !all.some((e) => e.kind === 5 && e.tags.some((x) => x[0] === 'a'));
    },
  };
  await w.fresh();
  return w;
}

if (SITE !== 'alpha') {
  for (const name of Object.keys(POSTS)) {
    const w = await world(name);
    if (name === 'record') continue; // alpha only
    await w.send();
    t.ok(`${name}: on the four`, await on(FOUR, w.note.id) && (!w.shows || await w.shows()));
  }
  await network({ others: 'gone' });
  await fetchProfile(getPublicKey(generateSecretKey()));
  t.equal('the read index is asked for no name', indexAsked, []);
  t.equal('no socket to the own relay', net.get(OWN).opened ?? 0, 0);
  await exit(t.fails ? 1 : 0);
}

const stop = records.startQuietRecords(() => true);
const some = (all) => all.filter((n) => !ONLY.some((o) => all.includes(o)) || ONLY.includes(n));
for (const name of ONLY.join() === 'rest' ? [] : some(Object.keys(POSTS))) {
  for (const kase of some(Object.keys(CASES))) {
    const w = await world(name);
    console.log(`\n--- ${name}: ${kase} ---`);
    try {
      const skip = await CASES[kase](w);
      if (skip) console.log(`  (${skip})`);
    } catch (e) { t.ok(`it runs to its end: ${e?.stack ?? e}`, false); }
    if (process.env.VERBOSE) for (const line of said) console.log(`      | ${line}`);
    said.length = 0;
  }
}
stop();

if (!ONLY.length || ONLY.includes('rest')) {
  // Chrome holds each new socket of a tab back by up to 5 s when 16 of its sockets failed.
  console.log('\n--- Its socket, in an outage of the others ---');
  {
    await network({});
    const page = async (list) => { // a page load has a pool of its own
      storage.relays.set(list);
      opened.length = 0;
      const { withPool } = await import(`../lib/nostr/pool.ts?${uuid()}`);
      return withPool([], async (pool) => {
        await pool.querySync([FOUR[0]], { kinds: [1], limit: 1 });
        const first = [...opened];
        pool.close([OWN]);
        const wait = (await pool.ensureRelay(OWN, { connectionTimeout: 3_000 })).connectionTimeout;
        pool.close([OWN, FOUR[0]]);
        return { first, wait };
      });
    };
    const { first, wait } = await page(null);
    t.equal('it is the first one that a page opens, before any can fail', first, [OWN, FOUR[0]]);
    t.ok('...and one that opens after 5 s is not given up', wait > 5_500, `${wait} ms`);
    t.equal('a person with a list of relays of their own opens none', (await page([FOUR[0]])).first, [FOUR[0]]);
    storage.relays.set(null);
  }

  console.log('\n--- What never goes there ---');
  {
    await network({});
    emptyRelays();
    device(person());
    const about = parent();
    const other = finalizeEvent({ kind: 1, created_at: nowSec() - 60, content: 'No podcast', tags: [] }, generateSecretKey());
    for (const [what, note] of [
      ['a repost', await post.publishRepost({ parent: about, relays: FOUR })],
      ['a reply to a note that is not about a podcast', await post.publishReply({ parent: other, content: 'Yes', relays: FOUR })],
      ['a quote of one', await post.publishQuoteRepost({ parent: other, comment: 'Yes', relays: FOUR })],
    ]) t.ok(`${what}: on the four, and not there`, await on(FOUR, note.id) && await nowhere(note.id));
    storage.relays.set([FOUR[0]]);
    const r = await post.publishEpisodeComment({ feedGuid: guid(1), itemGuid: ITEM, content: 'Mine', relays: [FOUR[0]] });
    t.ok("a comment of a person with a list of relays of their own: not there", await nowhere(r.id));
    storage.relays.set(null);
  }

  console.log("\n--- A stranger's playlist, and an old version of one that it has ---");
  {
    emptyRelays();
    const stranger = person();
    device(stranger);
    await network({ own: 'gone' });
    const { naddr, d, base } = await pl.publishNostrPlaylist(draft('Of a stranger'), stranger.id);
    const v1 = net.get(FOUR[0]).relay.events.get(base.id);
    await network({});
    device(person());
    later(120_000);
    t.equal('a visitor sees it', (await pl.fetchNostrPlaylist(naddr, { fresh: true })).state, 'found');
    t.ok('...and does not send it to this relay', await nowhere(base.id));
    device(stranger);
    await network({ own: 'gone' });
    const two = await pl.saveNostrPlaylist(naddr, draft('A new name'), base, stranger.id);
    hold(OWN, v1);
    await network({});
    device(person());
    const read = await pl.fetchNostrPlaylist(naddr, { fresh: true });
    t.equal('it holds an older version: a visitor sees the newest one', read.state === 'found' && read.playlist.title, 'A new name');
    t.ok('...and it gets that one', await on([OWN], two.base.id));
    await network({ own: 'gone' });
    device(stranger);
    const other = await pl.publishNostrPlaylist(draft('Another one'), stranger.id);
    const late = net.get(FOUR[0]).relay.events.get(other.base.id);
    hold(FOUR[0], finalizeEvent({ kind: late.kind, created_at: late.created_at - 60, content: '', tags: late.tags }, stranger.sk));
    await network({});
    device(person());
    later(120_000);
    await pl.fetchNostrPlaylist(other.naddr, { fresh: true });
    t.ok('one of the others is behind: a visitor sends it the newest', await until(() => inSlot(FOUR[0], late)?.id === late.id));
    t.ok('...and still nothing to this relay', await nowhere(late.id));
    await network({ own: 'gone' });
    t.equal('it is gone, and nothing is missing', (await pl.fetchNostrPlaylist(naddr, { fresh: true })).state, 'found');
    await network({ others: 'gone' });
    device(stranger);
    const three = await pl.saveNostrPlaylist(naddr, draft('Saved in an outage'), two.base, stranger.id);
    t.ok('an outage: the maker can still save', await on([OWN], three.base.id));
    const none = pl.encodePlaylistNaddr(getPublicKey(generateSecretKey()), d);
    t.equal('...and one that it does not have is "could not ask", never "there is none"', (await pl.fetchNostrPlaylist(none, { fresh: true })).state, 'unreadable');
  }

  console.log("\n--- The list of the moderator ---");
  {
    await network({});
    emptyRelays();
    const maker = getPublicKey(generateSecretKey());
    const list = finalizeEvent({ kind: 30078, created_at: nowSec() - 100, content: '', tags: [['d', 'boostmebitch:playlist-moderation'], ['p', maker]] }, modSk);
    await network({ others: 'gone' });
    t.equal('an outage and no list here: not known, so nothing that needs it shows', (await pl.readModeration({ fresh: true })).state, 'degraded');
    hold(OWN, list);
    await network({ others: 'gone' });
    const read = await pl.readModeration({ fresh: true });
    t.equal('an outage and the list is here: it counts', [read.state, read.mod?.banned.has(maker)], ['ok', true]);
  }

  console.log('\n--- The removals that wait ---');
  {
    const p = person();
    const sign = (kind, tags, at) => finalizeEvent({ kind, created_at: nowSec() + at, content: '', tags }, p.sk);
    const all = [sign(5, [['e', 'a'.repeat(64)]], 0), sign(5, [['e', 'b'.repeat(64)]], 1), sign(32333, [['d', 'x']], 2), sign(32333, [['d', 'x']], 3)];
    for (const e of all) storage.ownRemovals.put(e);
    t.equal('each kind 5, and the last one of a list', storage.ownRemovals.get(p.id.pubkey).map((e) => all.findIndex((x) => x.id === e.id)).sort(), [0, 1, 3]);
    for (const e of all) storage.ownRemovals.drop(e);
    t.equal('...each goes when it is there', storage.ownRemovals.get(p.id.pubkey), []);
    storage.ownRemovals.put(all.find((e) => e.kind !== 5));
    for (let i = 0; i < 60; i++) storage.ownRemovals.put({ ...all.find((e) => e.kind === 5), id: `like-${i}` });
    t.ok('60 likes that were taken back do not push out the removal of a list', storage.ownRemovals.get(p.id.pubkey).some((e) => e.kind !== 5));
  }

  console.log('\n--- Names ---');
  {
    await network({});
    emptyRelays();
    device(person());
    const [a, b, c] = [person(), person(), person()];
    const named = (p, name) => finalizeEvent({ kind: 0, created_at: nowSec() - 100, tags: [], content: JSON.stringify({ name, lud16: `${name}@example.com` }) }, p.sk);
    for (const [p, name] of [[a, 'ann'], [b, 'bob']]) kind0.set(p.id.pubkey, named(p, name));
    // The index is not believed about a key: an event of somebody else, and one that nobody signed.
    kind0.set(c.id.pubkey, { ...named(c, 'eve'), content: '{"name":"not eve"}' });
    indexAsked.length = 0;
    await fetchProfile(a.id.pubkey);
    await fetchProfilesFor([person().id.pubkey]);
    t.equal('the relays are there: the index is asked for no name', indexAsked, []);
    const moved = person(); // a new Lightning address, and the index has the old one
    kind0.set(moved.id.pubkey, named(moved, 'old'));
    for (const r of FOUR) hold(r, finalizeEvent({ kind: 0, created_at: nowSec(), tags: [], content: '{"name":"new","lud16":"new@example.com"}' }, moved.sk));
    await fetchProfile(moved.id.pubkey);
    await network({ others: 'gone' });
    t.equal('an outage: the name comes from the index', (await fetchProfile(a.id.pubkey))?.name, 'ann');
    t.equal('...and never over a newer one that this device knows: it is the reply address of a boost', (await fetchProfile(moved.id.pubkey))?.lud16, 'new@example.com');
    t.equal('...but the read that a payment is made on does not take it', (await fetchProfileDetailed(b.id.pubkey)).profile, null);
    const all = await fetchProfilesFor([b.id.pubkey, c.id.pubkey]);
    t.equal('...also those of a feed, and never one that its key did not sign', [all.get(b.id.pubkey)?.name, all.has(c.id.pubkey)], ['bob', false]);
    indexAsked.length = 0;
    t.equal('...but for a muted person the index is not asked, because it is our server', [(await fetchProfilesFor([b.id.pubkey], undefined, { index: false })).size, indexAsked], [0, []]);
    // `resolveStreamV4V` takes a cached profile with no read, so the cache must not have the index's.
    t.equal('...and a boost of their live stream does not take the address of the index', await resolveStreamV4V({ payees: [a, b].map((p) => ({ pubkey: p.id.pubkey, weight: 50 })) }), { value: null, trustworthy: false });
    const quietOne = person();
    kind0.set(quietOne.id.pubkey, named(quietOne, 'dan'));
    const note = finalizeEvent({ kind: 1, created_at: nowSec() - 60, content: 'Great', tags: [['i', `podcast:item:guid:${ITEM}-names`], ['k', 'podcast:item:guid'], ['t', 'boostagram'], clientTag()] }, quietOne.sk);
    if (!REAL) {
      hold(OWN, note);
      await network({ others: 'silent' });
      const seen = (await fetchEpisodeNotes(`${ITEM}-names`)).find((n) => n.id === note.id);
      t.equal('relays that connect and say nothing: the note of this relay has its name too', seen?.author?.name ?? seen?.author?.display_name ?? null, 'dan');
    }
  }

  console.log('\n--- The main site and beta ---');
  if (!REAL) for (const site of ['www', 'beta']) {
    const run = spawnSync(process.execPath, [...process.execArgv, fileURLToPath(import.meta.url), `--site=${site}`], { encoding: 'utf8', env: { ...process.env, ONLY: '' } });
    t.ok(`${site}: nothing goes there and nothing is read there${run.status ? `\n${run.stdout}${run.stderr}` : ''}`, run.status === 0 && /no socket to the own relay/.test(run.stdout));
  }
}

console.log('\n--- The run itself ---');
await quiet();
t.equal('no unhandled rejection', unhandled, []);
t.equal('the fence refused nothing, so every address had a map entry', relayGuard.refused, []);
if (REAL) t.equal('the real relay refused nothing', [...refusals, ...refusedNow()], []);
console.log(`\n${t.count - t.fails}/${t.count} passed`);
await exit(t.fails ? 1 : 0);
