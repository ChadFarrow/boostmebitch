'use client';

// Unified `/api/by-guid` resolver used by anything that needs a Podcast
// from a podcast:guid identifier (favorites hydrator, global Nostr feed,
// per-podcast feed, podroll). Layers four guards so the endpoint isn't
// hammered when Podcast Index is unconfigured locally:
//
//   1. In-memory Map (fastest path within a page session).
//   2. localStorage `bmb:pmeta:<key>` cache (7-day TTL, survives reloads).
//   3. sessionStorage circuit breaker — once /api/by-guid 5xxs in this tab,
//      every subsequent caller short-circuits to null without a fetch.
//   4. The actual fetch.
//
// Callers using the breaker manually (e.g. probe-first batch patterns)
// can call `piMaybeUp()` before firing parallel resolves.
//
// Two lookup keys are supported: a podcast:guid (canonical) and a feed URL
// (the podroll fallback for feeds PI doesn't index by guid). Both share the
// guards below; feed-URL entries are namespaced `url:<feedUrl>` so they can't
// collide with a guid in either cache.

import { storage } from './storage';
import type { Episode, ItemPayment, MovedAnswer, PlayGroup, Podcast, ValueTimeSplit } from './types';
import { isNostrPlaylistRef, isPlaylistMedium, splitsOfAnswer, windowsKey } from './util';
import { closedService, itemOnClosedHost } from './moved-feeds';

/**
 * Entry cap for the two in-memory tiers below.
 *
 * **They had no bound at all, and this is a PWA whose tab stays open for
 * days.** The only deletion either one ever saw was `resetPiBreaker`, which
 * removes the NULLS and deliberately keeps every resolved entry — so a session
 * that browsed for a while grew a `Podcast` or `Episode` object per distinct
 * show and track it touched, permanently. `warmEpisodeCache` alone writes up
 * to 100 per batch. On iOS the tab is then reaped for its heap, which the
 * listener experiences as the app restarting itself mid-episode.
 *
 * Not `createBoundedCache`: that one is keyed on `get(key, now)` returning
 * undefined for absent, and both tiers here depend on `.has()` separating a
 * CACHED NULL ("PI does not hold this") from an absent key ("never asked") —
 * the distinction the whole COULD_NOT_ASK design rests on. It also exposes no
 * iteration, which `resetPiBreaker` needs to drop the negatives on an explicit
 * retry. A plain cap over the Map keeps both and adds the missing bound.
 *
 * Sized well above any real working set: a large favorites library is ~230
 * shows and ~230 tracks, and a batch is 100. Eviction is oldest-first, and it
 * costs at most a re-fetch of something the user has already scrolled past.
 */
const MAX_MEM_ENTRIES = 2000;

/**
 * Evict oldest-first until `map` is within the cap.
 *
 * A `Map` iterates in insertion order and `set` on an existing key does NOT
 * move it, so "first key" is the least-recently-INSERTED — which is what we
 * want here, since neither tier rewrites an entry it already holds.
 */
function capMem(map: Map<string, unknown>) {
  while (map.size > MAX_MEM_ENTRIES) {
    const oldest = map.keys().next();
    if (oldest.done) return;
    map.delete(oldest.value);
  }
}

const podcastMem = new Map<string, Podcast | null>();

// The breaker's key and storage medium live in lib/storage.ts with every other
// `bmb:*` key, per CLAUDE.md. These stay as named functions because the call
// sites read as domain vocabulary ("is PI maybe up?") rather than as storage.
export function piMaybeUp(): boolean {
  return storage.piBreaker.isAlive();
}

export function tripPiBreaker() {
  storage.piBreaker.trip();
}

/**
 * Reset the breaker (used after the user explicitly retries).
 *
 * **Drops the negative entries too.** Clearing the flag alone was not a retry:
 * every id the breaker had already answered `null` for stayed `null` in
 * `podcastMem`/`episodeMem` for the life of the tab, so the button cleared the
 * breaker and the screen did not change. Only the nulls go — a resolved entry
 * is still good, and re-fetching hundreds of them would undo the point of the
 * cache.
 */
export function resetPiBreaker() {
  storage.piBreaker.reset();
  for (const [k, v] of podcastMem) if (v === null) podcastMem.delete(k);
  for (const [k, v] of episodeMem) if (v === null) episodeMem.delete(k);
}

/**
 * Shared resolve path behind both public resolvers. `cacheKey` namespaces the
 * memo + localStorage entry; `query` is the already-encoded `/api/by-guid`
 * query string. Misses are cached as null so a guid PI can't resolve is
 * attempted at most once per page.
 */
// "We were refused, so we never asked" — distinct from both "PI is down" and
// "PI says no", and it used to be filed under the last of those.
//
//   429  our OWN rate limiter (lib/rate-limit.ts), not Podcast Index at all
//   408  the request timed out before anything answered
//
// `if (!r.ok)` swallowed both and negative-cached them for the life of the tab,
// under a comment that says "404 IS an answer". A 429 is not an answer about a
// feed; it is this origin declining to look. And it arrives in bursts, because
// favorites hydration is exactly the traffic shape that trips a per-IP limit —
// so the entries poisoned are never one or two, they are whatever half of the
// list ran after the budget ran out.
//
// Deliberately NOT `tripPiBreaker()`. The breaker means "PI is down, stop
// asking for the rest of this tab's life", and firing it over our own limiter
// would turn a delay into a tab-wide outage. Uncached null lets the next page
// load resolve the entry normally.
const COULD_NOT_ASK = new Set([408, 429]);

