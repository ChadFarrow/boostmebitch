// Publish kind:10333 favorites lists in each item-tag layout to a TEST relay,
// ask that relay the questions a Nostr client asks, and print what came back.
//
// Usage:
//   npm run test:favrelay                                   # ws://192.168.0.243:4033
//   npm run test:favrelay -- --relay ws://127.0.0.1:7777    # or FAV_TEST_RELAY=…
//
// WHY. The 2026-11-29 review of the PC 2.0 favorites spec (PC20-Nostr
// notes/pc20-favorites-review-2026-11-29.md) found that today's item tag,
// ['i','podcast:guid:F','podcast:item:guid:X'], puts the FEED where relays
// index (NIP-01 indexes the first value of a tag only) and the episode where
// NIP-73 keeps a URL hint. It proposed ['i','podcast:item:guid:X','','podcast:guid:F'].
// The apps read each other either way. Whether a plain Nostr client can FIND
// these favorites is a relay question, and this script asks a real relay.
//
// It also answers the two relay questions the review could not test without a
// write (finding 1): what a relay answers to an OLDER replaceable event, and
// which of two events with an EQUAL created_at it keeps.
//
// WRITES GO TO THE TEST RELAY ONLY. `no-public-relays.mjs` is the FIRST import
// and replaces the global WebSocket before nostr-tools loads: anything but this
// machine or a sandbox test port (ws://192.168.0.243:4000-4099) ends the run
// before a byte is sent, and the run proves the guard is in the path first. On
// 2026-11-17 test runs put 117 notes on public relays under keys nobody holds.
//
// KEYS: one throwaway key per list (kind 10333 is replaceable, so two lists
// under one key replace each other), made in memory, never saved, never
// printed. GUIDS: new random ones each run, so the lists of an earlier run on
// the same relay never answer this run's `#i` queries. `#k` and by-author
// queries are limited to this run's keys for the same reason.
//
// THE WRITER IS THIS APP'S OWN: `groupLocalFavorites` → `mergeFavoritesList` →
// `tagsFromList` from lib/nostr/favorites-list.ts, the code every ♡ goes
// through, with `itemForm: 'item-first'` for the review's layout. The app
// itself never passes that option. The LEGACY list is built by hand: no writer
// emits that layout any more. Signing is nostr-tools' `finalizeEvent`, not the
// app's signer, which needs a browser.

import { relayGuard, expectRefusal, relayAllowed } from './no-public-relays.mjs';
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools/pure';
import { Relay } from 'nostr-tools/relay';
import { npubEncode } from 'nostr-tools/nip19';
import {
  EMPTY_BASELINE,
  EMPTY_PARSED,
  FAVORITES_KIND,
  LIST_ALT,
  groupLocalFavorites,
  itemId,
  mergeFavoritesList,
  nextCreatedAt,
  parseFavoritesList,
  partitionList,
  showId,
  tagsFromList,
} from '../lib/nostr/favorites-list.ts';
import { BRAND } from '../lib/brand.ts';

const DEFAULT_RELAY = 'ws://192.168.0.243:4033';
const argRelay = process.argv.indexOf('--relay');
const RELAY = (argRelay > 0 ? process.argv[argRelay + 1] : process.env.FAV_TEST_RELAY) || DEFAULT_RELAY;

if (!relayAllowed(RELAY)) {
  console.error(`REFUSED: ${RELAY} is not a test relay. Use this machine or ws://192.168.0.243:4000-4099.`);
  process.exit(2);
}

const now = () => Math.floor(Date.now() / 1000);
const short = (s, n = 8) => (s.length > n ? `${s.slice(0, n)}…` : s);
const show = (tag) => JSON.stringify(tag);
const out = (line = '') => console.log(line);

// ---------------------------------------------------------------------------
// Prove the guard is in front of nostr-tools before anything is published.
// ---------------------------------------------------------------------------
const guardWorks = await expectRefusal('wss://guard-selftest.invalid', async () => {
  const r = await Relay.connect('wss://guard-selftest.invalid');
  r.close();
});
if (!guardWorks) {
  console.error('The relay guard did not see a nostr-tools socket. Nothing was published; the run stops.');
  process.exit(1);
}

