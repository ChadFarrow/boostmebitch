// Pins which dock tab a route lights, and the New tab's badge text.
//
// Usage:
//   npm run check:tabs
//
// The dock has five tabs since the Saved pages (Chad, 2026-12-08, mockup B "no
// Library tab"): Home · Music · Podcasts · Live · Up Next. Three of them own more
// than one route — Music is `/music` (New music, For you, Saved), `/demu` and
// `/playlists`; Podcasts is `/podcasts` (For you, Saved) and the old `/new` that
// redirects to it; Up Next keeps the `/listen` URL and its `/queue` redirect — so
// "which tab is lit" is not `pathname.startsWith(href)`. `/favorites` and
// `/downloads` stay as pages and light no tab.
//
// THE NAIVE PREFIX IS THE BUG THIS PINS. A bare `startsWith('/music')` lights
// Music on `/musical`, and `startsWith('/live')` lights Live on `/livestream`. A
// route belongs to a tab only when it IS the tab's root or sits one segment
// under it. `naive()` below is that wrong version, replayed against the same
// vectors: it must FAIL the segment vectors, or the vectors stopped testing the
// rule.
//
// It imports lib/tabs.ts directly via --experimental-strip-types, so this runs
// the shipping function rather than a copy, and lib/tabs.ts must stay
// import-free (asserted at the bottom).
import {
  tabForPath, newBadgeText, tabHref, savedSide, unseenNewCount, nextNewSeen, nextSeenRecord,
  newEpisodeSide, splitNewEpisodeRows, newEpisodesAskableOn,
  detailPathFor, detailTabOf, isShowRoute, landingTabFor, DETAIL_PATHS,
} from '../lib/tabs.ts';
import { countNewEpisodeRows, newEpisodesAskable, paintedNewEpisodeKeys } from '../lib/util.ts';
import { askableArtistGuids, countNewMusicRows, favoriteArtists, paintedNewMusicKeys } from '../lib/new-music.ts';
import { importFreeProblems } from './import-free.mjs';

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) { console.log(`  ok   ${label}`); return; }
  console.error(`  FAIL ${label}${detail ? `\n       ${detail}` : ''}`);
  failures++;
};

// [path, expected tab id or null, is this a segment-boundary vector?]
const PATHS = [
  ['/', 'home', false],
  ['/music', 'music', false],
  ['/music/for-you', 'music', false],
  ['/music/saved', 'music', false],
  ['/musical', null, true],
  ['/demu', 'music', false],
  ['/demu/about', 'music', false],
  ['/demux', null, true],
  ['/playlists', 'music', false],
  ['/playlists/make', 'music', false],
  ['/podcasts', 'podcasts', false],
  ['/podcasts/saved', 'podcasts', false],
  ['/podcastsx', null, true],
  ['/clips', 'podcasts', false],
  ['/clip/abcdefghij', null, false],
  ['/new', 'podcasts', false],
  ['/new/', 'podcasts', false],
  ['/newsletter', null, true],
  ['/settings', null, false],
  ['/settings/wallet', null, false],
  ['/live', 'live', false],
  ['/live/npub1abc', 'live', false],
  ['/livestream', null, true],
  ['/listen', 'upnext', false],
  ['/queue', 'upnext', false],
  ['/music/most-favorited', 'music', false],
  ['/podcasts/most-favorited', 'podcasts', false],
  ['/favorites', null, false],
  ['/downloads', null, false],
  ['/library', null, false],
  ['/npub/npub1abc', null, false],
  ['/stream/naddr1x', null, false],
  // The detail routes (UI review finding 1): a show opened from a tab lights it.
  ['/music/view', 'music', false],
  ['/podcasts/view', 'podcasts', false],
];

console.log('tabForPath — which tab a route lights');
for (const [path, want] of PATHS) {
  const got = tabForPath(path);
  check(`${JSON.stringify(path)} -> ${want}`, got === want, `got ${got}`);
}

