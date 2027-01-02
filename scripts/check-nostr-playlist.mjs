// Nostr-only playlists: the wire format and what a reader trusts of it
// (lib/nostr/playlist-event.ts, lib/nostr-playlists-flag.ts, both import-free).
//
// Usage:
//   npm run check:nostrplaylist
//
// WHY. A Nostr-only playlist has no database row and no write route: any app or
// script can publish kind 32333, so every check a route made at write time is
// made again at READ time, by this module. A reader that trusts the event
// renders a pasted nsec, a `javascript:` cover, or walks a million tags.
//
// WHAT IT PINS:
//   1. Both song tag forms read (show-first, episode-first), order kept, repeats
//      dropped, a legacy or wrong-length tag ignored. A naive parser that reads
//      position 1 alone takes the episode-first item guid for a FEED guid.
//   2. The cap of 5000 `i` tags read, counted over tags that do not parse too.
//   3. Hostile text: a secret in the title, description or maker refuses the
//      playlist whole; a `javascript:` or over-long image is dropped; a title
//      past 120 refuses it.
//   4. The byte budget at 36,999 / 37,000 / 37,001 bytes, and that a ~300-song
//      playlist of real-length guids fits while ~330 does not.
//   5. The tombstone reads as deleted with no songs; a kind 5 at least as new
//      deletes, an older one does not, nor another author's.
//   6. Newest wins, a tie goes to the LOWEST id, and `nextCreatedAt` is after
//      the base even on a slow clock.
//   7. Moderation: `p`, `a`, featured; a non-moderator's event and an older
//      version ignored; two moderators unioned; Buddy's second `d`; a hidden or
//      banned playlist never featured; `moderationTagsAfter` keeps unknown tags.
//   8. The switch reads exactly `on`.
//   9. Relay hints: a loopback, private, link-local, `localhost` or `.local`
//      host is refused (an naddr is attacker-made, and a hint makes every
//      visitor's browser open a socket to it); a public host is kept.
//  10. `foldLine`: a newline or other control character in a title or maker
//      name becomes one space, so it cannot break a boost note's line.
//  11. The base a draft keeps (`nostr:<created_at>:<id>`) round-trips; junk
//      and an RSS `updatedAt` read as no base.
//  12. Writer and reader agree: every draft the maker's `validatePlaylistDraft`
//      accepts, at each of its caps, parses back from `buildPlaylistTemplate`
//      with the same text and songs. A cap that drifts on one side publishes a
//      playlist nobody can read.
//  13. A boostagram never carries an naddr as its feed `url`
//      (`boostagramFeedUrl`), and `isNostrPlaylistRef` takes an naddr only.
//  14. A playlist in BOTH forms points at its RSS feed with one `r` tag, which
//      is never read as a song; a `javascript:` pointer is dropped.
//  15. `nostrDraftFits` (the maker's check BEFORE the signer is asked) says
//      exactly what a built event's `overBudget` says, at the song count where
//      a real playlist stops fitting, with and without the feed pointer.
//  16. The moderators: the shipped constant holds only hex keys; a production
//      build never takes the test list, a dev server does; junk is dropped.
//  17. A scan keeps only each address's newest version, drops a tombstone, a
//      version under the maker's kind 5 and one the reader refuses, and sorts
//      newest first; an older version never comes back as a second row.
//
// THE POINTER FORM (lib/playlist-pointer.ts, `playlistFeedFacts`, the
// `NOSTR_PLAYLIST_POINTERS_ON` switch; PC20-Nostr `pc20-playlists.md`):
//  18. The reader's order: tombstone, pointer, songs, refused. A pointer with
//      an `r` that is not https, or no title, is refused; a pointer's song tags
//      are never read; its GUID comes only from a two-element `i`.
//  19. A feed's facts come from the CHANNEL only: a `<podcast:txt>` in an item
//      or a liveItem, a `<podcast:person>` npub and another purpose name no key;
//      a body that is not RSS has no facts.
//  20. The trust rule: wrong key, GUID or medium is refused, compared exactly
//      (`MusicL` and an upper-case GUID too); a 410 is deleted; no answer, a
//      404, a 5xx and a 200 that is not RSS are unreadable, never refused. A
//      pointer built for a feed this app builds is trusted against that feed,
//      and refused when another key signs it.
//  21. The writer: the pointer's tags exactly, no song tag at any playlist
//      length, and `pointerIsCurrent` (an unchanged SAVE sends nothing) false
//      for the old full copy, a tombstone, another title or GUID.
//  22. `sameFeedContent`: what the PUT route answers as `changed`.
//  23. The pointer switch reads exactly `on`, apart from the Nostr-only switch.
//
// Nothing here uses the network.

import { readFileSync } from 'node:fs';
import {
  NOSTR_PLAYLIST_KIND, NOSTR_PLAYLIST_MAX_BYTES, MAX_PLAYLIST_REFS, PLAYLIST_MODERATION_KIND,
  PLAYLIST_MODERATION_D, BUDDY_PLAYLIST_MODERATION_D,
  songFromTag, songsFromTags, buildPlaylistTemplate, buildTombstoneTemplate, playlistTemplateBytes, overBudget,
  parsePlaylistEvent, newestPlaylistEvent, deletedByKind5, playlistAddress, nextCreatedAt,
  parseModeration, moderationHides, moderationTagsAfter,
  relayHintAllowed, foldLine, encodeBase, decodeBase, nostrDraftFits, nostrDraftFrom,
  PLAYLIST_MODERATOR_PUBKEYS, moderatorsFrom, playlistsFromScan, buildPointerTemplate, pointerIsCurrent,
} from '../lib/nostr/playlist-event.ts';
import { textHoldsSecret } from '../lib/nostr/npub-input.ts';
import { httpUrl, boostagramFeedUrl, isNostrPlaylistRef } from '../lib/util.ts';
import { songIdsFit, validatePlaylistDraft, MIN_SONGS } from '../lib/community/rules.ts';
import { importFreeProblems, explainImportFree } from './import-free.mjs';
import {
  classifyPlaylist, newestVersions, playlistDeleted, pointerTrust, eventTrust, pointersForGuid,
} from '../lib/playlist-pointer.ts';
import { playlistFeedFacts } from '../lib/feed-xml.ts';
import { buildPlaylistFeedXml } from '../lib/community/feed-doc.ts';
import { sameFeedContent } from '../lib/community/rules.ts';
import { npubEncode } from 'nostr-tools/nip19';
import { nsecEncode } from 'nostr-tools/nip19';
import { generateSecretKey } from 'nostr-tools/pure';
import { spawnSync } from 'node:child_process';

