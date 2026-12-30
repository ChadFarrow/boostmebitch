'use client';

import { useLayoutEffect } from 'react';
import { usePathname } from 'next/navigation';
import { forgetSearches } from './kept-search';

/**
 * A press on a dock tab or a switch link opens its page AT THE TOP.
 *
 * WHY NEXT DOES NOT DO IT HERE. On a client navigation Next scrolls to the top
 * only when the new page's first element is NOT on screen
 * (`node_modules/next/dist/client/components/layout-router.js`: it skips a
 * `position: sticky` or `fixed` element, then exits early when the next one's
 * top is at or below the viewport's top). Our pages start with the sticky
 * `<AppHeader>`, so the element it tests is `<main>`, whose top is under the
 * header. Any old scroll up to the header's height (71px, about 118px on a
 * notched iPhone) leaves that top on screen, so the new page opened with the
 * old page's scroll, and the switch under the header (Chad, 2026-12-08, back on
 * Music from another dock tab: only the switch's yellow bar showed). A page
 * that is short on its first paint clamps a deep scroll to that range too.
 *
 * HOW. The press records the href it opens (`landAtTop`, a plain left click
 * only, so a new-tab click does nothing here); when the pathname reaches that
 * href, `useLandAtTop` scrolls to the top in a LAYOUT effect, in the commit that
 * shows the new page, so there is no frame at the old scroll. The mark is
 * cleared on EVERY pathname change, whatever it is: a mark left behind would
 * send a later Back to the same path to the top. Back and Forward never set
 * one, so they keep the place they return to. A press on the page that is
 * already open sets none either (the pathname would not change, so the mark
 * would wait for a later visit); Next takes that one to the top itself when the
 * page is scrolled past the header.
 *
 * `useLandAtTop` is mounted once, by `<TabBar>`, which is on every route.
 */
let pending: string | null = null;

/** The `onClick` half: call it from a link's press with the href it opens. */
export function landAtTop(e: React.MouseEvent<HTMLAnchorElement>, href: string) {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  if (href === window.location.pathname) return;
  pending = href;
  forgetSearches();
}

/** The other half: mount ONCE, in a component that is on every route. */
export function useLandAtTop() {
  const pathname = usePathname();
  useLayoutEffect(() => {
    // `instant`: a `scroll-behavior` set anywhere must not animate this.
    if (pending !== null && pending === pathname) window.scrollTo({ top: 0, behavior: 'instant' });
    pending = null;
  }, [pathname]);
}
