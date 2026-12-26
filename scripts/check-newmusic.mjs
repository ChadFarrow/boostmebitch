// Pins lib/new-music.ts — the decisions behind Music › Following: which albums a favorited publisher (artist) feed lists that the
// reader has NOT been shown, and which of those become a row.
//
// Each function decides something the reader cannot see go wrong:
//
// - A first look at an artist must NOT announce the whole back catalogue. The
//   obvious version ("every album not seen is new") does exactly that on the
//   first pass, because nothing has been seen yet — `naive()` below replays it
//   and the first-check vectors must fail against it.
// - An album must be recognised by EITHER of its keys. Podcast Index answers
//   with a guid and a URL; the RSS fallback (`couldNotAskPi`) may answer with
//   the URL alone. Matching on one key only re-announces every album the pass
//   after PI was rate limiting.
// - A failed read of a publisher feed must not move what was seen, and an
//   unfavorited artist's rows and memory must go.
// - A playlist maker's publisher feed (#586) is NOT an artist (the owner's
//   choice, 2026-11-17). It lists playlists, and the medium of its children is
//   the only thing that says so: without `splitListing`, each playlist it
//   publishes is announced as a new album. `parsePublisherRef` must not name a
//   maker as an album's artist either.

import {
  albumKeys, rowKey, planPublisher, selectNewMusic, mergeNewMusicRows, pruneNewMusic, stalestFirst, capKeys, newMusicArtists, followAt, followId, sameFeedAddress, withArtistFollow,
  splitListing, coverForArtist, artistStrip, inNewWindow, paintedNewMusicRows, paintedNewMusicKeys, rowTime, withTrackCounts,
  NEW_MUSIC_WINDOW_SECS, NEW_MUSIC_CAP, NEW_MUSIC_SEEN_CAP,
} from '../lib/new-music.ts';
import { parsePublisherRef } from '../lib/feed-xml.ts';
import { isPlaylistMedium } from '../lib/util.ts';
import { buildPlaylistFeedXml, buildPublisherFeedXml, communityFeedGuid, PLAYLIST_MAKER_REL } from '../lib/community/feed-doc.ts';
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

// The obvious implementation: no first-check rule, one key, no window.
function naive(prevSeen, albums) {
  const seen = new Set(prevSeen ?? []);
  return albums.filter((a) => !seen.has(a.podcastGuid));
}

const NOW = 1_800_000_000; // unix seconds
const DAY = 86_400;
const A = (n, extra = {}) => ({
  id: 100 + n,
  podcastGuid: `0000000${n}-aaaa-4bbb-8ccc-dddddddddddd`,
  url: `https://feeds.example.com/album-${n}`,
  title: `Album ${n}`,
  ...extra,
});

console.log('albumKeys');
check('guid and url, guid first', albumKeys(A(1)), ['guid:00000001-aaaa-4bbb-8ccc-dddddddddddd', 'url:https://feeds.example.com/album-1']);
check('a guid is compared without case', albumKeys({ podcastGuid: 'ABC-DEF', title: '' }), ['guid:abc-def']);
check('a trailing slash and the host case do not split a URL',
  albumKeys({ url: 'https://Feeds.Example.com/a/', title: '' }), ['url:https://feeds.example.com/a']);
check('the path case is kept: paths are case-sensitive',
  albumKeys({ url: 'https://feeds.example.com/A', title: '' }), ['url:https://feeds.example.com/A']);
check('an album with neither has no key', albumKeys({ title: 'x' }), []);
check('a blank guid is not a key', albumKeys({ podcastGuid: '  ', title: '' }), []);

console.log('rowKey');
check('the guid key when there is one', rowKey({ album: A(2) }), 'guid:00000002-aaaa-4bbb-8ccc-dddddddddddd');
check('the url key otherwise', rowKey({ album: { url: 'https://x.example/f', title: '' } }), 'url:https://x.example/f');

