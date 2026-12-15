// Pins the three pure decisions the downloads feature rests on.
//
// Usage:
//   npm run check:downloads
//
// Run it after ANY edit to lib/downloads/download-rules.ts.
//
// Why this earns a check script. Downloads spend the listener's bandwidth and
// then sit on their disk, and all three of these fail SILENTLY.
//
// `downloadKey` is the contract between the two halves of the feature: the key
// derived when the bytes are saved must equal the key derived when the player
// looks for them. Get it wrong and the download completes, the button turns
// green, the bytes are really on disk — and playback never finds them. Nothing
// errors. The listener pays for the file twice, and the second time they are on
// the connection they downloaded it to avoid.
//
// `isDownloadable` is the refusal. An HLS `.m3u8` is a manifest, not a file:
// downloading it stores a few hundred bytes of playlist and calls it an
// episode. The failure is a green tick over nothing.
//
// `roomVerdict` is the one with a blast radius outside this feature. The
// obvious version — usage + bytes <= quota — is wrong twice, and both are
// measured behaviours rather than hypotheticals. It fills the origin to the
// brim, and this origin's localStorage holds the wallet credential and the
// favorites baseline; CLAUDE.md's storage rules exist because a full store on
// iOS Safari makes every later write fail, down to a one-byte setting, while
// reads keep working so nothing else looks wrong. And it answers 'no' when
// `navigator.storage.estimate()` is simply unavailable, which is a DEAD BUTTON
// on the device this app is mostly listened on rather than a refusal.
//
// `albumPlan` and `groupDownloads` came later, and fail the same quiet way:
// the first states a spend the press will not make, the second lumps every
// download that names no show into one nameless entry. Each has its own
// section below. So does `downloadParentFeed` (lib/util.ts), which decides the
// feed a record calls the item's own: a playlist track that named none took
// the PLAYLIST's guid, and a boost from /downloads then asked the playlist who
// the track pays — nobody.
//
// So the decisions live in an import-free module and this script imports the
// REAL one under `--experimental-strip-types`. A reimplemented copy here would
// stay green while the shipping code drifted.
//
// EVERY VECTOR IS A RECORDED CALL, NOT A BARE ASSERTION. The `naive*` functions
// at the foot are the obvious wrong versions, and the whole list is replayed
// against them, because a vector that passes the moment it is written has
// proved nothing. Exemptions are named one at a time with `alsoNaive: true` —
// the must-still-work half, where over-blocking would be its own regression.
//
// THE VECTORS COME FROM THE WIRE. Every URL below was fetched on 2026-09-09 and
// answered 200 with `Accept-Ranges: bytes`, and each sent an
// `Access-Control-Allow-Origin` header — which is what a plain `fetch()` needs
// and an `<audio src>` does not, and is why this feature needs no audio proxy.
// A fixture invented from the struct cannot carry the shapes nobody thinks to
// invent: the double redirect, the `.wav`, the query string that is part of the
// signature.

import { albumPlan, batchStep, groupDownloads, newEpisodesBatchPlan, chaptersRequestUrl, downloadFailureMessage, downloadKey, isDownloadable, proxiedAudioUrl, roomVerdict, transcriptRequestUrl } from '../lib/downloads/download-rules.ts';
import { boostFeedId, deletesAfterPlay, downloadEpisodeId, downloadFeedId, downloadParentFeed, favoriteIdsFor, isHlsUrl, itemFavoriteMedium, ownFeedId, playlistRowId, trackFavoriteMedium } from '../lib/util.ts';
import { importFreeProblems, explainImportFree } from './import-free.mjs';
import { replayVectors } from './replay-vectors.mjs';

let failures = 0;

/** Every recorded call, replayed against the wrong implementations below. */
const vectors = [];

function compare(label, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) { console.log(`  ok    ${label}`); return; }
  failures += 1;
  console.error(`  FAIL  ${label}\n          expected ${e}\n          actual   ${a}`);
}

/** A downloadKey vector. `alsoNaive` marks a must-still-work input. */
function checkKey(label, input, expected, { alsoNaive = false } = {}) {
  compare(label, downloadKey(input), expected);
  vectors.push({ label, kind: 'key', args: [input], alsoNaive });
}

/** An isDownloadable vector. */
function checkDl(label, args, expected, { alsoNaive = false } = {}) {
  compare(label, isDownloadable(...args), expected);
  vectors.push({ label, kind: 'dl', args, alsoNaive });
}

/** A doc-URL vector. `kind` picks which builder. */
function checkDoc(label, kind, args, expected, { alsoNaive = false } = {}) {
  compare(label, (kind === 'chapters' ? chaptersRequestUrl : transcriptRequestUrl)(...args), expected);
  vectors.push({ label, kind, args, alsoNaive });
}

/** A roomVerdict vector. */
function checkRoom(label, args, expected, { alsoNaive = false } = {}) {
  compare(label, roomVerdict(...args), expected);
  vectors.push({ label, kind: 'room', args, alsoNaive });
}

/** A proxiedAudioUrl vector. */
function checkProxy(label, args, expected, { alsoNaive = false } = {}) {
  compare(label, proxiedAudioUrl(...args), expected);
  vectors.push({ label, kind: 'proxy', args, alsoNaive });
}

/** A downloadFailureMessage vector. */
function checkMsg(label, args, expected, { alsoNaive = false } = {}) {
  compare(label, downloadFailureMessage(...args), expected);
  vectors.push({ label, kind: 'msg', args, alsoNaive });
}

/** An albumPlan vector. The tracks are the whole argument, recorded as-is. */
function checkAlbum(label, tracks, expected, { alsoNaive = false } = {}) {
  compare(label, albumPlan(tracks), expected);
  vectors.push({ label, kind: 'album', args: [tracks], alsoNaive });
}

/** A groupDownloads vector. Compared as KEYS, which is what the page renders by. */
const shape = (items) => items.map((it) => (it.kind === 'one' ? it.record.key : { [it.id]: it.records.map((r) => r.key) }));
function checkGroups(label, records, expected, { alsoNaive = false } = {}) {
  compare(label, shape(groupDownloads(records)), expected);
  vectors.push({ label, kind: 'groups', args: [records], alsoNaive });
}

/** A newEpisodesBatchPlan vector (#793). The rows are the whole argument. */
function checkBatch(label, rows, expected, { alsoNaive = false } = {}) {
  compare(label, newEpisodesBatchPlan(rows), expected);
  vectors.push({ label, kind: 'batch', args: [rows], alsoNaive });
}

/** A batchStep vector (#793): the facts of one row, and the step it gets. */
function checkStep(label, facts, expected, { alsoNaive = false } = {}) {
  compare(label, batchStep(facts), expected);
  vectors.push({ label, kind: 'step', args: [facts], alsoNaive });
}

function section(name) { console.log(`\n${name}`); }

// Measured 2026-09-09.
const HGH = 'https://feed.homegrownhits.xyz/assets/episodes/episode-149.mp3';
const PODTRAC = 'https://www.podtrac.com/pts/redirect.mp3/pdst.fm/e/pscrb.fm/rss/p/mgln.ai/e/257/traffic.megaphone.fm/VMP6399424177.mp3';
const SIMPLECAST = 'https://dts.podtrac.com/redirect.mp3/pdst.fm/e/pfx.vpixl.com/6qj4J/pscrb.fm/rss/p/nyt.simplecastaudio.com/03d8b493-87fc-4bd1-931f-8a8e9b945d8a/episodes/5660b118-2266-4c84-97ce-180d41d2e172/audio/128/default.mp3?aid=rss_feed&awEpisodeId=5660b118-2266-4c84-97ce-180d41d2e172&feed=54nAGcIl';
// 53,523,520 bytes for ONE track. The size warning exists because of this URL.
const WAV = 'https://feeds.fountain.fm/1N6xa5VJEYtIiIpn2DLp/items/hjqw6AqpkDudvX3HxFks/files/AUDIO---DEFAULT---10d80388-6230-4d0e-a244-53394c4ab58a.wav';

// The endless icecast stream that Homegrown Hits episode 150 pointed at while
// its <podcast:liveItem> was `pending`. It ends in `.mp3` and answers 200, so
// nothing about the URL says "not a file" — only the liveStatus does.
const LIVE_STREAM = 'https://stream.bowlafterbowl.com/listen/bowlafterbowl/stream.mp3';

const MB = 1024 * 1024;

