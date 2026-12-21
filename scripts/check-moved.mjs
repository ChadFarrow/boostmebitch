// Pins lib/moved-feeds.ts — the decisions behind following a favorite whose
// feed host closed (RSS Blue, 2026-11-14). See
// docs/superpowers/specs/2026-11-14-moved-feeds-design.md. And (#708) the show
// page following a feed that MOVED with a 301 to another Podcast Index entry
// with the same guid: which redirect chain is a move, and which entry may
// stand in for the one `/podcasts/byguid` answered. And the albums whose feed
// got a NEW guid: which old guid a time split may follow, and to whom.
//
// Every function here decides something a person cannot undo by looking:
// which host counts as closed (a lookalike must not), which copy receives
// boosts with no press (a copycat must not), which copy is OFFERED (a
// title-only match must not be), and what a REPLACE removes from a shared
// list (an unplaceable track must stay).

import {
  closedService, itemOnClosedHost, songCannotPlay, normTitle, pickLiveTwin, movedCandidates, matchTracks, planSwap, mergeResolvedRow,
  movedFooterKind, permanentMoveTarget, pickMovedEntry, RENUMBERED_ALBUMS, renumberedAlbum, isRenumberedAlbum,
} from '../lib/moved-feeds.ts';
import { createHash } from 'node:crypto';
import { importFreeProblems, explainImportFree } from './import-free.mjs';

let failures = 0;

function check(label, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) {
    console.log(`  ok    ${label}`);
  } else {
    console.log(`  FAIL  ${label}\n        expected ${e}\n        actual   ${a}`);
    failures++;
  }
}

console.log('closedService');
check('a closed feed host', closedService('https://feeds.rssblue.com/worried'), 'RSS Blue');
check('a closed media host behind the op3 prefix',
  closedService('https://op3.dev/e,pg=7153bbb0-b8c4-521f-80c0-cef62d8ef67b/media.rssblue.com/podcasts/worried/x.mp3'), 'RSS Blue');
check('a closed media host behind the podtrac prefix',
  closedService('https://dts.podtrac.com/redirect.mp3/media.rssblue.com/a.mp3'), 'RSS Blue');
check('a lookalike host is not closed', closedService('https://media.rssblue.com.evil.example/a.jpg'), null);
check('a lookalike path segment is not closed', closedService('https://example.com/media.rssblue.com.evil/a.jpg'), null);
check('a live host is not closed', closedService('https://feeds.fountain.fm/aCFEYwJijoBbZSUP32JA'), null);
check('not a URL', closedService('not a url'), null);
check('empty', closedService(''), null);
check('undefined', closedService(undefined), null);
check('null', closedService(null), null);

console.log('itemOnClosedHost');
check('an enclosure behind op3 on a closed host',
  itemOnClosedHost({ enclosureUrl: 'https://op3.dev/e,pg=x/media.rssblue.com/podcasts/w/a.mp3', image: 'https://feeds.fountain.fm/c.jpg' }), true);
check('only the cover on a closed host', itemOnClosedHost({ image: 'https://media.rssblue.com/podcasts/w/cover.jpg' }), true);
check('only the feed cover on a closed host', itemOnClosedHost({ feedImage: 'https://media.rssblue.com/podcasts/w/cover.jpg' }), true);
check('a live item', itemOnClosedHost({ enclosureUrl: 'https://feeds.fountain.fm/x/a.mp3', image: 'https://feeds.fountain.fm/x/c.jpg' }), false);
check('nothing known', itemOnClosedHost({}), false);

console.log('songCannotPlay (Add songs leaves these out)');
check('the file on a closed host', songCannotPlay({ enclosureUrl: 'https://op3.dev/e/media.rssblue.com/a.mp3' }), true);
check('only its cover known, on a closed host', songCannotPlay({ image: 'https://media.rssblue.com/c.jpg' }), true);
check('it moved: the file is live, the old cover is not', songCannotPlay({ enclosureUrl: 'https://feeds.fountain.fm/a.mp3', image: 'https://media.rssblue.com/c.jpg' }), false);
check('nothing known', songCannotPlay({}), false);