let failed = 0;
const fail = (m) => { console.error('  ✗ ' + m); failed++; };
const ok = (m) => console.log('  ok   ' + m);
const j = (v) => JSON.stringify(v);
const equal = (name, got, want) => (j(got) === j(want) ? ok(name) : fail(`${name}\n      got  ${j(got)}\n      want ${j(want)}`));
const check = (name, cond) => (cond ? ok(name) : fail(name));

for (const f of ['lib/nostr/playlist-event.ts', 'lib/nostr-playlists-flag.ts', 'lib/playlist-pointer.ts']) {
  const p = importFreeProblems(f);
  if (p.length) { explainImportFree(f, p); failed++; } else ok(f + ' import-free');
}

const deps = { holdsSecret: textHoldsSecret, httpUrl, songFits: songIdsFit };
const PK = 'a'.repeat(64);
const PK2 = 'b'.repeat(64);
const F = '917393e3-1b1e-5cef-ace4-edaa54e1f810';
const G = 'a3c1d2e4-0000-4000-8000-000000000002';
const CLIENT = ['client', 'BoostMeBitch'];
const ev = (tags, over = {}) => ({ kind: NOSTR_PLAYLIST_KIND, created_at: 1000, tags, content: '', id: '1'.repeat(64), pubkey: PK, ...over });
const base = (extra = []) => [['d', 'uuid-1'], ['title', 'Brunch'], ...extra];

console.log('\n1. song tags');
equal('show-first read', songFromTag(['i', `podcast:guid:${F}`, 'podcast:item:guid:x1']), { feedGuid: F, itemGuid: 'x1' });
equal('episode-first read', songFromTag(['i', 'podcast:item:guid:x1', '', `podcast:guid:${F}`]), { feedGuid: F, itemGuid: 'x1' });
equal('episode-first with a hint in position 2', songFromTag(['i', 'podcast:item:guid:x1', 'https://x.test/e', `podcast:guid:${F}`]), { feedGuid: F, itemGuid: 'x1' });
equal('legacy 2-element item tag names no feed', songFromTag(['i', 'podcast:item:guid:x1']), null);
equal('a feed favorite is no song', songFromTag(['i', `podcast:guid:${F}`]), null);
equal('episode-first with no feed', songFromTag(['i', 'podcast:item:guid:x1', '']), null);
equal('a publisher tag is no song', songFromTag(['i', 'podcast:publisher:guid:p', 'podcast:item:guid:x']), null);
equal('an empty item guid', songFromTag(['i', `podcast:guid:${F}`, 'podcast:item:guid:']), null);
// naive(): position 1 is the feed, position 2 the item, whatever their kind.
const naive = (t) => ({ feedGuid: t[1].replace(/^podcast:(item:)?guid:/, ''), itemGuid: (t[2] ?? '').replace(/^podcast:item:guid:/, '') });
check('naive() misreads episode-first (the vector can fail)', j(naive(['i', 'podcast:item:guid:x1', '', `podcast:guid:${F}`])) !== j({ feedGuid: F, itemGuid: 'x1' }));
const mixed = [
  ['i', `podcast:guid:${F}`, 'podcast:item:guid:a'],
  ['t', 'music'],
  ['i', 'podcast:item:guid:b', '', `podcast:guid:${G}`],
  ['i', `podcast:guid:${F}`, 'podcast:item:guid:a'],
  ['i', `podcast:guid:${F}`, 'podcast:item:guid:c'],
];
equal('tag order kept, repeat keeps its first place', songsFromTags(mixed, songIdsFit).map((s) => s.itemGuid), ['a', 'b', 'c']);
equal('a guid that does not fit is dropped', songsFromTags([['i', `podcast:guid:${F}`, `podcast:item:guid:${'x'.repeat(5000)}`]], songIdsFit), []);

console.log('\n2. the cap on i tags');
const many = (n, junk = 0) => [
  ...Array.from({ length: junk }, () => ['i', 'nonsense']),
  ...Array.from({ length: n }, (_, k) => ['i', `podcast:guid:${F}`, `podcast:item:guid:s${k}`]),
];
equal('5001 song tags read as 5000', songsFromTags(many(MAX_PLAYLIST_REFS + 1), songIdsFit).length, 5000);
equal('junk tags count against the cap', songsFromTags(many(10, MAX_PLAYLIST_REFS), songIdsFit).length, 0);

console.log('\n3. hostile text');
const nsec = nsecEncode(generateSecretKey());
const good = parsePlaylistEvent(ev(base([['description', 'Sunday'], ['image', 'https://img.test/a.png'], ['maker', 'Chad'], ...mixed, CLIENT])), deps);
equal('a good event parses', good && { a: good.address, t: good.title, i: good.image, m: good.maker, n: good.songs.length, c: good.client, del: good.deleted },
  { a: `32333:${PK}:uuid-1`, t: 'Brunch', i: 'https://img.test/a.png', m: 'Chad', n: 3, c: 'BoostMeBitch', del: false });
equal('nsec in title refused', parsePlaylistEvent(ev([['d', 'x'], ['title', `mix ${nsec}`]]), deps), null);
equal('nsec in description refused', parsePlaylistEvent(ev(base([['description', `key=${nsec}`]])), deps), null);
equal('NWC string in maker refused', parsePlaylistEvent(ev(base([['maker', 'nostr+walletconnect://abc']])), deps), null);
equal('javascript: image dropped, playlist kept', parsePlaylistEvent(ev(base([['image', 'javascript:alert(1)']])), deps)?.image, null);
equal('image past 2048 dropped', parsePlaylistEvent(ev(base([['image', `https://img.test/${'a'.repeat(2048)}`]])), deps)?.image, null);
equal('title of 120 kept', parsePlaylistEvent(ev([['d', 'x'], ['title', 't'.repeat(120)]]), deps)?.title.length, 120);
equal('title of 121 refused', parsePlaylistEvent(ev([['d', 'x'], ['title', 't'.repeat(121)]]), deps), null);
equal('no d refused', parsePlaylistEvent(ev([['title', 'x']]), deps), null);
equal('d past 100 refused', parsePlaylistEvent(ev([['d', 'd'.repeat(101)], ['title', 'x']]), deps), null);
equal('wrong kind refused', parsePlaylistEvent(ev(base(), { kind: 30078 }), deps), null);

