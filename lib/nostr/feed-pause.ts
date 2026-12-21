/**
 * When a feed was last read from the relays, so a page that comes back within a
 * short pause can show what it has and not read everything again.
 *
 * In memory on purpose: a reload is a refresh, and the next page load has no
 * record. An import-free leaf, because `publish.ts` and `use-feed.ts` both need it.
 */

/** How long a return to the Home page shows the feed it has, counted from the START
 *  of the read: somebody else's new note is at most this much late. */
export const HOME_FEED_PAUSE_MS = 60_000;

const readAt = new Map<string, number>();
let ownNoteAt = 0;

/** A read that began at `startedAt` finished and brought notes. A read that found
 *  nothing is not recorded: offline looks the same. */
export function noteFeedRead(key: string, startedAt: number): void {
  // One that began before this person's own note went out may not hold it.
  if (startedAt > ownNoteAt) readAt.set(key, startedAt);
}

/** This device is sending a note, or has just sent one: every feed reads again. */
export function endFeedPauses(): void {
  ownNoteAt = Date.now();
  readAt.clear();
}

export function feedPaused(key: string, pauseMs: number): boolean {
  const at = readAt.get(key);
  if (at === undefined) return false;
  const age = Date.now() - at;
  // `>= 0`: a clock set back must not hold a feed for hours.
  return age >= 0 && age < pauseMs;
}