// ---------------------------------------------------------------------------
// The relay
// ---------------------------------------------------------------------------
async function relayInfo(url) {
  const http = url.replace(/^ws/, 'http');
  try {
    const res = await fetch(http, {
      headers: { Accept: 'application/nostr+json', 'User-Agent': BRAND.userAgent },
      signal: AbortSignal.timeout(5_000),
    });
    return await res.json();
  } catch {
    return null;
  }
}

const info = await relayInfo(RELAY);
const relay = await Relay.connect(RELAY);
relay.publishTimeout = 8_000;

/** Publish and return the relay's answer, never throw: the answer IS the data. */
async function publish(event) {
  try {
    const reason = await relay.publish(event);
    return { ok: true, reason: reason || '' };
  } catch (e) {
    return { ok: false, reason: e?.message ?? String(e) };
  }
}

/** Every event the relay returns for one filter, until its EOSE. */
function query(filter) {
  return new Promise((resolve) => {
    const events = [];
    const timer = setTimeout(() => { sub.close(); resolve(events); }, 8_000);
    const sub = relay.subscribe([filter], {
      onevent: (e) => events.push(e),
      oneose: () => { clearTimeout(timer); sub.close(); resolve(events); },
    });
  });
}

// ---------------------------------------------------------------------------
// This run's identifiers
// ---------------------------------------------------------------------------
const run = crypto.randomUUID().slice(0, 8);
const S = crypto.randomUUID(); // a show the user favorites
const F = crypto.randomUUID(); // the feed of the saved episode, NOT favorited
const X = crypto.randomUUID(); // the saved episode

/** The app's writer: local favorites in, the tags every ♡ would publish out. */
function appWriter(entries, itemForm) {
  const local = groupLocalFavorites(entries);
  const merged = mergeFavoritesList({ read: EMPTY_PARSED, local, baseline: EMPTY_BASELINE, itemForm });
  return tagsFromList(merged, { itemForm });
}

const SHOW_S = { id: showId(S), medium: 'podcast' };
const EP_X = { id: itemId(X), feedRef: F, medium: 'podcast' };

const LISTS = [
  {
    key: 'A', name: 'legacy', how: 'built by hand; no app writes this now',
    tags: [
      ['alt', LIST_ALT], ['medium', 'podcast'],
      ['i', showId(S)], ['i', showId(F)], ['i', itemId(X)],
      ['k', 'podcast:guid'], ['k', 'podcast:item:guid'],
    ],
  },
  { key: 'B', name: 'feed-first', how: 'BMB writer, the spec today', tags: appWriter([SHOW_S, EP_X]) },
  { key: 'C', name: 'item-first', how: "BMB writer with itemForm 'item-first': the review's form", tags: appWriter([SHOW_S, EP_X], 'item-first') },
  { key: 'D', name: 'feed-first, episode only', how: 'BMB writer', tags: appWriter([EP_X]) },
  { key: 'E', name: 'item-first, episode only', how: "BMB writer with itemForm 'item-first'", tags: appWriter([EP_X], 'item-first') },
];

/** What THIS APP'S READER finds on a list: favorited shows, saved episodes. */
function readsAs(tags) {
  const part = partitionList(parseFavoritesList(tags));
  return {
    shows: part.feeds.filter((f) => f.itemless).map((f) => f.feedGuid),
    episodes: part.items.map((i) => ({ item: i.itemGuid, feed: i.feedGuid })),
  };
}

const kindOf = (id) => ['podcast:publisher:guid', 'podcast:item:guid', 'podcast:guid'].find((k) => id.startsWith(`${k}:`)) ?? '?';
const label = (guid) => (guid === S ? 'S' : guid === F ? 'F' : guid === X ? 'X' : short(guid));
const describe = (tags) => {
  const r = readsAs(tags);
  const shows = r.shows.map((g) => `show ${label(g)}`);
  const eps = r.episodes.map((e) => `episode ${label(e.item)} of ${e.feed ? label(e.feed) : '(no feed)'}`);
  return [...shows, ...eps].join(', ') || '(nothing)';
};

