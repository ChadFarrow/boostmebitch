// SERVER-ONLY. The kind 30333 trust rule against a REAL feed (PC20-Nostr
// `pc20-playlists.md`, "Trust"): read the feed a pointer's `r` names, and judge
// the pointer with `pointerTrust` (lib/playlist-pointer.ts).
//
// THE SAME FILE IS ON `main` AND ON `ui-batch`, byte for byte, like
// lib/playlist-pointer.ts: the trust route on ui-batch (PR 4) and the collector
// on main (PR 6) both call it. Change both, or neither.
//
// `r` IS HOSTILE INPUT. Anyone can sign a pointer whose `r` names any URL, so a
// feed is read only through `safeFetch` (no loopback, private, link-local or
// metadata address, every redirect hop checked again), with a time limit and a
// byte cap, and only an `https` URL is read at all: a redirect to plain `http`
// makes the feed unreadable, because a body that crossed the network in clear
// text can name any key.
//
// A feed THIS APP serves (`<origin>/feeds/playlists/<uuid>.xml`) is read from the
// store instead, with the answer the feed route gives for it: 404 for no row, 410
// for a deleted one, else the maker's key, the stored GUID and `musicL` — exactly
// what `buildPlaylistFeedXml` writes into that feed's channel. It is no shortcut
// around the rule: it is the same facts without a request to ourselves, and it is
// what lets a local server test a pointer to its own feed.

import { safeFetch } from './safe-fetch';
import { readCappedText } from './capped-body';
import { playlistFeedFacts } from './feed-xml';
import { serverUserAgent } from './user-agent';
import { communityFeedUrl, communityIdFromFeedUrl } from './curated-playlists';
import { communityStoreConfigured, findPlaylistByGuid, getPlaylist } from './community/store';
import { playlistGuidKey, pointerTrust, type PlaylistFeedAnswer, type PointerTrust } from './playlist-pointer';

/** How long one feed read may take, from the connect to the last byte. */
export const PLAYLIST_FEED_TIMEOUT_MS = 8000;
/** The most of a feed body read. A playlist feed of 5000 remote items is under 2 MB. */
export const PLAYLIST_FEED_MAX_BYTES = 4 * 1024 * 1024;

/** True for an `https` URL a reader may fetch at all (the spec refuses any other `r`). */
export function readableFeedUrl(url: string): boolean {
  if (typeof url !== 'string' || url.length > 2048) return false;
  try {
    return new URL(url).protocol === 'https:';
  } catch {
    return false;
  }
}

/** One redirect a feed read followed: its status, and the address it went to. */
export interface FeedHop { status: number; to: string }

/** One read of the network, behind every guard above. Null: it never answered. */
async function networkFetch(url: string, hops: FeedHop[]): Promise<{ status: number; body: string } | null> {
  try {
    const res = await safeFetch(url, {
      headers: { 'User-Agent': serverUserAgent(), Accept: 'application/rss+xml, application/xml, text/xml' },
      signal: AbortSignal.timeout(PLAYLIST_FEED_TIMEOUT_MS),
    }, hops);
    // `safeFetch` follows an `http` hop; its answer is not one a trust rule can read.
    if (hops.some((h) => !readableFeedUrl(h.to))) {
      await res.body?.cancel().catch(() => {});
      return null;
    }
    // Only a 200 has a body worth reading; every other status is the answer itself.
    if (res.status !== 200) {
      await res.body?.cancel().catch(() => {});
      return { status: res.status, body: '' };
    }
    return { status: 200, body: await readCappedText(res, PLAYLIST_FEED_MAX_BYTES) };
  } catch {
    // A refused address, a timeout, a body past the cap, a network error: it never answered.
    return null;
  }
}

/**
 * What the feed at `url` says, as `pointerTrust` reads it. A feed this app serves
 * comes from the store (see the header); any other `https` feed from the network.
 * `hops`, when given, receives each redirect the read followed: the last `to` is the
 * address that answered.
 */
export async function readPlaylistFeed(url: string, hops: FeedHop[] = []): Promise<PlaylistFeedAnswer> {
  if (!readableFeedUrl(url)) return null;
  const ownId = communityIdFromFeedUrl(url);
  if (ownId && communityStoreConfigured()) {
    try {
      const row = await getPlaylist(ownId);
      if (row === null) return { status: 404, facts: null };
      if (row === 'gone') return { status: 410, facts: null };
      return { status: 200, facts: { keys: [row.ownerPubkey], guid: row.podcastGuid, medium: 'musicL' } };
    } catch {
      return null;
    }
  }
  const got = await networkFetch(url, hops);
  if (!got) return null;
  return { status: got.status, facts: got.status === 200 ? playlistFeedFacts(got.body) : null };
}

/**
 * A GUID is a claim, not a proof (spec, "A GUID is a claim"): an attacker can host
 * a feed that names their own key and the GUID of a playlist this app stores, and
 * pass all three checks. So when the store knows the GUID, only the pointer whose
 * `r` is that playlist's own feed URL counts; any other is refused before a fetch.
 * Asked in lower case, the only case the store writes (`communityFeedGuid`): a copy of
 * the GUID in capitals is the same claim.
 *
 * It FAILS CLOSED (Chad, 2026-12-17): a store that is configured and did not answer
 * makes the pointer `unreadable` ("could not ask"), never a pass, or a copy of our feed
 * would be trusted while the database is down. Null when no store is configured or the
 * store does not hold the GUID under another feed: the checks decide.
 */
async function storeClaim(feedUrl: string, feedGuid: string): Promise<'refused' | 'unreadable' | null> {
  if (!communityStoreConfigured()) return null;
  try {
    const row = await findPlaylistByGuid(playlistGuidKey(feedGuid));
    return row && communityFeedUrl(row.id) !== feedUrl ? 'refused' : null;
  } catch {
    return 'unreadable';
  }
}

/**
 * The verdict on one pointer: does the feed at `feedUrl` answer for `pubkey`, with
 * `<podcast:guid>` `feedGuid` and medium `musicL`? `deleted` is a 410 only;
 * `unreadable` is "could not ask", never "refused".
 */
export async function trustPlaylistPointer(
  pointer: { pubkey: string; feedUrl: string; feedGuid: string | null },
  hops: FeedHop[] = [],
): Promise<PointerTrust> {
  if (!readableFeedUrl(pointer.feedUrl) || !pointer.feedGuid) return 'refused';
  const claim = await storeClaim(pointer.feedUrl, pointer.feedGuid);
  if (claim) return claim;
  const answer = await readPlaylistFeed(pointer.feedUrl, hops);
  return pointerTrust({ pubkey: pointer.pubkey, feedGuid: pointer.feedGuid }, answer);
}