console.log('planPublisher');
const listed = [A(1), A(2), A(3)];
const first = planPublisher(undefined, listed);
check('a first look is a first look', first.first, true);
check('a first look offers every album as a CANDIDATE for "latest"', first.candidates.map((a) => a.id), [101, 102, 103]);
check('a first look marks every album seen', first.nextSeen.length, 6);
// The vector `naive()` must fail: with nothing seen, it calls the whole back
// catalogue new. The first-check rule is what turns three albums into at most
// one row (selectNewMusic below).
check('naive() announces the back catalogue on a first look', naive(undefined, listed).length, 3);

const later = planPublisher(first.nextSeen, [...listed, A(4)]);
check('a later look is not a first look', later.first, false);
check('a later look offers only the album not seen', later.candidates.map((a) => a.id), [104]);
check('a later look keeps what was seen and adds the new keys', later.nextSeen.length, 8);

// Seen under PI (guid + url), listed again from RSS with the URL only — the
// `couldNotAskPi` answer. Matching on the guid alone calls it new.
const rssOnly = { url: A(1).url, title: 'Album 1', id: 0 };
check('an album seen by guid is still seen when only its URL comes back',
  planPublisher(first.nextSeen, [rssOnly]).candidates, []);
check('naive() calls the RSS-only copy new', naive(listed.map((a) => a.podcastGuid), [rssOnly]).length, 1);
check('an album seen by URL is still seen when its guid arrives later',
  planPublisher(['url:https://feeds.example.com/album-1'], [A(1)]).candidates, []);
check('the guid that arrived later is remembered too',
  planPublisher(['url:https://feeds.example.com/album-1'], [A(1)]).nextSeen.includes('guid:00000001-aaaa-4bbb-8ccc-dddddddddddd'), true);
check('an album with no key is never a candidate', planPublisher([], [{ title: 'x' }]).candidates, []);
check('an EMPTY seen list is a later look, not a first one', planPublisher([], [A(1)]).first, false);

const many = Array.from({ length: 300 }, (_, i) => `url:https://x.example/${i}`);
const capped = planPublisher(many, [A(9)]).nextSeen;
check('seen is capped', capped.length, NEW_MUSIC_SEEN_CAP);
check('the cap keeps the NEWEST keys', capped.slice(-2), ['guid:00000009-aaaa-4bbb-8ccc-dddddddddddd', 'url:https://feeds.example.com/album-9']);

console.log('selectNewMusic — first look');
const dates = { 101: NOW - 400 * DAY, 102: NOW - 10 * DAY, 103: NOW - 30 * DAY };
check('a first look shows ONE album: the newest, inside the window',
  selectNewMusic({ first: true, candidates: listed, dates, nowSec: NOW, favoriteKeys: new Set() }).map((r) => [r.album.id, r.date]),
  [[102, NOW - 10 * DAY]]);
check('a first look shows nothing when the newest album is older than the window',
  selectNewMusic({ first: true, candidates: [A(1)], dates: { 101: NOW - NEW_MUSIC_WINDOW_SECS - 1 }, nowSec: NOW, favoriteKeys: new Set() }), []);
check('a first look shows nothing when no album has a date',
  selectNewMusic({ first: true, candidates: listed, dates: {}, nowSec: NOW, favoriteKeys: new Set() }), []);
check('a first look shows nothing when the newest album is already a favorite — never the second newest',
  selectNewMusic({ first: true, candidates: listed, dates, nowSec: NOW, favoriteKeys: new Set(albumKeys(A(2))) }), []);
check('a date from the future is not "newest"',
  selectNewMusic({ first: true, candidates: [A(1), A(2)], dates: { 101: NOW + 365 * DAY, 102: NOW - DAY }, nowSec: NOW, favoriteKeys: new Set() }).map((r) => r.album.id),
  [102]);

console.log('selectNewMusic — later look');
check('a new album with a recent date is a row',
  selectNewMusic({ first: false, candidates: [A(4)], dates: { 104: NOW - DAY }, nowSec: NOW, favoriteKeys: new Set() }).map((r) => r.album.id), [104]);
