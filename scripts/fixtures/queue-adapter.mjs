// The adapter for PC20-Nostr's queue vectors (`npm run check:queuevectors`): the SHIPPING
// module, nothing around it. This app reads and writes the list; it sends no add notes, so
// the vectors of an add app (46, 47, 54) are not ours.
export const roles = ['queue'];
export { gather, newest, plan, mayPublish, settle } from '../../lib/queue-sync.ts';