console.log('\n4. the byte budget');
const draft = (songs, title = 'Budget') => ({ d: '0b9f6a52-6d55-4d0b-9a3f-3a2b8f1c0e11', title, description: '', image: null, maker: '', songs });
// Real-length guids: feed UUIDs and item guids of the measured average length (36.6).
const real = (n) => Array.from({ length: n }, (_, k) => ({ feedGuid: F, itemGuid: `${k}`.padStart(37, 'e') }));
const tpl = (n, title) => buildPlaylistTemplate(draft(real(n), title), 1765700000, CLIENT);
check('~300 songs fit', !overBudget(tpl(300)));
check('~330 songs do not', overBudget(tpl(330)));
// Pad the title to land exactly on the edge.
const at = (bytes) => {
  const t0 = tpl(250, '');
  const pad = bytes - playlistTemplateBytes(t0) - 2 * 1; // the title appears twice (title + alt)
  const half = Math.floor(pad / 2);
  const t = tpl(250, 'x'.repeat(half));
  const missing = bytes - playlistTemplateBytes(t);
  // One more song-tag character settles an odd byte: lengthen the last item guid.
  if (missing) t.tags[t.tags.length - 3][2] += 'y'.repeat(missing);
  return t;
};
for (const [n, over] of [[36999, false], [37000, false], [37001, true]]) {
  const t = at(n);
  equal(`${n} bytes measured`, playlistTemplateBytes(t), n);
  equal(`${n} bytes over budget: ${over}`, overBudget(t), over);
}
equal('the budget is 37,000', NOSTR_PLAYLIST_MAX_BYTES, 37000);
equal('bytes are UTF-8, not UTF-16 units', playlistTemplateBytes({ kind: 1, created_at: 0, tags: [['title', 'é']], content: '' }),
  JSON.stringify({ kind: 1, created_at: 0, tags: [['title', 'é']], content: '' }).length + 1);
const built = buildPlaylistTemplate({ d: 'u', title: ' T ', description: '', image: null, maker: '', songs: [{ feedGuid: F, itemGuid: 'a' }] }, 5, CLIENT);
equal('the writer emits show-first, no empty tags, client then alt',
  built.tags, [['d', 'u'], ['title', 'T'], ['i', `podcast:guid:${F}`, 'podcast:item:guid:a'], CLIENT, ['alt', 'Music playlist: T']]);
equal('a built event reads back to the same songs', parsePlaylistEvent({ ...built, id: 'f'.repeat(64), pubkey: PK }, deps)?.songs, [{ feedGuid: F, itemGuid: 'a' }]);

console.log('\n5. delete');
const tomb = parsePlaylistEvent({ ...buildTombstoneTemplate('uuid-1', 2000, CLIENT), id: '2'.repeat(64), pubkey: PK }, deps);
equal('tombstone reads as deleted, no songs', tomb && { del: tomb.deleted, n: tomb.songs.length, a: tomb.address }, { del: true, n: 0, a: `32333:${PK}:uuid-1` });
equal('a deleted tag with songs still has none', parsePlaylistEvent(ev(base([['deleted', '1'], ...mixed])), deps)?.songs.length, 0);
const addr = playlistAddress(PK, 'uuid-1');
const k5 = (created_at, pubkey = PK, a = addr) => ({ kind: 5, pubkey, created_at, tags: [['a', a]] });
check('kind 5 as new deletes', deletedByKind5({ pubkey: PK, created_at: 1000 }, addr, [k5(1000)]));
check('kind 5 newer deletes', deletedByKind5({ pubkey: PK, created_at: 1000 }, addr, [k5(1500)]));
check('kind 5 older does not', !deletedByKind5({ pubkey: PK, created_at: 1000 }, addr, [k5(999)]));
check("another author's kind 5 does not", !deletedByKind5({ pubkey: PK, created_at: 1000 }, addr, [k5(1500, PK2)]));
check('a kind 5 for another address does not', !deletedByKind5({ pubkey: PK, created_at: 1000 }, addr, [k5(1500, PK, playlistAddress(PK, 'other'))]));

console.log('\n6. newest wins');
const e = (created_at, id) => ({ created_at, id });
equal('later created_at wins', newestPlaylistEvent([e(1, 'a'), e(3, 'b'), e(2, 'c')])?.id, 'b');
equal('tie goes to the lowest id', newestPlaylistEvent([e(3, 'c'), e(3, 'a'), e(3, 'b')])?.id, 'a');
equal('none', newestPlaylistEvent([]), null);
equal('a slow clock still writes after the base', nextCreatedAt(100, 200), 201);
equal('a base equal to now moves on', nextCreatedAt(200, 200), 201);
equal('no base: now', nextCreatedAt(100, null), 100);

console.log('\n7. moderation');
const MOD = 'c'.repeat(64);
const MOD2 = 'd'.repeat(64);
const A1 = playlistAddress(PK, 'one');
const A2 = playlistAddress(PK2, 'two');
const A3 = playlistAddress(PK2, 'three');
const mod = (pubkey, tags, created_at = 10, d = PLAYLIST_MODERATION_D, id = '9'.repeat(64)) => ({ kind: PLAYLIST_MODERATION_KIND, pubkey, created_at, id, content: '', tags: [['d', d], ...tags] });
const D = [PLAYLIST_MODERATION_D];
const m1 = parseModeration([mod(MOD, [['p', PK], ['a', A2], ['a', A3, '', 'featured'], ['x', 'unknown']])], [MOD], D);
equal('p bans, a hides, featured lists', { b: [...m1.banned], h: [...m1.hidden], f: m1.featured }, { b: [PK], h: [A2], f: [A3] });
check('a banned maker hides every playlist', moderationHides(m1, A1, PK));
check('a hidden address hides', moderationHides(m1, A2, PK2));
check('a featured, unhidden address shows', !moderationHides(m1, A3, PK2));
equal("a non-moderator's event counts for nothing", [...parseModeration([mod(PK2, [['p', PK]])], [MOD], D).banned], []);
equal('an older version of one moderator is ignored',
  [...parseModeration([mod(MOD, [['p', PK]], 10), mod(MOD, [], 20, PLAYLIST_MODERATION_D, '8'.repeat(64))], [MOD], D).banned], []);
