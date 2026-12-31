// Pins the pure half of "a favorited podcast playlist brings its new episodes to
// Podcasts › Following" (lib/util.ts: `playlistsToCheck`, `playlistRefsToAsk`,
// `selectPlaylistEpisodes`, `nextPlaylistMark`, and what `pruneNewRows`,
// `packEarlierRow` and `paintedEarlierRows` do with a row that a playlist brought).
//
// Usage:
//   npm run check:newplaylist
//
// WHY. Podcast Index holds no episode for a feed of <podcast:remoteItem>s, and it
// answers "covered, nothing" for one, so the page said "Nothing new" and no row
// could ever come (2026-12-31, feed 8099723: 29 references, filed as `podcast`).
//
// Each of these fails silently on a screen: a playlist filed as `podcast` that is
// never read, a list that floods the page, an oldest-first list whose new episode
// is never seen, a reference that nobody could ask about counted as seen, and a row
// that the prune takes away because its show is not a favorite.
//
// Every vector is replayed against the `naive*` versions.

import {
  epKey, failedPlaylistMark, FAV_NEW_CAP, isKnownPodcastPlaylist, mergeNewEpisodeRows, nextPlaylistMark,
  notAPlaylistMark, packEarlierRow, paintedEarlierRows, PLAYLIST_FIRST_ASK, PLAYLIST_NEW_ASK, PLAYLIST_NEW_MAX,
  NEW_PLAYLISTS_PER_PASS, PLAYLIST_SEEN_CAP, playlistRefKey, playlistRefsToAsk, playlistsLeftOver, playlistsToCheck, pruneNewRows,
  selectPlaylistEpisodes, triedPlaylistMark,
} from '../lib/util.ts';
import { replayVectors } from './replay-vectors.mjs';

const NOW = Date.UTC(2026, 11, 31);
const nowSec = NOW / 1000;
const DAY = 86_400;
const WEEK = 7 * DAY;
let failures = 0;
const vectors = [];
const section = (s) => console.log(`\n${s}`);
function compare(label, actual, expected) {
  const a = JSON.stringify(actual); const e = JSON.stringify(expected);
  if (a === e) { console.log(`  ok    ${label}`); return; }
  failures += 1;
  console.error(`  FAIL  ${label}\n          expected ${e}\n          actual   ${a}`);
}
const range = (n, f = (i) => i) => Array.from({ length: n }, (_, i) => f(i));
const ref = (n) => ({ feedGuid: 'show', itemGuid: `ep-${n}` });
const key = (n) => `show:ep-${n}`;
/** Episode `n`, `days` old. */
const ep = (n, days, more = {}) => ({
  id: n, guid: `ep-${n}`, feedId: 77, feedTitle: 'A Show', podcastGuid: 'show', title: `ep ${n}`,
  datePublished: nowSec - days * DAY, enclosureUrl: `https://m.example.invalid/${n}.mp3`, ...more,
});
const answers = (list) => Object.fromEntries(list.map((e) => [key(e.id), e]));
const mark = (ns, more = {}) => ({ at: nowSec - 3600, seen: ns.map((n) => playlistRefKey(ref(n))).join('.'), ...more });
const nums = (refs) => refs.map((r) => Number(r.itemGuid.slice(3)));
const titles = (rows) => rows.map((e) => e.title);
/** Which of the references `ns` the mark has as dealt with. */
const seenOf = (m, ns) => ns.filter((n) => (m.seen ?? '').split('.').includes(playlistRefKey(ref(n))));

/** As if the medium that the favorite holds were right. */
const naivePick = (favs) => favs.filter((f) => f.medium === 'podcastL');
/** As if every list were newest first. */
const naiveAsk = (refs, m) => {
  const stop = refs.findIndex((r) => seenOf(m ?? {}, nums([r])).length);
  return refs.slice(0, stop < 0 ? refs.length : stop);
};
/** Every episode that came back. */
const naiveSelect = (asked, a) => asked.map((r) => a[`${r.feedGuid}:${r.itemGuid}`]).filter(Boolean);
/** Everything on the list is seen. */
const naiveMark = (_m, refs) => ({ at: nowSec, seen: refs.map(playlistRefKey).join('.') });

