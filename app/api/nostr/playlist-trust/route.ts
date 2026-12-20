import { NextResponse } from 'next/server';
import { withErrorHandling, NO_STORE } from '@/lib/api-handler';
import { rateLimit } from '@/lib/rate-limit';
import { NOSTR_PLAYLIST_POINTERS_ON } from '@/lib/nostr-playlists-flag';
import { readableFeedUrl, trustPlaylistPointer } from '@/lib/playlist-trust';

export const runtime = 'nodejs';

/**
 * The kind 32333 trust rule for one POINTER (PC20-Nostr `pc20-playlists.md`,
 * "Trust"): does the feed at `url` name `pubkey` in its channel's
 * `<podcast:txt purpose="npub|nostr">`, carry `<podcast:guid>` `guid`, and say
 * `musicL`? The browser asks here because it cannot read another origin's feed;
 * the answer is `{ verdict }`, one of `trusted`, `refused`, `deleted` (a 410
 * only) or `unreadable` (a timeout, a 404, a 5xx, not a feed).
 *
 * `url` is attacker-chosen (anyone signs an event whose `r` names any URL), so it
 * is read only through `safeFetch`, https only, time- and byte-capped
 * (lib/playlist-trust.ts). Nothing here signs or stores anything.
 *
 * Off with the pointer switch (`NOSTR_PLAYLIST_POINTERS_ON`): a 404, so no deploy
 * opens a new fetch surface before Chad turns the pointers on.
 */
// No browser copy: a reader that saw `trusted` must see `deleted` on its next ask
// after the maker deletes. The CDN keeps a verdict a minute, so a link that many
// open costs the feed's host one read a minute, not one per reader.
const VERDICT_CACHE = { 'Cache-Control': 'public, max-age=0, s-maxage=60' };
const HEX64 = /^[0-9a-f]{64}$/;
/** A feed GUID as an `i` tag carries it: one token of printable ASCII (a UUID in practice). */
const GUID = /^[!-~]{1,100}$/;

export async function GET(req: Request) {
  const limited = rateLimit(req, 'nostr-playlist-trust', 30);
  if (limited) return limited;
  if (!NOSTR_PLAYLIST_POINTERS_ON) return NextResponse.json({ error: 'not found' }, { status: 404, headers: NO_STORE });
  return withErrorHandling(async () => {
    const q = new URL(req.url).searchParams;
    const url = q.get('url') ?? '';
    const pubkey = q.get('pubkey') ?? '';
    const guid = q.get('guid') ?? '';
    if (!readableFeedUrl(url) || !HEX64.test(pubkey) || !GUID.test(guid)) {
      return NextResponse.json({ error: 'bad request' }, { status: 400, headers: NO_STORE });
    }
    const verdict = await trustPlaylistPointer({ pubkey, feedUrl: url, feedGuid: guid });
    // "Could not ask" is never shared: the next reader asks again.
    return NextResponse.json({ verdict }, { headers: verdict === 'unreadable' ? NO_STORE : VERDICT_CACHE });
  }, 'could not check the playlist feed');
}
