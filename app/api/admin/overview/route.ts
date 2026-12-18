import { NextResponse } from 'next/server';
import { withErrorHandling, NO_STORE } from '@/lib/api-handler';
import { rateLimit } from '@/lib/rate-limit';
import { adminPageOn } from '@/lib/admin-gate';
import { adminPubkeys } from '@/lib/community/auth';
import { authenticate, NOT_FOUND } from '@/lib/community/http';
import { adminOverview } from '@/lib/admin-overview';

// The dashboard's first page (lib/admin-overview.ts): the counts that need Chad and the
// switches of this site. Admin only, with the guard of every admin route: it exists
// where /admin does (`adminPageOn`, else 404), then NIP-98 (401), then ADMIN_NPUBS (403).

export const runtime = 'nodejs';
// The Podcast Index half asks for the unlisted playlists (6 s budget, `adminPiStates`).
export const maxDuration = 30;

export async function GET(req: Request) {
  const limited = rateLimit(req, 'admin:overview', 30);
  if (limited) return limited;
  if (!adminPageOn()) return NOT_FOUND();
  return withErrorHandling(async () => {
    const auth = await authenticate(req, null);
    if (!auth.ok) return auth.response;
    if (!adminPubkeys().has(auth.pubkey)) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
    return NextResponse.json(await adminOverview(), { headers: NO_STORE });
  }, 'could not read the overview');
}