// The wrong rule: a bare prefix per root. Kept here so the segment vectors
// keep proving that they test the boundary, not only the happy routes.
function naive(p) {
  if (p === '/') return 'home';
  const roots = [['/music', 'music'], ['/demu', 'music'], ['/playlists', 'music'], ['/podcasts', 'podcasts'], ['/clips', 'podcasts'],
    ['/new', 'podcasts'], ['/live', 'live'], ['/listen', 'upnext'], ['/queue', 'upnext']];
  for (const [root, id] of roots) if (p.startsWith(root)) return id;
  return null;
}
console.log('naive prefix — must fail every segment vector');
for (const [path, want, segment] of PATHS) {
  if (!segment) continue;
  check(`naive(${JSON.stringify(path)}) is wrong`, naive(path) !== want, `naive gave ${naive(path)}`);
}

console.log('newBadgeText — the New tab badge');
const BADGE = [[0, null], [-1, null], [NaN, null], [1, '1'], [99, '99'], [100, '99+']];
for (const [n, want] of BADGE) {
  const got = newBadgeText(n);
  check(`${n} -> ${JSON.stringify(want)}`, got === want, `got ${JSON.stringify(got)}`);
}

// The badge counts what each New list would PAINT, never what is on disk: the
// stored rows, less any the reader dismissed, less any the section hides.
// ✕ and CLEAR remove a row from `rows` AND add its key to `dismissed`; a pass
// that started before the press can write the row back, and the section's
// `keep` filter hides it — so the count must hide it too, or the badge says 1
// over an empty list. The sections also hide rows they cannot clear: NEW
// EPISODES with no favorite Podcast Index has resolved (`id > 0`), and NEW
// MUSIC for an artist no longer followed or found to be a playlist maker. The
// disk keeps those rows until a full pass prunes it, and inside the 60-minute
// throttle, or with no artist left to ask about, no pass runs — so a count of
// the disk stuck on the dock over a page with no row and no control to clear.
console.log('countNewEpisodeRows / countNewMusicRows — the badge counts what the list paints');
const ep = (guid) => ({ guid, feedId: 7, id: 1 });
const SHOWS = { 'show-1': { id: 7 } };
const PENDING = { 'show-1': { id: 0 } };
const EP_COUNTS = [
  ['empty record', { checkedAt: 0, marks: {} }, SHOWS, 0],
  ['3 rows, 1 dismissed', { checkedAt: 1, marks: {}, rows: [ep('a'), ep('b'), ep('c')], dismissed: ['b'] }, SHOWS, 2],
  ['rows absent, dismissed present', { checkedAt: 1, marks: {}, dismissed: ['a'] }, SHOWS, 0],
  ['guid-less row keys on feedId:id', { checkedAt: 1, marks: {}, rows: [{ guid: '', feedId: 7, id: 9 }], dismissed: ['7:9'] }, SHOWS, 0],
  ['3 rows, no favorite left: the section hides', { checkedAt: 1, marks: {}, rows: [ep('a'), ep('b'), ep('c')] }, {}, 0],
  ['3 rows, only favorites not resolved yet (id 0)', { checkedAt: 1, marks: {}, rows: [ep('a'), ep('b'), ep('c')] }, PENDING, 0],
];
for (const [label, record, favs, want] of EP_COUNTS) {
  const got = countNewEpisodeRows(record, favs);
  check(`episodes: ${label} -> ${want}`, got === want, `got ${got}`);
}
check('newEpisodesAskable: a resolved favorite', newEpisodesAskable(SHOWS) === true);
check('newEpisodesAskable: none, or only id 0', newEpisodesAskable({}) === false && newEpisodesAskable(PENDING) === false);