console.log('normTitle');
check('punctuation does not split a title', normTitle('Mr. Videoman') === normTitle('Mr Videoman'), true);
check('ampersand and spaces', normTitle('  Rock & Roll '), 'rock and roll');
check('missing', normTitle(undefined), '');

console.log('pickLiveTwin');
const G = '7153bbb0-b8c4-521f-80c0-cef62d8ef67b';
const dead = { id: 7101864, podcastGuid: G, url: 'https://feeds.rssblue.com/worried', title: 'Worried', author: 'Suzanne Santo', lastCrawlTime: 1754571449 };
const live = { id: 7520866, podcastGuid: G, url: 'https://feeds.fountain.fm/aCFEYwJijoBbZSUP32JA', title: 'Worried', author: 'Suzanne Santo', lastCrawlTime: 1783936530 };
check('the same-guid copy on a live host', pickLiveTwin(dead, [dead, live])?.id, 7520866);
check('a copycat author is refused', pickLiveTwin(dead, [dead, { ...live, author: 'Copycat FM' }]), null);
check('a PI-dead copy is refused', pickLiveTwin(dead, [{ ...live, dead: 1 }]), null);
check('another closed copy is refused', pickLiveTwin(dead, [{ ...live, id: 9, url: 'https://feeds.rssblue.com/worried-2' }]), null);
check('a different guid is refused', pickLiveTwin(dead, [{ ...live, podcastGuid: 'other' }]), null);
check('the dead record itself is not its twin', pickLiveTwin(dead, [dead]), null);
// A scraped copycat copies the guid AND the author, and a publisher can push
// `lastCrawlTime` with a podping: with two candidates nothing tells the real
// copy apart, and this one is paid with no press. Follow none (final review).
check('two live same-guid same-artist copies: follow none',
  pickLiveTwin(dead, [{ ...live, id: 1, lastCrawlTime: 100 }, { ...live, id: 2, lastCrawlTime: 200 }]), null);
check('two copies with the same crawl time: follow none',
  pickLiveTwin(dead, [{ ...live, id: 5, lastCrawlTime: 100 }, { ...live, id: 8, lastCrawlTime: 100 }]), null);
check('the same copy listed twice is still one copy',
  pickLiveTwin(dead, [live, { ...live }])?.id, 7520866);
check('a copycat with a different author does not make the real copy ambiguous',
  pickLiveTwin(dead, [live, { ...live, id: 9, author: 'Copycat FM' }])?.id, 7520866);
check('an author spelled with different punctuation still matches',
  pickLiveTwin(dead, [{ ...live, author: 'suzanne  santo.' }])?.id, 7520866);
check('a dead record with no author has no twin', pickLiveTwin({ ...dead, author: '' }, [{ ...live, author: '' }]), null);

console.log('movedCandidates');
const mrv = { id: 7097000, podcastGuid: 'f842b7c8-9f12-54f2-a0b8-4f95c63dad4c', url: 'https://feeds.rssblue.com/mr-videoman', title: 'Mr. Videoman', author: 'Prosperous Soul' };
const found = movedCandidates(mrv, [
  mrv,
  { id: 7854985, title: 'Mr Videoman', author: 'Prosperous Soul', podcastGuid: '9b2014ae-ca84-552d-9283-8510b686adc7', url: 'https://feeds.fountain.fm/qWWVxucTwMppOeUK9OnC' },
  { id: 6813307, title: 'Mr. Videoman', author: 'Prosperous Soul', podcastGuid: 'a6eb05db-c941-54d9-9037-251e408e373e', url: 'https://wavlake.com/feed/music/6f43fedd' },
  { id: 7401947, title: 'Runaway Train', author: 'Josephus', podcastGuid: 'x1', url: 'https://wavlake.com/feed/music/3a4f' },
  { id: 1, title: 'Mr. Videoman', author: 'Someone Else', podcastGuid: 'x2', url: 'https://example.com/a.xml' },
  { id: 2, title: 'Mr. Videoman', author: 'Prosperous Soul', podcastGuid: 'x3', url: 'https://feeds.rssblue.com/x' },
  { id: 3, title: 'Underground', author: 'Prosperous Soul', podcastGuid: 'x4', url: 'https://feeds.fountain.fm/u' },
]);
check('same title AND artist, live host, new guid', found.map((f) => f.id), [7854985, 6813307]);
check('a same-guid copy is the twin, not a candidate',
  movedCandidates(dead, [live]).map((f) => f.id), []);