// A new album is often not in Podcast Index yet, so it has no id and no date.
// That is the case this feature exists for.
check('a new album with NO date is a row',
  selectNewMusic({ first: false, candidates: [{ ...A(4), id: 0 }], dates: {}, nowSec: NOW, favoriteKeys: new Set() }).map((r) => r.album.title), ['Album 4']);
check('a newly LISTED album that is old is not a row (a back catalogue moving hosts)',
  selectNewMusic({ first: false, candidates: [A(4)], dates: { 104: NOW - 400 * DAY }, nowSec: NOW, favoriteKeys: new Set() }), []);
check('an album already in favorites is not a row',
  selectNewMusic({ first: false, candidates: [A(4)], dates: { 104: NOW - DAY }, nowSec: NOW, favoriteKeys: new Set(['url:https://feeds.example.com/album-4']) }), []);
check('a row carries no date it was not given',
  'date' in selectNewMusic({ first: false, candidates: [{ ...A(4), id: 0 }], dates: {}, nowSec: NOW, favoriteKeys: new Set() })[0], false);

console.log('mergeNewMusicRows');
const r = (n, date, foundAt = 1) => ({ album: A(n), publisherGuid: 'P', date, foundAt });
check('newest first, by date',
  mergeNewMusicRows([r(1, NOW - 5 * DAY)], [r(2, NOW - DAY)], undefined).map((x) => x.album.id), [102, 101]);
check('a row with no date sorts by when it was found',
  mergeNewMusicRows([r(1, NOW - 5 * DAY)], [{ album: { ...A(2), id: 0 }, publisherGuid: 'P', foundAt: NOW * 1000 }], undefined).map((x) => x.album.title),
  ['Album 2', 'Album 1']);
check('the same album found twice is one row, the stored one kept',
  mergeNewMusicRows([r(1, NOW - 5 * DAY, 7)], [r(1, NOW - 5 * DAY, 9)], undefined).map((x) => x.foundAt), [7]);
check('the same album by URL only is the same row',
  mergeNewMusicRows([r(1, NOW - DAY)], [{ album: { url: A(1).url, title: 'Album 1', id: 0 }, publisherGuid: 'P', foundAt: 2 }], undefined).length, 1);
check('a dismissed row does not come back',
  mergeNewMusicRows([], [r(3, NOW)], new Set([rowKey(r(3, NOW))])), []);
check('a dismissed row does not come back under its other key',
  mergeNewMusicRows([], [r(3, NOW)], new Set(['url:https://feeds.example.com/album-3'])), []);
const lots = Array.from({ length: NEW_MUSIC_CAP + 5 }, (_, i) => r(i + 1, NOW - i * DAY));
check('capped', mergeNewMusicRows([], lots, undefined).length, NEW_MUSIC_CAP);
check('the cap drops the OLDEST', mergeNewMusicRows([], lots, undefined).at(-1).album.id, 100 + NEW_MUSIC_CAP);

console.log('pruneNewMusic');
const rec = {
  checkedAt: 5,
  seen: { P: ['a'], Q: ['b'] },
  checked: { P: 1, Q: 2 },
  rows: [{ ...r(1, NOW), publisherGuid: 'P' }, { ...r(2, NOW), publisherGuid: 'Q' }],
};
const pruned = pruneNewMusic(rec, ['P']);
check('an unfavorited artist loses its rows', pruned.rows.map((x) => x.publisherGuid), ['P']);
check('an unfavorited artist loses what was seen, so a re-favorite is a first look again', Object.keys(pruned.seen), ['P']);
check('an unfavorited artist loses its check time', Object.keys(pruned.checked), ['P']);
check('prune keeps checkedAt', pruned.checkedAt, 5);
check('prune does not mutate', Object.keys(rec.seen), ['P', 'Q']);
const recM = { ...rec, makers: ['P', 'Q'] };
check('a playlist maker\'s rows go, even while it is followed',
  pruneNewMusic({ ...rec, makers: ['P'] }, ['P', 'Q']).rows.map((x) => x.publisherGuid), ['Q']);