const album = (podcastGuid, publisherGuid = 'pub-1') => ({
  album: { podcastGuid, url: `https://x.test/${podcastGuid}.xml`, title: podcastGuid }, publisherGuid,
});
const PUB1 = [{ podcastGuid: 'pub-1' }];
const MUSIC_COUNTS = [
  ['empty record', { checkedAt: 0, seen: {}, checked: {}, rows: [] }, PUB1, 0],
  ['3 rows, 1 dismissed', { checkedAt: 1, seen: {}, checked: {}, rows: [album('a'), album('b'), album('c')], dismissed: ['guid:b'] }, PUB1, 2],
  ['rows absent', { checkedAt: 1, seen: {}, checked: {} }, PUB1, 0],
  ['2 rows, the artist no longer followed', { checkedAt: 1, seen: {}, checked: {}, rows: [album('a'), album('b')] }, [], 0],
  ['2 rows of a followed artist, 1 of one that is not', { checkedAt: 1, seen: {}, checked: {}, rows: [album('a'), album('b'), album('c', 'pub-2')] }, PUB1, 2],
  ['2 rows, the artist found to be a playlist maker', { checkedAt: 1, seen: {}, checked: {}, rows: [album('a'), album('b')], makers: ['pub-1'] }, PUB1, 0],
];
for (const [label, record, publishers, want] of MUSIC_COUNTS) {
  const got = countNewMusicRows(record, publishers);
  check(`music: ${label} -> ${want}`, got === want, `got ${got}`);
}
const askable = askableArtistGuids([{ podcastGuid: 'pub-1' }, { podcastGuid: 'pub-2' }], ['pub-2']);
check('askableArtistGuids: a playlist maker is not an artist', askable.size === 1 && askable.has('pub-1'), `got ${[...askable]}`);
const fa = favoriteArtists({
  a: { id: 1, podcastGuid: 'show-a', url: 'https://x.test/a.xml', title: 'A', medium: 'podcast' },
  b: { id: 2, podcastGuid: 'pub-b', url: 'https://x.test/b.xml', title: 'B', medium: 'Publisher' },
  c: { id: 3, podcastGuid: '', url: 'https://x.test/c.xml', title: 'C', medium: 'publisher' },
});
check('favoriteArtists: the publishers with a guid, case-blind on medium', fa.length === 1 && fa[0].podcastGuid === 'pub-b', JSON.stringify(fa));

// The badge counts the painted rows New has not SHOWN yet (Chad, 2026-12-07:
// "When I click the new tab can the notification clear?"). Opening New marks
// every painted row seen and leaves the rows; a row found later brings the
// number back, counting only itself. `paintedNew*Keys` must name exactly the
// rows `countNew*Rows` counts, or the badge counts a row the list hides (a
// number New can never clear) or misses one it paints.
console.log('paintedNewEpisodeKeys / paintedNewMusicKeys — the keys of the rows the list paints');
for (const [label, record, favs, want] of EP_COUNTS) {
  const keys = paintedNewEpisodeKeys(record, favs);
  check(`episode keys: ${label} -> ${want}`, keys.length === want && keys.length === countNewEpisodeRows(record, favs), JSON.stringify(keys));
}
check('episode keys are epKey: guid, else feedId:id',
  JSON.stringify(paintedNewEpisodeKeys({ checkedAt: 1, marks: {}, rows: [ep('a'), { guid: '', feedId: 7, id: 9 }] }, SHOWS)) === '["a","7:9"]');
for (const [label, record, publishers, want] of MUSIC_COUNTS) {
  const keys = paintedNewMusicKeys(record, publishers);
  check(`music keys: ${label} -> ${want}`, keys.length === want && keys.length === countNewMusicRows(record, publishers), JSON.stringify(keys));
}
check('music keys are rowKey: the album guid first',
  JSON.stringify(paintedNewMusicKeys({ checkedAt: 1, seen: {}, checked: {}, rows: [album('a')] }, PUB1)) === '["guid:a"]');

console.log('unseenNewCount — the New tab counts only what New has not shown');
const UNSEEN = [
  ['nothing painted', [], ['a'], 0],
  ['2 rows, none seen', ['a', 'b'], [], 2],
  ['2 rows, both seen (New was opened)', ['a', 'b'], ['a', 'b'], 0],
  ['a third row after the look: 1, not 3', ['a', 'b', 'c'], ['a', 'b'], 1],
  ['seen keys of rows already cleared count nothing', ['c'], ['a', 'b'], 1],
];
for (const [label, painted, seen, want] of UNSEEN) {
  const got = unseenNewCount(painted, seen);
  check(`${label} -> ${want}`, got === want, `got ${got}`);
}
// The wrong rule this replaces: a number stored as "how many were seen". A
// cleared row and a new one in the same span leave the count equal, and the
// new row never shows. It must fail the vector below, or it stopped testing.
const byCount = (painted, seenCount) => Math.max(0, painted.length - seenCount);
check('a count of seen rows misses a new row after a clear (the vector bites)',
  byCount(['b', 'c'], 2) === 0 && unseenNewCount(['b', 'c'], ['a', 'b']) === 1);