const many = Array.from({ length: 5 }, (_, i) => ({ id: 100 + i, title: 'Mr Videoman', author: 'Prosperous Soul', podcastGuid: `g${i}`, url: `https://feeds.fountain.fm/${i}` }));
check('never more than three', movedCandidates(mrv, many).length, 3);
check('the same feed listed twice is offered once',
  movedCandidates(mrv, [many[0], many[0]]).map((f) => f.id), [100]);

console.log('matchTracks');
check('by normalized title, unmatched reported',
  matchTracks([{ itemGuid: 'a', title: 'Mr. Videoman' }, { itemGuid: 'b', title: 'Lost' }], [{ guid: 'n1', title: 'Mr Videoman' }]),
  { moves: [{ oldItemGuid: 'a', newItemGuid: 'n1' }], unmatched: ['b'] });
check('one new item takes one old item',
  matchTracks([{ itemGuid: 'a', title: 'Song' }, { itemGuid: 'b', title: 'Song' }], [{ guid: 'n1', title: 'Song' }]),
  { moves: [{ oldItemGuid: 'a', newItemGuid: 'n1' }], unmatched: ['b'] });
check('an old item with no title is unmatched',
  matchTracks([{ itemGuid: 'a' }], [{ guid: 'n1', title: '' }]),
  { moves: [], unmatched: ['a'] });

console.log('planSwap');
const oldItems = [{ itemGuid: 'a', title: 'Mr. Videoman' }, { itemGuid: 'b', title: 'Lost' }];
const newItems = [{ guid: 'n1', title: 'Mr Videoman' }];
const none = new Set();
check('album row: feed out, feed in, matched track moves, unmatched stays',
  planSwap({ scope: 'feed', feedFav: {}, newFeedIsFav: false, oldItems, newItems, favItemGuids: none }),
  { removeFeed: true, addFeed: true, moves: [{ oldItemGuid: 'a', newItemGuid: 'n1', addNew: true }], unmatched: ['b'] });
check('the new album is already a favorite: not added twice',
  planSwap({ scope: 'feed', feedFav: {}, newFeedIsFav: true, oldItems, newItems, favItemGuids: none }).addFeed, false);
check('album row with no album favorite: tracks only',
  planSwap({ scope: 'feed', feedFav: null, newFeedIsFav: false, oldItems, newItems, favItemGuids: none }),
  { removeFeed: false, addFeed: false, moves: [{ oldItemGuid: 'a', newItemGuid: 'n1', addNew: true }], unmatched: ['b'] });
check('a carried track is never in the plan',
  planSwap({ scope: 'feed', feedFav: {}, newFeedIsFav: false, oldItems: [{ itemGuid: 'a', title: 'Mr. Videoman', carried: true }, oldItems[1]], newItems, favItemGuids: none }),
  { removeFeed: true, addFeed: true, moves: [], unmatched: ['b'] });
check('a carried album is neither removed nor replaced',
  (({ removeFeed, addFeed }) => ({ removeFeed, addFeed }))(planSwap({ scope: 'feed', feedFav: { carried: true }, newFeedIsFav: false, oldItems, newItems, favItemGuids: none })),
  { removeFeed: false, addFeed: false });
check('track row: only that track, no feed change',
  planSwap({ scope: { itemGuid: 'a' }, feedFav: {}, newFeedIsFav: false, oldItems, newItems, favItemGuids: none }),
  { removeFeed: false, addFeed: false, moves: [{ oldItemGuid: 'a', newItemGuid: 'n1', addNew: true }], unmatched: [] });
