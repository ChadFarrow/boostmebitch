import { NextResponse } from 'next/server';
import { communityIdFromFeedUrl } from '@/lib/curated-playlists';
import { PI_EPISODE_MAX, getEpisodes, getFeedFromRss, getLiveItemsForFeed, getLiveItemsFromRssDetailed, getPodcast, getRssEpisodeEnrichment, getRssEpisodesNewerThan, knownMovedEntry, movedEntryId } from '@/lib/pi';
import type { Episode, Podcast } from '@/lib/types';
import { withErrorHandling } from '@/lib/api-handler';
import { rateLimit } from '@/lib/rate-limit';
import { isMusicMedium, compareEpisodeOrder, onlyListedEpisodes, piCeilingCutList, rssCatchUpAfter, feedItemValue, feedEnclosure, feedLiveItems } from '@/lib/util';

const LIVE_RANK: Partial<Record<NonNullable<Episode['liveStatus']>, number>> = {
  live: 0,
  pending: 1,
};

/**
 * Ceiling for the serialized `episodes` array.
 *
 * Vercel's Node runtime refuses a non-streamed response body over 4.5 MB, and
 * this route now asks PI for up to `PI_EPISODE_MAX` items, so an archive show
 * with long notes can build a payload the platform will not send — which
 * arrives as a 500 and a blank show page, i.e. a feed that worked while it was
 * truncated breaking outright once it isn't. 3.5 MB leaves room for `podcast`
 * and the headers.
 */
const EPISODES_BUDGET_BYTES = 3.5 * 1024 * 1024;

/**
 * `max-age` is the half that was missing, and this is the largest body the app
 * serves.
 *
 * With `s-maxage` alone the CDN may hold a feed for five minutes while the
 * BROWSER re-downloads all of it on every mount — and `<EpisodeList>` unmounts
 * whenever an episode opens, so show → episode → back → episode fetches the
 * whole feed once per step, on the connection the reader is waiting on. Sixty
 * seconds of private cache makes that navigation free without introducing a
 * staleness class that did not already exist: a shared cache has been allowed
 * to answer with a five-minute-old copy of this document since it was written,
 * and the one field on it that goes out of date within a minute — a live item's
 * status — is not read from here at all. `/api/live-status` polls it every ten
 * seconds and `applyLiveStatuses` patches the rows in place.
 */
const FEED_CACHE_CONTROL = 'public, max-age=60, s-maxage=300, stale-while-revalidate=600';

/**
 * Shrink `episodes` to {@link EPISODES_BUDGET_BYTES}, oldest first.
 *
 * Prose is shed before rows are, because the two costs are not the same thing.
 * `contentEncoded` (the full show notes) and `description` are nearly all the
 * bytes and **no list row reads either** — only the detail view does, and it
 * already renders a notes-less episode. An episode stripped of both still
 * lists, plays, favorites and boosts. A dropped one is invisible, which is the
 * truncation this whole change exists to remove, so it happens only when
 * shedding every word in the feed still isn't enough.
 *
 * Order is load-bearing: `episodes` is already sorted (live first, then the
 * feed's own order), so trimming from the end takes the rows a reader reaches
 * last, and live items at the front are never touched.
 */
const SHEDDABLE: readonly (keyof Episode)[] = ['contentEncoded', 'description'];

function fitEpisodesToBudget(episodes: Episode[]): Episode[] {
  const out = episodes.slice();
  const sizes = out.map((e) => Buffer.byteLength(JSON.stringify(e)));
  let total = sizes.reduce((a, b) => a + b, 0);
  if (total <= EPISODES_BUDGET_BYTES) return episodes;

  let shed = 0;
  for (const field of SHEDDABLE) {
    for (let i = out.length - 1; i >= 0 && total > EPISODES_BUDGET_BYTES; i--) {
      if (out[i][field] == null) continue;
      const stripped = { ...out[i], [field]: undefined };
      const size = Buffer.byteLength(JSON.stringify(stripped));
      total -= sizes[i] - size;
      sizes[i] = size;
      out[i] = stripped;
      shed++;
    }
  }
  // `> 1`, not `> 0`: a single episode whose own notes are past the budget has
  // already been stripped above, and answering with an empty list would read
  // as a feed with no episodes rather than as one very large one.
  while (out.length > 1 && total > EPISODES_BUDGET_BYTES) {
    total -= sizes.pop() ?? 0;
    out.pop();
  }
  console.warn(
    `[feed] response over budget: shed prose from ${shed} field(s), kept ${out.length} of ${episodes.length} episodes`,
  );
  return out;
}