equal('two moderators union', [...parseModeration([mod(MOD, [['p', PK]]), mod(MOD2, [['p', PK2]])], [MOD, MOD2], D).banned].sort(), [PK, PK2].sort());
equal("BMB does not read Buddy's list", [...parseModeration([mod(MOD, [['a', A2]], 10, BUDDY_PLAYLIST_MODERATION_D)], [MOD], D).hidden], []);
equal("Buddy reads both", [...parseModeration([mod(MOD, [['a', A2]], 10, BUDDY_PLAYLIST_MODERATION_D), mod(MOD, [['a', A3]], 10, PLAYLIST_MODERATION_D, '7'.repeat(64))], [MOD], [PLAYLIST_MODERATION_D, BUDDY_PLAYLIST_MODERATION_D]).hidden].sort(), [A2, A3].sort());
equal('a hidden playlist is never featured', parseModeration([mod(MOD, [['a', A3], ['a', A3, '', 'featured']])], [MOD], D).featured, []);
equal("a banned maker's playlist is never featured", parseModeration([mod(MOD, [['p', PK2], ['a', A3, '', 'featured']])], [MOD], D).featured, []);
equal('a malformed p or a is ignored', [...parseModeration([mod(MOD, [['p', 'npub1nothex'], ['a', '1:x:y']])], [MOD], D).banned], []);
const t0 = [['d', PLAYLIST_MODERATION_D], ['x', 'kept']];
const t1 = moderationTagsAfter(moderationTagsAfter(moderationTagsAfter(t0, { op: 'ban', pubkey: PK }), { op: 'hide', address: A2 }), { op: 'feature', address: A3 });
equal('changes append, unknown tags kept', t1, [...t0, ['p', PK], ['a', A2], ['a', A3, '', 'featured']]);
equal('a repeat adds nothing', moderationTagsAfter(t1, { op: 'ban', pubkey: PK }), t1);
equal('unfeature leaves a hide alone', moderationTagsAfter([...t1, ['a', A3]], { op: 'unfeature', address: A3 }), [...t0, ['p', PK], ['a', A2], ['a', A3]]);
equal('unhide leaves a feature alone', moderationTagsAfter(t1, { op: 'unhide', address: A3 }), t1);
equal('unban removes', moderationTagsAfter(t1, { op: 'unban', pubkey: PK }), [...t0, ['a', A2], ['a', A3, '', 'featured']]);

console.log('\n8. the switch');
const flag = (v) => spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', '-e',
  "import('./lib/nostr-playlists-flag.ts').then((m) => process.stdout.write(String(m.NOSTR_PLAYLISTS_ON)))"],
{ env: { ...process.env, NEXT_PUBLIC_NOSTR_PLAYLISTS: v }, encoding: 'utf8' }).stdout;
equal('on', flag('on'), 'true');
equal('ON is off', flag('ON'), 'false');
equal('1 is off', flag('1'), 'false');
equal('empty is off', flag(''), 'false');

console.log('\n9. relay hints');
for (const u of ['wss://127.0.0.1', 'wss://127.4.5.6:7000', 'wss://10.0.0.8', 'wss://172.16.0.1', 'wss://172.31.255.255',
  'wss://192.168.0.243', 'wss://169.254.1.1', 'wss://0.0.0.0', 'wss://[::1]', 'wss://[fd00::1]', 'wss://[fe80::1]',
  'wss://localhost', 'wss://LOCALHOST:4433', 'wss://a.localhost', 'wss://box.local', 'wss://Box.Local.', 'not a url']) {
  check(`refused: ${u}`, !relayHintAllowed(u));
}
for (const u of ['wss://relay.damus.io', 'wss://172.32.0.1', 'wss://10.example.com', 'wss://local.example.com', 'wss://8.8.8.8']) {
  check(`kept: ${u}`, relayHintAllowed(u));
}

console.log('\n10. foldLine');
equal('newline', foldLine('a\nb'), 'a b');
equal('line separator', foldLine('a b'), 'a b');
equal('NEL and CR', foldLine(' a\r\n\u0085b '), 'a b');
equal('plain text kept', foldLine('Brunch · 2026'), 'Brunch · 2026');
const folded = parsePlaylistEvent({ kind: NOSTR_PLAYLIST_KIND, pubkey: 'a'.repeat(64), id: 'b'.repeat(64), created_at: 1,
  tags: [['d', 'x'], ['title', 'one\ntwo'], ['maker', 'me you']], content: '' }, deps);
equal('the reader folds title and maker', [folded?.title, folded?.maker], ['one two', 'me you']);

console.log('\n11. the base');
const bid = 'c'.repeat(64);
equal('round trip', decodeBase(encodeBase(1765700000, bid)), { createdAt: 1765700000, id: bid });
for (const junk of [null, '', '2026-12-14T10:00:00.000Z', 'nostr:x:' + bid, 'nostr:1:short', 'nostr:-1:' + bid]) {
  equal(`no base from ${j(junk)}`, decodeBase(junk), null);
}

console.log('\n12. writer and reader agree');
const guidF = 'f'.repeat(36);
const songsAt = (n) => Array.from({ length: n }, (_, i) => ({ feedGuid: guidF, itemGuid: `item-${i}` }));
const agrees = (name, raw) => {
  const v = validatePlaylistDraft(raw, textHoldsSecret);
  if (!v.ok) { fail(`${name}: the maker refused it ${j(v.problems)}`); return; }
  const tpl = buildPlaylistTemplate({ d: 'dd', title: v.draft.title, description: v.draft.description, image: v.draft.artUrl,
    maker: v.draft.ownerName, songs: v.draft.songs.map((x) => ({ feedGuid: x.feedGuid, itemGuid: x.itemGuid })) }, 1, ['client', 'X']);
  const back = parsePlaylistEvent({ ...tpl, pubkey: 'a'.repeat(64), id: 'b'.repeat(64) }, deps);
  equal(name, back && [back.title, back.description, back.maker, back.image, back.songs.length],
    [v.draft.title, v.draft.description, v.draft.ownerName, v.draft.artUrl, v.draft.songs.length]);
};
agrees('every cap at once', { title: 'T'.repeat(120), description: 'D'.repeat(1000), ownerName: 'N'.repeat(64),
  artUrl: 'https://a.example/' + 'p'.repeat(2048 - 'https://a.example/'.length), songs: songsAt(MIN_SONGS) });
