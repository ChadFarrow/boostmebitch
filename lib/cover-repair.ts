'use client';

// A feed's CURRENT cover, asked for once when every address a row holds for it
// has failed. Chad, 2026-12-08, on Podcasts › Top: "The Bowl After Bowl artwork
// isn't loading here." Its publisher had moved the cover that day; the old
// podbean address answered 403 from its origin, while some of podbean's edges
// still served a cached copy (so a spot check said 200). Every stored copy of
// the record kept the dead address: the Top count (until its next recount),
// `bmb:pmeta` (7 days) and the read index behind `/api/by-guid/batch` (a week).
//
// `<PodcastCover repairGuid>` calls `repairCover` when its network candidates
// have all failed, and draws the answer as one more rung (proxied, then raw),
// before its letter tile. The rules, each a way the obvious version goes wrong:
//
// - ONCE per guid per page session, asked or not answered. A cover whose new
//   address is dead too must not ask again on every render.
// - NOT OFFLINE (`navigator.onLine === false`) and not while the PI breaker is
//   open: every cover fails then, and none of them is dead. Neither case marks
//   the guid, so the cover's next mount (a page opened again) asks.
// - BOUNDED: at most SESSION_CAP guids a session, PI_FANOUT at a time. An art
//   host that is down fails a whole list at once; that must not become one
//   `/api/by-guid` request per tile.
// - READ ONLY: the answer lives here and in `bmb:pmeta`
//   (`refreshPodcastByGuid`). It is never written into `favorites`,
//   `favoriteEpisodes` or their baseline, which are what kind:10333 publishes.

import { useSyncExternalStore } from 'react';
import { piMaybeUp, refreshPodcastByGuid } from './podcast-meta';
import { mapLimit, PI_FANOUT } from './util';

/** The most feeds one page session re-asks for. */
export const SESSION_CAP = 60;

const asked = new Set<string>();
let repaired: ReadonlyMap<string, string> = new Map();
const listeners = new Set<() => void>();
const queue: string[] = [];
let draining = false;

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

/** Ask, once, for the current cover of the feed `guid`. */
export function repairCover(guid: string): void {
  if (!guid || asked.has(guid) || asked.size >= SESSION_CAP) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
  if (!piMaybeUp()) return;
  asked.add(guid);
  queue.push(guid);
  void drain();
}

async function drain(): Promise<void> {
  if (draining) return;
  draining = true;
  try {
    while (queue.length) {
      const batch = queue.splice(0);
      await mapLimit(batch, PI_FANOUT, async (guid) => {
        const p = await refreshPodcastByGuid(guid);
        const cover = p?.image || p?.artwork;
        if (!cover || repaired.get(guid) === cover) return;
        repaired = new Map(repaired).set(guid, cover);
        for (const fn of listeners) fn();
      });
    }
  } finally {
    draining = false;
  }
}

const noRepair = () => undefined;

/** The current cover `repairCover` found for `guid`, or undefined. */
export function useRepairedCover(guid: string | undefined): string | undefined {
  return useSyncExternalStore(
    subscribe,
    () => (guid ? repaired.get(guid) : undefined),
    noRepair,
  );
}
