import { NextResponse } from 'next/server';
import { withErrorHandling, NO_STORE } from '@/lib/api-handler';
import { rateLimit } from '@/lib/rate-limit';
import { createBoundedCache } from '@/lib/bounded-cache';
import { resolveFeedUrls, withFeedListMedium, type ResolvedFeeds } from '@/lib/feed-resolve';
import { getFeedFromRss } from '@/lib/pi';
import { PiHttpError } from '@/lib/pi-error';
import { mapLimit, FEED_FANOUT } from '@/lib/util';
import { COMMUNITY_PLAYLIST_URLS } from '@/lib/curated-playlists';
import type { Podcast } from '@/lib/types';

/**
 * The curated half of the Community collection on `/playlists`, in ONE request.
 *
 * The page used to resolve `COMMUNITY_PLAYLIST_URLS` itself, one `/api/search`
 * call per entry, against that route's 60/min per-IP limit, shared with the
 * search box on a household IP. That held the list to about twelve, and Chad's
 * pick of 2026-12-04 took it to 17. This route resolves the same list on the
 * server with `resolveFeedUrls` (`/api/publisher`'s resolution: Podcast Index
 * first, the feed's own RSS where PI holds nothing usable), and the CDN shares
 * one answer between every visitor.
 *
 * **It takes no input.** The list is a constant in `lib/curated-playlists.ts`,
 * so nothing a caller sends can widen the fan-out or name a host.
 *
 * The answer is `/api/publisher`'s shape and follows its cache rules: `listed`
 * beside `feeds`, and `no-store` for an answer built without Podcast Index or
 * missing an entry, so a transient failure is never cached for everyone.
 *
 * **A Podcast Index OUTAGE is not this route's failure.** `resolveFeedUrls`
 * throws when PI fails for a reason other than a rate limit, which suits
 * `/api/publisher`, whose 5xx trips the client breaker. Here the per-entry
 * `/api/search` that this route replaces fell back to RSS on any PI failure, and
 * the page never tripped the breaker for this list. So a throw is answered from
 * the feeds' own RSS, as a rate limit is, with `couldNotAskPi` — and logged with
 * its status only, so a wrong or rotated key is not silent.
 */
const CURATED_CACHE = { 'Cache-Control': 'public, max-age=60, s-maxage=300, stale-while-revalidate=600' };

/**
 * How long THIS INSTANCE reuses one resolved answer, so a `no-store` answer does
 * not cost Podcast Index a full fan-out on every page load.
 *
 * `no-store` keeps a short or PI-less answer out of the shared cache, which is
 * right, but it also sends every visitor to this function, and one resolve is one
 * PI lookup per entry (`getPodcastByFeedUrl` has no cache of its own). A feed whose
 * owner deleted it leaves the list short for good, so without this every load
 * would pay that again; the per-entry `/api/search` it replaced cached each
 * entry for 60 s on its own. A complete answer is reused for the CDN's 5
 * minutes, a degraded one for 1 minute, so a host that comes back shows again
 * within a minute. Concurrent requests on a cold instance share one resolve.
 */
const MEMO_FRESH_MS = 5 * 60_000;
const MEMO_DEGRADED_MS = 60_000;

interface CuratedAnswer {
  feeds: Podcast[];
  listed: number;
  couldNotAskPi: boolean;
}

const memo = createBoundedCache<CuratedAnswer>({ maxAgeMs: MEMO_FRESH_MS, maxEntries: 1 });
const MEMO_KEY = 'community';
let inFlight: Promise<CuratedAnswer> | null = null;

const degraded = (a: CuratedAnswer) => a.couldNotAskPi || a.feeds.length < a.listed;

async function resolveCurated(): Promise<CuratedAnswer> {
  const urls = [...new Set(COMMUNITY_PLAYLIST_URLS)];
  let resolved: ResolvedFeeds;
  try {
    resolved = await resolveFeedUrls(urls);
  } catch (e) {
    console.warn(`[curated-playlists] Podcast Index failed (${e instanceof PiHttpError ? e.status : 'no status'}); answered from RSS`);
    const parsed = await mapLimit(urls, FEED_FANOUT, (url) =>
      getFeedFromRss(url).then((r) => r?.podcast ?? null).catch(() => null),
    );
    resolved = { feeds: parsed, couldNotAskPi: true };
  }
  // Every entry is a playlist by choice, so a PI record under a base medium
  // takes the feed's own list medium (`withFeedListMedium`).
  const feeds = (await withFeedListMedium(resolved.feeds)).filter((f): f is Podcast => f !== null);
  return { feeds, listed: urls.length, couldNotAskPi: resolved.couldNotAskPi };
}

async function curatedAnswer(): Promise<CuratedAnswer> {
  const now = Date.now();
  const hit = memo.get(MEMO_KEY, now);
  if (hit && hit.ageMs < (degraded(hit.value) ? MEMO_DEGRADED_MS : MEMO_FRESH_MS)) return hit.value;
  if (!inFlight) {
    inFlight = resolveCurated()
      .then((a) => {
        // An answer with NO rows is a failed read: never reused, so the next
        // request tries again.
        if (a.feeds.length) memo.set(MEMO_KEY, a, Date.now());
        return a;
      })
      .finally(() => { inFlight = null; });
  }
  return inFlight;
}

export async function GET(req: Request) {
  const limited = rateLimit(req, 'curated-playlists', 30);
  if (limited) return limited;
  return withErrorHandling(async () => {
    const answer = await curatedAnswer();
    // None resolved is a failed read, never an empty list: the page prints its
    // load error and a RETRY. `upstream: 'feed'`, because Podcast Index is not
    // what failed here.
    if (!answer.feeds.length) {
      if (!answer.listed) return NextResponse.json(answer, { headers: CURATED_CACHE });
      return NextResponse.json(
        { error: 'could not resolve the curated playlists', upstream: 'feed' },
        { status: 502, headers: NO_STORE },
      );
    }
    return NextResponse.json(answer, { headers: degraded(answer) ? NO_STORE : CURATED_CACHE });
  }, 'curated playlist resolution failed');
}
