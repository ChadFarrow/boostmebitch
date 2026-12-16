import { NextResponse } from 'next/server';
import { withErrorHandling, NO_STORE } from '@/lib/api-handler';
import { rateLimit } from '@/lib/rate-limit';
import { countRequestUrls, mapLimit, FEED_FANOUT, PLAYLIST_COUNT_MAX } from '@/lib/util';
import { communityIdFromFeedUrl } from '@/lib/curated-playlists';
import { readPlaylistChannel } from '@/lib/community/channel';

/**
 * The track count of up to `PLAYLIST_COUNT_MAX` playlists in ONE request.
 *
 *   GET /api/playlist-counts?url=<feedUrl>&url=<feedUrl>…
 *     → { counts: { [feedUrl]: number }, makers: { [feedUrl]: hexPubkey[] } }
 *
 * `makers` names, for a feed read from RSS, the keys its `<podcast:txt
 * purpose="npub">` claims as its maker (`parseFeedMakers`); a feed that names
 * none has no key. `/playlists` lists a curated feed that names the signed-in
 * key under "Your music playlists" (Chad, 2026-12-14). It rides on this read
 * because the route already reads every row's channel, so it costs no request.
 * Never for a playlist this site hosts: "Your music playlists" reads those from
 * the store by owner.
 *
 * `/playlists` prints "N tracks" under each row. It used to ask `/api/playlist`
 * once per row, past the last ref, and capped that at 12 rows, because every
 * one spent the 30-per-minute allowance the visitor's next TAP on a row needs
 * and a Podcast Index lookup (`piRecordFor`) for a number PI does not hold. With
 * 25 rows on the page, 13 showed no count (Chad, 2026-11-28: "some of the
 * playlist on this page, don't have the number of tracks listed").
 *
 * So the count has its own door: the RSS only (or our store, for a playlist this
 * site hosts), never Podcast Index, never the page route's bucket. The length is
 * `refs.length` from `readPlaylistChannel`, the same read `/api/playlist` takes
 * its `total` from, so the count and the opened list cannot disagree.
 *
 * **An ABSENT key is "could not read that feed"**, never 0: the client shows no
 * count for it. A true 0 (a list with no track yet) is a number and is sent.
 *
 * GET, so a shared cache can answer it: the set a page asks about is the same
 * for every viewer, and the client sorts it (`countBatches`). An answer with a
 * missing key is `no-store`, so a feed that blipped is read again next time. An
 * answer that names a playlist this site hosts is cached 30 s, as its page is:
 * its maker edits it.
 */

// Its own bucket, NOT `playlist`'s: a count must never cost the reader the
// playlist they then open. One page view is two or three of these (a section
// each), so 20 a minute is several reloads on a household IP. Each request is up
// to PLAYLIST_COUNT_MAX feed reads at FEED_FANOUT, every one through
// `safeFetch`'s guards and the byte-capped document cache.
const COUNTS_RATE_LIMIT = 20;

// Sized against the CLOCK: each feed read is `safeFetch` under an 8 s
// `AbortSignal.timeout` (`fetchFeedXml`), so a batch of PLAYLIST_COUNT_MAX feeds
// that all stall is ceil(24 / FEED_FANOUT) x 8 s = 24 s. Stated, not left to the
// platform's default, because a timeout here costs a whole section its counts.
export const maxDuration = 60;

const COUNTS_CACHE = {
  'Cache-Control': 'public, max-age=60, s-maxage=300, stale-while-revalidate=600',
};
const COMMUNITY_COUNTS_CACHE = {
  'Cache-Control': 'public, max-age=30, s-maxage=30, stale-while-revalidate=60',
};

export async function GET(req: Request) {
  const limited = rateLimit(req, 'playlist-counts', COUNTS_RATE_LIMIT);
  if (limited) return limited;

  const urls = countRequestUrls(new URL(req.url).searchParams.getAll('url'));
  if (!urls) {
    return NextResponse.json(
      { error: `between 1 and ${PLAYLIST_COUNT_MAX} http(s) url parameters` },
      { status: 400 },
    );
  }

  return withErrorHandling(async () => {
    const counts: Record<string, number> = {};
    const makers: Record<string, string[]> = {};
    await mapLimit(urls, FEED_FANOUT, async (url) => {
      try {
        const channel = await readPlaylistChannel(url);
        if (channel) counts[url] = channel.refs.length;
        if (channel?.makers?.length) makers[url] = channel.makers;
      } catch {
        // A store or fetch failure for one feed costs that row its count only.
      }
    });
    const complete = urls.every((u) => u in counts);
    const headers = !complete
      ? NO_STORE
      : urls.some((u) => communityIdFromFeedUrl(u)) ? COMMUNITY_COUNTS_CACHE : COUNTS_CACHE;
    return NextResponse.json({ counts, makers }, { headers });
  }, 'playlist count failed');
}
