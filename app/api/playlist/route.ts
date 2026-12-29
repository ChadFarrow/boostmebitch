import { NextResponse } from 'next/server';
import { withErrorHandling, NO_STORE } from '@/lib/api-handler';
import { rateLimit } from '@/lib/rate-limit';
import { getFeedTitle, getPlaylistChannel, getPodcastByDeclaredGuid, getPodcastByFeedUrl } from '@/lib/pi';
import { resolvePlaylistTracks } from '@/lib/playlist-db';
import { batchEpisodes, episodeKey, MAX_BATCH } from '@/lib/pi-batch';
import { mergeRssOverPi, playlistRowId, playsAsTracks } from '@/lib/util';
import { communityIdFromFeedUrl } from '@/lib/curated-playlists';
import { readCommunityChannel } from '@/lib/community/channel';
import { isGoneFeed } from '@/lib/curated-gone-server';
import type { Episode, PlayGroup, Podcast } from '@/lib/types';
import type { PlaylistItemRef } from '@/lib/feed-xml';

/**
 * One PAGE of a `<podcast:medium>musicL</podcast:medium>` playlist.
 *
 *   GET /api/playlist?url=<feedUrl>&offset=0&limit=100
 *     → { podcast, episodes, total, offset, notFound, couldNotAsk }
 *
 * A playlist publishes no `<item>` elements: its contents are channel-level
 * `<podcast:remoteItem>` references, one Podcast Index lookup each. The live
 * HGH playlist holds 1217 distinct ones, so the whole list is not a request
 * anybody can make — hence the page, and hence the client's "load more" being
 * a real fetch rather than the pure reveal `<EpisodeList>` uses for a feed it
 * already holds.
 *
 * **GET, not the existing POST /api/episode-by-guid/batch.** That route's body
 * is per-user, so it sets no cache header. A playlist page is public and
 * byte-identical for every viewer, so the whole point here is that a shared
 * cache can answer it — which is what keeps thirteen pages of one playlist off
 * PI's quota. That is also why the guids stay server-side: the URL is short and
 * cacheable, while a hundred item guids (routinely permalink URLs) are not.
 */

// Matches /api/publisher and the two batch routes: this fans out to PI, so it
// sits with the fan-out allowance rather than the by-guid hydration burst.
const PLAYLIST_RATE_LIMIT = 30;

/**
 * Same shape as /api/feed's: `max-age` so a reader paging back and forth does
 * not re-download a page the browser already has, `s-maxage` so the first
 * reader of a page pays for everyone.
 */
const PLAYLIST_CACHE = {
  'Cache-Control': 'public, max-age=60, s-maxage=300, stale-while-revalidate=600',
};

/**
 * A community playlist read from OUR store: its maker edits it and then reads
 * this page back to label the rows, and a delete must take it off the CDN, so it
 * is shared-cached 30 s, not the five minutes a remote feed gets.
 *
 * **Keep the `max-age`.** Without it the browser asks again on every visit:
 * `/playlists` once counted each row with one of these, so a few visits in a
 * minute spent the per-IP allowance and the playlist the listener then opened
 * came back 429, empty (measured by e2e:communityui, section 7a). The counts
 * now come from `/api/playlist-counts`, but a reader paging back and forth is
 * the same shape.
 */
const COMMUNITY_PLAYLIST_CACHE = {
  'Cache-Control': 'public, max-age=30, s-maxage=30, stale-while-revalidate=60',
};

/**
 * Digits only — NOT `Number()`, and NOT `parseInt`.
 *
 * `Number('0x64')` is 100 and `Number('1e3')` is 1000; `parseInt('64abc')` is
 * 64. Each yields a plausible page from a parameter the caller never wrote,
 * and every distinct spelling of the same number is another CDN cache entry
 * for bytes we already hold — the amplification `artWidth` documents.
 */
function digits(raw: string | null, fallback: number): number | null {
  if (raw == null || raw === '') return fallback;
  if (!/^\d{1,9}$/.test(raw)) return null;
  return Number(raw);
}