console.log('nextNewSeen — what New writes while it is open');
const NEXT = [
  ['everything painted is seen: write nothing (no notify loop)', ['a', 'b'], ['a', 'b'], ['a', 'b'], null],
  ['nothing painted: write nothing', ['a'], [], ['a'], null],
  ['first look: every painted row', [], ['a', 'b'], ['a', 'b'], ['a', 'b']],
  ['a new row: added after the old marks', ['a'], ['a', 'b'], ['a', 'b'], ['a', 'b']],
  ['a mark whose row is gone from disk goes with it', ['x', 'a'], ['a', 'b'], ['a', 'b'], ['a', 'b']],
  ['a hidden row on disk keeps its old mark, gets no new one', ['h'], ['a'], ['a', 'h', 'k'], ['h', 'a']],
];
for (const [label, seen, painted, stored, want] of NEXT) {
  const got = nextNewSeen(seen, painted, stored);
  check(label, JSON.stringify(got) === JSON.stringify(want), `got ${JSON.stringify(got)}`);
}

// Each tab clears ONLY its own number (layout B, 2026-12-08): Music › For you
// marks the music rows seen and Podcasts marks the episodes. A write of both
// halves would clear the other tab's badge from a page that never showed it.
console.log('nextSeenRecord — opening one page marks only the rows it paints');
// `painted` is per half; `stored` is every key on disk for that half (painted or
// hidden). Podcasts paints episodes only; For you paints its albums (the music
// half) AND the new tracks of saved albums, whose keys are epKeys and so live in
// the EPISODES half, the half whose stored set holds them.
const SEEN0 = { episodes: ['e1'], music: ['m1'] };
const onlyMusic = nextSeenRecord(SEEN0, { episodes: [], music: ['m1', 'm2'] }, { episodes: ['e1'], music: ['m1', 'm2'] });
check('For you, albums only: adds m2, leaves the episodes as they are',
  JSON.stringify(onlyMusic) === JSON.stringify({ episodes: ['e1'], music: ['m1', 'm2'] }), JSON.stringify(onlyMusic));
const onlyEpisodes = nextSeenRecord(SEEN0, { episodes: ['e1', 'e2'], music: [] }, { episodes: ['e1', 'e2'], music: ['m1'] });
check('Podcasts: adds e2, leaves the music as it is',
  JSON.stringify(onlyEpisodes) === JSON.stringify({ episodes: ['e1', 'e2'], music: ['m1'] }), JSON.stringify(onlyEpisodes));
check('nothing new on that page: write nothing',
  nextSeenRecord(SEEN0, { episodes: [], music: ['m1'] }, { episodes: ['e1'], music: ['m1'] }) === null);
check('unseen music does not make Podcasts write',
  nextSeenRecord(SEEN0, { episodes: ['e1'], music: [] }, { episodes: ['e1'], music: ['m1', 'm9'] }) === null);
const both = nextSeenRecord(SEEN0, { episodes: ['t1'], music: ['m1', 'm2'] }, { episodes: ['e1', 't1'], music: ['m1', 'm2'] });
check('For you with a new track: the track key goes in the episodes half, the album in the music half, in ONE record',
  JSON.stringify(both) === JSON.stringify({ episodes: ['e1', 't1'], music: ['m1', 'm2'] }), JSON.stringify(both));

