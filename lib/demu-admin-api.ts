// SERVER-ONLY. The two red X lists of /admin over ONE set of X's: the DeMu tab
// (`/api/demu/admin`, the /demu roster) and the New music tab
// (`/api/new-music/admin`, the /music roster). Both save into `demu_hides`
// (lib/demu-hides-store.ts), and both `/api/demu` and `/api/new-music` apply every
// row of it (Chad, 2026-12-08: "Use the same spam list from the DeMu tab", then
// "a New music list in /admin, so you can red X spam there too"). So an X made on
// either tab hides the album on both pages; only the list it is picked from
// differs. No new table and no new column: the keys are the same keys.
//
// GET  the list. POST `{ kind: 'tag' | 'album', key, hidden }` saves one X or
//      takes it off, then answers the list as GET does, read again from the
//      database: the page draws only what was saved.
//
// Admin only, with the playlists admin's pattern (NIP-98 + ADMIN_NPUBS, 403, no
// store). It exists where /admin does (`adminPageOn`, lib/admin-gate.ts). The
// ORDER is the guard: rate limit, the gate, the signature, the admin check, and
// only then the roster, so an unsigned request never starts a Podcast Index
// rebuild. The generator text stays out of the public, CDN-cached lists.
//
// A hosting platform's tag group (every album on Wavlake, Fountain, Podhome or
// Epoch Radio; `demuPlatformGroups`) takes album X's only: the answer marks it
// `platform`, the page draws no tag box, and a tag X on it answers 400.
//
// `answered: false` is "the roster is not loaded yet", never "no albums": the
// section says so and offers TRY AGAIN. On a POST it carries `saved`, because an
// X goes on only after the roster answers, while taking one off does not wait.
import { NextResponse } from 'next/server';
import { withErrorHandling, readCappedRequestJson, requireJsonBody, NO_STORE } from '@/lib/api-handler';
import { rateLimit } from '@/lib/rate-limit';
import { adminPageOn } from '@/lib/admin-gate';
import { adminPubkeys } from '@/lib/community/auth';
import { authenticate, NOT_FOUND, NOT_CONFIGURED } from '@/lib/community/http';
import { communityStoreConfigured } from '@/lib/community/store';
import { DEMU_TEXT_MAX, demuAdminList, demuPlatformGroups, type DemuHideKind } from '@/lib/demu-admin';
import { demuHidesOf, demuTagGroupOf, readDemuHideRows, setDemuHide } from '@/lib/demu-hides-store';
import { DEMU_HIDE_AUTHORS, DEMU_HIDE_LIST } from '@/lib/demu-hide-list';

/** What a list is built from: the albums of its page's roster and their generator texts. */
export interface HidesAdminRoster {
  albums: readonly { id: number; title: string; author?: string; podcastGuid?: string; app?: string }[];
  /** PI id -> generator text. Never sent anywhere but this admin route. */
  texts: ReadonlyMap<number, string>;
  answered: boolean;
}

export interface HidesAdminSource {
  /** The rate-limit bucket: `<limitKey>` for a read, `<limitKey>:x` for a click. */
  limitKey: string;
  /** The list's name in a message: "That is not on the <name> list now." */
  name: string;
  /** The roster. Called only after the admin check. */
  roster: (req: Request) => Promise<HidesAdminRoster>;
}

const forbidden = () => NextResponse.json({ error: 'forbidden' }, { status: 403 });
const notLoaded = (saved?: boolean) =>
  NextResponse.json({ answered: false, groups: [], ...(saved === undefined ? {} : { saved }) }, { headers: NO_STORE });

/** The locked rows: lib/demu-hide-list.ts, which only a code change can alter. Both rosters drop them. */
const CODE_HIDDEN = {
  albums: DEMU_HIDE_LIST.map((h) => ({ title: h.title, reason: h.reason })),
  authors: [...DEMU_HIDE_AUTHORS],
};

const appsOf = (roster: HidesAdminRoster) => new Map(roster.albums.map((a) => [a.id, a.app]));

/** GET and POST for one list. Each route file keeps its own `runtime` and `maxDuration`. */
export function hidesAdminRoutes(source: HidesAdminSource) {
  /** The list as both methods answer it; `null` while the roster is not loaded. */
  async function adminAnswer(req: Request) {
    const [roster, rows] = await Promise.all([source.roster(req), readDemuHideRows()]);
    if (!roster.answered) return null;
    const list = demuAdminList(roster.albums, roster.texts, demuHidesOf(rows), demuTagGroupOf, rows);
    // A hosting platform's group draws no tag box (`demuPlatformGroups`).
    const platform = demuPlatformGroups(list.groups, appsOf(roster));
    const groups = list.groups.map((g) => (platform.has(g.key) ? { ...g, platform: true as const } : g));
    return { answered: true, ...list, groups, code: CODE_HIDDEN, store: communityStoreConfigured() };
  }

  async function GET(req: Request) {
    const limited = rateLimit(req, source.limitKey, 30);
    if (limited) return limited;
    if (!adminPageOn()) return NOT_FOUND();
    return withErrorHandling(async () => {
      const auth = await authenticate(req, null);
      if (!auth.ok) return auth.response;
      if (!adminPubkeys().has(auth.pubkey)) return forbidden();
      const answer = await adminAnswer(req);
      return answer ? NextResponse.json(answer, { headers: NO_STORE }) : notLoaded();
    }, `could not read the ${source.name} list`);
  }

  async function POST(req: Request) {
    // One request per click, so more than the read's limit.
    const limited = rateLimit(req, `${source.limitKey}:x`, 60);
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
        // An X goes only on a tag or an album THIS list carries now: the key and
        // the label come from the server's own data, never from the request.
        const roster = await source.roster(req);
        if (!roster.answered) return notLoaded(false);
        const live = demuAdminList(roster.albums, roster.texts, { tags: new Set(), albums: new Set() }, demuTagGroupOf);
        const label = kind === 'tag'
          ? live.groups.find((g) => g.key && g.key === key)?.label
          : live.groups.flatMap((g) => g.albums).find((a) => a.key === key)?.title;
        if (label === undefined) {
          return NextResponse.json({ error: `That is not on the ${source.name} list now.` }, { status: 404 });
        }
        // A whole hosting platform is not spam: its albums take album X's only.
        if (kind === 'tag' && demuPlatformGroups(live.groups, appsOf(roster)).has(key)) {
          return NextResponse.json({ error: 'A hosting platform takes album X\'s only.' }, { status: 400 });
        }
        await setDemuHide(kind, key, true, label, auth.pubkey);
      } else {
        // Taking an X off needs only its key: the X may have been made on the
        // other tab, from an album this list does not carry.
        await setDemuHide(kind, key, false, '', auth.pubkey);
      }
      const answer = await adminAnswer(req);
      return answer ? NextResponse.json(answer, { headers: NO_STORE }) : notLoaded(true);
    }, 'could not save the X');
  }

  return { GET, POST };
}
