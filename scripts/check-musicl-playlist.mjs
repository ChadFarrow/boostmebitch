// Pins `parsePlaylistRemoteItems` — the reader that turns a
// `<podcast:medium>musicL</podcast:medium>` playlist's channel into its track
// list, and therefore decides what a listener is shown, what they can play,
// and which identifiers a favorite writes to a SHARED kind:10333 event.
//
// A playlist publishes no `<item>` elements at all: the whole document is
// channel-level `<podcast:remoteItem feedGuid=… itemGuid=…/>`. So this parser
// is not one field of a feed, it IS the feed, and both failure directions are
// silent:
//
//   OVER-ACCEPT  A `<podcast:podroll>` entry is a recommended SHOW and a
//                `<podcast:liveItem>`'s remoteItem is one broadcast's current
//                song. Either read as a track puts rows in the list the
//                curator never published — and a heart on one writes an entry
//                naming a FEED as if it were an item, to a shared list with no
//                undo. An `x-feedGuid` decoy is the same substitution
//                `readAttr` documents, arriving through a new parser.
//
//   UNDER-ACCEPT An empty result renders as a playlist with no tracks, which
//                is indistinguishable from a feed that failed to load.
//
// Imports the REAL shipping parser, never a copy — a reimplementation stays
// green while the module drifts, which is the exact failure this exists to
// catch. Same arrangement as `check:feedxml` and `check:npub`, and it works for
// the same reason: `lib/feed-xml.ts` loads under
// `node --experimental-strip-types`. That is why the parser lives there rather
// than in `lib/pi.ts`, which cannot be loaded that way.
//
// Deliberately does NOT run `scripts/import-free.mjs`: `lib/feed-xml.ts` is not
// one of the modules that scan covers — it imports `nostr-tools`. See the note
// at the top of `scripts/check-feedxml.mjs`.
//
// FIXTURES COME FROM THE WIRE. The awkward shapes below are lifted verbatim
// from ChadFarrow/chadf-musicl-playlists HGH-music-playlist.xml: a colon-
// delimited `indiesats:npub…:…` item guid, a Mongo-style triple, a bare MP3
// URL, and a genuinely repeated pair (that feed writes 1770 entries of which
// 1217 are distinct). Real wire data carries the shapes nobody invents — a
// UUID-gated item parser would look correct forever against synthetic vectors.
import { parsePlaylistRemoteItems, parsePublisherMediums, channelSlice, MAX_PLAYLIST_REFS, parseItemEnclosure, parseFeedMakers } from '../lib/feed-xml.ts';
import { isPlaylistMedium, playsAsTracks, playlistCoverFallback, PLAYLIST_COVER_STYLE, filterPlaylistsByQuery, nearPlaylistsByQuery, matchPlaylistsByQuery, editDistanceWithin, rankPlaylistsFirst, rankPlaylistSearch, playlistMatch, rankPublishersFirst, piRecordIsBlank, mergeRssOverPi, recordToShow, payableValue, feedItemValue, feedEnclosure, valueNotRead, boostGate, withoutStoredValue, carriesV4V, PLAYLIST_MEDIUMS, SEARCH_TYPES, parseSearchType, matchesSearchType, mergeSearchLanes, curatedNotListed, feedUrlKey, piConfirmedMisses, readsEpisodeDocs, readsTranscript, transcriptWord, feedUrlsMatchBarWhitespace, countRequestUrls, countBatches, readTrackCounts, readPlaylistMakers, PLAYLIST_COUNT_MAX } from '../lib/util.ts';
import { curatedCopyKey, parseCuratedCopy } from '../lib/curated-copy.ts';
import { readFileSync } from 'node:fs';
import { replayVectors } from './replay-vectors.mjs';

let failures = 0;
const fail = (msg) => { console.error('  ✗ ' + msg); failures++; };
const ok = (msg) => console.log('  ok    ' + msg);

const ri = (feedGuid, itemGuid) =>
  `<podcast:remoteItem feedGuid="${feedGuid}" itemGuid="${itemGuid}"/>`;

const wrap = (inner) =>
  `<rss version="2.0" xmlns:podcast="https://podcastindex.org/namespace/1.0">\n`
  + `  <channel>\n    <title>ChadF Homegrown Hits Music Playlist</title>\n`
  + `    <podcast:medium>musicL</podcast:medium>\n${inner}\n  </channel>\n</rss>`;

// Real guids from the live feed.
const G1 = '19215795-6853-5a12-8f84-8fe4d877ed53';
const I1 = '2c7ca646-ac69-44bb-a0de-c13297e0ad7b';
const G2 = '606dd394-6294-53cd-ba85-9ea5ca59407b';
const I2 = 'indiesats:npub13jml82yy69370amnfl0tfsreyg5hjqwxsmnttxv7g27usl8w5h5qnvtmat:54594dfd3ad9620fcc05d89caf2dd2a78bfe67790c76d85457130a4bcb804006';
const G3 = '054525df-0123-5647-8421-dd9083e56636';
const I3 = '5e8e4af89f932a4f8dc55486:5e8f306098ae344efaa56591:6a84edb7cbad795462a3342c';
const G4 = 'e64ef270-728d-51f0-8052-9fed4883f662';
const I4 = 'https://www.falsefinish.club/wp-content/uploads/2023/05/03.-Rings-of-Saturn_24Bit_Aria_Master_MTC.mp3';
const G5 = 'a2d2e313-9cbd-5169-b89c-ab07b33ecc33';
const I5 = '1c8b3ce3-45b6-4f7e-b5d6-10568e3328e4';

/**
 * Every vector is recorded as a CALL, and the replay at the foot of this file
 * walks the whole list. CLAUDE.md's rule: `check-assetlinks.mjs` shipped with a
 * header claiming a total replay and a footer naming six of twenty-nine by
 * hand, so a whole section sat green having been compared against nothing.
 * A vector cannot be added here without also being proved.
 */
const vectors = [];
function vec(label, xml, expect, opts = {}) {
  vectors.push({ label, args: [xml], expect, ...opts });
}

// ── MUST READ: ordinary playlists ───────────────────────────────────────────
vec(
  'a plain pair, exactly as the live feed writes it',
  wrap(`    ${ri(G1, I1)}`),
  [{ feedGuid: G1, itemGuid: I1 }],
  { alsoNaive: true },
);
vec(
  'a colon-delimited indiesats item guid (real wire)',
  wrap(`    ${ri(G2, I2)}`),
  [{ feedGuid: G2, itemGuid: I2 }],
  { alsoNaive: true },
);
vec(
  'a Mongo-style triple item guid (real wire)',
  wrap(`    ${ri(G3, I3)}`),
  [{ feedGuid: G3, itemGuid: I3 }],
  { alsoNaive: true },
);
vec(
  'a bare MP3 URL as the item guid (real wire)',
  wrap(`    ${ri(G4, I4)}`),
  [{ feedGuid: G4, itemGuid: I4 }],
  { alsoNaive: true },
);
// NOT `alsoNaive`, and it used to be — wrongly. It sits in this must-read group
// because it is an ordinary playlist, and it was given the group's exemption by
// proximity. But `naive()`'s attribute reader is `/feedGuid="([^"]*)"/`,
// double-quote only, so a single-quoted attribute returns NOTHING there while the
// real parser reads it. The vector discriminates, and marking it exempt asserted
// it against nothing. Found by making the shared replay test `differs` for an
// exempt vector (`scripts/replay-vectors.mjs`).
vec(
  'single quotes and a paired (non self-closing) tag still read',
  wrap(`    <podcast:remoteItem feedGuid='${G1}' itemGuid='${I1}'></podcast:remoteItem>`),
  [{ feedGuid: G1, itemGuid: I1 }],
);
vec(
  'attributes in the other order, with newlines between them',
  wrap(`    <podcast:remoteItem\n      itemGuid="${I5}"\n      feedGuid="${G5}"\n    />`),
  [{ feedGuid: G5, itemGuid: I5 }],
  { alsoNaive: true },
);
// NOT `alsoNaive`: `naive()` returns the attribute's raw bytes. Verbatim from
// ChadFarrow/chadf-musicl-playlists smallgroup-shows-playlist.xml (2026-10-23),
// a `podcastL` whose MMO entries escape the `&` of a WordPress permalink guid.
// Podcast Index holds `…&p=5224` (MMO #240); the raw `…&amp;p=5224` it was
// asked for resolves to nothing, so all four MMO rows read "not in Podcast
// Index" — and a heart on one would write the escaped guid to kind:10333.
vec(
  'an escaped & in a permalink item guid is decoded (real wire)',
  wrap('    <podcast:remoteItem feedGuid="31740861-81e8-5dda-8801-a2abb2634271" feedUrl="https://mmo.show/wp-content/feed.xml" itemGuid="https://mmo.show/?post_type=podcast&amp;p=5224"/>'),
  [{ feedGuid: '31740861-81e8-5dda-8801-a2abb2634271', itemGuid: 'https://mmo.show/?post_type=podcast&p=5224' }],
);

// ── ORDER IS THE DATA ───────────────────────────────────────────────────────
// A playlist's running order is the order the entries are written in, and
// nothing on an entry restates it. Re-sorting or re-grouping loses it silently.
vec(
  'wire order is preserved across three entries',
  wrap(`    ${ri(G3, I3)}\n    ${ri(G1, I1)}\n    ${ri(G2, I2)}`),
  [
    { feedGuid: G3, itemGuid: I3 },
    { feedGuid: G1, itemGuid: I1 },
    { feedGuid: G2, itemGuid: I2 },
  ],
  { alsoNaive: true },
);
// ── EPISODE CAPTIONS ────────────────────────────────────────────────────────
// Three of the six below are `alsoNaive`: applying a caption FORWARD, leaving
// pre-marker items uncaptioned and treating a blank as no caption are what any
// reasonable implementation does, so they pin behaviour without discriminating.
// The three that bite are the ones with a real trap in them — the `purpose`
// filter, decoding, and dedupe keeping the first caption.
// `<podcast:txt purpose="episode">` marks which show a run of tracks came from.
// Every playlist in the collection that has them puts the marker BEFORE its run
// (HGH has 148, MMM 151), so a caption applies forward, never backward.
vec(
  'a marker captions the items that FOLLOW it, one group each',
  wrap(
    `    <podcast:txt purpose="episode">Homegrown Hits - Episode 147</podcast:txt>\n`
    + `    ${ri(G1, I1)}\n`
    + `    <podcast:txt purpose="episode">Homegrown Hits - Episode 146</podcast:txt>\n`
    + `    ${ri(G2, I2)}`,
  ),
  [
    { feedGuid: G1, itemGuid: I1, episode: 'Homegrown Hits - Episode 147' },
    { feedGuid: G2, itemGuid: I2, episode: 'Homegrown Hits - Episode 146' },
  ],
  { alsoNaive: true },
);
vec(
  'items before the first marker carry no caption',
  wrap(
    `    ${ri(G1, I1)}\n`
    + `    <podcast:txt purpose="episode">Episode 2</podcast:txt>\n`
    + `    ${ri(G2, I2)}`,
  ),
  [
    { feedGuid: G1, itemGuid: I1 },
    { feedGuid: G2, itemGuid: I2, episode: 'Episode 2' },
  ],
  { alsoNaive: true },
);
vec(
  'a NON-episode purpose does not caption anything',
  // Every playlist in the collection carries `purpose="source-feed"`, and other
  // feeds carry verification tokens and npubs under the same tag. Reading an
  // unqualified <podcast:txt> as a caption would print a feed URL as a heading.
  wrap(
    `    <podcast:txt purpose="source-feed">https://feed.homegrownhits.xyz/feed.xml</podcast:txt>\n`
    + `    ${ri(G1, I1)}`,
  ),
  [{ feedGuid: G1, itemGuid: I1 }],
);
vec(
  'an empty marker clears the caption rather than captioning with a blank',
  wrap(
    `    <podcast:txt purpose="episode">Episode 9</podcast:txt>\n`
    + `    ${ri(G1, I1)}\n`
    + `    <podcast:txt purpose="episode">   </podcast:txt>\n`
    + `    ${ri(G2, I2)}`,
  ),
  [{ feedGuid: G1, itemGuid: I1, episode: 'Episode 9' }, { feedGuid: G2, itemGuid: I2 }],
  { alsoNaive: true },
);
vec(
  'a caption is entity- and CDATA-decoded',
  wrap(
    `    <podcast:txt purpose="episode"><![CDATA[Mutton, Mead &amp; Music 150]]></podcast:txt>\n`
    + `    ${ri(G1, I1)}`,
  ),
  [{ feedGuid: G1, itemGuid: I1, episode: 'Mutton, Mead & Music 150' }],
);
vec(
  'a duplicate keeps the caption of its FIRST (newest) appearance',
  wrap(
    `    <podcast:txt purpose="episode">Episode 147</podcast:txt>\n`
    + `    ${ri(G1, I1)}\n`
    + `    <podcast:txt purpose="episode">Episode 12</podcast:txt>\n`
    + `    ${ri(G1, I1)}\n`
    + `    ${ri(G2, I2)}`,
  ),
  [
    { feedGuid: G1, itemGuid: I1, episode: 'Episode 147' },
    { feedGuid: G2, itemGuid: I2, episode: 'Episode 12' },
  ],
);
// ── PLAY COUNTS ─────────────────────────────────────────────────────────────
// `<podcast:txt purpose="playcount">24 plays</podcast:txt>` is what the
// Greatest Hits playlist writes above each run of tracks — "organized by play
// count", 24 down to 2. It is carried as a NUMBER: the row prints it, so the
// marker's free text never reaches the screen, and a marker without a leading
// integer stamps nothing. naive() reads every <podcast:txt> as an episode
// caption, so it captions these runs with "24 plays" as a heading instead.
vec(
  'a playcount marker stamps the items that FOLLOW it with a number',
  wrap(
    `    <podcast:txt purpose="playcount">24 plays</podcast:txt>\n`
    + `    ${ri(G1, I1)}\n`
    + `    ${ri(G2, I2)}\n`
    + `    <podcast:txt purpose="playcount">21 plays</podcast:txt>\n`
    + `    ${ri(G3, I3)}`,
  ),
  [
    { feedGuid: G1, itemGuid: I1, plays: 24 },
    { feedGuid: G2, itemGuid: I2, plays: 24 },
    { feedGuid: G3, itemGuid: I3, plays: 21 },
  ],
);
vec(
  'a bare number is a count; a marker with no leading integer stamps nothing',
  wrap(
    `    <podcast:txt purpose="playcount">17</podcast:txt>\n`
    + `    ${ri(G1, I1)}\n`
    + `    <podcast:txt purpose="playcount">plays: 16</podcast:txt>\n`
    + `    ${ri(G2, I2)}`,
  ),
  [{ feedGuid: G1, itemGuid: I1, plays: 17 }, { feedGuid: G2, itemGuid: I2 }],
);
vec(
  'zero plays and an empty marker both CLEAR the count rather than carry it',
  // A track on a most-played list with zero plays is a data error, and the
  // previous run's number must not be carried onto a run whose marker is blank.
  wrap(
    `    <podcast:txt purpose="playcount">3 plays</podcast:txt>\n`
    + `    ${ri(G1, I1)}\n`
    + `    <podcast:txt purpose="playcount">0 plays</podcast:txt>\n`
    + `    ${ri(G2, I2)}\n`
    + `    <podcast:txt purpose="playcount">2 plays</podcast:txt>\n`
    + `    ${ri(G3, I3)}\n`
    + `    <podcast:txt purpose="playcount"></podcast:txt>\n`
    + `    ${ri(G4, I4)}`,
  ),
  [
    { feedGuid: G1, itemGuid: I1, plays: 3 },
    { feedGuid: G2, itemGuid: I2 },
    { feedGuid: G3, itemGuid: I3, plays: 2 },
    { feedGuid: G4, itemGuid: I4 },
  ],
);
vec(
  'episode captions and play counts are INDEPENDENT states',
  // Neither marker kind clears the other: a playlist that publishes both keeps
  // its heading across a count change and its count across an episode change.
  wrap(
    `    <podcast:txt purpose="episode">Episode 9</podcast:txt>\n`
    + `    <podcast:txt purpose="playcount">5 plays</podcast:txt>\n`
    + `    ${ri(G1, I1)}\n`
    + `    <podcast:txt purpose="episode">Episode 8</podcast:txt>\n`
    + `    ${ri(G2, I2)}\n`
    + `    <podcast:txt purpose="playcount">4 plays</podcast:txt>\n`
    + `    ${ri(G3, I3)}`,
  ),
  [
    { feedGuid: G1, itemGuid: I1, episode: 'Episode 9', plays: 5 },
    { feedGuid: G2, itemGuid: I2, episode: 'Episode 8', plays: 5 },
    { feedGuid: G3, itemGuid: I3, episode: 'Episode 8', plays: 4 },
  ],
);
vec(
  'a duplicate keeps the count of its FIRST appearance',
  wrap(
    `    <podcast:txt purpose="playcount">12 plays</podcast:txt>\n`
    + `    ${ri(G1, I1)}\n`
    + `    <podcast:txt purpose="playcount">2 plays</podcast:txt>\n`
    + `    ${ri(G1, I1)}`,
  ),
  [{ feedGuid: G1, itemGuid: I1, plays: 12 }],
);

// ── DEDUPE ──────────────────────────────────────────────────────────────────
// Not cosmetic. `playNext`/`playPrev` locate the current track with
// `findIndex(e => e.id === …)` and a row's React key is that id, so two rows
// sharing one make the second unreachable. The FIRST occurrence wins, which is
// what keeps the curator's order intact.
vec(
  'a repeated pair appears once, at its FIRST position',
  wrap(`    ${ri(G1, I1)}\n    ${ri(G2, I2)}\n    ${ri(G1, I1)}`),
  [{ feedGuid: G1, itemGuid: I1 }, { feedGuid: G2, itemGuid: I2 }],
);
vec(
  'the same item guid under a different feed guid is a DIFFERENT track',
  wrap(`    ${ri(G1, I1)}\n    ${ri(G5, I1)}`),
  [{ feedGuid: G1, itemGuid: I1 }, { feedGuid: G5, itemGuid: I1 }],
  { alsoNaive: true },
);