async function resolveVia(cacheKey: string, query: string): Promise<Podcast | null> {
  if (podcastMem.has(cacheKey)) return podcastMem.get(cacheKey) ?? null;
  const cached = storage.podcastMeta.get(cacheKey);
  // A record on a CLOSED host (`lib/moved-feeds.ts`) is not trusted from disk:
  // the server now follows it to its live same-guid copy, and a 7-day-old answer
  // naming the dead feed would hide that for a week. Asked again, once per tab.
  if (cached && !closedService(cached.url)) {
    podcastMem.set(cacheKey, cached);
    capMem(podcastMem);
    return cached;
  }
  // "We didn't ask" — NOT an answer, so nothing is cached. Caching here made
  // resetPiBreaker() unable to recover: the breaker cleared but every entry it
  // had already poisoned stayed null for the life of the tab.
  if (!piMaybeUp()) return null;
  try {
    const r = await fetch(`/api/by-guid?${query}`);
    // 5xx is PI being down, not PI saying no. Trip the breaker and leave the
    // entry UNCACHED so a retry can still resolve it.
    if (r.status >= 500) {
      tripPiBreaker();
      return null;
    }
    // Nothing was asked — leave the entry UNCACHED so a later load can resolve
    // it. See COULD_NOT_ASK above.
    if (COULD_NOT_ASK.has(r.status)) return null;
    // 404 IS an answer: PI has been asked and does not hold this feed. Cache it.
    if (!r.ok) {
      podcastMem.set(cacheKey, null);
      capMem(podcastMem);
      return null;
    }
    const { podcast } = (await r.json()) as { podcast: Podcast };
    if (!podcast) {
      podcastMem.set(cacheKey, null);
      capMem(podcastMem);
      return null;
    }
    podcastMem.set(cacheKey, podcast);
    capMem(podcastMem);
    storage.podcastMeta.set(cacheKey, podcast);
    return podcast;
  } catch {
    // The fetch never completed — offline, aborted, a throttled connection
    // giving up. That is "we could not ask", and caching it as null was this
    // module breaking CLAUDE.md's oldest rule: never record an absence you
    // didn't reliably observe.
    //
    // It bit exactly as predicted. Favorites hydration fans ~100 parallel
    // requests at once; on a slow link many stall, each got negative-cached in
    // a module-level Map that is never invalidated, and those favorites then
    // rendered as blank placeholders with no art or title FOR THE LIFE OF THE
    // TAB — surviving the network recovering, and fixed only by opening a new
    // tab. Leave it unresolved instead so the next attempt retries.
    return null;
  }
}

/**
 * Fill the caches for many identifiers in ONE request, before the per-entry
 * resolvers run.
 *
 * DELIBERATELY A PREFETCH, NOT A REWRITE. `resolveVia` and
 * `resolveEpisodeByGuid` below are untouched: the breaker, COULD_NOT_ASK, and
 * the rule about what may and may not be cached as an absence all keep working
 * exactly as they did. After a warm pass the existing resolvers simply find
 * every entry in `podcastMem` and issue no network calls at all. Every rule in
 * this file cost a production incident; the blast radius of adding speed to it
 * should be as close to zero as it can be made.
 *
 * The problem it solves is a burst, not a latency: favorites hydration issues
 * one request per favorited show and one per favorited track — 213 and 232 on
 * the list this was measured against — drained six at a time because that is
 * what a browser allows per host. That burst is also what exhausts the per-IP
 * limiter, and a 429 arriving mid-list poisons whatever ran after the budget.
 *
 * THE THREE-STATE ANSWER IS WHY THIS CANNOT BE A SIMPLE MAP MERGE:
 *
 *   key present, value   PI resolved it            - cache it
 *   key present, null    PI answered "not found"   - cache it (404 IS an answer)
 *   key ABSENT           we could not ask          - cache NOTHING, retry later
 *
 * Warming is entirely best-effort. Any failure leaves every cache untouched and
 * the ordinary per-entry path runs, so this can never make resolution worse.
 */
export async function warmPodcastCache(guids: string[]): Promise<void> {
  const wanted = Array.from(new Set(guids)).filter((g) => {
    if (!g || podcastMem.has(g)) return false;
    /**
     * THE 7-DAY localStorage CACHE COUNTS AS WARM, and skipping it was the whole
     * cost of this function on a return visit.
     *
     * `podcastMem` is module-level, so it is EMPTY on every page load — while
     * `bmb:pmeta` still holds yesterday's answers. Filtering on memory alone
     * meant a returning reader with 213 favorited shows and 232 favorited tracks
     * issued six batch requests for records already in their own browser, and
     * `resolveVia` below would then have found every one of them on disk anyway.
     * The requests bought nothing at all.
     *
     * Promoting the hit rather than merely skipping it is the point: `resolveVia`
     * does exactly this on its own localStorage hit, so the warm now leaves the
     * memory map in the same state a resolve pass would have, and the resolvers
     * that run afterwards issue no network call for these either.
     *
     * NO NEW STALENESS. `resolveVia` already trusts this cache at this TTL, so
     * reading it here permits nothing that was not already permitted — it just
     * stops asking a second time.
     */
    const cached = storage.podcastMeta.get(g);
    // Not a closed-host record: see `resolveVia`.
    if (cached && !closedService(cached.url)) {
      podcastMem.set(g, cached);
      capMem(podcastMem);
      return false;
    }
    return true;
  });
  if (!wanted.length || !piMaybeUp()) return;
  for (const chunk of chunked(wanted, BATCH_SIZE)) {
    try {
      const r = await fetch(`/api/by-guid/batch?guids=${chunk.map(encodeURIComponent).join(',')}`);
      // A 5xx is PI being down; the breaker belongs to the resolvers, and
      // tripping it from a prefetch would disable metadata for the whole tab
      // over a warm-up. Just stop warming.
      if (!r.ok) return;
      const { podcasts } = (await r.json()) as { podcasts: Record<string, Podcast | null> };
      if (!podcasts || typeof podcasts !== 'object') return;
      for (const key of chunk) {
        // ABSENT means "we could not ask". `in`, never `?? null` — the latter
        // turns every unanswered guid into a cached miss, which is the exact
        // poisoning COULD_NOT_ASK exists to prevent.
        if (!(key in podcasts)) continue;
        const podcast = podcasts[key];
        podcastMem.set(key, podcast ?? null);
        capMem(podcastMem);
        if (podcast) storage.podcastMeta.set(key, podcast);
      }
    } catch {
      // Offline, aborted, throttled. Nothing observed, so nothing recorded.
      return;
    }
  }
}

