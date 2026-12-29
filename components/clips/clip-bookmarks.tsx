'use client';
import { useEffect, useRef, useState } from 'react';
import { PodcastCover } from '@/components/podcast-cover';
import { BookmarkIcon } from '@/components/icons';
import { useApp } from '@/lib/store';
import { putBackClipBookmark, removeClipBookmark, rereadClipBookmarks, useClipBookmarks } from '@/lib/clip-bookmarks';
import type { ClipBookmark } from '@/lib/community/bookmark-rules';
import { clipTimeLabel } from '@/lib/community/clip-rules';
import { episodeAnsweredMissing, guidAnsweredMissing, loadEpisodeFromFeed, resolvePodcastByGuid } from '@/lib/podcast-meta';
import { resolveClipEpisode } from './use-clip-play';

/** `CLIP_BOOKMARKS_ID` is where the player's LIST lands (`landOnBookmarks`, ./bookmark-tap). */
export const CLIP_BOOKMARKS_ID = 'clip-bookmarks';

const day = (ms: number) => new Date(ms).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });

/**
 * The bookmarks at the top of My clips, newest first (docs/ui.md, "Bookmarks for a clip"): on this
 * device, so signed out too. A removed one keeps its row, with UNDO, until the page is left.
 */
export function ClipBookmarks() {
  const marks = useClipBookmarks();
  const [removed, setRemoved] = useState<ClipBookmark[]>([]);
  const [state, setState] = useState<{ id: string; what: 'busy' | 'gone' | 'unread' } | null>(null);
  const [said, setSaid] = useState('');
  useEffect(rereadClipBookmarks, []);
  /** The last press counts, and none after the page is left. */
  const press = useRef(0);
  useEffect(() => () => { press.current = -1; }, []);
  /** The bookmark whose Remove gets the focus back from UNDO. */
  const back = useRef<string | null>(null);

  const make = async (b: ClipBookmark) => {
    const mine = ++press.current;
    setState({ id: b.id, what: 'busy' });
    const now = useApp.getState().current;
    let found = await resolveClipEpisode(b, now ? { podcast: now.podcast, episodes: [now.episode] } : undefined).catch(() => null);
    let gone = guidAnsweredMissing(b.feedGuid);
    if (!found && !gone) {
      // Podcast Index can be hours behind a new episode, and the app lists that one from the feed.
      const show = await resolvePodcastByGuid(b.feedGuid).catch(() => null);
      const read = show && show.id > 0 ? await loadEpisodeFromFeed(show.id, b.itemGuid) : null;
      if (read?.episode) found = await resolveClipEpisode(b, { podcast: read.podcast, episodes: [read.episode] }).catch(() => null);
      gone = !!read && !read.episode && episodeAnsweredMissing(b.feedGuid, b.itemGuid);
    }
    if (mine !== press.current) return;
    if (!found) { setState({ id: b.id, what: gone ? 'gone' : 'unread' }); return; }
    setState(null);
    useApp.getState().openClipMaker(found.episode, found.podcast, b);
  };

  // A SAVE takes the row away, and with it the button that the focus would go back to.
  const heading = useRef<HTMLHeadingElement | null>(null);
  const making = useApp((s) => s.clipMaker?.mark.id);
  const made = useRef<string | undefined>(undefined);
  useEffect(() => {
    const was = made.current;
    made.current = making;
    if (making || !was || marks.some((b) => b.id === was)) return;
    const t = setTimeout(() => { if (!document.activeElement || document.activeElement === document.body) heading.current?.focus({ preventScroll: true }); }, 100);
    return () => clearTimeout(t);
  }, [making]); // eslint-disable-line react-hooks/exhaustive-deps

  const rows = [
    ...marks.map((b) => ({ b, gone: false })),
    ...removed.filter((r) => !marks.some((b) => b.id === r.id)).map((b) => ({ b, gone: true })),
  ].sort((x, y) => y.b.at - x.b.at);

  return (
    <div id={CLIP_BOOKMARKS_ID} className="mb-6 scroll-mt-[calc(var(--app-header-h)+1rem)]" data-clip-bookmarks>
      <h3 ref={heading} tabIndex={-1} className="font-display text-lg mb-1 outline-none">Bookmarks</h3>
      <p role="status" className="sr-only">{said}</p>
      {rows.length === 0 ? (
        <p className="text-sm text-muted" data-clip-bookmarks-empty>
          No bookmarks yet. While an episode plays, press <BookmarkIcon className="inline w-4 h-4 align-text-bottom text-bone" /><span className="sr-only">the bookmark button</span> at the top of the full player, and make the clip later.
        </p>
      ) : (
        <>
          <p className="text-sm text-muted">Places to clip later. They are on this device only.</p>
          <ul className="flex flex-col divide-y divide-bone/10">
            {rows.map(({ b, gone }) => (gone ? (
              <li key={b.id} className="flex items-center justify-between gap-3 py-2" data-clip-bookmark-removed={b.id}>
                <p className="text-sm text-muted min-w-0 break-words">Bookmark at {clipTimeLabel(b.t)} removed.</p>
                <button
                  type="button"
                  autoFocus
                  className="btn-ghost min-h-11 shrink-0"
                  aria-label={`Undo: keep the bookmark at ${clipTimeLabel(b.t)}, ${b.episodeTitle}`}
                  onClick={() => {
                    back.current = b.id;
                    putBackClipBookmark(b);
                    setRemoved((l) => l.filter((x) => x.id !== b.id));
                    setSaid('Bookmark kept');
                  }}
                  data-clip-bookmark-undo
                >
                  UNDO
                </button>
              </li>
            ) : (
              <li key={b.id} className="py-3" data-clip-bookmark={b.id}>
                <div className="flex items-start gap-3">
                  <PodcastCover image={b.image} artwork={b.showImage} title={b.showTitle || b.episodeTitle} seed={b.feedGuid} lowPriority className="w-12 h-12 shrink-0 rounded" />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm text-bone break-words">{b.episodeTitle}</p>
                    {b.showTitle && <p className="text-xs text-muted break-words">{b.showTitle}</p>}
                    <p className="text-xs text-muted"><span className="font-mono text-bone" data-clip-bookmark-time>{clipTimeLabel(b.t)}</span> · {day(b.at)}</p>
                  </div>
                </div>
                <div className="flex flex-wrap gap-2 mt-2 pl-[3.75rem]">
                  <button
                    type="button"
                    className="btn-bolt btn-compact min-h-11"
                    aria-label={`Make a clip at ${clipTimeLabel(b.t)}: ${b.episodeTitle}`}
                    aria-busy={state?.id === b.id && state.what === 'busy'}
                    onClick={() => void make(b)}
                    data-clip-bookmark-make
                  >
                    {state?.id === b.id && state.what === 'busy' ? 'LOADING…' : 'MAKE A CLIP'}
                  </button>
                  <button
                    ref={(el) => { if (el && back.current === b.id) { back.current = null; el.focus(); } }}
                    type="button"
                    className="btn-ghost btn-compact min-h-11"
                    aria-label={`Remove the bookmark at ${clipTimeLabel(b.t)}: ${b.episodeTitle}`}
                    onClick={() => {
                      removeClipBookmark(b.id);
                      setRemoved((l) => [...l, b]);
                      setSaid('Bookmark removed');
                    }}
                    data-clip-bookmark-remove
                  >
                    REMOVE
                  </button>
                </div>
                {state?.id === b.id && state.what !== 'busy' && (
                  <p className="text-sm mt-2 pl-[3.75rem]" role="alert" data-clip-bookmark-problem={state.what}>
                    {state.what === 'gone'
                      ? 'This episode was not found, so no clip can be made of it now. It may be gone from its feed. The bookmark stays here.'
                      : 'This episode could not be read right now. Check the connection and try again. The bookmark stays here.'}
                  </p>
                )}
              </li>
            )))}
          </ul>
        </>
      )}
    </div>
  );
}
