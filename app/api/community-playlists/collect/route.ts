import { NextResponse } from 'next/server';
import { withErrorHandling, readCappedRequestJson, requireJsonBody, NO_STORE } from '@/lib/api-handler';
import { rateLimit } from '@/lib/rate-limit';
import { adminPageOn } from '@/lib/admin-gate';
import { adminPubkeys } from '@/lib/community/auth';
import { authenticate, NOT_FOUND, NOT_CONFIGURED } from '@/lib/community/http';
import { communityStoreConfigured } from '@/lib/community/store';
import { collectAdminList, defaultCollectConfig } from '@/lib/community/collect';
import { checkLists, type SavedList } from '@/lib/community/collect-lists';
import { listCounts, listReadAt, type CheckedSite } from '@/lib/community/collect-list-rules';
import { dropPublicCollection } from '@/lib/community/collected-public';
import { addAllowedSite, readCollectDecisions, removeAllowedSite, setCollectDecision } from '@/lib/community/collect-decisions';
import { ALLOWED_SITES_MAX, allowedSiteProblem, anyCollectOn, foundTabOn, parseAllowedSite } from '@/lib/community/collect-rules';
import { IS_BETA } from '@/lib/beta';

// The Found playlists of /admin (lib/community/collect.ts): every playlist the collector
// found that /admin can act on, with its state, and the allowed sites. A find shows after
// a yes here or on an allowed site; a no hides it whatever the site.
//
// GET  the list. POST one choice, then the list as GET answers it, read again:
//      `{ feedUrl, decision: 'yes' | 'no' | null }` saves one word (null takes it off);
//      `{ addSite, wholeHost? }` allows a site. With no path it lets in everybody who can
//      publish on that host, so it needs `wholeHost: true`, else a 409;
//      `{ removeSite }` takes a site off;
//      `{ check: true }` reads the lists of the other sites now, each at most once in 10
//      minutes, and later after each failure (`listReadAt`).
//
// THE ONLY PLACE THAT ASKS A SITE FOR ITS LIST: that press, and a GET when a site's daily
// look is due. No visitor's request does (lib/community/collect-lists.ts).
//
// Admin only, with the DeMu admin's pattern (NIP-98 + ADMIN_NPUBS, 403, no store). It
// exists where /admin does (`adminPageOn`) AND a collect switch is on or this is beta
// (`foundTabOn`); else 404. With every switch off it asks no source (`collecting` false).
// A word goes only on a feed the list carries now: the URL, source and title come from
// the server's own scan, never from the request. So does the Nostr pointer that a yes is
// tied to: when its maker deletes it, the yes ends (409 on a word for such a row).

export const runtime = 'nodejs';
// A check of the sites, or a cold scan of the other sources, has a budget of about 40 s.
export const maxDuration = 60;

const forbidden = () => NextResponse.json({ error: 'forbidden' }, { status: 403 });

/** The line of each site for /admin. */
function siteLines(saved: readonly SavedList[]): CheckedSite[] {
  return defaultCollectConfig().lists.map(({ app }) => {
    const row = saved.find((l) => l.app === app);
    return {
      app, okAt: row?.okAt ?? null, failed: !!row && row.fails > 0, pressAt: listReadAt(row, true),
      counts: row?.okAt ? listCounts(row.finds, row.listed, row.noFeed) : null,
    };
  });
}

/** Reads the sites that may be read now, when the list source is on. */
async function check(pressed: boolean) {
  const { switches, lists } = defaultCollectConfig();
  if (!switches.lists || !communityStoreConfigured()) return;
  const yes = (await readCollectDecisions()).filter((d) => d.decision === 'yes');
  if (await checkLists(lists, { pressed, approved: new Set(yes.map((d) => d.feedUrl)) })) dropPublicCollection();
}

async function answer() {
  const { finds, sites, lists, degraded } = await collectAdminList();
  return { finds, sites, checked: defaultCollectConfig().switches.lists ? siteLines(lists) : [], degraded, store: communityStoreConfigured(), collecting: anyCollectOn(defaultCollectConfig().switches) };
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
    await check(false);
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
    const b = (parsed.body && typeof parsed.body === 'object' ? parsed.body : {}) as {
      feedUrl?: unknown; decision?: unknown; addSite?: unknown; removeSite?: unknown; wholeHost?: unknown; check?: unknown;
    };
    if (b.check === true) {
      await check(true);
      return NextResponse.json(await answer(), { headers: NO_STORE });
    }
    if (b.addSite !== undefined || b.removeSite !== undefined) {
      const parsedSite = parseAllowedSite(b.addSite ?? b.removeSite);
      if ('error' in parsedSite) return NextResponse.json({ error: parsedSite.error }, { status: 400 });
      const { site } = parsedSite;
      const why = b.addSite === undefined ? null : allowedSiteProblem(site);
      if (why) return NextResponse.json({ error: why }, { status: 400 });
      if (b.addSite === undefined) await removeAllowedSite(site);
      else if (!site.path && b.wholeHost !== true) {
        return NextResponse.json({ error: 'That entry has no path, so it lets in every playlist on the site. Add a path.' }, { status: 409 });
      } else if (!(await addAllowedSite(site, auth.pubkey))) {
        return NextResponse.json({ error: `The list is full (${ALLOWED_SITES_MAX}). Remove a site first.` }, { status: 409 });
      }
      dropPublicCollection();
      return NextResponse.json(await answer(), { headers: NO_STORE });
    }
    const decision = b.decision === 'yes' || b.decision === 'no' ? b.decision : b.decision === null ? null : undefined;
    if (typeof b.feedUrl !== 'string' || b.feedUrl.length > 2048 || decision === undefined) {
      return NextResponse.json({ error: 'invalid word' }, { status: 400 });
    }
    const find = (await collectAdminList()).finds.find((f) => f.feedUrl === b.feedUrl);
    if (!find) return NextResponse.json({ error: 'That feed is not on the found list now. Press LOAD AGAIN.' }, { status: 404 });
    if (find.state === 'withdrawn') {
      return NextResponse.json({ error: 'Its maker deleted it on Nostr. It can show again after the maker announces it again.' }, { status: 409 });
    }
    await setCollectDecision({ feedUrl: find.feedUrl, source: find.source, title: find.title, foundAt: find.foundAt, feedGuid: find.feedGuid, pointer: find.pointer }, decision, auth.pubkey);
    dropPublicCollection();
    return NextResponse.json(await answer(), { headers: NO_STORE });
  }, 'could not save the choice');
}