/** Same, for `(feedGuid, itemGuid)` pairs. POST because item guids are commonly
 *  permalink URLs, so a hundred pairs do not reliably fit a query string. */
export async function warmEpisodeCache(refs: { feedGuid: string; itemGuid: string }[]): Promise<void> {
  const seen = new Set<string>();
  const wanted = refs.filter((r) => {
    if (!r?.feedGuid || !r?.itemGuid) return false;
    const key = `${r.feedGuid}:${r.itemGuid}`;
    if (seen.has(key) || episodeMem.has(key)) return false;
    seen.add(key);
    // Same as the shows above: `bmb:epmeta` is warm across a page load and
    // `episodeMem` is not, so this was re-asking for records already on disk.
    // `resolveEpisodeByGuid` promotes a disk hit into memory; so does this.
    const cached = storage.episodeMeta.get(key);
    // Not a closed-host record: see `resolveVia`.
    if (cached && !itemOnClosedHost(cached)) {
      episodeMem.set(key, cached);
      capMem(episodeMem);
      return false;
    }
    return true;
  });
  if (!wanted.length || !piMaybeUp()) return;
  for (const chunk of chunked(wanted, BATCH_SIZE)) {
    try {
      const r = await fetch('/api/episode-by-guid/batch', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ refs: chunk }),
      });
      if (!r.ok) return;
      const { episodes } = (await r.json()) as { episodes: Record<string, Episode | null> };
      if (!episodes || typeof episodes !== 'object') return;
      for (const ref of chunk) {
        const key = `${ref.feedGuid}:${ref.itemGuid}`;
        if (!(key in episodes)) continue;
        const episode = episodes[key];
        episodeMem.set(key, episode ?? null);
        capMem(episodeMem);
        if (episode) storage.episodeMeta.set(key, episode);
      }
    } catch {
      return;
    }
  }
}

// Matches the server-side MAX_BATCH in lib/pi-batch.ts. A larger chunk is
// silently truncated there, which would look like a partial warm.
const BATCH_SIZE = 100;

function chunked<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/**
 * The cached record for one feed guid, read SYNCHRONOUSLY: memory, then
 * `bmb:pmeta` (promoted into memory, as `resolveVia` does). `undefined` means
 * "not cached", `null` means "asked, and Podcast Index had none". It never
 * fetches.
 *
 * It exists for a heart press (`<FavEpisodeHeart>`), which must add the
 * favorite inside the press: the parent feed's medium goes on a NEW favorite
 * only when it is already here, never by patching the row after an await.
 */
export function cachedPodcastByGuid(guid: string): Podcast | null | undefined {
  if (podcastMem.has(guid)) return podcastMem.get(guid) ?? null;
  const cached = storage.podcastMeta.get(guid);
  // Not a closed-host record: see `resolveVia`.
  if (!cached || closedService(cached.url)) return undefined;
  podcastMem.set(guid, cached);
  capMem(podcastMem);
  return cached;
}

export function resolvePodcastByGuid(guid: string): Promise<Podcast | null> {
  return resolveVia(guid, `guid=${encodeURIComponent(guid)}`);
}

/**
 * Ask Podcast Index for a feed's record NOW, past both caches: for a cover
 * whose stored address is dead (`lib/cover-repair.ts`, the only caller).
 *
 * WHY NOT `resolvePodcastByGuid` OR THE BATCH: the record a row drew from is
 * the stale one. `bmb:pmeta` keeps a record 7 days, and `/api/by-guid/batch`
 * answers from the read index, which keeps PI's record a week too
 * (`INDEX_PI_TTL_HOURS`). Measured 2026-12-08 on Bowl After Bowl, whose
 * publisher moved the cover that day: the batch still gave the old podbean
 * address (403 from its origin), the single route gave the new one. So this
 * asks the single route, which reads Podcast Index itself.
 *
 * What it may record follows `resolveVia`: a record is cached in both tiers
 * (it REPLACES the stale one, so the next load starts fresh); a not-found, a
 * 408/429, a 5xx or a failed fetch records NOTHING — the stale record is still
 * the best this device has, and an outage is not an answer. A 5xx does not
 * trip the breaker: a cover repair is optional, as `warmPodcastCache` is, and
 * must not switch metadata off for the tab. It does respect an open breaker.
 */
