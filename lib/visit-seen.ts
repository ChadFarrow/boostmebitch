import type { NewSeen } from './storage';

/**
 * What the reader had seen BEFORE this visit to Music › Following: the line
 * between "new since your last visit" and "earlier".
 *
 * The page marks its rows seen as soon as it opens (that is what clears the
 * number on the Music tab), so the marks on disk cannot draw the line: every
 * row would drop to "earlier" in the same second. So the marks are read once,
 * at the start of a visit, and kept here.
 *
 * A VISIT outlives the page: open an album, come back, and the row is still
 * under "new". It ends `VISIT_GAP_MS` after the page was last on screen, with
 * another account, or with the tab (memory only).
 */
export const VISIT_GAP_MS = 30 * 60 * 1000;
let visit: { key: string; seen: NewSeen; last: number } | null = null;

/** The marks this visit started with. `read` runs only when a visit starts. */
export function visitSeen(key: string, read: () => NewSeen, now: number): NewSeen {
  if (!visit || visit.key !== key || now - visit.last > VISIT_GAP_MS) visit = { key, seen: read(), last: now };
  else visit.last = now;
  return visit.seen;
}

/** The page is still on screen, or was until now. */
export function touchVisit(key: string, now: number): void {
  if (visit?.key === key) visit.last = now;
}
