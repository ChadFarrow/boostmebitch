'use client';

import { useState } from 'react';
import { followAt } from '@/lib/new-music';
import { setArtistFollow, useArtistFollows } from '@/lib/use-artist-follows';
import { useApp } from '@/lib/store';
import { FavFeedRowHeart } from './fav-heart';
import type { FavoritePodcast } from '@/lib/types';

/**
 * ♥ FOLLOWING / ♡ FOLLOW, on a row of the artists page and on an artist's page.
 *
 * It writes the DEVICE follow, as ♡ ARTIST on an album does (`setArtistFollow`,
 * `<ArtistFollowChip>`): nothing reaches Nostr. An artist in the reader's
 * FAVORITES gets the heart of a favorites ROW instead, because that follow is an
 * entry on the shared list: it puts the stored entry back as it was, medium
 * hint included (without `publisher` the artist would leave Following).
 *
 * NO CONTROL on a `carried` favorite, as on /favorites: it can be a PRIVATE
 * entry another app wrote. Stop and follow again would rebuild it as this
 * device's own, and the next publish would put it in the open for good.
 *
 * One width for both words, so a press moves nothing beside it.
 */
export function ArtistFollowButton({ feedGuid, feedUrl, name, favorite, quiet = false }: {
  /** As the artist's own feed states it, or the key of the follow (`followId`). */
  feedGuid: string;
  feedUrl?: string;
  /** '' for a feed that states none: said as "this artist", stored as nothing. */
  name: string;
  favorite?: FavoritePodcast;
  /** In a list of artists nearly every row is followed: only the ♥ is pink. */
  quiet?: boolean;
}) {
  const npub = useApp((s) => s.identity?.npub ?? null);
  const following = !!followAt(useArtistFollows(npub), feedUrl);
  const [unsaved, setUnsaved] = useState(false);
  const who = name || 'this artist';
  if (favorite?.carried) {
    return <span data-artist-carried className="stamp text-nostr border-nostr/60" title={`${who} is in your favorites, saved in another app.`}>♥ in favorites</span>;
  }
  if (favorite) return <FavFeedRowHeart favorite={favorite} />;
  if (!feedUrl) return null;
  return (
    <span className="inline-flex flex-col items-end gap-1 flex-shrink-0">
      <button
        type="button"
        data-artist-follow-button
        onClick={() => setUnsaved(!setArtistFollow(npub, { feedGuid, feedUrl, title: name }, !following))}
        aria-label={following ? `Following ${who}. Press to stop.` : `Follow ${who}`}
        className={`inline-flex w-[8.25rem] min-h-11 items-center justify-center gap-1.5 border px-3 font-mono text-xs uppercase leading-none tracking-wider transition active:translate-y-px ${
          following
            ? quiet
              ? 'border-bone/20 text-muted [@media(hover:hover)]:hover:border-nostr/70 [@media(hover:hover)]:hover:text-nostr'
              : 'border-nostr text-nostr [@media(hover:hover)]:hover:bg-nostr/10'
            : 'border-bone/40 text-bone/80 [@media(hover:hover)]:hover:border-nostr/70 [@media(hover:hover)]:hover:text-nostr'
        }`}
      >
        <span aria-hidden className={`inline-block w-[0.9em] text-center text-base leading-none${following ? ' text-nostr' : ''}`}>{following ? '♥' : '♡'}</span>
        {following ? 'following' : 'follow'}
      </button>
      {unsaved && <span role="status" className="text-[11px] text-muted">This device could not save that.</span>}
    </span>
  );
}
