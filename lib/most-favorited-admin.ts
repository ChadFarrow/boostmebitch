// SERVER-ONLY. /admin's Top tab: Chad's red X's on Podcasts › Top and Music › Top
// (`/api/most-favorited/admin`). Chad, Q40 (2026-12-08): "the red-X hide list (like
// DeMu /admin) comes in a later PR".
//
// ONE spam list. An X here is an ALBUM row of `demu_hides` (lib/demu-hides-store.ts),
// keyed as `demuAlbumKey` keys an album, so no new table, column or key: an album X'd
// here also leaves /demu and /music, and an album X'd on the DeMu or New music tab
// also leaves Music › Top. `/api/most-favorited` applies them at each answer
// (`mostFavoritedListed`). A Top row has no generator text, so it takes no tag X.
//
// GET  the list: every candidate, with its X, whether Top lists it now, and its count
//      (a TOTAL, never who). A tie that makes Top list no show still lists the tie, so
//      the spam show in it can be X'd. POST `{ key, hidden }` saves one X or takes it off,
//      then answers the list as GET does, read again from the database: the page draws
//      only what was saved.
//
// The guard ORDER is the DeMu lists' (lib/demu-admin-api.ts): rate limit, the gate
// (`adminPageOn`), the NIP-98 signature, the admin check, and only then the count, so
// an unsigned request never starts a relay count. An X goes only on a row the count
// carries now, and its key and label come from the server's own copy, never from the
// request; taking one off needs only the key.
//
// `answered: false` is "not counted yet", never "nobody favorites anything".
import { NextResponse } from 'next/server';
import { withErrorHandling, readCappedRequestJson, requireJsonBody, NO_STORE } from '@/lib/api-handler';
import { rateLimit } from '@/lib/rate-limit';
import { adminPageOn } from '@/lib/admin-gate';
import { adminPubkeys } from '@/lib/community/auth';
import { authenticate, NOT_FOUND, NOT_CONFIGURED } from '@/lib/community/http';
import { communityStoreConfigured } from '@/lib/community/store';
import { DEMU_TEXT_MAX, demuAlbumKey, demuPlainText } from '@/lib/demu-admin';
import { demuHidesOf, readDemuHideRows, setDemuHide } from '@/lib/demu-hides-store';
import { mostFavoritedAdminList, type MostFavoritedRow } from '@/lib/most-favorited';
import { getMostFavorited } from '@/lib/most-favorited-server';

const LIMIT_KEY = 'most-favorited:admin';

/** The key a Top row's X is saved under: the DeMu album key of its feed. */
const keyOf = (r: MostFavoritedRow) => demuAlbumKey({ id: r.id, podcastGuid: r.guid });

const forbidden = () => NextResponse.json({ error: 'forbidden' }, { status: 403 });
const notCounted = (saved?: boolean) =>
  NextResponse.json({ answered: false, ...(saved === undefined ? {} : { saved }) }, { headers: NO_STORE });

/** The list as both methods answer it; `null` while nothing is counted yet. */
async function adminAnswer(req: Request) {
  const [copy, rows] = await Promise.all([getMostFavorited(req), readDemuHideRows()]);
  if (!copy) return null;
  const lists = mostFavoritedAdminList(copy, keyOf, demuHidesOf(rows).albums);
  // The admin rows need no art: the title, the author, the count and the X. The text is
  // Podcast Index's, so it is cleaned as the DeMu tabs clean theirs (`demuPlainText`):
  // a direction mark in an author name would turn "N people · hidden" around.
  const slim = (list: typeof lists.podcasts) =>
    list.map(({ key, hidden, listed, id, title, author, count }) => {
      const by = demuPlainText(author);
      return { key, hidden, listed, id, title: demuPlainText(title), ...(by ? { author: by } : {}), count };
    });
  return {
    answered: true,
    countedAt: copy.countedAt,
    podcasts: slim(lists.podcasts),
    music: slim(lists.music),
    shown: lists.shown,
    hidden: lists.hidden,
    store: communityStoreConfigured(),
  };
}

export async function mostFavoritedAdminGET(req: Request) {
  const limited = rateLimit(req, LIMIT_KEY, 30);
  if (limited) return limited;
  if (!adminPageOn()) return NOT_FOUND();
  return withErrorHandling(async () => {
    const auth = await authenticate(req, null);
    if (!auth.ok) return auth.response;
    if (!adminPubkeys().has(auth.pubkey)) return forbidden();
    const answer = await adminAnswer(req);
    return answer ? NextResponse.json(answer, { headers: NO_STORE }) : notCounted();
  }, 'could not read the Top list');
}

export async function mostFavoritedAdminPOST(req: Request) {
  // One request per click, so more than the read's limit.
  const limited = rateLimit(req, `${LIMIT_KEY}:x`, 60);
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

    const b = (parsed.body && typeof parsed.body === 'object' ? parsed.body : {}) as { key?: unknown; hidden?: unknown };
    const key = typeof b.key === 'string' ? b.key : '';
    if (!key || key.length > DEMU_TEXT_MAX || typeof b.hidden !== 'boolean') {
      return NextResponse.json({ error: 'invalid X' }, { status: 400 });
    }

    if (b.hidden) {
      // An X goes only on a row THIS count carries now: the key and the label come
      // from the server's own copy, never from the request.
      const copy = await getMostFavorited(req);
      if (!copy) return notCounted(false);
      const row = [...(copy.podcastCandidates ?? copy.podcasts), ...copy.music].find((r) => keyOf(r) === key);
      if (!row) return NextResponse.json({ error: 'That is not on the Top list now.' }, { status: 404 });
      await setDemuHide('album', key, true, demuPlainText(row.title), auth.pubkey);
    } else {
      // Taking an X off needs only its key: it may have been made on another tab.
      await setDemuHide('album', key, false, '', auth.pubkey);
    }
    const answer = await adminAnswer(req);
    return answer ? NextResponse.json(answer, { headers: NO_STORE }) : notCounted(true);
  }, 'could not save the X');
}