check('the new track is already a favorite: the old one goes, nothing is added',
  planSwap({ scope: 'feed', feedFav: null, newFeedIsFav: false, oldItems, newItems, favItemGuids: new Set(['n1']) }).moves,
  [{ oldItemGuid: 'a', newItemGuid: 'n1', addNew: false }]);

console.log('movedFooterKind');
check('no answer yet (or could not ask): nothing', movedFooterKind(null, 0), null);
check('not on a closed host: nothing', movedFooterKind({ service: null, candidates: [] }, 0), null);
check('closed, with a copy offered: the offer', movedFooterKind({ service: 'RSS Blue', candidates: [{}] }, 1), 'offer');
check('closed, no copy anywhere: gone', movedFooterKind({ service: 'RSS Blue', candidates: [] }, 0), 'gone');
check('closed, the album moved but not this track: gone', movedFooterKind({ service: 'RSS Blue', candidates: [{}] }, 0), 'gone');

console.log('mergeResolvedRow');
check('keeps addedAt, medium and carried from the painted row',
  mergeResolvedRow({ addedAt: 5, medium: 'music', carried: true }, { addedAt: 99, title: 'x' }),
  { addedAt: 5, title: 'x', medium: 'music', carried: true });
check('a placeholder addedAt of 0 is not inherited',
  mergeResolvedRow({ addedAt: 0 }, { addedAt: 99 }).addedAt, 99);
check('carried is cleared when the painted row is not carried',
  mergeResolvedRow({ addedAt: 0 }, { addedAt: 99, carried: true }).carried, undefined);
check('a resolved medium wins over the painted hint',
  mergeResolvedRow({ addedAt: 1, medium: 'podcast' }, { addedAt: 2, medium: 'music' }).medium, 'music');
// The paint loop gives EVERY entry a row, so no painted row means the entry
// left the store after the paint — a heart, or a REPLACE on exactly the
// closed-host rows this re-resolves. Re-adding it undid the swap and
// republished the old guid (final review, 2026-11-14).
check('no painted row: removed since the paint, so not re-added',
  mergeResolvedRow(undefined, { addedAt: 7, medium: 'music' }), null);

console.log('permanentMoveTarget');
const OLD_URL = 'https://feeds.fountain.fm/uv4pyDVtNAiiCCx5emOU';
const NEW_URL = 'https://serve.podhome.fm/rss/56fbb1aa-da79-5e4b-bebc-3b934ab8914c';
check('one 301 that landed: the new address',
  permanentMoveTarget(OLD_URL, [{ status: 301, to: NEW_URL }], true), NEW_URL);
check('a 308 is a move too',
  permanentMoveTarget(OLD_URL, [{ status: 308, to: NEW_URL }], true), NEW_URL);
check('a chain of 301s: where it ended',
  permanentMoveTarget(OLD_URL, [{ status: 301, to: 'https://a.example/x' }, { status: 301, to: NEW_URL }], true), NEW_URL);
// Libsyn serves feeds through a 302 to `destinations`: a host serving its
// feed, not a new home. One temporary hop anywhere makes the chain no move.
check('a 302 alone is not a move',
  permanentMoveTarget(OLD_URL, [{ status: 302, to: NEW_URL }], true), null);
check('a 307 alone is not a move',
  permanentMoveTarget(OLD_URL, [{ status: 307, to: NEW_URL }], true), null);
check('a 301 then a 302 is not a move',
  permanentMoveTarget(OLD_URL, [{ status: 301, to: 'https://a.example/x' }, { status: 302, to: NEW_URL }], true), null);
check('a 302 then a 301 is not a move',
  permanentMoveTarget(OLD_URL, [{ status: 302, to: 'https://a.example/x' }, { status: 301, to: NEW_URL }], true), null);
check('a 301 to a page that did not answer 2xx is not a new home',
  permanentMoveTarget(OLD_URL, [{ status: 301, to: NEW_URL }], false), null);
check('no redirect: nothing moved', permanentMoveTarget(OLD_URL, [], true), null);
check('a chain back to where it started moved nowhere',
  permanentMoveTarget(OLD_URL, [{ status: 301, to: 'https://a.example/x' }, { status: 301, to: OLD_URL }], true), null);
