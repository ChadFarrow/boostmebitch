import type {
  Podcast, ValueBlock, ValueRecipient, Episode, AlternateEnclosure,
  BoostResult, StoredBoostLeg, ChapterEntry, ValueTimeSplit, LiveShow,
  QueueItem, HistoryItem, StoredBoost, FavoriteEpisode, NewEpisodeMarks, PlaylistMark, EarlierRow,
} from './types';
import type { CommunityPlaylistSummary } from './community/rules';

// True when the feed is a Podcasting 2.0 music album (`<podcast:medium>music`).
// Case-insensitive — PI doesn't normalize the tag. Drives album-specific UI
// (play overlay, track list, row-tap-to-play, track-order sort).
export function isMusicMedium(podcast: Pick<Podcast, 'medium'>): boolean {
  return podcast.medium?.toLowerCase() === 'music';
}

/**
 * The Podcasting 2.0 **list mediums**.
 *
 * The spec gives every medium an `L`-suffixed counterpart meaning "a List of
 * that kind of content", and says a list feed "is intended to exclusively
 * contain one or more `<podcast:remoteItem>`s" — no `<item>` elements at all.
 * So this set, not `musicL` alone, is what "a Podcasting 2.0 playlist" means.
 *
 * **An ALLOWLIST, never `endsWith('l')`.** No standard medium happens to end in
 * `l` today, so the loose test would pass right now and quietly widen the moment
 * one does — and any feed writing `medium="cool"` would already be read as a
 * playlist, which is the same over-match `isLnurlOnlyAddress` documents for
 * suffix tests. Adding a medium here is a deliberate act.
 *
 * Lowercase because the wire spelling is mixed-case (`musicL`) and the RSS
 * parsers lowercase it while Podcast Index returns the tag verbatim.
 */
const LIST_MEDIUMS = new Set([
  'podcastl', 'musicl', 'videol', 'filml', 'audiobookl',
  'newsletterl', 'blogl', 'publisherl', 'coursel', 'mixedl',
]);

/**
 * True when the feed is a Podcasting 2.0 **playlist** — a channel with no
 * `<item>` elements whose contents are channel-level `<podcast:remoteItem>`
 * entries pointing at items in other people's feeds.
 *
 * **Deliberately NOT folded into `isMusicMedium`.** A playlist wants most of
 * what that gate turns on — row-tap-to-play, auto-advance, no chapters, its
 * transcript called "Lyrics", TRACK vocabulary — but must not get its other two, and both
 * would fail silently:
 *
 *   - `isMusicMedium` renders the WHOLE list with no pagination, because an
 *     album is a few dozen tracks and its order is the running order of the
 *     record. A playlist is an archive: the live HGH one holds 1217 distinct
 *     tracks, and each row's cover is a separate image.
 *   - `compareEpisodeOrder(true)` sorts by `<podcast:season>`/`<podcast:episode>`,
 *     i.e. disc and track number. A playlist's tracks come from hundreds of
 *     DIFFERENT albums, each numbering from 1, so that sort interleaves every
 *     album's track 1, then every track 2 — scrambling the one ordering the
 *     document actually asserts, with nothing on screen reporting a fault.
 *
 * So each site opts in by name. Case-insensitive because PI returns the tag's
 * own `musicL` spelling while the RSS parsers lowercase it.
 */
export function isPlaylistMedium(podcast: Pick<Podcast, 'medium'>): boolean {
  return LIST_MEDIUMS.has(podcast.medium?.toLowerCase() ?? '');
}

/**
 * How a boost note describes a song played from a PLAYLIST. Pure; the note
 * builder wires it. `container` is the playlist (`podcast`) when it is a list
 * medium AND the episode names a feed with a guid different from the
 * playlist's — an RSS-preview playlist has NO guid of its own, so a missing
 * guid on the playlist still differs. Any other pairing is the ordinary case,
 * `container: null`, `show === podcast`. For every container `show` is the
 * track's OWN feed via `ownShowOf`, an allowlist rewrite that carries none of
 * the playlist's facts (`nostrNpubs` stays undefined: the curator is tagged
 * through `container`, never copied onto the album), so a guid-less playlist is
 * not named twice. `hosted` is true for a playlist this deploy serves, whose
 * note uses the brand's own wording.
 */
export function playlistBoostContext(
  podcast: Podcast,
  episode: Episode | undefined,
  hostedFeedPrefix: string,
): { container: Podcast | null; show: Podcast; hosted: boolean } {
  const container = episode?.podcastGuid
    && isPlaylistMedium(podcast)
    && episode.podcastGuid !== podcast.podcastGuid
    ? podcast
    : null;
  const show = container && episode ? ownShowOf(episode, podcast) : podcast;
  return { container, show, hosted: !!container?.url?.startsWith(hostedFeedPrefix) };
}

/**
 * The "heard on" block of a boost note: ONE credit line, and no link. The
 * playlist's link was dropped on 2026-11-19 (Chad, after a beta note): a client
 * unfurls it to the site's general card, because a playlist page has no title of
 * its own, so the note carried one more card that said nothing. The playlist's
 * `podcast:guid:` `i` tag still records it, with that link as its hint.
 *
 * Since 2026-11-29 the playlist's page is back in the body, as the note's one
 * link line with NO scheme (`noteSiteLine`), which no client draws a card for —
 * not as an `https://` line in this block.
 */
export function heardOnLines(container: Podcast, makerNpub: string | null): string[] {
  return [`🎧 Heard on ${container.title}${makerNpub ? ` by nostr:${makerNpub}` : ''}`];
}

/**
 * The query parameter that names a show's guid in an app link: `playlist` for a
 * playlist, `album` for an album (`medium` `music`), `podcast` for everything
 * else (Chad, 2026-11-20: "the url links need playlist also", as the feed
 * addresses do, and then "albums: yes"). Read by the address-bar mirror
 * (`viewUrl`) and the SHARE links (`showShareUrl`), so the two cannot disagree.
 * It follows the same gates as `targetWord`'s container word, so a link says
 * what the SHARE button that copies it says.
 *
 * Writing is the only half that changed. `?podcast=<guid>` still opens a
 * playlist and an album, and must forever: every boost note carries one, and a
 * signed note cannot be edited (`linkedShowGuid`).
 */
export type ShowLinkParam = 'playlist' | 'album' | 'podcast';
export function showLinkParam(show: Pick<Podcast, 'medium'> | undefined): ShowLinkParam {
  if (!show) return 'podcast';
  if (isPlaylistMedium(show)) return 'playlist';
  return isMusicMedium(show) ? 'album' : 'podcast';
}

/**
 * What a `?playlist=` value names. Two spellings share the parameter: the
 * playlist's GUID, written for every playlist that has one, and its FEED URL,
 * written for one with no guid (a feed Podcast Index has not indexed may have
 * none to restore by). A feed URL is always http(s) here — `/api/playlist` and
 * `safeFetch` refuse any other scheme — and a guid never is, so the scheme
 * tells them apart. Null for an empty value.
 */
export function readPlaylistParam(
  value: string | null | undefined,
): { guid: string; feedUrl?: undefined } | { feedUrl: string; guid?: undefined } | null {
  const v = value?.trim();
  if (!v) return null;
  // A Nostr-only playlist (kind 32333) is named by its `naddr1…`, read as a
  // `feedUrl` so `loadPlaylistPage` takes it (lib/nostr/playlists.ts); as a
  // `guid` it would go to Podcast Index, which has never heard of it.
  return /^https?:\/\//i.test(v) || isNostrPlaylistRef(v) ? { feedUrl: v } : { guid: v };
}

/**
 * True for a value that names a Nostr-only playlist (an `naddr1…`) rather than a
 * feed URL or a guid. A prefix test only: the decode, and the check that the
 * naddr is of the playlist kind, are `decodePlaylistNaddr`'s.
 */
export function isNostrPlaylistRef(value: string | null | undefined): boolean {
  return typeof value === 'string' && /^naddr1[02-9ac-hj-np-z]{20,}$/.test(value.trim());
}

/**
 * The most feed URLs one `/api/playlist-counts` request takes. The client
 * splits a longer list (`countBatches`) and the route refuses one past it
 * (`countRequestUrls`), so the two cannot drift.
 *
 * It bounds what ONE request makes the server read; `FEED_FANOUT` bounds how
 * many of those reads are in flight. Neither is the other (docs/security.md, "A
 * cap on the ITEM COUNT is not a cap on the FAN-OUT"). 24 held ChadF's 18 and
 * the Community seven (2026-11-28) in two requests, and keeps the query string
 * near 4 KB. A longer section takes one more request per 24.
 */
export const PLAYLIST_COUNT_MAX = 24;
/** The longest feed URL either side sends or reads (`/api/playlist`'s own cap). */
const COUNT_URL_MAX_LENGTH = 2048;

/**
 * The feed URLs a `/api/playlist-counts` request names, or null to refuse it.
 *
 * Refuses the WHOLE request — more than `PLAYLIST_COUNT_MAX` entries, an entry
 * past 2048 characters, or one that is not http(s) — rather than trimming it to
 * what fits: the client never sends one, so a refusal is a caller to answer
 * 400, and silently counting the first 24 would leave the rest with no count
 * and no reason. Blank entries are skipped, repeats are read once, and the
 * order is kept. Null for an empty list too: there is nothing to answer.
 */
export function countRequestUrls(raw: readonly string[]): string[] | null {
  if (raw.length > PLAYLIST_COUNT_MAX) return null;
  const out: string[] = [];
  for (const entry of raw) {
    const u = entry.trim();
    if (!u) continue;
    if (u.length > COUNT_URL_MAX_LENGTH || !/^https?:\/\//i.test(u)) return null;
    if (!out.includes(u)) out.push(u);
  }
  return out.length ? out : null;
}

/**
 * The `/api/playlist-counts` requests for a list of feed URLs: each a sorted,
 * deduplicated batch of at most `PLAYLIST_COUNT_MAX`.
 *
 * SORTED so a page asking about the same set asks with the same query string,
 * whatever order its rows arrived in: the route's answer is public and shared-
 * cached, and two spellings of one set would be two cache entries and two reads
 * of every feed. Entries the route would refuse (blank, not http(s), too long)
 * are dropped here, because one of them would refuse the whole batch.
 */
export function countBatches(urls: readonly (string | undefined)[]): string[][] {
  const keep = [...new Set(
    urls
      .map((u) => u?.trim() ?? '')
      .filter((u) => u && u.length <= COUNT_URL_MAX_LENGTH && /^https?:\/\//i.test(u)),
  )].sort();
  const out: string[][] = [];
  for (let i = 0; i < keep.length; i += PLAYLIST_COUNT_MAX) out.push(keep.slice(i, i + PLAYLIST_COUNT_MAX));
  return out;
}

/**
 * The track counts a `/api/playlist-counts` answer carries, for the URLs that
 * were ASKED and nothing else.
 *
 * A key the answer leaves out is "could not read that feed" and stays out: a
 * row with no answer shows no count, never `0 tracks`, which would be a claim
 * that the playlist is empty. Only a non-negative safe integer is a count, so a
 * string, a fraction or a negative from a broken or older answer is dropped
 * rather than printed. A true 0 (a list that holds no track yet) is kept.
 */
export function readTrackCounts(body: unknown, asked: readonly string[]): Record<string, number> {
  const out: Record<string, number> = {};
  const counts = (body as { counts?: unknown } | null)?.counts;
  if (!counts || typeof counts !== 'object' || Array.isArray(counts)) return out;
  for (const u of asked) {
    if (!Object.prototype.hasOwnProperty.call(counts, u)) continue;
    const n = (counts as Record<string, unknown>)[u];
    if (typeof n === 'number' && Number.isSafeInteger(n) && n >= 0) out[u] = n;
  }
  return out;
}

/**
 * The `makers` of a `/api/playlist-counts` answer: feed URL -> the hex pubkeys
 * its `<podcast:txt purpose="npub">` names (`parseFeedMakers`).
 *
 * Only keys the client ASKED about, only lower-case 64-hex pubkeys, at most four
 * a feed: anything else is dropped, never guessed. `/playlists` compares them to
 * the signed-in key, and a match lists the feed under "My music playlists"
 * (Chad, 2026-12-14). An absent URL is "names no maker, or could not read it".
 */
export function readPlaylistMakers(body: unknown, asked: readonly string[]): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  const makers = (body as { makers?: unknown } | null)?.makers;
  if (!makers || typeof makers !== 'object' || Array.isArray(makers)) return out;
  for (const u of asked) {
    if (!Object.prototype.hasOwnProperty.call(makers, u)) continue;
    const list = (makers as Record<string, unknown>)[u];
    if (!Array.isArray(list)) continue;
    const keys = [...new Set(list.filter((k): k is string => typeof k === 'string' && /^[0-9a-f]{64}$/.test(k)))].slice(0, 4);
    if (keys.length) out[u] = keys;
  }
  return out;
}

/**
 * The show guid a link names: `?podcast=<guid>`, else `?album=<guid>`, else
 * `?playlist=<guid>`. `get` reads one query parameter, so the client's
 * `URLSearchParams` and the server's `searchParams` record share one rule. The
 * restore, the link preview and the preload hint all ask this, so an `?album=`
 * or `?playlist=` link opens, unfurls and preloads exactly as its `?podcast=`
 * spelling does.
 *
 * **It never checks that the name matches the medium.** All three resolve
 * through one guid lookup, and the mirror then writes the right name, so an old
 * `?podcast=` link to an album, or a hand-typed `?album=` to a podcast, opens
 * the show and corrects the address bar. A check here could only refuse a link
 * that works.
 */
export function linkedShowGuid(get: (name: ShowLinkParam) => string | null | undefined): string | undefined {
  return get('podcast') || get('album') || readPlaylistParam(get('playlist'))?.guid || undefined;
}

/**
 * Feeds whose rows are TRACKS rather than episodes: a row tap plays instead of
 * opening a detail page, the header cover is a play button, playback
 * auto-advances, and chapters/transcripts are suppressed.
 *
 * **Music and `musicL` ONLY — this is deliberately narrower than
 * `isPlaylistMedium`.** A `podcastL` playlist is a list of PODCAST EPISODES
 * (the LocalBitcoiners community playlist is one), and an episode row has to
 * open the detail view: its show notes, chapters, transcript and discussion are
 * the reason somebody taps it, and a tap that started playback instead would
 * put them out of reach with no other way in.
 *
 * So the two gates answer two different questions — *is this a playlist* (how it
 * PAGES) versus *are its rows tracks* (how a row BEHAVES) — and a feed can be
 * the first without being the second. Collapsing them looks like a
 * simplification and silently turns every podcast playlist into a jukebox.
 */
export function playsAsTracks(podcast: Pick<Podcast, 'medium'>): boolean {
  return isMusicMedium(podcast) || podcast.medium?.toLowerCase() === 'musicl';
}

/**
 * Does the now-playing item read its EPISODE's chapters and transcript? The ONE
 * gate for both (`chapterUrlFor`, `transcriptSourceFor`), pinned by
 * `check:musicl`. No for nothing playing, a live item, and anything that plays
 * as tracks.
 *
 * **`playsAsTracks`, never `isMusicMedium`.** The podcast of a playlist row is
 * the PLAYLIST, while the track is from somebody's album, and an album can write
 * `<podcast:chapters>`: a podhome music feed writes ONE chapter per track, "100
 * sats from ChadF". With `isMusicMedium` those loaded for a `musicL` row and
 * `buildChapterNav` took ⏮/⏭ over — one chapter has no next chapter, so ⏭
 * greyed out over a playlist with 40 tracks to go, and a spent chapter override
 * falls through to the listen queue only, never to the playlist (Chad's iPhone,
 * 2026-11-22, #647). The same track played from its album read none.
 */
export function readsEpisodeDocs(
  current: { episode: Pick<Episode, 'liveStatus'>; podcast: Pick<Podcast, 'medium'> } | null,
): boolean {
  return !!current && current.episode.liveStatus !== 'live' && !playsAsTracks(current.podcast);
}

/**
 * Does the now-playing item read its OWN `<podcast:transcript>`? The gate
 * `transcriptSourceFor` asks, pinned by `check:musicl`. No for nothing playing
 * and a live item; yes for everything else, a track included.
 *
 * **Deliberately NOT `readsEpisodeDocs`.** The two shared one gate until
 * 2026-11-26, when Chad asked for lyrics ("some tracks have transcripts like
 * some of Heycitizens stuff"): a track's transcript IS its lyrics, and the
 * HeyCitizen album writes an SRT on 13 of its 19 items. What keeps chapters off
 * a track is #647 — a chapter list takes ⏮/⏭ over through `buildChapterNav`,
 * and a one-chapter album item greyed ⏭ out over a whole playlist. A transcript
 * drives no transport control, so that reason does not reach it, and folding
 * the two back together would turn the lyrics off again with nothing on screen
 * to say why. The label is `transcriptWord`'s.
 */
export function readsTranscript(
  current: { episode: Pick<Episode, 'liveStatus'> } | null,
): boolean {
  return !!current && current.episode.liveStatus !== 'live';
}

/**
 * What the item's transcript is called on screen: "Lyrics" when the rows are
 * songs (`playsAsTracks` — a `music` album and a `musicL` playlist), and
 * "Transcript" for everything else, a `podcastL` row included (its rows are
 * podcast episodes, so its transcript is a transcript).
 */
export function transcriptWord(podcast: Pick<Podcast, 'medium'> | null | undefined): 'Lyrics' | 'Transcript' {
  return podcast && playsAsTracks(podcast) ? 'Lyrics' : 'Transcript';
}

/** How long before the end (wall-clock seconds) `advanceBeforeEnd` moves on. */
export const HIDDEN_ADVANCE_LEAD_SEC = 1;

/**
 * Should a HIDDEN iPhone page move to the next item NOW, before this one ends?
 * `<Player>` asks on every `timeupdate`, and moves through the same step an
 * ending takes. Pinned by `check:queue`.
 *
 * **Why an iPhone in the background cannot simply wait for `ended`.** WebKit
 * deactivates the audio session when the last playing session is audio that
 * has ENDED (`MediaSessionManagerCocoa::sessionWillEndPlayback`), and that rule
 * has no background test. The iOS rule beside it skips deactivation on a plain
 * pause in the background, and Apple documents the reason: a nonmixable audio
 * session cannot be made active while the app is in the background
 * (`AVAudioSession.ErrorCode.cannotInterruptOthers`). So the next track's
 * `play()` is accepted and sits at HAVE_METADATA until the app is on screen
 * again: reported from Chad's iPhone on 2026-11-22 (#647), where it played 41 ms
 * after `vis state=visible`. A source swapped while the old one still PLAYS
 * never ends, so the session stays active — the lock-screen ⏭'s path.
 *
 * Yes only when ALL of these hold, so the foreground, Android and the desktop
 * keep every second of every track:
 * - the page is hidden, on iOS, playing, and something DIFFERENT plays next;
 * - it has not already moved on for this item (`done`);
 * - the time left, at the playback rate, is more than 0 and at most the lead
 *   (an element AT its end is ended, and its `ended` handler owns it);
 * - the duration is finite and over two leads (a stream has no end, and a
 *   shorter track would be skipped from its first second).
 */
export function advanceBeforeEnd(s: {
  hidden: boolean;
  ios: boolean;
  paused: boolean;
  hasNext: boolean;
  done: boolean;
  currentTime: number;
  duration: number;
  playbackRate: number;
}): boolean {
  if (!s.hidden || !s.ios || s.paused || !s.hasNext || s.done) return false;
  if (!Number.isFinite(s.duration) || s.duration <= 2 * HIDDEN_ADVANCE_LEAD_SEC) return false;
  const rate = Number.isFinite(s.playbackRate) && s.playbackRate > 0 ? s.playbackRate : 1;
  const left = (s.duration - s.currentTime) / rate;
  return left > 0 && left <= HIDDEN_ADVANCE_LEAD_SEC;
}

/**
 * The picture BMB makes for a PLAYLIST whose own cover fails: the 2 x 2 grid of
 * its songs' covers (`/api/playlist-cover`). For `<PodcastCover>`'s
 * `fallbackSrc`, the rung after the feed's own cover. Undefined for anything
 * that is not a playlist, or with no http(s) feed URL to read the songs from.
 * A playlist BMB hosts never reaches it: its cover route always answers.
 */
export function playlistCoverFallback(p: Pick<Podcast, 'medium' | 'url'>): string | undefined {
  if (!isPlaylistMedium(p) || !p.url || !/^https?:\/\//i.test(p.url) || p.url.length > 2048) return undefined;
  // `v` names the cover STYLE. The answer is cached a day in the browser, so a
  // change of style must change the address, or a phone that loaded the old
  // picture keeps it (2: v4vmusic playlists moved from the grid to the first song;
  // 3: the grid passes over a picture it already has).
  return `/api/playlist-cover?feedUrl=${encodeURIComponent(p.url)}&v=${PLAYLIST_COVER_STYLE}`;
}

/** Bump when `/api/playlist-cover` draws a different picture for the same feed. */
export const PLAYLIST_COVER_STYLE = 3;

/**
 * Whether a row can be played at all.
 *
 * **A playlist row is the only one that can answer no, and it is not an edge
 * case — it is a normal row on a normal list.** `/api/playlist` yields one row
 * per `<podcast:remoteItem>` whatever Podcast Index said about it, because a
 * dropped row makes the playlist look shorter than the curator published it. An
 * unresolved row therefore carries the two guids and an EMPTY `enclosureUrl`,
 * and `play()` with an empty enclosure puts a dead track in the player: the
 * transport says it is playing, nothing comes out, and the only way back is to
 * pick another row by hand.
 *
 * `<EpisodeList>` already suppresses the tap and the header's ▶ on such a row.
 * This is the same test for the paths that arrive at a row without anybody
 * choosing it — auto-advance at the end of a track, and ⏮/⏭.
 */
export function isPlayableRow(e: Pick<Episode, 'enclosureUrl' | 'unresolved'>): boolean {
  return !e.unresolved && !!e.enclosureUrl;
}

/**
 * The identity of an episode ACROSS shows — the key the listen queue is
 * deduped, located and drained by.
 *
 * **`id` cannot be that key.** `stepTo` locates the playing row in
 * `episodeQueue` by `id` first (`isPlayingRow`), which is sound because that
 * array holds one feed's rows and a Podcast Index episode id is unique within
 * the feed that issued it. It is NOT unique between feeds, and a cross-show
 * queue puts two feeds' rows in one array. Nor is it the only id one song can
 * have — see `isPlayingRow` for the guid match that follows it.
 *
 * So the RSS `<guid>` — globally unique by the spec — is the key, with
 * `feedId:id` as the floor for a row that arrived without one. The fallback is
 * not interchangeable with the guid: the same episode queued from a feed read
 * and from a Podcast Index record must key the same way, or the queue holds it
 * twice and the dedupe never fires.
 *
 * **Deliberately not named `episodeKey`.** `lib/pi-batch.ts` exports one of
 * those already, keyed on `{feedGuid, itemGuid}` for the batch resolvers, and
 * that module is server-only. Two functions with one name and two different
 * keys is the drift this repo keeps paying for.
 */
export function epKey(e: Pick<Episode, 'guid' | 'feedId' | 'id'>): string {
  // `||`, NOT `??`. A feed can publish `<guid></guid>`, and `extractText`
  // returns `''` for it rather than undefined — only a MISSING or self-closing
  // tag is undefined. `??` keeps that empty string, so every such episode shares
  // the key `''`: the queue then removes, dedupes and jumps to the wrong one,
  // silently, on feeds this app already parses.
  return e.guid || `${e.feedId}:${e.id}`;
}

/**
 * Where `episode` sits in the listen queue, or -1. An item of the queue is the PAIR of its
 * show and its episode: a `<guid>` is only unique inside its feed, and two shows numbering
 * their episodes `1`, `2`, `3` made the second one "already queued".
 *
 * The show is `favoriteIdsFor`'s feed guid, never a playlist's. **A show that one side does
 * not know matches**: the same episode from a feed read and from a Podcast Index record can
 * differ in exactly that, and taking them for two would queue it twice. An item whose show
 * is known to be the same one comes first.
 *
 * `epKey` stays the key of everything else, and must: marks on disk are made of it.
 */
export function queuePlace(
  queue: readonly QueueItem[],
  episode: Pick<Episode, 'id' | 'guid' | 'feedId' | 'podcastGuid'>,
  podcast?: Pick<Podcast, 'id' | 'podcastGuid' | 'medium'> | null,
): number {
  const key = epKey(episode);
  let show: string | undefined | null = null;
  let maybe = -1;
  for (let i = 0; i < queue.length; i++) {
    if (epKey(queue[i].episode) !== key) continue;
    if (show === null) show = queueShowGuid(episode, podcast);
    const theirs = queueShowGuid(queue[i].episode, queue[i].podcast);
    if (show && show === theirs) return i;
    if (maybe < 0 && (!show || !theirs)) maybe = i;
  }
  return maybe;
}

const queueShowGuid = (
  episode: Pick<Episode, 'id' | 'guid' | 'feedId' | 'podcastGuid'>,
  podcast?: Pick<Podcast, 'id' | 'podcastGuid' | 'medium'> | null,
) => favoriteIdsFor(episode, podcast)?.feedGuid.toLowerCase();

/** A React key for one row of the queue: two shows may use one `<guid>`. */
export const queueRowKey = ({ episode, podcast }: QueueItem) => `${queueShowGuid(episode, podcast) ?? ''}|${epKey(episode)}`;

/**
 * How many items the listen queue holds.
 *
 * **At the cap the queue REFUSES the add; it never drops the oldest.**
 * `bmb:boosts:*` (200) and `bmb:streamed:*` (100) are logs, where the newest
 * entry is the valuable one and shedding the tail loses nothing anybody chose.
 * A queue is an ordered decision whose HEAD is the valuable end — evicting
 * item 1 to fit item 51 deletes the thing that was about to play. A queue can be longer than
 * this (two devices joined, "Sync my queue"): nothing may cut it, not on screen and not on disk.
 *
 * 50 rather than 200 because a queue is a session's intent, not a history:
 * fifty episodes is well over a day of listening.
 */
export const LISTEN_QUEUE_CAP = 50;

/**
 * What an episode carries INTO the listen queue.
 *
 * The queue is the first `bmb:*` value that persists whole `Episode` objects,
 * and `contentEncoded` is full sanitized show-note HTML — routinely tens of KB
 * per item. On a store where the first `QuotaExceededError` makes every LATER
 * write fail, silently, down to a one-byte setting, the queue must not be the
 * value that fills it out from under every real preference the user has.
 *
 * **A denylist, and that direction is deliberate.** An allowlist would be
 * tighter and is the wrong shape here: a field added to `Episode` later would
 * be dropped by default, and the fields most likely to be added to an episode
 * in THIS app are money — `value` and `valueTimeSplits` are already the reason
 * a queue item is worth anything. Dropping a money field does not fail, it
 * pays the wrong person: a music show whose `valueTimeSplits` were trimmed
 * streams the whole listen to the SHOW instead of to each artist, invisibly.
 * Prose is cheap to lose and the episode page fetches its own; money is not.
 *
 * **Applied at ENQUEUE, not on the way to disk.** One shape in memory and one
 * on disk. Trimming only at the persist boundary gives the bug where an item
 * behaves correctly until the page is reloaded — unreproducible in the session
 * that finds it.
 */
/**
 * The show to RECORD for a queued item, which is not always the feed you were
 * looking at when you queued it.
 *
 * A `musicL` playlist lists tracks that live in hundreds of other feeds, so the
 * container's title, art, url and medium are facts about the PLAYLIST and not
 * about the track. `<FavEpisodeHeart>` has withheld them on this exact test
 * since it was written, and `<QueueButton>` sits directly beside it on the same
 * row — but the queue persisted the container whole, and that pair then drives
 * the Up Next row's name and art, `current.podcast` for `showShareUrl`, and
 * `showStorageKey(podcast)` for the per-show streaming rate and mode. A queued
 * track's streaming override would key off the curator's feed.
 *
 * It refuses NARROWLY, the same way `payableValue` does: BOTH the item and the
 * container must declare a `podcastGuid`, and they must disagree. An item with
 * no guid of its own keeps the container, and so does a container with none —
 * a feed publishing no `<podcast:guid>` is still the parent of its own
 * episodes, and `payableValue` pays them from its block.
 *
 * `value` goes with the rest. `payableValue` already refuses a container's
 * block for a track that names another feed, so dropping it changes no payment
 * — it stops the record CLAIMING a block that would never be paid from it.
 *
 * THE REWRITE IS AN ALLOWLIST, not the container spread and patched. Every
 * other field of a `Podcast` is a fact about the PLAYLIST: `nostrNpubs` is
 * p-tagged on the boost note by `noteNpubs` (a permanent kind:1 naming the
 * curator for a boost on someone else's song), `funding` is the curator's
 * SUPPORT link, and the next field added to `Podcast` will be too.
 */
export function queueShowFor(episode: Episode, podcast: Podcast): Podcast {
  const containerIsParent = !podcast.podcastGuid
    || !episode.podcastGuid
    || podcast.podcastGuid === episode.podcastGuid;
  if (containerIsParent) return podcast;
  return ownShowOf(episode, podcast);
}

/**
 * The song's OWN feed as a `Podcast`, built from what the episode says about
 * it — the allowlist `queueShowFor` documents above, extracted so the boost
 * note (`playlistBoostContext`) builds the identical object for a container
 * that has no guid of its own. Callers decide WHETHER the container is the
 * parent; this only builds the answer for when it is not.
 */
export function ownShowOf(episode: Episode, podcast: Podcast): Podcast {
  return {
    // The TRACK's own id, never the container's: `podcast.id` is the
    // playlist's, and so was `episode.feedId` on every row the playlist route
    // built itself until 2026-12-10 (`ownFeedId`). 0 = not known.
    id: ownFeedId(episode, podcast),
    podcastGuid: episode.podcastGuid,
    title: episode.feedTitle ?? episode.title,
    image: episode.feedImage,
    artwork: episode.feedImage,
    // The container's medium says what KIND of item it lists, which is the one
    // fact about it that is true of the track too: a `musicL` playlist lists
    // songs. Clearing it made every queued playlist track answer
    // `playsAsTracks` false — resumable mid-song (#414), no track behaviour, and
    // streamed labelled as the show. A `podcastL` row stays an episode.
    medium: playsAsTracks(podcast) ? 'music' : undefined,
  };
}

/**
 * How long after the page hid a refresh may bring back the LIVE item that was
 * in the player: the IRC chat's hold (300 s), so the stream and the chat come
 * back together, and a tab left for longer opens as a fresh load does.
 */
export const LIVE_REFRESH_WINDOW_MS = 300_000;

/**
 * How long a COLD START may bring the live show back (`bmb:live_last`, docs/ui.md "A cold
 * start: the first press"): the phone closed the app, and the listener opens it again the
 * same evening. The feed says whether it is still live; this only spares a feed read for
 * a show of yesterday.
 */
export const LIVE_LAST_WINDOW_MS = 6 * 3_600_000;

/**
 * What a tab keeps of its live item across a refresh (`bmb:live_refresh`,
 * sessionStorage; docs/ui.md "A refresh picks a live stream back up"). The
 * feed id and the item guid ONLY: the reload reads the item from its feed
 * again, because a copy from disk names no payee and its live status is old.
 */
export interface LiveRefresh {
  feedId: number;
  guid: string;
  /** It was playing when the page hid, so it starts again by itself. */
  playing: boolean;
  /** The full-screen player was open. */
  expanded: boolean;
  /** When the page hid (ms). */
  at: number;
}

/**
 * A saved live record read back, or null. Storage is input: a field of the
 * wrong shape refuses it, `playing`/`expanded` are true only when they are
 * `true`, and a record older than `windowMs` (or from the
 * future) is nothing, so a tab refreshed a day later does not reopen a
 * broadcast long over. Pinned by `check:queue`.
 */
export function readLiveRefresh(raw: unknown, now: number, windowMs = LIVE_REFRESH_WINDOW_MS): LiveRefresh | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const v = raw as Record<string, unknown>;
  if (typeof v.feedId !== 'number' || !Number.isInteger(v.feedId) || v.feedId <= 0) return null;
  if (typeof v.guid !== 'string' || !v.guid || v.guid.length > 2048) return null;
  if (typeof v.at !== 'number' || !Number.isFinite(v.at)) return null;
  const age = now - v.at;
  if (age < 0 || age > windowMs) return null;
  return { feedId: v.feedId, guid: v.guid, playing: v.playing === true, expanded: v.expanded === true, at: v.at };
}

/**
 * The second a moment link's `?t=` names, or null. The shape is tested BEFORE
 * `Number`, because `Number` accepts far more than any link this app writes
 * (`showShareUrl` writes `String(Math.floor(n))`): it reads `0x64` as 100,
 * `1e3` as 1000 and `''` as 0, so a bare `?t=` would autoplay from the start
 * where an absent one does nothing. The optional fraction stays: a hand-typed
 * `t=90.5` is a fair thing to write. Pinned by `check:queue`.
 */
export function linkStartSec(raw: string | null | undefined): number | null {
  const t = raw?.trim() ?? '';
  return /^\d+(\.\d+)?$/.test(t) ? Number(t) : null;
}

/**
 * Whether a page load's query is a MOMENT LINK: an episode and a second, which
 * `<HomePage>` plays from that second. A saved live record
 * ({@link readLiveRefresh}) yields to it: the live pick-up is for a refresh,
 * and a moment link opened in the same tab is the listener starting something
 * else. It lost before, because `<HomePage>` plays only while nothing is
 * current and the live item's feed often answered first. Pinned by
 * `check:queue` and `e2e:liveurl` section 5.
 */
export function isMomentLink(search: string): boolean {
  const p = new URLSearchParams(search);
  return !!p.get('episode') && linkStartSec(p.get('t')) !== null;
}

export function trimForQueue(e: Episode): Episode {
  // `description` and `contentEncoded` are the two large fields and the two
  // the queue LIST never renders. Everything else — enclosure, art, duration,
  // chapters, transcript, and both value fields — is kept.
  //
  // THE PLAYER DOES RENDER THEM, so dropping them here is only safe because
  // <FullscreenPlayer> fetches them back: an episode reached through
  // `playFromQueue`, `queueStepTo`, `revealQueue` or `handlePlaybackEnded`
  // arrived with an empty About tab, reported from a phone as "now I don't have
  // any shownotes" against a sibling episode opened from a feed row that had
  // them. That fetch is one `loadFeed` per episode, coalesced and cached; it is
  // what makes this trim a storage decision rather than a data loss.
  const rest = { ...e };
  delete rest.description;
  delete rest.contentEncoded;
  return rest;
}

// ---------------------------------------------------------------------------
// The favorites shuffle (docs/ui.md, "The favorites shuffle"), and the album
// shuffle that starts the same list from an album page. A THIRD list of
// `QueueItem`s beside Up Next and `episodeQueue`, which the store asks first
// for its own tracks. These are its pure half, pinned by `check:queue`.
// ---------------------------------------------------------------------------

/**
 * Fisher-Yates over a COPY. The caller's array is the favorites page's own rows,
 * and the obvious `sort(() => random() - 0.5)` both biases the order and sorts
 * those rows in place. `random` is injectable so the check can replay an order.
 */
export function shuffleOrder<T>(items: readonly T[], random: () => number = Math.random): T[] {
  const out = items.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    const t = out[i];
    out[i] = out[j];
    out[j] = t;
  }
  return out;
}

/**
 * Put tracks that loaded AFTER the shuffle started at random places strictly
 * after `after` (the track playing now; -1 when none is). A track placed at or
 * before the current one would never be reached by ⏭ or by a track ending.
 */
export function insertShuffled<T>(
  list: readonly T[],
  after: number,
  more: readonly T[],
  random: () => number = Math.random,
): T[] {
  const out = list.slice();
  const lo = Math.max(0, after + 1);
  for (const m of more) {
    out.splice(lo + Math.floor(random() * (out.length - lo + 1)), 0, m);
  }
  return out;
}

/**
 * Can the album shuffle take this row? Not a live item — a stream has no end
 * for the shuffle to step on from — and not a row with no file to play.
 */
export function isShuffleableTrack(e: Pick<Episode, 'liveStatus' | 'enclosureUrl' | 'unresolved'>): boolean {
  return !e.liveStatus && isPlayableRow(e);
}

/**
 * The album shuffle's list (docs/ui.md, "The album shuffle"): every track of ONE
 * album that can play, in a random order, each as the pair a row tap plays.
 *
 * **The show is the album, as `play(e, data.podcast)` has it.** The favorites
 * shuffle builds its show from a favorite and leaves the payee unread; these
 * rows came from this album's own RSS, so a shuffled track carries the block a
 * tap on the same row would pay, and pays exactly that. A playlist has its own
 * entry, `playlistShuffleTracks`, for the reason given there.
 *
 * **The track already playing goes LAST, wherever the deal put it.** The press
 * must change the song — a shuffle that opened on the song just heard would read
 * as a press that did nothing — and that song is the one to hear again last, not
 * second. Matched by `isPlayingRow`, so a favorites-shuffle copy of the song
 * (another id, the same guid in the same feed) counts as playing too.
 */
export function albumShuffleTracks(
  episodes: readonly Episode[],
  podcast: Podcast,
  current: { episode: RowIds; podcast: Pick<Podcast, 'id' | 'podcastGuid'> } | null,
  random: () => number = Math.random,
): QueueItem[] {
  const out = shuffleOrder(episodes.filter(isShuffleableTrack), random);
  const at = current ? out.findIndex((e) => isPlayingRow(e, current)) : -1;
  if (at >= 0) out.push(out.splice(at, 1)[0]);
  return out.map((episode) => ({ episode, podcast }));
}

/**
 * The playlist shuffle's list (docs/ui.md, "The playlist shuffle and repeat"):
 * every loaded track of ONE playlist that can play, in a random order, the
 * track playing now last.
 *
 * **Each item is the pair a row TAP plays — the track with the PLAYLIST as its
 * show** — never the track's own album. That pair is what `<EpisodeList>` hands
 * `play()` for a playlist row, and every guard on the curator is built for it:
 * `payableValue` refuses the container's block for a `musicL` show and for any
 * row whose `podcastGuid` names another feed, so the track's OWN feed is read
 * (`/api/item-value`) when it starts, exactly as after a tap. A shuffled track
 * therefore pays what the same row tapped pays — the curator nothing — and the
 * boost note says it was heard on this playlist, as a tap's does. Building the
 * show from the track instead would be a second pairing nothing else plays.
 *
 * The rows arrive with no value block (`valueNotRead`), and none is added.
 */
export function playlistShuffleTracks(
  episodes: readonly Episode[],
  playlist: Podcast,
  current: { episode: RowIds; podcast: Pick<Podcast, 'id' | 'podcastGuid'> } | null,
  random: () => number = Math.random,
): QueueItem[] {
  return albumShuffleTracks(episodes, playlist, current, random);
}

/**
 * Which list a REPEAT setting names (`repeatList` in lib/store.ts): the show's
 * guid, else its feed URL, else its id. A playlist row and a shuffled playlist
 * track both play with the playlist as their show, so this is the same key for
 * both, and for the page that set it.
 */
export function listKey(p: Pick<Podcast, 'id' | 'podcastGuid' | 'url'>): string {
  return p.podcastGuid || p.url || `id:${p.id}`;
}

/**
 * Are `a` and `b` the same LIST — the show `episodeQueue` was written for, and
 * the show the playing item plays under? `listKey`, plus a shared positive
 * Podcast Index id for two records of one feed that spell the rest differently.
 *
 * "The playing track is a row of the queue" is not this question. One song is a
 * row of its album AND of every playlist naming it, under the same id, so the
 * fullscreen player's Album panel listed whichever of the two was opened last
 * (full-code review 2026-11-19, `e2e:albumpanel`).
 */
export function sameList(
  a: Pick<Podcast, 'id' | 'podcastGuid' | 'url'> | null | undefined,
  b: Pick<Podcast, 'id' | 'podcastGuid' | 'url'> | null | undefined,
): boolean {
  if (!a || !b) return false;
  return listKey(a) === listKey(b) || (a.id > 0 && a.id === b.id);
}

/** One show's rows as a page wrote them (`setEpisodeQueue`), and the show they
 *  are the list OF — `episodeQueue`, or the copy the store keeps of it. */
export interface ShowList {
  episodes: readonly Episode[];
  owner: Pick<Podcast, 'id' | 'podcastGuid' | 'url'> | null;
  /** False while `episodes` is a prefix of the list (a playlist with pages left). */
  complete: boolean;
}

/**
 * The list ⏮, ⏭ and the end of a track walk: the rows of the show that PLAYS —
 * `opened` (`episodeQueue`, the list opened last) when it is that show's list,
 * else `kept` when it is, else none.
 *
 * "The playing song is a row of the list" is not this question, for
 * `sameList`'s reason: one song is a row of its album AND of every playlist
 * naming it, under the same id. Walking the list opened last sent a song played
 * from its album, after a playlist holding it was opened, on to the PLAYLIST's
 * next row — another album's song, under this album's show — and stopped a song
 * the playlist does not hold at its end (full-code review 2026-11-19, the step
 * half #697 left; `e2e:albumpanel` 6–11, `check:queue`).
 */
export function playingShowList(
  current: { podcast: Pick<Podcast, 'id' | 'podcastGuid' | 'url'> } | null,
  opened: ShowList,
  kept: ShowList | null,
): ShowList | null {
  if (!current) return null;
  if (sameList(opened.owner, current.podcast)) return opened;
  if (kept && sameList(kept.owner, current.podcast)) return kept;
  return null;
}

/**
 * What the store keeps when a page writes the rows of `nextOwner` over `opened`:
 * `opened` itself when it is the list of the show that PLAYS and `nextOwner` is
 * not that show — so opening another list does not take the playing one away —
 * else `kept`, unchanged.
 *
 * Only that one case writes. An empty write (`<EpisodeList>` with no feed yet)
 * or a third list opened later keeps what is kept, and a write of the playing
 * show's own list (its next page, the order toggle) leaves `kept` alone, because
 * `opened` answers first in `playingShowList`.
 */
export function keepPlayingShowList(
  current: { podcast: Pick<Podcast, 'id' | 'podcastGuid' | 'url'> } | null,
  opened: ShowList,
  kept: ShowList | null,
  nextOwner: Pick<Podcast, 'id' | 'podcastGuid' | 'url'> | null,
): ShowList | null {
  if (!current || !sameList(opened.owner, current.podcast)) return kept;
  return sameList(nextOwner, current.podcast) ? kept : opened;
}

/**
 * Where a FORWARD step lands with REPEAT on: `nextPlayableIndexBy`, and past the
 * last playable row, the first playable one. Nothing else changes: a back step,
 * repeat off, and a `from` outside the list answer exactly what
 * `nextPlayableIndexBy` answers. It never answers `from` itself — a one-track
 * list does not "repeat" by reloading the file it is playing, which `<Player>`
 * keys on `episode.id` and would not restart. ONE walk for the store's step,
 * the end of a track and `<TransportControls>`, so ⏭ is never lit over a press
 * that does nothing, nor dark over one that wraps.
 */
export function nextPlayableIndexRepeating<T>(
  queue: readonly T[],
  from: number,
  step: 1 | -1,
  row: (item: T) => Pick<Episode, 'enclosureUrl' | 'unresolved'>,
  passOver: ((item: T) => boolean) | undefined,
  repeat: boolean,
): number {
  const to = nextPlayableIndexBy(queue, from, step, row, passOver);
  if (to >= 0 || !repeat || step !== 1 || from < 0 || from >= queue.length) return to;
  for (let i = 0; i < from; i++) {
    if (isPlayableRow(row(queue[i])) && !passOver?.(queue[i])) return i;
  }
  return -1;
}

/**
 * Where `episode` sits in the shuffle, or -1 — the shuffle's `queueIndexOf`.
 * The `.length` test comes first, so with no shuffle nothing else runs and
 * every existing path is reached exactly as before. Matched by `epKey`, so an
 * empty `<guid></guid>` cannot collide.
 */
export function shuffleIndexOf(
  shuffle: readonly QueueItem[] | null,
  episode: Pick<Episode, 'guid' | 'feedId' | 'id'>,
): number {
  if (!shuffle || !shuffle.length) return -1;
  const key = epKey(episode);
  return shuffle.findIndex((i) => epKey(i.episode) === key);
}

/**
 * The explicit list that owns what is playing — the shuffle, then Up Next, the
 * order `stepTo` and `handlePlaybackEnded` ask in — or null, when neither holds
 * it and a track ending is the open feed's to continue.
 *
 * The album header's ▶ reads it (`<EpisodeList>`), because a track of an album
 * is not always playing AS that album: the favorites shuffle reaches one, and
 * so does Up Next. The cover resumed it anyway, so "Play album" played the one
 * song again and the shuffle went on owning what came after (Chad, 2026-11-14).
 */
export function listHolding(
  shuffle: readonly QueueItem[] | null,
  listenQueue: readonly QueueItem[],
  episode: Pick<Episode, 'guid' | 'feedId' | 'id' | 'podcastGuid'>,
  podcast?: Pick<Podcast, 'id' | 'podcastGuid' | 'medium'> | null,
): 'shuffle' | 'queue' | null {
  if (shuffleIndexOf(shuffle, episode) >= 0) return 'shuffle';
  return queuePlace(listenQueue, episode, podcast) >= 0 ? 'queue' : null;
}

// ---------------------------------------------------------------------------
// A resume keeps the list (docs/ui.md, "A resume keeps the list"). Chad,
// iPhone, 2026-11-30: after a break, Play on the mini player resumed only the
// last song — "I don't have Skip or back anymore … I'm no longer on the album,
// just the track. And I can't continue my shuffle." iOS discards a page in the
// background, and the shuffle, `episodeQueue` and `keptQueue` lived in memory
// only, so the next load had `bmb:now_playing` and nothing else. These are the
// pure half of `bmb:play_list`, pinned by `check:queue`; the writer is
// `useNowPlaying` and the reader is the store's `revealNowPlaying`.
// ---------------------------------------------------------------------------

/**
 * The most rows `bmb:play_list` holds. A list longer than this keeps a window
 * around the playing row (`packPlayList`), so a huge favorites shuffle cannot
 * fill a key that caches never displace.
 */
export const PLAY_LIST_CAP = 400;

/**
 * The list that owns the playing track, as a resume puts it back: the shuffle
 * (with the playlist that started it, if one did), or the PLAYING show's own
 * rows in order — an album or a playlist. `repeat` is whether REPEAT names it.
 */
export type PlayList =
  | { kind: 'shuffle'; items: readonly QueueItem[]; source: string | null; repeat: boolean }
  | { kind: 'tracks'; list: ShowList; repeat: boolean };

/** The store fields `playListOf` reads, as `lib/store.ts` names them. */
export interface PlayListState {
  current: { episode: Episode; podcast: Podcast } | null;
  shuffle: { items: readonly QueueItem[]; source?: string | null } | null;
  listenQueue: readonly QueueItem[];
  episodeQueue: readonly Episode[];
  episodeQueueOwner: Pick<Podcast, 'id' | 'podcastGuid' | 'url'> | null;
  episodeQueueComplete: boolean;
  keptQueue: ShowList | null;
  repeatList: string | null;
}

/**
 * Which list owns the playing track — in `stepTo`'s order, so the list a
 * resume brings back is the one ⏭ walked before it: the shuffle, then Up Next,
 * then the playing show's rows.
 *
 * **Up Next answers null**: it is on disk already (`bmb:listen_queue`), and the
 * load finds the restored item in it by itself. **A podcast answers null**: its
 * list is not walked by a track ending, and a feed of a thousand episodes is no
 * thing to copy into a key no cache can displace. Only a show that plays as
 * tracks — an album, a music playlist — keeps its rows, and only while the
 * playing row is one of them.
 */
export function playListOf(s: PlayListState): PlayList | null {
  const current = s.current;
  if (!current) return null;
  if (s.shuffle && shuffleIndexOf(s.shuffle.items, current.episode) >= 0) {
    const source = s.shuffle.source ?? null;
    return { kind: 'shuffle', items: s.shuffle.items, source, repeat: !!source && s.repeatList === source };
  }
  if (listHolding(null, s.listenQueue, current.episode, current.podcast)) return null;
  if (!playsAsTracks(current.podcast)) return null;
  const list = playingShowList(
    current,
    { episodes: s.episodeQueue, owner: s.episodeQueueOwner, complete: s.episodeQueueComplete },
    s.keptQueue,
  );
  if (!list?.owner || playingRowIndex(list.episodes, current) < 0) return null;
  return { kind: 'tracks', list, repeat: s.repeatList === listKey(list.owner) };
}

/** What `bmb:play_list` holds on disk — `packPlayList` writes it, `readPlayList` reads it. */
export interface StoredPlayList {
  v: 1;
  kind: 'shuffle' | 'tracks';
  repeat: boolean;
  /** shuffle: the playlist that started it, or null. */
  source?: string | null;
  /** shuffle: each show once — an album shuffle is one show for every row. */
  shows?: Podcast[];
  /** shuffle: `[index into shows, episode]`, in the shuffle's order. */
  items?: [number, Episode][];
  /** tracks: the show the rows are the list OF. */
  owner?: Pick<Podcast, 'id' | 'podcastGuid' | 'url'>;
  /** tracks: false while the rows are a part of the list (a playlist page, or a window). */
  complete?: boolean;
  episodes?: Episode[];
}

/** `rows` cut to `cap`, around `at`: a quarter of the window before it. */
function playListWindow<T>(rows: readonly T[], at: number, cap: number): { rows: T[]; cut: boolean } {
  if (rows.length <= cap) return { rows: rows.slice(), cut: false };
  const start = Math.max(0, Math.min(Math.max(0, at) - Math.floor(cap / 4), rows.length - cap));
  return { rows: rows.slice(start, start + cap), cut: true };
}

/** A stored row: trimmed as a queue item is (`trimForQueue`), and with no value block. */
function storedRow(e: Episode): Episode {
  return episodeWithoutValue(trimForQueue(e));
}

/** A stored show: no value block. A copy from disk names no payee. */
function storedShow(p: Podcast): Podcast {
  const show = { ...p };
  delete show.value;
  return show;
}

/**
 * The list as `bmb:play_list` stores it, for the track `current` playing now.
 *
 * **No value block goes to disk**, on any row or show: `payableValue` reads
 * `episode.value` first, so a stored block would outrank the feed's own on the
 * next load. With none, `<Player>` asks the track's feed when it starts, as
 * after a tap on a shuffled favorite. The rows are `trimForQueue`d, and a list
 * longer than `cap` keeps a window around the playing row; a cut list of
 * tracks is never `complete`, so REPEAT cannot wrap a part of it.
 */
export function packPlayList(
  list: PlayList,
  current: { episode: Episode; podcast: Pick<Podcast, 'id' | 'podcastGuid'> },
  cap: number = PLAY_LIST_CAP,
): StoredPlayList {
  if (list.kind === 'shuffle') {
    const at = shuffleIndexOf(list.items, current.episode);
    const { rows } = playListWindow(list.items, at, cap);
    const shows: Podcast[] = [];
    const index = new Map<string, number>();
    const items: [number, Episode][] = rows.map((item) => {
      const show = storedShow(item.podcast);
      const key = JSON.stringify(show);
      let i = index.get(key);
      if (i === undefined) {
        i = shows.push(show) - 1;
        index.set(key, i);
      }
      return [i, storedRow(item.episode)];
    });
    return { v: 1, kind: 'shuffle', repeat: list.repeat, source: list.source, shows, items };
  }
  const at = playingRowIndex(list.list.episodes, current);
  const { rows, cut } = playListWindow(list.list.episodes, at, cap);
  const o = list.list.owner!;
  return {
    v: 1,
    kind: 'tracks',
    repeat: list.repeat,
    owner: { id: o.id, ...(o.podcastGuid ? { podcastGuid: o.podcastGuid } : {}), ...(o.url ? { url: o.url } : {}) },
    complete: list.list.complete && !cut,
    episodes: rows.map(storedRow),
  };
}

/** `funding` read back from disk: only http(s) links, the parse's own rule (`httpUrl`). */
function storedFunding<T extends { funding?: FundingLinkLike[] }>(o: T): T {
  if (!Array.isArray(o.funding)) return o;
  // `httpUrl` returns the parsed `href`, so `https://x.example` comes back as
  // `https://x.example/`: keep the parsed form, never compare against it, or a
  // valid link with no path drops and SUPPORT vanishes from a restored row.
  const funding: FundingLinkLike[] = [];
  for (const f of o.funding) {
    const url = f && typeof f.url === 'string' ? httpUrl(f.url) : null;
    if (url) funding.push({ ...f, url });
  }
  return { ...o, funding };
}
type FundingLinkLike = { url: string; message?: string };

const isObject = (o: unknown): o is Record<string, unknown> => !!o && typeof o === 'object' && !Array.isArray(o);

/** One stored row, or null. An unresolved row (no file) stays: it is a row of the list. */
function readRow(e: unknown): Episode | null {
  if (!isObject(e)) return null;
  if (typeof e.id !== 'number' || !Number.isFinite(e.id)) return null;
  if (typeof e.enclosureUrl !== 'string') return null;
  return storedFunding(episodeWithoutValue(e as unknown as Episode));
}

/**
 * `bmb:play_list` read back, or null. Storage is input, so it is read PER
 * ENTRY, like the listen queue: a row with no id or no enclosure field, or a
 * shuffle item whose show is missing or has no file, is dropped and the rest
 * survive. No value block is kept, on any row or show, and a funding link that
 * is not http(s) is dropped. More than {@link PLAY_LIST_CAP} rows are cut.
 * REPEAT comes back only for a shuffle a playlist started.
 */
export function readPlayList(raw: unknown): PlayList | null {
  if (!isObject(raw) || raw.v !== 1) return null;
  const repeat = raw.repeat === true;
  if (raw.kind === 'shuffle') {
    if (!Array.isArray(raw.shows) || !Array.isArray(raw.items)) return null;
    const shows = raw.shows.map((p) =>
      isObject(p) && typeof p.id === 'number' && Number.isFinite(p.id) ? storedFunding(storedShow(p as unknown as Podcast)) : null);
    const items: QueueItem[] = [];
    for (const it of raw.items) {
      if (!Array.isArray(it) || it.length !== 2 || !Number.isInteger(it[0])) continue;
      const podcast = shows[it[0] as number];
      const episode = readRow(it[1]);
      if (!podcast || !episode || !episode.enclosureUrl) continue;
      items.push({ episode, podcast });
      if (items.length >= PLAY_LIST_CAP) break;
    }
    if (!items.length) return null;
    const source = typeof raw.source === 'string' && raw.source && raw.source.length <= 2048 ? raw.source : null;
    return { kind: 'shuffle', items, source, repeat: repeat && !!source };
  }
  if (raw.kind === 'tracks') {
    const o = raw.owner;
    if (!isObject(o) || typeof o.id !== 'number' || !Number.isFinite(o.id)) return null;
    const owner: Pick<Podcast, 'id' | 'podcastGuid' | 'url'> = {
      id: o.id,
      ...(typeof o.podcastGuid === 'string' && o.podcastGuid ? { podcastGuid: o.podcastGuid } : {}),
      ...(typeof o.url === 'string' && o.url ? { url: o.url } : {}),
    };
    if (!Array.isArray(raw.episodes)) return null;
    const episodes: Episode[] = [];
    for (const e of raw.episodes) {
      const row = readRow(e);
      if (row) episodes.push(row);
      if (episodes.length >= PLAY_LIST_CAP) break;
    }
    if (!episodes.length) return null;
    return { kind: 'tracks', list: { episodes, owner, complete: raw.complete === true }, repeat };
  }
  return null;
}

/**
 * What a resume puts back beside `current` — the item `revealNowPlaying` just
 * restored — or null.
 *
 * **Only a list that holds that item.** A list left behind would wake up the
 * day one of its tracks played again (the reason `play` ends a shuffle), so a
 * stored shuffle comes back only when the restored song is one of its tracks,
 * and stored rows only when they are the restored song's own show and hold it.
 *
 * Rows go back where the page that wrote them would have left them: into
 * `episodeQueue` when no page has written one yet, so the now-playing screen
 * lists the album as before; into `keptQueue` when another show's page already
 * did (the page on screen keeps its own list); and nowhere when the page on
 * screen IS that show — its own write is newer. `repeatList` comes back with
 * the list it names.
 */
export function restorePlayList(
  stored: PlayList | null,
  current: { episode: Episode; podcast: Pick<Podcast, 'id' | 'podcastGuid' | 'url'> },
  openedOwner: Pick<Podcast, 'id' | 'podcastGuid' | 'url'> | null,
): {
  shuffle?: { items: QueueItem[]; source: string | null };
  episodeQueue?: ShowList;
  keptQueue?: ShowList;
  repeatList?: string;
} | null {
  if (!stored) return null;
  if (stored.kind === 'shuffle') {
    if (shuffleIndexOf(stored.items, current.episode) < 0) return null;
    return {
      shuffle: { items: stored.items.slice(), source: stored.source },
      ...(stored.repeat && stored.source ? { repeatList: stored.source } : {}),
    };
  }
  const { list } = stored;
  if (!sameList(list.owner, current.podcast) || playingRowIndex(list.episodes, current) < 0) return null;
  const repeat = stored.repeat && list.owner ? { repeatList: listKey(list.owner) } : {};
  if (sameList(openedOwner, current.podcast)) return { ...repeat };
  return { ...(openedOwner ? { keptQueue: list } : { episodeQueue: list }), ...repeat };
}

/**
 * Is the item playing now a track of `album`, playing AS that album? Then a
 * cover in a list of albums (`useAlbumCoverPlay`, `/demu`) pauses and resumes
 * it; otherwise that cover STARTS the album.
 *
 * The album page's header cover asked this too until 2026-11-22; it now always
 * starts the album over (`coverStartSeeks`).
 *
 * The show matches by `podcastGuid`, else by `id`. A track the favorites shuffle
 * or Up Next holds is NOT the album's (`listHolding`): resuming it would play
 * that one song and leave the other list owning what comes after (Chad,
 * 2026-11-14).
 */
export function albumHoldsCurrent(
  album: Pick<Podcast, 'id' | 'podcastGuid'>,
  current: { episode: Pick<Episode, 'guid' | 'feedId' | 'id'>; podcast: Pick<Podcast, 'id' | 'podcastGuid'> } | null,
  shuffle: readonly QueueItem[] | null,
  listenQueue: readonly QueueItem[],
): boolean {
  if (!current) return false;
  const sameShow = (!!album.podcastGuid && current.podcast.podcastGuid === album.podcastGuid)
    || current.podcast.id === album.id;
  return sameShow && listHolding(shuffle, listenQueue, current.episode, current.podcast) === null;
}

/**
 * The track an album's ▶ starts: the first row in `rows`' order that is not a
 * scheduled live item and not an unresolved playlist placeholder, else the first
 * that is not a placeholder. A placeholder has no enclosure, so it can never be
 * the thing a ▶ starts. Undefined for a list with nothing to start.
 */
export function firstPlayableTrack<T extends Pick<Episode, 'liveStatus' | 'unresolved'>>(rows: readonly T[]): T | undefined {
  return rows.find((e) => e.liveStatus !== 'pending' && !e.unresolved)
    ?? rows.find((e) => !e.unresolved);
}

/**
 * The header cover of a track list (`<EpisodeList>`'s ▶) ALWAYS starts the
 * list over: its first playable row, from 0:00, in the list's order. A playlist
 * since #652 (Chad, 2026-11-22: "I think the album art play button should just
 * start the playlist over again, even if you were already playing it."), and an
 * album since the same day ("album-over: yes"). It never pauses, so it never
 * draws ❚❚; pause is the mini player's. After a reload `revealNowPlaying` puts
 * the song back alone with the list as its show, and the old toggle resumed it.
 *
 * True when the cover must also SEEK to 0: `first` is the item the player holds
 * already (the same `episode.id`, which `<Player>`'s source effect is keyed
 * on). Then `play()` loads nothing, its `positionSec: 0` is a store mirror the
 * next `timeupdate` overwrites, and the song would go on from where it was.
 *
 * Pinned by `check:queue`.
 */
export function coverStartSeeks(
  first: Pick<Episode, 'id'>,
  current: { episode: Pick<Episode, 'id'> } | null,
): boolean {
  return !!current && current.episode.id === first.id;
}

type RowIds = Pick<Episode, 'id' | 'guid' | 'feedId' | 'podcastGuid'>;

/**
 * Is `row` — a row of ONE feed's list: `episodeQueue`, an album's tracks — the
 * item playing now?
 *
 * **`id` first, exactly as every caller matched before, and then the guid
 * INSIDE THE SAME FEED.** One song can reach the player under two ids. The
 * favorites shuffle builds a track from the favorite itself when no Podcast
 * Index record is cached (`episodeFromFavorite`), and that id is
 * `-fnvHash(itemGuid)`, while the album's row carries Podcast Index's. Matched
 * by id alone, the open album did not hold its own track: no row was lit, ⏭ was
 * off, and when the song ended `stepTo` found nowhere to go — `advance
 * via=none` in the playback log, with the album's next track one row below
 * (Chad, desktop, 2026-11-14, after a reload had dropped the shuffle).
 *
 * The same feed, never the guid alone: a copy of a feed repeats the original's
 * guids, and continuing into the copy's rows would pay the copy's payee. The
 * feed guid decides when both sides name one; the feed id when only that is
 * known; neither known is no match, which is the answer `id` gave before.
 */
export function isPlayingRow(
  row: RowIds,
  current: { episode: RowIds; podcast: Pick<Podcast, 'id' | 'podcastGuid'> },
): boolean {
  if (row.id === current.episode.id) return true;
  if (!row.guid || row.guid !== current.episode.guid) return false;
  const feedGuid = current.episode.podcastGuid || current.podcast.podcastGuid;
  if (row.podcastGuid && feedGuid) return row.podcastGuid === feedGuid;
  const feedId = current.episode.feedId || current.podcast.id;
  return !!row.feedId && row.feedId > 0 && row.feedId === feedId;
}

/** Where the playing item sits in one feed's rows, or -1. See `isPlayingRow`. */
export function playingRowIndex(
  rows: readonly RowIds[],
  current: { episode: RowIds; podcast: Pick<Podcast, 'id' | 'podcastGuid'> } | null,
): number {
  if (!current) return -1;
  return rows.findIndex((r) => isPlayingRow(r, current));
}

/**
 * A favorite single as an `Episode`, from what the favorite itself stores — or
 * null when it stores no enclosure.
 *
 * THE USUAL PHONE HAS NO CACHED RECORD. `bmb:epmeta` is written only when
 * something resolves an episode, the hydrator resolves a favorite only while
 * `bmb:favepisodes` lacks it, and the cells expire in 7 days. Waiting for the
 * batch door then starts the first track outside the press, which iOS can
 * refuse. The favorite keeps the enclosure it was hearted with, so the track
 * plays with no request at all.
 *
 * The id is `-fnvHash(itemGuid)`, the RSS reader's id for the item
 * (`episodeFromRssItem`), and it is a MONEY key, not only a render key.
 * `<Player>`'s source effect keys on `episode.id`, so ids must differ per track
 * or the audio never reloads — `itemGuid` is the favorites map's key, so they
 * do. And `/api/value-splits` finds a negative id in the feed by
 * `-fnvHash(guid)` (`getRssItemValueTimeSplits`): the first build hashed the
 * PAIR, as `lib/playlist-db.ts` does for rows that carry no splits, which
 * matched nothing — a shuffled track's time splits never loaded, so streaming
 * inside a featured artist's window paid the main block (pre-merge review,
 * 2026-11-14). No value block — `<Player>` reads the payee from the track's
 * own feed.
 */
export function episodeFromFavorite(fav: FavoriteEpisode): Episode | null {
  if (!fav.enclosureUrl || !fav.itemGuid) return null;
  return {
    id: -fnvHash(fav.itemGuid),
    guid: fav.itemGuid,
    podcastGuid: fav.feedGuid,
    // 0 is "not known" to every reader (`feedId > 0` gates each lookup).
    feedId: fav.feedId ?? 0,
    title: fav.title ?? '',
    enclosureUrl: fav.enclosureUrl,
    image: fav.image,
    datePublished: fav.datePublished,
  };
}

/**
 * Is the same track still in the player? The shuffle's cold-load guard asks it,
 * by `epKey`, never by object: `refreshCurrentValue`, `markCurrentValueUnread`
 * and `syncCurrentValue` REPLACE `current` with no choice made, and an identity
 * test drops a shuffle the listener asked for — a press that did nothing.
 */
export function sameCurrentTrack(
  a: { episode: Pick<Episode, 'guid' | 'feedId' | 'id'> } | null,
  b: { episode: Pick<Episode, 'guid' | 'feedId' | 'id'> } | null,
): boolean {
  if (!a || !b) return a === b;
  return epKey(a.episode) === epKey(b.episode);
}

/**
 * One favorite single as a track the shuffle can play, or null when it cannot.
 *
 * `episode` is the cached Podcast Index record (it has the real `id` the
 * player's source effect keys on; a `FavoriteEpisode` has none). Its value
 * block goes: `payableValue` reads `episode.value` first, so a cached block
 * would outrank the feed, and with none `valueNotRead` is true and `<Player>`
 * asks the track's own feed when it starts — the playlist row's path.
 *
 * The show is an ALLOWLIST, never a spread, for `queueShowFor`'s reason: it
 * drives the streaming key, the share URL and the boost note, and the next
 * field added to a record must not ride onto it by default.
 */
export function shuffleTrackFor(fav: FavoriteEpisode, episode: Episode): QueueItem | null {
  if (!isPlayableRow(episode)) return null;
  const image = episode.feedImage ?? fav.image;
  const track = trimForQueue(episodeWithoutValue(episode));
  // `loadItemValue` asks the feed `podcastGuid` names, and with neither it nor a
  // feed id it asks nobody — the track would play and pay no one. The
  // favorite's parent guid IS the item's feed, the one the record was read by.
  if (!track.podcastGuid && fav.feedGuid) track.podcastGuid = fav.feedGuid;
  return {
    episode: track,
    podcast: {
      id: episode.feedId ?? fav.feedId ?? 0,
      podcastGuid: fav.feedGuid ?? episode.podcastGuid,
      title: episode.feedTitle ?? fav.podcastTitle ?? '',
      image,
      artwork: image,
      medium: 'music',
    },
  };
}

/**
 * How many episodes the play history on the Listen tab holds.
 *
 * The queue's number, on purpose: a history entry is a queue item plus a time,
 * so with the same cap the history can never weigh more on disk than the queue
 * already may — and both are non-evictable, so neither may be the value that
 * fills a store out from under the user's settings. Fifty is weeks of the
 * "listen to a few, then go back and boost them" this list exists for.
 */
export const PLAY_HISTORY_CAP = 50;

/** Seconds of LISTENING (see `listenStep`) before an episode enters the history. */
export const PLAY_HISTORY_LISTEN_SEC = 60;

/** The largest single move of `positionSec` that still counts as listening. */
export const LISTEN_STEP_MAX_SEC = 10;

/**
 * How much of one store tick counts as listening, in seconds.
 *
 * `positionSec` moves about once a second while the element plays, so a tick
 * is ~1 s at 1× and ~5 s at 5×, and both count. A bigger move is a SEEK — the
 * +30 button, a scrub, a resume that lands at 40:00 — and the listener did not
 * hear what it skipped, so it counts nothing; neither does a rewind. Without
 * this, "a minute of play" would be "a position past a minute", and every
 * episode sampled from a saved place would enter the history.
 */
export function listenStep(prevSec: number, nextSec: number): number {
  const d = nextSec - prevSec;
  return Number.isFinite(d) && d > 0 && d <= LISTEN_STEP_MAX_SEC ? d : 0;
}

/**
 * The play history after one more listen: the entry on TOP with `at: now`,
 * any earlier entry for the same episode (`epKey`) removed, the oldest dropped
 * past `PLAY_HISTORY_CAP`.
 *
 * **A LOG, the opposite of the queue's rule, and both halves are deliberate.**
 * The queue refuses a duplicate and refuses at its cap, because its HEAD is
 * the valuable end. Here the newest entry is: the history exists so somebody
 * can boost what they just heard, so a re-listen must come back to the top
 * rather than stay buried, and a full history must shed its oldest rather than
 * refuse the episode they came to boost. The same `epKey` as the queue, so an
 * empty `<guid></guid>` cannot fold two episodes of one feed into one row.
 *
 * Expects the item already shaped for storage (`trimForQueue` and
 * `queueShowFor`), as `enqueueEpisode` does; it does not reshape it.
 */
export function addToHistory(
  list: readonly HistoryItem[],
  item: QueueItem,
  now: number,
): HistoryItem[] {
  const key = epKey(item.episode);
  return [
    { episode: item.episode, podcast: item.podcast, at: now },
    ...list.filter((h) => epKey(h.episode) !== key),
  ].slice(0, PLAY_HISTORY_CAP);
}

/**
 * What this device's boost log says was boosted to one episode: the sats that
 * SETTLED, and whether any leg is unanswered. Drawn as "⚡ N boosted" beside
 * the history row's BOOST button.
 *
 * **Legs, never `StoredBoost.sats`.** The modal logs a boost "regardless of
 * rail", so a boost whose every leg failed is in the log at its full intent
 * total — counting that would tell somebody an episode they never paid was
 * paid. **`unsure` is invariant 11 on this surface:** a leg whose wallet never
 * answered (`indeterminate`) may have paid, and a mark reading as "nothing
 * sent" beside a BOOST button invites the second payment.
 *
 * **The show must match as well as the episode guid** — the show's guid, or
 * its feed id where the boost or the show has none. Item guids are not unique
 * between feeds ("1", "ep-1"), and an empty guid is no identity at all.
 */
export function boostedOnDevice(
  boosts: readonly Pick<StoredBoost, 'episodeGuid' | 'podcastGuid' | 'podcastId' | 'legs'>[],
  episode: Pick<Episode, 'guid'>,
  podcast: Pick<Podcast, 'podcastGuid' | 'id'>,
): { sats: number; unsure: boolean } {
  let sats = 0;
  let unsure = false;
  if (!episode.guid) return { sats, unsure };
  for (const b of boosts) {
    if (b.episodeGuid !== episode.guid) continue;
    const sameShow = b.podcastGuid && podcast.podcastGuid
      ? b.podcastGuid === podcast.podcastGuid
      : b.podcastId === podcast.id;
    if (!sameShow) continue;
    for (const l of b.legs ?? []) {
      if (l.ok) sats += l.sats;
      else if (l.indeterminate) unsure = true;
    }
  }
  return { sats, unsure };
}

/**
 * The index of the next row that can actually be played, walking `step` from
 * `from`, or `-1` when there is none.
 *
 * **It SKIPS rather than stops, and the difference is the whole point on a
 * playlist.** An unresolved track sits between two playable ones — Podcast Index
 * has not crawled that album yet — so stopping there ends the listening session
 * on a row that renders as "Track not in Podcast Index". Every failure this
 * guards is silent: playback simply stops, or it "plays" something with no
 * audio, and neither says why.
 *
 * **One helper, read by three callers on purpose.** `playNext`/`playPrev` decide
 * where playback goes, `<TransportControls>` decides whether ⏮/⏭ are enabled,
 * and a button that looks enabled and does nothing when pressed is the same
 * dead control this repo has shipped twice. They cannot disagree while they read
 * one function.
 *
 * `from < 0` means the playing item is not in this queue at all, which is not a
 * position to step from.
 */
export function nextPlayableIndex(
  queue: readonly Pick<Episode, 'enclosureUrl' | 'unresolved'>[],
  from: number,
  step: 1 | -1,
): number {
  return nextPlayableIndexBy(queue, from, step, (e) => e);
}

/**
 * "New episodes from your favorites" — the pure half, kept here so
 * `check:favnew` can import the shipping functions rather than a copy.
 *
 * **THERE IS NO DETECTION STEP, and that is the design.** The obvious shape is
 * to ask "did this feed change?" and then fetch the ones that did. Podcast
 * Index makes that unnecessary: `/episodes/byfeedid` takes a COMMA-SEPARATED
 * list of feed ids and a `since`, so one call answers "what came out on these
 * shows since this moment" WITH the episode records. The comparison happens
 * inside PI instead of against a cache of ours — which also sidesteps the two
 * seven-day caches (`bmb:pmeta` and the read index's `pi_podcasts`) that any
 * freshness field of ours would have had to be read through.
 *
 * Measured 2026-09-12 against the live API:
 *   - `id=920666,41504&since=…` → rows from both feeds, 351 ms.
 *   - `since` filters `datePublished` and is EXCLUSIVE, so storing the exact
 *     `datePublished` of the newest row shown is the right mark, no off-by-one.
 *   - **PI truncates the id list at exactly 200, silently, with a 200 OK.** A
 *     feed at position 201 is absent; move it to position 1 of the same list
 *     and it is answered. Nothing on the wire says so.
 *   - `max` is GLOBAL across the batch, applied after a newest-first sort, so
 *     truncation drops the oldest rows across every feed at once.
 */

/** How far back a feed with no mark looks. A first run shows something useful
 *  rather than an empty box, and stops short of a year of back catalogue. */
export const FAV_NEW_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * The most rows the section will ever hold, however many feeds moved.
 *
 * 250 since 2026-10-01, when a show's FIRST check began showing its latest
 * episode (`selectLatestEpisodes`) and rows stopped aging out: the list has to
 * hold one row per show for a real library (221 shows, the owner's), and it is
 * now the bound that matters, since only CLEAR, ✕ and this cap retire a row.
 * It is written to `bmb:newmarks:<npub>`, which is not evictable, through
 * `trimForQueue` — so a row costs its record minus the show notes.
 */
export const FAV_NEW_CAP = 250;

/**
 * How old a show's latest episode may be and still appear on its first check.
 * Ninety days, the owner's choice: a monthly show is not missing, and a show
 * that stopped publishing does not put an old episode on the list.
 */
export const FAV_NEW_SEED_WINDOW_MS = 90 * 24 * 60 * 60 * 1000;

/**
 * Feeds one `/api/new-episodes` request may name — ONE number for both ends.
 *
 * The route slices `feeds` to it, and that is a SECURITY cap: the list is
 * attacker-controlled length, and every id past it is one more Podcast Index
 * call on our quota. The section batches its library by it. Two copies of the
 * number would let the client send ids the route drops without a word — and a
 * dropped id is never in `covered`, so those shows would read as "could not
 * check" on every pass, for ever.
 */
export const NEW_EPISODES_MAX_FEEDS = 100;

/**
 * Feeds one `/api/new-episodes?latest=1` request may name — again ONE number
 * for both ends, for the reason `NEW_EPISODES_MAX_FEEDS` gives.
 *
 * Sized against the CLOCK. That mode makes one Podcast Index call PER FEED, at
 * `PI_FANOUT` at a time behind a probe, and `PI_TIMEOUT_MS` is 8 s with no
 * `maxDuration` set: at 24 the worst case is 1 + ceil(23 / 6) = 5 rounds, 40 s,
 * inside what `/api/live-shows` already accepts. At 100 it was 18 rounds,
 * 144 s. Measured 2026-10-01 on the dev server: 100 real feeds answered in
 * 1.8–2.6 s, so the realistic cost of the smaller number is a few more requests.
 */
export const NEW_EPISODES_LATEST_MAX_FEEDS = 24;

/**
 * PI's own ceiling on a comma-separated feed-id list, and the reason this
 * constant exists rather than being inlined.
 *
 * **PI truncates at exactly 200 and says nothing.** Measured 2026-09-12 three
 * ways: a known-good feed at position 200 is answered, the same feed at
 * position 201 is not, and moving it to position 1 of that same 201-id list
 * brings it back. The response is a 200 OK either way. That is the failure
 * `probeThenBatch`'s comment records ("shipping only the first is what made a
 * 231-track list resolve four"), except here nothing errors, so nothing
 * downstream can notice. Anything building that list slices to this — and it
 * lives HERE, not in `lib/pi.ts`, so `check:favnew` can pin it and the wrapper
 * imports the same number.
 */
export const PI_FEED_IDS_MAX = 200;

/**
 * The one `since` to ask a batch of feeds with.
 *
 * It is the MINIMUM mark across the batch, floored at the horizon. The floor is
 * the load-bearing half: one never-checked feed would otherwise drag the whole
 * batch back to the epoch, and because PI's `max` is global, the truncation
 * would then eat the newest episodes of every OTHER feed in the same call.
 *
 * Per-feed accuracy is restored afterwards by `selectNewEpisodes`, which
 * compares each row against its own feed's mark. This number only has to be
 * early enough to miss nothing.
 */
export function sinceForBatch(
  marks: Record<string, number>,
  guids: readonly string[],
  nowMs: number,
): number {
  const horizon = Math.floor((nowMs - FAV_NEW_WINDOW_MS) / 1000);
  let min = Infinity;
  for (const g of guids) {
    const m = marks[g];
    // A feed with no mark is the first run: the horizon is its mark.
    min = Math.min(min, typeof m === 'number' ? m : horizon);
  }
  return Math.max(horizon, Number.isFinite(min) ? min : horizon);
}

/**
 * The rows worth showing, newest first.
 *
 * **Each row is compared against ITS OWN feed's mark, never the batch's
 * `since`.** Trusting the batch floor is the obvious shortcut and it re-shows
 * everything back to the least-recently-checked feed's mark, for every feed,
 * on every refresh — a list that grows instead of draining.
 *
 * An episode with no `datePublished` is DROPPED rather than treated as new:
 * undated rows are routinely a feed's oldest, and defaulting them to new puts
 * a decade of back catalogue at the top of the page on the first open. Rows
 * that cannot be played, or that are live broadcasts, are dropped here too, so
 * no surface has to re-derive that refusal.
 */
export function selectNewEpisodes(
  rows: readonly Episode[],
  marks: Record<string, number>,
  guidByFeedId: Record<number, string>,
  nowMs: number,
): Episode[] {
  const horizon = Math.floor((nowMs - FAV_NEW_WINDOW_MS) / 1000);
  const seen = new Set<string>();
  return rows
    .filter((e) => {
      const guid = guidByFeedId[e.feedId];
      // A row for a feed we did not ask about is not ours to show.
      if (!guid) return false;
      if (typeof e.datePublished !== 'number') return false;
      if (!isPlayableRow(e) || e.liveStatus) return false;
      const floor = typeof marks[guid] === 'number' ? marks[guid] : horizon;
      if (e.datePublished <= floor) return false;
      const k = epKey(e);
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    })
    .sort((a, b) => (b.datePublished ?? 0) - (a.datePublished ?? 0))
    .slice(0, FAV_NEW_CAP);
}

/**
 * The marks to store after a pass, and the three states it has to tell apart.
 *
 * **`rows` is the list the reader KEEPS, never everything the pass fetched.**
 * The caller passes `mergeNewEpisodeRows`' output, and the difference is not
 * bookkeeping. A pass over a hundred shows returns several hundred records
 * while the list holds `FAV_NEW_CAP`; handing this the fetched set advanced
 * every feed's mark past rows the section had already thrown away, so those
 * episodes were marked as seen and could never come back. A mark may only
 * describe a row that is on the list.
 *
 * Per feed the kept rows are a date-PREFIX of that feed's own rows — the merge
 * sorts newest-first across every feed and slices the top — so the newest kept
 * row of a feed is also its newest row, and no middle is skipped.
 *
 * 1. A feed **not covered** — PI could not be asked about it — keeps its mark.
 *    Advancing it would skip whatever it published while we were failing.
 * 2. A covered feed with **no rows** keeps its mark. `since` is exclusive, so
 *    there is nothing to advance TO, and stamping `now` would make a
 *    back-dated item invisible for ever.
 * 3. A **truncated** answer advances NOTHING. PI's `max` is global and drops
 *    the oldest rows across the batch, so the rows we did not see are between
 *    the mark and the ones we did — advancing past them loses the middle.
 *
 * A mark never moves backwards, for the same reason it never moves without
 * evidence: a publisher unpublishing their latest, or a partial crawl, would
 * otherwise re-offer everything between the two on the next pass.
 */
export function advanceMarks(
  prev: Record<string, number>,
  rows: readonly Episode[],
  coveredGuids: readonly string[],
  guidByFeedId: Record<number, string>,
  truncated: boolean,
): Record<string, number> {
  if (truncated) return { ...prev };
  const next = { ...prev };
  const covered = new Set(coveredGuids);
  for (const e of rows) {
    const guid = guidByFeedId[e.feedId];
    if (!guid || !covered.has(guid)) continue;
    if (typeof e.datePublished !== 'number') continue;
    if (e.datePublished > (next[guid] ?? 0)) next[guid] = e.datePublished;
  }
  return next;
}

/**
 * Drop marks for shows that are no longer favorited, and bound the rest.
 *
 * An unfavorited show's mark is dead weight, and re-favoriting it should show
 * its recent episodes again rather than silently resume from a mark set months
 * ago. The cap is a backstop for a library far larger than the prune expects.
 */
export function pruneMarks(
  marks: Record<string, number>,
  liveGuids: readonly string[],
  cap = 1000,
): Record<string, number> {
  const live = new Set(liveGuids);
  const kept = Object.entries(marks).filter(([g]) => live.has(g));
  if (kept.length <= cap) return Object.fromEntries(kept);
  return Object.fromEntries(kept.sort((a, b) => b[1] - a[1]).slice(0, cap));
}

/**
 * The list the section carries from one pass to the next.
 *
 * **A pass ADDS to the list; it does not replace it.** One pass covers
 * `MAX_FEEDS` shows and a library can be larger, so a replace made pass 2
 * delete what pass 1 found — and, because the marks had already advanced over
 * it, deleted it for good. That is also why this runs BEFORE `advanceMarks`
 * and feeds it: what survives here is what a mark is allowed to describe.
 *
 * **NO ROW IS RETIRED BY AGE — since 2026-10-01, by the owner's decision.** It
 * used to drop anything past the seven-day horizon; a show's first check now
 * shows its latest episode, which is routinely weeks old, and the list works
 * like an inbox: a row leaves when the reader clears it (CLEAR, ✕), when its
 * show is unfavorited (`pruneNewRows`), or when this cap pushes it out — the
 * OLDEST first. What can ENTER is still bounded upstream: `selectNewEpisodes`
 * takes only rows past each feed's mark, and `selectLatestEpisodes` one row per
 * show under 90 days.
 *
 * The union is keyed by `epKey`, with the NEW record winning, so a re-fetched
 * episode updates in place rather than appearing twice: PI corrects a title or
 * a duration after a crawl, and the stale copy is the one worth losing. An
 * undated row is dropped, carried or found — nothing can order it.
 *
 * Newest-first, and capped at `FAV_NEW_CAP`. The cap keeps the persisted
 * record bounded — this list is written to `bmb:newmarks:<npub>`, which is not
 * evictable, so its size is this function's problem and nobody else's.
 */
export function mergeNewEpisodeRows(
  prev: readonly Episode[],
  found: readonly Episode[],
  dismissed?: ReadonlySet<string>,
): Episode[] {
  const byKey = new Map<string, Episode>();
  for (const e of prev) byKey.set(epKey(e), e);
  for (const e of found) byKey.set(epKey(e), e);
  return [...byKey.values()]
    .filter((e) =>
      typeof e.datePublished === 'number' &&
      !(dismissed && dismissed.has(epKey(e))))
    .sort((a, b) => (b.datePublished ?? 0) - (a.datePublished ?? 0))
    .slice(0, FAV_NEW_CAP);
}

/**
 * A show's FIRST check: its latest episode, one row per show.
 *
 * The owner's rule (2026-10-01). Before it, a show with no mark showed only
 * what it published in the last seven days, so a monthly show was simply
 * absent from the section the first time it was checked — on a new device that
 * was most of the library. Now each show contributes its NEWEST dated,
 * playable, non-live row, if that is under `FAV_NEW_SEED_WINDOW_MS` old.
 *
 * Per FEED, never "the newest N overall": `/api/new-episodes?latest=1` asks one
 * row per feed precisely because PI's `max` is global across a batch, and a
 * daily show would otherwise fill it. A row whose feed we did not ask about is
 * dropped, as in `selectNewEpisodes`. It ignores the marks on purpose: on a
 * device that already has them this runs once per show, by the owner's choice,
 * and `mergeNewEpisodeRows` dedupes against what is already on the list.
 */
export function selectLatestEpisodes(
  rows: readonly Episode[],
  guidByFeedId: Record<number, string>,
  nowMs: number,
): Episode[] {
  const floor = Math.floor((nowMs - FAV_NEW_SEED_WINDOW_MS) / 1000);
  const newest = new Map<number, Episode>();
  for (const e of rows) {
    if (!guidByFeedId[e.feedId]) continue;
    if (typeof e.datePublished !== 'number' || e.datePublished <= floor) continue;
    if (!isPlayableRow(e) || e.liveStatus) continue;
    const held = newest.get(e.feedId);
    if (!held || e.datePublished > (held.datePublished ?? 0)) newest.set(e.feedId, e);
  }
  return [...newest.values()]
    .sort((a, b) => (b.datePublished ?? 0) - (a.datePublished ?? 0))
    .slice(0, FAV_NEW_CAP);
}

/**
 * The marks after a show's FIRST check: a show with NO mark is marked at the
 * newest date its feed answered with. A show that already has one is left
 * exactly where it is.
 *
 * **Why a show with no mark gets ONLY the first check.** Measured 2026-10-01 in
 * the browser on a new device: with the ordinary seven-day check also run for
 * never-checked shows, daily news shows filled all 250 places and pushed every
 * show's latest episode off the list, and that request was TRUNCATED — so no
 * mark advanced and the next pass flooded again. So the first check is the
 * whole of a new show's first pass, and its mark comes from it.
 *
 * **This breaks "a mark may only describe a row on the list" ON PURPOSE, and
 * only here.** The first check is a statement about the FEED, not a fetch of
 * new episodes: everything before the newest is, by the owner's rule, not
 * shown, and a newest too old to show (past 90 days) is still the point after
 * which episodes are new. **A show that already has a mark is never moved
 * here**: its ordinary check moves it and honours truncation, and moving it
 * from this answer would skip whatever lay between the mark and the latest.
 */
export function seedMarks(
  marks: Record<string, number>,
  rows: readonly Episode[],
  coveredGuids: readonly string[],
  guidByFeedId: Record<number, string>,
): Record<string, number> {
  const covered = new Set(coveredGuids);
  const next = { ...marks };
  for (const e of rows) {
    const guid = guidByFeedId[e.feedId];
    if (!guid || !covered.has(guid) || guid in marks) continue;
    if (typeof e.datePublished !== 'number') continue;
    if (e.datePublished > (next[guid] ?? 0)) next[guid] = e.datePublished;
  }
  return next;
}

/**
 * The dismissed keys to keep: the NEWEST `FAV_NEW_CAP`.
 *
 * Keys are appended as the reader removes rows, so the end of the array is the
 * most recent. The end of a pass and the storage read both used
 * `slice(0, cap)`, which over the cap kept the OLDEST — so the row just removed
 * was the one forgotten, and it came back on a truncated pass. One function,
 * because there were four sites and two of them had it right.
 */
export function capDismissed(keys: readonly string[]): string[] {
  return keys.slice(-FAV_NEW_CAP);
}

/**
 * Drop carried rows whose show is no longer favorited.
 *
 * The companion to `pruneMarks`, and it runs under the same gate: a prune is a
 * DELETION, so it needs a favorites list worth deleting against rather than
 * whatever pre-hydration subset a pass happened to see. Unfavoriting a show
 * must take its rows off this list too — the alternative is a row the reader
 * cannot get rid of, on a section whose whole promise is that it drains.
 *
 * It matches on `feedId`, not `podcastGuid`, because that is the identifier
 * every row carries: `buildEpisode` fills `podcastGuid` from Podcast Index's
 * record and PI leaves it out often enough that a guid match would silently
 * empty the list.
 *
 * A row that a playlist brought (`viaPlaylist`) stays while the PLAYLIST is a
 * favorite: the show it names is often not one.
 */
export function pruneNewRows(
  rows: readonly Episode[],
  liveFeedIds: readonly number[],
  liveGuids: readonly string[] = [],
): Episode[] {
  const live = new Set(liveFeedIds);
  const guids = new Set(liveGuids);
  return rows.filter((e) => rowIsFollowed(e, live, guids));
}

/** Whether a row's show, or the playlist that brought it, is still a favorite. */
export function rowIsFollowed(
  row: Pick<Episode, 'feedId' | 'viaPlaylist'>,
  feedIds: { has(id: number): boolean },
  guids: ReadonlySet<string>,
): boolean {
  return feedIds.has(row.feedId) || (!!row.viaPlaylist && guids.has(row.viaPlaylist));
}

/*
 * FAVORITED PODCAST PLAYLISTS in NEW EPISODES (docs/feeds.md, "New episodes of
 * a favorited podcast playlist"). Podcast Index has no episode for a feed that
 * only refers to other feeds, so the pass reads the playlist itself. A
 * reference has no date: "new" is "this device has not dealt with it", and the
 * order of the list proves nothing (some are newest first, some oldest first).
 */

/** Playlists one pass may read, one after the other, against 30 a minute. */
export const NEW_PLAYLISTS_PER_PASS = 12;
/** References a playlist's FIRST check looks up, half from each end. */
export const PLAYLIST_FIRST_ASK = 24;
/** References a later check looks up: one `/api/episode-by-guid/batch`. */
export const PLAYLIST_NEW_ASK = 100;
/** Rows one playlist may add in one pass. A rebuilt list must not flood. */
export const PLAYLIST_NEW_MAX = 20;
/** References one device remembers per playlist: `MAX_PLAYLIST_REFS`. */
export const PLAYLIST_SEEN_CAP = 5000;
const WEEK_SECS = 7 * 86_400;

type PlaylistRef = { feedGuid: string; itemGuid: string };
/** What `/api/episode-by-guid/batch` answers. An ABSENT key: could not ask. */
type PlaylistAnswers = Readonly<Record<string, Episode | null>>;
const refAnswerKey = (r: PlaylistRef) => `${r.feedGuid}:${r.itemGuid}`;

/** A reference in seven characters: a list of 1,000 is 8 KB on the device. */
export function playlistRefKey(r: PlaylistRef): string {
  return fnvHash(refAnswerKey(r)).toString(36);
}

/** Known to be a podcast playlist: by its medium, or because it was read as one. */
export function isKnownPodcastPlaylist(medium: string | undefined, mark: PlaylistMark | undefined): boolean {
  return medium?.trim().toLowerCase() === 'podcastl' || mark?.seen !== undefined;
}

/**
 * The favorites to read as a playlist, the stalest first.
 *
 * Podcast Index holds most playlists as `podcast`, and a favorite keeps that
 * word. So a favorite with that medium, or with none, counts too when its first
 * check was ANSWERED and brought no episode at all (`seeded` with no mark).
 */
export function playlistsToCheck<F extends { podcastGuid: string; medium?: string; url?: string }>(
  favorites: readonly F[],
  record: Pick<NewEpisodeMarks, 'marks' | 'seeded' | 'playlists'>,
  nowSec: number,
  force = false,
): { ask: F[]; waiting: F[] } {
  const mark = (f: F) => record.playlists?.[f.podcastGuid];
  const ask: F[] = [];
  /** The ones whose feed did not answer and is not asked now. They were not
   *  checked, and the page must say so. A press (`force`) asks them. */
  const waiting: F[] = [];
  for (const f of favorites) {
    if (!/^https?:\/\//i.test(f.url ?? '')) continue;
    const medium = f.medium?.trim().toLowerCase() ?? '';
    const may = isKnownPodcastPlaylist(f.medium, mark(f))
      || ((medium === '' || medium === 'podcast')
        && f.podcastGuid in (record.seeded ?? {}) && !(f.podcastGuid in record.marks));
    if (!may) continue;
    if ((mark(f)?.next ?? 0) <= nowSec || (force && mark(f)?.fails)) ask.push(f);
    else if (mark(f)?.fails) waiting.push(f);
  }
  ask.sort((a, b) => (mark(a)?.at ?? 0) - (mark(b)?.at ?? 0));
  return { ask, waiting };
}

/**
 * How many playlists a pass leaves for the next one: past its limit, and not
 * asked in the last `freshSec`. Without that second half a library of 13 said
 * "1 more show has not been checked yet" after every press, for ever. A favorite
 * that only MAY be a playlist is not counted: Podcast Index answered for it.
 */
export function playlistsLeftOver(
  ask: readonly { podcastGuid: string; medium?: string }[],
  playlists: NewEpisodeMarks['playlists'],
  nowSec: number,
  freshSec: number,
): number {
  return ask.slice(NEW_PLAYLISTS_PER_PASS).filter((f) => {
    const mark = playlists?.[f.podcastGuid];
    return isKnownPodcastPlaylist(f.medium, mark) && (mark?.at ?? 0) <= nowSec - freshSec;
  }).length;
}

/**
 * The references to look up: on a first check the two ends of the list, where
 * its newest episode stands in either order; after that the ones not in `seen`.
 */
export function playlistRefsToAsk<R extends PlaylistRef>(refs: readonly R[], mark: PlaylistMark | undefined): R[] {
  const first = mark?.seen === undefined;
  const seen = new Set(mark?.seen?.split('.'));
  const fresh = first ? refs : refs.filter((r) => !seen.has(playlistRefKey(r)));
  const max = first ? PLAYLIST_FIRST_ASK : PLAYLIST_NEW_ASK;
  return fresh.length <= max ? [...fresh] : [...fresh.slice(0, max / 2), ...fresh.slice(-max / 2)];
}

/**
 * The rows a playlist adds, newest first. A first check adds the latest episode
 * if it is under 90 days old, the rule a show has (`selectLatestEpisodes`).
 * After that an old episode counts too: what is new is its place on the list.
 */
export function selectPlaylistEpisodes(
  asked: readonly PlaylistRef[],
  answers: PlaylistAnswers,
  playlistGuid: string,
  first: boolean,
  nowMs: number,
): Episode[] {
  const floor = first ? Math.floor((nowMs - FAV_NEW_SEED_WINDOW_MS) / 1000) : 0;
  return asked
    .map((r) => answers[refAnswerKey(r)])
    .filter((e): e is Episode => !!e && isPlayableRow(e) && !e.liveStatus && (e.datePublished ?? 0) > floor)
    .sort((a, b) => (b.datePublished ?? 0) - (a.datePublished ?? 0))
    .slice(0, first ? 1 : PLAYLIST_NEW_MAX)
    .map((e) => ({ ...e, viaPlaylist: playlistGuid }));
}

/**
 * The mark after a playlist was read. A reference is dealt with, unless:
 *
 * - nobody could be asked about it (its key is ABSENT);
 * - Podcast Index does not hold it YET. A curator can be faster than the crawl,
 *   so it is asked again for a week, then given up;
 * - its row was offered and the full list had no room (`kept` says no).
 *
 * A first check settles the whole list. A key is never taken out because the
 * list lost it: a list that comes back short once and then whole is not new.
 */
export function nextPlaylistMark(
  mark: PlaylistMark | undefined,
  refs: readonly PlaylistRef[],
  asked: readonly PlaylistRef[],
  answers: PlaylistAnswers,
  offered: readonly Episode[],
  kept: (e: Episode) => boolean,
  nowSec: number,
): PlaylistMark {
  const all = refs.map(playlistRefKey);
  const before = mark?.seen ? mark.seen.split('.') : [];
  if (mark?.seen === undefined) return { at: nowSec, seen: all.slice(0, PLAYLIST_SEEN_CAP).join('.') };
  const lost = new Set(offered.filter((e) => !kept(e)).map(epKey));
  const open = new Set<string>();
  const wait: Record<string, number> = {};
  for (const r of asked) {
    const k = playlistRefKey(r);
    const answer = answers[refAnswerKey(r)];
    if (answer === undefined) open.add(k);
    else if (answer && lost.has(epKey(answer))) open.add(k);
    else if (answer === null) {
      const since = mark.wait?.[k] ?? nowSec;
      if (nowSec - since < WEEK_SECS) { wait[k] = since; open.add(k); }
    }
  }
  // The list's own references first, so the cap forgets the ones it lost.
  const seen = [...new Set([...all, ...before])].filter((k) => !open.has(k)).slice(0, PLAYLIST_SEEN_CAP);
  return { at: nowSec, seen: seen.join('.'), ...(Object.keys(wait).length && { wait }) };
}

/** A feed that answered and is no podcast playlist: asked again in a week. One
 *  that was a playlist before keeps what it knows, and is asked next pass. */
export function notAPlaylistMark(mark: PlaylistMark | undefined, nowSec: number): PlaylistMark {
  return mark?.seen !== undefined ? { ...mark, at: nowSec } : { at: nowSec, next: nowSec + WEEK_SECS };
}

/**
 * The mark after a list was read and Podcast Index could not be asked about it.
 * Nothing counts as seen, and the next pass asks again. Only the time moves, so
 * the lists that fail do not take every place of a pass.
 */
export function triedPlaylistMark(mark: PlaylistMark | undefined, nowSec: number): PlaylistMark {
  return { ...(mark?.seen !== undefined && { seen: mark.seen }), ...(mark?.wait && { wait: mark.wait }), at: nowSec };
}

/**
 * The mark after the FEED did not answer. A known playlist is asked again next
 * pass. One that was never read as one is often a show whose host is gone, so
 * from its second failure it waits: 1 hour, 4, 16… up to a week.
 */
export function failedPlaylistMark(medium: string | undefined, mark: PlaylistMark | undefined, nowSec: number): PlaylistMark {
  if (isKnownPodcastPlaylist(medium, mark)) return triedPlaylistMark(mark, nowSec);
  const fails = (mark?.fails ?? 0) + 1;
  return { at: nowSec, fails, ...(fails > 1 && { next: nowSec + Math.min(900 * 4 ** (fails - 1), WEEK_SECS) }) };
}

/*
 * EARLIER — the list under NEW EPISODES on Podcasts › Following (Chad,
 * 2026-12-25: "I have a hard time going back and finding past episodes that are
 * new of shows I follow"). The last 90 days of the shows the reader follows,
 * also what they cleared, queued or played. The rows are what this device was
 * already sent, plus one fill per show (`/api/new-episodes/earlier`).
 */

/** Newest episodes one fill brings per show: a weekly show's 90 days are 13. */
export const EARLIER_PER_SHOW = 20;
/** Rows one device keeps. Measured 2026-12-25: a row is about 570 characters. */
export const EARLIER_CAP = 800;
/** Shows one fill request may name. */
export const EARLIER_MAX_FEEDS = 40;
/**
 * Shows and rows of ONE Podcast Index call. The time of a call grows with both:
 * on 2026-12-25 one call for 40 busy shows and 800 rows took more than the 8 s
 * we wait. `EARLIER_PI_MAX / EARLIER_PI_FEEDS >= EARLIER_PER_SHOW` is
 * load-bearing: a FULL answer then always holds at least one show's whole
 * share, so asking again without the satisfied shows makes progress.
 */
export const EARLIER_PI_FEEDS = 20;
export const EARLIER_PI_MAX = 400;
/** Podcast Index calls one fill request may cost. */
export const EARLIER_PI_CALLS = 5;

/** A longer address is not artwork or a file; it would only fill the store. */
const EARLIER_URL_MAX = 2000;

/** What EARLIER keeps of an episode, or null for one it cannot list. */
export function packEarlierRow(e: Episode | EarlierRow, own = false): EarlierRow | null {
  if (typeof e.datePublished !== 'number' || !(e.feedId > 0)) return null;
  const kept = own || (e as EarlierRow).own;
  const enclosureUrl = e.enclosureUrl ?? '';
  // A row from NEW EPISODES moves here whatever it is; its press then says why it cannot play.
  if (!kept && (!isPlayableRow(e as Episode) || (e as Episode).liveStatus)) return null;
  if (enclosureUrl.length > EARLIER_URL_MAX || (e.guid?.length ?? 0) > EARLIER_URL_MAX) return null;
  return {
    id: e.id,
    ...(e.guid && { guid: e.guid }),
    feedId: e.feedId,
    title: (e.title ?? '').slice(0, 300),
    datePublished: e.datePublished,
    ...(e.duration && { duration: e.duration }),
    ...(e.image && e.image.length <= EARLIER_URL_MAX && { image: e.image }),
    enclosureUrl,
    ...(e.enclosureType && { enclosureType: e.enclosureType.slice(0, 100) }),
    ...(kept && { own: true as const }),
    // Its show is not a favorite, so the row carries the show's name and guid.
    ...(e.viaPlaylist && {
      viaPlaylist: e.viaPlaylist,
      ...(e.podcastGuid && { podcastGuid: e.podcastGuid }),
      ...(e.feedTitle && { feedTitle: e.feedTitle.slice(0, 300) }),
    }),
  };
}

const newestFirst = (a: EarlierRow, b: EarlierRow) => (b.datePublished ?? 0) - (a.datePublished ?? 0);

/**
 * The rows to keep: `found` over `prev`, 90 days, newest first.
 *
 * **ONE DAILY SHOW NEVER PUSHES A MONTHLY SHOW OUT.** Each show keeps its newest
 * `EARLIER_PER_SHOW`, and over the total cap the DEEPEST rows go first (a
 * show's 20th before any show's 19th), never the oldest: by date alone the
 * daily shows would fill the list. A row that stood in NEW EPISODES (`own`) is
 * past the per-show limit: CLEAR moves a row here, it never makes it vanish.
 * Over the total cap it counts as its show's third row at the deepest, so a
 * cleared daily show still leaves every other show its newest two.
 */
export function mergeEarlierRows(
  prev: readonly EarlierRow[],
  found: readonly EarlierRow[],
  nowMs: number,
): EarlierRow[] {
  const floor = Math.floor((nowMs - FAV_NEW_SEED_WINDOW_MS) / 1000);
  const byKey = new Map<string, EarlierRow>();
  for (const r of [...prev, ...found]) {
    // With the show: feeds use guids like "1", and many shows meet here.
    const k = `${r.feedId}|${epKey(r)}`;
    byKey.set(k, byKey.get(k)?.own && !r.own ? { ...r, own: true } : r);
  }
  const depth = new Map<number, number>();
  const ranked: { row: EarlierRow; rank: number }[] = [];
  for (const row of [...byKey.values()].sort(newestFirst)) {
    // A date far ahead would hold the top of the list for months.
    if ((row.datePublished ?? 0) < floor || (row.datePublished ?? 0) > nowMs / 1000 + 86_400) continue;
    const rank = depth.get(row.feedId) ?? 0;
    if (rank >= EARLIER_PER_SHOW && !row.own) continue;
    depth.set(row.feedId, rank + 1);
    ranked.push({ row, rank: row.own ? Math.min(rank, 2) : rank });
  }
  if (ranked.length > EARLIER_CAP) {
    ranked.sort((a, b) => a.rank - b.rank || newestFirst(a.row, b.row));
    ranked.length = EARLIER_CAP;
  }
  return ranked.map((r) => r.row).sort(newestFirst);
}

/**
 * The rows EARLIER paints: `followed` shows only (Podcast Index id -> guid), or
 * a row that a followed playlist brought to NEW EPISODES, and never a row NEW EPISODES holds. A row newer than its show's MARK is one
 * the check has not taken yet, so it waits for that list — unless it stood
 * there already (`own`, or in `removed`, the keys `bmb:newmarks` remembers), or
 * is past the window the check asks for (`sinceForBatch`): no check will ever
 * bring that one, and it would stand in neither list.
 */
export function paintedEarlierRows(
  rows: readonly EarlierRow[],
  inNew: ReadonlySet<string>,
  removed: ReadonlySet<string>,
  marks: Readonly<Record<string, number>>,
  followed: ReadonlyMap<number, string>,
  nowMs: number,
): EarlierRow[] {
  const floor = Math.floor((nowMs - FAV_NEW_SEED_WINDOW_MS) / 1000);
  const checkFloor = Math.floor((nowMs - FAV_NEW_WINDOW_MS) / 1000);
  const guids = new Set(followed.values());
  return rows.filter((r) => {
    const guid = followed.get(r.feedId);
    const key = epKey(r);
    if (!rowIsFollowed(r, followed, guids) || (r.datePublished ?? 0) < floor || inNew.has(key)) return false;
    return !!r.own || removed.has(key) || guid === undefined || !(guid in marks) || (r.datePublished ?? 0) <= Math.max(marks[guid], checkFloor);
  });
}

/**
 * One fill: the newest `EARLIER_PER_SHOW` rows of each show, with FEW calls.
 *
 * `ask` is the batch call, whose `max` is global and newest first, so a full
 * answer holds the daily shows and drops the monthly ones. Asking one call per
 * show would be exact and cost 150 calls for 150 shows. So: ask all, in lots of
 * `EARLIER_PI_FEEDS` side by side, and when an answer was full, ask again
 * WITHOUT the shows that have their share, within `EARLIER_PI_CALLS`. A show is `covered` only when its answer is whole. When
 * every first call fails, the error is the caller's (an outage); any other
 * failure only leaves its shows out of `covered`.
 */
export async function gatherEarlier<E extends { feedId: number }>(
  feeds: readonly number[],
  ask: (ids: number[]) => Promise<{ episodes: E[]; truncated: boolean }>,
): Promise<{ byFeed: Map<number, E[]>; covered: number[]; calls: number }> {
  const byFeed = new Map<number, E[]>();
  const covered: number[] = [];
  let left = [...feeds];
  let calls = 0;
  while (left.length && calls < EARLIER_PI_CALLS) {
    // Even lots: 20 + 5 fills the first one again, 13 + 12 fills none.
    const n = Math.min(Math.ceil(left.length / EARLIER_PI_FEEDS), EARLIER_PI_CALLS - calls);
    const size = Math.min(Math.ceil(left.length / n), EARLIER_PI_FEEDS);
    const lots = Array.from({ length: n }, (_, i) => left.slice(i * size, (i + 1) * size));
    const answers = await Promise.allSettled(lots.map((ids) => ask(ids)));
    const failed = answers.find((a) => a.status === 'rejected');
    if (!calls && failed && answers.every((a) => a.status === 'rejected')) throw failed.reason;
    calls += lots.length;
    left = answers.flatMap((a, i) => {
      if (a.status === 'rejected') return [];
      const got = new Map<number, E[]>(lots[i].map((id) => [id, []]));
      for (const e of a.value.episodes) got.get(e.feedId)?.push(e);
      return [...got].filter(([id, rows]) => {
        byFeed.set(id, rows.slice(0, EARLIER_PER_SHOW));
        const whole = !a.value.truncated || rows.length >= EARLIER_PER_SHOW;
        if (whole) covered.push(id);
        return !whole;
      }).map(([id]) => id);
    });
  }
  return { byFeed, covered, calls };
}

/**
 * Whether NEW EPISODES has a show to ask about: a favorite with a Podcast Index
 * feed id. A favorite whose `id` is still 0 has none, so the section hides
 * without one (a heading over an empty list would be a claim no request was
 * made to earn) — and the badge counts nothing then. Pinned by `check:tabs`.
 */
export function newEpisodesAskable(favorites: Readonly<Record<string, { id: number }>>): boolean {
  return Object.values(favorites).some((f) => f.id > 0);
}

/**
 * How many NEW EPISODES rows the list paints: the stored rows, less any the
 * reader dismissed — and none while the section hides (`newEpisodesAskable`).
 * The New tab's badge reads it (`lib/use-new-counts.ts`).
 *
 * `dismissed` is checked as well as `rows` because ✕ and CLEAR write both, and
 * a check pass that started before the press can write the row back — the
 * section hides it with the same key, so the badge must too, or it says 1 over
 * an empty list. The hidden section is the same rule: its rows stay on disk
 * until a full pass prunes them, and no pass runs while it hides, so a count of
 * the disk would sit on the dock with no row and no control to clear it.
 * Pinned by `check:tabs`.
 */
export function countNewEpisodeRows(
  record: Pick<NewEpisodeMarks, 'rows' | 'dismissed'>,
  favorites: Readonly<Record<string, { id: number }>>,
): number {
  return paintedNewEpisodeKeys(record, favorites).length;
}

/**
 * The `epKey` of each NEW EPISODES row the list paints — the rows
 * `countNewEpisodeRows` counts, by the same rule. The New tab's number counts
 * the ones New has not shown yet (`unseenNewCount`, lib/tabs.ts), and New marks
 * them seen while it is open. Pinned by `check:tabs`.
 */
export function paintedNewEpisodeKeys(
  record: Pick<NewEpisodeMarks, 'rows' | 'dismissed'>,
  favorites: Readonly<Record<string, { id: number }>>,
): string[] {
  if (!newEpisodesAskable(favorites)) return [];
  const gone = new Set(record.dismissed ?? []);
  return (record.rows ?? []).map(epKey).filter((k) => !gone.has(k));
}

/** `rows` with the one at `from` at `to`; the others keep their order. */
export function moveRow<T>(rows: readonly T[], from: number, to: number): T[] {
  const out = rows.slice();
  out.splice(to, 0, ...out.splice(from, 1));
  return out;
}

/**
 * Where the button "Play next" / "Move to top" of Up Next puts the row at `index`: second, under
 * the item of the queue that is in the player (`currentAt`, playing or paused) and goes on top
 * with it, or at the top when the player has none of them (-1). Null when there is nothing to do:
 * the row is that item, or both are in their place.
 */
export function queueNextPlace(index: number, currentAt: number): number | null {
  if (index < 0 || index === currentAt) return null;
  const to = currentAt < 0 ? 0 : 1;
  return to === index && currentAt <= 0 ? null : to;
}

/**
 * The same walk, over a list whose rows are not episodes themselves.
 *
 * The listen queue holds `{episode, podcast}` pairs, and it has the same two
 * callers for the same reason — `stepTo` decides where playback goes and
 * `<TransportControls>` decides whether the buttons are enabled. Giving the
 * queue its own copy of the loop is how those two come to disagree, which is
 * the dead-control bug the comment above is about. One walk, four callers.
 *
 * `passOver` names more rows to walk past — the files a press of ⏮/⏭ must not
 * land on (`listenerPassesOver` in lib/store.ts). It is a second argument, not
 * a stricter `isPlayableRow`, because the steps a list takes ON ITS OWN do not
 * pass: they land on a dead file so `<Player>` can log it, drain it, or say why
 * the list stopped. Omitted, the walk is exactly the one above.
 */
export function nextPlayableIndexBy<T>(
  queue: readonly T[],
  from: number,
  step: 1 | -1,
  row: (item: T) => Pick<Episode, 'enclosureUrl' | 'unresolved'>,
  passOver?: (item: T) => boolean,
): number {
  if (from < 0) return -1;
  for (let i = from + step; i >= 0 && i < queue.length; i += step) {
    if (isPlayableRow(row(queue[i])) && !passOver?.(queue[i])) return i;
  }
  return -1;
}

/**
 * The Podcasting 2.0 `action` word an UNATTENDED streaming payment carries:
 * `'auto'` when the leg pays a song, `'stream'` when it pays the show.
 *
 * Both words mean an unattended payment, and `'boost'` stays reserved for the
 * button either way. What separates them for a receiver is what earned the
 * sats. A music show's ten-minute batch is a period of listening to TRACKS, and
 * `'auto'` is what a Helipad files under an AutoBoost. A talk show's batch is
 * time spent on the SHOW, which is what `'stream'` names, and a host reading
 * their own stats expects to find it there.
 *
 * **The obvious test — "does the feed say it is music?" — finds nothing.**
 * `<podcast:medium>` is a self-declaration and the V4V music shows do not make
 * it. Measured 2026-08-28: Bowl After Bowl carries no `<podcast:medium>` tag at
 * all, so Podcast Index reports the default `podcast`; Homegrown Hits, Red Bar
 * Radio and Behind the Sch3m3s each declare `podcast` outright, and Homegrown
 * Hits is a live music show. Only an album (`music`) or a playlist (`musicL`)
 * ever declares itself, so the medium answers for those two and nothing else.
 *
 * **The second obvious test — "is a `<podcast:valueTimeSplit>` window open?" —
 * is worse, because it looks right.** A window means somebody other than the
 * show is paid; it does not mean a song. Bowl After Bowl's RSS holds 191
 * windows, and 134 carry inline `<podcast:valueRecipient>` entries and no remote
 * item, and `itemValueTimeSplits` (lib/pi.ts) filters on `feedGuid` — so the app
 * never sees the ones that really are songs. Of the 57 it DOES see, two declare
 * `medium="podcast"`: a 7220-second cross-promotion to the Podcasting 2.0 show at
 * 33%. Treating an open window as a song therefore labels a talk-show co-promo as
 * music while the actual music stays invisible, which is exactly backwards.
 *
 * **So the signal for a live show is Split Kit, which stamps every block it
 * pushes.** `'music'` for a song, `'chapter'` for a host segment (a promo, a
 * photo, a phone number), `'podcast'` for the show's default block. "Split Kit
 * is running" is not enough on its own: on one 71-minute Homegrown Hits
 * broadcast, 10 of 17 block changes were `chapter`, so the show's own promos
 * would all be filed as music. The block KIND is the answer, not its presence.
 *
 * Absence never implies music. A leg with nothing to go on is the show's, which
 * is why the default is `'stream'` and every `'auto'` needs a positive reason.
 *
 * This LABELS a payment and never decides one. `LiveTarget.blockType` stays
 * diagnostics-only for gating: every kind of block still earns, because the
 * listener chose an amount for the show and a promo is the show.
 */
export function streamAction(
  podcast: Pick<Podcast, 'medium'>,
  leg: {
    /** Split Kit's block kind for this leg's target, when it came off a
     *  liveValue socket. Absent for every other signal. */
    blockType?: string;
    /** `<podcast:remoteItem medium="…">` on the window this leg pays, when the
     *  host bothered to declare one. */
    remoteItemMedium?: string;
  } = {},
): 'stream' | 'auto' {
  // The feed declares itself an album or a playlist: every leg of it is music.
  if (playsAsTracks(podcast)) return 'auto';
  // A live song. Case-insensitive: the stamp is a third party's free string.
  if (leg.blockType?.toLowerCase() === 'music') return 'auto';
  // The window names its own medium. Rare, but free and correct when present.
  if (playsAsTracks({ medium: leg.remoteItemMedium })) return 'auto';
  return 'stream';
}

/**
 * Can the code PROVE that a song plays now? A proven song earns the amount per track however short
 * it is; all else needs its 30 seconds (`endSong`, stream-ledger.ts). **It never picks who is paid.**
 *
 * `leg` is the redirect that is open now, absent when the show's own block is paid. In order:
 *
 * 1. Split Kit names each block, so its word is the answer both ways: `'music'` is a song, and
 *    a promo, a photo or the show's default block is not, on any feed.
 * 2. The item of an album or a playlist is a song. Not a live show on such a feed: it is
 *    hours long, and only its blocks are songs.
 * 3. A window is one when the feed it points at says that it is music (`feedMedium`), or when
 *    the host wrote it on the window. **`feedMedium` belongs to `remoteItem.feedGuid` only**,
 *    as in `trackFavoriteMedium`.
 *
 * Not `streamAction`: that one LABELS a payment and must not change what goes out for a show
 * that streamed before. It cannot see the songs of a recorded show either, because hosts write
 * no medium on their windows.
 */
export function isProvenSong(
  podcast: Pick<Podcast, 'medium'>,
  live: boolean,
  leg?: { blockType?: string; split: Pick<ValueTimeSplit, 'remoteItem' | 'feedMedium' | 'parentFeedGuid'> } | null,
): boolean {
  if (leg?.blockType) return leg.blockType.toLowerCase() === 'music';
  if (!live && playsAsTracks(podcast)) return true;
  if (!leg) return false;
  const { remoteItem, feedMedium, parentFeedGuid } = leg.split;
  const ownFeed = parentFeedGuid === undefined || parentFeedGuid === remoteItem?.feedGuid;
  return playsAsTracks({ medium: remoteItem?.medium }) || (ownFeed && playsAsTracks({ medium: feedMedium }));
}

/**
 * Does the item play MUSIC? The amount per track is only for what does (Chad, 2026-12-30: "This per
 * track setting should only apply to Podcast that play music. And then anything that doesn't... play
 * music should just be a per minute if the user wants"). `legs` = its song windows, or on a live show
 * the blocks that have played.
 *
 * An album, a playlist, or one leg that is a song. **A leg that names a track and no medium counts as
 * one here**, and not in `isProvenSong`: hosts write none on their windows, and a lookup can fail
 * (`mayBeMusic`). A leg that a feed or Split Kit calls something else is none, and neither is one that
 * names no track: a share for another podcast, or for a guest, makes no music show.
 */
export function playsMusic(
  podcast: Pick<Podcast, 'medium'>,
  live: boolean,
  legs: ReadonlyArray<{ blockType?: string; split: Pick<ValueTimeSplit, 'remoteItem' | 'feedMedium' | 'parentFeedGuid'> }>,
): boolean {
  return playsAsTracks(podcast) || legs.some((leg) => (
    isProvenSong(podcast, live, leg) || (!leg.blockType && !!leg.split.remoteItem?.feedGuid && mayBeMusic(leg.split))));
}

/**
 * For the window of one show, before anything of it plays: is there no music in any of these items?
 * False while nobody can say it: a live show tells it with its first song, and a feed that was not
 * read has no windows yet.
 *
 * `answered` = the answer of `/api/value-splits` about the ONE item that the surface shows, null
 * without it. The feed's own list names no medium, so without the answer a share for another
 * podcast may be a song. The engine reads the same answer (`playsMusicNow`), so the window and the
 * player say one thing. The page of a show asks nothing for its hundred episodes.
 */
export function noMusicIn(
  podcast: Pick<Podcast, 'medium'> | null | undefined,
  episodes: ReadonlyArray<Pick<Episode, 'valueTimeSplits' | 'liveStatus' | 'value' | 'guid' | 'unresolved'>>,
  answered: readonly ValueTimeSplit[] | null = null,
): boolean {
  return !!podcast && episodes.length > 0 && episodes.every((e) => (
    !e.liveStatus && !valueNotRead(e) && !playsMusic(podcast, false, (answered ?? e.valueTimeSplits ?? []).map((split) => ({ split })))));
}

/**
 * The key a PER-SHOW device setting is stored under.
 *
 * Guid first, PI feed id as the fallback: the guid is what every other client
 * agrees on and survives a feed being re-registered, while the numeric id is all
 * a feed Podcast Index has not given a guid has.
 *
 * It lives here rather than in `lib/v4v/streaming.ts`, where it started as
 * `streamShowKey`, because it is not a payment concept — the episode-order
 * toggle needs the same key, and a display preference reaching into the payment
 * engine to get it would point the swap-out boundary the wrong way. That is the
 * mistake `DEFAULT_SENDER_NAME` made in the other direction, and the fix is the
 * same: put the shared value in `lib/util.ts` and re-export it from where it
 * used to live, so no call site moves.
 */
export function showStorageKey(podcast: Pick<Podcast, 'podcastGuid' | 'id'>): string {
  return podcast.podcastGuid || String(podcast.id);
}

/** Every list medium, for a caller that has to enumerate them (see `getFeedsByMedium`). */
export const PLAYLIST_MEDIUMS: readonly string[] = [...LIST_MEDIUMS];

/**
 * True when Podcast Index's record for a feed is not usable on its own.
 *
 * PI can hold a feed it registered but never successfully parsed. ChadF's
 * Greatest Hits playlist is the measured case — **PI feed 7683902**, `title: ""`
 * and `medium: "podcast"` over a feed that declares a title and `musicL`,
 * because the file carries a duplicate `xmlns:podcast` and no XML parser can
 * read it. Rendered as-is that is an EMPTY ROW, which is indistinguishable from
 * the feed not being there at all.
 *
 * The title is the whole test. A feed with no title cannot be seen, chosen or
 * searched for, whatever else the record carries — and every other field PI got
 * wrong is only reachable once somebody can see the row.
 */
export function piRecordIsBlank(p: Pick<Podcast, 'title'> | null | undefined): boolean {
  return !p?.title?.trim();
}

/**
 * Podcast Index's record for a feed, repaired from the feed's own RSS.
 *
 * PI keeps what only it can supply and what the rest of the app resolves by —
 * the numeric feed id, and the guid other clients agree on. Everything the
 * publisher declares comes from the feed, which was read moments ago and cannot
 * be stale. This is the same precedence `/api/feed` applies to `medium` and
 * `title`, in the one shape both `/api/search` and `/api/publisher` need.
 *
 * **`isPreview` is cleared.** PI really does hold this feed, so claiming
 * otherwise would suppress the share link, the favorite heart and URL mirroring
 * for a feed that resolves by guid on any device.
 *
 * Shared rather than inlined at each call site: this started in `/api/search`
 * alone, and `/api/publisher` resolves its children through the very same PI
 * call — so a blank record renders a blank CARD there, on exactly the feeds a
 * collection is most likely to contain.
 */
export function mergeRssOverPi(pi: Podcast, rss: Podcast): Podcast {
  return {
    ...rss,
    id: pi.id,
    podcastGuid: pi.podcastGuid ?? rss.podcastGuid,
    itunesId: pi.itunesId ?? rss.itunesId,
    isPreview: undefined,
  };
}

/**
 * The record to SHOW for one feed URL, or null when no source can name it.
 *
 * `pi` is Podcast Index's record for the URL, `rss` the feed's own document, and
 * `held` PI's record for the same feed under another URL
 * (`getPodcastByDeclaredGuid`), asked only when `pi` is null.
 *
 * **A blank PI record whose feed cannot be read is null, never the blank record.**
 * PI keeps a record for a feed its owner deleted. Measured 2026-12-27: "Silvie's
 * Playlist", PI feed 8138322, `title: ""`, its URL a 404. `/playlists` showed it as
 * a row with no name, and did not count it in "couldn't be loaded".
 */
export function recordToShow(pi: Podcast | null, rss: Podcast | null, held: Podcast | null = null): Podcast | null {
  if (pi && !piRecordIsBlank(pi)) return pi;
  const known = pi ?? held;
  if (!rss) return null;
  return known ? mergeRssOverPi(known, rss) : rss;
}

/**
 * One feed's live items, with the publisher's own RSS deciding what is true.
 *
 * This is {@link mergeRssOverPi}'s rule pointed at live items instead of feed
 * metadata — PI keeps only what solely it can supply, and everything the
 * publisher declares comes from the feed, which was read moments ago. Live
 * items need one clause more than that, and it is the whole reason this is a
 * named function rather than a spread at the call site:
 *
 * **An `ok: true` RSS read is authoritative about which items EXIST, including
 * the ones it does not list. An `ok: false` read is authoritative about
 * nothing.**
 *
 * Both halves have already cost this repo something in the per-feed path.
 * Podcast Index lags the live transition in BOTH directions — measured
 * 2026-08-07 returning zero live items for a feed actively publishing
 * `status="live"`, and it equally holds rows for broadcasts that have finished.
 * So a merge that unions the two sources (which is what the obvious
 * implementation does, and what `naive()` does in `check:livemerge`) leaves
 * ended shows on a "what is on air" page indefinitely, with no signal that
 * would ever remove them.
 *
 * The other direction is the more expensive mistake. `getLiveItemsFromRss-
 * Detailed` returns `ok` precisely because `[]` means both "this feed has no
 * live items" and "we could not read this feed", and treating the second as the
 * first ends a broadcast that is still running. So on `ok: false` PI's rows
 * survive untouched and the feed is reported `verified: false` — the caller
 * renders them and says the list may be short, rather than silently taking a
 * live show off the air because one publisher's server was slow.
 *
 * Matching is by guid. An RSS item with no guid cannot be paired with a PI row,
 * so it is kept as the publisher wrote it rather than dropped — unmatchable is
 * not absent, the same rule `applyLiveStatuses` follows for the same reason.
 * Where a pair does match, PI contributes only its numeric episode `id` (the
 * RSS parser has to synthesize a negative one) and the identifiers RSS may not
 * carry; every field describing the BROADCAST comes from the feed.
 */
export function mergeLiveOverPi(
  piRows: Episode[],
  rssRead: { ok: boolean; items: Episode[] },
): { items: Episode[]; verified: boolean } {
  if (!rssRead.ok) return { items: piRows, verified: false };

  const byGuid = new Map<string, Episode>();
  for (const e of piRows) if (e.guid) byGuid.set(e.guid, e);

  const items = rssRead.items.map((rss) => {
    const pi = rss.guid ? byGuid.get(rss.guid) : undefined;
    if (!pi) return rss;
    return {
      ...rss,
      // PI's real episode id beats the parser's synthetic `-fnvHash(...)`.
      id: pi.id,
      podcastGuid: rss.podcastGuid ?? pi.podcastGuid,
      feedTitle: rss.feedTitle ?? pi.feedTitle,
      feedImage: rss.feedImage ?? pi.feedImage,
      image: rss.image ?? pi.image,
    };
  });

  return { items, verified: true };
}

/**
 * The live items one show page lists (`/api/feed`): the publisher's RSS when it
 * was read, Podcast Index's rows only when it was not.
 *
 * **Never a union in which PI wins a guid.** That is what `/api/feed` did, and
 * it was harmless only because the roster was always empty (`piLiveStatus`).
 * A PI row is the plain episode shape: no `liveValue`, no `value`, no
 * `liveEndTime`. Winning the guid would have stripped the Split Kit socket and
 * the payee off a show page that connects today, and a PI row the RSS no
 * longer lists is a broadcast that ended — PI lags in both directions.
 *
 * The same asymmetry as {@link mergeLiveOverPi}, without its id swap: a live
 * item's id stays the RSS parser's `-fnvHash(guid)`, the same id
 * `liveShowToEpisode` gives it, so the show page and `/live` hand the player
 * one episode, not two.
 */
export function feedLiveItems(
  piRows: Episode[],
  rssRead: { ok: boolean; items: Episode[] },
): Episode[] {
  return rssRead.ok ? rssRead.items : piRows;
}

/**
 * A {@link LiveShow} as the `Episode` the player stores.
 *
 * The same bridge `streamToEpisode` builds for a Nostr broadcast, and for the
 * same reason: `<Player>`, `<LiveBadge>`, the seek-bar suppression and the
 * boost modal all key off `Episode.liveStatus`, so a live item that arrives
 * through a new door still has to arrive as an `Episode`.
 *
 * `feedId` is carried through REAL, unlike the Nostr bridge's `0` — these rows
 * do belong to a Podcast Index feed, and the live-value poller
 * (`/api/live-value?feedId=&guid=`) needs it to follow the artist on stage.
 */
export function liveShowToEpisode(s: LiveShow): Episode {
  return {
    id: s.guid ? -fnvHash(s.guid) : -fnvHash(`${s.feedId}#${s.title}`),
    guid: s.guid,
    title: s.title,
    description: s.description,
    enclosureUrl: s.enclosureUrl,
    enclosureType: s.enclosureType,
    image: s.image ?? s.feedImage,
    feedId: s.feedId,
    feedTitle: s.feedTitle,
    feedImage: s.feedImage,
    podcastGuid: s.podcastGuid,
    liveStatus: s.liveStatus,
    liveStartTime: s.liveStartTime,
    datePublished: s.liveStartTime,
    value: s.value ?? null,
    liveValueState: s.valueUnread ? 'unread' : undefined,
    // The watcher opens the Split Kit socket from this field alone.
    liveValue: s.liveValue,
    // <VideoToggle> offers 📺 Video from this field alone.
    alternateEnclosures: s.alternateEnclosures,
  };
}

/** The `Podcast` context that goes beside {@link liveShowToEpisode}. */
export function liveShowToPodcast(s: LiveShow): Podcast {
  return {
    id: s.feedId,
    title: s.feedTitle ?? s.title,
    image: s.feedImage,
    artwork: s.feedImage,
    url: s.feedUrl,
    podcastGuid: s.podcastGuid,
    value: s.value ?? null,
  };
}

/**
 * Live first, then upcoming by soonest start.
 *
 * The same precedence `/api/feed` applies with its `LIVE_RANK` table, restated
 * here because this list spans feeds rather than sitting inside one. A show
 * that is on air right now is the only actionable row on the page — a `pending`
 * one cannot even be played — so sorting them together by start time would bury
 * the thing the visitor came for under a week of schedule.
 */
/**
 * A live broadcast that is over, whatever its `status` attribute still says.
 *
 * THE FIRST FAILURE. `<podcast:liveItem status="live">` is a flag a human
 * flips, and humans forget. Measured 2026-09-06: Behind the Sch3m3s was
 * publishing `status="live"` for `S02E49: It's Alive!!` with
 * `end="2026-09-01T05:30:00Z"` — the show declared its own finish FIVE DAYS
 * earlier and the status never moved. Rendered faithfully, that puts a pulsing
 * `● LIVE` badge and a working PLAY button on a broadcast nobody is running,
 * on `/live` and on the show page both.
 *
 * This repo already solved the same problem once, on the other protocol.
 * `LIVE_FRESH_SECS` in `lib/nostr/live-streams.ts` drops a kind:30311 event not
 * updated within 2 h because "most clients never publish the `ended` status —
 * they just stop updating". RSS had no equivalent.
 *
 * THE SECOND FAILURE IS THE OPPOSITE ONE, AND IT IS WHY `end` NO LONGER ENDS A
 * BROADCAST BY ITSELF. This first shipped as "`end` in the past is
 * authoritative", on the reasoning that the feed is contradicting itself and
 * the specific field beats the stale flag. That reads a SCHEDULE as a RECORD.
 * Reported 2026-09-10 on Chad and Reed's Podcast: the liveItem declared
 * `end` at 10:00 pm, the show was still on air at 10:39 pm, and a listener who
 * tuned in then found no live row anywhere in the app. Nothing was stale — the
 * hosts simply ran long, which is the ordinary case for a live show.
 *
 * **A live show ends when it is ANNOUNCED, not when it is timetabled.** The
 * announcement is the publisher flipping `status`, which podping carries to
 * Podcast Index within seconds and `/api/live-status` re-reads off the feed
 * every 45 s. So a `status="live"` item outlives its own `end`, and the two
 * ordinary paths off the page are both the publisher's own signal:
 * `getGlobalLiveItems` drops a PI row once PI stops calling it live, and
 * `applyLiveStatuses` ends an item that leaves the RSS.
 *
 * `LIVE_OVERRUN_GRACE_SECS` is the backstop for the flag nobody flips, and 6 h
 * is chosen against both failures at once: longer than any real overrun (the
 * longest broadcasts measured here are Satellite Skirmish's 3.5 h items, so an
 * overrun of six hours is a show that ran nearly three times its length), and
 * short enough that the Sch3m3s item is gone the same night rather than five
 * days later. It is measured from `end`, never from `start`, so the length of
 * the broadcast does not spend the grace.
 *
 * The ceiling is the fallback for feeds that publish no `end` at all, and it IS
 * a guess, which is why it is deliberately generous. A podcast broadcast runs
 * for hours where a Nostr stream runs for minutes, so 2 h would be far too
 * tight here. `MAX_UNBOUNDED_LIVE_SECS` is a day: long enough that no real
 * broadcast is cut off, short enough that a forgotten flag does not sit on the
 * page for a week. A continuously-live item with no declared end is the one
 * shape this gets wrong, and it is rare enough to be worth the trade.
 *
 * **THE GRACE IS FOR `live` ONLY, AND THAT ASYMMETRY IS MEASURED TOO.** A
 * `pending` item is a schedule and nothing more, so its `end` stays
 * authoritative the moment it passes: Before The Sch3m3s was serving
 * `status="pending" end="2025-03-10T04:30:00.000Z"` on 2026-09-06 — a broadcast
 * scheduled EIGHTEEN MONTHS earlier that never aired and was never cleared, and
 * it sat at the top of Upcoming under a start date in the past. Nothing about a
 * `pending` item claims anybody is on air, so there is no overrun to protect. A
 * host running late still shows, because lateness is measured against `end`,
 * and a host who actually starts is `live` by then.
 */
export const MAX_UNBOUNDED_LIVE_SECS = 24 * 60 * 60;

/** How long a `status="live"` broadcast stays on air past its declared `end`.
 *  See `liveBroadcastIsOver` — an overrun is ordinary, a forgotten flag is not,
 *  and this is the line between them. */
export const LIVE_OVERRUN_GRACE_SECS = 6 * 60 * 60;

/**
 * The status of one Podcast Index `/episodes/live` row, or `null` to drop it.
 *
 * **AN ABSENT STATUS IS `'live'`, because the row is on that endpoint.** Measured
 * 2026-11-13: PI sent 40 rows and NOT ONE carried `status`, `startTime` or
 * `endTime` — the payload is the ordinary episode shape (`id`, `title`, `guid`,
 * `datePublished`, `enclosureUrl`, `feedId`, …) and nothing else. The filter
 * this replaced kept a row only when `status` was `'live'` or `'pending'`, so it
 * dropped all 40 (`rosterRows: 40, rosterStatus: 0`), the roster named no feed,
 * and `/live` listed only the visitor's own favorites and podping's few — while
 * Homegrown Hits, Bowl After Bowl and thirty-odd others were on air.
 *
 * Reading absent as live is safe for the reason the roster is only a roster:
 * every feed it names is re-read, and `mergeLiveOverPi` lets the publisher's
 * own RSS decide what is on air whenever that read succeeds.
 *
 * A status PI DOES send is still obeyed, so an `'ended'` row stays off the page
 * if the field ever comes back. Case is folded; whitespace is not a status.
 */
export function piLiveStatus(raw: unknown): 'live' | 'pending' | null {
  if (typeof raw !== 'string' || !raw.trim()) return 'live';
  const s = raw.trim().toLowerCase();
  return s === 'live' || s === 'pending' ? s : null;
}

/**
 * A `<podcast:liveItem>` timestamp in unix seconds, or `undefined` when the
 * source did not supply one.
 *
 * **NON-POSITIVE IS ABSENT, and that is a Podcast Index fact rather than
 * defensive taste.** PI omits no field. It answers an absent string with `""`
 * — which is why `buildEpisode` reads `image` with `||` — and an absent number
 * with `0`, which is why `season` is already read as
 * `typeof … === 'number' && > 0`. `startTime` and `endTime` had no such guard,
 * so a live row for a broadcast that declares no `end` arrived as
 * `endTime: 0`: a finite number, and by the clock a broadcast that finished in
 * 1970. `liveBroadcastIsOver` then dropped it as a forgotten flag, and it
 * dropped EVERY such row in the same pass — so `getGlobalLiveItemsDetailed`
 * returned nothing, the global roster named no feed, and `/live` said nothing
 * was broadcasting over shows that were on air. That is the `rosterRows > 0`
 * with `rosterKept === 0` case the three counters were added to separate, and
 * it is this.
 *
 * The same answer serves the RSS parser, where `end="1970-01-01T00:00:00Z"`
 * parses to the identical 0: no real broadcast carries a stamp at or before the
 * epoch, so reading one as a time is never right in either source.
 */
export function liveStampSecs(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined;
}

export function liveBroadcastIsOver(
  item: { status?: string; startTime?: number; endTime?: number },
  nowSec: number,
): boolean {
  // Coerced here as well as at both parse boundaries, deliberately. This is the
  // function that turns a stamp into "off the page", so it must not depend on
  // every present and future caller having cleaned Podcast Index's zeros first.
  const startTime = liveStampSecs(item.startTime);
  const endTime = liveStampSecs(item.endTime);
  const onAir = item.status?.toLowerCase() === 'live';

  if (endTime !== undefined) {
    // A broadcast that says it is ON AIR outlives its own timetable: hosts run
    // long, and the end of a live show is announced rather than scheduled. Only
    // the grace bounds it, so a flag nobody flips still leaves the same night.
    // A `pending` item claims nobody is on air, so its `end` is final.
    return onAir ? nowSec - endTime > LIVE_OVERRUN_GRACE_SECS : endTime < nowSec;
  }
  // No declared end: fall back to a generous ceiling on how long a broadcast
  // nobody has ended — or a schedule nobody has updated — stays believable.
  if (startTime !== undefined) {
    return nowSec - startTime > MAX_UNBOUNDED_LIVE_SECS;
  }
  // No end and no start is not evidence of anything.
  return false;
}

/**
 * Which feeds, and in what order, `/api/live-shows` spends its verification
 * budget on — Podcast Index's global roster reduced to an ordered feed list.
 *
 * WHY THIS IS NOT `[...byFeed.keys()]`. The route can only read so many feeds
 * from RSS inside one function's time budget (`MAX_LIVE_FEEDS`, sized against
 * `PI_TIMEOUT_MS`), and everything past that slice is dropped with PI's own row
 * included — so a feed trimmed here is invisible on `/live` even when PI
 * correctly says it is broadcasting. Which feeds get trimmed was therefore
 * decided by `Map` insertion order, i.e. by whatever order Podcast Index
 * happened to return `/episodes/live` in, which is not an order at all: the
 * endpoint is documented as "all episodes that have been found in the
 * podcast:liveitem" and `getGlobalLiveItems` keeps `pending` rows beside `live`
 * ones, so a roster of scheduled broadcasts can spend the whole budget while a
 * show that is on air right now sits at index 30 and never gets read. That is
 * the shape of "X is live via RSS but is not in the live tab", and nothing on
 * screen distinguishes it from PI never having heard of the show.
 *
 * `<LivePage>` also already tells the reader, when `truncated` is set, that
 * "the newest are shown". Nothing made that true. This does.
 *
 * **LIVE BEFORE PENDING, and that is the half that matters.** A `live` row is a
 * claim about right now and the page's primary list; a `pending` row is a
 * schedule, it lands in a tab behind a press, and it is ACCUMULATED across
 * polls client-side — so a pending feed missed by one request is picked up by
 * the next, while a live feed missed by every request is simply absent for the
 * length of the broadcast. The two are not equally worth a read.
 *
 * Within each band the order is {@link compareLiveShows}': live newest-start
 * first (a broadcast that just started is the one a reader has not seen),
 * pending soonest-start first (a show starting in ten minutes is worth reading;
 * one in three days is not). A row with no start time sorts last in its band
 * rather than first — absent is not "starting at the epoch", and reading
 * `?? 0` as a time is how an unstamped row would win every live tie.
 *
 * **Undated rows are ordered by `datePublished`, newest first — and in practice
 * that is EVERY row.** Measured 2026-11-13: Podcast Index sends no `startTime`
 * on `/episodes/live` (see `piLiveStatus`), so the whole roster is undated and
 * the start-time ordering above never runs. The tie-break then ranked 39 feeds
 * by `feedId`, and the 15 NEWEST feed ids went unread — whatever they were
 * broadcasting — while broadcasts PI last touched days earlier, and which the
 * publisher's RSS said were only `pending`, spent the budget. `datePublished`
 * is the newest time PI recorded for the live item — on that roster every
 * stale schedule sat at the bottom and the shows on air at the top. It is a
 * RANK only, never a start: it does not lift an undated row above a dated one,
 * it is never written to `liveStartTime`, and the card's "started" line does
 * not read it. A non-positive stamp is absent (PI's `0`).
 *
 * Ties break on `feedId` so the slice is DETERMINISTIC. Two requests a second
 * apart must not verify different halves of the same roster: `Array.prototype
 * .sort` is stable, but the input order it would be stable about is PI's, which
 * is the thing this function exists not to trust.
 *
 * `feedId` is coerced with `Number` because PI does not reliably send it as one
 * and `buildEpisode` copies it through unconverted — the same coercion
 * `getLiveItemsForFeed` needs for the same reason. Non-positive and
 * non-integral ids are dropped here rather than at the call site, so one place
 * decides what a feed id is.
 */
export function liveRosterFeedOrder(
  roster: readonly { feedId?: unknown; liveStatus?: string; liveStartTime?: number; datePublished?: number }[],
): number[] {
  /** Per feed: 0 if any row is live, the best start time in that band, and the
   *  newest `datePublished` among that band's rows (the undated rank). */
  const best = new Map<number, { band: number; start: number | undefined; seen: number | undefined }>();
  for (const e of roster) {
    const id = Number(e.feedId);
    if (!Number.isInteger(id) || id <= 0) continue;
    const band = e.liveStatus === 'live' ? 0 : 1;
    const start =
      typeof e.liveStartTime === 'number' && Number.isFinite(e.liveStartTime)
        ? e.liveStartTime
        : undefined;
    const seen = liveStampSecs(e.datePublished);
    const held = best.get(id);
    if (!held || band < held.band) {
      best.set(id, { band, start, seen });
      continue;
    }
    if (band > held.band) continue;
    // Same band. The newest record time stands for the feed, as the newest
    // start does, so a feed is not ranked by an older row PI also still holds.
    if (seen !== undefined && (held.seen === undefined || seen > held.seen)) held.seen = seen;
    if (start === undefined) continue;
    // Keep the row this band sorts FIRST by, so a feed carrying both a
    // just-started broadcast and an older one is ranked by the newer.
    if (held.start === undefined) held.start = start;
    else held.start = band === 0 ? Math.max(held.start, start) : Math.min(held.start, start);
  }

  return [...best.entries()]
    .sort(([aId, a], [bId, b]) => {
      if (a.band !== b.band) return a.band - b.band;
      // Undated sorts last within its band, both bands.
      if (a.start === undefined || b.start === undefined) {
        if (a.start !== b.start) return a.start === undefined ? 1 : -1;
        // Both undated — on Podcast Index's roster, every row. The record PI
        // touched most recently first; a row with no record time after one
        // that has it, for the same reason an undated row follows a dated one.
        if (a.seen !== b.seen) {
          if (a.seen === undefined) return 1;
          if (b.seen === undefined) return -1;
          return b.seen - a.seen;
        }
        return aId - bId;
      }
      if (a.start !== b.start) return a.band === 0 ? b.start - a.start : a.start - b.start;
      return aId - bId;
    })
    .map(([id]) => id);
}

/** A live item that declares a span this long or longer is a station. */
export const ALWAYS_ON_SPAN_SECS = 24 * 60 * 60;

/**
 * Whether a `<podcast:liveItem>` is a 24/7 STATION rather than a broadcast —
 * the RSS half of `/live`'s 📻 24/7 tab.
 *
 * **WHY THIS EXISTS.** Measured 2026-11-14: Podcast Index listed 40 feeds as
 * live and 20 of them were stations — Stupid Potato's old-time-radio channels,
 * whose live item runs midnight to midnight and is republished every day, and
 * Godcaster radio stations, whose live item is declared for a year. No real
 * show was on air, and the page said nineteen were.
 *
 * **THE DECLARED SPAN, NOT THE TITLE.** The Nostr strip splits stations by a
 * title convention (`is247`, "24/7 Chiptune") because NIP-53 has no field for
 * it. None of the measured RSS stations says 24/7 in its title ("Dry Gulch:
 * live now", "88.9 Crossway Radio - LIVE"), and a broadcast ABOUT the 24/7 news
 * cycle would match one. The span is the publisher's own statement of how long
 * the item is on air, so a day or more is a station.
 *
 * Only `live` items: a pending station is still Upcoming. Both stamps go
 * through `liveStampSecs`, so Podcast Index's `0` for an absent end is absent
 * here too, and an item with no end is a SHOW — absent is not forever.
 */
export function liveItemIsAlwaysOn(
  e: { liveStatus?: string; liveStartTime?: number; liveEndTime?: number },
): boolean {
  if (e.liveStatus !== 'live') return false;
  const start = liveStampSecs(e.liveStartTime);
  const end = liveStampSecs(e.liveEndTime);
  return start !== undefined && end !== undefined && end - start >= ALWAYS_ON_SPAN_SECS;
}

/**
 * Which feeds `/api/live-shows` reads, once it knows which ones are stations.
 *
 * `rosterIds` is Podcast Index's roster in `liveRosterFeedOrder` order, and the
 * route can read only `maxRoster` of them. Stations republish their live item
 * all day, so PI's record time ranks them FIRST — on 2026-11-14 eighteen of
 * them took the slots, and eight shows with a scheduled broadcast went unread.
 *
 * So a station this server has already read (`alwaysOn`, from its memory, URL
 * in hand) gets its OWN allowance of `maxAlwaysOn` reads and leaves the roster
 * slots to everything else. It is still read, so the 24/7 tab keeps it. Three
 * rules keep this from changing anything else:
 *
 *  - Only a station Podcast Index LISTS today is read. Memory alone never adds
 *    a row; it only moves one.
 *  - A station past its allowance stays in the roster and competes for a slot
 *    as it does today — the plan never drops a feed.
 *  - `truncated` counts the roster feeds the cap cut, which is what the page's
 *    "more shows than this page checks" line is about.
 *
 * **The allowance a plan does not spend on known stations goes to the roster.**
 * The memory is per server instance, and Vercel runs several, so which instance
 * answered used to decide what a visitor saw. Measured on production 2026-11-25:
 * Podcast Index listed 37 feeds, 22 of them stations ranked first; an instance
 * with no memory read the first 24 — 22 stations and two shows — and answered
 * two Upcoming rows, while a warm instance read all 37 and answered nine (Chad
 * and Reeds, index 32, among them). Both read at most `maxRoster + maxAlwaysOn`
 * feeds, so a cold plan now reads as many as a warm one: the same feeds whenever
 * the roster fits, and never more than the two allowances together. A warm
 * instance still reads its stations through their remembered URLs, which skips
 * the Podcast Index stage — that, not the count, is what the memory saves.
 */
export function planLiveRosterReads<T extends { id: number }>(
  rosterIds: readonly number[],
  alwaysOn: readonly T[],
  maxRoster: number,
  maxAlwaysOn: number,
): { fromRoster: number[]; fromAlwaysOn: T[]; truncated: boolean } {
  const listed = new Set(rosterIds);
  const fromAlwaysOn = alwaysOn.filter((f) => listed.has(f.id)).slice(0, maxAlwaysOn);
  const moved = new Set(fromAlwaysOn.map((f) => f.id));
  const regular = rosterIds.filter((id) => !moved.has(id));
  const fromRoster = regular.slice(0, maxRoster + (maxAlwaysOn - fromAlwaysOn.length));
  return { fromRoster, fromAlwaysOn, truncated: regular.length > fromRoster.length };
}

/**
 * How long a feed stays on the known-live list (`live_feeds`, lib/live-feeds.ts)
 * after the last read that found any `<podcast:liveItem>` in it. A weekly show
 * that skips a month keeps its place; a feed that dropped live items leaves.
 */
export const LIVE_FEED_EXPIRY_MS = 60 * 24 * 60 * 60 * 1000;

/**
 * What one read of a feed says about its live items — the three flags the
 * known-live list keeps per feed.
 *
 * `items` are `parseRssLiveItems`' answer, so an item that is over
 * (`liveBroadcastIsOver`) is already gone and `ended` was never there. A feed
 * whose live item spans a day or more is a station (`liveItemIsAlwaysOn`), the
 * same test `/api/live-shows` files rows under 📻 24/7 with.
 */
export function liveFeedVerdict(
  items: readonly { status: 'pending' | 'live'; startTime?: number; endTime?: number }[],
): { hasLive: boolean; hasPending: boolean; alwaysOn: boolean } {
  return {
    hasLive: items.some((i) => i.status === 'live'),
    hasPending: items.some((i) => i.status === 'pending'),
    alwaysOn: items.some((i) =>
      liveItemIsAlwaysOn({ liveStatus: i.status, liveStartTime: i.startTime, liveEndTime: i.endTime })),
  };
}

/**
 * Whether a feed leaves the known-live list: no read has found a
 * `<podcast:liveItem>` of any status in it for `LIVE_FEED_EXPIRY_MS`.
 *
 * Measured from the last read that FOUND one, never from the last read: a feed
 * that could not be read is not a feed without live items, so a dead host
 * cannot expire a show early. A feed on the hand list never expires, and a row
 * no read has confirmed yet counts from when it was added.
 */
export function liveFeedExpired(
  row: { hand: boolean; lastItemAt: number | null; firstSeen: number },
  nowMs: number,
): boolean {
  if (row.hand) return false;
  return nowMs - (row.lastItemAt ?? row.firstSeen) > LIVE_FEED_EXPIRY_MS;
}

/**
 * Which known-live feeds `/api/live-shows` reads on top of its other sources.
 *
 * The list is what the 2-hourly check (lib/live-feeds.ts) found carrying a
 * live or pending item. It names feeds, never rows: each one is read from its
 * own RSS like every other source, so a payee and an on-air flag always come
 * from the publisher's feed of this minute, not a stored copy. Stations are not
 * read here — they go to `planLiveRosterReads`' allowance, and only while
 * Podcast Index lists them. A feed another source already reads is skipped.
 * Feeds on air come first, so a cap drops a schedule before a broadcast.
 */
export function planKnownLiveReads<T extends { id: number; alwaysOn: boolean; hasLive: boolean; hasPending: boolean }>(
  known: readonly T[],
  alreadyRead: ReadonlySet<number>,
  max: number,
): T[] {
  return known
    .filter((f) => !f.alwaysOn && (f.hasLive || f.hasPending) && !alreadyRead.has(f.id))
    .sort((a, b) => Number(b.hasLive) - Number(a.hasLive))
    .slice(0, Math.max(0, max));
}

/**
 * `/live`'s Upcoming list after one more poll: the rows it held, with every
 * feed this answer DESCRIBES replaced by what the answer says.
 *
 * Upcoming is accumulated across polls because the visitor's favorites are
 * asked about a slice at a time, and a schedule is stable for days. A feed is
 * described when the poll asked about it (`askedIds`, the `?feeds=` slice) OR
 * when the answer carries any row for it — Podcast Index's roster, podping and
 * the server's memory name feeds no visitor asked about. A described feed gets
 * the answer's pending rows, which may be none; a feed this poll neither asked
 * about nor answered for keeps what it had.
 *
 * **Measured on production 2026-11-14: Upcoming read 3, then 6, then 9.** The
 * merge cleared only `askedIds` and then APPENDED every pending row, so a
 * roster show — in nobody's `?feeds=` — was added again every minute. It also
 * pushed into an array the previous state still held; React may call an
 * updater twice with the same previous state, and that showed as a jump of
 * two in development. Nothing here is changed in place.
 */
export function mergeUpcomingSeen<T extends LiveShow>(
  prev: Readonly<Record<number, readonly T[]>>,
  askedIds: readonly number[],
  items: readonly T[],
): Record<number, T[]> {
  const next: Record<number, T[]> = {};
  for (const [id, list] of Object.entries(prev)) next[Number(id)] = [...list];
  for (const id of askedIds) delete next[id];
  for (const s of items) delete next[s.feedId];
  for (const s of items) {
    if (s.liveStatus !== 'pending') continue;
    (next[s.feedId] ??= []).push(s);
  }
  return next;
}

/**
 * `/live`'s rows with the visitor's own favorites moved to the top — Chad,
 * 2026-11-25: "show all current and upcoming lives if we can and show the users
 * favorites first".
 *
 * **It only REORDERS.** Every visitor gets the same rows from the route; a
 * favorite never hides or adds one. Both halves keep the order they arrived in
 * (`compareLiveShows`, soonest-first for Upcoming), so a favorite starting next
 * week still follows a favorite starting tonight.
 *
 * A row matches by `podcastGuid` — the key `favorites` is stored under, compared
 * without case — or by feed id, for a row whose feed carried no guid. A feed id
 * of 0 is an unresolved favorite, not a feed, so it matches nothing.
 */
export function favoritesFirst<T extends { podcastGuid?: string; feedId?: number }>(
  shows: readonly T[],
  favGuids: ReadonlySet<string>,
  favIds: ReadonlySet<number>,
): T[] {
  const isFav = favoriteShowTest(favGuids, favIds);
  return [...shows.filter(isFav), ...shows.filter((s) => !isFav(s))];
}

/** The match `favoritesFirst` sorts by, for the 24/7 tab, which has an order of its own (`orderStations`). */
export function favoriteShowTest(
  favGuids: ReadonlySet<string>,
  favIds: ReadonlySet<number>,
): (s: { podcastGuid?: string; feedId?: number }) => boolean {
  const guids = new Set([...favGuids].map((g) => g.toLowerCase()));
  return (s) =>
    (!!s.podcastGuid && guids.has(s.podcastGuid.toLowerCase()))
    || (typeof s.feedId === 'number' && s.feedId > 0 && favIds.has(s.feedId));
}

export function compareLiveShows(a: LiveShow, b: LiveShow): number {
  const rank = (s: LiveShow) => (s.liveStatus === 'live' ? 0 : 1);
  if (rank(a) !== rank(b)) return rank(a) - rank(b);
  const at = a.liveStartTime ?? 0;
  const bt = b.liveStartTime ?? 0;
  // Upcoming: soonest first. Live: most recently started first.
  return a.liveStatus === 'live' ? bt - at : at - bt;
}

/**
 * Search results with matching playlists lifted to the top — but never over
 * Podcast Index's own leader.
 *
 * **The problem this solves is RANK, not absence.** Measured against the live
 * index: `mutton` returns the Mutton, Mead & Music Playlist at position EIGHT,
 * under a dog-behaviour show and two mutton-cooking episodes. byterm had it all
 * along, so a lane that only adds what byterm MISSED changed nothing about the
 * search somebody would actually run. Playlists are therefore promoted from
 * wherever they came from, byterm's own results included.
 *
 * **`feeds[0]` keeps its place.** It is nearly always the exact-name match, so
 * displacing it answers a different question than the one asked — `flowgnar`
 * returns the Flowgnar podcast then the Flowgnar playlist, which is already the
 * right order and a blind prepend would invert it. Everything BELOW the leader
 * is where a playlist gets lost, which is exactly where `mutton` buried one. The
 * one exception is a leader that is itself a playlist: it is already promoted,
 * so there is nothing to hold back.
 *
 * `roster` is the second lane (`/podcasts/bymedium`) and contributes only what
 * byterm could not reach; its hits come after byterm's, which are ranked
 * answers rather than substring matches. Order is otherwise preserved
 * throughout — this promotes, it does not re-rank.
 *
 * Only a match on the playlist's own NAME is promoted. One found by its MAKER
 * goes under the shows and music of that name (`rankPlaylistSearch`).
 */
export function rankPlaylistsFirst<T extends Pick<Podcast, 'id' | 'title' | 'author' | 'medium'>>(
  feeds: readonly T[],
  roster: readonly T[],
  q: string,
  limit: number,
): T[] {
  const bytermIds = new Set(feeds.map((f) => f.id));
  const promoted = [
    ...playlistsInTier(feeds, q, 'name', limit),
    ...roster.filter((p) => !bytermIds.has(p.id)),
  ].slice(0, limit);
  const promotedIds = new Set(promoted.map((f) => f.id));

  const top = feeds[0];
  const head = top && !promotedIds.has(top.id) ? [top] : [];
  const headId = head.length ? head[0].id : undefined;
  const rest = feeds.filter((f) => !promotedIds.has(f.id) && f.id !== headId);
  return [...head, ...promoted, ...rest];
}

/**
 * Search results with matching PUBLISHER feeds moved to the very top — above
 * Podcast Index's own leader.
 *
 * A `medium=publisher` feed is one artist's whole catalogue: it lists their
 * album feeds, and it is the one row that answers "this artist" rather than one
 * record of theirs. Podcast Index ranks it UNDER the albums it lists. Measured
 * on production 2026-11-16: `longy` put "Longy - Everything" (PI 7696544) at
 * row 37 of 40, after 31 of Longy's albums and three podcasts by other people;
 * `doerfels` put The Doerfels at 31 of 31; `sir libre` at 9 of 9. Chad: "these
 * should be shown first".
 *
 * **The leader is NOT held, which is the opposite of `rankPlaylistsFirst`.** That
 * rule protects an exact-name show from a playlist named after it. In all three
 * measured searches PI's leader was a podcast by somebody else (an NRL show by
 * "Longy, Biz & Burgz", "Into The Doerfel-Verse", "v4vmusic Show"), and the row
 * the user typed the name of was the publisher. So it goes first, playlists
 * included.
 *
 * Lifted only when every query term is in the TITLE or AUTHOR
 * (`titleOrAuthorMatches`, the playlist test). byterm runs with `fulltext`, so
 * it also returns a feed that names the term only in its description, and a
 * publisher that merely credits a collaborator must not jump the artist that
 * was searched for.
 *
 * The medium test is the literal `=== 'publisher'` on purpose: it is the test
 * `<PodcastRow>` stamps `▸ ALBUMS` by and `<HomePage>` opens the publisher view
 * by, so a lifted row always looks and opens as a publisher. `publisherL` is a
 * LIST of publishers — a playlist — and `rankPlaylistsFirst` owns it.
 *
 * Capped at `limit`; order is kept inside both halves, and nothing is dropped or
 * duplicated. A query that matches no publisher returns the list unchanged.
 */
export function rankPublishersFirst<T extends Pick<Podcast, 'title' | 'author' | 'medium'>>(
  feeds: readonly T[],
  q: string,
  limit: number,
): T[] {
  const lifted: T[] = [];
  for (const f of feeds) {
    if (lifted.length >= limit) break;
    if (f.medium === 'publisher' && titleOrAuthorMatches(f, q)) lifted.push(f);
  }
  if (!lifted.length) return [...feeds];
  return [...lifted, ...feeds.filter((f) => !lifted.includes(f))];
}

/**
 * Whether every term of a typed query is in a feed's title or author.
 *
 * Case-folded substrings, and EVERY whitespace-separated term must appear, so
 * "mutton music" does not match a feed that only says "music". A blank query has
 * no terms and matches nothing — an empty box must not promote anything. The
 * publisher promotion uses it; a playlist has its own test (`playlistMatch`).
 */
function titleOrAuthorMatches(f: Pick<Podcast, 'title' | 'author'>, q: string): boolean {
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return false;
  const hay = `${f.title ?? ''} ${f.author ?? ''}`.toLowerCase();
  return terms.every((t) => hay.includes(t));
}

/** How a playlist answers a query: by its own name, by its maker, or through a typo. */
export type PlaylistMatch = 'name' | 'maker' | 'near';

/**
 * A title, a maker or a query as the playlist test reads it: lower case, no
 * accents, an apostrophe dropped (`Mike's` is `mikes`), `&` read as `and`, and
 * every other mark a space. So a name typed without its marks still matches.
 */
function playlistWords(s: string | undefined): string[] {
  return foldForNearMatch((s ?? '').replace(/['\u2018\u2019\u02bc`\u00b4]/g, '').replace(/&/g, ' and '))
    .split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

const DIGIT_LETTERS: Readonly<Record<string, string>> = { 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't' };

/** `sch3m3s` also reads as `schemes`: a title spelled with digits for letters is typed with the letters. */
function withDigitsAsLetters(words: readonly string[]): string[] {
  const read = words.filter((w) => /\p{L}/u.test(w) && /[013457]/.test(w))
    .map((w) => w.replace(/[013457]/g, (d) => DIGIT_LETTERS[d]));
  return [...words, ...read];
}

/**
 * One term in a row's words: the START of a word, or five letters and more
 * anywhere in one. A short term inside a word is an accident, not a match:
 * measured against 1,083 artist names, `SOD` found every "Episode" and `test`
 * the "Greatest Hits".
 */
function termInWords(term: string, words: readonly string[]): boolean {
  return words.some((w) => w.startsWith(term) || (term.length >= 5 && w.includes(term)));
}

/**
 * The whole query as one run of whole words, spaces ignored: `333` is `3:33`,
 * `Chad F` is `ChadF` and `ChadF's`. It must end where a word ends, or `Theo` is
 * "The O…".
 */
function runOfWords(terms: readonly string[], words: readonly string[]): boolean {
  const want = terms.join('');
  if (want.length < 3) return false;
  return words.some((_, i) => {
    let run = '';
    for (let j = i; j < words.length && run.length < want.length; j++) run += words[j];
    return run === want || run === `${want}s`;
  });
}

/**
 * How one playlist answers a typed query, or null when it does not.
 *
 * **Its own NAME, or the name of the person who MADE it (`author`), and nothing
 * else** — never a song, an artist or a word of its description. Chad,
 * 2026-12-19: "if I go there and I search for, say, Joe Martin, I just want to
 * find his stuff. And not some playlist some dude made." Every term must land:
 * all of them in the title is `'name'`; with the maker's name it is `'maker'`;
 * one of them a typo away is `'near'`.
 *
 * A typo is forgiven from five letters here, one later than `nearTermBudget`:
 * `Bass` is one edit from "Mass" and `Theo` from "The".
 */
export function playlistMatch(f: Pick<Podcast, 'title' | 'author'>, q: string): PlaylistMatch | null {
  const terms = playlistWords(q);
  // One letter is not a search yet, and neither is a row of them.
  if (!terms.some((t) => t.length > 1)) return null;
  const title = withDigitsAsLetters(playlistWords(f.title));
  if (terms.every((t) => termInWords(t, title)) || runOfWords(terms, title)) return 'name';
  const maker = playlistWords(f.author);
  const all = [...title, ...maker];
  if (terms.every((t) => termInWords(t, all)) || runOfWords(terms, maker)) return 'maker';
  const near = (t: string) => termInWords(t, all) || (t.length >= 5 && termNearlyIn(t, all));
  return terms.every(near) ? 'near' : null;
}

/**
 * The playlists of one tier, in the order they came, at most `limit`.
 *
 * The medium is re-checked here rather than trusted from the caller: what comes
 * out is surfaced as "a playlist", and a base-medium feed would be stamped as one
 * it is not.
 */
function playlistsInTier<T extends Pick<Podcast, 'title' | 'author' | 'medium'>>(
  feeds: readonly T[],
  q: string,
  tier: PlaylistMatch,
  limit: number,
): T[] {
  const out: T[] = [];
  for (const f of feeds) {
    if (out.length >= limit) break;
    if (isPlaylistMedium(f) && playlistMatch(f, q) === tier) out.push(f);
  }
  return out;
}

/**
 * Which playlists a typed query should surface: the ones whose NAME it is, then
 * the ones whose MAKER it is (`playlistMatch`), each in the order given.
 *
 * Podcast Index's `/search/byterm` has **no medium parameter**, so a playlist it
 * ranks poorly — or has indexed under a title the query does not lead with — is
 * unreachable by keyword no matter what the user types. This is the filter for
 * the separate `/podcasts/bymedium` lane that fills that gap.
 *
 * A blank query matches NOTHING: an empty search box must not pour every
 * playlist in the index into the results.
 *
 * It is here rather than in the route because `lib/util.ts` loads under
 * `node --experimental-strip-types`, which is what lets `check:musicl` pin it.
 */
export function filterPlaylistsByQuery<T extends Pick<Podcast, 'title' | 'author' | 'medium'>>(
  feeds: readonly T[],
  q: string,
  limit: number,
): T[] {
  const named = playlistsInTier(feeds, q, 'name', limit);
  return [...named, ...playlistsInTier(feeds, q, 'maker', limit - named.length)];
}

/**
 * The whole ALL answer: Podcast Index's rows with the playlists put in their place.
 *
 * 1. A playlist PI returned for anything but its name or its maker is DROPPED.
 *    byterm runs with `fulltext`, so it also answers with a playlist whose
 *    description or owner address holds the word.
 * 2. Named playlists are lifted under PI's leader (`rankPlaylistsFirst`), `lift`
 *    of them; the named ones past that go after PI's rows, so none is lost.
 * 3. Playlists of a MAKER by that name go under the leader and under every show
 *    and album whose title or author is the query, and above PI's looser rows.
 *    Chad, 2026-12-19: shows and music by a name stay above a maker's playlists.
 * 4. Typo matches come last.
 *
 * With no maker match PI's order is untouched. `lanes` holds what the playlist
 * lanes found; a row PI also returned is not listed twice.
 */
export function rankPlaylistSearch<T extends Pick<Podcast, 'id' | 'title' | 'author' | 'medium' | 'url'>>(
  feeds: readonly T[],
  lanes: readonly T[],
  q: string,
  lift: number,
): T[] {
  const kept = feeds.filter((f) => !isPlaylistMedium(f) || playlistMatch(f, q));
  const extra = curatedNotListed(lanes, kept);
  const both = [...kept, ...extra];
  const makers = playlistsInTier(both, q, 'maker', Infinity);
  const near = playlistsInTier(both, q, 'near', Infinity);
  const late = new Set<T>([...makers, ...near]);
  const ranked = rankPlaylistsFirst(kept.filter((f) => !late.has(f)), playlistsInTier(extra, q, 'name', lift), q, lift);
  const overflow = playlistsInTier(both, q, 'name', Infinity).filter((f) => !ranked.includes(f));
  if (!makers.length) return [...ranked, ...overflow, ...near];
  const own = (f: T, i: number) => i === 0 || isPlaylistMedium(f) || titleOrAuthorMatches(f, q);
  return [
    ...ranked.filter(own), ...overflow, ...makers,
    ...ranked.filter((f, i) => !own(f, i)), ...near,
  ];
}

/**
 * Whether `a` and `b` are at most `max` edits apart — insert, delete, substitute,
 * or swap two neighbouring letters (optimal string alignment).
 *
 * BOUNDED, because the search lanes call it once per word per roster row on
 * every keystroke: a length gap above `max` answers at once, and a row whose
 * best cell is already past `max` stops the walk.
 */
export function editDistanceWithin(a: string, b: string, max: number): boolean {
  if (max < 0) return false;
  if (Math.abs(a.length - b.length) > max) return false;
  if (a === b) return true;
  let prev2: number[] = [];
  let prev: number[] = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur: number[] = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let d = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        d = Math.min(d, prev2[j - 2] + 1);
      }
      cur.push(d);
      if (d < best) best = d;
    }
    if (best > max) return false;
    prev2 = prev;
    prev = cur;
  }
  return prev[b.length] <= max;
}

/** Lower case, accents dropped, so `Øystein` and `oystein` are one word to the typo test. */
function foldForNearMatch(s: string): string {
  return s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
}

/**
 * How many typos one query term may carry: none under four letters, one up to
 * seven, two from eight. A short term with a typo allowed matches half the
 * dictionary — `pod` is one edit from `god`, `pot` and `pop`.
 */
function nearTermBudget(term: string): number {
  if (term.length < 4) return 0;
  return term.length < 8 ? 1 : 2;
}

/**
 * One query term against one row's words: within budget of a whole word, or of
 * the word's opening letters (the box searches as the user types, so `mutto`
 * is a word on its way to `mutton`).
 */
function termNearlyIn(term: string, words: readonly string[]): boolean {
  const max = nearTermBudget(term);
  if (max === 0) return false;
  return words.some((w) => editDistanceWithin(term, w, max)
    || (w.length > term.length && editDistanceWithin(term, w.slice(0, term.length), max)));
}

/** A query's terms for the near-match test: folded, punctuation dropped, blanks gone. */
export function nearMatchTerms(q: string): string[] {
  return foldForNearMatch(q).split(/\s+/).map((t) => t.replace(/[^\p{L}\p{N}]/gu, '')).filter(Boolean);
}

/**
 * How a row's title and author answer the terms: `'exact'` when every term is a
 * substring of them, `'near'` when every term is a substring or within
 * `nearTermBudget` edits of one of their words, `null` otherwise.
 *
 * `matchSavedShows` (`lib/saved-show-search.ts`) asks it of the shows a device
 * has saved. A playlist has its own, stricter test (`playlistMatch`); both ask
 * `termNearlyIn` what a typo is.
 */
export function nearMatchKind(
  terms: readonly string[],
  title: string | undefined,
  author: string | undefined,
): 'exact' | 'near' | null {
  const hay = foldForNearMatch(`${title ?? ''} ${author ?? ''}`);
  if (terms.every((t) => hay.includes(t))) return 'exact';
  const words = hay.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  return terms.every((t) => hay.includes(t) || termNearlyIn(t, words)) ? 'near' : null;
}

/**
 * The playlists a query reaches only THROUGH A TYPO — every row
 * `filterPlaylistsByQuery` already returns is left out.
 *
 * Same contract as that function otherwise: every term must land, the medium is
 * re-checked, a blank query matches nothing, and PI's order is kept. A term
 * lands as it does there, or within `nearTermBudget` edits of a word of the
 * title or the maker (`playlistMatch`). So `muton` and
 * `homegrwn hits` find their playlists, and `pod` finds no new one.
 *
 * Kept APART from the exact matches rather than merged into them, because the
 * two are promoted differently: `/api/search` lifts an exact playlist above
 * Podcast Index's ranking, and lifting a near one too would put the `mutton`
 * playlist over the results of somebody who typed `button` on purpose.
 */
export function nearPlaylistsByQuery<T extends Pick<Podcast, 'title' | 'author' | 'medium'>>(
  feeds: readonly T[],
  q: string,
  limit: number,
): T[] {
  return playlistsInTier(feeds, q, 'near', limit);
}

/**
 * A roster lane's answer: the exact matches, then the near ones, `limit` in all.
 * An exact match never loses its place to a typo match.
 */
export function matchPlaylistsByQuery<T extends Pick<Podcast, 'title' | 'author' | 'medium'>>(
  feeds: readonly T[],
  q: string,
  limit: number,
): T[] {
  const exact = filterPlaylistsByQuery(feeds, q, limit);
  return [...exact, ...nearPlaylistsByQuery(feeds, q, limit - exact.length)];
}

/**
 * The first letter of a name as a person sees it, for a letter tile: an emoji
 * (a flag or a family too) stays whole, where `[0]` cuts it in half and draws `�`.
 */
export function initialOf(name: string | null | undefined): string {
  const s = name?.trim() ?? '';
  if (!s) return '';
  const first = typeof Intl !== 'undefined' && 'Segmenter' in Intl
    ? [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(s.slice(0, 40))][0]?.segment
    : Array.from(s)[0];
  return (first ?? '').toUpperCase();
}

/**
 * What kind of thing the search box is being asked for.
 *
 * `'all'` is the default and is deliberately not a filter at all — it is the
 * behaviour that shipped before this existed, byte for byte, so the selector can
 * only ever narrow from a full answer rather than replace one.
 *
 * `'npub'` never reaches the server. It is a mode of the INPUT — it recognises a
 * pasted key and skips Podcast Index entirely — and naming it here is what lets
 * the menu and the placeholder read from one list.
 *
 * It is also the ONLY mode that looks a key up. Every other one treats an npub
 * as ordinary text and searches for it, which is why `'all'`'s placeholder no
 * longer offers to take one: a box that invites a paste it will not act on is a
 * worse control than one that never mentioned it.
 *
 * `'demu'` is music that is self-hosted — every music feed whose generator is
 * not Wavlake's (`lib/demu.ts`). Listeners use it to check that a song may be
 * requested on Homegrown Hits, which plays only DeMu.
 */
export type SearchType = 'all' | 'music' | 'demu' | 'podcast' | 'playlist' | 'npub';

/**
 * The selector's vocabulary, in the order it renders.
 *
 * One list rather than a literal in the chip row and another in the placeholder:
 * two copies is how a chip comes to say MUSIC over a box asking for podcasts.
 * `noun` is the plural the result count uses, so "12 albums" follows the chip
 * that produced it — the same rule `splitLabels` follows on the favorites page,
 * where a chip reading ALBUMS over a heading reading "albums & shows" was the
 * confusion being fixed.
 *
 * `label` is the WORD alone. Each type's glyph is `<SearchTypeIcon>`
 * (`components/icons.tsx`) — this file is import-free, and a glyph inside the
 * string is a character the menu cannot line up.
 */
export const SEARCH_TYPES: readonly {
  type: SearchType;
  label: string;
  noun: string;
  placeholder: string;
}[] = [
  { type: 'all', label: 'ALL', noun: 'feeds', placeholder: 'search podcasts, music and playlists…' },
  { type: 'music', label: 'MUSIC', noun: 'albums', placeholder: 'search music albums…' },
  { type: 'demu', label: 'DEMU', noun: 'DeMu albums', placeholder: 'search self-hosted music…' },
  { type: 'podcast', label: 'PODCASTS', noun: 'shows', placeholder: 'search podcasts…' },
  { type: 'playlist', label: 'PLAYLISTS', noun: 'playlists', placeholder: 'search playlists…' },
  { type: 'npub', label: 'NPUB', noun: 'people', placeholder: 'paste a Nostr public key (npub, nprofile or hex)…' },
];

/**
 * A `type` query parameter, or `'all'` for anything else.
 *
 * An ALLOWLIST, and the reason is the same one `getFeedsByMedium`'s caller has:
 * this value picks which Podcast Index endpoint runs, so an unvalidated one is a
 * caller-supplied string reaching a URL we build. Absent, misspelt and hostile
 * all collapse to the default, which is the answer that hides nothing.
 */
export function parseSearchType(v: string | null | undefined): SearchType {
  const t = v?.trim().toLowerCase();
  const hit = SEARCH_TYPES.find((s) => s.type === t);
  return hit ? hit.type : 'all';
}

/**
 * Whether one feed belongs under a given chip.
 *
 * **`'podcast'` is a RESIDUAL bucket — never `medium === 'podcast'`.** Podcast
 * Index leaves the tag blank on a large share of the feeds it holds (and gets it
 * outright wrong on some: feed 7683902 declares `musicL` and PI answers
 * `medium: "podcast"` — see `piRecordIsBlank`). An inclusion test therefore
 * empties the tab of most of the index, and the emptiness is silent: the row
 * simply is not there, which reads as "Podcast Index does not have this show".
 * So the test is "not music, and not a list medium", which leaves a mediumless
 * feed findable under the one chip where somebody would look for it.
 *
 * **A `medium=publisher` feed goes under the choice it is FOR** — Chad,
 * 2026-11-16: "pubfeeds should show up for whatever they are for". A publisher
 * holds no content of its own; its remoteItems name the mediums it lists
 * (`publisherMediums`, read from its RSS by the route), and it matches a choice
 * when ANY of them does. Longy's lists only `music`, so it is under MUSIC and no
 * longer under PODCASTS; The Doerfels' lists `music` and one `podcast`, so it is
 * under both; ChadF's lists `musicL`, so it is under PLAYLISTS. A child that is
 * itself a `publisher` says nothing about the content and is skipped.
 *
 * A publisher whose mediums are UNKNOWN — the feed was not read in time, or
 * names none — stays in the PODCASTS residual bucket, where it always was. That
 * is the same rule as a mediumless feed: the one choice where it can still be
 * found, never no choice at all.
 *
 * `'npub'` matches nothing: no feed is a person, and this function is only ever
 * asked about feeds.
 *
 * `'demu'` is the MUSIC half only. The self-hosted half (`isDemuFeed`, in
 * `lib/demu.ts`) reads the generator and the URL, and the route applies it,
 * because this file keeps only type-only imports. So a publisher of `music`
 * matches `'demu'` here, and the route keeps it only when the publisher row
 * itself is self-hosted — Chad, 2026-11-16: "demu publisher should be in music
 * and demu". A Fountain publisher passes here and is dropped there.
 */
export function matchesSearchType(p: Pick<Podcast, 'medium' | 'publisherMediums'>, type: SearchType): boolean {
  if (p.medium === 'publisher' && type !== 'all') {
    const known = (p.publisherMediums ?? []).filter((m) => m.toLowerCase() !== 'publisher');
    if (!known.length) return type === 'podcast';
    return known.some((medium) => matchesSearchType({ medium }, type));
  }
  switch (type) {
    case 'all': return true;
    case 'music': return isMusicMedium(p);
    case 'demu': return isMusicMedium(p);
    case 'playlist': return isPlaylistMedium(p);
    case 'podcast': return !isMusicMedium(p) && !isPlaylistMedium(p);
    case 'npub': return false;
  }
}

/**
 * Two lanes of search results for one chip, joined.
 *
 * `trusted` is an endpoint that answered the MEDIUM QUESTION ITSELF — Podcast
 * Index's `/search/music/byterm`, or the `/podcasts/bymedium` roster — so its
 * rows are **not** re-checked against `type`. That is deliberate and it is the
 * opposite of what `filterPlaylistsByQuery` does one function up: PI's own
 * record for a feed can carry a medium the feed contradicts, so re-filtering
 * this lane would throw away exactly the rows it was asked to find. The reason
 * `filterPlaylistsByQuery` re-checks anyway is that its output gets stamped
 * `PLAYLIST` on screen, and a stamp is a claim; nothing here stamps anything.
 *
 * `byterm` is Podcast Index's ranked keyword answer, which says nothing about
 * the medium, so every one of its rows must pass `matchesSearchType`.
 *
 * Trusted first, byterm after, deduped by feed id, order preserved throughout —
 * this joins, it does not re-rank. Both arms may legitimately be empty: an index
 * that will not serve the trusted endpoint leaves the byterm half doing the work
 * on its own, which is a shorter answer and never a broken one.
 */
export function mergeSearchLanes<T extends Pick<Podcast, 'id' | 'medium'>>(
  trusted: readonly T[],
  byterm: readonly T[],
  type: SearchType,
  limit: number,
): T[] {
  if (limit <= 0) return [];
  const out: T[] = [];
  const seen = new Set<number>();
  for (const f of [...trusted, ...byterm.filter((b) => matchesSearchType(b, type))]) {
    if (seen.has(f.id)) continue;
    seen.add(f.id);
    out.push(f);
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * One feed URL, spelled so two spellings of the same feed compare equal.
 *
 * The scheme and a trailing slash are dropped — Podcast Index stores whatever
 * the publisher submitted, so `http://` against `https://` is one feed — and
 * the host is lower-cased by the URL parser. The path and query are KEPT as
 * written: they are case-sensitive on a real server, and folding them would
 * make two different feeds one. An unparseable or non-http(s) value is returned
 * trimmed, so it can only ever equal itself; a blank one is `''`, which the
 * caller must treat as "no URL", never as a key.
 *
 * The pattern for the slash is the one that `check:slashes` asks for everywhere.
 */
export function feedUrlKey(url: string | undefined): string {
  const raw = url?.trim() ?? '';
  if (!raw) return '';
  try {
    const u = new URL(raw);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return raw;
    return `${u.host}${u.pathname.replace(/(^|[^/])\/+$/, '$1')}${u.search}`;
  } catch {
    return raw;
  }
}

/**
 * The found playlists that nothing in `listed` names already, grouped by the app or site
 * they come from, groups in name order. A playlist is the same one by its feed address or
 * by its GUID. ONE rule for `/playlists` and `/feeds/directory.opml`, so the page and the
 * file for other apps list the same found playlists (Chad, 2026-12-18).
 */
export function groupFound<T>(
  rows: readonly { item: T; from: string; url: string | undefined; guid: string | undefined }[],
  listed: readonly { url: string | undefined; guid: string | undefined }[],
): { from: string; items: T[] }[] {
  const urls = new Set(listed.map((p) => feedUrlKey(p.url)).filter(Boolean));
  const guids = new Set(listed.map((p) => p.guid?.toLowerCase()).filter(Boolean));
  const groups = new Map<string, T[]>();
  for (const { item, from, url, guid } of rows) {
    if (urls.has(feedUrlKey(url)) || (guid && guids.has(guid.toLowerCase()))) continue;
    groups.set(from, [...(groups.get(from) ?? []), item]);
  }
  return [...groups].map(([from, items]) => ({ from, items })).sort((a, b) => a.from.localeCompare(b.from));
}

/**
 * The credit line of a curated Community playlist: where it was made, and the
 * link to that page. Null for a row with no recorded source.
 *
 * Matched by `feedUrlKey`, never by the exact string: a playlist Podcast Index
 * holds comes back with PI's spelling of its URL (a scheme, a trailing slash),
 * and an exact match would drop the credit from exactly the rows PI resolved.
 *
 * **"made on" only when the FEED is on the page's host.** Three of the playlists
 * listed on v4vmusic.com keep their feed elsewhere (ericpp.github.io,
 * cdn.kolomona.com), so "made on v4vmusic.com" is not established for them;
 * they say "listed on". The page must be https, or there is no credit at all:
 * the href is rendered as is.
 */
export function curatedSourceFor(
  feedUrl: string | undefined,
  sources: Readonly<Record<string, string>>,
): { href: string; text: string } | null {
  const key = feedUrlKey(feedUrl);
  if (!key) return null;
  const href = Object.entries(sources).find(([feed]) => feedUrlKey(feed) === key)?.[1];
  if (!href) return null;
  let page: URL;
  let feed: URL;
  try {
    page = new URL(href);
    feed = new URL(feedUrl!.trim());
  } catch {
    return null;
  }
  if (page.protocol !== 'https:') return null;
  const host = page.hostname.replace(/^www\./, '');
  const made = feed.hostname.replace(/^www\./, '') === host;
  return { href: page.href, text: `${made ? 'made' : 'listed'} on ${host}` };
}

/**
 * One group of the Community section on `/playlists`: an outside app's rows, and
 * how many playlists that app's list NAMES (for "N of M playlists").
 */
export interface CommunityAppGroup<A> {
  app: A;
  rows: Podcast[];
  listed: number;
}

/**
 * The Community rows of `/playlists`, split by the app each playlist was made on
 * (Chad, 2026-12-04: "sort that between the boost me bitch playlist and the V for
 * V music playlist. Just so people know").
 *
 * - **`stored`**: the rows `isStored` claims, the playlists made on THIS app (the
 *   page passes the rows the store answered). Asked FIRST, so a BMB feed that an
 *   outside app also lists (v4vmusic.com's public list named four on 2026-12-04) stays a BMB
 *   playlist.
 * - **`apps`**: one group per app, in `apps` order, each row under the FIRST app
 *   whose `urls` hold its `feedUrlKey`. Never the exact string: Podcast Index
 *   hands back its own spelling of a URL, and an exact match would move exactly
 *   the rows PI resolved out of their group.
 * - **`other`**: a row no app claims. Never put under an app it was not listed
 *   for: "Made on <app>" is a claim about where it was made.
 *
 * `listed` counts the app's distinct feeds, minus any a stored row holds:
 * `loadCommunity` drops a curated row whose feed BMB hosts, so counting it would
 * report a playlist as missing that is on screen in the BMB group. Minus `gone`
 * too, the feeds their owner deleted (`lib/curated-gone.ts`): "1 more couldn't be
 * loaded" is no word for a playlist that is not there. Row order is kept within
 * each group.
 */
export function groupCommunityRows<A extends { readonly urls: readonly string[] }>(
  rows: readonly Podcast[],
  apps: readonly A[],
  isStored: (p: Podcast) => boolean,
  gone: readonly string[] = [],
): { stored: Podcast[]; apps: CommunityAppGroup<A>[]; other: Podcast[] } {
  const stored: Podcast[] = [];
  const other: Podcast[] = [];
  const keysOf = apps.map((a) => new Set(a.urls.map(feedUrlKey).filter(Boolean)));
  const groups: CommunityAppGroup<A>[] = apps.map((app) => ({ app, rows: [], listed: 0 }));
  for (const p of rows) {
    if (isStored(p)) { stored.push(p); continue; }
    const k = feedUrlKey(p.url);
    const i = k ? keysOf.findIndex((keys) => keys.has(k)) : -1;
    if (i < 0) other.push(p);
    else groups[i].rows.push(p);
  }
  const held = new Set([...stored.map((p) => p.url), ...gone].map(feedUrlKey).filter(Boolean));
  keysOf.forEach((keys, i) => {
    groups[i].listed = [...keys].filter((k) => !held.has(k)).length;
  });
  return { stored, apps: groups, other };
}

/**
 * Whether Podcast Index stored a feed's URL with whitespace pasted into it.
 *
 * PI keeps a URL exactly as it was submitted, and its add form keeps pasted
 * whitespace: on 2026-11-27 feed 8132371 went in as
 * `…/chadf-musicl-playlists   /refs/heads/main/…`, a URL that a chat had broken
 * across lines. GitHub still serves that address (the crawler sends the spaces
 * as `%20`), so PI reads the feed, but `/podcasts/byfeedurl` with the real URL
 * misses, and every page stamped the playlist NOT IN PI.
 *
 * True only when the two differ by whitespace alone — literal, or as `%20`,
 * `%09`, `%0A`, `%0D` — plus what `feedUrlKey` already folds. Two blanks are NOT
 * a match. It decides nothing by itself: `getPodcastByDeclaredGuid` asks it only
 * about the record PI returns for the guid the feed declares, so a feed that
 * claims another feed's guid never takes that feed's record.
 */
export function feedUrlsMatchBarWhitespace(stored: string | undefined, requested: string | undefined): boolean {
  const squash = (u: string | undefined) => feedUrlKey(u?.replace(/\s+|%(?:20|09|0a|0d)/gi, ''));
  const a = squash(stored);
  return a !== '' && a === squash(requested);
}

/**
 * The curated-collection playlists a search may add: the ones no Podcast Index
 * lane already returned.
 *
 * `lib/curated-roster.ts` holds the playlists the app's own collections list on
 * `/playlists`, resolved PI-first and from RSS where PI holds nothing — so a
 * playlist still being built out, which PI has not indexed, can be found by
 * name (reported as #529). Its rows join a search AFTER both PI lanes, and two
 * copies of one playlist are two rows for one feed.
 *
 * **Deduped by feed URL as well as by id, and the id alone is the trap.** A
 * record built from RSS carries a NEGATIVE id (`-fnvHash(url)`), so it never
 * equals the PI id of the same feed. That is every row of a roster resolved
 * while PI was rate limiting (`couldNotAskPi`), and an id-only dedupe then
 * lists It's A Mood twice: once from PI, once stamped NOT IN PI. The URL is the
 * one identity both records agree on (`feedUrlKey`).
 *
 * Duplicates WITHIN `curated` are dropped too, first one kept, because
 * `<PodcastResults>` keys rows by id. Order is preserved: this filters, it
 * does not rank.
 */
export function curatedNotListed<T extends Pick<Podcast, 'id' | 'url'>>(
  curated: readonly T[],
  listed: readonly T[],
): T[] {
  const ids = new Set<number>();
  const urls = new Set<string>();
  const note = (f: T) => {
    ids.add(f.id);
    const k = feedUrlKey(f.url);
    if (k) urls.add(k);
  };
  listed.forEach(note);
  const out: T[] = [];
  for (const f of curated) {
    const k = feedUrlKey(f.url);
    if (ids.has(f.id) || (k && urls.has(k))) continue;
    note(f);
    out.push(f);
  }
  return out;
}

/**
 * The keys of `asked` that Podcast Index ANSWERED "not found" for, read from a
 * `/api/by-guid/batch` body (`{ podcasts }`). Only these may carry a `NOT IN PI`
 * stamp.
 *
 * That route's answer has three states (`lib/pi-batch.ts`): a record (PI holds
 * it), `null` (PI was asked and holds nothing) and an ABSENT key (nobody could
 * ask: the index and PI both failed, or the key was cut by `MAX_BATCH`). The
 * stamp is a claim about Podcast Index, so it may only come from the second.
 * `!podcasts[key]` reads an absent key as a miss and prints `NOT IN PI` on every
 * row whenever PI is rate limiting, which is the "why does it say not in PI
 * when some are?" report of 2026-08-29 again. A body that is not an object is
 * no answer at all, so it stamps nothing.
 */
export function piConfirmedMisses(asked: readonly string[], podcasts: unknown): string[] {
  if (!podcasts || typeof podcasts !== 'object' || Array.isArray(podcasts)) return [];
  const answered = podcasts as Record<string, unknown>;
  return asked.filter((k) => Object.prototype.hasOwnProperty.call(answered, k) && answered[k] === null);
}

// True when a value block actually has payees — the gate for showing BOOST.
export function hasValueRecipients(value?: ValueBlock | null): boolean {
  return !!value?.recipients?.length;
}

/**
 * The value block a boost for THIS ITEM may be paid against.
 *
 * `episode.value ?? podcast.value` is the obvious version, and it is what every
 * boost surface read. It is right for an ordinary show — an episode with no
 * `<podcast:value>` of its own inherits the channel's, which is what
 * `/api/feed` already does server-side — and it is a WRONG-PAYEE bug the moment
 * the container is not the item's parent feed.
 *
 * A Podcasting 2.0 PLAYLIST is that case. Its rows are `<podcast:remoteItem>`
 * references to items living in hundreds of OTHER feeds, so the container's
 * block belongs to the CURATOR. Falling back to it pays the person who made the
 * list for a song they had no part in, and it does so silently: the modal
 * renders a valid split, every leg reports ✓, and nothing on screen says the
 * artist was never in it. Same rule as `<FavEpisodeHeart>`'s `containerIsParent`
 * guard, arriving at the money path instead of at a favorite.
 *
 * TWO independent signals refuse, and neither alone is enough. The MEDIUM is
 * the direct one — a list feed is never the parent of what it lists. The GUIDS
 * catch a container whose medium did not say so, and are the same discriminator
 * the boost modal already uses to write `remote_feed_guid`. They must BOTH be
 * present to disagree: a feed Podcast Index has not indexed carries no
 * `podcastGuid` on either side, and refusing there would take BOOST away from
 * exactly the independent releases this app exists to pay.
 *
 * A SHOW-level boost (no episode) always pays the feed's own block, playlist or
 * not — the listener chose the container, not an item in it.
 *
 * Returns the episode's own block untouched whenever it has one, so this is a
 * no-op on every ordinary feed. That is also what keeps a hybrid list feed —
 * one that declares a list medium AND publishes real `<item>`s — working:
 * `/api/feed` has already folded the channel block into `e.value` before this
 * is ever asked.
 */
export function payableValue(
  episode: Pick<Episode, 'value' | 'podcastGuid'> | null | undefined,
  podcast: Pick<Podcast, 'value' | 'podcastGuid' | 'medium'> | null | undefined,
): ValueBlock | null | undefined {
  if (episode?.value) return episode.value;
  if (!podcast) return undefined;
  if (!episode) return podcast.value;
  if (isPlaylistMedium(podcast)) return undefined;
  if (episode.podcastGuid && podcast.podcastGuid && episode.podcastGuid !== podcast.podcastGuid) {
    return undefined;
  }
  return podcast.value;
}

/**
 * Whether a show gets the ⚡ V4V stamp: its feed's own block, or Podcast Index's
 * hint. A LABEL, and it can be wrong: a show PI lists can have no BOOST, because
 * only its feed names a payee. Nothing that pays reads this.
 */
export function carriesV4V(podcast: Pick<Podcast, 'value' | 'v4vHint'>): boolean {
  return !!podcast.v4vHint || hasValueRecipients(podcast.value);
}

/**
 * Which value block `/api/feed` ships on an episode row. Only an RSS document
 * names a payee: Podcast Index's copy is not read at all (`buildPodcast`,
 * `buildEpisode`), because it can be stale. Measured 2026-09-23 on Jimmy V –
 * Jimmy V Collection (PI feed 6734639): the RSS carries one channel block and no
 * item blocks, while PI held item blocks on 11 of 13 tracks from a 2025-10-09
 * crawl, paying 5% to a node the feed no longer names.
 *
 * `rowValue` is therefore only ever a block an RSS read already put on the row:
 * a live item, or an item PI has not crawled.
 *
 * Three cases:
 * - the feed was read AND lists the item: its item block, else its channel
 *   block, else `null`, which means the feed names nobody.
 * - the feed was read but the scan did not reach the item (past the item cap, or
 *   a guid PI normalized differently): the row's block, else the channel's.
 * - the feed was not read: the row's block, which is usually `undefined`. That
 *   means NOT READ, never "none" (`valueNotRead`), so BOOST asks again when it
 *   is pressed.
 */
export function feedItemValue(
  rssRead: boolean,
  rssItem: { value: ValueBlock | null } | undefined,
  rssChannel: ValueBlock | null | undefined,
  rowValue: ValueBlock | null | undefined,
): ValueBlock | null | undefined {
  if (!rssRead) return rowValue;
  if (rssItem) return rssItem.value ?? rssChannel ?? null;
  return rowValue ?? rssChannel ?? null;
}

/**
 * Which audio file `/api/feed` ships on an episode row: the feed's own
 * `<enclosure url>` when the live read lists the item, else the row's.
 *
 * Podcast Index's `enclosureUrl` is a crawl, and it can be years stale.
 * Measured 2026-11-20: on 12 of 50 sampled playlist tracks, all Wavlake, PI
 * held the bare `d12wklypp119aj.cloudfront.net/track/….mp3` (`dateCrawled`
 * 2023-12-09 and 2024-06-25 on the two checked), while the live feed wraps the
 * same file in `op3.dev/e,pg=<feedGuid>/…`. PI's copy plays the right bytes and
 * hides every play from OP3, the analytics the publisher chose. The rule is the
 * one `value` and `medium` already follow: the publisher's feed, read moments
 * ago, outranks PI's copy.
 *
 * The URL is kept byte for byte (trimmed only), never normalized through
 * `new URL().href`: download keys and the dead-file set compare strings, and a
 * signed URL is not ours to rewrite.
 *
 * Refusals that keep a row playable:
 * - no item (feed not read, or the scan did not reach it), or a missing or
 *   non-http(s) `url`: the row's file.
 * - an `http:` URL never replaces an `https:` one. The page is https, so the
 *   browser upgrades or blocks mixed audio, and the https copy is known to play.
 *
 * Type and length follow the feed's tag; the row's fill in only where the tag
 * omits them.
 */
export function feedEnclosure(
  rssItem: { enclosureUrl?: string; enclosureType?: string; enclosureLength?: number } | undefined,
  row: Pick<Episode, 'enclosureUrl' | 'enclosureType' | 'enclosureLength'>,
): Pick<Episode, 'enclosureUrl' | 'enclosureType' | 'enclosureLength'> {
  const keep = { enclosureUrl: row.enclosureUrl, enclosureType: row.enclosureType, enclosureLength: row.enclosureLength };
  const url = rssItem?.enclosureUrl?.trim();
  if (!url) return keep;
  let scheme: string;
  try {
    scheme = new URL(url).protocol;
  } catch {
    return keep;
  }
  if (scheme !== 'https:' && scheme !== 'http:') return keep;
  if (scheme === 'http:' && /^\s*https:/i.test(row.enclosureUrl ?? '')) return keep;
  return {
    enclosureUrl: url,
    enclosureType: rssItem?.enclosureType ?? row.enclosureType,
    enclosureLength: rssItem?.enclosureLength ?? row.enclosureLength,
  };
}

/**
 * True when no RSS read has answered for this item yet, so its missing `value`
 * says nothing about the payee. `value` has three states, and JSON keeps them
 * apart because it drops `undefined`:
 *
 * - no `value`: not read. A playlist row, a stored copy, anything Podcast Index
 *   built. `<Player>` asks the feed on play, and a row asks on the BOOST press.
 * - `null`: the feed was read and names nobody.
 * - a block: the feed's own.
 *
 * A live item is the watcher's to answer (`liveValueState`), an unresolved
 * playlist row has nothing to boost, and an item with no guid cannot be looked up.
 */
export function valueNotRead(
  episode: Pick<Episode, 'value' | 'guid' | 'liveStatus' | 'unresolved'>,
): boolean {
  return episode.value === undefined && !!episode.guid && !episode.liveStatus && !episode.unresolved;
}

/**
 * A copy read back from disk (the listen queue, the play history, the new-episode
 * rows) with its payee removed. The block on disk is as old as the enqueue, and
 * `payableValue` reads `episode.value` first, so it would outrank the feed. The
 * copy reads as not read, and play and BOOST ask the feed.
 */
/**
 * The episode with the `<podcast:alternateEnclosure>` renditions an item read
 * found (`ItemPayment.alternateEnclosures`), for an episode that carries NONE:
 * one Podcast Index built never read its feed, and PI does not index the tag.
 * An episode that has the field keeps it — a feed-built one holds the feed's own
 * answer, and a copy from disk holds the one it was enqueued with. Returns the
 * SAME object when nothing changes, so a store update can test identity.
 *
 * One rule for every site that turns a read into an episode: `<Player>`'s
 * `current`, the episode page (`useItemValue`) and a list row's BOOST read,
 * which replaces the row a later tap plays.
 */
export function withAlternatesIfAbsent<E extends Pick<Episode, 'alternateEnclosures'>>(
  episode: E,
  alternates: AlternateEnclosure[] | undefined,
): E {
  if (episode.alternateEnclosures !== undefined || !alternates?.length) return episode;
  return { ...episode, alternateEnclosures: alternates };
}

export function withoutStoredValue<T extends { episode: Episode; podcast: Podcast }>(item: T): T {
  const podcast = { ...item.podcast };
  delete podcast.value;
  return { ...item, episode: episodeWithoutValue(item.episode), podcast };
}

/** The episode half of {@link withoutStoredValue}, for a stored row with no show. */
export function episodeWithoutValue(e: Episode): Episode {
  const episode = { ...e };
  delete episode.value;
  delete episode.valueTimeSplits;
  delete episode.liveValueState;
  return episode;
}

/**
 * Whether BOOST is open for this item, and what to say when it is not.
 *
 * ONE answer for every surface that shows a BOOST button or opens
 * `<BoostModal>` — a window with nobody to pay can only say so, with SEND off, so
 * whoever opens it asks this question first. The mini-bar used to ask a different
 * one (`hasValueRecipients(episode.value)`) while the fullscreen player asked
 * `payableValue`, so an episode whose block comes from its show got an ENABLED
 * fullscreen BOOST that opened nothing, because `<Player>` gated the modal's
 * render on the mini-bar's answer.
 *
 * `reason` separates the three ways BOOST is closed. `'none'` is the only one
 * that may be described as "no value block": a Nostr live stream reaches this
 * before its host's kind:0 has answered (`'pending'`), and again when that read
 * was too degraded to believe (`'unread'`), and `value` is null in all three.
 * Saying "no value block" over either of those tells a listener a payable show
 * cannot be paid. See `Episode.liveValueState`.
 */
export interface BoostGate {
  value: ValueBlock | null | undefined;
  hasValue: boolean;
  reason: 'ok' | 'pending' | 'unread' | 'none';
}

export function boostGate(
  episode: Pick<Episode, 'value' | 'podcastGuid' | 'liveValueState' | 'liveStatus' | 'unresolved'> | null | undefined,
  podcast: Pick<Podcast, 'value' | 'podcastGuid' | 'medium'> | null | undefined,
): BoostGate {
  const value = payableValue(episode, podcast);
  if (hasValueRecipients(value)) return { value, hasValue: true, reason: 'ok' };
  const reason = episode?.liveValueState ?? (episode && valueNotRead(episode) ? 'pending' : 'none');
  return { value, hasValue: false, reason };
}

/**
 * A 24-hour station with no feed at all (an entry of lib/live-stations.ts with no show).
 * BOOST is not drawn for it: there is no feed that could ever name a payee, so a closed
 * button would only say "no value block in this feed" about a feed that does not exist.
 * A Nostr stream has a guid, and a show's station has its feed id.
 */
export function isFeedlessStation(e: Pick<Episode, 'guid' | 'feedId' | 'liveStatus'> | null | undefined): boolean {
  return !!e && e.liveStatus === 'live' && !e.guid && !((e.feedId ?? 0) > 0);
}

/** The line under a title in either player: the show, or what a station with no show is. */
export function showLine(
  e: Pick<Episode, 'guid' | 'feedId' | 'liveStatus'>,
  p: Pick<Podcast, 'title'>,
): string {
  return isFeedlessStation(e) ? '24-hour station' : p.title;
}

/** The BOOST button's title for a gate. `noun` names what has no value block —
 *  "Episode" or "Stream" — and is used only when that is the true reason. */
export function boostButtonTitle(gate: BoostGate, noun: 'Episode' | 'Stream'): string {
  switch (gate.reason) {
    case 'ok': return 'Send a boost';
    case 'pending': return 'Checking for a value block…';
    case 'unread': return `Could not read the value block for this ${noun.toLowerCase()} — reload to try again`;
    default: return `${noun} has no value block`;
  }
}

/**
 * The one short line a CLOSED BOOST shows on screen, or null while BOOST is open
 * or the value block is still being read (`'pending'` has its own "Checking
 * splits…" row, and it turns into one of the other three within seconds).
 *
 * `title` is not enough. A phone has no hover, so a dimmed BOOST with only a
 * title said nothing at all: reported 2026-12-07 from an iPhone on a feed with no
 * `<podcast:value>` tag ("why is this boost button not active?"), and read as a
 * wallet or signer fault. Neither one gates BOOST — only the value block does —
 * so the line names the value block and nothing else.
 *
 * "In this feed" on purpose: Podcast Index can hold a block of its own for a feed
 * whose RSS names nobody, and another app may offer BOOST from it. This app pays
 * only who the RSS names (CLAUDE.md, boost invariant 3), so the line says where
 * it looked.
 */
export function boostClosedLine(gate: BoostGate, noun: 'Episode' | 'Stream'): string | null {
  switch (gate.reason) {
    // ONE line at 375px (47 characters of `text-xs` mono in a 343px pane):
    // the first wording wrapped to two at 390, and every line here is cover
    // the screen gives up.
    case 'none': return noun === 'Stream'
      ? 'No value block for this stream: nobody to pay.'
      : 'No value block in this feed: nobody to pay.';
    case 'unread': return 'Could not read the value block. Reload.';
    default: return null;
  }
}

/**
 * Whether a recipient pays over LNURL rather than keysend.
 *
 * `type` alone is not the answer, because an address containing an `@` is a
 * Lightning address whatever the wire claims. Both publishing sides mislabel
 * these as `"node"`: The Split Kit stores that type for lnaddress destinations
 * (which is why `live-block.ts` re-infers, and why the fixtures in
 * check-live-block.mjs carry `type:'node', address:'artist@fountain.fm'`), and
 * plenty of hand-written `<podcast:valueRecipient>` tags do the same. The three
 * feed-side parsers — lib/pi.ts twice and lib/musicl-resolver.ts — take the
 * declared type verbatim, so trusting it sends a keysend to an email-shaped
 * string, which no rail can route. Inferring here converts a leg that was
 * guaranteed to fail into one that pays.
 *
 * `live-block.ts` deliberately does NOT call this — it keeps its own inline
 * copy of the same rule, because its only import is `import type` and
 * check-live-block.mjs relies on that to load it under plain Node. The two
 * must agree; if you change the rule here, change it there too.
 */
export function isLnAddressRecipient(r: Pick<ValueRecipient, 'type' | 'address'>): boolean {
  return r.type === 'lnaddress' || r.address.includes('@');
}

/**
 * Does `value` look like a lightning address something could actually resolve?
 *
 * Deliberately stricter than `isLnAddressRecipient`, which asks a different
 * question: that one classifies a payee a FEED declared, where an `@` is enough
 * because being wrong only picks the wrong rail. This one gates a string the
 * user is about to PUBLISH to their kind:0, where every other client reads it
 * as the zap target and as the boostagram's `reply_address`. A malformed one
 * there is not a rail mistake, it is a profile that quietly cannot be paid.
 *
 * The domain must be a bare hostname. A port, path, credentials or query would
 * make the `.well-known` URL a reader builds point somewhere other than the
 * address it printed.
 *
 * **This is a usability gate, not a security boundary.** `app/api/keysend`
 * re-validates the same shape server-side and must keep doing so — a server
 * never trusts a shape a client says it checked. Two checks here is defence in
 * depth, not drift.
 */
export function isLightningAddress(value: string): boolean {
  const v = value.trim();
  if (!v || /\s/.test(v)) return false;
  const at = v.indexOf('@');
  if (at <= 0 || at !== v.lastIndexOf('@')) return false;
  const domain = v.slice(at + 1).toLowerCase();
  if (!domain.includes('.')) return false;
  try {
    return new URL(`https://${domain}`).hostname === domain;
  } catch {
    return false;
  }
}

/**
 * Fit the LUD-21 comment into the recipient's `commentAllowed` budget.
 *
 * Split into two arguments because they truncate differently, and the naive
 * single-string version gets it exactly backwards. `desc` is BoostBox's
 * `rss::payment::<action> <url>` descriptor — Fountain wrote that spec and
 * parses it, so for an LNURL leg it IS the metadata channel, and it is only
 * worth anything WHOLE. `message` is human prose that reads fine clipped.
 *
 * `${desc} — ${message}`.slice(0, budget) puts the fragile part first and cuts
 * from the right, so a tight budget shortens the URL into a dead link while
 * still spending the entire allowance on it: the recipient gets no metadata AND
 * no message, and nothing anywhere reports a problem. Many services allow 255 or
 * 500 and this never bites; some allow 32, and 0 means "no comment at all".
 *
 * So: keep `desc` only if it fits whole, spend what's left on `message`, and if
 * `desc` cannot fit, drop it entirely rather than send a broken URL — a clipped
 * message alone is strictly more use to the recipient than a link that 404s.
 *
 * **`desc` arrives with the message already appended, so it is normalised
 * first — and that is BoostBox working correctly, not a fault.** It returns
 * `rss::payment::<action> <url> <message>`: a pre-formatted **BOLT11
 * description**, truncated against Lightning's 639-char limit with `...` marking
 * the cut. Deliberate and documented — `noblepayne/boostbox`
 * `src/boostbox/boostbox.clj:371-391` builds it that way and pins it in its own
 * unit test, and its README says to use the field as the description when
 * paying. **There is nothing to fix on that side.** This app appended a message
 * the server had already included, and recipients read the prose twice. That was
 * ours.
 *
 * Why we still take it apart rather than forwarding it: the service budgets
 * against **BOLT11's 639**, and it has no way to know the recipient's LNURL
 * `commentAllowed`, which is routinely 255 and sometimes 32. Forwarded whole, a
 * padded `desc` crosses 255 at roughly a 182-character message, hits the
 * drop-it-entirely branch above, and the leg goes out with **no machine-readable
 * metadata at all** — the exact failure this function exists to prevent,
 * arriving from the far side. So `descriptorOnly` recovers the two spec tokens
 * and the prose is refitted against the budget that actually applies.
 */
/**
 * Reduce whatever the metadata service returned to the descriptor ITSELF.
 *
 * The spec is two whitespace-separated tokens — `rss::payment::<action>` and a
 * URL — so anything after the URL is padding somebody else added, and today
 * that is reliably the user's own message. Cutting on the SHAPE rather than
 * detecting the message is deliberate: `desc.endsWith(message)` looks simpler
 * and fails the moment the service truncates its copy, which would then emit a
 * clipped duplicate beside a whole one. This is also why the check is not
 * `includes` — a one-character message matches almost anywhere.
 *
 * Unrecognised input is returned UNCHANGED. A future descriptor format is a
 * thing to carry, not to mangle; the cost of leaving it alone is the
 * duplication we already had, and the cost of trimming it wrongly is a dead URL.
 */
function descriptorOnly(desc: string | undefined): string | undefined {
  if (!desc) return undefined;
  const m = /^(rss::payment::\S+[ \t]+\S+)/.exec(desc);
  return m ? m[1] : desc;
}

/**
 * The message cut to `room` characters — but never through the URL on its last
 * line.
 *
 * The prose rule the descriptor already follows: a clipped link is a dead link
 * that still spends the budget. A picked GIF is appended as a bare URL alone on
 * the message's last line (`withGif`, `lib/giphy.ts`), so a cut landing inside
 * it drops the whole URL and keeps the words before it.
 *
 * ONLY that shape. A link typed inside the prose is cut as it always was, so a
 * boost or a zap with no GIF sends the same comment it did before this existed.
 * A link typed alone on the last line has the same shape and gets the same
 * treatment — the one case the text alone cannot tell apart.
 */
function clipProse(message: string, room: number): string | undefined {
  if (message.length <= room) return message;
  const cut = message.slice(0, room);
  // The cut ended inside a token only if the next character continues it.
  if (/\S/.test(message[room] ?? '')) {
    // `\S*`, not `\S+`: a cut ON the newline before the URL is the same cut one
    // character earlier, and must not leave that newline behind.
    const start = cut.search(/\S*$/);
    if ((start === 0 || message[start - 1] === '\n') && /^https?:\/\/\S+$/i.test(message.slice(start))) {
      return cut.slice(0, start).trimEnd() || undefined;
    }
  }
  return cut || undefined;
}

export function buildLnurlComment(
  args: { desc?: string; message?: string },
  commentAllowed: number | undefined,
): string | undefined {
  const budget = commentAllowed ?? 0;
  if (budget <= 0) return undefined;
  const desc = descriptorOnly(args.desc?.trim() || undefined);
  const message = args.message?.trim() || undefined;

  if (!desc) return message ? clipProse(message, budget) : undefined;
  // Whole or not at all.
  if (desc.length > budget) return message ? clipProse(message, budget) : undefined;
  if (!message) return desc;

  const sep = ' — ';
  const room = budget - desc.length - sep.length;
  // No room for a separator plus at least one character of prose: send the
  // descriptor alone rather than a dangling em dash.
  if (room < 1) return desc;
  const prose = clipProse(message, room);
  return prose ? `${desc}${sep}${prose}` : desc;
}

/**
 * The reason an LNURL service gave for refusing, read out of a callback body.
 *
 * LUD-06 specifies `{ status: 'ERROR', reason }`. Real services do not all
 * follow it: Alby answers `{ error: true, message }`, others use `error` as the
 * string itself, and some return plain text with no JSON at all. A caller that
 * reads only `reason` reports "no invoice" over a service that said exactly
 * what was wrong — which is how a comment-length refusal reached a user as an
 * unexplained failed leg.
 *
 * `error` is read only when it holds a STRING. Alby's `error: true` is a flag,
 * not a message, and stringifying it produces the reason "true".
 */
export function lnurlErrorReason(body: string): string | undefined {
  let data: Record<string, unknown> | null = null;
  try {
    const parsed: unknown = JSON.parse(body);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      data = parsed as Record<string, unknown>;
    }
  } catch { /* plain-text body */ }
  const pick = (k: string): string | undefined =>
    typeof data?.[k] === 'string' ? (data[k] as string) : undefined;
  return (
    pick('reason') ??
    pick('message') ??
    pick('error') ??
    (!data && body.trim() ? body.trim().slice(0, 200) : undefined)
  );
}

/**
 * A failed boost leg, explained for the person who pressed BOOST.
 *
 * The raw `BoostResult.error` is a library string — "Failed to connect to
 * wss://relay.getalby.com", "LNURL callback failed (400): …" — that names the
 * mechanism and not the three things a user needs: WHOSE side the fault is on,
 * WHAT to do next, and whether any sats left. The raw text is still shown
 * beside this, never replaced, because it is what a bug report needs.
 *
 * **`nothingSent` is a money claim, so it is an ALLOWLIST.** It is true only
 * for failures thrown BEFORE a payment request can exist: the wallet's relay
 * never connected (the SDK throws in `_checkConnected`, ahead of any publish),
 * no wallet was ready, the recipient's LNURL service never produced a usable
 * invoice, or the app refused an invoice for the wrong amount. Everything else
 * — `PAYMENT_FAILED`, a timeout, anything unrecognised — says nothing about
 * whether sats moved, because "you still have your sats" is the claim that
 * talks someone into paying twice. An unanswered wallet never reaches here at
 * all: it is `indeterminate` and renders `?`.
 *
 * A keysend leg retried over LNURL carries `keysend: …; LNURL retry: …`. The
 * RETRY is the attempt that decided the leg (the keysend was retried only
 * because it provably sent nothing), so it is the half explained.
 */
export type PaymentErrorCode =
  | 'engine' | 'wallet_changed' | 'no_wallet' | 'relay_unreachable' | 'no_keysend' | 'bad_invoice_amount'
  | 'lnurl_refused' | 'lnurl_bad' | 'lnurl_silent' | 'balance' | 'budget' | 'wallet_cancelled'
  | 'not_allowed' | 'no_route' | 'timeout' | 'no_answer' | 'fee_cap' | 'other';

export interface PaymentErrorExplanation {
  /**
   * A fixed word for the cause, one per arm below. The bug report's payment
   * log files THIS, never `cause` or the raw text: those can quote a host, an
   * address or a recipient's own reason, and the log is a public issue.
   */
  code: PaymentErrorCode;
  /** One sentence: what went wrong, in the user's terms. */
  cause: string;
  /** What the user can do, when there is something. */
  action?: string;
  /** Whose side the fault is on. */
  whose: 'yours' | 'recipient' | 'unknown';
  /** True only when no payment request can have reached a wallet. */
  nothingSent: boolean;
}

/**
 * The wallet relay a failure says could not be reached, as a bare host — or
 * null when the failure is anything else.
 *
 * Deliberately NARROW: it matches the one message a WebSocket that never
 * opened produces ("Failed to connect to wss://…", thrown in the SDK's
 * `_checkConnected` ahead of any publish), and nothing merely mentioning a
 * connection. Two readers depend on that: `explainPaymentError` turns a match
 * into "nothing was sent", a money claim; and the boost modal turns one into
 * "cannot reach your wallet's relay" over the balance, so a match on a wallet
 * REFUSAL ("UNAUTHORIZED: connection not allowed to …") would tell someone
 * with a working wallet that it is offline. `…to connect to peer` is a
 * Lightning routing failure, not our relay, and must not match either.
 */
export function unreachableWalletRelay(raw: string | undefined): string | null {
  const m = (raw ?? '').match(/failed to connect to\s+(wss?:\/\/[^\s/;,)]+)/i);
  return m ? m[1]!.replace(/^wss?:\/\//i, '') : null;
}

/** The error of a leg's last attempt: `keysend: …; LNURL retry: …` holds two. */
function lastAttempt(raw: string | undefined): string {
  const full = (raw ?? '').trim();
  const retryAt = full.lastIndexOf('LNURL retry: ');
  return retryAt >= 0 ? full.slice(retryAt + 'LNURL retry: '.length) : full;
}

export function explainPaymentError(raw: string | undefined): PaymentErrorExplanation {
  const msg = lastAttempt(raw);
  const has = (re: RegExp) => re.test(msg);

  // First of all: the rest of this text is the recipient's own, and it can hold any words that the tests below look for.
  // No proof: a text of more than one line goes on to those tests. Who must KNOW that the address refused reads `noInvoice`.
  const refusal = msg.match(/LNURL callback failed(?: \(\d+\))?:?\s*(.*)$|LNURL service:\s*(.*)$/i);
  if (refusal) {
    const reason = (refusal[1] ?? refusal[2] ?? '').trim();
    // A bare status ("LNURL callback failed: 500") is not a reason worth quoting.
    const quoted = reason && !/^\d+$/.test(reason) ? ` ("${reason.slice(0, 160)}")` : '';
    return {
      code: 'lnurl_refused',
      cause: `The recipient's Lightning service would not create an invoice${quoted}.`,
      action: 'Only the recipient can fix this.',
      whose: 'recipient',
      nothingSent: true,
    };
  }
  if (has(/payment engine failed to load/i)) {
    return {
      code: 'engine',
      cause: 'The payment code did not load.',
      action: 'Reload the page, then boost again.',
      whose: 'unknown',
      nothingSent: true,
    };
  }
  // No advice to boost again: a new boost pays everyone, also those that this one paid.
  if (has(/the wallet changed before this was paid/i)) {
    return { code: 'wallet_changed', cause: 'The wallet changed before this was paid.', whose: 'yours', nothingSent: true };
  }
  if (has(/no payment provider available|no nwc uri configured|webln provider not found|spark wallet not initialized/i)) {
    return {
      code: 'no_wallet',
      cause: 'No wallet was ready to pay.',
      action: 'Connect a wallet, then boost again.',
      whose: 'yours',
      nothingSent: true,
    };
  }
  const host = unreachableWalletRelay(msg);
  if (host) {
    return {
      code: 'relay_unreachable',
      cause: `Could not reach your wallet's relay (${host}).`,
      action: 'Check that your wallet is online and your network allows it, reload the page, then boost again.',
      whose: 'yours',
      nothingSent: true,
    };
  }
  if (has(/does not support keysend/i)) {
    // Two throw sites say this, about two different wallets: `payKeysend`
    // ("Spark rail does not support keysend") and `weblnKeysend` ("This WebLN
    // wallet does not support keysend"). Name the one that refused — a WebLN
    // user told their SPARK wallet failed goes looking in the wrong place.
    const wallet = /\bspark\b/i.test(msg) ? 'Spark wallet' : /\bwebln\b/i.test(msg) ? 'WebLN wallet' : 'wallet';
    return {
      code: 'no_keysend',
      cause: `This recipient is a Lightning node, and your ${wallet} cannot pay a node directly (keysend).`,
      action: 'Pick a different wallet for this boost.',
      whose: 'yours',
      nothingSent: true,
    };
  }
  if (has(/amountless invoice|amount mismatch/i)) {
    return {
      code: 'bad_invoice_amount',
      cause: "The recipient's Lightning service sent an invoice for the wrong amount, so the app refused to pay it.",
      action: 'Only the recipient can fix this.',
      whose: 'recipient',
      nothingSent: true,
    };
  }
  if (has(/LNURL lookup|did not return JSON|not a payRequest|invalid lightning address|no invoice returned|returned no invoice|lnurl url must be https/i)) {
    return {
      code: 'lnurl_bad',
      cause: "The recipient's Lightning address did not answer correctly.",
      action: 'Only the recipient can fix this.',
      whose: 'recipient',
      nothingSent: true,
    };
  }
  // Spark's SDK asks for the fee and compares it with our cap before it picks a
  // single coin (`payLightningInvoice`), so this refusal moved nothing.
  if (has(/maxFeeSats does not cover/i)) {
    return {
      code: 'fee_cap',
      cause: 'The network fee for this payment is more than the app allows for its size.',
      action: 'Send a larger amount, or try again later.',
      whose: 'unknown',
      nothingSent: true,
    };
  }
  // From here on, nothing proves the sats stayed put.
  //
  // The answer to a payment that may have gone out was LOST. First of these arms,
  // because these texts also carry words the refusals below match: Spark's
  // "Failed to authenticate after unauthorized response" is its service losing the
  // session AFTER the swap took the sats, not a wallet saying no.
  // Spark's SDK throws its own AFTER the sats can have left for its service
  // (`payLightningInvoice`: the swap first, then the request to pay), NWC's throws
  // two for an answer it could not read, a relay socket that drops before its `OK`
  // ("failed to publish: … relay connection closed") had the request already, and a
  // browser's fetch error says only that no answer was read. A relay's own refusal
  // ("failed to publish: … blocked: …") is not one of these: it took nothing. `direct: …` is our own LNURL read (`lnurl-fetch.ts`):
  // there was no invoice yet, so no payment whose answer could be lost.
  if (has(/^direct: /)) {
    // `nothingSent` stays false: the boost window offers no RETRY for it, as before. That is a choice of its own.
    return { code: 'lnurl_silent', cause: "The recipient's Lightning address did not answer.", whose: 'unknown', nothingSent: false };
  }
  const unreadable = has(/failed to deserialize response|response from NWC failed validation/i);
  // Alby Hub ends its wait with "event subscription closed (node shutting down)": that payment goes on without it.
  // The last five are a wallet server's own words (Go, gRPC) for a connection to its node that broke in the middle.
  if (unreadable || has(/failed to (?:fetch|contact ssp|execute graphql query|initiate preimage swap|swap nodes for preimage|authenticate after|get challenge|verify challenge)|relay connection (?:closed|errored)|networkerror when|network error|deadline exceeded|load failed|node shutting down|context cancell?ed|connection reset|broken pipe|transport is closing|\bEOF\b/i)) {
    return {
      code: 'no_answer',
      cause: unreadable
        ? 'Your wallet sent an answer that this app could not read.'
        : 'The connection broke before your wallet confirmed this payment.',
      action: 'Check your wallet before you boost again.',
      whose: 'unknown',
      nothingSent: false,
    };
  }
  // The last one is Spark's (`selectLeavesAndExecute`), from before it asks anybody to pay the invoice. It can come
  // after a swap of its own coins, so it is no proof that no sats moved: `nothingSent` stays false.
  if (has(/insufficient|not enough (?:balance|funds)|exceeds available balance/i)) {
    return {
      code: 'balance',
      cause: 'Your wallet does not have enough sats for this payment.',
      action: 'Add sats to your wallet, or boost a smaller amount.',
      whose: 'yours',
      nothingSent: false,
    };
  }
  if (has(/quota|budget/i)) {
    return {
      code: 'budget',
      cause: "Your wallet connection's spending budget is used up.",
      action: 'Raise the budget in your wallet, or wait for it to renew.',
      whose: 'yours',
      nothingSent: false,
    };
  }
  if (has(/user (?:rejected|denied|cancell?ed)|rejected by (?:the )?user|cancell?ed by (?:the )?user/i)) {
    return { code: 'wallet_cancelled', cause: 'The payment was cancelled in your wallet.', whose: 'yours', nothingSent: false };
  }
  if (has(/\bNOT_IMPLEMENTED\b/)) {
    // A wallet that does not know the request at all: the usual answer to a
    // `pay_keysend` from a wallet with no keysend. No proof here, as for the
    // rest below: `nothingSent` stays false, so no leg becomes retryable.
    return {
      code: 'not_allowed',
      cause: 'Your wallet does not support this kind of payment.',
      action: 'Boost with a wallet that does, such as Alby Hub.',
      whose: 'yours',
      nothingSent: false,
    };
  }
  if (has(/unauthori[sz]ed|restricted|not implemented|not supported/i)) {
    return {
      code: 'not_allowed',
      cause: 'Your wallet connection is not allowed to make this kind of payment.',
      action: "Check the connection's permissions in your wallet.",
      whose: 'yours',
      nothingSent: false,
    };
  }
  // The second line is Alby Hub's: LDK's last word on a payment that it could not start, or could not finish.
  if (has(/no route|route not found|unable to find a (?:path|route)|could not find a route/i)
    || has(/failed to send the given payment\b(?! probe)|payment failed event: (?:RouteNotFound|RetriesExhausted)/i)) {
    return {
      code: 'no_route',
      cause: 'Your wallet could not find a payment route to this recipient.',
      action: 'Try again later, or boost a smaller amount.',
      whose: 'unknown',
      nothingSent: false,
    };
  }
  if (has(/timed? ?out/i)) {
    return {
      code: 'timeout',
      cause: 'Your wallet or its relay did not respond in time.',
      action: 'Check your wallet before you boost again.',
      whose: 'yours',
      nothingSent: false,
    };
  }
  return { code: 'other', cause: 'The payment did not go through.', whose: 'unknown', nothingSent: false };
}

/**
 * Which legs of a finished boost may be paid AGAIN — indices into `results`,
 * biggest share first (the order `sendBoost` pays in).
 *
 * The boost modal's "Retry failed" button pays exactly these and nothing else.
 * A leg qualifies only when `explainPaymentError` PROVES nothing left the
 * wallet (`nothingSent`, itself an allowlist): the wallet relay never
 * connected, no wallet was ready, the recipient's LNURL service produced no
 * usable invoice, or the app refused an invoice for the wrong amount. Every
 * other failure stays out, because paying it again may pay it twice:
 *
 *   - `ok` — paid.
 *   - `indeterminate` — the wallet was asked and never answered; it may have
 *     paid (invariant 11). Tested FIRST, ahead of any message, so a timeout
 *     whose text happens to read like a proven failure is still never retried —
 *     the same order `routingFailureProvesUnpaid` keeps.
 *   - `PAYMENT_FAILED`, a publish timeout, anything unrecognised — no proof.
 *   - a hole — the leg never settled, so there is nothing to judge.
 *   - `sats <= 0` — `payOne` reports that as ok without contacting anyone.
 *   - `nwcCheck` — the leg once went UNANSWERED, so its first payment may have
 *     gone through. It is paid again only under that same payment hash
 *     (`resendLeg`, once the wallet says it failed). This button pays under a
 *     FRESH hash, and a resend's own "nothing was sent" says nothing about the
 *     first attempt.
 *
 * A `stopped` leg qualifies by its FLAG, never by its text: CANCEL kept it from
 * starting, so no wallet was ever asked. The flag is set in one place
 * (`stoppedLeg`), so a library or LNURL message that happens to read the same
 * cannot make a leg retryable.
 */
/**
 * One leg as the bug report's payment log records it: what happened and a
 * fixed word for why — NEVER the amount, the recipient's name or address, or
 * the raw error text (which can quote a host or a recipient's own reason).
 * The log is filed into a public issue; see `lib/playback-log-line.ts`.
 */
export function legLogFields(r: BoostResult | undefined): { res: 'none' | 'ok' | 'stop' | 'unk' | 'fail'; why?: string } {
  if (!r) return { res: 'none' };
  if (r.ok) return { res: 'ok' };
  if (r.stopped) return { res: 'stop', why: 'cancelled' };
  if (r.indeterminate) return { res: 'unk', why: 'unanswered' };
  return { res: 'fail', why: explainPaymentError(r.error).code };
}

/**
 * Why a Spark SDK call failed, as a FIXED word (#304).
 *
 * The bug report's log carries this word, never the error's own text, for the
 * reason `legLogFields` gives: the log is filed into a public issue. The text
 * stays on the device (the console, and the wallet window).
 *
 * `network` is the one that matters. A browser that refuses a response under
 * CORS hides the reason from the page on purpose, so a CORS block and a dead
 * connection throw the same `TypeError` — Chromium "Failed to fetch", Firefox
 * "NetworkError when attempting to fetch resource.", WebKit "Load failed".
 * Firefox refuses flashnet's operator (`Access-Control-Allow-Headers: *` does not
 * cover `Authorization`), and that surfaced as a wallet that silently did not
 * open, or a balance of "—" with no cause anywhere.
 */
export type SparkErrorCode = 'network' | 'timeout' | 'auth' | 'other';

export function sparkErrorCode(message: string): SparkErrorCode {
  if (/failed to fetch|networkerror|load failed|network request failed|fetch failed|network error/i.test(message)) return 'network';
  if (/timed? ?out|deadline/i.test(message)) return 'timeout';
  if (/unauthenticated|authenticat|unauthori[sz]ed|permission denied/i.test(message)) return 'auth';
  return 'other';
}

/** What to tell the person about a Spark failure: the cause first, then what to do. */
export function sparkFailureCause(code: SparkErrorCode, isFirefox: boolean): string {
  switch (code) {
    case 'network':
      return isFirefox
        ? 'Spark could not reach one of its servers. Firefox blocks one of them, because of a setting on Spark\'s side (issue #304). Use another browser for this wallet, or connect a wallet with NWC.'
        : 'Spark could not reach one of its servers. Check your network and try again.';
    case 'timeout':
      return 'Spark did not answer in time. Check your network and try again.';
    case 'auth':
      return 'A Spark server refused the sign-in. Try again later.';
    default:
      return 'Spark reported an error. Try again later.';
  }
}

/** The error text on a leg CANCEL kept from starting. Display only — the
 *  `stopped` flag, not this text, is what `retryableLegs` reads. */
export const LEG_STOPPED_MSG = 'Cancelled before it was sent — nothing was sent.';

/** The result for a leg CANCEL kept from starting. The one place `stopped` is set. */
export function stoppedLeg(recipient: ValueRecipient, sats: number): BoostResult {
  return { recipient, sats, ok: false, stopped: true, error: LEG_STOPPED_MSG };
}

/** The error of a leg whose wallet was not the one of the press any more. `explainPaymentError` reads it. */
export const WALLET_CHANGED_MSG = 'The wallet changed before this was paid — nothing was sent.';

export function retryableLegs(results: readonly (BoostResult | undefined)[]): number[] {
  const out: number[] = [];
  results.forEach((r, i) => {
    if (!r || r.ok || r.indeterminate || r.nwcCheck || !(r.sats > 0)) return;
    if (r.stopped || explainPaymentError(r.error).nothingSent) out.push(i);
  });
  // Stable, biggest share first — `recipientOrder`'s rule, applied to the legs'
  // own sats because a retried leg's amount is fixed; it is not re-split.
  return out.sort((a, b) => results[b]!.sats - results[a]!.sats);
}

/**
 * A payee's name inside a sentence of ours. It is a string a feed wrote, so it
 * becomes one short line, and it loses the characters that turn the text after
 * it around: those could make "was not paid" read as something else.
 */
export function payeeLineName(r: ValueRecipient): string {
  const clean = (s: string) => s.replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').replace(/\s+/g, ' ').trim();
  const name = clean(r.name ?? '') || clean(recipientAddress(r));
  return name.length > 40 ? `${name.slice(0, 39).trimEnd()}…` : name;
}

/**
 * May this leg have paid although nothing says so? `?` is the state for it, and
 * it is narrow on purpose (invariant 11: one error class, on NWC). A timeout or a
 * broken connection that arrives as a plain failure proves as little: the relay
 * took the request and sent no OK in time, or Spark lost its service after the
 * sats left. The reason under the list says "Check your wallet before you boost
 * again", so the line above it may not say "not paid". Words only: a retry asks
 * `retryableLegs`.
 */
function mayHavePaid(r: BoostResult): boolean {
  if (r.ok || r.stopped) return false;
  const { code } = explainPaymentError(r.error);
  return !!r.indeterminate || code === 'timeout' || code === 'no_answer';
}

/**
 * May a streaming settle that confirmed no leg have paid one? Its sats then stay
 * debited (`failedRunIsRefundable`): put back, the timer sends them again.
 *
 * The error text is read on EVERY rail, as it is for a boost's outcome line. The
 * flag `indeterminate` covers one NWC class. Spark and WebLN have no such state,
 * and an NWC publish with no OK in time does not say that the wallet never got the
 * request: the relay may have passed it on.
 */
export function settleMayHavePaid(results: readonly BoostResult[]): boolean {
  return results.some(mayHavePaid);
}

/** The most a Spark payment may pay in network fees: a boost's own cap. */
export const SPARK_MAX_FEE_SATS = 100;
/** The least a cap may be. The stamp's cap too (`STAMP_MAX_FEE_SATS`). */
const SPARK_MIN_FEE_CAP_SATS = 10;

/**
 * The network-fee cap for one Spark leg.
 *
 * A boost has a person in front of it and keeps the flat cap. A STREAMING leg
 * has nobody, and it is often a few sats: a flat 100 let each one cost many
 * times what it paid, every settle. Its cap is a tenth of the leg, never under
 * 10, so that a small leg can still find a route, and never over the boost's.
 */
export function sparkFeeCap(sats: number, unattended: boolean): number {
  if (!unattended) return SPARK_MAX_FEE_SATS;
  return Math.min(SPARK_MAX_FEE_SATS, Math.max(SPARK_MIN_FEE_CAP_SATS, Math.ceil(sats / 10)));
}

/** What a boost whose sats did not all arrive says about itself: `boostOutcome`. */
export interface BoostOutcome {
  /** Sats on legs that are `ok`. Confirmed only: an unanswered leg is not in it. */
  paidSats: number;
  /** The sats the person typed, as sent. */
  totalSats: number;
  /** Every leg of theirs failed or was cancelled. */
  unpaid: string[];
  /** Paid on one leg and not on another: the show's share, once per track. */
  partly: string[];
  /** No answer came in time (`mayHavePaid`), so nobody may say "not paid". */
  unconfirmed: string[];
}

/**
 * Who a finished boost did not reach, for the line at the top of the boost
 * window, or null when every leg paid. Each list is biggest amount first.
 *
 * Asked of the LEGS, never of `paidSats < totalSats`: a payee the split could
 * not give a whole sat (`payableLeg`) is in no leg, and a boost whose legs are
 * all ✓ has nothing to report.
 *
 * Three lists, because three things are true. A leg with no answer may have paid
 * (`mayHavePaid`), so its name never goes under "not paid", even when another
 * leg of the same name failed. And one name can be paid and not paid in one
 * boost: BOOST ALL pays the show once per track.
 */
export function boostOutcome(results: readonly BoostResult[], totalSats: number): BoostOutcome | null {
  if (results.every((r) => r.ok)) return null;
  const byName = new Map<string, { ok: boolean; bad: boolean; unknown: boolean; sats: number }>();
  let paidSats = 0;
  for (const r of results) {
    const name = payeeLineName(r.recipient);
    const e = byName.get(name) ?? { ok: false, bad: false, unknown: false, sats: 0 };
    if (r.ok) {
      e.ok = true;
      paidSats += r.sats;
    } else {
      if (mayHavePaid(r)) e.unknown = true;
      else e.bad = true;
      e.sats += r.sats;
    }
    byName.set(name, e);
  }
  const out: BoostOutcome = { paidSats, totalSats, unpaid: [], partly: [], unconfirmed: [] };
  for (const [name, e] of [...byName].sort((a, b) => b[1].sats - a[1].sats)) {
    if (e.unknown) out.unconfirmed.push(name);
    else if (e.bad) (e.ok ? out.partly : out.unpaid).push(name);
  }
  return out;
}

const satsText = (n: number) => n.toLocaleString('en-US');

/**
 * The sats half: "20 of 420 sats paid". With an unconfirmed leg the figure is a
 * floor, not the total, and "paid" alone would call the rest unpaid.
 */
export function boostOutcomeSats(o: BoostOutcome): string {
  return `${satsText(o.paidSats)} of ${satsText(o.totalSats)} sats ${o.unconfirmed.length ? 'confirmed as paid' : 'paid'}`;
}

/** "A", "A and B", "A · B · C", and past four names "A · B · C and 5 more". The
 *  dots, because a payee's name carries commas of its own ("Mutton, Mead & Music"). */
function nameList(names: readonly string[]): string {
  if (names.length <= 2) return names.join(' and ');
  if (names.length <= 4) return names.join(' · ');
  return `${names.slice(0, 3).join(' · ')} and ${names.length - 3} more`;
}

/** The whole line. Why each one was not paid stays where it was, beside the legs. */
export function boostOutcomeText(o: BoostOutcome): string {
  const be = (names: readonly string[], one: string, many: string) => (names.length === 1 ? one : many);
  return [
    `${boostOutcomeSats(o)}.`,
    o.unpaid.length && `${nameList(o.unpaid)} ${be(o.unpaid, 'was', 'were')} not paid.`,
    o.partly.length && `${nameList(o.partly)} ${be(o.partly, 'was', 'were')} paid only in part.`,
    o.unconfirmed.length && `${nameList(o.unconfirmed)} ${be(o.unconfirmed, 'is', 'are')} unconfirmed: look below before you boost again.`,
  ].filter(Boolean).join(' ');
}

// ── A streamed payment that reached some of its receivers ──────────────────

/** The sats that surely arrived. The log "Streamed so far", the meter and the public record (kind 3369) all count
 *  these, so the three say one number. */
export function paidSats(results: readonly BoostResult[]): number {
  return results.reduce((n, r) => (r.ok && r.sats > 0 ? n + r.sats : n), 0);
}

/** A node's last word on a payment that is over: LDK's event (Alby Hub), and LND's one reason that is final. LND's
 *  `FAILURE_REASON_ERROR`, `…_TIMEOUT` and `…_NONE` are not (`routingFailureProvesUnpaid`, lib/v4v/nwc-errors.ts). */
const PAYMENT_OVER = /payment failed event: |\bFAILURE_REASON_NO_ROUTE\b/i;

/**
 * Did this leg surely not arrive? One that may have paid (`mayHavePaid`) did not: the same line that
 * `settleMayHavePaid` draws for a run that paid nobody.
 *
 * `exact` is for alpha, where a press pays the share again. There an error that this app does not know is no proof
 * that nothing was paid, and "no invoice" is one, whatever words came with it.
 */
function surelyMissed(r: BoostResult, exact: boolean): boolean {
  if (exact && r.noInvoice) return true;
  if (mayHavePaid(r)) return false;
  return !exact || explainPaymentError(r.error).code !== 'other' || PAYMENT_OVER.test(lastAttempt(r.error));
}

/** The legs that did not arrive (`surelyMissed`). */
export function missedLegs(results: readonly BoostResult[], exact = false): BoostResult[] {
  return results.filter((r) => !r.ok && r.sats > 0 && surelyMissed(r, exact));
}

const satsNoun = (n: number) => `${satsText(n)} ${n === 1 ? 'sat' : 'sats'}`;

/** "3 sats did not reach Ada", with one name for each receiver, biggest amount first. */
function legsText(legs: readonly BoostResult[], say: (sats: string, names: string) => string): string {
  const byName = new Map<string, number>();
  for (const r of legs) byName.set(payeeLineName(r.recipient), (byName.get(payeeLineName(r.recipient)) ?? 0) + r.sats);
  const names = [...byName].sort((a, b) => b[1] - a[1]).map(([name]) => name);
  return say(satsNoun(legs.reduce((n, r) => n + r.sats, 0)), nameList(names));
}

const unansweredText = (results: readonly BoostResult[], exact: boolean): string | null => {
  const legs = results.filter((r) => !r.ok && r.sats > 0 && !surelyMissed(r, exact));
  const why = legs.every(mayHavePaid) ? 'no answer came' : 'no clear answer came';
  return legs.length ? legsText(legs, (sats, names) => `${sats} to ${names} may or may not have arrived (${why})`) : null;
};

/** What a payment did not deliver, as one line, or null. Each leg that gave no answer has words of its own:
 *  nobody knows whether it arrived. */
export function missedText(results: readonly BoostResult[], exact = false): string | null {
  const missed = missedLegs(results, exact);
  return [missed.length && legsText(missed, (sats, names) => `${sats} did not reach ${names}`), unansweredText(results, exact)].filter(Boolean).join('; ') || null;
}

/** Why a share did not arrive, in a few words. A dead node and an address that is silent for a while are the two
 *  that a listener sees most, and only the second can get better by itself. */
const MISSED_WHY: Record<PaymentErrorCode, string> = {
  no_route: 'no route to this wallet',
  lnurl_silent: 'the address does not answer',
  lnurl_bad: 'the address does not answer',
  lnurl_refused: 'the address gave no invoice',
  bad_invoice_amount: 'the address sent a wrong invoice',
  no_keysend: 'your wallet cannot pay a Lightning node',
  balance: 'not enough sats in your wallet',
  budget: "your wallet's budget was used up",
  not_allowed: 'your wallet did not allow it',
  wallet_cancelled: 'cancelled in your wallet',
  fee_cap: 'the network fee was too high',
  relay_unreachable: 'your wallet could not be reached',
  no_wallet: 'no wallet was connected',
  wallet_changed: 'the wallet changed',
  engine: 'the payment code did not load',
  timeout: 'no answer came',
  no_answer: 'no answer came',
  other: 'the payment failed',
};
export function missedWhy(code: string): string {
  return (MISSED_WHY as Record<string, string | undefined>)[code] ?? MISSED_WHY.other;
}

/** Why a share did not arrive, as the word that the list keeps. With no invoice it is a word about the address,
 *  never one about our wallet: the recipient's own text can read as both. */
export function missedCode(r: BoostResult): PaymentErrorCode {
  const { code } = explainPaymentError(r.error);
  return r.noInvoice && !['lnurl_bad', 'lnurl_silent', 'bad_invoice_amount'].includes(code) ? 'lnurl_refused' : code;
}

/** What one press on "Try all again once" came to. `more`: a share was not sent and stays, so "all" is not true. */
export function triedAgainText(results: readonly BoostResult[], more = false): string {
  const total = results.reduce((n, r) => n + r.sats, 0);
  const paid = paidSats(results);
  const byWhy = new Map<string, BoostResult[]>();
  for (const r of missedLegs(results, true)) {
    const why = missedWhy(missedCode(r));
    byWhy.set(why, [...(byWhy.get(why) ?? []), r]);
  }
  const unanswered = unansweredText(results, true);
  return [
    paid === total ? `Sent ${more ? '' : 'all '}${satsNoun(total)}.` : `Sent ${satsText(paid)} of ${satsNoun(total)}.`,
    ...[...byWhy].map(([why, legs]) => `${legsText(legs, (sats, names) => `${sats} did not reach ${names}`)}: ${why}.`),
    unanswered && `${unanswered}.`,
  ].filter(Boolean).join(' ');
}

/**
 * The receiver `was`, as its feed names it today: a share that did not arrive can be late because the address
 * changed. **Never somebody else.** It counts as the same one when its address is gone from the block and ONE
 * receiver there has its name. `alone` = no other receiver of that first payment had the name; without that, or
 * with no such one, it stays as it was.
 */
export function payeeToday(was: ValueRecipient, block: readonly ValueRecipient[], alone: boolean): ValueRecipient {
  const id = payeeId(was);
  if (!alone || block.some((r) => payeeId(r) === id)) return was;
  const name = payeeNameKey(was);
  const same = name ? block.filter((r) => payeeNameKey(r) === name) : [];
  return same.length === 1 && payeeWeight(same[0]!) > 0 ? { ...same[0]!, split: was.split } : was;
}
/** A receiver's own name, to compare. Empty: it has none. */
export function payeeNameKey(r: Pick<ValueRecipient, 'name'>): string {
  return String(r.name ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
}

/**
 * Does the boost window close by itself? Only when something was paid and nobody
 * was missed (`boostOutcome` is null). `stayOpen`: the person is looking at the
 * answer about one leg. It was "any leg paid, and none to retry or to ask about",
 * which closed over every leg that had failed for good.
 */
export function boostClosesItself(anyPaid: boolean, outcome: BoostOutcome | null, stayOpen = false): boolean {
  return anyPaid && !outcome && !stayOpen;
}

/**
 * Do the confetti and the sound fire? When at least half of the typed sats are
 * confirmed as paid. They say "it worked", and 20 of 420 sats is not that: a
 * sender who heard the chime closed the window sure that all of it arrived.
 * One small leg that fails (a 5% app fee) does not take the party away from a
 * boost that worked.
 */
export function boostCelebrates(paidSats: number, totalSats: number): boolean {
  return paidSats > 0 && paidSats * 2 >= totalSats;
}

/**
 * Can only keysend pay this payee? One with no `@` in its address is a node
 * pubkey. The test is the ADDRESS, never the feed's `type`: a feed can label a
 * bare pubkey `lnaddress`, and that leg fails on every wallet, and many label a
 * Lightning address `node`, which every wallet can pay.
 */
export function needsKeysend(r: Pick<ValueRecipient, 'address'>): boolean {
  return !r.address.includes('@');
}

/**
 * What a wallet with no keysend cannot pay in this boost, or null when it can
 * pay all of it. Information before the press, never a gate.
 */
export function noKeysendGap(legs: readonly Pick<PayableLeg, 'recipients' | 'splits'>[]): { sats: number; names: string[] } | null {
  const byName = new Map<string, number>();
  for (const leg of legs) {
    leg.recipients.forEach((r, i) => {
      if (!needsKeysend(r)) return;
      const name = payeeLineName(r);
      byName.set(name, (byName.get(name) ?? 0) + leg.splits[i]);
    });
  }
  if (byName.size === 0) return null;
  const rows = [...byName].sort((a, b) => b[1] - a[1]);
  return { sats: rows.reduce((sum, [, n]) => sum + n, 0), names: rows.map(([name]) => name) };
}

/** The line for it: "This wallet can pay 20 of 420 sats. …" */
export function noKeysendText(gap: { sats: number; names: string[] }, totalSats: number): string {
  return `This wallet can pay ${satsText(totalSats - gap.sats)} of ${satsText(totalSats)} sats. It has no keysend, so it cannot pay ${nameList(gap.names)}.`;
}

/**
 * Did an LNURL-pay callback REFUSE, whatever status it chose to say so with?
 *
 * LUD-06 specifies the BODY, not the status, so a refusal arrives as a 200
 * carrying `{status:"ERROR", reason}` at least as often as it arrives as a 4xx.
 * `!res.ok` alone therefore misses half of them — and missing one is not a
 * cosmetic error: it skips the comment-length retry below, so a leg that a
 * shorter comment would have paid dies instead, reporting "No invoice returned
 * from LNURL callback" with the reason the service gave thrown away.
 *
 * `sendZap` consolidated this and `fetchLnInvoice` did not, which is exactly
 * the drift a second copy produces. One predicate, both call sites.
 *
 * A 2xx with no `pr` and something that reads as a reason counts as a refusal
 * too: an invoice is the only successful answer this callback has.
 */
export function lnurlCallbackRefused(status: number, body: string): boolean {
  if (status < 200 || status >= 300) return true;
  let data: Record<string, unknown> | null = null;
  try {
    const parsed: unknown = JSON.parse(body);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      data = parsed as Record<string, unknown>;
    }
  } catch { /* non-JSON body: not an invoice either way */ }
  if (data?.status === 'ERROR') return true;
  return !!lnurlErrorReason(body) && !data?.pr;
}

/**
 * A refusal that was about COMMENT LENGTH, and what to retry with.
 *
 * Three answers, not two. `null` is "do not retry" — every refusal that is
 * about anything else. `{ comment }` is a shorter comment that keeps as much
 * metadata as the stated limit holds. `{ comment: undefined }` is ASK AGAIN
 * WITH NO COMMENT AT ALL, which is what the caller must do when the refusal is
 * about length and nothing shorter can be built.
 *
 * THE THIRD ANSWER IS A MONEY FIX AND IT COSTS METADATA ON PURPOSE. Measured
 * 2026-09-16 on a live Nostr stream zap to `pearlwolf53@breez.tips`: the
 * descriptor alone was 91 characters, the service advertised room for it and
 * then refused with "Length 91 exceeds limit 90", and the boost carried no
 * typed message. `buildLnurlComment` at 90 can only drop a descriptor it
 * cannot fit whole, so there was nothing shorter to offer — and returning
 * `null` there failed the whole zap over a comment the payment never needed.
 * The sats stayed in the wallet. Paying with no comment loses the descriptor;
 * refusing to pay loses the payment, and only one of those is what the user
 * pressed the button for.
 *
 * So the loop guard moved rather than went away. A comment that is not shorter
 * than the rejected one is still never sent again — it is now answered with
 * the drop instead of with a failure, and a comment-less ask is a DIFFERENT
 * request, so it still cannot loop.
 *
 * THE CALLER MUST SAY WHAT IT DROPPED. The comment is the whole metadata
 * channel on an LNURL leg, so a silent drop is a boost that arrives looking
 * like an anonymous payment with nothing anywhere explaining why. Both call
 * sites log it; `boostbox.ts`'s `noDesc` is the same sentence for the same
 * loss arriving from the other side.
 *
 * WHY A RETRY IS SAFE HERE, AND WHY THAT DOES NOT GENERALISE. The service
 * refused before it minted anything, so no sats moved; asking again mints a
 * BOLT11 that expires unpaid. That is the same narrow licence `lnurlFetch`
 * already relies on, and it is licence to re-ask for an INVOICE — never to
 * re-attempt a payment. Nothing downstream of this inherits it.
 *
 * WHY THE DESCRIPTOR IS WHAT SURVIVES. `commentAllowed` is a service's own
 * advertisement and services under-enforce it: measured 2026-09-11, an Alby
 * address advertised `commentAllowed: 255` and refused 105 characters with
 * "length 105 exceeds limit 90". Failing the leg there sends nothing at all.
 * Retrying with the prose dropped sends the sats AND keeps the machine-readable
 * half, because the prose is a SECOND copy — the full untruncated message is
 * already parked in the BoostBox record, and the descriptor is the URL that
 * points at it. Drop the descriptor instead and that record is orphaned: the
 * bytes exist and nothing reaches them.
 */
export function lnurlCommentRetry(
  args: { desc?: string; message?: string },
  reason: string | undefined,
  sentComment: string,
): { comment: string | undefined } | null {
  if (!sentComment || !reason) return null;
  const r = reason.toLowerCase();
  // Narrow on purpose. The retry costs a round trip, and a refusal this does
  // not understand ends in the same failure either way — so a loose predicate
  // would double every leg of a wallet that is simply down.
  const aboutLength =
    /\blength\s+\d+\s+exceeds\s+limit\s+\d+/.test(r) ||
    (r.includes('comment') &&
      (r.includes('too long') ||
        r.includes('exceeds') ||
        r.includes('length') ||
        r.includes('max')));
  if (!aboutLength) return null;

  // Services state the limit they enforced, and they word it however they like.
  // Read it by ARITHMETIC rather than by phrasing, on two rules that between
  // them need no knowledge of any service's sentence.
  //
  // SMALLEST, not largest. A message that names two numbers names what you
  // sent and what it allows, and what it allows is the smaller — "length 105
  // exceeds limit 90" is 90. Taking the smallest can only under-fill, and an
  // under-filled comment still carries the descriptor whole; taking the
  // largest picks the length that was just refused and earns a second refusal.
  //
  // And a floor, because not every number in a sentence is a limit. Real
  // `commentAllowed` values run 32, 64, 140, 150, 200, 255, 500; anything
  // under 20 is an error code or an ordinal that would otherwise shrink the
  // comment to nothing. Below the floor we prefer the descriptor alone.
  const MIN_PLAUSIBLE_LIMIT = 20;
  let budget = 0;
  for (const m of r.matchAll(/\d+/g)) {
    const n = Number(m[0]);
    if (n >= MIN_PLAUSIBLE_LIMIT && n < sentComment.length && (budget === 0 || n < budget)) {
      budget = n;
    }
  }

  const comment = budget > 0
    ? buildLnurlComment(args, budget)
    : descriptorOnly(args.desc?.trim() || undefined);

  // Two states where there is no shorter comment to offer, and they get the
  // same answer: ask again carrying none.
  //
  // Nothing left to build — the descriptor does not fit the stated limit and
  // there is no prose to fall back to. That is the measured case above.
  //
  // And a comment that is not SHORTER than the rejected one, which sent again
  // is a guaranteed second refusal.
  //
  // Neither is a reason to abandon the payment. It is the reason to abandon
  // the COMMENT — see the note above, and say so at the call site.
  if (!comment || comment.length >= sentComment.length) return { comment: undefined };
  return { comment };
}

// A recipient's payment destination, shortened for display: an lnaddress verbatim
// (it's already human-readable and the whole point is that you can read it), a
// keysend node pubkey elided in the middle (66 hex chars never fits a modal row,
// and the head/tail is what people actually compare against). Every surface that
// shows a value split renders this, so the elision stays identical across them.
export function recipientAddress(r: Pick<ValueRecipient, 'type' | 'address'>): string {
  // isLnAddressRecipient, not `type === 'lnaddress'`, for the same reason
  // payOne uses it: a feed that mislabels an @-address as "node" would
  // otherwise get it elided into `someone…ntain.fm` on one screen and printed
  // verbatim on another, which is the drift this helper exists to prevent.
  return elideAddress(r.address, isLnAddressRecipient(r));
}

/**
 * The elision itself, for callers that hold an address WITHOUT its recipient.
 *
 * `StoredBoost.legs` is the one — a leg records `recipient` as a bare string
 * with no `type`, so `<BoostCard>` can't call `recipientAddress` and grew its
 * own `shortAddr` instead: `6…4` against this function's `8…8`, and
 * `.includes('@')` against `isLnAddressRecipient`. The result was that
 * <SplitsPreview> showed a pubkey as `03ae9f2b…41d4f2a1` while the permanent
 * history card for THAT SAME PAYMENT showed `03ae9f…f2a1`. Someone checking
 * where their sats went saw two different strings for one recipient.
 *
 * CLAUDE.md names this exact failure for a copy that used to live in
 * lists.tsx. One elision, one place — pass `isLnAddress` when you know it.
 */
export function elideAddress(address: string, isLnAddress = address.includes('@')): string {
  if (isLnAddress || address.length <= 20) return address;
  return `${address.slice(0, 8)}…${address.slice(-8)}`;
}

/**
 * Which rail does an open boost modal use after a wallet event?
 *
 * The modal's rail is the USER's choice (the rail picker). A wallet event is
 * not a reason to undo it: `weblnPayInvoice`/`weblnKeysend` notify their
 * subscribers after EVERY settled payment, so re-picking on each event reset a
 * user who chose WebLN back to the default after the first leg. `go()` kept
 * paying later legs on its closure's rail while the picker, the balance chip,
 * RETRY and the stamp read the new one, so a retry paid from a wallet that was
 * not chosen for this boost. Keep the current rail while it is still offered;
 * fall back to `picked` (the default) only when it is gone, or none was chosen.
 */
export function railAfterWalletChange<R extends string>(
  current: R | null,
  available: readonly R[],
  picked: R | null,
): R | null {
  return current !== null && available.includes(current) ? current : picked;
}

/**
 * Which rail pays when the caller names none: `pickRail()` (lib/v4v/boost.ts)
 * reads the wallet facts and asks this. That is every streaming settle and
 * note zap, and the rail each boost modal opens on.
 *
 * The stored preference wins while its rail is ready, then NWC > Spark >
 * WebLN. WebLN is ready only when the person PICKED it on this device
 * (`isWeblnChosen()`: the stored `bmb:webln_picked`, written by a press on
 * WebLN, and the extension is here). Chad, 2026-12-17: "they should just pick
 * what wallet they want. And then we honor that. We shouldn't be trying to
 * auto connect. WebLN." A pick lasts across reloads until another wallet is
 * connected or WebLN is disconnected.
 *
 * Two older rules are gone. Until 2026-12-17 the last line took a merely
 * PRESENT extension, so an extension the person never chose paid (and asked
 * for permission boxes on its own). And a `webln` preference counted only
 * while WebLN was enabled in this page load, so a reload forgot the pick.
 * `railPref` itself is no pick: every payment writes it, and the Nostr
 * settings backup brings it from other devices. Pinned by
 * `npm run check:nwcerror`; the wiring by `npm run e2e:weblnrail`.
 */
export function railWhenUnnamed(
  pref: 'nwc' | 'spark' | 'webln' | null,
  ready: { nwc: boolean; spark: boolean; weblnChosen: boolean },
): 'nwc' | 'spark' | 'webln' | null {
  if (pref === 'nwc' && ready.nwc) return 'nwc';
  if (pref === 'spark' && ready.spark) return 'spark';
  if (pref === 'webln' && ready.weblnChosen) return 'webln';
  if (ready.nwc) return 'nwc';
  if (ready.spark) return 'spark';
  if (ready.weblnChosen) return 'webln';
  return null;
}

/**
 * A wallet's or relay's own error text, safe to put on screen and in the
 * console beside an NWC connection string the user pasted (security review
 * 2026-12-15, L7). Every copy of the string `uri` is cut out, then every
 * 64-hex run (the connection's secret, on its own or in a URL), then anything
 * that still starts like a connection string. Bounded, since a wallet can say
 * anything at any length. The SDK's own parse failure never reaches this:
 * `nwcValidate` answers that one in fixed words.
 */
export function withoutNwcSecret(text: string, uri: string): string {
  let out = String(text);
  const u = uri.trim();
  if (u.length >= 8) out = out.split(u).join('…');
  out = out.replace(/[0-9a-f]{64}/gi, '…');
  out = out.replace(/nostr\+walletconnect:\S*/gi, '…');
  return out.length > 300 ? `${out.slice(0, 300)}…` : out;
}

/**
 * Does a NIP-47 answer belong to the wallet that is connected NOW?
 *
 * A `get_info` is asked on one connection string and answered later. The user
 * can paste a second string meanwhile, or validate a candidate they then
 * cancel; the answer must not land on the other wallet. A wallet's method list
 * decides whether `railCanKeysend` sends a leg by keysend, so wallet A's list
 * under wallet B sends keysends to a wallet that cannot make one. Both sides
 * must be present and equal: an absent URI is no wallet.
 */
export function answerIsForConnectedWallet(
  answeredFor: string | null | undefined,
  connected: string | null | undefined,
): boolean {
  return !!answeredFor && answeredFor === connected;
}

/**
 * Display order for a value split: biggest share first.
 *
 * Feed order is authoring order, which buries the lede — a block can list three
 * 0.5% housekeeping payees above the artist taking 98%, so the row that answers
 * "who is this actually paying?" is the one you have to hunt for. Sorting by
 * weight puts it first everywhere a split is shown.
 *
 * Returns INDICES, not recipients, because `<SplitsPreview>` reads `splits[i]`
 * and `results[i]` positionally — handing back a reordered array of recipients
 * would silently pair each row with someone else's sats and someone else's
 * ✓/✗. Ties keep feed order (the sort is stable), so equal-weight payees don't
 * shuffle between renders.
 *
 * This is no longer display-only: `sendBoost` traverses by it, so it decides
 * which artist is paid before a rail has a chance to die, and `storedBoostLegs`
 * below writes the permanent history record by it. The stability guarantee is
 * therefore a payment-determinism guarantee too.
 */
export function recipientOrder(recipients: readonly Pick<ValueRecipient, 'split'>[]): number[] {
  const weight = (i: number) => Math.max(0, recipients[i]?.split ?? 0);
  return recipients.map((_, i) => i).sort((a, b) => weight(b) - weight(a));
}

/**
 * The guids a feed's `<item>`s carry, when that list can vouch for the WHOLE
 * feed — else `null`, which means "this read proves nothing about what the feed
 * does not list".
 *
 * `itemGuids` is every `<item>` the scan reached, in document order, with a
 * missing `<guid>` as `null`/`undefined`. Three reads cannot vouch:
 *
 *   - an item with no `<guid>`. Podcast Index names such a row by its file URL
 *     (Able Kirby's feed, PI 4374133), so the row is listed under a name this
 *     set would not hold;
 *   - a scan that stopped at `MAX_RSS_ITEMS` (`capped`), which never saw the rest;
 *   - a read that found no item at all. An error page answers 200 and parses,
 *     and "the artist removed every track" is not a claim one read should make.
 *
 * Pinned by `check:trackorder`.
 */
export function listedTrackGuids(
  itemGuids: readonly (string | null | undefined)[],
  capped: boolean,
): ReadonlySet<string> | null {
  if (capped || itemGuids.length === 0) return null;
  const out = new Set<string>();
  for (const g of itemGuids) {
    if (!g) return null;
    out.add(g);
  }
  return out;
}

/**
 * A MUSIC album's Podcast Index rows, less every row its feed no longer lists.
 *
 * Podcast Index keeps a row after the publisher removes the item, and keeps the
 * old one when a track is replaced under a new guid. Measured 2026-11-22: "Tinderbox"
 * (PI 6422170) played a replaced "Analysis Paralysis" FIRST, an older recording,
 * because that row carries no `<podcast:episode>` and `episode ?? 0` sorts it to
 * the front; "Live at Rockpile" (7612000) listed 15 rows for 8 tracks. Seven of
 * 154 music feeds surveyed carried such rows. The album's own feed is the
 * authority for which tracks exist, as it already is for who gets paid.
 *
 * This is the MUSIC half; `/api/feed` calls `onlyListedEpisodes`, which adds the
 * podcast half with two more guards. `listed` is `listedTrackGuids`' answer;
 * `null` keeps every row. A row with no guid cannot be judged and stays.
 *
 * Pinned by `check:trackorder`.
 */
export function onlyListedTracks<T extends { guid?: string | null }>(
  rows: T[],
  listed: ReadonlySet<string> | null,
  isMusic: boolean,
): T[] {
  if (!isMusic || !listed) return rows;
  return rows.filter((r) => !r.guid || listed.has(r.guid));
}

/**
 * A show's Podcast Index rows, less the rows its own feed no longer lists —
 * the album rule (`onlyListedTracks`) for music, and for every other feed the
 * same rule under two more guards.
 *
 * Podcast Index keeps an episode after the publisher deletes it. Reported by
 * Chad on 2026-11-23: "The OnlyBoosts Social Hour" (PI 8125803) showed
 * "OB-000 Practice Run (Draft, Do Not Publish)" a day after Podhome removed it,
 * beside the one episode the feed lists; a pubnotify did not clear it. A survey
 * the same day of 77 podcast feeds whose read vouches for its list found 38
 * with such rows: 169 inside the feed's own date range (deleted trailers,
 * drafts such as "tmpgggoyo", episodes re-published under a new guid) and 40
 * older than the oldest listed item. Those 40 are the archive a feed trimmed to
 * its newest N, and they go too, as Chad asked and as podcastindex.org's own
 * page does (it asks for `max=episodeCount`, the feed's item count). Podcast
 * Index keeps little such archive in any case: No Agenda's feed lists 250 and
 * PI holds 250. The outlier, NPR News Now (PI 55810, 1000 rows for a feed of 4
 * hourly items), keeps every row: PI lags that feed by hours, so none of its
 * rows is listed and the second guard below applies.
 *
 * The two podcast guards are each a way the rule would hide a real episode:
 *
 *   - **A row NEWER than the newest row the read lists stays.** The read can be
 *     60 s old (10 min when the publisher is down: `fetchFeedXml`), and Podcast
 *     Index can crawl an episode inside that window. A podcast's catch-up is
 *     date-bounded (`rssCatchUpAfter`), so nothing would put it back. Only a
 *     deletion of the newest episode waits for the next one.
 *   - **A read that shares no guid with Podcast Index hides nothing** — it falls
 *     out of the first guard, since there is no newest listed row. A host that
 *     re-issued every guid, or a "this show moved" placeholder answering 200,
 *     would otherwise empty the page.
 *
 * A row with no `datePublished` cannot be placed against the read and stays.
 *
 * Pinned by `check:trackorder`.
 */
export function onlyListedEpisodes<T extends { guid?: string | null; datePublished?: number }>(
  rows: T[],
  listed: ReadonlySet<string> | null,
  isMusic: boolean,
): T[] {
  if (!listed) return rows;
  if (isMusic) return onlyListedTracks(rows, listed, true);
  let newestListed = -Infinity;
  for (const r of rows) {
    if (r.guid && listed.has(r.guid) && typeof r.datePublished === 'number') {
      newestListed = Math.max(newestListed, r.datePublished);
    }
  }
  return rows.filter((r) => !r.guid
    || listed.has(r.guid)
    || typeof r.datePublished !== 'number'
    || r.datePublished > newestListed);
}

/**
 * Whether Podcast Index's per-feed ceiling cut the list `/api/feed` serves —
 * half of its `truncated` flag, the half the client words as "Older episodes
 * exist, but this feed is longer than the app can load in one go".
 *
 * Hitting the ceiling used to be enough, read as truncation on purpose (a feed
 * of exactly `PI_EPISODE_MAX` items over-reports by a sentence). Once
 * `onlyListedEpisodes` hides what the feed no longer lists, that sentence can
 * be false: NPR News Now's Podcast Index copy holds 1000 rows for a feed of 4,
 * and in an hour when PI has crawled one of the 4, the rest go and the page
 * lists the feed's 4 items under "Older episodes exist". So when the read
 * vouches for the whole list (`listed` non-null) and every guid it lists was
 * served, nothing the feed holds is missing and the ceiling cut nothing. An
 * unread feed (`null`) keeps the old answer.
 *
 * Pinned by `check:trackorder`.
 */
export function piCeilingCutList(
  piRowCount: number,
  ceiling: number,
  listed: ReadonlySet<string> | null,
  served: ReadonlySet<string>,
): boolean {
  if (piRowCount < ceiling) return false;
  if (!listed) return true;
  for (const g of listed) if (!served.has(g)) return true;
  return false;
}

/**
 * The `datePublished` after which `/api/feed` appends RSS items Podcast Index
 * did not return (`getRssEpisodesNewerThan`).
 *
 * Normally Podcast Index's newest row: past it, a missing item means "not
 * crawled yet", and an older one is PI's decision or its 1000-row ceiling
 * (docs/feeds.md). For a music album whose read vouches for the whole list
 * (`listedTrackGuids` non-null) it is 0, because `onlyListedTracks` just dropped
 * every unlisted row: a track replaced under a new guid that Podcast Index has
 * not crawled would otherwise vanish, where it used to show as the old copy. An
 * album's rows are ordered by track number, so appending an older item reorders
 * nothing the way it would an archive show. A podcast keeps the date bound even
 * though `onlyListedEpisodes` drops its unlisted rows too: that is why its
 * guard keeps every row newer than the newest one the read lists.
 *
 * Pinned by `check:trackorder`.
 */
export function rssCatchUpAfter(
  newestPi: number,
  listed: ReadonlySet<string> | null,
  isMusic: boolean,
): number {
  return isMusic && listed ? 0 : newestPi;
}

/**
 * How a feed's items are ordered for display: a music album sorts by disc
 * (`<podcast:season>`) then track (`<podcast:episode>`) ASCENDING; everything
 * else sorts newest-first by `datePublished`.
 *
 * Shared because it was written out twice — in `getFeedFromRss` (lib/pi.ts) and
 * in the merge step of app/api/feed/route.ts — with each copy's comment naming
 * the other as the authority ("same rule as /api/feed" / "matches /api/feed").
 * That is two implementations of one rule with no mechanism keeping them equal,
 * and the failure is quiet rather than loud: the same album served through the
 * PI-backed route and through the raw-RSS preview would simply list its tracks
 * in different orders, and nothing would report a fault. Track order is also
 * what the player's prev/next walks, so on a music feed this is the running
 * order of the record.
 *
 * The defaults are load-bearing and deliberately asymmetric. `season ?? 1`
 * treats an untagged item as disc 1 (most albums are single-disc and tag no
 * season at all), while `episode ?? 0` sorts an untagged track to the FRONT of
 * its disc. Don't "tidy" them to match.
 *
 * **Two music rows with the same disc and track number keep the FEED's order**,
 * when the caller passes `feedPosition` (the item's index in the document). That
 * is every track of an album that numbers nothing, and the unnumbered tracks of
 * one that numbers some. Without it they kept whatever order they arrived in —
 * Podcast Index's, on /api/feed — which put "Carol Of The Bells", 10th in the
 * Doerfel-Verse feed (PI 6642704), ahead of "Make It", 4th. A row the feed does
 * not list (`undefined`) goes after the ones it does. The raw-RSS path needs no
 * `feedPosition`: it builds its rows in document order and the sort is stable.
 * Pinned by `check:trackorder`.
 *
 * Returns a comparator rather than sorting, because the API route needs this as
 * the tail of a larger sort that ranks live items above everything else.
 */
export function compareEpisodeOrder<T extends Pick<Episode, 'season' | 'episode' | 'datePublished'>>(
  isMusic: boolean,
  feedPosition?: (e: T) => number | undefined,
): (a: T, b: T) => number {
  return (a, b) => {
    if (isMusic) {
      const seasonDiff = (a.season ?? 1) - (b.season ?? 1);
      if (seasonDiff !== 0) return seasonDiff;
      const trackDiff = (a.episode ?? 0) - (b.episode ?? 0);
      if (trackDiff !== 0 || !feedPosition) return trackDiff;
      const pa = feedPosition(a);
      const pb = feedPosition(b);
      if (pa === undefined || pb === undefined) return pa === pb ? 0 : pa === undefined ? 1 : -1;
      return pa - pb;
    }
    return (b.datePublished ?? 0) - (a.datePublished ?? 0);
  };
}

/**
 * A sent boost's per-recipient legs for the local log, biggest share first.
 *
 * Ordered rather than feed-ordered because a reader of `legs` gets them
 * verbatim and a stored leg carries no `split` weight — whatever order is
 * written here is the order that boost is remembered in, permanently, with no
 * way to re-sort at render time. Feed order meant the history card listed a
 * payment differently from the modal that sent it: the same "the screen
 * disagrees with the wallet" complaint, one screen removed.
 *
 * Derives its order from `results` alone. `sendBoost` guarantees
 * `results[i].recipient` IS `value.recipients[i]` on every path (including the
 * keysend upgrade, which re-stamps the feed's recipient), so there's no second
 * array for a caller to pass out of sync.
 */
export function storedBoostLegs(results: BoostResult[]): StoredBoostLeg[] {
  return recipientOrder(results.map((r) => r.recipient)).map((i) => {
    const r = results[i];
    return {
      recipient: r.recipient.address,
      recipientName: r.recipient.name,
      sats: r.sats,
      ok: r.ok,
      indeterminate: r.indeterminate,
      error: r.error,
      boostboxUrl: r.boostboxUrl,
    };
  });
}

/**
 * Distribute total sats across recipients by split weight, using the
 * largest-remainder (Hamilton) method: floor every share, then hand the
 * leftover sats out one at a time to the recipients whose exact share was
 * rounded down the most (fee recipients broken last on a tie).
 *
 * The naive "floor everyone, dump all remainder on the first recipient"
 * approach silently mispays small splits: a 100-sat boost to a 98%/1%/1%
 * block whose 1% legs are really ~0.8% floors both to 0 sats, then sends the
 * whole 100 to the artist and nothing to the other two. Largest-remainder
 * gives those legs their 1 sat each (→ 98/1/1) instead.
 *
 * Finally, every weighted recipient is guaranteed at least 1 sat — that's the
 * whole reason for the 100-sat minimum boost. If largest-remainder still left
 * a positive-weight recipient at 0, pull the make-up sat from the largest
 * allocation (which never drops below 1), so the total is preserved. When
 * there are more recipients than sats to go round it tops up as many as it
 * can and leaves the rest at 0.
 */
export function splitSats(total: number, recipients: ValueRecipient[]): number[] {
  // Clamp weights at 0: a malformed feed with a negative `split` would
  // otherwise poison totalWeight (even flip it negative) and produce nonsensical
  // — including negative — allocations.
  //
  // Non-finite too: `Number("1e400")` is Infinity, which made totalWeight
  // Infinity and that recipient's share NaN — and `payOne`'s `sats <= 0` is
  // false for NaN, so a NaN leg was attempted rather than skipped. `Number()`
  // keeps the coercion the old `Math.max` did, because a digit-STRING weight
  // reaches here from stored data and must keep paying (`check:playlistdb`).
  const w = payeeWeight;
  const totalWeight = recipients.reduce((s, r) => s + w(r), 0);
  if (totalWeight === 0) return recipients.map(() => 0);
  const exact = recipients.map((r) => (total * w(r)) / totalWeight);
  const allocated = exact.map((x) => Math.floor(x));
  let remainder = total - allocated.reduce((a, b) => a + b, 0);
  if (remainder > 0) {
    const order = recipients
      .map((_, i) => i)
      .sort((a, b) => {
        const frac = exact[b] - allocated[b] - (exact[a] - allocated[a]);
        if (Math.abs(frac) > 1e-9) return frac;
        // Tie on fractional part: prefer non-fee recipients.
        return (recipients[a].fee ? 1 : 0) - (recipients[b].fee ? 1 : 0);
      });
    for (let k = 0; k < order.length && remainder > 0; k++, remainder--) {
      allocated[order[k]] += 1;
    }
  }
  // Floor of 1 sat per weighted recipient. Taking from the largest allocation
  // (only ever one with >1 sat) keeps the total constant and can't create a
  // new zero, so this terminates.
  const needy = () =>
    recipients.findIndex((r, i) => w(r) > 0 && allocated[i] === 0);
  for (let i = needy(); i !== -1; i = needy()) {
    let maxIdx = -1;
    for (let j = 0; j < allocated.length; j++) {
      if (allocated[j] > 1 && (maxIdx === -1 || allocated[j] > allocated[maxIdx])) maxIdx = j;
    }
    if (maxIdx === -1) break; // not enough sats to give everyone a sat
    allocated[maxIdx] -= 1;
    allocated[i] += 1;
  }
  return allocated;
}

/**
 * The `<podcast:valueTimeSplit>` window covering a playback position, or null.
 *
 * **Half-open — [startTime, startTime + duration).** Adjacent splits in a real
 * music show abut exactly: track B's `startTime` is the second track A's
 * duration runs out. An inclusive end puts that second inside two windows at
 * once, and since this returns the FIRST match, the boundary second would pay
 * the outgoing artist for the incoming one's audio. A zero-length window
 * therefore matches nothing, which is load-bearing rather than incidental:
 * `live-value.ts` synthesises live targets with `duration: 0` because a live
 * stream has no time base to anchor a window to, and `allocationAt` resolves
 * those by polling the feed above this call. A zero-length window that matched
 * its own start would route a pre-recorded position to a live artist.
 *
 * **It lives here, not in `lib/v4v/streaming.ts`, because two callers must not
 * drift.** The streaming engine credits per-second accrual by this rule and the
 * boost modal picks a payment target by it. If they disagree by one second at a
 * boundary, a boost pays one artist while streaming credits another — for the
 * same moment of the same episode, with nothing on screen saying so. Same
 * argument that moved `trackBucket` into `stream-ledger.ts`. `check:vts` pins
 * the boundaries.
 *
 * Feed data is third-party, so a malformed window (negative or absent duration)
 * simply never matches rather than throwing.
 */
export function splitAtPosition<T extends { startTime: number; duration: number }>(
  splits: readonly T[] | null | undefined,
  positionSec: number,
): T | null {
  if (!splits?.length || !Number.isFinite(positionSec)) return null;
  for (const s of splits) {
    const start = s.startTime;
    const dur = s.duration;
    if (!Number.isFinite(start) || !Number.isFinite(dur) || dur <= 0) continue;
    if (positionSec >= start && positionSec < start + dur) return s;
  }
  return null;
}

// ── A LATE CORRECTION: a podcaster changes an episode's song windows, or its chapters file,
// after listeners have read them (docs/feeds.md, "A late correction"). The rules are here,
// pinned by `check:latefix`; `lib/late-fix.ts` and the two routes do the reading.

/** The fields of a window that say WHEN and WHO, as its feed wrote them. */
function windowFacts(w: ValueTimeSplit): Pick<ValueTimeSplit, 'startTime' | 'duration' | 'remotePercentage' | 'remoteStartTime' | 'remoteItem'> {
  return { startTime: w.startTime, duration: w.duration, remotePercentage: w.remotePercentage, remoteStartTime: w.remoteStartTime, remoteItem: w.remoteItem };
}

/**
 * A short name for a set of song windows: equal for two reads of the same windows, different
 * after a correction. `'0'` for none.
 *
 * It names what decides a payment: times, share, song, and the receivers of a window that
 * names no song but lists them itself. **A RESOLVED list has the same key as the raw windows
 * it came from**, or a page would take each answer for a correction; so the payee of a song is
 * left out. A number that a feed wrote wrong is NaN on the server and `null` after JSON, so
 * both count as absent.
 */
export function windowsKey(windows: readonly ValueTimeSplit[] | null | undefined): string {
  if (!windows?.length) return '0';
  const n = (x: number | null | undefined) => (Number.isFinite(x) ? String(x) : '');
  const text = windows.map((w) => [
    n(w.startTime), n(w.duration), n(w.remotePercentage), n(w.remoteStartTime), w.remoteItem?.feedGuid ?? '', w.remoteItem?.itemGuid ?? '',
    songOf(w) === null ? JSON.stringify(w.value?.recipients) ?? '' : '',
  ].join('\u001f')).join('\u001e');
  return `${windows.length}.${fnvHash(text).toString(36)}`;
}

/** The `w` parameter of a request, or null for a page of an older build, which sends none. */
export function readWindowsKey(raw: string | null): string | null {
  return raw && /^(?:0|[1-9]\d{0,4}\.[0-9a-z]{1,7})$/.test(raw) ? raw : null;
}

/** The song of a window, equal for two windows that play it at different times. Null for a
 *  window that names none: its receivers are the ones it lists (`resolveOneSplit`). */
function songOf({ remoteItem: r }: ValueTimeSplit): string | null {
  return r?.feedGuid && r.itemGuid ? `${r.feedGuid} ${r.itemGuid}` : null;
}

/**
 * `windows`, with what an OLDER list knew of the same songs: payee, title, art. A song that
 * the older list did not have stays with no payee, so it is the show's until it is read.
 * **The times and the shares are always those of `windows`.**
 */
export function knownWindows(
  windows: readonly ValueTimeSplit[] | null | undefined,
  older: readonly ValueTimeSplit[],
): ValueTimeSplit[] {
  const known = new Map(older.flatMap((w) => { const song = songOf(w); return song ? [[song, w] as const] : []; }));
  return (windows ?? []).map((w) => ({ value: w.value, ...known.get(songOf(w) ?? ''), ...windowFacts(w) }));
}

/**
 * The windows in an answer of `/api/value-splits`, for a page that holds `held`. Null when it
 * has none. `unproven`: the feed's host did not answer, and what our server still had does not
 * agree with the page. Nobody can say which is newer, so the page keeps its own windows and
 * takes only the payees.
 */
export function splitsOfAnswer(
  data: { splits?: unknown; unproven?: unknown } | null | undefined,
  held: readonly ValueTimeSplit[] | null | undefined,
): ValueTimeSplit[] | null {
  if (!Array.isArray(data?.splits)) return null;
  const list = data.splits as ValueTimeSplit[];
  return data.unproven ? knownWindows(held, list) : list;
}

/** How long our answers about windows and chapters may be kept: 4 minutes at the CDN, with no
 *  old copy after that, and one minute in the browser. */
export const LATE_FIX_CACHE = 'public, max-age=60, s-maxage=240';

/**
 * How long an answer of `/api/value-splits` may be kept.
 *
 * `asked` is the page's `w`, and `found` the key of the windows in the answer. **A long copy
 * is safe only at an address that changes with the windows**, so only for `asked === found`.
 * With no `w` the address stays the same after a correction. An answer that differs from its
 * address is one page's news, and never kept. `complete`: every song's payee is known.
 */
export function splitsCache(asked: string | null, found: string, complete: boolean): string {
  if (asked !== null && asked !== found) return 'no-store';
  if (!complete) return 'public, max-age=60, s-maxage=60';
  return asked === null ? LATE_FIX_CACHE : 'public, max-age=3600, s-maxage=3600, stale-while-revalidate=86400';
}

/** How often the item in the player is asked about again. */
export const LATE_FIX_EVERY_MS = 5 * 60_000;
/** A correction comes in the first days: an older episode is not asked about again. */
export const LATE_FIX_DAYS = 7;

/** Can a late correction still come for this item? Not for a live item (its own watcher reads
 *  it), a song, or an item whose feed nobody has read yet. An episode with no date can. */
export function mayGetLateFix(
  item: { episode: Pick<Episode, 'liveStatus' | 'datePublished' | 'value' | 'guid' | 'unresolved'>; podcast: Pick<Podcast, 'medium'> } | null,
  nowMs: number,
): boolean {
  if (!item || !readsEpisodeDocs(item) || item.episode.liveStatus || !item.episode.guid || valueNotRead(item.episode)) return false;
  const at = item.episode.datePublished;
  return !at || nowMs - at * 1000 < LATE_FIX_DAYS * 24 * 60 * 60_000;
}

/**
 * The longest marker believed when nothing says how long its track is. Of 169
 * sampled markers under it, 162 matched their track within 30 s, and all 18 `music`
 * markers over it sit on a song of 2 to 6 minutes (docs/ui.md, "Music plays at 1×").
 */
export const MUSIC_HOLD_UNVERIFIED_MAX_SEC = 15 * 60;
/** A gap this short between two holds is not talk. See `musicHoldSpans`. */
export const MUSIC_HOLD_MERGE_GAP_SEC = 5;
/** About one `timeupdate`, the spacing the player sees the position at. */
const MUSIC_HOLD_TICK_SEC = 0.25;

/**
 * The remote feed mediums that mean a song. Anything else a feed can say
 * (`podcast`, `video`, `audiobook`…) is not known to be music, so it stays at
 * the listener's speed. `publisher` counts because it leads to the album feeds:
 * `lib/musicl-resolver.ts` walks it that way.
 */
const MUSIC_HOLD_MEDIUMS: ReadonlySet<string> = new Set(['music', 'musicl', 'publisher']);

/** What `musicHoldSpans` reads of a marker: raw from the feed, or resolved. */
type MusicHoldMarker = Pick<ValueTimeSplit, 'startTime' | 'duration'> & Partial<
  Pick<ValueTimeSplit, 'remoteStartTime' | 'trackDuration' | 'feedMedium'>
> & { remoteItem?: { medium?: string } };

/** A stretch of an episode that plays at 1×, half-open: [start, end). */
export interface MusicHoldSpan { start: number; end: number }

/** Its medium is a music one, or nobody says it. The lookup outranks what the host declared: the
 *  first is the feed's own record, and the second is usually not there at all. */
function mayBeMusic(m: Pick<MusicHoldMarker, 'feedMedium' | 'remoteItem'>): boolean {
  const medium = (m.feedMedium ?? m.remoteItem?.medium)?.toLowerCase();
  return !medium || MUSIC_HOLD_MEDIUMS.has(medium);
}

/** How long one marker holds 1×, in seconds. 0 means it does not hold. */
function musicHoldLength(m: MusicHoldMarker): number {
  const d = m.duration;
  if (!Number.isFinite(m.startTime) || !Number.isFinite(d) || d <= 0) return 0;
  if (!mayBeMusic(m)) return 0;
  const played = (m.trackDuration ?? 0) - (m.remoteStartTime ?? 0);
  if (Number.isFinite(played) && played > 0) return Math.min(d, played);
  return d <= MUSIC_HOLD_UNVERIFIED_MAX_SEC ? d : 0;
}

/**
 * The stretches of an episode that play at 1× whatever speed the listener set,
 * sorted and merged. A "track marker" is one `<podcast:valueTimeSplit>`.
 *
 * **A marker's length is not trusted and its absence of a medium means nothing.**
 * `medium` is on none of 3,461 markers measured across three music shows, and 18
 * of the 24 over 15 minutes sit on a song of 2 to 6 minutes: Homegrown Hits 122
 * has 5,643 minutes over a song of 3:25. So the track's own length decides how
 * long a hold runs, and the 15-minute cap applies only when nothing knows it.
 * Throwing a long marker away instead would play that song at speed; believing
 * it would hold 1× through the talk to the end of the episode.
 *
 * **A separate rule from `splitAtPosition`, and it must stay one.** That function
 * decides who is PAID, first match wins, and it keeps every marker as written. A
 * song's speed is a question about the union of what is playing, so an overlap
 * is harmless here and a wrong length is correctable; neither is true there.
 *
 * Two holds with a gap under `MUSIC_HOLD_MERGE_GAP_SEC` between them are one: 508
 * of 3,144 measured gaps are that short, and at 2× the rate would go up for under
 * 2.5 s and straight back down. A marker that holds nothing bridges nothing.
 */
export function musicHoldSpans(markers: readonly MusicHoldMarker[] | null | undefined): MusicHoldSpan[] {
  if (!markers?.length) return [];
  const spans = markers
    .map((m) => ({ start: m.startTime, end: m.startTime + musicHoldLength(m) }))
    .filter((s) => s.end > s.start)
    .sort((a, b) => a.start - b.start);
  const merged: MusicHoldSpan[] = [];
  for (const s of spans) {
    const last = merged[merged.length - 1];
    if (last && s.start - last.end < MUSIC_HOLD_MERGE_GAP_SEC) {
      last.end = Math.max(last.end, s.end);
    } else {
      merged.push({ ...s });
    }
  }
  return merged;
}

/**
 * Whether `positionSec` is in a hold. `leadSec` starts one early and never ends
 * one late; see `musicHoldLeadSec`.
 */
export function inMusicHold(spans: readonly MusicHoldSpan[], positionSec: number, leadSec = 0): boolean {
  if (!Number.isFinite(positionSec)) return false;
  return spans.some((s) => positionSec + leadSec >= s.start && positionSec < s.end);
}

/**
 * How early a hold starts: one `timeupdate` of content at the speed the listener
 * set, so the song's first beat is not at speed. **The SET speed, never the
 * element's current one**: at 1× the lead would shrink the moment the hold began,
 * and the position would fall back out of it.
 */
export function musicHoldLeadSec(setRate: number): number {
  return MUSIC_HOLD_TICK_SEC * setRate;
}

/**
 * The remote feed's own medium, written beside each marker. `feeds` is
 * `batchPodcasts`'s three-state answer: a record, `null` for a feed Podcast Index
 * does not hold, or an absent key for one nobody could ask about. The last two
 * say nothing, so `musicHoldSpans` falls to its cap rule.
 *
 * **`feedMedium`, never `remoteItem.medium`.** That field is empty on every marker
 * and looks like the place. It is the host's own declaration: `<FavTrackHeart>`
 * publishes it to a list other apps read, and `actionFor` labels a streaming
 * payment with it, so a lookup written there changes both. The heart reads this
 * field only as a fallback, through `trackFavoriteMedium`.
 *
 * Never drops or reorders: callers read this list positionally, and
 * `splitAtPosition` walks it to decide who a boost pays.
 */
export function withFeedMediums<T extends { remoteItem?: { feedGuid?: string } }>(
  splits: readonly T[],
  feeds: Readonly<Record<string, { medium?: string } | null | undefined>>,
): (T & { feedMedium?: string })[] {
  return splits.map((s) => {
    const guid = s.remoteItem?.feedGuid;
    const medium = guid ? feeds[guid]?.medium : undefined;
    return medium ? { ...s, feedMedium: medium } : s;
  });
}

/**
 * Every entry of a Podcasting 2.0 chapters document, the picture-only ones
 * included. `useChapters` (`lib/chapters.ts`) splits the answer; nothing that
 * lists or names chapters reads this one.
 *
 * **Only the boolean `false` makes an entry picture-only.** That is the spec's
 * rule, and it is the safe direction: a `0`, a `null` or the string `"false"`
 * stays a chapter the listener can see.
 *
 * `url` goes through `httpUrl`, not a bare string test. It is rendered as an
 * `href` by `<ChapterUrlLink>` (a chapter row and the player's chapter line),
 * and a chapters document is attacker-chosen bytes at a URL the FEED names —
 * the same trust level as the feed itself. React does not block a
 * `javascript:` href, it only warns in dev, and this origin holds the wallet
 * credential. A rejected url leaves the entry with no link, which renders no
 * link mark at all.
 *
 * `img` deliberately stays a plain string: it is only ever an `<img src>`,
 * where no scheme executes, and narrowing it would drop the `data:` covers
 * some feeds legitimately inline.
 */
export function readChapters(doc: unknown): ChapterEntry[] {
  const raw = (doc as { chapters?: unknown } | null | undefined)?.chapters;
  if (!Array.isArray(raw)) return [];
  return raw.map((c: { startTime?: unknown; title?: unknown; img?: unknown; url?: unknown; toc?: unknown }) => ({
    startTime: Number(c.startTime) || 0,
    title: typeof c.title === 'string' ? c.title : undefined,
    img: typeof c.img === 'string' && c.img ? c.img : undefined,
    url: httpUrl(typeof c.url === 'string' ? c.url : undefined) ?? undefined,
    ...(c.toc === false ? { pictureOnly: true as const } : {}),
  }));
}

/** The chapters a listener sees: every entry that is not picture-only. */
export function listedChapters(all: readonly ChapterEntry[]): ChapterEntry[] {
  return all.filter((c) => !c.pictureOnly);
}

/** Index of the last entry whose start has passed, -1 before the first. */
function lastStartedIndex(chapters: readonly ChapterEntry[] | null | undefined, positionSec: number): number {
  if (!chapters?.length) return -1;
  return chapters.reduce((acc, c, i) => (positionSec >= c.startTime ? i : acc), -1);
}

/** The active chapter + its bounds for the current playback position. Takes the
 *  LISTED chapters, so a chapter ends where the next listed one starts. */
export function chapterState(
  chapters: ChapterEntry[] | null,
  positionSec: number,
  duration: number,
): { index: number; chapter: ChapterEntry | null; end: number } {
  const index = lastStartedIndex(chapters, positionSec);
  const chapter = index >= 0 && chapters ? chapters[index] : null;
  const end = chapter && chapters ? chapters[index + 1]?.startTime ?? duration : 0;
  return { index, chapter, end };
}

/**
 * The chapter picture for this second, read from EVERY entry of the file.
 *
 * A picture-only entry covers the listed chapter it sits in until the next
 * entry of either kind starts. With no picture of its own it shows that listed
 * chapter's. A listed chapter with no picture answers undefined, as it always
 * did, so the caller's own fallback (the episode cover) shows; it never borrows
 * the picture before it. At the same second the picture-only entry wins,
 * whatever the order in the file: a picture is all it is there for.
 *
 * Feed the answer to `nowPlayingArt` (`lib/track-art.ts`), never to an `<img>`:
 * that is where the `artOk` gate is.
 */
export function chapterPictureAt(
  all: readonly ChapterEntry[] | null | undefined,
  positionSec: number,
): string | undefined {
  if (!all?.length) return undefined;
  const startedLast = (list: readonly ChapterEntry[]) => list[lastStartedIndex(list, positionSec)];
  const listed = startedLast(listedChapters(all));
  const extra = startedLast(all.filter((c) => c.pictureOnly));
  const covers = extra && (!listed || extra.startTime >= listed.startTime);
  return (covers && extra.img) || listed?.img;
}

/**
 * One row of the merged episode-contents list: either a track the show played
 * (a `<podcast:valueTimeSplit>` window) or a chapter.
 *
 * The two are kept as distinct variants rather than flattened into a common
 * `{ title, image, startTime }` shape on purpose. A track row carries the
 * `remoteItem` identifiers a favorite is made of; a chapter row carries none and
 * must never be offered one. Making them structurally different is what stops a
 * later edit from hanging a heart on the wrong one — the type simply has no
 * `split` to hand `<FavTrackHeart>` on a chapter row.
 */
export type EpisodeContentRow =
  | {
      kind: 'track';
      startTime: number;
      split: ValueTimeSplit;
      /**
       * The title of the chapter this window absorbed, when it absorbed exactly
       * one and that chapter had a title. **Display fallback only** — see rule 5
       * on `mergeEpisodeContents`. Never an input to the favorite.
       */
      absorbedTitle?: string;
    }
  | { kind: 'chapter'; startTime: number; chapter: ChapterEntry };

/** How close a chapter has to sit to a window before it's read as naming the
 *  same moment. See the note on `mergeEpisodeContents`. */
const CONTENT_DEDUPE_SEC = 2;

/**
 * Interleave the tracks a show played with its chapters into ONE list, in time
 * order — the list the episode page and the fullscreen player both render.
 *
 * **This is a presentational merge and nothing more. A chapter is never mapped
 * to a window.** That distinction is the whole reason this function is shaped
 * the way it is, and it is not a style preference — it was measured. On
 * *Mutton, Mead & Music* 150 the episode publishes 15 windows against 25
 * chapters: ten of the chapters are the host's own talk breaks, two chapters
 * tie on a `28:20` start with the tie resolving to the talk break, and a talk
 * break at `33:49` falls INSIDE the `28:21`–`33:50` window. So both of the
 * obvious mappings — "the chapter nearest this window" and "the window covering
 * this chapter" — attach a row to a song it isn't naming. A favorite is an
 * irreversible write to a kind:10333 list other apps read, so a silently wrong
 * one is the expensive kind of wrong.
 *
 * What this does instead is put both sources on one timeline and let each row
 * keep its own provenance. A track row is built from a window and carries that
 * window; a chapter row is built from a chapter and carries no identifiers at
 * all. `<FavTrackHeart>` reads the window object, exactly as it did when the
 * tracks had a tab of their own.
 *
 * Five rules, in descending order of how much they cost to break:
 *
 * 1. **Every window becomes a row, always.** Windows are never deduped against
 *    each other and never dropped. Dropping one removes a heart, and it does so
 *    invisibly — the row it collided with still looks like the song.
 * 2. **Only a chapter may be dropped.** A chapter within `toleranceSec` of some
 *    window's start is naming the same moment as that window, and the window is
 *    the half carrying the identifiers, so the chapter goes. Reverse this and
 *    every song the host also chaptered loses its heart — which on a music show
 *    is most of them.
 * 3. **A tolerance, not exact equality**, and the live feed is emphatic about
 *    it. Homegrown Hits 146 publishes 14 windows against 31 chapters, and every
 *    one of the 14 has a chapter within **0.445 s** — because Podcast Index
 *    hands back integer `startTime`s while the chapters JSON is fractional
 *    (`34` against `33.778`, `351` against `350.981`, `1149` against
 *    `1148.691`). Exactly ONE pair matches exactly. So exact-equality dedupe
 *    leaves thirteen duplicate pairs standing, one row of each pair carrying a
 *    heart and the other not, both naming the same song. The other direction is
 *    bounded too: the closest two distinct chapters on that episode are 14 s
 *    apart, so 2 s cannot over-merge.
 * 4. **A track sorts ahead of a chapter at the same second**, so the row with
 *    the heart is the one the eye lands on. The sort is otherwise stable, so
 *    feed order survives among equal starts.
 * 5. **An absorbed chapter leaves its title behind, and only its title.** The
 *    window at `5046` on that episode is one Podcast Index hasn't crawled, so
 *    it renders as *"Track not yet indexed"* — while the chapter at `5045.605`
 *    that rule 2 just dropped is titled *"Shanti"*. Discarding that is a
 *    regression against the chapters list this replaces, so the row keeps it as
 *    `absorbedTitle` and the component prefers `split.title` over it.
 *    **Guarded on the pairing being unambiguous**: a chapter is absorbed by its
 *    NEAREST window, and a window that absorbed more than one publishes no
 *    title at all. That is the *Mutton, Mead & Music* case — two chapters tied
 *    on `28:20`, one a talk break and one the song — where any pick is a coin
 *    flip. **This is decoration and cannot reach a favorite**: the heart is
 *    built from `remoteItem`, which is untouched here, so the worst a bad
 *    borrow can do is mislabel a row, never mis-favorite one.
 *
 * Malformed feed data is skipped rather than thrown on, the same posture
 * `splitAtPosition` takes: a non-finite `startTime` matches no tolerance test
 * and sorts last.
 *
 * `check:vts` pins all of it against the real 14-window/31-chapter wire arrays,
 * including a `naive()` pass that fails the run if the window-dropping or
 * exact-equality versions would have survived the vectors.
 */
export function mergeEpisodeContents(
  splits: readonly ValueTimeSplit[] | null | undefined,
  chapters: readonly ChapterEntry[] | null | undefined,
  toleranceSec: number = CONTENT_DEDUPE_SEC,
): EpisodeContentRow[] {
  const windows = splits ?? [];
  const tol = Number.isFinite(toleranceSec) ? Math.abs(toleranceSec) : CONTENT_DEDUPE_SEC;

  // Rule 1: every window, unconditionally. No dedupe pass runs over these.
  const rows: EpisodeContentRow[] = windows.map((split) => ({
    kind: 'track' as const,
    startTime: split.startTime,
    split,
  }));
  // Which chapters each window swallowed, by window index — rule 5 needs the
  // COUNT, not just the first, so an ambiguous pairing can decline to borrow.
  const absorbed: (ChapterEntry[] | undefined)[] = [];

  // Rule 2/3: a chapter survives only if no window is naming its moment, and it
  // is absorbed by the NEAREST such window. A non-finite start on either side
  // fails the comparison and so keeps the chapter, which is the safe direction
  // — an extra row, never a missing heart.
  for (const chapter of chapters ?? []) {
    let nearest = -1;
    let bestGap = Infinity;
    if (Number.isFinite(chapter.startTime)) {
      windows.forEach((w, i) => {
        if (!Number.isFinite(w.startTime)) return;
        const gap = Math.abs(w.startTime - chapter.startTime);
        if (gap <= tol && gap < bestGap) {
          bestGap = gap;
          nearest = i;
        }
      });
    }
    if (nearest < 0) {
      rows.push({ kind: 'chapter', startTime: chapter.startTime, chapter });
    } else {
      (absorbed[nearest] ??= []).push(chapter);
    }
  }

  // Rule 5. Exactly one absorbed chapter, and it has a title, or nothing is
  // borrowed — a window that swallowed two chapters cannot tell which of them
  // named the song.
  absorbed.forEach((list, i) => {
    const row = rows[i];
    if (row?.kind !== 'track' || list?.length !== 1) return;
    const title = list[0].title;
    if (title) row.absorbedTitle = title;
  });

  // Rule 4. `Array.prototype.sort` is stable per spec, so equal keys keep the
  // order built above — windows in feed order, then chapters in feed order.
  // Non-finite starts compare false either way and settle at the end.
  return rows.sort((a, b) => {
    const av = Number.isFinite(a.startTime) ? a.startTime : Infinity;
    const bv = Number.isFinite(b.startTime) ? b.startTime : Infinity;
    if (av !== bv) return av - bv;
    if (a.kind === b.kind) return 0;
    return a.kind === 'track' ? -1 : 1;
  });
}

/**
 * The name the merged tracks+chapters tab wears, and the count beside it.
 *
 * **Chapters win when the episode has any**, because chapters are what that
 * list is mostly made of and a window is the rarer thing. The precedence used to
 * run the other way — any window at all renamed the tab `Tracks` — and on
 * *Chad and Reeds* 002 that reads as a lie: one `<podcast:valueTimeSplit>`
 * against a dozen-plus chapters rendered **`TRACKS (1)`** above a list of
 * chapters, so the count named 1/14th of the rows and the noun named none of
 * them. A pure music episode publishing windows and no chapters still says
 * `Tracks`, which is the only case where that word describes the whole list.
 *
 * **The count is never the merged row count.** `Chapters 31` on 14 songs and
 * 17 talk breaks claims 31 chapters; the label and the number have to name the
 * same thing or the number is worse than absent.
 *
 * Shared by `<EpisodeDetailView>` and `<FullscreenPlayer>`, which held identical
 * copies of the expression — two tab strips over one `<EpisodeContents>` list is
 * exactly the shape that drifts into naming the same rows two different ways.
 */
export function episodeContentsLabel(
  splits: readonly ValueTimeSplit[] | null | undefined,
  chapters: readonly ChapterEntry[] | null | undefined,
): string {
  const chapterCount = chapters?.length ?? 0;
  // No brackets round the count (`CHAPTERS 16`): two characters a tab, and
  // with ABOUT they let the episode page's four tabs fit a 390px phone
  // (UI review, 2026-12-08; <UnderlineTabs>).
  return chapterCount
    ? `Chapters ${chapterCount}`
    : `Tracks ${splits?.length ?? 0}`;
}

/**
 * Divide a boost between the track a valueTimeSplit redirects to and the show
 * that redirected it.
 *
 * `remotePercentage` is the share the publisher sent to the remote item; the
 * remainder is still the show's (a valueTimeSplit *redirects* part of the
 * value, it doesn't replace it). Absent means the whole redirect — that is the
 * spec default, and it is also what a feed that just doesn't write the
 * attribute means.
 *
 * **Floor, never round.** Rounding up hands out a sat the user didn't authorise
 * and makes the two legs sum to more than the boost.
 *
 * **The show's share is paid even when it is tiny** — 100 sats at 97% is 97 to
 * the artist and 3 to the show, full stop. An earlier version folded a
 * too-small remainder back into the track, because 3 sats across a four-payee
 * show block leaves one payee at zero and `payOne` reports a zero-sat leg as
 * `ok: true` — a ✓ beside someone who received nothing. But that solved a
 * *display* problem by changing where money went, and it made a 100-sat boost
 * pay the show nothing at all, which is not what the feed asked for.
 * `payableSplit` fixes the actual problem instead, by not creating the zero-sat
 * leg. The only fold left is the one with nowhere else to go: a show with no
 * value block at all.
 *
 * Shared by `<BoostModal>` and `<BoostAllModal>` so the same feed can't be paid
 * two different ways depending on which button was pressed. `check:vts` pins it.
 */
export function splitTrackAndHost(args: {
  totalSats: number;
  remotePercentage: number | undefined;
  hostRecipientCount: number;
}): { trackSats: number; hostSats: number } {
  const total = Math.max(0, Math.floor(args.totalSats || 0));
  if (total <= 0) return { trackSats: 0, hostSats: 0 };

  const raw = args.remotePercentage;
  const pct = Number.isFinite(raw) ? Math.min(100, Math.max(0, raw!)) : 100;

  const trackSats = Math.floor((total * pct) / 100);
  const hostSats = total - trackSats;

  // Nobody to pay the remainder to.
  if (hostSats > 0 && args.hostRecipientCount <= 0) return { trackSats: total, hostSats: 0 };
  return { trackSats, hostSats };
}

/**
 * The recipients an amount can actually pay, and what each gets.
 *
 * `splitSats` guarantees every positive-weight recipient at least one sat by
 * pulling make-up sats from the largest allocation — but it can only do that
 * while there is a larger allocation to pull from, and when there isn't it
 * gives up silently and leaves those recipients at zero (`maxIdx === -1;
 * break`). That is the honest arithmetic; three sats cannot be four payments.
 * The damage happens one layer down: `payOne` returns `ok: true` for a zero-sat
 * leg without contacting anyone, so the modal renders a ✓ and the boost log
 * records a payment, for a recipient who received nothing.
 *
 * So drop them from the leg rather than paying them zero. The remaining
 * recipients are re-split so the amount is spent on payees who can receive it
 * — 3 sats to a four-payee block becomes one sat each to the three largest,
 * not 1/1/1/0. One re-split always settles: every kept recipient has at least
 * one sat, so `kept.length <= total`, which is exactly the condition under
 * which `splitSats`' floor can satisfy everyone. The loop is bounded anyway.
 *
 * Applied to every leg whose amount is DERIVED — BOTH halves of a
 * `<podcast:valueTimeSplit>` redirect, not only the show's remainder. This
 * paragraph used to exempt "a boost's primary leg, which is the whole amount and
 * is gated by the 100-sat minimum", and that reasoning is false the moment a
 * redirect applies: the track leg is then floor(sats × remotePercentage / 100)
 * and `remotePercentage` is authored by the HOST's feed, so a 2% window turns a
 * gated 100-sat boost into a 2-sat leg over a four-payee artist block — the same
 * ✓-for-nothing described above, on the LARGER of the two legs. Both modals now
 * call this on both legs. The only leg the minimum genuinely covers is an
 * unredirected boost's single block, and there it is a no-op ONLY while every
 * listed payee has weight — it returns the array it was handed when it drops
 * nobody. It is not a no-op on a block carrying a `split="0"` recipient: that
 * payee has no weight at any amount, so this drops them from every leg,
 * redirected or not. Dropping them is right (`splitSats` gives them 0 and
 * `payOne` reports a 0-sat leg as PAID), but a caller that reports the
 * shortfall as "boost more to include everyone" is giving advice nobody can
 * act on — which is why `payableLeg` below separates the two reasons.
 * `check:vts` pins the composition of `splitTrackAndHost` with this.
 */
export function payableSplit(
  totalSats: number,
  recipients: ValueRecipient[],
): { recipients: ValueRecipient[]; splits: number[] } {
  let kept = recipients;
  for (let pass = 0; pass < 4; pass++) {
    const splits = splitSats(totalSats, kept);
    const payable = kept.filter((_, i) => splits[i] > 0);
    if (payable.length === kept.length || payable.length === 0) return { recipients: kept, splits };
    kept = payable;
  }
  return { recipients: kept, splits: splitSats(totalSats, kept) };
}

/**
 * One leg of a boost: the sats, the payees it reaches, and WHY anyone listed by
 * the feed is not among them.
 *
 * `payableSplit` answers "who can this amount pay", and two call sites read its
 * answer wrong in ways no type catches. This is the whole answer, computed once.
 *
 * **`payable` is the send gate, and it is not `sats > 0`.** `payableSplit`'s
 * `payable.length === 0` arm hands back EVERY recipient with an all-zero split
 * — that is its honest answer for "nothing can be paid here", and it is
 * reached by a 0-sat leg and by a block whose weights are all zero. A caller
 * that reads the returned array as "the payees" then sends a group of zero-sat
 * legs, and `payOne` short-circuits `sats <= 0` to `ok: true` WITHOUT
 * contacting anyone: a ✓ per artist and a `StoredBoost` entry for a payment
 * nobody attempted. A `<podcast:valueTimeSplit>` with `remotePercentage="0"` is
 * exactly that leg, and the feed authors that number, not the user. So
 * `recipients` is EMPTIED when nothing can be paid — a caller that forgets the
 * gate sends no legs rather than a group of false ✓.
 *
 * **Two drop reasons, because only one of them is the user's to fix.** A payee
 * the leg is too small to reach is included by a larger boost. A payee the feed
 * lists at `split="0"` is reached by no amount ever, so telling the user to
 * boost more is advice they cannot act on. `splitSats` clamps a weight with
 * `Math.max(0, r.split || 0)`, so this reads the same weight it does.
 *
 * `listed` is what the FEED named — the denominator a user reads to check where
 * their money went. Pinned by `check:vts`.
 */
export interface PayableLeg {
  /** What this leg spends. Zero is a real value; see `payable`. */
  sats: number;
  /** The payees to hand `sendBoost`. EMPTY when `payable` is false. */
  recipients: ValueRecipient[];
  /** Allocation, positionally paired with `recipients`. Empty when unpayable. */
  splits: number[];
  /** False ⇒ send nothing and report nothing. Not the same as `sats > 0`. */
  payable: boolean;
  /** How many the feed listed, payable or not. */
  listed: number;
  /** Positive weight, but this leg cannot give them a whole sat. Boosting more fixes it. */
  droppedTooSmall: number;
  /** Listed at zero weight. No amount reaches them; boosting more does nothing. */
  droppedZeroWeight: number;
}

export function payableLeg(totalSats: number, recipients: ValueRecipient[]): PayableLeg {
  const listed = recipients.length;
  const { recipients: kept, splits } = payableSplit(totalSats, recipients);
  // The gate. `splits` all-zero is payableSplit saying "nobody here can be
  // paid", whatever it returned as `recipients`.
  if (!splits.some((s) => s > 0)) {
    return {
      sats: totalSats,
      recipients: [],
      splits: [],
      payable: false,
      listed,
      droppedTooSmall: 0,
      droppedZeroWeight: 0,
    };
  }
  // Same clamp splitSats applies, so the two agree about who has weight.
  const zeroWeight = recipients.filter((r) => !(Math.max(0, r.split || 0) > 0)).length;
  return {
    sats: totalSats,
    recipients: kept,
    splits,
    payable: true,
    listed,
    // Every zero-weight recipient is dropped on this branch — splitSats gives
    // them 0 and payableSplit filters them out — so the rest of the shortfall
    // is payees a bigger boost would reach.
    droppedTooSmall: listed - kept.length - zeroWeight,
    droppedZeroWeight: zeroWeight,
  };
}

/**
 * Both legs of a `<podcast:valueTimeSplit>` redirect, in one call.
 *
 * `splitTrackAndHost` composed with `payableLeg`, twice. It exists because the
 * composition was written out in two components and the halves drifted: one
 * gated its track send on `trackSats > 0` and the other did not, so the same
 * feed paid differently depending on which button was pressed — which is the
 * argument that put `splitTrackAndHost` here in the first place.
 *
 * It lives in `lib/util.ts`, not `lib/v4v/`, because that is what makes it
 * testable: this file loads under `node --experimental-strip-types`, so
 * `check:vts` pins the shipping composition rather than a copy of it.
 */
export function redirectLegs(args: {
  totalSats: number;
  remotePercentage: number | undefined;
  trackRecipients: ValueRecipient[];
  hostRecipients: ValueRecipient[];
}): { track: PayableLeg; host: PayableLeg } {
  const { trackSats, hostSats } = splitTrackAndHost({
    totalSats: args.totalSats,
    remotePercentage: args.remotePercentage,
    hostRecipientCount: args.hostRecipients.length,
  });
  return {
    track: payableLeg(trackSats, args.trackRecipients),
    host: payableLeg(hostSats, args.hostRecipients),
  };
}

/**
 * What the now-playing screen's splits row says at one second of playback.
 *
 * - `show`       — no `<podcast:valueTimeSplit>` window is paying anyone else
 *                  this second: the row lists the show's own block, as before.
 * - `pending`    — a window covers this second and the resolved list is not in
 *                  hand yet. The row holds its place; it never lists the show's
 *                  recipients as the answer, because a boost pressed now pays
 *                  the song once the list lands.
 * - `unread`     — a window covers this second and the list could not be read.
 *                  The boost modal asks again when it opens, so the row cannot
 *                  say who that boost will pay; it lists the show and says so.
 * - `unresolved` — the list was read and this window names nobody (Podcast
 *                  Index has not crawled every album feed), or the episode has
 *                  no ids to ask with (`askable`). A boost pays the show, so
 *                  the row lists the show and says why.
 * - `track`      — the song's block takes `trackPct` of a boost and the show's
 *                  keeps `hostPct`; the row lists both, each under its share.
 */
export type SplitsShown =
  | { kind: 'show' }
  | { kind: 'pending' }
  | { kind: 'unread' }
  | { kind: 'unresolved' }
  | { kind: 'track'; split: ValueTimeSplit; trackPct: number; hostPct: number };

/**
 * Who a boost pressed at `positionSec` pays, as the splits row shows it. Chad
 * asked for the row to "change as the VTS changes" (2026-12-07), so it is asked
 * on every second of playback and never frozen.
 *
 * **It is the boost modal's rule, copied, and it must stay that rule.** The row
 * exists to say who the money goes to, so a row that disagrees with the payment
 * is worse than no row. `useActiveSplit` (`components/boost-modal/`) decides the
 * TRACK: the window must cover the second in `episode.valueTimeSplits` (the
 * windows as the feed wrote them), with `positionSec > 0`, and then the same
 * `splitAtPosition` over the RESOLVED list picks the split, which pays the song
 * only when `hasValueRecipients`. `splitTrackAndHost` decides the SHARES: a
 * non-finite `remotePercentage` is 100, a finite one is clamped to 0–100, and
 * with no show recipients the song takes it all. A 0% window pays the show
 * only, so the row shows the show. That hook freezes at open and is not a pure
 * function, so it cannot share this; `check:vts` pins this one instead, with
 * the windows of a real episode.
 *
 * `resolved` is three states on purpose: `undefined` while the read is still
 * out, `null` when it failed, a list when it answered. `useResolvedSplits`
 * returns `null` for the first two, and a row that took a read in flight for a
 * failure would list the show for a moment each time an episode starts.
 *
 * `askable` is whether the episode can be asked at all: `useActiveSplit` asks
 * `/api/value-splits` only with a `feedId` AND an `id`, and without them pays
 * the show without asking. The read hook answers `null` there too, which is
 * the FAILED state, and the row's "BOOST checks again" would then be a promise
 * nothing keeps. So it is required, and a window nobody can ask is
 * `unresolved`: the show, and why.
 *
 * `live` is a live item, whose "song" comes from the live-value watcher and not
 * from a window (a live item has no timeline). The row keeps its old view
 * there; this answers only for a recorded episode.
 */
export function splitsShownAt(args: {
  windows: readonly { startTime: number; duration: number }[] | null | undefined;
  resolved: readonly ValueTimeSplit[] | null | undefined;
  hostHasRecipients: boolean;
  positionSec: number;
  askable: boolean;
  live?: boolean;
}): SplitsShown {
  const { positionSec } = args;
  if (args.live || !(positionSec > 0)) return { kind: 'show' };
  if (!splitAtPosition(args.windows, positionSec)) return { kind: 'show' };
  if (!args.askable) return { kind: 'unresolved' };
  if (args.resolved === undefined) return { kind: 'pending' };
  if (args.resolved === null) return { kind: 'unread' };
  const split = splitAtPosition(args.resolved, positionSec);
  if (!split || !hasValueRecipients(split.value)) return { kind: 'unresolved' };
  const pct = trackSharePct(split.remotePercentage, args.hostHasRecipients);
  if (pct <= 0) return { kind: 'show' };
  return { kind: 'track', split, trackPct: pct, hostPct: 100 - pct };
}

/**
 * The share of a boost, in percent, that a redirect sends to the track: the
 * number the splits row prints, and the boost sheet's header through `boostShares`
 * (which reads a live block that mixes two sides off its payees). One
 * function, so the two surfaces a listener reads before paying cannot print
 * two different numbers for one song (2026-12-15: a live boost sent 909 of 999
 * sats to the song on air, and the listener thought they had boosted the show).
 *
 * `splitTrackAndHost`'s terms, as a percentage and not in sats: a non-finite
 * `remotePercentage` is the whole redirect (the spec default), a finite one is
 * clamped to 0–100, and with no show recipients the track takes it all, since
 * nobody is left to take the rest. Display only: the legs are sized by
 * `splitTrackAndHost`, never by this.
 */
export function trackSharePct(remotePercentage: number | undefined, hostHasRecipients: boolean): number {
  if (!hostHasRecipients) return 100;
  return Number.isFinite(remotePercentage) ? Math.min(100, Math.max(0, remotePercentage!)) : 100;
}

/** One payee, whatever its name or weight: the address, and the sub-account behind it, whose value
 *  is told apart by case too (one node holds many accounts). */
export function payeeId(r: ValueRecipient): string {
  const text = (v: unknown) => String(v ?? '').trim();
  return [text(r.address).toLowerCase(), text(r.customKey), text(r.customValue)].join('|');
}

/** A payee's weight as `splitSats` counts it: one that is no finite number, or under 0, is 0. `Number`, as there:
 *  a weight from stored data can be a text of digits, and that payee is paid. */
export function payeeWeight(r: ValueRecipient): number {
  const n = Math.max(0, Number(r.split) || 0);
  return Number.isFinite(n) ? n : 0;
}

/** What the boost sheet's header says about the shares. Words only: no leg is sized from it. */
export interface BoostShares {
  /** The track's share of the boost in percent, or null when the block does not let us tell. */
  trackPct: number | null;
  /** The show's own payees INSIDE the block, by reference into `block`. Empty when the show has a leg of its own. */
  hostInside: readonly ValueRecipient[];
}

/**
 * The track's and the show's share of a boost, for a block that may hold both.
 *
 * A live show's channel can send a block with no share of its own (`settings.split`), whose
 * destinations already mix the song's payees and the show's: Homegrown Hits 165 sent seven, the
 * show's three at 1% and the song's four at 99%. `trackSharePct` reads the missing share as the
 * whole redirect, and the header said that the song got 100%.
 *
 * `mixes` is whether the block came as a plain list of payees (the channel, or a live item's own
 * rewritten `<podcast:value>`), and not as a track's own block from its own feed. Only such a block
 * is looked into, and only when it takes the whole boost: a share that the block names stands.
 *
 * The show's part is told only when EVERY payee of the show's own block is in the list, once each,
 * and somebody else is too. A part of them is no proof (an app's fee stands in many blocks), and
 * a payee that is there twice may be the show's or the song's. Then `trackPct` is null, and the
 * header names the payees and claims no share. A block that says 100 and holds nobody of the show is
 * believed.
 *
 * Display only, as `trackSharePct` is: `splitTrackAndHost` sizes the legs, and a mixed block is one leg.
 */
export function boostShares(args: {
  remotePercentage: number | undefined;
  block: readonly ValueRecipient[];
  host: readonly ValueRecipient[];
  mixes: boolean;
}): BoostShares {
  const host = args.host.filter((r) => payeeWeight(r) > 0);
  const pct = trackSharePct(args.remotePercentage, args.host.length > 0);
  if (!args.mixes || pct < 100) return { trackPct: pct, hostInside: [] };
  const block = args.block.filter((r) => payeeWeight(r) > 0);
  const show = new Set(host.map(payeeId));
  const inside = block.filter((r) => show.has(payeeId(r)));
  if (inside.length === 0) return { trackPct: Number.isFinite(args.remotePercentage) ? pct : null, hostInside: [] };
  const found = new Set(inside.map(payeeId));
  if (found.size < show.size || found.size < inside.length || inside.length === block.length) {
    return { trackPct: null, hostInside: [] };
  }
  const sum = (list: readonly ValueRecipient[]) => list.reduce((n, r) => n + payeeWeight(r), 0);
  return { trackPct: 100 - (sum(inside) / sum(block)) * 100, hostInside: inside };
}

/**
 * Who shares a block, biggest first, in one short line: "longy 77%, nmnu 20% and 2 more".
 *
 * The percents are those of the list under the form (`<SplitsPreview>`): a payee's part of the
 * block's whole weight, the ones in `leaveOut` counted in. One payee is a name with no percent, and
 * with two or more nobody reads 100%. A name is cleaned and capped as in the outcome line
 * (`payeeLineName`): it stands in a sentence of ours, beside a percent. '' = nobody.
 */
export function payeeLine(block: readonly ValueRecipient[], leaveOut: readonly ValueRecipient[] = []): string {
  const total = block.reduce((n, r) => n + payeeWeight(r), 0);
  const named = recipientOrder(block).map((i) => block[i]).filter((r) => payeeWeight(r) > 0 && !leaveOut.includes(r));
  if (named.length === 0) return '';
  if (named.length === 1) return payeeLineName(named[0]);
  const part = (r: ValueRecipient) => {
    const pct = (payeeWeight(r) / total) * 100;
    return `${payeeLineName(r)} ${pct < 1 ? '<1' : Math.min(99, Math.round(pct))}%`;
  };
  return named.length === 2
    ? `${part(named[0])} and ${part(named[1])}`
    : `${part(named[0])}, ${part(named[1])} and ${named.length - 2} more`;
}

/**
 * The feed a BOOST names for the track it pays: `remote_feed_guid` on every leg,
 * and the note's tag.
 *
 * The feed the track is really in when resolution learned it (`parentFeedGuid`),
 * else the one the show wrote. An old show can name an album by a feed guid that
 * opens nothing today (`RENUMBERED_ALBUMS`, lib/moved-feeds.ts), and the artist's
 * tools look the song up by what this says. Streaming's `paymentIds` reads the
 * same field; `null` ("known unresolvable") keeps the show's guid here, as a boost
 * always did.
 */
export function boostedFeedGuid(
  split: Pick<ValueTimeSplit, 'remoteItem' | 'parentFeedGuid'> | null | undefined,
): string | undefined {
  return split?.parentFeedGuid ?? split?.remoteItem?.feedGuid;
}

/**
 * What a boost note says about the TRACK a boost paid — its title and artist,
 * which `boostSentence` puts in the note's one sentence, and the track's NIP-73
 * identifiers — or `null` when it says nothing.
 *
 * A boost pressed during a song pays the song (a `<podcast:valueTimeSplit>`
 * window, or a live show's Split Kit block), and the boostagram names it in
 * `remote_feed_guid`/`remote_item_guid`. The public note used to name only the
 * show and the episode, so the artist who was paid appeared nowhere a reader
 * could see. This decides what the note adds, and every rule is about not
 * putting a false or unsafe claim into a signed kind:1 that cannot be edited:
 *
 * - **Only when a TRACK leg settled** — `trackResults` are the legs that paid
 *   the track's block. When the track leg failed and only the show's remainder
 *   went through, the note would name an artist who received nothing. Same
 *   test as `paidAny` (`lib/v4v/boost.ts`): an `ok` 0-sat leg contacted nobody.
 * - **The line needs a title.** An artist alone, or a bare guid, is not
 *   something a reader can recognize. The artist is dropped when it repeats the
 *   title — a single-track release often titles its feed after the song.
 * - **Feed text is flattened and capped.** The title and artist are strings a
 *   feed wrote about itself, and the note may be signed by the SITE through an
 *   unauthenticated route with a capped body; a newline would let a
 *   feed forge a second line of the note.
 * - **An identifier the note already carries is not repeated** — a `musicL`
 *   playlist row already IS the track, so its guids are the note's own.
 * - **An over-long guid is dropped, never truncated** — a truncated guid names
 *   a different item, and the site-sign route rejects a tag value over 512.
 */
export interface BoostNoteTrack {
  /** The song's title, flattened and capped — null when there is none to name. */
  title: string | null;
  /** Its artist, the same way; absent without a title or when it repeats it. */
  artist?: string;
  /** The track's parent feed guid, when it is not the note's show guid. */
  feedGuid?: string;
  /** The track's item guid, when it is not the note's episode guid. */
  itemGuid?: string;
}

const NOTE_TRACK_TEXT_MAX = 120;
const NOTE_TRACK_GUID_MAX = 200;

function noteTrackText(s: string | undefined): string {
  const flat = (s ?? '').replace(/\s+/g, ' ').trim();
  return flat.length > NOTE_TRACK_TEXT_MAX
    // Never half an emoji: a relay makes another id of it and refuses the event.
    ? `${flat.slice(0, NOTE_TRACK_TEXT_MAX - 1).replace(/[\uD800-\uDBFF]$/, '').trimEnd()}…`
    : flat;
}

function noteTrackGuid(g: string | undefined, already: string | undefined): string | undefined {
  const v = g?.trim();
  if (!v || v.length > NOTE_TRACK_GUID_MAX || /\s/.test(v) || v === already) return undefined;
  return v;
}

export function boostNoteTrack(args: {
  split: Pick<ValueTimeSplit, 'title' | 'artist' | 'remoteItem' | 'parentFeedGuid'> | null | undefined;
  trackResults: Pick<BoostResult, 'ok' | 'sats'>[];
  /** The guids the note already tags as its show and its episode. */
  showGuid?: string;
  episodeGuid?: string;
}): BoostNoteTrack | null {
  const { split } = args;
  if (!split) return null;
  if (!args.trackResults.some((r) => r.ok && r.sats > 0)) return null;
  const title = noteTrackText(split.title);
  let artist = noteTrackText(split.artist);
  if (artist.toLowerCase() === title.toLowerCase()) artist = '';
  const feedGuid = noteTrackGuid(boostedFeedGuid(split), args.showGuid);
  const itemGuid = noteTrackGuid(split.remoteItem?.itemGuid, args.episodeGuid);
  if (!title && !feedGuid && !itemGuid) return null;
  return {
    title: title || null,
    ...(title && artist ? { artist } : {}),
    ...(feedGuid ? { feedGuid } : {}),
    ...(itemGuid ? { itemGuid } : {}),
  };
}

/**
 * The item's OWN feed guid, when it lives in a different feed from the one
 * listing it — a row of a `*L` playlist — or `undefined` when the container is
 * its parent.
 *
 * Narrow, the way `queueShowFor` and `payableValue` refuse: BOTH guids must be
 * present to disagree. An item with no guid of its own keeps the container, and
 * so does a container with none — a feed publishing no `<podcast:guid>` is
 * still the parent of its own episodes.
 *
 * **Except a `*L` playlist, which has no episodes of its own** (it publishes no
 * `<item>`), so a row that names a feed is from that feed even when the
 * playlist's own guid is unknown. That is ordinary, not an outage: the ITDV
 * playlist opened by its `…/main/docs/…` URL is not the URL Podcast Index holds
 * (`…/refs/heads/main/docs/…`), and `/api/playlist` answers a preview with no
 * guid, in production as in a test (measured 2026-11-16). The narrow rule then
 * tagged no feed at all, never started the artist lookup, and printed the
 * playlist's author — the CURATOR — as the song's artist.
 *
 * The boost note asks it three times, because each is the container-as-parent
 * mistake in a permanent kind:1: the sentence ("→ ITDV music playlist" named the
 * curator for a song that paid The Doerfels), the `i` tags (the playlist's guid
 * paired with an item from another feed, so no reader could resolve it), and the
 * banner art (the playlist's cover offered for the track).
 */
export function itemFeedGuid(
  podcast: Pick<Podcast, 'podcastGuid' | 'medium'>,
  episode?: Pick<Episode, 'podcastGuid'> | null,
): string | undefined {
  const own = episode?.podcastGuid;
  if (!own) return undefined;
  if (!podcast.podcastGuid) return isPlaylistMedium(podcast) ? own : undefined;
  return own !== podcast.podcastGuid ? own : undefined;
}

/**
 * The one sentence a boost note says about what was boosted:
 *
 *     <sender> boosted N sats to <what>[ by <artist>][ from <where>][ via <app>]
 *
 * **It is a SHARED format now**, not this app's alone: PC20-Nostr's
 * `pc20-boost-notes.md` (#51, merged 2026-11-17) made it every one of Chad's
 * apps' sentence, from this one. A change in wording is a PR there first.
 *
 * WHAT GETS THE SATS COMES FIRST, WHERE IT WAS FOUND SECOND. The note used to
 * say `boosted N sats → <show>` and put the episode, then the song, on lines of
 * their own, so the arrow pointed at the show whatever was paid. Chad, on
 * rev.hodl's note (b1d67bdd…, 2026-11-16), which read "boosted 121 sats → ITDV
 * music playlist / 📻 Sing For You" while the playlist was paid nothing: *"if
 * it said … boosted 121 sats to Sing For You from the ITDV music playlist,
 * maybe it would make a little more sense"* — and the wording was never worked
 * on, so the pattern is every note's, not the playlist's alone.
 *
 * - **A song inside the item** (`song`, from `boostNoteTrack`, so only when a
 *   track leg settled) is the WHAT, and the item is where it played:
 *   `to <song> by <artist> from <episode> of <show>`.
 * - **An item** is the what and the show is the where. On a feed whose rows are
 *   songs (`playsAsTracks`) it says who made it: a playlist row's artist comes
 *   from the caller (`itemArtist`, looked up), an album track's from the album's
 *   own `author`. A playlist's author is its curator and never a `by`. An
 *   EPISODE never says `by` — a podcast's author is its host.
 * - **No item**, or one with no title, is a boost to the show — and an ALBUM
 *   says who made it (Chad, 2026-11-16: *"ChadF boosted 100 sats to Disco Swag
 *   - The Album by The Doerfels"*).
 * - **`by` is dropped only when it equals the WHAT** (the format's rule 6), so
 *   `to Kurtis by kurtis` reads `to Kurtis`, while a track on a self-titled
 *   album keeps it: `to Sing For You by The Doerfels from The Doerfels`.
 * - **`via <app>` ends every sentence** (rule 7; Chad: *"Yes, add the app."*):
 *   the boostagram's `app_name`, so the note names the app the payment named.
 * - The amount is the one the sender meant (invariant 7), never the settled sum.
 *
 * Every name is a string a feed wrote about itself, and this sentence may be
 * signed by the SITE, so each goes through `noteTrackText`: a newline would let
 * a feed forge a line of the note. A part that comes out empty is left out with
 * its word, so the sentence never reads "to " or "from " with nothing after it.
 */
export function boostSentence(a: {
  sender?: string;
  sats: number;
  show: Pick<Podcast, 'title' | 'author' | 'medium' | 'podcastGuid'>;
  item?: Pick<Episode, 'title' | 'podcastGuid'> | null;
  /** A playlist row's artist, looked up — display only. */
  itemArtist?: string;
  /** The song inside the item a track leg paid. */
  song?: { title: string; artist?: string } | null;
  /** The app the listener used — the boostagram's `app_name`. */
  via?: string;
}): string {
  const sender = noteTrackText(a.sender);
  const showTitle = noteTrackText(a.show.title);
  const itemTitle = noteTrackText(a.item?.title);
  const songTitle = noteTrackText(a.song?.title);
  const tracks = playsAsTracks(a.show);
  // A music feed's author is who made it — except a playlist's, the curator's.
  const albumArtist = tracks && !isPlaylistMedium(a.show) ? noteTrackText(a.show.author ?? undefined) : '';
  let what: string;
  let by = '';
  let where = '';
  if (songTitle) {
    what = songTitle;
    by = noteTrackText(a.song?.artist);
    where = itemTitle && showTitle ? `${itemTitle} of ${showTitle}` : itemTitle || showTitle;
  } else if (itemTitle) {
    what = itemTitle;
    // A playlist's author is its CURATOR: a row says "by" only when its own
    // artist was looked up, and a row naming no feed of its own says nothing.
    if (tracks) {
      by = a.item && itemFeedGuid(a.show, a.item) ? noteTrackText(a.itemArtist) : albumArtist;
    }
    where = showTitle;
  } else {
    what = showTitle;
    by = albumArtist;
  }
  return `${sender ? `${sender} boosted` : 'Boosted'} ${a.sats} sats${sentenceTail(what, by, where, noteTrackText(a.via))}`;
}

/** `[ to <what>[ by <artist>]][ from <where>][ via <app>]`, of names that `noteTrackText` cleaned. */
function sentenceTail(what: string, by: string, where: string, via: string): string {
  // No "by" without a "to": "boosted 100 sats by X" names X as the booster.
  const artist = what && by.toLowerCase() !== what.toLowerCase() ? by : '';
  return (what ? ` to ${what}` : '') + (artist ? ` by ${artist}` : '') + (where ? ` from ${where}` : '') + (via ? ` via ${via}` : '');
}

/** The page of a show, or of an item in it, on this app's site at `origin` (`siteLandingUrl`). Here
 *  because the server writes it too, into the record that the site signs. */
export function landingUrl(origin: string, feedGuid: string, itemGuid?: string): string {
  const url = `${origin}/?podcast=${encodeURIComponent(feedGuid)}`;
  return itemGuid ? `${url}&episode=${encodeURIComponent(itemGuid)}` : url;
}

/**
 * The sentence of a streamed payment's public record (kind 3369, its `alt`): the boost note's,
 * with another start (PC20-Nostr `nip-value-playback-events.md`, rule 11). It names nobody: the
 * key that signs the record is the person. `episode` and `show` are where it was heard. Sats are
 * rounded DOWN: a record never says more than what settled.
 */
export function streamSentence(a: { msat: number; what?: string; artist?: string; episode?: string; show?: string; via?: string }): string {
  const where = [noteTrackText(a.episode), noteTrackText(a.show)].filter(Boolean).join(' of ');
  return `${Math.floor(a.msat / 1000)} sats streamed${sentenceTail(noteTrackText(a.what), noteTrackText(a.artist), where, noteTrackText(a.via))}`;
}

/**
 * Does a note's body already end a line with ` via <client>`? Then the card's
 * own `via <client>` label would say it a second time.
 *
 * The shared boost-note format (PC20-Nostr `pc20-boost-notes.md`, rule 7) ends
 * every sentence with ` via <app>`, and this app's notes carry the same name in
 * their `client` tag. Only the END of a line counts, ignoring case: a message
 * that mentions "via X" mid-line is not the sentence, and a receiver bot's
 * `📱 via Fountain` names a different app than its own `client` tag. A plain
 * string test, never a RegExp built from the tag — the tag is anyone's text.
 */
export function noteNamesClient(content: string, client: string | null | undefined): boolean {
  const want = ` via ${(client ?? '').trim()}`.toLowerCase();
  if (want === ' via ') return false;
  return content.split('\n').some((line) => line.trimEnd().toLowerCase().endsWith(want));
}

/**
 * BOOST ALL's own body (`contentOverride`): the sentence in `boostSentence`'s
 * order — the sats, WHAT they went to, then where — and one bullet per paid
 * track. Every name goes through `noteTrackText`, as in `boostSentence`: for a
 * signed-out user the SITE signs this note, so a show or track title carrying
 * a newline would add a line of its own choosing under the site's key. `each`
 * is the per-track breakdown the modal computes from numbers alone, and it
 * comes before ` via <app>` (the shared format's rule 9).
 */
/**
 * The most tracks a BOOST ALL note lists by name. The list is the one part of
 * that body with no maximum of its own — one bullet per paid track, and a DJ
 * mix pays dozens — while the site-sign route refuses the WHOLE note past its
 * limit, after the sats have moved. So the note names the first twenty and
 * counts the rest; its sentence keeps the full count.
 */
export const BOOST_ALL_LISTED_MAX = 20;

export function boostAllLines(a: {
  sender?: string;
  sats: number;
  count: number;
  showTitle?: string;
  each: string;
  tracks: string[];
  /** The app the listener used — the summary boostagram's `app_name`. */
  via?: string;
}): string[] {
  const sender = noteTrackText(a.sender);
  const via = noteTrackText(a.via);
  const show = noteTrackText(a.showTitle);
  const tracks = a.tracks.map(noteTrackText).filter(Boolean);
  const sentence = `${sender ? `${sender} boosted` : 'Boosted'} ${a.sats} sats`
    + ` to ${a.count} track${a.count === 1 ? '' : 's'}`
    + (show ? ` from ${show}` : '')
    + a.each
    + (via ? ` via ${via}` : '');
  if (!tracks.length) return [sentence];
  const listed = tracks.slice(0, BOOST_ALL_LISTED_MAX).map((t) => `• ${t}`);
  const more = tracks.length - BOOST_ALL_LISTED_MAX;
  return [sentence, '', ...listed, ...(more > 0 ? [`• and ${more} more`] : [])];
}

// FNV-1a hash → a stable non-negative 31-bit integer, for deterministic numeric
// IDs (e.g. synthesizing an Episode.id from a guid) that survive reloads.
/**
 * The visible word when a control names its TARGET rather than its action —
 * `[♡ SHOW]` / `[♡ EPISODE]`, `[↗ ALBUM]` / `[↗ TRACK]`.
 *
 * The vocabulary is central on purpose: two surfaces inventing their own nouns
 * is how "EPISODE" and "TRACK" come to mean the same thing on two screens.
 * `isMusicMedium` is the same gate the rest of the app branches on, so a music
 * feed says ALBUM/TRACK everywhere or nowhere.
 *
 * It lives in `lib/util.ts` rather than in `fav-heart.tsx`, where it started,
 * because the hearts are no longer the only control that needs it: the
 * fullscreen player names its two SHARE targets with the same words. That is
 * the `showShareUrl` situation again — the alternative was one component
 * importing another for a string.
 */
/**
 * The author line, or `null` when it would only repeat the title.
 *
 * **Most feeds set `<itunes:author>` to the show's own name**, so a surface that
 * renders the title and then the author prints the same words twice. Reported
 * from an iPhone on 2026-09-21 with a screenshot of the fullscreen player:
 * "Our Big Dumb Mouth" under "Our Big Dumb Mouth", the second line adding
 * nothing but height on the screen where height is scarcest — the cover is
 * capped by the room left under it, so every wasted line shrinks the artwork.
 *
 * FOUR SURFACES pair these, and all four showed it: `<FullscreenPlayer>` twice
 * (the audio and video layouts), the episode list's show header, `<Podroll>`
 * and the carried-favorite row. One helper rather than four guards, for the
 * reason the conventions table gives: the fourth copy is the one that drifts.
 *
 * **The comparison is normalised, not `===`.** A feed that writes "Our Big Dumb
 * Mouth " or "our big dumb mouth" means the same thing and would defeat a bare
 * equality test — and getting it wrong here costs the duplicate line this
 * exists to remove, so the loose test is the safe direction. It only ever
 * HIDES a line; nothing is lost that the title did not already say.
 */
export function authorLine(
  title: string | null | undefined,
  author: string | null | undefined,
): string | null {
  const a = (author ?? '').trim();
  if (!a) return null;
  const norm = (v: string) => v.toLowerCase().replace(/\s+/g, ' ').trim();
  return norm(a) === norm(title ?? '') ? null : a;
}

export function targetWord(kind: 'feed' | 'item', podcast?: Podcast | null): string {
  // The two halves key off DIFFERENT gates on purpose. The container word
  // follows `isPlaylistMedium`: a curated list is not an ALBUM, which would
  // claim one artist's release. The item word follows `playsAsTracks`, because
  // a `podcastL` playlist is a playlist whose items are EPISODES — so
  // "PLAYLIST · EPISODE" is a real and correct pairing, and reading the item
  // word off the container's medium would call them tracks.
  const playlist = !!podcast && isPlaylistMedium(podcast);
  const tracks = !!podcast && playsAsTracks(podcast);
  // A publisher feed is an ARTIST: it lists albums and plays nothing itself.
  if (kind === 'feed' && podcast?.medium?.toLowerCase() === 'publisher') return 'ARTIST';
  if (kind === 'feed') return playlist ? 'PLAYLIST' : tracks ? 'ALBUM' : 'SHOW';
  return tracks ? 'TRACK' : 'EPISODE';
}

/**
 * The sentence a splits list shows when the value block carries a `fee="true"`
 * recipient. Null when it does not, so a caller renders nothing.
 *
 * WHY THIS SENTENCE EXISTS, given that nothing about the money is wrong. A
 * `split` is a WEIGHT, and a fee recipient's weight sits in the denominator
 * with everyone else's — so a block written as 45/45/10 "plus a 1% fee" really
 * totals 101, and every artist is paid 100/101 of the share the publisher
 * meant to give them. That is the spec: `podcast:value` v1.4 says a fee's
 * percentage is "taken off the top of the entire transaction amount". But it is
 * invisible, and what it surfaces as is percentages that carry a decimal and do
 * not add up to 100 — which reads as a rounding bug in this app rather than as
 * a fact about the feed. It was reported as one.
 *
 * NAMED WHEN THERE IS ONE FEE PAYEE, unnamed when there are several.
 * "Podcastindex.org" is the thing the reader can go and look up; a list of
 * three is longer than the fact is worth.
 *
 * It lives here rather than in either component for the `targetWord` reason
 * above: two splits surfaces render this — the boost modal's `<SplitsPreview>`
 * and the read-only `<ValueSplitRows>` — and they are deliberately NOT one
 * component (see the note in `value-split-rows.tsx`), so the only thing they
 * can share is the string.
 */
export function feeNote(
  recipients: readonly Pick<ValueRecipient, 'name' | 'fee'>[],
): string | null {
  const fees = recipients.filter((r) => r.fee);
  if (!fees.length) return null;
  const name = fees.length === 1 ? fees[0].name?.trim() : '';
  return name
    ? `${name}’s fee comes out of your boost, not on top of it.`
    : 'Fees come out of your boost, not on top of it.';
}

/**
 * Canonical deep link to a show, to one episode of it, or to one MOMENT in
 * that episode: the site ROOT with `?podcast=<guid>`, plus `&episode=<itemGuid>`
 * when one is given, plus `&t=<seconds>` when a start position is given. Null
 * when there's no podcast guid (nothing stable to link to) or during SSR.
 *
 * All three params are restored by the same `<HomePage>` mount effect, which
 * resolves the show, opens that episode and then starts it at `t`, so an
 * episode link is a real deep link rather than a show link with a suffix.
 * `episodeGuid` is optional because the show header shares a show and the
 * player shares what is playing — one function so the two can't drift into
 * different links for the same episode, which is exactly what happened to the
 * show link before it lived here.
 *
 * **`startSec` is written only alongside an `episodeGuid`, and only above
 * zero.** A timestamp indexes INTO an episode, so `?podcast=&t=` would be a
 * show link carrying a number about nothing — and a caller that passes a
 * position for an episode whose guid it does not have has already lost the
 * link it meant to build, which is the failure `<ShareTargets>` documents at
 * `components/fullscreen-player.tsx`. Zero is excluded because a row at 0:00
 * is the episode's own start: `t=0` would differ from the plain episode link
 * in noise alone. It is FLOORED because a chapters JSON `startTime` is
 * fractional (`5045.605`) while the row that offers the link reads as a whole
 * second; `lib/v4v/streaming.ts` floors the boostagram `ts` for the same
 * reason.
 *
 * **The root, not the current pathname**, and that distinction is the whole
 * function. `?podcast=` is restored by exactly one thing — `<HomePage>`'s
 * mount effect, which only ever runs on `/`. Every other route ignores it. So
 * `origin + pathname`, which is what this shipped as, produces a link that
 * opens the page the sharer happened to be standing on and silently drops the
 * show: `/npub/<npub>?podcast=…` renders a boost explorer, `/favorites?podcast=…`
 * renders a favorites list. The bug is invisible to the person sharing,
 * because the copy succeeds and the URL looks right.
 *
 * It reaches every route, not just the one you would guess: `<FullscreenPlayer>`
 * is mounted in `app/layout.tsx`, so its SHARE button is live wherever the user
 * is while something plays.
 *
 * Lives here rather than in either component because both need it and
 * `fullscreen-player` importing from `lists` is the component-to-component edge
 * that already caused one module cycle in this repo (podroll ↔ lists, fixed by
 * moving <FavHeart> out). Two private `ShareButton` copies had already drifted
 * into two different URLs for the same show before it was centralized here.
 *
 * **A playlist's link says `?playlist=<guid>` and an album's `?album=<guid>`**
 * (`showLinkParam`), so pass the show with its `medium`. A caller that passes
 * only `{ podcastGuid }` gets `?podcast=`, which is what the boost modals do for
 * the NIP-73 hints they sign: `?podcast=` opens every kind of show, and the
 * hints keep the one spelling every note signed before this carries.
 *
 * **A PLAYLIST WITH NO GUID is linked by its FEED URL: `?playlist=<feed url>`**
 * (Chad, 2026-12-04, on a v4vmusic.com playlist Podcast Index does not hold:
 * "these v4vmusic playlist need a share link for them on bmb with a bmb link").
 * Such a record is built from the RSS alone (`previewPodcastFromChannel`), so
 * it has no guid to link by, and the SHARE tile rendered nothing. The feed URL
 * is the spelling `readPlaylistParam` reads back and `<HomePage>` restores
 * through `/api/playlist`, and the address bar already says it (`viewUrl`
 * writes `podcastGuid ?? url`), so the link opens the same page on a fresh
 * browser. Three gates, all needed: a playlist medium (only a playlist has a
 * restore by URL; an album or a podcast with no guid would land on browse), an
 * http(s) URL through `httpUrl` (a `?playlist=` link supplies this string, so a
 * `javascript:` one must reach no clipboard), and NO `episodeGuid` — the
 * restore finds an episode by the show's PI id, which this record does not
 * have, so an episode link would quietly open the playlist instead. A guid
 * always wins. A caller that passes only `{ podcastGuid }` (the boost notes,
 * `/live`) never reaches this branch, so no feed URL goes into a signed note.
 * Pinned by `check:playlistrss`.
 *
 * `origin` is for a link that leaves with a payment (`boostPageUrl`): it names
 * the site, and not the preview or the home-network address of this page.
 */
export function showShareUrl(
  show: Pick<Podcast, 'podcastGuid' | 'medium' | 'url'> | undefined,
  episodeGuid?: string,
  startSec?: number,
  origin: string | undefined = typeof window === 'undefined' ? undefined : window.location.origin,
): string | null {
  if (!origin) return null;
  const podcastGuid = show?.podcastGuid;
  if (!podcastGuid) {
    // A Nostr-only playlist is shared by its naddr, which is its `url`.
    const naddr = show && !episodeGuid && isPlaylistMedium(show) && isNostrPlaylistRef(show.url) ? show.url!.trim() : null;
    const feedUrl = naddr ?? (show && !episodeGuid && isPlaylistMedium(show) ? httpUrl(show.url) : null);
    if (!feedUrl) return null;
    const url = new URL('/', origin);
    url.searchParams.set('playlist', feedUrl);
    return url.toString();
  }
  const url = new URL('/', origin);
  url.searchParams.set(showLinkParam(show), podcastGuid);
  if (episodeGuid) url.searchParams.set('episode', episodeGuid);
  if (episodeGuid && startSec !== undefined && Number.isFinite(startSec) && startSec > 0) {
    url.searchParams.set('t', String(Math.floor(startSec)));
  }
  return url.toString();
}

/**
 * A random UUID that also works in an INSECURE context.
 *
 * `crypto.randomUUID` is secure-context-only. Over `http://<LAN-IP>` — which is
 * how this app is tested on a phone — it is simply absent, and a bare call
 * throws `TypeError`. Inside a `try` that costs one operation. Outside one it
 * is fatal: `openContext` runs from the streaming engine's bare
 * `setInterval(tick)` callback, so a throw there stops every later tick from
 * ever opening a context — no accrual, no meter, no payments, and nothing in
 * the console to read.
 *
 * `crypto.getRandomValues` is NOT secure-context-only, so the first fallback is
 * still a real v4 UUID; only the third is not. These ids are correlation tags —
 * a boostagram `uuid`, a streaming session id — never secrets, never keys, so
 * that last resort is sound. **Do not reach for this where unpredictability is
 * a security property.**
 */
export function randomId(): string {
  const c: Crypto | undefined = typeof globalThis.crypto === 'object' ? globalThis.crypto : undefined;
  if (typeof c?.randomUUID === 'function') return c.randomUUID();
  const bytes = new Uint8Array(16);
  if (typeof c?.getRandomValues === 'function') c.getRandomValues(bytes);
  else for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6] & 0x0f) | 0x40; // version 4
  bytes[8] = (bytes[8] & 0x3f) | 0x80; // variant 1
  const hex = Array.from(bytes, (n) => n.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function fnvHash(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h & 0x7fffffff;
}

/**
 * The episode id a DOWNLOAD plays back under — which is a money fact, not a
 * React key.
 *
 * A download is rebuilt into an `Episode` with no network, and that object is
 * handed to everything a streamed one is: `/api/value-splits` and the streaming
 * split cache key off `episode.id`, and so does every boostagram's `itemID`.
 * The rebuild used to synthesise `id` from the FEED id, so `/api/value-splits`
 * asked for an episode whose id was its show's, answered 404, and every
 * `<podcast:valueTimeSplit>` window on a downloaded episode streamed to the
 * host instead of the song — while the boostagram named the feed as the item.
 *
 * So the record keeps the id the episode was LISTED under (`episodeId`), and a
 * download plays back under exactly the identity it had before it was saved.
 * A record written before that field existed falls back to the id the RSS path
 * already gives an episode Podcast Index has not indexed, `-fnvHash(guid)`,
 * which is the right answer for those and a distinct, non-colliding one for
 * the rest. `||`, not `??`, on the guid: a feed can publish `<guid></guid>`,
 * and `''` would give every such episode of every feed the same id.
 */
export function downloadEpisodeId(r: {
  episodeId?: number | null;
  itemGuid?: string | null;
  enclosureUrl: string;
}): number {
  if (typeof r.episodeId === 'number' && Number.isInteger(r.episodeId) && r.episodeId !== 0) {
    return r.episodeId;
  }
  return -fnvHash(r.itemGuid || r.enclosureUrl);
}

/**
 * The Podcast Index id of the feed a DOWNLOAD's item lives in, or 0 when it is
 * not known — what `/downloads` rebuilds the episode and its show with, so
 * what SHOW opens and what a boost from there names in `feedID`.
 *
 * A read-time fallback, never a migration: a playlist track saved before
 * 2026-12-10 stored the PLAYLIST's id (`ownFeedId` has the history), and its
 * record still says so. Every download record keeps the id the row was listed
 * under (`episodeId`, since #421), so `ownFeedId`'s row-id test finds those.
 */
export function downloadFeedId(r: {
  episodeId?: number | null;
  itemGuid?: string | null;
  enclosureUrl: string;
  feedId?: number | null;
  feedGuid?: string | null;
}): number {
  return ownFeedId({
    id: downloadEpisodeId(r),
    guid: r.itemGuid || undefined,
    podcastGuid: r.feedGuid || undefined,
    feedId: r.feedId ?? 0,
  });
}

/**
 * Which feed a DOWNLOAD records as the item's own (`DownloadRecord.feedGuid`),
 * and whether the show the press was handed is that feed — the test that lets
 * its title, cover and medium onto the record (`DownloadManager`'s
 * `parentFeed`). A money fact: `/downloads` rebuilds the episode with
 * `podcastGuid: record.feedGuid`, and the player asks `/api/item-value` who the
 * track pays with exactly that guid.
 *
 * **A LIST FEED IS NEVER THE PARENT OF WHAT IT LISTS.** A row's own DOWNLOAD
 * (the `⋯` menu's tile, the fullscreen player's) hands `download()` the list's
 * show, and on a `musicL` page that is the PLAYLIST. The guid fallback below is
 * right for an album, whose rows Podcast Index often lists with no
 * `podcastGuid`, and wrong for a playlist: a track naming none took the
 * playlist's guid, title, cover and `musicl` as its own. Measured on production
 * 2026-12-10: `/api/item-value` asked under a playlist's guid answers
 * `{ read: true, value: null }` (the curator's channel block never stands in),
 * so BOOST on `/downloads` read "Episode has no value block" and the ARTIST
 * could not be paid. DOWNLOAD PLAYLIST (#882) avoided it by passing no show.
 *
 * Same two signals as `payableValue`, and as narrow: the MEDIUM refuses the
 * container outright; the GUIDS refuse only when both are present and disagree.
 * A track that names its own feed keeps it either way; one on a playlist that
 * names none keeps NO guid, which `/downloads` handles: the player asks
 * `/api/item-value` by the row's own `feedId`, and `groupDownloads` files the
 * download under that id.
 *
 * The heart, "+ PLAYLIST" and the like button take their feed guid from this
 * same rule, through `favoriteIdsFor` below: they had the same fallback, and
 * the heart's kind:10333 has no undo.
 */
export function downloadParentFeed(
  episode: Pick<Episode, 'podcastGuid'>,
  podcast: Pick<Podcast, 'podcastGuid' | 'medium'> | null | undefined,
): { feedGuid: string | undefined; containerIsParent: boolean } {
  const container = podcast && !isPlaylistMedium(podcast) ? podcast : null;
  const feedGuid = episode.podcastGuid ?? container?.podcastGuid;
  return {
    feedGuid,
    containerIsParent: !!container?.podcastGuid && container.podcastGuid === feedGuid,
  };
}

/**
 * The id `/api/playlist` gives a row it builds ITSELF: a row the playlist
 * database answered (`lib/playlist-db.ts`) and a placeholder for a ref nothing
 * resolved (the route's `placeholder`). One expression, so the two producers
 * and `ownFeedId`'s test for their legacy rows cannot drift.
 */
export function playlistRowId(feedGuid: string, itemGuid: string): number {
  return -fnvHash(`${feedGuid}:${itemGuid}`);
}

/** Did `/api/playlist` build this row itself (`playlistRowId`)? */
function builtByPlaylistRoute(episode: Pick<Episode, 'id' | 'guid' | 'podcastGuid'>): boolean {
  return !!episode.podcastGuid && !!episode.guid && episode.id === playlistRowId(episode.podcastGuid, episode.guid);
}

/**
 * The Podcast Index id of the feed this item LIVES in, or 0 when it is not
 * known ("0 = not known", as `episodeFromFavorite` and the downloads record
 * read it). A money fact and a navigation fact: SHOW on `/downloads` opens
 * this id, and a boostagram's `feedID` names it.
 *
 * **A LIST FEED'S ID IS NEVER THE ID OF WHAT IT LISTS.** Until 2026-12-10 the
 * playlist route stamped the PLAYLIST's id on every row it built itself (66 of
 * 67 rows on Lightning Thrashes): the playlist database has no Podcast Index
 * id for a track, and the route passed its own. Those rows went into
 * downloads, the queue, play history and CDN-cached pages, so three tests
 * refuse the id here, each narrow:
 *
 *  - the row's `id` is `playlistRowId(podcastGuid, guid)`: only the route
 *    builds that id, and every row it built carried the container's id;
 *  - the container handed in is a playlist (`isPlaylistMedium`) and the row
 *    names its id;
 *  - the container names a different feed guid than the row and the row names
 *    its id (the `payableValue` test: both guids present and disagreeing).
 *
 * A row on an album that Podcast Index lists with no `podcastGuid` keeps the
 * album's id: a feed with no guid is still the parent of its own items.
 */
export function ownFeedId(
  episode: Pick<Episode, 'id' | 'guid' | 'feedId' | 'podcastGuid'>,
  container?: Pick<Podcast, 'id' | 'podcastGuid' | 'medium'> | null,
): number {
  const id = episode.feedId;
  if (typeof id !== 'number' || !Number.isInteger(id) || id <= 0) return 0;
  if (builtByPlaylistRoute(episode)) return 0;
  if (container && id === container.id) {
    if (isPlaylistMedium(container)) return 0;
    if (container.podcastGuid && episode.podcastGuid && container.podcastGuid !== episode.podcastGuid) return 0;
  }
  return id;
}

/**
 * What a feed with no title is called: its host, never its address. The title
 * goes into each payment record and into a boost note, and the address can be a
 * listener's key (`boostagramFeedUrl`).
 */
export function untitledFeedName(url: string): string {
  try { return new URL(url).hostname || 'Untitled'; } catch { return 'Untitled'; }
}

/**
 * The boostagram's `url`: the feed the boost was heard on, or none. Every
 * boostagram builder reads the field through this.
 *
 * **A feed that was opened by its own address sends none** (Chad, 2027-01-02:
 * "leave it out"). It can be a members' feed, whose address is the listener's
 * key, and each payee, their apps and BoostBox keep this record. Only an
 * address that Podcast Index lists is surely public: a positive id. A negative
 * id, `isPreview` and id 0 (a copy that no longer knows) are not. A playlist
 * that this app serves (`hostedFeedPrefix`, `COMMUNITY_FEED_PREFIX`) has a
 * negative id too, and its address is public. Same refusals as `boostPageUrl`.
 *
 * A Nostr-only playlist has NO feed — its `url` is an `naddr1…`
 * (lib/nostr/playlists.ts) — so it sends none either: the field is an RSS
 * address to every receiver that reads it (Helipad, the aggregators).
 */
export function boostagramFeedUrl(
  podcast: Pick<Podcast, 'id' | 'url' | 'isPreview'>,
  hostedFeedPrefix: string,
): string | undefined {
  if (!podcast.url || isNostrPlaylistRef(podcast.url)) return undefined;
  const listed = podcast.id > 0 && !podcast.isPreview;
  return listed || podcast.url.startsWith(hostedFeedPrefix) ? podcast.url : undefined;
}

/**
 * A boostagram's `feedID`: the show's Podcast Index id, or ABSENT when it is
 * not known. `feedID` is optional on the wire; a made-up one names another
 * feed in a payment record the recipient keeps. So an id below 0, which this
 * app makes for a feed that it read itself, is not sent (bob, 2027-01-02).
 *
 * `podcast` is the show the boost names, and on a playlist page that is the
 * playlist ON PURPOSE: the primary fields name where the listener was and
 * `remote_*` names the track (docs/money-boosts.md). This also refuses two
 * things: an id of 0 (a `/downloads` row or a queued playlist track whose own id
 * is not known), and a show REBUILT from a legacy playlist row (`ownShowOf`
 * under the id that row carried, which was the playlist's — a queue or history
 * entry saved before the fix).
 */
export function boostFeedId(
  podcast: Pick<Podcast, 'id' | 'medium'>,
  episode?: Pick<Episode, 'id' | 'guid' | 'feedId' | 'podcastGuid'> | null,
): number | undefined {
  if (!(podcast.id > 0)) return undefined;
  if (episode && !isPlaylistMedium(podcast) && podcast.id === episode.feedId && builtByPlaylistRoute(episode)) {
    return undefined;
  }
  return podcast.id;
}

/**
 * A boostagram's `itemID`: the episode's Podcast Index id, or absent. An id
 * that this app made names nothing outside it: below 0 (an episode read from
 * RSS, a song on a playlist), or the one of a live stream that is on Nostr
 * only. `episode_guid` names the episode either way.
 */
export function boostItemId(episode?: Pick<Episode, 'id' | 'liveHostPubkey'> | null): number | undefined {
  return episode && episode.id > 0 && !episode.liveHostPubkey ? episode.id : undefined;
}

/**
 * What a heart, a like or "+ PLAYLIST" names for this item: the item guid,
 * the guid of the feed it lives in, its own Podcast Index id, and whether the
 * container handed in is that feed (the test that lets the container's title,
 * cover, URL and medium onto the favorite). Null when there is no feed guid to
 * name: NO HEART, the rule for every item with no canonical identifier.
 *
 * The feed guid follows `downloadParentFeed`: on a playlist a track that names
 * no feed of its own gets NO guid, never the playlist's. The kind:10333 this
 * feeds is a shared event with no undo, so a guessed guid there is public and
 * permanent. `||` on the item's guid: an empty `podcastGuid` is no guid.
 */
export function favoriteIdsFor(
  episode: Pick<Episode, 'id' | 'guid' | 'feedId' | 'podcastGuid'>,
  podcast: Pick<Podcast, 'id' | 'podcastGuid' | 'medium'> | null | undefined,
): { itemGuid: string; feedGuid: string; feedId: number | undefined; containerIsParent: boolean } | null {
  if (!episode.guid) return null;
  const { feedGuid, containerIsParent } = downloadParentFeed({ podcastGuid: episode.podcastGuid || undefined }, podcast);
  if (!feedGuid) return null;
  return {
    itemGuid: episode.guid,
    feedGuid,
    feedId: ownFeedId(episode, podcast) || undefined,
    containerIsParent,
  };
}

/**
 * The two guids by which an item may go to the person's other devices (the now-playing note,
 * the synced queue), or null: a live show, an item with no guids, and a feed opened by its own
 * address (a negative id), which can be private.
 */
export function syncPairOf(item: QueueItem): { feedGuid: string; itemGuid: string } | null {
  const ids = item.episode.liveStatus ? null : favoriteIdsFor(item.episode, item.podcast);
  return ids && !openedByAddress(item) ? { feedGuid: ids.feedGuid, itemGuid: ids.itemGuid } : null;
}

/** Was the feed that holds this item opened by its own address (a negative id)? It can be private. */
function openedByAddress({ episode, podcast }: {
  episode: Pick<Episode, 'feedId' | 'podcastGuid'>;
  podcast: Pick<Podcast, 'id' | 'podcastGuid' | 'medium' | 'isPreview'>;
}): boolean {
  const { containerIsParent } = downloadParentFeed({ podcastGuid: episode.podcastGuid || undefined }, podcast);
  return episode.feedId < 0 || (containerIsParent && (podcast.id < 0 || !!podcast.isPreview));
}

/**
 * This app's own page of what was boosted: `boost_link` of a BoostBox record (bLIP-10: "App specific
 * URL containing route to podcast, episode, and timestamp at time of boost"). Undefined: no good page,
 * and the record then has no such field. `origin` is `BRAND.origin`; `atSec` is the boostagram's `ts`.
 *
 * **The record is public, so this refuses what `paidPlaces` refuses:** a feed that was opened by its
 * own address can be private, and a copy (feed id 0) no longer knows. A row that `/api/playlist` built
 * has no feed id either, but its guids came from a public list. No feed `url` is ever handed on,
 * because `showShareUrl` links a playlist without a guid by it.
 *
 * A song on a playlist links to its own feed: the playlist's feed does not hold the item. A song
 * INSIDE an episode is not known here, on purpose: the link is the episode that was played, the same
 * pair as the record's `feed_guid` and `item_guid`. Pinned by `check:boostlink`.
 */
export function boostPageUrl(
  origin: string,
  podcast: Pick<Podcast, 'id' | 'podcastGuid' | 'medium' | 'isPreview'>,
  episode: Pick<Episode, 'id' | 'guid' | 'feedId' | 'podcastGuid' | 'unresolved' | 'liveStatus'> | null | undefined,
  atSec: number,
): string | undefined {
  const link = (feedGuid: string | undefined, medium: string | undefined, itemGuid?: string, sec?: number) =>
    (feedGuid && showShareUrl({ podcastGuid: feedGuid, medium }, itemGuid, sec, origin)) || undefined;
  if (!episode) return podcast.id > 0 && !podcast.isPreview ? link(podcast.podcastGuid, podcast.medium) : undefined;
  const { feedGuid, containerIsParent } = downloadParentFeed({ podcastGuid: episode.podcastGuid || undefined }, podcast);
  const indexed = episode.feedId > 0 || (builtByPlaylistRoute(episode) && !episode.unresolved);
  if (!episode.guid || !indexed || openedByAddress({ episode, podcast })) return undefined;
  return link(feedGuid, containerIsParent ? podcast.medium : undefined, episode.guid, episode.liveStatus ? undefined : atSec);
}

/** What one streamed payment was for, and where it was heard, by guid and by name. */
export interface PaidPlace {
  feed: string;
  item?: string;
  title?: string;
  artist?: string;
  /** Its feed may say who made it: a song, whose artist nobody here knows. */
  findArtist?: true;
  /** Nothing here says that it is in the PUBLIC feed: ask for the item too, and take its words from there. */
  ask?: true;
  /** The episode in which a song was heard, in the feed of that episode. */
  episode?: { feed: string; item?: string; title?: string; ask?: true };
  /** The show, the album or the playlist it was heard in. `hosted`: a playlist that this app serves. */
  show?: { feed: string; title?: string; hosted?: true };
}

/**
 * The places that the public record of a streamed payment may name, or null: NO record. `paid` is
 * what the payment itself names (`paymentIds`, lib/v4v/streaming.ts), and `split` the song window
 * that it paid, if it did.
 *
 * **A feed that was opened by its own address can be private** (a members' feed), so it is never
 * named: paid, there is no record; heard in, that part is left out, its title too. The caller
 * asks Podcast Index for each feed that is named here, and drops what it does not know.
 *
 * **A copy forgets that** (a download, a favorite, a row of the queue): its feed id is 0, "not
 * known", for a private feed and for some public ones, beside the public show's guid. `ask` says
 * so: the item itself must be in that feed at Podcast Index.
 */
export function paidPlaces(
  item: QueueItem,
  paid: { feedGuid?: string; itemGuid?: string },
  split: ValueTimeSplit | undefined,
  hostedFeedPrefix: string,
): PaidPlace | null {
  const { episode, podcast } = item;
  const { feedGuid: feed, itemGuid } = paid;
  const copy = !(episode.feedId > 0);
  const closed = openedByAddress(item) || (copy && !episode.guid);
  const own = downloadParentFeed({ podcastGuid: episode.podcastGuid || undefined }, podcast);
  const ask = copy || undefined;
  if (!feed || (feed === own.feedGuid ? closed : !split)) return null;
  const named = <T extends object>(x: T): T => Object.fromEntries(Object.entries(x).filter(([, v]) => v)) as T;
  let show: PaidPlace['show'];
  if (isPlaylistMedium(podcast)) {
    const hosted = playlistBoostContext(podcast, episode, hostedFeedPrefix).hosted;
    if (podcast.podcastGuid && (hosted || !(podcast.id < 0 || podcast.isPreview))) {
      show = named({ feed: podcast.podcastGuid, title: podcast.title, hosted: hosted || undefined }) as PaidPlace['show'];
    }
  } else if (own.feedGuid && !closed) {
    show = named({ feed: own.feedGuid, title: own.containerIsParent ? podcast.title : episode.feedTitle });
  }
  if (split) {
    return named({
      feed, item: itemGuid, title: split.title || split.feedTitle, artist: split.artist,
      findArtist: !split.artist && !!itemGuid || undefined,
      ask: feed === own.feedGuid ? ask : undefined,
      episode: own.feedGuid && !closed ? named({ feed: own.feedGuid, item: episode.guid, title: episode.title, ask }) : undefined,
      show,
    }) as PaidPlace;
  }
  // An episode's author is its host, and a playlist's is its curator: neither made the item.
  const track = playsAsTracks(podcast);
  const artist = track && !copy && own.containerIsParent ? podcast.author ?? undefined : undefined;
  return named({ feed, item: itemGuid, title: episode.title, artist, findArtist: (track && !artist && !!itemGuid) || undefined, ask, show }) as PaidPlace;
}

/**
 * The parent-feed `<podcast:medium>` a NEW item favorite may record, or
 * undefined. An item's medium is its parent feed's (Podcasting 2.0 has no
 * per-item one), and an item never lives in a `publisher` feed or a list feed
 * (`isPlaylistMedium`): those only point at other feeds. So such a value is
 * about some other feed, never about this item, and it is dropped rather than
 * published to kind:10333, which has no undo. Absent stays absent: it is
 * "medium unknown", never a default.
 */
export function itemFavoriteMedium(parentMedium: string | null | undefined): string | undefined {
  if (!parentMedium) return undefined;
  const m = parentMedium.toLowerCase();
  if (m === 'publisher' || LIST_MEDIUMS.has(m)) return undefined;
  return parentMedium;
}

/**
 * The medium `<FavTrackHeart>` records for one time-split track: the host's
 * `remoteItem.medium` first, as always, and when the host wrote none (every
 * measured marker), the remote feed's OWN medium from its Podcast Index record
 * (`feedMedium`, `withFeedMediums`). Both are the feed's declaration, never this
 * app's guess.
 *
 * **`feedMedium` belongs to `remoteItem.feedGuid`, and only to it.** It was
 * looked up under that guid. When resolution moved the favorite to another feed
 * (`parentFeedGuid`, the publisher walk), the lookup describes the PUBLISHER, so
 * it is not used. `null` there means no heart at all, so no medium either.
 */
export function trackFavoriteMedium(
  split: Pick<ValueTimeSplit, 'remoteItem' | 'feedMedium' | 'parentFeedGuid'>,
): string | undefined {
  const declared = itemFavoriteMedium(split.remoteItem?.medium);
  if (declared) return declared;
  if (split.parentFeedGuid === null) return undefined;
  const sameFeed = split.parentFeedGuid === undefined || split.parentFeedGuid === split.remoteItem?.feedGuid;
  return sameFeed ? itemFavoriteMedium(split.feedMedium) : undefined;
}

/**
 * May "delete after playing" remove this download when it plays to the end?
 * Takes the record's `feedMedium`: the parent feed's medium as it was known
 * when the download was saved, `''` when that feed declared none.
 *
 * **ABSENT IS NOT "A PODCAST".** A record written before the field existed, or
 * saved from a container that is not its parent (a `musicL` playlist's track),
 * names no medium — and `/downloads` rebuilds the show from the record, so the
 * player has no medium either. Reading that as the spec's default `podcast`
 * deletes an album track by track as it plays. Unknown keeps the file: a missed
 * delete costs one DELETE press; a wrong one costs the data the download saved.
 */
export function deletesAfterPlay(feedMedium: string | null | undefined): boolean {
  if (typeof feedMedium !== 'string') return false;
  return !playsAsTracks({ medium: feedMedium || undefined });
}

export type DownloadSection = 'podcasts' | 'music';

/**
 * Which section of `/downloads` a download is listed in. Takes the record's
 * `feedMedium`, as `deletesAfterPlay` does.
 *
 * Asked for by Chad, 2026-12-06: music is downloaded to keep, a podcast episode
 * to hear once, so the page lists them apart and "delete after playing" sits in
 * Podcasts. **The section IS that switch's boundary, so it is defined from
 * it**: a row under Podcasts is one the switch may remove, a row under Music one
 * it never does. An unknown medium is therefore MUSIC — the side that keeps.
 */
export function downloadSection(feedMedium: string | null | undefined): DownloadSection {
  return deletesAfterPlay(feedMedium) ? 'podcasts' : 'music';
}

/**
 * The speeds the SPEED tile cycles through. 3.5× and 5× are NOT in it: each
 * has a tile of its own (`FAST_PLAYBACK_RATES`), because reaching 5× by
 * stepping meant six presses, and stepping past it meant a jump from 5× back
 * to 1× — the two speeds nobody lands on by accident sat at the end of the one
 * cycle everybody walks through.
 */
export const SPEED_CYCLE_RATES = [1, 1.25, 1.5, 1.75, 2] as const;

/**
 * The stops on the ⋯ menu's speed slider: 1× to 2× in 0.1 steps, BESIDE the
 * cycle rather than instead of it. Written out, not generated from 0.1:
 * `1 + 7 * 0.1` is 1.7000000000000002, so a generated stop would be a number
 * nobody typed, and a stored 1.7× would not match a list that says 1.7.
 */
export const SPEED_SLIDER_RATES = [1, 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8, 1.9, 2] as const;

/** The speeds with a tile each, beside SPEED. */
export const FAST_PLAYBACK_RATES = [3.5, 5] as const;

/**
 * Every playback speed, ascending — the union of the three lists above. An
 * ALLOWLIST, not a range: `storage.playbackRate` reads anything else back as 1,
 * so a corrupt or hand-edited value plays at normal speed rather than at
 * whatever number it happens to hold. Here rather than in the component because
 * the storage accessor needs the same list and must not import a component.
 */
export const PLAYBACK_RATES: readonly number[] = [
  ...new Set<number>([...SPEED_CYCLE_RATES, ...SPEED_SLIDER_RATES, ...FAST_PLAYBACK_RATES]),
].sort((a, b) => a - b);

/**
 * True for a speed the SPEED tile and the slider name: one from the cycle or
 * the slider, 1× to 2×. False for a fast tile's 3.5× or 5×, which only that
 * tile names while it is lit.
 */
export function isSteppedRate(rate: number): boolean {
  return (SPEED_CYCLE_RATES as readonly number[]).includes(rate)
    || (SPEED_SLIDER_RATES as readonly number[]).includes(rate);
}

/**
 * The speed after `rate` in `SPEED_CYCLE_RATES`: the next stop ABOVE it,
 * wrapping from 2× back to 1. A slider speed between two stops goes up to the
 * next one (1.3× → 1.5×), so a press never slows playback except at the wrap.
 * From a fast tile's speed it answers 1.25, because the SPEED tile shows 1×
 * while a fast tile is on — the press steps from what it shows.
 */
export function nextPlaybackRate(rate: number): number {
  const from = isSteppedRate(rate) ? rate : 1;
  return SPEED_CYCLE_RATES.find((r) => r > from) ?? SPEED_CYCLE_RATES[0];
}

/** Safari's engine, which is every browser on an iPhone. */
export function isWebKit(): boolean {
  const ua = navigator.userAgent;
  return /AppleWebKit/.test(ua) && !/Chrome\/|Chromium\//.test(ua);
}

// True when an enclosure URL is an HLS playlist (`.m3u8`). HLS needs hls.js
// (or native Safari support) and a <video> surface — not the native <audio>
// element the rest of the app uses. Nostr live streams (kind:30311) carry HLS
// URLs in their `streaming` tag.
export function isHlsUrl(url: string | undefined | null): boolean {
  return !!url && /\.m3u8(\?|#|$)/i.test(url);
}

/**
 * The show a podcast episode's own speed is saved under
 * (`bmb:playback_rate:<key>`), or `null` when the item keeps none. Podcast
 * episodes only: a track feed, an HLS enclosure and a live or pending item answer
 * null — all are always 1× in `<Player>`, and a speed chosen there would otherwise
 * be saved for a show that never plays at it. The same refusals as `canResume`
 * (lib/resume-position.ts).
 *
 * **The EPISODE's `podcastGuid` comes first**, as in `resumeKey`, so a
 * `podcastL` playlist row plays at its own show's speed rather than the
 * playlist's. For an ordinary show this is `showStorageKey(podcast)`.
 *
 * **No guid and no feed id is `null`, not `'0'`.** A download record with
 * neither rebuilds as `feedId: 0` / `id: 0` (`dbRowToEpisode`), and a `'0'` key
 * would hand every such item, from unrelated shows, one shared speed.
 *
 * `/downloads` rebuilds the show with no `medium`, so an album track played
 * from there passes `playsAsTracks` as a podcast; `speedKeyFor` (lib/store.ts)
 * asks the download record first, as `deletableAfterPlay` does.
 */
export function speedShowKey(
  episode: Pick<Episode, 'podcastGuid' | 'feedId' | 'enclosureUrl' | 'liveStatus'>,
  podcast: Pick<Podcast, 'podcastGuid' | 'id' | 'medium'>,
): string | null {
  if (playsAsTracks(podcast) || isHlsUrl(episode.enclosureUrl)) return null;
  if (episode.liveStatus === 'live' || episode.liveStatus === 'pending') return null;
  const id = episode.feedId || podcast.id;
  return episode.podcastGuid || podcast.podcastGuid || (id ? String(id) : null);
}

/**
 * Whether this browser PAUSES a `<video>` when the page leaves the screen —
 * iOS and iPadOS WebKit, which is every iPhone browser, the installed app and
 * the Capacitor shell. WebKit gives a media element with a video track the
 * background-playback restriction and an `<audio>` none, so a show on the
 * `<video>` stops on an app switch or a screen lock while the same show on the
 * `<audio>` plays on. `<Player>` hands a playing `<video>` to the audio route
 * on hide here and on Android (`hiddenVideoStops`, below): a desktop tab keeps a hidden
 * `<video>` playing, and a hand-off there would only add two gaps. iPadOS
 * reports a Mac user agent, so a Mac with touch points counts too.
 */
export function backgroundPausesVideo(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent ?? '';
  return /\b(?:iPhone|iPad|iPod)\b/.test(ua) || (/\bMacintosh\b/.test(ua) && (navigator.maxTouchPoints ?? 0) > 1);
}

/**
 * Whether this browser plays HLS natively on a plain `<audio>` — Safari, which
 * on an iPhone is every browser, and any other browser whose `canPlayType`
 * says so. That is where a live stream is sent to the
 * `<audio>` rather than the `<video>` until the listener asks for the picture
 * (`<Player>`'s `hlsOnAudio`): iOS pauses a backgrounded `<video>` that has a
 * video track, so a live show on the video element stopped when the screen
 * turned off, while the `<audio>` keeps playing. Asked once; false on the
 * server.
 */
let nativeHlsAudio: boolean | null = null;
export function canPlayNativeHlsAudio(): boolean {
  if (typeof document === 'undefined') return false;
  if (nativeHlsAudio === null) {
    try {
      nativeHlsAudio = document.createElement('audio').canPlayType('application/vnd.apple.mpegurl') !== '';
    } catch {
      nativeHlsAudio = false;
    }
  }
  return nativeHlsAudio;
}

/**
 * Is a hidden `<video>` stopped here: iOS and iPadOS (`backgroundPausesVideo`), and
 * Android, where Chromium suspends a hidden `<video>` with sound until the listener
 * starts it from the notification (docs/ui.md, "Start depth and the rebuffer hold").
 * When the app leaves the screen, `<Player>` starts the same `<video>` again on iOS
 * (`playHidden`), and else moves the item to the `<audio>`. Another item never starts on a
 * hidden `<video>`. Not a desktop browser: it plays on.
 */
export function hiddenVideoStops(): boolean {
  if (typeof navigator === 'undefined') return false;
  return backgroundPausesVideo() || /\bAndroid\b/.test(navigator.userAgent ?? '');
}

/**
 * A page of YouTube, by exact host or a subdomain of it. Podhome writes such links into
 * `<podcast:alternateEnclosure type="video/mp4">`: of 40,700 random feeds (December 2026) 878
 * used the tag, and 221 of those had no other video. It is a web page, and no element plays it.
 */
export function isYoutubePage(url: string | null | undefined): boolean {
  try {
    return /(^|\.)(youtube\.com|youtu\.be|youtube-nocookie\.com)\.?$/i.test(new URL(url ?? '').hostname);
  } catch {
    return false;
  }
}

/**
 * Is this file a video? A page of YouTube is not, whatever its type says. An `audio/…` or `video/…` type decides; with no type, or an
 * unhelpful one, the file name does. `isVideoEnclosure` (lib/downloads/download-rules.ts)
 * is the same rule in a file that may import nothing: `check:mainvideo` holds the two
 * together, but for YouTube: there "a video" only keeps a row out of a playlist's download. An HLS manifest is not answered here (`isHlsUrl`).
 */
export function isVideoFile(url: string | null | undefined, type?: string | null): boolean {
  if (isYoutubePage(url)) return false;
  const t = (type ?? '').trim().toLowerCase();
  if (t.startsWith('audio/')) return false;
  if (t.startsWith('video/')) return true;
  if (!url) return false;
  try {
    return /\.(mp4|m4v|mov|webm|mkv|ogv)$/i.test(new URL(url).pathname);
  } catch {
    return false;
  }
}

// Whether an alternate enclosure is a video rendition. Covers progressive video
// (`video/mp4`, `video/webm`), HLS delivered with an mpegurl content type
// (`application/x-mpegurl` / `application/vnd.apple.mpegurl` — Fountain uses this
// for some video feeds), and an untyped `.m3u8` source. Excludes anything
// explicitly tagged `audio/…`.
function isVideoAlternate(a: AlternateEnclosure): boolean {
  if (!a.source || isYoutubePage(a.source)) return false;
  const t = a.type?.trim().toLowerCase() ?? '';
  if (/^(audio|image|text)\//.test(t)) return false;
  return t.includes('mpegurl') || isHlsUrl(a.source) || isVideoFile(a.source, t);
}

// The best video <podcast:alternateEnclosure> for an episode, or undefined when
// there's no video rendition. Prefers the publisher's `default`, then the
// highest-resolution variant, then the first listed. Half of `episodeVideo`
// below, which is what everybody else asks.
export function pickVideoAlternate(ep: Pick<Episode, 'alternateEnclosures'>): AlternateEnclosure | undefined {
  const videos = ep.alternateEnclosures?.filter(isVideoAlternate);
  if (!videos?.length) return undefined;
  return (
    videos.find((a) => a.default) ??
    [...videos].sort((a, b) => (b.height ?? 0) - (a.height ?? 0))[0]
  );
}

/**
 * Is the MAIN file of this episode a video? Such an item starts with the picture (Chad,
 * 2026-12-24: "If that's video first should we show video first?"); an audio episode
 * with an extra video still starts with the sound. Never an HLS enclosure or a live item:
 * `<Player>` routes those by itself (`hlsOnAudio`).
 */
export function mainFileIsVideo(ep: Pick<Episode, 'enclosureUrl' | 'enclosureType' | 'liveStatus'>): boolean {
  if (ep.liveStatus === 'live' || ep.liveStatus === 'pending') return false;
  return !isHlsUrl(ep.enclosureUrl) && isVideoFile(ep.enclosureUrl, ep.enclosureType);
}

/**
 * THE video of an episode, or undefined: a video `<podcast:alternateEnclosure>`, else the
 * main file when that is a video (which also goes before an HLS alternate). The one answer behind the 🎧 Audio | 📺 Video switch,
 * the room a surface keeps for it, and what `<Player>` puts on the `<video>`. The app
 * read the alternates alone until 2026-12-24, so a feed whose one file is an mp4 played
 * as sound with no switch (HeyCitizen, "It's Christmastime Again! (video)").
 */
export function episodeVideo(
  ep: Pick<Episode, 'alternateEnclosures' | 'enclosureUrl' | 'enclosureType' | 'liveStatus'>,
): AlternateEnclosure | undefined {
  const alt = pickVideoAlternate(ep);
  if (!mainFileIsVideo(ep)) return alt;
  // Not an HLS alternate over a main file that is a video: this item starts with its
  // picture, and only a FILE can come from a download, or fall back to its sound.
  if (alt && !isHlsUrl(alt.source) && !/mpegurl/i.test(alt.type ?? '')) return alt;
  return { source: ep.enclosureUrl, type: ep.enclosureType };
}

/**
 * The video FILE of an episode that a listener clip can name (docs/feeds.md, "Video clips").
 * `main`: the main file, when it is a video. `alternate`: the one that `pickVideoAlternate`
 * takes. Undefined for a stream (HLS), which has no fixed file to name a time in.
 */
export function clipVideoFile(
  ep: Pick<Episode, 'alternateEnclosures' | 'enclosureUrl' | 'enclosureType' | 'liveStatus'>,
  file: 'main' | 'alternate',
): AlternateEnclosure | undefined {
  if (file === 'main') return mainFileIsVideo(ep) ? { source: ep.enclosureUrl, type: ep.enclosureType } : undefined;
  const alt = pickVideoAlternate(ep);
  return alt && !isHlsUrl(alt.source) && !/mpegurl/i.test(alt.type ?? '') ? alt : undefined;
}

/** Which of its files the picture of this episode comes from, in the words of a clip. */
export function clipVideoOf(
  ep: Pick<Episode, 'alternateEnclosures' | 'enclosureUrl' | 'enclosureType' | 'liveStatus'>,
): 'main' | 'alternate' | undefined {
  const video = episodeVideo(ep)?.source;
  if (!video) return undefined;
  return (['main', 'alternate'] as const).find((file) => clipVideoFile(ep, file)?.source === video);
}

/** The same address, also when one of them was written another way (`new URL()` escapes it). */
export function sameFile(a: string | undefined, b: string | undefined): boolean {
  if (!a || !b) return false;
  try { return a === b || new URL(a).toString() === new URL(b).toString(); } catch { return false; }
}

/**
 * The episode with the file of a video clip as its video (`episodeVideo`), so that the clip
 * plays the file its times belong to. An episode that Podcast Index built has no alternates:
 * the clip brings its own. Where the feed's list is known and no longer names that file, the
 * feed wins. The same object when nothing changes.
 */
export function withClipVideo<E extends Pick<Episode, 'alternateEnclosures' | 'enclosureUrl' | 'enclosureType' | 'liveStatus'>>(
  ep: E,
  clip: { file: 'main' | 'alternate'; url: string; type?: string },
): E {
  const now = episodeVideo(ep)?.source;
  const listed = ep.alternateEnclosures;
  if (clip.file === 'main') {
    if (!mainFileIsVideo(ep) || now === ep.enclosureUrl) return ep;
    return { ...ep, alternateEnclosures: listed?.filter((a) => !isVideoAlternate(a)) };
  }
  if (sameFile(now, clip.url)) return ep;
  const own = listed ? listed.find((a) => sameFile(a.source, clip.url)) : { source: clip.url, type: clip.type };
  if (!own) return ep;
  return { ...ep, alternateEnclosures: [...(listed ?? []).filter((a) => !isVideoAlternate(a)), own] };
}

/** Above this a file is lossless or nearly so: many times the data, no gain on a phone. */
const SOUND_BITRATE_MAX = 320_000;

let soundTypes: Map<string, boolean> | null = null;
/** Does this browser say it can play this `audio/…` type? Asked once per type. */
function canPlaySound(type: string): boolean {
  if (typeof document === 'undefined') return true;
  soundTypes ??= new Map();
  let can = soundTypes.get(type);
  if (can === undefined) {
    if (soundTypes.size >= 50) soundTypes.clear(); // the feed writes the type
    can = document.createElement('audio').canPlayType(type) !== '';
    soundTypes.set(type, can);
  }
  return can;
}

/**
 * The alternates that are the episode's SOUND as a file. A stated `audio/…` type only: an
 * unknown type is no promise of sound, and an HLS manifest (`audio/mpegurl` is one) is a
 * stream. http(s) only, because the tag also lists ipfs and torrents. Not another `rel`:
 * the tag's proposal gives it to other content, such as "Behind the Scenes".
 */
export function soundAlternates(alternates: readonly AlternateEnclosure[] | undefined): AlternateEnclosure[] {
  return (alternates ?? []).filter((a) => {
    const type = a.type?.trim().toLowerCase() ?? '';
    const rel = a.rel?.trim().toLowerCase();
    return type.startsWith('audio/') && !type.includes('mpegurl') && !!a.source && !isHlsUrl(a.source) && !isYoutubePage(a.source)
      && /^https?:\/\//i.test(a.source) && (!rel || rel === 'default');
  });
}

/** Is the main file one whose SOUND may be another file: a video, or a page of YouTube? */
export function soundMayDiffer(ep: Pick<Episode, 'enclosureUrl' | 'enclosureType' | 'liveStatus'>): boolean {
  return mainFileIsVideo(ep) || isYoutubePage(ep.enclosureUrl);
}

/**
 * THE file an episode plays, and downloads, as SOUND. Its main file, but for an item whose
 * main file is a VIDEO (`mainFileIsVideo`): there an audio `<podcast:alternateEnclosure>`,
 * when the feed has one that this browser plays. Homegrown Hits 164 (Chad, 2026-12-24:
 * "I'm not getting any audio playback on this"): a 7.5 GB mp4 whose sound track is silent
 * for 4:20, beside a 235 MB MP3 with sound from 0:00.
 *
 * Of several: the publisher's `default`; else the highest stated bitrate up to 320 kbit/s,
 * because feeds add a "low bandwidth" file for bad lines and a lossless one for archives,
 * and neither is what a listener means by Audio; else the first listed. An https file
 * before any http one, which this https page can be refused (`feedEnclosure` too).
 *
 * `gone` holds files this tab knows are dead (`goneFiles`): the next one is taken, and at
 * the end the main file, whose own sound is better than none.
 */
export function episodeSound(
  ep: Pick<Episode, 'alternateEnclosures' | 'enclosureUrl' | 'enclosureType' | 'enclosureLength' | 'liveStatus'>,
  gone?: ReadonlySet<string>,
  canPlay: (type: string) => boolean = canPlaySound,
): AlternateEnclosure {
  const main = { source: ep.enclosureUrl, type: ep.enclosureType, length: ep.enclosureLength };
  if (!ep.alternateEnclosures?.length || !soundMayDiffer(ep)) return main;
  const files = soundAlternates(ep.alternateEnclosures).filter((a) => !gone?.has(a.source) && canPlay(a.type!));
  const rank = (a: AlternateEnclosure) => (!a.bitrate ? 0 : a.bitrate > SOUND_BITRATE_MAX ? -1 : a.bitrate);
  const best = (list: AlternateEnclosure[]) => list.find((a) => a.default) ?? [...list].sort((a, b) => rank(b) - rank(a))[0];
  return best(files.filter((a) => /^https:/i.test(a.source))) ?? best(files) ?? main;
}

/** The item's own audio file, where it can go when its video is no good here. Undefined when
 *  the only other file is a video too (a main video with a second size). */
export function soundBeside(
  ep: Pick<Episode, 'alternateEnclosures' | 'enclosureUrl' | 'enclosureType' | 'enclosureLength' | 'liveStatus'>,
  gone?: ReadonlySet<string>,
  canPlay?: (type: string) => boolean,
): string | undefined {
  const sound = episodeSound(ep, gone, canPlay).source;
  if (sound === episodeVideo(ep)?.source || (mainFileIsVideo(ep) && sound === ep.enclosureUrl)) return undefined;
  return sound;
}

/** Is every file of this episode dead? A dead video with a live audio file still plays. */
export function episodeIsGone(
  gone: ReadonlySet<string>,
  ep: Pick<Episode, 'alternateEnclosures' | 'enclosureUrl' | 'enclosureType' | 'liveStatus'>,
): boolean {
  return gone.has(ep.enclosureUrl) && episodeSound(ep, gone).source === ep.enclosureUrl;
}

// Picture-in-Picture across the two web APIs: the standard `requestPictureInPicture`
// (Chrome, Edge) and WebKit's `webkitSetPresentationMode` (Safari, iPhone and Mac).
// Only for a picture on the <video>: the <audio> has none. A video there keeps playing with
// the app in the background.
type WebkitVideo = HTMLVideoElement & {
  webkitSupportsPresentationMode?: (mode: string) => boolean;
  webkitSetPresentationMode?: (mode: string) => void;
  webkitPresentationMode?: string;
};

/** Whether `el` is in picture-in-picture now, by either web API. A video there
 *  keeps playing with the app in the background, so it needs no hand-off. */
export function inPictureInPicture(el: HTMLVideoElement): boolean {
  if (typeof document !== 'undefined' && document.pictureInPictureElement === el) return true;
  return (el as WebkitVideo).webkitPresentationMode === 'picture-in-picture';
}

/**
 * Which API really opens picture-in-picture for `el` now; null: none does, so no button.
 *
 * WEBKIT'S OWN ANSWER FIRST, where the element has it. In an iPhone Home Screen app
 * `document.pictureInPictureEnabled` is true and `requestPictureInPicture()` rejects with
 * NotSupportedError (WebKit bugs 280627 and 303885, both open on 2026-12-25);
 * `webkitSupportsPresentationMode` is false there and true in Safari. So this asks for the
 * ability and never for "an installed app": the button comes back by itself with Apple's fix.
 * That call is also false until the file's picture is known, so ask again when it is.
 */
function pipApi(el: HTMLVideoElement | null): 'webkit' | 'standard' | null {
  if (!el || typeof document === 'undefined') return null;
  const w = el as WebkitVideo;
  if (typeof w.webkitSupportsPresentationMode === 'function') {
    return w.webkitSupportsPresentationMode('picture-in-picture') ? 'webkit' : null;
  }
  return document.pictureInPictureEnabled && !el.disablePictureInPicture ? 'standard' : null;
}

export function pipSupported(el: HTMLVideoElement | null): boolean {
  return pipApi(el) !== null;
}

/** Into picture-in-picture, or out of it. Answers the name of the error when the browser
 *  refuses; null when it did it. */
export async function togglePip(el: HTMLVideoElement | null): Promise<string | null> {
  const api = pipApi(el);
  if (!el || !api) return 'none';
  try {
    if (api === 'webkit') {
      (el as WebkitVideo).webkitSetPresentationMode?.(inPictureInPicture(el) ? 'inline' : 'picture-in-picture');
    } else if (document.pictureInPictureElement) await document.exitPictureInPicture();
    else await el.requestPictureInPicture();
    return null;
  } catch (e) {
    return e instanceof Error ? e.name : 'error';
  }
}

// Whether WE need to draw a PiP button over a large <video>. Desktop Chrome and Firefox
// paint their OWN Picture-in-Picture control on hover over any sizeable video, with or
// without `controls`, so ours lands as a second, identical icon in the same corner. Safari
// paints nothing without `controls`, and a touch screen (Android) has no hover: there the
// button is the only way in.
//
// `disablepictureinpicture` would suppress the browser's overlay, but it also
// disables the very API our button calls, so hiding ours is the only lever.
//
// This is for the big fullscreen stage only. The 48px mini-bar thumbnail is far
// below the size at which browsers paint their overlay, so it keeps using
// `pipSupported`.
export function pipNeedsOwnButton(el: HTMLVideoElement | null): boolean {
  const api = pipApi(el);
  return api === 'webkit' || (api === 'standard' && !window.matchMedia('(hover: hover)').matches);
}

// Native fullscreen for the video stage. Two APIs again: the standard
// `Element.requestFullscreen` (desktop, Android, iPadOS) and WebKit's prefixed
// `webkitRequestFullscreen`. iPhone Safari implements NEITHER for arbitrary
// elements — only `video.webkitEnterFullscreen()`, which hands off to the native
// iOS player — hence the two-element signature.
//
// The STAGE goes fullscreen rather than the <video>, so our own overlay controls
// (tap-to-play, PiP, the exit button) ride along on top of the picture. The iOS
// fallback loses them, which is fine: iOS owns that UI and its Done button exits.
type WebkitFsElement = HTMLElement & { webkitRequestFullscreen?: () => void };
type WebkitFsDocument = Document & {
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => void;
};
type WebkitFsVideo = HTMLVideoElement & { webkitEnterFullscreen?: () => void };

export function fullscreenElement(): Element | null {
  if (typeof document === 'undefined') return null;
  return document.fullscreenElement ?? (document as WebkitFsDocument).webkitFullscreenElement ?? null;
}

export function fullscreenSupported(
  stage: HTMLElement | null,
  video: HTMLVideoElement | null,
): boolean {
  if (typeof document === 'undefined') return false;
  if (document.fullscreenEnabled && stage?.requestFullscreen) return true;
  if (typeof (stage as WebkitFsElement | null)?.webkitRequestFullscreen === 'function') return true;
  return typeof (video as WebkitFsVideo | null)?.webkitEnterFullscreen === 'function';
}

export async function exitFullscreen(): Promise<void> {
  if (!fullscreenElement()) return;
  const d = document as WebkitFsDocument;
  try {
    if (document.exitFullscreen) await document.exitFullscreen();
    else d.webkitExitFullscreen?.();
  } catch { /* silent */ }
}

export async function toggleFullscreen(
  stage: HTMLElement | null,
  video: HTMLVideoElement | null,
): Promise<void> {
  if (typeof document === 'undefined') return;
  if (fullscreenElement()) return exitFullscreen();
  const s = stage as WebkitFsElement | null;
  try {
    if (document.fullscreenEnabled && s?.requestFullscreen) {
      await s.requestFullscreen();
      return;
    }
    if (typeof s?.webkitRequestFullscreen === 'function') {
      s.webkitRequestFullscreen();
      return;
    }
  } catch { /* fall through to the iPhone video-only path */ }
  (video as WebkitFsVideo | null)?.webkitEnterFullscreen?.();
}

// Coerce an unknown thrown value into a user-readable string. Use for the
// fallback in `catch (e) { return { error: getErrorMessage(e, '<x> failed') } }`
// patterns in API routes and UI handlers.
//
// An ERROR's message goes through `plainSignerText`; a bare STRING does not,
// because a NIP-46 signer rejects with its own words as a string (nostr-tools
// 2.19.4) and a refusal is quoted, never paraphrased.
export function getErrorMessage(e: unknown, fallback: string): string {
  if (e instanceof Error && e.message) return plainSignerText(e.message);
  if (typeof e === 'string' && e) return e;
  if (e && typeof e === 'object' && 'message' in e) {
    const m = (e as { message?: unknown }).message;
    if (typeof m === 'string' && m) return plainSignerText(m);
  }
  return fallback;
}

// THE TWO LIBRARY SENTENCES A REMOTE-SIGNER CALL ENDS IN, IN PLAIN WORDS.
// Chad's Clave report (2026-11-29) named "many red messages", and two of them
// were not words anyone should read: `Bunker sign_event kind:1 timed out after
// 30000ms` (`withTimeout`, lib/nostr/bunker.ts) and nostr-tools' own `this
// signer is not open anymore, create a new one` (a request on a transport the
// reconnect had just closed). Every surface that shows a signer failure reads
// it through `getErrorMessage`, so the translation lives here, once, and a new
// surface inherits it. Pinned by `check:nip46error`.
//
// ANCHORED AND EXACT, so everything else passes through untouched: a signer's
// own refusal, Spark's "timed out" sentence, a decrypt's `<what> timed out`.
// A timeout proves only that no answer came in time, never that nothing was
// signed — a late signature can still arrive (docs/signers.md) — so the words
// claim no more. The sign-in sheet's `connectionDropped` reads the result and
// knows SIGNER_NO_ANSWER_TEXT.
export const SIGNER_NO_ANSWER_TEXT = 'your signer did not answer in time';
export const SIGNER_LINK_CLOSED_TEXT = 'the link to your signer was reset while this waited — try again';
const BUNKER_TIMEOUT_TEXT = /^Bunker [a-z0-9_]+(?: kind:\d+)? timed out after \d+ms$/;
const NIP46_CLOSED_TEXT = /^this signer is not open anymore, create a new one$/;
export function plainSignerText(message: string): string {
  if (BUNKER_TIMEOUT_TEXT.test(message)) return SIGNER_NO_ANSWER_TEXT;
  if (NIP46_CLOSED_TEXT.test(message)) return SIGNER_LINK_CLOSED_TEXT;
  return message;
}

/**
 * Extensions a Nostr client will render inline when it meets a bare URL in a
 * note body. The list is the intersection of what the common clients accept;
 * `?query` is tolerated because CDNs sign and size artwork that way.
 *
 * **This lives here, not in `lib/format.tsx`, because `lib/nostr/boost-notes.ts`
 * needs it too** — that module writes the note, `format.tsx` reads it back, and
 * a second copy is how the writer comes to emit a URL the reader renders as a
 * plain link. `format.tsx` is a `'use client'` React module, so importing it
 * from inside the Nostr boundary would drag React into it (the same inversion
 * `DEFAULT_SENDER_NAME` caused before it moved here).
 */
const IMAGE_EXT_RE = /\.(jpe?g|png|gif|webp|avif|bmp)(\?[^\s]*)?$/i;

/** True when a URL ends in an image extension a note reader will render. */
export function isImageUrl(url: string): boolean {
  return IMAGE_EXT_RE.test(url);
}

/**
 * A feed-supplied URL, validated as http(s) — else null. Same allowlist
 * direction as `safeUrlAttr`: it resolves what a browser would actually see
 * (the WHATWG parser normalizes entity/whitespace obfuscation and decimal host
 * forms) and requires the result to BE http/https, rather than enumerating bad
 * schemes. `<link>` and friends come from arbitrary third-party feeds, so
 * anything derived from them — an `href` we render, a URL we publish into a
 * public Nostr note — goes through here first.
 *
 * Returns the parser's normalized form, not the raw string, so a value that
 * only parses because the parser strips tab/CR/LF can't be re-emitted with
 * those characters intact.
 */
export function httpUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url.trim());
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null;
  } catch {
    return null;
  }
}

// `DEFAULT_SENDER_NAME` and `resolveSenderName` MOVED TO `lib/brand.ts`.
//
// They are per-brand now ("boostmebitch.com user" / "boostmebuddy.com user"),
// and they could not read the brand table from here: this file's import line is
// load-bearing and must stay TYPE-ONLY, because `check:vts` and `check:musicl`
// load it under `node --experimental-strip-types`, where a relative value import
// is an immediate ERR_MODULE_NOT_FOUND rather than a style problem. So the two
// names went DOWN into an import-free leaf instead of the table coming up.
// `lib/brand.ts` is still a product-string module for the reason they were here:
// swapping the v4v toolkit must not delete them.

// Bare http(s) URLs in running text. `<`, `>`, quotes and backtick terminate a
// match so this can be run over a segment of already-sanitized show-notes HTML
// without ever eating into a tag.
const BARE_URL_RE = /https?:\/\/[^\s<>"'`]+/gi;
// Sentence punctuation a feed wrote AFTER the URL, not part of it. A closing
// bracket only counts as punctuation when nothing opened it inside the URL —
// plenty of real links (Wikipedia, docs anchors) carry balanced pairs.
const URL_TAIL_RE = /[.,;:!?'"]/;

function trimUrlTail(url: string): string {
  let end = url.length;
  for (; end > 0; end--) {
    const c = url[end - 1];
    if (URL_TAIL_RE.test(c)) continue;
    if (c === ')' && !url.slice(0, end).includes('(')) continue;
    if (c === ']' && !url.slice(0, end).includes('[')) continue;
    break;
  }
  const trimmed = url.slice(0, end);
  // Require something after the scheme — a lone "https://" is not a link.
  return /^https?:\/\/[^/?#]/i.test(trimmed) ? trimmed : '';
}

/**
 * Split plain text into alternating segments: EVEN indices are the text
 * between links, ODD indices are bare http(s) URLs. Mirrors the
 * split-with-capture idiom `linkifyNostrRefs` uses, and is the same shape both
 * consumers want — `sanitizeShowNotes` wraps the odd segments in `<a>` on the
 * server, `<LinkedText>` renders them as anchors on the client.
 *
 * **It is shared rather than written twice on purpose.** The same episode's
 * notes reach the screen two ways — as sanitized `contentEncoded` HTML on the
 * episode page, and as `stripHtml`'d plain `description` in the fullscreen
 * player's About pane — so two copies of "what counts as a URL" means the same
 * link is clickable on one screen and dead text on the other, which reads as a
 * broken app rather than a formatting difference.
 *
 * Punctuation the feed wrote after a URL stays in the FOLLOWING text segment,
 * so nothing is lost: `join('')` reproduces the input exactly.
 */
export function splitOnBareUrls(text: string): string[] {
  const re = new RegExp(BARE_URL_RE.source, 'gi');
  const out: string[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const url = trimUrlTail(m[0]);
    if (!url) continue;
    out.push(text.slice(last, m.index), url);
    last = m.index + url.length;
  }
  out.push(text.slice(last));
  return out;
}

/**
 * Podcast apps whose own episode/show page is a link a reader wants unfurled.
 * A HOST SET, never a substring test, and the difference is not pedantry:
 * `feeds.fountain.fm` is a FEED XML host that appears in real `i` tags, and
 * `content.includes('fountain.fm')` matches it, matches `notfountain.fm`, and
 * matches `fountain.fm.example.com`. The first renders a raw RSS document as
 * though it were an episode page; the last two let anyone put a card of their
 * choosing under someone else's note.
 *
 * `play.fountain.fm` serves the same ids under `/app/episode/<id>` — it is the
 * href Fountain's own "Open in Fountain" button uses — so the optional `app/`
 * segment is a real shape, not a guess.
 */
const PODCAST_APP_HOSTS = new Set(['fountain.fm', 'www.fountain.fm', 'play.fountain.fm']);
/**
 * `track` and `album` are Fountain's MUSIC spellings of episode and show, and
 * they are not optional here — a music note is the common case on this app's
 * feed, and a real one measured on 2026-08-29 tagged
 * `podcast:item:guid:aa047faf-…` with `https://fountain.fm/track/3nQSt6pDku…`.
 * `artist` is deliberately absent: it is the `podcast:publisher:guid:` target,
 * which is neither the item nor its show.
 */
const PODCAST_APP_PATH_RE = /^\/(?:app\/)?(?:episode|show|track|album|clip)\/[A-Za-z0-9_-]+\/?$/;

function isPodcastAppUrl(raw: string): boolean {
  const href = httpUrl(raw);
  if (!href) return false;
  try {
    const u = new URL(href);
    return PODCAST_APP_HOSTS.has(u.hostname.toLowerCase()) && PODCAST_APP_PATH_RE.test(u.pathname);
  } catch {
    return false;
  }
}

/**
 * The one `podcast:item:guid:` a note is about, or null when it names no single
 * episode.
 *
 * One item is the ordinary answer. Several is a note about no one episode, and
 * picking the first would print a track the author did not single out.
 *
 * **Two items on two shows is one episode and the track that was playing.** A
 * boost pressed inside a `<podcast:valueTimeSplit>` window writes the show and
 * the episode first and then the track's feed and item (`trackTags` in
 * lib/nostr/boost-notes.ts). Counted as "several", every such note lost its episode
 * record, so its card named the show and offered no heart and no queue, while the
 * sender's next boost on the same episode had both. The show count is what
 * tells the two shapes apart: a note listing an album's tracks tags one show.
 * Measured on 2026-11-05: BoostMeBuddy, BoostMeBitch, MSP 2.0 and Boostr_Bot all
 * write `[show, item, show, item]`, and the first pair is the host episode.
 *
 * **Never answer for two items on ONE show.** MSP 2.0 and Boostr_Bot also write
 * `[episode, album, track]`, where the one show is the TRACK's album and the
 * episode's own show is not tagged at all. The first item and that show are not a
 * pair, whatever the note's order suggests.
 *
 * `tags` is optional because a note cached before `rawEvent` existed has none.
 * Absent answers null, which is the old answer and the safe one: a card with no
 * item.
 */
export function noteOwnItemGuid(
  episodeGuids: string[],
  tags: string[][] | undefined,
): string | null {
  if (episodeGuids.length === 1) return episodeGuids[0];
  if (episodeGuids.length !== 2 || !tags) return null;
  const shows = tags.filter((t) => t[0] === 'i' && t[1]?.startsWith('podcast:guid:')).length;
  return shows === 2 ? episodeGuids[0] : null;
}

/**
 * Which URL in a note's body is the one that names the episode the note is
 * tagged with — or null when no URL in the body does.
 *
 * `<NoteEpisodeCard>` is drawn only when this answers, so this function decides
 * which notes get an unfurled card and which keep the one-line show label. It
 * also decides which URL is REMOVED from the body, because the card restates it.
 *
 * **The note tells us the answer; we do not guess it from the host.** NIP-73
 * puts a URL hint in the third slot of an `i` tag — `["i",
 * "podcast:item:guid:<guid>", "https://fountain.fm/episode/<id>"]` — so a
 * hint that also appears in the body is the episode's link, stated by the
 * client that wrote the note. Measured over 604 real podcast-tagged kind:1s on
 * 2026-08-29: 353 carry a hint and 291 of those have it in the body.
 *
 * **A hint is a CANDIDATE, never the answer — every tier ends at the same host
 * allowlist.** The note supplies both halves of the hint test: the `i` tag and
 * the body are written by the same author, so "the client that wrote the note
 * said so" is worth nothing when the author is hostile. Without the allowlist
 * an attacker publishes a kind:1 carrying a real show's `podcast:guid:` and
 * `podcast:item:guid:`, an `i` tag whose third slot is their own URL, and that
 * URL in the body — and the card unfurls under the genuine show's artwork and
 * title, with PLAY / ♡ / BOOST beside a link of their choosing. The upgrade is
 * what makes it worth doing: `removeUrl` takes the raw URL OUT of the body, so
 * what the reader would have seen as a full magenta link becomes a small
 * `host ↗` chip under real artwork.
 *
 * It also settles the RSS FEED URL case, which the body-membership test was
 * carrying on its own. A hint is very often the feed rather than a web page —
 * `https://ableandthewolf.com/static/media/feed.xml`, `serve.podhome.fm/rss/…`,
 * `feeds.podcastindex.org/…` were all in that sample. Those are correct NIP-73
 * and useless as a link: unfurling one puts "open this" over a raw XML
 * document. Body membership excluded most of them by luck — a note that links
 * its own feed XML is rare, not impossible — and `check:notelink` carries a
 * real Helipad note that does exactly that. The allowlist excludes them by
 * construction.
 *
 * The cost is coverage, and it is the right direction: a hint on a host we do
 * not recognise now leaves the note rendering exactly as it did before this
 * feature existed, which is no regression for anybody.
 *
 * The item hint wins over the show hint when a note carries both, which is
 * Fountain's normal shape — the episode is the more specific of the two, and
 * it is what the card describes.
 *
 * **Tier two exists because 79 of those 604 notes carried a Fountain page URL
 * with no hint that matched it**, so hint-only would silently drop them. It is
 * narrower on purpose: a recognised app host AND a single unambiguous
 * candidate. Two different episode URLs in one body means the note is not about
 * one of them, and picking either would put a link under a card describing the
 * other — so it answers null and the note keeps its plain links.
 */
export function episodeLinkInNote(tags: string[][], body: string): string | null {
  const bodyUrls = splitOnBareUrls(body).filter((_, i) => i % 2 === 1);
  if (bodyUrls.length === 0) return null;

  // Normalize both sides through `httpUrl` before comparing: the hint and the
  // body are two independently-typed copies of one link, so a raw `===` between
  // them misses real matches over a capitalised host or a percent-encoded
  // character that every browser and relay already treats as identical. It is
  // not a full canonicalizer — a trailing slash on a path is a different URL to
  // the WHATWG parser too, and is left alone here on purpose.
  const itemHints = new Set<string>();
  const showHints = new Set<string>();
  for (const t of tags) {
    if (t[0] !== 'i' || typeof t[1] !== 'string') continue;
    const href = httpUrl(t[2]);
    if (!href) continue;
    if (t[1].startsWith('podcast:item:guid:')) itemHints.add(href);
    else if (t[1].startsWith('podcast:guid:')) showHints.add(href);
  }
  for (const hints of [itemHints, showHints]) {
    if (hints.size === 0) continue;
    const hit = bodyUrls.find((u) => {
      const n = httpUrl(u);
      // `isPodcastAppUrl` LAST and never optional: the two tests answer
      // different questions. Body membership says the author pointed at this;
      // the allowlist says the destination is one we are willing to put under
      // someone else's artwork. A hostile author passes the first by writing
      // both sides of it.
      return !!n && hints.has(n) && isPodcastAppUrl(u);
    });
    // Return the body's spelling, not the normalized one — the caller removes
    // this exact token from the text it is about to render.
    if (hit) return hit;
  }

  const appUrls = bodyUrls.filter(isPodcastAppUrl);
  const distinct = new Set(appUrls.map((u) => httpUrl(u) ?? u));
  return distinct.size === 1 ? appUrls[0] : null;
}

/**
 * The URLs in a note's body that the note's own `r` tags already name.
 *
 * Used for ONE thing: a boost note this app published prints its landing links
 * as text, and our own card restates every fact they carry. `formatContent`
 * writes a listen link and an in-app deep link into the body, and
 * `buildBoostNoteTemplate` writes the same two strings as `r` tags — so the note
 * itself tells us which of its URLs are machine-written. Measured over 148 real
 * notes carrying this app's `client` tag on 2026-08-30: every one of them had
 * exactly three URLs in its body, and every one wrapped to four magenta lines
 * on a phone under a card already showing the show, the episode and the sats.
 *
 * **It returns the BODY's spelling, never the tag's, and that is the whole
 * reason this is not a one-liner over `tags`.** The caller feeds each answer to
 * `removeUrl`, which is an `indexOf` — hand it the tag's spelling and a body
 * that differs by a percent-encoded character or a capitalised host removes
 * NOTHING, silently, leaving the note looking exactly as it did before. The
 * comparison is normalized through `httpUrl` for the same reason
 * `episodeLinkInNote` normalizes: two independently-typed copies of one link.
 *
 * An `r` tag that is not in the body is not returned at all. Duplicates are
 * kept, because `removeUrl` deletes one occurrence per call.
 *
 * **This decides nothing about trust and is not a substitute for the host
 * allowlist above.** It only ever HIDES text the note already printed, so the
 * failure directions are "a link stays visible" and "a link the author wrote is
 * hidden" — never "a card unfurls under someone else's artwork". The caller
 * gates it on the note being one this app published.
 */
export function landingLinksInNote(tags: string[][], body: string): string[] {
  const bodyUrls = splitOnBareUrls(body).filter((_, i) => i % 2 === 1);
  if (bodyUrls.length === 0) return [];
  const tagged = new Set<string>();
  for (const t of tags) {
    if (t[0] !== 'r' || typeof t[1] !== 'string') continue;
    const href = httpUrl(t[1]);
    if (href) tagged.add(href);
  }
  if (tagged.size === 0) return [];
  return bodyUrls.filter((u) => {
    const n = httpUrl(u);
    return !!n && tagged.has(n);
  });
}

/**
 * The longest encoded FEED guid the note's link line carries: a playlist's
 * (`noteSiteLine`) or a show's (`notePageLine`). A `podcast:guid` is a
 * 36-character UUID; one past this is feed text that would print a long line of
 * noise in the clients that show the line as text, so the line names the host
 * instead. Left out, never cut: a cut guid is a link to a different feed, or to
 * none.
 */
export const NOTE_FEED_GUID_MAX = 64;

/**
 * The longest encoded ITEM guid a track's link line carries (`notePageLine`).
 * Twice the feed's: an item guid is feed-chosen and is often a URL
 * (`https%3A%2F%2F…` once encoded), and the track is the line's point. Past it
 * the line names the show's page instead — left out, never cut, because a cut
 * guid opens a different item, or none.
 */
export const NOTE_ITEM_GUID_MAX = 128;

/**
 * A boost note's one link line, with NO scheme, so no client draws a card for
 * it (`formatContent`, docs/nostr.md "ONE link in the body"): the site's host
 * (`www.boostmebitch.com`), or, for a song heard on a playlist, that playlist's
 * page on it (`www.boostmebitch.com/?playlist=<guid>`).
 *
 * Chad, 2026-11-29, on his boost from the Hitsgiving 2026 playlist: "could the
 * link in the Nostr note go to the playlist page and not just the sites page?"
 * — and he chose this form, with no `https://`, over a card. `?playlist=<guid>`
 * is the link the playlist page writes for itself (`showLinkParam`).
 *
 * `origin` is the caller's (the note brand's, or the community feed origin for
 * a playlist BMB hosts), so this file names no host. The host alone when there
 * is no guid, when the encoded guid passes `NOTE_FEED_GUID_MAX`, and when
 * the guid is shaped like a URL, which `readPlaylistParam` would read as a feed
 * address. The guid is read BY `readPlaylistParam`, the function the page reads
 * the link with, so the two cannot disagree: it trims first, so a space before
 * a URL is still a URL (security review, PR #739), and a guid with spaces round
 * it is written as the guid the page looks up. Encoded, because a guid is feed
 * text and an `&` or `#` in it would break a link in a note nobody can edit.
 * `withoutSiteDomainLine` takes the line back off on our own card;
 * `check:notelink` pins both.
 */
export function noteSiteLine(origin: string, playlistGuid?: string | null): string {
  const host = new URL(origin).host;
  const guid = readPlaylistParam(playlistGuid)?.guid;
  if (!guid) return host;
  const encoded = encodeURIComponent(guid);
  return encoded.length > NOTE_FEED_GUID_MAX ? host : `${host}/?playlist=${encoded}`;
}

/**
 * The link line of a boost note that was NOT heard on a playlist: the page of
 * the track or episode it paid, with NO scheme —
 * `www.boostmebitch.com/?album=<feed guid>&episode=<item guid>` — so no client
 * draws a card for it, as for the playlist's line (`noteSiteLine`).
 *
 * Chad, 2026-12-01, on his boost to Sara Jade's "Under the Ice" (note
 * `163cd371…`), read in Nostur: the post "didn't have a link to the track, it
 * just had a link to Boost Me Bitch dot com." Since 2026-11-22 the body named
 * the host alone and the track's page was only in the `r` tag and the `i`
 * hints, which no client shows. Primal links only `https?://` text, so this
 * line is text there, as in Coracle, noStrudel, YakiHonne and Damus's timeline;
 * asked whether it should carry `https://` (a link everywhere, and a preview
 * card beside the banner everywhere), Chad chose `link: plain`.
 *
 * The parameter is the one the page writes for itself (`showLinkParam`):
 * `?album=` for music, `?playlist=` for a playlist, `?podcast=` for the rest,
 * as `showShareUrl` writes. The `r` tag and the `i` hints keep `?podcast=`; all
 * three open the same show (`linkedShowGuid`). `origin` is the caller's (the
 * note brand's), so this file names no host.
 *
 * Narrowest first, never cut: the item's page; the show's page when there is no
 * item guid or its encoded form passes `NOTE_ITEM_GUID_MAX`; the host when the
 * show has no guid, its encoded guid passes `NOTE_FEED_GUID_MAX`, or a
 * playlist's guid is shaped like a URL (`readPlaylistParam` would read it as a
 * feed address). Both guids are encoded: they are feed text, and an `&` or `#`
 * in one would break a link in a note nobody can edit. `withoutSiteDomainLine`
 * takes the line back off on our own card; `check:notelink` pins both.
 */
export function notePageLine(
  origin: string,
  show: Pick<Podcast, 'podcastGuid' | 'medium'>,
  itemGuid?: string | null,
): string {
  const host = new URL(origin).host;
  const param = showLinkParam(show);
  const feed = param === 'playlist' ? readPlaylistParam(show.podcastGuid)?.guid : show.podcastGuid;
  if (!feed) return host;
  const encodedFeed = encodeURIComponent(feed);
  if (encodedFeed.length > NOTE_FEED_GUID_MAX) return host;
  const page = `${host}/?${param}=${encodedFeed}`;
  const encodedItem = itemGuid ? encodeURIComponent(itemGuid) : '';
  return encodedItem && encodedItem.length <= NOTE_ITEM_GUID_MAX ? `${page}&episode=${encodedItem}` : page;
}

/**
 * A boost note we published, without the line that names our site by its host
 * with no scheme (`www.boostmebitch.com`).
 *
 * Since 2026-11-22 `formatContent` writes the site that way, with no
 * `https://`, so no client draws a card for it. On our own card that line
 * names the page the reader is already on, so it goes, as the two landing
 * links of older notes do (`landingLinksInNote`).
 *
 * **The WHOLE LINE, never an `indexOf` — which is why `removeUrl` is not used.**
 * The same word is inside the default sender name (`boostmebitch.com user
 * boosted …`) and inside the banner's URL, and both come before it; removing
 * the first occurrence cut the sentence. A line matches only when it is the
 * domain and nothing else (case aside), and only the LAST such line goes: the
 * builder writes it after the message, so a message line that happens to be
 * the same word stays. `domains` is the caller's (`BRANDS`), so this file
 * stays import-free for `check:notelink`.
 *
 * Since 2026-11-29 the line names a playlist's page for a song heard on one
 * (`noteSiteLine`): `www.boostmebitch.com/?playlist=<guid>`. That line goes
 * too, on the same terms — the whole line, our host, then `/?playlist=` and one
 * word. On our card it is noise: the reader is on the site, and the Heard-on
 * line already names the playlist.
 *
 * Since 2026-12-01 any other note names the page of its track or episode
 * (`notePageLine`): `www.boostmebitch.com/?album=<guid>&episode=<guid>`, or
 * `?podcast=`. It goes on the same terms — our host, `/?` and one of the three
 * show parameters, then one word: the card above it already opens that page.
 */
export function withoutSiteDomainLine(body: string, domains: readonly string[]): string {
  const want = new Set(domains.map((d) => d.toLowerCase()));
  const isSiteLine = (line: string): boolean => {
    const l = line.trim().toLowerCase();
    if (want.has(l)) return true;
    const page = /^([^/\s]+)\/\?(?:playlist|album|podcast)=\S+$/.exec(l);
    return !!page && want.has(page[1]);
  };
  const lines = body.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!isSiteLine(lines[i])) continue;
    lines.splice(i, 1);
    return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  }
  return body;
}

// Strip HTML tags and entity-decode. Used by server components (lib/format.tsx
// is 'use client' so can't be imported on the server side). Pure string regex,
// no DOM required — isomorphic. The OUTPUT is plain text, never HTML.
//
// Numeric references are decoded (through `fromCodePoint`: an emoji is above
// U+FFFF) and `&amp;` goes LAST, so `&amp;lt;` stays the text `&lt;`. Without
// the numeric pass a description holding HTML — the feed's `<description>`
// after its XML decode, and PI's description as served — showed `&#160;` as
// those six characters, once `extractText` stopped decoding a second time
// (full-code review 2026-11-19; pinned by `check:feedxml`).
export function stripHtml(s: string): string {
  const cp = (n: number, whole: string) =>
    Number.isInteger(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : whole;
  return s
    .replace(/<\s*br\s*\/?\s*>/gi, '\n')
    .replace(/<\/(p|div|li)\s*>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (whole, h) => cp(parseInt(h, 16), whole))
    .replace(/&#(\d+);/g, (whole, d) => cp(Number(d), whole))
    .replace(/&amp;/gi, '&')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// ---------------------------------------------------------------------------
// Artwork proxy (/api/art)
//
// Podcast covers are third-party media sized for a poster, not for a tile.
// Measured across 53 live feeds on 2026-08-25: 27.68 MB total, 535 KB average,
// 230 KB median, and a largest of 8,090 KB — one cover, for a square the app
// draws at 64 pixels. Extrapolated to a 213-show favorites list that is over
// 100 MB of artwork from nineteen different hosts.
//
// Both helpers live here rather than beside the route because lib/util.ts is
// import-free (its one import is type-only and erases), so `npm run check:art`
// can load the SHIPPING functions under plain Node instead of a copy that
// drifts. `<PodcastCover>` and app/api/art/route.ts are the two callers, and
// they must agree about the allowlist — which is the point of exporting it.
// ---------------------------------------------------------------------------

/**
 * The only widths /api/art will serve.
 *
 * A fixed set, never an arbitrary integer. Each `(url, width)` pair is a CDN
 * cache key whose miss costs a full decode-and-resize of up to 12 MB, so an
 * open width parameter turns one cover into an unbounded family of cold misses
 * — an amplification lever aimed at our own compute, and one that looks like
 * ordinary traffic the whole time it is being pulled.
 */
export const ART_WIDTHS = [160, 320, 640, 1024] as const;

export type ArtWidth = (typeof ART_WIDTHS)[number];

/** What a caller gets when it does not ask: right for a list row at 2x. */
export const DEFAULT_ART_WIDTH: ArtWidth = 320;

/**
 * Validate a `w` query parameter against the allowlist.
 *
 * Returns the width, `DEFAULT_ART_WIDTH` when absent, or `null` for anything
 * else — and the route turns that `null` into a 400.
 *
 * **The digits-only test is deliberate and neither `Number()` nor `parseInt`
 * can replace it.** `Number('0x140')` is 320 and `Number('3e2')` is 300, so a
 * `Number()` guard accepts two spellings of an allowed width and hands the CDN
 * a third cache key for bytes it already holds. `parseInt('320abc')` is 320,
 * which accepts unbounded junk that all collapses to the same image. Both are
 * silent: the picture renders, so nothing looks wrong.
 */
export function artWidth(raw: string | null | undefined): ArtWidth | null {
  if (raw === null || raw === undefined || raw === '') return DEFAULT_ART_WIDTH;
  if (!/^[0-9]+$/.test(raw)) return null;
  const n = Number(raw);
  return (ART_WIDTHS as readonly number[]).includes(n) ? (n as ArtWidth) : null;
}

/**
 * The most pixels the server decodes from one feed picture: 5000 x 5000, a size
 * artists do publish. `limitInputPixels` refuses one pixel more, from the
 * header, before anything is allocated.
 *
 * It was 24,000,000 until 2026-12-20, "well above any real podcast cover". Two
 * songs of one playlist carry 5000 x 5000 covers (885 KB and 10.3 MB), so both
 * answered 502 and their rows showed the playlist's cover.
 *
 * Read it against what a decode COSTS, not against what sharp allows (its own
 * default is 268 MP). Peak memory above idle at w=1024, one CPU, sharp 0.35.5,
 * at 4899 x 4899 (what the old number let in) and at 5000 x 5000:
 *   JPEG               17 MB ->  17 MB, 0.3 s
 *   JPEG, progressive 155 MB -> 160 MB, 0.8 s
 *   PNG, interlaced   245 MB -> 254 MB, 1.9 s (16-bit RGBA, the worst PNG)
 *   AVIF              438 MB -> 459 MB, 1.5 s (the worst of all)
 * So this step costs 5% of the worst case, while 36 MP would take the PNG to
 * 2.7 s of the route's 3 s budget and 351 MB. A picture over it still has its
 * own original behind it in `artCandidates`.
 *
 * Shared by /api/art and the playlist covers (`lib/community/{checks,cover}.ts`).
 */
export const MAX_ART_PIXELS = 25_000_000;

/** Only an absolute http(s) URL can be fetched server-side; safeFetch refuses
 *  the rest, and a `data:` URL is already inline so proxying it would upload
 *  the bytes to ourselves to be handed straight back. */
function isProxyable(url: string): boolean {
  return /^https?:\/\//i.test(url);
}

/** The proxied form of one artwork URL. `encodeURIComponent`, never string
 *  concatenation — a real cover URL routinely carries its own query string
 *  (`megaphone.imgix.net/...?ixlib=rails-4.3.1&w=3000`) and appending `&w=` to
 *  that changes the *upstream* request instead of ours. */
function artProxyUrl(url: string, width: ArtWidth): string {
  return `/api/art?url=${encodeURIComponent(url)}&w=${width}`;
}

/**
 * The ordered list `<PodcastCover>` walks with its `onError` ladder.
 *
 * `image` is the item's own picture and `artwork` the one behind it, which is
 * often a cover of SOMETHING ELSE: the album, the show, the playlist.
 *
 * **So the walk is picture by picture: the small copy of `image`, its original,
 * and only then `artwork`, the same way.** Until 2026-12-20 both small copies
 * came before both originals, so a song whose own cover the proxy could not
 * shrink showed the playlist's cover and never asked for its own (Chad: "Why do
 * two of those tracks have the playlist art for the track art?"). The cost is
 * one full-size download for such a row, up to 10 MB or more on a phone. It is
 * taken because it is rare (a picture over 12 MB or MAX_ART_PIXELS, or a host
 * that refuses our server), the rows load lazily, and a wrong cover names the
 * wrong record. A dead address costs one more failed request.
 *
 * **`smallFirst` keeps both small copies ahead of both originals**, for the
 * surfaces that paint beside the playing audio: there a full-size original on
 * the enclosure's connection can stop the sound, and that outranks the cover.
 * `preferOriginal` wins over it.
 *
 * **The raw URLs are what make this feature unable to make things
 * worse.** Proxied first, so covers actually shrink; the original still behind
 * it, so a proxy that is down, undeployed, out of memory, or handed a format
 * sharp cannot decode falls back to exactly the behaviour the app had before
 * this existed. Drop them and one broken route blanks every cover on all
 * twelve surfaces that render this component, several seconds after they
 * appeared, looking like a CDN fault. Put the raw URLs first and the feature is
 * installed but inert.
 *
 * **`preferOriginal` puts each original before its small copy and is not an optimisation switch.**
 * `/api/art` takes frame one — it is a still tile — so a chapter whose art is
 * an animated GIF does not move under the proxy. One surface wants the file as
 * the artist published it: the fullscreen player's big cover, and only while it
 * is open and the art gate allows it. Everywhere else the proxy stays first,
 * because that cover measured 4,472,805 bytes against 5,502 at w=160.
 *
 * **The small copy is still BEHIND it, not dropped**, for the same reason the
 * original is there in the normal order: a host that refuses the request the
 * browser makes (hotlink rules, a mixed-content block) leaves the proxied copy
 * as a real second chance, and a still cover beats no cover.
 */
export function artCandidates(
  image: string | null | undefined,
  artwork: string | null | undefined,
  width: ArtWidth,
  { preferOriginal = false, smallFirst = false }: { preferOriginal?: boolean; smallFirst?: boolean } = {},
): string[] {
  const raw: string[] = [];
  if (image) raw.push(image);
  if (artwork && artwork !== image) raw.push(artwork);
  const small = (u: string) => (isProxyable(u) ? [artProxyUrl(u, width)] : []);
  if (preferOriginal) return raw.flatMap((u) => [u, ...small(u)]);
  if (smallFirst) return [...raw.flatMap(small), ...raw];
  return raw.flatMap((u) => [...small(u), u]);
}

/**
 * The addresses of the cover for a clip's video, in their order. Under a picture the cover is a small tile, and
 * the copy of 640 is one that the page shows already. With `large` (a sound look) it fills a frame of 1080, so
 * the largest copy comes first, and the one of 640 is its reserve: a large copy that is late or refused must
 * not cost the video its cover (Chad's iPhone, 2026-12-29).
 */
export function clipCoverUrls({ episodeArt, showArt }: { episodeArt?: string; showArt?: string }, large: boolean): string[] {
  const at = (width: ArtWidth) => artCandidates(episodeArt, showArt, width, { smallFirst: true });
  return large ? [...new Set([...at(1024).slice(0, 1), ...at(640).slice(0, 1), ...at(1024)])] : at(640);
}

/**
 * Whether /api/art should hand a response body to the image decoder.
 *
 * `'decode'` — a declared image type, or one so vague it declares nothing.
 * `'refuse'` — a type that is definitely not a raster image.
 *
 * **The Content-Type header was never the security boundary and must not be
 * mistaken for one.** A hostile feed controls that header as easily as it
 * controls the bytes, so any real defence has to come from the decoder's own
 * validation, the byte cap and `limitInputPixels` — all three of which the
 * route applies regardless. What this function is actually for is refusing
 * things that are *documents*: HTML, XML, JSON, and above all SVG, which can
 * carry external references and scripts and has no business reaching a
 * rasteriser when an `<img>` tag will sandbox it perfectly well.
 *
 * Measured on 2026-08-25: 2 of 53 live podcast covers declare
 * `application/octet-stream` or a malformed `image/*`. Both are ordinary
 * JPEGs. A strict list of real image types refuses them, which does not break
 * anything — the component falls back to the raw URL — but it silently drops
 * them out of the optimisation, one of them a 670 KB file. That is the failure
 * this AMBIGUOUS branch exists to prevent, and it is why the branch must not
 * be "tidied" back into the strict list.
 */
export function artTypeVerdict(contentType: string | null | undefined): 'decode' | 'refuse' {
  const type = (contentType ?? '').split(';')[0].trim().toLowerCase();

  // Documents. SVG is the one that matters; the rest are here because a feed
  // serving them to an <img> is broken, not attacking us, and 415 says so.
  if (
    type === 'image/svg+xml' ||
    type === 'image/svg' ||
    type.startsWith('text/') ||
    type.startsWith('application/xml') ||
    type.startsWith('application/json') ||
    type.startsWith('application/rss') ||
    type.startsWith('application/atom')
  ) {
    return 'refuse';
  }

  // Real raster types, plus the two shapes that mean "I am not going to tell
  // you" and are answered by letting the decoder read the magic bytes.
  if (
    type.startsWith('image/') ||
    type === 'application/octet-stream' ||
    type === 'binary/octet-stream' ||
    type === ''
  ) {
    return 'decode';
  }

  return 'refuse';
}

// ---------------------------------------------------------------------------
// The art gate — whether the buffer can afford heavy third-party artwork.
//
// <Player> owns the flag; these two decide it. They live here for the same
// reason the proxy helpers above do: lib/util.ts loads under plain Node, so
// `npm run check:art` pins the SHIPPING functions rather than a copy. The
// reasoning for the gate itself is in docs/ui.md, "Artwork must never outrank
// the audio".
// ---------------------------------------------------------------------------

/**
 * The shape of `HTMLMediaElement.buffered`, named structurally.
 *
 * A `TimeRanges` cannot be constructed outside a browser, so taking the DOM
 * type here would leave the decision untestable and the check script pinning a
 * hand-written copy instead.
 */
export interface TimeRangeList {
  readonly length: number;
  start(index: number): number;
  end(index: number): number;
}

/** How far outside a range the play head may sit and still count as inside it.
 *  Media elements report `currentTime` a hair ahead of the range they are
 *  playing from, and without this an ordinary resume reads as a gap. */
const RANGE_EDGE_TOLERANCE_S = 0.5;

/**
 * Seconds of audio the element can play from where it is, without another byte
 * — or `null` when it cannot play from here at all.
 *
 * **The range CONTAINING the play head, never the last range held.** Those are
 * the same number only while there is one range, and a seek is what makes a
 * second one: an element at 0:50 holding `[0–100]` and `[6880–8900]` can play
 * for 50 more seconds, while the end of its last range is 8,850 seconds away.
 * Measuring to the last byte held reports the gate as comfortable over a play
 * head that is about to run dry — the exact failure the gate exists to prevent,
 * arrived at from the other side.
 *
 * `null` is not `0`. Zero says the buffer ran out under the play head; `null`
 * says the play head is not where the buffer is, which is what a forward seek
 * into undownloaded audio leaves behind. Both shut the gate; only one of them
 * means the element is stuck.
 */
export function playableAhead(buffered: TimeRangeList, positionSec: number): number | null {
  for (let i = 0; i < buffered.length; i++) {
    const start = buffered.start(i);
    const end = buffered.end(i);
    if (positionSec >= start - RANGE_EDGE_TOLERANCE_S && positionSec <= end) {
      return Math.max(0, end - positionSec);
    }
  }
  return null;
}

/**
 * Whether the players may show feed artwork, given the headroom they have.
 *
 * **Hysteresis is the design, not a refinement.** A single threshold
 * oscillates: dropping the art frees the pipe, the buffer recovers, the art
 * reloads, the buffer starves. So the gate opens at 20 s of headroom and does
 * not close until 5 s.
 *
 * **`timeLeft` is what keeps the tail of a file reachable.** In the last
 * seconds of an episode there is less audio remaining than the threshold asks
 * for, so a bare 20 is unreachable however complete the download is — and an
 * element with nothing left to fetch has nothing left to starve. A non-finite
 * or NaN value means "no end in sight" and takes the plain thresholds;
 * subtracting anyway would put NaN on both sides of the comparison and shut the
 * gate for good.
 *
 * **`ahead: null` shuts it.** Nothing is playable from this second, so there is
 * no headroom to spend on a picture.
 */
export function artGateOpen(open: boolean, ahead: number | null, timeLeft: number): boolean {
  if (ahead === null) return false;
  const left = Number.isFinite(timeLeft) ? Math.max(0, timeLeft) : Infinity;
  return open ? ahead >= Math.min(5, left) : ahead >= Math.min(20, left);
}

/**
 * The per-connection NWC spending budget, in whole sats.
 *
 * `remainingSats` is what this app may still send before the budget renews —
 * NOT what the wallet holds. On a connection to your own node those two are
 * wildly different numbers, and `get_balance` answers with the second one.
 */
export interface NwcBudget {
  usedSats: number;
  totalSats: number;
  remainingSats: number;
  /** Unix SECONDS at which the budget resets, when the wallet gives one. */
  renewsAt?: number;
  /** `daily` | `weekly` | `monthly` | `yearly` | `never` — wallet's wording. */
  renewalPeriod?: string;
}

/**
 * Read a NIP-47 `get_budget` response, in msat, into whole sats. Returns null
 * for "no budget applies".
 *
 * **Null is the safe answer and every doubtful input must reach it**, because
 * a null falls the caller back to the wallet's balance — the number this app
 * displayed before budgets were read at all. The opposite default is worse
 * than wrong: a budget misread as 0 renders a funded wallet as empty, paints
 * the boost modal's insufficient-funds warning over it, and gives the user no
 * way to tell that from a wallet that really is spent.
 *
 * So four different inputs collapse to null on purpose:
 *
 *  - **The empty object.** NIP-47 answers an unbudgeted connection with `{}`.
 *  - **A non-positive total.** Wallets that model "unlimited" as `0` exist,
 *    and a total of 0 cannot describe a limit anybody could spend against.
 *  - **Anything non-finite.** `Number(undefined)` is `NaN`, and `NaN` compares
 *    false against every bound, so an unguarded parse produces a budget whose
 *    every arithmetic result is `NaN` — which renders as the string "NaN".
 *  - **A negative used amount.** It cannot be true, and it would inflate the
 *    remainder past the total.
 *
 * `used > total` is NOT one of them: it is an ordinary state on a budget the
 * wallet has just shrunk, and it means zero remaining, which `Math.max` gives.
 * Rejecting it would restore the full balance to the screen at exactly the
 * moment the connection can spend nothing.
 *
 * Sats FLOOR rather than round, both fields, for the same reason every other
 * msat→sat conversion here does: rounding up can only ever overstate what is
 * spendable, and this number sits beside a send button.
 */
export function parseNwcBudget(res: unknown): NwcBudget | null {
  if (!res || typeof res !== 'object') return null;
  const r = res as Record<string, unknown>;
  const total = Number(r.total_budget ?? 0);
  const used = Number(r.used_budget ?? 0);
  if (!Number.isFinite(total) || total <= 0) return null;
  if (!Number.isFinite(used) || used < 0) return null;
  const totalSats = Math.floor(total / 1000);
  const usedSats = Math.floor(used / 1000);
  const renewsAt = Number(r.renews_at);
  return {
    usedSats,
    totalSats,
    // From the msat difference, NOT `totalSats - usedSats`: flooring the
    // subtrahend separately overstates by a sat (10500 − 600 msat is 9 sats,
    // not 10 − 0).
    remainingSats: Math.max(0, Math.floor((total - used) / 1000)),
    renewsAt: Number.isFinite(renewsAt) && renewsAt > 0 ? renewsAt : undefined,
    renewalPeriod: typeof r.renewal_period === 'string' ? r.renewal_period : undefined,
  };
}

/**
 * What an NWC connection can actually send: the MINIMUM of the wallet's
 * balance and the budget's remainder, because either one running out fails the
 * payment. A boost cannot spend a budget the wallet can't fund, and it cannot
 * spend a balance the budget won't release.
 *
 * `budgetLimited` says which of the two binds, and it is deliberately a strict
 * comparison: a budget larger than the balance is not the reason the number is
 * what it is, so calling it one would explain an ordinary low balance as a
 * spending limit the user would then go looking for in their wallet.
 */
export function spendableSats(
  balanceSats: number,
  budget: NwcBudget | null,
): { sats: number; budgetLimited: boolean } {
  if (!budget) return { sats: balanceSats, budgetLimited: false };
  return {
    sats: Math.min(balanceSats, budget.remainingSats),
    budgetLimited: budget.remainingSats < balanceSats,
  };
}

/**
 * Run `fn` over `items` with at most `limit` in flight, results in input order.
 *
 * **Here, and not in the two places that had it, because the second copy was
 * missing.** `favorites-hydrator.ts` bounded its client-side fan-out at six
 * while `lib/pi-batch.ts` used a bare `Promise.allSettled(rest.map(resolve))`
 * — up to 99 concurrent Podcast Index calls out of ONE request, three times
 * over for a 231-track list. PI rate-limits a burst like that, every rejected
 * key falls through to the per-item pass, and a "could not ask" is
 * deliberately never cached, so the identical doomed burst repeats on every
 * page load. Measured on a real account: 4 of 228 tracks resolved, and the
 * same 4 every session, because only a cached SUCCESS survives.
 *
 * Pure and import-free like everything else in this file, so both the browser
 * half and the server half can share it.
 */
export async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      out[i] = await fn(items[i]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/**
 * How many Podcast Index calls one batch handler may have in flight.
 *
 * NOT a parameter, deliberately. A caller that could pass its own ceiling
 * could pass `Infinity`, and this constant exists because the unbounded
 * version shipped: `probeThenBatch` ended with a bare
 * `Promise.allSettled(rest.map(resolve))`, and one request carries up to a
 * hundred refs. Keeping the number here is what lets `check:fanout` pin it by
 * RUNNING the shipping function rather than reading its source.
 *
 * Matches the browser's own hydration ceiling: the point of a batch door is
 * one REQUEST, not one burst.
 */
export const PI_FANOUT = 6;

/**
 * How many THIRD-PARTY feed fetches one walk may have in flight.
 *
 * Separate from {@link PI_FANOUT} because it answers a different question.
 * That one is a courtesy to Podcast Index, whose rate limiter is the thing
 * being respected. This one is about OUR OWN memory: every entry it bounds is
 * a `readCappedText` over an attacker-named URL, and the cap is 8 MB apiece —
 * so the concurrency, not the item count, is what decides the peak.
 *
 * **A cap on the item count is not a cap on the fan-out, and both of the walks
 * this bounds shipped believing it was.** `resolveValueTimeSplits` limits the
 * splits it resolves to 200 and `resolveRemoteItemFromRss` limits the albums
 * it searches to 100 — then started every one of them in a single
 * `Promise.all`. The two walks NEST (a split resolves through the album
 * search), so one request could open 200 x 100 outbound fetches. Both comments
 * say "cap the fan-out"; both capped the list.
 *
 * Higher than `PI_FANOUT` because nothing upstream is being protected here and
 * the walk is latency-visible — it decides which artist a boost pays, with the
 * modal's send button disabled until it answers. A typical publisher lists ten
 * or twenty albums, which is two or three rounds at this width.
 */
export const FEED_FANOUT = 8;

/**
 * Resolve `items`, probe-first, then the rest at a bounded concurrency.
 *
 * **The shape is three separate rules and each one has a cost.**
 *
 * *Probe first, alone.* The first item runs by itself and its failure is
 * UNCAUGHT here — the callers' resolvers already turn Podcast Index's 400/404
 * "not found" into a null, so a throw means PI itself is unreachable. Bail and
 * leave every key absent rather than recording absences nobody observed.
 *
 * *Then bounded.* This ran as `Promise.allSettled(rest.map(resolve))` and that
 * is what made a 231-track favorites list resolve 4 titles — the same 4 every
 * session. One request carries up to a hundred refs, so it fired up to 99
 * concurrent PI calls out of a single handler; PI rate-limits the burst; the
 * rejections leave keys absent, so the client falls through to its per-item
 * pass, which bursts again. A "could not ask" is deliberately never cached, so
 * every page load repeated the identical failure and only a cached SUCCESS
 * survived. The count could not move.
 *
 * *A rejection leaves the key ABSENT, never null.* Absent means "we could not
 * ask" and the caller may try again; null means "asked, and there is none".
 * Collapsing them turns a rate limit into a permanent negative cache.
 *
 * Lives here rather than in `lib/pi-batch.ts` because that module imports
 * `lib/pi.ts`, which reads `process.env` and cannot load under plain Node —
 * so a check script could only ever have read its source. Here the pin runs
 * the real thing.
 */
export async function probeThenBatch<T, R>(
  items: T[],
  resolve: (item: T) => Promise<R | null>,
  key: (item: T) => string,
  out: Record<string, R | null>,
): Promise<void> {
  if (!items.length) return;
  const [first, ...rest] = items;
  try {
    out[key(first!)] = await resolve(first!);
  } catch {
    return;
  }
  const settled = await mapLimit(rest, PI_FANOUT, async (item) => {
    try {
      return { ok: true as const, value: await resolve(item) };
    } catch {
      return { ok: false as const };
    }
  });
  settled.forEach((r, i) => {
    if (r.ok) out[key(rest[i]!)] = r.value;
  });
}

/**
 * A community playlist as the `Podcast` every list row and the player expect.
 * The one shape both the server (search lane, guid lookup) and the browser use.
 * The id is negative (`-fnvHash(feedUrl)`): the repo's mark for "not a PI record".
 */
export function communityPlaylistToPodcast(s: CommunityPlaylistSummary): Podcast {
  return {
    id: -fnvHash(s.feedUrl),
    podcastGuid: s.podcastGuid,
    title: s.title,
    description: s.description,
    image: s.coverUrl,
    artwork: s.coverUrl,
    url: s.feedUrl,
    medium: 'musicL',
    isPreview: true,
    ...(s.ownerName ? { author: s.ownerName } : {}),
    nostrNpubs: [{ npub: s.ownerNpub, pubkey: s.ownerPubkey }],
  };
}

/**
 * Pay the legs of one boost in `order`, one START at a time — and, with
 * `moveOnAfterMs`, without letting a slow leg hold the rest.
 *
 * Plain (no `moveOnAfterMs`), each leg settles before the next starts: the rule
 * for WebLN (a prompt per payment), Spark, BOOST ALL and streaming. With it, a
 * leg that has had `moveOnAfterMs` with no answer keeps waiting in the
 * background while the next leg starts. Chad, 2026-11-18: one NWC leg that the
 * wallet answered only after the 60 s cap held every later leg for that minute.
 * Starts stay in order and one at a time, so only the waiting overlaps.
 *
 * `onAllStarted` fires once every leg has started (a redirect's show block waits
 * on it). The promise settles only when EVERY leg has: the log, the note and the
 * confetti read every result. A leg that throws stops the legs not yet started
 * and rejects the run, as the plain loop did (`payOne` itself never throws).
 *
 * `shouldStop` is the panel's CANCEL. It is asked before each START, never
 * after: a leg already handed to the wallet cannot be called back, so it keeps
 * waiting and is judged like any other. A stopped run does NOT fire
 * `onAllStarted` (a redirect's show share must not start behind a cancel), and
 * the legs it never started stay holes for the caller to mark (`sendBoost`).
 * Pinned by `check:lnurl`.
 */
export async function payInOrder(
  order: readonly number[],
  pay: (index: number) => Promise<void>,
  opts: {
    moveOnAfterMs?: number;
    onAllStarted?: () => void;
    shouldStop?: () => boolean;
    timer?: (ms: number) => { done: Promise<void>; cancel: () => void };
  } = {},
): Promise<void> {
  const timer = opts.timer ?? ((ms: number) => {
    let id: ReturnType<typeof setTimeout> | undefined;
    const done = new Promise<void>((resolve) => { id = setTimeout(resolve, ms); });
    return { done, cancel: () => clearTimeout(id) };
  });
  let failure: { error: unknown } | null = null;
  let stopped = false;
  const running: Promise<void>[] = [];
  for (const i of order) {
    if (failure) break;
    if (opts.shouldStop?.()) { stopped = true; break; }
    const settled = pay(i).then(
      () => undefined,
      (error: unknown) => { failure ??= { error }; },
    );
    running.push(settled);
    if (opts.moveOnAfterMs === undefined) {
      await settled;
      continue;
    }
    const t = timer(opts.moveOnAfterMs);
    await Promise.race([settled, t.done]);
    t.cancel();
  }
  if (!failure && !stopped) opts.onAllStarted?.();
  await Promise.all(running);
  if (failure) throw (failure as { error: unknown }).error;
}
