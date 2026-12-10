'use client';
import { useEffect, type RefObject } from 'react';

/**
 * The fullscreen player as the modal dialog it looks like (HIG check
 * 2026-12-10, finding 4). It covers the whole screen, but it was a plain
 * `div`: a screen reader read the page behind it, Tab walked into the
 * browse page and the dock under it, focus stayed on `<body>`, and Escape
 * did nothing. While `open`:
 *
 * - **The rest of the page is `inert`.** Every sibling along the player's
 *   ancestor chain up to `<body>`, marked at open and restored at close. It is
 *   done here and not as a JSX prop on the layout's wrapper, because the
 *   things that must stay live are added LATER, as new children of `<body>`:
 *   a BOOST sheet, the stream panel and every `<ModalShell>` portal there, the
 *   ⋯ menus too. An element that was already inert (`<TopBlurGuard>`) is left
 *   alone, so closing does not wake it, and an `aria-live` host is skipped
 *   (Next's route announcer), because an inert live region announces nothing.
 * - **Focus goes to the dialog itself**, the root with `tabIndex={-1}` and
 *   its name, unless a control inside already holds it. NOT to ⌄: focus on a
 *   button makes `usePlayerHotkeys` hand Space to that button
 *   (`focusOwnsKeys`), so the first Space after opening closed the player
 *   instead of pausing it. Tab from here reaches ⌄ first.
 * - **On close, focus goes back to `returnRef`** (the mini-bar title that
 *   opens the player), and only when it was inside the player or nowhere:
 *   something that took focus elsewhere keeps it. `inert` comes off FIRST,
 *   because an inert element cannot take focus.
 * - **Escape closes it**, through `onClose` (the history hook's
 *   `closePlayer`), unless a layer above it owns the key: a `<ModalShell>`
 *   sheet, an open menu (`useMenuKeys` closes that one), or a text field
 *   (Escape in the chat box is not "close the player").
 *
 * The root carries `role="dialog"` only while open: closed, it is still in
 * the DOM (`visibility: hidden`, see the mount gate), and code that asks for
 * "the dialog on top" (`<ModalShell>`'s focus fallback, the e2e scripts) must
 * not find it then. It also carries `data-fullscreen-player`, which the
 * player's own hotkeys and the e2e scripts use to tell it from a sheet.
 */
export function usePlayerDialog({
  open,
  ready,
  rootRef,
  returnRef,
  onClose,
}: {
  open: boolean;
  /** The subtree is mounted (`everOpened`): before that, there is nothing to focus. */
  ready: boolean;
  rootRef: RefObject<HTMLElement | null>;
  returnRef?: RefObject<HTMLElement | null>;
  onClose: () => void;
}): void {
  useEffect(() => {
    const root = rootRef.current;
    if (!open || !ready || !root) return;
    const marked: HTMLElement[] = [];
    for (let el: HTMLElement = root; el !== document.body && el.parentElement; el = el.parentElement) {
      for (const sib of Array.from(el.parentElement.children)) {
        if (sib === el || !(sib instanceof HTMLElement) || sib.inert) continue;
        if (SKIP_TAGS.has(sib.tagName) || sib.hasAttribute('aria-live')) continue;
        sib.inert = true;
        marked.push(sib);
      }
    }
    const focusIn = () => {
      const held = document.activeElement;
      if (held && held !== root && root.contains(held)) return;
      root.focus({ preventScroll: true });
    };
    focusIn();
    // The commit that opens the player starts the slide-in, and a transition's
    // first frame still has the OLD `visibility: hidden`, on which `focus()`
    // does nothing at all (measured: focus stayed on <body>). Two frames on,
    // the root is visible and takes it.
    let raf = 0;
    if (document.activeElement !== root) raf = requestAnimationFrame(() => { raf = requestAnimationFrame(focusIn); });
    return () => {
      cancelAnimationFrame(raf);
      const active = document.activeElement;
      const wasInside = !active || active === document.body || root.contains(active);
      for (const el of marked) el.inert = false;
      if (!wasInside) return;
      // Read at CLOSE, not at open: the mini bar can re-render its title in
      // between (another episode), and the node to land on is the one there now.
      const back = currentOf(returnRef);
      if (back?.isConnected) back.focus({ preventScroll: true });
    };
  }, [open, ready, rootRef, returnRef]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      const root = rootRef.current;
      if (!root) return;
      const top = Array.from(document.querySelectorAll('[role="dialog"][aria-modal="true"]')).at(-1);
      if (top && top !== root) return;
      if (document.querySelector('[role="menu"]')) return;
      const t = e.target;
      if (t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, rootRef, onClose]);
}

function currentOf(ref: RefObject<HTMLElement | null> | undefined): HTMLElement | null {
  return ref?.current ?? null;
}

const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'TEMPLATE', 'NEXT-ROUTE-ANNOUNCER']);