export async function refreshPodcastByGuid(guid: string): Promise<Podcast | null> {
  if (!guid || !piMaybeUp()) return null;
  try {
    const r = await fetch(`/api/by-guid?guid=${encodeURIComponent(guid)}`);
    if (!r.ok) return null;
    const { podcast } = (await r.json()) as { podcast?: Podcast | null };
    if (!podcast) return null;
    podcastMem.set(guid, podcast);
    capMem(podcastMem);
    storage.podcastMeta.set(guid, podcast);
    return podcast;
  } catch {
    return null;
  }
}

/**
 * True only when `/api/by-guid` ANSWERED that it holds nothing for this guid:
 * the negative entry `resolveVia` writes for a not-found. A 429, a 5xx, a
 * network error or an open breaker writes none, so each reads false. A caller
 * that names a CAUSE for a miss must not name one for a failure to ask (Home's
 * "saving is off" line for a `?playlist=` link, #847).
 */
export function guidAnsweredMissing(guid: string): boolean {
  return podcastMem.has(guid) && podcastMem.get(guid) === null;
}

/** The same for one item: `resolveEpisodeByGuid` gave null as an ANSWER, not for a 429 or no network. */
export const episodeAnsweredMissing = (feedGuid: string, itemGuid: string): boolean =>
  episodeMem.has(`${feedGuid}:${itemGuid}`) && episodeMem.get(`${feedGuid}:${itemGuid}`) === null;

/**
 * Resolve by RSS feed URL. Used as the podroll fallback when a
 * `<podcast:remoteItem>`'s feedGuid isn't indexed by Podcast Index but the
 * entry carries a feedUrl hint — the same PI-coverage gap that forced the RSS
 * fallback in `resolveValueTimeSplits`.
 */
export function resolvePodcastByFeedUrl(feedUrl: string): Promise<Podcast | null> {
  return resolveVia(`url:${feedUrl}`, `url=${encodeURIComponent(feedUrl)}`);
}

// Smaller than BATCH_SIZE on purpose: a feed-URL key is rarely in the read
// index, so each one is a live Podcast Index call, and a smaller request gives
// the import's progress line something to say more than every few seconds.
const FEED_URL_CHUNK = 50;

export interface FeedUrlLookup {
  /** Keyed by the address asked about. ABSENT = could not ask — see below. */
  answers: Record<string, Podcast | null>;
  /** Asking stopped early: a 429, a 5xx, offline, or the breaker was open. */
  stopped: boolean;
}

/**
 * Look shows up by FEED ADDRESS, for an OPML import (`components/favorites-opml.tsx`).
 *
 * The three-state contract of `warmPodcastCache` reaches the caller intact: a
 * key present with a record, present with `null` (Podcast Index answered "not
 * found"), or ABSENT — never asked, or asking failed. `sortOpmlAnswers` turns
 * an absent key into "not checked yet" with a button to try again; an absent
 * key filled in as `null` would be a final "not found" for a show PI holds.
 *
 * It STOPS at the first failed chunk rather than pressing on. A 429 is the
 * household's shared budget running out (see `/api/by-guid/batch`), and every
 * later chunk would be refused the same way while also costing the favorites
 * hydration its share. A failure does not trip the breaker, for the reason
 * `warmPodcastCache` gives: a bulk lookup must not switch metadata off for the
 * whole tab.
 *
 * Answers are cached exactly as `resolvePodcastByFeedUrl` caches its own, under
 * `url:<address>`, and a found show is ALSO cached under its guid — the key the
 * favorites hydrator resolves the new entries by, moments later.
 */
export async function lookupFeedUrls(
  urls: string[],
  onProgress?: (asked: number) => void,
): Promise<FeedUrlLookup> {
  const answers: Record<string, Podcast | null> = {};
  const remember = (url: string, podcast: Podcast | null) => {
    answers[url] = podcast;
    podcastMem.set(`url:${url}`, podcast);
    if (podcast?.podcastGuid) podcastMem.set(podcast.podcastGuid, podcast);
    capMem(podcastMem);
    if (podcast) {
      storage.podcastMeta.set(`url:${url}`, podcast);
      if (podcast.podcastGuid) storage.podcastMeta.set(podcast.podcastGuid, podcast);
    }
  };

  const unique = [...new Set(urls)];
  const wanted: string[] = [];
  for (const url of unique) {
    const key = `url:${url}`;
    if (podcastMem.has(key)) {
      answers[url] = podcastMem.get(key) ?? null;
      continue;
    }
    const cached = storage.podcastMeta.get(key);
    if (cached) remember(url, cached);
    else wanted.push(url);
  }
  let asked = unique.length - wanted.length;
  onProgress?.(asked);
  if (!wanted.length) return { answers, stopped: false };
  if (!piMaybeUp()) return { answers, stopped: true };

  for (const chunk of chunked(wanted, FEED_URL_CHUNK)) {
    try {
      const r = await fetch('/api/by-guid/batch', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ guids: chunk.map((url) => `url:${url}`) }),
      });
      if (!r.ok) return { answers, stopped: true };
      const { podcasts } = (await r.json()) as { podcasts: Record<string, Podcast | null> };
      if (!podcasts || typeof podcasts !== 'object') return { answers, stopped: true };
      for (const url of chunk) {
        const key = `url:${url}`;
        // `in`, never `?? null` — see `warmPodcastCache`.
        if (key in podcasts) remember(url, podcasts[key] ?? null);
      }
    } catch {
      return { answers, stopped: true };
    }
    asked += chunk.length;
    onProgress?.(asked);
  }
  return { answers, stopped: false };
}