const KINDS = {
  pick: [(f, r) => playlistsToCheck(f, r, nowSec).ask.map((x) => x.podcastGuid), (f) => naivePick(f).map((x) => x.podcastGuid)],
  ask: [(r, m) => nums(playlistRefsToAsk(r, m)), (r, m) => nums(naiveAsk(r, m))],
  select: [(r, a, first) => titles(selectPlaylistEpisodes(r, a, 'list', first, NOW)), (r, a) => titles(naiveSelect(r, a))],
  mark: [(m, refs, asked, a, offered, lost, ns) => {
    const n = nextPlaylistMark(m, refs, asked, a, offered, (e) => !lost.includes(e.id), nowSec);
    return [seenOf(n, ns), Object.values(n.wait ?? {})];
  }, (m, refs, _a, _b, _c, _d, ns) => [seenOf(naiveMark(m, refs), ns), []]],
  prune: [(rows, ids, guids) => titles(pruneNewRows(rows, ids, guids)), (rows, ids) => titles(rows.filter((e) => ids.includes(e.feedId)))],
  paint: [(rows, followed) => titles(paintedEarlierRows(rows, new Set(), new Set(), {}, new Map(followed), NOW)),
    (rows, followed) => titles(rows.filter((e) => new Map(followed).has(e.feedId)))],
};
function check(kind, label, args, expected, { alsoNaive = false } = {}) {
  compare(label, KINDS[kind][0](...args), expected);
  vectors.push({ label, kind, args, alsoNaive });
}
const same = { alsoNaive: true };

section('playlistsToCheck: which favorites are read as a playlist');
const fav = (g, medium, more = {}) => ({ podcastGuid: g, medium, url: `https://${g}.example.invalid/feed.xml`, ...more });
const rec = (more = {}) => ({ marks: {}, seeded: {}, ...more });
check('pick', 'a podcastL', [[fav('a', 'podcastL')], rec()], ['a'], same);
check('pick', 'in the case Podcast Index writes it', [[fav('a', 'podcastl')], rec()], ['a']);
check('pick', 'saved as `podcast`, and its first check brought no episode', [[fav('a', 'podcast')], rec({ seeded: { a: 1 } })], ['a']);
check('pick', 'saved with no medium, the same', [[fav('a')], rec({ seeded: { a: 1 } })], ['a']);
check('pick', 'a show with episodes is never read', [[fav('a', 'podcast')], rec({ seeded: { a: 1 }, marks: { a: 5 } })], [], same);
check('pick', 'a show that was not answered yet is not read', [[fav('a', 'podcast')], rec()], [], same);
check('pick', 'no music playlist, no album, no publisher', [['musicL', 'music', 'publisher', 'videoL'].map((m, i) => fav(`m${i}`, m)), rec({ seeded: { m0: 1, m1: 1, m2: 1, m3: 1 } })], [], same);
check('pick', 'a favorite with no web address cannot be read', [[fav('a', 'podcastL', { url: undefined }), fav('b', 'podcastL', { url: 'javascript:1' })], rec()], []);
check('pick', 'read and found to be something else: not again this week', [[fav('a', 'podcast')], rec({ seeded: { a: 1 }, playlists: { a: notAPlaylistMark(undefined, nowSec - WEEK + 60) } })], [], same);
check('pick', '...and again after it', [[fav('a', 'podcast')], rec({ seeded: { a: 1 }, playlists: { a: notAPlaylistMark(undefined, nowSec - WEEK) } })], ['a']);
check('pick', 'one that was read as a playlist stays one', [[fav('a', 'podcast')], rec({ marks: { a: 5 }, playlists: { a: mark([1]) } })], ['a']);
check('pick', 'the stalest first', [[fav('a', 'podcastL'), fav('b', 'podcastL'), fav('c', 'podcastL')], rec({ playlists: { a: { ...mark([1]), at: 30 }, b: { ...mark([1]), at: 20 } } })], ['c', 'b', 'a']);

section('playlistRefsToAsk: new is "not seen", in any order');
check('ask', 'a first check of a short list asks for all of it', [range(5, ref)], [0, 1, 2, 3, 4], same);
check('ask', 'a first check of a long list asks for both ends', [range(100, ref)], [...range(12), ...range(12, (i) => 88 + i)]);
check('ask', 'added on top', [[9, 1, 2].map(ref), mark([1, 2])], [9], same);
check('ask', 'added at the end (oldest first)', [[1, 2, 9].map(ref), mark([1, 2])], [9]);
check('ask', 'added in the middle', [[1, 9, 2].map(ref), mark([1, 2])], [9]);
check('ask', 'nothing added, nothing asked', [[2, 1].map(ref), mark([1, 2])], [], same);
check('ask', 'a list that was empty at its first check is not on its first check now', [range(30, ref), { at: 1, seen: '' }], range(30), same);
{
  const asked = nums(playlistRefsToAsk(range(200, ref), mark([999])));
  compare('200 new ones: one request, both ends', [asked.length, asked.slice(49, 51)], [PLAYLIST_NEW_ASK, [49, 150]]);
}
compare('the first look is small', PLAYLIST_FIRST_ASK, 24);

