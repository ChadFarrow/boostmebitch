'use client';

import { useEffect } from 'react';
import { useApp, makerHolds } from '@/lib/store';
import { storage } from '@/lib/storage';
import { epKey, listKey, playListOf, trimForQueue, type PlayList } from '@/lib/util';

/**
 * What tells one stored list from the next: the SAME rows by reference, and
 * the same REPEAT. A move inside the list (⏭, a track ending) changes none of
 * it, so it writes nothing — `bmb:now_playing` already says which row plays.
 */
function sameStoredList(a: PlayList | null, b: PlayList | null): boolean {
  if (!a || !b) return a === b;
  if (a.kind === 'shuffle' && b.kind === 'shuffle') {
    return a.items === b.items && a.source === b.source && a.repeat === b.repeat;
  }
  if (a.kind === 'tracks' && b.kind === 'tracks') {
    return a.list.episodes === b.list.episodes && a.list.complete === b.list.complete
      && !!a.list.owner && !!b.list.owner && listKey(a.list.owner) === listKey(b.list.owner)
      && a.repeat === b.repeat;
  }
  return false;
}

/**
 * Remembers which episode is in the player (`bmb:now_playing`), so the next
 * load reopens IT through `revealNowPlaying` rather than the listen queue's
 * head. Reported from the phone: *"When I return to my app it picks back up on
 * the top item in my queue and not what I was last listening to."*
 *
 * Written when `current` moves to another episode, told apart by `epKey`, so
 * a value refresh that replaces `current.episode` in place writes nothing. The
 * PLACE inside the episode is `useResumePosition`'s job, not this one's.
 *
 * **A live item is not written**: a broadcast that ended is nothing to come
 * back to, and the previous record is left standing instead. Its ids go to `bmb:live_last`,
 * for a COLD START within some hours (`useColdStart`), until something else PLAYS: an item
 * that a load only put in the bar is not the listener's choice. A REFRESH of a
 * live item is the exception, kept per tab: when the page hides, the live item's
 * feed id and guid, whether it played and whether the full-screen player was
 * open go to `bmb:live_refresh` (sessionStorage), and `<Player>` picks it back
 * up from its feed (docs/ui.md, "A refresh picks a live stream back up").
 *
 * A raw store subscription for `usePlayHistory`'s reason: selecting would
 * re-render all of `<Player>` on every tick.
 */
export function useNowPlaying(): void {
  // On `pagehide`, and on `visibilitychange` to hidden because a phone may
  // discard a hidden tab without a `pagehide`. Anything but a live item clears
  // the record, so a refresh never brings back a show the listener left.
  useEffect(() => {
    const save = () => {
      const { current, isPlaying, playerExpanded, clipMaker } = useApp.getState();
      if (makerHolds({ clipMaker }, current?.episode)) return;
      const feedId = current?.podcast.id ?? current?.episode.feedId;
      if (current?.episode.liveStatus === 'live' && current.episode.guid && feedId) {
        storage.liveRefresh.set({ feedId, guid: current.episode.guid, playing: isPlaying, expanded: playerExpanded, at: Date.now() });
        if (isPlaying) storage.liveLast.set({ feedId, guid: current.episode.guid, at: Date.now() });
      } else {
        storage.liveRefresh.clear();
      }
    };
    const onVisibility = () => { if (document.visibilityState === 'hidden') save(); };
    window.addEventListener('pagehide', save);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('pagehide', save);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  useEffect(() => useApp.subscribe((s, prev) => {
    // A start, a pause, or another item while it plays: `at` is the last LISTENING.
    if (!s.current || (s.isPlaying === prev.isPlaying && (!s.isPlaying || s.current === prev.current))) return;
    const { episode, podcast } = s.current;
    if (makerHolds(s, episode)) return;
    const feedId = podcast.id ?? episode.feedId;
    if (episode.liveStatus === 'live' && episode.guid && feedId) storage.liveLast.set({ feedId, guid: episode.guid, at: Date.now() });
    else storage.liveLast.clear();
  }), []);

  useEffect(() => useApp.subscribe((s, prev) => {
    if (!s.current) return;
    const key = epKey(s.current.episode);
    if (prev.current && epKey(prev.current.episode) === key) return;
    const { episode, podcast } = s.current;
    if (episode.liveStatus || makerHolds(s, episode)) return;
    if (!storage.nowPlaying.set({ episode: trimForQueue(episode), podcast })) {
      console.warn('[player] the now-playing episode did not reach disk — a reload will not reopen it.');
    }
  }), []);

  // **The LIST that owns the episode goes to disk too** (`bmb:play_list`,
  // docs/ui.md "A resume keeps the list"): the shuffle, or the playing album's
  // or playlist's rows. Chad, iPhone, 2026-11-30: the song came back after a
  // break with no ⏮/⏭ — "I can't continue my shuffle". iOS discards a page in
  // the background with NO `pagehide`, so this writes when the list CHANGES (a
  // shuffle dealt, a playlist page joining it, REPEAT, another show played),
  // never only on the way out; `revealNowPlaying` reads it back.
  //
  // After the press, not inside it: the write is a `setTimeout(0)` that takes
  // the state as it then is, so a press that starts a 300-track shuffle does
  // not stringify it inside the gesture iOS ties `play()` to. `pagehide` and a
  // hidden page flush a write still waiting. A list that holds nothing playing
  // any more (a podcast episode, a tapped single) is REMOVED, so it cannot
  // come back the day one of its tracks plays again.
  useEffect(() => {
    let written: PlayList | null | undefined;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const flush = () => {
      if (timer) { clearTimeout(timer); timer = null; }
      const s = useApp.getState();
      if (!s.current || s.current.episode.liveStatus || makerHolds(s, s.current.episode)) return;
      // The shuffle an account left behind (`forgetPlayList`) still plays, but
      // never reaches disk again: it reads as no list, so the key stays gone.
      const own = playListOf(s);
      const list = own?.kind === 'shuffle' && s.shuffle?.id === s.playListForeignShuffle ? null : own;
      if (written !== undefined && sameStoredList(written, list)) return;
      written = list;
      if (!list) { storage.playList.clear(); return; }
      if (!storage.playList.set(list, s.current)) {
        console.warn('[player] the list that is playing did not reach disk — a reload will bring back the song alone.');
      }
    };
    const unsubscribe = useApp.subscribe((s, prev) => {
      if (s.current === prev.current && s.shuffle === prev.shuffle && s.repeatList === prev.repeatList
        && s.episodeQueue === prev.episodeQueue && s.episodeQueueOwner === prev.episodeQueueOwner
        && s.episodeQueueComplete === prev.episodeQueueComplete && s.keptQueue === prev.keptQueue
        && s.listenQueue === prev.listenQueue) return;
      if (!timer) timer = setTimeout(flush, 0);
    });
    const onHide = () => { if (timer) flush(); };
    const onVisibility = () => { if (document.visibilityState === 'hidden') onHide(); };
    window.addEventListener('pagehide', onHide);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      unsubscribe();
      if (timer) clearTimeout(timer);
      window.removeEventListener('pagehide', onHide);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);
}
