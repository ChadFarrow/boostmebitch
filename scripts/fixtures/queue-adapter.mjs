// The adapter for PC20-Nostr's queue vectors (`npm run check:queuevectors`): the SHIPPING
// module, but for `start`, which says what `putPlayingFirst` in lib/store.ts does (the store does
// not load here; `e2e:queuesync` drives the real one). This app reads and writes the list; it sends no add notes, so
// the vectors of an add app (46, 47, 54) are not ours.
import { logChange, pairKey } from '../../lib/queue-sync.ts';

export const roles = ['queue'];
export { gather, newest, plan, mayPublish, settle } from '../../lib/queue-sync.ts';

/** An item starts: as `putPlayingFirst` (lib/store.ts) says it, the row on top and one line in the log. */
export function start({ id, item, queue, at }) {
  const row = queue.find((q) => pairKey(q) === pairKey(item));
  if (!row) return null;
  const after = queue[0] === row ? queue : [row, ...queue.filter((q) => q !== row)];
  return logChange([], queue, after, { now: at, newId: () => id, moved: row })[0];
}