// ── MUST NOT READ ───────────────────────────────────────────────────────────
vec(
  'a <podcast:podroll> entry is a recommended SHOW, never a track',
  wrap(
    `    <podcast:podroll>\n`
    + `      <podcast:remoteItem feedGuid="${G5}" feedUrl="https://example.com/f.xml"/>\n`
    + `      ${ri(G3, I3)}\n`
    + `    </podcast:podroll>\n`
    + `    ${ri(G1, I1)}`,
  ),
  [{ feedGuid: G1, itemGuid: I1 }],
);
vec(
  "a <podcast:liveItem>'s remoteItem is one broadcast's current song, not a track",
  wrap(
    `    <podcast:liveItem status="live">\n`
    + `      <title>On air</title>\n`
    + `      ${ri(G3, I3)}\n`
    + `    </podcast:liveItem>\n`
    + `    ${ri(G1, I1)}`,
  ),
  [{ feedGuid: G1, itemGuid: I1 }],
);
vec(
  'an x-feedGuid decoy ahead of the real attribute does not win',
  wrap(`    <podcast:remoteItem x-feedGuid="DECOY-FEED" feedGuid="${G1}" itemGuid="${I1}"/>`),
  [{ feedGuid: G1, itemGuid: I1 }],
);
vec(
  'an x-itemGuid decoy ahead of the real attribute does not win',
  wrap(`    <podcast:remoteItem feedGuid="${G1}" x-itemGuid="DECOY-ITEM" itemGuid="${I1}"/>`),
  [{ feedGuid: G1, itemGuid: I1 }],
);
// These two are exempt because `naive()` happens to require both attributes as
// well — that is a property of THESE INPUTS, not a hole in the real parser. The
// rule they pin still matters (a podroll-shaped entry outside a podroll block
// must not become a track), and the discriminating cases for it are the podroll
// and liveItem vectors above.
vec(
  'a podroll-shaped entry (feedUrl, no itemGuid) is not a track',
  wrap(`    <podcast:remoteItem feedGuid="${G5}" feedUrl="https://example.com/f.xml"/>\n    ${ri(G1, I1)}`),
  [{ feedGuid: G1, itemGuid: I1 }],
  { alsoNaive: true },
);
vec(
  'an entry with no feedGuid is dropped — an item guid alone is not a lookup key',
  wrap(`    <podcast:remoteItem itemGuid="${I1}"/>\n    ${ri(G2, I2)}`),
  [{ feedGuid: G2, itemGuid: I2 }],
  { alsoNaive: true },
);
vec(
  'an over-long feedGuid is refused (matches the batch route cap)',
  wrap(`    ${ri('g'.repeat(121), I1)}\n    ${ri(G1, I1)}`),
  [{ feedGuid: G1, itemGuid: I1 }],
);
vec(
  'an over-long itemGuid is refused (matches the batch route cap)',
  wrap(`    ${ri(G1, 'i'.repeat(2049))}\n    ${ri(G2, I2)}`),
  [{ feedGuid: G2, itemGuid: I2 }],
);
vec(
  'an empty playlist reads as empty, not as a parse failure',
  wrap('    <podcast:txt purpose="episode">Nothing yet</podcast:txt>'),
  [],
  { alsoNaive: true },
);

// ---------------------------------------------------------------------------
console.log('\nparsePlaylistRemoteItems reads what a playlist declares, and nothing else');
// ---------------------------------------------------------------------------
const real = (xml) => parsePlaylistRemoteItems(channelSlice(xml));

for (const v of vectors) {
  const got = real(...v.args);
  const want = v.expect;
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    fail(`${v.label}\n          got  ${JSON.stringify(got)}\n          want ${JSON.stringify(want)}`);
  } else {
    ok(v.label);
  }
}

// ---------------------------------------------------------------------------
console.log('\nThe feed-supplied list is capped, and the cap is reported by its constant');
// ---------------------------------------------------------------------------
{
  // `safeFetch` accepts 8 MB, which is roughly 88,000 entries — so without a
  // cap one document decides how much this process allocates.
  const many = Array.from({ length: MAX_PLAYLIST_REFS + 50 },
    (_, i) => ri(G1, `track-${i}`)).join('\n');
  const got = real(wrap(many));
  if (got.length !== MAX_PLAYLIST_REFS) {
    fail(`over-long playlist not capped: got ${got.length}, want ${MAX_PLAYLIST_REFS}`);
  } else if (got[0].itemGuid !== 'track-0') {
    fail('the cap dropped from the FRONT — it must keep the first N, in wire order');
  } else {
    ok(`a ${MAX_PLAYLIST_REFS + 50}-entry playlist is cut to ${MAX_PLAYLIST_REFS}, keeping the first`);
  }
}

// ---------------------------------------------------------------------------
console.log('\nEvery vector is proved against naive()');
// ---------------------------------------------------------------------------
{
  /**
   * What somebody actually writes: scan the whole document for
   * `<podcast:remoteItem>` and pull the two attributes with a plain regex.
   *
   * It passes every ordinary playlist — which is the point, and the reason a
   * vector that only exercises the happy path proves nothing. It is wrong on
   * podroll, on liveItem, on a decoy attribute and on duplicates, and each of
   * those is wrong SILENTLY: the list simply has rows in it that the curator
   * never published.
   */
  const naive = (xml) => {
    const out = [];
    let episode;
    const re = /<podcast:txt[^>]*>([\s\S]*?)<\/podcast:txt>|<podcast:remoteItem\b([^>]*?)\/?>/gi;
    for (const m of xml.matchAll(re)) {
      // Reads EVERY <podcast:txt> as a caption — no `purpose` check, no entity
      // or CDATA decoding. Both are the obvious omission, and both are wrong on
      // the real feeds: every playlist in the collection carries a
      // `purpose="source-feed"` tag, so this captions its first group with a URL.
      if (m[1] !== undefined) { episode = m[1].trim() || undefined; continue; }
      const feedGuid = /feedGuid="([^"]*)"/.exec(m[2])?.[1];
      const itemGuid = /itemGuid="([^"]*)"/.exec(m[2])?.[1];
      if (!feedGuid || !itemGuid) continue;
      out.push(episode ? { feedGuid, itemGuid, episode } : { feedGuid, itemGuid });
    }
    return out;
  };

  const call = (impl, v) => {
    try {
      return JSON.stringify(impl === 'real' ? real(...v.args) : naive(...v.args));
      // A wrong implementation is allowed to throw where the real one returns.
      // That still counts as differing — it is the loudest way to be wrong.
    } catch (e) {
      return `threw ${(e && e.message) || e}`;
    }
  };

  // THE SHARED REPLAY. See `scripts/replay-vectors.mjs` — an
  // `{ alsoNaive: true }` vector used to have its `differs` result discarded, so
  // the exemption hid exactly what it was granted to protect.
  replayVectors({ vectors, invoke: call, fail: fail });
}

// ---------------------------------------------------------------------------
console.log('\nWhich mediums ARE playlists, and which of those play as tracks');
// ---------------------------------------------------------------------------
{
  // The spec gives EVERY medium an `L`-suffixed "list" counterpart, and says a
  // list feed contains only `<podcast:remoteItem>`s. So "a Podcasting 2.0
  // playlist" is that whole set, not `musicL` alone — the LocalBitcoiners
  // community playlist in ChadFarrow/chadf-musicl-playlists is a real `podcastL`
  // with 949 entries and the identical wire shape.
  const isPl = (m) => isPlaylistMedium({ medium: m });

  // The grid BMB draws when a playlist's own cover fails. Can fail: the obvious
  // version keys on `endsWith('l')` or on any medium, and draws a song grid over
  // an ALBUM whose cover failed, or builds a URL from a non-http feed address.
  {
    const fb = playlistCoverFallback;
    const u = 'https://v4vmusic.com/playlist/508a029b-020f-4334-9704-e0a9a5f800fb.xml';
    if (fb({ medium: 'musicL', url: u }) === `/api/playlist-cover?feedUrl=${encodeURIComponent(u)}&v=${PLAYLIST_COVER_STYLE}`) ok('cover fallback: a musicL playlist gets the grid route');
    else fail('cover fallback: a musicL playlist should get the grid route');
    if (fb({ medium: 'music', url: u }) === undefined) ok('cover fallback: an album gets none');
    else fail('cover fallback: an album must get none');
    if (fb({ medium: 'cool', url: u }) === undefined) ok('cover fallback: an unknown medium ending in l gets none');
    else fail('cover fallback: an unknown medium must get none');
    if (fb({ medium: 'musicL', url: 'javascript:alert(1)' }) === undefined && fb({ medium: 'musicL', url: undefined }) === undefined)
      ok('cover fallback: no http(s) feed URL, no route');
    else fail('cover fallback: a non-http feed URL must give no route');
  }
  const tracks = (m) => playsAsTracks({ medium: m });

  for (const m of ['musicL', 'podcastL', 'videoL', 'filmL', 'audiobookL',
    'newsletterL', 'blogL', 'publisherL', 'courseL', 'mixedL',
    // Case is not ours to assume: PI returns the tag verbatim while the RSS
    // parsers lowercase it, so both spellings must reach the same answer.
    'musicl', 'PODCASTL']) {
    if (isPl(m)) ok(`${m} is a playlist`); else fail(`${m} should be a playlist medium`);
  }

  // MUST NOT be playlists. The `endsWith('l')` shortcut passes every row above
  // AND every row here today — no standard medium happens to end in `l` — which
  // is exactly why the allowlist exists: a feed writing `medium="cool"` must not
  // become a playlist, and the next medium the spec adds must not either.
  for (const m of ['music', 'podcast', 'publisher', 'video', 'film', 'audiobook',
    'newsletter', 'blog', 'course', 'mixed', 'cool', 'l', '', undefined]) {
    if (!isPl(m)) ok(`${JSON.stringify(m)} is not a playlist`);
    else fail(`${JSON.stringify(m)} must NOT be read as a playlist`);
  }

  // A `podcastL` is a playlist whose rows are EPISODES. If it played as tracks,
  // a tap would start playback instead of opening the detail view — putting the
  // show notes, chapters, transcript and discussion out of reach, which is the
  // whole reason somebody taps a podcast row.
  for (const m of ['music', 'musicL', 'musicl']) {
    if (tracks(m)) ok(`${m} rows behave as tracks`); else fail(`${m} rows should behave as tracks`);
  }
  for (const m of ['podcastL', 'videoL', 'blogL', 'podcast', 'publisher']) {
    if (!tracks(m)) ok(`${m} rows do NOT behave as tracks`);
    else fail(`${m} rows must not behave as tracks — a row tap has to open the detail view`);
  }
}

// ---------------------------------------------------------------------------
console.log('\nWhich playlists a typed query surfaces');
// ---------------------------------------------------------------------------
{
  // The candidate set comes from /podcasts/bymedium, which byterm cannot filter
  // by medium. Whatever survives this filter is PREPENDED to the user's search
  // results and stamped as a playlist, so both directions cost something: a
  // non-playlist through here is mislabelled above better-ranked results, and an
  // over-eager match buries the show somebody was actually looking for.
  const F = [
    { title: 'ChadF Homegrown Hits Music Playlist', author: 'ChadFarrow', medium: 'musicL' },
    { title: 'Mutton, Mead & Music Playlist', author: 'ChadF', medium: 'musicL' },
    { title: 'LocalBitcoiners Community Playlist', author: 'ChadF', medium: 'podcastL' },
    { title: 'Homegrown Hits', author: 'Various', medium: 'podcast' },   // the SHOW, not a list
  ];
  const q = (s, n = 10) => filterPlaylistsByQuery(F, s, n).map((f) => f.title);
  const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  const cases = [
    ['homegrown', ['ChadF Homegrown Hits Music Playlist'], 'matches a title substring, and NOT the same-named podcast'],
    ['HOMEGROWN', ['ChadF Homegrown Hits Music Playlist'], 'is case-folded'],
    ['chadfarrow', ['ChadF Homegrown Hits Music Playlist'], 'matches the author too'],
    ['mutton music', ['Mutton, Mead & Music Playlist'], 'requires EVERY term, so it does not match on "music" alone'],
    ['localbitcoiners', ['LocalBitcoiners Community Playlist'], 'surfaces a podcastL, not only musicL'],
    ['', [], 'an empty query matches NOTHING — an empty box must not pour the index into the results'],
    ['   ', [], 'a whitespace-only query matches nothing'],
    ['zzzz', [], 'a miss is empty, not everything'],
  ];
  for (const [term, want, why] of cases) {
    if (eq(q(term), want)) ok(`${JSON.stringify(term)} ${why}`);
    else fail(`${JSON.stringify(term)} ${why}\n          got  ${JSON.stringify(q(term))}\n          want ${JSON.stringify(want)}`);
  }

  // Order is Podcast Index's, not ours — this is a filter, not a ranker.
  if (eq(q('playlist'), [F[0].title, F[1].title, F[2].title])) ok('preserves the order PI returned');
  else fail('must preserve PI order');

  // The cap is what stops a broad word jumping the queue ahead of the ranked
  // results. `limit <= 0` returning [] matters: the route passes a constant, and
  // a 0 read as "no limit" would prepend the whole roster.
  if (q('playlist', 2).length === 2) ok('honours the limit'); else fail('limit not honoured');
  if (filterPlaylistsByQuery(F, 'playlist', 0).length === 0) ok('a 0 limit yields nothing, never everything');
  else fail('limit 0 must yield nothing');

  // The medium is re-checked inside the filter rather than trusted from the
  // caller, so a base-medium feed that slipped into the roster cannot be
  // stamped as a playlist.
  const sneaky = [{ title: 'Homegrown Hits', author: 'Various', medium: 'podcast' }];
  if (filterPlaylistsByQuery(sneaky, 'homegrown', 5).length === 0) ok('re-checks the medium; a non-playlist never surfaces');
  else fail('a non-playlist must never surface through the playlist lane');

  // The roster is built by asking PI once per list medium, so the two must not
  // drift: a medium we RECOGNISE but never ASK about is a playlist the lane can
  // never surface.
  if (PLAYLIST_MEDIUMS.every((m) => isPlaylistMedium({ medium: m }))
      && PLAYLIST_MEDIUMS.length === 10) {
    ok(`PLAYLIST_MEDIUMS enumerates all ${PLAYLIST_MEDIUMS.length} list mediums`);
  } else fail('PLAYLIST_MEDIUMS must enumerate exactly the mediums isPlaylistMedium accepts');
}

// ---------------------------------------------------------------------------
console.log('\nWhich playlists a query reaches only through a typo');
// ---------------------------------------------------------------------------
{
  // `/api/search` PROMOTES an exact playlist match above Podcast Index's own
  // ranking and appends a near one after it. So the two directions cost
  // different things: a near match leaking into the exact tier lifts a
  // `mutton` playlist over somebody who typed `button` on purpose, and an exact
  // match leaking into the near tier lists one playlist twice.
  const F = [
    { title: 'ChadF Homegrown Hits Music Playlist', author: 'ChadFarrow', medium: 'musicL' },
    { title: 'Mutton, Mead & Music Playlist', author: 'ChadF', medium: 'musicL' },
    { title: 'LocalBitcoiners Community Playlist', author: 'Øystein', medium: 'podcastL' },
    { title: 'Homegrown Hits', author: 'Various', medium: 'podcast' },   // the SHOW, not a list
  ];
  const near = (s, n = 10) => nearPlaylistsByQuery(F, s, n).map((f) => f.title);
  const both = (s, n = 10) => matchPlaylistsByQuery(F, s, n).map((f) => f.title);
  const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const cases = [
    ['muton', [F[1].title], 'one letter missing finds the playlist'],
    ['mtuton', [F[1].title], 'two letters swapped is ONE edit'],
    ['homegrwn hits', [F[0].title], 'every term must still land, one of them by typo'],
    ['localbitconers', [F[2].title], 'a long word forgives a typo'],
    ['oystein', [F[2].title], 'accents fold away in the near test'],
    ['mutto', [], 'a word on its way to a match is already an EXACT substring, so it is not near'],
    ['mutton', [], 'an exact match is never repeated in the near tier'],
    ['mutten mead', [F[1].title], 'exact and near terms mix'],
    ['muttn zzzz', [], 'one term that lands nowhere sinks the row'],
    ['pod', [], 'a term under four letters forgives nothing'],
    ['homegrwn', [F[0].title], 'the same-named SHOW never surfaces: the medium is re-checked'],
    ['xxxxxx', [], 'two edits is past a six-letter budget'],
    ['', [], 'a blank query matches nothing'],
  ];
  for (const [term, want, why] of cases) {
    if (eq(near(term), want)) ok(`near ${JSON.stringify(term)}: ${why}`);
    else fail(`near ${JSON.stringify(term)}: ${why}\n          got  ${JSON.stringify(near(term))}\n          want ${JSON.stringify(want)}`);
  }
  // `naive()` is the exact matcher: it must miss every typo vector above, or the
  // vector proves nothing about the near tier.
  for (const term of ['muton', 'mtuton', 'homegrwn hits', 'localbitconers', 'mutten mead']) {
    if (filterPlaylistsByQuery(F, term, 10).length === 0) ok(`naive: the exact matcher misses ${JSON.stringify(term)}`);
    else fail(`vector ${JSON.stringify(term)} is not a typo — the exact matcher already finds it`);
  }
  if (eq(both('playlist muton'), [F[1].title])) ok('matchPlaylistsByQuery: a near match alone is returned');
  else fail(`matchPlaylistsByQuery near-only: ${JSON.stringify(both('playlist muton'))}`);
  const tiered = [{ title: 'Muton Mix Playlist', author: '', medium: 'musicL' }, F[1]];
  const order = matchPlaylistsByQuery(tiered, 'mutton', 10).map((f) => f.title);
  if (eq(order, [F[1].title, 'Muton Mix Playlist'])) ok('an exact match outranks a near one even when PI listed it later');
  else fail(`exact-before-near order wrong: ${JSON.stringify(order)}`);
  if (matchPlaylistsByQuery(tiered, 'mutton', 1).length === 1) ok('the limit counts both tiers');
  else fail('the limit must cover exact and near together');
  if (nearPlaylistsByQuery(F, 'muton', 0).length === 0) ok('a 0 limit yields nothing, never everything');
  else fail('limit 0 must yield nothing');
  if (editDistanceWithin('kitten', 'sitting', 3) && !editDistanceWithin('kitten', 'sitting', 2)) ok('editDistanceWithin: kitten → sitting is 3');
  else fail('editDistanceWithin must answer 3 for kitten → sitting');
}

