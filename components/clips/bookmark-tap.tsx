'use client';
import { useEffect, useRef, useState, type RefObject } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { BookmarkIcon } from '@/components/icons';
import { useApp } from '@/lib/store';
import { clipTargetFor } from '@/lib/clips';
import { bookmarkNow, removeClipBookmark, type Marked } from '@/lib/clip-bookmarks';
import { BOOKMARK_CAP } from '@/lib/community/bookmark-rules';
import { clipTimeLabel } from '@/lib/community/clip-rules';
import type { Episode, Podcast } from '@/lib/types';
import { CLIP_BOOKMARKS_ID } from './clip-bookmarks';

/** The line with UNDO stays this long, and longer while a pointer or the focus is on it. */
const LINE_MS = 8000;
const MY_CLIPS = '/podcasts/clips';

export interface BookmarkTap {
  note: Marked | 'removed' | null;
  /** Counts the taps, so a second one starts the time of the line again. */
  n: number;
  press: () => void;
  undo: () => void;
  hide: () => void;
  button: RefObject<HTMLButtonElement | null>;
}

/**
 * ONE TAP marks the place that plays, to clip it later (docs/ui.md, "Bookmarks for a clip"; Chad,
 * 2026-12-29). The sound goes on, nothing opens and nothing is asked. Null where no clip can be
 * made (`clipTargetFor`). `<BookmarkButton>` can stand anywhere in the player, and
 * `<BookmarkLine>` is what it says. `duration`: of the file that plays now, 0 until it is known.
 */
export function useBookmarkTap(episode: Episode | undefined, podcast: Podcast | undefined, duration: number, picture: boolean): BookmarkTap | null {
  const [said, setSaid] = useState<{ note: BookmarkTap['note']; n: number }>({ note: null, n: 0 });
  const button = useRef<HTMLButtonElement | null>(null);
  if (!episode || !podcast || !clipTargetFor(episode, podcast)) return null;
  const say = (note: BookmarkTap['note']) => setSaid((s) => ({ note, n: s.n + 1 }));
  const { note, n } = said;
  return {
    note, n, button,
    press: () => {
      const made = bookmarkNow(episode, podcast, { t: useApp.getState().positionSec, duration, picture });
      if (!made) return;
      // A double tap is one tap: the line of the first one stays, with its UNDO.
      const again = made.result === 'same' && note && note !== 'removed' && note.result === 'added' && note.mark.id === made.mark.id;
      say(again ? note : made);
    },
    undo: () => {
      if (!note || note === 'removed' || note.result !== 'added') return;
      removeClipBookmark(note.mark.id);
      say('removed');
      button.current?.focus({ preventScroll: true });
    },
    hide: () => say(null),
  };
}

export function BookmarkButton({ tap, className }: { tap: BookmarkTap; className: string }) {
  const done = !!tap.note && tap.note !== 'removed' && tap.note.result !== 'full';
  return (
    <button
      ref={tap.button}
      type="button"
      className={`${className} ${done ? '!border-bolt bg-bolt/10 !text-bolt' : ''}`}
      onClick={tap.press}
      aria-label="Bookmark this moment for a clip"
      title="Bookmark this moment, and make the clip later"
      data-bookmark={done ? 'done' : ''}
    >
      <BookmarkIcon className="w-4 h-4 lg:w-5 lg:h-5" filled={done} />
    </button>
  );
}

const words = (note: Exclude<BookmarkTap['note'], null>): string => {
  if (note === 'removed') return 'Bookmark removed';
  if (note.result === 'full') return `Your list is full (${BOOKMARK_CAP}). Remove a bookmark first.`;
  const at = clipTimeLabel(note.mark.t);
  if (note.result === 'same') return `Already bookmarked at ${at}`;
  return note.lost ? `Bookmarked at ${at}, but this device could not keep it. It is gone when you close the app.` : `Bookmarked at ${at}`;
};

