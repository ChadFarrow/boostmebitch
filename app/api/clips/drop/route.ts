import { NextResponse } from 'next/server';
import { NO_STORE } from '@/lib/api-handler';
import { rateLimit } from '@/lib/rate-limit';
import { CLIPS_ON } from '@/lib/clips-flag';
import { dropClipCopiesHere } from '@/lib/community/clip-cdn';
import { NOT_FOUND } from '@/lib/community/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// POST /api/clips/drop: drop this deploy's CDN copies of the public clip lists and the clips
// feed (lib/community/clip-cdn.ts). A clip write on another deploy calls it.
//
// OPEN ON PURPOSE, as /api/community-feeds/drop is: it takes no input and reads nothing, and
// its only effect is that the next read of each list comes from the database.
export async function POST(req: Request) {
  const limited = rateLimit(req, 'clips:drop', 30);
  if (limited) return limited;
  if (!CLIPS_ON) return NOT_FOUND();
  if ((await dropClipCopiesHere()) === 'failed') {
    return NextResponse.json({ error: 'drop failed' }, { status: 502, headers: NO_STORE });
  }
  return new NextResponse(null, { status: 204, headers: NO_STORE });
}