// ---------------------------------------------------------------------------
section('A real enclosure URL is its own key, unchanged');
// ---------------------------------------------------------------------------
{
  // The overwhelming majority. If normalization touched these it would be
  // rewriting URLs the host is about to serve.
  checkKey('a self-hosted mp3', HGH, HGH, { alsoNaive: true });
  checkKey('a .wav', WAV, WAV, { alsoNaive: true });
  // NOT unwrapped. A Podtrac prefix is part of the URL the host serves, and a
  // signed CDN URL underneath one is not ours to rewrite.
  checkKey('a Podtrac redirect is kept whole', PODTRAC, PODTRAC, { alsoNaive: true });
  // The query string is load-bearing here: it can carry the signature.
  checkKey('a double redirect with a query string is kept whole', SIMPLECAST, SIMPLECAST, { alsoNaive: true });
}

// ---------------------------------------------------------------------------
section('...and the normalizations are the ones that change no bytes on the wire');
// ---------------------------------------------------------------------------
{
  // A feed that writes http: and a feed that writes https: name one file. The
  // app is https-only, so the http form would fail anyway.
  checkKey('http is upgraded to https', HGH.replace('https:', 'http:'), HGH);
  // A fragment is never sent to the server, so two URLs differing only by one
  // are the same resource and must not download twice.
  checkKey('a fragment is dropped', `${HGH}#t=30`, HGH);
  checkKey('an empty fragment is dropped', `${HGH}#`, HGH);
  // Copy-paste, and feed writers who indent their XML inside the attribute.
  // Exempt: trimming is the ONE thing the naive version does, so it gets this
  // right by construction. Tolerating the whitespace is still a requirement —
  // an indented enclosure attribute is common — so the vector stays.
  checkKey('surrounding whitespace goes', `\n  ${HGH} \t`, HGH, { alsoNaive: true });
  // A literal space is illegal in a URL and fetch() encodes it anyway — so the
  // key must encode it too, or the save key and the play key disagree.
  checkKey('a literal space is encoded', 'https://ex.com/a b.mp3', 'https://ex.com/a%20b.mp3');
}

// ---------------------------------------------------------------------------
section('...and nothing that is not a fetchable URL becomes a key');
// ---------------------------------------------------------------------------
{
  checkKey('undefined', undefined, null);
  checkKey('null', null, null);
  checkKey('the empty string', '', null);
  checkKey('whitespace only', '   ', null);
  // A relative path has no host to fetch from.
  checkKey('a relative path', '/episodes/1.mp3', null);
  // None of these is an enclosure, and each would be a problem to hand to
  // fetch(): a blob: URL is already local, and the other two are not fetches.
  checkKey('a data: URL', 'data:audio/mpeg;base64,AAAA', null);
  checkKey('a blob: URL', 'blob:https://boostmebitch.com/abc', null);
  checkKey('a javascript: URL', 'javascript:alert(1)', null);
}

// ---------------------------------------------------------------------------
section('downloadKey is IDEMPOTENT — the save key equals the play key');
// ---------------------------------------------------------------------------
{
  // The one property the whole feature rests on. A key that changes when it is
  // re-derived makes a download that exists and can never be found.
  // `alsoNaive` marks the three URLs that arrive already canonical: nothing is
  // rewritten on the first pass, so re-deriving trivially agrees and even the
  // naive version is idempotent on them. They are still the must-still-work
  // half — the common case has to hold — and the three below them, where a byte
  // really does change on the first pass, are what prove the property.
  for (const [name, url, alsoNaive] of [
    ['a self-hosted mp3', HGH, true],
    ['a double redirect', SIMPLECAST, true],
    ['a .wav', WAV, true],
    ['an http URL', HGH.replace('https:', 'http:'), false],
    ['a URL with a fragment', `${HGH}#t=30`, false],
    ['a URL with a space', 'https://ex.com/a b.mp3', false],
  ]) {
    const once = downloadKey(url);
    compare(`${name} re-derives to itself`, downloadKey(once), once);
    vectors.push({ label: `idempotent: ${name}`, kind: 'idem', args: [url], alsoNaive });
  }
}

// ---------------------------------------------------------------------------
section('isDownloadable accepts a real file');
// ---------------------------------------------------------------------------
{
  checkDl('an mp3', [HGH], true, { alsoNaive: true });
  checkDl('a wav', [WAV], true, { alsoNaive: true });
  checkDl('a Podtrac redirect', [PODTRAC], true, { alsoNaive: true });
  checkDl('a query-string URL', [SIMPLECAST], true, { alsoNaive: true });
  checkDl('an m4a', ['https://ex.com/ep.m4a'], true, { alsoNaive: true });
  // No extension at all is ordinary — plenty of hosts serve audio off a path
  // with none. Refusing it would be over-blocking.
  checkDl('a URL with no extension', ['https://ex.com/download/1234'], true, { alsoNaive: true });
}

// ---------------------------------------------------------------------------
section('...and refuses what cannot be a file');
// ---------------------------------------------------------------------------
{
  // A manifest, not a file. Downloading it stores a playlist and reports success.
  checkDl('an HLS manifest', ['https://ex.com/live/stream.m3u8'], false);
  checkDl('an HLS manifest with a query', ['https://ex.com/live/stream.m3u8?token=x'], false);
  checkDl('an HLS manifest with a fragment', ['https://ex.com/live/stream.m3u8#x'], false);
  checkDl('an uppercase HLS manifest', ['https://ex.com/live/STREAM.M3U8'], false);
  // EVERY `<podcast:liveItem>`, whatever its status. Measured 2026-09-09:
  // Homegrown Hits episode 150 sat at `pending` pointing at
  // stream.bowlafterbowl.com/listen/bowlafterbowl/stream.mp3 — an ENDLESS
  // icecast stream. Refusing only 'live' let the download button offer it, and
  // an endless source sends no Content-Length, so nothing downstream could size
  // it either. This is the vector that bug produced.
  checkDl('a live item', [HGH, 'live'], false);
  checkDl('a PENDING live item', [HGH, 'pending'], false);
  // 'ended' is refused too, and that is the deliberate direction to be wrong in:
  // refusing one costs a single episode, allowing one costs a download that
  // never finishes. A publisher who keeps the recording republishes it as an
  // ordinary <item>, which has no liveStatus and is accepted above.
  checkDl('an ENDED live item', [HGH, 'ended'], false);
  checkDl('an unknown live status', [HGH, 'whatever'], false);
  // Exempt: a null check is precisely what the naive version IS, so it cannot
  // get this wrong. "No URL, no button" is still a requirement worth stating.
  // The URL alone cannot save you: it ends in .mp3 and it is a real 200. The
  // status is the only signal, which is why the status test has to be total.
  checkDl('an endless stream URL with no status looks downloadable', [LIVE_STREAM], true, { alsoNaive: true });
  checkDl('...and is refused once its live status is known', [LIVE_STREAM, 'pending'], false);
  checkDl('nothing at all', [undefined], false, { alsoNaive: true });
  checkDl('a relative path', ['/ep.mp3'], false);
}

// ---------------------------------------------------------------------------
section('roomVerdict allows when it does not know');
// ---------------------------------------------------------------------------
{
  // navigator.storage.estimate() is absent on older iOS — the device this app
  // is mostly listened on. Refusing here is a button that does nothing, with no
  // explanation, on exactly the platform the feature is for. Let a real
  // QuotaExceededError be the answer instead.
  checkRoom('no estimate at all', [null, 10 * MB], 'unknown');
  checkRoom('an estimate with no quota', [{ usage: 0 }, 10 * MB], 'unknown');
  checkRoom('an estimate with a zero quota', [{ usage: 0, quota: 0 }, 10 * MB], 'unknown');
  // The feed gave no length and no Content-Length arrived. We cannot decide.
  checkRoom('an unknown size', [{ usage: 0, quota: 1000 * MB }, null], 'unknown');
  checkRoom('a zero size', [{ usage: 0, quota: 1000 * MB }, 0], 'unknown');
}

