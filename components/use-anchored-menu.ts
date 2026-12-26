'use client';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useMenuKeys } from './use-menu-keys';

export type MenuAt = { top?: number; bottom?: number; right: number };

/**
 * A menu opened from a trigger button and PORTALLED to `document.body` —
 * the `⋯` of `<ActionsMenu>` (the episode page and the show header) and the
 * episode row's `⋯` on a phone. One hook, so they cannot drift in the three
 * places they got wrong once.
 *
 * IT PORTALS, and that is not a style choice. The layout wraps {children} in
 * `relative z-0` (app/layout.tsx), which is a stacking context — so no z-index
 * inside it can rise above the root-level <TabBar> and mini-bar at z-30,
 * whatever number it carries. Rendered in place at z-40 the MORE menu opened
 * downward into the dock and its items were painted over. The caller renders
 * the menu with `createPortal(…, document.body)` at z-40: over <TabBar> and the
 * mini-bar, under <ModalShell> (z-[60]) and the iOS status strip (z-[70]).
 *
 * `at` IS MEASURED FROM THE TRIGGER each time, and again on scroll and resize:
 * a `fixed` element does not follow the page. Below the trigger when there is
 * `roomBelow` px under it, above it otherwise, and the right edge is clamped
 * BOTH WAYS. The second clamp needs the panel's width: the menu hangs to the
 * LEFT of its trigger, so a trigger that is not near the right edge — the
 * player's `⋯` sits left of the account control and ✕ — puts the panel's left
 * edge off the screen. Measured at 390px: the panel's left came out at -74.
 *
 * THAT WIDTH IS MEASURED, and `menuWidth` is only the first guess. The panel
 * does not exist until `at` says where to put it, so the first placement uses
 * the caller's figure; a layout effect then reads the mounted panel and places
 * it again before the browser paints, and every later placement (scroll,
 * resize) reads the panel too. A stated width was wrong twice over: the
 * episode page's MORE is `w-64` (256px) and the default said 240, so it opened
 * 8px past the left edge (Chad's iPhone, 2026-12-05); and every panel width is
 * in rem, so larger text widens each panel past any number written here.
 *
 * OUTSIDE-CLICK TESTS BOTH ELEMENTS, and both tests are `?.` rather than a
 * `ref.current &&` guard. A trigger may be CONDITIONALLY rendered — the
 * episode page drew no MORE tile for an episode with no tracks and no `link` —
 * so a guard that
 * requires the ref to be live turns "the trigger went away" into "do nothing":
 * `open` stays true, the effect never re-runs its cleanup, and both document
 * listeners outlive the menu. Come back to an episode that does have the tile
 * and it is already open with no gesture.
 *
 * Keyboard (arrows, Home/End, Escape and Tab back to the trigger) is
 * `useMenuKeys`, called here so no caller can forget it.
 */
export function useAnchoredMenu({
  roomBelow = 140,
  menuWidth = 240,
}: { roomBelow?: number; menuWidth?: number } = {}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const close = useCallback(() => setOpen(false), []);
  useMenuKeys({ open, menuRef, triggerRef, close });
  const [at, setAt] = useState<MenuAt | null>(null);

  const place = useCallback(() => {
    const el = triggerRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    // A trigger that only a phone draws has no box once the phone is turned sideways.
    if (!r.width) { setOpen(false); return; }
    // `|| menuWidth`, not `??`: a panel that is mounted but not laid out yet
    // reads 0, and a 0-wide panel would clamp nothing.
    const width = menuRef.current?.getBoundingClientRect().width || menuWidth;
    const right = Math.max(8, Math.min(window.innerWidth - r.right, window.innerWidth - width - 8));
    const next: MenuAt = window.innerHeight - r.bottom >= roomBelow
      ? { top: r.bottom + 8, right }
      : { bottom: window.innerHeight - r.top + 8, right };
    // The SAME object when nothing moved, so the layout effect below that
    // re-places on every new `at` settles after one pass instead of looping.
    setAt((prev) => (
      prev && prev.top === next.top && prev.bottom === next.bottom && prev.right === next.right
        ? prev
        : next
    ));
  }, [roomBelow, menuWidth]);

  // The second pass: the panel is mounted now, so measure it and place it
  // again — in a LAYOUT effect, before paint, so the guessed position is never
  // on screen.
  useLayoutEffect(() => {
    if (open && at && menuRef.current) place();
  }, [open, at, place]);

  useEffect(() => {
    if (!open) return;
    place();
    function onDown(e: MouseEvent) {
      const t = e.target as Node;
      if (triggerRef.current?.contains(t) || menuRef.current?.contains(t)) return;
      setOpen(false);
    }
    function onKey(e: KeyboardEvent) { if (e.key === 'Escape') setOpen(false); }
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', place, true);
      window.removeEventListener('resize', place);
    };
  }, [open, place]);

  return { open, setOpen, close, triggerRef, menuRef, at };
}
