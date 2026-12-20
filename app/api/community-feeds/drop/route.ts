import { NextResponse } from 'next/server';
import { rateLimit } from '@/lib/rate-limit';
import { NO_STORE } from '@/lib/api-handler';
import { COMMUNITY_FEEDS_ON } from '@/lib/curated-playlists';
import { COMMUNITY_FEEDS_CDN_TAG } from '@/lib/community/feed-cdn';
import { runAfter, vercelRuntime } from '@/lib/vercel-runtime';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// POST /api/community-feeds/drop: drop this deploy's CDN copy of every community feed
// (lib/community/feed-cdn.ts). Every playlist write calls it on the feed origin before it
// announces itself, from whichever deploy the write ran on.
//
// OPEN ON PURPOSE. It takes no input and reads nothing: the only effect is that the next
// read of each feed is built from the database, which is what EVERY read did before the
// copy existed. So it needs no secret (a secret would be a new variable on four deploys),
// and the per-IP limit bounds how often one caller can make the feeds read cold.
//
// TWICE. A read that fetched the row just BEFORE the write and reached the CDN just after
// the first drop would put the old feed back for a day. The second drop, a few seconds
// later, removes that copy; a read between the two already gets the new row.

/** The second drop, after any read that began before the write has finished. */
const SECOND_DROP_MS = 5_000;

export async function POST(req: Request) {
  const limited = rateLimit(req, 'community-feeds-drop', 30);
  if (limited) return limited;
  if (!COMMUNITY_FEEDS_ON) return NextResponse.json({ error: 'not found' }, { status: 404, headers: NO_STORE });
  const rt = vercelRuntime(true);
  const first = await rt.dropCdn(COMMUNITY_FEEDS_CDN_TAG);
  if (first === 'failed') return NextResponse.json({ error: 'drop failed' }, { status: 502, headers: NO_STORE });
  // 'off' (no CDN here: a local server) is success: there is no copy to drop.
  console.log('[community-feed] CDN copy dropped:', first);
  runAfter(async () => {
    await new Promise((resolve) => setTimeout(resolve, SECOND_DROP_MS));
    await rt.dropCdn(COMMUNITY_FEEDS_CDN_TAG);
  });
  return new NextResponse(null, { status: 204, headers: NO_STORE });
}