check('a hop with no target is not a move',
  permanentMoveTarget(OLD_URL, [{ status: 301, to: '' }], true), null);

console.log('pickMovedEntry');
const LB = '56fbb1aa-da79-5e4b-bebc-3b934ab8914c';
// The REAL shapes the server passes: `old` is the normalized Podcast that
// `getPodcast` built (`buildPodcast` copies id, podcastGuid and url as PI
// sent them), `cand` is PI's raw `/podcasts/byfeedurl` record. Local
// Bitcoiners, measured 2026-11-29: byguid answered 7683299, the Podhome
// address is 8129640.
const oldPodcast = { id: 7683299, podcastGuid: LB, url: OLD_URL, title: 'Local Bitcoiners', author: 'Local Bitcoiners', image: 'x', categories: {} };
const newRaw = { id: 8129640, podcastGuid: LB, url: NEW_URL, title: 'Local Bitcoiners', author: 'Local Bitcoiners', dead: 0, lastHttpStatus: 200 };
check('the entry at the new address, same guid, answering: taken',
  pickMovedEntry(oldPodcast, newRaw)?.id, 8129640);
check('a 3xx last crawl still answers', pickMovedEntry(oldPodcast, { ...newRaw, lastHttpStatus: 304 })?.id, 8129640);
check('the same entry is PI having updated it in place: not a move',
  pickMovedEntry(oldPodcast, { ...newRaw, id: 7683299 }), null);
check('another guid at the new address: never taken',
  pickMovedEntry(oldPodcast, { ...newRaw, podcastGuid: '00000000-0000-0000-0000-000000000000' }), null);
check('the new entry has no guid: not taken', pickMovedEntry(oldPodcast, { ...newRaw, podcastGuid: '' }), null);
check('the old entry has no guid: nothing to match, not taken',
  pickMovedEntry({ ...oldPodcast, podcastGuid: '' }, { ...newRaw, podcastGuid: '' }), null);
check('marked dead: not taken', pickMovedEntry(oldPodcast, { ...newRaw, dead: 1 }), null);
check('on a closed host: not taken',
  pickMovedEntry(oldPodcast, { ...newRaw, url: 'https://feeds.rssblue.com/local-bitcoiners' }), null);
check('no last crawl status: not an answer', pickMovedEntry(oldPodcast, { ...newRaw, lastHttpStatus: undefined }), null);
check('a 0 status: not an answer', pickMovedEntry(oldPodcast, { ...newRaw, lastHttpStatus: 0 }), null);
check('a 404 last crawl: not taken', pickMovedEntry(oldPodcast, { ...newRaw, lastHttpStatus: 404 }), null);
check('a 500 last crawl: not taken', pickMovedEntry(oldPodcast, { ...newRaw, lastHttpStatus: 500 }), null);
check('a string id is not an entry', pickMovedEntry(oldPodcast, { ...newRaw, id: '8129640' }), null);
check('no candidate', pickMovedEntry(oldPodcast, null), null);
check('PI answered an empty list (feed: [] reads as undefined)', pickMovedEntry(oldPodcast, undefined), null);

console.log('RENUMBERED_ALBUMS: the table that sends a song\'s sats to a new feed guid');
{
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  const rows = RENUMBERED_ALBUMS;
  const bad = (f) => rows.filter(f).map((r) => r.old);
  check('there are rows', rows.length > 0, true);
  check('every guid is a lower-case UUID', bad((r) => !UUID.test(r.old) || !UUID.test(r.now)), []);
  check('one row per old guid', new Set(rows.map((r) => r.old)).size, rows.length);
  check('no new guid is itself an old one (a chain or a loop)', bad((r) => rows.some((x) => x.old === r.now)), []);
  // An empty artist would make the runtime test (`isRenumberedAlbum`) vacuous.
  check('every row names an artist and an album', bad((r) => !normTitle(r.artist) || !normTitle(r.album)), []);
  check('two rows for one album name one artist',
    bad((r) => rows.some((x) => x.now === r.now && (x.artist !== r.artist || x.album !== r.album))), []);
  // The strongest proof a row can carry, recomputed here and not believed: the
  // spec derives a feed guid as the UUID v5 of the feed's address with no
  // scheme, so a hash that matches says the old guid was made from THAT address.
  const v5 = (name) => {
    const h = createHash('sha1').update(Buffer.from('ead4c236bf5858c6a2c6a6b28d128cb6', 'hex')).update(name).digest().subarray(0, 16);
    h[6] = (h[6] & 0x0f) | 0x50;
    h[8] = (h[8] & 0x3f) | 0x80;
    return h.toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
  };
  // A guid this repo did not compute (the Podcasting 2.0 show's own), so a wrong
  // hash here cannot agree with itself.
  check('the UUID v5 here is the spec\'s', v5('mp3s.nashownotes.com/pc20rss.xml'), '917393e3-1b1e-5cef-ace4-edaa54e1f810');
  check('a row that names an address: its old guid IS that address\'s', bad((r) => r.address && v5(r.address) !== r.old), []);
}

