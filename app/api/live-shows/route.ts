import { NextResponse } from 'next/server';
import { withErrorHandling, NO_STORE } from '@/lib/api-handler';
import { rateLimit } from '@/lib/rate-limit';
import {
  askPiForLive,
  getGlobalLiveItemsDetailed,
  getLiveFeedRecords,
  getLiveItemsFromRssDetailed,
  getShowValueFromRss,
  LIVE_XML_MAX_AGE_MS,
  readLiveFeedRecord,
} from '@/lib/pi';
import { createBoundedCache } from '@/lib/bounded-cache';
import { LIVE_ON_AIR_MS, LIVE_RECORD_MS } from '@/lib/live-feed-record';
import { fetchPodpingLiveFeeds, podpingConfigured } from '@/lib/podping-live';
import { HAND_LIVE_FEEDS, readKnownLiveFeeds } from '@/lib/live-feeds';
import { piCouldNotAskStatus } from '@/lib/pi-error';
import {
  compareLiveShows, liveItemIsAlwaysOn, liveRosterFeedOrder, mapLimit, mergeLiveOverPi,
  planKnownLiveReads, planLiveRosterReads, FEED_FANOUT, PI_FANOUT,
} from '@/lib/util';
import { feedStations, MAX_OWN_STATIONS, withStations, type OwnStationFeed } from '@/lib/live-stations';
import { readStationsForPage, readStationsNow } from '@/lib/live-stations-store';
import { requireAdmin } from '@/lib/admin-request';
import { communityStoreConfigured } from '@/lib/community/store';
import type { Episode, LiveShow } from '@/lib/types';

/**
 * Every `<podcast:liveItem>` on air right now, across every feed — the data
 * behind `/live`.
 *
 * WHY A SECOND LIVE ROUTE. `/api/live-status` answers "is THIS show still on
 * air", for a feed the reader already has open, and is RSS-only. This one
 * answers "what is on air anywhere", which nothing could ask before: a
 * `<podcast:liveItem>` was visible only after you had guessed which show to
 * open.
 *
 * ROSTER, THEN TRUTH. Podcast Index is the only global index of live items, and
 * `getGlobalLiveItems` is one call that this app was already making and
 * throwing away. But PI is a poor authority on any one show's status — measured
 * 2026-08-07 returning ZERO live items for a feed actively publishing
 * `status="live"`, and it equally keeps rows for broadcasts that have ended. So
 * PI picks the candidates and each publisher's own RSS decides what is true,
 * which is the same precedence `/api/live-status` applies one feed at a time.
 *
 * That verification pass pays for itself twice: it is also the ONLY source of
 * upcoming items. PI indexes currently-broadcasting rows only, while
 * `parseRssLiveItems` returns `pending` and `live` together — so every feed we
 * read for verification hands back its schedule for free. There is no global
 * source for a pending item on a feed that is not already live, and no endpoint
 * that would provide one; the page is worded accordingly.
 */

// 30 s rather than /api/live-status's 10 s. That route is a badge on a page the
// reader is already looking at, where a stale PENDING locks them out of a
// broadcast that has started. This is a browsing surface reached by tapping a
// tab, and the window is what collapses two fan-outs across every visitor
// inside it.
//
// After those 30 s the CDN still answers at once, from the old copy, and asks this route
// behind it, for up to a day (Chad, 2026-12-28: "This page takes a while to load the RSS
// items on it"). One run of this route takes 2 to 5 s, because it waits for the slowest
// feed host of ~50, and at 30 s nearly every visitor was the one who waited. An old copy
// is a first paint, never the page's last word: `<LivePage>` reads its `Age`, leaves out
// what an old copy may not say (a show on air, and WHO IS PAID), and asks again for the new one.
// Vercel strips `s-maxage` and `stale-while-revalidate`, so no browser serves itself an old one.
const LIVE_SHOWS_CACHE = { 'Cache-Control': 'public, max-age=30, s-maxage=30, stale-while-revalidate=86400' };

// An answer PI could not be fully asked for is never cached — the same rule
// /api/publisher and /api/playlist apply (`NO_STORE`, lib/api-handler.ts).
// Caching it would serve the thin version for the whole window after PI came
// back.

/**
 * The header for an answer that depends on WHO ASKED.
 *
 * `LIVE_SHOWS_CACHE` carries `s-maxage`, which is an instruction to a SHARED
 * cache. The moment a response includes rows read from the caller's own
 * favorited feeds it is no longer the same document for everybody, so it must
 * not sit in one. The CDN keys by URL and the favorites ride in the query, so
 * a cross-user hit would already be unlikely — but "unlikely" is not the test
 * for personal data in a shared cache, and `private` costs nothing: the
 * browser still caches it for the same 30 s, which is all this needed.
 */