/**
 * Podcast Index's record for this playlist feed, or null when it holds none.
 *
 * **A playlist can be in Podcast Index, and this route used to assert it was
 * not.** `getPlaylistChannel` builds its podcast from the RSS alone and stamps
 * `isPreview: true` unconditionally — an absence nobody had observed. PI holds
 * every playlist in ChadF's collection (It's A Mood is feed 7443544, guid
 * 30b31f6c-…), so opening one from there replaced a real record with a preview:
 * the header read "NOT IN PI · PREVIEW" over a feed PI resolves by guid, and
 * `<FavHeart>` — which renders nothing without a `podcastGuid` — withheld the
 * show favorite altogether. Both faults are silent, and the second is the
 * expensive one: a control that is absent reads as a feature that does not
 * exist, not as a bug.
 *
 * A THROW IS NOT A MISS, and is swallowed anyway. It means PI is unreachable,
 * and this page must still render its rows rather than 500 into the client's PI
 * breaker and disable metadata resolution for the whole tab. The record we fall
 * back to is genuinely preview-shaped then — synthetic id, no guid, not
 * restorable from a URL — which is what the flag gates; only the stamp's wording
 * over-claims, for one page.
 *
 * **`asked: false` makes the answer `no-store`, on its own.** This used to rest
 * on `batchEpisodes` failing in the same breath, so that `couldNotAsk > 0` kept
 * the page out of the CDN — but two answers ask PI about NO row: a page past the
 * end, and a page the playlist database answers whole (`resolvePlaylistTracks`,
 * which on a music playlist is most pages). Both went out with `PLAYLIST_CACHE`,
 * so one PI blip put the guid-less, preview-stamped header in the CDN for five
 * minutes, and the heart stayed hidden for everyone who opened it (full-code
 * review 2026-11-19).
 */
async function piRecordFor(feedUrl: string): Promise<{ record: Podcast | null; asked: boolean }> {
  try {
    return { record: await getPodcastByFeedUrl(feedUrl), asked: true };
  } catch {
    return { record: null, asked: false };
  }
}