// ---------------------------------------------------------------------------
section('...and leaves headroom, because a full origin breaks more than downloads');
// ---------------------------------------------------------------------------
{
  // The must-still-work half, and it is the larger half in practice: an
  // ordinary download onto a device with room must go ahead. Headroom that
  // refused these would be worse than no headroom at all. Naturally the naive
  // version agrees about them — that is what makes them the common case rather
  // than evidence — so all four are exempt, deliberately.
  checkRoom('50 MB into a 1 GB quota', [{ usage: 0, quota: 1000 * MB }, 50 * MB], 'yes', { alsoNaive: true });
  checkRoom('50 MB beside 500 MB used', [{ usage: 500 * MB, quota: 1000 * MB }, 50 * MB], 'yes', { alsoNaive: true });
  // Over the quota outright. Exempt for the mirror reason: under-blocking here
  // is a regression too, and the arithmetic is obvious enough that the naive
  // version also refuses. The vectors below are where the two part company.
  checkRoom('600 MB into 500 MB left', [{ usage: 500 * MB, quota: 1000 * MB }, 600 * MB], 'no', { alsoNaive: true });
  // THE ONE THAT MATTERS. It fits arithmetically and must still be refused:
  // filling the origin to the brim is what makes every later localStorage write
  // fail, and this origin's localStorage holds the wallet credential and the
  // favorites baseline. The naive version says yes.
  checkRoom('a download that exactly fills the quota', [{ usage: 900 * MB, quota: 1000 * MB }, 100 * MB], 'no');
  checkRoom('a download leaving only 10 MB', [{ usage: 900 * MB, quota: 1000 * MB }, 90 * MB], 'no');
  // The headroom is a floor AND a fraction: on a small quota a flat reserve
  // would refuse everything, and on a huge one a fraction is the more honest
  // reserve. 53 MB is the real .wav above.
  checkRoom('a 53 MB track into a 200 MB quota', [{ usage: 0, quota: 200 * MB }, 53 * MB], 'yes', { alsoNaive: true });
  checkRoom('a 53 MB track into a 60 MB quota', [{ usage: 0, quota: 60 * MB }, 53 * MB], 'no');
  // The fraction's job: a flat floor alone would allow this, because 64 MB of
  // headroom against a 40 GB quota is not a reserve. Exempt because it is the
  // must-still-work direction — 5% of 40 GB still leaves room for 1 GB.
  checkRoom('1 GB into a 40 GB quota with 30 GB used', [{ usage: 30000 * MB, quota: 40000 * MB }, 1000 * MB], 'yes', { alsoNaive: true });
  // ...and the same quota with the fraction actually binding. A flat 64 MB
  // floor would say yes here; 5% of 40 GB is 2 GB, so this is refused.
  checkRoom('3 GB into a 40 GB quota with 36 GB used', [{ usage: 36000 * MB, quota: 40000 * MB }, 3000 * MB], 'no');
}

// ---------------------------------------------------------------------------
section('The document request URLs are built ONCE, because the key IS the string');
// ---------------------------------------------------------------------------
{
  // `useChapters` builds this URL to FETCH and the download builds it to CACHE,
  // and the cache is keyed by the URL — so the two agreeing character for
  // character is the whole feature. A copy on each side is the shape that broke
  // StableKraft's downloads: its proxy-first and direct-first domain lists were
  // hand-mirrored and drifted to 16 entries against 14, and the symptom was
  // "streams fine, won't download". Here the symptom would be quieter still —
  // every download silently re-fetching its chapters.
  const DOC = 'https://feed.homegrownhits.xyz/assets/chapters/149.json';
  checkDoc('a chapters document', 'chapters', [DOC], `/api/chapters?url=${encodeURIComponent(DOC)}`);
  checkDoc('no chapters url', 'chapters', [undefined], null);
  checkDoc('an empty chapters url', 'chapters', [''], null);

  const T = 'https://feed.homegrownhits.xyz/assets/transcripts/149.srt';
  // The TYPE is part of the request, so it is part of the key. Dropping it here
  // would write one cache entry and read another.
  checkDoc('a transcript with a type', 'transcript', [T, 'application/x-subrip'],
    `/api/transcript?url=${encodeURIComponent(T)}&type=${encodeURIComponent('application/x-subrip')}`);
  checkDoc('a transcript with no type', 'transcript', [T], `/api/transcript?url=${encodeURIComponent(T)}`);
  checkDoc('no transcript url', 'transcript', [undefined], null);

  // A real document URL carries its own query string, and appending to it
  // rather than encoding it would change the UPSTREAM request instead of ours —
  // the same trap `artProxyUrl` documents.
  const Q = 'https://ex.com/ch.json?token=a&b=c';
  checkDoc('a document url with its own query string is encoded whole', 'chapters', [Q],
    `/api/chapters?url=${encodeURIComponent(Q)}`);
}

// ---------------------------------------------------------------------------
section("The HLS refusal AGREES with lib/util.ts, which is the app's one answer");
// ---------------------------------------------------------------------------
{
  // download-rules.ts is import-free, so it cannot call isHlsUrl and has to
  // carry its own test. That is a second copy, and a second copy drifts. This
  // section is the guard: the two must never disagree about a URL. If it fails,
  // isHlsUrl moved — change download-rules.ts to match, not this list.
  const urls = [
    HGH, WAV, PODTRAC, SIMPLECAST,
    'https://ex.com/live/stream.m3u8',
    'https://ex.com/live/stream.m3u8?token=x',
    'https://ex.com/live/stream.m3u8#x',
    'https://ex.com/live/STREAM.M3U8',
    'https://ex.com/ep.m4a',
    // The near-misses that separate a real test from `includes('.m3u8')`.
    'https://ex.com/notes-about-m3u8-files.mp3',
    'https://ex.com/ep.mp3?next=stream.m3u8',
  ];
  let disagreed = 0;
  for (const u of urls) {
    // isDownloadable refuses HLS and nothing else about these URLs, so its
    // negation is the same question isHlsUrl answers.
    if (isDownloadable(u) === isHlsUrl(u)) {
      disagreed += 1;
      failures += 1;
      console.error(`  FAIL  download-rules.ts and isHlsUrl disagree about ${u}`);
    }
  }
  if (!disagreed) console.log(`  ok    ${urls.length} URL(s), and the two copies agree on every one`);
}

// ---------------------------------------------------------------------------
section('A download plays back under the id it was LISTED under — a money fact');
// ---------------------------------------------------------------------------
{
  // Measured 2026-09-19 against Podcast Index through /api/feed?id=6611624:
  // Homegrown Hits episode 149, which carries TWELVE <podcast:valueTimeSplit>s.
  // `/api/value-splits?feedId=6611624&episodeId=59919993147` answers all twelve
  // (the first is "Wim Wenders Wins"); with `episodeId=6611624` — what the old
  // rebuild sent, the FEED id — it answers 404, and every song window streamed
  // to the host while the boostagram named the feed as the item.
  const ep149 = {
    key: HGH,
    enclosureUrl: HGH,
    sizeBytes: 1,
    createdAt: 0,
    itemGuid: 'f28fe4ce-f2fe-4abb-ac7d-af4e0a902828',
    feedGuid: 'ac746d09-7c3b-5bcd-b28a-f12d6456ca8f',
    feedId: 6611624,
    title: 'Homegrown Hits - Episode 149',
  };
  const check = (label, record, expected) => {
    compare(label, downloadEpisodeId(record), expected);
    vectors.push({ label, kind: 'episodeId', args: [record] });
  };
  check('a record that kept its Podcast Index id plays under it', { ...ep149, episodeId: 59919993147 }, 59919993147);
  // An RSS-only episode is listed under `-fnvHash(guid)` (lib/pi.ts), and a
  // record keeps whatever it was listed under — negative included.
  check('a record that kept an RSS-derived id plays under it', { ...ep149, episodeId: -397494413 }, -397494413);
  // Written in the days #389 was live, before `episodeId` existed. It falls back
  // to the RSS path's id for the same item, never to the feed id.
  check('a legacy record falls back to -fnvHash(guid), not the feed id', ep149, -397494413);
  // `<guid></guid>` parses to '' — `??` would hash '' and give every such
  // episode of every feed ONE id, sharing a split cache entry.
  check('an empty guid falls through to the enclosure URL', { ...ep149, itemGuid: '' }, -65730405);
  check('an id of 0 is not an id', { ...ep149, episodeId: 0 }, -397494413);
}

