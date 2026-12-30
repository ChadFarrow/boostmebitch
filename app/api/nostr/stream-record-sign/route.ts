import { NextResponse } from 'next/server';
import { finalizeEvent } from 'nostr-tools/pure';
import { withErrorHandling, readCappedRequestJson, requireJsonBody, NO_STORE } from '@/lib/api-handler';
import { rateLimit } from '@/lib/rate-limit';
import { IS_ALPHA } from '@/lib/beta';
import { BRAND } from '@/lib/brand';
import { communityStoreConfigured, findPlaylistByGuid } from '@/lib/community/store';
import { COMMUNITY_FEED_ORIGIN } from '@/lib/curated-playlists';
import { siteSecretKey } from '@/lib/nostr/site-key';
import { quietRecord, readSiteRecordAsk, siteRecordFacts, type PublicPlaces } from '@/lib/nostr/quiet-record';
import { getEpisodeByGuid, getPodcastByGuid } from '@/lib/pi';
import { landingUrl, playsAsTracks, streamSentence } from '@/lib/util';

// The third signer for the SITE's Nostr identity: the public record (kind 3369) of a streamed
// payment whose listener chose "Anonymous". ALPHA ONLY, so no other deploy has it.
//
// NO PROOF OF PAYMENT. The site signs a boost note only with a paid stamp (site-sign). A record
// comes with every streamed payment, and those must not change, so it has none: anyone can ask
// for a false one. What bounds it (docs/security.md, "The record that the site signs"):
//   - The caller sends guids, sats, an action and a time. Each title comes from Podcast Index or
//     from our own playlists, and the event is written here.
//   - A feed that Podcast Index does not hold gets none, so a private feed is never named.
//   - A limit on the sats, on the age, and on the requests.
// ALPHA SIGNS WITH THE KEY OF THE MAIN SITE, so a false one stands under that account for good.
// Chad is asked again about the missing proof before this leaves alpha.

const MAX_REQUEST_BYTES = 8 * 1024;

const PLACES: PublicPlaces = {
  feed: async (guid) => {
    const p = await getPodcastByGuid(guid);
    // The one that was asked for, and not another one that the look-up fell back to.
    if (!p?.podcastGuid || !(p.id > 0) || p.podcastGuid.toLowerCase() !== guid.toLowerCase()) return null;
    return { guid: p.podcastGuid, title: p.title, artist: playsAsTracks(p) ? p.author ?? undefined : undefined };
  },
  item: async (feed, guid) => {
    const e = await getEpisodeByGuid(feed, guid);
    return e && e.guid === guid ? { title: e.title } : null;
  },
  playlist: async (guid) => {
    const own = communityStoreConfigured() ? await findPlaylistByGuid(guid) : null;
    return own && { guid, title: own.title };
  },
};

export async function POST(req: Request) {
  if (!IS_ALPHA) return NextResponse.json({ error: 'not found' }, { status: 404 });
  // 60 for all callers together: a relay that gets a flood under the site's key can refuse that key.
  const limited = rateLimit(req, 'stream-record-sign', 20, 60);
  if (limited) return limited;
  const notJson = requireJsonBody(req);
  if (notJson) return notJson;
  const sk = siteSecretKey();
  if (!sk) return NextResponse.json({ error: 'site Nostr identity not configured' }, { status: 503 });
  return withErrorHandling(async () => {
    const read = await readCappedRequestJson(req, MAX_REQUEST_BYTES);
    if (!read.ok) return read.response;
    const ask = readSiteRecordAsk(read.body, Math.floor(Date.now() / 1000));
    if (!ask) return NextResponse.json({ error: 'bad record' }, { status: 400 });
    const facts = await siteRecordFacts(ask, BRAND.wireName, PLACES);
    const template = facts && quietRecord(
      facts, (feed, item, hosted) => landingUrl(hosted ? COMMUNITY_FEED_ORIGIN : BRAND.origin, feed, item), streamSentence,
    );
    if (!template) return NextResponse.json({ error: 'not a public feed' }, { status: 404 });
    return NextResponse.json({ event: finalizeEvent(template, sk) }, { headers: NO_STORE });
  }, 'stream-record-sign failed');
}
