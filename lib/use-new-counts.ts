'use client';

import { useEffect, useMemo, useState } from 'react';
import { storage } from './storage';
import { useApp } from './store';
import { useArtistFollows } from './use-artist-follows';
import { countNewEpisodeRows, newEpisodesAskable } from './util';
import { askableArtistGuids, countNewMusicRows, favoriteArtists, newMusicArtists } from './new-music';

/**
 * What /new can show for the signed-in account (`:guest` signed out, the key
 * both sections use): the rows waiting in NEW EPISODES and NEW MUSIC — the New
 * tab's badge — and whether each half has anything to ask about.
 *
 * THE ROWS ON DISK ARE THE SOURCE, never a check: the passes write them, here
 * or wherever they run — when New opens, and when the app opens or comes back
 * (`<NewCheckOnOpen>`, Chad 2026-12-05, which replaced "only when New opens").
 * Both setters notify, so ✕, CLEAR, a check pass and DOWNLOAD + QUEUE ALL move
 * the badge at once, with no reload. The menu's "New count on the tab" switch
 * hides the number in `<TabBar>`, not here.
 *
 * BUT IT COUNTS WHAT THE LISTS PAINT, not every stored row: each section hides
 * rows it cannot clear (no resolved show; an artist no longer followed or found
 * to be a playlist maker), and the disk keeps them until a full pass prunes
 * them. The rules are the sections' own (`newEpisodesAskable`,
 * `askableArtistGuids`), so the dock, the half labels and the lists agree.
 * Zero on the server and on the first render.
 */
export function useNewCounts(): { episodes: number; music: number; feeds: boolean; artists: number } {
  const npub = useApp((s) => s.identity?.npub ?? null);
  const favorites = useApp((s) => s.favorites);
  const follows = useArtistFollows(npub);
  const [records, setRecords] = useState<{
    episodes: ReturnType<typeof storage.newEpisodeMarks.get>;
    music: ReturnType<typeof storage.newMusic.get>;
  } | null>(null);
  useEffect(() => {
    const read = () => setRecords({ episodes: storage.newEpisodeMarks.get(npub), music: storage.newMusic.get(npub) });
    read();
    const offEpisodes = storage.newEpisodeMarks.subscribe(read);
    const offMusic = storage.newMusic.subscribe(read);
    return () => { offEpisodes(); offMusic(); };
  }, [npub]);
  return useMemo(() => {
    if (!records) return { episodes: 0, music: 0, feeds: false, artists: 0 };
    const publishers = newMusicArtists(favoriteArtists(favorites), follows);
    return {
      episodes: countNewEpisodeRows(records.episodes, favorites),
      music: countNewMusicRows(records.music, publishers),
      feeds: newEpisodesAskable(favorites),
      artists: askableArtistGuids(publishers, records.music.makers).size,
    };
  }, [records, favorites, follows]);
}