check('a followed maker stays a maker', pruneNewMusic(recM, ['P', 'Q']).makers, ['P', 'Q']);
check('an unfavorited maker loses its mark', pruneNewMusic(recM, ['P']).makers, ['P']);
check('a record from before makers prunes to none', pruneNewMusic(rec, ['P']).makers, []);

// ---- splitListing — a playlist maker is not an artist ---------------------
// The children's medium comes from the WIRE: the maker's publisher feed #586
// builds, and the playlist feed each entry points at.
console.log('splitListing');
const MAKER_URL = 'https://feeds.example.com/community/publisher/npub1maker.xml';
const MAKER = { feedGuid: communityFeedGuid(MAKER_URL), feedUrl: MAKER_URL };
const PL_URL = 'https://feeds.example.com/community/11111111-1111-4111-8111-111111111111.xml';
const playlistDoc = buildPlaylistFeedXml(
  {
    id: '11111111-1111-4111-8111-111111111111', ownerPubkey: 'ab'.repeat(32), createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-12T00:00:00.000Z', title: 'Mix', description: 'd', ownerName: 'Maker', artUrl: null,
    songs: [{ feedGuid: 'aa909244-7555-4b52-ad88-7233860c6fb4', itemGuid: 'item-1' }],
  },
  {
    feedUrl: PL_URL, coverUrl: 'https://img.example/c.jpg', ownerNpub: 'npub1maker', fallbackDescription: 'f',
    podcastGuid: communityFeedGuid(PL_URL), generator: 'g', publisher: { feedUrl: MAKER.feedUrl, podcastGuid: MAKER.feedGuid },
  },
);
const makerDoc = buildPublisherFeedXml(
  [{ feedUrl: PL_URL, podcastGuid: communityFeedGuid(PL_URL), coverUrl: 'https://img.example/c.jpg', updatedAt: '2026-11-12T00:00:00.000Z' }],
  { feedUrl: MAKER.feedUrl, podcastGuid: MAKER.feedGuid, ownerNpub: 'npub1maker', ownerName: 'Maker', siteName: 'x', generator: 'g' },
);
const wireMedium = (playlistDoc.match(/<podcast:medium>([^<]*)<\/podcast:medium>/) ?? [])[1];
check('the maker feed lists its playlists as musicL', /<podcast:remoteItem medium="musicL"/.test(makerDoc), true);
check('the playlist feed says musicL', wireMedium, 'musicL');
const PL = (n) => A(n, { medium: wireMedium });
const albumsOnly = [A(1, { medium: 'music' }), A(2, { medium: 'music' })];
check('an artist: every album stays', splitListing(albumsOnly, isPlaylistMedium).albums.map((a) => a.id), [101, 102]);
check('an artist is not a maker', splitListing(albumsOnly, isPlaylistMedium).maker, false);
const playlistsOnly = [PL(5), PL(6)];
check('a maker: no playlist is an album', splitListing(playlistsOnly, isPlaylistMedium).albums, []);
check('a feed that lists only playlists is a maker', splitListing(playlistsOnly, isPlaylistMedium).maker, true);
check('naive: with no split, a first look offers a maker\'s playlists as albums (can fail)',
  planPublisher(undefined, playlistsOnly).candidates.length, 2);
check('with the split, a maker offers nothing',
  planPublisher(undefined, splitListing(playlistsOnly, isPlaylistMedium).albums).candidates.length, 0);
check('albums AND playlists: an artist, and only its albums count',
  splitListing([A(1, { medium: 'music' }), PL(5)], isPlaylistMedium), { albums: [A(1, { medium: 'music' })], maker: false });
check('a child with no medium stays an album', splitListing([A(1)], isPlaylistMedium), { albums: [A(1)], maker: false });
check('a listing of nothing is an artist with no albums yet, not a maker', splitListing([], isPlaylistMedium).maker, false);
check('the medium is compared without case', splitListing([A(7, { medium: 'MUSICL' })], isPlaylistMedium).maker, true);

