import { NextResponse } from 'next/server';
import { getDemuGeneratorTexts, getDemuRoster } from '@/lib/pi';
import { withErrorHandling, NO_STORE } from '@/lib/api-handler';
import { rateLimit } from '@/lib/rate-limit';
import { COMMUNITY_PLAYLISTS_ON } from '@/lib/curated-playlists';
import { adminPubkeys } from '@/lib/community/auth';
import { authenticate, NOT_FOUND } from '@/lib/community/http';
import { demuCheckGroups } from '@/lib/demu-admin';
import { demuGenMark } from '@/lib/demu-generators';

// The DeMu section of /admin: the albums on /demu whose generator text no line
// in lib/demu-generators.ts names yet, grouped by that text (lib/demu-admin.ts).
// Admin only, with the playlists admin's pattern (NIP-98 + ADMIN_NPUBS, 403, no
// store) and behind the same switch, because /admin exists only where the
// playlists feature is on. It needs no database. The text stays out of the
// public, CDN-cached `/api/demu`.
//
// `answered: false` is "the roster is not loaded yet", never "no albums": the
// section says so and offers TRY AGAIN.

export const runtime = 'nodejs';
// A cold roster waits up to 8 s, then one PI music-list read (~1.7 s).
export const maxDuration = 30;

const forbidden = () => NextResponse.json({ error: 'forbidden' }, { status: 403 });

export async function GET(req: Request) {
  const limited = rateLimit(req, 'demu:admin', 30);
  if (limited) return limited;
  if (!COMMUNITY_PLAYLISTS_ON) return NOT_FOUND();
  return withErrorHandling(async () => {
    const auth = await authenticate(req, null);
    if (!auth.ok) return auth.response;
    if (!adminPubkeys().has(auth.pubkey)) return forbidden();
    const roster = await getDemuRoster();
    if (!roster.answered) return NextResponse.json({ answered: false, groups: [] }, { headers: NO_STORE });
    const groups = demuCheckGroups(roster.albums, await getDemuGeneratorTexts(), demuGenMark);
    return NextResponse.json({ answered: true, groups }, { headers: NO_STORE });
  }, 'could not read the DeMu generators');
}