const PERSONAL_CACHE = { 'Cache-Control': 'private, max-age=30' };

/** `?only=feeds`: the sources that name feeds for everybody, all empty and none asked. */
const NO_ROSTER = [
  { items: [] as Episode[], rawRows: 0, statusRows: 0 }, null, { status: 'off' as const, feeds: [] },
] as const;

/**
 * Hard ceiling on how many feeds one request will verify.
 *
 * Sized against the CLOCK, not against taste. `PI_TIMEOUT_MS` is 8 s and no
 * route here sets `maxDuration`, so the whole handler lives inside the
 * platform's default ceiling. The worst case is
 * `ceil(N / PI_FANOUT) × 8s + ceil(N / FEED_FANOUT) × 8s` — at 24 that is four
 * PI rounds plus three RSS rounds, against a realistic sub-second run. PI can
 * return up to 1000 rows, and a capped COUNT is not a capped FAN-OUT, so both
 * bounds are here: this slice, and `mapLimit` on each stage.
 *
 * It is the roster's OWN share. A plan that knows fewer stations than
 * `MAX_ALWAYS_ON_FEEDS` gives the rest of that allowance to the roster too (see
 * there), so a cold instance reads up to 48 roster feeds.
 *
 * Going over is reported as `truncated` rather than hidden — and WHICH feeds go
 * over is `liveRosterFeedOrder`'s job, not the order PI answered in. A cap over
 * an unranked list is how a show that is genuinely on air gets trimmed in
 * favour of somebody's schedule. Raise it only after measuring a real roster.
 */
const MAX_LIVE_FEEDS = 24;

/**
 * How many 24/7 STATIONS one request reads on top of `MAX_LIVE_FEEDS`.
 *
 * Measured 2026-11-14: 20 of the 40 feeds Podcast Index listed as live were
 * stations (`liveItemIsAlwaysOn`), and because they republish their live item
 * all day, PI's record time ranked them first — they took 18 of the 24 roster
 * reads while eight shows with a scheduled broadcast went unread. A station this
 * server has already read is now planned OUT of the roster and into this
 * allowance (`planLiveRosterReads`), so it still reaches the 📻 24/7 tab and no
 * longer costs a show its slot.
 *
 * Cheaper per feed than the roster: a remembered station carries its URL, so it
 * skips the Podcast Index stage and costs one RSS read, bounded by `mapLimit`
 * like every other read. Worst case it adds `ceil(24 / FEED_FANOUT)` = three
 * RSS rounds; a station's feed is small and cached for `LIVE_XML_MAX_AGE_MS`.
 *
 * **What this allowance does not spend on remembered stations goes to the
 * roster** (`planLiveRosterReads`). The memory is per instance and Vercel runs
 * several, so on 2026-11-25 a cold instance read 22 stations and two shows and
 * answered two Upcoming rows while a warm one answered nine. A cold plan now
 * reads up to 48 roster feeds — the same count a warm one reads, but each
 * through the Podcast Index stage: at worst `ceil(48 / PI_FANOUT)` = eight PI
 * rounds instead of four. Measured on the PR preview 2026-11-25: 2.8 s for the
 * first request, 3.1 s with a 20-feed `?feeds=`, no PI 429. The project's
 * function time limit was not measured.
 */
const MAX_ALWAYS_ON_FEEDS = 24;

/**
 * How many of the caller's own favorited feeds this will additionally read.
 *
 * Separate from `MAX_LIVE_FEEDS` because it answers a different question. That
 * one bounds a list Podcast Index chose; this one bounds a list the VISITOR
 * chose, which is attacker-controlled in exactly the same way once it arrives
 * as a query parameter — a caller can name any 12 feed ids, favorited or not.
 * Both walks are bounded again by `mapLimit`, because a capped count is not a
 * capped fan-out.
 *
 * Kept small on purpose: these feeds are read on top of whatever PI reported
 * live, so the two caps add up inside one function's time budget.
 */
const MAX_FAVORITE_FEEDS = 20;

/**
 * How many recently-live feeds to re-read. See `rememberedFeeds` below.
 *
 * Cheaper per feed than either cap above, because a remembered feed already
 * carries its URL and skips the Podcast Index stage entirely — but it still
 * costs an RSS read, and those are what `FEED_FANOUT` is protecting the heap
 * from, so it is bounded like everything else.
 */
const MAX_REMEMBERED_FEEDS = 10;