agrees('multi-byte text at the caps', { title: 'é'.repeat(120), description: '🎵'.repeat(500), ownerName: 'ñ'.repeat(64), songs: songsAt(MIN_SONGS) });
agrees('1000 emoji in the description', { title: '🎵'.repeat(120), description: '🎵'.repeat(1000), ownerName: '🎵'.repeat(64), songs: songsAt(MIN_SONGS) });
agrees('no art, no name', { title: 'x', description: '', ownerName: '', songs: songsAt(MIN_SONGS) });

console.log('\n14. the RSS pointer of a playlist in both forms');
const FEED = 'https://boostmebitch.com/api/community-playlists/123e4567-e89b-12d3-a456-426614174000/feed.xml';
const both = buildPlaylistTemplate({ d: '123e4567-e89b-12d3-a456-426614174000', title: 'Both', description: '', image: null, maker: '',
  songs: [{ feedGuid: 'f', itemGuid: 'i' }], feed: FEED }, 1, ['client', 'X']);
equal('the mirror writes one r tag', both.tags.filter((t) => t[0] === 'r'), [['r', FEED]]);
equal('and reads it back', parsePlaylistEvent({ ...both, pubkey: 'a'.repeat(64), id: 'b'.repeat(64) }, deps)?.feed, FEED);
equal('the r tag is no song', parsePlaylistEvent({ ...both, pubkey: 'a'.repeat(64), id: 'b'.repeat(64) }, deps)?.songs.length, 1);
equal('a javascript: r is dropped', parsePlaylistEvent({ ...both, tags: [...both.tags.filter((t) => t[0] !== 'r'), ['r', 'javascript:alert(1)']],
  pubkey: 'a'.repeat(64), id: 'b'.repeat(64) }, deps)?.feed, null);
equal('a Nostr-only playlist writes none', buildPlaylistTemplate({ d: 'x', title: 'N', description: '', image: null, maker: '',
  songs: [] }, 1, ['client', 'X']).tags.filter((t) => t[0] === 'r'), []);

console.log('\n13. boostagram url and the naddr test');
const NADDR = 'naddr1qvzqqqr4gupzqmjxss3dld622uu8q25gywum9qtg4w4cv4064jmg20xsac2aam5nqq8kzcm0daskc6t4wvhxjmcnl3gch';
const HOSTED = 'https://lists.example/feeds/playlists/';
equal('an naddr is no feed url', boostagramFeedUrl({ id: 9, url: NADDR }, HOSTED), undefined);
equal('an https feed is itself', boostagramFeedUrl({ id: 9, url: 'https://feeds.example/x.xml' }, HOSTED), 'https://feeds.example/x.xml');
equal('no url stays none', boostagramFeedUrl({ id: 9 }, HOSTED), undefined);
check('an naddr is a Nostr playlist ref', isNostrPlaylistRef(NADDR));
check('an npub is not', !isNostrPlaylistRef('npub1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq'));
check('a feed url is not', !isNostrPlaylistRef('https://example.com/naddr1qqqqqqqqqqqqqqqqqqqqqqqq'));
check('a short naddr is not', !isNostrPlaylistRef('naddr1qq'));

console.log('\n15. the size check before the signer');
{
  const CLIENT = ['client', 'BoostMeBitch'];
  // Real guid lengths: a 36-character feed guid and a 36-character item guid.
  const uuidAt = (n, salt) => `${salt}${String(n).padStart(7, '0')}-0000-4000-8000-000000000000`.slice(-36);
  const draftOf = (n) => ({ title: 'Long', description: 'D', artUrl: null, ownerName: 'M',
    songs: Array.from({ length: n }, (_, i) => ({ feedGuid: uuidAt(i, 'a'), itemGuid: uuidAt(i, 'b') })) });
  const built = (n, feed = null) => !overBudget(buildPlaylistTemplate(nostrDraftFrom('00000000-0000-0000-0000-000000000000', draftOf(n), feed), 1_765_700_000, CLIENT));
  let edge = 0;
  while (built(edge + 1)) edge += 1;
  check(`a real playlist stops fitting between 250 and 400 songs (here after ${edge})`, edge >= 250 && edge < 400);
  for (const n of [MIN_SONGS, edge - 1, edge, edge + 1, 500]) {
    equal(`${n} songs: the check agrees with the built event`, nostrDraftFits(draftOf(n), CLIENT), built(n));
    equal(`${n} songs with a feed pointer: agrees`, nostrDraftFits(draftOf(n), CLIENT, FEED), built(n, FEED));
  }
  check('the last song that fits stops fitting with a long feed pointer added', !nostrDraftFits(draftOf(edge), CLIENT, 'https://x.example/' + 'p'.repeat(2000)));
}

console.log('\n16. the moderators');
{
  const T = 'e'.repeat(64);
  check('the shipped constant holds only hex pubkeys', PLAYLIST_MODERATOR_PUBKEYS.every((k) => /^[0-9a-f]{64}$/.test(k)));
  // Chad's npub alone (npub177fz5zkm87jdmf0we2nz7mm7uc2e7l64uzqrv6rvdrsg8qkrg7yqx0aaq7), as ADMIN_NPUBS.
  equal('the shipped moderator is Chad alone', [...PLAYLIST_MODERATOR_PUBKEYS], ['f7922a0adb3fa4dda5eecaa62f6f7ee6159f7f55e08036686c68e08382c34788']);
  equal('a production build reads the constant only', moderatorsFrom(PLAYLIST_MODERATOR_PUBKEYS, T, 'production'), ['f7922a0adb3fa4dda5eecaa62f6f7ee6159f7f55e08036686c68e08382c34788']);
  equal('an empty constant and no test list: no moderator', moderatorsFrom([], undefined, 'production'), []);
  equal('a production build ignores the test list', moderatorsFrom([], T, 'production'), []);
  equal('a dev server takes it', moderatorsFrom([], T, 'development'), [T]);
  equal('an unset NODE_ENV takes it (the scripts)', moderatorsFrom([], T, undefined), [T]);
  equal('junk and an npub are dropped, upper case folds', moderatorsFrom([], `npub1xyz, nope ,${T.toUpperCase()}`, 'development'), [T]);
  equal('the constant always counts, once', moderatorsFrom([T], T, 'development'), [T]);
  equal('a bad constant entry is dropped', moderatorsFrom(['xyz', T], undefined, 'production'), [T]);
}

