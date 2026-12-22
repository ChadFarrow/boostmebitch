// GET /api/new-music — the New music list (Chad, 2026-12-08): every music feed
// in Podcast Index with a value block, from every host, newest first, without
// DeMu's spam. `getNewMusicRoster` (lib/pi.ts) builds it; this route applies the
// SAME red X's as /api/demu (Chad: "Use the same spam list from the DeMu tab"),
// so an X in /admin hides an album on both pages. Design:
// docs/superpowers/specs/2026-12-08-music-podcasts-tabs-design.md.

import { NextResponse } from 'next/server';
import { getNewMusicRoster, NEW_MUSIC_CDN_TAG } from '@/lib/pi';
import { withErrorHandling, NO_STORE } from '@/lib/api-handler';
import { rateLimit } from '@/lib/rate-limit';
import { applyDemuHides } from '@/lib/demu-admin';
import { demuTagGroupOf, readDemuHidesForPage } from '@/lib/demu-hides-store';

// Five minutes at the CDN and in the browser, as /api/demu; a day of stale while the
// CDN asks again. The tag is how a rebuild that changes the list drops the CDN's copy.
const NEW_MUSIC_CACHE = {
  'Cache-Control': 'public, max-age=300, s-maxage=300, stale-while-revalidate=86400',
  'Vercel-Cache-Tag': NEW_MUSIC_CDN_TAG,
};

// A list another deploy built, from the saved copy, with the rebuild running behind it
// (`DEMU_CACHE_OLD_DEPLOY` in app/api/demu/route.ts says why).
const NEW_MUSIC_CACHE_OLD_DEPLOY = {
  ...NEW_MUSIC_CACHE,
  'Cache-Control': 'public, max-age=0, s-maxage=15, stale-while-revalidate=86400',
};

// A rebuild reads ~28 MB from Podcast Index and asks the value questions. It runs in
// `after()`, inside the same limit; a request waits for it only with no list anywhere.
export const maxDuration = 60;

export async function GET(req: Request) {
  const limited = rateLimit(req, 'new-music', 30);
  if (limited) return limited;
  return withErrorHandling(async () => {
    // The X's go on HERE, on each answer, never into the saved list: a copy brings back
    // no album that Chad hid, and an X that comes off needs no rebuild.
    const [{ hides, known }, { texts, thisDeploy, ...roster }] = await Promise.all([readDemuHidesForPage(), getNewMusicRoster(req)]);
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
    return NextResponse.json({ ...roster, albums }, { headers: !known ? NO_STORE : thisDeploy ? NEW_MUSIC_CACHE : NEW_MUSIC_CACHE_OLD_DEPLOY });
  }, 'new music failed');
}
