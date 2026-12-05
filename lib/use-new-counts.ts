'use client';

import { useEffect, useState } from 'react';
import { storage } from './storage';
import { useApp } from './store';
import { countNewEpisodeRows } from './util';
import { countNewMusicRows } from './new-music';

/**
 * The New tab's two counts — rows waiting in NEW EPISODES and NEW MUSIC for the
 * signed-in account (`:guest` signed out, the key both sections use).
 *
 * THE ROWS ON DISK ARE THE SOURCE, never a check: the app looks for new
 * episodes only when the reader opens New (Chad, 2026-12-05: `new-check:
 * open`), so between visits the badge says what is still waiting from the last
 * look. Both setters notify, so ✕, CLEAR, a check pass and DOWNLOAD + QUEUE
 * ALL move the badge at once, with no reload. Zero on the server and on the
 * first render.
 */
export function useNewCounts(): { episodes: number; music: number } {
  const npub = useApp((s) => s.identity?.npub ?? null);
  const [counts, setCounts] = useState({ episodes: 0, music: 0 });
  useEffect(() => {
    const read = () => setCounts({
      episodes: countNewEpisodeRows(storage.newEpisodeMarks.get(npub)),
      music: countNewMusicRows(storage.newMusic.get(npub)),
    });
    read();
    const offEpisodes = storage.newEpisodeMarks.subscribe(read);
    const offMusic = storage.newMusic.subscribe(read);
    return () => { offEpisodes(); offMusic(); };
  }, [npub]);
  return counts;
}