console.log('\n17. a relay scan');
{
  const songs = (n) => Array.from({ length: n }, (_, i) => ['i', `podcast:guid:${F}`, `podcast:item:guid:s${i}`]);
  const at = (pubkey, d, created_at, title, extra = [], id = String(created_at % 10).repeat(64)) =>
    ev([['d', d], ['title', title], ...songs(2), ...extra], { pubkey, created_at, id });
  const scan = playlistsFromScan([
    at(PK, 'a', 100, 'A old'), at(PK, 'a', 200, 'A new'),
    at(PK, 'b', 300, 'B'), at(PK, 'b', 400, '', [['deleted', '1']]),
    at(PK2, 'c', 150, 'C'),
    at(PK2, 'e', 120, `E ${nsecEncode(generateSecretKey())}`),
    at(PK2, 'f', 50, 'F'),
  ], [{ kind: 5, pubkey: PK2, created_at: 160, tags: [['a', playlistAddress(PK2, 'c')]] },
      { kind: 5, pubkey: PK, created_at: 999, tags: [['a', playlistAddress(PK2, 'f')]] }], deps);
  equal('newest per address, tombstone, kind 5 and a secret dropped; newest first', scan.map((p) => p.title), ['A new', 'F']);
  equal("another key's kind 5 deletes nothing", scan.some((p) => p.d === 'f'), true);
  equal('an empty scan is empty', playlistsFromScan([], [], deps), []);
}

console.log('\n18. the pointer reader');
{
  const R = 'https://feeds.example/p.xml';
  const P = (tags, over) => ev(tags, over);
  const ptr = (extra = []) => P([['d', 'p1'], ['title', 'Brunch'], ['r', R], ['i', `podcast:guid:${G}`], ...extra]);
  const c = classifyPlaylist(ptr());
  equal('a pointer', [c.form, c.feedUrl, c.feedGuid, c.songs.length, c.address], ['pointer', R, G, 0, `32333:${PK}:p1`]);
  equal("a pointer's song tags are never read", classifyPlaylist(ptr([['i', `podcast:guid:${F}`, 'podcast:item:guid:x']])).songs, []);
  equal('a tombstone first, also with an r', classifyPlaylist(P([['d', 'p1'], ['title', ''], ['deleted', '1'], ['r', R]])).form, 'tombstone');
  equal('an http r is refused', classifyPlaylist(P([['d', 'p1'], ['title', 'x'], ['r', 'http://feeds.example/p.xml']])).form, 'refused');
  equal('a javascript: r is refused', classifyPlaylist(P([['d', 'p1'], ['title', 'x'], ['r', 'javascript:alert(1)']])).form, 'refused');
  equal('no title is refused', classifyPlaylist(P([['d', 'p1'], ['r', R]])).form, 'refused');
  equal('no d is refused', classifyPlaylist(P([['title', 'x'], ['r', R]])).form, 'refused');
  equal('a three-element i names no GUID', classifyPlaylist(P([['d', 'p1'], ['title', 'x'], ['r', R], ['i', `podcast:guid:${G}`, 'podcast:item:guid:x']])).feedGuid, null);
  equal('songs form, no r', classifyPlaylist(P(base([['i', `podcast:guid:${F}`, 'podcast:item:guid:x1']]))).form, 'songs');
  // Both tag orders are one song (spec vector 11), and the two readers agree on each.
  const feedFirst = (x, f = F) => ['i', `podcast:guid:${f}`, `podcast:item:guid:${x}`];
  const itemFirst = (x, f = F, hint = '') => ['i', `podcast:item:guid:${x}`, hint, `podcast:guid:${f}`];
  const pairs = (...tags) => classifyPlaylist(P(base(tags))).songs.map((s) => `${s.feedGuid}/${s.itemGuid}`);
  const two = [`${F}/x1`, `${G}/x2`];
  equal('item-first songs', pairs(itemFirst('x1'), itemFirst('x2', G, 'https://hint.example/a.mp3')), two);
  equal('...alone they make a songs event', classifyPlaylist(P(base([itemFirst('x1')]))).form, 'songs');
  equal('the two orders mixed keep the tag order', [pairs(itemFirst('x1'), feedFirst('x2', G)), pairs(feedFirst('x1'), itemFirst('x2', G))], [two, two]);
  equal('one song in both orders is one song, at its first place', [pairs(itemFirst('x1'), feedFirst('x2', G), feedFirst('x1')), pairs(feedFirst('x1'), feedFirst('x2', G), itemFirst('x1'))], [two, two]);
  const halves = [
    ['i', 'podcast:item:guid:x1'], ['i', 'podcast:item:guid:x1', ''], ['i', 'podcast:item:guid:x1', '', ''], ['i', 'podcast:item:guid:x1', '', 'podcast:guid:'],
    ['i', 'podcast:item:guid:', '', `podcast:guid:${F}`], ['i', 'podcast:item:guid:x1', '', 'podcast:item:guid:x2'], ['i', 'podcast:item:guid:x1', `podcast:guid:${F}`],
    ['i', 'podcast:item:guid:x1', '', 7], ['i', `podcast:guid:${F}`], ['i', `podcast:guid:${F}`, ''], ['i', `podcast:guid:${F}`, 'podcast:item:guid:'],
  ];
  equal('half a song is no song, in either order', halves.map((h) => pairs(h, feedFirst('x2', G)).join()), halves.map(() => `${G}/x2`));
  const all = [itemFirst('x1'), feedFirst('x2', G), feedFirst('x1'), itemFirst('x3', G, 'h'), ...halves];
  equal('the wide reader reads the same songs', songsFromTags(all, () => true), classifyPlaylist(P(base(all))).songs);
  const v = (id, created_at) => P([['d', 'p1'], ['title', id], ['r', R]], { id: id.repeat(64), created_at });
  equal('newest wins, a tie to the lowest id', newestVersions([v('2', 10), v('1', 10), v('3', 5)]).map((e) => e.id[0]), ['1']);
  const k5 = (pubkey, created_at, a = `32333:${PK}:p1`) => ({ kind: 5, pubkey, created_at, tags: [['a', a], ['k', '32333']] });
  check('a kind 5 as new deletes', playlistDeleted(ptr(), [k5(PK, 1000)]));
  check('an older kind 5 does not', !playlistDeleted(ptr(), [k5(PK, 999)]));
  check("another key's kind 5 does not", !playlistDeleted(ptr(), [k5(PK2, 2000)]));
  // A GUID is a claim: with the feed URL known, only the pointer whose r is it counts.
  const mine = ptr();
  const theirs = P([['d', 'q'], ['title', 'Copy'], ['r', 'https://evil.example/f.xml'], ['i', `podcast:guid:${G}`]], { pubkey: PK2, id: '9'.repeat(64) });
  equal('known feed URL: the pointer with that r only', pointersForGuid([mine, theirs], G, R).map((e) => e.pubkey), [PK]);
  equal('unknown: every pointer with the GUID', pointersForGuid([mine, theirs], G, null).length, 2);
  equal('the GUID in capitals finds the same pointers', pointersForGuid([mine, theirs], G.toUpperCase(), null).length, 2);
  check('the fixture GUID has letters, so the case vectors can fail', G !== G.toUpperCase());
  // The store is asked by GUID before any feed is read: that question must be case-blind too.
  check('the store is asked for the lower-case GUID', readFileSync(new URL('../lib/playlist-trust.ts', import.meta.url), 'utf8')
    .includes('findPlaylistByGuid(playlistGuidKey(feedGuid))'));
}