// THE TWO ORDERS. Stored: podcast episodes p1 p2, a track t1, albums m1. Each
// page's number must reach 0 when it opens and STAY 0 when the other opens —
// "does not come back", not only "does not clear". The trap is the stored list:
// Podcasts must hand over EVERY stored episode key, or nextNewSeen drops t1.
console.log('nextSeenRecord — Podcasts then For you, and For you then Podcasts');
const FAVS2 = {
  p: { id: 11, medium: 'podcast' }, a: { id: 22, medium: 'music' },
};
const ROWS2 = [{ k: 'p1', feedId: 11 }, { k: 'p2', feedId: 11 }, { k: 't1', feedId: 22 }];
const STORED2 = { episodes: ROWS2.map((r) => r.k), music: ['m1'] };
const split2 = splitNewEpisodeRows(ROWS2, FAVS2);
const painted2 = {
  podcasts: { episodes: split2.podcasts.map((r) => r.k), music: [] },
  music: { episodes: split2.music.map((r) => r.k), music: ['m1'] },
};
const numbers = (seen) => ({
  podcasts: unseenNewCount(painted2.podcasts.episodes, seen.episodes),
  music: unseenNewCount(painted2.music.episodes, seen.episodes) + unseenNewCount(['m1'], seen.music),
});
const open = (seen, page) => nextSeenRecord(seen, painted2[page], STORED2) ?? seen;
let seen2 = { episodes: [], music: [] };
check('before any look: Podcasts 2, Music 2 (1 album + 1 track)', JSON.stringify(numbers(seen2)) === JSON.stringify({ podcasts: 2, music: 2 }), JSON.stringify(numbers(seen2)));
seen2 = open(seen2, 'podcasts');
check('Podcasts opens: Podcasts 0, Music stays 2', JSON.stringify(numbers(seen2)) === JSON.stringify({ podcasts: 0, music: 2 }), JSON.stringify(numbers(seen2)));
seen2 = open(seen2, 'music');
check('...then For you: both 0', JSON.stringify(numbers(seen2)) === JSON.stringify({ podcasts: 0, music: 0 }), JSON.stringify(numbers(seen2)));
seen2 = open(seen2, 'podcasts');
check('...and Podcasts again: the Music number does not come back', JSON.stringify(numbers(seen2)) === JSON.stringify({ podcasts: 0, music: 0 }), JSON.stringify(numbers(seen2)));
let seen3 = { episodes: [], music: [] };
seen3 = open(seen3, 'music');
check('For you opens first: Music 0, Podcasts stays 2', JSON.stringify(numbers(seen3)) === JSON.stringify({ podcasts: 2, music: 0 }), JSON.stringify(numbers(seen3)));
seen3 = open(seen3, 'podcasts');
check('...then Podcasts: both 0, the track mark kept', JSON.stringify(numbers(seen3)) === JSON.stringify({ podcasts: 0, music: 0 }) && seen3.episodes.includes('t1'), JSON.stringify(seen3));
const narrow = nextSeenRecord({ episodes: ['t1'], music: [] }, painted2.podcasts, { episodes: split2.podcasts.map((r) => r.k), music: ['m1'] });
check('(the trap, pinned) a stored list of Podcasts rows only would drop the track mark',
  !!narrow && !narrow.episodes.includes('t1'), JSON.stringify(narrow));