// ---------------------------------------------------------------------------
console.log('\nA matching playlist is lifted out of where PI buried it');
// ---------------------------------------------------------------------------
{
  // VECTORS ARE REAL PRODUCTION RESPONSES, trimmed to the fields that decide the
  // order. Captured from the deployed /api/search on 2026-08-27 — the numbers in
  // `rankPlaylistsFirst`'s doc comment are these, and a synthetic list would not
  // have produced either of them: the `mutton` set is mostly mutton RECIPES and
  // a dog-behaviour show, which is why the playlist sank to eighth, and the
  // `flowgnar` set is the case that stops this from being a blind prepend.
  const MUTTON = [
    { id: 6594523, title: 'Mutton, Mead & Music', author: 'Øystein Berge', medium: 'podcast' },
    { id: 6796971, title: "The Luchi & Mutton's Podcast, Dog Behaviour & Nutrition", author: 'Surabhi Venkatesh', medium: 'podcast' },
    { id: 5368137, title: 'Best of Muttons in the Morning', author: 'Mediacorp', medium: 'podcast' },
    { id: 1276289, title: 'The Mutton Sandwich Podcast', author: 'Mediacorp', medium: 'podcast' },
    { id: 484374, title: 'British Baseball Podcast', author: 'Matthew Mutton', medium: 'podcast' },
    { id: 6803464, title: 'How Mutton Soup Caught Psycho Wife?', author: 'Wronged', medium: 'podcast' },
    { id: 7588571, title: 'Life in Stereo', author: 'Matthew Mutton', medium: 'podcast' },
    { id: 7476088, title: 'Mutton, Mead & Music Playlist', author: '', medium: 'musicL' },
    { id: 7827705, title: 'Adventure Time Together', author: 'Matthew Mutton', medium: 'podcast' },
  ];
  const FLOWGNAR = [
    { id: 6933361, title: 'Flowgnar', author: 'Kyle M. Bondo', medium: 'podcast' },
    { id: 7475965, title: 'Flowgnar Music Playlist', author: '', medium: 'musicL' },
  ];
  const ids = (a) => a.map((f) => f.id);
  const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  // THE BUG THIS FIXES. Position 8 in the live index, behind a dog-behaviour
  // show; second after the fix, under the podcast of the same name.
  const mutton = rankPlaylistsFirst(MUTTON, [], 'mutton', 6);
  if (mutton[1]?.id === 7476088 && mutton[0].id === 6594523) {
    ok('mutton: the playlist moves 8th → 2nd, under the same-named podcast');
  } else fail(`mutton ordering wrong: ${JSON.stringify(ids(mutton).slice(0, 3))}`);
  if (eq(ids(mutton).slice().sort(), ids(MUTTON).slice().sort())) ok('mutton: every result survives, nothing duplicated');
  else fail('mutton: promotion must not drop or duplicate a result');

  // THE CASE THAT STOPS IT BEING A BLIND PREPEND. Already correct in the live
  // index, and must come back byte-identical.
  const flow = rankPlaylistsFirst(FLOWGNAR, [], 'flowgnar', 6);
  if (eq(ids(flow), ids(FLOWGNAR))) ok('flowgnar: PI already had it right, so nothing moves');
  else fail(`flowgnar: must be unchanged, got ${JSON.stringify(ids(flow))}`);

  // A playlist that is ALREADY the leader stays the leader — the head is not
  // held back against itself, which would demote it to second behind a
  // non-match.
  const leadIsList = [FLOWGNAR[1], FLOWGNAR[0]];
  if (eq(ids(rankPlaylistsFirst(leadIsList, [], 'flowgnar', 6)), ids(leadIsList))) {
    ok('a playlist already ranked first stays first');
  } else fail('a leading playlist must not be demoted by its own promotion');

  // Roster-only hits still have a reason to exist, and come AFTER byterm's
  // ranked answers.
  const rosterOnly = [{ id: 999, title: 'Mutton Deep Cuts Playlist', author: '', medium: 'podcastL' }];
  const merged = rankPlaylistsFirst(MUTTON, rosterOnly, 'mutton', 6);
  if (merged[1]?.id === 7476088 && merged[2]?.id === 999) ok('a roster-only playlist lands after byterm\'s, both above the noise');
  else fail(`roster merge wrong: ${JSON.stringify(ids(merged).slice(0, 4))}`);
  if (rankPlaylistsFirst(MUTTON, [MUTTON[7]], 'mutton', 6).filter((f) => f.id === 7476088).length === 1) {
    ok('a playlist in BOTH lanes appears once');
  } else fail('a playlist present in both lanes must not be duplicated');

  // A query matching no playlist must leave the results exactly as PI ranked
  // them — this promotes, it never re-ranks.
  if (eq(ids(rankPlaylistsFirst(MUTTON, [], 'baseball', 6)), ids(MUTTON))) ok('no playlist match ⇒ PI order untouched');
  else fail('a non-matching query must not reorder anything');
  if (eq(rankPlaylistsFirst([], [], 'mutton', 6), [])) ok('an empty result set stays empty');
  else fail('empty in, empty out');
}

// ---------------------------------------------------------------------------
console.log('\nA playlist answers to its own name and its maker, never to what is in it');
// ---------------------------------------------------------------------------
{
  // Chad, 2026-12-19: "it's going to be just the name of it"; "not searching for
  // what's in it, because if I go there and I search for, say, Joe Martin, I just
  // want to find his stuff. And not some playlist some dude made"; and a maker's
  // name finds that maker's playlists. Titles and makers are the live ones.
  const L = (title, author = '') => ({ title, author });
  const MIKE = L("Mike's Mix Tape Music Playlist", 'ChadF');
  const B4TS = L('Behind the Sch3m3s Music Playlist', 'ChadF');
  const MOOD = L("It's A Mood music playlist", 'ChadF');
  const HGH = L('Homegrown Hits - Hitsgiving 2026 (Episode 160)', 'ChadF');
  const GREAT = L("ChadF's Greatest Hits Music Playlist", 'ChadF');
  const MASSIF = L('Massif - Damn Your Idols', 'Ashna');
  const WMB = L('Western Mass Bitcoin Meetup Playlist', 'Reed');
  const cases = [
    [MIKE, 'mikes mix tape', 'name', 'a missing apostrophe'],
    [MIKE, 'MIKE’S MIXTAPE', 'name', 'other capitals, a curly apostrophe, no space'],
    [B4TS, 'behind the schemes', 'name', 'digits in the title read as letters'],
    [B4TS, 'sch3m3s', 'name', 'and as they are written'],
    [MOOD, 'mood', 'name', 'one word of the name'],
    [L('3:33', 'ChadF'), '333', 'name', 'a missing colon'],
    [HGH, 'hitsgiving 2026', 'name', 'a part of the name, past a dash'],
    [L('Mutton, Mead & Music Playlist'), 'mutton mead and music', 'name', '"and" for &'],
    [L('For Sallyforth', 'boo-bury'), 'boo bury', 'maker', 'a maker, without the dash'],
    [MOOD, 'ChadF', 'maker', 'the maker finds a playlist that does not name them'],
    [MOOD, 'Chad F', 'maker', 'the maker with a space in the name'],
    [GREAT, 'chad f', 'name', 'the same words in the title are a name match'],
    [MOOD, 'chadf mood', 'maker', 'maker and name together'],
    [MASSIF, 'ashan', 'near', 'a typo in the maker'],
    // Artists who are in these lists, or whose name only looks like one.
    [GREAT, 'Joe Martin', null, 'an artist is not a playlist'],
    [HGH, 'SOD', null, 'three letters inside "Episode" are not a match'],
    [GREAT, 'test', null, 'nor four inside "Greatest"'],
    [WMB, 'Bass', null, '"Bass" is not a typo for "Mass"'],
    [L('In The Flow'), 'Theo', null, '"Theo" is not a typo for "The"'],
    [MOOD, 'a', null, 'one letter is not a search yet'],
    [MOOD, "' -", null, 'marks alone match nothing'],
  ];
  for (const [f, q, want, why] of cases) {
    const got = playlistMatch(f, q);
    if (got === want) ok(`${JSON.stringify(q)} on ${JSON.stringify(f.title)}: ${want} — ${why}`);
    else fail(`${JSON.stringify(q)} on ${JSON.stringify(f.title)}: ${why}\n          got ${got}, want ${want}`);
  }

  const row = (id, title, author, medium, description) => ({ id, title, author, medium, description, url: `https://example.com/${id}.xml` });
  const ids = (a) => a.map((f) => f.id).join(',');
  const is = (got, want, why) => (ids(got) === want ? ok(why) : fail(`${why}\n          got ${ids(got)}, want ${want}`));

  // "Joe Martin" as PI answers it, with a playlist of his songs that says so in
  // its description, and one found in a lane: neither is listed.
  const JOE = [
    row(1, 'Christian Podcast for Men | Real Men Connect', 'Dr. Joe Martin', 'podcast'),
    row(2, 'Alone In Valentine', 'Joe Martin', 'music'),
    row(3, 'Songs Discovered', 'Pyrohawk', 'musicL', 'Joe Martin, The Doerfels and more'),
    row(4, 'Huntsville Hustle', 'Joe Martin', 'podcast'),
  ];
  is(rankPlaylistSearch(JOE, [row(5, 'Dope Ah Tracks', 'Watusi', 'musicL', 'Joe Martin')], 'Joe Martin', 6),
    '1,2,4', 'Joe Martin: his shows and music, in PI order, and no playlist');

  // A maker's playlists go under the shows and music of that name, above PI's looser rows.
  const ASHNA = [
    row(10, 'The Human Thread', 'Ashna Kalra', 'podcast'),
    row(11, 'Tom Rhodes Smart Camp', 'Tom Rhodes', 'podcast', 'with Ashna'),
    row(12, 'An Ashna Album', 'Ashna', 'music'),
  ];
  const own = [row(20, 'Massif - Damn Your Idols', 'Ashna', 'musicL'), row(21, 'Ashna Mix', 'Ashna', 'musicL'), row(22, 'Ahsna Typo', 'x', 'musicL')];
  is(rankPlaylistSearch(ASHNA, own, 'Ashna', 6), '10,21,12,20,11,22',
    'leader, the playlist NAMED so, music by that name, the maker’s playlist, PI’s looser row, the typo');

  // The name matches past the lift cap follow PI's rows; none is lost or doubled.
  const many = Array.from({ length: 9 }, (_, i) => row(30 + i, `Mix Playlist ${i}`, '', 'musicL'));
  is(rankPlaylistSearch([row(1, 'Playlist', '', 'podcast'), row(2, 'Other', '', 'podcast'), many[8]], many, 'playlist', 6),
    '1,38,30,31,32,33,34,2,35,36,37', 'six are lifted, the other three follow PI');
  is(rankPlaylistSearch(JOE.slice(0, 2), [], 'mutton', 6), '1,2', 'no playlist match ⇒ PI order untouched');
}

// ---------------------------------------------------------------------------
console.log('\nThe saved copy of our playlists: whole, or not used');
// ---------------------------------------------------------------------------
{
  const NOW = Date.UTC(2026, 11, 19);
  const H = 3_600_000;
  const feed = { id: -5, title: '3:33', url: 'https://example.com/333.xml' };
  const t = (v) => parseCuratedCopy(v, NOW, 24 * H);
  const copy = (over) => ({ builtAt: NOW - H, feeds: [feed], ...over });
  if (t(copy())?.feeds.length === 1 && t(copy()).builtAt === NOW - H) ok('a whole copy is used, with its own age');
  else fail('a whole copy must be used');
  for (const [v, why] of [
    [null, 'nothing stored'], ['x', 'not an object'], [copy({ feeds: [] }), 'an empty roster'],
    [copy({ feeds: [feed, { id: 1, title: 'no url' }] }), 'one broken row refuses the whole copy'],
    [copy({ feeds: [{ ...feed, url: 'javascript:alert(1)' }] }), 'an address that is not http(s)'],
    [copy({ builtAt: NOW - 25 * H }), 'older than a day'], [copy({ builtAt: NOW + H }), 'built in the future'],
    [copy({ builtAt: 'now' }), 'no build time'],
  ]) {
    if (t(v) === null) ok(`refused: ${why}`); else fail(`must be refused: ${why}`);
  }
  for (const [k, what] of [['author', 'the matcher reads it'], ['podcastGuid', 'a heart publishes it'], ['medium', 'a heart publishes it']]) {
    if (t(copy({ feeds: [{ ...feed, [k]: { x: 1 } }] })) === null) ok(`refused: a ${k} that is not text (${what})`);
    else fail(`a ${k} that is not text must refuse the copy`);
  }
  const L = ['https://a.example/1.xml', 'https://a.example/2.xml'];
  if (curatedCopyKey('production', 'main', L) !== curatedCopyKey('production', 'main', L.slice(0, 1))
    && curatedCopyKey('production', 'main', L) === curatedCopyKey('production', 'main', [...L])) ok('a deploy with another list of addresses never shares the copy');
  else fail('the copy key must follow the list of addresses');
  if (curatedCopyKey('preview', 'beta', L) !== curatedCopyKey('preview', 'alpha', L)) ok('beta and alpha never share one copy');
  else fail('two branches must not share a copy');
}