console.log('stalestFirst');
check('never checked first, then oldest check',
  stalestFirst(['A', 'B', 'C'], { A: 30, C: 10 }), ['B', 'C', 'A']);
check('stable among equals', stalestFirst(['X', 'Y'], {}), ['X', 'Y']);

console.log('capKeys');
check('keeps the newest keys', capKeys(['a', 'b', 'c'], 2), ['b', 'c']);
check('drops a repeat, keeping the latest position', capKeys(['a', 'b', 'a'], 5), ['b', 'a']);

console.log('newMusicArtists');
const FAVPUB = { podcastGuid: '64569161-a8f7-52e5-8aae-9e0385043149', url: 'https://feeds.fountain.fm/VUDmJJ8Eo1byHznQtHIn', title: 'Haleen' };
const FOLLOW_NJ = { feedGuid: 'aa909244-7555-4b52-ad88-7233860c6fb4', feedUrl: 'https://wavlake.com/feed/artist/aa909244-7555-4b52-ad88-7233860c6fb4', title: 'Nate Johnivan', addedAt: 1 };
check('favorites first, then device follows',
  newMusicArtists([FAVPUB], { [FOLLOW_NJ.feedGuid]: FOLLOW_NJ }).map((a) => a.title), ['Haleen', 'Nate Johnivan']);
check('a device follow carries its feed address',
  newMusicArtists([], { [FOLLOW_NJ.feedGuid]: FOLLOW_NJ })[0].url, FOLLOW_NJ.feedUrl);
check('one artist in both is one artist, and the favorite wins',
  newMusicArtists([FAVPUB], { x: { feedGuid: FAVPUB.podcastGuid.toUpperCase(), feedUrl: 'https://other.example/f', title: 'Dup', addedAt: 1 } }),
  [FAVPUB]);
check('a follow with no address is skipped',
  newMusicArtists([], { x: { feedGuid: FOLLOW_NJ.feedGuid, feedUrl: '', addedAt: 1 } }), []);

check('the same address is one artist too, whatever the guid says',
  newMusicArtists([FAVPUB], { x: { feedGuid: 'another-guid', feedUrl: `${FAVPUB.url.replace('https:', 'http:')}/`, addedAt: 1 } }), [FAVPUB]);

console.log('withArtistFollow: the artist is the ADDRESS');
{
  const COPY = { feedGuid: FOLLOW_NJ.feedGuid, feedUrl: 'https://copy.example/feed', title: 'A Copy' };
  const old = { [FOLLOW_NJ.feedGuid]: FOLLOW_NJ };
  check('the guid at another address is not the artist followed', followAt(old, COPY.feedUrl), undefined);
  check('another spelling of the address is', followAt(old, `${FOLLOW_NJ.feedUrl.replace('https:', 'http:')}/`), FOLLOW_NJ);
  check('...with www. too', sameFeedAddress('https://www.nj.example/feed', 'http://nj.example/feed/'), true);
  check('no address is nobody', [followAt(old, undefined), followAt({ x: { feedGuid: 'x', feedUrl: '', addedAt: 1 } }, '')], [undefined, undefined]);
  for (const [name, artist] of [['the guid', COPY], ['the guid in capitals', { ...COPY, feedGuid: COPY.feedGuid.toUpperCase() }], ['no guid', { feedUrl: COPY.feedUrl, title: 'A Copy' }]]) {
    const both = withArtistFollow(old, artist, true, 7);
    check(`on, with ${name}: beside the first, which stays as it was`, both,
      { ...old, 'at:copy.example/feed': { feedGuid: 'at:copy.example/feed', feedUrl: COPY.feedUrl, title: 'A Copy', addedAt: 7 } });
    check('...off: only that one goes', withArtistFollow(both, artist, false, 8), old);
  }
  check('off at an address nobody follows takes nothing away', withArtistFollow(old, COPY, false, 8), old);
  check('a free guid is the key', Object.keys(withArtistFollow({}, FOLLOW_NJ, true, 1)), [FOLLOW_NJ.feedGuid]);
  check('on twice is one follow', Object.keys(withArtistFollow(old, { feedUrl: FOLLOW_NJ.feedUrl }, true, 1)).length, 1);
  check('a feed that states an address as its guid gets its own',
    followId({ feedGuid: `at:${FOLLOW_NJ.feedUrl.slice(8)}`, feedUrl: COPY.feedUrl }), 'at:copy.example/feed');
}

