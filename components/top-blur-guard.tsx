'use client';

import { useEffect, useRef, useState } from 'react';

/**
 * Turns off the blur that iOS 27 draws over the top of a Home Screen app.
 *
 * A user sent an iPhone screenshot of the installed app with the top of the
 * screen blurred: the status bar and the header behind the logo and SIGN IN.
 * Our own status strip (`app/layout.tsx`) is solid `#0a0a08` with a hard edge
 * at the safe-area line, and a Chrome render at the same size keeps that edge;
 * the screenshot has art shapes running across it. So a layer ABOVE the page
 * blurs it, and that is iOS: in iOS 27, Home Screen apps get a system blur at
 * the top of the screen. Chad's iPhone 17 runs iOS 27.2.1 and never shows it,
 * because Reduce Transparency is on there, and that setting removes iOS blurs.
 * A phone with stock settings shows it.
 *
 * The known way out (found by others, not documented by Apple): iOS drops that
 * blur while the page has a `::backdrop`, the box that a top-layer element
 * gets. So this puts one element in the top layer and leaves it there: a
 * manual popover, shown at once. It must change NOTHING else, and each
 * property below is for that:
 *
 * - Zero size, no border, no padding, transparent: the UA style of
 *   `[popover]` is a bordered `Canvas` box in the middle of the screen.
 * - `pointer-events: none` on the element AND on its `::backdrop`. The
 *   backdrop covers the whole viewport above every z-index in the app, so a
 *   backdrop that took hits would take EVERY tap. Both engines already prevent
 *   that: the HTML spec's UA style, which WebKit ships in
 *   Source/WebCore/css/popover.css, is `[popover]:popover-open::backdrop {
 *   pointer-events: none !important; background-color: transparent; }`, and
 *   `e2e:topblur` passed its tap checks in Chrome with `inert` and our rules
 *   removed (2026-12-05). Our rules repeat that, in case an engine drops it.
 *   The e2e pins the element's `pointer-events` and `inert`.
 * - `inert` and `aria-hidden`, and no content: no focus, nothing for a screen
 *   reader. `manual`, so no Escape and no light dismiss closes it, and opening
 *   it moves no focus.
 * - The backdrop stays transparent but is NOT `display: none`: the backdrop is
 *   the part iOS looks for.
 *
 * Only where `navigator.standalone === true`, which is iOS Safari's Home Screen
 * mode alone: the browser tab, the Android TWA and desktop get nothing.
 *
 * Not testable here: Chrome has no such blur. `npm run e2e:topblur` proves the
 * element is inert (taps, focus, pixels, modals, fullscreen) with the gate
 * forced on. Whether iOS drops the blur needs an iOS 27 phone with Reduce
 * Transparency OFF.
 */
export function TopBlurGuard() {
  const [on, setOn] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const standalone = (navigator as Navigator & { standalone?: boolean }).standalone === true;
    if (standalone && typeof HTMLElement.prototype.showPopover === 'function') setOn(true);
  }, []);

  useEffect(() => {
    const el = ref.current;
    if (!on || !el) return;
    // Idempotent, so every event below may call it. A fullscreen element or a
    // browser may close the popover; it comes back on the next of these.
    const show = () => {
      try {
        if (!el.matches(':popover-open')) el.showPopover();
      } catch {
        /* no popover support after all: nothing to undo */
      }
    };
    show();
    document.addEventListener('fullscreenchange', show);
    document.addEventListener('webkitfullscreenchange', show);
    document.addEventListener('visibilitychange', show);
    return () => {
      document.removeEventListener('fullscreenchange', show);
      document.removeEventListener('webkitfullscreenchange', show);
      document.removeEventListener('visibilitychange', show);
      try {
        el.hidePopover();
      } catch {
        /* already closed */
      }
    };
  }, [on]);

  if (!on) return null;
  return (
    <div
      ref={ref}
      popover="manual"
      inert
      aria-hidden
      data-top-blur-guard
      className="fixed left-0 top-0 m-0 h-0 w-0 overflow-hidden border-0 bg-transparent p-0 pointer-events-none backdrop:bg-transparent backdrop:pointer-events-none"
    />
  );
}