// ---------------------------------------------------------------------------
console.log('\nA matching publisher feed is shown first, above PI\'s leader');
// ---------------------------------------------------------------------------
{
  // THE WIRE, NOT A STRUCT. The production `/api/search?q=longy&type=all`
  // answer on 2026-11-16, all 40 rows in order, trimmed to the fields that
  // decide the order. No playlist matches `longy`, so this is byterm's own
  // ranking. The publisher feed is row 37, after 31 of Longy's albums and
  // podcasts by Longie B., Longi Frank and a parish in Longi — Chad: "these
  // should be shown first". Row 1 is a podcast by "Longy, Biz & Burgz", which is
  // why PI's leader is not held here the way `rankPlaylistsFirst` holds it.
  const LONGY = [
    { id: 6464400, title: "NRL Fantasy with The Casual Athlete", author: "Longy, Biz & Burgz", medium: "podcast" },
    { id: 7712919, title: "Songs From The Seaside", author: "Longy", medium: "music" },
    { id: 7697615, title: "Positively Unemployed", author: "Longy", medium: "music" },
    { id: 7695783, title: "Substitute", author: "Longy", medium: "music" },
    { id: 7693865, title: "Healing Hands", author: "Longy", medium: "music" },
    { id: 7688232, title: "Lady, You Shot Me!", author: "Longy", medium: "music" },
    { id: 7569233, title: "Auto Inter Woven Minds", author: "Longy", medium: "music" },
    { id: 7354536, title: "Into the Valueverse 1", author: "Longy - Joe Martin - Nathan Abbott", medium: "music" },
    { id: 7353237, title: "Into the Valueverse - Full Show", author: "Joe Martin - Longy - Nathan Abbott", medium: "music" },
    { id: 7277418, title: "Live at the 606 club", author: "Longy", medium: "music" },
    { id: 7146493, title: "Bringing it all back home to you now", author: "Longy", medium: "music" },
    { id: 7117890, title: "iMerica", author: "Longy", medium: "music" },
    { id: 7273908, title: "You've Got Yourself EP Live", author: "Longy", medium: "music" },
    { id: 7273907, title: "Trust in Life", author: "Longy", medium: "music" },
    { id: 7287540, title: "Katherines Wheel", author: "Longy", medium: "music" },
    { id: 6443203, title: "Katherines Wheel", author: "Longy", medium: "music" },
    { id: 6429328, title: "No one goes cold on my watch", author: "Longy", medium: "music" },
    { id: 6420972, title: "Trust in Life (Single)", author: "Longy", medium: "music" },
    { id: 6459228, title: "Longy presents Mix Sets", author: "Longy", medium: "podcast" },
    { id: 6420987, title: "The Underclass (Single)", author: "Longy", medium: "music" },
    { id: 7471701, title: "Tape Up", author: "Longy", medium: "music" },
    { id: 7471709, title: "The Underclass", author: "Longy", medium: "music" },
    { id: 6424758, title: "iMerica (Single)", author: "Longy", medium: "music" },
    { id: 7133539, title: "I'm Still Here", author: "Longy", medium: "music" },
    { id: 7086566, title: "Live at the 606 club", author: "Longy", medium: "music" },
    { id: 6622967, title: "Who's your boss", author: "Longy", medium: "music" },
    { id: 6560453, title: "Don't Get Me Started", author: "Longy", medium: "music" },
    { id: 6518226, title: "You've Got Yourself EP", author: "Longy", medium: "music" },
    { id: 6459323, title: "Promise to my people", author: "Longy", medium: "music" },
    { id: 6448121, title: "Potential", author: "Longy", medium: "music" },
    { id: 6437660, title: "Tape Up", author: "Longy", medium: "music" },
    { id: 6420986, title: "Akecheta", author: "Longy", medium: "music" },
    { id: 6420990, title: "Trash Talking, Filthy Love", author: "Longy", medium: "music" },
    { id: 254568, title: "Let's Talk About It W/ Longie", author: "Longie B.", medium: "podcast" },
    { id: 3820521, title: "ASCOLTA I GRANDI SUCCESSI DI MUSICA ROCK DI IERI E DI OGGI", author: "Longi Frank", medium: "podcast" },
    { id: 4579880, title: "Parrocchia San Michele Arcangelo – Longi (ME)", author: "", medium: "podcast" },
    { id: 7696544, title: "Longy - Everything", author: "Longy", medium: "publisher" },
    { id: 2110865, title: "EFCA COACHING ACADEMY", author: "LONGY AGOHA TRAINING ACADEMY", medium: "podcast" },
    { id: 6361432, title: "קווארק היקום ומה שבניהם", author: "blondy&longy", medium: "podcast" },
    { id: 972777, title: "Longi Mashale", author: "Batika NGO", medium: "podcast" },
  ];
  const PUB = 7696544;
  const ids = (a) => a.map((f) => f.id);
  const longyIds = ids(LONGY);
  const publisherFirst = [PUB, ...longyIds.filter((i) => i !== PUB)];
  const row = (id) => LONGY.find((f) => f.id === id);

  // What somebody writes: sort every publisher row to the top. It gets the
  // reported case right, which is what makes it tempting. It lifts a publisher
  // the query does not name — byterm runs with `fulltext`, so a publisher that
  // credits a collaborator only in its description comes back for that name —
  // it has no cap, so a word many publishers share pushes PI's whole answer
  // down, and it lifts on a blank query.
  const naive = (feeds) => [
    ...feeds.filter((f) => f.medium === 'publisher'),
    ...feeds.filter((f) => f.medium !== 'publisher'),
  ];

  const vectors = [];
  const vec = (label, args, expect, opts = {}) => vectors.push({ label, args, expect, ...opts });

  // ── The report, and what must keep working ──────────────────────────────
  vec('longy: the publisher moves 37th → 1st, above PI\'s leader', [LONGY, 'longy', 3], publisherFirst, { alsoNaive: true });
  vec('every term in its title: still lifted', [LONGY, 'longy everything', 3], publisherFirst, { alsoNaive: true });
  vec('the query is case-folded', [LONGY, 'LONGY', 3], publisherFirst, { alsoNaive: true });
  vec('no publisher in the results ⇒ PI order untouched', [LONGY.slice(0, 3), 'longy', 3], longyIds.slice(0, 3), { alsoNaive: true });
  vec('a publisher already first stays first', [[row(PUB), ...LONGY.slice(0, 2)], 'longy', 3], [PUB, ...longyIds.slice(0, 2)], { alsoNaive: true });
  // `publisherL` is a LIST of publishers — a playlist. `rankPlaylistsFirst`
  // owns it, and lifting it here would put it above the leader that rule holds.
  vec('a publisherL list is not a publisher', [[LONGY[0], { ...row(PUB), medium: 'publisherL' }], 'longy', 3], [LONGY[0].id, PUB], { alsoNaive: true });
  // The literal `=== 'publisher'` is what `<PodcastRow>` stamps `▸ ALBUMS` by
  // and `<HomePage>` opens the publisher view by. A row lifted on any other
  // spelling would sit first with no stamp and open as a show.
  vec('a medium spelled "Publisher" is not lifted', [[LONGY[0], { ...row(PUB), medium: 'Publisher' }], 'longy', 3], [LONGY[0].id, PUB], { alsoNaive: true });

  // ── What naive() gets wrong ─────────────────────────────────────────────
  vec('a term its title and author lack: not lifted', [LONGY, 'longy seaside', 3], longyIds);
  // Row 8 of the wire answer credits Joe Martin; the publisher does not, so a
  // fulltext hit on its description must not jump the album that names him.
  vec('a publisher only its description could match stays where PI put it', [[row(7354536), row(PUB)], 'joe martin', 3], [7354536, PUB]);
  vec('the cap: a fourth matching publisher keeps its place', [[
    LONGY[0],
    row(PUB),
    { id: 1, title: 'Longy Live', author: 'Longy', medium: 'publisher' },
    { id: 2, title: 'Longy Band', author: 'Longy', medium: 'publisher' },
    { id: 3, title: 'Longy Remixes', author: 'Longy', medium: 'publisher' },
  ], 'longy', 3], [PUB, 1, 2, LONGY[0].id, 3]);
  vec('a blank query lifts nothing', [LONGY, '   ', 3], longyIds);
  vec('a zero cap lifts nothing', [LONGY, 'longy', 0], longyIds);

  const ser = (v) => JSON.stringify(v);
  const invoke = (impl, v) => {
    try {
      return ser(ids((impl === 'real' ? rankPublishersFirst : naive)(...v.args)));
    } catch (e) {
      return `threw ${(e && e.message) || e}`;
    }
  };
  for (const v of vectors) {
    const got = invoke('real', v);
    if (got === ser(v.expect)) ok(v.label);
    else fail(`${v.label}\n          got  ${got}\n          want ${ser(v.expect)}`);
  }
  replayVectors({ vectors, invoke, fail });
}

