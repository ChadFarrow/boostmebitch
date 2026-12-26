// Pins the four pure decisions the listen queue rests on.
//
// Usage:
//   npm run check:queue
//
// Run it after ANY edit to the queue helpers in lib/util.ts.
//
// WHY THIS EARNS A CHECK SCRIPT. The queue is a list somebody assembled by
// hand, it persists per npub, and every one of these fails SILENTLY.
//
// `epKey` is the identity of a queued item. It decides which row a Remove press
// takes, which row `queueIndexOf` matches, and whether an add is a duplicate.
// It shipped as `e.guid ?? …`, and `??` falls through only on null and
// undefined — so a feed publishing `<guid></guid>` gave every one of its
// episodes the key `''`. `extractText` in lib/pi.ts returns undefined for a
// MISSING or self-closing tag and an empty string for an empty one, which it
// trims; PI's JSON carries `""` the same way. The failure is the queue removing
// or jumping to the wrong episode, on feeds this app already parses.
//
// `trimForQueue` is a DENYLIST, and that is the whole decision. The two large
// fields the queue never renders come out; everything else stays. An allowlist
// looks tidier and is wrong in one direction that matters: it drops whatever is
// added to `Episode` next, and the fields most likely to be added here are
// money. Losing prose costs a refetch. Losing `valueTimeSplits` streams a music
// show to the show instead of to each artist, invisibly, days after the queue
// was built.
//
// `queueShowFor` is the container rule. A `musicL` playlist lists tracks living
// in hundreds of other feeds, and `<EpisodeList>` renders those containers — so
// the feed you were looking at is not always the show you queued. It refuses
// NARROWLY, the same shape as `payableValue`: the item AND the container must
// each declare a `podcastGuid`, and they must disagree. And when it does
// refuse, the curator's own facts (`nostrNpubs`, `funding`, …) go with it.
//
// `nextPlayableIndexBy` is the walk `stepTo` and both halves of
// `<TransportControls>` share. If they disagree, ⏭ draws enabled over a step
// that refuses to move, or disabled over one that would — which is exactly the
// bug PR #132's own browser pass found on the last chapter of a queued episode.
//
// So all four live in lib/util.ts, whose only import is type-only, and this
// script imports the REAL module under `--experimental-strip-types`. A
// reimplemented copy here would stay green while the shipping code drifted.
// (It deliberately does NOT run `importFreeProblems`: that scan rejects
// type-only relative imports, and lib/util.ts has one. `check:vts` imports this
// same module on the same terms.)
//
// EVERY VECTOR IS A RECORDED CALL, NOT A BARE ASSERTION. The `naive*` functions
// at the foot are the obvious wrong versions, and the whole list is replayed
// against them, because a vector that passes the moment it is written has
// proved nothing. Three of the four naives are not inventions: `naiveKey` is
// the `??` that shipped, `naiveShow` is the pass-through that shipped, and
// `naiveTrim` is the allowlist the denylist comment argues against. Exemptions
// are named one at a time with `alsoNaive: true` — the must-still-work half,
// where over-blocking would be its own regression.

//
// THE PLAY HISTORY rides on the same module and the same reasons (2026-10-01).
// `listenStep` decides what counts as a minute of listening, so a seek or a
// resume deep into an episode cannot put a sampled episode in the history.
// `addToHistory` is a LOG, the opposite of the queue: at the cap the OLDEST
// entry goes, and a re-listen moves to the top. Its naive is the queue's own
// rule copied across, which is the mistake the shared `epKey` invites.
// `boostedOnDevice` draws "⚡ N boosted" beside a BOOST button, so it counts
// only the sats that SETTLED — the boost log keeps a boost whose every leg
// failed — and it reports an unanswered leg, because a mark that says
// "nothing sent" over sats a wallet may have paid invites the double payment
// invariant 11 exists to stop.

//
// THE FAVORITES SHUFFLE rides here too (2026-11-12), because it is a second list
// of the queue's own `QueueItem`s and fails the same silent ways. `shuffleOrder`
// is Fisher-Yates on a COPY: the naive is the `sort(() => random() - 0.5)`
// everyone writes first, which is biased and sorts the caller's array in place —
// the favorites page's own rows. `insertShuffled` places the tracks that load
// after the first one has started, and must never put one at or before the
// track playing now, where it would never be reached. `shuffleIndexOf` is the
// shuffle's `queueIndexOf`, matched by `epKey`, so `<guid></guid>` cannot
// collide. `shuffleTrackFor` is the money half: the stored record's value block
// goes (the player reads the payee from the track's own feed), and the show is
// an ALLOWLIST, so nothing a favorite or a cached record carries can ride onto
// the show that streams are keyed and boost notes are written from.
//
// `isPlayingRow` (2026-11-14) says which row of ONE feed's list is playing, for
// `stepTo`, ⏭, the row tint and the album panel. It matches `id`, then the guid
// inside the same feed: a shuffled favorite's id is not its album row's, and a
// copy feed repeats the original's guids. Its two naives are the id-only match
// that shipped and the guid-alone match that pays the copy.
//
// `playingShowList` and `keepPlayingShowList` (2026-11-28) say WHICH list of one
// show's rows ⏮, ⏭ and the end of a track walk: the playing show's, never the
// list opened last. Their naive is the code that shipped: walk `episodeQueue`,
// keep nothing.

import {
  addToHistory,
  advanceBeforeEnd,
  albumHoldsCurrent,
  coverStartSeeks,
  isPlaylistMedium,
  HIDDEN_ADVANCE_LEAD_SEC,
  albumShuffleTracks,
  boostedOnDevice,
  epKey,
  LISTEN_QUEUE_CAP,
  listenStep,
  nextPlayableIndexBy, moveRow, queueNextPlace,
  PLAY_HISTORY_CAP,
  playsAsTracks,
  queueShowFor,
  insertShuffled,
  shuffleIndexOf,
  shuffleOrder,
  shuffleTrackFor,
  episodeFromFavorite,
  fnvHash,
  isPlayingRow,
  isShuffleableTrack,
  keepPlayingShowList,
  playingShowList,
  listKey,
  nextPlayableIndexRepeating,
  playlistShuffleTracks,
  playingRowIndex,
  sameCurrentTrack,
  trimForQueue,
  readLiveRefresh,
  LIVE_REFRESH_WINDOW_MS,
  LIVE_LAST_WINDOW_MS,
  linkStartSec,
  isMomentLink,
  packPlayList,
  PLAY_LIST_CAP,
  playListOf,
  readPlayList,
  restorePlayList,
  queuePlace, queueRowKey,
} from '../lib/util.ts';
import { readFileSync } from 'node:fs';
import { replayVectors } from './replay-vectors.mjs';

let failures = 0;
const vectors = [];

function compare(label, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) { console.log(`  ok    ${label}`); return; }
  failures += 1;
  console.error(`  FAIL  ${label}\n          expected ${e}\n          actual   ${a}`);
}

function section(name) { console.log(`\n${name}`); }

/** An epKey vector. `alsoNaive` marks a must-still-work input. */
function checkKey(label, ep, expected, { alsoNaive = false } = {}) {
  compare(label, epKey(ep), expected);
  vectors.push({ label, kind: 'key', args: [ep], alsoNaive });
}

/** A trimForQueue vector: assert on the KEYS that survive, sorted. */
function checkTrim(label, ep, expected, { alsoNaive = false } = {}) {
  compare(label, Object.keys(trimForQueue(ep)).sort(), expected);
  vectors.push({ label, kind: 'trim', args: [ep], alsoNaive });
}

/** A queueShowFor vector: assert on the fields the container rule governs. */
function checkShow(label, args, expected, { alsoNaive = false } = {}) {
  const p = queueShowFor(...args);
  compare(label, { guid: p.podcastGuid, title: p.title, value: !!p.value }, expected);
  vectors.push({ label, kind: 'show', args, alsoNaive });
}

/** The id the recorded show carries: what SHOW opens and `feedID` names. */
function checkShowId(label, args, expected, { alsoNaive = false } = {}) {
  compare(label, queueShowFor(...args).id, expected);
  vectors.push({ label, kind: 'showId', args, alsoNaive });
}

/** Which of the container's OWN facts survive onto the recorded show. */
const CURATOR_FACTS = ['author', 'description', 'funding', 'itunesId', 'nostrNpubs', 'podroll'];
const carriedFacts = (p) => CURATOR_FACTS.filter((k) => p[k] !== undefined);
function checkCarried(label, args, expected, { alsoNaive = false } = {}) {
  compare(label, carriedFacts(queueShowFor(...args)), expected);
  vectors.push({ label, kind: 'carried', args, alsoNaive });
}

/** Does the RECORDED show make the item behave as a track? */
function checkPlays(label, args, expected, { alsoNaive = false } = {}) {
  compare(label, playsAsTracks(queueShowFor(...args)), expected);
  vectors.push({ label, kind: 'plays', args, alsoNaive });
}

/** A nextPlayableIndexBy vector. */
function checkWalk(label, args, expected, { alsoNaive = false } = {}) {
  compare(label, nextPlayableIndexBy(...args), expected);
  vectors.push({ label, kind: 'walk', args, alsoNaive });
}

/** A listenStep vector: how many seconds one store tick counts as listened. */
function checkStep(label, args, expected, { alsoNaive = false } = {}) {
  compare(label, listenStep(...args), expected);
  vectors.push({ label, kind: 'step', args, alsoNaive });
}

/** The history as `key@at`, newest first — the order IS what the page draws. */
const historyShape = (list) => list.map((h) => `${epKey(h.episode)}@${h.at}`);
function checkHistory(label, args, expected, { alsoNaive = false } = {}) {
  compare(label, historyShape(addToHistory(...args)), expected);
  vectors.push({ label, kind: 'history', args, alsoNaive });
}

/** A boostedOnDevice vector. */
function checkBoosted(label, args, expected, { alsoNaive = false } = {}) {
  compare(label, boostedOnDevice(...args), expected);
  vectors.push({ label, kind: 'boosted', args, alsoNaive });
}

// ---------------------------------------------------------------------------
section('epKey: the guid when there is one, and a feed-scoped id when there is not');
// ---------------------------------------------------------------------------
checkKey('a real guid is the key', { guid: 'ep-abc', feedId: 41504, id: 9 }, 'ep-abc', { alsoNaive: true });
checkKey('no guid falls back to feed:id', { feedId: 41504, id: 9 }, '41504:9', { alsoNaive: true });
checkKey('an explicit undefined guid falls back', { guid: undefined, feedId: 7, id: 1 }, '7:1', { alsoNaive: true });

// THE ONE THIS SCRIPT EXISTS FOR. `<guid></guid>` reaches Episode as '', and
// `??` keeps it — so two different episodes of the same feed collided on ''.
checkKey('an EMPTY guid falls back rather than becoming the key', { guid: '', feedId: 41504, id: 9 }, '41504:9');
checkKey('a second empty-guid episode gets a DIFFERENT key', { guid: '', feedId: 41504, id: 10 }, '41504:10');
checkKey('an empty guid on another feed does not collide either', { guid: '', feedId: 99, id: 9 }, '99:9');