/**
 * Look feeds up by `podcast:guid`, keeping the three states apart — for the
 * backup restore's check (`checkRestore`), which must not call a feed nobody
 * asked about "unknown to Podcast Index".
 *
 * `warmPodcastCache` does the same requests and returns nothing, because a
 * prefetch has no use for the answer; this returns it. The rules are the
 * warm's: the memory and 7-day disk caches answer first, `in` and never
 * `?? null` reads the batch reply, and the first failed chunk STOPS the run
 * without tripping the breaker. Answers are cached exactly as the warm caches
 * them, so the hydration after a restore asks for none of these again.
 */
export async function lookupFeedGuids(guids: string[]): Promise<FeedUrlLookup> {
  const answers: Record<string, Podcast | null> = {};
  const wanted: string[] = [];
  for (const g of new Set(guids)) {
    if (!g) continue;
    if (podcastMem.has(g)) {
      answers[g] = podcastMem.get(g) ?? null;
      continue;
    }
    const cached = storage.podcastMeta.get(g);
    // Not a closed-host record: see `resolveVia`.
    if (cached && !closedService(cached.url)) {
      podcastMem.set(g, cached);
      capMem(podcastMem);
      answers[g] = cached;
      continue;
    }
    wanted.push(g);
  }
  if (!wanted.length) return { answers, stopped: false };
  if (!piMaybeUp()) return { answers, stopped: true };

  for (const chunk of chunked(wanted, BATCH_SIZE)) {
    try {
      // A ceiling, because a person is waiting on this with the RESTORE button
      // held: a request that never settles must become "not checked", not a
      // panel that stays on "checking…" for good.
      const r = await fetch(`/api/by-guid/batch?guids=${chunk.map(encodeURIComponent).join(',')}`, {
        signal: AbortSignal.timeout(20_000),
      });
      if (!r.ok) return { answers, stopped: true };
      const { podcasts } = (await r.json()) as { podcasts: Record<string, Podcast | null> };
      if (!podcasts || typeof podcasts !== 'object') return { answers, stopped: true };
      for (const key of chunk) {
        if (!(key in podcasts)) continue;
        const podcast = podcasts[key] ?? null;
        answers[key] = podcast;
        podcastMem.set(key, podcast);
        capMem(podcastMem);
        if (podcast) storage.podcastMeta.set(key, podcast);
      }
    } catch {
      return { answers, stopped: true };
    }
  }
  return { answers, stopped: false };
}

// --- episodes --------------------------------------------------------------
//
// Same four guards for `/api/episode-by-guid`, sharing the breaker with the
// podcast path: a 5xx from either means PI is down for both, and favorites
// hydration fans out over shows and episodes in the same burst.

const episodeMem = new Map<string, Episode | null>();

/**
 * Resolve a favorited episode from its NIP-73 identifier pair. BOTH guids are
 * required — PI can't look an item up without its podcast — so an entry whose
 * parent feed is unknown resolves to null rather than firing a doomed request.
 */
export async function resolveEpisodeByGuid(
  feedGuid: string,
  itemGuid: string,
): Promise<Episode | null> {
  const cacheKey = `${feedGuid}:${itemGuid}`;
  if (episodeMem.has(cacheKey)) return episodeMem.get(cacheKey) ?? null;
  const cached = storage.episodeMeta.get(cacheKey);
  // Not a closed-host record: see `resolveVia`.
  if (cached && !itemOnClosedHost(cached)) {
    episodeMem.set(cacheKey, cached);
    capMem(episodeMem);
    return cached;
  }
  // Not an answer — see resolveVia. Nothing cached.
  if (!piMaybeUp()) return null;
  try {
    const r = await fetch(
      `/api/episode-by-guid?feedGuid=${encodeURIComponent(feedGuid)}&itemGuid=${encodeURIComponent(itemGuid)}`,
    );
    if (r.status >= 500) {
      tripPiBreaker();
      return null;
    }
    // Same rule as resolveVia, and it matters more here: an episode lookup runs
    // once per favorited track, so this is the endpoint a large list exhausts
    // first.
    if (COULD_NOT_ASK.has(r.status)) return null;
    if (!r.ok) {
      episodeMem.set(cacheKey, null);
      capMem(episodeMem);
      return null;
    }
    const { episode } = (await r.json()) as { episode: Episode };
    if (!episode) {
      episodeMem.set(cacheKey, null);
      capMem(episodeMem);
      return null;
    }
    episodeMem.set(cacheKey, episode);
    capMem(episodeMem);
    storage.episodeMeta.set(cacheKey, episode);
    return episode;
  } catch {
    // Transient, not an absence — see resolveVia's catch.
    return null;
  }
}

/**
 * The cached record for one item, read SYNCHRONOUSLY: memory, then `bmb:epmeta`
 * (promoted into memory, as `resolveEpisodeByGuid` does). `undefined` means
 * "not cached", `null` means "asked, and Podcast Index had none". It never
 * fetches.
 *
 * It exists for the favorites shuffle, which must set `current` inside the
 * press — iOS ties `play()` to the gesture, and an `await` over real I/O loses
 * it — and which must not fall back to one GET per track after a failed batch.
 */