// ---------------------------------------------------------------------------
console.log('\nWhich search choice lists a publisher: what its feed publishes');
// ---------------------------------------------------------------------------
{
  // Chad, 2026-11-16: "pubfeeds should show up for whatever they are for". Two
  // functions decide it, and both fail SILENTLY:
  //
  //   `parsePublisherMediums` reads the `medium` of a publisher's remoteItems.
  //   Read a podroll entry or a live item's current song and a music publisher
  //   is listed under PODCASTS for a show it only recommends.
  //
  //   `matchesSearchType` puts a publisher under each choice one of those
  //   mediums matches. The obvious version is the one on main before this: a
  //   publisher is a residual "podcast", so a music publisher sits under
  //   PODCASTS and is absent from MUSIC, where somebody looks for an artist.
  //
  // FIXTURES FROM THE WIRE, the remoteItem lines verbatim, read 2026-11-16:
  // Longy's (headstarts.uk, 24 children, all `music`), The Doerfels'
  // (doerfelverse.com, a podroll of 7 plus 23 children: 18 `music`, 1 `podcast`,
  // 4 with no medium) and ChadF's playlist publisher (14 `musicL`).
  const wrap = (inner) => '<?xml version="1.0" encoding="UTF-8"?>\n'
    + '<rss xmlns:podcast="https://podcastindex.org/namespace/1.0" version="2.0">\n  <channel>\n'
    + '    <podcast:medium>publisher</podcast:medium>\n' + inner + '\n  </channel>\n</rss>';
  const LONGY_XML = wrap([
    '        <podcast:remoteItem feedGuid="c5f25062-40b8-4ac4-88d3-a2c3af1f7310" feedUrl="https://headstarts.uk/msp/longy/Healing Hands/Healing_Hands.xml" medium="music" feedImg="https://headstarts.uk/msp/longy/Healing%20Hands/Healing_Fc.jpg">Healing Hands</podcast:remoteItem>',
    '        <podcast:remoteItem feedGuid="337c3158-cd40-5011-aa2c-05f99b095b89" feedUrl="https://headstarts.uk/msp/longy/Auto Inter Woven Minds/auto inter woven minds.xml" medium="music" feedImg="https://headstarts.uk/msp/longy/Auto%20Inter%20Woven%20Minds/AUTO%20INTERWOVEN%20MINDS%20cover.jpg">Auto Inter Woven Minds</podcast:remoteItem>',
  ].join('\n'));
  const DOERFELS_PODROLL = [
    '    <podcast:podroll>',
    '      <podcast:remoteItem feedGuid="5bb8f186-2460-54dc-911d-54f642e8adf6" feedUrl="https://www.sirtjthewrathful.com/wp-content/uploads/2023/08/CityBeach.xml"/>',
    '      <podcast:remoteItem feedGuid="08604071-83cc-5810-bec2-bea0f0cd0033" feedUrl="https://www.doerfelverse.com/feeds/ben-doerfel.xml"/>',
    '    </podcast:podroll>',
  ].join('\n');
  const DOERFELS_XML = wrap([
    DOERFELS_PODROLL,
    '    <podcast:remoteItem medium="music" feedGuid="2b62ef49-fcff-523c-b81a-0a7dde2b0609" feedUrl="https://www.doerfelverse.com/feeds/music-from-the-doerfelverse.xml" feedImg="https://www.doerfelverse.com/art/carol-of-the-bells.png"/>',
    '    <podcast:remoteItem medium="podcast" feedGuid="41aace28-8679-5ef1-9958-75cf76c2b5f0" feedUrl="https://www.doerfelverse.com/feeds/intothedoerfelverse.xml" feedImg="https://www.doerfelverse.com/art/v4v-music-podcast.png"/>',
    '    <podcast:remoteItem feedGuid="75b2ec36-bf48-5950-a104-b77cafc8356b" feedUrl="https://www.doerfelverse.com/feeds/them.xml" feedImg="https://www.doerfelverse.com/art/them.png"/>',
  ].join('\n'));
  const CHADF_XML = wrap(
    '    <podcast:remoteItem medium="musicL" rel="curator" feedGuid="30b31f6c-6b44-4a14-a525-81a8fcd7cb19" feedUrl="https://raw.githubusercontent.com/ChadFarrow/chadf-musicl-playlists/refs/heads/main/docs/IAM-music-playlist.xml" feedImg="https://raw.githubusercontent.com/ChadFarrow/chadf-musicl-playlists/refs/heads/main/docs/IAM-music-playlist.webp"/>',
  );
  const ALBUM = '    <podcast:remoteItem medium="music" feedGuid="c5f25062-40b8-4ac4-88d3-a2c3af1f7310" feedUrl="https://example.com/album.xml"/>';

  const naive = {
    // What somebody writes: every `medium="…"` in the document. It agrees on all
    // three real feeds, which is what makes it tempting.
    mediums: (xml) => [...new Set([...xml.matchAll(/medium="([^"]*)"/g)].map((m) => m[1].toLowerCase()))],
    // The code on main before this: a publisher is in the residual bucket.
    matches: (p, type) => {
      const music = (p.medium ?? '').toLowerCase() === 'music';
      switch (type) {
        case 'all': return true;
        case 'music': return music;
        // #580's DEMU case before a publisher was read: the music half only.
        case 'demu': return music;
        case 'playlist': return isPlaylistMedium(p);
        case 'podcast': return !music && !isPlaylistMedium(p);
        default: return false;
      }
    },
  };
  const real = { mediums: parsePublisherMediums, matches: matchesSearchType };

  const vectors = [];
  const vec = (kind, label, args, expect, opts = {}) => vectors.push({ kind, label, args, expect, ...opts });

  // ── parsePublisherMediums ───────────────────────────────────────────────
  vec('mediums', 'Longy\'s publisher lists music', [LONGY_XML], ['music'], { alsoNaive: true });
  vec('mediums', 'The Doerfels\' lists music and a podcast; an unnamed child adds nothing', [DOERFELS_XML], ['music', 'podcast'], { alsoNaive: true });
  vec('mediums', 'ChadF\'s lists playlists, lower-cased', [CHADF_XML], ['musicl'], { alsoNaive: true });
  vec('mediums', 'a feed that names no medium answers none', [wrap(DOERFELS_PODROLL)], [], { alsoNaive: true });
  // The two scopes. Real podroll entries above carry no medium, so these name
  // one — the spec allows it, and the entry is a recommendation, not a child.
  vec('mediums', 'a podroll entry is a recommended show, not a child', [wrap([
    '    <podcast:podroll>',
    '      <podcast:remoteItem medium="podcast" feedGuid="41aace28-8679-5ef1-9958-75cf76c2b5f0" feedUrl="https://www.doerfelverse.com/feeds/intothedoerfelverse.xml"/>',
    '    </podcast:podroll>',
    ALBUM,
  ].join('\n'))], ['music']);
  vec('mediums', 'a live item\'s current song is not a child', [wrap([
    '    <podcast:remoteItem medium="podcast" feedGuid="41aace28-8679-5ef1-9958-75cf76c2b5f0" feedUrl="https://www.doerfelverse.com/feeds/intothedoerfelverse.xml"/>',
    '    <podcast:liveItem status="live" start="2026-11-16T20:00:00Z">',
    '  ' + ALBUM,
    '    </podcast:liveItem>',
  ].join('\n'))], ['podcast']);
  vec('mediums', 'an x-medium decoy ahead of the real attribute is not read', [wrap(
    '    <podcast:remoteItem x-medium="podcast" medium="music" feedGuid="c5f25062-40b8-4ac4-88d3-a2c3af1f7310" feedUrl="https://example.com/album.xml"/>',
  )], ['music']);
  vec('mediums', 'a value that is not one word is dropped', [wrap(
    '    <podcast:remoteItem medium="music video" feedGuid="c5f25062-40b8-4ac4-88d3-a2c3af1f7310" feedUrl="https://example.com/album.xml"/>',
  )], []);

  // ── matchesSearchType on a publisher row ────────────────────────────────
  const pub = (publisherMediums) => ({ medium: 'publisher', ...(publisherMediums ? { publisherMediums } : {}) });
  vec('matches', 'a music publisher is under MUSIC', [pub(['music']), 'music'], true);
  vec('matches', 'a music publisher is not under PODCASTS', [pub(['music']), 'podcast'], false);
  vec('matches', 'a playlist publisher is under PLAYLISTS', [pub(['musicl']), 'playlist'], true);
  vec('matches', 'a playlist publisher is not under PODCASTS', [pub(['musicl']), 'podcast'], false);
  vec('matches', 'music and a podcast: under MUSIC', [pub(['music', 'podcast']), 'music'], true);
  vec('matches', 'music and a podcast: under PODCASTS too', [pub(['music', 'podcast']), 'podcast'], true, { alsoNaive: true });
  vec('matches', 'a playlist publisher is not under MUSIC', [pub(['musicl']), 'music'], false, { alsoNaive: true });
  vec('matches', 'a video publisher is under PODCASTS, the residual', [pub(['video']), 'podcast'], true, { alsoNaive: true });
  // Unknown — unread in time, or naming nothing — keeps the old place.
  vec('matches', 'unknown: still under PODCASTS', [pub(), 'podcast'], true, { alsoNaive: true });
  vec('matches', 'unknown: not claimed as MUSIC', [pub(), 'music'], false, { alsoNaive: true });
  vec('matches', 'read and naming none: still under PODCASTS', [pub([]), 'podcast'], true, { alsoNaive: true });
  vec('matches', 'a publisher of publishers says nothing: under PODCASTS', [pub(['publisher']), 'podcast'], true, { alsoNaive: true });
  vec('matches', 'a publisher of publishers is not MUSIC', [pub(['publisher']), 'music'], false, { alsoNaive: true });
  // DEMU — Chad, 2026-11-16: "demu publisher should be in music and demu".
  // This is the MUSIC half; the route's `isDemuFeed` then reads the publisher
  // row's own generator and URL (check:demu), so a Fountain publisher of music
  // passes here and is dropped there.
  vec('matches', 'a music publisher is under DEMU (the music half)', [pub(['music']), 'demu'], true);
  vec('matches', 'a playlist publisher is not under DEMU', [pub(['musicl']), 'demu'], false, { alsoNaive: true });
  vec('matches', 'unknown: not claimed as DEMU', [pub(), 'demu'], false, { alsoNaive: true });
  vec('matches', 'every publisher is under ALL', [pub(['music']), 'all'], true, { alsoNaive: true });
  vec('matches', 'no publisher is a person', [pub(['music']), 'npub'], false, { alsoNaive: true });

  const ser = (v) => JSON.stringify(v);
  const invoke = (impl, v) => {
    try {
      return ser((impl === 'real' ? real : naive)[v.kind](...v.args));
    } catch (e) {
      return `threw ${(e && e.message) || e}`;
    }
  };
  for (const v of vectors) {
    const got = invoke('real', v);
    if (got === ser(v.expect)) ok(v.label);
    else fail(`${v.label}\n          got  ${got}\n          want ${ser(v.expect)}`);
  }
  replayVectors({ vectors, invoke, fail });
}

// ---------------------------------------------------------------------------
console.log('\nA feed Podcast Index registered but never parsed');
// ---------------------------------------------------------------------------
{
  // PI's ACTUAL record for ChadF's Greatest Hits playlist, captured from the
  // live index. The file carries a duplicate `xmlns:podcast`, so no XML parser
  // can read it — PI holds the URL with an empty title, a DERIVED v5 guid (it
  // had no <podcast:guid> to record) and the default medium.
  const PI_BLANK = {
    id: 7683902, podcastGuid: 'bdf5a0f9-d803-5d6d-81b6-d99bfba58e4e',
    title: '', author: null, description: '', medium: 'podcast',
  };
  const RSS = {
    id: -1312826522, title: "ChadF's Greatest Hits Music Playlist", author: 'ChadF',
    medium: 'musicl', image: 'https://example.com/gh.png', isPreview: true,
    podcastGuid: undefined,
  };

  for (const [label, v, want] of [
    ["PI's real Greatest Hits record", PI_BLANK, true],
    ['a title of only whitespace', { title: '   ' }, true],
    ['an absent title', {}, true],
    ['a null record', null, true],
    ['an undefined record', undefined, true],
    ['a normal PI record', { title: 'Homegrown Hits Music Playlist' }, false],
  ]) {
    if (piRecordIsBlank(v) === want) ok(`${label} → blank: ${want}`);
    else fail(`${label} should be blank: ${want}`);
  }

  const merged = mergeRssOverPi(PI_BLANK, RSS);
  // What only PI can supply, and what the rest of the app resolves by.
  if (merged.id === 7683902) ok('the repaired record keeps PI\'s feed id');
  else fail(`must keep PI's id, got ${merged.id}`);
  if (merged.podcastGuid === PI_BLANK.podcastGuid) ok('and PI\'s guid, which other clients agree on');
  else fail('must keep PI\'s guid');
  // What the publisher declares, read from the live feed moments ago.
  if (merged.title === RSS.title) ok('the title comes from the feed, so the row is visible at all');
  else fail('the feed\'s title must win over a blank one');
  if (merged.medium === 'musicl') ok('and the medium, so the playlist path engages');
  else fail('the feed\'s medium must win over PI\'s default');
  // PI DOES hold this feed; saying otherwise suppresses share, hearts and URL
  // mirroring for something that resolves by guid on any device.
  if (merged.isPreview === undefined) ok('isPreview is cleared — PI really does hold it');
  else fail('a repaired record must not claim to be a preview');
  // A feed PI has never seen keeps its own guid rather than inheriting nothing.
  const noGuid = mergeRssOverPi({ ...PI_BLANK, podcastGuid: undefined }, { ...RSS, podcastGuid: 'abc' });
  if (noGuid.podcastGuid === 'abc') ok('falls back to the feed\'s guid when PI has none');
  else fail('must fall back to the feed\'s guid');

  // What a list or a pasted URL shows for one feed. PI's ACTUAL record for "Silvie's
  // Playlist" on 2026-12-27: the owner's feed answers 404, and PI keeps the blank row.
  const PI_DEAD = {
    id: 8138322, podcastGuid: '0d9e377b-26ad-5afe-a3af-3eb11db09363', title: '', author: null,
    description: '', medium: 'podcast', url: 'https://v4vmusic.com/playlist/39a09b5a-837f-4868-b0da-561cd35929b9.xml',
  };
  const PI_GOOD = { id: 42, podcastGuid: 'g-42', title: 'Homegrown Hits Music Playlist', medium: 'musicl' };
  // The rule until 2026-12-27: it handed the blank record on.
  const naive = (pi, rss, held) => {
    if (pi && !piRecordIsBlank(pi)) return pi;
    if (pi && rss) return mergeRssOverPi(pi, rss);
    if (held && rss) return mergeRssOverPi(held, rss);
    return pi ?? rss ?? null;
  };
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  for (const [label, args, want, naiveToo] of [
    ['a blank PI record, its feed unreadable: nothing, so the list counts it as missing', [PI_DEAD, null], null, false],
    ['a blank PI record, its feed readable: the repaired record', [PI_BLANK, RSS], merged, true],
    ['a usable PI record, its feed unreadable: PI\'s record', [PI_GOOD, null], PI_GOOD, true],
    ['a usable PI record wins over the feed', [PI_GOOD, RSS], PI_GOOD, true],
    ['not in PI: the feed\'s own record', [null, RSS], RSS, true],
    ['held by PI under another URL: that record, repaired', [null, RSS, PI_BLANK], merged, true],
    ['held under another URL, the feed unreadable: nothing', [null, null, PI_BLANK], null, true],
    ['no source at all: nothing', [null, null], null, true],
  ]) {
    if (same(recordToShow(...args), want)) ok(label);
    else fail(`${label}, got ${JSON.stringify(recordToShow(...args))}`);
    if (same(naive(...args), want) !== naiveToo) fail(`${label}: the old rule should ${naiveToo ? 'agree' : 'differ'}`);
  }
}

// ---------------------------------------------------------------------------
console.log('\nWhose value block a boost for one row may be paid against');
// ---------------------------------------------------------------------------
{
  // A PLAYLIST'S ROWS LIVE IN OTHER PEOPLE'S FEEDS, so the container's
  // `<podcast:value>` is the CURATOR's — and `episode.value ?? podcast.value`,
  // which every boost surface read, hands it the track's payment. Both
  // directions are silent and both are expensive:
  //
  //   OVER-FALL-THROUGH  the modal renders a valid split, every leg reports ✓,
  //                      and the artist was never in it. The listener has no
  //                      way to see that from the screen, and the streaming
  //                      payer makes the same mistake six times an hour with
  //                      nobody looking at all.
  //   OVER-REFUSE        BOOST greys out on a feed that really does declare a
  //                      block. A disabled button reads as a feature this app
  //                      does not have, not as a bug — which is why the
  //                      must-still-work half below is as long as the other.
  //
  // The exempt vectors are the ones that pin the refusal's LIMITS: an
  // unindexed feed (no guids anywhere), a show-level boost on a playlist, and
  // the track block the row's own feed gives. Each is a property of that
  // input, not a hole — a naive fallback happens to get them right too.
  const ARTIST = { type: 'lightning', method: 'keysend', recipients: [{ name: 'Artist', type: 'node', address: '03aaa', split: 100 }] };
  const CURATOR = { type: 'lightning', method: 'keysend', recipients: [{ name: 'ChadF', type: 'node', address: '03ccc', split: 100 }] };
  const SHOW = { type: 'lightning', method: 'keysend', recipients: [{ name: 'Host', type: 'node', address: '03sss', split: 100 }] };
  const ALBUM_GUID = 'a2d2e313-9cbd-5169-b89c-ab07b33ecc33';
  const LIST_GUID = '30b31f6c-0000-5000-8000-000000000000';

  const vv = [];
  const val = (label, episode, podcast, expect, opts = {}) =>
    vv.push({ label, args: [episode, podcast], expect, ...opts });

  // ── must still work ──────────────────────────────────────────────────────
  val('an episode with no block of its own inherits the show\'s channel block',
    { }, { value: SHOW, medium: 'podcast' }, SHOW, { alsoNaive: true });
  val('the episode\'s own block always wins',
    { value: ARTIST }, { value: SHOW, medium: 'podcast' }, ARTIST, { alsoNaive: true });
  val('a feed Podcast Index has not indexed still falls through — neither side has a guid',
    { }, { value: SHOW, medium: 'podcast' }, SHOW, { alsoNaive: true });
  val('same guid on both sides is the same feed, so the fallback stands',
    { podcastGuid: ALBUM_GUID }, { value: SHOW, medium: 'podcast', podcastGuid: ALBUM_GUID },
    SHOW, { alsoNaive: true });
  val('a SHOW-level boost on a playlist pays the playlist\'s own block',
    // No episode: the listener chose the container, not an item in it. This is
    // the medium rule's limit — refusing here would take the playlist's own
    // BOOST away along with the bug.
    null, { value: CURATOR, medium: 'musicL', podcastGuid: LIST_GUID },
    CURATOR, { alsoNaive: true });
  val('a playlist row that HAS a block is paid against it — what its own feed gave it',
    { value: ARTIST, podcastGuid: ALBUM_GUID },
    { value: CURATOR, medium: 'musicL', podcastGuid: LIST_GUID }, ARTIST, { alsoNaive: true });

  // ── must refuse ──────────────────────────────────────────────────────────
  val('a playlist row with no block of its own is NOT paid to the curator',
    { podcastGuid: ALBUM_GUID }, { value: CURATOR, medium: 'musicL', podcastGuid: LIST_GUID },
    undefined);
  val('the lowercased medium refuses too — PI returns musicL, the RSS parsers lowercase it',
    { podcastGuid: ALBUM_GUID }, { value: CURATOR, medium: 'musicl', podcastGuid: LIST_GUID },
    undefined);
  val('every list medium refuses, not musicL alone',
    { podcastGuid: ALBUM_GUID }, { value: CURATOR, medium: 'podcastL', podcastGuid: LIST_GUID },
    undefined);
  val('a playlist row refuses even when the container has no guid to compare',
    // The medium answers on its own: a list feed PI never indexed is still a
    // list feed, and the guid test has nothing to work with there.
    { podcastGuid: ALBUM_GUID }, { value: CURATOR, medium: 'musicL' }, undefined);
  val('DIFFERING GUIDS refuse on their own, whatever the container\'s medium says',
    // The container that forgot to declare a list medium — the same
    // discriminator the boost modal already uses to write remote_feed_guid.
    { podcastGuid: ALBUM_GUID }, { value: CURATOR, medium: 'podcast', podcastGuid: LIST_GUID },
    undefined);
  val('no podcast at all is undefined, not a throw',
    { }, undefined, undefined);

  const ser = (v) => (v === undefined ? 'undefined' : JSON.stringify(v));
  const naive = (episode, podcast) => episode?.value ?? podcast.value;
  const call = (impl, v) => {
    try {
      return ser(impl === 'real' ? payableValue(...v.args) : naive(...v.args));
    } catch (e) {
      // A wrong implementation may throw where the real one answers. That
      // counts as differing — it is the loudest way to be wrong.
      return `threw ${(e && e.message) || e}`;
    }
  };

  for (const v of vv) {
    const got = call('real', v);
    if (got !== ser(v.expect)) {
      fail(`${v.label}\n          got  ${got}\n          want ${ser(v.expect)}`);
      continue;
    }
    if (v.alsoNaive) { ok(`${v.label} (must-still-work — naive() may agree)`); continue; }
    if (got !== call('naive', v)) ok(`${v.label} — and naive() gets it wrong`);
    else {
      fail(`"${v.label}" passes against naive() too — the vector proves nothing.\n`
        + '          Either it is a must-still-work input (mark it { alsoNaive: true })\n'
        + '          or it does not exercise anything payableValue adds.');
    }
  }
  console.log(`  ${vv.length} vector(s) replayed, ${vv.filter((v) => v.alsoNaive).length} exempt as must-still-work`);
}

// ---------------------------------------------------------------------------
console.log('\nWhose value block /api/feed ships on a row: only the RSS names a payee');
// ---------------------------------------------------------------------------
{
  // `feedItemValue` is the expression /api/feed runs where it used to run
  // `e.value ?? podcast.value`. Podcast Index's value block is no longer read at
  // all (`buildPodcast`, `buildEpisode`), so `rowValue` is only ever a block an
  // RSS read already put on the row: a live item, or an item PI had not crawled.
  //
  // Measured on 2026-09-23 on Jimmy V – Jimmy V Collection (PI feed 6734639): the
  // RSS has ONE channel <podcast:value> and no item blocks, while PI held item
  // blocks from a 2025-10-09 crawl that paid a node the feed no longer names.
  const JV = '03b6f613e88bd874177c28c6ad83b3baba43c4c656f56be1f8df84669556054b79';
  const FEED_CHANNEL = { type: 'lightning', method: 'keysend', recipients: [
    { name: 'Jimmy V - Musicianship & Hosting', type: 'node', address: JV, customKey: '906608', customValue: '01dIRsYB86CoEkZ4yUubfh', split: 85, fee: false },
    { name: 'SirLibre Node', type: 'node', address: '03460a453d13c98ff06b36b3b6a8c06a7b48328ad5f983dacc3a7b0991b841bc57', split: 5, fee: false },
  ] };
  const PI_CHANNEL = { type: 'lightning', method: 'keysend', recipients: [
    { name: 'Podcast Index copy', type: 'node', address: '030a58b8653d32b99200a2334cfe913e51dc7d155aa0116c176657a4f1722677a3', split: 100 },
  ] };
  const ARTIST = { type: 'lightning', method: 'keysend', recipients: [{ name: 'Artist', type: 'node', address: '03aaa', split: 100 }] };
  const OLD_ARTIST = { type: 'lightning', method: 'keysend', recipients: [{ name: 'Artist (old node)', type: 'node', address: '03old', split: 100 }] };

  const vv = [];
  // args: [rssRead, rssItem, rssChannel, rowValue]
  const val = (label, args, expect, opts = {}) => vv.push({ label, args, expect, ...opts });

  // ── the feed decides ─────────────────────────────────────────────────────
  val('the feed\'s own item block beats its channel block',
    [true, { value: ARTIST }, FEED_CHANNEL, undefined], ARTIST);
  val('a listed item ignores a block already on the row: the feed\'s item block pays',
    [true, { value: ARTIST }, FEED_CHANNEL, OLD_ARTIST], ARTIST);
  val('a listed item with no block anywhere is paid NOTHING, whatever the row holds',
    [true, { value: null }, null, OLD_ARTIST], null);

  // ── a Podcast Index block is not a source, on any path ───────────────────
  val('a feed that could not be read is NOT an answer, and PI\'s channel block does not stand in',
    [false, undefined, undefined, undefined, PI_CHANNEL], undefined, { alsoNaive: true });
  val('a feed with no value tag is paid NOTHING, and PI\'s channel block does not stand in',
    [true, { value: null }, null, undefined, PI_CHANNEL], null, { alsoNaive: true });
  val('an item past the scan cap on a feed with no value tag is paid NOTHING',
    [true, undefined, null, undefined, PI_CHANNEL], null, { alsoNaive: true });

  // ── must still work ──────────────────────────────────────────────────────
  val('Jimmy V: a listed track with no item block inherits the CHANNEL',
    [true, { value: null }, FEED_CHANNEL, undefined], FEED_CHANNEL, { alsoNaive: true });
  val('an item past the scan cap inherits the channel',
    [true, undefined, FEED_CHANNEL, undefined], FEED_CHANNEL, { alsoNaive: true });
  val('a live row keeps the block its own RSS read gave it',
    [true, undefined, FEED_CHANNEL, ARTIST], ARTIST, { alsoNaive: true });
  val('an unread feed leaves a block an RSS read already put on the row',
    [false, undefined, undefined, ARTIST], ARTIST, { alsoNaive: true });

  const ser = (v) => (v === undefined ? 'undefined' : JSON.stringify(v));
  // What the route's expression would be with PI gone and no feed check.
  const naive = (_rssRead, _rssItem, rssChannel, rowValue) => rowValue ?? rssChannel;
  const call = (impl, v) => {
    try {
      return ser(impl === 'real' ? feedItemValue(...v.args) : naive(...v.args));
    } catch (e) {
      return `threw ${(e && e.message) || e}`;
    }
  };

  for (const v of vv) {
    const got = call('real', v);
    if (got !== ser(v.expect)) {
      fail(`${v.label}\n          got  ${got}\n          want ${ser(v.expect)}`);
      continue;
    }
    if (v.alsoNaive) { ok(`${v.label} (must-still-work — naive() may agree)`); continue; }
    if (got !== call('naive', v)) ok(`${v.label} — and naive() gets it wrong`);
    else {
      fail(`"${v.label}" passes against naive() too — the vector proves nothing.\n`
        + '          Either it is a must-still-work input (mark it { alsoNaive: true })\n'
        + '          or it does not exercise anything feedItemValue adds.');
    }
  }
  console.log(`  ${vv.length} vector(s) replayed, ${vv.filter((v) => v.alsoNaive).length} exempt as must-still-work`);
}

// ---------------------------------------------------------------------------
console.log('\nWhich file /api/feed ships on a row: the feed\'s <enclosure>, not PI\'s copy');
// ---------------------------------------------------------------------------
{
  // `feedEnclosure` is the expression /api/feed runs where it used to ship PI's
  // `enclosureUrl` as it came. Measured 2026-11-20: Podcast Index held the bare
  // CloudFront URL for Wavlake track 42bdf099 (`dateCrawled` 1702106096,
  // 2023-12-09), while the live feed (wavlake.com/feed/10b82d0f-…) wraps the
  // same file in op3.dev. PI's copy plays the right bytes and hides the play
  // from the publisher's analytics. 12 of 50 sampled playlist tracks.
  //
  // FROM THE WIRE: WAVLAKE_* and JB_* are copied verbatim from the live feeds
  // and from PI's /episodes/byguid (2026-11-20); the other tags are synthetic
  // and say so by their example.com hosts. Every rss item is read through the
  // real `parseItemEnclosure` the enrichment pass uses, so the entity decode is
  // pinned too.
  const fromWire = (tag) => parseItemEnclosure(tag);
  const WAVLAKE_TAG = '<enclosure url="https://op3.dev/e,pg=6b111f5d-3cc8-5af7-8640-152ca2f5c031/https://d12wklypp119aj.cloudfront.net/track/42bdf099-9dfb-4400-871f-f6a10fd298e7.mp3" length="1858178" type="audio/mpeg"/>';
  const WAVLAKE_PI = { enclosureUrl: 'https://d12wklypp119aj.cloudfront.net/track/42bdf099-9dfb-4400-871f-f6a10fd298e7.mp3', enclosureType: 'audio/mpeg', enclosureLength: 1858178 };
  const WAVLAKE_OP3 = { enclosureUrl: 'https://op3.dev/e,pg=6b111f5d-3cc8-5af7-8640-152ca2f5c031/https://d12wklypp119aj.cloudfront.net/track/42bdf099-9dfb-4400-871f-f6a10fd298e7.mp3', enclosureType: 'audio/mpeg', enclosureLength: 1858178 };
  // An entity in the attribute: the feed writes `&#39;`, PI holds `'`. Decoded,
  // they are the same file.
  const JB_TAG = '<enclosure url="https://jimmiebratcher.s3.us-west-1.amazonaws.com/Man+It&#39;s+Chrismas+AGAIN/Joy+To+The+World.mp3" type="audio/mpeg" length="11281592"/>';
  const JB_PI = { enclosureUrl: "https://jimmiebratcher.s3.us-west-1.amazonaws.com/Man+It's+Chrismas+AGAIN/Joy+To+The+World.mp3", enclosureType: 'audio/mpeg', enclosureLength: 11281592 };

  const vv = [];
  // args: [rssItem, row]
  const enc = (label, args, expect, opts = {}) => vv.push({ label, args, expect, ...opts });

  // ── the feed decides ─────────────────────────────────────────────────────
  enc('Wavlake: the feed\'s op3.dev-prefixed URL replaces PI\'s bare CloudFront copy',
    [fromWire(WAVLAKE_TAG), WAVLAKE_PI], WAVLAKE_OP3);
  enc('a feed that moved its file: the feed\'s URL, type and length ship together',
    [fromWire('<enclosure url="https://cdn.example.com/new.m4a" length="2000" type="audio/x-m4a"/>'), WAVLAKE_PI],
    { enclosureUrl: 'https://cdn.example.com/new.m4a', enclosureType: 'audio/x-m4a', enclosureLength: 2000 });
  enc('the URL ships byte for byte, never normalized (synthetic: a space and an upper-case host)',
    [{ enclosureUrl: 'https://CDN.example.com/Track One.mp3' }, WAVLAKE_PI],
    { enclosureUrl: 'https://CDN.example.com/Track One.mp3', enclosureType: 'audio/mpeg', enclosureLength: 1858178 });
  enc('a tag with no length or type keeps the row\'s for those, and still ships the feed\'s URL',
    [fromWire('<enclosure url="https://op3.dev/e/https://d12wklypp119aj.cloudfront.net/track/42bdf099-9dfb-4400-871f-f6a10fd298e7.mp3"/>'), WAVLAKE_PI],
    { enclosureUrl: 'https://op3.dev/e/https://d12wklypp119aj.cloudfront.net/track/42bdf099-9dfb-4400-871f-f6a10fd298e7.mp3', enclosureType: 'audio/mpeg', enclosureLength: 1858178 });

  // ── refusals: the row's file keeps playing ───────────────────────────────
  enc('the feed was not read, or the scan did not reach the item: PI\'s row stands',
    [undefined, WAVLAKE_PI], WAVLAKE_PI, { alsoNaive: true });
  enc('an item with no <enclosure> keeps the row',
    [{ enclosureUrl: undefined }, WAVLAKE_PI], WAVLAKE_PI, { alsoNaive: true });
  enc('a blank url keeps the row',
    [fromWire('<enclosure url="  " type="audio/mpeg"/>'), WAVLAKE_PI], WAVLAKE_PI, { alsoNaive: true });
  enc('a non-http(s) scheme never reaches <audio src>',
    [fromWire('<enclosure url="javascript:alert(1)" type="audio/mpeg"/>'), WAVLAKE_PI], WAVLAKE_PI, { alsoNaive: true });
  enc('an unparseable url keeps the row',
    [fromWire('<enclosure url="op3.dev/e/no-scheme.mp3"/>'), WAVLAKE_PI], WAVLAKE_PI, { alsoNaive: true });
  enc('an http: feed URL never replaces an https: row (mixed audio on an https page)',
    [fromWire('<enclosure url="http://d12wklypp119aj.cloudfront.net/track/42bdf099-9dfb-4400-871f-f6a10fd298e7.mp3" length="1858178" type="audio/mpeg"/>'), WAVLAKE_PI],
    WAVLAKE_PI, { alsoNaive: true });

  // ── must still work ──────────────────────────────────────────────────────
  enc('an http: feed URL does replace an http: row: no downgrade happens',
    [fromWire('<enclosure url="http://op3.dev/e/http://example.com/a.mp3" length="5" type="audio/mpeg"/>'), { enclosureUrl: 'http://example.com/a.mp3' }],
    { enclosureUrl: 'http://op3.dev/e/http://example.com/a.mp3', enclosureType: 'audio/mpeg', enclosureLength: 5 });
  enc('Jimmie Bratcher: an entity-encoded feed URL decodes to PI\'s own URL',
    [fromWire(JB_TAG), JB_PI], JB_PI, { alsoNaive: true });
  enc('a feed URL equal to the row\'s ships unchanged',
    [fromWire(WAVLAKE_TAG), WAVLAKE_OP3], WAVLAKE_OP3, { alsoNaive: true });

  const ser = (v) => JSON.stringify(v, ['enclosureUrl', 'enclosureType', 'enclosureLength']);
  // The route as it was: PI's enclosure fields shipped as they came.
  const naive = (_rssItem, row) => ({ enclosureUrl: row.enclosureUrl, enclosureType: row.enclosureType, enclosureLength: row.enclosureLength });
  const call = (impl, v) => {
    try {
      return ser(impl === 'real' ? feedEnclosure(...v.args) : naive(...v.args));
    } catch (e) {
      return `threw ${(e && e.message) || e}`;
    }
  };

  for (const v of vv) {
    const got = call('real', v);
    if (got !== ser(v.expect)) {
      fail(`${v.label}\n          got  ${got}\n          want ${ser(v.expect)}`);
      continue;
    }
    if (v.alsoNaive) { ok(`${v.label} (must-still-work — naive() may agree)`); continue; }
    if (got !== call('naive', v)) ok(`${v.label} — and naive() gets it wrong`);
    else {
      fail(`"${v.label}" passes against naive() too — the vector proves nothing.\n`
        + '          Either it is a must-still-work input (mark it { alsoNaive: true })\n'
        + '          or it does not exercise anything feedEnclosure adds.');
    }
  }
  console.log(`  ${vv.length} vector(s) replayed, ${vv.filter((v) => v.alsoNaive).length} exempt as must-still-work`);
}

// ---------------------------------------------------------------------------
console.log('\nA row no feed has answered for is not a row with no value block');
// ---------------------------------------------------------------------------
{
  // Three states, and they reach the client as JSON, so the fixtures go over the
  // wire first: `undefined` is dropped there, and that is the "not read" state.
  //   no `value` key   no RSS read has answered: BOOST asks the feed when pressed
  //   `value: null`    the feed was read and names nobody: BOOST stays closed
  //   `value: {…}`     the feed's block: BOOST pays it
  const wire = (o) => JSON.parse(JSON.stringify(o));
  const BLOCK = { type: 'lightning', method: 'keysend', recipients: [{ name: 'A', type: 'node', address: '03a', split: 100 }] };
  const row = (extra) => wire({ id: 1, guid: 'g', title: 't', enclosureUrl: 'u', podcastGuid: 'album', ...extra });
  const SHOW = wire({ id: 9, podcastGuid: 'album' });
  const PLAYLIST = wire({ id: 8, podcastGuid: 'list', medium: 'musicL', value: BLOCK });

  const notRead = [
    ['a PI row, whose value was never read', row({ value: undefined }), true],
    ['a row the feed answered "none" for', row({ value: null }), false],
    ['a row with the feed\'s block', row({ value: BLOCK }), false],
    ['a live row, which the live-value watcher answers', row({ liveStatus: 'live' }), false],
    ['a playlist placeholder, which has nothing to boost', row({ unresolved: 'not-found' }), false],
    ['an item with no guid, which cannot be looked up', row({ guid: undefined }), false],
  ];
  for (const [label, e, want] of notRead) {
    if (valueNotRead(e) === want) ok(`valueNotRead: ${label} → ${want}`);
    else fail(`valueNotRead: ${label}: got ${valueNotRead(e)}, want ${want}`);
  }

  const gates = [
    ['a not-read row waits, it does not claim "no value block"', row({}), SHOW, 'pending', false],
    ['a feed\'s "none" is closed', row({ value: null }), SHOW, 'none', false],
    ['a feed\'s block is open', row({ value: BLOCK }), SHOW, 'ok', true],
    ['a not-read playlist row does not borrow the curator\'s block', row({}), PLAYLIST, 'pending', false],
    ['a failed read says so', row({ liveValueState: 'unread' }), SHOW, 'unread', false],
    ['a live row with no block is not "pending" on our account', row({ liveStatus: 'live' }), SHOW, 'none', false],
  ];
  for (const [label, e, p, reason, hasValue] of gates) {
    const g = boostGate(e, p);
    if (g.reason === reason && g.hasValue === hasValue) ok(`boostGate: ${label}`);
    else fail(`boostGate: ${label}: got ${g.reason}/${g.hasValue}, want ${reason}/${hasValue}`);
  }

  // The ⚡ V4V stamp may read Podcast Index. It is a yes or no, and nothing that pays
  // may read it: a hint that opened BOOST would be PI's block by another name.
  const HINTED = wire({ id: 9, podcastGuid: 'album', v4vHint: true });
  if (carriesV4V(HINTED)) ok('carriesV4V: Podcast Index\'s hint shows the stamp');
  else fail('carriesV4V: the hint did not show the stamp');
  if (carriesV4V(wire({ id: 9, value: BLOCK }))) ok('carriesV4V: the feed\'s own block shows the stamp');
  else fail('carriesV4V: the feed\'s block did not show the stamp');
  if (!carriesV4V(wire({ id: 9, value: null }))) ok('carriesV4V: no hint and no block shows no stamp');
  else fail('carriesV4V: a stamp with no hint and no block');
  const hintGate = boostGate(row({ value: null }), HINTED);
  if (!hintGate.hasValue && !hintGate.value) ok('the hint opens no BOOST, and names nobody');
  else fail(`the hint opened BOOST: ${JSON.stringify(hintGate)}`);
  if (payableValue(row({}), HINTED) === undefined) ok('payableValue does not read the hint');
  else fail('payableValue read the hint');

  const stored = { episode: { ...row({ value: BLOCK, valueTimeSplits: [{ startTime: 0 }] }), liveValueState: 'unread' }, podcast: { ...SHOW, value: BLOCK }, at: 5 };
  const clean = withoutStoredValue(stored);
  if (!('value' in clean.episode) && !('valueTimeSplits' in clean.episode) && !('value' in clean.podcast)
      && !('liveValueState' in clean.episode) && clean.at === 5 && clean.episode.guid === 'g') {
    ok('withoutStoredValue: a copy from disk carries no payee, and keeps everything else');
  } else fail(`withoutStoredValue kept a payee or lost a field: ${JSON.stringify(clean)}`);
  if (valueNotRead(clean.episode)) ok('withoutStoredValue: the copy reads as not read, so play and BOOST ask the feed');
  else fail('withoutStoredValue: the copy does not read as not read');
}

// ---------------------------------------------------------------------------
console.log('\nNothing server-side reads a payee from anywhere but an RSS document');
// ---------------------------------------------------------------------------
{
  // A source scan on purpose. `buildPodcast` and `buildEpisode` were the only two
  // reads of Podcast Index's value block and its time splits, and one line put
  // back in either pays through a copy the feed never stated. No type catches it:
  // the field is optional, so it type-checks and reads as a working BOOST.
  // `piListsValue` is the one allowed read, because it answers with a boolean.
  const code = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|\s)\/\/.*$/gm, '$1')
    .replace(/function piListsValue[\s\S]*?\n}\n/, '');
  const banned = [
    ['lib/pi.ts', /\bnormalizeValue\b/, 'a reader of PI\'s value block'],
    ['lib/pi.ts', /\b[fe]\??\.value\b/, 'a read of PI\'s value block outside `piListsValue`'],
    ['lib/pi.ts', /\.timesplits\b/, 'a read of PI\'s time splits'],
    ['lib/pi-batch.ts', /\bfillTrackValues\b/, 'the playlist fill from PI\'s album block'],
    ['lib/playlist-db.ts', /\bvalues\b/, 'the playlist database as a source of payees'],
    ['lib/playlist-db-map.ts', /\bdbValueBlock\b/, 'the playlist database as a source of payees'],
    ['app/api/playlist/route.ts', /\bdb\??\.values\b/, 'the playlist database as a source of payees'],
    ['lib/downloads/downloads-db.ts', /\br\.value(TimeSplits)?\b/, 'a download record as a source of payees'],
    ['lib/v4v/boost.ts', /\bv4vHint\b/, 'a read of the display hint'],
    ['lib/v4v/streaming.ts', /\bv4vHint\b/, 'a read of the display hint'],
    ['components/boost-modal/index.tsx', /\bv4vHint\b/, 'a read of the display hint'],
    ['components/boost-all-modal.tsx', /\bv4vHint\b/, 'a read of the display hint'],
  ];
  for (const [rel, re, what] of banned) {
    if (re.test(code(rel))) fail(`${rel} contains ${what} (${re})`);
    else ok(`${rel}: clean of ${what}`);
  }
  // And the other half: every stored copy that can reach `current` drops its payee.
  // `bmb:now_playing` shipped without it, and an old block reached the modal.
  const storage = code('lib/storage.ts');
  for (const cell of ['listenQueue', 'playHistory', 'nowPlaying']) {
    const at = storage.indexOf(`  ${cell}: {`);
    const body = at < 0 ? '' : storage.slice(at, storage.indexOf('\n  },', at));
    if (body.includes('withoutStoredValue')) ok(`storage.${cell}: a copy from disk drops its payee`);
    else fail(`storage.${cell} hands back a stored copy with its payee on it`);
  }
}

