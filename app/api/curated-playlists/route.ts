import { NextResponse } from 'next/server';
import { withErrorHandling, NO_STORE } from '@/lib/api-handler';
import { rateLimit } from '@/lib/rate-limit';
import { resolveFeedUrls, withFeedListMedium, type ResolvedFeeds } from '@/lib/feed-resolve';
import { getFeedFromRss } from '@/lib/pi';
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
 * the feeds' own RSS, as a rate limit is, with `couldNotAskPi`.
 */
const CURATED_CACHE = { 'Cache-Control': 'public, max-age=60, s-maxage=300, stale-while-revalidate=600' };

export async function GET(req: Request) {
  const limited = rateLimit(req, 'curated-playlists', 30);
  if (limited) return limited;
  return withErrorHandling(async () => {
    const urls = [...new Set(COMMUNITY_PLAYLIST_URLS)];
    if (!urls.length) return NextResponse.json({ feeds: [], listed: 0, couldNotAskPi: false }, { headers: CURATED_CACHE });
    let resolved: ResolvedFeeds;
    try {
      resolved = await resolveFeedUrls(urls);
    } catch {
      const parsed = await mapLimit(urls, FEED_FANOUT, (url) =>
        getFeedFromRss(url).then((r) => r?.podcast ?? null).catch(() => null),
      );
      resolved = { feeds: parsed, couldNotAskPi: true };
    }
    // Every entry is a playlist by choice, so a PI record under a base medium
    // takes the feed's own list medium (`withFeedListMedium`).
    const feeds = (await withFeedListMedium(resolved.feeds)).filter((f): f is Podcast => f !== null);
    // None resolved is a failed read, never an empty list: the page prints its
    // load error and a RETRY. `upstream: 'feed'`, because Podcast Index is not
    // what failed here.
    if (!feeds.length) {
      return NextResponse.json(
        { error: 'could not resolve the curated playlists', upstream: 'feed' },
        { status: 502, headers: NO_STORE },
      );
    }
    return NextResponse.json(
      { feeds, listed: urls.length, couldNotAskPi: resolved.couldNotAskPi },
      { headers: resolved.couldNotAskPi || feeds.length < urls.length ? NO_STORE : CURATED_CACHE },
    );
  }, 'curated playlist resolution failed');
}