// Which page paints a NEW EPISODES row. One rule, keyed on the medium of the
// favorited show the row's feedId names (savedSide): music, musicL and
// publisher are Music › For you; everything else — another medium, no medium,
// no favorite with that id, a favorite not resolved yet (id 0) — stays on
// Podcasts, where it was before the split. No row is in neither half.
console.log('newEpisodeSide / splitNewEpisodeRows — every row on exactly one page');
const FAVS = {
  g1: { id: 1, medium: 'music' }, g2: { id: 2, medium: 'musicL' }, g3: { id: 3, medium: 'publisher' },
  g4: { id: 4, medium: 'podcast' }, g5: { id: 5, medium: 'video' }, g6: { id: 6 }, g7: { id: 0, medium: 'music' },
  g8: { id: 8, medium: ' MUSIC ' },
};
for (const [feedId, want] of [
  [1, 'music'], [2, 'music'], [3, 'music'], [8, 'music'],
  [4, 'podcasts'], [5, 'podcasts'], [6, 'podcasts'], [0, 'podcasts'], [99, 'podcasts'], [undefined, 'podcasts'],
]) check(`feedId ${feedId} -> ${want}`, newEpisodeSide(feedId, FAVS) === want, `got ${newEpisodeSide(feedId, FAVS)}`);
const ROWS = [1, 2, 3, 4, 5, 6, 0, 99, 8, undefined].map((feedId, i) => ({ i, feedId }));
const split = splitNewEpisodeRows(ROWS, FAVS);
check('split: music rows', JSON.stringify(split.music.map((r) => r.i)) === '[0,1,2,8]', JSON.stringify(split.music.map((r) => r.i)));
check('split: podcast rows, order kept', JSON.stringify(split.podcasts.map((r) => r.i)) === '[3,4,5,6,7,9]', JSON.stringify(split.podcasts.map((r) => r.i)));
check('split: every row in exactly one half', split.music.length + split.podcasts.length === ROWS.length
  && new Set([...split.music, ...split.podcasts]).size === ROWS.length);
check('split: no favorites, every row on Podcasts', splitNewEpisodeRows(ROWS, {}).podcasts.length === ROWS.length);

console.log('newEpisodesAskableOn — each page hides when it has nothing to ask about');
for (const [label, favs, podcasts, music] of [
  ['shows and albums', { a: { id: 1, medium: 'podcast' }, b: { id: 2, medium: 'music' } }, true, true],
  ['albums only', { b: { id: 2, medium: 'music' } }, false, true],
  ['shows only', { a: { id: 1, medium: 'podcast' } }, true, false],
  ['a show with no medium', { a: { id: 1 } }, true, false],
  ['an album not resolved yet', { b: { id: 0, medium: 'music' } }, false, false],
  ['a publisher only (an artist feed has no tracks of its own)', { c: { id: 3, medium: 'publisher' } }, false, false],
  ['nothing', {}, false, false],
]) check(`${label}: Podcasts ${podcasts}, Music ${music}`,
  newEpisodesAskableOn(favs, 'podcasts') === podcasts && newEpisodesAskableOn(favs, 'music') === music,
  `got ${newEpisodesAskableOn(favs, 'podcasts')} / ${newEpisodesAskableOn(favs, 'music')}`);

// Offline, Music and Podcasts open their Saved page (Chad, 2026-12-08: "Offline:
// Music and Podcasts open Saved with Downloaded first"): the downloads are there,
// and the service worker keeps both documents. Every other tab keeps its href.
console.log('tabHref — offline, Music and Podcasts open Saved');
for (const [id, online, want] of [
  ['home', true, '/'], ['home', false, '/'],
  ['music', true, '/music'], ['music', false, '/music/saved'],
  ['podcasts', true, '/podcasts'], ['podcasts', false, '/podcasts/saved'],
  ['live', true, '/live'], ['live', false, '/live'],
  ['upnext', true, '/listen'], ['upnext', false, '/listen'],
]) check(`${id} ${online ? 'online' : 'offline'} -> ${want}`, tabHref(id, online) === want, `got ${tabHref(id, online)}`);

// Which Saved page lists a favorite. ONE rule, so each medium lands on exactly
// one page: music, playlists (musicL) and artists (publisher) are Music; every
// other declared medium is Podcasts; no medium is neither, and both pages name
// those in one line rather than guess.
console.log('savedSide — each medium on exactly one Saved page');
for (const [m, want] of [
  ['music', 'music'], ['MUSIC', 'music'], ['musicL', 'music'], ['musicl', 'music'], ['publisher', 'music'], [' Music ', 'music'],
  ['podcast', 'podcasts'], ['video', 'podcasts'], ['film', 'podcasts'], ['audiobook', 'podcasts'],
  ['newsletter', 'podcasts'], ['blog', 'podcasts'], ['podcastL', 'podcasts'], ['somethingnew', 'podcasts'],
  [undefined, 'unknown'], ['', 'unknown'], ['   ', 'unknown'],
]) check(`${JSON.stringify(m)} -> ${want}`, savedSide(m) === want, `got ${savedSide(m)}`);

