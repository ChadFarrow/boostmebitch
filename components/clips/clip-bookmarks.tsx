'use client';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { PodcastCover } from '@/components/podcast-cover';
import { BookmarkIcon } from '@/components/icons';
import { useApp } from '@/lib/store';
import { putBackClipBookmark, removeClipBookmark, rereadClipBookmarks, useClipBookmarks } from '@/lib/clip-bookmarks';
import type { ClipBookmark } from '@/lib/community/bookmark-rules';
import { bookmarkEmptyLine, bookmarkPlaceLine, lookForBookmarks, useBookmarkSyncStatus } from '@/lib/bookmark-sync-run';
import { bookmarkSyncState } from '@/lib/nostr';
import { subscribeNostrSettings } from '@/lib/storage';
import { IS_ALPHA } from '@/lib/beta';
import { clipVideoFile, mapLimit } from '@/lib/util';
import type { Podcast } from '@/lib/types';
import { clipTimeLabel } from '@/lib/community/clip-rules';
import { episodeAnsweredMissing, guidAnsweredMissing, loadEpisodeFromFeed, resolvePodcastByGuid, warmPodcastCache } from '@/lib/podcast-meta';
import { resolveClipEpisode } from './use-clip-play';

/** `CLIP_BOOKMARKS_ID` is where the player's LIST lands (`landOnBookmarks`, ./bookmark-tap). */
export const CLIP_BOOKMARKS_ID = 'clip-bookmarks';

const day = (ms: number) => new Date(ms).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });

/**
 * The bookmarks at the top of My clips, newest first (docs/ui.md, "Bookmarks for a clip"): signed
 * out too. A removed one keeps its row, with UNDO, until the page is left.
 */
export function ClipBookmarks() {
  // Another account has another list: nothing of the one before stays, a removed row neither.
  const npub = useApp((s) => s.identity?.npub);
  return <Bookmarks key={npub ?? ''} npub={npub} />;
}

const useSyncState = (npub: string | undefined) => useSyncExternalStore(subscribeNostrSettings, () => (npub ? bookmarkSyncState(npub) : 'off'), () => 'off' as const);

/** Where they are, in words that are true in each state of "Sync my bookmarks". */
function WhereLine({ npub }: { npub: string | undefined }) {
  const state = useSyncState(npub);
  const status = useBookmarkSyncStatus();
  return <p className="text-sm text-muted" data-clip-bookmarks-where={state === 'on' ? status.why ?? 'same' : state}>Places to clip later. {bookmarkPlaceLine(state, status, !!npub && IS_ALPHA)}</p>;
}

/** Nothing on the screen: what is known of the list of the other devices. */
function NoneLine({ npub }: { npub: string | undefined }) {
  const state = useSyncState(npub);
  const status = useBookmarkSyncStatus();
  return bookmarkEmptyLine(state, status) ?? 'No bookmarks yet.';
}

/** The shows of those that came from another device and have no cover: one request for all. */
function useShowsOf(marks: ClipBookmark[]): Map<string, Podcast> {
  const [shows, setShows] = useState(() => new Map<string, Podcast>());
  const wanted = [...new Set(marks.filter((b) => !b.image && !b.showImage).map((b) => b.feedGuid))].join('\n');
  useEffect(() => {
    if (!wanted) return;
    let left = false;
    void (async () => {
      const guids = wanted.split('\n');
      await warmPodcastCache(guids).catch(() => {});
      const found = await mapLimit(guids, 4, (g) => resolvePodcastByGuid(g).catch(() => null));
      if (!left) setShows(new Map(guids.flatMap((g, i) => (found[i] ? [[g, found[i]] as const] : []))));
    })();
    return () => { left = true; };
  }, [wanted]);
  return shows;
}

function Bookmarks({ npub }: { npub: string | undefined }) {
  const marks = useClipBookmarks();
  const shows = useShowsOf(marks);
  const [removed, setRemoved] = useState<ClipBookmark[]>([]);
  const [state, setState] = useState<{ id: string; what: 'busy' | 'gone' | 'unread' | 'novideo' } | null>(null);
  const [said, setSaid] = useState('');
  useEffect(() => { rereadClipBookmarks(); lookForBookmarks(); }, []);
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
    // One from another device names its video file and no address: the feed has that.
    let mark = b;
    if (b.video && !b.video.url) {
      const { file } = b.video;
      const more = clipVideoFile(found.episode, file) ? null : await loadEpisodeFromFeed(found.episode.feedId || found.podcast.id, b.itemGuid);
      if (mine !== press.current) return;
      if (!more && !clipVideoFile(found.episode, file)) { setState({ id: b.id, what: 'unread' }); return; }
      const video = clipVideoFile(more?.episode ?? found.episode, file);
      // The time is a place in that video, so it is no place in the sound.
      if (!video) { setState({ id: b.id, what: 'novideo' }); return; }
      mark = { ...b, video: { file, url: video.source, ...(video.type ? { type: video.type } : {}) } };
    }
    setState(null);
    useApp.getState().openClipMaker(found.episode, found.podcast, mark);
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
    <div id={CLIP_BOOKMARKS_ID} className="mb-6 scroll-mt-[calc(var(--app-header-h)+44px+1rem)]" data-clip-bookmarks>
      <h3 ref={heading} tabIndex={-1} className="font-display text-lg mb-1 outline-none">Bookmarks</h3>
      <p role="status" className="sr-only">{said}</p>
      {rows.length === 0 ? (
        <p className="text-sm text-muted" data-clip-bookmarks-empty>
          <NoneLine npub={npub} /> While an episode plays, press <BookmarkIcon className="inline w-4 h-4 align-text-bottom text-bone" /><span className="sr-only">the bookmark button</span> at the top of the full player, and make the clip later.
        </p>
      ) : (
        <>
          <WhereLine npub={npub} />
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
                  <PodcastCover image={b.image} artwork={b.showImage ?? shows.get(b.feedGuid)?.artwork ?? shows.get(b.feedGuid)?.image} title={b.showTitle || b.episodeTitle} seed={b.feedGuid} lowPriority className="w-12 h-12 shrink-0 rounded" />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm text-bone break-words">{b.episodeTitle || 'An episode'}</p>
                    {(b.showTitle || shows.get(b.feedGuid)?.title) && <p className="text-xs text-muted break-words">{b.showTitle || shows.get(b.feedGuid)?.title}</p>}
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
                      : state.what === 'novideo' ? 'This place is in the video of the episode, and its feed has that video no longer. So no clip can be made of it. The bookmark stays here.'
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
