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
// `DownloadSlots` (2026-12-05) is the engine's queue as a pure state machine:
// one download at a time, two while the one running is slow, never three. It
// fails quietly both ways — a slow host holds the whole queue, or a pool starves
// the episode that plays — so it is driven here with a fake clock.
//
// The restart on open (PR 4 of #821) spends data with no press, on every open,
// until each download ends: `partialEndVerdict`, `openVerdict` and `dueOnOpen`
// are what keep a no-space refusal from repeating on every open, and nothing
// from starting twice where there are no Web Locks.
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

import { DOWNLOAD_GATE_TICK_MS, MAX_DOWNLOAD_BYTES, MAX_RESTARTS, ORPHAN_RUN_MS, PARTIAL_KEEP_MS, PART_BYTES, PART_MAX_AGE_MS, blobMediaType, canContinue, dueOnOpen, heldPrefix, openVerdict, orphanRuns, partialEndVerdict, partsVerdict, restBytes, savedWords, MAX_EMPTY_PIECES, MAX_PIECES, PROXY_PIECE_MS, PROXY_START_HEADER, PROXY_TIME_LIMIT_MS, PROXY_TOTAL_HEADER, PROXY_VALIDATOR_HEADER, brokeOffMessage, brokenReadMessage, endPieceAt, endedLong, isQuotaError, noSpaceMessage, storeFailedMessage, parseResumeFrom, pieceMatches, pieceVerdict, resumeVerdict, sourceValidator, stoppedShortMessage, DownloadSlots, MAX_DOWNLOADS_AT_ONCE, SLOW_DOWNLOAD_BYTES_PER_SEC, SLOW_DOWNLOAD_WINDOW_MS, albumPlan, batchStep, findDownloads, foundCount, groupDownloads, newEpisodesBatchPlan, playlistPlan, chaptersRequestUrl, downloadFailureMessage, downloadKey, isDownloadable, proxiedAudioUrl, roomVerdict, transcriptRequestUrl } from '../lib/downloads/download-rules.ts';
import { boostFeedId, deletesAfterPlay, downloadEpisodeId, downloadFeedId, downloadParentFeed, downloadSection, favoriteIdsFor, isHlsUrl, ownFeedId, playlistRowId } from '../lib/util.ts';
import { feedFinds, filterFinds, filterWords, itemFinds } from '../lib/text-filter.ts';
import { readFileSync } from 'node:fs';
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

/** A findDownloads vector: what is typed, the records (each with its `artist`), and per entry why it
 *  was found, the downloads it shows (what its DELETE takes) and how many the show has. */
const findShape = (found) => found.map((f) => [f.by, f.item.kind === 'one' ? [f.item.record.key] : f.item.records.map((r) => r.key), f.all.length]);
const runFind = (typed, records) => { const w = filterWords(typed); return findDownloads(records, (...x) => filterFinds(w, ...x), (r) => r.artist); };
function checkFind(label, typed, records, expected, { alsoNaive = false } = {}) {
  compare(label, findShape(runFind(typed, records)), expected);
  vectors.push({ label, kind: 'find', args: [typed, records], alsoNaive });
}

/** A newEpisodesBatchPlan vector (#793): the rows, and the queue's room when
 *  the vector is about it (#800; absent = no limit). */
function checkBatch(label, rows, expected, { alsoNaive = false, room } = {}) {
  const args = room === undefined ? [rows] : [rows, room];
  compare(label, newEpisodesBatchPlan(...args), expected);
  vectors.push({ label, kind: 'batch', args, alsoNaive });
}

/** A brokeOffMessage vector: bytes in, the length stated, the sentence. */
function checkBroke(label, args, expected, { alsoNaive = false } = {}) {
  compare(label, brokeOffMessage(...args), expected);
  vectors.push({ label, kind: 'broke', args, alsoNaive });
}

/** A header list as the rules read one: `get(name)`, any case. */
const hdrs = (o) => ({ get: (n) => o[n.toLowerCase()] ?? null });
/** The piece rules, by name, with their arguments as plain JSON. */
const PIECE_FNS = {
  parseResumeFrom,
  sourceValidator: (h) => sourceValidator(hdrs(h)),
  pieceVerdict: (status, h, from) => pieceVerdict(status, hdrs(h), from),
  pieceMatches: (h, e) => pieceMatches(hdrs(h), e),
  resumeVerdict,
  stoppedShortMessage,
  brokenReadMessage,
  endedLong,
  // ...and the storage-full rules, which replay the same way.
  isQuotaError,
  noSpaceMessage,
  storeFailedMessage,
  // ...and the parts reader's two rules (PR 2 of #821).
  partsVerdict,
  orphanRuns,
  blobMediaType,
  // ...and the restart on open (PR 4 of #821).
  partialEndVerdict,
  canContinue,
  heldPrefix,
  restBytes,
  openVerdict,
  dueOnOpen,
  savedWords,
};
/** A piece-rule vector, replayed against NAIVE_PIECE[fn]. */
function checkPiece(label, fn, args, expected, { alsoNaive = false } = {}) {
  compare(label, PIECE_FNS[fn](...args), expected);
  vectors.push({ label, kind: 'piece', fn, args, alsoNaive });
}