export async function GET(req: Request) {
  const limited = rateLimit(req, 'playlist', PLAYLIST_RATE_LIMIT);
  if (limited) return limited;

  const { searchParams } = new URL(req.url);
  const url = searchParams.get('url')?.trim();
  if (!url) return NextResponse.json({ error: 'missing url' }, { status: 400 });
  // Same cap every sibling proxy param carries.
  if (url.length > 2048) return NextResponse.json({ error: 'invalid url' }, { status: 400 });

  const offset = digits(searchParams.get('offset'), 0);
  const rawLimit = digits(searchParams.get('limit'), MAX_BATCH);
  if (offset === null || rawLimit === null) {
    return NextResponse.json({ error: 'invalid offset or limit' }, { status: 400 });
  }
  // One page is at most one `batchEpisodes` call, so the cap that route already
  // enforces is this one's cap too — there is no second ceiling to keep in sync.
  const limit = Math.min(Math.max(rawLimit, 1), MAX_BATCH);

  return withErrorHandling(async () => {
    // A community playlist's feed is OURS: read the songs from the store, never
    // over HTTP (in dev the feed origin is a private address `safeFetch` refuses,
    // and in production it would be a round trip to ourselves).
    const communityId = communityIdFromFeedUrl(url);
    let channel: Awaited<ReturnType<typeof getPlaylistChannel>>;
    let piRecord: Podcast | null = null;
    // A community playlist never asks PI for its record, so it has nothing to
    // have failed at.
    let piRecordAsked = true;
    // Through `readCommunityChannel`, the read `/api/playlist-counts` makes too,
    // so a count on /playlists is this page's `total`.
    if (communityId) {
      channel = await readCommunityChannel(communityId);
    } else {
      let pi: Awaited<ReturnType<typeof piRecordFor>>;
      [channel, pi] = await Promise.all([getPlaylistChannel(url), piRecordFor(url)]);
      piRecord = pi.record;
      piRecordAsked = pi.asked;
    }
    if (!channel) {
      // Deleted by its owner, or only unreadable now? The page says which. A playlist of
      // ours is read from the store, so there is no address to ask.
      const gone = !communityId && await isGoneFeed(url);
      return NextResponse.json(gone ? { error: 'not found', gone } : { error: 'not found' }, { status: 404 });
    }
    // PI can hold this playlist under its URL with whitespace pasted into it —
    // see `getPodcastByDeclaredGuid`. The document is already in the cache.
    // Asked only after PI ANSWERED the URL lookup, and a throw here is a header
    // PI could not be asked about, so it is `no-store` as well (`piRecordFor`).
    if (!piRecord && piRecordAsked && !communityId) {
      try {
        piRecord = await getPodcastByDeclaredGuid(url);
      } catch {
        piRecordAsked = false;
      }
    }

    // The feed's own title, medium, art and value block win — the document was
    // read moments ago and cannot be stale — while PI keeps the numeric id and
    // the guid, which only it can supply and which every other device resolves
    // by. Same precedence /api/search and /api/publisher already apply.
    //
    // No blank-record test guards this, unlike those two: `mergeRssOverPi` takes
    // the title from the RSS either way, so PI's EMPTY one still contributes its
    // guid — which is the case that matters most here, since a playlist PI
    // registered but never parsed (ChadF's Greatest Hits, feed 7683902) is
    // exactly the feed whose favorite heart would otherwise stay hidden.
    const podcast = piRecord ? mergeRssOverPi(piRecord, channel.podcast) : channel.podcast;
    const { refs } = channel;
    // A header built while PI could not be asked is not an answer either — see
    // `piRecordFor`. The row-level twin is `couldNotAsk` below.
    const pageCache = !piRecordAsked ? NO_STORE : communityId ? COMMUNITY_PLAYLIST_CACHE : PLAYLIST_CACHE;
    // The show the playlist was built from. Its episode markers are bare titles
    // — "Saddle Up" — so without this the heading above a run of tracks is a
    // word with no stated relationship to anything. Resolved AFTER the channel,
    // because only the channel names the source feed.
    //
    // **STARTED here and awaited at the return, rather than awaited here.** It
    // is part of the answer, so it cannot become an enrichment that arrives
    // later — but it is a whole second document off a third-party host, and
    // nothing below it depends on the title, so waiting for it before the page
    // work even begins put an 8-second fetch timeout in series ahead of every
    // Podcast Index lookup this page makes. Now it runs beside them and is
    // already in hand by the time the rows are built.
    //
    // The `.catch` is required by the change, not decoration: a promise created
    // here and awaited several `await`s later would otherwise be an unhandled
    // rejection. `null` is `getFeedTitle`'s own answer for a feed it cannot
    // read, and it is strictly better than what an uncaught throw did before —
    // 500 the whole page over a missing heading.
    const sourceShowPromise = channel.sourceFeedUrl
      ? getFeedTitle(channel.sourceFeedUrl).catch(() => null)
      : Promise.resolve(null);
    const page = refs.slice(offset, offset + limit);
    const playGroups = playGroupsOf(refs);
    if (!page.length) {
      return NextResponse.json(
        {
          podcast, episodes: [], total: refs.length, offset,
          nextOffset: null, notFound: 0, couldNotAsk: 0, sourceShow: await sourceShowPromise,
          playGroups,
        },
        { headers: pageCache },
      );
    }

    // ── The accelerator, in front of Podcast Index ──────────────────────────
    // A page is 100 refs and every one of them is a PI lookup. The StableKraft
    // database already holds 13,783 of these tracks with their value blocks, so
    // it is asked first and PI is left with the misses — measured on It's A
    // Mood, 319 of 342 refs answered by ONE 117 ms query.
    //
    // It is an accelerator and never an authority, which is three separate
    // things (see lib/playlist-db.ts): the FEED still decides membership and
    // order, so there is no playlist-id mapping to keep in sync; a miss is not
    // an answer, so months-stale data is harmless rather than wrong; and any
    // failure is `null`, which reverts to asking PI for everything. Unset
    // `PLAYLIST_DB_URL` and this whole branch disappears.
    //
    // It answers with tracks and NO PAYEE, and that is the money rule:
    // `payableValue` reads `episode.value` first, so a block carried through here
    // would outrank the track's own feed. See `PlaylistDbTracks`.
    //
    // **Asked only when the rows are TRACKS (`playsAsTracks`).** The database
    // is StableKraft's track table: no show notes, no show title. That is all a
    // song row needs, but a `podcastL` row is an EPISODE that opens the detail
    // view, and the table holds some podcasts too — so on the Small Group Shows
    // list it answered 20 of 114 rows with episodes that had no notes to show.
    // A miss is harmless and a hit is not, which is the accelerator rule.
    const db = playsAsTracks(podcast) ? await resolvePlaylistTracks(page) : null;
    const stillNeeded = db
      ? page.filter((ref) => !db.tracks.has(episodeKey(ref)))
      : page;

    // `batchEpisodes({})` would be a wasted round trip on a fully-cached page.
    const resolved = stillNeeded.length ? await batchEpisodes(stillNeeded) : {};

    // THE THREE-STATE ANSWER, carried through rather than flattened. See
    // lib/pi-batch.ts: a key with a value resolved, a key holding null is PI
    // saying "not found", and an ABSENT key is "we could not ask" — PI down, or
    // our own rate limit. Collapsing the third into the second is the
    // negative-cache poisoning lib/podcast-meta.ts's COULD_NOT_ASK set exists to
    // prevent, and here it would also be a lie on screen: a track nobody asked
    // about would render as one that does not exist.
    //
    // EVERY ref yields a row. A dropped row is invisible, and an invisible track
    // makes the playlist look shorter than the curator published it — with
    // nothing on screen to say so, and no way for the reader to reach it, since
    // `nextOffset` steps straight past.
    const episodes: Episode[] = [];
    let notFound = 0;
    let couldNotAsk = 0;
    for (const ref of page) {
      const key = episodeKey(ref);
      // A database hit is a resolved row and is NOT counted as `notFound` or
      // `couldNotAsk` — those two describe what Podcast Index said, and PI was
      // never asked about this ref.
      const cached = db?.tracks.get(key);
      if (cached) { episodes.push(cached); continue; }
      if (!(key in resolved)) {
        couldNotAsk++;
        episodes.push(placeholder(ref, 'could-not-ask'));
        continue;

      }
      const ep = resolved[key];
      if (ep) episodes.push(withMarkers(ep, ref));
      else {
        notFound++;
        episodes.push(placeholder(ref, 'not-found'));
      }
    }

    // ── No row carries a payee ──────────────────────────────────────────────
    // Only a track's own album feed can name who it pays, and one page is up to
    // MAX_BATCH rows from about as many feeds: measured on the Homegrown Hits
    // playlist, 100 rows span 69 feeds, 7.5 s to read at FEED_FANOUT against
    // 1.7 s for this page. So the page ships none, a row reads as not read
    // (`valueNotRead`), and `/api/item-value` answers when it plays or its BOOST
    // is pressed. The playlist's own block is NOT a fallback: it belongs to the
    // curator (`payableValue`).

    const nextOffset = offset + page.length < refs.length ? offset + page.length : null;

    return NextResponse.json(
      {
        podcast, episodes, total: refs.length, offset, nextOffset, notFound, couldNotAsk,
        // Started before the page work; by here it has almost always settled.
        sourceShow: await sourceShowPromise,
        playGroups,
      },
      {
        headers:
          // A page we could not fully ask about is not an answer, so it must not
          // be cached — the retry has to actually reach PI again. `notFound`
          // rows ARE cacheable: PI answered.
          //
          couldNotAsk > 0 ? NO_STORE : pageCache,
      },
    );
  }, 'playlist fetch failed');
}