// ---------------------------------------------------------------------------
// Report header
// ---------------------------------------------------------------------------
out('PC 2.0 favorites (kind 10333): item-tag layouts on a test relay');
out('='.repeat(64));
out(`Relay:   ${RELAY}`);
if (info) {
  out(`         ${info.name ?? '(no name)'} — software ${info.software ?? '?'}, version ${info.version ?? '?'}`);
} else {
  out('         (no NIP-11 answer)');
}
out(`Run:     ${run}, ${new Date().toISOString()}`);
out('Keys:    one throwaway key per list, made in memory; never saved or printed.');
out('');
out('Identifiers of this run (new each run):');
out(`  S  ${showId(S)}   a show that the user favorited`);
out(`  F  ${showId(F)}   the feed of the saved episode (not favorited)`);
out(`  X  ${itemId(X)}   the saved episode`);
out('');

// ---------------------------------------------------------------------------
// Publish one list per layout
// ---------------------------------------------------------------------------
out('1. Lists published');
out('-'.repeat(64));
const authors = [];
let publishFailed = false;
for (const list of LISTS) {
  const sk = generateSecretKey();
  list.pubkey = getPublicKey(sk);
  authors.push(list.pubkey);
  list.event = finalizeEvent({ kind: FAVORITES_KIND, created_at: now(), tags: list.tags, content: '' }, sk);
  const answer = await publish(list.event);
  if (!answer.ok) publishFailed = true;
  out(`${list.key}  ${list.name} (${list.how})`);
  out(`   author ${short(npubEncode(list.pubkey), 16)}, relay: ${answer.ok ? 'OK' : 'REJECTED'}${answer.reason ? ` "${answer.reason}"` : ''}`);
  for (const tag of list.tags) if (tag[0] === 'i' || tag[0] === 'k') out(`   ${show(tag).replaceAll(S, 'S').replaceAll(F, 'F').replaceAll(X, 'X')}`);
  out(`   BMB reads it as: ${describe(list.tags)}`);
  // NIP-73's `k` names the kind of the identifier in an `i` tag. A relay can
  // only match the FIRST value, so that is the identifier a `#i` filter sees.
  const indexed = [...new Set(list.tags.filter((t) => t[0] === 'i').map((t) => kindOf(t[1])))].sort();
  const ks = list.tags.filter((t) => t[0] === 'k').map((t) => t[1]).sort();
  const same = JSON.stringify(indexed) === JSON.stringify(ks);
  out(`   kinds of the indexed values: ${indexed.join(', ')}; k tags: ${ks.join(', ')}${same ? ' (match)' : ' (DO NOT MATCH)'}`);
  out('');
}

// ---------------------------------------------------------------------------
// The questions a client asks
// ---------------------------------------------------------------------------
const byKey = (pubkey) => LISTS.find((l) => l.pubkey === pubkey)?.key ?? '?';
/** NIP-01: a tag filter matches an event with a tag of that NAME whose FIRST value is in the set. */
const nip01Match = (tags, name, values) => tags.some((t) => t[0] === name && values.includes(t[1]));

const QUERIES = [
  {
    title: '#i = episode X', filter: { '#i': [itemId(X)] },
    holds: (l) => readsAs(l.tags).episodes.some((e) => e.item === X),
    holdsText: 'holds episode X',
  },
  {
    title: '#i = show F (the episode\'s feed)', filter: { '#i': [showId(F)] },
    holds: (l) => readsAs(l.tags).shows.includes(F),
    holdsText: 'favorited show F',
  },
  {
    title: '#i = show S', filter: { '#i': [showId(S)] },
    holds: (l) => readsAs(l.tags).shows.includes(S),
    holdsText: 'favorited show S',
  },
  {
    title: '#k = podcast:item:guid (this run\'s keys)', filter: { '#k': ['podcast:item:guid'], authors },
    holds: (l) => readsAs(l.tags).episodes.length > 0,
    holdsText: 'holds an episode',
  },
  {
    title: '#k = podcast:guid (this run\'s keys)', filter: { '#k': ['podcast:guid'], authors },
    holds: (l) => readsAs(l.tags).shows.length > 0,
    holdsText: 'favorited a show',
  },
];

