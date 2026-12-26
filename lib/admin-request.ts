import { NextResponse } from 'next/server';
import { adminPageOn } from './admin-gate';
import { adminPubkeys } from './community/auth';
import { authenticate, NOT_FOUND } from './community/http';

/**
 * SERVER-ONLY. The check of an admin route, in its fixed order: /admin exists on this deploy
 * (404), the NIP-98 signature (401), and ADMIN_NPUBS names the signer (403). Call it after the
 * rate limit and before any work.
 */
export async function requireAdmin(
  req: Request,
  body: unknown | null,
): Promise<{ ok: true; pubkey: string } | { ok: false; response: NextResponse }> {
  if (!adminPageOn()) return { ok: false, response: NOT_FOUND() };
  const auth = await authenticate(req, body);
  if (!auth.ok) return auth;
  if (adminPubkeys().has(auth.pubkey)) return auth;
  return { ok: false, response: NextResponse.json({ error: 'forbidden' }, { status: 403 }) };
}