/** Over what is under it, so nothing in the player moves. The box around it is `relative`. */
export function BookmarkLine({ tap, className = '' }: { tap: BookmarkTap; className?: string }) {
  const { note, n, hide } = tap;
  const [held, setHeld] = useState(false);
  const router = useRouter();
  const pathname = usePathname();
  // LIST goes to the page first and closes the player on arrival, as `goTo` in
  // nostr-auth/account-menu.tsx does and for its reason.
  const leaving = useRef(false);
  useEffect(() => {
    if (!leaving.current || pathname !== MY_CLIPS) return;
    leaving.current = false;
    useApp.getState().setPlayerExpanded(false);
    landOnBookmarks();
  }, [pathname]);
  // A problem stays until it is put away or the next tap.
  const stays = !!note && note !== 'removed' && (note.result === 'full' || (note.result === 'added' && note.lost));
  useEffect(() => { setHeld(false); }, [n]);
  useEffect(() => {
    if (!note || held || stays) return;
    const t = setTimeout(hide, LINE_MS);
    return () => clearTimeout(t);
  }, [note, n, held, stays]); // eslint-disable-line react-hooks/exhaustive-deps
  const toList = () => {
    hide();
    if (pathname === MY_CLIPS) { useApp.getState().setPlayerExpanded(false); landOnBookmarks(); return; }
    leaving.current = true;
    router.push(MY_CLIPS);
  };
  const action = 'btn-inline min-h-11 min-w-11 px-2 justify-center text-bolt shrink-0';
  return (
    <>
      <p role="status" className="sr-only" data-bookmark-said>{note ? words(note) : ''}</p>
      {note && (
        <div
          // Over the picture's own controls (`z-10` in the full player).
          className={`z-20 flex items-center gap-1 rounded-lg border border-bone/60 bg-ink pl-3 pr-1 shadow-2xl ${className}`}
          onPointerEnter={(e) => { if (e.pointerType === 'mouse') setHeld(true); }}
          onPointerLeave={() => setHeld(false)}
          onFocus={() => setHeld(true)}
          onBlur={() => setHeld(false)}
          data-bookmark-line
        >
          <span aria-hidden="true" className="text-sm text-bone py-2 min-w-0 flex-1">{words(note)}</span>
          {note !== 'removed' && note.result === 'added' && (
            <button type="button" className={action} onClick={tap.undo} aria-label="Undo the bookmark" data-bookmark-undo>UNDO</button>
          )}
          {note !== 'removed' && (
            <button type="button" className={action} onClick={toList} aria-label="List of bookmarks" data-bookmark-list>LIST</button>
          )}
          {stays && <button type="button" className={action} onClick={() => { hide(); tap.button.current?.focus({ preventScroll: true }); }} aria-label="Close this message">×</button>}
        </div>
      )}
    </>
  );
}

/** The list stands under New clips, which come from the network and push it down: hold it at the
 *  top of the screen until they are here, or until the person does something. The account menu
 *  calls it at the press, so the page itself has some time to come first. */
export function landOnBookmarks(): void {
  let until = Date.now() + 20_000;
  const acts = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;
  let focused = false;
  const stop = () => { clearInterval(timer); acts.forEach((a) => window.removeEventListener(a, stop)); };
  const timer = setInterval(() => {
    if (Date.now() > until) return stop();
    const el = document.getElementById(CLIP_BOOKMARKS_ID);
    if (!el) return;
    const off = el.getBoundingClientRect().top - (parseFloat(getComputedStyle(el).scrollMarginTop) || 0);
    if (Math.abs(off) > 2) el.scrollIntoView({ block: 'start', behavior: 'instant' });
    if (!focused) { focused = true; until = Date.now() + 3000; el.querySelector<HTMLElement>('h3')?.focus({ preventScroll: true }); }
  }, 100);
  acts.forEach((a) => window.addEventListener(a, stop, { passive: true }));
}
