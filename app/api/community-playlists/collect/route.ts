import { NextResponse } from 'next/server';
import { withErrorHandling, readCappedRequestJson, requireJsonBody, NO_STORE } from '@/lib/api-handler';
import { rateLimit } from '@/lib/rate-limit';
import { adminPageOn } from '@/lib/admin-gate';
import { adminPubkeys } from '@/lib/community/auth';
import { authenticate, NOT_FOUND, NOT_CONFIGURED } from '@/lib/community/http';
import { communityStoreConfigured } from '@/lib/community/store';
import { collectAdminList, defaultCollectConfig } from '@/lib/community/collect';
import { setCollectDecision } from '@/lib/community/collect-decisions';
import { anyCollectOn, foundTabOn } from '@/lib/community/collect-rules';
import { IS_BETA } from '@/lib/beta';

// The Found tab of /admin (lib/community/collect.ts): every playlist the collector found
// that /admin can act on, with its state. A podping find shows only after a yes here; a
// no hides a find of any source.
//
// GET  the list. POST `{ feedUrl, decision: 'yes' | 'no' | null }` saves one word (null
//      takes it off), then answers the list as GET does, with the words read again.
//
// Admin only, with the DeMu admin's pattern (NIP-98 + ADMIN_NPUBS, 403, no store). It
// exists where /admin does (`adminPageOn`) AND a collect switch is on or this is beta
// (`foundTabOn`); else 404. With every switch off it asks no source (`collecting` false).
// A word goes only on a feed the list carries now: the URL, source and title come from
// the server's own scan, never from the request.

export const runtime = 'nodejs';
// A cold scan reads every source and up to 150 feeds within a 40 s budget.
export const maxDuration = 60;

const forbidden = () => NextResponse.json({ error: 'forbidden' }, { status: 403 });

async function answer() {
  const { finds, degraded } = await collectAdminList();
  return { finds, degraded, store: communityStoreConfigured(), collecting: anyCollectOn(defaultCollectConfig().switches) };
}

const on = () => adminPageOn() && foundTabOn(defaultCollectConfig().switches, IS_BETA);

export async function GET(req: Request) {
  const limited = rateLimit(req, 'collect:admin', 30);
  if (limited) return limited;
  if (!on()) return NOT_FOUND();
  return withErrorHandling(async () => {
    const auth = await authenticate(req, null);
    if (!auth.ok) return auth.response;
    if (!adminPubkeys().has(auth.pubkey)) return forbidden();
    return NextResponse.json(await answer(), { headers: NO_STORE });
  }, 'could not read the found playlists');
}

export async function POST(req: Request) {
  // One request per click, so more than the read's limit.
  const limited = rateLimit(req, 'collect:admin:word', 60);
  if (limited) return limited;
  if (!on()) return NOT_FOUND();
  const notJson = requireJsonBody(req);
  if (notJson) return notJson;
  return withErrorHandling(async () => {
    const parsed = await readCappedRequestJson(req, 4 * 1024);
    if (!parsed.ok) return parsed.response;
    const auth = await authenticate(req, parsed.body);
    if (!auth.ok) return auth.response;
    if (!adminPubkeys().has(auth.pubkey)) return forbidden();
    if (!communityStoreConfigured()) return NOT_CONFIGURED();
    const b = (parsed.body && typeof parsed.body === 'object' ? parsed.body : {}) as { feedUrl?: unknown; decision?: unknown };
    const decision = b.decision === 'yes' || b.decision === 'no' ? b.decision : b.decision === null ? null : undefined;
    if (typeof b.feedUrl !== 'string' || b.feedUrl.length > 2048 || decision === undefined) {
      return NextResponse.json({ error: 'invalid word' }, { status: 400 });
    }
    const find = (await collectAdminList()).finds.find((f) => f.feedUrl === b.feedUrl);
    if (!find) return NextResponse.json({ error: 'That feed is not on the found list now.' }, { status: 404 });
    await setCollectDecision({ feedUrl: find.feedUrl, source: find.source, title: find.title, foundAt: find.foundAt, feedGuid: find.feedGuid }, decision, auth.pubkey);
    return NextResponse.json(await answer(), { headers: NO_STORE });
  }, 'could not save the word');
}
