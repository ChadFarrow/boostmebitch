import { getPlaylistChannel, type PlaylistChannel } from '../pi';
import { communityPlaylistToPodcast } from '../util';
import { COMMUNITY_FEEDS_ON, communityIdFromFeedUrl } from '../curated-playlists';
import { communityStoreConfigured, getPlaylist } from './store';
import { summaryOf } from './http';

/**
 * A playlist's channel and its deduped refs, read the way `/api/playlist` reads
 * it — the ONE place both that route and `/api/playlist-counts` take a list's
 * length from, so the count on `/playlists` and the list a reader opens cannot
 * disagree. Server-only: it reaches the store and `safeFetch`.
 */

/**
 * A playlist this site hosts, read from OUR store — never over HTTP (in dev the
 * feed origin is a private address `safeFetch` refuses, and in production it
 * would be a round trip to ourselves). Null for a playlist that is not there,
 * was deleted, or a store that is off or unconfigured. A store failure THROWS:
 * the page route answers its own 500, the count route counts nothing.
 */
export async function readCommunityChannel(id: string): Promise<PlaylistChannel | null> {
  const own = COMMUNITY_FEEDS_ON && communityStoreConfigured() ? await getPlaylist(id) : null;
  if (!own || own === 'gone') return null;
  return {
    podcast: communityPlaylistToPodcast(summaryOf(own)),
    refs: own.songs.map((s) => ({ feedGuid: s.feedGuid, itemGuid: s.itemGuid })),
    sourceFeedUrl: undefined,
  };
}

/**
 * Any playlist by feed URL: ours from the store, anyone else's from its RSS
 * (`getPlaylistChannel`, through the bounded document cache). Null when the
 * document cannot be read or is not a playlist medium.
 */
export async function readPlaylistChannel(url: string): Promise<PlaylistChannel | null> {
  const id = communityIdFromFeedUrl(url);
  return id ? readCommunityChannel(id) : getPlaylistChannel(url);
}