// ---------------------------------------------------------------------------
section('A playlist is never the parent of the track it lists');
// ---------------------------------------------------------------------------
{
  // Found by the agent that built DOWNLOAD PLAYLIST (#882): a row's own
  // DOWNLOAD — the ⋯ menu's tile, the fullscreen player's — hands `download()`
  // the list's show, and on a `musicL` page that is the playlist. The old rule
  // (`naiveParent` below) took the playlist's guid for a track that names none,
  // and called the playlist its parent, so its title, cover and `musicl` went
  // onto the record too. `/downloads` rebuilds the episode with
  // `podcastGuid: record.feedGuid`, so the payee is asked under that guid.
  //
  // The guids are the wire's. Lightning Thrashes 001–060
  // (`/api/playlist` on production, 2026-12-10): the playlist is 287e27fa-…,
  // id 7072339, medium `musicl`; its first track lives in album c73b1a23-….
  // `/api/item-value` for that track under the PLAYLIST's guid answered
  // `{ read: true, value: null }`; under the album's, three recipients.
  // Homegrown Hits (ac746d09-…) is the ordinary feed whose rows name no guid.
  const PLAYLIST = { podcastGuid: '287e27fa-adc5-4762-956f-0282bba5ed77', medium: 'musicl' };
  const ALBUM = 'c73b1a23-1c28-5edb-94c3-10d1745d0877';
  const HGH = 'ac746d09-7c3b-5bcd-b28a-f12d6456ca8f';
  const check = (label, episode, podcast, expected, opts = {}) => {
    compare(label, downloadParentFeed(episode, podcast), expected);
    vectors.push({ label, kind: 'parent', args: [episode, podcast], alsoNaive: !!opts.alsoNaive });
  };
  // The bug.
  check('a playlist track that names no feed keeps no guid, never the playlist\'s',
    {}, PLAYLIST, { feedGuid: undefined, containerIsParent: false });
  // Podcast Index spells the tag `musicL`; the RSS parsers lowercase it.
  check('the medium test ignores case', {}, { ...PLAYLIST, medium: 'musicL' },
    { feedGuid: undefined, containerIsParent: false });
  check('every list medium refuses, not only musicl', {}, { ...PLAYLIST, medium: 'podcastL' },
    { feedGuid: undefined, containerIsParent: false });
  // `payableValue`'s rule: the medium refuses outright, so even an item that
  // names the list feed itself keeps that guid without the list's title, cover
  // and medium. Unknown medium keeps the file (`deletesAfterPlay`).
  check('a list feed lends no title, cover or medium even to an item that names it',
    { podcastGuid: PLAYLIST.podcastGuid }, PLAYLIST, { feedGuid: PLAYLIST.podcastGuid, containerIsParent: false });
  // The must-still-work half — over-refusing loses a feed nobody can recover.
  check('a playlist track that names its album keeps it', { podcastGuid: ALBUM }, PLAYLIST,
    { feedGuid: ALBUM, containerIsParent: false }, { alsoNaive: true });
  check('an album track with no guid still takes the album\'s, and the album is its parent',
    {}, { podcastGuid: ALBUM, medium: 'music' }, { feedGuid: ALBUM, containerIsParent: true }, { alsoNaive: true });
  check('a feed that declares no medium (the spec\'s podcast) still parents its episodes',
    {}, { podcastGuid: HGH }, { feedGuid: HGH, containerIsParent: true }, { alsoNaive: true });
  check('guids that disagree on an ordinary feed: the item\'s own, not the parent',
    { podcastGuid: ALBUM }, { podcastGuid: HGH, medium: 'podcast' }, { feedGuid: ALBUM, containerIsParent: false }, { alsoNaive: true });
  // DOWNLOAD PLAYLIST (#882) hands no show at all.
  check('no show handed: the track\'s own guid, never a parent', { podcastGuid: ALBUM }, null,
    { feedGuid: ALBUM, containerIsParent: false }, { alsoNaive: true });
  check('no show and no guid: no feed', {}, null, { feedGuid: undefined, containerIsParent: false }, { alsoNaive: true });
  // A playlist Podcast Index does not hold carries no guid (`previewPodcastFromChannel`).
  check('a playlist with no guid has none to lend', {}, { medium: 'musicl' },
    { feedGuid: undefined, containerIsParent: false }, { alsoNaive: true });
}

// ---------------------------------------------------------------------------
section('A list feed\'s id is never the id of what it lists');
// ---------------------------------------------------------------------------
{
  // Measured on production 2026-12-10: 66 of the 67 rows `/api/playlist` sent
  // for Lightning Thrashes 001–060 (id 7072339, medium `musicl`) carried
  // `feedId: 7072339`, the PLAYLIST's. The route stamped its own id on every
  // row it built itself (the playlist database rows and the placeholders),
  // because nothing there knows a track's Podcast Index id. Those rows reached
  // downloads, the queue, play history and CDN-cached pages, so SHOW on
  // `/downloads` opened the playlist and a boostagram from there or from the
  // queue named it in `feedID`. The row ids below are `playlistRowId`, the id
  // only that route builds; the 1 row Podcast Index resolved has its own.
  const PL = { id: 7072339, podcastGuid: '287e27fa-adc5-4762-956f-0282bba5ed77', medium: 'musicl' };
  const ALBUM = 'c73b1a23-1c28-5edb-94c3-10d1745d0877';
  const ITEM = 'b1f0e9f3-1d0c-4c2e-9d65-3a4c1f9e7a01';
  const DB_ROW = { id: playlistRowId(ALBUM, ITEM), guid: ITEM, podcastGuid: ALBUM, feedId: PL.id };
  const PI_ROW = { id: 41872391, guid: ITEM, podcastGuid: ALBUM, feedId: 6589127 };
  const own = (label, episode, container, expected, opts = {}) => {
    compare(label, ownFeedId(episode, container), expected);
    vectors.push({ label, kind: 'ownFeed', args: [episode, container], alsoNaive: !!opts.alsoNaive });
  };
  own('a playlist-database row that carries the playlist\'s id keeps none (the bug)', DB_ROW, PL, 0);
  own('...and none with no container handed in (a queue entry, a cached page)', DB_ROW, undefined, 0);
  own('a row that names the playlist\'s id on a playlist page keeps none, whatever its row id',
    { ...PI_ROW, feedId: PL.id }, PL, 0);
  own('a row naming a container\'s id under a DIFFERENT feed guid keeps none',
    { ...PI_ROW, feedId: 920 }, { id: 920, podcastGuid: 'ac746d09-7c3b-5bcd-b28a-f12d6456ca8f', medium: 'music' }, 0);
  own('an id that is no id is 0, never a guess', { ...PI_ROW, feedId: -1001 }, null, 0);
  // The must-still-work half — over-refusing costs SHOW and `feedID` on every
  // ordinary feed.
  own('the row Podcast Index resolved keeps its own id on the playlist page', PI_ROW, PL, 6589127, { alsoNaive: true });
  own('an album row keeps the album\'s id', PI_ROW, { id: 6589127, podcastGuid: ALBUM, medium: 'music' }, 6589127, { alsoNaive: true });
  own('a row PI lists with no guid on an album keeps the album\'s id (a feed with no guid still parents)',
    { id: 41872391, guid: ITEM, feedId: 6589127 }, { id: 6589127, podcastGuid: ALBUM, medium: 'music' }, 6589127, { alsoNaive: true });
  own('a feed that declares neither guid nor medium still parents its episodes',
    { id: 41872391, guid: ITEM, feedId: 6589127 }, { id: 6589127 }, 6589127, { alsoNaive: true });

  // A DOWNLOAD record saved before the fix still names the playlist. Read-time
  // fallback, no migration: every record keeps `episodeId` (#421).
  const rec = { key: 'k', enclosureUrl: 'https://op3.dev/e/x.mp3', itemGuid: ITEM, feedGuid: ALBUM };
  const dl = (label, r, expected, opts = {}) => {
    compare(label, downloadFeedId(r), expected);
    vectors.push({ label, kind: 'dlFeed', args: [r], alsoNaive: !!opts.alsoNaive });
  };
  dl('a download of a playlist-database row saved with the playlist\'s id reads as not known',
    { ...rec, episodeId: DB_ROW.id, feedId: PL.id }, 0);
  dl('a download saved after the fix carries no feed id and reads as not known',
    { ...rec, episodeId: DB_ROW.id }, 0, { alsoNaive: true });
  dl('a download of a Podcast Index row keeps its own feed id',
    { ...rec, episodeId: PI_ROW.id, feedId: PI_ROW.feedId }, 6589127, { alsoNaive: true });

  // The boostagram's `feedID`. On a playlist page the show IS the playlist on
  // purpose (primary fields = where the listener was, remote_* = the track).
  const bf = (label, podcast, episode, expected, opts = {}) => {
    compare(label, boostFeedId(podcast, episode) ?? null, expected);
    vectors.push({ label, kind: 'boostFeed', args: [podcast, episode], alsoNaive: !!opts.alsoNaive });
  };
  // `/downloads` rebuilds the show from the record (`dbRowToPodcast`); before
  // the fix that was the playlist's id beside the album's guid and title.
  bf('a show whose own id is not known sends no feedID, never 0', { id: 0, podcastGuid: ALBUM }, DB_ROW, null);
  // A queue or history entry saved before the fix: `ownShowOf` built the album
  // under the row's id, which was the playlist's.
  bf('a show rebuilt from a legacy playlist row sends no feedID',
    { id: PL.id, podcastGuid: ALBUM, title: 'Album', medium: 'music' }, DB_ROW, null);
  bf('a boost from the playlist page names the playlist (listening context, by design)', PL, DB_ROW, 7072339, { alsoNaive: true });
  bf('an album boost names the album', { id: 6589127, podcastGuid: ALBUM, medium: 'music' }, PI_ROW, 6589127, { alsoNaive: true });
  bf('a show boost with no episode names the show', { id: 6589127, podcastGuid: ALBUM }, undefined, 6589127, { alsoNaive: true });
  // A not-in-PI feed's synthetic id went out before this change and still does.
  bf('a preview feed\'s synthetic id is unchanged', { id: -1001 }, { id: -5, guid: 'g', feedId: -1001 }, -1001, { alsoNaive: true });

  // What a heart, a like and "+ PLAYLIST" publish. kind:10333 has no undo.
  const fav = (label, episode, podcast, expected, opts = {}) => {
    compare(label, favoriteIdsFor(episode, podcast), expected);
    vectors.push({ label, kind: 'favIds', args: [episode, podcast], alsoNaive: !!opts.alsoNaive });
  };
  // The bug, Bug 1: a track that names no feed took the PLAYLIST's guid, the
  // playlist was its "parent", and its URL, title, cover and musicl went too.
  fav('a playlist track that names no feed has no heart, never the playlist\'s guid',
    { id: 41872391, guid: ITEM, feedId: 6589127 }, PL, null);
  fav('the same for podcastL', { id: 41872391, guid: ITEM, feedId: 6589127 }, { ...PL, medium: 'podcastL' }, null);
  fav('a playlist-database row favorites its album, with no feed id rather than the playlist\'s',
    DB_ROW, PL, { itemGuid: ITEM, feedGuid: ALBUM, feedId: undefined, containerIsParent: false });
  // Must still work.
  fav('a resolved playlist track favorites its own album and id', PI_ROW, PL,
    { itemGuid: ITEM, feedGuid: ALBUM, feedId: 6589127, containerIsParent: false }, { alsoNaive: true });
  fav('an album track with no guid takes the album\'s, and the album is its parent',
    { id: 41872391, guid: ITEM, feedId: 6589127 }, { id: 6589127, podcastGuid: ALBUM, medium: 'music' },
    { itemGuid: ITEM, feedGuid: ALBUM, feedId: 6589127, containerIsParent: true }, { alsoNaive: true });
  fav('an empty podcastGuid is no guid: the album\'s is taken',
    { id: 41872391, guid: ITEM, feedId: 6589127, podcastGuid: '' }, { id: 6589127, podcastGuid: ALBUM, medium: 'music' },
    { itemGuid: ITEM, feedGuid: ALBUM, feedId: 6589127, containerIsParent: true }, { alsoNaive: true });
  fav('no item guid, no heart', { id: 1, feedId: 6589127, podcastGuid: ALBUM }, null, null, { alsoNaive: true });
}

