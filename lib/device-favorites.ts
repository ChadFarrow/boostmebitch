'use client';

import { useEffect, useState } from 'react';
import { storage } from './storage';
import type { DeviceFavorite, Podcast } from './types';
import { feedUrlKey, fnvHash, httpUrl, isPlaylistMedium } from './util';

/**
 * Playlists favorited ON THIS DEVICE until Podcast Index lists them — the favorite a playlist gets when
 * Podcast Index does not hold it (Chad, 2026-11-29: "We still allow users to
 * favorite them. Worst case scenario they stay local to Boost Me Bitch").
 *
 * **Why not the shared list.** A feed favorite on kind:10333 is
 * `['i','podcast:guid:F']` and nothing else: no URL. A guid Podcast Index cannot
 * resolve is an entry no app can open, on a replaceable event with no undo, and
 * `previewPodcastFromChannel` withholds the guid of every feed PI did not answer
 * for so that this cannot happen (docs/feeds.md). So a not-in-PI playlist is
 * stored here, by its feed URL, and never enters the `favorites` store map,
 * which is what the list publishes from.
 *
 * **The move to the shared list** is `<FavHeart>`'s: when a heart renders a
 * Podcast Index record (a real feed id and a guid) whose feed URL this device
 * holds here, it adds the real favorite through the same `addFavorite` +
 * `requestFavoritesSync` a press uses, then drops this entry. Signed in, it
 * waits for a settled read of the list (`favoritesSync` `ok` or `off`) AND for a
 * list that says where favorites go (`mayAddUnasked`): a page load never makes a
 * list, and never opens the question. The next ♡ does, and the move follows it.
 */

/**
 * The device-favorite key of a heart's feed, or null when this feed does not get
 * the device-only heart: it has a guid (the ordinary favorite applies), it is
 * not a playlist (`isPlaylistMedium`), or its address is not http(s).
 */
export function deviceHeartKey(podcast: Pick<Podcast, 'podcastGuid' | 'medium' | 'url'>): string | null {
  if (podcast.podcastGuid || !isPlaylistMedium(podcast)) return null;
  return deviceFeedKey(podcast.url);
}

/** `feedUrlKey` of an http(s) feed address, or null. */
export function deviceFeedKey(url: string | undefined): string | null {
  const href = httpUrl(url);
  return href ? feedUrlKey(href) || null : null;
}

/**
 * One parse per change, not one per heart: a page of rows renders a heart each,
 * and every one of them asks. Dropped on every write through `storage`
 * (`subscribe`), and keyed by account, since the map is per npub.
 */
let cache: { npub: string | null; map: Record<string, DeviceFavorite> } | null = null;
let listening = false;
function readDeviceFavorites(npub: string | null): Record<string, DeviceFavorite> {
  if (!listening) {
    listening = true;
    storage.deviceFavorites.subscribe(() => { cache = null; });
  }
  if (!cache || cache.npub !== npub) cache = { npub, map: storage.deviceFavorites.get(npub) };
  return cache.map;
}

const NONE: Record<string, DeviceFavorite> = {};

/**
 * The device favorites of one account (`null` = signed out), kept current.
 *
 * The map is kept WITH ITS ACCOUNT. The effect reads after the render, so on the
 * first render after a sign-out or a sign-in the state still holds the entries
 * of the account before, and the move in `<FavHeart>` acts on what it gets here.
 */
export function useDeviceFavorites(npub: string | null): Record<string, DeviceFavorite> {
  const [held, setHeld] = useState<{ npub: string | null; map: Record<string, DeviceFavorite> } | null>(null);
  useEffect(() => {
    const read = () => setHeld({ npub, map: readDeviceFavorites(npub) });
    read();
    return storage.deviceFavorites.subscribe(read);
  }, [npub]);
  return held && held.npub === npub ? held.map : NONE;
}

/** The device favorite for one feed key, or undefined. */
export function useDeviceFavorite(npub: string | null, key: string | null): DeviceFavorite | undefined {
  const map = useDeviceFavorites(npub);
  return key ? map[key] : undefined;
}

/** Favorite or unfavorite one playlist on this device. Returns whether the
 *  change reached disk.
 *
 *  **Both writers read storage FRESH, never the cache above**: the cache is
 *  dropped only by a write in THIS tab, so a second tab writing from it would
 *  put back its stale map and delete what the first tab saved. */
export function setDeviceFavorite(npub: string | null, podcast: Podcast, on: boolean): boolean {
  const key = deviceFeedKey(podcast.url);
  if (!key) return false;
  const next = { ...storage.deviceFavorites.get(npub) };
  if (on) {
    next[key] = {
      feedUrl: httpUrl(podcast.url)!,
      ...(podcast.title ? { title: podcast.title } : {}),
      ...(podcast.author ? { author: podcast.author } : {}),
      ...(podcast.image || podcast.artwork ? { image: podcast.image || podcast.artwork } : {}),
      ...(podcast.medium ? { medium: podcast.medium.toLowerCase() } : {}),
      addedAt: Date.now(),
    };
  } else {
    delete next[key];
  }
  return storage.deviceFavorites.set(npub, next);
}

/** Drop one device favorite by key (the move to the shared list). */
export function dropDeviceFavorite(npub: string | null, key: string): boolean {
  const map = storage.deviceFavorites.get(npub);
  if (!map[key]) return true;
  const next = { ...map };
  delete next[key];
  return storage.deviceFavorites.set(npub, next);
}

/**
 * A device favorite as the `Podcast` a row renders and opens: the same shape a
 * not-in-PI playlist has on `/playlists` (synthetic negative id, no guid,
 * `isPreview`), so opening it takes the path those rows already take.
 */
export function deviceFavoritePodcast(f: DeviceFavorite): Podcast {
  return {
    id: -fnvHash(f.feedUrl),
    title: f.title || f.feedUrl,
    url: f.feedUrl,
    isPreview: true,
    ...(f.author ? { author: f.author } : {}),
    ...(f.image ? { image: f.image } : {}),
    ...(f.medium ? { medium: f.medium } : {}),
  };
}