// ---------------------------------------------------------------------------
console.log('\nWhich kind of thing the search box was asked for');
// ---------------------------------------------------------------------------
{
  // THE SEARCH TYPE SELECTOR. Three pure functions decide what a chip does, and
  // every one of them fails SILENTLY in at least one direction:
  //
  //   `parseSearchType`   picks which Podcast Index endpoint runs, from a
  //                       caller-supplied query parameter. Over-accept and an
  //                       unvalidated string reaches a URL we build.
  //
  //   `matchesSearchType` decides whether a feed belongs under a chip. UNDER-
  //                       accept is the expensive direction and it looks like
  //                       nothing: the row is simply absent, which reads as
  //                       "Podcast Index does not hold this show" rather than as
  //                       a filter. That is the whole failure the playlist lane
  //                       above exists to fix, arriving through a control the
  //                       user pressed themselves.
  //
  //   `mergeSearchLanes`  joins an endpoint that answered the medium question
  //                       with one that did not. Re-filter the first and it
  //                       discards exactly the rows it was asked to find.
  //
  // ONE naive() PER KIND, and the replay refuses a kind it has no implementation
  // for rather than comparing two absences — the trap `check:vpsummary` records,
  // where a whole file's worth of assertions sat green having been compared
  // against nothing under a header claiming otherwise.
  const naive = {
    // What somebody writes: the medium IS the type. It agrees on the two chips
    // whose name happens to equal a medium string and is wrong everywhere else —
    // most expensively on PODCASTS, because Podcast Index leaves the tag blank on
    // a large share of what it holds, so this empties the chip of most of the
    // index with no error anywhere.
    matches: (p, type) => p.medium === type,
    // What somebody writes: filter both lanes by the type and concatenate. It
    // gets the ordering and the byterm half right, which is what makes it
    // tempting, and it throws away every trusted-lane row whose PI `medium`
    // disagrees with the feed's own tag — the measured case, feed 7683902 — plus
    // it emits a feed present in both lanes twice.
    merge: (trusted, byterm, type, limit) =>
      [...trusted, ...byterm].filter((f) => matchesSearchType(f, type)).slice(0, limit),
    // What somebody writes: default when absent, otherwise take what you were
    // given. That is the missing allowlist.
    parse: (v) => v ?? 'all',
    // What somebody writes: dedupe by id, the way `mergeSearchLanes` does. It is
    // right for every curated row PI resolved, which is what makes it tempting,
    // and wrong for every row built from RSS — its id is `-fnvHash(url)` and
    // never equals PI's — so a roster resolved under a PI rate limit lists each
    // indexed playlist twice, the second copy stamped NOT IN PI.
    unlisted: (curated, listed) => {
      const ids = new Set(listed.map((f) => f.id));
      return curated.filter((f) => !ids.has(f.id));
    },
    // What somebody writes: compare the URL as written.
    urlkey: (u) => (u ?? '').trim(),
  };

  const ser = (v) => JSON.stringify(v ?? null);
  const vv = [];
  const vec = (kind, label, args, expect, opts = {}) => vv.push({ kind, label, args, expect, ...opts });

  // ── matchesSearchType: must still work ───────────────────────────────────
  vec('matches', 'a music feed is music', [{ medium: 'music' }, 'music'], true, { alsoNaive: true });
  vec('matches', 'a podcast feed is a podcast', [{ medium: 'podcast' }, 'podcast'], true, { alsoNaive: true });
  vec('matches', 'a music feed is not a podcast', [{ medium: 'music' }, 'podcast'], false, { alsoNaive: true });
  vec('matches', 'a playlist is not a podcast', [{ medium: 'musicL' }, 'podcast'], false, { alsoNaive: true });
  vec('matches', 'a music feed is not a playlist', [{ medium: 'music' }, 'playlist'], false, { alsoNaive: true });
  // The allowlist, not `endsWith('l')`. naive() happens to agree here because it
  // compares against the literal 'playlist'; the trap itself is pinned against
  // `isPlaylistMedium` in the LIST_MEDIUMS section above, which this delegates to.
  vec('matches', 'medium="cool" is NOT a playlist', [{ medium: 'cool' }, 'playlist'], false, { alsoNaive: true });
  vec('matches', 'no feed is ever a person', [{ medium: 'music' }, 'npub'], false, { alsoNaive: true });

  // ── matchesSearchType: must refuse the naive reading ─────────────────────
  // THE ONE THAT MATTERS. PI leaves `medium` off most of what it holds, so an
  // inclusion test empties the PODCASTS chip of the majority of the index — and
  // an absent row is indistinguishable from a feed PI does not have.
  vec('matches', 'a feed with NO medium is still a podcast', [{}, 'podcast'], true);
  vec('matches', 'an empty-string medium is still a podcast', [{ medium: '' }, 'podcast'], true);
  // A publisher collection is neither music nor a list, so it lands under
  // PODCASTS — a mild mislabel, and the alternative is a feed reachable under no
  // chip but ALL. The row carries its own `▸ ALBUMS` stamp.
  vec('matches', 'a publisher collection falls in the residual bucket', [{ medium: 'publisher' }, 'podcast'], true);
  // PI returns the tag's own spelling and the RSS parsers lowercase it, so both
  // reach this function. A literal comparison matches one path and not the other.
  vec('matches', 'PI\'s musicL spelling is a playlist', [{ medium: 'musicL' }, 'playlist'], true);
  vec('matches', 'the parsers\' lowercased musicl is too', [{ medium: 'musicl' }, 'playlist'], true);
  vec('matches', 'every list medium is a playlist, not musicL alone', [{ medium: 'podcastL' }, 'playlist'], true);
  vec('matches', 'an upper-case MUSIC is music', [{ medium: 'MUSIC' }, 'music'], true);
  vec('matches', 'ALL takes everything, whatever the medium says', [{ medium: 'audiobook' }, 'all'], true);
  vec('matches', 'ALL takes a feed with no medium too', [{}, 'all'], true);

  // ── mergeSearchLanes ─────────────────────────────────────────────────────
  const M_TRUSTED = [{ id: 101, medium: 'music' }, { id: 102, medium: 'music' }];
  const M_BYTERM = [{ id: 102, medium: 'music' }, { id: 200, medium: 'podcast' }, { id: 201, medium: 'music' }];
  vec('merge', 'the trusted lane leads, byterm follows, both filtered and deduped',
    [M_TRUSTED, M_BYTERM, 'music', 50], [{ id: 101, medium: 'music' }, { id: 102, medium: 'music' }, { id: 201, medium: 'music' }]);
  // FEED 7683902: PI holds `medium: "podcast"` over a feed that declares musicL.
  // `/search/music/byterm` answered the medium question by BEING that endpoint,
  // so re-checking its rows throws away the answer it gave. This is the whole
  // asymmetry with `filterPlaylistsByQuery`, which re-checks because its output
  // gets stamped PLAYLIST on screen and a stamp is a claim.
  vec('merge', 'a trusted row whose PI medium disagrees is KEPT',
    [[{ id: 7683902, medium: 'podcast' }], [], 'music', 50], [{ id: 7683902, medium: 'podcast' }]);
  // The half naive() also gets right, and must not be lost while fixing the half
  // it does not: byterm says nothing about the medium, so its rows are the ones
  // that DO have to pass the test. Dropping this test to "keep every row" would
  // make the MUSIC chip return podcasts.
  vec('merge', 'a byterm row that fails the type is dropped — nothing vouched for it',
    [[], [{ id: 300, medium: 'podcast' }], 'music', 50], [], { alsoNaive: true });
  vec('merge', 'a feed in BOTH lanes appears once, in the trusted lane\'s place',
    [[{ id: 9, medium: 'music' }], [{ id: 8, medium: 'music' }, { id: 9, medium: 'music' }], 'music', 50],
    [{ id: 9, medium: 'music' }, { id: 8, medium: 'music' }]);
  vec('merge', 'the limit caps the joined list', [M_TRUSTED, M_BYTERM, 'music', 2], M_TRUSTED, { alsoNaive: true });
  vec('merge', 'a 0 limit yields nothing, never everything', [M_TRUSTED, M_BYTERM, 'music', 0], [], { alsoNaive: true });
  vec('merge', 'an empty trusted lane leaves byterm doing the work alone',
    [[], M_BYTERM, 'music', 50], [{ id: 102, medium: 'music' }, { id: 201, medium: 'music' }], { alsoNaive: true });
  vec('merge', 'two empty lanes stay empty', [[], [], 'music', 50], [], { alsoNaive: true });

  // ── parseSearchType ──────────────────────────────────────────────────────
  vec('parse', 'a known type is itself', ['music'], 'music', { alsoNaive: true });
  vec('parse', 'an absent parameter is ALL', [null], 'all', { alsoNaive: true });
  vec('parse', 'an undefined parameter is ALL', [undefined], 'all', { alsoNaive: true });
  // An unvalidated value here reaches a URL we build against Podcast Index.
  vec('parse', 'an unknown value is ALL, never passed through', ['../../admin'], 'all');
  vec('parse', 'an empty string is ALL', [''], 'all');
  vec('parse', 'case and surrounding space are normalized', ['  MUSIC '], 'music');
  vec('parse', 'npub survives the round trip — it is a real mode, just not a lane', ['npub'], 'npub', { alsoNaive: true });

  // ── curatedNotListed — the curated lane, minus what a PI lane returned ───
  // Real URLs from the publisher feed (#529). The OnlyBoosts playlist is the
  // one Podcast Index had not indexed; It's A Mood is PI feed 7443544.
  const GH = 'https://raw.githubusercontent.com/ChadFarrow/chadf-musicl-playlists/refs/heads/main/docs/';
  const OB = { id: -1500540634, url: `${GH}onlyboosts-top-songs-playlist.xml` };
  const IAM_PI = { id: 7443544, url: `${GH}IAM-music-playlist.xml` };
  vec('unlisted', 'a curated playlist no PI lane returned is KEPT — the whole point of #529',
    [[OB], [IAM_PI]], [OB], { alsoNaive: true });
  vec('unlisted', 'a curated row PI resolved, which a PI lane also returned, is dropped by id',
    [[IAM_PI], [IAM_PI]], [], { alsoNaive: true });
  // THE ONE THAT MATTERS. Resolved while PI rate limited the roster, the row is
  // an RSS preview with a negative id, and only the URL says it is the same feed.
  vec('unlisted', 'an RSS preview of a feed a PI lane returned is dropped by URL, not kept by id',
    [[{ id: -42, url: IAM_PI.url }], [IAM_PI]], []);
  vec('unlisted', 'http and https name one feed',
    [[{ id: -42, url: IAM_PI.url.replace('https:', 'http:') }], [IAM_PI]], []);
  vec('unlisted', 'a trailing slash names one feed',
    [[{ id: -42, url: `${IAM_PI.url}/` }], [IAM_PI]], []);
  vec('unlisted', 'two copies inside the curated lane become one row, the first kept',
    [[OB, { id: -7, url: OB.url }], []], [OB]);
  // Must-still-work: over-folding is a regression too. A path is case-sensitive
  // on a real server, so these are two feeds.
  vec('unlisted', 'a path that differs only in case is a DIFFERENT feed',
    [[{ id: -42, url: `${GH}iam-music-playlist.xml` }], [IAM_PI]],
    [{ id: -42, url: `${GH}iam-music-playlist.xml` }], { alsoNaive: true });
  // A blank URL is "no URL", never a key two blanks can share.
  vec('unlisted', 'a row with no URL is not matched by another row with no URL',
    [[{ id: -9 }], [{ id: 4 }]], [{ id: -9 }], { alsoNaive: true });
  vec('unlisted', 'nothing listed leaves the curated lane as it was',
    [[OB, IAM_PI], []], [OB, IAM_PI], { alsoNaive: true });

  // ── feedUrlKey ───────────────────────────────────────────────────────────
  vec('urlkey', 'the scheme is dropped and the host lower-cased',
    ['https://Example.COM/a/feed.xml'], 'example.com/a/feed.xml');
  vec('urlkey', 'a trailing slash is dropped', ['http://x.com/feed.xml/'], 'x.com/feed.xml');
  vec('urlkey', 'the PATH keeps its case', ['https://x.com/Feed.XML'], 'x.com/Feed.XML');
  vec('urlkey', 'the query is part of the feed', ['https://x.com/f?id=1'], 'x.com/f?id=1');
  vec('urlkey', 'surrounding space is not part of the URL', ['  https://x.com/f  '], 'x.com/f');
  vec('urlkey', 'blank is no key', ['   '], '', { alsoNaive: true });
  vec('urlkey', 'absent is no key', [undefined], '', { alsoNaive: true });
  vec('urlkey', 'a non-http value only equals itself', ['bmb:collection:community'], 'bmb:collection:community', { alsoNaive: true });
  vec('urlkey', 'an unparseable value only equals itself', ['not a url'], 'not a url', { alsoNaive: true });

  const real = {
    matches: matchesSearchType,
    merge: mergeSearchLanes,
    parse: parseSearchType,
    unlisted: curatedNotListed,
    urlkey: feedUrlKey,
  };
  const call = (impl, v) => {
    const fn = impl === 'real' ? real[v.kind] : naive[v.kind];
    try {
      return ser(fn(...v.args));
    } catch (e) {
      // A wrong implementation may throw where the real one answers. That counts
      // as differing — it is the loudest way to be wrong.
      return `threw ${(e && e.message) || e}`;
    }
  };

  for (const v of vv) {
    // A kind with no naive() would compare `undefined` against `undefined` and
    // pass forever. Refuse rather than pretend.
    if (!real[v.kind] || !naive[v.kind]) { fail(`no implementation registered for kind "${v.kind}"`); continue; }
    const got = call('real', v);
    if (got !== ser(v.expect)) {
      fail(`${v.label}\n          got  ${got}\n          want ${ser(v.expect)}`);
      continue;
    }
    if (v.alsoNaive) { ok(`${v.label} (must-still-work — naive() may agree)`); continue; }
    if (got !== call('naive', v)) ok(`${v.label} — and naive() gets it wrong`);
    else {
      fail(`"${v.label}" passes against naive() too — the vector proves nothing.\n`
        + '          Either it is a must-still-work input (mark it { alsoNaive: true })\n'
        + '          or it does not exercise anything the real function adds.');
    }
  }
  console.log(`  ${vv.length} vector(s) replayed, ${vv.filter((v) => v.alsoNaive).length} exempt as must-still-work`);

  // Every chip the UI can render must be a type this parser accepts, or a chip
  // press sends a value the route silently rewrites to ALL — a control that
  // lights up and quietly does nothing, which is this repo's most-repeated bug.
  if (SEARCH_TYPES.every((s) => parseSearchType(s.type) === s.type)) {
    ok(`all ${SEARCH_TYPES.length} selector types round-trip through parseSearchType`);
  } else fail('a SEARCH_TYPES entry is not accepted by parseSearchType');
  // Every chip needs its own words. Two chips sharing a noun render two counts
  // that read identically over different lists — the collision `crossSplitLabel`
  // documents on the favorites page.
  if (new Set(SEARCH_TYPES.map((s) => s.noun)).size === SEARCH_TYPES.length
    && new Set(SEARCH_TYPES.map((s) => s.label)).size === SEARCH_TYPES.length) {
    ok('every selector type has a distinct label and result noun');
  } else fail('two selector types share a label or a result noun');
}

