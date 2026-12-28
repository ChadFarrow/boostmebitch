'use client';
import { useMemo, useState } from 'react';
import { ScissorsIcon } from '@/components/icons';
import type { StoredClip } from '@/lib/community/clip-rules';
import type { Episode, Podcast } from '@/lib/types';
import { useClipMakers } from './clip-maker';
import { ClipRow } from './clip-row';
import { resolveClipEpisode } from './use-clip-play';

/** Rows shown before SHOW MORE: the section sits above Podroll and the boosts, so it stays short. */
const FIRST_ROWS = 5;
/** What `GET /api/clips?feed=` returns at most (`listClips`' default): a full page means there may be more. */
const FEED_LIST_CAP = 50;

/**
 * The show page's Clips section (Chad, 2026-12-17: "show those in the episode or maybe even
 * show level ... the clips need to have their own section"). The show's public clips,
 * newest first, each with the episode it is from. Nothing at all while the show has none
 * (the empty-tab rule), so a show with no clip looks as it did.
 *
 * `clips` is `useShowClips`' ONE list, the same the episode rows' ✂ marks count from.
 * A clip of an episode already loaded on the page plays with no request; an older one
 * is looked up at the press (`resolveClipEpisode`).
 */
export function ShowClips({ clips, podcast, episodes }: { clips: StoredClip[]; podcast: Podcast; episodes: readonly Episode[] }) {
  const [all, setAll] = useState(false);
  const makers = useClipMakers(useMemo(() => clips.map((c) => c.ownerPubkey), [clips]));
  if (!clips.length) return null;
  const shown = all ? clips : clips.slice(0, FIRST_ROWS);
  const more = clips.length - shown.length;
  const count = clips.length >= FEED_LIST_CAP ? `${FEED_LIST_CAP}+` : String(clips.length);
  return (
    <section className="mt-8" aria-labelledby="show-clips-h" data-show-clips>
      <h3 id="show-clips-h" className="font-display text-lg flex items-center gap-2">
        <ScissorsIcon className="w-[18px] h-[18px] text-bolt" />
        Clips
        <span className="text-muted text-sm font-mono" data-show-clips-count>{count}</span>
      </h3>
      <p className="text-xs text-muted mt-1">Moments listeners clipped from this show.</p>
      <ul className="flex flex-col divide-y divide-bone/10 mt-2">
        {shown.map((c) => (
          <ClipRow
            key={c.id}
            clip={c}
            makers={makers}
            where="show"
            resolve={() => resolveClipEpisode(c, { podcast, episodes })}
          />
        ))}
      </ul>
      {more > 0 && (
        <button type="button" className="btn-ghost btn-compact min-h-11 mt-2" onClick={() => setAll(true)} data-show-clips-more>
          SHOW {more} MORE
        </button>
      )}
    </section>
  );
}

/**
 * "· ✂ 3" on an episode row with public clips. A mark, not a control: the row already
 * opens the episode page, where the CLIPS tab lists them, so a second target in the
 * row's meta line would only be a small one.
 */
export function EpisodeClipMark({ count }: { count: number }) {
  if (!count) return null;
  const label = `${count} ${count === 1 ? 'clip' : 'clips'}`;
  return (
    <span className="whitespace-nowrap inline-flex items-center gap-1 text-bone/80" data-episode-clip-mark={count} title={label}>
      ·<ScissorsIcon className="w-3 h-3" />
      <span aria-hidden>{count}</span>
      <span className="sr-only">{label}</span>
    </span>
  );
}

/** Clip counts per item guid, from the show's one list. */
export function clipCountsByItem(clips: readonly StoredClip[] | null): Map<string, number> {
  const m = new Map<string, number>();
  for (const c of clips ?? []) m.set(c.itemGuid, (m.get(c.itemGuid) ?? 0) + 1);
  return m;
}