/** A playlistPlan vector (DOWNLOAD PLAYLIST). The rows are the whole argument. */
function checkPlaylist(label, rows, expected, { alsoNaive = false } = {}) {
  compare(label, playlistPlan(rows), expected);
  vectors.push({ label, kind: 'playlist', args: [rows], alsoNaive });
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
section('/downloads puts a download in Podcasts exactly when delete after playing may remove it');
// ---------------------------------------------------------------------------
{
  // Chad, 2026-12-06: music is downloaded to keep, a podcast episode to hear
  // once — so the page shows two sections, and the switch sits in Podcasts.
  // The section IS the switch's boundary: a row under Podcasts is one the switch
  // can remove, a row under Music one it never does. An unknown medium (a
  // record from before `feedMedium`, a playlist's track) is therefore MUSIC.
  const check = (label, medium, expected, opts = {}) => {
    compare(label, downloadSection(medium), expected);
    vectors.push({ label, kind: 'section', args: [medium], alsoNaive: !!opts.alsoNaive });
  };
  check('a record from before feedMedium existed is music (kept)', undefined, 'music');
  check('a null medium is music (kept)', null, 'music');
  check("a feed that declared no medium ('') is a podcast", '', 'podcasts', { alsoNaive: true });
  check("'podcast' is a podcast", 'podcast', 'podcasts', { alsoNaive: true });
  check("an album ('music') is music", 'music', 'music', { alsoNaive: true });
  check("a playlist ('musicL') is music", 'musicL', 'music');
  check("'Music', any case, is music", 'Music', 'music');
  // The two rules can never disagree, whatever medium a future feed writes.
  for (const m of [undefined, null, '', 'podcast', 'music', 'musicL', 'Music', 'video', 'audiobook', 'newsletter', 'podcastL']) {
    compare(`section and delete-after-play agree on ${JSON.stringify(m)}`, downloadSection(m), deletesAfterPlay(m) ? 'podcasts' : 'music');
  }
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
section('the search box of /downloads: what it finds, and what a DELETE beside it may take');
// ---------------------------------------------------------------------------
{
  const song = (key, title, createdAt) => ({ key, title, feedTitle: 'Tinderbox', feedGuid: 'tb', artist: 'Mellow Cassette', createdAt });
  const LIB = [
    song('creatives', 'Creatives', 40), song('density', 'Density', 30), song('time', 'Time', 20),
    { key: 'ep', title: 'Episode 9', feedTitle: 'Homegrown Hits', feedGuid: 'hh', createdAt: 10 },
    { key: 'lone', title: 'Copenhagen', feedTitle: 'Copenhagen', feedGuid: 'cph', artist: 'Matt Finlay', createdAt: 5 },
  ];
  checkFind('no words: every entry, whole', '  ', LIB, [['name', ['time', 'density', 'creatives'], 3], ['name', ['ep'], 1], ['name', ['lone'], 1]], { alsoNaive: true });
  // The danger: the entry shows one song, so a DELETE that took the album would remove two unseen.
  checkFind('found by a song: the entry holds that song only, and knows the album has 3', 'densi', LIB, [['song', ['density'], 3]]);
  checkFind('found by the album name: whole, as without words', 'TINDER', LIB, [['name', ['time', 'density', 'creatives'], 3]], { alsoNaive: true });
  checkFind('found by the artist: whole, and it says why', 'mellow', LIB, [['artist', ['time', 'density', 'creatives'], 3]]);
  checkFind('one download on its own, by its artist', 'finlay', LIB, [['artist', ['lone'], 1]]);
  checkFind('an episode by its show', 'homegrown', LIB, [['name', ['ep'], 1]], { alsoNaive: true });
  checkFind('a song and its album in one go', 'time tinder', LIB, [['song', ['time'], 3]]);
  checkFind('nothing found is an empty list', 'zebra', LIB, [], { alsoNaive: true });
  compare('foundCount counts downloads, not entries', foundCount(runFind('e', LIB)), 5);

  // The Library pages and /favorites. An item guid is often an address.
  const single = { title: 'Up To You', podcastTitle: 'Vertical EP', itemGuid: 'https://music.example/up-to-you' };
  compare('a single by its album', itemFinds('vertical', single), true);
  compare('a single by its artist, when this device knows it', itemFinds('delta', single, 'Delta OG'), true);
  compare('a word in the hidden guid finds nothing', itemFinds('music', single), false);
  compare('an iPhone’s own apostrophe finds the plain one', filterFinds(filterWords('Don’t'), "Don't Stop"), true);
  compare('...and the other way round', filterFinds(filterWords("don't"), 'Don’t Stop'), true);
  compare('the whole guid does', itemFinds(filterWords(single.itemGuid), single), true);
  compare('a favorite with no title is found by a part of its guid', feedFinds('9f3a', { podcastGuid: 'AA-9F3A-1' }), true);
  compare('one with a title is not', feedFinds('9f3a', { title: 'Time', podcastGuid: 'AA-9F3A-1' }), false);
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
    { fetch: [0, 1, 2], knownBytes: 304000000, unknownSize: 0, done: 0, active: 0, total: 3, rows: [0, 1, 2], overRoom: 0, streams: [], left: [] },
    { alsoNaive: true });

  // The press loads the feed's own episode BY guid (the money rule: Podcast
  // Index's record has no value block). A row with none can never be queued,
  // so working on it would download a file nothing will play from the queue.
  checkBatch('a row with no guid is neither worked on nor charged',
    [row('g-hgh', HGH, 162000000), row('', PODTRAC, 54000000), row(null, WAV, 88000000)],
    { fetch: [0], knownBytes: 162000000, unknownSize: 0, done: 0, active: 0, total: 1, rows: [0], overRoom: 0, streams: [], left: [{ index: 1, why: 'unplayable' }, { index: 2, why: 'unplayable' }] });

  // Already on the device: it costs nothing, but it still goes to the queue and
  // leaves the list — so it is IN `rows` and OUT of `fetch`.
  checkBatch('a downloaded row is worked on, and costs nothing',
    [row('g-hgh', HGH, 162000000, 'done'), row('g-pod', PODTRAC, 54000000)],
    { fetch: [1], knownBytes: 54000000, unknownSize: 0, done: 1, active: 0, total: 2, rows: [0, 1], overRoom: 0, streams: [], left: [] });

  // Its own ↓ was pressed first: the press waits for THAT download
  // (`DownloadManager.download` returns the one in flight) and fetches nothing.
  checkBatch('a row already downloading is worked on, and costs nothing',
    [row('g-hgh', HGH, 162000000, 'active'), row('g-pod', PODTRAC, 54000000)],
    { fetch: [1], knownBytes: 54000000, unknownSize: 0, done: 0, active: 1, total: 2, rows: [0, 1], overRoom: 0, streams: [], left: [] });

  // Chad, 2026-12-05, on "Jorfest 2026" (Pixel Palace), an <item> whose
  // enclosure is a Cloudflare Stream HLS manifest: "you can queue it, but you
  // can't download." So an HLS row is WORKED ON — queued, never fetched — and
  // charged nothing; the button said 34 over a list of 35 before. A live item
  // is still left: an endless stream is not an episode to queue.
  checkBatch('an HLS manifest is queued and not downloaded; a live item is left on the list',
    [row('g-live', LIVE_STREAM, 0, 'none', { liveStatus: 'live' }), row('g-hls', 'https://ex.com/live/index.m3u8', 0), row('g-pod', PODTRAC, 54000000)],
    { fetch: [2], knownBytes: 54000000, unknownSize: 0, done: 0, active: 0, total: 1, rows: [1, 2], overRoom: 0, streams: [1], left: [{ index: 0, why: 'live' }] });

  // The same file twice is one download and one place in the queue: the second
  // row is left, and the plan says why.
  checkBatch('the same file on two rows: the second is left, as the same file',
    [row('g-pod', PODTRAC, 54000000), row('g-pod2', PODTRAC, 54000000), row('g-hgh', HGH, 162000000)],
    { fetch: [0, 2], knownBytes: 216000000, unknownSize: 0, done: 0, active: 0, total: 2, rows: [0, 2], overRoom: 0, streams: [], left: [{ index: 1, why: 'same-file' }] });

  checkBatch('a size no feed states is unknown, never zero',
    [row('g-hgh', HGH, 0), row('g-pod', PODTRAC, 54000000)],
    { fetch: [0, 1], knownBytes: 54000000, unknownSize: 1, done: 0, active: 0, total: 2, rows: [0, 1], overRoom: 0, streams: [], left: [] });

  // #800: the list is no longer 12 rows, so it can be longer than the room left
  // in the listen queue (50). The run stops BEFORE the first row the queue
  // cannot take (`batchStep` 'stop-queue-full'), so the plan stops there too:
  // the button's count, the size in the question and the room check before the
  // press are for the rows the press can finish, never for the whole list.
  checkBatch('the queue has room for 2: the press takes the first 2, and charges only them',
    [row('g-hgh', HGH, 162000000), row('g-pod', PODTRAC, 54000000), row('g-wav', WAV, 88000000), row('g-four', 'https://ex.com/four.mp3', 10000000)],
    { fetch: [0, 1], knownBytes: 216000000, unknownSize: 0, done: 0, active: 0, total: 2, rows: [0, 1], overRoom: 2, streams: [], left: [] },
    { room: 2 });

  // A row the listener already queued by hand goes through the run without a
  // new place in the queue (`batchStep` skips 'enqueue'), so it costs no room.
  checkBatch('a row already in the queue takes no place in it',
    [row('g-hgh', HGH, 162000000, 'none', { queued: true }), row('g-pod', PODTRAC, 54000000), row('g-wav', WAV, 88000000)],
    { fetch: [0, 1], knownBytes: 216000000, unknownSize: 0, done: 0, active: 0, total: 2, rows: [0, 1], overRoom: 1, streams: [], left: [] },
    { room: 1 });

  // The run never reaches a row after the one it stopped at, queued or not.
  checkBatch('the cut is where the run stops: a queued row after it is not taken either',
    [row('g-hgh', HGH, 162000000), row('g-pod', PODTRAC, 54000000), row('g-wav', WAV, 88000000, 'done', { queued: true })],
    { fetch: [0], knownBytes: 162000000, unknownSize: 0, done: 0, active: 0, total: 1, rows: [0], overRoom: 2, streams: [], left: [] },
    { room: 1 });

  checkBatch('a full queue: the press takes nothing, and every row is over the room',
    [row('g-hgh', HGH, 162000000), row('g-pod', PODTRAC, 54000000)],
    { fetch: [], knownBytes: 0, unknownSize: 0, done: 0, active: 0, total: 0, rows: [], overRoom: 2, streams: [], left: [] },
    { room: 0 });

  // A stream goes in the queue, so it takes a place there like any row.
  checkBatch('a stream takes a place in the queue too',
    [row('g-hls', 'https://ex.com/show/index.m3u8', 0), row('g-pod', PODTRAC, 54000000)],
    { fetch: [], knownBytes: 0, unknownSize: 0, done: 0, active: 0, total: 0, rows: [0], overRoom: 1, streams: [0], left: [] },
    { room: 1 });

  // A row the press cannot work on (no guid, a live stream) is not over the
  // room either: it was never going to be taken.
  checkBatch('a row the press cannot work on is not counted over the room',
    [row('g-hgh', HGH, 162000000), row(null, PODTRAC, 54000000), row('g-wav', WAV, 88000000)],
    { fetch: [0], knownBytes: 162000000, unknownSize: 0, done: 0, active: 0, total: 1, rows: [0], overRoom: 1, streams: [], left: [{ index: 1, why: 'unplayable' }] },
    { room: 1 });
}

// ---------------------------------------------------------------------------
section('DOWNLOAD PLAYLIST leaves out what cannot download, and says how many');
// ---------------------------------------------------------------------------
{
  // Chad, 2026-12-10: "I should be able to download playlist also". A musicL
  // playlist lists tracks from many feeds. Its cost is `albumPlan`'s, so the
  // album's four rules hold by the same code; these vectors pin what is NEW: a
  // row Podcast Index could not resolve and a video track are left out of the
  // fetch AND the size, and each is counted so the question can say so.
  const row = (url, bytes, extra = {}) => ({ url, bytes, state: 'none', ...extra });
  const none = { missing: 0, unasked: 0, video: 0, other: 0 };

  // Exempt: every row resolved, audio, sized, none on the device — the one
  // list where "every row, and the sum of every size" is right.
  checkPlaylist('three audio tracks: all three, and their sum',
    [row(HGH, 162000000, { type: 'audio/mpeg' }), row(PODTRAC, 54000000), row(WAV, 88000000, { type: 'audio/wav' })],
    { fetch: [0, 1, 2], knownBytes: 304000000, unknownSize: 0, done: 0, active: 0, total: 3, skipped: none },
    { alsoNaive: true });

  // `/api/playlist`'s placeholder row: an empty enclosure and `unresolved`.
  checkPlaylist('an unresolved row is left out and counted, by its reason',
    [row('', undefined, { unresolved: 'not-found' }), row('', undefined, { unresolved: 'could-not-ask' }), row(PODTRAC, 54000000)],
    { fetch: [2], knownBytes: 54000000, unknownSize: 0, done: 0, active: 0, total: 1, skipped: { ...none, missing: 1, unasked: 1 } });

  // A video file is many times the song's size, and the feature stores audio.
  checkPlaylist('a video track is left out of the fetch and the size',
    [row('https://cdn.ex.com/v/clip.mp4', 900000000, { type: 'video/mp4' }), row(PODTRAC, 54000000)],
    { fetch: [1], knownBytes: 54000000, unknownSize: 0, done: 0, active: 0, total: 1, skipped: { ...none, video: 1 } });

  // The type decides when it says audio or video; the file name only without one.
  checkPlaylist('an .mp4 typed audio is a song; an untyped .mp4 is video',
    [row('https://cdn.ex.com/a/song.mp4', 6000000, { type: 'audio/mp4' }), row('https://cdn.ex.com/v/clip.MP4?t=1', 90000000)],
    { fetch: [0], knownBytes: 6000000, unknownSize: 0, done: 0, active: 0, total: 1, skipped: { ...none, video: 1 } });

  checkPlaylist('a live item and an HLS manifest are counted as left out',
    [row(LIVE_STREAM, 0, { liveStatus: 'live' }), row('https://ex.com/live/index.m3u8', 0), row(PODTRAC, 54000000)],
    { fetch: [2], knownBytes: 54000000, unknownSize: 0, done: 0, active: 0, total: 1, skipped: { ...none, other: 2 } });

  checkPlaylist('a stored track costs nothing; an unsized one is unknown',
    [row(HGH, 162000000, { state: 'done' }), row(PODTRAC, 0), row(WAV, 88000000)],
    { fetch: [1, 2], knownBytes: 88000000, unknownSize: 1, done: 1, active: 0, total: 3, skipped: none });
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
  // The same refusal arriving LATE: the estimate said yes (a browser limit
  // bigger than the free disk, or none at all) and the store refused the bytes.
  checkStep('a download the STORE refused stops the press once', f({ downloadTried: true, noSpace: true }), 'stop-no-room');
  checkStep('...also when it was already queued by hand', f({ downloadTried: true, queued: true, noSpace: true }), 'stop-no-room');

  // A stream (an HLS manifest): queued, never downloaded, and it leaves the
  // list once it is in the queue. Device space does not matter to it.
  checkStep('a stream goes straight to the queue', f({ streamOnly: true }), 'enqueue');
  checkStep('a stream in the queue leaves the list', f({ streamOnly: true, queued: true }), 'remove');
  checkStep('a stream with no room on the device is still queued', f({ streamOnly: true, room: 'no' }), 'enqueue');
  checkStep('a full queue stops at a stream too', f({ streamOnly: true, queueFull: true }), 'stop-queue-full');
  checkStep('a stream the queue refused keeps its row', f({ streamOnly: true, enqueueTried: true }), 'leave-not-queued');
}

/** Accidentally Interesting EP 020, `Content-Range` total, measured 2026-12-05. */
const EP020_BYTES = 222_383_247;
// ---------------------------------------------------------------------------
section('A connection that broke mid-file says how far it got');
// ---------------------------------------------------------------------------
checkBroke('a break at 28 MB of the 222 MB file', [28_000_000, EP020_BYTES], 'The connection broke after 28 MB of 222 MB. Retry it.');
checkBroke('a small file keeps one decimal', [1_200_000, 2_400_000], 'The connection broke after 1.2 MB of 2.4 MB. Retry it.');
checkBroke('no stated length: how far, and no total', [5_000_000, null], 'The connection broke after 5.0 MB. Retry it.');
checkBroke('nothing arrived: it never started', [0, 222_383_247], 'The connection broke before any audio arrived. Retry it.');
checkBroke('a total that is not larger says nothing false', [3_000_000, 3_000_000], 'The connection broke after 3.0 MB. Retry it.');

// ---------------------------------------------------------------------------
section('A slow proxied download comes in pieces, and a piece joins only the file it belongs to');
// ---------------------------------------------------------------------------
// Chad's case, 2026-12-05: Vercel ended /api/audio at 300 s, 28 MB into EP 020.
{
  // Next reads `maxDuration` as a literal, so the route cannot import the
  // constant: read its source instead.
  const route = readFileSync(new URL('../app/api/audio/route.ts', import.meta.url), 'utf8');
  const m = /^export const maxDuration = (\d+);/m.exec(route);
  compare('PROXY_TIME_LIMIT_MS is the route\'s maxDuration', m ? Number(m[1]) * 1000 : null, PROXY_TIME_LIMIT_MS);
  compare('a piece ends at least 30 s before the limit', PROXY_TIME_LIMIT_MS - PROXY_PIECE_MS >= 30_000, true);
  compare('EP 020 at 94 KB/s fits in MAX_PIECES pieces', Math.ceil(EP020_BYTES / (94_000 * PROXY_PIECE_MS / 1000)) <= MAX_PIECES, true);
}
const EP_URL = 'https://media.example/ep%20020.mp3?x=1&y=2';
checkProxy('the rest of a file: from the byte the client holds', [EP_URL, 28_000_000],
  `/api/audio?url=${encodeURIComponent(EP_URL)}&from=28000000`);
checkProxy('from 0 is the whole file: no from at all', [EP_URL, 0], `/api/audio?url=${encodeURIComponent(EP_URL)}`);
checkProxy('a from that is not a whole positive number is left out', [EP_URL, -5], `/api/audio?url=${encodeURIComponent(EP_URL)}`);

checkPiece('?from absent: the whole file', 'parseResumeFrom', [null], 0, { alsoNaive: true });
checkPiece('?from=28000000', 'parseResumeFrom', ['28000000'], 28_000_000, { alsoNaive: true });
checkPiece('?from=0 is refused: absent means the whole file', 'parseResumeFrom', ['0'], null);
checkPiece('?from with text after the digits is refused', 'parseResumeFrom', ['12abc'], null);
checkPiece('?from negative is refused', 'parseResumeFrom', ['-5'], null);
checkPiece('?from in exponent form is refused', 'parseResumeFrom', ['1e9'], null);
checkPiece('?from with a leading zero is refused', 'parseResumeFrom', ['00012'], null);
checkPiece('?from at the download cap is refused', 'parseResumeFrom', [String(MAX_DOWNLOAD_BYTES)], null);
checkPiece('?from of 16 digits is refused', 'parseResumeFrom', ['9999999999999999'], null);

const LM = 'Thu, 04 Dec 2026 10:00:00 GMT';
checkPiece('a strong ETag is the validator (the Accidentally Interesting host)', 'sourceValidator', [{ etag: '"6b0c3e3d-d414c8f"' }], '"6b0c3e3d-d414c8f"', { alsoNaive: true });
checkPiece('a weak ETag is no validator', 'sourceValidator', [{ etag: 'W/"abc"' }], null);
checkPiece('a weak ETag gives way to Last-Modified', 'sourceValidator', [{ etag: 'W/"abc"', 'last-modified': LM }], LM);
checkPiece('an ETag past 128 characters is refused', 'sourceValidator', [{ etag: `"${'a'.repeat(200)}"` }], null);
checkPiece('a Last-Modified that is not an HTTP date is refused', 'sourceValidator', [{ 'last-modified': '<script>' }], null);
checkPiece('no validator at all', 'sourceValidator', [{}], null, { alsoNaive: true });

const RANGE = (r, extra = {}) => ({ 'content-range': r, ...extra });
checkPiece('a 206 from the byte asked for: the rest of the file', 'pieceVerdict',
  [206, RANGE('bytes 28000000-222383246/222383247'), 28_000_000], { ok: true, start: 28_000_000, total: EP020_BYTES, length: EP020_BYTES - 28_000_000 });
checkPiece('a host that answers part of the rest: its length', 'pieceVerdict',
  [206, RANGE('bytes 100-149/200'), 100], { ok: true, start: 100, total: 200, length: 50 });
checkPiece('a 200 to a range is the whole file again: no resume', 'pieceVerdict',
  [200, {}, 28_000_000], { ok: false, why: 'no-range' });
checkPiece('a 206 from byte 0 is not the rest', 'pieceVerdict',
  [206, RANGE('bytes 0-222383246/222383247'), 28_000_000], { ok: false, why: 'wrong-range' });
checkPiece('a 206 with an unknown total is refused', 'pieceVerdict',
  [206, RANGE('bytes 28000000-28999999/*'), 28_000_000], { ok: false, why: 'wrong-range' });
checkPiece('a 206 whose end is past its total is refused', 'pieceVerdict',
  [206, RANGE('bytes 100-300/200'), 100], { ok: false, why: 'wrong-range' });
checkPiece('an ENCODED 206 is refused: the offsets would not meet', 'pieceVerdict',
  [206, RANGE('bytes 100-199/200', { 'content-encoding': 'gzip' }), 100], { ok: false, why: 'encoded' });
checkPiece('a 206 with no Content-Range is refused', 'pieceVerdict', [206, {}, 100], { ok: false, why: 'wrong-range' });

const NEXT = (o) => ({ [PROXY_START_HEADER.toLowerCase()]: o.start, [PROXY_TOTAL_HEADER.toLowerCase()]: o.total, [PROXY_VALIDATOR_HEADER.toLowerCase()]: o.v });
const WANT = { from: 28_000_000, total: EP020_BYTES, validator: '"6b0c3e3d-d414c8f"' };
checkPiece('the next piece continues this file', 'pieceMatches', [NEXT({ start: '28000000', total: String(EP020_BYTES), v: '"6b0c3e3d-d414c8f"' }), WANT], 'ok', { alsoNaive: true });
checkPiece('a new total: the file changed', 'pieceMatches', [NEXT({ start: '28000000', total: '222383999', v: '"6b0c3e3d-d414c8f"' }), WANT], 'changed');
checkPiece('a new validator: the file changed', 'pieceMatches', [NEXT({ start: '28000000', total: String(EP020_BYTES), v: '"ffff"' }), WANT], 'changed');
checkPiece('no validator on the next piece: the file cannot be shown the same', 'pieceMatches', [NEXT({ start: '28000000', total: String(EP020_BYTES) }), WANT], 'changed');
checkPiece('a piece from another byte is not joined', 'pieceMatches', [NEXT({ start: '0', total: String(EP020_BYTES), v: '"6b0c3e3d-d414c8f"' }), WANT], 'wrong-start');

checkPiece('a validator, a first piece: go on', 'resumeVerdict', [{ validator: '"v"', pieces: 1, emptyRun: 0 }], 'resume', { alsoNaive: true });
checkPiece('one empty piece is a hiccup: go on', 'resumeVerdict', [{ validator: '"v"', pieces: 5, emptyRun: MAX_EMPTY_PIECES - 1 }], 'resume', { alsoNaive: true });
checkPiece('no validator: never join pieces', 'resumeVerdict', [{ validator: null, pieces: 1, emptyRun: 0 }], 'no-validator');
checkPiece('pieces in a row with no byte: give up', 'resumeVerdict', [{ validator: '"v"', pieces: 5, emptyRun: MAX_EMPTY_PIECES }], 'no-progress');
checkPiece('the piece cap: give up', 'resumeVerdict', [{ validator: '"v"', pieces: MAX_PIECES, emptyRun: 0 }], 'too-many');

checkPiece('cannot resume, after a whole piece: too slow, play it online', 'stoppedShortMessage', ['cannot-resume', 28_000_000, EP020_BYTES, 271_000],
  'Stopped after 28 MB of 222 MB: this host is too slow to download through our server, and it cannot continue a download. Play it online.');
checkPiece('cannot resume, exactly a whole piece counts', 'stoppedShortMessage', ['cannot-resume', 28_000_000, EP020_BYTES, PROXY_PIECE_MS],
  'Stopped after 28 MB of 222 MB: this host is too slow to download through our server, and it cannot continue a download. Play it online.');
checkPiece('cannot resume, a young piece: not the time, so retry', 'stoppedShortMessage', ['cannot-resume', 1_500_000, 3_000_000, 4_000],
  'The download stopped after 1.5 MB of 3.0 MB. Retry it.');
checkPiece('the file changed between pieces', 'stoppedShortMessage', ['changed', 50_000_000, EP020_BYTES, 271_000],
  'The episode changed on its host while it downloaded. Retry it.');
checkPiece('pieces with no byte', 'stoppedShortMessage', ['no-progress', 50_000_000, EP020_BYTES, 3_000],
  'The download stopped after 50 MB of 222 MB: the host sent nothing more. Retry it.');
checkPiece('the piece cap', 'stoppedShortMessage', ['too-many', 150_000_000, EP020_BYTES, 271_000],
  'Stopped after 150 MB of 222 MB: this host is too slow to download. Play it online.');

checkPiece('cannot resume, no length stated, a whole piece: too slow, with no "of"', 'stoppedShortMessage', ['cannot-resume', 25_000_000, null, 271_000],
  'Stopped after 25 MB: this host is too slow to download through our server, and it cannot continue a download. Play it online.');
checkPiece('a proxied read the route ended at the piece limit, no length stated: not "Retry it."', 'brokenReadMessage', [true, 25_000_000, null, 271_000],
  'Stopped after 25 MB: this host is too slow to download through our server, and it cannot continue a download. Play it online.');
checkPiece('a proxied read that broke young: the connection', 'brokenReadMessage', [true, 1_000_000, null, 4_000],
  'The connection broke after 1.0 MB. Retry it.', { alsoNaive: true });
checkPiece('a HOST\'s own read that broke late: the connection, whatever its age', 'brokenReadMessage', [false, 25_000_000, 50_000_000, 900_000],
  'The connection broke after 25 MB of 50 MB. Retry it.', { alsoNaive: true });

// A file can disagree with its stated total the other way too.
checkPiece('a proxied file LONGER than its stated total is not that file', 'endedLong', [true, 8_945_230, 8_945_229], true);
checkPiece('...nor a piece that ran past the end by a whole piece', 'endedLong', [true, 2 * 8_945_229, 8_945_229], true);
checkPiece('the exact total is whole', 'endedLong', [true, 8_945_229, 8_945_229], false, { alsoNaive: true });
checkPiece('no stated total: nothing to judge by', 'endedLong', [true, 9_000_000, null], false, { alsoNaive: true });
checkPiece('a host\'s own answer is not judged (decoded gzip)', 'endedLong', [false, 1100, 1000], false, { alsoNaive: true });

// ---------------------------------------------------------------------------
section('Storage full: named only when the browser says so, with its own numbers');
// ---------------------------------------------------------------------------
// Chad, 2026-12-05: "699 MB of 123 GB used". The 123 GB is the browser's LIMIT
// for the site, not free space, so the estimate can say yes and the store
// still refuse. The old catch called EVERY failed put "Not enough space".
checkPiece('QuotaExceededError is no space', 'isQuotaError', ['QuotaExceededError'], true, { alsoNaive: true });
checkPiece('old Firefox\'s name for it too', 'isQuotaError', ['NS_ERROR_DOM_QUOTA_REACHED'], true, { alsoNaive: true });
checkPiece('NotAllowedError (storage blocked) is NOT no space', 'isQuotaError', ['NotAllowedError'], false);
checkPiece('UnknownError is NOT no space', 'isQuotaError', ['UnknownError'], false);
checkPiece('an error with no name is NOT no space', 'isQuotaError', [undefined], false);
checkPiece('the limit has room, the store refused: the DEVICE may be full (Chad\'s Mac)', 'noSpaceMessage',
  [{ usage: 699_000_000, quota: 123_000_000_000 }, EP020_BYTES],
  'No space: this device refused to save it. This site uses 699 MB of the 123 GB this browser allows it, so the device itself may be full. Free some space, then retry.');
checkPiece('the limit is full (headroom included): the numbers say so', 'noSpaceMessage',
  [{ usage: 4_700_000_000, quota: 5_000_000_000 }, EP020_BYTES],
  'No space: this browser lets this site keep up to 5.0 GB, 4.7 GB is in use, and this episode needs 222 MB. Remove a download, then retry.');
checkPiece('the room check of a whole press says "these episodes"', 'noSpaceMessage',
  [{ usage: 4_700_000_000, quota: 5_000_000_000 }, 444_000_000, 'episodes'],
  'No space: this browser lets this site keep up to 5.0 GB, 4.7 GB is in use, and these episodes need 444 MB. Remove a download, then retry.');
checkPiece('...and DOWNLOAD ALBUM says "these tracks"', 'noSpaceMessage',
  [{ usage: 4_700_000_000, quota: 5_000_000_000 }, 120_000_000, 'tracks'],
  'No space: this browser lets this site keep up to 5.0 GB, 4.7 GB is in use, and these tracks need 120 MB. Remove a download, then retry.');
checkPiece('no estimate (older iOS): both ways out', 'noSpaceMessage', [null, EP020_BYTES],
  'No space: this device refused to save it. Remove a download or free some space, then retry.');
checkPiece('a zero quota is no estimate', 'noSpaceMessage', [{ usage: 0, quota: 0 }, EP020_BYTES],
  'No space: this device refused to save it. Remove a download or free some space, then retry.');
checkPiece('a store that failed for another reason names it', 'storeFailedMessage', ['NotAllowedError'],
  'This device could not save it (NotAllowedError). Retry it.');
checkPiece('...and never prints a name that is not a plain word', 'storeFailedMessage', ['<b>x</b>'],
  'This device could not save it. Retry it.');
checkPiece('...or no name', 'storeFailedMessage', [undefined], 'This device could not save it. Retry it.');

// endPieceAt: real streams, real (short) timers.
{
  const enc = new TextEncoder();
  /** A host that sends `chunks`, then nothing, ever (or closes when `close`). */
  const host = (chunks, close = false) => {
    let cancelled = false;
    const stream = new ReadableStream({
      start(c) { for (const x of chunks) c.enqueue(enc.encode(x)); if (close) c.close(); },
      pull() { return new Promise(() => {}); },
      cancel() { cancelled = true; },
    });
    return { stream, cancelled: () => cancelled };
  };
  /** Reads a stream to its end: the text, and how it ended. */
  const drain = async (stream, ms = 2000) => {
    const reader = stream.getReader();
    let text = '';
    const giveUp = new Promise((r) => setTimeout(() => r('still open'), ms));
    for (;;) {
      const step = await Promise.race([reader.read().then((x) => x, (e) => ({ error: String(e?.message ?? e) })), giveUp]);
      if (step === 'still open') return { text, end: 'still open' };
      if (step.error) return { text, end: `error: ${step.error}` };
      if (step.done) return { text, end: 'clean' };
      text += new TextDecoder().decode(step.value);
    }
  };
  // The obvious version: a TransformStream that checks the clock per chunk.
  const naiveEndPieceAt = (body, msLeft, stated) => {
    const until = Date.now() + msLeft;
    return body.pipeThrough(new TransformStream({
      transform(chunk, c) {
        if (Date.now() > until) { if (stated) c.terminate(); else c.error(new Error('piece time limit')); return; }
        c.enqueue(chunk);
      },
    }));
  };
  const cases = [
    ['a stalled host, length stated: a CLEAN end at the deadline, with what came', ['ab'], false, 80, true, { text: 'ab', end: 'clean' }],
    ['a host that sends NOTHING, length stated: still ends at the deadline', [], false, 80, true, { text: '', end: 'clean' }],
    ['a stalled host, NO length stated: an ERROR, never a clean (whole-looking) end', ['ab'], false, 80, false, { text: 'ab', end: 'error: piece time limit' }],
    ['a host that finishes first: its own clean end', ['ab', 'cd'], true, 60_000, true, { text: 'abcd', end: 'clean' }],
  ];
  for (const [label, chunks, close, ms, stated, expected] of cases) {
    const h = host(chunks, close);
    compare(`endPieceAt: ${label}`, await drain(endPieceAt(h.stream, ms, stated)), expected);
    if (!close) compare(`endPieceAt: ...and the host's stream is cancelled (${label.split(':')[0]})`, h.cancelled(), true);
    if (!close) {
      const n = host(chunks, close);
      const naive = await drain(naiveEndPieceAt(n.stream, ms, stated), 400);
      compare(`naiveEndPieceAt gets "${label}" wrong`, JSON.stringify(naive) !== JSON.stringify(expected), true);
    }
  }
  // A finished body clears its timer: a 10-minute timer left behind holds the
  // function (and this script) open.
  const realSet = globalThis.setTimeout;
  const realClear = globalThis.clearTimeout;
  const live = new Set();
  globalThis.setTimeout = (fn, ms, ...a) => { const t = realSet(() => { live.delete(t); fn(...a); }, ms); live.add(t); return t; };
  globalThis.clearTimeout = (t) => { live.delete(t); realClear(t); };
  try {
    // Read with no timer of the test's own, so `live` holds endPieceAt's only.
    const h = host(['ab'], true);
    const reader = endPieceAt(h.stream, 600_000, true).getReader();
    while (!(await reader.read()).done) { /* drain */ }
    compare('endPieceAt: a body that ends by itself leaves no timer behind', live.size, 0);
  } finally {
    for (const t of live) realClear(t);
    globalThis.setTimeout = realSet;
    globalThis.clearTimeout = realClear;
  }
}

// ---------------------------------------------------------------------------
section('One download at a time — unless every one running is SLOW, and never more than two');
// ---------------------------------------------------------------------------
// THE ENGINE'S OWN QUEUE, driven with a fake clock. `DownloadSlots` is the
// class `download-manager.ts` asks before every download; these runs feed it a
// fake SLOW host (94 KB/s — Accidentally Interesting, measured by Chad on
// 2026-12-05, its EP 020 is 222,383,247 bytes) and fake FAST ones, tick it the
// way the engine does (every DOWNLOAD_GATE_TICK_MS), and record when each
// download started and how many ever ran at once.
//
// Each vector names the wrong version it was written against (`naive`), and the
// replay below runs that version on the same run: a pool of two, an average
// since the start, a verdict before the window is full, a third admitted when
// both are slow, a download that stays "slow" once it was, and a freeze that
// does not restart the windows.
const SLOW_BPS = 94_000;
const FAST_BPS = 2_000_000;
const EP020 = EP020_BYTES;
/** One simulated run. `sources` all ask at t=0, in order; `rate(t)` is bytes/s
 *  at absolute time t (seconds). `restartAt` (seconds) calls restartWindows. */
function simulateGate(Gate, { sources, restartAt = [], untilS = 3000 }) {
  const g = new Gate();
  const STEP = 500;
  let now = 0;
  const run = new Map();
  const started = {};
  const ended = {};
  let most = 0;
  const begin = (keys) => { for (const k of keys) { run.set(k, 0); started[k] = now / 1000; } };
  for (const s of sources) begin(g.ask(s.key, now));
  most = Math.max(most, run.size);
  while (now < untilS * 1000 && Object.keys(ended).length < sources.length) {
    now += STEP;
    if (restartAt.includes(now / 1000)) g.restartWindows(now);
    for (const s of sources) {
      if (!run.has(s.key)) continue;
      const got = Math.min(s.size, run.get(s.key) + (s.rate(now / 1000) * STEP) / 1000);
      run.set(s.key, got);
      g.bytes(s.key, Math.floor(got), now);
      if (got >= s.size) { run.delete(s.key); ended[s.key] = now / 1000; begin(g.leave(s.key, now)); }
    }
    if (now % DOWNLOAD_GATE_TICK_MS === 0) begin(g.tick(now));
    most = Math.max(most, run.size);
  }
  return { started, most };
}
const gateRuns = {
  slowThenFast: { sources: [
    { key: 'A', size: EP020, rate: () => SLOW_BPS },
    { key: 'B', size: 50_000_000, rate: () => FAST_BPS },
    { key: 'C', size: 50_000_000, rate: () => FAST_BPS },
  ] },
  fastFirst: { sources: [
    // 300 KB/s is above the line, and 12 MB at that speed runs 40 s — longer
    // than a window, so a gate that judged it slow would have had the chance.
    { key: 'A', size: 12_000_000, rate: () => 300_000 },
    { key: 'B', size: 10_000_000, rate: () => FAST_BPS },
  ] },
  twoSlow: { sources: [
    { key: 'A', size: 10_000_000, rate: () => SLOW_BPS },
    { key: 'B', size: 20_000_000, rate: () => SLOW_BPS },
    { key: 'C', size: 10_000_000, rate: () => FAST_BPS },
  ] },
  silentHost: { sources: [
    // Nothing for 40 s (a first byte that never comes, a stall), then fast.
    { key: 'A', size: 20_000_000, rate: (t) => (t < 40 ? 0 : FAST_BPS) },
    { key: 'B', size: 10_000_000, rate: () => FAST_BPS },
  ] },
  stallAfterFastStart: { sources: [
    // Fast for a minute (120 MB in), then nothing until t=200. Its AVERAGE
    // stays above the line for ten minutes; it blocks the queue from t=60.
    { key: 'A', size: 200_000_000, rate: (t) => (t < 60 || t >= 200 ? FAST_BPS : 0) },
    { key: 'B', size: 10_000_000, rate: () => FAST_BPS },
  ] },
  speedsUp: { sources: [
    // Slow until t=40, then fast. B starts beside it at 30 and ends at 50,
    // AFTER A sped up: C must wait for A, because A is no longer slow.
    { key: 'A', size: 100_000_000, rate: (t) => (t < 40 ? SLOW_BPS : FAST_BPS) },
    { key: 'B', size: 40_000_000, rate: () => FAST_BPS },
    { key: 'C', size: 10_000_000, rate: () => FAST_BPS },
  ] },
  resumed: { restartAt: [20], sources: [
    { key: 'A', size: 10_000_000, rate: (t) => (t < 100 ? 0 : FAST_BPS) },
    { key: 'B', size: 10_000_000, rate: () => FAST_BPS },
  ] },
};
function checkGate(label, run, naive, expected) {
  const got = simulateGate(DownloadSlots, gateRuns[run]);
  compare(label, got, expected);
  if (got.most > MAX_DOWNLOADS_AT_ONCE) { failures += 1; console.error(`  FAIL  ${label}: ${got.most} ran at once`); }
  vectors.push({ label, kind: 'gate', args: [run], naive });
}
// The constants are the numbers Chad's case was decided on; a change to one is
// a change to this list, on purpose.
compare('the line is 200 KB/s (bytes, 1000-based)', SLOW_DOWNLOAD_BYTES_PER_SEC, 200_000);
compare('...over a trailing 30 s', SLOW_DOWNLOAD_WINDOW_MS, 30_000);
compare('...and never more than 2 at once', MAX_DOWNLOADS_AT_ONCE, 2);
checkGate('a slow host lets the next start beside it after ONE window, and the third when the second ends',
  'slowThenFast', 'pool2', { started: { A: 0, B: 30, C: 55 }, most: 2 });
checkGate('a fast first download keeps the queue one at a time, however long it runs',
  'fastFirst', 'pool2', { started: { A: 0, B: 40 }, most: 1 });
checkGate('two slow downloads hold the queue: never a third, until one ends',
  'twoSlow', 'cap3', { started: { A: 0, B: 30, C: 106.5 }, most: 2 });
checkGate('a host that sends nothing is slow — but only after a whole window',
  'silentHost', 'early', { started: { A: 0, B: 30 }, most: 2 });
checkGate('a download that stalls after a fast start is judged on the last 30 s, not its average',
  'stallAfterFastStart', 'average', { started: { A: 0, B: 88 }, most: 2 });
checkGate('a slow download that speeds up stops letting others in',
  'speedsUp', 'sticky', { started: { A: 0, B: 30, C: 88 }, most: 2 });
checkGate('a page that resumes from a freeze starts every window again',
  'resumed', 'noRestart', { started: { A: 0, B: 50 }, most: 2 });
{
  const g = new DownloadSlots();
  compare('a key asked twice is ONE download', [g.ask('A', 0), g.ask('A', 0), g.active], [['A'], [], 1]);
  g.ask('B', 0);
  compare('a waiter that leaves the line starts nothing and frees nothing', [g.leave('B', 1000), g.active], [[], 1]);
  compare('nothing beside a download that has run less than a window', g.roomBeside(29_000), false);
  compare('...and room beside it once it has been slow for one', g.roomBeside(30_000), true);
  compare('the run ends: the next waiter starts at once', [g.ask('C', 31_000), g.leave('A', 32_000)], [['C'], []]);
}

// ---------------------------------------------------------------------------
section('partsVerdict: a parts download plays only when its parts are exactly the file');
// ---------------------------------------------------------------------------
{
  // PR 2 of #821 reads a download stored as 8 MiB Blobs in IndexedDB. The Cache
  // API's atomic put used to be the guarantee that a record meant "the whole
  // file is here"; with parts, this rule is. Anything but 'whole' is an
  // eviction: the record is forgotten, the parts deleted, the episode streams.
  const P = (index, start, bytes) => ({ index, start, bytes });
  checkPiece('three parts that join to the size are whole', 'partsVerdict', [[P(0, 0, 8), P(1, 8, 8), P(2, 16, 4)], 20], 'whole', { alsoNaive: true });
  checkPiece('one part the size of the file is whole', 'partsVerdict', [[P(0, 0, 5)], 5], 'whole', { alsoNaive: true });
  checkPiece('no part at all is none', 'partsVerdict', [[], 20], 'none');
  checkPiece('a gap and an overlap of the same length add up to the size, and are NOT whole', 'partsVerdict', [[P(0, 0, 8), P(1, 10, 8), P(2, 16, 4)], 20], 'gap');
  checkPiece('an overlap alone', 'partsVerdict', [[P(0, 0, 8), P(1, 6, 8), P(2, 14, 6)], 20], 'overlap');
  checkPiece('a first part that does not start at 0 is a gap', 'partsVerdict', [[P(0, 2, 8), P(1, 10, 10)], 20], 'gap');
  checkPiece('a duplicate part that makes the size is out of order', 'partsVerdict', [[P(0, 0, 8), P(0, 0, 8), P(1, 8, 4)], 20], 'order');
  checkPiece('a part missing from the middle is out of order', 'partsVerdict', [[P(0, 0, 8), P(2, 16, 4)], 20], 'order');
  checkPiece('parts out of order that make the size are out of order', 'partsVerdict', [[P(1, 8, 8), P(0, 0, 8), P(2, 16, 4)], 20], 'order');
  checkPiece('parts that join short of the size are short', 'partsVerdict', [[P(0, 0, 8), P(1, 8, 8)], 20], 'short', { alsoNaive: true });
  checkPiece('parts that join past the size are long', 'partsVerdict', [[P(0, 0, 8), P(1, 8, 8), P(2, 16, 8)], 20], 'long');
  checkPiece('a part whose Blob is not its stated length (-1) is bad, though the rest adds up', 'partsVerdict', [[P(0, 0, 8), P(1, 8, -1), P(2, 7, 13)], 20], 'bad');
  checkPiece('a part of no bytes is bad', 'partsVerdict', [[P(0, 0, 8), P(1, 8, 0), P(2, 8, 12)], 20], 'bad');
  compare('PART_BYTES is 8 MiB', PART_BYTES, 8 * 1024 * 1024);
  compare('...so a file at the 600 MiB ceiling is at most 75 parts', Math.ceil(MAX_DOWNLOAD_BYTES / PART_BYTES), 75);
}

// ---------------------------------------------------------------------------
section('orphanRuns: the sweep deletes a run no record names, and only once it has gone quiet');
// ---------------------------------------------------------------------------
{
  // A run is one download's parts. Its record is written only after its last
  // part, so for the whole length of a download — in this tab or another one —
  // a live run is named by no record. The age test is what spares it.
  const NOW = 2_000_000_000_000;
  const H = ORPHAN_RUN_MS;
  const R = (key, run, writtenAt) => ({ key, run, writtenAt });
  compare('ORPHAN_RUN_MS is one hour', ORPHAN_RUN_MS, 60 * 60 * 1000);
  checkPiece('an old run that no record names is deleted', 'orphanRuns', [[R('a', 'r1', NOW - 2 * H)], [], NOW], [{ key: 'a', run: 'r1' }], { alsoNaive: true });
  checkPiece('a run written a minute ago is kept: another tab is still downloading it', 'orphanRuns', [[R('a', 'r2', NOW - 60_000)], [], NOW], []);
  checkPiece('an old run that a record names is kept', 'orphanRuns', [[R('a', 'r1', NOW - 3 * H)], ['r1'], NOW], [], { alsoNaive: true });
  checkPiece('a run is as young as its NEWEST part, not its first', 'orphanRuns', [[R('a', 'r3', NOW - 2 * H), R('a', 'r3', NOW - 5 * 60_000)], [], NOW], []);
  checkPiece('two tabs, one file: the named run stays, the old unnamed one goes, the young one stays', 'orphanRuns',
    [[R('a', 'r0', NOW - 2 * H), R('a', 'r1', NOW - 2 * H), R('a', 'r2', NOW - 60_000)], ['r1'], NOW], [{ key: 'a', run: 'r0' }]);
  checkPiece('a part with no usable time counts as old', 'orphanRuns', [[{ key: 'a', run: 'r4' }], [], NOW], [{ key: 'a', run: 'r4' }], { alsoNaive: true });
  checkPiece('exactly one hour quiet is old enough', 'orphanRuns', [[R('b', 'r5', NOW - H)], [], NOW], [{ key: 'b', run: 'r5' }], { alsoNaive: true });
  compare('the writer writes a part at least every PART_MAX_AGE_MS, well inside ORPHAN_RUN_MS', PART_MAX_AGE_MS * 3 <= ORPHAN_RUN_MS, true);
}

// ---------------------------------------------------------------------------
section('blobMediaType: a stored file is only ever an audio or a video Blob in this origin');
// ---------------------------------------------------------------------------
{
  // PR 3 of #821 stores the type on the record (`storedType`), because a part
  // is a Blob with no Response around it. The Blob URL is this origin's, so a
  // host's or a feed's `text/html` must never reach it (security review of #823).
  checkPiece('the host\'s own audio type', 'blobMediaType', ['audio/mpeg', 'audio/mp4'], 'audio/mpeg', { alsoNaive: true });
  checkPiece('a parameter is dropped', 'blobMediaType', ['audio/mpeg; charset=binary', null], 'audio/mpeg');
  checkPiece('upper case is lowered', 'blobMediaType', ['Audio/MP4', null], 'audio/mp4');
  checkPiece('a host that says octet-stream takes the feed\'s video type', 'blobMediaType', ['application/octet-stream', 'video/mp4'], 'video/mp4');
  checkPiece('a host that says text/html is never the type', 'blobMediaType', ['text/html', 'audio/x-m4a'], 'audio/x-m4a');
  checkPiece('...nor a feed that says it', 'blobMediaType', ['text/html', 'text/html'], 'audio/mpeg');
  checkPiece('an empty subtype is refused', 'blobMediaType', ['audio/', null], 'audio/mpeg');
  checkPiece('markup in a type is refused', 'blobMediaType', ['audio/mpeg<script>', null], 'audio/mpeg');
  checkPiece('no host type (through /api/audio): the feed\'s', 'blobMediaType', [null, 'audio/ogg'], 'audio/ogg');
  checkPiece('nothing at all: audio/mpeg', 'blobMediaType', [null, undefined], 'audio/mpeg', { alsoNaive: true });
}

// ---------------------------------------------------------------------------
section('partialEndVerdict: what each end keeps, and what starts again on the next open');
// ---------------------------------------------------------------------------
{
  // The table of PR #821, 3.4. Only a lost page and the connection start again
  // by themselves; a failure a restart cannot fix waits for RETRY.
  const V = (keepParts, keepRow, restart) => ({ keepParts, keepRow, restart });
  checkPiece('CANCEL keeps nothing and starts nothing', 'partialEndVerdict', ['cancel', true], V(false, false, false));
  checkPiece('a lost page keeps parts that can go on, and starts again', 'partialEndVerdict', ['gone', true], V(true, true, true), { alsoNaive: true });
  checkPiece('...a direct one keeps its row, not its parts: it starts again from 0', 'partialEndVerdict', ['gone', false], V(false, true, true));
  checkPiece('a broken connection keeps what can go on, and starts on the next open', 'partialEndVerdict', ['connection', true], V(true, true, true), { alsoNaive: true });
  checkPiece('...and with nothing to go on from, still starts again (from 0)', 'partialEndVerdict', ['connection', false], V(false, true, true));
  checkPiece('no space keeps what can go on, and waits for RETRY', 'partialEndVerdict', ['no-space', true], V(true, true, false));
  checkPiece('...and keeps no row when nothing can go on', 'partialEndVerdict', ['no-space', false], V(false, false, false));
  checkPiece('a host that sends nothing keeps what can go on, and waits for RETRY', 'partialEndVerdict', ['no-progress', true], V(true, true, false));
  checkPiece('a file that changed keeps nothing: RETRY starts from 0', 'partialEndVerdict', ['changed', true], V(false, false, false));
  checkPiece('a host that cannot continue keeps nothing', 'partialEndVerdict', ['cannot-resume', true], V(false, false, false));
  checkPiece('MAX_PIECES ("Play it online") keeps nothing', 'partialEndVerdict', ['too-many', true], V(false, false, false));
  checkPiece('past MAX_DOWNLOAD_BYTES keeps nothing', 'partialEndVerdict', ['too-large', true], V(false, false, false));
  checkPiece('any other failure keeps nothing', 'partialEndVerdict', ['other', true], V(false, false, false));
}

// ---------------------------------------------------------------------------
section('canContinue and heldPrefix: what a retry or a restart goes on from');
// ---------------------------------------------------------------------------
{
  const F = (o) => ({ proxied: true, validator: '"e1"', total: 1000, heldBytes: 400, ...o });
  checkPiece('proxied, a validator, a total and saved bytes: it goes on', 'canContinue', [F({})], true, { alsoNaive: true });
  checkPiece('a direct download cannot: the page sees no validator and no range', 'canContinue', [F({ proxied: false })], false);
  checkPiece('no validator: no', 'canContinue', [F({ validator: null })], false);
  checkPiece('an empty validator: no', 'canContinue', [F({ validator: '' })], false);
  checkPiece('no stated total: no', 'canContinue', [F({ total: null })], false);
  checkPiece('nothing saved: nothing to go on from', 'canContinue', [F({ heldBytes: 0 })], false, { alsoNaive: true });
  checkPiece('the whole file saved: nothing to go on with', 'canContinue', [F({ heldBytes: 1000 })], false);
  checkPiece('a saved figure that is not whole bytes: no', 'canContinue', [F({ heldBytes: 400.5 })], false);
  checkPiece('no row: no', 'canContinue', [null], false, { alsoNaive: true });

  const P = (index, start, bytes) => ({ index, start, bytes });
  checkPiece('parts in a row: all of them', 'heldPrefix', [[P(0, 0, 8), P(1, 8, 8), P(2, 16, 4)]], { parts: 3, bytes: 20 }, { alsoNaive: true });
  checkPiece('a gap: only the parts before it count', 'heldPrefix', [[P(0, 0, 8), P(1, 10, 8)]], { parts: 1, bytes: 8 });
  checkPiece('a missing part: only the parts before it', 'heldPrefix', [[P(0, 0, 8), P(2, 16, 8)]], { parts: 1, bytes: 8 });
  checkPiece('a first part that does not start at 0: nothing', 'heldPrefix', [[P(0, 4, 8)]], { parts: 0, bytes: 0 });
  checkPiece('a broken part (-1): only the parts before it', 'heldPrefix', [[P(0, 0, 8), P(1, 8, -1), P(2, 16, 8)]], { parts: 1, bytes: 8 });
  checkPiece('no part: nothing', 'heldPrefix', [[]], { parts: 0, bytes: 0 }, { alsoNaive: true });

  checkPiece('a resume asks for room for the REST of the file', 'restBytes', [1000, 400], 600);
  checkPiece('nothing saved: the whole file', 'restBytes', [1000, 0], 1000, { alsoNaive: true });
  checkPiece('no saved figure: the whole file', 'restBytes', [1000, null], 1000, { alsoNaive: true });
  checkPiece('a saved figure at the total is not part of this file', 'restBytes', [1000, 1000], 1000, { alsoNaive: true });
  checkPiece('a negative saved figure is ignored', 'restBytes', [1000, -5], 1000, { alsoNaive: true });

  checkPiece('"104 MB of 222 MB saved"', 'savedWords', [104_000_000, 222_000_000], '104 MB of 222 MB saved');
  checkPiece('no total: the saved figure alone', 'savedWords', [4_500_000, null], '4.5 MB saved');
}

// ---------------------------------------------------------------------------
section('openVerdict and dueOnOpen: what starts again by itself when the app opens');
// ---------------------------------------------------------------------------
{
  // It spends data with no press, on every open, until each download ends —
  // so: only what was pressed, in the order pressed, never a refusal a restart
  // cannot fix, and never where two tabs could both start it (no Web Locks).
  const NOW = 2_000_000_000_000;
  const DAY = 24 * 60 * 60 * 1000;
  const S = { proxied: true, validator: '"e1"', total: 1000, heldBytes: 400 };
  const row = (o) => ({ key: 'k', state: 'queued', queuedAt: NOW - 1000, updatedAt: NOW - 1000, heldBytes: 0, ...o });
  compare('PARTIAL_KEEP_MS is seven days', PARTIAL_KEEP_MS, 7 * DAY);
  checkPiece('a download that waited starts again (Web Locks)', 'openVerdict', [row({}), NOW, true], 'restart', { alsoNaive: true });
  checkPiece('one that ran starts again', 'openVerdict', [row({ state: 'running', ...S }), NOW, true], 'restart', { alsoNaive: true });
  checkPiece('a connection failure starts again', 'openVerdict', [row({ state: 'failed', end: 'connection' }), NOW, true], 'restart', { alsoNaive: true });
  checkPiece('a no-space failure with saved parts waits for RETRY', 'openVerdict', [row({ state: 'failed', end: 'no-space', ...S }), NOW, true], 'failed');
  checkPiece('a host that sent nothing waits for RETRY', 'openVerdict', [row({ state: 'failed', end: 'no-progress', ...S }), NOW, true], 'failed');
  checkPiece('a failure with no end recorded waits, it does not start', 'openVerdict', [row({ state: 'failed' }), NOW, true], 'failed');
  checkPiece('with no Web Locks, one that waited is paused: nothing starts by itself', 'openVerdict', [row({}), NOW, false], 'paused');
  checkPiece('with no Web Locks, a connection failure shows its failure', 'openVerdict', [row({ state: 'failed', end: 'connection' }), NOW, false], 'failed');
  checkPiece('a row that starts again does not age', 'openVerdict', [row({ updatedAt: NOW - 30 * DAY }), NOW, true], 'restart', { alsoNaive: true });
  checkPiece('a failure untouched for seven days expires', 'openVerdict', [row({ state: 'failed', end: 'no-space', ...S, updatedAt: NOW - 7 * DAY }), NOW, true], 'expired');
  checkPiece('a paused row expires after seven days', 'openVerdict', [row({ updatedAt: NOW - 8 * DAY }), NOW, false], 'expired');

  // A host that always breaks late cost the file's size on every open, for
  // ever (#825 review): three opens in a row start it, then it waits for a tap.
  compare('MAX_RESTARTS is three', MAX_RESTARTS, 3);
  checkPiece('a download that started again twice starts a third time', 'openVerdict', [row({ state: 'running', ...S, restarts: 2 }), NOW, true], 'restart', { alsoNaive: true });
  checkPiece('...and after three it waits for a tap, paused', 'openVerdict', [row({ state: 'running', ...S, restarts: 3 }), NOW, true], 'paused');
  checkPiece('a connection failure that started again three times waits for RETRY', 'openVerdict', [row({ state: 'failed', end: 'connection', restarts: 3 }), NOW, true], 'failed');
  checkPiece('...and then ages like any row that waits', 'openVerdict', [row({ state: 'failed', end: 'connection', restarts: 3, updatedAt: NOW - 7 * DAY }), NOW, true], 'expired');
  checkPiece('a count that is not a number counts as none', 'openVerdict', [row({ restarts: 'x' }), NOW, true], 'restart', { alsoNaive: true });
  checkPiece('a row at the limit is left out of the restarts', 'dueOnOpen',
    [[row({ key: 'a', queuedAt: 1 }), row({ key: 'x', queuedAt: 0, restarts: 3 }), row({ key: 'b', queuedAt: 2, restarts: 2 })], NOW, true], ['a', 'b']);

  checkPiece('the order pressed, not the order stored', 'dueOnOpen',
    [[row({ key: 'b', queuedAt: 2 }), row({ key: 'a', queuedAt: 1 }), row({ key: 'c', queuedAt: 3 })], NOW, true], ['a', 'b', 'c']);
  checkPiece('a no-space failure is left out', 'dueOnOpen',
    [[row({ key: 'a', queuedAt: 1 }), row({ key: 'x', state: 'failed', end: 'no-space', ...S, queuedAt: 0 }), row({ key: 'b', queuedAt: 2 })], NOW, true], ['a', 'b']);
  checkPiece('with no Web Locks, none', 'dueOnOpen', [[row({ key: 'a' })], NOW, false], []);
  checkPiece('two pressed in one millisecond keep the order given', 'dueOnOpen',
    [[row({ key: 'b', queuedAt: 5 }), row({ key: 'a', queuedAt: 5 })], NOW, true], ['b', 'a'], { alsoNaive: true });
}

// ---------------------------------------------------------------------------
section('A track or a row with saved parts is charged only the rest');
// ---------------------------------------------------------------------------
{
  // A press continues from the saved parts, so the plan's number — and the
  // room check before the press — count the rest of the file, never all of it.
  const T1 = { url: 'https://d12wklypp119aj.cloudfront.net/track/eeb873c6-3c82-4c2e-ac8c-9cd3368f446e', bytes: 5549180 };
  const T2 = { url: 'https://op3.dev/e,pg=537df90e-0cc4-535b-84d0-dcb3ca87f1f8/https://d12wklypp119aj.cloudfront.net/track/time', bytes: 1858990 };
  checkAlbum('an album track with 2 MB saved is charged the rest',
    [{ ...T1, held: 2000000, state: 'none' }, { ...T2, state: 'none' }],
    { fetch: [0, 1], knownBytes: 5549180 - 2000000 + 1858990, unknownSize: 0, done: 0, active: 0, total: 2 });
  checkAlbum('a track that came back on open is downloading: not queued again, not charged',
    [{ ...T1, held: 2000000, state: 'active' }, { ...T2, state: 'none' }],
    { fetch: [1], knownBytes: 1858990, unknownSize: 0, done: 0, active: 1, total: 2 });
  checkBatch('a NEW EPISODES row with saved parts is charged the rest',
    [{ guid: 'g-hgh', url: HGH, bytes: 162000000, held: 62000000, state: 'none' }, { guid: 'g-pod', url: PODTRAC, bytes: 54000000, state: 'none' }],
    { fetch: [0, 1], knownBytes: 154000000, unknownSize: 0, done: 0, active: 0, total: 2, rows: [0, 1], overRoom: 0, streams: [], left: [] });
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
  // "Music is music, everything else is a podcast": an old record and a
  // playlist's track land under Podcasts, beside a switch that keeps them.
  const naiveSection = (m) => (m === 'music' ? 'music' : 'podcasts');
  // The wording that shipped: ONE sentence for both causes, blaming the network
  // for a host that was up and serving the same file to <audio>.
  const naiveMsg = (host) => `Could not reach ${host} to download this episode.`;
  // The obvious wrong one: append the URL raw, so the feed author's own query
  // string becomes parameters on OUR route.
  const naiveProxy = (u) => `/api/audio?url=${u}`;
  // The piece rules as someone writes them first: trust what arrives.
  const NAIVE_PIECE = {
    parseResumeFrom: (raw) => (raw === null ? 0 : parseInt(raw, 10)),
    sourceValidator: (h) => h.etag ?? h['last-modified'] ?? null,
    pieceVerdict: (status) => (status >= 200 && status < 300 ? { ok: true } : { ok: false, why: 'no-range' }),
    pieceMatches: () => 'ok',
    resumeVerdict: () => 'resume',
    stoppedShortMessage: () => 'The download stopped before the end of the episode. Retry it.',
    // The read broke, so it says the connection broke: every time.
    brokenReadMessage: (_p, r, t) => brokeOffMessage(r, t),
    // Before: only a SHORT file was caught; a longer one was stored as whole.
    endedLong: () => false,
    // Before: every failed put was "no space", in one sentence with no numbers.
    isQuotaError: () => true,
    noSpaceMessage: () => 'Not enough space — remove a download to make room.',
    storeFailedMessage: () => 'Not enough space — remove a download to make room.',
    // The lengths add up to the size, so the file is whole: blind to a gap and
    // an overlap of the same length, to a duplicate part, and to parts out of order.
    partsVerdict: (parts, size) => (parts.reduce((n, x) => n + x.bytes, 0) === size ? 'whole' : 'short'),
    // No record names it, so nothing needs it: deletes the run another tab is
    // writing right now, whose record does not exist until its last part does.
    // What the Cache path did for a direct download: the host's type, whatever it is.
    blobMediaType: (host) => host ?? 'audio/mpeg',
    // Keep every row, keep its parts, and start it again on every open: a
    // no-space refusal then repeats on every open, spending data for nothing.
    partialEndVerdict: () => ({ keepParts: true, keepRow: true, restart: true }),
    // Bytes on disk, so they can go on: a direct download's cannot.
    canContinue: (f) => (f?.heldBytes ?? 0) > 0,
    // The sum of the parts: counts a part after a gap, and the next piece is then
    // asked from a byte the file on disk does not reach.
    heldPrefix: (parts) => ({ parts: parts.length, bytes: parts.reduce((n, p) => n + p.bytes, 0) }),
    // The whole file: the saved bytes are already in the usage, counted twice.
    restBytes: (total) => total,
    // Every row starts again: also a no-space refusal, also with no Web Locks.
    openVerdict: () => 'restart',
    dueOnOpen: (rows) => rows.map((r) => r.key),
    savedWords: (held) => `${held} bytes saved`,
    orphanRuns: (rows, live) => {
      const out = [];
      for (const r of rows) {
        if (live.includes(r.run) || out.some((o) => o.key === r.key && o.run === r.run)) continue;
        out.push({ key: r.key, run: r.run });
      }
      return out;
    },
  };
  // What someone writes when "download the album" looks like a loop: every row,
  // and the sum of every `<enclosure length>` the feed printed.
  // What someone writes when grouping looks like a one-liner: bucket by
  // `feedGuid`, emit every bucket as a group, in the order met.
  const naiveGroups = (records) => {
    const m = new Map();
    for (const r of records) m.set(r.feedGuid, [...(m.get(r.feedGuid) ?? []), r]);
    return [...m.entries()].map(([g, rs]) => ({ kind: 'show', id: `guid:${g}`, records: rs }));
  };
  // Narrow first, group after: the found song of an album arrives as a plain row, and the
  // artist is not looked at.
  const naiveFind = (typed, records) => {
    const w = typed.trim().toLowerCase();
    const left = records.filter((r) => `${r.title} ${r.feedTitle}`.toLowerCase().includes(w));
    return groupDownloads(left).map((item) => ({ item, by: 'name', all: item.kind === 'one' ? [item.record] : item.records }));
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
  const naiveBatch = (rows) => ({ ...naiveAlbum(rows), rows: rows.map((_, i) => i), overRoom: 0, streams: [], left: [] });
  // ...and for a playlist: every row the page returned, and nothing left out.
  const naivePlaylist = (rows) => ({ ...naiveAlbum(rows), skipped: { missing: 0, unasked: 0, video: 0, other: 0 } });
  // ...and what they write for one row: the three steps in order, the row
  // removed at the end, whatever happened on the way.
  const naiveStep = (f) => {
    if (!f.downloadTried && !f.stored) return 'download';
    if (!f.enqueueTried && !f.queued) return 'enqueue';
    return 'remove';
  };

  // The gate's wrong versions. One factory, one knob each.
  const naiveGate = ({ cap = 2, judge = 'trailing', sticky = false, restart = true } = {}) => class {
    running = new Map();
    waiting = [];
    ask(k, now) { if (!this.running.has(k) && !this.waiting.includes(k)) this.waiting.push(k); return this.fill(now); }
    leave(k, now) { this.running.delete(k); this.waiting = this.waiting.filter((x) => x !== k); return this.fill(now); }
    bytes(k, b, now) { const m = this.running.get(k); if (m) { m.bytes = b; m.samples.push({ t: now, bytes: b }); } }
    tick(now) { return this.fill(now); }
    restartWindows(now) {
      if (!restart) return;
      for (const m of this.running.values()) { m.startedAt = now; m.samples = [{ t: now, bytes: m.bytes }]; }
    }
    slow(m, now) {
      if (m.wasSlow) return true;
      const W = SLOW_DOWNLOAD_WINDOW_MS;
      const R = SLOW_DOWNLOAD_BYTES_PER_SEC;
      const span = judge === 'early' ? Math.min(W, now - m.startedAt) : W;
      let s;
      if (judge === 'always') s = true;
      else if (judge === 'average') s = now - m.startedAt >= W && (m.bytes * 1000) / (now - m.startedAt) < R;
      else if (span <= 0 || now - m.startedAt < span) s = false;
      else {
        let base = m.samples[0];
        for (const x of m.samples) { if (x.t > now - span) break; base = x; }
        s = (m.bytes - base.bytes) * 1000 < R * span;
      }
      if (sticky && s) m.wasSlow = true;
      return s;
    }
    fill(now) {
      const out = [];
      const admits = () => this.running.size === 0
        || (this.running.size < cap && [...this.running.values()].every((m) => this.slow(m, now)));
      while (this.waiting.length && admits()) {
        const k = this.waiting.shift();
        this.running.set(k, { startedAt: now, bytes: 0, samples: [{ t: now, bytes: 0 }] });
        out.push(k);
      }
      return out;
    }
  };
  const NAIVE_GATES = {
    // StableKraft's shape at two: no gate at all.
    pool2: naiveGate({ judge: 'always' }),
    // The obvious meter: bytes over time since the start.
    average: naiveGate({ judge: 'average' }),
    // Judged at the first tick, before a window has passed.
    early: naiveGate({ judge: 'early' }),
    // "Both are slow, so let one more in."
    cap3: naiveGate({ cap: 3 }),
    // Slow once, slow for good.
    sticky: naiveGate({ sticky: true }),
    // A freeze that leaves the windows as they were.
    noRestart: naiveGate({ restart: false }),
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
        case 'delAfter': return JSON.stringify(real ? deletesAfterPlay(...v.args) : naiveDelAfter(...v.args));
        case 'section': return JSON.stringify(real ? downloadSection(...v.args) : naiveSection(...v.args));
        case 'msg': return JSON.stringify(real ? downloadFailureMessage(...v.args) : naiveMsg(...v.args));
        case 'proxy': return JSON.stringify(real ? proxiedAudioUrl(...v.args) : naiveProxy(...v.args));
        case 'album': return JSON.stringify(real ? albumPlan(...v.args) : naiveAlbum(...v.args));
        case 'batch': return JSON.stringify(real ? newEpisodesBatchPlan(...v.args) : naiveBatch(...v.args));
        case 'playlist': return JSON.stringify(real ? playlistPlan(...v.args) : naivePlaylist(...v.args));
        case 'step': return JSON.stringify(real ? batchStep(...v.args) : naiveStep(...v.args));
        // What the screen said before: the browser's own words.
        case 'broke': return JSON.stringify(real ? brokeOffMessage(...v.args) : 'network error');
        case 'piece': return JSON.stringify(real ? PIECE_FNS[v.fn](...v.args) : NAIVE_PIECE[v.fn](...v.args));
        case 'gate': return JSON.stringify(simulateGate(real ? DownloadSlots : NAIVE_GATES[v.naive], gateRuns[v.args[0]]));
        case 'groups': return JSON.stringify(shape(real ? groupDownloads(...v.args) : naiveGroups(...v.args)));
        case 'find': return JSON.stringify(findShape(real ? runFind(...v.args) : naiveFind(...v.args)));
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