// ---------------------------------------------------------------------------
// piConfirmedMisses — which playlists may print NOT IN PI on /playlists.
//
// The input is a `/api/by-guid/batch` body, whose three states are the contract
// of `lib/pi-batch.ts`: a record (PI holds it), `null` (PI was asked and holds
// nothing), and an ABSENT key (nobody could ask). Only the second is a miss.
// `naive()` is what anyone writes first, `!podcasts[key]`: it reads an absent key
// as a miss, so a rate-limited PI prints NOT IN PI on every BMB-made row, which
// is the 2026-08-29 report "why does it say not in PI when some are?" again.
{
  console.log('\npiConfirmedMisses — a NOT IN PI stamp needs PI\'s own "not found"');
  const naive = (asked, podcasts) => asked.filter((k) => !podcasts?.[k]);
  const A = '4633a3fd-cb83-5032-b10a-38b4e629d483';
  const B = '2bb7307c-c7ed-558d-9a9b-b018e86c8d67';
  const C = '508a029b-020f-4334-9704-e0a9a5f800fb';
  const held = { id: 7443404, title: 'ChadF Homegrown Hits Music Playlist', medium: 'musicL' };
  const vectors = [];
  const vec = (label, args, expect, opts = {}) => vectors.push({ label, args, expect, ...opts });

  // ── What must keep working ──────────────────────────────────────────────
  vec('PI answered null for both: both stamp', [[A, B], { [A]: null, [B]: null }], [A, B], { alsoNaive: true });
  vec('PI holds one: only the other stamps', [[A, B], { [A]: held, [B]: null }], [B], { alsoNaive: true });
  vec('nothing asked: nothing stamps', [[], { [A]: null }], [], { alsoNaive: true });
  vec('the order of the ask is kept', [[B, A], { [A]: null, [B]: null }], [B, A], { alsoNaive: true });

  // ── What naive() gets wrong ─────────────────────────────────────────────
  vec('an ABSENT key is "could not ask", never a miss', [[A, B], { [A]: null }], [A]);
  vec('an empty answer (every key absent) stamps nothing', [[A, B, C], {}], []);
  vec('no body at all stamps nothing', [[A, B], undefined], []);
  vec('a null body stamps nothing', [[A], null], []);
  vec('an array is not an answer', [[A], []], []);
  vec('a key cut by MAX_BATCH (absent) stamps nothing', [[A, B, C], { [A]: held, [B]: null }], [B]);

  const ser = (v) => JSON.stringify(v);
  const invoke = (impl, v) => {
    try {
      return ser((impl === 'real' ? piConfirmedMisses : naive)(...v.args));
    } catch (e) {
      return `threw ${(e && e.message) || e}`;
    }
  };
  for (const v of vectors) {
    const got = invoke('real', v);
    if (got === ser(v.expect)) ok(v.label);
    else fail(`${v.label}\n          got  ${got}\n          want ${ser(v.expect)}`);
  }
  replayVectors({ vectors, invoke, fail });
}