console.log('\n19. a feed\'s facts, channel only');
{
  const N1 = npubEncode(PK);
  const N2 = npubEncode(PK2);
  const feed = (channel, items = '') => `<?xml version="1.0"?><rss version="2.0"><channel>${channel}${items}</channel></rss>`;
  const head = `<podcast:guid>${G}</podcast:guid><podcast:medium>musicL</podcast:medium>`;
  equal('txt npub in the channel', playlistFeedFacts(feed(`${head}<podcast:txt purpose="npub">${N1}</podcast:txt>`)),
    { keys: [PK], guid: G, medium: 'musicL' });
  equal('purpose nostr counts too', playlistFeedFacts(feed(`${head}<podcast:txt purpose="nostr">${N1}</podcast:txt>`))?.keys, [PK]);
  equal('another purpose names no key', playlistFeedFacts(feed(`${head}<podcast:txt purpose="verify">${N1}</podcast:txt>`))?.keys, []);
  equal('a txt inside an item names no key', playlistFeedFacts(feed(head, `<item><podcast:txt purpose="npub">${N2}</podcast:txt></item>`))?.keys, []);
  equal('a txt inside a liveItem names no key', playlistFeedFacts(feed(`${head}<podcast:liveItem status="live"><podcast:txt purpose="npub">${N2}</podcast:txt></podcast:liveItem>`))?.keys, []);
  // A live item's own text must not close the live item early (found in review, 2026-12-20).
  const trap = `</podcast:liveItem><podcast:txt purpose="npub">${N2}</podcast:txt>`;
  const live = (body) => feed(`<podcast:liveItem status="live"><description>${body}</description></podcast:liveItem>${head}<podcast:txt purpose="npub">${N1}</podcast:txt>`);
  equal('a liveItem close tag in its CDATA does not put its txt in the channel', playlistFeedFacts(live(`<![CDATA[${trap}]]>`)), { keys: [PK], guid: G, medium: 'musicL' });
  equal('...nor one in a comment', playlistFeedFacts(live(`<!-- ${trap} -->`))?.keys, [PK]);
  equal('a liveItem that never closes names no key', playlistFeedFacts(feed(`${head}<podcast:liveItem status="live"><podcast:txt purpose="npub">${N2}</podcast:txt>`))?.keys, []);
  equal('a GUID in CDATA is read', playlistFeedFacts(feed(`<podcast:guid><![CDATA[${G}]]></podcast:guid><podcast:medium>musicL</podcast:medium>`))?.guid, G);
  equal('an <item written in the channel text does not end the channel', playlistFeedFacts(feed(`<description><![CDATA[see <item> one]]></description>${head}<podcast:txt purpose="npub">${N1}</podcast:txt>`))?.keys, [PK]);
  equal('a person npub names no key', playlistFeedFacts(feed(`${head}<podcast:person npub="${N2}">Artist</podcast:person>`))?.keys, []);
  equal('no rss tag: no facts', playlistFeedFacts(`<html><body>${head}</body></html>`), null);
  equal('an item guid is not the feed GUID', playlistFeedFacts(feed('<podcast:medium>musicL</podcast:medium>', `<item><podcast:guid>${G}</podcast:guid></item>`))?.guid, null);
}

