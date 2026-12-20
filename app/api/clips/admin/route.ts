import { NextResponse } from 'next/server';
import { nip19 } from 'nostr-tools';
import { withErrorHandling, requireJsonBody, readCappedRequestJson, NO_STORE } from '@/lib/api-handler';
import { rateLimit } from '@/lib/rate-limit';
import { CLIPS_ON } from '@/lib/clips-flag';
import { CLIP_ID_RE } from '@/lib/community/clip-rules';
import { adminPubkeys } from '@/lib/community/auth';
import { authenticate, NOT_FOUND } from '@/lib/community/http';
import { banPubkey, communityStoreConfigured, unbanPubkey } from '@/lib/community/store';
import { adminListClips, deleteClip, deleteClipsByOwner } from '@/lib/community/clip-store';
import { dropClipCopies } from '@/lib/community/clip-cdn';

// /admin › Clips (docs/feeds.md, "Clips"). Alpha only, like every clip route: 404 unless
// NEXT_PUBLIC_CLIPS=on. Every request is NIP-98 signed by a pubkey in ADMIN_NPUBS. The ban
// list is the community one (`community_bans`): a ban here also stops the maker's NEW
// playlists (published ones stay up), and a ban in /admin › Playlists hides their clips.

export const runtime = 'nodejs';

const NOT_CONFIGURED = () => NextResponse.json({ error: 'clips are not configured' }, { status: 503 });
const forbidden = () => NextResponse.json({ error: 'forbidden' }, { status: 403 });

/** A pubkey given as 64 hex characters or as an npub; null when it is neither. */
function pubkeyOf(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  if (/^[0-9a-f]{64}$/.test(raw)) return raw;
  try {
    const d = nip19.decode(raw);
    return d.type === 'npub' ? d.data : null;
  } catch {
    return null;
  }
}

/** Every live clip (a banned owner's too), newest first; each says if its owner is banned. */
export async function GET(req: Request) {
  const limited = rateLimit(req, 'clips:admin', 30);
  if (limited) return limited;
  if (!CLIPS_ON) return NOT_FOUND();
  return withErrorHandling(async () => {
    if (!communityStoreConfigured()) return NOT_CONFIGURED();
    const auth = await authenticate(req, null);
    if (!auth.ok) return auth.response;
    if (!adminPubkeys().has(auth.pubkey)) return forbidden();
    return NextResponse.json({ clips: await adminListClips(200) }, { headers: NO_STORE });
  }, 'could not read the admin list');
}

/** `{ action: 'delete', id }`, `{ action: 'ban', pubkey, deleteAll? }` or `{ action: 'unban', pubkey }`. */
export async function POST(req: Request) {
  const limited = rateLimit(req, 'clips:admin', 30);
  if (limited) return limited;
  if (!CLIPS_ON) return NOT_FOUND();
  const notJson = requireJsonBody(req);
  if (notJson) return notJson;
  return withErrorHandling(async () => {
    if (!communityStoreConfigured()) return NOT_CONFIGURED();
    const parsed = await readCappedRequestJson(req, 4 * 1024);
    if (!parsed.ok) return parsed.response;
    const auth = await authenticate(req, parsed.body);
    if (!auth.ok) return auth.response;
    if (!adminPubkeys().has(auth.pubkey)) return forbidden();
    const b = (parsed.body && typeof parsed.body === 'object' ? parsed.body : {}) as
      { action?: unknown; pubkey?: unknown; id?: unknown; deleteAll?: unknown };
    if (b.action === 'delete') {
      if (typeof b.id !== 'string' || !CLIP_ID_RE.test(b.id)) return NextResponse.json({ error: 'invalid id' }, { status: 400 });
      const done = await deleteClip(b.id, auth.pubkey);
      await dropClipCopies();
      return NextResponse.json({ ok: true, deleted: done ? 1 : 0 }, { headers: NO_STORE });
    }
    if (b.action === 'ban' || b.action === 'unban') {
      const pubkey = pubkeyOf(b.pubkey);
      if (!pubkey) return NextResponse.json({ error: 'invalid pubkey' }, { status: 400 });
      if (b.action === 'unban') {
        await unbanPubkey(pubkey);
        await dropClipCopies();
        return NextResponse.json({ ok: true }, { headers: NO_STORE });
      }
      await banPubkey(pubkey, auth.pubkey);
      const deleted = b.deleteAll === true ? await deleteClipsByOwner(pubkey, auth.pubkey) : 0;
      await dropClipCopies();
      return NextResponse.json({ ok: true, deleted }, { headers: NO_STORE });
    }
    return NextResponse.json({ error: 'invalid action' }, { status: 400 });
  }, 'could not run the admin action');
}