section('selectPlaylistEpisodes: what a playlist adds');
const five = [ep(1, 40), ep(2, 3), ep(3, 1), ep(4, 9), ep(5, 200)];
const refs5 = five.map((e) => ref(e.id));
check('select', 'a first check adds the latest one', [refs5, answers(five), true], ['ep 3']);
check('select', '...and none, when the latest is older than 90 days', [[ref(5)], answers(five), true], []);
check('select', 'later: every new one, newest first, also an old one', [refs5, answers(five), false], ['ep 3', 'ep 2', 'ep 4', 'ep 1', 'ep 5']);
check('select', 'no file, no date, a live item, an unknown one: no row', [[1, 2, 3, 4].map(ref), { [key(1)]: ep(1, 1, { enclosureUrl: '' }), [key(2)]: ep(2, 1, { datePublished: undefined }), [key(3)]: ep(3, 1, { liveStatus: 'live' }), [key(4)]: null }, false], []);
{
  const many = range(100, (i) => ep(i, i + 1));
  const rows = selectPlaylistEpisodes(many.map((e) => ref(e.id)), answers(many), 'list', false, NOW);
  compare('a rebuilt list adds 20 at most, the newest', [rows.length, rows[0].title, rows.at(-1).title], [PLAYLIST_NEW_MAX, 'ep 0', 'ep 19']);
  compare('each row names its playlist and keeps its own show', [rows[0].viaPlaylist, rows[0].feedId, rows[0].podcastGuid], ['list', 77, 'show']);
}

section('nextPlaylistMark: only what was really dealt with');
const A = [1, 2, 3];
const R = A.map(ref);
const waiting = (since) => mark([1, 2], { wait: { [playlistRefKey(ref(3))]: since } });
check('mark', 'a first check settles the whole list', [undefined, R, [ref(1)], answers([ep(1, 1)]), [ep(1, 1)], [], A], [[1, 2, 3], []], same);
check('mark', 'a shown one is seen', [mark([1, 2]), R, [ref(3)], answers([ep(3, 1)]), [ep(3, 1)], [], A], [[1, 2, 3], []], same);
check('mark', 'one that nobody could be asked about is not', [mark([1, 2]), R, [ref(3)], {}, [], [], A], [[1, 2], []]);
check('mark', 'one that Podcast Index does not hold yet waits', [mark([1, 2]), R, [ref(3)], { [key(3)]: null }, [], [], A], [[1, 2], [nowSec]]);
check('mark', '...keeps the day its wait began', [waiting(nowSec - DAY), R, [ref(3)], { [key(3)]: null }, [], [], A], [[1, 2], [nowSec - DAY]]);
check('mark', '...and is given up after a week', [waiting(nowSec - WEEK), R, [ref(3)], { [key(3)]: null }, [], [], A], [[1, 2, 3], []], same);
check('mark', 'one that the full page had no room for comes again', [mark([1, 2]), R, [ref(3)], answers([ep(3, 1)]), [ep(3, 1)], [3], A], [[1, 2], []]);
check('mark', 'a list that comes back short forgets nothing', [mark([1, 2, 3]), [ref(1)], [], {}, [], [], A], [[1, 2, 3], []]);
{
  const m = nextPlaylistMark(mark(range(PLAYLIST_SEEN_CAP)), [ref(9_999_999)], [], {}, [], () => true, nowSec);
  compare('the memory has a ceiling, and the list itself comes first', [m.seen.split('.').length, seenOf(m, [9_999_999]).length], [PLAYLIST_SEEN_CAP, 1]);
}
{
  // Two passes: 200 references arrive at once. Never a second wave.
  const all = range(203, ref); const before = mark([0, 1, 2]);
  const m1 = nextPlaylistMark(before, all, playlistRefsToAsk(all, before), answers(range(203, (i) => ep(i, i + 1))), [], () => true, nowSec);
  compare('200 at once: the next pass has nothing left to ask', playlistRefsToAsk(all, m1).length, 0);
}

