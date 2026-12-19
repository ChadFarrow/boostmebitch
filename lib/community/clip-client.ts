// BROWSER-ONLY. The clip sheet's, the clip page's and the CLIPS tab's way to the clip API
// (app/api/clips). Writes are NIP-98 signed through the same `signedFetch` the playlist
// maker uses: the signed-in account, or the guest key when `o.signer` is `guestSigner`.
import { getToken } from 'nostr-tools/nip98';
import { activeNostr } from '@/lib/nostr/signer';
import {
  signedFetch, withSignTimeout, NoSignerError, SignTimeoutError, SignFailedError, type SignOptions,
} from './client';
import { clipProblemLine, type ClipDraft, type ClipPatch, type ClipProblem, type StoredClip } from './clip-rules';

export const CLIPS_PATH = '/api/clips';

/** A refused write, with the server's problem codes when it named them. */
export class ClipRequestError extends Error {
  constructor(public readonly status: number, message: string, public readonly problems: ClipProblem[] = []) {
    super(message);
    this.name = 'ClipRequestError';
  }
}

async function answer<T>(res: Response): Promise<T> {
  const body = (await res.json().catch(() => null)) as (T & { error?: string; problems?: ClipProblem[] }) | null;
  if (!res.ok) {
    const problems = Array.isArray(body?.problems) ? body.problems : [];
    throw new ClipRequestError(res.status, typeof body?.error === 'string' ? body.error : `HTTP ${res.status}`, problems);
  }
  return body as T;
}

export async function publishClip(draft: ClipDraft, o?: SignOptions): Promise<{ id: string; url: string; clip: StoredClip }> {
  return answer(await signedFetch(CLIPS_PATH, 'POST', { draft }, o));
}

export async function saveClip(id: string, patch: ClipPatch, o?: SignOptions): Promise<StoredClip> {
  return (await answer<{ clip: StoredClip }>(await signedFetch(`${CLIPS_PATH}/${id}`, 'PUT', { patch }, o))).clip;
}

/** The owner's "hide my name" switch alone (`PUT { hideName }`): no other field changes. */
export async function setClipNameHidden(id: string, hide: boolean, o?: SignOptions): Promise<StoredClip> {
  return (await answer<{ clip: StoredClip }>(await signedFetch(`${CLIPS_PATH}/${id}`, 'PUT', { hideName: hide }, o))).clip;
}

export async function deleteOwnClip(id: string, o?: SignOptions): Promise<void> {
  await answer(await signedFetch(`${CLIPS_PATH}/${id}`, 'DELETE', undefined, o));
}

/** How long after this tab saved or deleted a clip its episode and show lists skip the CDN
 *  copy: the write's own drop may be lost (lib/community/clip-cdn.ts), and a tab must never
 *  show a clip it just deleted. LONGER than the copy's whole life (`CLIP_LIST_HEADERS`: 15 minutes
 *  plus a 60 s stale tail), or a deleted clip comes back in its owner's own tab for the gap. */
const FRESH_MS = 20 * 60_000;
let freshUntil = 0;
/** This tab changed a clip: read the cached lists fresh for a while, so its own change shows. */
export function markClipsChanged(): void {
  freshUntil = Date.now() + FRESH_MS;
}

/** Public clips of one episode (`itemGuid`), one show (`feedGuid`), or Home's five newest (`home`, cached as the episode and show lists). `null` = could not ask. */
export async function fetchClips(q: { itemGuid: string } | { feedGuid: string } | { home: true }): Promise<StoredClip[] | null> {
  const fresh = Date.now() < freshUntil ? `&fresh=${Date.now()}` : '';
  const qs = 'home' in q ? `recent=1&home=1${fresh}`
    : 'itemGuid' in q ? `item=${encodeURIComponent(q.itemGuid)}${fresh}` : `feed=${encodeURIComponent(q.feedGuid)}${fresh}`;
  try {
    const res = await fetch(`${CLIPS_PATH}?${qs}`, { cache: 'no-store' });
    if (!res.ok) return null;
    const body = (await res.json()) as { clips?: StoredClip[] };
    return Array.isArray(body.clips) ? body.clips : null;
  } catch {
    return null;
  }
}

/** One page of every public clip, newest first; `before` is the last clip the reader holds.
 *  `more`: there is a page after this one. `null` = could not ask. */
export async function fetchRecentClips(before?: string): Promise<{ clips: StoredClip[]; more: boolean } | null> {
  const qs = `recent=1${before ? `&before=${before}` : ''}${Date.now() < freshUntil ? `&fresh=${Date.now()}` : ''}`;
  try {
    const res = await fetch(`${CLIPS_PATH}?${qs}`, { cache: 'no-store' });
    if (!res.ok) return null;
    const body = (await res.json()) as { clips?: StoredClip[]; more?: boolean };
    return Array.isArray(body.clips) ? { clips: body.clips, more: body.more === true } : null;
  } catch {
    return null;
  }
}

/** One clip; `'gone'` for a deleted one, `null` for unknown or unreachable. */
export async function fetchClip(id: string): Promise<StoredClip | 'gone' | null> {
  try {
    const res = await fetch(`${CLIPS_PATH}/${encodeURIComponent(id)}`, { cache: 'no-store' });
    if (res.status === 410) return 'gone';
    if (!res.ok) return null;
    return ((await res.json()) as { clip?: StoredClip }).clip ?? null;
  } catch {
    return null;
  }
}

/**
 * Every clip of the signer. A signed GET: the NIP-98 token names the
 * URL WITHOUT its query string (the server compares `authUrl`, which drops it), so this
 * signs the bare path and sends `?mine=1` beside it — `signedFetch` signs the full path.
 */
export async function fetchMyClips(o?: SignOptions): Promise<StoredClip[]> {
  const nostr = o?.signer ?? activeNostr();
  if (!nostr) throw new NoSignerError();
  const base = `${location.origin}${CLIPS_PATH}`;
  const token = await withSignTimeout(getToken(base, 'GET', (e) => nostr.signEvent(e), true), o);
  const res = await fetch(`${base}?mine=1`, { headers: { Authorization: token }, cache: 'no-store' });
  return (await answer<{ clips: StoredClip[] }>(res)).clips ?? [];
}

/** One short line for a failed clip request. */
export function clipErrorLine(e: unknown): string {
  if (e instanceof NoSignerError) return 'Sign in, or save without Nostr, to save a clip.';
  if (e instanceof SignTimeoutError) return 'The signer did not answer. Try again.';
  if (e instanceof SignFailedError) return 'The signer did not sign. Try again.';
  if (e instanceof ClipRequestError) {
    if (e.problems.length) return clipProblemLine(e.problems[0]);
    if (e.status === 429) return 'Too many saves just now. Wait a minute and try again.';
    if (e.status === 503) return 'Saving clips is off on this site for now.';
    if (e.status === 403 || e.status === 410) return e.message;
    return 'The clip could not be saved. Try again.';
  }
  return 'The clip could not be saved. Check the connection and try again.';
}
