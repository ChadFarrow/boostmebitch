'use client';

import { useEffect, useRef } from 'react';
import { usePathname } from 'next/navigation';

/**
 * BACK FROM A SHOW RETURNS TO THE LIST AT THE READER'S PLACE (UI review
 * finding 1, 2026-12-08: "Back returns to the list where the listener was").
 *
 * WHY THE BROWSER DOES NOT. Most list pages fetch their rows after they mount
 * (Top, Recommended, Playlists, the For you pages), so on Back the page is a
 * short "loading…" when the browser (and Next) put the scroll back, and the
 * scroll clamps to the top. Measured on alpha before the detail routes: Music ›
 * Top 561px → 0, Playlists 1914px → 373. New music kept its place only because
 * its rows come back from a cache in the first paint. `/demu` and the Saved
 * lists already keep their own (`demuView`, `listScroll`); this one is for
 * every list page that hands a show over, and it agrees with those two: the
 * same address, the same Y.
 *
 * HOW. A hand-off calls `rememberListPlace()` just before it leaves: the
 * address (path and query) and `scrollY`. `useListPlace` (mounted once, by
 * `<TabBar>`, which is on every route) puts that Y back when a BACK or a
 * FORWARD (`popstate`) arrives at that address — the browser's Back, Android's,
 * and "← back to …", which steps back (`stepBackToOrigin`). It scrolls as soon
 * as the page is tall enough, watching the page grow for up to 4 s, and stops at
 * the first touch, wheel or key, so it never fights the reader.
 *
 * THE RECORD FOLLOWS THE BROWSER'S OWN RULE: a Back gives the place back, a
 * push opens the page at the top. So a Back KEEPS the record (Back, Forward,
 * Back gives the place again), and while the reader is on that list a scroll
 * moves it (scroll on after a Back, leave by a tab, come Back: the new place).
 * The one exception is the restore itself: from the popstate until it ends the
 * record holds still, or the clamped scroll of the short, loading page would be
 * taken for the reader's place. A PUSH to the address (a tab, a switch link, a
 * "← back to …" that had nothing behind it) opens the page at the top as before
 * and drops the record, so an old place never comes back on a later visit.
 *
 * A BACK THAT CHANGES NO PAGE IS NO ARRIVAL. A window or the fullscreen player
 * that closes steps off its own history entry (components/use-modal-history.ts),
 * and that is a `popstate` at the list's own address. Taken for an arrival it
 * held the record for good, so the reader who then scrolled on, left and came
 * Back landed at the old place (measured 2026-12-25: 1505px for 1255px).
 */
let saved: { url: string; y: number } | null = null;
/** The address the last Back or Forward arrived at. An address, not a flag: a
 *  Back INSIDE the show (episode → show) changes no pathname, so a flag would
 *  still be set when a later PUSH reaches the list, and put an old place back. */
let poppedTo: string | null = null;
/** A restore is under way: the record must not follow the scroll yet. */
let restoring = false;

const here = () => `${window.location.pathname}${window.location.search}`;

/** The hand-off half: call it on the list page, before the navigation. */
export function rememberListPlace(): void {
  if (typeof window === 'undefined') return;
  saved = { url: here(), y: Math.round(window.scrollY) };
}

/** The other half: mount ONCE, in a component that is on every route. */
export function useListPlace(): void {
  const pathname = usePathname();
  /** The page on screen, for the listener below, which outlives it. */
  const shown = useRef(pathname);
  useEffect(() => {
    // Next's listener and this one both run during the one dispatch, before
    // React renders the page the event names, so the address is set in time,
    // and before any scroll event of the page that arrives.
    const onPop = () => {
      if (window.location.pathname === shown.current) {
        // The effect below runs on a change of page only, so nothing would end a restore.
        poppedTo = null;
        restoring = false;
        return;
      }
      poppedTo = here();
      if (saved && poppedTo === saved.url) restoring = true;
    };
    const onScroll = () => {
      if (!restoring && saved && here() === saved.url) saved.y = Math.round(window.scrollY);
    };
    window.addEventListener('popstate', onPop);
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('popstate', onPop);
      window.removeEventListener('scroll', onScroll);
    };
  }, []);
  useEffect(() => {
    shown.current = pathname;
    const wasPop = poppedTo === here();
    poppedTo = null;
    const s = saved;
    if (!s || here() !== s.url) { restoring = false; return; }
    if (!wasPop) { saved = null; restoring = false; return; }
    // Read once: a scroll that the short page clamps may move the record while this runs.
    const y = s.y;
    if (y <= 0) { restoring = false; return; }
    let done = false;
    const stop = () => {
      if (done) return;
      done = true;
      restoring = false;
      ro.disconnect();
      clearTimeout(timer);
      for (const ev of ['wheel', 'touchstart', 'keydown'] as const) window.removeEventListener(ev, stop);
    };
    const put = () => {
      if (done) return;
      if (document.documentElement.scrollHeight - window.innerHeight < y - 2) return;
      window.scrollTo({ top: y, behavior: 'instant' });
      if (Math.abs(window.scrollY - y) <= 2) stop();
    };
    const ro = new ResizeObserver(put);
    ro.observe(document.body);
    const timer = setTimeout(stop, 4000);
    for (const ev of ['wheel', 'touchstart', 'keydown'] as const) window.addEventListener(ev, stop, { passive: true });
    put();
    return stop;
  }, [pathname]);
}
