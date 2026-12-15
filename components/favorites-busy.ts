'use client';
import { createContext, useContext, useEffect } from 'react';

/**
 * "Something in the Your favorites window is working" — reported up to the
 * window (components/favorites-settings.tsx) so Escape, the backdrop and back
 * cannot close it under the work. Its × stays live (see the window).
 *
 * Why the window must know: the mode switch, the private-half repair and
 * RESTORE publish the shared kind:10333 event, and each shows the cycle's
 * answer — a refusal is a `null`, read and shown in place. Closing the window
 * unmounts the control, so the answer goes nowhere. And a nested dialog cannot
 * protect itself: its Escape, when it is not dismissable, bubbles through the
 * React tree (portals included) to the window's own Escape handler.
 *
 * An import-free leaf of React only, so `favorites-privacy.tsx` can report
 * without importing the window that imports it.
 */
export const FavoritesBusyContext = createContext<((key: string, on: boolean) => void) | null>(null);

/** Report `on` under `key` while mounted; outside the window it does nothing. */
export function useReportFavoritesBusy(key: string, on: boolean): void {
  const report = useContext(FavoritesBusyContext);
  useEffect(() => {
    if (!report) return;
    report(key, on);
    return () => report(key, false);
  }, [report, key, on]);
}