// ---- parsePublisherRef (lib/feed-xml.ts) — an album's artist feed ----------
// Fixtures are the WIRE bytes, copied from the feeds on 2026-11-15.
console.log('parsePublisherRef');
const NJ = { feedGuid: 'aa909244-7555-4b52-ad88-7233860c6fb4', feedUrl: 'https://wavlake.com/feed/artist/aa909244-7555-4b52-ad88-7233860c6fb4' };
const HALEEN = { feedGuid: '64569161-a8f7-52e5-8aae-9e0385043149', feedUrl: 'https://feeds.fountain.fm/VUDmJJ8Eo1byHznQtHIn' };
// Tinderbox, Nate Johnivan, on Wavlake: the remoteItem is BARE in the channel.
const WAVLAKE = `<channel><title>Tinderbox</title><author><![CDATA[Nate Johnivan]]></author>
  <podcast:medium>music</podcast:medium>
  <podcast:remoteItem medium="publisher" feedGuid="${NJ.feedGuid}" feedUrl="${NJ.feedUrl}">
  </podcast:remoteItem>
  <podcast:category text="Pop"/>`;
// A Fountain album: the spec's wrapper.
const FOUNTAIN = `<channel><title>Garden Of The Soul</title><podcast:medium>music</podcast:medium>
  <podcast:publisher>
    <podcast:remoteItem feedGuid="${HALEEN.feedGuid}" feedUrl="${HALEEN.feedUrl}" medium="publisher" title="Haleen"/>
  </podcast:publisher>`;
// A podroll recommending ANOTHER artist's publisher feed.
const PODROLL = `<channel><podcast:medium>music</podcast:medium>
  <podcast:podroll><podcast:remoteItem medium="publisher" feedGuid="${HALEEN.feedGuid}" feedUrl="${HALEEN.feedUrl}"/></podcast:podroll>`;
// The obvious reader: the first remoteItem anywhere saying medium="publisher".
function naivePublisherRef(xml) {
  const m = xml.match(/<podcast:remoteItem[^>]*medium="publisher"[^>]*feedGuid="([^"]*)"[^>]*feedUrl="([^"]*)"/);
  return m ? { feedGuid: m[1], feedUrl: m[2] } : undefined;
}
check('Wavlake: the bare channel remoteItem', parsePublisherRef(WAVLAKE), NJ);
check('Fountain: the spec wrapper', parsePublisherRef(FOUNTAIN), HALEEN);
check('the wrapper with no medium attribute still names the publisher',
  parsePublisherRef(`<podcast:publisher><podcast:remoteItem feedGuid="${NJ.feedGuid}" feedUrl="${NJ.feedUrl}"/></podcast:publisher>`), NJ);
check('a podroll recommending an artist is NOT this album\'s artist', parsePublisherRef(PODROLL), undefined);
check('naive() takes the podroll\'s artist', naivePublisherRef(PODROLL), HALEEN);
check('a remote item inside the channel value block is not the artist',
  parsePublisherRef(`<podcast:value type="lightning"><podcast:valueTimeSplit startTime="1" duration="2"><podcast:remoteItem medium="publisher" feedGuid="${NJ.feedGuid}" feedUrl="${NJ.feedUrl}"/></podcast:valueTimeSplit></podcast:value>`),
  undefined);
check('a bare remote item of another medium is not the artist',
  parsePublisherRef(`<podcast:remoteItem medium="music" feedGuid="${NJ.feedGuid}" feedUrl="${NJ.feedUrl}"/>`), undefined);
