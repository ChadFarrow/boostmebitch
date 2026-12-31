import { NextResponse } from 'next/server';
import { NO_STORE, withErrorHandling } from '@/lib/api-handler';
import { rateLimit } from '@/lib/rate-limit';
import { readPlaylistChannel } from '@/lib/community/channel';
import { communityIdFromFeedUrl } from '@/lib/curated-playlists';
import { isReadableFeed } from '@/lib/pi';

/**
 * What a podcast playlist (`podcastL`) lists NOW, for the new-episodes check
 * (lib/new-episodes-check.ts): Podcast Index holds no episode for such a feed.
 *
 *   GET /api/new-episodes/playlist?url=<feedUrl>
 *     -> { playlist: true, refs: [[feedGuid, itemGuid], …] }   in feed order
 *     -> { playlist: false }                                   read, and it is something else
 *     -> 502                                                   the feed did not answer
 *
 * The last two are different claims and must stay so: a feed that did not
 * answer is "could not check", never "nothing new".
 *
 * References only, and no Podcast Index call: the device knows which ones it
 * has seen, and looks up the few others itself. The read is the shared one
 * (`fetchFeedXml`: `safeFetch`, 8 s, a byte cap, the feed cache). The answer is
 * public and the same for everybody, so the CDN keeps it, and one busy playlist
 * costs its host one read per five minutes.
 */

/** What `/api/episode-by-guid/batch` accepts. A longer one could never resolve. */
const MAX_FEED_GUID = 120;
const MAX_ITEM_GUID = 2048;

export async function GET(req: Request) {
  const limited = rateLimit(req, 'new-episodes-playlist', 30);
  if (limited) return limited;

  const url = new URL(req.url).searchParams.get('url')?.trim() ?? '';
  if (!/^https?:\/\//i.test(url) || url.length > 2048) {
    return NextResponse.json({ error: 'invalid url' }, { status: 400 });
  }

  return withErrorHandling(async () => {
    // First whether the feed answers, in ONE read: `readPlaylistChannel` says
    // `null` for a dead feed and for one that is no playlist, and a failed read
    // is not cached. Its own read is then a hit in the feed cache, unless the
    // host is down and we hold an older copy.
    const down = () => NextResponse.json({ error: 'the feed did not answer' }, { status: 502, headers: NO_STORE });
    const ours = communityIdFromFeedUrl(url);
    if (!ours && !(await isReadableFeed(url))) return down();
    const channel = await readPlaylistChannel(url);
    const headers = { 'Cache-Control': 'public, max-age=60, s-maxage=300' };
    if (channel?.podcast.medium?.toLowerCase() === 'podcastl') {
      const refs = channel.refs
        .filter((r) => r.feedGuid.length <= MAX_FEED_GUID && r.itemGuid.length <= MAX_ITEM_GUID)
        .map((r) => [r.feedGuid, r.itemGuid]);
      return NextResponse.json({ playlist: true, refs }, { headers });
    }
    // One of ours that is deleted is not "something else".
    return ours && !channel ? down() : NextResponse.json({ playlist: false }, { headers });
  }, 'playlist check failed');
}
