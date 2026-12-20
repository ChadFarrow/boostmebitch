import { NextResponse } from 'next/server';
import { withErrorHandling, requireJsonBody, readCappedRequestJson, NO_STORE } from '@/lib/api-handler';
import { rateLimit } from '@/lib/rate-limit';
import { CLIPS_ON } from '@/lib/clips-flag';
import { clipProblemLine, publicClip, validateClipPatch, MAX_CLIP_BODY_BYTES, CLIP_ID_RE } from '@/lib/community/clip-rules';
import { textHoldsSecret } from '@/lib/nostr/npub-input';
import { cleanText } from '@/lib/community/clean-text';
import { adminPubkeys } from '@/lib/community/auth';
import { authenticate, NOT_FOUND } from '@/lib/community/http';
import { communityStoreConfigured, isBanned } from '@/lib/community/store';
import { deleteClip, getClip, setClipHideName, updateClip } from '@/lib/community/clip-store';
import { dropClipCopies } from '@/lib/community/clip-cdn';

/** A request that still asks for link-only (a tab from before every clip was public). 410 with the
 *  line in `error`, no `problems`: a tab that old has no line for 'link-gone' and shows nothing for
 *  it, but it shows the `error` of a 403 or 410 as it is (clipErrorLine). */
const LINK_GONE = () => NextResponse.json({ error: clipProblemLine('link-gone') }, { status: 410 });
/** A save with no title (Chad, 2026-12-16: "for clips in alpha require a title"). 403 with the
 *  line in `error` and no `problems`, as LINK_GONE: a tab opened before the rule has no line for
 *  'title-empty' and would show a blank error, but it shows a 403's `error` as it is. */
const TITLE_NEEDED = () => NextResponse.json({ error: clipProblemLine('title-empty') }, { status: 403 });

// One clip: read (anyone; a 'link' row saved before every clip was public opens by its id too),
// SAVE (its owner), DELETE (its owner or an admin). docs/feeds.md, "Clips".

export const runtime = 'nodejs';

type Ctx = { params: Promise<{ id: string }> };

const NOT_CONFIGURED = () => NextResponse.json({ error: 'clips are not configured' }, { status: 503 });
const GONE = () => NextResponse.json({ error: 'deleted' }, { status: 410, headers: NO_STORE });
const FORBIDDEN = () => NextResponse.json({ error: 'Only the person who made this clip can change it.' }, { status: 403 });

export async function GET(req: Request, ctx: Ctx) {
  const limited = rateLimit(req, 'clips:read', 120);
  if (limited) return limited;
  if (!CLIPS_ON) return NOT_FOUND();
  return withErrorHandling(async () => {
    const { id } = await ctx.params;
    if (!CLIP_ID_RE.test(id)) return NOT_FOUND();
    if (!communityStoreConfigured()) return NOT_CONFIGURED();
    const clip = await getClip(id, { hideBanned: true });
    if (clip === null) return NOT_FOUND();
    if (clip === 'gone') return GONE();
    // A public read: a "hide my name" clip has no name and no owner key (publicClip).
    return NextResponse.json({ clip: publicClip(clip) }, { headers: NO_STORE });
  }, 'could not read the clip');
}

export async function PUT(req: Request, ctx: Ctx) {
  const limited = rateLimit(req, 'clips:write', 6);
  if (limited) return limited;
  if (!CLIPS_ON) return NOT_FOUND();
  const notJson = requireJsonBody(req);
  if (notJson) return notJson;
  return withErrorHandling(async () => {
    const { id } = await ctx.params;
    if (!CLIP_ID_RE.test(id)) return NOT_FOUND();
    if (!communityStoreConfigured()) return NOT_CONFIGURED();
    const parsed = await readCappedRequestJson(req, MAX_CLIP_BODY_BYTES);
    if (!parsed.ok) return parsed.response;
    const auth = await authenticate(req, parsed.body);
    if (!auth.ok) return auth.response;
    const cur = await getClip(id);
    if (cur === null) return NOT_FOUND();
    if (cur === 'gone') return GONE();
    if (cur.ownerPubkey !== auth.pubkey) return FORBIDDEN();
    if (await isBanned(auth.pubkey)) return NextResponse.json({ error: 'This account cannot save clips.' }, { status: 403 });
    const raw = (parsed.body && typeof parsed.body === 'object' ? parsed.body : {}) as { patch?: unknown; hideName?: unknown };
    // The "hide my name" switch alone (My clips): `{ hideName: true | false }` and no patch.
    // It changes nothing else, so a row saved before the title rule can still be switched.
    if (raw.patch === undefined && typeof raw.hideName === 'boolean') {
      const out = await setClipHideName(id, raw.hideName);
      if (!out) return GONE();
      await dropClipCopies();
      return NextResponse.json({ clip: out }, { headers: NO_STORE });
    }
    const v = validateClipPatch(raw.patch, cur.durationSec, textHoldsSecret);
    if (!v.ok && v.problems.includes('link-gone')) return LINK_GONE();
    if (!v.ok && v.problems.includes('title-empty')) return TITLE_NEEDED();
    if (!v.ok) return NextResponse.json({ error: 'not saved', problems: v.problems }, { status: 400 });
    const out = await updateClip(id, { ...v.patch, title: cleanText(v.patch.title), ownerName: cleanText(v.patch.ownerName) });
    if (!out) return GONE();
    await dropClipCopies();
    return NextResponse.json({ clip: out }, { headers: NO_STORE });
  }, 'could not save the clip');
}

export async function DELETE(req: Request, ctx: Ctx) {
  const limited = rateLimit(req, 'clips:delete', 20);
  if (limited) return limited;
  if (!CLIPS_ON) return NOT_FOUND();
  return withErrorHandling(async () => {
    const { id } = await ctx.params;
    if (!CLIP_ID_RE.test(id)) return NOT_FOUND();
    if (!communityStoreConfigured()) return NOT_CONFIGURED();
    const auth = await authenticate(req, null);
    if (!auth.ok) return auth.response;
    const cur = await getClip(id);
    if (cur === null) return NOT_FOUND();
    if (cur === 'gone') return GONE();
    const isOwner = cur.ownerPubkey === auth.pubkey;
    if (!isOwner && !adminPubkeys().has(auth.pubkey)) return FORBIDDEN();
    await deleteClip(id, isOwner ? 'owner' : auth.pubkey);
    await dropClipCopies();
    return NextResponse.json({ deleted: true }, { headers: NO_STORE });
  }, 'could not delete the clip');
}
