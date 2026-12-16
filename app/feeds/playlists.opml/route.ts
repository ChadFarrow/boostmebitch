import { NextResponse } from 'next/server';
import { rateLimit } from '@/lib/rate-limit';
import { COMMUNITY_FEED_ORIGIN, COMMUNITY_FEEDS_ON, communityFeedUrl } from '@/lib/curated-playlists';
import { communityStoreConfigured, listPlaylistFeedRows } from '@/lib/community/store';
import { authUrl } from '@/lib/community/http';
import { withErrorHandling } from '@/lib/api-handler';
import { COMMUNITY_OPML_HEADERS } from '@/lib/community/feed-cdn';
import { buildPlaylistsOpml } from '@/lib/opml';
import { BRANDS } from '@/lib/brand';

export const runtime = 'nodejs';

// List A: /feeds/playlists.opml, every playlist published on this site (Boost Me Bitch
// and Boost Me Buddy share one store), one RSS outline each, newest first. Apps and
// Music Index read it to find every hosted playlist in one request (Chad, 2026-12-16:
// the address is https://www.boostmebuddy.com/feeds/playlists.opml, and it is permanent).
// The same switch, single address and CDN copy as the playlist feeds beside it.

// No Cache-Control on a 404: only a 200 is cached.
const notFound = () => new NextResponse('not found', {
  status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' },
});

export async function GET(req: Request) {
  // First line, as on every route: the limit holds whether the feature is on or off.
  const limited = rateLimit(req, 'community-playlists-opml', 60);
  if (limited) return limited;
  if (!COMMUNITY_FEEDS_ON) return notFound();
  // One address, on COMMUNITY_FEED_ORIGIN, as for a feed: any other host (beta, the
  // bitch site, a deployment URL) answers 301 there, before any database read.
  const here = new URL(authUrl(req));
  if (here.origin !== new URL(COMMUNITY_FEED_ORIGIN).origin) {
    return NextResponse.redirect(`${COMMUNITY_FEED_ORIGIN}${here.pathname}${new URL(req.url).search}`, 301);
  }
  if (!communityStoreConfigured()) return notFound();
  return withErrorHandling(async () => {
    // A FULL read, never `listPlaylists` (it stops at 200): the file lists every playlist.
    const rows = await listPlaylistFeedRows();
    const { xml } = buildPlaylistsOpml(
      rows.map((p) => ({ feedUrl: communityFeedUrl(p.id), title: p.title })),
      // Always Buddy, the brand of the feed address, as each feed's <generator> is.
      { siteName: BRANDS.buddy.displayName, created: new Date() },
    );
    // The CDN keeps the 200 under the feeds' tag, so the drop that every create, SAVE and
    // delete runs (lib/community/feed-cdn.ts) removes this list too.
    return new NextResponse(xml, { headers: COMMUNITY_OPML_HEADERS });
  }, 'could not build the playlist list');
}
