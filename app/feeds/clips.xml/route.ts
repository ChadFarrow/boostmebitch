import { NextResponse } from 'next/server';
import { nip19 } from 'nostr-tools';
import { withErrorHandling } from '@/lib/api-handler';
import { BRANDS } from '@/lib/brand';
import { CLIP_LINK_ORIGIN, CLIPS_FEED_URL, CLIPS_PAGE_URL, clipPublicUrl } from '@/lib/clip-links';
import { CLIPS_ON } from '@/lib/clips-flag';
import { CLIPS_FEED_HEADERS } from '@/lib/community/clip-cdn';
import { clipFeedEntry, publicClip } from '@/lib/community/clip-rules';
import { listClipFeedRows } from '@/lib/community/clip-store';
import { buildClipsFeedXml, communityFeedGuid } from '@/lib/community/feed-doc';
import { authUrl } from '@/lib/community/http';
import { communityStoreConfigured } from '@/lib/community/store';
import { OPML_DOCS_PATH } from '@/lib/opml';
import { rateLimit } from '@/lib/rate-limit';

export const runtime = 'nodejs';
// With no read of the request a build would bake one answer in.
export const dynamic = 'force-dynamic';

// GET /feeds/clips.xml: every public listener clip as one RSS feed, for podcast apps and
// other sites (Chad, 2026-12-19). The document and its tags: `buildClipsFeedXml`. THE ADDRESS
// IS PERMANENT: https://www.boostmebuddy.com/feeds/clips.xml, the Buddy origin from both sites
// (Chad's link rule, lib/clip-links.ts), and every address inside the document is there too.

// No Cache-Control on a 404: only a 200 is cached.
const notFound = () => new NextResponse('not found', {
  status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' },
});

export async function GET(req: Request) {
  const limited = rateLimit(req, 'clips-feed', 60);
  if (limited) return limited;
  if (!CLIPS_ON) return notFound();
  // One address, with no query (a query is a separate CDN key, so `?n=<random>` would read the
  // table every time). In production any other host moves to the Buddy address for good. A test
  // deploy (alpha) answers itself: Buddy has no clips while the switch is on alpha only.
  const here = new URL(authUrl(req));
  if (process.env.VERCEL_ENV === 'production' && here.origin !== CLIP_LINK_ORIGIN) {
    return NextResponse.redirect(CLIPS_FEED_URL, 301);
  }
  if (new URL(req.url).search !== '') return NextResponse.redirect(`${here.origin}${here.pathname}`, 301);
  if (!communityStoreConfigured()) return notFound();
  return withErrorHandling(async () => {
    // `publicClip` FIRST: a "hide my name" clip has no name and no key in the feed either.
    const entries = (await listClipFeedRows()).map((c) => clipFeedEntry(publicClip(c), nip19.npubEncode));
    const buddy = BRANDS.buddy;
    const xml = buildClipsFeedXml(entries, {
      feedUrl: CLIPS_FEED_URL,
      pageUrl: CLIPS_PAGE_URL,
      podcastGuid: communityFeedGuid(CLIPS_FEED_URL),
      imageUrl: `${buddy.origin}${buddy.iconDir}/icon-512.png`,
      siteName: buddy.displayName,
      generator: `${buddy.displayName} (${buddy.origin})`,
      docs: `${CLIP_LINK_ORIGIN}${OPML_DOCS_PATH}`,
      builtAt: new Date(),
      clipUrl: clipPublicUrl,
    });
    return new NextResponse(xml, { headers: CLIPS_FEED_HEADERS });
  }, 'could not build the clips feed');
}
