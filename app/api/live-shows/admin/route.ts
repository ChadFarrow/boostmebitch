import { randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';
import { withErrorHandling, readCappedRequestJson, requireJsonBody, NO_STORE } from '@/lib/api-handler';
import { requireAdmin } from '@/lib/admin-request';
import { NOT_CONFIGURED } from '@/lib/community/http';
import { communityStoreConfigured } from '@/lib/community/store';
import { MAX_OWN_STATIONS, readStationInput, START_STATIONS, stationNameOf, streamKey, type OwnStation } from '@/lib/live-stations';
import { publishStations, readStationsNow, removeOwnStation, saveOwnStation, saveStationDecision } from '@/lib/live-stations-store';
import { textHoldsSecret } from '@/lib/nostr/npub-input';
import { getPodcast } from '@/lib/pi';
import { rateLimit } from '@/lib/rate-limit';
import { assertResolvedHostSafe, assertSafeFetchUrl } from '@/lib/safe-fetch';
import { httpUrl } from '@/lib/util';

// One change to the 24/7 tab of /live, from /admin's Stations section. The list itself is
// `GET /api/live-shows?stations=all`, because only that route reads the feeds.
//
//   { action: 'save', id?, name, url, image, pinned, feedId }   add an entry, or change `id`
//   { action: 'remove', id }                                    take an entry out
//   { action: 'feed', key, hidden, title }                      hide or show a feed's station
//
// Each answers his list and his choices as the database holds them after the change.
//
// A SHOW IS ONLY AN ID HERE. Its feed address comes from Podcast Index, and who gets a boost
// from that feed: nothing in this body can name a payee.

export const runtime = 'nodejs';

const no = (error: string, status = 400) => NextResponse.json({ error }, { status });

/** The show behind an id, as an entry keeps it; null when Podcast Index has none. */
async function showOf(feedId: number): Promise<OwnStation['feed'] | null> {
  const p = await getPodcast(feedId);
  const url = httpUrl(p?.url);
  if (!p || !url) return null;
  return { id: feedId, url, guid: p.podcastGuid, title: p.title, image: httpUrl(p.image) ?? httpUrl(p.artwork) ?? undefined };
}

/** Why a visitor could not reach this address, or null. */
async function hostProblem(url: string, what: string): Promise<string | null> {
  try {
    await assertResolvedHostSafe(new URL(url).hostname);
    return null;
  } catch (e) {
    // A failed lookup carries its DNS error; a private address has none (lib/safe-fetch.ts).
    return e instanceof Error && e.cause === undefined
      ? `The ${what} is on a private network. Visitors cannot reach it.`
      : `No server was found for the ${what}. Look for a typing error.`;
  }
}

export async function POST(req: Request) {
  const limited = rateLimit(req, 'live-shows:admin', 60);
  if (limited) return limited;
  const notJson = requireJsonBody(req);
  if (notJson) return notJson;
  return withErrorHandling(async () => {
    const parsed = await readCappedRequestJson(req, 8 * 1024);
    if (!parsed.ok) return parsed.response;
    const admin = await requireAdmin(req, parsed.body);
    if (!admin.ok) return admin.response;
    if (!communityStoreConfigured()) return NOT_CONFIGURED();
    const b = (typeof parsed.body === 'object' && parsed.body !== null ? parsed.body : {}) as Record<string, unknown>;

    if (b.action === 'feed') {
      if (typeof b.key !== 'string' || !/^\d+\|\S*$/.test(b.key) || b.key.length > 600 || typeof b.hidden !== 'boolean') return no('That station is not valid.');
      await saveStationDecision(b.key, { hidden: b.hidden, title: typeof b.title === 'string' ? b.title.slice(0, 200) : '' }, admin.pubkey);
    } else if (b.action === 'save' || b.action === 'remove') {
      const { own } = await readStationsNow();
      const before = b.id === undefined ? undefined : own.find((s) => s.id === b.id);
      if (!before && (b.id !== undefined || b.action === 'remove')) return no('That station is not in the list now. Press LOAD AGAIN.', 404);
      if (b.action === 'remove') {
        await removeOwnStation(before!.id, START_STATIONS.some((s) => s.id === before!.id), admin.pubkey);
      } else {
        // These go onto a public page.
        if ([b.name, b.url, b.image].some((v) => typeof v === 'string' && textHoldsSecret(v))) return no('A box holds a secret key. Nothing was saved.');
        const input = readStationInput(b, assertSafeFetchUrl);
        if ('error' in input) return no(input.error);
        const twin = own.find((s) => s !== before && streamKey(s.url) === streamKey(input.url));
        if (twin) return no(`"${twin.name}" has this stream address already.`, 409);
        if (!before && own.length >= MAX_OWN_STATIONS) return no(`The list is full: ${MAX_OWN_STATIONS} stations.`);
        const problem = (input.url === before?.url ? null : await hostProblem(input.url, 'stream address'))
          ?? (!input.image || input.image === before?.image ? null : await hostProblem(input.image, 'picture address'));
        if (problem) return no(problem);
        const feed = input.feedId === undefined ? undefined : before?.feed?.id === input.feedId ? before.feed : await showOf(input.feedId);
        if (feed === null) return no('Podcast Index has no feed for that show.');
        await saveOwnStation({
          id: before?.id ?? randomUUID(), name: input.name ?? stationNameOf(feed?.title ?? 'Station'), url: input.url,
          image: input.image, pinned: input.pinned || undefined, feed,
        }, admin.pubkey);
      }
    } else return no('That action is not known.');

    const { own, decisions } = await publishStations();
    return NextResponse.json({ own, decisions: [...decisions] }, { headers: NO_STORE });
  }, 'could not save the station');
}
