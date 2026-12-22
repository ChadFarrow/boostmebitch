import { NextResponse } from 'next/server';
import { NO_STORE, withErrorHandling } from '@/lib/api-handler';
import { demuAlbumKey } from '@/lib/demu-admin';
import { readDemuHidesForPage } from '@/lib/demu-hides-store';
import { mostFavoritedListed } from '@/lib/most-favorited';
import { getMostFavorited } from '@/lib/most-favorited-server';
import { musicMostFavorited } from '@/lib/most-favorited';
import { oneCopyOfEach } from '@/lib/one-copy';
import { rateLimit } from '@/lib/rate-limit';

// Podcasts › Most favorited and Music › Most favorited (lib/most-favorited-server.ts).
// Totals only: each row is a feed and how many named people favorite it, never who.
//
// A count is redone behind the answer when it is older than an hour, so the CDN may keep
// an answer for 10 minutes and serve it stale for an hour while the function refreshes.
// "Not counted yet" is a 503 with no-store: a CDN must never keep it.
//
// Chad's red X's from /admin's Top tab apply HERE, on each answer, never inside the count:
// an X'd show stays a candidate, so /admin still lists it and the X can come off. They are
// the DeMu list's album X's (`demu_hides`, one spam list), keyed as `demuAlbumKey` keys an
// album. Album X's only: a tag X needs a generator text, and a count has none. X's not read
// (the database failed, with no earlier copy on this instance): the lists go out without
// them and `no-store`, so no CDN keeps them, as `/api/demu` does.

export const dynamic = 'force-dynamic';
// A cold count reads 5 relays and 3 profile relays (8 s each at most) and Podcast Index.
export const maxDuration = 60;

export async function GET(req: Request) {
  const limited = rateLimit(req, 'most-favorited', 60);
  if (limited) return limited;
  return withErrorHandling(async () => {
    const [copy, { hides, known }] = await Promise.all([getMostFavorited(req), readDemuHidesForPage()]);
    if (!copy) return NextResponse.json({ error: 'not counted yet' }, { status: 503, headers: NO_STORE });
    const { podcasts, music } = mostFavoritedListed(copy, (r) => hides.albums.has(demuAlbumKey({ id: r.id, podcastGuid: r.guid })));
    // One row per album, after the X's, with the shown copy's own count: so the order is made
    // again. The page needs no URL.
    const one = await oneCopyOfEach(music);
    return NextResponse.json(
      { countedAt: copy.countedAt, podcasts, music: musicMostFavorited(one.rows).map(({ url: _url, ...row }) => row) },
      { headers: known && one.answered ? { 'Cache-Control': 'public, s-maxage=600, stale-while-revalidate=3600' } : NO_STORE },
    );
  }, 'most favorited failed');
}