check('a bare remote item with no medium is not the artist',
  parsePublisherRef(`<podcast:remoteItem feedGuid="${NJ.feedGuid}" feedUrl="${NJ.feedUrl}"/>`), undefined);
check('single-quoted attributes are read',
  parsePublisherRef(`<podcast:remoteItem medium='publisher' feedGuid='${NJ.feedGuid}' feedUrl='${NJ.feedUrl}'/>`), NJ);
check('the medium is compared without case',
  parsePublisherRef(`<podcast:remoteItem medium="Publisher" feedGuid="${NJ.feedGuid}" feedUrl="${NJ.feedUrl}"/>`), NJ);
check('no feedUrl: nothing',
  parsePublisherRef(`<podcast:remoteItem medium="publisher" feedGuid="${NJ.feedGuid}"/>`), undefined);
check('a javascript: feedUrl: nothing',
  parsePublisherRef(`<podcast:remoteItem medium="publisher" feedGuid="${NJ.feedGuid}" feedUrl="javascript:alert(1)"/>`), undefined);
check('a feedGuid that is not a guid: nothing',
  parsePublisherRef(`<podcast:remoteItem medium="publisher" feedGuid="joe-martin" feedUrl="${NJ.feedUrl}"/>`), undefined);
check('a decoy x-feedUrl does not steer it (readAttr)',
  parsePublisherRef(`<podcast:remoteItem medium="publisher" x-feedUrl="https://evil.example/f" feedGuid="${NJ.feedGuid}" feedUrl="${NJ.feedUrl}"/>`), NJ);
check('the wrapper wins over a bare one', parsePublisherRef(`${WAVLAKE}${FOUNTAIN}`), HALEEN);
check('an album that names no artist', parsePublisherRef('<channel><title>x</title><podcast:medium>music</podcast:medium>'), undefined);
// A community playlist names its MAKER's publisher feed, with rel="curator".
// The fixture is #586's own builder, so a change to PLAYLIST_MAKER_REL fails here.
check('a community playlist names its maker, and a maker is not the artist', parsePublisherRef(playlistDoc), undefined);
check('it is the rel that decides: without it the maker reads as the artist (can fail)',
  parsePublisherRef(playlistDoc.replace(` rel="${PLAYLIST_MAKER_REL}"`, '')), MAKER);