/**
 * How many feeds the podping list may add (`lib/podping-live.ts`).
 *
 * A PUBLIC roster, like Podcast Index's: every feed on it sent a `live`
 * podping to Hive, so it does not make the answer personal. Bounded because
 * each entry costs a Podcast Index lookup (for the `podcastGuid` the page's
 * heart and share need) and an RSS read, inside the same time budget as the
 * caps above. Newest podping first, so a cap drops the oldest claims.
 */
const MAX_PODPING_FEEDS = 12;

/** How long a feed stays worth re-reading after it was last seen live. */
const SEEN_TTL_MS = 24 * 60 * 60 * 1000;

/** The most feeds the memory below will hold. */
const SEEN_MAX = 60;

/**
 * How many feeds the known-live list may add (`lib/live-feeds.ts`, checked
 * every 2 hours). Server state like the remembered set, identical for every
 * caller, so it does not make the answer personal. Its feeds carry a URL, so
 * they skip the Podcast Index stage like the remembered ones. On 2026-11-25
 * about 15 show feeds carried a live item and most were on the roster already.
 */
const MAX_KNOWN_FEEDS = 24;

/**
 * How many 24/7 stations of the known-live list this reads that Podcast Index does not
 * list. Without them such a station reached only the visitors who had favorited or boosted
 * its show (`?feeds=`): measured 2026-12-23 on Lightning Thrashes, whose item runs from
 * 2026-05 to 2040. Its host was off Podcast Index's roster, so Chad saw it and nobody else did.
 * The feed's own RSS still decides whether the row is there.
 */
const MAX_UNLISTED_STATIONS = 12;

/** What is known about a show's payee when its feed did not answer. */
const NOT_READ = { read: false, value: null };

interface SeenFeed {
  id: number;
  url: string;
  podcastGuid?: string;
  /** unix ms, when this feed was last observed carrying a LIVE item. */
  lastSeen: number;
  /**
   * Whether that live item was a 24/7 station (`liveItemIsAlwaysOn`). Read by
   * `planLiveRosterReads` to move the feed out of the roster cap, and by the
   * remembered stage to skip it: a station has no schedule to find.
   */
  alwaysOn?: boolean;
  /**
   * The show's title and art, kept from the read that remembered it. A feed
   * read through memory skips the Podcast Index stage, so no record of it
   * fills these — and an item PI's roster does not carry (the second station
   * on a Godcaster feed) has no PI row to borrow them from either.
   */
  feedTitle?: string;
  feedImage?: string;
}

/**
 * The feeds this server has recently watched go live.
 *
 * WHY IT EXISTS. Podcast Index indexes currently-broadcasting rows only, and
 * `/podcasts/bytag` supports just `podcast-value` and `podcast-valueTimeSplit`
 * — there is no "feeds that publish live items" tag anywhere in the API. So
 * there is no global roster to ask for, and without one the Upcoming list could
 * only ever describe shows already on air.
 *
 * This builds the roster from observation instead: every request learns which
 * feeds PI says are live, and those are worth re-reading tomorrow, because a
 * show that broadcast yesterday is exactly the kind that publishes next week's
 * `<podcast:liveItem status="pending">`. It costs nothing to gather — the
 * information was already in hand — and it needs no hand-maintained list that
 * somebody has to notice has gone stale.
 *
 * **It is per server instance and that is a real limitation, not a detail.**
 * Module state does not survive a cold start and is not shared between
 * instances, so coverage is patchy and resets. It is strictly additive — every
 * row it produces is still read from the publisher's own feed and merged by
 * `mergeLiveOverPi` — so the failure mode is a shorter list, never a wrong one.
 * The version that does not have this caveat is a background crawler with
 * durable storage; see docs/feeds.md.
 *
 * ONE ENTRY holding the list, the shape `playlistRoster` uses, because
 * `createBoundedCache` has no way to enumerate its keys. The cache's own
 * horizon is deliberately longer than `SEEN_TTL_MS`: entries are aged out
 * individually on read, so the horizon is only a backstop against the whole
 * list being kept alive forever by a server nobody restarts.
 */
const seenLiveCache = createBoundedCache<SeenFeed[]>({
  maxAgeMs: 7 * 24 * 60 * 60 * 1000,
  maxEntries: 1,
});
const SEEN_KEY = 'seen';

function rememberedFeeds(now: number): SeenFeed[] {
  const hit = seenLiveCache.get(SEEN_KEY, now);
  if (!hit) return [];
  return hit.value.filter((f) => now - f.lastSeen < SEEN_TTL_MS);
}

