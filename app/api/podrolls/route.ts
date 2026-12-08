import { NextResponse } from 'next/server';
import { withErrorHandling } from '@/lib/api-handler';
import { rateLimit } from '@/lib/rate-limit';
import { isFeedGuid } from '@/lib/podroll-recs';
import { MAX_PODROLL_GUIDS, readPodrolls } from '@/lib/podroll-server';

// Podcasts › Recommended (lib/podroll-server.ts): the podroll of each asked show,
// `{ podrolls: { [guid]: PodrollItem[] | null } }`. `null` is "could not read",
// never "no podroll" — the client keeps an old entry for it and asks again.
//
// GUIDS ONLY, never a feed address: the address comes from Podcast Index, so the
// route cannot be aimed. A GUID is a UUID, so a comma never splits one.
//
// Sized against a real list: the client sends MAX_PODROLL_GUIDS shows a request,
// so 30 a minute is 600 shows a minute, a first visit for nearly any list; a
// longer list finishes on the next visit (the client keeps what it read).

export const dynamic = 'force-dynamic';
// 20 shows, 6 at a time, 8 s each at most, after one Podcast Index batch.
export const maxDuration = 60;

export async function GET(req: Request) {
  const limited = rateLimit(req, 'podrolls', 30);
  if (limited) return limited;

  const raw = new URL(req.url).searchParams.get('guids')?.trim() ?? '';
  const guids = [...new Set(raw.split(',').map((g) => g.trim().toLowerCase()).filter(isFeedGuid))].slice(0, MAX_PODROLL_GUIDS);
  if (!guids.length) return NextResponse.json({ error: 'no valid guids' }, { status: 400 });

  return withErrorHandling(async () => {
    const podrolls = await readPodrolls(guids);
    // An answer with an unread show is kept a minute only, so a retry soon after
    // a timeout reads the feed again; a full answer is kept an hour.
    //
    // NO `stale-while-revalidate`: the BROWSER honours it too (s-maxage is for the
    // CDN only), and with it Chrome answered the next day's refresh from its own
    // day-old copy and re-asked behind it (measured in `e2e:recommended` section
    // 4). The daily refresh must reach at least the CDN.
    const unread = Object.values(podrolls).some((v) => v === null);
    return NextResponse.json(
      { podrolls },
      { headers: { 'Cache-Control': unread ? 'public, s-maxage=60' : 'public, s-maxage=3600' } },
    );
  }, 'podroll read failed');
}