out('2. Relay queries (all kind 10333)');
out('-'.repeat(64));
out('Relays index the FIRST value of a tag only (NIP-01). "Expected" applies');
out('that rule to the tags; "returned" is what the relay sent back.');
out('');
const summary = [];
for (const q of QUERIES) {
  const filter = { kinds: [FAVORITES_KIND], ...q.filter };
  const events = (await query(filter)).filter((e) => authors.includes(e.pubkey));
  const returned = [...new Set(events.map((e) => byKey(e.pubkey)))].sort();
  const [name] = Object.keys(q.filter).filter((k) => k.startsWith('#'));
  const expected = LISTS.filter((l) => nip01Match(l.tags, name.slice(1), q.filter[name])).map((l) => l.key).sort();
  const holds = LISTS.filter(q.holds).map((l) => l.key).sort();
  const missed = holds.filter((k) => !returned.includes(k));
  const extra = returned.filter((k) => !holds.includes(k));
  out(`${q.title}`);
  out(`   returned:  ${returned.join(' ') || '(none)'}`);
  out(`   expected:  ${expected.join(' ') || '(none)'}${JSON.stringify(expected) === JSON.stringify(returned) ? '  (same)' : '  (DIFFERENT: the relay does not follow NIP-01 here)'}`);
  out(`   ${q.holdsText}: ${holds.join(' ') || '(none)'}`);
  if (missed.length) out(`   MISSED:    ${missed.join(' ')} — the list holds it, the query does not find it`);
  if (extra.length) out(`   WRONG HIT: ${extra.join(' ')} — found, but the list does not hold it`);
  out('');
  summary.push({ q: q.title, returned, missed, extra });
}

out('By author (the way each app reads its own list):');
for (const list of LISTS) {
  const events = await query({ kinds: [FAVORITES_KIND], authors: [list.pubkey] });
  const got = events[0];
  const same = got && got.id === list.event.id;
  out(`   ${list.key}  ${same ? 'returned' : got ? 'returned a DIFFERENT event' : 'NOT returned'}; BMB reads: ${got ? describe(got.tags) : '-'}`);
}
out('');

// ---------------------------------------------------------------------------
// The default app writer, republishing list C
// ---------------------------------------------------------------------------
{
  const C = LISTS.find((l) => l.key === 'C');
  const addOne = groupLocalFavorites([SHOW_S, EP_X, { id: showId(F), medium: 'podcast' }]);
  const again = tagsFromList(mergeFavoritesList({
    read: parseFavoritesList(C.tags), local: addOne, baseline: EMPTY_BASELINE,
  }));
  const kept = C.tags.filter((t) => t[0] === 'i' && t[1].startsWith('podcast:item:guid:'))
    .every((t) => again.some((u) => JSON.stringify(u) === JSON.stringify(t)));
  out('3. This app, as it ships (writes feed-first), favorites show F on list C');
  out('-'.repeat(64));
  out(`   item-first tag of list C kept byte for byte: ${kept ? 'yes' : 'NO'}`);
  out(`   result reads as: ${describe(again)}`);
  out('   (No publish: a pure run of the merge. Other apps: see the PR, not run here.)');
  out('');
}

