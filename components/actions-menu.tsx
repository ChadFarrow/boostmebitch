'use client';
import { useEffect, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useAnchoredMenu } from './use-anchored-menu';

/**
 * The `⋯` beside a page's primary buttons, and the menu of `.tile`s it opens.
 * The episode page, the show header and Up Next's rows on a phone use it; the fullscreen player's `⋯` is
 * the model (Chad, 2026-12-05, on the episode page: "let's see what just a play
 * and boost button looks like, and then put queue, favorite, like, download
 * and everything else behind the 3 dots"). A TRIAL on ui-batch: docs/ui.md.
 *
 * THE TILES ARE THE SHARED CONTROLS, never menu items that re-implement them,
 * and the menu STAYS OPEN after a tile press, as the player's does: the tile's
 * own state change (♡ filled, ✓ queued, the download's progress, COPIED) is
 * the answer, and it is only visible while the tile is. A tile that takes the
 * listener somewhere else gets `close` and calls it.
 *
 * A DIALOG CLOSES THE MENU. Left open under one, `useMenuKeys`' document key
 * handler takes the arrow keys and Tab from the dialog's fields, and the first
 * press inside the dialog closes the menu anyway (outside-click), unmounting
 * the tile the dialog will hand focus back to. Two ways, below:
 * - a tile that SAYS it opens a dialog (`aria-haspopup="dialog"`, STREAM):
 *   after its press, focus moves to the ⋯, so `<ModalShell>` records the ⋯ as
 *   where focus goes back to, then the menu closes. AFTER, in the bubble
 *   phase, never on capture: on a real tap React flushes the capture phase's
 *   update before the bubble phase runs, so a close on capture unmounts the
 *   tile and its own `onClick` never runs. A script's `.click()` does not show
 *   this (measured 2026-12-05: STREAM opened from `.click()`, not from a tap);
 * - any other dialog (LIKE signed out opens the sign-in sheet): it moves focus
 *   into itself, and focus leaving the menu closes it. Focus then goes back to
 *   the modal under it, or nowhere, because the tile it came from is gone.
 *
 * A TILE THAT OWNS A DIALOG MUST NOT GO IN HERE. A press inside a dialog is
 * outside this menu, so the menu closes, the tile unmounts, and the dialog it
 * rendered unmounts with it. STREAM is safe because `useStreamPanel` hands its
 * dialog to the PAGE; the playlist maker's ZAP renders its zap dialog inside
 * its own tile, so ZAP stays on the page beside `⋯` (a money path).
 *
 * Portalled, placed and dismissed by `useAnchoredMenu` — read its header. The
 * panel is CAPPED to the room it opens into and scrolls past that, as the
 * player's does: a `fixed` panel cannot be scrolled to by the page, and nine
 * tiles plus two rows are ~300px, more than a phone in landscape has.
 */
export function ActionsMenu({
  label,
  menuLabel,
  resetKey,
  tiles,
  rows,
  className = '',
  quiet = false,
}: {
  /** The trigger's accessible name. */
  label: string;
  /** The menu's accessible name. */
  menuLabel: string;
  /** The menu closes when this changes: it belongs to the episode or show it
   *  was opened on, and the next one may render no trigger at all. */
  resetKey?: string | number | null;
  /** The tiles, three to a row: a function when a tile must close the menu. */
  tiles: ReactNode | ((close: () => void) => ReactNode);
  /** Full-width rows under the tiles: the rare actions that need a sentence. */
  rows?: (close: () => void) => ReactNode;
  /** Extra classes for the trigger (its place in the caller's grid). */
  className?: string;
  /** No box of its own: `className` is the whole look, for a ⋯ among a list row's plain glyphs. */
  quiet?: boolean;
}) {
  // 256px is `w-64`, and 320px the panel's height with nine tiles and two
  // rows: below that much room it opens upward. Both are first guesses that
  // the hook corrects where it measures.
  const { open, setOpen, close, triggerRef, menuRef, at } = useAnchoredMenu({ roomBelow: 320, menuWidth: 256 });

  useEffect(() => { setOpen(false); }, [resetKey, setOpen]);

  // Focus that lands outside the menu and its trigger closes it: a dialog
  // opened from a tile takes focus into itself (see the header).
  useEffect(() => {
    if (!open) return;
    function onFocusIn(e: FocusEvent) {
      const t = e.target as Node;
      if (menuRef.current?.contains(t) || triggerRef.current?.contains(t)) return;
      close();
    }
    document.addEventListener('focusin', onFocusIn);
    return () => document.removeEventListener('focusin', onFocusIn);
  }, [open, close, menuRef, triggerRef]);

  const rowsNode = rows?.(close);
  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        // The primaries' 44px height, a square-ish 48px wide, and the glyph at
        // the size the player's top-bar ⋯ uses from lg:.
        className={quiet ? `${className} ${open ? 'bg-bone/10' : ''}` : `btn-ghost min-h-[44px] w-12 p-0 text-xl leading-none ${open ? 'border-bone bg-bone/5 text-bone' : ''} ${className}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={label}
        title="More actions"
      >
        <span aria-hidden>⋯</span>
      </button>
      {/* z-40 in the ROOT stacking context: over <TabBar> and the mini-bar
          (z-30), under <ModalShell> (z-[60]), so STREAM's dialog covers it. */}
      {open && at && createPortal(
        <div
          ref={menuRef}
          role="menu"
          aria-label={menuLabel}
          className="fixed w-64 max-w-[calc(100vw-1rem)] card bg-ink p-2 z-40 shadow-xl overflow-y-auto overscroll-contain"
          style={{
            top: at.top,
            bottom: at.bottom,
            right: at.right,
            // The edge it grows toward keeps the safe-area inset, `max()` and
            // never a sum (CLAUDE.md). The height is the `innerHeight` that
            // `at` was measured against, so the edge and the cap agree.
            maxHeight: `calc(${window.innerHeight - (at.top ?? at.bottom ?? 0)}px - max(0.5rem, env(safe-area-inset-${at.top !== undefined ? 'bottom' : 'top'})))`,
          }}
          // A press in here is not a press on the page behind it: React
          // bubbles a portal's events to the trigger's ancestors.
          onClick={(e) => e.stopPropagation()}
          // `useMenuKeys` focuses with `preventScroll`, which stops this panel's
          // own scroll too: an arrow key onto a tile scrolled out of sight
          // would focus something nobody can see.
          onFocus={(e) => (e.target as HTMLElement).scrollIntoView({ block: 'nearest' })}
        >
          {/* THREE COLUMNS, not auto-fit, as in the player's menu: the tiles
              are three to nine, and rows of three read as a block. */}
          <div
            className="grid grid-cols-3 gap-2"
            // Bubble phase: after the tile's own handler (see the header).
            onClick={(e) => {
              if (!(e.target as Element).closest('[aria-haspopup="dialog"]')) return;
              triggerRef.current?.focus({ preventScroll: true });
              close();
            }}
          >
            {typeof tiles === 'function' ? tiles(close) : tiles}
          </div>
          {rowsNode ? <div className="mt-2 border-t border-bone/10 pt-1">{rowsNode}</div> : null}
        </div>,
        document.body,
      )}
    </>
  );
}