export function cachedEpisodeByGuid(feedGuid: string, itemGuid: string): Episode | null | undefined {
  const key = `${feedGuid}:${itemGuid}`;
  if (episodeMem.has(key)) return episodeMem.get(key) ?? null;
  const cached = storage.episodeMeta.get(key);
  // A closed-host record is a miss here too: playing it plays a 410.
  if (!cached || itemOnClosedHost(cached)) return undefined;
  episodeMem.set(key, cached);
  capMem(episodeMem);
  return cached;
}

/**
 * Load a show's feed and pick one episode out of it by guid — the only way to
 * put an episode on screen that this app hasn't already listed.
 *
 * **Not `resolveEpisodeByGuid` above, and the difference is not cosmetic.**
 * That one returns PI's bare indexed record; `/api/feed` is where an episode
 * becomes the object `<EpisodeDetailView>` renders. Only the feed route applies
 * the channel value-block fallback (`e.value ?? podcast.value`, boost invariant
 * 3), and only it carries the RSS-only fields PI indexes none of — the show
 * notes, `<podcast:socialInteract>`, the transcript set, alternate enclosures
 * and the episode's own npubs. Opening a favorite with the bare record would
 * hand the user an episode page whose BOOST button had no recipients and whose
 * boost note p-tagged nobody, which is worse than the show page it replaced.
 *
 * Both halves of the result are wanted. `podcast` is the RSS-enriched show
 * (funding / medium / podroll), for `syncSelectedPodcast`. `episode` is null
 * when the feed loaded but doesn't hold that guid — `/api/feed` asks PI for the
 * latest `PI_EPISODE_MAX` items, so a favorite older than an archive show's
 * first thousand legitimately isn't in it, and the caller should stay on the
 * show page rather than invent one.
 *
 * Returns null only when the feed itself couldn't be loaded. Deliberately does
 * NOT trip the PI breaker: this runs on an explicit navigation, where the cost
 * of a wrong trip is every subsequent metadata resolve in the tab going dark.
 */
export async function loadEpisodeFromFeed(
  feedId: number,
  guid: string,
): Promise<{ podcast: Podcast; episode: Episode | null } | null> {
  try {
    const data = await loadFeed({ feedId });
    if (!data?.podcast) return null;
    const episodes = Array.isArray(data.episodes) ? (data.episodes as Episode[]) : [];
    return { podcast: data.podcast as Podcast, episode: episodes.find((e) => e.guid === guid) ?? null };
  } catch {
    return null;
  }
}

/** What `/api/feed` answers with. Deliberately loose — an `{ error }` body
 *  parses fine and each caller decides what to do about a missing `podcast`. */
export interface FeedResponse {
  podcast?: Podcast;
  episodes?: Episode[];
  truncated?: boolean;
  error?: string;
}

/**
 * The ONE place `/api/feed` is requested from the browser, and the one place
 * its URL is built.
 *
 * **It coalesces concurrent callers, because on a cold episode deep link there
 * are two of them and they were each downloading the whole feed.** Opening
 * `/?podcast=<guid>&episode=<guid>` resolves the show, puts it in the store,
 * and only then loads the episode — so `<EpisodeList>` mounts for the show in
 * between and fires its own `/api/feed?id=N` while `loadEpisodeFromFeed`'s is
 * still in flight. Measured against a stubbed API: two requests for the same
 * URL, 15 ms apart. Neither the browser cache nor a CDN collapses two requests
 * already in flight, so that is the entire feed downloaded twice — and this
 * route now serves up to `PI_EPISODE_MAX` episodes with their show notes, which
 * the response budget only trims at 3.5 MB.
 *
 * Both callers are wanted, which is why this coalesces rather than one of them
 * being deleted: `<EpisodeList>`'s handler is what writes `episodeQueue`, the
 * array `<TransportControls>` computes prev/next from, and it must still run
 * even though the episode view replaces it a moment later.
 *
 * **The entry is dropped the moment the promise settles, so nothing is ever
 * cached — not a body, and above all not a failure.** A shared in-flight
 * promise is only ever an answer two callers are already waiting for; keeping
 * it afterwards would serve a stale episode list to the next navigation and
 * make `<EpisodeList>`'s retry button re-deliver the error it is retrying.
 * The rejection propagates to every caller, so each keeps its own error path.
 *
 * The URL is built here for the reason `showShareUrl` exists: two call sites
 * spelling the same request differently is how one feed comes to be fetched
 * two ways, and a differing spelling would also defeat the coalescing silently.
 */
export function loadFeed(
  source: { feedId: number; feedUrl?: undefined } | { feedUrl: string; feedId?: undefined },
): Promise<FeedResponse & { status: number }> {
  // Preview (not-in-PI) feeds load by URL — their synthetic negative id cannot
  // be resolved server-side.
  const endpoint = source.feedUrl
    ? `/api/feed?url=${encodeURIComponent(source.feedUrl)}`
    : `/api/feed?id=${source.feedId}`;
  const existing = feedInFlight.get(endpoint);
  if (existing) return existing;
  // The status rides along so a caller can tell the route's own 500 (PI is
  // down — trip the breaker) from a 404 or a body with no podcast. A non-JSON
  // body still rejects, which keeps every caller's error path as it was.
  const p = fetch(endpoint)
    .then((r) => r.json().then((body: FeedResponse) => ({ ...body, status: r.status })))
    .finally(() => { feedInFlight.delete(endpoint); });
  feedInFlight.set(endpoint, p);
  return p;
}

const feedInFlight = new Map<string, Promise<FeedResponse & { status: number }>>();