// ---------------------------------------------------------------------------
section('A new item favorite records its parent feed\'s medium, never another feed\'s');
// ---------------------------------------------------------------------------
{
  // The bug (Chad, 2026-11-26, roadmap "Favorites with no medium"): a song
  // hearted from a time-split track list saved no medium when the host wrote
  // none on `remoteItem` (none of 3,461 measured markers has one), so it sat
  // under MEDIUM UNKNOWN and SHUFFLE skipped it. The split already carries the
  // remote feed's own medium (`feedMedium`). kind:10333 has no undo, so the
  // other half matters as much: a medium that describes ANOTHER feed (a
  // publisher, a playlist) must never be written onto a track.
  const ALBUM = 'a53d97a2-21a9-5850-957f-20e6e1f1817b';
  const ITEM = 'e5fd3601-e1c7-4bc8-a652-7b050f322802';
  const PUB = '11111111-2222-4333-8444-555555555555';
  const im = (label, medium, expected, opts = {}) => {
    compare(label, itemFavoriteMedium(medium) ?? null, expected);
    vectors.push({ label, kind: 'itemMedium', args: [medium], alsoNaive: !!opts.alsoNaive });
  };
  im('a publisher feed is never an item\'s parent', 'publisher', null);
  im('a list feed is never an item\'s parent', 'musicL', null);
  im('any case of a list medium', 'PODCASTL', null);
  im('music stays music', 'music', 'music', { alsoNaive: true });
  im('podcast stays podcast', 'podcast', 'podcast', { alsoNaive: true });
  im('absent stays absent, never a default', undefined, null, { alsoNaive: true });

  const tm = (label, split, expected, opts = {}) => {
    compare(label, trackFavoriteMedium(split) ?? null, expected);
    vectors.push({ label, kind: 'trackMedium', args: [split], alsoNaive: !!opts.alsoNaive });
  };
  tm('no host medium: the remote feed\'s own medium is recorded',
    { remoteItem: { feedGuid: ALBUM, itemGuid: ITEM }, feedMedium: 'music' }, 'music');
  tm('the same when resolution confirmed the same feed',
    { remoteItem: { feedGuid: ALBUM, itemGuid: ITEM }, feedMedium: 'music', parentFeedGuid: ALBUM }, 'music');
  tm('after a publisher walk the lookup describes the PUBLISHER: nothing is recorded',
    { remoteItem: { feedGuid: PUB, itemGuid: ITEM }, feedMedium: 'publisher', parentFeedGuid: ALBUM }, null, { alsoNaive: true });
  tm('after a publisher walk even a non-publisher lookup is the wrong feed\'s',
    { remoteItem: { feedGuid: PUB, itemGuid: ITEM }, feedMedium: 'music', parentFeedGuid: ALBUM }, null, { alsoNaive: true });
  tm('a host that declared publisher on the track is not published',
    { remoteItem: { feedGuid: PUB, itemGuid: ITEM, medium: 'publisher' }, parentFeedGuid: ALBUM }, null);
  tm('an unresolvable parent (null) records nothing',
    { remoteItem: { feedGuid: PUB, itemGuid: ITEM }, feedMedium: 'music', parentFeedGuid: null }, null, { alsoNaive: true });
  // Must still work: the host's declaration wins, exactly as before.
  tm('the host\'s declaration wins over the lookup',
    { remoteItem: { feedGuid: ALBUM, itemGuid: ITEM, medium: 'music' }, feedMedium: 'podcast' }, 'music', { alsoNaive: true });
  tm('no host medium and no lookup: unknown',
    { remoteItem: { feedGuid: ALBUM, itemGuid: ITEM } }, null, { alsoNaive: true });
}

// ---------------------------------------------------------------------------
section('Delete after playing keeps a file whose medium is not known');
// ---------------------------------------------------------------------------
{
  // Asked for in issue #460. The record's `feedMedium` is the only witness:
  // `/downloads` rebuilds the show from the record with no medium, so a
  // missing value read as the spec's default `podcast` deletes a downloaded
  // album one track at a time as it plays. Unknown must KEEP.
  const check = (label, medium, expected, opts = {}) => {
    compare(label, deletesAfterPlay(medium), expected);
    vectors.push({ label, kind: 'delAfter', args: [medium], alsoNaive: !!opts.alsoNaive });
  };
  check('a record from before feedMedium existed is kept', undefined, false);
  check('a null medium is kept', null, false);
  // The must-still-work half: a known medium decides it either way.
  check("a feed that declared no medium ('') is a podcast, and goes", '', true, { alsoNaive: true });
  check("'podcast' goes", 'podcast', true, { alsoNaive: true });
  check("an album ('music') is kept", 'music', false, { alsoNaive: true });
  check("a playlist ('musicL') is kept", 'musicL', false, { alsoNaive: true });
  check("'Music', any case, is kept", 'Music', false, { alsoNaive: true });
}