// ---------------------------------------------------------------------------
console.log('\nA playlist track reads no chapters, so ⏮/⏭ stay the playlist\'s (#647)');
// ---------------------------------------------------------------------------
{
  // REPORTED 2026-11-22 from Chad's iPhone (the installed app on beta), on the
  // musicL playlist "WrathfulTs Top Tracks": ⏭ greyed out on track 10 while
  // tracks 11-17 sat below it. Track 10 comes from a podhome `music` feed that
  // writes `<podcast:chapters>` with ONE chapter, start 0, "100 sats from
  // ChadF". The gate read `isMusicMedium(current.podcast)`, and the podcast of
  // a playlist row is the PLAYLIST, so the track's chapters loaded and
  // `buildChapterNav` took ⏮/⏭ over: one chapter leaves no next chapter, and a
  // spent chapter override falls through to the listen queue only, never to
  // the playlist. The same track played from its own album read no chapters.
  // `playsAsTracks` is the rule its own comment states ("chapters/transcripts
  // are suppressed").
  const naive = (current) => !!current && current.episode.liveStatus !== 'live'
    && current.podcast.medium?.toLowerCase() !== 'music';
  const ep = (o = {}) => ({ guid: 'e2e-track-10', chaptersUrl: 'https://feeds.example.invalid/chapters/10.json', ...o });
  const vectors = [];
  const vec = (label, args, expect, opts = {}) => vectors.push({ label, args, expect, ...opts });

  // ── The report ──────────────────────────────────────────────────────────
  vec('a musicL playlist track with <podcast:chapters>: no chapters', [{ episode: ep(), podcast: { medium: 'musicL' } }], false);
  vec('…whatever the case of the medium', [{ episode: ep(), podcast: { medium: 'musicl' } }], false);

  // ── What must keep working ──────────────────────────────────────────────
  vec('a podcast episode still reads its chapters', [{ episode: ep(), podcast: { medium: 'podcast' } }], true, { alsoNaive: true });
  vec('a feed with no medium is a podcast', [{ episode: ep(), podcast: {} }], true, { alsoNaive: true });
  // A podcastL row is an EPISODE: its chapters are why somebody plays it.
  vec('a podcastL playlist episode still reads its chapters', [{ episode: ep(), podcast: { medium: 'podcastL' } }], true, { alsoNaive: true });
  vec('a music album reads none, as before', [{ episode: ep(), podcast: { medium: 'music' } }], false, { alsoNaive: true });
  vec('a live item reads none', [{ episode: ep({ liveStatus: 'live' }), podcast: { medium: 'podcast' } }], false, { alsoNaive: true });
  vec('nothing playing reads none', [null], false, { alsoNaive: true });

  const ser = (v) => JSON.stringify(v);
  const invoke = (impl, v) => {
    try {
      return ser((impl === 'real' ? readsEpisodeDocs : naive)(...v.args));
    } catch (e) {
      return `threw ${(e && e.message) || e}`;
    }
  };
  for (const v of vectors) {
    const got = invoke('real', v);
    if (got === ser(v.expect)) ok(v.label);
    else fail(`${v.label}\n          got  ${got}\n          want ${ser(v.expect)}`);
  }
  replayVectors({ vectors, invoke, fail });

  // THE WIRING. A pure gate nobody calls proves nothing: the two now-playing
  // readers must ask it, and must not keep a second, narrower test of their own.
  const body = (rel, fn) => {
    const src = readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|\s)\/\/.*$/gm, '$1');
    const m = new RegExp(`export function ${fn}\\b[\\s\\S]*?\\n}\\n`).exec(src);
    return m ? m[0] : null;
  };
  {
    const b = body('lib/chapters.ts', 'chapterUrlFor');
    if (!b) fail('lib/chapters.ts: `chapterUrlFor` not found');
    else if (/\breadsEpisodeDocs\(/.test(b) && !/\bisMusicMedium\(/.test(b)) ok('chapterUrlFor asks readsEpisodeDocs, and nothing narrower');
    else fail("lib/chapters.ts: `chapterUrlFor` must gate on readsEpisodeDocs(current), never isMusicMedium — a playlist track's chapters take ⏭ (#647)");
  }
  // The transcript LEFT this gate on 2026-11-26 (lyrics): it drives no
  // transport control, so #647 does not reach it. The next section pins its own.
  {
    const b = body('lib/transcript.ts', 'transcriptSourceFor');
    if (!b) fail('lib/transcript.ts: `transcriptSourceFor` not found');
    else if (/\breadsTranscript\(/.test(b) && !/\breadsEpisodeDocs\(|\bplaysAsTracks\(|\bisMusicMedium\(/.test(b)) ok('transcriptSourceFor asks readsTranscript, and no track gate');
    else fail('lib/transcript.ts: `transcriptSourceFor` must gate on readsTranscript(current) alone — a track gate there turns every song\'s lyrics off');
  }
}

// ---------------------------------------------------------------------------
console.log('\nA track reads its own transcript: its lyrics (Chad, 2026-11-26)');
// ---------------------------------------------------------------------------
{
  // ASKED 2026-11-26: "can we show lyrics for music tracks on BMB? some tracks
  // have transcripts like some of Heycitizens stuff for example". The HeyCitizen
  // album "The Heycitizen Experience" (PI 6650997) writes an application/srt
  // <podcast:transcript> on 13 of its 19 items, and Podcast Index carries the
  // url on the episode record, so the album page AND a musicL playlist row both
  // had it in hand. The player never fetched it: `transcriptSourceFor` asked
  // `readsEpisodeDocs`, the chapters gate, which says no to every track. The
  // naive below IS that old gate.
  const naive = (current) => readsEpisodeDocs(current);
  const ep = (o = {}) => ({ guid: 'd489101a-4e62-492f-812e-9fe51def9423', transcriptUrl: 'https://feeds.example.invalid/MoeFactz.srt', ...o });
  const vectors = [];
  const vec = (label, args, expect, opts = {}) => vectors.push({ label, args, expect, ...opts });

  // ── The request ─────────────────────────────────────────────────────────
  vec('a music album track reads its transcript', [{ episode: ep(), podcast: { medium: 'music' } }], true);
  vec('a musicL playlist track reads its transcript', [{ episode: ep(), podcast: { medium: 'musicL' } }], true);
  vec('…whatever the case of the medium', [{ episode: ep(), podcast: { medium: 'MUSIC' } }], true);

  // ── What must keep working ──────────────────────────────────────────────
  vec('a podcast episode still reads its transcript', [{ episode: ep(), podcast: { medium: 'podcast' } }], true, { alsoNaive: true });
  vec('a feed with no medium is a podcast', [{ episode: ep(), podcast: {} }], true, { alsoNaive: true });
  vec('a podcastL playlist episode still reads its transcript', [{ episode: ep(), podcast: { medium: 'podcastL' } }], true, { alsoNaive: true });
  vec('a live item reads none', [{ episode: ep({ liveStatus: 'live' }), podcast: { medium: 'podcast' } }], false, { alsoNaive: true });
  vec('a live music item reads none', [{ episode: ep({ liveStatus: 'live' }), podcast: { medium: 'music' } }], false, { alsoNaive: true });
  vec('nothing playing reads none', [null], false, { alsoNaive: true });

  const ser = (v) => JSON.stringify(v);
  const invoke = (impl, v) => {
    try {
      return ser((impl === 'real' ? readsTranscript : naive)(...v.args));
    } catch (e) {
      return `threw ${(e && e.message) || e}`;
    }
  };
  for (const v of vectors) {
    const got = invoke('real', v);
    if (got === ser(v.expect)) ok(v.label);
    else fail(`${v.label}\n          got  ${got}\n          want ${ser(v.expect)}`);
  }
  replayVectors({ vectors, invoke, fail });

  // THE WORD. "Lyrics" on rows that are songs; a podcastL row is an episode.
  for (const [podcast, want] of [
    [{ medium: 'music' }, 'Lyrics'],
    [{ medium: 'musicL' }, 'Lyrics'],
    [{ medium: 'podcastL' }, 'Transcript'],
    [{ medium: 'podcast' }, 'Transcript'],
    [{}, 'Transcript'],
    [null, 'Transcript'],
  ]) {
    const got = transcriptWord(podcast);
    if (got === want) ok(`transcriptWord(${JSON.stringify(podcast)}) is ${want}`);
    else fail(`transcriptWord(${JSON.stringify(podcast)}) is ${got}, want ${want}`);
  }
}

// ---------------------------------------------------------------------------
// feedUrlsMatchBarWhitespace — is PI's stored URL this one with whitespace in it?
//
// FROM THE WIRE: Podcast Index feed 8132371 (Homegrown Hits - Hitsgiving 2026),
// added by hand at podcastindex.org/add on 2026-11-27, stores `url` and
// `originalUrl` with three spaces before `/refs`, as the two strings below. A
// chat had broken the URL across lines. `/podcasts/byfeedurl` with the real URL
// answers 400 "Feed url not found.", so /api/publisher and /api/playlist stamped
// the playlist NOT IN PI while PI read it every crawl. `naive()` is the
// comparator the app already had, `feedUrlKey(a) === feedUrlKey(b)`: it misses
// every damaged form, and it calls two blanks one feed.
{
  console.log('\nfeedUrlsMatchBarWhitespace — PI\'s URL with pasted whitespace is still this feed');
  const naive = (a, b) => feedUrlKey(a) === feedUrlKey(b);
  const REAL = 'https://raw.githubusercontent.com/ChadFarrow/chadf-musicl-playlists/refs/heads/main/docs/HGH-hitsgiving-2026-playlist.xml';
  const STORED = 'https://raw.githubusercontent.com/ChadFarrow/chadf-musicl-playlists   /refs/heads/main/docs/HGH-hitsgiving-2026-playlist.xml';
  const OTHER = 'https://raw.githubusercontent.com/ChadFarrow/chadf-musicl-playlists/refs/heads/main/docs/HGH-hitsgiving-2025-playlist.xml';
  const vectors = [];
  const vec = (label, args, expect, opts = {}) => vectors.push({ label, args, expect, ...opts });

  // ── What must keep working ──────────────────────────────────────────────
  vec('the same URL matches', [REAL, REAL], true, { alsoNaive: true });
  vec('another playlist does not match', [OTHER, REAL], false, { alsoNaive: true });
  vec('http against https is one feed, as feedUrlKey says', [REAL.replace('https:', 'http:'), REAL], true, { alsoNaive: true });
  vec('the path keeps its case', [REAL.replace('HGH-', 'hgh-'), REAL], false, { alsoNaive: true });
  vec('whitespace does not hide another feed', [OTHER.replace('/refs', '   /refs'), REAL], false, { alsoNaive: true });
  vec('a blank stored URL is no match', ['', REAL], false, { alsoNaive: true });
  vec('a missing stored URL is no match', [undefined, REAL], false, { alsoNaive: true });
  // The URL parser drops a bare tab or line break itself (WHATWG), so feedUrlKey
  // already folded this one. A space it encodes as %20 and keeps.
  vec('a bare line break in the URL', [REAL.replace('/docs/', '/docs/\n'), REAL], true, { alsoNaive: true });

  // ── What naive() gets wrong ─────────────────────────────────────────────
  vec('PI feed 8132371: three spaces before /refs', [STORED, REAL], true);
  vec('a line break and an indent', [REAL.replace('/refs/', '/refs/\r\n    '), REAL], true);
  vec('the spaces sent as %20', [STORED.replace(/ /g, '%20'), REAL], true);
  vec('the line break sent as %0A', [REAL.replace('/docs/', '/docs/%0a'), REAL], true);
  vec('two blank URLs are not one feed', ['', ''], false);
  vec('two missing URLs are not one feed', [undefined, undefined], false);
  vec('whitespace alone is not a URL', ['   ', ' '], false);

  const ser = (v) => JSON.stringify(v);
  const invoke = (impl, v) => {
    try {
      return ser((impl === 'real' ? feedUrlsMatchBarWhitespace : naive)(...v.args));
    } catch (e) {
      return `threw ${(e && e.message) || e}`;
    }
  };
  for (const v of vectors) {
    const got = invoke('real', v);
    if (got === ser(v.expect)) ok(v.label);
    else fail(`${v.label}\n          got  ${got}\n          want ${ser(v.expect)}`);
  }
  replayVectors({ vectors, invoke, fail });
}

// ---------------------------------------------------------------------------
// The /playlists track counts: one /api/playlist-counts request per batch.
//
// Chad, 2026-11-28, of the live /playlists: "some of the playlist on this page,
// don't have the number of tracks listed". The page asked /api/playlist once per
// row and stopped at 12 of 25. The count now has its own route; these pin its
// three edges. `countRequestUrls` is what the ROUTE accepts, `countBatches` what
// the CLIENT sends, `readTrackCounts` what the client keeps of the answer.
// FROM THE WIRE: the 18 URLs ChadF's publisher feed lists and the 7 Community
// URLs, as the live page held them on 2026-11-28 (two shown; the length is the
// fact the batching is about).
{
  console.log('\nThe /playlists track counts: what the route takes, what the page sends, what it keeps');
  const GH = 'https://raw.githubusercontent.com/ChadFarrow/chadf-musicl-playlists/refs/heads/main/docs/';
  const LT = `${GH}LT-music-playlist.xml`;
  const TFT = `${GH}TFT-music-playlist.xml`;
  const XMAS = 'https://v4vmusic.com/playlist/508a029b-020f-4334-9704-e0a9a5f800fb.xml';
  const many = (n) => Array.from({ length: n }, (_, i) => `${GH}p${String(i).padStart(2, '0')}.xml`);
  const vectors = [];
  const vec = (label, kind, args, expect, opts = {}) => vectors.push({ label, kind, args, expect, ...opts });
  const naive = {
    // The route with no refusals: trim, drop blanks, take the rest.
    request: (raw) => raw.map((u) => u.trim()).filter(Boolean),
    // The page sending its rows as they came, in one request.
    batches: (urls) => [urls.filter(Boolean)],
    // The answer taken as it came.
    read: (body) => body.counts,
  };
  const real = { request: countRequestUrls, batches: countBatches, read: readTrackCounts };

  // ── What must keep working ──────────────────────────────────────────────
  vec('the route takes one playlist URL', 'request', [[LT]], [LT], { alsoNaive: true });
  vec('the route keeps the order it was given', 'request', [[TFT, LT, XMAS]], [TFT, LT, XMAS], { alsoNaive: true });
  vec('the route takes a full batch', 'request', [many(PLAYLIST_COUNT_MAX)], many(PLAYLIST_COUNT_MAX), { alsoNaive: true });
  vec('the page sends one playlist as one batch', 'batches', [[LT]], [[LT]], { alsoNaive: true });
  vec('a count is kept', 'read', [{ counts: { [LT]: 615 } }, [LT]], { [LT]: 615 }, { alsoNaive: true });
  vec('a TRUE zero is kept (Flowgnar lists no track)', 'read', [{ counts: { [LT]: 0 } }, [LT]], { [LT]: 0 }, { alsoNaive: true });

  // ── What naive() gets wrong ─────────────────────────────────────────────
  vec('the route refuses more than a batch', 'request', [many(PLAYLIST_COUNT_MAX + 1)], null);
  vec('the route refuses a javascript: URL', 'request', [[LT, 'javascript:alert(1)']], null);
  vec('the route refuses a file: URL', 'request', [['file:///etc/passwd']], null);
  vec('the route refuses a URL past 2048 characters', 'request', [[`${GH}${'a'.repeat(2050)}.xml`]], null);
  vec('the route refuses an empty list', 'request', [[]], null);
  vec('the route refuses a list of blanks', 'request', [['', '   ']], null);
  vec('the route reads a repeated URL once', 'request', [[LT, ` ${LT} `, LT]], [LT]);
  vec('the page sorts, so one set is one query string', 'batches', [[TFT, XMAS, LT]], [[LT, TFT, XMAS]]);
  vec('the page sends a repeated row once', 'batches', [[LT, LT, ` ${LT}`]], [[LT]]);
  vec('the page splits the live 25 rows into two batches', 'batches', [many(25)], [many(25).slice(0, PLAYLIST_COUNT_MAX), many(25).slice(PLAYLIST_COUNT_MAX)]);
  vec('the page drops what the route would refuse the batch for', 'batches', [[undefined, '', 'javascript:alert(1)', LT]], [[LT]]);
  vec('the page sends nothing for no rows', 'batches', [[]], []);
  vec('a count for a URL nobody asked about is dropped', 'read', [{ counts: { [LT]: 1, [TFT]: 2 } }, [LT]], { [LT]: 1 });
  vec('a count sent as a string is dropped', 'read', [{ counts: { [LT]: '615' } }, [LT]], {});
  vec('a negative count is dropped', 'read', [{ counts: { [LT]: -1 } }, [LT]], {});
  vec('a fractional count is dropped', 'read', [{ counts: { [LT]: 1.5 } }, [LT]], {});
  vec('a null count is dropped', 'read', [{ counts: { [LT]: null } }, [LT]], {});
  vec('an answer with no counts keeps nothing', 'read', [{ error: 'rate limited' }, [LT]], {});
  vec('an empty body keeps nothing', 'read', [null, [LT]], {});

  const ser = (v) => JSON.stringify(v ?? null);
  const invoke = (impl, v) => {
    try {
      return ser((impl === 'real' ? real : naive)[v.kind](...v.args));
    } catch (e) {
      return `threw ${(e && e.message) || e}`;
    }
  };
  for (const v of vectors) {
    const got = invoke('real', v);
    if (got === ser(v.expect)) ok(v.label);
    else fail(`${v.label}\n          got  ${got}\n          want ${ser(v.expect)}`);
  }
  replayVectors({ vectors, invoke, fail });

  // The two sides compose: every batch the page sends, the route takes as sent.
  const sent = countBatches([...many(60), XMAS, LT, TFT]);
  const takes = sent.every((b) => JSON.stringify(countRequestUrls(b)) === JSON.stringify(b));
  if (takes && sent.length === 3) ok('every batch the page sends, the route accepts unchanged (63 rows, 3 batches)');
  else fail(`a batch the page sends is refused or changed by the route: ${JSON.stringify(sent.map((b) => b.length))}`);
}

// ── "Your music playlists" lists a curated feed that names YOUR key ───────────
//
// Chad, 2026-12-14: the Nate Johnivan playlist was made by a script in
// chadf-musicl-playlists, not in this maker, so "Your music playlists" (which
// reads the store by owner) never showed it. The feed now carries
// <podcast:txt purpose="npub">, and /api/playlist-counts returns each feed's
// maker keys. `parseFeedMakers` reads the claim; `readPlaylistMakers` is what the
// page keeps of the answer. A <podcast:person npub> is a participant (an artist),
// never the maker: a playlist that features somebody is not theirs.
{
  console.log('\n"Your music playlists": the maker a curated feed names');
  // FROM THE WIRE: Chad's npub as the Nate feed writes it (chadf-musicl-playlists #24).
  const CHAD_NPUB = 'npub177fz5zkm87jdmf0we2nz7mm7uc2e7l64uzqrv6rvdrsg8qkrg7yqx0aaq7';
  const CHAD_HEX = 'f7922a0adb3fa4dda5eecaa62f6f7ee6159f7f55e08036686c68e08382c34788';
  const NATE = 'https://raw.githubusercontent.com/ChadFarrow/chadf-musicl-playlists/refs/heads/main/docs/nate-johnivan-playlist.xml';
  const ARTIST = 'npub19jk28ettkq82g8t0q00lrypcv2ycvnjq2nvwl3gzssykgar5yg8qf2y26y'; // a key made for this check
  const chan = (inner) => `<channel><podcast:medium>musicL</podcast:medium>${inner}<podcast:remoteItem feedGuid="a" itemGuid="b"/></channel>`;
  const same = (label, got, want) => (JSON.stringify(got) === JSON.stringify(want) ? ok(label) : fail(`${label}\n          got  ${JSON.stringify(got)}\n          want ${JSON.stringify(want)}`));
  const hex = parseFeedMakers(chan(`<podcast:txt purpose="npub">${CHAD_NPUB}</podcast:txt>`));
  same('the Nate feed\'s txt npub is its maker, as hex', hex, [CHAD_HEX]);
  same('purpose="nostr" is the other spelling', parseFeedMakers(chan(`<podcast:txt purpose="nostr">${CHAD_NPUB}</podcast:txt>`)), [CHAD_HEX]);
  same('a podcast:person npub is NOT a maker', parseFeedMakers(chan(`<podcast:person npub="${ARTIST}">Artist</podcast:person>`)), undefined);
  same('an episode marker is not a maker', parseFeedMakers(chan('<podcast:txt purpose="episode">Death by Lions - OMG</podcast:txt>')), undefined);
  same('a truncated npub names nobody', parseFeedMakers(chan(`<podcast:txt purpose="npub">${CHAD_NPUB.slice(0, 40)}</podcast:txt>`)), undefined);
  same('the same key twice is one maker', parseFeedMakers(chan(`<podcast:txt purpose="npub">${CHAD_NPUB}</podcast:txt><podcast:txt purpose="nostr">${CHAD_NPUB}</podcast:txt>`)), [CHAD_HEX]);
  same('the page keeps a maker it asked about', readPlaylistMakers({ makers: { [NATE]: [CHAD_HEX] } }, [NATE]), { [NATE]: [CHAD_HEX] });
  same('the page drops a feed it did not ask about', readPlaylistMakers({ makers: { [NATE]: [CHAD_HEX] } }, []), {});
  same('the page drops a key that is not 64 lower-case hex (an npub, upper case)', readPlaylistMakers({ makers: { [NATE]: [CHAD_NPUB, CHAD_HEX.toUpperCase(), 42] } }, [NATE]), {});
  same('the page keeps at most four keys a feed', readPlaylistMakers({ makers: { [NATE]: ['1', '2', '3', '4', '5'].map((d) => d.repeat(64)) } }, [NATE])[NATE].length, 4);
  same('an answer with no makers keeps nothing (an older deploy of the route)', readPlaylistMakers({ counts: { [NATE]: 160 } }, [NATE]), {});
  same('an empty body keeps nothing', readPlaylistMakers(null, [NATE]), {});
}

if (failures) {
  console.error(`\n${failures} playlist check(s) FAILED.`);
  process.exit(1);
}
console.log('\nAll playlist checks passed.');