section('a feed that does not answer');
compare('a known playlist: nothing is seen, no wait, and the others go first next time', failedPlaylistMark('podcast', mark([1]), nowSec), { seen: mark([1]).seen, at: nowSec });
compare('one with the right medium too, and its next check is still a first one', failedPlaylistMark('podcastL', undefined, nowSec), { at: nowSec });
compare('Podcast Index did not answer: that is no failure of the feed\'s host', triedPlaylistMark({ at: 1, fails: 1 }, nowSec), { at: nowSec });
compare('...and what waits goes on waiting', triedPlaylistMark(mark([1], { wait: { x: 5 } }), nowSec).wait, { x: 5 });
{
  const down = rec({ seeded: { a: 1 }, playlists: { a: { at: 1, fails: 2, next: nowSec + 60 } } });
  const of = (r, force) => { const { ask, waiting } = playlistsToCheck([fav('a', 'podcast')], r, nowSec, force); return [ask.length, waiting.length]; };
  compare('while it waits it is "could not check", and a press asks it', [of(down), of(down, true)], [[0, 1], [1, 0]]);
  compare('one that is no playlist is neither, also after a press', of(rec({ seeded: { a: 1 }, playlists: { a: notAPlaylistMark(undefined, nowSec) } }), true), [0, 0]);
}
{
  const many = range(NEW_PLAYLISTS_PER_PASS + 3, (i) => fav(`p${i}`, 'podcastL'));
  const left = (r) => playlistsLeftOver(playlistsToCheck(many, r, nowSec).ask, r.playlists, nowSec, 900);
  const read = (n) => rec({ playlists: Object.fromEntries(many.slice(0, n).map((f) => [f.podcastGuid, { ...mark([1]), at: nowSec - 60 }])) });
  compare('15 playlists: 3 left, and none after the second press', [left(read(0)), left(read(12)), left(read(15))], [3, 0, 0]);
}
compare('one that may be a show: tried again, then less often, a week at most',
  range(6).reduce((l) => [...l, failedPlaylistMark('podcast', l.at(-1), nowSec)], []).map((m) => (m.next ? m.next - nowSec : 0)),
  [0, 3600, 14_400, 57_600, 230_400, WEEK]);
compare('a playlist that is something else for a day keeps what it knows', notAPlaylistMark(mark([1]), nowSec).seen, mark([1]).seen);
compare('known by its medium, or because it was read', [isKnownPodcastPlaylist('PodcastL'), isKnownPodcastPlaylist('podcast', mark([])), isKnownPodcastPlaylist('podcast', { at: 1 })], [true, true, false]);

section('the row lives as long as its playlist');
const via = (e, g = 'list') => ({ ...e, viaPlaylist: g });
check('prune', 'its show is not a favorite, its playlist is', [[via(ep(1, 1))], [5], ['list']], ['ep 1']);
check('prune', 'neither is', [[via(ep(1, 1))], [5], ['other']], [], same);
check('prune', 'a plain row of an unfavorited show still goes', [[ep(1, 1)], [5], ['list']], [], same);
check('paint', 'cleared, it stands in EARLIER', [[via(ep(1, 1))], [[5, 'list']]], ['ep 1']);
check('paint', 'not after its playlist was removed', [[via(ep(1, 1))], [[5, 'other']]], [], same);
{
  const kept = packEarlierRow(via(ep(1, 1)), true);
  compare('EARLIER keeps the names, because no favorite has them', [kept.viaPlaylist, kept.podcastGuid, kept.feedTitle], ['list', 'show', 'A Show']);
}
compare('a followed show\'s own row takes the place of the playlist\'s', mergeNewEpisodeRows([via(ep(1, 1))], [ep(1, 1)]).map((e) => e.viaPlaylist ?? 'own'), ['own']);
compare('one episode, one key', epKey(via(ep(1, 1))), epKey(ep(1, 1)));
compare('the page\'s own cap is above one playlist\'s', FAV_NEW_CAP > PLAYLIST_NEW_MAX, true);

section('the naive versions');
replayVectors({
  vectors,
  invoke: (which, v) => {
    try { return JSON.stringify(KINDS[v.kind][which === 'real' ? 0 : 1](...v.args)); } catch (e) { return `threw ${e.message}`; }
  },
  fail: (msg) => { failures += 1; console.error(`  FAIL  ${msg}`); },
});

if (failures) { console.error(`\n${failures} new-playlist check(s) FAILED.`); process.exit(1); }
console.log('\nAll new-playlist checks passed.');
