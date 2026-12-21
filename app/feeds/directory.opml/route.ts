import { NextResponse } from 'next/server';
import { rateLimit } from '@/lib/rate-limit';
import { COMMUNITY_FEED_ORIGIN, COMMUNITY_FEEDS_ON, communityFeedUrl } from '@/lib/curated-playlists';
import { communityStoreConfigured, listPlaylistFeedRows } from '@/lib/community/store';
import { foundDirectory, outsideDirectory } from '@/lib/community/directory';
import { authUrl } from '@/lib/community/http';
import { withErrorHandling } from '@/lib/api-handler';
import { communityDirectoryHeaders } from '@/lib/community/feed-cdn';
import { buildDirectoryOpml, foundGroupTitle, madeOnGroupTitle, OPML_DOCS_PATH } from '@/lib/opml';
import { groupFound } from '@/lib/util';
import { BRANDS } from '@/lib/brand';

export const runtime = 'nodejs';
// The outside half reads a few hundred feed heads on a cold build, inside its own 40 s
// budget (BUILD_BUDGET_MS in lib/community/directory.ts), so the store read has room.
export const maxDuration = 60;

// List B: /feeds/directory.opml, every playlist /playlists shows, one group per source
// (Chad, 2026-12-16; the address https://www.boostmebuddy.com/feeds/directory.opml is
// permanent): the playlists made here (the store, as list A), one group per app in
// COMMUNITY_PLAYLIST_APPS, the found playlists by the site they come from (only where a
// COMMUNITY_COLLECT_* switch is on), then each playlist of ChadF's publisher feed under
// "Curated music playlists". Nostr-only playlists have no feed, so no OPML file can list them.
// The same switch, rate limit and single address as list A.

// No Cache-Control on a 404: only a 200 is cached.
const notFound = () => new NextResponse('not found', {
  status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' },
});

export async function GET(req: Request) {
  // First line, as on every route: the limit holds whether the feature is on or off.
  const limited = rateLimit(req, 'community-directory-opml', 30);
  if (limited) return limited;
  if (!COMMUNITY_FEEDS_ON) return notFound();
  // One address, on COMMUNITY_FEED_ORIGIN, with no query, as list A: any other host and
  // any query answer 301 to the bare path there, before any read. A query is a separate
  // CDN key, so `?n=<random>` would read the store and every outside feed each time.
  const here = new URL(authUrl(req));
  if (here.origin !== new URL(COMMUNITY_FEED_ORIGIN).origin || new URL(req.url).search !== '') {
    return NextResponse.redirect(`${COMMUNITY_FEED_ORIGIN}${here.pathname}`, 301);
  }
  return withErrorHandling(async () => {
    // The outside half FIRST, the store after it, never both at once: a cold outside build
    // takes up to 40 s, and a write drops the CDN copy at once and again 5 s later. Rows
    // read before that wait could put a playlist deleted during it back on the CDN for an
    // hour. The store half is a FULL read (list A's), never cached here. A store error is
    // a 500, never a file that leaves this site's own playlists out.
    // The found half runs beside the outside half, in the same budget, and never throws.
    const finding = foundDirectory();
    const outside = await outsideDirectory();
    const found = await finding;
    const rows = communityStoreConfigured() ? await listPlaylistFeedRows() : [];
    // Always Buddy, the brand of the feed address, as list A and each feed's <generator>.
    const hosted = {
      title: madeOnGroupTitle(BRANDS.buddy.displayName),
      entries: rows.map((p) => ({ feedUrl: communityFeedUrl(p.id), title: p.title, guid: p.podcastGuid })),
    };
    // As the page: a found playlist that another group lists is left out, and the rest go
    // between the apps and the curated group, which is the last of the outside groups.
    const foundGroups = groupFound(
      found.rows.map(({ entry, from }) => ({ item: entry, from, url: entry.feedUrl, guid: entry.guid })),
      [hosted, ...outside.groups].flatMap((g) => g.entries).map((e) => ({ url: e.feedUrl, guid: e.guid })),
    ).map(({ from, items }) => ({ title: foundGroupTitle(from), entries: items }));
    const { xml } = buildDirectoryOpml(
      [hosted, ...outside.groups.slice(0, -1), ...foundGroups, ...outside.groups.slice(-1)],
      { siteName: BRANDS.buddy.displayName, created: new Date(), docs: `${COMMUNITY_FEED_ORIGIN}${OPML_DOCS_PATH}` },
    );
    return new NextResponse(xml, { headers: communityDirectoryHeaders(outside.degraded, found.keepSeconds) });
  }, 'could not build the playlist directory');
}