console.log('\n20. the trust rule');
{
  const pointer = { pubkey: PK, feedGuid: G };
  const facts = { keys: [PK], guid: G, medium: 'musicL' };
  equal('trusted', pointerTrust(pointer, { status: 200, facts }), 'trusted');
  equal('wrong key', pointerTrust(pointer, { status: 200, facts: { ...facts, keys: [PK2] } }), 'refused');
  equal('wrong GUID', pointerTrust(pointer, { status: 200, facts: { ...facts, guid: F } }), 'refused');
  // Chad, 2026-12-16 (PC20-Nostr vector 10): the GUID in any case, the medium exactly.
  // This vector said `refused` before that decision.
  equal('GUID in upper case in the feed', pointerTrust(pointer, { status: 200, facts: { ...facts, guid: G.toUpperCase() } }), 'trusted');
  equal('GUID in upper case in the pointer', pointerTrust({ ...pointer, feedGuid: G.toUpperCase() }, { status: 200, facts }), 'trusted');
  equal('a feed with no GUID', pointerTrust(pointer, { status: 200, facts: { ...facts, guid: null } }), 'refused');
  equal('medium music', pointerTrust(pointer, { status: 200, facts: { ...facts, medium: 'music' } }), 'refused');
  equal('medium MusicL', pointerTrust(pointer, { status: 200, facts: { ...facts, medium: 'MusicL' } }), 'refused');
  equal('no GUID on the pointer', pointerTrust({ pubkey: PK, feedGuid: null }, { status: 200, facts }), 'refused');
  equal('410 is deleted', pointerTrust(pointer, { status: 410, facts: null }), 'deleted');
  equal('404 is unreadable', pointerTrust(pointer, { status: 404, facts: null }), 'unreadable');
  equal('503 is unreadable', pointerTrust(pointer, { status: 503, facts: null }), 'unreadable');
  equal('no answer is unreadable', pointerTrust(pointer, null), 'unreadable');
  equal('a 200 that is not RSS is unreadable', pointerTrust(pointer, { status: 200, facts: null }), 'unreadable');
  // Round trip: the pointer this app sends, against the feed this app serves.
  const id = '0f8fad5b-d9cb-469f-a165-70867728950e';
  const feedUrl = `https://www.boostmebuddy.com/feeds/playlists/${id}.xml`;
  const stored = { id, ownerPubkey: PK, title: 'Brunch & "Beats"', description: '', ownerName: '', artUrl: null,
    songs: [{ feedGuid: F, itemGuid: 'x1' }], createdAt: '2026-12-16T00:00:00Z', updatedAt: '2026-12-16T00:00:00Z' };
  const xml = buildPlaylistFeedXml(stored, {
    feedUrl, coverUrl: 'https://www.boostmebuddy.com/c.png', ownerNpub: npubEncode(PK), fallbackDescription: 'x', podcastGuid: G,
    generator: 'BoostMeBuddy', publisher: { feedUrl: 'https://www.boostmebuddy.com/feeds/publishers/x.xml', podcastGuid: F },
  });
  const sent = buildPointerTemplate({ d: id, title: stored.title, image: null, feedUrl, feedGuid: G }, 1000, CLIENT);
  const signed = { ...sent, pubkey: PK, id: '1'.repeat(64) };
  const answer = { status: 200, facts: playlistFeedFacts(xml) };
  equal("this app's pointer against this app's feed", eventTrust(signed, answer), 'trusted');
  equal('the same pointer signed by another key', eventTrust({ ...signed, pubkey: PK2 }, answer), 'refused');
}

console.log('\n21. the pointer writer');
{
  const R = 'https://www.boostmebuddy.com/feeds/playlists/p1.xml';
  const draft = { d: 'p1', title: 'Brunch\nmix', image: 'https://www.boostmebuddy.com/c.png', feedUrl: R, feedGuid: G };
  const t = buildPointerTemplate(draft, 1234, CLIENT);
  equal('the tags', t.tags, [['d', 'p1'], ['title', 'Brunch mix'], ['image', draft.image], ['r', R], ['i', `podcast:guid:${G}`], CLIENT, ['alt', 'Music playlist: Brunch mix']]);
  equal('kind, time, no content', [t.kind, t.created_at, t.content], [NOSTR_PLAYLIST_KIND, 1234, '']);
  equal('no image tag for no cover', buildPointerTemplate({ ...draft, image: null }, 1, CLIENT).tags.some((x) => x[0] === 'image'), false);
  equal('it reads back as a pointer', classifyPlaylist({ ...t, pubkey: PK, id: '1'.repeat(64) }).form, 'pointer');
  check('it fits at any playlist length: no song tag', !t.tags.some((x) => x[0] === 'i' && x.length > 2));
  check('an unchanged pointer is current', pointerIsCurrent(t, draft));
  const up = { ...draft, feedGuid: G.toUpperCase() };
  equal('the GUID is written in lower case', buildPointerTemplate(up, 1, CLIENT).tags.find((x) => x[0] === 'i'), ['i', `podcast:guid:${G}`]);
  check('a pointer whose GUID is in capitals is not current: the next SAVE replaces it', !pointerIsCurrent(
    { tags: t.tags.map((x) => (x[0] === 'i' ? ['i', `podcast:guid:${G.toUpperCase()}`] : x)) }, draft));
  check('a new title is not', !pointerIsCurrent(t, { ...draft, title: 'Other' }));
  check('a new GUID is not', !pointerIsCurrent(t, { ...draft, feedGuid: F }));
  check('the old full copy (songs and r, no GUID tag) is not', !pointerIsCurrent(
    { tags: [['d', 'p1'], ['title', 'Brunch mix'], ['r', R], ['i', `podcast:guid:${F}`, 'podcast:item:guid:x']] }, draft));
  check('a tombstone is not', !pointerIsCurrent({ tags: [['d', 'p1'], ['title', ''], ['deleted', '1']] }, draft));
  check('nothing is not', !pointerIsCurrent(null, draft));
  equal('a version after a kind 5 that is ahead of the clock', nextCreatedAt(100, 500), 501);
}

console.log('\n22. what a SAVE changed');
{
  const a = { title: 'T', description: 'D', ownerName: '', artUrl: null, songs: [{ feedGuid: F, itemGuid: 'a' }, { feedGuid: G, itemGuid: 'b', feedUrl: 'https://x.test/f' }] };
  check('the same', sameFeedContent(a, structuredClone(a)));
  check('another title', !sameFeedContent(a, { ...a, title: 'U' }));
  check('another name', !sameFeedContent(a, { ...a, ownerName: 'N' }));
  check('another cover', !sameFeedContent(a, { ...a, artUrl: 'https://x.test/c.png' }));
  check('another order', !sameFeedContent(a, { ...a, songs: [a.songs[1], a.songs[0]] }));
  check('a song feed URL', !sameFeedContent(a, { ...a, songs: [a.songs[0], { ...a.songs[1], feedUrl: undefined }] }));
  check('one song fewer', !sameFeedContent(a, { ...a, songs: [a.songs[0]] }));
}

console.log('\n23. the pointer switch');
{
  const pflag = (v, other = '') => spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', '-e',
    "import('./lib/nostr-playlists-flag.ts').then((m) => process.stdout.write(`${m.NOSTR_PLAYLIST_POINTERS_ON}/${m.NOSTR_PLAYLISTS_ON}`))"],
  { env: { ...process.env, NEXT_PUBLIC_NOSTR_PLAYLIST_POINTERS: v, NEXT_PUBLIC_NOSTR_PLAYLISTS: other }, encoding: 'utf8' }).stdout;
  equal('on, the other off', pflag('on'), 'true/false');
  equal('ON is off', pflag('ON'), 'false/false');
  equal('empty is off', pflag(''), 'false/false');
  equal('the Nostr-only switch does not turn it on', pflag('', 'on'), 'false/true');
}

console.log(failed ? `\n${failed} FAILED` : '\nall nostr playlist checks passed');
process.exit(failed ? 1 : 0);