/**
 * A row for a track that could not be resolved.
 *
 * It carries the two identifiers off the wire, which is the whole record — the
 * title and cover come from resolution and are merely nice. That is why the
 * favorite heart still renders on one of these (see `<FavTrackHeart>`'s note in
 * components/fav-heart.tsx): withholding it until PI has crawled the album
 * would hide the control on exactly the independent releases this app exists to
 * pay.
 *
 * `enclosureUrl` is empty, so the client must SUPPRESS every play control on
 * this row rather than disable it — `play()` with an empty enclosure puts a dead
 * track in the player. The negative `-fnvHash(key)` id is the repo's convention
 * for "not a real PI record", shared with RSS-derived episodes and live items,
 * and it is deterministic so the row keeps its React key across a retry.
 */
function placeholder(
  ref: PlaylistItemRef,
  unresolved: NonNullable<Episode['unresolved']>,
): Episode {
  return {
    id: playlistRowId(ref.feedGuid, ref.itemGuid),
    guid: ref.itemGuid,
    podcastGuid: ref.feedGuid,
    title: '',
    enclosureUrl: '',
    // NOT the playlist's id: a list feed's id is never the id of what it lists
    // (`ownFeedId`). Nothing here knows the track's own, so 0 = not known.
    feedId: 0,
    unresolved,
    // Carried even here, so an unresolved row keeps its place under the right
    // heading instead of silently moving the episode boundary.
    playlistGroup: ref.episode,
    playlistPlays: ref.plays,
  };
}

/**
 * How many tracks sit under each `<podcast:txt purpose="playcount">` marker,
 * over the WHOLE list, in wire order — `[{ plays: 24, tracks: 1 }, …]`.
 *
 * Computed here rather than on the client because a page is 100 rows and the
 * client counts only what it has loaded: the Greatest Hits list's bottom group
 * is ~800 tracks, so a count taken over the loaded rows would read "2 plays ·
 * 100 tracks" and then grow on every "load more". Deduped refs, so a track
 * listed twice counts once, matching `total`.
 *
 * Undefined when the list carries no play-count marker at all, so the ordinary
 * playlists do not grow an empty array on every page.
 */
function playGroupsOf(refs: PlaylistItemRef[]): PlayGroup[] | undefined {
  const out: PlayGroup[] = [];
  for (const ref of refs) {
    if (!ref.plays) continue;
    const last = out[out.length - 1];
    if (last && last.plays === ref.plays) last.tracks += 1;
    else out.push({ plays: ref.plays, tracks: 1 });
  }
  return out.length ? out : undefined;
}

/**
 * A resolved row plus what the playlist document said ABOVE it — the episode
 * caption and the play count. Both come from the curator's markers, never from
 * Podcast Index or the database, which know nothing about this list. One
 * function for the two so a third marker kind is added in one place; the
 * database path (`lib/playlist-db.ts`) hands the same two fields to
 * `dbRowToEpisode` and must stay in step with it.
 */
function withMarkers(ep: Episode, ref: PlaylistItemRef): Episode {
  if (!ref.episode && !ref.plays) return ep;
  const out = { ...ep };
  if (ref.episode) out.playlistGroup = ref.episode;
  if (ref.plays) out.playlistPlays = ref.plays;
  return out;
}