// ---------------------------------------------------------------------------
// Replaceable events: an older write, and an equal created_at (review finding 1)
// ---------------------------------------------------------------------------
out('4. Replaceable-event rules on this relay');
out('-'.repeat(64));
{
  const sk = generateSecretKey();
  const pk = getPublicKey(sk);
  const t = now();
  const ev = (createdAt, extra) => finalizeEvent({
    kind: FAVORITES_KIND,
    created_at: createdAt,
    tags: [['alt', LIST_ALT], ['i', showId(S)], ...(extra ? [['i', showId(extra)]] : [])],
    content: '',
  }, sk);
  const latest = async () => (await query({ kinds: [FAVORITES_KIND], authors: [pk] }))[0];

  out('A device with a FAST clock (60 s ahead) writes the list; then a device');
  out('with a correct clock adds show F:');
  const v1 = ev(t + 60);
  const a1 = await publish(v1);
  out(`   v1, created_at now+60:                      ${a1.ok ? 'OK' : 'REJECTED'} "${a1.reason}"`);
  const naive = ev(t, F);
  const a2 = await publish(naive);
  const after2 = await latest();
  out(`   v2, created_at now (the app before this fix): ${a2.ok ? 'OK' : 'REJECTED'} "${a2.reason}"`);
  out(`      relay now holds: ${after2?.id === naive.id ? 'v2' : after2?.id === v1.id ? 'v1 — show F is LOST' : 'other'}`);
  out('      (This relay says no. A second relay that holds an OLDER copy says OK to the');
  out('      same v2, so the app records a baseline, and the next read takes v1 from this');
  out('      relay: the loss is silent. Only the rule below prevents it.)');
  const ruled = ev(nextCreatedAt(t, v1.created_at), F);
  const a3 = await publish(ruled);
  const after3 = await latest();
  out(`   v3, created_at max(now, v1+1) = now+${ruled.created_at - t}:    ${a3.ok ? 'OK' : 'REJECTED'} "${a3.reason}"`);
  out(`      relay now holds: ${after3?.id === ruled.id ? 'v3 — show F is kept' : 'NOT v3'}`);
  out('');

  out('Two events with the SAME created_at (NIP-01: keep the lowest id):');
  const sk2 = generateSecretKey();
  const pk2 = getPublicKey(sk2);
  const tie = t + 5;
  const p = finalizeEvent({ kind: FAVORITES_KIND, created_at: tie, tags: [['alt', LIST_ALT], ['i', showId(S)]], content: '' }, sk2);
  const q = finalizeEvent({ kind: FAVORITES_KIND, created_at: tie, tags: [['alt', LIST_ALT], ['i', showId(F)]], content: '' }, sk2);
  const [hi, lo] = p.id > q.id ? [p, q] : [q, p];
  const b1 = await publish(hi);
  const b2 = await publish(lo);
  const kept = (await query({ kinds: [FAVORITES_KIND], authors: [pk2] }))[0];
  out(`   higher id first: ${b1.ok ? 'OK' : 'REJECTED'} "${b1.reason}"`);
  out(`   lower id second: ${b2.ok ? 'OK' : 'REJECTED'} "${b2.reason}"`);
  out(`   relay holds: ${kept?.id === lo.id ? 'the lower id (follows NIP-01)' : kept?.id === hi.id ? 'the HIGHER id (does not follow NIP-01)' : 'neither'}`);
  // The other order: the relay already holds the lower id, and a writer sends a
  // HIGHER id at the same second. If the answer is OK while the relay keeps the
  // old event, a writer that trusts OK records a baseline for a list that never
  // took effect — the failure finding 1 warns about.
  let later;
  for (let n = 0; n < 64; n += 1) {
    later = finalizeEvent({ kind: FAVORITES_KIND, created_at: tie, tags: [['alt', LIST_ALT], ['i', showId(X)], ['n', String(n)]], content: '' }, sk2);
    if (later.id > lo.id) break;
  }
  const b3 = await publish(later);
  const kept2 = (await query({ kinds: [FAVORITES_KIND], authors: [pk2] }))[0];
  out(`   then a HIGHER id at the same second: ${b3.ok ? 'OK' : 'REJECTED'} "${b3.reason}"`);
  out(`   relay holds: ${kept2?.id === lo.id ? 'still the lower id' : kept2?.id === later.id ? 'the higher id (does not follow NIP-01)' : 'neither'}`
    + `${b3.ok && kept2?.id === lo.id ? ' — OK WITHOUT EFFECT: an app that trusts OK is wrong here' : ''}`);
  out('');

  out('A list dated one hour AHEAD (a clock far off, or a bad writer):');
  const sk3 = generateSecretKey();
  const far = finalizeEvent({ kind: FAVORITES_KIND, created_at: t + 3600, tags: [['alt', LIST_ALT]], content: '' }, sk3);
  const c1 = await publish(far);
  out(`   now+3600: ${c1.ok ? 'OK' : 'REJECTED'} "${c1.reason}"`);
  out('');
}

// ---------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------
out('5. Summary');
out('-'.repeat(64));
for (const s of summary) {
  const notes = [
    s.missed.length ? `misses ${s.missed.join(' ')}` : '',
    s.extra.length ? `wrong hits ${s.extra.join(' ')}` : '',
  ].filter(Boolean).join('; ');
  out(`   ${s.q.padEnd(42)} ${s.returned.join(' ') || '(none)'}${notes ? `   <- ${notes}` : ''}`);
}
out('');
out(`Sockets opened: ${[...new Set(relayGuard.opened)].join(', ')}`);

relay.close();

const strays = relayGuard.opened.filter((u) => !relayAllowed(u));
if (strays.length) {
  console.error(`A socket outside the test relay was opened: ${strays.join(', ')}`);
  process.exit(1);
}
process.exit(publishFailed ? 1 : 0);