export async function GET(req: Request) {
  const limited = rateLimit(req, 'feed', 60);
  if (limited) return limited;
  const { searchParams } = new URL(req.url);
  // Non-PI preview feed: build the whole { podcast, episodes } from raw RSS.
  // The synthetic id can't be re-resolved server-side to a URL, so the client
  // passes the feed URL directly for these.
  const url = searchParams.get('url');
  // Length cap, as every sibling route has (chapters/transcript 2000,
  // by-guid 2048). This one was the only proxy param without one.
  if (url && url.length > 2048) {
    return NextResponse.json({ error: 'invalid url' }, { status: 400 });
  }
  if (url) {
    // A community playlist's feed is ours and holds no episodes; never fetch it
    // over HTTP (see /api/playlist, which reads the store instead).
    if (communityIdFromFeedUrl(url)) return NextResponse.json({ error: 'not found' }, { status: 404 });
    return withErrorHandling(async () => {
      const parsed = await getFeedFromRss(url);
      if (!parsed) return NextResponse.json({ error: 'not found' }, { status: 404 });
      // Same budget as the PI path: this one reads every <item> in a document
      // `safeFetch` accepts up to 8 MB, so it has always been able to build a
      // body the platform will not send.
      const fitted = fitEpisodesToBudget(parsed.episodes);
      return NextResponse.json({ ...parsed, episodes: fitted, truncated: fitted.length < parsed.episodes.length }, {
        headers: { 'Cache-Control': FEED_CACHE_CONTROL },
      });
    }, 'feed fetch failed');
  }
  const id = Number(searchParams.get('id'));
  if (!Number.isInteger(id) || id <= 0) {
    return NextResponse.json({ error: 'missing or invalid id' }, { status: 400 });
  }
  return withErrorHandling(async () => {
    const feed = await readFollowingMove(id);
    if (!feed) return NextResponse.json({ error: 'not found' }, { status: 404 });
    return NextResponse.json(feed, { headers: { 'Cache-Control': FEED_CACHE_CONTROL } });
  }, 'feed fetch failed');
}

interface FeedById {
  podcast: Podcast;
  episodes: Episode[];
  truncated: boolean;
}

/**
 * Feed `id`, or the Podcast Index entry its feed MOVED to (#708).
 *
 * A show that moves hosts with a 301 and keeps its guid can leave PI holding
 * two entries, and the client asks for the one `/podcasts/byguid` answered —
 * the OLD one, which PI still crawls through the redirect but stopped
 * updating (Local Bitcoiners: 7683299, every episode on the show cover, while
 * 8129640 at the Podhome address carries the per-episode art). The client also
 * keeps a resolved guid for seven days (`bmb:pmeta`), so the id it sends can
 * be the old one long after the server knows better. So this route answers
 * for the entry at the new address, under that entry's own id; `<EpisodeList>`
 * then pushes the record into the store (`syncSelectedPodcast` matches on the
 * guid), refetches once under the new id, and a boost from the show page names
 * the live feed id. ONLY this route follows the move: a guid resolve still
 * answers PI's `byguid` entry (Chad, 2026-11-29), so a surface that never
 * opens the show page keeps the old id. The payee is the same.
 *
 * - A feed whose read did not redirect for good costs NOTHING extra: the move
 *   is read off the enrichment fetch `readFeedById` already makes, and
 *   `movedEntryId` asks Podcast Index only when there is one, once a day. A
 *   301 that only tidies the address (http to https) counts as a move too: it
 *   costs that one ask, and PI answers a miss or the same show.
 * - A move this server already confirmed reads the new entry FIRST, so the
 *   old entry's thousand-row episode request is not made and thrown away.
 * - Never a different guid (`pickMovedEntry`), and the new entry's read is
 *   only taken when it answers with the same guid; any failure there serves
 *   the old entry, exactly as before. Payment is unchanged: only RSS names a
 *   payee, and the old address redirects to the same document.
 * - One step only. The new entry's own read sees no redirect, so there is
 *   nothing further to follow.
 */
async function readFollowingMove(id: number): Promise<FeedById | null> {
  const known = knownMovedEntry(id);
  if (known) {
    const moved = await readFeedById(known.id).catch(() => null);
    if (moved && moved.podcast.podcastGuid === known.podcastGuid) return moved;
  }
  const own = await readFeedById(id);
  if (!own) return null;
  const to = await movedEntryId(own.podcast);
  if (to == null || to === id || to === known?.id) return own;
  const moved = await readFeedById(to).catch(() => null);
  return moved && moved.podcast.podcastGuid === own.podcast.podcastGuid ? moved : own;
}

