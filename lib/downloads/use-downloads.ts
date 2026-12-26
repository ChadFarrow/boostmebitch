'use client';
import { useSyncExternalStore } from 'react';
import { downloadManager } from './download-manager';

/**
 * Subscribe to the download engine.
 *
 * Returns its version counter, which is a re-render trigger and nothing else —
 * callers read what they actually need off `downloadManager` directly. That
 * keeps the snapshot a primitive: `useSyncExternalStore` compares snapshots by
 * `Object.is`, so returning an object or an array here would re-render every
 * subscriber on every tick and warn about an unstable snapshot in dev.
 *
 * The server snapshot is `0` because none of this exists outside a browser.
 * A surface that shows a list must still gate its empty copy on
 * `downloadManager.ready()` — a version of 0 means "nothing has happened yet",
 * not "there is nothing here".
 */
export function useDownloadsVersion(): number {
  return useSyncExternalStore(
    downloadManager.subscribe,
    downloadManager.getVersion,
    () => 0,
  );
}

/**
 * `downloadManager.ready()` for a surface that the server draws, false while React
 * takes that markup over. Read directly, the answer can already be `true` there: a
 * part of the page behind a `<Suspense>` hydrates late on a slow phone, after the
 * IndexedDB read. React then finds other words than the server wrote, throws the
 * part away and draws it again (error #418 on Music › Library and Podcasts › Library).
 */
export function useDownloadsReady(): boolean {
  return useSyncExternalStore(downloadManager.subscribe, downloadManager.ready, () => false);
}