// Where a hand-off opens its show (UI review finding 1, 2026-12-08): under the
// tab of the page it came from, for Music and Podcasts only. Every other origin
// keeps `/` — Home, Live, /favorites, /downloads, /npub — so Live's
// `/?podcast=` address and the old links do not move. A Saved list's origin
// carries its query; the query must not decide the tab.
console.log('detailPathFor — the route a hand-off opens its show on');
for (const [origin, want] of [
  ['/music', '/music/view'], ['/music/for-you', '/music/view'], ['/music/saved', '/music/view'],
  ['/music/saved?list=albums&split=feeds', '/music/view'], ['/music/most-favorited', '/music/view'],
  ['/demu', '/music/view'], ['/playlists', '/music/view'], ['/music/view', '/music/view'],
  ['/podcasts', '/podcasts/view'], ['/podcasts/saved?list=shows', '/podcasts/view'],
  ['/podcasts/most-favorited', '/podcasts/view'], ['/podcasts/recommended', '/podcasts/view'], ['/new', '/podcasts/view'],
  ['/', '/'], ['/live', '/'], ['/live/npub1abc', '/'], ['/favorites', '/'], ['/favorites?tab=~unknown', '/'],
  ['/downloads', '/'], ['/npub/npub1abc', '/'], ['/stream/naddr1x', '/'], ['/listen', '/'],
  ['/musical', '/'], ['/podcastsx?x=1', '/'], ['', '/'],
]) check(`${JSON.stringify(origin)} -> ${want}`, detailPathFor(origin) === want, `got ${detailPathFor(origin)}`);
for (const [p, want] of [
  ['/music/view', 'music'], ['/podcasts/view', 'podcasts'], ['/', null], ['/music', null],
  ['/music/view/x', null], ['/podcasts/viewer', null],
]) check(`detailTabOf(${JSON.stringify(p)}) -> ${want}`, detailTabOf(p) === want, `got ${detailTabOf(p)}`);
for (const [p, want] of [['/', true], ['/music/view', true], ['/podcasts/view', true], ['/music', false], ['/npub/npub1abc', false]]) {
  check(`isShowRoute(${JSON.stringify(p)}) -> ${want}`, isShowRoute(p) === want, `got ${isShowRoute(p)}`);
}
console.log('landingTabFor — where an old show link that lands on / belongs');
for (const [search, want] of [
  ['?album=g1', 'music'], ['?album=g1&episode=e1&t=90', 'music'],
  ['?podcast=g1', 'podcasts'], ['?podcast=g1&episode=e1&discussion=1', 'podcasts'], ['?feed=123', 'podcasts'],
  // Stays on /: no show, Home's publisher aside, the old ?stream= redirect, and
  // a playlist link (its "saving is off" line is Home's alone, #845).
  ['?playlist=g1', null], ['?playlist=https%3A%2F%2Fx.example%2Ffeed.xml', null], ['?playlist=g1&episode=e1', null],
  ['', null], ['?', null], ['?t=90', null], ['?episode=e1', null], ['?album=', null], ['?podcast=', null],
  ['?publisher=https%3A%2F%2Fx.example%2Fpub.xml', null], ['?podcast=g1&publisher=https%3A%2F%2Fx.example%2Fp', null],
  ['?stream=naddr1x', null], ['?album=g1&stream=naddr1x', null],
]) check(`landingTabFor(${JSON.stringify(search)}) -> ${want}`, landingTabFor(search) === want, `got ${landingTabFor(search)}`);

// Each detail route lights the tab it belongs to, by the one rule.
for (const [tab, path] of Object.entries(DETAIL_PATHS)) {
  check(`${path} lights ${tab}`, tabForPath(path) === tab, `got ${tabForPath(path)}`);
}

console.log('lib/tabs.ts stays import-free');
const problems = importFreeProblems('lib/tabs.ts');
check('no imports plain Node cannot load', problems.length === 0, problems.join('; '));

if (failures) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log('\nall tab checks pass');
