'use client';

import { useEffect, useMemo, useState } from 'react';
import { useApp } from './store';
import { storage } from './storage';
import { useArtistFollows } from './use-artist-follows';
import {
  askableArtistGuids, favoriteArtists, newMusicArtists, rowKey, rowTime,
  type ArtistFace, type NewMusicRecord,
} from './new-music';
import type { FavoritePodcast } from './types';

/** One followed artist, ready to draw. */
export interface FollowedArtist {
  /** The artist feed's guid, as the favorite or the follow holds it. */
  podcastGuid: string;
  /** The artist feed's address. Absent only on a favorite nothing resolved yet. */
  url?: string;
  name: string;
  /** What the artist's own feed states, then the favorite's copy of it. */
  image?: string;
  /** Tried when `image` is missing or does not load: an album cover. */
  cover?: string;
  /** Set for an artist in the reader's FAVORITES: the ♡ there is the shared one. */
  favorite?: FavoritePodcast;
}

/** Names and pictures of artists this device had an answer for, kept current. */
export function useArtistFaces(npub: string | null): Record<string, ArtistFace> {
  const [faces, setFaces] = useState<Record<string, ArtistFace>>({});
  useEffect(() => {
    const read = () => setFaces(storage.artistFaces.get(npub));
    read();
    return storage.artistFaces.subscribe(read);
  }, [npub]);
  return faces;
}

/** `bmb:newmusic` for one account, kept current; null before the first read. */
export function useNewMusicRecord(npub: string | null): NewMusicRecord | null {
  const [held, setHeld] = useState<{ npub: string | null; record: NewMusicRecord } | null>(null);
  useEffect(() => {
    const read = () => setHeld({ npub, record: storage.newMusic.get(npub) });
    read();
    return storage.newMusic.subscribe(read);
  }, [npub]);
  return held && held.npub === npub ? held.record : null;
}

/**
 * The artists the reader follows, from both sources (`newMusicArtists`), less
 * the playlist makers (`askableArtistGuids`, the rule the check and the dock's
 * number use), A to Z. All from the device: no request. Empty until the record
 * is read: only the record tells a maker from an artist.
 */
export function useFollowedArtists(npub: string | null): FollowedArtist[] {
  const favorites = useApp((s) => s.favorites);
  const follows = useArtistFollows(npub);
  const faces = useArtistFaces(npub);
  const record = useNewMusicRecord(npub);
  return useMemo(() => {
    if (!record) return [];
    const favored = favoriteArtists(favorites);
    const artistFavorites = new Set(favored.map((a) => a.podcastGuid));
    const all = newMusicArtists(favored, follows);
    const artists = askableArtistGuids(all, record.makers);
    const rowCover = new Map<string, string>();
    for (const r of [...(record.rows ?? [])].sort((a, b) => rowTime(b) - rowTime(a) || rowKey(a).localeCompare(rowKey(b)))) {
      const src = r.album.image || r.album.artwork;
      if (src && !rowCover.has(r.publisherGuid)) rowCover.set(r.publisherGuid, src);
    }
    return all.filter((a) => artists.has(a.podcastGuid)).map((a): FollowedArtist => {
      const face = faces[a.podcastGuid.toLowerCase()];
      // Only an ARTIST in the favorites. A device follow is kept under the guid
      // its feed states, which can be the guid of a show in the favorites: the
      // artist's row then had that show's heart, and a press took the show off
      // the shared list.
      const favorite = artistFavorites.has(a.podcastGuid) ? favorites[a.podcastGuid] : undefined;
      return {
        podcastGuid: a.podcastGuid,
        url: a.url,
        name: face?.title || a.title || 'Artist',
        image: face?.image || favorite?.image || favorite?.artwork,
        cover: face?.cover || rowCover.get(a.podcastGuid),
        favorite,
      };
    }).sort((a, b) => a.name.localeCompare(b.name));
  }, [favorites, follows, faces, record]);
}