// ---------------------------------------------------------------------------
section('The proxy URL survives an enclosure that has its own query string');
// ---------------------------------------------------------------------------
{
  // The whole point. An enclosure routinely carries parameters — the Simplecast
  // vector above has three — so appending it raw would hand the FEED AUTHOR
  // control of our route's query string, and `searchParams.get('url')` would
  // then read only as far as their first `&`. Every vector here fails against
  // that naive version except the one with nothing to encode.
  checkProxy('a plain enclosure', [HGH], `/api/audio?url=${encodeURIComponent(HGH)}`);
  checkProxy('the URL from the iPhone report', ['https://mmmusic.show/podcast/155th_edition/MMMusic_155_final.mp3'],
    '/api/audio?url=https%3A%2F%2Fmmmusic.show%2Fpodcast%2F155th_edition%2FMMMusic_155_final.mp3');
  checkProxy('an enclosure with its own query string keeps every parameter',
    [SIMPLECAST], `/api/audio?url=${encodeURIComponent(SIMPLECAST)}`);
  // Read it back the way the route does, which is the assertion that matters:
  // the round trip must return the URL byte for byte.
  for (const [name, u] of [['simplecast', SIMPLECAST], ['podtrac', PODTRAC], ['a wav', WAV]]) {
    const parsed = new URL(proxiedAudioUrl(u), 'https://boostmebitch.com').searchParams.get('url');
    compare(`the route reads ${name} back byte for byte`, parsed, u);
  }
  // An `&` in the feed's URL is the exact byte that splits our own parameters.
  const HOSTILE = 'https://h.example/a.mp3?x=1&url=https://evil.example/b.mp3';
  compare('a feed cannot smuggle a second url parameter',
    new URL(proxiedAudioUrl(HOSTILE), 'https://boostmebitch.com').searchParams.get('url'), HOSTILE);
}

// ---------------------------------------------------------------------------
section('A blocked host and a dead network are told apart, and named');
// ---------------------------------------------------------------------------
{
  // Reported from an iPhone on 2026-09-20. `mmmusic.show` serves a 90 MB
  // audio/mpeg off Apache with NO `Access-Control-Allow-Origin`, so the show
  // streamed while its DOWNLOAD chip read "Could not reach mmmusic.show" — the
  // one cause that was not true. `reachable` comes from a `no-cors` HEAD, which
  // resolves for any answer the server made and rejects only when the device
  // could not get there.
  //
  // The naive version is the wording that shipped: one sentence for both, so
  // EVERY vector here fails against it except by accident. None is exempt —
  // there is no input where blaming the network is still the right answer.
  checkMsg('a host that answers but sends no CORS header names its own policy',
    ['mmmusic.show', true],
    'mmmusic.show does not let other apps save its audio. You can still play and boost this episode.');
  checkMsg('a host that never answered is a connection problem',
    ['mmmusic.show', false],
    'No connection — this device could not reach mmmusic.show.');
  // The two branches must not collapse into one string: that is the whole bug.
  compare('the two causes never produce the same sentence',
    downloadFailureMessage('x.example', true) !== downloadFailureMessage('x.example', false), true);
  // Neither says "try again". A CORS policy does not change on a retry, and a
  // button that invites a repeat of something that cannot work teaches the
  // listener to distrust it.
  compare('neither message invites a retry',
    [true, false].some((r) => /try again|retry/i.test(downloadFailureMessage('h', r))), false);
  // An empty host must still read as a sentence rather than a double space.
  checkMsg('an unparseable host still reads as English',
    ['', true],
    'this host does not let other apps save its audio. You can still play and boost this episode.');
  checkMsg('...and offline too', ['', false], 'No connection — this device could not reach this host.');
}

// ---------------------------------------------------------------------------
section('DOWNLOAD ALBUM states the spend the press will make, and nothing else');
// ---------------------------------------------------------------------------
{
  // From the WIRE: Tinderbox by Nate Johnivan (podcast:guid
  // 537df90e-0cc4-535b-84d0-dcb3ca87f1f8), the album the feature was asked for
  // on, read through /api/feed on 2026-09-22 — 14 tracks, 43,051,087 bytes, the
  // first on CloudFront directly and the rest behind op3.dev. Three of them are
  // enough to make every rule below visible.
  const T1 = { url: 'https://d12wklypp119aj.cloudfront.net/track/eeb873c6-3c82-4c2e-ac8c-9cd3368f446e', bytes: 5549180 };
  const T2 = { url: 'https://op3.dev/e,pg=537df90e-0cc4-535b-84d0-dcb3ca87f1f8/https://d12wklypp119aj.cloudfront.net/track/time', bytes: 1858990 };
  const T3 = { url: 'https://op3.dev/e,pg=537df90e-0cc4-535b-84d0-dcb3ca87f1f8/https://d12wklypp119aj.cloudfront.net/track/bad-people', bytes: 2113539 };
  const fresh = (t) => ({ ...t, state: 'none' });

  // Exempt: nothing on the device, every size stated, no duplicates — the one
  // album where "fetch everything, add up every length" is right. It is the
  // must-still-work half: a plan that refused the ordinary case would be worse
  // than no plan.
  checkAlbum('a fresh album: every track, and the sum of their sizes',
    [fresh(T1), fresh(T2), fresh(T3)],
    { fetch: [0, 1, 2], knownBytes: 9521709, unknownSize: 0, done: 0, active: 0, total: 3 },
    { alsoNaive: true });

  // The second press on a half-downloaded album. Counting the finished track
  // would state 5.5 MB the press will never spend.
  checkAlbum('a track already on the device is neither fetched nor charged',
    [{ ...T1, state: 'done' }, fresh(T2), fresh(T3)],
    { fetch: [1, 2], knownBytes: 3972529, unknownSize: 0, done: 1, active: 0, total: 3 });

  // Pressed while its own row's download is still running.
  checkAlbum('a track downloading right now is not queued a second time',
    [fresh(T1), { ...T2, state: 'active' }, fresh(T3)],
    { fetch: [0, 2], knownBytes: 7662719, unknownSize: 0, done: 0, active: 1, total: 3 });

  // `download()` refuses a second copy by key, so a feed that lists one file
  // twice would be charged twice and fetched once.
  checkAlbum('the same URL listed twice is ONE file',
    [fresh(T1), fresh(T2), fresh(T1)],
    { fetch: [0, 1], knownBytes: 7408170, unknownSize: 0, done: 0, active: 0, total: 2 });

  // Same file under `downloadKey`, which upgrades http. The album and the
  // single-track button must agree about what counts as one file.
  checkAlbum('an http URL and its https twin are one file, by downloadKey',
    [fresh(T1), fresh({ ...T1, url: T1.url.replace('https:', 'http:') })],
    { fetch: [0], knownBytes: 5549180, unknownSize: 0, done: 0, active: 0, total: 1 });

  // The single-track rule: "0 MB" beside a real file is worse than silence, and
  // a sum that treats a missing size as nothing understates the spend by
  // exactly the tracks nobody measured.
  checkAlbum('an absent, 0, NaN or negative size is UNKNOWN, never zero',
    [fresh(T1), fresh({ url: `${T2.url}?a` }), fresh({ url: `${T2.url}?b`, bytes: 0 }),
      fresh({ url: `${T2.url}?c`, bytes: Number.NaN }), fresh({ url: `${T2.url}?d`, bytes: -1 })],
    { fetch: [0, 1, 2, 3, 4], knownBytes: 5549180, unknownSize: 4, done: 0, active: 0, total: 5 });

  // `isDownloadable` is the one answer, so a row and its album cannot disagree.
  checkAlbum('a live item and an HLS manifest are not part of the album',
    [fresh(T1), { url: LIVE_STREAM, liveStatus: 'pending', state: 'none' },
      { url: 'https://cdn.example.com/show/stream.m3u8', state: 'none' }, fresh(T3)],
    { fetch: [0, 3], knownBytes: 7662719, unknownSize: 0, done: 0, active: 0, total: 2 });

  checkAlbum('an album with nothing downloadable plans nothing',
    [{ url: '', state: 'none' }, { url: null, state: 'none' }, { url: 'data:audio/mpeg;base64,AAAA', state: 'none' }],
    { fetch: [], knownBytes: 0, unknownSize: 0, done: 0, active: 0, total: 0 });

  checkAlbum('a whole album already on the device plans nothing to fetch',
    [{ ...T1, state: 'done' }, { ...T2, state: 'done' }],
    { fetch: [], knownBytes: 0, unknownSize: 0, done: 2, active: 0, total: 2 });
}