function rememberLiveFeeds(fresh: SeenFeed[], now: number): void {
  if (!fresh.length) return;
  const byId = new Map<number, SeenFeed>();
  for (const f of rememberedFeeds(now)) byId.set(f.id, f);
  // Fresh wins: it carries the newer `lastSeen` and the URL PI just gave us.
  for (const f of fresh) byId.set(f.id, f);
  const list = [...byId.values()]
    .sort((a, b) => b.lastSeen - a.lastSeen)
    .slice(0, SEEN_MAX);
  seenLiveCache.set(SEEN_KEY, list, now);
}

export async function GET(req: Request) {
  // 60/min like the other two live routes, because the page polls.
  const limited = rateLimit(req, 'live-shows', 60);
  if (limited) return limited;
  const { searchParams } = new URL(req.url);
  // /admin's Stations section: every station the feeds gave, hidden ones too, with his saved
  // list. For a signed admin only, checked before any feed is read, and never cached.
  const forAdmin = searchParams.get('stations') === 'all';
  // The page's second request: ONLY the feeds that `?feeds=` names. The shared list comes from
  // the CDN, so reading the whole roster again for each visitor with a favorite cost 2 to 4 s
  // and ~40 Podcast Index calls for rows the page already has. `?feeds=` alone still answers
  // both together, for a page that was open before this existed.
  const onlyAsked = !forAdmin && searchParams.get('only') === 'feeds';

  return withErrorHandling(async () => {
    if (forAdmin) {
      const admin = await requireAdmin(req, null);
      if (!admin.ok) return admin.response;
    }
    // The probe, deliberately uncaught. If PI itself is unreachable or rate
    // limiting, `withErrorHandling` turns that into 429/408/500 — never an
    // empty 200, which would tell the page nobody is broadcasting. An empty
    // list is a CLAIM, and this is the layer that must not make it falsely.
    //
    // The podping list is asked IN PARALLEL and never throws: `null` means the
    // viewer is unconfigured or did not answer, which costs this request its
    // podping rows and nothing else.
    const [
      [
        {
          items: roster,
          rawRows: rosterRows,
          statusRows: rosterStatus,
        },
        podpingLive,
        knownList,
      ],
      saved,
    ] = await Promise.all([
      onlyAsked ? NO_ROSTER : Promise.all([askPiForLive(() => getGlobalLiveItemsDetailed()), fetchPodpingLiveFeeds(), readKnownLiveFeeds()]),
      forAdmin ? readStationsNow() : readStationsForPage(),
    ]);
    // `unread`: how many feeds gave no answer, so /admin can say that a station may be missing.
    const adminAnswer = (rows: LiveShow[], unread = 0) => NextResponse.json(
      { own: saved.own, decisions: [...saved.decisions], stations: feedStations(rows), unread, store: communityStoreConfigured() },
      { headers: NO_STORE },
    );
    // The known-live list never throws either. 'off' is no list on this deploy
    // (no database, or the table not made yet), 'failed' is a list that did not
    // answer in 2 s: either way the answer is exactly what it was before the
    // list existed.
    const known = knownList.status;
    const podping: 'ok' | 'off' | 'failed' = podpingLive
      ? 'ok'
      : podpingConfigured() && !onlyAsked ? 'failed' : 'off';

    /**
     * WHY THREE ROSTER COUNTS ARE IN THE RESPONSE.
     *
     * Measured in production 2026-09-14, with three podping shows on air:
     * `{"items":[],"unverifiedFeeds":0,"truncated":false}`. That body is this
     * route's early return, and it says the roster named NO feed at all — while
     * the same three shows were reachable the whole time through
     * `/api/live-status`, which reads RSS and never touches this roster.
     *
     * The body could not say which of two very different things happened, and
     * they need opposite fixes:
     *
     *   rosterRows 0    Podcast Index sent us nothing. The fix is a durable
     *                   roster of feeds known to publish live items.
     *   rosterRows > 0  PI sent rows and `getGlobalLiveItemsDetailed` dropped
     *                   every one — its `status` test, or the payload shape.
     *                   That fix is small and restores the tab for everyone.
     *
     * So four numbers, narrowing: `rosterRows` is what PI sent, counted inside
     * `getGlobalLiveItemsDetailed` before either of its filters; `rosterStatus`
     * is what survived the `status` test alone; `rosterKept` is what survived
     * both; `rosterFeeds` is how many distinct feeds those rows named.
     * `rosterRows > 0` with `rosterKept === 0` names our filter as the culprit,
     * and nothing else can — and `rosterStatus` then says WHICH of the two
     * filters it was, because they need unrelated fixes. That last split is not
     * hypothetical: `rosterStatus > 0, rosterKept === 0` is the shape a Podcast
     * Index `endTime: 0` produced, a live broadcast judged as one that finished
     * in 1970 (`liveStampSecs`, lib/util.ts).
     *
     * No amount of looking at the page distinguishes these, which is why this
     * took a bug report, a merged PR against the wrong cause, and a hand-pasted
     * response body to establish. `docs/feeds.md` attributes the same zero,
     * measured 2026-08-07, to PI lag; five weeks is not lag, so that
     * attribution is now marked unproven rather than repeated.
     *
     * They are COUNTS and nothing more: three integers about our own request to
     * PI, with no feed, no title and nothing personal in any of them. The
     * caller's own `?feeds=` list is deliberately not counted here — that would
     * put a fact about the visitor's library in a body the CDN may cache.
     */

    const byFeed = new Map<number, Episode[]>();
    for (const e of roster) {
      const id = Number(e.feedId);
      if (!Number.isInteger(id) || id <= 0) continue;
      const bucket = byFeed.get(id);
      if (bucket) bucket.push(e);
      else byFeed.set(id, [e]);
    }

    // ORDERED, never `[...byFeed.keys()]`. The slice below drops a feed with
    // PI's own row included, so whatever order this list is in decides which
    // broadcasts are reachable at all — and insertion order is Podcast Index's
    // response order, which ranks nothing. `liveRosterFeedOrder` puts feeds
    // with a LIVE row ahead of feeds that only have a schedule, so a roster
    // full of pending items cannot spend the budget while a show that is on
    // air right now sits past the cap. See the function's own comment.
    const rosterIds = liveRosterFeedOrder(roster);
    // Stations this server has already read leave the roster for their own
    // allowance — see MAX_ALWAYS_ON_FEEDS. On a cold instance the memory is
    // empty and this is exactly the old slice.
    const now = Date.now();
    const memory = onlyAsked ? [] : rememberedFeeds(now);
    // The known-live list's stations join this instance's own memory, so a
    // cold instance plans stations into their allowance exactly as a warm one
    // does. Only while Podcast Index lists them
    // (`planLiveRosterReads`); the others are `unlistedStations` below.
    const knownAsSeen: SeenFeed[] = knownList.feeds.map((f) => ({
      id: f.id, url: f.url, podcastGuid: f.podcastGuid, lastSeen: 0,
      alwaysOn: f.alwaysOn || undefined, feedTitle: f.title, feedImage: f.image,
    }));
    const stationFeeds = [
      ...memory.filter((f) => f.alwaysOn),
      ...knownAsSeen.filter((f) => f.alwaysOn && !memory.some((m) => m.id === f.id)),
    ];
    const stationMemory = new Set(stationFeeds.map((f) => f.id));
    const { fromRoster, fromAlwaysOn, truncated } = planLiveRosterReads(
      rosterIds,
      stationFeeds,
      MAX_LIVE_FEEDS,
      MAX_ALWAYS_ON_FEEDS,
    );

    /**
     * The caller's own favorited feeds, read on top of the roster.
     *
     * WHY THIS PARAMETER EXISTS. Podcast Index indexes currently-broadcasting
     * rows only, so the roster alone can never surface a `pending` item, and
     * the verification pass only reads feeds that are already live — meaning
     * "Upcoming" could show the next episode of a show on air this second, and
     * nothing else. A roster of feeds worth reading has to come from somewhere,
     * and the visitor's own favorites are the one source that is already known,
     * already bounded, and already sent to this server by
     * `/api/by-guid/batch` during favorites hydration.
     *
     * It also repairs the failure this route could not otherwise address at
     * all. PI lags in BOTH directions, and the direction RSS verification
     * cannot fix is the false NEGATIVE — a show genuinely live that PI does not
     * list, which is precisely what was measured on 2026-08-07. Reading a
     * favorited feed directly finds it, so a show you follow appears whether or
     * not PI has noticed it yet.
     *
     * Treated as untrusted input, because it is: anyone can name any ids. They
     * are validated as positive integers, deduped against the roster, and
     * capped — the same treatment `/api/by-guid/batch` gives its guid list.
     */
    const requested = (searchParams.get('feeds') ?? '')
      .split(',')
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isInteger(n) && n > 0);
    const seen = new Set([...fromRoster, ...fromAlwaysOn.map((f) => f.id)]);
    // Feeds that sent a `live` podping. Read after PI's roster and before the
    // caller's favorites, because it is public and global like the roster —
    // and it is the source that finds a show PI has not noticed is on air.
    // The pinged URL is a fallback for a feed PI cannot name a URL for.
    const podpingUrl = new Map<number, string>();
    const fromPodping: number[] = [];
    for (const f of podpingLive ?? []) {
      if (seen.has(f.feedId)) continue;
      seen.add(f.feedId);
      fromPodping.push(f.feedId);
      podpingUrl.set(f.feedId, f.url);
      if (fromPodping.length >= MAX_PODPING_FEEDS) break;
    }
    const fromFavorites: number[] = [];
    for (const id of requested) {
      if (seen.has(id)) continue;
      seen.add(id);
      fromFavorites.push(id);
      if (fromFavorites.length >= MAX_FAVORITE_FEEDS) break;
    }
    // Feeds this server watched go live recently. They already carry a URL, so
    // they skip the Podcast Index stage below entirely — which is what makes
    // them the cheapest of the three sources and why they are read last.
    // Stations are not re-read here: this stage exists to find NEXT week's
    // schedule, a station has none, and they would take every slot — they are
    // seen live on every request, so they are always the newest entries.
    const remembered = memory
      .filter((f) => !f.alwaysOn && !seen.has(f.id))
      .slice(0, MAX_REMEMBERED_FEEDS);
    for (const f of remembered) seen.add(f.id);
    // The known-live list: shows the 2-hourly check found carrying a live or
    // pending item. This is the source that finds a schedule Podcast Index no
    // longer lists, for every visitor, on every instance. Read last because
    // every earlier source is fresher about what it names.
    const fromKnownIds = new Set(
      planKnownLiveReads(knownList.feeds, seen, MAX_KNOWN_FEEDS).map((f) => f.id),
    );
    const fromKnown = knownAsSeen.filter((f) => fromKnownIds.has(f.id));
    for (const f of fromKnown) seen.add(f.id);
    const handUrl = new Map(onlyAsked ? [] : HAND_LIVE_FEEDS.map((f) => [f.id, f.url]));
    const unlistedStations = knownAsSeen
      .filter((f) => f.alwaysOn && !seen.has(f.id))
      .sort((a, b) => Number(handUrl.has(b.id)) - Number(handUrl.has(a.id)))
      .slice(0, MAX_UNLISTED_STATIONS);
    for (const f of unlistedStations) seen.add(f.id);
    // A hand-listed show that the list does not hold yet: only the check on www adds it.
    const fromHand = [...handUrl.keys()].filter((id) => !seen.has(id) && !knownAsSeen.some((f) => f.id === id));
    for (const id of fromHand) seen.add(id);
    // The shows of Chad's own stations, for their payee. They go through the Podcast Index
    // stage for today's picture, with the saved address behind it, and most are read anyway.
    // His hidden stations stay hidden in an `onlyAsked` answer; his entries are in the shared list.
    const { decisions } = saved;
    const own = onlyAsked ? [] : saved.own;
    const ownFeeds = new Map(own.flatMap((o) => (o.feed ? [[o.feed.id, o.feed] as const] : [])));
    const fromOwn = [...ownFeeds.keys()].filter((id) => !seen.has(id)).slice(0, MAX_OWN_STATIONS);

    const knownUrl = new Map([...fromAlwaysOn, ...remembered, ...fromKnown, ...unlistedStations].map((f) => [f.id, f]));
    const feedIds = [
      ...fromRoster, ...fromAlwaysOn.map((f) => f.id), ...fromPodping, ...fromFavorites,
      ...remembered.map((f) => f.id), ...fromKnown.map((f) => f.id),
      ...unlistedStations.map((f) => f.id), ...fromHand, ...fromOwn,
    ];
    // Personal the moment one favorited feed was read — see PERSONAL_CACHE.
    // The remembered set is server state, identical for every caller, so it
    // does NOT make the answer personal.
    const personal = onlyAsked || fromFavorites.length > 0;

    if (!feedIds.length) {
      if (forAdmin) return adminAnswer([]);
      // PI answered, it genuinely holds nothing live, and the caller named no
      // feeds of their own. That IS an answer, so it is cacheable — unlike
      // every branch where we could not ask.
      return NextResponse.json(
        { items: withStations([], own, new Map(), decisions), unverifiedFeeds: 0, truncated: false, rosterRows, rosterStatus, rosterKept: roster.length, rosterFeeds: 0, podping, podpingFeeds: 0, known, knownFeeds: 0 },
        { headers: podping === 'failed' ? NO_STORE : personal ? PERSONAL_CACHE : LIVE_SHOWS_CACHE },
      );
    }

    // Stage 1 (PI, bounded by PI_FANOUT — their rate limiter is what is being
    // respected). The roster names feed IDs but not feed URLs, and the RSS pass
    // below cannot run without one.
    //
    // A 429 here is not an outage and must not read as one: it means the rest
    // of this list is unverifiable, not that those shows ended. Every row
    // survives on PI's word, flagged unverified, and the answer is `no-store`.
    //
    // Only feeds whose URL is not already in hand are asked for. A remembered
    // feed was resolved on an earlier request and kept its URL, so re-reading
    // it costs one RSS fetch and nothing upstream.
    //
    // The others come from a memory of an hour (lib/live-feed-record.ts): the page asks each
    // minute about the same shows, and where a feed is does not change by the minute. Whether
    // the show is ON AIR, and who it pays, is read from the feed below, each time.
    const needsPi = feedIds.filter((id) => !knownUrl.has(id));
    const { records: piByFeed, missing, failure } = await getLiveFeedRecords(
      needsPi, (ids, one) => mapLimit(ids, PI_FANOUT, one),
      // A station of the hand-made list pays who its show's feed names (`ownRead`).
      (id) => (ownFeeds.has(id) ? LIVE_ON_AIR_MS : LIVE_RECORD_MS),
    );
    // A PI 429/408 means we could not ask, not that there is nothing. What is known is served,
    // and when that is every show the answer is a whole one.
    // For the visitor's own feeds there is no roster row to fall back on, so the shows that
    // nobody could be asked about are named (`notAsked`), and with nothing known at all the
    // refusal IS the answer: an empty 200 would take a live favorite off the page.
    if (missing.length && (onlyAsked ? !piByFeed.size : piCouldNotAskStatus(failure) === null)) throw failure;
    const couldNotAskPi = missing.length > 0;

    // Stage 2 (RSS, bounded by FEED_FANOUT — this bound is about OUR heap:
    // every entry is an 8 MB-capped read of a URL that came from feed data).
    // Only feeds PI could name a URL for are readable at all.
    const readable = feedIds
      .map((id) => {
        const known = knownUrl.get(id);
        const pi = piByFeed.get(id);
        const url = known?.url ?? pi?.url ?? ownFeeds.get(id)?.url ?? handUrl.get(id) ?? podpingUrl.get(id);
        return url ? { id, url, podcastGuid: known?.podcastGuid ?? pi?.podcastGuid } : null;
      })
      .filter((f): f is { id: number; url: string; podcastGuid: string | undefined } => f !== null);

    const reads = await mapLimit(readable, FEED_FANOUT, async (f): Promise<{ ok: boolean; items: Episode[] }> => {
      try {
        const record = piByFeed.get(f.id);
        if (record?.url !== f.url) {
          return await getLiveItemsFromRssDetailed(f.url, f.id, f.podcastGuid, { maxAgeMs: LIVE_XML_MAX_AGE_MS });
        }
        const read = await readLiveFeedRecord({ ...record, url: f.url });
        piByFeed.set(f.id, read.record);
        return read;
      } catch {
        return { ok: false, items: [] };
      }
    });
    const readByFeed = new Map(readable.map((f, i) => [f.id, reads[i]]));
    // After the reads: a show that moved was read at its new address.
    const urlByFeed = new Map(readable.map((f) => [f.id, piByFeed.get(f.id)?.url ?? f.url]));

    const items: LiveShow[] = [];
    let unverifiedFeeds = 0;

    const wentLive: SeenFeed[] = [];

    feedIds.forEach((id) => {
      const podcast = piByFeed.get(id);
      const piRows = byFeed.get(id) ?? [];
      // A feed with no readable URL gets `ok: false` — which is the honest
      // answer, and the one `mergeLiveOverPi` treats as authoritative about
      // nothing. PI's rows survive rather than being dropped.
      const read = readByFeed.get(id) ?? { ok: false, items: [] as Episode[] };
      const { items: merged, verified } = mergeLiveOverPi(piRows, read);
      // Only a feed PI actually listed can be "unchecked". For a favorited feed
      // PI never mentioned, an unreadable RSS means we learned nothing — and
      // there is no claim on screen for that to qualify. Counting it would tell
      // the reader that N shows "may have finished" when no show was ever
      // reported in the first place.
      if (!verified && piRows.length) unverifiedFeeds += 1;
      const url = urlByFeed.get(id);
      // A row is a station when the publisher's own item says so. An
      // UNVERIFIED row is Podcast Index's, which carries no end time, so it
      // keeps what this server learned on its last read — otherwise one slow
      // read of a station would move it into Live and call it a show on air.
      const isStation = (e: Episode) =>
        verified ? liveItemIsAlwaysOn(e) : e.liveStatus === 'live' && stationMemory.has(id);
      const stationFeed = merged.some(isStation);
      const known = knownUrl.get(id);
      const feedTitle = podcast?.title ?? known?.feedTitle;
      const feedImage = podcast?.image ?? known?.feedImage;
      for (const e of merged) {
        if (e.liveStatus !== 'live' && e.liveStatus !== 'pending') continue;
        // Remember the feed the moment we see it actually broadcasting — a
        // LIVE item, never a pending one. Pending alone would make a feed
        // remember itself forever off its own schedule, which is a loop, not
        // an observation.
        //
        // ONLY feeds Podcast Index's own roster named (`piRows.length`). The
        // memory is server-wide state that shapes what every visitor sees, and
        // the other two sources are not public: seeding it from a caller's
        // favorites would let one person's private list change another
        // person's page, which is an inference about that list however weak.
        // PI's roster is a public answer, so anything derived from it is too.
        // The podping list is public too, so a feed it named may seed the memory.
        // So is the known-live list: only public sources and a hand list grow it.
        const publicSource = piRows.length > 0 || podpingUrl.has(id) || fromKnownIds.has(id);
        if (e.liveStatus === 'live' && url && publicSource && !wentLive.some((f) => f.id === id)) {
          wentLive.push({
            id, url, podcastGuid: e.podcastGuid ?? podcast?.podcastGuid, lastSeen: now,
            alwaysOn: stationFeed || undefined,
            feedTitle: e.feedTitle ?? feedTitle,
            feedImage: e.feedImage ?? feedImage,
          });
        }
        items.push({
          guid: e.guid,
          title: e.title,
          description: e.description,
          image: e.image ?? e.feedImage ?? feedImage,
          enclosureUrl: e.enclosureUrl ?? '',
          enclosureType: e.enclosureType,
          liveStatus: e.liveStatus,
          liveStartTime: e.liveStartTime,
          value: e.value ?? null,
          // The Split Kit socket. Dropping it here is how PLAY on /live never
          // connected — see `LiveShow.liveValue`.
          liveValue: e.liveValue,
          // The video rendition, if the item names one — see
          // `LiveShow.alternateEnclosures`.
          alternateEnclosures: e.alternateEnclosures,
          feedId: id,
          feedTitle: e.feedTitle ?? feedTitle,
          feedImage: e.feedImage ?? feedImage,
          feedUrl: url,
          podcastGuid: e.podcastGuid ?? podcast?.podcastGuid,
          verified,
          // Omitted rather than `false`, so a show's row is byte-for-byte what
          // it was before the 24/7 tab existed.
          alwaysOn: isStation(e) || undefined,
        });
      }
    });

    items.sort(compareLiveShows);
    if (forAdmin) return adminAnswer(items, reads.filter((r) => !r.ok).length);
    // From the copies the reads above just cached. A stale copy (a publisher that is down)
    // is asked again here, so the reads run side by side.
    const ownRead = new Map<number, OwnStationFeed>();
    await mapLimit([...ownFeeds.keys()], FEED_FANOUT, async (id) => {
      const url = readByFeed.get(id)?.ok ? urlByFeed.get(id) : undefined;
      const podcast = piByFeed.get(id);
      const known = knownUrl.get(id);
      ownRead.set(id, {
        title: podcast?.title ?? known?.feedTitle,
        image: podcast?.image ?? known?.feedImage,
        // A read that threw is one that did not answer: it costs this station its payee
        // for now, never the page.
        ...(url ? await getShowValueFromRss(url).catch(() => NOT_READ) : NOT_READ),
      });
    });
    rememberLiveFeeds(wentLive, now);

    return NextResponse.json(
      {
        items: withStations(items, own, ownRead, decisions), unverifiedFeeds, truncated, rosterRows, rosterStatus, rosterKept: roster.length,
        rosterFeeds: rosterIds.length, podping, podpingFeeds: fromPodping.length,
        known, knownFeeds: fromKnown.length, unlistedStations: unlistedStations.length,
        notAsked: onlyAsked && missing.length ? missing : undefined,
      },
      // A podping list that was configured and did not answer is a thinner
      // answer than the next request may get — never cached, like a PI 429.
      // A known-live list that did not answer is NOT: it is an accelerator, and
      // turning the CDN off during a database outage would make every poll pay
      // the whole fan-out.
      { headers: couldNotAskPi || podping === 'failed' ? NO_STORE : personal ? PERSONAL_CACHE : LIVE_SHOWS_CACHE },
    );
  }, 'live-shows fetch failed');
}
