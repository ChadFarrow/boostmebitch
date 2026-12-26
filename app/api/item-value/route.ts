import { NextResponse } from 'next/server';
import { getItemPaymentFromRss, getPodcast, getPodcastByGuid } from '@/lib/pi';
import { withErrorHandling, NO_STORE } from '@/lib/api-handler';
import { rateLimit } from '@/lib/rate-limit';
import { LATE_FIX_CACHE, readWindowsKey, windowsKey } from '@/lib/util';

// Who one item pays, read from its parent feed when somebody plays it or presses
// BOOST. Every row a route built without reading that feed reads as not read
// (`valueNotRead`, lib/util.ts): a playlist row, a stored copy, a favorite.
//
// Podcast Index is the DIRECTORY here, turning a guid or an id into a feed URL. It
// never supplies the payee. The route takes no URL, so a caller cannot aim
// `safeFetch` at anything Podcast Index does not list.
//
// A feed that did not answer is `{ read: false }`, and `no-store`, so the listener's
// next press reaches the host again.
//
// With `w` it is also how a page finds a LATE CORRECTION (docs/feeds.md): `w` names the song
// windows that the page holds. An answer that agrees is shared for 4 minutes; one that
// differs comes from a read of the feed made now, and is never kept, so no old copy can take
// a correction back. `fresh=1` reads the feed now and is never kept either: a page asks so
// when two copies in its hands disagree.

const ITEM_VALUE_CACHE = 'public, max-age=60, s-maxage=300, stale-while-revalidate=600';

export async function GET(req: Request) {
  const limited = rateLimit(req, 'item-value', 120);
  if (limited) return limited;
  const { searchParams } = new URL(req.url);
  const feedGuid = searchParams.get('feedGuid')?.trim();
  const feedIdParam = searchParams.get('feedId')?.trim();
  const itemGuid = searchParams.get('itemGuid')?.trim();
  const feedId = feedIdParam && /^[1-9][0-9]{0,15}$/.test(feedIdParam) ? Number(feedIdParam) : 0;
  if (!itemGuid || (!feedGuid && !feedId)) {
    return NextResponse.json({ error: 'missing itemGuid, or feedGuid / feedId' }, { status: 400 });
  }
  if (feedGuid && feedGuid.length > 120) return NextResponse.json({ error: 'invalid feedGuid' }, { status: 400 });
  if (itemGuid.length > 2048) return NextResponse.json({ error: 'invalid itemGuid' }, { status: 400 });
  // No windows have this key, so with `fresh=1` every copy of the feed that is not new disagrees.
  const asked = searchParams.get('fresh') === '1' ? 'fresh' : readWindowsKey(searchParams.get('w'));
  return withErrorHandling(async () => {
    const podcast = feedGuid ? await getPodcastByGuid(feedGuid) : await getPodcast(feedId);
    if (!podcast?.url) return NextResponse.json({ error: 'not found' }, { status: 404 });
    const payment = await getItemPaymentFromRss(podcast.url, itemGuid, asked);
    const keep = asked === null ? ITEM_VALUE_CACHE : LATE_FIX_CACHE;
    const agrees = payment.read && !payment.unproven && (asked === null || windowsKey(payment.valueTimeSplits) === asked);
    return NextResponse.json(payment, { headers: agrees ? { 'Cache-Control': keep } : NO_STORE });
  }, 'item value lookup failed');
}
