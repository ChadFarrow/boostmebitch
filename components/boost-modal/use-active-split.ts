'use client';
import { useEffect, useRef, useState } from 'react';
import type { Episode, ValueTimeSplit } from '@/lib/types';
import { hasValueRecipients, splitAtPosition, windowsKey } from '@/lib/util';
import { lateFixPending, lateFixSettled, useAsPlaying } from '@/lib/late-fix';
import { loadValueSplits } from '@/lib/podcast-meta';

/**
 * The `<podcast:valueTimeSplit>` redirect in force at the moment the boost modal
 * opened, if any.
 *
 * `'idle'`       — no window covers this position; boost the show as usual.
 * `'loading'`    — a window covers it, but the artist's value block hasn't
 *                  arrived yet; or the feed is being asked whether its windows
 *                  were corrected. The caller MUST NOT let a boost go out in
 *                  this state: the window is known synchronously and the target
 *                  is not, so a fast tap would pay the show while the modal was
 *                  about to say it was paying the artist.
 * `'ready'`      — resolved; `split.value` has the artist's recipients.
 * `'unresolved'` — a window covers it and the remote item could not be resolved
 *                  to a value block. Podcast Index doesn't index every album
 *                  feed (the ~50% coverage gap that forced the RSS fallback in
 *                  `resolveValueTimeSplits`), so this is ordinary, not an error.
 *                  Falls back to the show's own block — the spec-correct default,
 *                  since a valueTimeSplit redirects part of the show's value and
 *                  anything that can't be redirected is still the show's.
 */
export type ActiveSplit =
  | { state: 'idle' }
  | { state: 'loading' }
  | { state: 'ready'; split: ValueTimeSplit }
  | { state: 'unresolved' };

/**
 * Resolve the split covering `positionSec`, FROZEN at the position the modal
 * opened with.
 *
 * Freezing is the whole design of this hook. The episode keeps playing while
 * the user picks an amount and types a message, so a live-following target
 * would let a boost aimed at the song land on the show because the song ended
 * during typing — the user would have read "paying Copenhagen Time", pressed
 * the button, and paid someone else. The live-stream path follows its target
 * live because it has no fixed timeline to freeze against; here we do.
 *
 * **`positionSec > 0` is the "is this episode actually playing" test**, and it
 * is not a shortcut — it is how every call site already encodes that fact.
 * `<Player>` passes the live position, `<EpisodeDetailView>` passes
 * `isThisPlaying ? positionSec : 0`, and `<Lists>` doesn't pass it at all. A
 * split authored at `startTime: 0` would otherwise redirect a boost pressed
 * from a list row by someone who isn't listening to anything.
 *
 * **The SECOND is frozen; the windows are not.** A podcaster can correct them after this
 * page read them, and then the old window names an artist whose song never played (docs/
 * feeds.md, "A late correction"). So they are the player's copy, which `lib/late-fix.ts`
 * looks after, and not the copy in the page that opened the sheet; and a sheet that opens on
 * an answer over 5 minutes old asks the feed first, for 4 seconds at most (`'loading'`). When
 * a correction lands while the sheet is open, SEND closes, the sheet names the new song (or
 * the show, when no song is left there), and the tap guard starts again: it knows whom SEND
 * pays (`usePayArm`). `sent` stops that: a boost under way keeps what it pays.
 */
export function useActiveSplit(episode: Episode | undefined, positionSec: number, sent = false): ActiveSplit {
  // Frozen on first render — see above. Deliberately not a dependency of the
  // effect below, so a re-render at a later position can't re-target.
  const [frozen] = useState(() => positionSec);

  const [asking, setAsking] = useState(() => frozen > 0 && !episode?.liveStatus && lateFixPending());
  useEffect(() => {
    if (!asking) return;
    let cancelled = false;
    void lateFixSettled().then(() => { if (!cancelled) setAsking(false); });
    return () => { cancelled = true; };
  }, [asking]);

  const now = useAsPlaying(episode)?.valueTimeSplits;
  const kept = useRef(now);
  if (!sent) kept.current = now;
  const windows = kept.current;
  const covering = frozen > 0 ? splitAtPosition(windows, frozen) : null;
  const feedId = episode?.feedId;
  const episodeId = episode?.id;
  const key = covering && feedId && episodeId ? `${feedId}:${episodeId}:${windowsKey(windows)}` : null;

  // Carries the windows it was read for: a list of before a correction must not be payable
  // for even one render after it.
  const [resolved, setResolved] = useState<{ key: string; split: ActiveSplit } | null>(null);

  useEffect(() => {
    if (!key || !feedId || !episodeId) return;
    let cancelled = false;
    // Same endpoint <BoostAllModal> and the track art use, through the one
    // coalescing loader, so opening the modal while the art is asking costs
    // one request.
    loadValueSplits({ feedId, id: episodeId, valueTimeSplits: kept.current })
      .then((list) => {
        if (cancelled) return;
        // Re-run the SAME window rule over the resolved list rather than
        // matching the unresolved window against it by guid: one rule, one
        // place, and no second definition of "which split is this" to drift.
        const split = splitAtPosition(list ?? [], frozen);
        // A list that is newer than the player's copy can have no song at this second: then
        // the show is paid because no song plays, not because one could not be looked up.
        const none: ActiveSplit = list && !split ? IDLE : { state: 'unresolved' };
        setResolved({ key, split: split && hasValueRecipients(split.value) ? { state: 'ready', split } : none });
      })
      .catch(() => {
        if (!cancelled) setResolved({ key, split: { state: 'unresolved' } });
      });
    return () => { cancelled = true; };
    // `key` names the windows, so an array that is rebuilt with the same ones asks nothing.
  }, [key, feedId, episodeId, frozen]);

  if (asking) return LOADING;
  if (!key) return IDLE;
  return resolved?.key === key ? resolved.split : LOADING;
}

const IDLE: ActiveSplit = { state: 'idle' };
const LOADING: ActiveSplit = { state: 'loading' };