// ---------------------------------------------------------------------------
section('/downloads groups a show\'s downloads into ONE entry, and nothing else');
// ---------------------------------------------------------------------------
{
  // From the device: the first DOWNLOAD ALBUM on Tinderbox left fourteen rows,
  // newest first, each reading "Tinderbox". The keys here are shortened; what
  // matters is the feed each names and the order each was taken in.
  const TB = '537df90e-0cc4-535b-84d0-dcb3ca87f1f8';
  const tb = (key, createdAt) => ({ key, feedGuid: TB, feedId: 6422170, createdAt });
  const other = (key, createdAt, feedGuid) => ({ key, feedGuid, createdAt });

  checkGroups('an album is ONE entry, its tracks in the order they were taken',
    // As `listDownloads` hands them over: newest first.
    [tb('creatives', 1400), tb('density', 1300), tb('time', 1100), tb('analysis', 1000)],
    [{ [`guid:${TB}`]: ['analysis', 'time', 'density', 'creatives'] }]);

  checkGroups('a show with ONE download stays a plain row',
    [tb('time', 1100), other('ep-9', 1050, 'podcast-a')],
    ['time', 'ep-9']);

  // The obvious version groups by `r.feedGuid`, and every record without one
  // lands in a single bucket keyed `undefined`.
  checkGroups('downloads that name no show are never lumped together',
    [{ key: 'orphan-a', createdAt: 30 }, { key: 'orphan-b', createdAt: 20 }, { key: 'orphan-c', createdAt: 10, feedId: 0 }],
    ['orphan-a', 'orphan-b', 'orphan-c']);

  checkGroups('a record with no guid still groups by its feed id',
    [{ key: 'old-2', feedId: 77, createdAt: 20 }, { key: 'old-1', feedId: 77, createdAt: 10 }],
    [{ 'id:77': ['old-1', 'old-2'] }]);

  // The page stays newest first: a show sits where its NEWEST download would.
  checkGroups('a show is placed by its newest download, among the rows',
    [other('fresh', 500, 'podcast-b'), tb('time', 400), other('mid', 300, 'podcast-c'), tb('analysis', 100)],
    ['fresh', { [`guid:${TB}`]: ['analysis', 'time'] }, 'mid']);

  checkGroups('two shows stay two entries',
    [other('b2', 40, 'show-b'), other('a2', 30, 'show-a'), other('b1', 20, 'show-b'), other('a1', 10, 'show-a')],
    [{ 'guid:show-b': ['b1', 'b2'] }, { 'guid:show-a': ['a1', 'a2'] }]);

  // Same millisecond — which DOWNLOAD ALBUM on a fast connection can produce.
  // Without a tiebreak the order would depend on the order IndexedDB answered.
  checkGroups('a tie is broken by the key, so the page never reorders itself',
    [tb('zeta', 100), tb('alpha', 100)],
    [{ [`guid:${TB}`]: ['alpha', 'zeta'] }]);

  checkGroups('an empty library is an empty list',
    [], [],
    // Exempt: the one input every version of this gets right.
    { alsoNaive: true });
}

// ---------------------------------------------------------------------------
section('DOWNLOAD + QUEUE ALL works on the rows it can finish, and charges only what it fetches');
// ---------------------------------------------------------------------------
{
  // #793, from the installed Buddy app on Android: one press on Favorites ›
  // NEW EPISODES that downloads, queues and removes every row left. Its cost is
  // `albumPlan`'s, so the album's four rules hold here by the same code; these
  // vectors pin what is NEW — which rows the press walks, in what order. The
  // URLs are the wire ones above; the sizes stand in for each feed's
  // `<enclosure length>`, which is a hint either way.
  const row = (guid, url, bytes, state = 'none', extra = {}) => ({ guid, url, bytes, state, ...extra });

  // Exempt: every row has a guid, a file and a size, and none is on the device
  // — the one list where "every row, and the sum of every size" is right.
  checkBatch('three fresh rows: all three, in list order, and their sum',
    [row('g-hgh', HGH, 162000000), row('g-pod', PODTRAC, 54000000), row('g-wav', WAV, 88000000)],
    { fetch: [0, 1, 2], knownBytes: 304000000, unknownSize: 0, done: 0, active: 0, total: 3, rows: [0, 1, 2] },
    { alsoNaive: true });

  // The press loads the feed's own episode BY guid (the money rule: Podcast
  // Index's record has no value block). A row with none can never be queued,
  // so working on it would download a file nothing will play from the queue.
  checkBatch('a row with no guid is neither worked on nor charged',
    [row('g-hgh', HGH, 162000000), row('', PODTRAC, 54000000), row(null, WAV, 88000000)],
    { fetch: [0], knownBytes: 162000000, unknownSize: 0, done: 0, active: 0, total: 1, rows: [0] });

  // Already on the device: it costs nothing, but it still goes to the queue and
  // leaves the list — so it is IN `rows` and OUT of `fetch`.
  checkBatch('a downloaded row is worked on, and costs nothing',
    [row('g-hgh', HGH, 162000000, 'done'), row('g-pod', PODTRAC, 54000000)],
    { fetch: [1], knownBytes: 54000000, unknownSize: 0, done: 1, active: 0, total: 2, rows: [0, 1] });

  // Its own ↓ was pressed first: the press waits for THAT download
  // (`DownloadManager.download` returns the one in flight) and fetches nothing.
  checkBatch('a row already downloading is worked on, and costs nothing',
    [row('g-hgh', HGH, 162000000, 'active'), row('g-pod', PODTRAC, 54000000)],
    { fetch: [1], knownBytes: 54000000, unknownSize: 0, done: 0, active: 1, total: 2, rows: [0, 1] });

  checkBatch('a live item and an HLS manifest are left on the list',
    [row('g-live', LIVE_STREAM, 0, 'none', { liveStatus: 'live' }), row('g-hls', 'https://ex.com/live/index.m3u8', 0), row('g-pod', PODTRAC, 54000000)],
    { fetch: [2], knownBytes: 54000000, unknownSize: 0, done: 0, active: 0, total: 1, rows: [2] });

  checkBatch('a size no feed states is unknown, never zero',
    [row('g-hgh', HGH, 0), row('g-pod', PODTRAC, 54000000)],
    { fetch: [0, 1], knownBytes: 54000000, unknownSize: 1, done: 0, active: 0, total: 2, rows: [0, 1] });
}

// ---------------------------------------------------------------------------
section('DOWNLOAD + QUEUE ALL removes a row only when its episode is on the device AND queued');
// ---------------------------------------------------------------------------
{
  // The row is the listener's own to-do list, and its mark has already moved
  // past it: a row removed early is an episode that is neither downloaded nor
  // queued, and that nothing will ever show again. The naive version below runs
  // the three steps in order and removes at the end.
  const f = (over = {}) => ({
    loaded: true, stored: false, queued: false, queueFull: false, room: 'yes',
    downloadTried: false, enqueueTried: false, ...over,
  });

  // The must-still-work half: the ordinary path, step by step.
  checkStep('a fresh row is downloaded first', f(), 'download', { alsoNaive: true });
  checkStep('a stored row goes to the queue', f({ stored: true, downloadTried: true }), 'enqueue', { alsoNaive: true });
  checkStep('stored and queued: the row leaves the list', f({ stored: true, queued: true }), 'remove', { alsoNaive: true });
  checkStep('a size the device cannot judge does not refuse', f({ room: 'unknown' }), 'download', { alsoNaive: true });
  // "In the queue" is half of what was asked: queued by hand, it is still
  // downloaded before its row goes, and a full queue does not matter to it.
  checkStep('queued by hand but not stored: download it', f({ queued: true }), 'download', { alsoNaive: true });
  checkStep('queued, not stored, queue full: still download it', f({ queued: true, queueFull: true }), 'download', { alsoNaive: true });

  // A failure keeps the row.
  checkStep('a download that did not end stored keeps the row', f({ downloadTried: true }), 'leave-download-failed');
  checkStep('...also when it was already queued by hand', f({ downloadTried: true, queued: true }), 'leave-download-failed');
  checkStep('a feed that did not answer keeps the row', f({ loaded: false }), 'leave-not-loaded');
  checkStep('an add the queue refused keeps the row', f({ stored: true, enqueueTried: true }), 'leave-not-queued');

  // No data for an episode the queue cannot take, and one stop for no room.
  checkStep('a full queue stops BEFORE the download', f({ queueFull: true }), 'stop-queue-full');
  checkStep('a full queue stops a stored row too, without removing it', f({ stored: true, queueFull: true }), 'stop-queue-full');
  checkStep('an add refused because the queue filled is a stop, not a fault', f({ stored: true, queueFull: true, enqueueTried: true }), 'stop-queue-full');
  checkStep('no room stops the press once', f({ room: 'no' }), 'stop-no-room');
}

