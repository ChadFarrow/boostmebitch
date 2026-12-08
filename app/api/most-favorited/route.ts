import { NextResponse } from 'next/server';
import { NO_STORE, withErrorHandling } from '@/lib/api-handler';
import { getMostFavorited } from '@/lib/most-favorited-server';
import { rateLimit } from '@/lib/rate-limit';

// Podcasts › Most favorited and Music › Most favorited (lib/most-favorited-server.ts).
// Totals only: each row is a feed and how many named people favorite it, never who.
//
// A count is redone behind the answer when it is older than an hour, so the CDN may keep
// an answer for 10 minutes and serve it stale for an hour while the function refreshes.
// "Not counted yet" is a 503 with no-store: a CDN must never keep it.

export const dynamic = 'force-dynamic';
// A cold count reads 5 relays and 3 profile relays (8 s each at most) and Podcast Index.
export const maxDuration = 60;

export async function GET(req: Request) {
  const limited = rateLimit(req, 'most-favorited', 60);
  if (limited) return limited;
  return withErrorHandling(async () => {
    const copy = await getMostFavorited(req);
    if (!copy) return NextResponse.json({ error: 'not counted yet' }, { status: 503, headers: NO_STORE });
    return NextResponse.json(
      { countedAt: copy.countedAt, podcasts: copy.podcasts, music: copy.music },
      { headers: { 'Cache-Control': 'public, s-maxage=600, stale-while-revalidate=3600' } },
    );
  }, 'most favorited failed');
}
