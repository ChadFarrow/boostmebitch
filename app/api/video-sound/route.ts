import { NextResponse } from 'next/server';
import { rateLimit } from '@/lib/rate-limit';
import { safeFetch } from '@/lib/safe-fetch';
import { readBytesUpTo } from '@/lib/capped-body';
import { readVideoSounds } from '@/lib/mp4-sound';
import { BRAND } from '@/lib/brand';

/**
 * GET /api/video-sound?url=<video file> → `{ sounds }`: the kinds of sound in the file
 * (`["mp4a.6B"]` is MP3), `[]` for a video with no sound track, or null for NOT KNOWN.
 *
 * WHY. Apple cannot play MP3 sound inside an MP4: the picture runs in silence with no error
 * (Homegrown Hits 164, Chad, 2026-12-24). The start of the file says which sound it is, and
 * the browser says if it can play that kind, so the app knows it before play
 * (`components/player/video-sound.ts`). The page cannot read the file itself: most hosts send
 * no CORS headers.
 *
 * At most 8 reads of 32 KB (a redirect of the host comes on top of each) and 6 seconds in all (`lib/mp4-sound.ts`), each through
 * `safeFetch`, because `url` is feed data. Every failure is null and says nothing more, for
 * the reason `/api/audio-probe` gives.
 */
export const runtime = 'nodejs';

const MAX_URL_LEN = 2048;
const TIME_MS = 6_000;

export async function GET(req: Request) {
  const limited = rateLimit(req, 'video-sound', 60);
  if (limited) return limited;

  const url = new URL(req.url).searchParams.get('url')?.trim() ?? '';
  if (!url || url.length > MAX_URL_LEN || !/^https?:\/\//i.test(url)) {
    return NextResponse.json({ error: 'bad url' }, { status: 400 });
  }
  const signal = AbortSignal.timeout(TIME_MS);
  const sounds = await readVideoSounds(
    (from, to) => safeFetch(url, {
      // `identity`: a packed answer has other bytes at these places.
      headers: { range: `bytes=${from}-${to}`, accept: 'video/*,*/*;q=0.5', 'accept-encoding': 'identity', 'User-Agent': BRAND.userAgent },
      signal,
    }),
    readBytesUpTo,
  );
  // Short: a host can put another file at the same address, as that show's did.
  return NextResponse.json({ sounds }, { headers: { 'cache-control': sounds ? 'public, max-age=60, s-maxage=300' : 'public, max-age=30, s-maxage=30' } });
}