// ---------------------------------------------------------------------------
section('Every vector above is replayed against the obvious wrong version');
// ---------------------------------------------------------------------------
{
  // What someone writes when the key looks like string tidying: trim it, ship
  // it. Right on the four URLs that were already canonical, wrong on every one
  // that is not — and it never returns null, so `undefined` becomes the string
  // "undefined" and a data: URL becomes a key.
  const naiveKey = (raw) => String(raw ?? '').trim();

  // What someone writes when the refusal looks like a null check.
  const naiveDl = (url) => !!url;

  // What someone writes when the quota looks like arithmetic: subtract and
  // compare. It says yes to a download that fills the origin to the last byte,
  // and no to every download on a device that cannot estimate.
  const naiveRoom = (est, bytes) =>
    est && est.quota && est.usage + bytes <= est.quota ? 'yes' : 'no';

  // What someone writes inline at one of the two call sites: concatenate, don't
  // encode, and don't handle an absent URL. It differs on the query-string case
  // and returns the string "undefined" for a missing document.
  const naiveDoc = (url, type) =>
    type ? `/api/transcript?url=${url}&type=${type}` : `/api/chapters?url=${url}`;

  // What `dbRowToEpisode` shipped with in #389: "nothing keys off `id` except
  // React", so the feed id will do.
  const naiveEpisodeId = (r) => r.feedId ?? 0;
  // The rule that shipped: the show's guid for a track that names none, and the
  // show is the parent whenever the guids then agree — a playlist included.
  const naiveParent = (episode, podcast) => {
    const feedGuid = episode.podcastGuid ?? podcast?.podcastGuid;
    return { feedGuid, containerIsParent: !!podcast?.podcastGuid && podcast.podcastGuid === feedGuid };
  };
  // What every caller read until 2026-12-10: the row's `feedId`, whoever
  // stamped it — the downloads write, the heart's favorite, `ownShowOf`.
  const naiveOwnFeed = (episode) => episode.feedId;
  // `/downloads` read the record's id as stored (`dbRowToEpisode`/`dbRowToPodcast`).
  const naiveDlFeed = (r) => r.feedId ?? 0;
  // Every boostagram builder: `feedID: podcast.id`.
  const naiveBoostFeed = (podcast) => podcast.id;
  // `<FavEpisodeHeart>`, `targetFromEpisode` and `<EpisodeLikeButton>` until
  // 2026-12-10: the container's guid for a track that names none, playlist or not.
  const naiveFavIds = (episode, podcast) => {
    const feedGuid = episode.podcastGuid || podcast?.podcastGuid;
    if (!episode.guid || !feedGuid) return null;
    return {
      itemGuid: episode.guid, feedGuid, feedId: episode.feedId,
      containerIsParent: !!podcast?.podcastGuid && podcast.podcastGuid === feedGuid,
    };
  };
  // What someone writes when "podcast episodes only" looks like a medium test:
  // anything that is not music goes — including a medium nobody recorded.
  const naiveDelAfter = (m) => !['music', 'musicl'].includes(String(m ?? '').toLowerCase());
  // What the hearts did before: copy the value as it came, and read the host's
  // `remoteItem.medium` only.
  const naiveItemMedium = (m) => m || undefined;
  const naiveTrackMedium = (split) => split.remoteItem?.medium;
  // The wording that shipped: ONE sentence for both causes, blaming the network
  // for a host that was up and serving the same file to <audio>.
  const naiveMsg = (host) => `Could not reach ${host} to download this episode.`;
  // The obvious wrong one: append the URL raw, so the feed author's own query
  // string becomes parameters on OUR route.
  const naiveProxy = (u) => `/api/audio?url=${u}`;
  // What someone writes when "download the album" looks like a loop: every row,
  // and the sum of every `<enclosure length>` the feed printed.
  // What someone writes when grouping looks like a one-liner: bucket by
  // `feedGuid`, emit every bucket as a group, in the order met.
  const naiveGroups = (records) => {
    const m = new Map();
    for (const r of records) m.set(r.feedGuid, [...(m.get(r.feedGuid) ?? []), r]);
    return [...m.entries()].map(([g, rs]) => ({ kind: 'show', id: `guid:${g}`, records: rs }));
  };
  const naiveAlbum = (tracks) => ({
    fetch: tracks.map((_, i) => i),
    knownBytes: tracks.reduce((n, t) => n + (t.bytes || 0), 0),
    unknownSize: 0,
    done: 0,
    active: 0,
    total: tracks.length,
  });

  // What someone writes when "download + queue all" looks like a loop over the
  // list: every row, and the sum of every size.
  const naiveBatch = (rows) => ({ ...naiveAlbum(rows), rows: rows.map((_, i) => i) });
  // ...and what they write for one row: the three steps in order, the row
  // removed at the end, whatever happened on the way.
  const naiveStep = (f) => {
    if (!f.downloadTried && !f.stored) return 'download';
    if (!f.enqueueTried && !f.queued) return 'enqueue';
    return 'remove';
  };

  const call = (impl, v) => {
    try {
      const real = impl === 'real';
      switch (v.kind) {
        case 'key': return JSON.stringify(real ? downloadKey(...v.args) : naiveKey(...v.args));
        case 'dl': return JSON.stringify(real ? isDownloadable(...v.args) : naiveDl(...v.args));
        case 'room': return JSON.stringify(real ? roomVerdict(...v.args) : naiveRoom(...v.args));
        case 'chapters': return JSON.stringify(real ? chaptersRequestUrl(...v.args) : naiveDoc(...v.args));
        case 'transcript': return JSON.stringify(real ? transcriptRequestUrl(...v.args) : naiveDoc(...v.args));
        case 'episodeId': return JSON.stringify(real ? downloadEpisodeId(...v.args) : naiveEpisodeId(...v.args));
        case 'parent': return JSON.stringify(real ? downloadParentFeed(...v.args) : naiveParent(...v.args));
        case 'ownFeed': return JSON.stringify(real ? ownFeedId(...v.args) : naiveOwnFeed(...v.args));
        case 'dlFeed': return JSON.stringify(real ? downloadFeedId(...v.args) : naiveDlFeed(...v.args));
        case 'boostFeed': return JSON.stringify((real ? boostFeedId(...v.args) : naiveBoostFeed(...v.args)) ?? null);
        case 'favIds': return JSON.stringify(real ? favoriteIdsFor(...v.args) : naiveFavIds(...v.args));
        case 'itemMedium': return JSON.stringify((real ? itemFavoriteMedium(...v.args) : naiveItemMedium(...v.args)) ?? null);
        case 'trackMedium': return JSON.stringify((real ? trackFavoriteMedium(...v.args) : naiveTrackMedium(...v.args)) ?? null);
        case 'delAfter': return JSON.stringify(real ? deletesAfterPlay(...v.args) : naiveDelAfter(...v.args));
        case 'msg': return JSON.stringify(real ? downloadFailureMessage(...v.args) : naiveMsg(...v.args));
        case 'proxy': return JSON.stringify(real ? proxiedAudioUrl(...v.args) : naiveProxy(...v.args));
        case 'album': return JSON.stringify(real ? albumPlan(...v.args) : naiveAlbum(...v.args));
        case 'batch': return JSON.stringify(real ? newEpisodesBatchPlan(...v.args) : naiveBatch(...v.args));
        case 'step': return JSON.stringify(real ? batchStep(...v.args) : naiveStep(...v.args));
        case 'groups': return JSON.stringify(shape(real ? groupDownloads(...v.args) : naiveGroups(...v.args)));
        case 'idem': {
          // The property, not the value: does re-deriving change the answer?
          const f = real ? downloadKey : naiveKey;
          const once = f(...v.args);
          return JSON.stringify([once, f(once)]);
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
console.log('\ndownload-rules.ts stays loadable under plain Node');
// ---------------------------------------------------------------------------
{
  // The arrangement this whole script depends on: it imports the REAL module,
  // so the module must keep resolving under `node --experimental-strip-types`.
  // It is also WHY the HLS test is duplicated above — see that section.
  const problems = importFreeProblems('lib/downloads/download-rules.ts');
  if (problems.length) { explainImportFree('lib/downloads/download-rules.ts', problems); failures += problems.length; }
  else console.log('  ok    lib/downloads/download-rules.ts has no imports that plain Node cannot resolve');
}

if (failures) {
  console.error(`\n${failures} downloads check(s) FAILED.`);
  process.exit(1);
}
console.log('\nAll downloads checks passed.');