/** The `{ podcast, episodes, truncated }` answer for one Podcast Index feed id,
 *  or null when PI holds no such feed. Throws where PI throws (an outage). */
async function readFeedById(id: number): Promise<FeedById | null> {
  // Live-items lookup is best-effort — a PI hiccup on /episodes/live should
  // not blank out the whole feed page.
  const [podcast, episodes, piLive] = await Promise.all([
    getPodcast(id),
    // Ask for everything PI will give: the client reveals rows a page at a
    // time, so a long feed costs the reader nothing until they scroll, while
    // an episode we never requested is one no later call can fetch.
    getEpisodes(id, PI_EPISODE_MAX),
    getLiveItemsForFeed(id).catch(() => [] as Episode[]),
  ]);
  // PI's episode API doesn't expose <podcast:socialInteract> or full show
  // notes, so we fetch the RSS and parse both in one pass. Best-effort:
  // failure leaves episodes without socialInteract/contentEncoded rather
  // than breaking the whole feed.
  const EMPTY_ENRICHMENT = {
    episodes: new Map(), feedMedium: undefined, feedPodroll: undefined,
    feedFunding: undefined, feedNostrNpubs: undefined, feedTitle: undefined, feedPublisher: undefined,
    rssRead: false, listedGuids: null, feedValue: undefined,
  };
  const { episodes: enrichMap, rssRead, listedGuids, feedValue, feedMedium, feedPodroll, feedFunding, feedNostrNpubs, feedTitle, feedPublisher } =
    podcast?.url
      ? await getRssEpisodeEnrichment(podcast.url).catch(() => EMPTY_ENRICHMENT)
      : EMPTY_ENRICHMENT;
  if (!podcast) return null;
  // Music album feeds (medium=music) sort by disc (podcast:season) then track
  // (podcast:episode) instead of by date, and list only what their feed lists.
  const isMusic = isMusicMedium(podcast) || feedMedium === 'music';
  // A show lists the episodes its feed lists — Podcast Index keeps a row after
  // the publisher deletes or replaces the item. On an album that row sorts
  // FIRST ("Tinderbox", PI 6422170); on a show it is a deleted draft still on
  // the page ("OB-000 Practice Run", PI 8125803). `null` (unread feed, an item
  // with no guid, a capped scan) keeps every row, and a podcast keeps every
  // row newer than the newest one the read lists. The rules, and why the
  // catch-up below reaches back to the start on an album only, are pinned by
  // check:trackorder (lib/util.ts).
  const listed = listedGuids ?? null;
  const piRows = onlyListedEpisodes(episodes, listed, isMusic);
  // Episodes the feed published since PI last crawled it. PI crawls on its
  // own schedule, so a new episode could stay off this page for a day while
  // every app that reads the RSS itself already listed it. Only items newer
  // than PI's newest — see `getRssEpisodesNewerThan` for why the bound —
  // except on a music album whose list the read vouches for, which takes
  // every listed item PI lacks (`rssCatchUpAfter`), so a track replaced under
  // a guid PI has not crawled is not lost with the row dropped above. They
  // go through the same dedupe and value merge below as PI's rows, and they
  // are in `enrichMap`, so their payee is the feed's item block, else its
  // channel block, else none. Best-effort, like the enrichment itself.
  const newestPi = episodes.reduce((max, e) => Math.max(max, e.datePublished ?? 0), 0);
  const fresh = rssRead && podcast.url
    ? await getRssEpisodesNewerThan(
        podcast.url,
        id,
        rssCatchUpAfter(newestPi, listed, isMusic),
        new Set(episodes.map((e) => e.guid).filter((g): g is string => !!g)),
      ).catch(() => [] as Episode[])
    : [];
  // The publisher's RSS decides which live items exist whenever it was read;
  // PI's rows stand in only when it was not. Never a union in which PI wins
  // a guid — a PI row carries no `liveValue` and no payee. See `feedLiveItems`.
  const rssLiveRead = podcast.url
    ? await getLiveItemsFromRssDetailed(podcast.url, id, podcast.podcastGuid)
      .catch(() => ({ ok: false, items: [] as Episode[] }))
    : { ok: false, items: [] as Episode[] };
  // Dedupe by guid, for a feed that repeats one.
  const seenGuid = new Set<string>();
  const liveItems: Episode[] = [];
  for (const e of feedLiveItems(piLive, rssLiveRead)) {
    if (e.guid && seenGuid.has(e.guid)) continue;
    if (e.guid) seenGuid.add(e.guid);
    liveItems.push(e);
  }
  // Live items take precedence over a same-guid regular episode (they carry
  // the liveStatus tag we want to surface).
  const liveIds = new Set(liveItems.map((e) => e.id));
  // Deduplicate regular episodes by guid then id — PI occasionally returns
  // duplicate records when a feed has non-unique or missing guids.
  const seenRegularGuid = new Set<string>();
  const seenRegularId = new Set<number>();
  const seenTitleDate = new Set<string>();
  const regular = [...piRows, ...fresh].filter((e) => {
    if (e.guid && seenGuid.has(e.guid)) return false;   // collides with a live item
    if (liveIds.has(e.id)) return false;
    if (e.guid && seenRegularGuid.has(e.guid)) return false;
    if (seenRegularId.has(e.id)) return false;
    // Last-resort: same title + publish date = same episode regardless of GUID/ID
    const titleDateKey = `${e.title}|${e.datePublished ?? ''}`;
    if (seenTitleDate.has(titleDateKey)) return false;
    if (e.guid) seenRegularGuid.add(e.guid);
    seenRegularId.add(e.id);
    seenTitleDate.add(titleDateKey);
    return true;
  });
  const merged = [...liveItems, ...regular].map((e) => {
    const rss = e.guid ? enrichMap.get(e.guid) : undefined;
    return {
      ...e,
      // WHICH FILE PLAYS. The feed's own <enclosure> when the read lists the
      // item: PI's can be years stale and miss the publisher's op3.dev
      // prefix. `feedEnclosure` (lib/util.ts, pinned by check:musicl).
      ...feedEnclosure(rss, e),
      // WHO GETS PAID. Only the RSS names a payee: PI's copy is not read at all.
      // An item with no block of its own inherits the channel's, and an unread
      // feed leaves `value` undefined, which means NOT READ, never "none".
      // `feedItemValue` (lib/util.ts, pinned by check:musicl) has the cases.
      value: feedItemValue(!!rssRead, rss, feedValue, e.value),
      // Who gets paid during a song, from the same read. `e.valueTimeSplits`
      // is only ever RSS too: a live item, or an item PI has not crawled.
      valueTimeSplits: rss?.valueTimeSplits ?? e.valueTimeSplits,
      // socialInteract and contentEncoded come from RSS — PI doesn't index them.
      socialInteract: e.socialInteract ?? rss?.socialInteract,
      contentEncoded: rss?.contentEncoded,
      // RSS-parsed season/episode fill in when PI doesn't return them.
      season: e.season ?? rss?.season ?? null,
      episode: e.episode ?? rss?.episode ?? null,
      // <podcast:transcript> — PI sometimes indexes one; RSS carries the full
      // set (with types) so the best timed transcript can be chosen.
      transcriptUrl: e.transcriptUrl ?? rss?.transcriptUrl,
      transcriptType: e.transcriptType ?? rss?.transcriptType,
      // Episode web page — where the full write-up lives when the feed's
      // notes are abbreviated.
      link: e.link ?? rss?.link,
      // <podcast:alternateEnclosure> — alternate renditions (e.g. video). PI
      // doesn't index the tag, so it only comes from the RSS pass.
      alternateEnclosures: e.alternateEnclosures ?? rss?.alternateEnclosures,
      // <podcast:txt purpose="nostr"> — this track's/episode's own artist.
      // RSS-only (PI indexes no <podcast:txt>), so there's no PI value to
      // prefer, same as contentEncoded.
      nostrNpubs: rss?.nostrNpubs,
      // <podcast:funding> on the item — this track's own support link.
      // RSS-only: PI indexes funding per FEED, not per item.
      funding: rss?.funding,
    };
  });
  // Live first (live > pending), then regular by datePublished desc.
  // Within `pending`, sort ascending — the next-to-air show should be at
  // the top of the list. Within `live`, sort descending (most recent
  // broadcast first) on the off chance more than one stream is live.
  // Music album feeds sort by disc then track (`isMusic` above); a tie keeps
  // the feed's own order, read from the enrichment pass.
  // Live ranking is this route's own concern; the non-live tail is the shared
  // rule in lib/util.ts, which lib/pi.ts's raw-RSS path sorts by too. It used
  // to be a second copy inlined here.
  const byEpisodeOrder = compareEpisodeOrder<Episode>(isMusic, (e) => (e.guid ? enrichMap.get(e.guid)?.position : undefined));
  merged.sort((a, b) => {
    const ra = a.liveStatus ? LIVE_RANK[a.liveStatus] ?? 3 : 3;
    const rb = b.liveStatus ? LIVE_RANK[b.liveStatus] ?? 3 : 3;
    if (ra !== rb) return ra - rb;
    if (a.liveStatus === 'pending' && b.liveStatus === 'pending') {
      return (a.liveStartTime ?? 0) - (b.liveStartTime ?? 0);
    }
    if (a.liveStatus && b.liveStatus) {
      return (b.liveStartTime ?? 0) - (a.liveStartTime ?? 0);
    }
    return byEpisodeOrder(a, b);
  });
  // **THE FEED'S OWN DECLARATION OUTRANKS PODCAST INDEX'S COPY.**
  //
  // This used to backfill only when PI supplied NO medium, which let a wrong
  // PI value win over the publisher's own tag — and PI's copy is a crawl that
  // can be stale or simply bad. Measured on ChadF's Greatest Hits playlist
  // (PI feed 7683902): the feed declares `musicL`, PI holds it as `podcast`
  // with an empty title, so the playlist path never engaged and it opened as
  // a show with no episodes. That is the exact bug playlist support exists to
  // fix, arriving through PI rather than through the parser.
  //
  // The route was already inconsistent about this: `isMusic` above reads
  // `|| feedMedium === 'music'`, so the RSS value already decided the SORT
  // while PI's decided what shipped to the client. `feedMedium` is read from
  // `channelSlice` of the live feed moments ago; prefer it whenever it exists.
  if (feedMedium) podcast.medium = feedMedium;
  // Same rule for the CHANNEL value block — the show-level BOOST. A read feed
  // is the authority, including when it declares no block: a publisher who
  // took V4V down is not paid through PI's leftover copy.
  if (rssRead) podcast.value = feedValue ?? null;
  // Same reasoning for a BLANK title. PI can hold a feed it crawled badly with
  // `title: ""`, which renders as an invisible row in search results and a
  // headerless show page — "I don't see it listed", for a feed that is right
  // there. Only fills a genuinely empty one; PI's title otherwise wins,
  // because it is the one the rest of the index agrees on.
  if (!podcast.title?.trim() && feedTitle) podcast.title = feedTitle;
  // <podcast:podroll> — host-recommended shows. PI doesn't index it, so it
  // comes only from the RSS pass above; attach it for the client to resolve.
  if (feedPodroll) podcast.podroll = feedPodroll;
  // <podcast:funding> — non-Lightning support links. Prefer PI's value, fall
  // back to the RSS channel parse (same backfill pattern as podroll/medium).
  if (!podcast.funding?.length && feedFunding) podcast.funding = feedFunding;
  // <podcast:txt purpose="nostr"> — the show's own npub, p-tagged on boost
  // notes. RSS-only like podroll, so it's an unconditional attach.
  if (feedNostrNpubs) podcast.nostrNpubs = feedNostrNpubs;
  // The album's ARTIST feed, either tag form (`parsePublisherRef`). RSS-only:
  // Podcast Index indexes neither. The album page asks PI whether it can
  // resolve it before it offers ♡ ARTIST.
  if (feedPublisher) podcast.publisherFeed = feedPublisher;
  const fitted = fitEpisodesToBudget(merged);
  // Two ways this list can be short of the feed, and neither is visible from
  // the rows: PI has no more to give past its own ceiling, or the response
  // budget above dropped the tail. The client says so at the end of the list
  // rather than just stopping — "the app only had part of the feed" is the
  // report this whole cap exists to answer, and a list that simply ends is
  // indistinguishable from a show that ended. Hitting the ceiling exactly is
  // read as truncation on purpose: a feed of exactly PI_EPISODE_MAX items
  // over-reports, which costs a sentence, while under-reporting costs the
  // reader the answer. EXCEPT when the read vouches for the whole list and
  // every item it lists is on the page: then the ceiling cut only rows the
  // feed no longer lists (NPR News Now's PI copy: 1000 rows for a feed of 4),
  // and the sentence would be false. `piCeilingCutList` (lib/util.ts).
  const served = new Set(merged.map((e) => e.guid).filter((g): g is string => !!g));
  const truncated = piCeilingCutList(episodes.length, PI_EPISODE_MAX, listed, served)
    || fitted.length < merged.length;
  return { podcast, episodes: fitted, truncated };
}
