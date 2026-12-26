'use client';
import { useMemo, useRef } from 'react';
import { loadItemValue } from './podcast-meta';
import { useApp } from './store';
import type { Episode, Podcast, ValueTimeSplit } from './types';
import { LATE_FIX_EVERY_MS, epKey, mayGetLateFix, valueNotRead, windowsKey } from './util';

/**
 * A LATE CORRECTION for the item in the player: its feed is asked again, every 5 minutes at
 * most, and the song windows in the store become the feed's of now. Everything that pays by a
 * window reads them there, so nothing keeps paying the song of an old one
 * (docs/feeds.md, "A late correction"). The rules are in `lib/util.ts`.
 *
 * Only the windows and the address of the chapters file. **Never the show's own value block**:
 * a correction of that waits for the next play, as before.
 */

type Item = { episode: Episode; podcast: Podcast };
type Asked = {
  item: string;
  atMs: number;
  /** The windows that the feed proved to have. Absent while the answer is out, or with none. */
  proven?: ValueTimeSplit[];
  chaptersUrl?: string;
};

/** A guid is unique inside its feed only, and a feed ID of 0 is "not known". */
export const itemKey = (episode: Pick<Episode, 'feedId' | 'podcastGuid' | 'guid' | 'id'>) =>
  `${episode.feedId > 0 ? episode.feedId : episode.podcastGuid ?? ''} ${epKey(episode)}`;
/** Two copies of the item that disagree are settled by a new read of the feed, this often at most. */
const SETTLE_EVERY_MS = 20_000;
/** A payment waits this long for the answer, and then goes by what is known. */
const WAIT_MS = 4_000;

let last: Asked | null = null;
let running: Promise<void> | null = null;

/** Another writer put other windows into the store than the feed proved: an older copy of the
 *  same item, from a list or a page — or a newer one. */
const disagrees = (asked: Asked, held: Episode) => !!asked.proven && windowsKey(asked.proven) !== windowsKey(held.valueTimeSplits);

function dueFor(current: Item | null, nowMs: number): current is Item {
  if (!current || !mayGetLateFix(current, nowMs)) return false;
  if (!last || last.item !== itemKey(current.episode)) return true;
  return nowMs - last.atMs >= LATE_FIX_EVERY_MS || disagrees(last, current.episode);
}

/** Is an answer about the item in the player still out, or due? */
export function lateFixPending(): boolean {
  return !!running || dueFor(useApp.getState().current, Date.now());
}

/**
 * By feed ID where there is one, as `/api/value-splits` reads the same windows: Podcast Index
 * can hold two feeds with one guid, and each would take the other for a correction.
 */
const ask = ({ episode, podcast }: Item, query: { w: string } | { fresh: true }) =>
  loadItemValue({ guid: episode.guid, feedId: episode.feedId, podcastGuid: episode.feedId > 0 ? undefined : episode.podcastGuid }, podcast, query);

/** Ask the feed about the item in the player, if that is due. Never rejects. */
export function lookForLateFix(): Promise<void> {
  const { current } = useApp.getState();
  const now = Date.now();
  if (!dueFor(current, now)) return running ?? Promise.resolve();
  const item = itemKey(current.episode);
  const before = last?.item === item ? last : null;
  const guid = current.episode.guid!;
  const conflict = !!before && disagrees(before, current.episode);
  if (conflict) {
    // What the feed proved minutes ago stands until a new read says otherwise.
    useApp.getState().refreshCurrentValue(guid, undefined, before.proven);
    if (now - before.atMs < SETTLE_EVERY_MS) return Promise.resolve();
  }
  const mine: Asked = { item, atMs: now, chaptersUrl: before?.chaptersUrl };
  last = mine;
  // The chapters file is another document, so it is read again whatever the feed answers.
  useApp.setState((s) => ({ lateFixLook: s.lateFixLook + 1 }));
  const mineRunning: Promise<void> = ask(current, conflict ? { fresh: true } : { w: windowsKey(current.episode.valueTimeSplits) }).then((r) => {
    if (last !== mine || !r.read || r.unproven) return;
    mine.proven = r.valueTimeSplits;
    mine.chaptersUrl = r.chaptersUrl;
    const app = useApp.getState();
    const held = app.current?.episode;
    if (!held || itemKey(held) !== item) return;
    if (disagrees(mine, held)) app.refreshCurrentValue(guid, undefined, mine.proven);
    // Podcast Index named the file the page has, perhaps spelled otherwise. Only an address
    // that is new, or that changed since the last look, takes its place.
    const moved = !!before?.chaptersUrl && before.chaptersUrl !== r.chaptersUrl;
    if (r.chaptersUrl && (!held.chaptersUrl || moved)) app.refreshCurrentChapters(guid, r.chaptersUrl);
  }).finally(() => { if (running === mineRunning) running = null; });
  running = mineRunning;
  return mineRunning;
}

/** `p`, or `fallback` when it takes longer than a payment should wait. */
const soon = <T,>(p: Promise<T>, fallback: T): Promise<T> =>
  Promise.race([p, new Promise<T>((r) => { setTimeout(() => r(fallback), WAIT_MS); })]);

/** `lookForLateFix`, for a window that is about to pay by the item in the player. */
export const lateFixSettled = (): Promise<void> => soon(lookForLateFix(), undefined);

/** The windows of `episode` as its feed has them now, or its own when nobody can say. For a
 *  payment that is not about the second that plays: BOOST ALL on an open page. */
export async function newestWindows(episode: Episode, podcast: Podcast): Promise<ValueTimeSplit[] | undefined> {
  if (playingCopy(useApp.getState().current, episode)) {
    await lateFixSettled();
    return (playingCopy(useApp.getState().current, episode) ?? episode).valueTimeSplits;
  }
  if (!mayGetLateFix({ episode, podcast }, Date.now())) return episode.valueTimeSplits;
  const r = await soon(ask({ episode, podcast }, { w: windowsKey(episode.valueTimeSplits) }), { read: false });
  return r.read && !r.unproven ? r.valueTimeSplits : episode.valueTimeSplits;
}

/** The player's copy of `episode`, once its feed is read. Its windows are looked after here;
 *  a page's own copy stays as it was loaded. */
function playingCopy(current: Item | null, episode: Episode): Episode | null {
  return current && itemKey(current.episode) === itemKey(episode) && !valueNotRead(current.episode) ? current.episode : null;
}

/**
 * `episode` with the windows and the chapters address of the player's copy while it is the
 * item in the player, **and with the last ones it had there when the player has moved on**: a
 * page or a boost window that stays open must not fall back to the copy it was opened with.
 * The same object when they say the same.
 */
export function useAsPlaying<E extends Episode | null | undefined>(episode: E): E {
  const current = useApp((s) => s.current);
  const kept = useRef<{ of: E; is: E } | null>(null);
  return useMemo(() => {
    const held = episode ? playingCopy(current, episode) : null;
    if (held || !kept.current || kept.current.of !== episode) kept.current = { of: episode, is: withWindowsOf(episode, held) };
    return kept.current.is;
  }, [episode, current]);
}

function withWindowsOf<E extends Episode | null | undefined>(episode: E, held: Episode | null): E {
  if (!episode || !held) return episode;
  const chaptersUrl = held.chaptersUrl ?? episode.chaptersUrl;
  if (chaptersUrl === episode.chaptersUrl && windowsKey(held.valueTimeSplits) === windowsKey(episode.valueTimeSplits)) return episode;
  return { ...episode, valueTimeSplits: held.valueTimeSplits, chaptersUrl };
}