/**
 * `/api/value-splits`, coalesced the way `loadFeed` is.
 *
 * Three surfaces ask for the same document — the player's track art
 * (`useResolvedSplits`), the boost modal's active window (`useActiveSplit`) and
 * BOOST ALL — and each built the URL by hand, so opening the boost modal during
 * a song with art issued two identical requests. Same in-flight map, same rule:
 * the entry is dropped the moment the promise settles, so nothing is cached
 * past that.
 *
 * The address names the windows that the caller holds (`w`, `windowsKey`), so a corrected
 * episode has another address and no cache can answer it with the songs of before
 * (docs/feeds.md, "A late correction"). The answer can hold NEWER windows than the caller's.
 *
 * `null` means the route answered non-2xx or without a `splits` array; a
 * rejection means the fetch or the parse failed. Callers decide what each
 * means for them — the art falls back, the modal says "unresolved".
 */
export function loadValueSplits(
  { feedId, id, valueTimeSplits }: Pick<Episode, 'feedId' | 'id' | 'valueTimeSplits'>,
): Promise<ValueTimeSplit[] | null> {
  const key = `/api/value-splits?feedId=${feedId}&episodeId=${id}&w=${windowsKey(valueTimeSplits)}`;
  const existing = valueSplitsInFlight.get(key);
  if (existing) return existing;
  const p = fetch(key)
    .then(async (r) => (r.ok ? splitsOfAnswer(await r.json(), valueTimeSplits) : null))
    .finally(() => { valueSplitsInFlight.delete(key); });
  valueSplitsInFlight.set(key, p);
  return p;
}

const valueSplitsInFlight = new Map<string, Promise<ValueTimeSplit[] | null>>();

/**
 * Who one item pays, out of its parent feed: `/api/item-value`, coalesced the way
 * `loadValueSplits` is. For a row nothing has read a feed for (`valueNotRead`).
 *
 * `podcastGuid` first, because it is PI's answer for the feed the item lives in. A
 * playlist row's `feedId` can be the PLAYLIST's, and that channel block belongs to
 * the curator, so a row with no guid on a playlist is not asked at all.
 *
 * `check` is a look for a late correction (`lib/late-fix.ts`): `w` names the windows that the
 * caller holds, and `fresh` asks for a read of the feed made now.
 *
 * Never rejects: a failure is `{ read: false }`.
 */
export function loadItemValue(
  episode: Pick<Episode, 'guid' | 'podcastGuid' | 'feedId'>,
  podcast: Pick<Podcast, 'medium'> | null | undefined,
  check?: { w: string } | { fresh: true },
): Promise<ItemPayment> {
  if (!episode.guid) return Promise.resolve({ read: false });
  const params = new URLSearchParams({ itemGuid: episode.guid });
  if (episode.podcastGuid) params.set('feedGuid', episode.podcastGuid);
  else if (episode.feedId > 0 && !(podcast && isPlaylistMedium(podcast))) params.set('feedId', String(episode.feedId));
  else return Promise.resolve({ read: false });
  if (check && 'w' in check) params.set('w', check.w);
  else if (check) params.set('fresh', '1');
  const url = `/api/item-value?${params}`;
  const existing = itemValueInFlight.get(url);
  if (existing) return existing;
  const p: Promise<ItemPayment> = fetch(url)
    .then(async (r) => (r.ok ? ((await r.json()) as ItemPayment) : ({ read: false } as const)))
    .catch(() => ({ read: false } as const))
    .finally(() => { itemValueInFlight.delete(url); });
  itemValueInFlight.set(url, p);
  return p;
}

const itemValueInFlight = new Map<string, Promise<ItemPayment>>();

/** What `/api/playlist` answers with. Loose for the same reason `FeedResponse` is. */
export interface PlaylistResponse {
  podcast?: Podcast;
  episodes?: Episode[];
  /** Deduped ref count for the WHOLE playlist, not this page. */
  total?: number;
  offset?: number;
  /**
   * The offset of the next page, or null at the end. **Use it verbatim — never
   * compute `offset + episodes.length` on this side.** The server is the only
   * party that knows what its own ref cap and dedupe removed, and a client that
   * derives the offset skips tracks the moment those disagree.
   */
  nextOffset?: number | null;
  /** Rows on this page PI answered "not found" for. */
  notFound?: number;
  /**
   * The title of the show this playlist was built from, from its
   * `<podcast:txt purpose="source-feed">`. Null when the playlist names no
   * source, or when that feed could not be read.
   *
   * It qualifies the per-run episode headings, which are otherwise bare titles
   * ("Saddle Up") with nothing saying what they are.
   */
  sourceShow?: string | null;
  /**
   * The list's `<podcast:txt purpose="playcount">` runs with their track
   * totals over the WHOLE list, in wire order. Absent on a playlist that
   * publishes no such marker. Like `sourceShow`, a property of the playlist:
   * every page reports the same array.
   */
  playGroups?: PlayGroup[];
  /** Rows on this page we never got an answer about. Non-zero means the page is
   *  not a settled answer: it was served `no-store` and a retry is real. */
  couldNotAsk?: number;
  error?: string;
  /** With no `podcast`: the feed's own address says that the playlist is deleted
   *  (`lib/curated-gone.ts`). Show `PLAYLIST_GONE_TEXT`; a retry changes nothing. */
  gone?: boolean;
}

