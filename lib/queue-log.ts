'use client';

// "Sync my queue" (alpha only): what the STORE does for it. A change of Up Next goes into the
// log in the same step that writes the queue to disk (`persistQueue`, lib/store.ts), so a
// reload in between loses neither. Everything else, the reads and the signer, is
// lib/queue-sync-run.ts, which imports the store and so cannot be imported by it.

import { IS_ALPHA } from './beta';
import { logChange } from './queue-sync';
import { createObservable } from './pubsub';
import { storage } from './storage';
import { randomId, syncPairOf } from './util';
import type { QueueItem } from './types';

const changed = createObservable();
/** Fires after each change of the queue that has something to send. */
export const subscribeQueueLog = changed.subscribe;

/** Does this account's queue go to its other devices, by itself or with a press? */
export const queueIsSynced = (npub: string | null | undefined): npub is string =>
  IS_ALPHA && !!npub && storage.queueSync.get(npub) !== null;

/** `moved`: the row the listener moved, or the first row (`after` is `before`) when it starts.
 *  Nothing at all outside alpha, or with the switch off.
 *  Returns false when the change did not reach disk: a reload then loses it. */
export function noteQueueChange(npub: string | null | undefined, before: readonly QueueItem[], after: readonly QueueItem[], moved?: QueueItem): boolean {
  if (!IS_ALPHA || !queueIsSynced(npub)) return true;
  const was = storage.queueLog.get(npub);
  const rows = before.map(syncPairOf);
  const log = logChange(was.log, rows, after === before ? rows : after.map(syncPairOf), {
    now: Math.floor(Date.now() / 1000), newId: randomId, moved: moved ? syncPairOf(moved) : null,
  });
  if (log.length === was.log.length && log.every((c, i) => c === was.log[i])) return true;
  const landed = storage.queueLog.set(npub, { ...was, log });
  // A start that moved nothing waits in the log for the next cycle, and is no reason for one.
  if (!log.at(-1)?.still) changed.notify();
  return landed;
}
