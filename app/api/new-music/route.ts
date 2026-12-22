// GET /api/new-music — the New music list (Chad, 2026-12-08): every music feed
// in Podcast Index with a value block, from every host, newest first, without
// DeMu's spam. `getNewMusicRoster` (lib/pi.ts) builds it; this route applies the
// SAME red X's as /api/demu (Chad: "Use the same spam list from the DeMu tab"),
// so an X in /admin hides an album on both pages. Design:
// docs/superpowers/specs/2026-12-08-music-podcasts-tabs-design.md.

import { NextResponse } from 'next/server';
import { getNewMusicRoster } from '@/lib/pi';
import { withErrorHandling, NO_STORE } from '@/lib/api-handler';
import { rateLimit } from '@/lib/rate-limit';
import { applyDemuHides } from '@/lib/demu-admin';
import { demuTagGroupOf, readDemuHidesForPage } from '@/lib/demu-hides-store';
import { oneCopyOfEach } from '@/lib/one-copy';

// Five minutes at the CDN and in the browser, as /api/demu; a day of stale while
// a rebuild runs (the server keeps a list for a day, `NEW_MUSIC_KEEP_MS`).
const NEW_MUSIC_CACHE = {
  'Cache-Control': 'public, max-age=300, s-maxage=300, stale-while-revalidate=86400',
};

// A cold rebuild reads ~28 MB from Podcast Index and asks the value questions.
export const maxDuration = 60;

export async function GET(req: Request) {
  const limited = rateLimit(req, 'new-music', 30);
  if (limited) return limited;
  return withErrorHandling(async () => {
    const [{ hides, known }, { texts, ...roster }] = await Promise.all([readDemuHidesForPage(), getNewMusicRoster()]);
    // Not loaded, or the X's not read: never cached, so neither outlives the outage.
    if (!roster.answered) return NextResponse.json(roster, { headers: NO_STORE });
    const tagOf = new Map<string, string>();
    const albums = applyDemuHides(roster.albums, hides, (id) => {
      const text = texts.get(id);
      if (text === undefined) return undefined;
      let key = tagOf.get(text);
      if (key === undefined) tagOf.set(text, (key = demuTagGroupOf(text).key));
      return key;
    });
    // After the X's: an X'd copy must not take the place of the one that is left.
    const one = await oneCopyOfEach(albums);
    return NextResponse.json({ ...roster, albums: one.rows }, { headers: known && one.answered ? NEW_MUSIC_CACHE : NO_STORE });
  }, 'new music failed');
}
