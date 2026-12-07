'use client';

import { useEffect, useMemo, useState } from 'react';
import { storage, type NewSeen } from './storage';
import { useApp } from './store';
import { useArtistFollows } from './use-artist-follows';
import { epKey, newEpisodesAskable, paintedNewEpisodeKeys } from './util';
import { askableArtistGuids, favoriteArtists, newMusicArtists, paintedNewMusicKeys, rowKey } from './new-music';
import { nextNewSeen, unseenNewCount } from './tabs';

/**
 * What /new can show for the signed-in account (`:guest` signed out, the key
 * both sections use): the rows waiting in NEW EPISODES and NEW MUSIC (the half
 * labels on /new), how many of them New has not shown yet (`unseen`, the New
 * tab's badge), and whether each half has anything to ask about.
 *
 * THE ROWS ON DISK ARE THE SOURCE, never a check: the passes write them, here
 * or wherever they run — when New opens, and when the app opens or comes back
 * (`<NewCheckOnOpen>`, Chad 2026-12-05, which replaced "only when New opens").
 * Both setters notify, so ✕, CLEAR, a check pass and DOWNLOAD + QUEUE ALL move
 * the counts at once, with no reload. The menu's "New count on the tab" switch
 * hides the number in `<TabBar>`, not here.
 *
 * BUT IT COUNTS WHAT THE LISTS PAINT, not every stored row: each section hides
 * rows it cannot clear (no resolved show; an artist no longer followed or found
 * to be a playlist maker), and the disk keeps them until a full pass prunes
 * them. The rules are the sections' own (`newEpisodesAskable`,
 * `askableArtistGuids`), so the half labels and the lists agree, and the badge
 * never counts a row the lists do not show.
 *
 * THE BADGE CLEARS WHEN NEW OPENS (Chad, 2026-12-07: "When I click the new tab
 * can the notification clear?"). `unseen` is the painted rows less the ones
 * `storage.newSeen` holds. The rows stay on New until the reader acts on them
 * (✕, CLEAR, the queue); only the number goes. `markSeen` — passed by
 * `<NewPage>` alone — writes every painted row of BOTH halves as seen while /new
 * is open, also while the switch is off (or turning it on would bring a number
 * back over rows already looked at), and again when a pass lands a row there.
 * A row that comes after the last look brings the number back, counting only
 * the rows that came after it.
 *
 * Zero on the server and on the first render.
 */
export function useNewCounts({ markSeen = false }: { markSeen?: boolean } = {}): {
  episodes: number;
  music: number;
  unseen: number;
  feeds: boolean;
  artists: number;
} {
  const npub = useApp((s) => s.identity?.npub ?? null);
  const favorites = useApp((s) => s.favorites);
  const follows = useArtistFollows(npub);
  const [records, setRecords] = useState<{
    npub: string | null;
    episodes: ReturnType<typeof storage.newEpisodeMarks.get>;
    music: ReturnType<typeof storage.newMusic.get>;
    seen: NewSeen;
  } | null>(null);
  useEffect(() => {
    // The seen marks in the SAME read as the rows, so a load on /new never
    // paints the number for a frame before the marks arrive.
    const read = () => setRecords({
      npub,
      episodes: storage.newEpisodeMarks.get(npub),
      music: storage.newMusic.get(npub),
      seen: storage.newSeen.get(npub),
    });
    read();
    const offEpisodes = storage.newEpisodeMarks.subscribe(read);
    const offMusic = storage.newMusic.subscribe(read);
    const offSeen = storage.newSeen.subscribe(read);
    return () => { offEpisodes(); offMusic(); offSeen(); };
  }, [npub]);
  const counted = useMemo(() => {
    if (!records) return null;
    const publishers = newMusicArtists(favoriteArtists(favorites), follows);
    const episodeKeys = paintedNewEpisodeKeys(records.episodes, favorites);
    const musicKeys = paintedNewMusicKeys(records.music, publishers);
    return {
      episodeKeys,
      musicKeys,
      episodes: episodeKeys.length,
      music: musicKeys.length,
      unseen: unseenNewCount(episodeKeys, records.seen.episodes) + unseenNewCount(musicKeys, records.seen.music),
      feeds: newEpisodesAskable(favorites),
      artists: askableArtistGuids(publishers, records.music.makers).size,
    };
  }, [records, favorites, follows]);

  // The keys of the rows not seen yet: the effect runs when THEY change, not on
  // every render, so a write that did not reach disk cannot loop.
  const unseenKey = useMemo(() => {
    if (!counted || !records || !counted.unseen) return '';
    const ep = new Set(records.seen.episodes);
    const mu = new Set(records.seen.music);
    return JSON.stringify([counted.episodeKeys.filter((k) => !ep.has(k)), counted.musicKeys.filter((k) => !mu.has(k))]);
  }, [counted, records]);

  useEffect(() => {
    if (!markSeen || !unseenKey || !records || !counted) return;
    // A read from the account before a switch: its rows are not this account's.
    if (records.npub !== npub) return;
    const episodes = nextNewSeen(records.seen.episodes, counted.episodeKeys, (records.episodes.rows ?? []).map(epKey));
    const music = nextNewSeen(records.seen.music, counted.musicKeys, records.music.rows.map(rowKey));
    if (!episodes && !music) return;
    storage.newSeen.set(npub, { episodes: episodes ?? records.seen.episodes, music: music ?? records.seen.music });
    // `records` and `counted` are read at the change of `unseenKey`, which
    // moves with every change to them that the write depends on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [markSeen, unseenKey, npub]);

  if (!counted) return { episodes: 0, music: 0, unseen: 0, feeds: false, artists: 0 };
  return { episodes: counted.episodes, music: counted.music, unseen: counted.unseen, feeds: counted.feeds, artists: counted.artists };
}