// ---------------------------------------------------------------------------
section('queuePlace: an item of Up Next is the pair of its show and its episode');
// ---------------------------------------------------------------------------
{
  const row = (guid, feedId, podcastGuid, show = {}) => ({ episode: { id: 1, guid, feedId, ...(podcastGuid ? { podcastGuid } : {}) }, podcast: { id: feedId, title: 's', ...show } });
  const at = (queue, r) => queuePlace(queue, r.episode, r.podcast);
  const one = row('1', 10, 'show-a');
  const other = row('1', 20, 'show-b');
  compare('two shows with the same <guid>: the second is not queued yet', at([one], other), -1);
  compare('...and each finds its own row', [at([one, other], one), at([one, other], other)], [0, 1]);
  compare('...with a key of its own', new Set([one, other].map(queueRowKey)).size, 2);
  compare('the show in another letter case is the same show', at([one], row('1', 10, 'SHOW-A')), 0);
  compare('a record that does not know its show is the same item', [at([one], row('1', 10)), at([row('1', 10)], one)], [0, 0]);
  compare('...but the row of the same show comes first', at([row('1', 99), one], one), 1);
  compare('the show a row was queued under names it too', at([row('1', 10, undefined, { podcastGuid: 'show-a' })], one), 0);
  compare('a playlist is not the show of its track', at([one], row('1', 30, undefined, { podcastGuid: 'list', medium: 'musicL' })), 0);
  compare('no guid: the feed and the id', [at([{ episode: { id: 9, feedId: 5, guid: '' }, podcast: { id: 5 } }], { episode: { id: 9, feedId: 5 }, podcast: { id: 5 } }), at([{ episode: { id: 9, feedId: 5, guid: '' }, podcast: { id: 5 } }], { episode: { id: 8, feedId: 5, guid: '' }, podcast: { id: 5 } })], [0, -1]);
  compare('an empty queue', at([], one), -1);
  // A cut in storage deleted what two joined devices held past 50 (docs/storage.md).
  const src = readFileSync(new URL('../lib/storage.ts', import.meta.url), 'utf8');
  const body = src.slice(src.indexOf('\n  listenQueue: {'), src.indexOf('\n  playHistory: {'));
  compare('storage never cuts the queue', [body.length > 500, /\.slice\(|LISTEN_QUEUE_CAP/.test(body)], [true, false]);
}

// ---------------------------------------------------------------------------
section('queueNextPlace: "Play next" is under the item in the player, "Move to top" at the top (#1064)');
// ---------------------------------------------------------------------------
{
  /** The rows after the press on `k`, with `playing` in the player. */
  const press = (rows, k, playing) => { const i = rows.indexOf(k); const at = rows.indexOf(playing); const to = queueNextPlace(i, at); if (to === null) return null; const top = at < 0 ? rows : moveRow(rows, at, 0); return moveRow(top, top.indexOf(k), to).join(''); };
  const Q = ['a', 'b', 'c', 'd'];
  compare('the last one, while the first plays', press(Q, 'd', 'a'), 'adbc');
  compare('nothing of the queue plays: the top', press(Q, 'd', 'x'), 'dabc');
  compare('the item in the player is in the middle: from below, and from above', [press(Q, 'd', 'b'), press(Q, 'a', 'b'), press(Q, 'a', 'c')], ['bdac', 'bacd', 'cabd']);
  compare('...and the one directly under it is not next yet: its start would put the rows above it in between', press(Q, 'c', 'b'), 'bcad');
  compare('there already, the item itself, the top one with nothing playing: off', [press(Q, 'b', 'a'), press(Q, 'a', 'a'), press(Q, 'a', 'x'), queueNextPlace(-1, 0)], [null, null, null, null]);
  compare('moveRow changes no list it was given', [moveRow(Q, 2, 0).join(''), Q.join('')], ['cabd', 'abcd']);
}

// ---------------------------------------------------------------------------
section('trimForQueue: a denylist — the two big fields go, everything else stays');
// ---------------------------------------------------------------------------
const FULL = {
  guid: 'ep-1', id: 1, feedId: 41504, title: 'A track', enclosureUrl: 'https://x/1.mp3',
  description: 'a long description', contentEncoded: '<p>even longer</p>',
  value: { model: { type: 'lightning' }, recipients: [] },
  valueTimeSplits: [{ startTime: 10, duration: 5 }],
  image: 'https://x/a.png', duration: 120, datePublished: 1,
};
checkTrim('description and contentEncoded come out; both value fields stay', FULL, [
  'datePublished', 'duration', 'enclosureUrl', 'feedId', 'guid', 'id', 'image',
  'title', 'value', 'valueTimeSplits',
]);
checkTrim('an episode with neither big field is unchanged',
  { guid: 'ep-2', id: 2, feedId: 1, title: 'B', enclosureUrl: 'https://x/2.mp3' },
  ['enclosureUrl', 'feedId', 'guid', 'id', 'title'], { alsoNaive: true });

// THE DENYLIST PROPERTY. A field nobody has written yet must survive, because
// the next one added to `Episode` is as likely to be money as prose.
checkTrim('a field this script has never heard of SURVIVES', { ...FULL, someFutureMoneyField: 1 }, [
  'datePublished', 'duration', 'enclosureUrl', 'feedId', 'guid', 'id', 'image',
  'someFutureMoneyField', 'title', 'value', 'valueTimeSplits',
]);

// ---------------------------------------------------------------------------
section('queueShowFor: the container is not always the show');
// ---------------------------------------------------------------------------
const ALBUM = { id: 100, podcastGuid: 'album-guid', title: 'The Album', value: { model: {}, recipients: [] } };
const PLAYLIST = { id: 200, podcastGuid: 'playlist-guid', title: "Curator's Playlist", value: { model: {}, recipients: [] } };

checkShow('a feed that IS the parent is kept whole',
  [{ guid: 'e1', id: 1, feedId: 100, podcastGuid: 'album-guid' }, ALBUM],
  { guid: 'album-guid', title: 'The Album', value: true }, { alsoNaive: true });
checkShow('an item with no guid of its own keeps the container',
  [{ guid: 'e2', id: 2, feedId: 100 }, ALBUM],
  { guid: 'album-guid', title: 'The Album', value: true }, { alsoNaive: true });

// The SHOW without a guid is the other half of "narrowly". `payableValue`
// refuses only when BOTH guids are present and disagree, so a feed publishing
// no `<podcast:guid>` pays its own episodes — and the queue rewrote them anyway:
// `url`, `value`, title and art cleared on the show's OWN episode, because
// `!!podcast.podcastGuid` made "is the parent" false. Written against that code
// first; both fail there.
const GUIDLESS = { id: 300, title: 'A Show With No Guid', value: { model: {}, recipients: [] } };
checkShow('a show with no guid keeps its own episode whole',
  [{ guid: 'g1', id: 31, feedId: 300 }, GUIDLESS],
  { guid: undefined, title: 'A Show With No Guid', value: true }, { alsoNaive: true });
checkShow('...even when the episode names a guid the show does not',
  [{ guid: 'g2', id: 32, feedId: 300, podcastGuid: 'episode-says-this', title: 'Ep 32' }, GUIDLESS],
  { guid: undefined, title: 'A Show With No Guid', value: true }, { alsoNaive: true });

// The refusal: both guids present and disagreeing.
checkShow('a playlist track records ITS OWN feed, not the curator\'s',
  [{ guid: 'e3', id: 3, feedId: 777, podcastGuid: 'track-album-guid', feedTitle: 'Real Album' }, PLAYLIST],
  { guid: 'track-album-guid', title: 'Real Album', value: false });
checkShow('with no feedTitle it falls back to the track title, never the playlist\'s',
  [{ guid: 'e4', id: 4, feedId: 778, podcastGuid: 'other-guid', title: 'Just The Track' }, PLAYLIST],
  { guid: 'other-guid', title: 'Just The Track', value: false });

// The recorded show's ID. `ownShowOf` took `episode.feedId ?? podcast.id`, and
// until 2026-12-10 the playlist route stamped the PLAYLIST's id on every row
// it built itself (66 of 67 on Lightning Thrashes, id 7072339): the album went
// into the queue and history under the playlist's id, beside the album's guid
// and title, so a boost from the player named the playlist in `feedID`. Such a
// row's id is `-fnvHash(feedGuid:itemGuid)`, which only that route builds.
const THRASHES = { id: 7072339, podcastGuid: '287e27fa-adc5-4762-956f-0282bba5ed77', title: 'Lightning Thrashes 001-060', medium: 'musicl' };
const THRASH_ALBUM = 'c73b1a23-1c28-5edb-94c3-10d1745d0877';
const THRASH_ITEM = 'b1f0e9f3-1d0c-4c2e-9d65-3a4c1f9e7a01';
checkShowId('a playlist-database track queued from its playlist records no id, never the playlist\'s',
  [{ guid: THRASH_ITEM, id: -fnvHash(`${THRASH_ALBUM}:${THRASH_ITEM}`), feedId: 7072339, podcastGuid: THRASH_ALBUM, title: 'Track' }, THRASHES], 0);
checkShowId('a row naming the playlist\'s id under its own guid records no id, whatever its row id',
  [{ guid: THRASH_ITEM, id: 41872391, feedId: 7072339, podcastGuid: THRASH_ALBUM, title: 'Track' }, THRASHES], 0);
checkShowId('a row the fixed route built (feed id 0) records 0',
  [{ guid: THRASH_ITEM, id: -fnvHash(`${THRASH_ALBUM}:${THRASH_ITEM}`), feedId: 0, podcastGuid: THRASH_ALBUM, title: 'Track' }, THRASHES], 0, { alsoNaive: true });
checkShowId('a track Podcast Index resolved records its own album\'s id',
  [{ guid: THRASH_ITEM, id: 41872391, feedId: 6589127, podcastGuid: THRASH_ALBUM, title: 'Track' }, THRASHES], 6589127, { alsoNaive: true });
checkShowId('an album\'s own track records the album',
  [{ guid: 'e1', id: 1, feedId: 100, podcastGuid: 'album-guid' }, ALBUM], 100, { alsoNaive: true });

// The rewrite must drop EVERY fact about the curator, not just the ones the
// Up Next row draws. `noteNpubs` p-tags `podcast.nostrNpubs` on the boost note
// — a permanent kind:1 naming the curator for a boost on somebody else's song —
// and `funding` put the curator's SUPPORT link under the track.
const CURATED = { ...PLAYLIST, nostrNpubs: ['npub1curator'], funding: [{ url: 'https://curator.example/support', text: 'Support' }],
  podroll: [{ feedGuid: 'x' }], author: 'The Curator', description: 'A playlist', itunesId: 99 };
checkCarried('a playlist track carries none of the curator\'s facts',
  [{ guid: 'e5', id: 5, feedId: 779, podcastGuid: 'track-album-guid', feedTitle: 'Real Album' }, CURATED], []);
checkCarried('the parent feed keeps its own',
  [{ guid: 'e6', id: 6, feedId: 200, podcastGuid: 'playlist-guid' }, CURATED],
  ['author', 'description', 'funding', 'itunesId', 'nostrNpubs', 'podroll'], { alsoNaive: true });

// A track keeps being a TRACK when its container is swapped out. Measured
// 2026-09-19 through /api/search: "Homegrown Hits Music Playlist" is feed
// 7443404, guid 8aad8bd9-…, `musicL`, and every row names another feed. With
// `medium: undefined` on the recorded show, `playsAsTracks` answered false:
// the song became RESUMABLE (#414 writes `bmb:resume` for it and brings it back
// mid-song), did not auto-advance as a track, and streamed labelled as the
// show (`streamAction` → 'stream'). A `podcastL` row must stay an episode.
const MUSIC_PLAYLIST = { id: 7443404, podcastGuid: '8aad8bd9-0eac-4bfe-b290-6c73f7148155', title: 'Homegrown Hits Music Playlist', medium: 'musicL' };
const PODCAST_PLAYLIST = { id: 201, podcastGuid: 'podcast-playlist-guid', title: 'A Podcast Playlist', medium: 'podcastL' };
const MUSIC_ALBUM = { id: 101, podcastGuid: 'album-guid', title: 'The Album', medium: 'music' };
checkPlays('a musicL track from another feed is still a track',
  [{ guid: 't1', id: 11, feedId: 555, podcastGuid: 'track-album-guid', feedTitle: 'Real Album' }, MUSIC_PLAYLIST], true);
checkPlays('an album track is a track', [{ guid: 't2', id: 12, feedId: 101, podcastGuid: 'album-guid' }, MUSIC_ALBUM], true,
  { alsoNaive: true });
checkPlays('a musicL row with no guid of its own keeps the container, and is a track',
  [{ guid: 't3', id: 13, feedId: 7443404 }, MUSIC_PLAYLIST], true, { alsoNaive: true });
// Must-still-work: a podcast playlist is a list of EPISODES (docs/feeds.md).
checkPlays('a podcastL episode from another feed stays an episode',
  [{ guid: 'p1', id: 21, feedId: 556, podcastGuid: 'some-show-guid', feedTitle: 'Some Show' }, PODCAST_PLAYLIST], false,
  { alsoNaive: true });

// ---------------------------------------------------------------------------
section('nextPlayableIndexBy: the walk that skips rows which would play silence');
// ---------------------------------------------------------------------------
const row = (x) => x;
const Q = [
  { enclosureUrl: 'https://x/0.mp3' },
  { enclosureUrl: '' },                       // an unresolved <podcast:remoteItem>
  { enclosureUrl: 'https://x/2.mp3', unresolved: true },
  { enclosureUrl: 'https://x/3.mp3' },
];
checkWalk('forward from 0 skips both dead rows', [Q, 0, 1, row], 3);
checkWalk('back from 3 skips them too', [Q, 3, -1, row], 0);
// The three boundary answers below are must-still-work: plain arithmetic
// reaches -1 there too, and it must. Over-blocking an end-of-queue step would
// be its own regression — it is what draws ⏭ disabled over a move that works.
checkWalk('no playable row ahead answers -1, never the length', [Q, 3, 1, row], -1, { alsoNaive: true });
checkWalk('no playable row behind answers -1', [Q, 0, -1, row], -1, { alsoNaive: true });
checkWalk('a clean queue steps by one', [[Q[0], Q[3]], 0, 1, row], 1, { alsoNaive: true });
checkWalk('an empty queue answers -1', [[], 0, 1, row], -1, { alsoNaive: true });
// `passOver` — the listener's ⏮/⏭ walking past a file this tab knows is dead
// (review of the merged #541/#545/#547, 2026-11-14). ⏮ from the track after a
// dead one landed on it, and the skip carried the listener forward again.
const G = [
  { enclosureUrl: 'https://x/c.mp3' },
  { enclosureUrl: 'https://x/d-gone.mp3' },
  { enclosureUrl: 'https://x/e.mp3' },
];
const gone = (e) => /gone/.test(e.enclosureUrl);
checkWalk('⏮ walks past a dead file to the track before it', [G, 2, -1, row, gone], 0);
checkWalk('⏭ walks past it too', [G, 0, 1, row, gone], 2);
checkWalk('only dead files ahead answers -1, so ⏭ draws disabled', [G.slice(0, 2), 0, 1, row, gone], -1);
// Must-still-work: with nothing to pass over it is the plain walk.
checkWalk('passOver answering false changes nothing', [G, 0, 1, row, () => false], 1, { alsoNaive: true });

// ---------------------------------------------------------------------------
section('listenStep: a minute of LISTENING, not a minute of position');
// ---------------------------------------------------------------------------
// The store ticks `positionSec` about once a second, so one tick of ordinary
// playback is ~1 s and one tick at 5× is ~5 s. Both count.
checkStep('one ordinary tick counts', [120, 121], 1, { alsoNaive: true });
checkStep('a 5× tick counts', [120, 125], 5, { alsoNaive: true });
checkStep('exactly ten seconds still counts', [120, 130], 10, { alsoNaive: true });
checkStep('a rewind counts nothing', [300, 285], 0, { alsoNaive: true });
// THE ONES THIS EXISTS FOR. +30 is the skip button and +600 is a scrub: the
// position moved, nobody listened to what it moved over.
checkStep('the +30 skip is a seek, not listening', [120, 150], 0);
checkStep('a scrub ten minutes on counts nothing', [60, 660], 0);
checkStep('a non-number position counts nothing', [NaN, 5], 0);

// ---------------------------------------------------------------------------
section('addToHistory: a LOG — newest first, a re-listen moves up, the oldest goes');
// ---------------------------------------------------------------------------
const pod = { id: 41504, title: 'A Show' };
const ep = (guid, id = 1) => ({ guid, id, feedId: 41504, title: guid, enclosureUrl: `https://x/${guid}.mp3` });
const hist = (guid, at) => ({ episode: ep(guid), podcast: pod, at });

checkHistory('the first listen is the whole history',
  [[], { episode: ep('a'), podcast: pod }, 1000], ['a@1000'], { alsoNaive: true });
checkHistory('a new listen goes on TOP',
  [[hist('a', 1000)], { episode: ep('b'), podcast: pod }, 2000], ['b@2000', 'a@1000'], { alsoNaive: true });
// The queue refuses a duplicate and keeps it where it was. A history that did
// the same would bury the episode you just listened to again under newer ones.
checkHistory('a re-listen MOVES to the top with the new time, and is not repeated',
  [[hist('c', 3000), hist('b', 2000), hist('a', 1000)], { episode: ep('a'), podcast: pod }, 4000],
  ['a@4000', 'c@3000', 'b@2000']);
// Two episodes of one feed with an EMPTY guid are two entries: `epKey` falls
// back to `feedId:id`, which is why this goes through it and not through `guid`.
checkHistory('two empty-guid episodes stay two entries',
  [[{ episode: ep('', 9), podcast: pod, at: 1000 }], { episode: ep('', 10), podcast: pod }, 2000],
  ['41504:10@2000', '41504:9@1000'], { alsoNaive: true });
{
  const full = Array.from({ length: PLAY_HISTORY_CAP }, (_, i) => hist(`old${i}`, 1000 - i));
  const shape = historyShape(full);
  // At the cap the queue REFUSES. A log must drop its oldest instead, or the
  // fifty-first episode you listen to never appears — the one you came to boost.
  checkHistory('at the cap the NEWEST goes in and the OLDEST goes out',
    [full, { episode: ep('new'), podcast: pod }, 5000],
    ['new@5000', ...shape.slice(0, PLAY_HISTORY_CAP - 1)]);
}
compare('PLAY_HISTORY_CAP is the queue\'s 50', PLAY_HISTORY_CAP, 50);

// ---------------------------------------------------------------------------
section('boostedOnDevice: the sats that SETTLED for this episode, and any unanswered leg');
// ---------------------------------------------------------------------------
// Fixtures in the shape `logStoredBoost` writes (components/boost-modal/index.tsx).
const SHOW = { id: 41504, podcastGuid: 'show-guid' };
const EP = { guid: 'ep-guid' };
const leg = (sats, ok, extra = {}) => ({ recipient: 'r@x.com', sats, ok, ...extra });
const boost = (sats, legs, over = {}) => ({
  uuid: `u${sats}`, ts: 1, podcastTitle: 'A Show', podcastId: 41504, podcastGuid: 'show-guid',
  episodeTitle: 'Ep', episodeGuid: 'ep-guid', sats, legs, ...over,
});

checkBoosted('a boost whose legs all paid counts in full',
  [[boost(100, [leg(95, true), leg(5, true)])], EP, SHOW], { sats: 100, unsure: false }, { alsoNaive: true });
checkBoosted('two boosts add up',
  [[boost(100, [leg(100, true)]), boost(50, [leg(50, true)])], EP, SHOW], { sats: 150, unsure: false },
  { alsoNaive: true });
checkBoosted('no boost for this episode is zero',
  [[boost(100, [leg(100, true)], { episodeGuid: 'another-ep' })], EP, SHOW], { sats: 0, unsure: false },
  { alsoNaive: true });
// The log keeps a boost "regardless of rail" — every leg may have failed. The
// intent total is not money sent.
checkBoosted('a failed leg is not counted',
  [[boost(100, [leg(95, true), leg(5, false)])], EP, SHOW], { sats: 95, unsure: false });
checkBoosted('a boost whose every leg failed counts nothing',
  [[boost(100, [leg(95, false), leg(5, false)])], EP, SHOW], { sats: 0, unsure: false });
// Invariant 11: a wallet that never answered may have paid. The row must say so.
checkBoosted('an unanswered leg makes the mark UNSURE',
  [[boost(100, [leg(95, false, { indeterminate: true }), leg(5, true)])], EP, SHOW], { sats: 5, unsure: true });
// Episode guids are not unique between shows ("1", "2", "ep-1"…).
checkBoosted('the same episode guid on ANOTHER show is not this episode',
  [[boost(100, [leg(100, true)], { podcastGuid: 'other-show', podcastId: 999 })], EP, SHOW],
  { sats: 0, unsure: false });
checkBoosted('a show with no guid matches on its feed id',
  [[boost(100, [leg(100, true)], { podcastGuid: undefined })], EP, { id: 41504 }], { sats: 100, unsure: false },
  { alsoNaive: true });
// A show-level boost carries no episode guid, and an EMPTY guid is no identity.
checkBoosted('an empty episode guid matches nothing',
  [[boost(100, [leg(100, true)], { episodeGuid: '' })], { guid: '' }, SHOW], { sats: 0, unsure: false });

// ---------------------------------------------------------------------------
section('The favorites shuffle: order, insertion, identity, and the track it plays');
// ---------------------------------------------------------------------------
// A recorded sequence, rebuilt on every call so the naive replay sees the same
// numbers the real call did.
const rng = (seq) => { let i = 0; return () => seq[i++ % seq.length]; };

function checkOrder(label, args, expected, { alsoNaive = false } = {}) {
  compare(label, shuffleOrder(args[0], rng(args[1])), expected);
  vectors.push({ label, kind: 'order', args, alsoNaive });
}
/** Sorted, so it asserts "a permutation" and nothing about the order. */
function checkPermutation(label, args, { alsoNaive = false } = {}) {
  compare(label, shuffleOrder(args[0], rng(args[1])).slice().sort(), args[0].slice().sort());
  vectors.push({ label, kind: 'perm', args, alsoNaive });
}
/** The caller's array after the call — the favorites page's own rows. */
function checkUntouched(label, args, { alsoNaive = false } = {}) {
  const items = args[0].slice();
  shuffleOrder(items, rng(args[1]));
  compare(label, items, args[0]);
  vectors.push({ label, kind: 'untouched', args, alsoNaive });
}
function checkInsert(label, args, expected, { alsoNaive = false } = {}) {
  const [list, after, more, seq] = args;
  const before = list.slice();
  compare(label, insertShuffled(list, after, more, rng(seq)), expected);
  compare(`${label} (the list passed in is unchanged)`, list, before);
  vectors.push({ label, kind: 'insert', args, alsoNaive });
}
function checkShuffleIndex(label, args, expected, { alsoNaive = false } = {}) {
  compare(label, shuffleIndexOf(...args), expected);
  vectors.push({ label, kind: 'sindex', args, alsoNaive });
}
/** The track as the player and the boost paths will see it. */
const trackShape = (t) => (t === null ? null : {
  episodeKeys: Object.keys(t.episode).sort(),
  showKeys: Object.keys(t.podcast).sort(),
  show: { id: t.podcast.id, guid: t.podcast.podcastGuid, title: t.podcast.title, image: t.podcast.image, medium: t.podcast.medium },
});
function checkTrack(label, args, expected, { alsoNaive = false } = {}) {
  compare(label, trackShape(shuffleTrackFor(...args)), expected);
  vectors.push({ label, kind: 'track', args, alsoNaive });
}

const ABCD = ['a', 'b', 'c', 'd'];
// Fisher-Yates from the end with j = 0 every time: d<->a, c<->d, b<->c.
checkOrder('Fisher-Yates: a random source of 0 gives one exact order', [ABCD, [0]], ['b', 'c', 'd', 'a']);
checkOrder('Fisher-Yates: j = i every time swaps nothing', [ABCD, [0.999]], ABCD, { alsoNaive: true });
// Derived by hand: i=5 j=3 → a b c f e d; i=4 j=0 → e b c f a d; i=3 j=3;
// i=2 j=0 → c b e f a d; i=1 j=1.
checkOrder('Fisher-Yates: a mixed sequence', [['a', 'b', 'c', 'd', 'e', 'f'], [0.5, 0.1, 0.9, 0.3, 0.7]],
  ['c', 'b', 'e', 'f', 'a', 'd']);
checkPermutation('every row comes back exactly once', [['a', 'b', 'c', 'd', 'e', 'f', 'g'], [0.3, 0.7, 0.1]],
  { alsoNaive: true });
checkOrder('one row is that row', [['solo'], [0.5]], ['solo'], { alsoNaive: true });
checkOrder('no rows is no rows', [[], [0.5]], [], { alsoNaive: true });
checkUntouched("the caller's array is not shuffled in place", [ABCD, [0]]);

// The current track is at `after`. A late track must land strictly after it.
checkInsert('a source of 0 puts each late track right after the current one',
  [['a', 'b', 'c'], 0, ['x', 'y'], [0]], ['a', 'y', 'x', 'b', 'c']);
checkInsert('with nothing current (-1) a late track may go first',
  [['a', 'b', 'c'], -1, ['x', 'y'], [0]], ['y', 'x', 'a', 'b', 'c']);
checkInsert('on the last track, late tracks still go after it',
  [['a', 'b', 'c'], 2, ['x', 'y'], [0]], ['a', 'b', 'c', 'y', 'x']);
checkInsert('a source near 1 appends', [['a', 'b', 'c'], 0, ['x', 'y'], [0.999]], ['a', 'b', 'c', 'x', 'y'],
  { alsoNaive: true });
checkInsert('nothing late is nothing changed', [['a', 'b'], 0, [], [0]], ['a', 'b'], { alsoNaive: true });

const item = (episode) => ({ episode, podcast: { id: 1, title: 'album' } });
const S = [item({ guid: 'g1', id: 1 }), item({ guid: 'g2', id: 2 }), item({ guid: 'g3', id: 3 })];
checkShuffleIndex('no shuffle is -1', [null, { guid: 'g1', id: 1 }], -1, { alsoNaive: true });
checkShuffleIndex('an empty shuffle is -1', [[], { guid: 'g1', id: 1 }], -1, { alsoNaive: true });
checkShuffleIndex('found by guid', [S, { guid: 'g2', id: 2 }], 1, { alsoNaive: true });
checkShuffleIndex('a track not in the shuffle is -1', [S, { guid: 'other', id: 9 }], -1, { alsoNaive: true });
// `<guid></guid>`: matching on the raw guid finds the FIRST empty one.
checkShuffleIndex('an empty guid matches on feed:id, not on the empty string',
  [[item({ guid: '', feedId: 5, id: 1 }), item({ guid: '', feedId: 5, id: 2 })], { guid: '', feedId: 5, id: 2 }], 1);

const FAV = {
  itemGuid: 'item-1', feedGuid: 'feed-1', feedId: 7, title: 'Song', podcastTitle: 'Album (favorite)',
  image: 'https://x/fav.png', enclosureUrl: 'https://x/old.mp3', medium: 'music', addedAt: 1,
};
const PI_RECORD = {
  id: 11, guid: 'item-1', podcastGuid: 'feed-1', feedId: 7, feedTitle: 'Album (feed)',
  feedImage: 'https://x/feed.png', title: 'Song', enclosureUrl: 'https://x/song.mp3',
  description: 'long', contentEncoded: '<p>longer</p>',
  value: { model: { type: 'lightning' }, recipients: [{ address: 'stale', split: 100 }] },
  valueTimeSplits: [{ startTime: 0, duration: 10 }], liveValueState: 'unread',
};
// THE ONE THIS HELPER EXISTS FOR. No value block rides along — `payableValue`
// reads `episode.value` first, so a cached block would outrank the feed's own —
// and the show is the allowlist: nothing from the favorite rides onto it.
checkTrack('a cached record becomes a track with no payee and an allowlisted show', [FAV, PI_RECORD], {
  episodeKeys: ['enclosureUrl', 'feedId', 'feedImage', 'feedTitle', 'guid', 'id', 'podcastGuid', 'title'],
  showKeys: ['artwork', 'id', 'image', 'medium', 'podcastGuid', 'title'],
  show: { id: 7, guid: 'feed-1', title: 'Album (feed)', image: 'https://x/feed.png', medium: 'music' },
});
// `loadItemValue` asks the feed named by `episode.podcastGuid`, and with neither
// it nor a feed id it asks nobody: the track would play and pay no one. The
// favorite's own parent guid is the item's feed, so it fills the gap.
checkTrack('the favorite fills what the record does not say, the payee lookup included',
  [FAV, { id: 12, guid: 'item-1', title: 'Song', enclosureUrl: 'https://x/song.mp3' }], {
    episodeKeys: ['enclosureUrl', 'guid', 'id', 'podcastGuid', 'title'],
    showKeys: ['artwork', 'id', 'image', 'medium', 'podcastGuid', 'title'],
    show: { id: 7, guid: 'feed-1', title: 'Album (favorite)', image: 'https://x/fav.png', medium: 'music' },
  });
checkTrack('an empty enclosure is no track', [FAV, { ...PI_RECORD, enclosureUrl: '' }], null);
checkTrack('an unresolved record is no track', [FAV, { ...PI_RECORD, unresolved: 'not-found' }], null);

// THE REAL-DEVICE CASE (final review, 2026-11-12). `bmb:epmeta` is written only
// when something resolves an episode, the hydrator resolves a favorite only
// while `bmb:favepisodes` lacks it, and the cells expire in 7 days — so on a
// phone the cache is usually EMPTY and the first track could not start inside
// the press. The favorite stores its own `enclosureUrl`; built from that, a
// track plays with no request. Its id is synthetic and per item, because
// `<Player>`'s source effect keys on `episode.id`: one shared id would never
// reload the audio between tracks.
//
// AND IT IS THE RSS READER'S ID, `-fnvHash(itemGuid)` — a money key, not a
// render key (pre-merge review of #541, 2026-11-14). `/api/value-splits` finds
// a negative id in the feed by `-fnvHash(guid)` (`getRssItemValueTimeSplits`,
// the `episodeFromRssItem` rule). The first build hashed the PAIR
// (`feedGuid:itemGuid`, as `lib/playlist-db.ts` does for rows that carry no
// splits), which matched nothing: a shuffled track's time splits never loaded,
// so streaming inside a featured artist's window paid the main block, and a
// boost there said it could not look the track up. `itemGuid` is the key of
// the favorites map, so the id is still unique per favorite.
const fromFavShape = (e) => (e === null ? null : {
  id: e.id, guid: e.guid, podcastGuid: e.podcastGuid, feedId: e.feedId, title: e.title,
  enclosureUrl: e.enclosureUrl, value: e.value,
});
function checkFromFav(label, args, expected, { alsoNaive = false } = {}) {
  compare(label, fromFavShape(episodeFromFavorite(...args)), expected);
  vectors.push({ label, kind: 'fromfav', args, alsoNaive });
}
checkFromFav('a favorite with an enclosure is a playable episode under a per-item id', [FAV], {
  id: -fnvHash('item-1'), guid: 'item-1', podcastGuid: 'feed-1', feedId: 7, title: 'Song',
  enclosureUrl: 'https://x/old.mp3', value: undefined,
});
checkFromFav('a second favorite gets a DIFFERENT id',
  [{ ...FAV, itemGuid: 'item-2' }], {
    id: -fnvHash('item-2'), guid: 'item-2', podcastGuid: 'feed-1', feedId: 7, title: 'Song',
    enclosureUrl: 'https://x/old.mp3', value: undefined,
  });
checkFromFav('no enclosure is no episode', [{ ...FAV, enclosureUrl: undefined }], null);
checkFromFav('the id is the RSS reader\'s for that item, whatever feed guid the favorite stores',
  [{ ...FAV, feedGuid: 'feed-9' }], {
    id: -fnvHash('item-1'), guid: 'item-1', podcastGuid: 'feed-9', feedId: 7, title: 'Song',
    enclosureUrl: 'https://x/old.mp3', value: undefined,
  });
checkFromFav('no title is still an episode, titled by nothing rather than undefined',
  [{ ...FAV, title: undefined }], {
    id: -fnvHash('item-1'), guid: 'item-1', podcastGuid: 'feed-1', feedId: 7, title: '',
    enclosureUrl: 'https://x/old.mp3', value: undefined,
  });

// The cold-load guard: did the listener pick something else while the misses
// loaded? `refreshCurrentValue`, `markCurrentValueUnread` and
// `syncCurrentValue` REPLACE `current` with no choice made, so comparing the
// object drops a shuffle the listener asked for and the press does nothing.
const EP_A = { guid: 'a', id: 1, title: 'A', enclosureUrl: 'https://x/a.mp3' };
const CUR_A = { episode: EP_A, podcast: { id: 1, title: 'show' } };
function checkSame(label, args, expected, { alsoNaive = false } = {}) {
  compare(label, sameCurrentTrack(...args), expected);
  vectors.push({ label, kind: 'same', args, alsoNaive });
}
checkSame('nothing playing, then nothing playing', [null, null], true, { alsoNaive: true });
checkSame('the same object', [CUR_A, CUR_A], true, { alsoNaive: true });
checkSame('the same track with its payee refreshed is the same track',
  [CUR_A, { ...CUR_A, episode: { ...EP_A, value: { model: {}, recipients: [] } } }], true);
checkSame('another track is another choice',
  [CUR_A, { ...CUR_A, episode: { ...EP_A, guid: 'b', id: 2 } }], false, { alsoNaive: true });
checkSame('something started where nothing played', [null, CUR_A], false, { alsoNaive: true });

// WHICH ROW OF AN ALBUM IS PLAYING (2026-11-14). `stepTo`, ⏭, the row tint and
// both halves of the fullscreen album list matched `e.id === current.episode.id`.
// A shuffled favorite built by `episodeFromFavorite` carries `-fnvHash(itemGuid)`
// while the album's row carries Podcast Index's id, so the open album did not
// hold its own song and the song's end stopped playback (`advance via=none`,
// Chad, desktop). Two wrong versions, so two kinds: `prow` against the id-only
// match that shipped, `prowfeed` against the guid ALONE — the fix everybody
// writes first, which continues into a copy feed's rows and pays its payee.
const ROW = { id: 48887791858, guid: 'song-5', podcastGuid: 'album-feed', feedId: 7668956 };
const SHUFFLED = {
  episode: { id: -fnvHash('song-5'), guid: 'song-5', podcastGuid: 'album-feed', feedId: 0 },
  podcast: { id: 0, podcastGuid: 'album-feed', title: 'album', medium: 'music' },
};
function checkRow(label, args, expected, { alsoNaive = false, kind = 'prow' } = {}) {
  compare(label, isPlayingRow(...args), expected);
  vectors.push({ label, kind, args, alsoNaive });
}
checkRow('the same id is the row, as before', [ROW, { episode: { ...ROW }, podcast: { id: 7668956 } }], true,
  { alsoNaive: true });
checkRow('a shuffled favorite is its album row: the same guid in the same feed guid', [ROW, SHUFFLED], true);
checkRow('the feed id decides when neither side names a feed guid',
  [{ ...ROW, podcastGuid: undefined },
    { episode: { ...SHUFFLED.episode, podcastGuid: undefined, feedId: 7668956 }, podcast: { id: 0 } }], true);
checkRow('…or the show\'s id when the episode carries none',
  [{ ...ROW, podcastGuid: undefined },
    { episode: { ...SHUFFLED.episode, podcastGuid: undefined }, podcast: { id: 7668956 } }], true);
checkRow('another song of the same album is not the row',
  [{ ...ROW, id: 48887791860, guid: 'song-6' }, SHUFFLED], false, { alsoNaive: true });
checkRow('an empty guid never matches on the guid',
  [{ ...ROW, guid: '' }, { ...SHUFFLED, episode: { ...SHUFFLED.episode, guid: '' } }], false, { alsoNaive: true });
checkRow('the same guid in a COPY feed is not the row: continuing there pays the copy',
  [{ ...ROW, podcastGuid: 'copy-feed', feedId: 999 }, SHUFFLED], false, { kind: 'prowfeed' });
checkRow('the feed guid outranks a feed id that happens to agree',
  [{ ...ROW, podcastGuid: 'copy-feed' }, { ...SHUFFLED, episode: { ...SHUFFLED.episode, feedId: 7668956 } }], false,
  { kind: 'prowfeed' });
checkRow('no feed known on either side is no match, as `id` said before',
  [{ ...ROW, podcastGuid: undefined, feedId: 0 },
    { episode: { ...SHUFFLED.episode, podcastGuid: undefined }, podcast: { id: 0 } }], false, { kind: 'prowfeed' });
compare('playingRowIndex finds the shuffled song in its album',
  playingRowIndex([{ ...ROW, id: 1, guid: 'song-4' }, ROW, { ...ROW, id: 3, guid: 'song-6' }], SHUFFLED), 1);
compare('playingRowIndex with nothing playing is -1', playingRowIndex([ROW], null), -1);

// ---------------------------------------------------------------------------
section('The album shuffle: which rows it deals, and the song already playing goes last');
// ---------------------------------------------------------------------------
// `albumShuffleTracks` (2026-11-14) starts the shuffle from an album page. The
// naive is the version anybody writes first — every row, shuffled, paired with
// the album — which deals a live item and a row with no file into the player,
// and can open on the song the listener is hearing, a press that changes
// nothing. `[guid, show guid]` per track, so the pairing is in every answer.
const albumRow = (n, extra = {}) => ({
  id: 48887791850 + n, guid: `song-${n}`, podcastGuid: 'album-feed', feedId: 7668956,
  enclosureUrl: `https://cdn.example/${n}.mp3`, ...extra,
});
const ALBUM_SHOW = { id: 7668956, podcastGuid: 'album-feed', title: 'The Album', medium: 'music' };
const TRACKS = [1, 2, 3, 4].map((n) => albumRow(n));
const albumShape = (items) => items.map((i) => [i.episode.guid, i.podcast.podcastGuid]);
function checkAlbum(label, args, expected, { alsoNaive = false } = {}) {
  const [episodes, podcast, current, seq] = args;
  const before = episodes.slice();
  compare(label, albumShape(albumShuffleTracks(episodes, podcast, current, rng(seq))), expected);
  compare(`${label} (the rows passed in are unchanged)`, episodes, before);
  vectors.push({ label, kind: 'album', args, alsoNaive });
}
// Fisher-Yates with j = 0 every time: [1 2 3 4] → [2 3 4 1].
checkAlbum('nothing playing: every playable track, in the order shuffleOrder deals',
  [TRACKS, ALBUM_SHOW, null, [0]],
  [['song-2', 'album-feed'], ['song-3', 'album-feed'], ['song-4', 'album-feed'], ['song-1', 'album-feed']],
  { alsoNaive: true });
// j = i every time swaps nothing, so the filter alone decides.
checkAlbum('a live item, a row with no file and an unresolved row are not dealt',
  [[TRACKS[0], albumRow(7, { liveStatus: 'live' }), TRACKS[1], albumRow(8, { enclosureUrl: '' }),
    albumRow(9, { unresolved: true }), albumRow(10, { liveStatus: 'pending' }), TRACKS[2]], ALBUM_SHOW, null, [0.999]],
  [['song-1', 'album-feed'], ['song-2', 'album-feed'], ['song-3', 'album-feed']]);
checkAlbum('the song already playing goes last, so the press changes the song',
  [TRACKS, ALBUM_SHOW, { episode: TRACKS[1], podcast: ALBUM_SHOW }, [0]],
  [['song-3', 'album-feed'], ['song-4', 'album-feed'], ['song-1', 'album-feed'], ['song-2', 'album-feed']]);
checkAlbum('…and so does a favorites-shuffle copy of it (another id, the same guid in the same feed)',
  [TRACKS, ALBUM_SHOW, {
    episode: { id: -fnvHash('song-2'), guid: 'song-2', podcastGuid: 'album-feed', feedId: 0 },
    podcast: { id: 0, podcastGuid: 'album-feed' },
  }, [0]],
  [['song-3', 'album-feed'], ['song-4', 'album-feed'], ['song-1', 'album-feed'], ['song-2', 'album-feed']]);
// Dealt [2 3 4 1] with song 3 second: it still goes last, not where it fell.
checkAlbum('a playing song the deal put in the middle goes last too',
  [TRACKS, ALBUM_SHOW, { episode: TRACKS[2], podcast: ALBUM_SHOW }, [0]],
  [['song-2', 'album-feed'], ['song-4', 'album-feed'], ['song-1', 'album-feed'], ['song-3', 'album-feed']]);
checkAlbum('a playing song the deal put last stays last',
  [TRACKS, ALBUM_SHOW, { episode: TRACKS[0], podcast: ALBUM_SHOW }, [0]],
  [['song-2', 'album-feed'], ['song-3', 'album-feed'], ['song-4', 'album-feed'], ['song-1', 'album-feed']],
  { alsoNaive: true });
checkAlbum('the same guid in a COPY feed is not the song playing here',
  [TRACKS, ALBUM_SHOW, {
    episode: { id: 5, guid: 'song-2', podcastGuid: 'copy-feed', feedId: 999 },
    podcast: { id: 999, podcastGuid: 'copy-feed' },
  }, [0]],
  [['song-2', 'album-feed'], ['song-3', 'album-feed'], ['song-4', 'album-feed'], ['song-1', 'album-feed']],
  { alsoNaive: true });
checkAlbum('one playable track is that track, even while it plays',
  [[TRACKS[0]], ALBUM_SHOW, { episode: TRACKS[0], podcast: ALBUM_SHOW }, [0]], [['song-1', 'album-feed']], { alsoNaive: true });
compare('isShuffleableTrack: an ended live item is out too — a stream has no end to step on from',
  isShuffleableTrack(albumRow(1, { liveStatus: 'ended' })), false);
compare('isShuffleableTrack: an ordinary track with a file is in', isShuffleableTrack(TRACKS[0]), true);

// ---------------------------------------------------------------------------
section('The playlist shuffle: each track is the pair a row TAP plays');
// ---------------------------------------------------------------------------
// `playlistShuffleTracks` (2026-11-16). A playlist row taps as `play(row,
// playlist)`, and `payableValue` keeps the curator out of that pair's payment.
// The naive builds the show from the TRACK's own feed — a pairing nothing else
// plays, which loses the "heard on" credit and reaches the payee through a
// second, untested road. `[guid, show guid]` per track.
const PLAYLIST_SHOW = { id: -1, podcastGuid: 'playlist-feed', title: 'The Playlist', medium: 'musicL', url: 'https://x.example/p.xml' };
const plRow = (n, extra = {}) => ({
  id: 900 + n, guid: `pl-${n}`, podcastGuid: `album-${n}`, feedId: 100 + n,
  enclosureUrl: `https://cdn.example/pl-${n}.mp3`, ...extra,
});
const PL_ROWS = [1, 2, 3].map((n) => plRow(n));
function checkPlaylist(label, args, expected, { alsoNaive = false } = {}) {
  const [episodes, podcast, current, seq] = args;
  compare(label, albumShape(playlistShuffleTracks(episodes, podcast, current, rng(seq))), expected);
  vectors.push({ label, kind: 'plshuffle', args, alsoNaive });
}
// Fisher-Yates with j = 0 every time: [1 2 3] → [2 3 1].
checkPlaylist('every playable row, each with the PLAYLIST as its show',
  [PL_ROWS, PLAYLIST_SHOW, null, [0]],
  [['pl-2', 'playlist-feed'], ['pl-3', 'playlist-feed'], ['pl-1', 'playlist-feed']]);
checkPlaylist('a row with no file is not dealt, and the playing row goes last',
  [[...PL_ROWS, plRow(4, { enclosureUrl: '' })], PLAYLIST_SHOW, { episode: PL_ROWS[1], podcast: PLAYLIST_SHOW }, [0]],
  [['pl-3', 'playlist-feed'], ['pl-1', 'playlist-feed'], ['pl-2', 'playlist-feed']]);
compare('playlistShuffleTracks adds no value block to a row that has none',
  playlistShuffleTracks(PL_ROWS, PLAYLIST_SHOW, null, rng([0])).every((i) => !('value' in i.episode)), true);

// ---------------------------------------------------------------------------
section('REPEAT: which list it names, and where a step lands');
// ---------------------------------------------------------------------------
// `listKey` names the list `repeatList` holds. The naive is `??`, which keeps an
// EMPTY guid — a feed publishing `<podcast:guid></podcast:guid>` would then
// share the key '' with every other such feed and repeat all of them.
function checkListKey(label, args, expected, { alsoNaive = false } = {}) {
  compare(label, listKey(...args), expected);
  vectors.push({ label, kind: 'listkey', args, alsoNaive });
}
checkListKey('the guid when there is one', [{ id: 5, podcastGuid: 'g', url: 'https://x/f.xml' }], 'g', { alsoNaive: true });
checkListKey('an EMPTY guid falls through to the URL', [{ id: 5, podcastGuid: '', url: 'https://x/f.xml' }], 'https://x/f.xml');
checkListKey('neither: the id', [{ id: 5 }], 'id:5', { alsoNaive: true });
// `nextPlayableIndexRepeating`. Rows are `{ enclosureUrl }` by letter; '' has no
// file. The naive is the first wrap anybody writes: `to < 0 ? 0 : to` whenever
// repeat is on — it lands on a row with no file, reloads the one track of a
// one-track list (which `<Player>` keys on `episode.id` and never restarts),
// and wraps ⏮ at the first track too.
const R = (s) => [...s].map((c) => ({ enclosureUrl: c === '_' ? '' : `https://cdn.example/${c}.mp3` }));
function checkRepeatWalk(label, args, expected, { alsoNaive = false } = {}) {
  const [rows, from, step, repeat] = args;
  compare(label, nextPlayableIndexRepeating(R(rows), from, step, (e) => e, undefined, repeat), expected);
  vectors.push({ label, kind: 'repeat', args, alsoNaive });
}
checkRepeatWalk('repeat off: the last row stops (-1), as before', ['abc', 2, 1, false], -1, { alsoNaive: true });
checkRepeatWalk('repeat on, mid-list: the next row, as before', ['abc', 0, 1, true], 1, { alsoNaive: true });
checkRepeatWalk('repeat on, last row: the first row', ['abc', 2, 1, true], 0, { alsoNaive: true });
checkRepeatWalk('repeat on, last row: past a first row with no file', ['_bc', 2, 1, true], 1);
checkRepeatWalk('repeat on, a one-track list does not wrap onto itself', ['a', 0, 1, true], -1);
checkRepeatWalk('repeat on, the only other rows have no file: no wrap', ['__c', 2, 1, true], -1);
checkRepeatWalk('repeat on, back from the first row: no wrap (⏮ is unchanged)', ['abc', 0, -1, true], -1);
checkRepeatWalk('repeat on, a row not in the list (-1): no step, as before', ['abc', -1, 1, true], -1);
{
  // passOver: a dead first file is passed over by the wrap too.
  const rows = R('abc');
  const dead = (e) => e.enclosureUrl.endsWith('/a.mp3');
  compare('repeat on, a dead first file is passed over by the wrap',
    nextPlayableIndexRepeating(rows, 2, 1, (e) => e, dead, true), 1);
}

// ---------------------------------------------------------------------------
section('The cap is a number this repo states, not one a caller passes');
// ---------------------------------------------------------------------------
compare('LISTEN_QUEUE_CAP is 50', LISTEN_QUEUE_CAP, 50);

// ---------------------------------------------------------------------------
section('Every vector above is replayed against the obvious wrong version');
// ---------------------------------------------------------------------------
{
  // NOT AN INVENTION: this is the operator that shipped. `??` keeps an empty
  // string, so it is right on every guid that exists and wrong on every one
  // that is present-but-empty.
  const naiveKey = (e) => e.guid ?? `${e.feedId}:${e.id}`;

  // The allowlist the denylist comment argues against: name what the queue
  // renders, ship it. Right on an episode carrying nothing else, and quietly
  // fatal the day a money field is added to `Episode`.
  const naiveTrim = (e) => {
    const keep = ['guid', 'id', 'feedId', 'title', 'enclosureUrl', 'image', 'duration', 'datePublished'];
    const out = {};
    for (const k of keep) if (e[k] !== undefined) out[k] = e[k];
    return out;
  };

  // Also not an invention: the pass-through that shipped. Right whenever the
  // container really is the parent, wrong for every playlist track.
  const naiveShow = (_episode, podcast) => podcast;
  // The id that shipped through 2026-12-10: the row's `feedId`, whoever stamped it.
  const naiveShowId = (episode, podcast) => {
    const parent = !podcast.podcastGuid || !episode.podcastGuid || podcast.podcastGuid === episode.podcastGuid;
    return parent ? podcast.id : (episode.feedId ?? podcast.id);
  };
  // What shipped with the container rule: the refusal cleared `medium`, so a
  // recorded show from another feed was never a track.
  const naivePlays = (episode, podcast) => {
    const guid = episode.podcastGuid || podcast.podcastGuid;
    return !!podcast.podcastGuid && podcast.podcastGuid === guid ? playsAsTracks(podcast) : false;
  };

  // What someone writes when the step looks like arithmetic. It hands back a
  // dead row, which reports as playing and is silent.
  const naiveWalk = (queue, from, step) => {
    const to = from + step;
    return to >= 0 && to < queue.length ? to : -1;
  };

  // What anybody writes first: forward movement is listening.
  const naiveStep = (prev, next) => Math.max(0, next - prev);

  // The queue's own rule copied across — refuse a duplicate where it stands,
  // refuse at the cap. Right for a decision, wrong for a log.
  const naiveHistory = (list, item, now) => {
    if (list.length >= PLAY_HISTORY_CAP) return list;
    if (list.some((h) => epKey(h.episode) === epKey(item.episode))) return list;
    return [{ ...item, at: now }, ...list];
  };

  // The log's intent total, matched on the episode guid alone.
  const naiveBoosted = (boosts, episode) => ({
    sats: boosts.filter((b) => b.episodeGuid === episode.guid).reduce((s, b) => s + b.sats, 0),
    unsure: false,
  });

  // The shuffle everyone writes first: biased, and it sorts the CALLER's array.
  const naiveOrder = (items, random) => items.sort(() => random() - 0.5);
  // Late tracks at the end, which is right only by luck.
  const naiveInsert = (list, _after, more) => [...list, ...more];
  // Matched on the raw guid, which `<guid></guid>` makes ''.
  const naiveShuffleIndex = (shuffle, ep) =>
    shuffle && shuffle.length ? shuffle.findIndex((i) => i.episode.guid === ep.guid) : -1;
  // The record as it came, and the favorite as the show.
  const naiveTrack = (fav, episode) => ({ episode, podcast: { ...fav, medium: 'music' } });
  // The favorite as it stands, with the id every such row would share.
  const naiveFromFav = (fav) => ({ ...fav, id: 0, guid: fav.itemGuid, podcastGuid: fav.feedGuid });
  // Identity, which a payee refresh breaks.
  const naiveSame = (a, b) => a === b;
  // NOT AN INVENTION: the id-only match that shipped in all six places.
  const naiveRow = (row, cur) => row.id === cur.episode.id;
  // The first fix anybody writes: the guid alone, in any feed.
  const naiveRowFeed = (row, cur) => row.id === cur.episode.id || (!!row.guid && row.guid === cur.episode.guid);
  // Every row, shuffled, paired with the album: no filter, and the song playing
  // may come first.
  const naiveAlbum = (episodes, podcast, _current, random) =>
    shuffleOrder(episodes, random).map((episode) => ({ episode, podcast }));
  // The show built from the track's own feed (see the section).
  const naivePlaylist = (episodes, _podcast, current, random) =>
    albumShuffleTracks(episodes, { id: 0 }, current, random)
      .map((i) => ({ episode: i.episode, podcast: { podcastGuid: i.episode.podcastGuid } }));
  const naiveListKey = (p) => p.podcastGuid ?? p.url ?? `id:${p.id}`;
  const naiveRepeatWalk = (rows, from, step, repeat) => {
    const to = nextPlayableIndexBy(rows, from, step, (e) => e);
    return to < 0 && repeat ? 0 : to;
  };

  const call = (impl, v) => {
    try {
      const real = impl === 'real';
      switch (v.kind) {
        case 'key':
          return JSON.stringify(real ? epKey(...v.args) : naiveKey(...v.args));
        case 'trim':
          return JSON.stringify(Object.keys(real ? trimForQueue(...v.args) : naiveTrim(...v.args)).sort());
        case 'show': {
          const p = real ? queueShowFor(...v.args) : naiveShow(...v.args);
          return JSON.stringify({ guid: p.podcastGuid, title: p.title, value: !!p.value });
        }
        case 'showId':
          return JSON.stringify(real ? queueShowFor(...v.args).id : naiveShowId(...v.args));
        case 'carried':
          return JSON.stringify(carriedFacts(real ? queueShowFor(...v.args) : naiveShow(...v.args)));
        case 'plays':
          return JSON.stringify(real ? playsAsTracks(queueShowFor(...v.args)) : naivePlays(...v.args));
        case 'walk':
          return JSON.stringify(real ? nextPlayableIndexBy(...v.args) : naiveWalk(...v.args));
        case 'step':
          return JSON.stringify(real ? listenStep(...v.args) : naiveStep(...v.args));
        case 'history':
          return JSON.stringify(historyShape(real ? addToHistory(...v.args) : naiveHistory(...v.args)));
        case 'boosted':
          return JSON.stringify(real ? boostedOnDevice(...v.args) : naiveBoosted(...v.args));
        case 'order':
          return JSON.stringify((real ? shuffleOrder : naiveOrder)(v.args[0].slice(), rng(v.args[1])));
        case 'perm':
          return JSON.stringify((real ? shuffleOrder : naiveOrder)(v.args[0].slice(), rng(v.args[1])).slice().sort());
        case 'untouched': {
          const items = v.args[0].slice();
          (real ? shuffleOrder : naiveOrder)(items, rng(v.args[1]));
          return JSON.stringify(items);
        }
        case 'insert': {
          const [list, after, more, seq] = v.args;
          return JSON.stringify((real ? insertShuffled : naiveInsert)(list.slice(), after, more, rng(seq)));
        }
        case 'sindex':
          return JSON.stringify((real ? shuffleIndexOf : naiveShuffleIndex)(...v.args));
        case 'track':
          return JSON.stringify(trackShape((real ? shuffleTrackFor : naiveTrack)(...v.args)));
        case 'fromfav':
          return JSON.stringify(fromFavShape((real ? episodeFromFavorite : naiveFromFav)(...v.args)));
        case 'same':
          return JSON.stringify((real ? sameCurrentTrack : naiveSame)(...v.args));
        case 'prow':
          return JSON.stringify((real ? isPlayingRow : naiveRow)(...v.args));
        case 'prowfeed':
          return JSON.stringify((real ? isPlayingRow : naiveRowFeed)(...v.args));
        case 'album': {
          const [episodes, podcast, current, seq] = v.args;
          return JSON.stringify(albumShape((real ? albumShuffleTracks : naiveAlbum)(episodes, podcast, current, rng(seq))));
        }
        case 'plshuffle': {
          const [episodes, podcast, current, seq] = v.args;
          return JSON.stringify(albumShape((real ? playlistShuffleTracks : naivePlaylist)(episodes, podcast, current, rng(seq))));
        }
        case 'listkey':
          return JSON.stringify((real ? listKey : naiveListKey)(...v.args));
        case 'repeat': {
          const [rows, from, step, repeat] = v.args;
          return JSON.stringify(real
            ? nextPlayableIndexRepeating(R(rows), from, step, (e) => e, undefined, repeat)
            : naiveRepeatWalk(R(rows), from, step, repeat));
        }
        default: throw new Error(`unknown vector kind ${v.kind}`);
      }
      // A wrong implementation is allowed to throw where the real one returns.
      // That still counts as differing — it is the loudest way to be wrong.
    } catch (e) {
      return `threw ${(e && e.message) || e}`;
    }
  };

  // THE SHARED REPLAY. See `scripts/replay-vectors.mjs` — an
  // `{ alsoNaive: true }` vector used to have its `differs` result discarded, so
  // the exemption hid exactly what it was granted to protect.
  replayVectors({ vectors, invoke: call, fail: (msg) => { failures += 1; console.error(`  FAIL  ${msg}`); } });
}

// ---------------------------------------------------------------------------
section('A hidden iPhone page moves to the next track BEFORE the end (#647)');
// ---------------------------------------------------------------------------
{
  // REPORTED 2026-11-22 from Chad's iPhone, the installed app on beta, a musicL
  // playlist in the background: a track ENDED, the app moved on at once
  // (`advance via=tracks`, `src`, `play.call vis=hidden`), the next file reached
  // HAVE_METADATA, `stalled`, and played only when the app came back to the
  // screen, 41 ms after `vis state=visible`.
  //
  // WebKit (MediaSessionManagerCocoa::sessionWillEndPlayback) deactivates the
  // audio session when the last playing session is audio that has ENDED, and
  // that rule has no background test. The iOS rule beside it skips deactivation
  // on a plain pause in the background, and Apple documents why: a nonmixable
  // audio session cannot be made active while the app is in the background
  // (AVAudioSession.ErrorCode.cannotInterruptOthers). A source swapped while
  // the old one still PLAYS never ends, so it never deactivates — the same path
  // as the lock-screen ⏭. So the page swaps about a second early, but only
  // where all of that applies.
  //
  // `naive()` is the obvious overreach: advance near the end everywhere. That
  // cuts the last second of every track in the foreground, on Android and on a
  // desktop, where nothing is broken.
  const L = HIDDEN_ADVANCE_LEAD_SEC;
  const naive = (s) => Number.isFinite(s.duration) && s.duration - s.currentTime <= L;
  const base = { hidden: true, ios: true, paused: false, hasNext: true, done: false, playbackRate: 1, duration: 183, currentTime: 183 - L / 2 };
  const vv = [];
  const v = (label, over, expect, opts = {}) => vv.push({ label, args: [{ ...base, ...over }], expect, ...opts });

  // ── Where it applies ────────────────────────────────────────────────────
  v('hidden, iOS, half a lead from the end, a next track: advance now', {}, true, { alsoNaive: true });
  v('…at exactly one lead from the end', { currentTime: 183 - L }, true, { alsoNaive: true });
  // A podcast in the listen queue may play faster. The lead is wall-clock time,
  // or a 2× episode reaches its end before the swap.
  v('at 2× a media lead and a half from the end is under a second of wall time', { playbackRate: 2, currentTime: 183 - L * 1.5 }, true);

  // ── Where it must not ───────────────────────────────────────────────────
  v('on screen: the track plays to its last second', { hidden: false }, false);
  v('not iOS (Android, a desktop): unchanged', { ios: false }, false);
  v('nothing plays next: the track plays to its end, which stops', { hasNext: false }, false);
  v('paused: nothing moves', { paused: true }, false);
  v('once per track', { done: true }, false);
  v('two leads from the end: not yet', { currentTime: 183 - 2 * L }, false, { alsoNaive: true });
  v('at 2× two and a half media leads from the end: not yet', { playbackRate: 2, currentTime: 183 - L * 2.5 }, false, { alsoNaive: true });
  // An element AT its end is ended: its `ended` handler owns it.
  v('at the end: the ended handler moves on, not this', { currentTime: 183 }, false);
  // A track shorter than two leads would be skipped from its first second.
  v('a track shorter than two leads is never cut', { duration: L * 1.5, currentTime: L }, false);
  v('a live stream has no end', { duration: Infinity, currentTime: 3600 }, false, { alsoNaive: true });
  v('no duration yet', { duration: NaN, currentTime: 0 }, false, { alsoNaive: true });

  for (const x of vv) compare(x.label, advanceBeforeEnd(...x.args), x.expect);
  const invoke = (impl, x) => {
    try {
      return JSON.stringify(impl === 'real' ? advanceBeforeEnd(...x.args) : naive(...x.args));
    } catch (e) {
      return `threw ${(e && e.message) || e}`;
    }
  };
  replayVectors({ vectors: vv, invoke, fail: (msg) => { failures += 1; console.error(`  FAIL  ${msg}`); } });
}

// ---------------------------------------------------------------------------
section('The cover ▶ starts the list over: a playlist and an album');
// ---------------------------------------------------------------------------
{
  // REPORTED 2026-11-22 from Chad's iPhone, the installed app on beta, on the
  // musicL playlist "WrathfulTs Top Tracks": the app came back from a reload on
  // track 13, and the ▶ on the playlist's art resumed track 13. Chad: "I think
  // the album art play button should just start the playlist over again, even
  // if you were already playing it." #652 made a playlist's cover start over;
  // asked about albums, Chad answered "album-over: yes" the same day.
  //
  // So the header cover (`<EpisodeList>`) ALWAYS starts its list at the first
  // playable row, from 0:00. What is left to decide is `coverStartSeeks`: when
  // the first row IS the item in the player (the same `episode.id`,
  // `<Player>`'s source key), `play()` loads nothing and the song goes on from
  // where it was, so the cover must seek to 0 too.
  //
  // `naive()` is the code #652 shipped: an album that holds the track toggles
  // (pause/resume) instead of starting over. Each vector is `[list, first,
  // current, shuffle, listenQueue]`, the context the cover is pressed in; the
  // real decision reads `first` and `current` only, which is the point.
  const naive = (list, first, current, shuffle, listenQueue) =>
    (!isPlaylistMedium(list) && albumHoldsCurrent(list, current, shuffle, listenQueue)
      ? 'toggle'
      : !!current && current.episode.id === first.id);
  const real = (_list, first, current) => coverStartSeeks(first, current);
  const MUSICL = { ...PLAYLIST_SHOW };
  const ROWS = [1, 2, 3].map((n) => plRow(n));
  const on = (episode, podcast) => ({ episode, podcast });
  const asItem = (episode, podcast) => ({ episode, podcast });
  const vv = [];
  const v = (label, args, expect, opts = {}) => vv.push({ label, args, expect, ...opts });

  // ── An album: now a start, as a playlist is ─────────────────────────────
  v('album, its second track playing or paused: start at track 1, never resume track 2',
    [ALBUM_SHOW, TRACKS[0], on(TRACKS[1], ALBUM_SHOW), null, []], false);
  // `revealNowPlaying` puts the song back alone after a reload, with the album
  // as its show: no list holds it, so the old rule resumed it.
  v('album after a reload, the song back alone: start at track 1',
    [ALBUM_SHOW, TRACKS[0], on(TRACKS[2], ALBUM_SHOW), null, []], false);
  v('album, its FIRST track playing or paused: back to 0:00 (seek), never pause',
    [ALBUM_SHOW, TRACKS[0], on(TRACKS[0], ALBUM_SHOW), null, []], true);
  v('album, nothing in the player: start, no seek',
    [ALBUM_SHOW, TRACKS[0], null, null, []], false, { alsoNaive: true });
  v('album, a shuffle on its third track: start in order at track 1',
    [ALBUM_SHOW, TRACKS[0], on(TRACKS[2], ALBUM_SHOW), [asItem(TRACKS[2], ALBUM_SHOW)], []],
    false, { alsoNaive: true });
  v('album, a shuffle on its FIRST track: start, and seek to 0',
    [ALBUM_SHOW, TRACKS[0], on(TRACKS[0], ALBUM_SHOW), [asItem(TRACKS[0], ALBUM_SHOW)], []],
    true, { alsoNaive: true });
  v('album, another show playing: start, no seek',
    [ALBUM_SHOW, TRACKS[0], on(ROWS[1], MUSICL), null, []], false, { alsoNaive: true });

  // ── A playlist: as #652 shipped it ──────────────────────────────────────
  v('playlist, nothing in the player: start, no seek',
    [MUSICL, ROWS[0], null, null, []], false, { alsoNaive: true });
  v('playlist, its third row playing or paused: start at the first row',
    [MUSICL, ROWS[0], on(ROWS[2], MUSICL), null, []], false, { alsoNaive: true });
  v('playlist, its FIRST row in the player: start, and seek to 0',
    [MUSICL, ROWS[0], on(ROWS[0], MUSICL), null, []], true, { alsoNaive: true });
  v('playlist, Up Next holds its first row: start, and seek to 0',
    [MUSICL, ROWS[0], on(ROWS[0], MUSICL), null, [asItem(ROWS[0], MUSICL)]], true, { alsoNaive: true });
  // The favorites shuffle builds the song from the favorite (`-fnvHash`), so
  // it is a different `episode.id`: the player loads the row's file from 0.
  v('the same song under another id: no seek — the player reloads it',
    [MUSICL, ROWS[0], on({ ...ROWS[0], id: -12345 }, ALBUM_SHOW), null, []], false, { alsoNaive: true });

  for (const x of vv) compare(x.label, real(...x.args), x.expect);
  const invoke = (impl, x) => {
    try {
      return JSON.stringify(impl === 'real' ? real(...x.args) : naive(...x.args));
    } catch (e) {
      return `threw ${(e && e.message) || e}`;
    }
  };
  replayVectors({ vectors: vv, invoke, fail: (msg) => { failures += 1; console.error(`  FAIL  ${msg}`); } });
}

// ---------------------------------------------------------------------------
section('A moment link wins over the live pick-up (linkStartSec, isMomentLink)');
// ---------------------------------------------------------------------------
// The live pick-up below is for a REFRESH. A moment link (`?episode=…&t=90`)
// opened in the same tab inside its 5 minutes is the listener starting
// something else, and `<HomePage>` plays it only while nothing is current, so
// the live item, read first, won and the link's episode never played (found by
// e2e:music-hold, 2026-12-10; pinned end to end by e2e:liveurl section 5).
// `<Player>` and `<HomePage>` read the second through ONE function, so the two
// cannot disagree about what a moment link is.
{
  compare('t=90 is 90 s', linkStartSec('90'), 90);
  compare('a hand-typed fraction stays', linkStartSec('90.5'), 90.5);
  compare('spaces around it are fine', linkStartSec(' 90 '), 90);
  compare('0 is a moment (the start)', linkStartSec('0'), 0);
  compare('a bare t= is no moment (Number reads it as 0)', linkStartSec(''), null);
  compare('no t is no moment', linkStartSec(null), null);
  compare('hex is no moment (Number reads 0x64 as 100)', linkStartSec('0x64'), null);
  compare('an exponent is no moment (Number reads 1e3 as 1000)', linkStartSec('1e3'), null);
  compare('a negative is no moment', linkStartSec('-5'), null);
  compare('an episode and a second: a moment link', isMomentLink('?podcast=g&episode=e1&t=30'), true);
  compare('…on a detail route too, without the ?', isMomentLink('podcast=g&episode=e1&t=0'), true);
  compare('an episode with no second: not one', isMomentLink('?podcast=g&episode=e1'), false);
  compare('a second with no episode: not one', isMomentLink('?podcast=g&t=30'), false);
  compare('a bad second: not one', isMomentLink('?podcast=g&episode=e1&t=1e3'), false);
  compare('no query: not one', isMomentLink(''), false);
}

section('A refresh brings back the LIVE item in this tab (readLiveRefresh)');
// ---------------------------------------------------------------------------
// Chad, 2026-11-22: a refresh on a live stream "should pick back up", with the
// full-screen player and the chat. `bmb:now_playing` never holds a live item
// (a broadcast that ended is nothing to come back to), so the tab keeps its own
// record in sessionStorage when the page hides: the feed id and item guid ONLY,
// never the episode, because a copy from disk names no payee and the live
// status must be fresh. The reload reads the item from its feed again.
//
// What comes back from storage is input. The naive reader trusts it: any age
// (a tab left a day then refreshed would reopen a show long over), a missing
// guid, a `playing` that is any truthy value.
{
  const NOW = 1_700_000_000_000;
  const rec = (over = {}) => ({ feedId: 7123, guid: 'live-guid-1', playing: true, expanded: true, at: NOW - 60_000, ...over });
  const shape = (r) => (r ? { feedId: r.feedId, guid: r.guid, playing: r.playing, expanded: r.expanded } : null);
  const real = (raw, now) => shape(readLiveRefresh(raw, now));
  const naive = (raw) => (raw && typeof raw === 'object'
    ? { feedId: raw.feedId, guid: raw.guid, playing: !!raw.playing, expanded: !!raw.expanded } : null);
  const vv = [];
  const v = (label, args, expect, opts = {}) => vv.push({ label, kind: 'liverefresh', args, expect, ...opts });
  const PICK = { feedId: 7123, guid: 'live-guid-1', playing: true, expanded: true };
  v('a minute old, playing, full screen: back as it was', [rec(), NOW], PICK, { alsoNaive: true });
  v('paused and closed stay paused and closed', [rec({ playing: false, expanded: false }), NOW],
    { ...PICK, playing: false, expanded: false }, { alsoNaive: true });
  v('just inside the window', [rec({ at: NOW - LIVE_REFRESH_WINDOW_MS }), NOW], PICK, { alsoNaive: true });
  v('past the window (a tab left, then refreshed): nothing', [rec({ at: NOW - LIVE_REFRESH_WINDOW_MS - 1 }), NOW], null);
  v('saved in the future (a clock step): nothing', [rec({ at: NOW + 60_000 }), NOW], null);
  v('no guid: nothing', [rec({ guid: '' }), NOW], null);
  v('a feed id that is not a positive integer: nothing', [rec({ feedId: '7123' }), NOW], null);
  v('playing as a string is not playing', [rec({ playing: 'true' }), NOW], { ...PICK, playing: false });
  v('expanded as a number is not expanded', [rec({ expanded: 1 }), NOW], { ...PICK, expanded: false });
  v('no time: nothing', [rec({ at: undefined }), NOW], null);
  v('null: nothing', [null, NOW], null, { alsoNaive: true });
  v('an array: nothing', [[rec()], NOW], null);
  compare('the window is the chat hold: 5 minutes', LIVE_REFRESH_WINDOW_MS, 300_000);
  // A COLD START reads the same record with its own window (`bmb:live_last`).
  const last = (at) => !!readLiveRefresh(rec({ at }), NOW, LIVE_LAST_WINDOW_MS);
  compare('a cold start two hours later: the live show is asked for', last(NOW - 2 * 3_600_000), true);
  compare('...and a refresh of a tab two hours later is not', real(rec({ at: NOW - 2 * 3_600_000 }), NOW), null);
  compare('a cold start the next day: nothing', last(NOW - 24 * 3_600_000), false);
  compare('a cold start with a time in the future: nothing', last(NOW + 60_000), false);

  for (const x of vv) compare(x.label, real(...x.args), x.expect);
  const invoke = (impl, x) => {
    try {
      return JSON.stringify(impl === 'real' ? real(...x.args) : naive(...x.args));
    } catch (e) {
      return `threw ${(e && e.message) || e}`;
    }
  };
  replayVectors({ vectors: vv, invoke, fail: (msg) => { failures += 1; console.error(`  FAIL  ${msg}`); } });
}

// ---------------------------------------------------------------------------
section('⏮/⏭ and the end of a track walk the PLAYING show\'s list (playingShowList, keepPlayingShowList)');
// ---------------------------------------------------------------------------
// Full-code review 2026-11-19, the step half #697 left. `episodeQueue` is the
// list opened LAST, and one song is a row of its album and of every playlist
// naming it, under the same id. So a song played from album A went on, after
// playlist P (which holds it) was opened, to P's next row — another album's
// song, under A's show — and a song of A that P does not hold stopped at its
// end. The store now KEEPS the playing show's list when a page writes another
// show's list over it, and walks the list of the show that plays only.
//
// `naive()` is the code that shipped: walk `episodeQueue` whatever its show,
// and keep nothing. Each vector is a call; the shape is the owner's guid of the
// answer (or null), so a wrong list is named in the failure.
{
  const A = { id: 5001, podcastGuid: 'album-a', url: 'https://x.example/a.xml' };
  const P = { id: 6001, podcastGuid: 'playlist-p', url: 'https://x.example/p.xml' };
  const B = { id: 7001, podcastGuid: 'album-b', url: 'https://x.example/b.xml' };
  // Album A as another surface spells it: no guid, the same Podcast Index id.
  const A_BY_ID = { id: 5001, podcastGuid: '', url: 'https://x.example/a-moved.xml' };
  const rows = (owner, n = 3) => ({
    episodes: Array.from({ length: n }, (_, i) => ({ id: owner.id * 10 + i, guid: `${owner.podcastGuid}-${i}`, enclosureUrl: 'https://cdn.example/x.mp3' })),
    owner, complete: true,
  });
  const LA = rows(A); const LP = rows(P); const LB = rows(B);
  const EMPTY = { episodes: [], owner: null, complete: true };
  const on = (podcast) => ({ podcast });
  const shape = (l) => (l ? (l.owner?.podcastGuid || `id:${l.owner?.id}`) : null);
  const naive = {
    walked: (current, opened) => (current ? opened : null),
    kept: (_current, _opened, kept) => kept,
  };
  const real = { walked: playingShowList, kept: keepPlayingShowList };
  const vv = [];
  const v = (label, kind, args, expect, opts = {}) => vv.push({ label, kind, args, expect, ...opts });

  // ── Which list a step walks ─────────────────────────────────────────────
  v('A plays, A open: A', 'walked', [on(A), LA, null], 'album-a', { alsoNaive: true });
  v('P plays, P open: P', 'walked', [on(P), LP, LA], 'playlist-p', { alsoNaive: true });
  v('A plays, P opened after (A kept): A, never P', 'walked', [on(A), LP, LA], 'album-a');
  v('P plays, A opened after (P kept): P, never A', 'walked', [on(P), LA, LP], 'playlist-p');
  v('A plays, B opened after P (A still kept): A', 'walked', [on(A), LB, LA], 'album-a');
  v('A plays, P open, nothing kept (A never listed this session): nowhere', 'walked', [on(A), LP, null], null);
  v('B plays, P open, A kept: nowhere — neither is B', 'walked', [on(B), LP, LA], null);
  v('A plays under a second spelling of A (one PI id): A', 'walked', [on(A_BY_ID), LA, null], 'album-a', { alsoNaive: true });
  v('nothing plays: nowhere', 'walked', [null, LA, LP], null, { alsoNaive: true });
  v('A plays, an empty write on screen, A kept: A', 'walked', [on(A), EMPTY, LA], 'album-a');

  // ── What a page's write keeps ───────────────────────────────────────────
  v('A plays from A, P written over it: A is kept', 'kept', [on(A), LA, null, P], 'album-a');
  v('P plays from P, A written over it: P is kept', 'kept', [on(P), LP, LA, A], 'playlist-p');
  v('A plays from A, an empty write (no feed yet): A is kept', 'kept', [on(A), LA, null, null], 'album-a');
  v('A plays from A, A written again (a next page, the order toggle): kept unchanged', 'kept', [on(A), LA, null, A], null, { alsoNaive: true });
  v('A plays, P on screen, B written over P: A stays kept', 'kept', [on(A), LP, LA, B], 'album-a', { alsoNaive: true });
  v('A plays, an empty write on screen, P written: A stays kept', 'kept', [on(A), EMPTY, LA, P], 'album-a', { alsoNaive: true });
  v('nothing plays, A on screen, P written: nothing kept', 'kept', [null, LA, null, P], null, { alsoNaive: true });
  v('A plays under a second spelling, A on screen, P written: A is kept', 'kept', [on(A_BY_ID), LA, null, P], 'album-a');

  for (const x of vv) compare(x.label, shape(real[x.kind](...x.args)), x.expect);
  const invoke = (impl, x) => {
    try {
      return JSON.stringify(shape((impl === 'real' ? real : naive)[x.kind](...x.args)));
    } catch (e) {
      return `threw ${(e && e.message) || e}`;
    }
  };
  replayVectors({ vectors: vv, invoke, fail: (msg) => { failures += 1; console.error(`  FAIL  ${msg}`); } });
}

// ---------------------------------------------------------------------------
section('A resume keeps the list (playListOf, packPlayList, readPlayList, restorePlayList)');
// ---------------------------------------------------------------------------
// Chad, iPhone, 2026-11-30: after a break, Play on the mini player resumed the
// last song ALONE — "I don't have Skip or back anymore … I can't continue my
// shuffle." iOS discards a page in the background; the shuffle, `episodeQueue`
// and `keptQueue` lived in memory, and `bmb:now_playing` holds one item. Now
// `bmb:play_list` holds the list that owned it, and `revealNowPlaying` puts it
// back beside the song.
//
// The naives are what shipped and what anybody writes first: no list at all
// on a load (`restore` answers null), the list opened last whatever plays
// (`of`), the state written as it is (`pack`, value blocks and show notes
// included), and storage trusted as it is (`read`).
{
  const VAL = { model: { type: 'lightning', method: 'keysend' }, recipients: [{ name: 'a', type: 'node', address: 'STOREDVALUE', split: 100 }] };
  const ALB = { id: 8001, podcastGuid: 'album-r', url: 'https://x.example/r.xml', medium: 'music', title: 'R', value: VAL };
  const PL = { id: 8002, podcastGuid: 'playlist-r', url: 'https://x.example/pl.xml', medium: 'musicL', title: 'PL' };
  const TALK = { id: 8003, podcastGuid: 'talk-r', url: 'https://x.example/t.xml', medium: 'podcast', title: 'T' };
  const ep = (owner, i) => ({
    id: owner.id * 10 + i, guid: `${owner.podcastGuid}-${i}`, podcastGuid: owner.podcastGuid, feedId: owner.id,
    title: `t${i}`, enclosureUrl: `https://cdn.example/${owner.id}/${i}.mp3`,
    description: 'LONGNOTES', value: VAL, valueTimeSplits: [{ startTime: 0, duration: 10, remotePercentage: 90, feedGuid: 'x', itemGuid: 'y' }],
  });
  const RA = [0, 1, 2, 3].map((i) => ep(ALB, i));
  const RT = [0, 1, 2].map((i) => ep(TALK, i));
  const SH = [2, 0, 3, 1].map((i) => ({ episode: RA[i], podcast: ALB }));
  const FAV = [0, 1, 2].map((i) => ({ episode: { ...RA[i], id: -100 - i }, podcast: { id: 0, podcastGuid: `own-${i}`, title: `own ${i}`, medium: 'music' } }));
  const on = (episode, podcast) => ({ episode, podcast });
  const st = (over) => ({
    current: null, shuffle: null, listenQueue: [], episodeQueue: [], episodeQueueOwner: null,
    episodeQueueComplete: true, keptQueue: null, repeatList: null, ...over,
  });
  const LA = { episodes: RA, owner: ALB, complete: true };
  const LP = { episodes: [RA[1], ep(PL, 9)], owner: PL, complete: true };

  const shapeList = (l) => (!l ? null : l.kind === 'shuffle'
    ? `shuffle:${l.items.length}:${l.source ?? '-'}:${l.repeat ? 'repeat' : 'once'}`
    : `tracks:${l.list.owner?.podcastGuid}:${l.list.episodes.length}:${l.list.complete ? 'complete' : 'part'}:${l.repeat ? 'repeat' : 'once'}`);
  const shapePack = (o) => {
    const json = JSON.stringify(o);
    return {
      kind: o.kind,
      rows: (o.items ?? o.episodes ?? []).length,
      shows: o.shows?.length ?? 0,
      first: o.items ? o.items[0][1].guid : o.episodes?.[0]?.guid,
      complete: o.complete ?? null,
      value: json.includes('STOREDVALUE') || json.includes('remotePercentage'),
      notes: json.includes('LONGNOTES'),
    };
  };
  const shapeRead = (l) => (!l ? null : {
    list: shapeList(l),
    value: JSON.stringify(l).includes('STOREDVALUE'),
    funding: JSON.stringify((l.items ?? []).map((i) => i.podcast.funding ?? null)),
  });
  const shapeRestore = (r) => (!r ? null : {
    shuffle: r.shuffle ? r.shuffle.items.length : null,
    episodeQueue: r.episodeQueue?.owner?.podcastGuid ?? null,
    keptQueue: r.keptQueue?.owner?.podcastGuid ?? null,
    repeatList: r.repeatList ?? null,
  });
  const real = {
    of: (s) => shapeList(playListOf(s)),
    pack: (l, c, cap) => shapePack(packPlayList(l, c, cap)),
    read: (raw) => shapeRead(readPlayList(raw)),
    restore: (stored, c, opened) => shapeRestore(restorePlayList(stored, c, opened)),
  };
  const naive = {
    // The list opened last, or the shuffle whenever there is one.
    of: (s) => shapeList(!s.current ? null : s.shuffle
      ? { kind: 'shuffle', items: s.shuffle.items, source: s.shuffle.source ?? null, repeat: false }
      : s.episodeQueue.length ? { kind: 'tracks', list: { episodes: s.episodeQueue, owner: s.episodeQueueOwner, complete: s.episodeQueueComplete }, repeat: false } : null),
    // The state as it is.
    pack: (l) => shapePack(l.kind === 'shuffle'
      ? { kind: 'shuffle', shows: l.items.map((i) => i.podcast), items: l.items.map((i, n) => [n, i.episode]) }
      : { kind: 'tracks', episodes: l.list.episodes, complete: l.list.complete }),
    // Storage trusted as it is.
    read: (raw) => {
      if (!raw || typeof raw !== 'object') return null;
      if (raw.kind === 'shuffle') {
        return shapeRead({ kind: 'shuffle', items: (raw.items ?? []).map(([i, e]) => ({ episode: e, podcast: raw.shows?.[i] ?? {} })), source: raw.source ?? null, repeat: !!raw.repeat });
      }
      return shapeRead({ kind: 'tracks', list: { episodes: raw.episodes ?? [], owner: raw.owner, complete: !!raw.complete }, repeat: !!raw.repeat });
    },
    // What shipped: a load brings back no list.
    restore: () => null,
  };
  const vv = [];
  const v = (label, kind, args, expect, opts = {}) => vv.push({ label, kind, args, expect, ...opts });

  // ── Which list owns the playing track ───────────────────────────────────
  v('a shuffle that holds the song: the shuffle', 'of', [st({ current: on(RA[2], ALB), shuffle: { items: SH, source: null }, episodeQueue: RA, episodeQueueOwner: ALB })],
    'shuffle:4:-:once', { alsoNaive: true });
  v('a shuffle that does not hold the song: not the shuffle', 'of', [st({ current: on(RA[2], ALB), shuffle: { items: [{ episode: ep(PL, 5), podcast: PL }], source: null }, episodeQueue: RA, episodeQueueOwner: ALB })],
    'tracks:album-r:4:complete:once');
  v('a playlist shuffle with REPEAT on it: repeats', 'of', [st({ current: on(RA[2], PL), shuffle: { items: SH.map((i) => ({ ...i, podcast: PL })), source: 'playlist-r' }, repeatList: 'playlist-r' })],
    'shuffle:4:playlist-r:repeat');
  v('REPEAT on another list: once', 'of', [st({ current: on(RA[2], PL), shuffle: { items: SH.map((i) => ({ ...i, podcast: PL })), source: 'playlist-r' }, repeatList: 'album-r' })],
    'shuffle:4:playlist-r:once', { alsoNaive: true });
  v('an album track from its open album: the album', 'of', [st({ current: on(RA[1], ALB), episodeQueue: RA, episodeQueueOwner: ALB })],
    'tracks:album-r:4:complete:once', { alsoNaive: true });
  v('an album track, a playlist opened after (album kept): the album, never the playlist', 'of',
    [st({ current: on(RA[1], ALB), episodeQueue: LP.episodes, episodeQueueOwner: PL, keptQueue: LA })], 'tracks:album-r:4:complete:once');
  v('the album on REPEAT: repeats', 'of', [st({ current: on(RA[1], ALB), episodeQueue: RA, episodeQueueOwner: ALB, repeatList: 'album-r' })],
    'tracks:album-r:4:complete:repeat');
  v('a song from Up Next: nothing (Up Next is on disk already)', 'of',
    [st({ current: on(RA[1], ALB), listenQueue: [{ episode: RA[1], podcast: ALB }], episodeQueue: RA, episodeQueueOwner: ALB })], null);
  v('a podcast episode: nothing (its list is no track list)', 'of', [st({ current: on(RT[1], TALK), episodeQueue: RT, episodeQueueOwner: TALK })], null);
  v('a song its open list does not hold: nothing', 'of', [st({ current: on(ep(ALB, 7), ALB), episodeQueue: RA, episodeQueueOwner: ALB })], null);
  v('nothing playing: nothing', 'of', [st({ episodeQueue: RA, episodeQueueOwner: ALB })], null, { alsoNaive: true });

  // ── What goes to disk ───────────────────────────────────────────────────
  v('an album shuffle: one show for four rows, no value block, no show notes', 'pack',
    [{ kind: 'shuffle', items: SH, source: null, repeat: false }, on(RA[2], ALB), 400],
    { kind: 'shuffle', rows: 4, shows: 1, first: 'album-r-2', complete: null, value: false, notes: false });
  v('a favorites shuffle: each row its own show', 'pack',
    [{ kind: 'shuffle', items: FAV, source: null, repeat: false }, on(FAV[0].episode, FAV[0].podcast), 400],
    { kind: 'shuffle', rows: 3, shows: 3, first: 'album-r-0', complete: null, value: false, notes: false });
  v('an album in order: its rows, complete', 'pack',
    [{ kind: 'tracks', list: LA, repeat: false }, on(RA[1], ALB), 400],
    { kind: 'tracks', rows: 4, shows: 0, first: 'album-r-0', complete: true, value: false, notes: false });
  v('past the cap, a window around the PLAYING row, and never complete', 'pack',
    [{ kind: 'tracks', list: LA, repeat: false }, on(RA[3], ALB), 2],
    { kind: 'tracks', rows: 2, shows: 0, first: 'album-r-2', complete: false, value: false, notes: false });
  v('a shuffle past the cap keeps the playing row', 'pack',
    [{ kind: 'shuffle', items: SH, source: null, repeat: false }, on(RA[1], ALB), 2],
    { kind: 'shuffle', rows: 2, shows: 1, first: 'album-r-3', complete: null, value: false, notes: false });

  // ── What comes back from disk ───────────────────────────────────────────
  const packed = packPlayList({ kind: 'shuffle', items: SH, source: null, repeat: false }, on(RA[2], ALB));
  const rawShuffle = (over = {}) => ({ ...JSON.parse(JSON.stringify(packed)), ...over });
  const withValue = rawShuffle();
  withValue.shows[0].value = VAL;
  withValue.items[0][1].value = VAL;
  const badShow = rawShuffle();
  badShow.items[1][0] = 7;
  const noFile = rawShuffle();
  delete noFile.items[2][1].enclosureUrl;
  const funded = rawShuffle();
  funded.shows[0].funding = [{ url: 'javascript:alert(1)' }, { url: 'https://support.example/x' }];
  v('a packed album shuffle reads back whole', 'read', [rawShuffle()], { list: 'shuffle:4:-:once', value: false, funding: '[null,null,null,null]' }, { alsoNaive: true });
  v('a value block on disk is dropped, on a row and on a show', 'read', [withValue], { list: 'shuffle:4:-:once', value: false, funding: '[null,null,null,null]' });
  v('an item whose show is missing is dropped, the rest survive', 'read', [badShow], { list: 'shuffle:3:-:once', value: false, funding: '[null,null,null]' });
  v('an item with no file is dropped', 'read', [noFile], { list: 'shuffle:3:-:once', value: false, funding: '[null,null,null]' });
  v('a funding link that is not http(s) is dropped', 'read', [funded],
    { list: 'shuffle:4:-:once', value: false, funding: JSON.stringify(Array(4).fill([{ url: 'https://support.example/x' }])) });
  // `httpUrl` hands back `URL.href`, so a link with no path gains a `/`: an
  // equality test against it dropped a valid SUPPORT link from every row.
  const bareHost = rawShuffle();
  bareHost.shows[0].funding = [{ url: 'https://support.example', message: 'Support' }];
  v('a funding link with no path is kept, in its parsed form', 'read', [bareHost],
    { list: 'shuffle:4:-:once', value: false, funding: JSON.stringify(Array(4).fill([{ url: 'https://support.example/', message: 'Support' }])) });
  v('REPEAT on a shuffle no playlist started: once', 'read', [rawShuffle({ repeat: true })], { list: 'shuffle:4:-:once', value: false, funding: '[null,null,null,null]' });
  const tracks = JSON.parse(JSON.stringify(packPlayList({ kind: 'tracks', list: LP, repeat: true }, on(RA[1], PL))));
  tracks.episodes.push({ id: 99, guid: 'unresolved', enclosureUrl: '' }, { guid: 'no-id', enclosureUrl: 'https://cdn.example/n.mp3' });
  v('a playlist in order: an unresolved row stays a row, a row with no id goes', 'read', [tracks],
    { list: 'tracks:playlist-r:3:complete:repeat', value: false, funding: '[]' });
  v('a list with no owner id: nothing', 'read', [{ ...tracks, owner: { podcastGuid: 'playlist-r' } }], null);
  const many = { v: 1, kind: 'tracks', repeat: false, complete: true, owner: { id: 1 },
    episodes: Array.from({ length: PLAY_LIST_CAP + 5 }, (_, i) => ({ id: i, guid: `m${i}`, enclosureUrl: 'https://cdn.example/m.mp3' })) };
  v('more rows than the cap: cut to the cap', 'read', [many], { list: `tracks:undefined:${PLAY_LIST_CAP}:complete:once`, value: false, funding: '[]' });
  v('another version: nothing', 'read', [rawShuffle({ v: 2 })], null);
  v('an array: nothing', 'read', [[packed]], null);
  v('null: nothing', 'read', [null], null, { alsoNaive: true });

  // ── What a load puts back beside the restored song ──────────────────────
  const storedShuffle = readPlayList(rawShuffle());
  const storedAlbum = readPlayList(JSON.parse(JSON.stringify(packPlayList({ kind: 'tracks', list: LA, repeat: false }, on(RA[1], ALB)))));
  const storedRepeat = readPlayList(JSON.parse(JSON.stringify(packPlayList({ kind: 'tracks', list: LA, repeat: true }, on(RA[1], ALB)))));
  const storedPlShuffle = readPlayList(JSON.parse(JSON.stringify(packPlayList({ kind: 'shuffle', items: SH.map((i) => ({ ...i, podcast: PL })), source: 'playlist-r', repeat: true }, on(RA[2], PL)))));
  const NONE = { shuffle: null, episodeQueue: null, keptQueue: null, repeatList: null };
  v('a stored shuffle that holds the song: the shuffle', 'restore', [storedShuffle, on(RA[0], ALB), null], { ...NONE, shuffle: 4 });
  v('a stored shuffle that does not hold the song (it was left): nothing', 'restore', [storedShuffle, on(ep(ALB, 7), ALB), null], null, { alsoNaive: true });
  v('a playlist shuffle on REPEAT: the shuffle and REPEAT', 'restore', [storedPlShuffle, on(RA[0], PL), null], { ...NONE, shuffle: 4, repeatList: 'playlist-r' });
  v('the album in order, no page written yet: into episodeQueue', 'restore', [storedAlbum, on(RA[2], ALB), null], { ...NONE, episodeQueue: 'album-r' });
  v('the album in order, another show\'s page written: kept', 'restore', [storedAlbum, on(RA[2], ALB), TALK], { ...NONE, keptQueue: 'album-r' });
  v('the album in order, its own page written already: nothing to add', 'restore', [storedAlbum, on(RA[2], ALB), ALB], NONE);
  v('the album on REPEAT: REPEAT comes back', 'restore', [storedRepeat, on(RA[2], ALB), null], { ...NONE, episodeQueue: 'album-r', repeatList: 'album-r' });
  v('the album\'s rows, a song of ANOTHER show: nothing', 'restore', [storedAlbum, on(RA[2], PL), null], null, { alsoNaive: true });
  v('the album\'s rows, a song it does not hold: nothing', 'restore', [storedAlbum, on(ep(ALB, 7), ALB), null], null, { alsoNaive: true });
  v('nothing stored: nothing', 'restore', [null, on(RA[2], ALB), null], null, { alsoNaive: true });
  compare('the cap is a number this repo states', PLAY_LIST_CAP, 400);

  for (const x of vv) compare(x.label, real[x.kind](...x.args), x.expect);
  const invoke = (impl, x) => {
    try {
      return JSON.stringify((impl === 'real' ? real : naive)[x.kind](...x.args));
    } catch (e) {
      return `threw ${(e && e.message) || e}`;
    }
  };
  replayVectors({ vectors: vv, invoke, fail: (msg) => { failures += 1; console.error(`  FAIL  ${msg}`); } });
}

if (failures) {
  console.error(`\n${failures} queue check(s) FAILED.`);
  process.exit(1);
}
console.log('\nAll queue checks passed.');
