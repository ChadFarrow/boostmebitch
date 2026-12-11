'use client';
import { useEffect, useState, type RefObject } from 'react';

/**
 * The room between a header dropdown's top and the dock, measured while the
 * dropdown is open: pass it as the dropdown's `maxHeight` and let the
 * dropdown scroll.
 *
 * The header is `sticky` and a stacking context of its own at z-20, under the
 * dock's z-30, so a dropdown in it neither scrolls with the page nor paints
 * over the dock: a panel taller than the room put its last rows (Report a bug,
 * Sign out) under the tab bar at 320×568, where no scroll reaches them
 * (e2e:accountmenu §8). The signed-out Sign in menu had the same fault at
 * 375×667 (2026-12-09). The dock's top is the mini-bar's when something
 * plays, else the tab bar's; both are measured, never a literal height.
 *
 * `null` until measured, and while `active` is false.
 */
export function useRoomAboveDock(triggerRef: RefObject<HTMLElement | null>, active: boolean): number | null {
  const [room, setRoom] = useState<number | null>(null);
  useEffect(() => {
    if (!active) return;
    const measure = () => {
      const el = triggerRef.current;
      if (!el) return;
      const top = el.getBoundingClientRect().bottom + 8;
      const dock = [...document.querySelectorAll<HTMLElement>('[data-mini-player], nav[aria-label="Main"]')]
        .map((d) => d.getBoundingClientRect())
        // Only what sits BELOW the trigger. From `lg:` the Main nav is a rail
        // down the left edge (components/tab-bar.tsx) whose top is 0, and
        // counting it capped every header dropdown at the 160px floor.
        .filter((r) => r.height > 0 && r.top > top)
        .reduce((min, r) => Math.min(min, r.top), window.innerHeight);
      setRoom(Math.max(160, Math.floor(dock - top - 8)));
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [triggerRef, active]);
  return active ? room : null;
}
