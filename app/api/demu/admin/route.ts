import { NextResponse } from 'next/server';
import { getDemuGeneratorTexts, getDemuRoster } from '@/lib/pi';
import { withErrorHandling, readCappedRequestJson, requireJsonBody, NO_STORE } from '@/lib/api-handler';
import { rateLimit } from '@/lib/rate-limit';
import { adminPageOn } from '@/lib/admin-gate';
import { adminPubkeys } from '@/lib/community/auth';
import { authenticate, NOT_FOUND, NOT_CONFIGURED } from '@/lib/community/http';
import { communityStoreConfigured } from '@/lib/community/store';
import { DEMU_TEXT_MAX, demuAdminList, type DemuHideKind } from '@/lib/demu-admin';
import { demuHidesOf, demuTagGroupOf, readDemuHideRows, setDemuHide } from '@/lib/demu-hides-store';
import { DEMU_HIDE_AUTHORS, DEMU_HIDE_LIST } from '@/lib/demu-hide-list';

// The DeMu section of /admin (lib/demu-admin.ts): every generator tag on the
// /demu roster, grouped, each album under its tag, with Chad's red X's.
//
// GET  the list. POST `{ kind: 'tag' | 'album', key, hidden }` saves one X or
//      takes it off, then answers the list as GET does, read again from the
//      database: the page draws only what was saved.
//
// Admin only, with the playlists admin's pattern (NIP-98 + ADMIN_NPUBS, 403, no
// store). It exists where /admin does (`adminPageOn`, lib/admin-gate.ts): the
// playlists switch is on, or an admin is named. So production, with the switch
// off and ADMIN_NPUBS set, has it; a deploy with neither answers 404. The
// generator text stays out of the public, CDN-cached `/api/demu`.
//
// `answered: false` is "the roster is not loaded yet", never "no albums": the
// section says so and offers TRY AGAIN. On a POST it carries `saved`, because an
// X goes on only after the roster answers, while taking one off does not wait.

export const runtime = 'nodejs';
// A cold roster waits up to 8 s, then one PI music-list read (~1.7 s), then the database.
export const maxDuration = 30;

const forbidden = () => NextResponse.json({ error: 'forbidden' }, { status: 403 });
const notLoaded = (saved?: boolean) =>
  NextResponse.json({ answered: false, groups: [], ...(saved === undefined ? {} : { saved }) }, { headers: NO_STORE });

/** The locked rows: lib/demu-hide-list.ts, which only a code change can alter. */
const CODE_HIDDEN = {
  albums: DEMU_HIDE_LIST.map((h) => ({ title: h.title, reason: h.reason })),
  authors: [...DEMU_HIDE_AUTHORS],
};

/** The list as both methods answer it; `null` while the roster is not loaded. */
async function adminAnswer() {
  const [roster, texts, rows] = await Promise.all([getDemuRoster(), getDemuGeneratorTexts(), readDemuHideRows()]);
  if (!roster.answered) return null;
  const list = demuAdminList(roster.albums, texts, demuHidesOf(rows), demuTagGroupOf, rows);
  return { answered: true, ...list, code: CODE_HIDDEN, store: communityStoreConfigured() };
}

export async function GET(req: Request) {
  const limited = rateLimit(req, 'demu:admin', 30);
  if (limited) return limited;
  if (!adminPageOn()) return NOT_FOUND();
  return withErrorHandling(async () => {
    const auth = await authenticate(req, null);
    if (!auth.ok) return auth.response;
    if (!adminPubkeys().has(auth.pubkey)) return forbidden();
    const answer = await adminAnswer();
    return answer ? NextResponse.json(answer, { headers: NO_STORE }) : notLoaded();
  }, 'could not read the DeMu generators');
}

export async function POST(req: Request) {
  // One request per click, so more than the read's limit.
  const limited = rateLimit(req, 'demu:admin:x', 60);
  if (limited) return limited;
  if (!adminPageOn()) return NOT_FOUND();
  const notJson = requireJsonBody(req);
  if (notJson) return notJson;
  return withErrorHandling(async () => {
    const parsed = await readCappedRequestJson(req, 4 * 1024);
    if (!parsed.ok) return parsed.response;
    const auth = await authenticate(req, parsed.body);
    if (!auth.ok) return auth.response;
    if (!adminPubkeys().has(auth.pubkey)) return forbidden();
    if (!communityStoreConfigured()) return NOT_CONFIGURED();

    const b = (parsed.body && typeof parsed.body === 'object' ? parsed.body : {}) as
      { kind?: unknown; key?: unknown; hidden?: unknown };
    const kind: DemuHideKind | null = b.kind === 'tag' || b.kind === 'album' ? b.kind : null;
    const key = typeof b.key === 'string' ? b.key : '';
    if (!kind || !key || key.length > DEMU_TEXT_MAX || typeof b.hidden !== 'boolean') {
      return NextResponse.json({ error: 'invalid X' }, { status: 400 });
    }

    if (b.hidden) {
      // An X goes only on a tag or an album the list carries now: the key and the
      // label come from the server's own data, never from the request.
      const [roster, texts] = await Promise.all([getDemuRoster(), getDemuGeneratorTexts()]);
      if (!roster.answered) return notLoaded(false);
      const live = demuAdminList(roster.albums, texts, { tags: new Set(), albums: new Set() }, demuTagGroupOf);
      const label = kind === 'tag'
        ? live.groups.find((g) => g.key && g.key === key)?.label
        : live.groups.flatMap((g) => g.albums).find((a) => a.key === key)?.title;
      if (label === undefined) {
        return NextResponse.json({ error: 'That is not on the DeMu list now.' }, { status: 404 });
      }
      await setDemuHide(kind, key, true, label, auth.pubkey);
    } else {
      await setDemuHide(kind, key, false, '', auth.pubkey);
    }
    const answer = await adminAnswer();
    return answer ? NextResponse.json(answer, { headers: NO_STORE }) : notLoaded(true);
  }, 'could not save the X');
}