check('naive() takes the maker as the artist', naivePublisherRef(playlistDoc.replace(/ rel="[^"]*"/, '')), MAKER);
check('the rel is compared without case',
  parsePublisherRef(`<podcast:publisher><podcast:remoteItem medium="publisher" rel="Curator" feedGuid="${NJ.feedGuid}" feedUrl="${NJ.feedUrl}"/></podcast:publisher>`),
  undefined);
check('a bare curator link is not the artist either',
  parsePublisherRef(`<podcast:remoteItem medium="publisher" rel="curator" feedGuid="${NJ.feedGuid}" feedUrl="${NJ.feedUrl}"/>`), undefined);
check('any other rel is still the artist',
  parsePublisherRef(`<podcast:publisher><podcast:remoteItem medium="publisher" rel="artist" feedGuid="${NJ.feedGuid}" feedUrl="${NJ.feedUrl}"/></podcast:publisher>`), NJ);

// ---- Music › Following, layout A (2026-12-25) -----------------------------
const NOW_MS = NOW * 1000;
const PG = 'p1';
const R = (n, days, extra = {}) => ({ publisherGuid: PG, publisherTitle: 'One', album: A(n), date: NOW - days * DAY, foundAt: NOW_MS, ...extra });

console.log('inNewWindow');
// The page has no CLEAR, so age is what empties it.
check('today is in', inNewWindow(NOW, NOW_MS), true);
check('90 days is in', inNewWindow(NOW - NEW_MUSIC_WINDOW_SECS, NOW_MS), true);
check('a second past 90 days is out', inNewWindow(NOW - NEW_MUSIC_WINDOW_SECS - 1, NOW_MS), false);
check('no date is not old', [inNewWindow(undefined, NOW_MS), inNewWindow(0, NOW_MS)], [true, true]);

console.log('paintedNewMusicRows');
{
  const record = { rows: [R(1, 10), R(2, 91), R(3, 20), { ...R(4, 5), publisherGuid: 'gone' }], dismissed: [rowKey(R(3, 20))] };
  const artists = [{ podcastGuid: PG }];
  const names = (rows) => rows.map((r) => r.album.title);
  check('an old row, a removed row and an unfollowed artist are out', names(paintedNewMusicRows(record, artists, NOW_MS)), ['Album 1']);
  check('without a clock the age is not judged (can fail)', names(paintedNewMusicRows(record, artists)), ['Album 1', 'Album 2']);
  check('the number counts exactly the painted rows',
    paintedNewMusicKeys(record, artists, NOW_MS), paintedNewMusicRows(record, artists, NOW_MS).map(rowKey));
  // An undated row is aged by when it was found, or it would never leave.
  const undated = { ...R(5, 0), date: undefined, foundAt: NOW_MS - 91 * DAY * 1000 };
  check('an undated row is aged by when it was found', [rowTime(undated), paintedNewMusicRows({ rows: [undated] }, artists, NOW_MS).length], [NOW - 91 * DAY, 0]);
}

console.log('coverForArtist');
{
  const c = (n, extra) => A(n, { image: `https://i.example.com/${n}.jpg`, ...extra });
  check('the newest dated album stands for the artist', coverForArtist([c(1), c(2), c(3)], { 101: 5, 102: 9, 103: 7 }, []), 'https://i.example.com/2.jpg');
  check('the newest one has no cover: the next that has', coverForArtist([c(1), A(2)], { 101: 5, 102: 9 }, []), 'https://i.example.com/1.jpg');
  check('no dates: the stored row before the feed order', coverForArtist([c(1)], {}, [{ album: c(7) }]), 'https://i.example.com/7.jpg');
  check('no dates, no row: the first with a cover', coverForArtist([A(1), c(2)], {}, []), 'https://i.example.com/2.jpg');
  check('nothing known: no picture, never a guess', coverForArtist([A(1)], {}, []), undefined);
}

console.log('artistStrip');
{
  const a = (podcastGuid, name) => ({ podcastGuid, name });
  const strip = artistStrip([a('z', 'Zed'), a('b', 'bee'), a('a', 'Ann'), a('m', 'Mo')], new Map([['m', 5], ['z', 9]]));
  check('new first, the newest of them first, then A to Z', strip.map((x) => x.name), ['Zed', 'Mo', 'Ann', 'bee']);
  check('only those are marked new', strip.map((x) => x.fresh), [true, true, false, false]);
  check('nobody new: A to Z', artistStrip([a('z', 'Zed'), a('a', 'Ann')], new Map()).map((x) => x.name), ['Ann', 'Zed']);
}

console.log('withTrackCounts');
{
  // A row stored by an older build has no count.
  const old = R(1, 3);
  const [now] = withTrackCounts([old], [A(1, { episodeCount: 9, url: 'https://elsewhere.example.com/x' })]);
  check('an old row gets its count', now.album.episodeCount, 9);
  check('and keeps its key: the mark that says it was seen still names it', rowKey(now), rowKey(old));
  const thin = { ...old, album: { title: 'x', id: 0, url: A(1).url } };
  check('a guid the listing has is not filled in: that would change the key',
    rowKey(withTrackCounts([thin], [A(1, { episodeCount: 9 })])[0]), rowKey(thin));
  check('no count in the listing: the row is as it was', withTrackCounts([old], [A(1)]), [old]);
}

const problems = importFreeProblems('lib/new-music.ts');
if (problems.length) {
  explainImportFree('lib/new-music.ts', problems);
  failures++;
}

if (failures) {
  console.log(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log('\nall ok');
