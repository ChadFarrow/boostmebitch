import { NextResponse } from 'next/server';
import { withErrorHandling } from '@/lib/api-handler';
import { rateLimit } from '@/lib/rate-limit';
import { NOT_FOUND } from '@/lib/community/http';
import { anyCollectOn, collectSwitches } from '@/lib/community/collect-rules';
import { DEGRADED_MS, FRESH_MS, publicCollectionRows } from '@/lib/community/collected-public';

// The collected playlists for /playlists (lib/community/collected-public.ts): the ones on
// an allowed site, and the ones with Chad's yes. It takes no input. With every
// COMMUNITY_COLLECT_* switch off it is a 404 and asks nothing; the page does not call it.

export const runtime = 'nodejs';
// A cold instance waits for one whole run of the sources (40 s), then resolves the rows.
export const maxDuration = 60;

const copy = (ms: number) => ({ 'Cache-Control': `public, max-age=60, s-maxage=${ms / 1000}, stale-while-revalidate=60` });

export async function GET(req: Request) {
  const limited = rateLimit(req, 'collected-playlists', 30);
  if (limited) return limited;
  if (!anyCollectOn(collectSwitches(process.env))) return NOT_FOUND();
  return withErrorHandling(async () => {
    const a = await publicCollectionRows();
    const short = a.degraded || a.couldNotAskPi || a.rows.length < a.listed;
    return NextResponse.json(a, { headers: copy(short ? DEGRADED_MS : FRESH_MS) });
  }, 'could not read the collected playlists');
}