console.log('renumberedAlbum');
{
  const THEM = 'b62cd990-782c-59b2-b894-be436e0d1774';
  check('Homegrown Hits 132, "Rule The World"', renumberedAlbum('e4ce7211-2982-5d6e-a20d-9ddd46bb893b')?.now, THEM);
  check('a show that wrote it in capitals, with a space', renumberedAlbum(' E4CE7211-2982-5D6E-A20D-9DDD46BB893B ')?.now, THEM);
  check('a guid with no row', renumberedAlbum(THEM), null);
  // CityBeach's old guid is his PUBLISHER feed now, and the walk pays the song.
  check('an old guid that still leads to the song has no row', renumberedAlbum('9dd3d9f3-5371-54c5-91e6-c68e157dd1ea'), null);
  // Podcast Index holds no feed under either of its guids.
  check('an album with no live feed has no row', renumberedAlbum('9a586e61-bfa5-5c10-94e3-202ceefc2405'), null);
  check('a property name is not a guid', renumberedAlbum('constructor'), null);
  for (const v of ['', undefined, null]) check(`nothing named (${JSON.stringify(v)})`, renumberedAlbum(v), null);
}

console.log('isRenumberedAlbum: is what Podcast Index answered still that artist\'s album');
{
  const row = renumberedAlbum('e4ce7211-2982-5d6e-a20d-9ddd46bb893b') ?? {};
  const feed = { id: 7814960, podcastGuid: row.now, url: 'https://www.doerfelverse.com/feeds/them.xml', title: 'Them', author: 'The Doerfels', dead: 0 };
  check('the album', isRenumberedAlbum(row, feed), true);
  check('the artist in other capitals', isRenumberedAlbum(row, { ...feed, author: ' the doerfels ' }), true);
  check('the album has a new title: the artist still fits', isRenumberedAlbum(row, { ...feed, title: 'Them (Remastered)' }), true);
  // The copy: somebody's feed that took the guid, the title and every item guid.
  check('a copy under another artist', isRenumberedAlbum(row, { ...feed, id: 9, url: 'https://copy.example/them.xml', author: 'Somebody Else' }), false);
  check('a longer name that only starts the same', isRenumberedAlbum(row, { ...feed, author: 'The Doerfels Tribute' }), false);
  check('no artist to compare', isRenumberedAlbum(row, { ...feed, author: '' }), false);
  check('a record for another guid', isRenumberedAlbum(row, { ...feed, podcastGuid: row.old }), false);
  check('a feed Podcast Index marks dead', isRenumberedAlbum(row, { ...feed, dead: 1 }), false);
  check('a feed on a closed host', isRenumberedAlbum(row, { ...feed, url: 'https://feeds.rssblue.com/them' }), false);
  check('Podcast Index holds nothing (its miss is `feed: []`)', isRenumberedAlbum(row, undefined), false);
  check('and null', isRenumberedAlbum(row, null), false);
}

const problems = importFreeProblems('lib/moved-feeds.ts');
if (problems.length) {
  explainImportFree('lib/moved-feeds.ts', problems);
  failures++;
}

if (failures) {
  console.log(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log('\nall ok');
