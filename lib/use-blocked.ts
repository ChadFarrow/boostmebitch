'use client';
import { useMemo, useSyncExternalStore } from 'react';
import { communityIdFromFeedUrl } from './curated-playlists';
import { useApp } from './store';
import type { StoredClip } from './community/clip-rules';
import type { FeedNpub, Podcast } from './types';
import { isNostrPlaylistRef } from './util';

// Reading the block list on the surfaces that hold no Nostr note: playlists, clips and
// broadcasts. `mutedPubkeys` is the one set behind all of them (docs/nostr.md,
// "Blocking a person"); note cards, zap cards and chat rows read it themselves.

const never = () => () => {};

/**
 * Is this person blocked here? False on the server and while hydrating: the list comes out
 * of localStorage, and a page that server-renders its owner (`/clip/<id>`, `/npub/<npub>`)
 * would otherwise hydrate into markup the server never sent.
 */
export function useBlocked(pubkey: string | null | undefined): boolean {
  const client = useSyncExternalStore(never, () => true, () => false);
  const blocked = useApp((s) => !!pubkey && s.mutedPubkeys.has(pubkey));
  return client && blocked;
}

/**
 * The person who made this playlist, when that is a FACT: our own store's row (the key that
 * signed its publish) or a kind:32333 event (its author). Null for any other feed, whose
 * `<podcast:txt purpose="npub">` names whatever key it chose.
 */
export function playlistAuthor(podcast: Podcast | null | undefined): FeedNpub | null {
  if (!podcast || !(communityIdFromFeedUrl(podcast.url) || isNostrPlaylistRef(podcast.url))) return null;
  return podcast.nostrNpubs?.[0] ?? null;
}

/** `feeds` without the playlists of blocked people. The SAME array while none is. */
export function useUnblockedPlaylists(feeds: Podcast[]): Podcast[] {
  const blocked = useApp((s) => s.mutedPubkeys);
  return useMemo(() => {
    const keep = feeds.filter((p) => !blocked.has(playlistAuthor(p)?.pubkey ?? ''));
    return keep.length === feeds.length ? feeds : keep;
  }, [feeds, blocked]);
}

/** `clips` without those of blocked people; null stays null ("not known yet"). A clip whose
 *  maker hid their name carries no key, so it cannot be one of theirs here. */
export function useUnblockedClips(clips: StoredClip[] | null): StoredClip[] | null {
  const blocked = useApp((s) => s.mutedPubkeys);
  return useMemo(() => {
    if (!clips) return clips;
    const keep = clips.filter((c) => !blocked.has(c.ownerPubkey));
    return keep.length === clips.length ? clips : keep;
  }, [clips, blocked]);
}