/**
 * How many tracks one playlist page asks for.
 *
 * Under `/api/playlist`'s own `MAX_BATCH` ceiling of 100 on purpose: that number
 * is the most the route will serve, not the most a reader should wait for. Every
 * row on a page is a Podcast Index lookup, and the value pass behind it reads up
 * to sixteen album feeds before the response is sent, so the page size is very
 * nearly the whole time-to-first-track.
 */
export const PLAYLIST_PAGE_SIZE = 50;

/**
 * One page of a `<podcast:medium>musicL</podcast:medium>` playlist.
 *
 * The sibling of `loadFeed`, and separate from it on purpose: a playlist is
 * fetched by feed URL at an OFFSET, and its "load more" is a real request
 * rather than the pure reveal `<EpisodeList>` uses for a feed it already holds.
 * Folding an `offset` into `loadFeed` would have put two unrelated paging
 * models behind one signature.
 *
 * Coalesces on the endpoint string exactly as `loadFeed` does, and for the same
 * reason: a cold open can have the list and a restore asking for page 0 at
 * once. The offset is IN the endpoint, so distinct pages never collide, and
 * nothing is retained past the promise settling — so the retry button really
 * re-asks.
 */
export function loadPlaylistPage(
  source: { feedUrl: string; offset?: number; limit?: number },
): Promise<PlaylistResponse> {
  // A Nostr-only playlist (`?playlist=naddr1…`) has no feed for `/api/playlist`
  // to read: its page is built in the browser from the relays
  // (lib/nostr/playlists.ts). Loaded on demand, so no page that never opens one
  // pays for the relay code, and behind NEXT_PUBLIC_NOSTR_PLAYLISTS inside.
  if (isNostrPlaylistRef(source.feedUrl)) {
    return import('./nostr/playlists')
      .then((m) => m.loadNostrPlaylistPage(source))
      .catch((): PlaylistResponse => ({ error: 'The relays did not answer. Try again.' }));
  }
  const params = new URLSearchParams({ url: source.feedUrl });
  if (source.offset) params.set('offset', String(source.offset));
  // ALWAYS written, and written HERE rather than at the call sites. `/api/feed`
  // and this route both answer a page every reader waits on, and the two things
  // that made the size worth choosing pull in opposite directions: a page is one
  // Podcast Index lookup per row plus a value pass over every distinct album in
  // it, so halving it roughly halves the time to the first track — while a
  // playlist of three hundred tracks costs a press per page after that.
  //
  // Owning the default in here is what keeps the two page-0 callers byte-
  // identical. `<EpisodeList>`'s first load and `<HomePage>`'s `?playlist=`
  // restore both ask for page 0, sequentially, and only an identical URL lets
  // the second come out of the browser cache — a coupling the comment at that
  // call site relies on and which nothing enforced while each caller could spell
  // the request its own way. `lib/playlist-collection.ts` still passes its own
  // `limit: 1` probe, which is a different question and stays explicit.
  params.set('limit', String(source.limit ?? PLAYLIST_PAGE_SIZE));
  const endpoint = `/api/playlist?${params.toString()}`;
  const existing = playlistInFlight.get(endpoint);
  if (existing) return existing;
  const p = fetch(endpoint)
    .then((r) => r.json() as Promise<PlaylistResponse>)
    .finally(() => { playlistInFlight.delete(endpoint); });
  playlistInFlight.set(endpoint, p);
  return p;
}

const playlistInFlight = new Map<string, Promise<PlaylistResponse>>();

/**
 * `/api/moved` for one feed guid: where a favorite whose host closed may have
 * gone under a NEW guid (`<MovedOffer>`).
 *
 * - A DEFINITE answer is kept for the tab: a 200, or a 404 (PI holds no record,
 *   so nothing to offer — answered as no candidates).
 * - "Could not ask" is `null` and is NOT kept, so a later caller asks again.
 *   Measured 2026-11-14: Podcast Index answers bursts with 429, and each answer
 *   here costs the server two PI searches plus a track list — one throttled
 *   load had hidden every offer for the life of the tab. `<MovedOffer>` retries
 *   once on a `null`.
 * - At most two in flight, because a favorites page mounts every dead row at
 *   once, and a burst is what PI throttles.
 * - It never trips the PI breaker the resolvers rely on: this is an offer.
 */
const movedInFlight = new Map<string, Promise<MovedAnswer | null>>();
const MOVED_CONCURRENCY = 2;
const NOTHING_MOVED: MovedAnswer = { service: null, candidates: [] };
let movedActive = 0;
const movedQueue: (() => void)[] = [];

export function fetchMovedCandidates(guid: string): Promise<MovedAnswer | null> {
  const known = movedInFlight.get(guid);
  if (known) return known;
  const p = (async () => {
    if (movedActive >= MOVED_CONCURRENCY) await new Promise<void>((go) => movedQueue.push(go));
    movedActive++;
    try {
      const r = await fetch(`/api/moved?guid=${encodeURIComponent(guid)}`);
      if (r.status === 404) return NOTHING_MOVED;
      if (!r.ok) return null;
      const body = (await r.json()) as MovedAnswer;
      return body && Array.isArray(body.candidates) ? body : null;
    } catch {
      return null;
    } finally {
      movedActive--;
      movedQueue.shift()?.();
    }
  })();
  movedInFlight.set(guid, p);
  // Forget a "could not ask", so the next caller asks again.
  void p.then((a) => { if (a === null && movedInFlight.get(guid) === p) movedInFlight.delete(guid); });
  return p;
}
