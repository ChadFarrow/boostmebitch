'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { listedChapters, readChapters, readsEpisodeDocs } from './util';
import { chaptersRequestUrl } from './downloads/download-rules';
import { fetchDoc } from './downloads/downloads-cache';
import type { ChapterEntry, Episode, Podcast } from './types';

// Defined in `lib/types.ts` (see the note there — `lib/util.ts` needs to name it
// and cannot import from this `'use client'` module) and re-exported here so
// every `from '@/lib/chapters'` import site keeps working.
export type { ChapterEntry };
// Pure, so they live where `check:chapters` can load them; same import site.
export { chapterPictureAt, chapterState } from './util';

/**
 * Fetch and parse a Podcasting 2.0 chapters JSON file. Re-fetches when `url` changes.
 *
 * **`chapters` is the LISTED ones; `allChapters` also holds the picture-only
 * entries (`"toc": false`) and is for `chapterPictureAt` alone.** Everything
 * that lists, counts, marks, names or steps chapters takes `chapters`. The
 * short name is the filtered list on purpose: a new reader that knows nothing
 * of `toc` then shows the right rows, where the other way round it would list
 * the picture-only ones (candr 018: 33 rows for 16 chapters).
 *
 * `look` counts the looks for a late correction (`lateFixLook`, `lib/late-fix.ts`): a
 * podcaster corrects this file after the episode is out, at the same address. Each new count
 * reads it again, and what is shown stays until a different file has arrived.
 */
export function useChapters(url: string, look = 0): {
  chapters: ChapterEntry[] | null;
  allChapters: ChapterEntry[] | null;
  loading: boolean;
} {
  const [allChapters, setAllChapters] = useState<ChapterEntry[] | null>(null);
  const chapters = useMemo(() => allChapters && listedChapters(allChapters), [allChapters]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!url) {
      setAllChapters(null);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setAllChapters(null);
    // Proxy through our own route: many chapter hosts (e.g. Fountain) serve the
    // JSON without CORS headers, so a direct browser fetch is blocked.
    // NETWORK FIRST, falling back to a downloaded copy only when the fetch
    // REJECTS — see `fetchDoc`. A chapters document has no version key and is
    // dropped only with its download, so cache-first served a corrected chapter
    // never, on a row whose `url` is a live link. It costs nothing when there
    // is no download: this is the same single fetch as before. `q` is built by
    // the shared builder so this key and the one the download wrote are the
    // same string by construction.
    const q = chaptersRequestUrl(url) ?? '';
    fetchDoc(q)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (cancelled) return;
        setAllChapters(readChapters(data));
      })
      .catch(() => { if (!cancelled) setAllChapters([]); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [url]);

  const looked = useRef(look);
  useEffect(() => {
    if (looked.current === look) return;
    looked.current = look;
    const q = chaptersRequestUrl(url);
    if (!q) return;
    let cancelled = false;
    // `fetch`, not `fetchDoc`: a downloaded copy is older than what is on the screen.
    fetch(q)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        const next = data && readChapters(data);
        if (cancelled || !next) return;
        setAllChapters((was) => (JSON.stringify(was) === JSON.stringify(next) ? was : next));
      })
      .catch(() => { /* the ones on the screen stay */ });
    return () => { cancelled = true; };
  }, [look, url]);

  return { chapters, allChapters, loading };
}

/** The chapters JSON url to fetch for a now-playing item, or '' to skip. Chapters
 *  are a podcast feature: gated off for live streams and for anything that plays
 *  as tracks, a playlist's tracks included (`readsEpisodeDocs`, #647). Shared by
 *  the players so the gate lives in one place. */
export function chapterUrlFor(
  current: { episode: Episode; podcast: Podcast } | null,
): string {
  if (!current || !readsEpisodeDocs(current)) return '';
  return current.episode.chaptersUrl ?? '';
}

/** How far into a chapter ⏮ restarts it rather than stepping back. */
const RESTART_AFTER_SEC = 3;

/** Seconds to seek to for "previous chapter": restart the current chapter when
 *  we're >3s into it (standard player behavior), else jump to the previous one. */
function chapterPrevTarget(chapters: ChapterEntry[], idx: number, positionSec: number): number {
  if (idx >= 0 && positionSec > chapters[idx].startTime + RESTART_AFTER_SEC) return chapters[idx].startTime;
  if (idx > 0) return chapters[idx - 1].startTime;
  return 0;
}

/** Seconds to seek to for "next chapter", or null when already on the last. */
function chapterNextTarget(chapters: ChapterEntry[], idx: number): number | null {
  const n = chapters[idx + 1];
  return n ? n.startTime : null;
}

/** A prev/next override for `<TransportControls>`. Structurally matches its
 *  `NavOverride` prop, so no shared type import is needed. */
interface ChapterNavButton {
  onClick: () => void;
  disabled: boolean;
  label: string;
}

/** Build the chapter-stepping prev/next overrides, or undefined when there are no
 *  chapters (callers then fall back to episode/track nav). `seek` is the player's
 *  own seek implementation (they differ between mini and fullscreen). */
export function buildChapterNav(
  chapters: ChapterEntry[] | null,
  activeIdx: number,
  positionSec: number,
  seek: (s: number) => void,
): { prev: ChapterNavButton; next: ChapterNavButton } | undefined {
  if (!chapters?.length) return undefined;
  return {
    prev: {
      onClick: () => seek(chapterPrevTarget(chapters, activeIdx, positionSec)),
      // SPENT in the first 3 s of the first chapter (or of the stretch before
      // it): a press there would only seek the start again, which is all ⏮
      // did, press after press (#534: "I expected pushing back twice in a row
      // to go to the previous episode"). `<TransportControls>` hands a spent
      // ⏮ to the default step — the previous episode or track — and draws it
      // disabled only when there is none. This is the restart rule above,
      // carried one step further: the chapter before the first is the
      // previous item.
      disabled: activeIdx <= 0 && positionSec <= RESTART_AFTER_SEC,
      label: 'Previous chapter',
    },
    next: {
      onClick: () => {
        const t = chapterNextTarget(chapters, activeIdx);
        if (t != null) seek(t);
      },
      disabled: chapterNextTarget(chapters, activeIdx) == null,
      label: 'Next chapter',
    },
  };
}
