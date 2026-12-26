// What Up Next says about "Sync my queue" (alpha only), and the SYNC QUEUE button of a signer
// that asks each time. The switch itself is on "Nostr settings"; both read the same words here.
// docs/nostr.md, "The queue on your other devices".

import type { QueueSyncState } from '@/lib/nostr';
import { forgetQueueJoin, runQueueSync, type QueueSyncStatus } from '@/lib/queue-sync-run';
import { useQueueSyncState } from '@/lib/use-nostr-sync';
import { useApp } from '@/lib/store';
import { LISTEN_QUEUE_CAP } from '@/lib/util';

const episodes = (n: number) => `${n} episode${n === 1 ? '' : 's'}`;

/** One line, or null when there is nothing to say. A failure never sounds like a lost queue. */
export function queueSyncLine(state: QueueSyncState, { busy, why, fresh, held }: QueueSyncStatus, waiting: number): string | null {
  if (state === 'off') return null;
  if (busy && state !== 'on') return 'Syncing… If your signer asks, approve it.';
  // By itself it tries again and again: what is wrong stays on screen meanwhile.
  if (busy && !why) return 'Syncing…';
  const waits = waiting ? ' Your changes wait on this device.' : '';
  switch (why) {
    case 'offline': return `No good answer from your relays.${waits} Your queue stays as it is.`;
    case 'relays': return `Your relays did not take the list.${waits}`;
    case 'limit': return `Many changes in one hour: the next list goes out later.${waits}`;
    case 'signer': return `Your signer did not answer, or said no.${waits}`;
    case 'unopened': return 'The list on Nostr could not be read. Your queue stays as it is.';
    case 'ahead': return `The list on Nostr has a date in the future: check the clocks of your devices.${waits}`;
    case 'too-big': return `Your queue is too long to send. Delete some episodes.${waits}`;
    default: break;
  }
  if (held) return 'A deletion waits until what you added in another app is read.';
  if (fresh && !waiting) return 'Done: up to date with your other devices.';
  if (state === 'on') return waiting ? 'Your changes go out in a moment.' : 'Up to date with your other devices.';
  return waiting ? `${waiting === 1 ? '1 change is' : `${waiting} changes are`} not sent yet.` : 'Press to get what changed on your other devices and in other apps.';
}

export function QueueSyncButton({ busy, onPress }: { busy: boolean; onPress: () => void }) {
  return (
    <button type="button" onClick={onPress} disabled={busy} data-queue-sync-press className="btn-ghost text-[11px] py-1 px-2 min-h-6 flex-shrink-0">
      {busy ? 'SYNCING…' : 'SYNC QUEUE'}
    </button>
  );
}

/** Above the list on Up Next. Nothing with the switch off. */
export function QueueSyncBar() {
  const npub = useApp((s) => s.identity?.npub);
  const { state, status, waiting } = useQueueSyncState(npub);
  const full = useApp((s) => s.listenQueue.length >= LISTEN_QUEUE_CAP);
  const closed = state === 'off' && status.why === 'closed';
  if (!npub || (state === 'off' && !closed)) return null;
  return (
    <div data-queue-sync-bar={state} className="mb-3 space-y-1 text-[11px] text-muted">
      <div className="flex items-center gap-3">
        {state !== 'on' && !closed && <QueueSyncButton busy={status.busy} onPress={() => void runQueueSync(true)} />}
        <p role="status">
          {state === 'stopped' && 'Sync stopped: your signer no longer answers by itself. '}
          {closed ? 'Sync is off: the list was removed from Nostr on another device. Your queue stays here.' : queueSyncLine(state, status, waiting)}
        </p>
      </div>
      <div role="status" className="empty:!mt-0">
        {status.noRoom > 0 && (
          <p data-queue-no-room>
            {episodes(status.noRoom)} that you added in another app {status.noRoom === 1 ? 'waits' : 'wait'}
            {full ? ': your queue is full. Delete one to make room.' : state === 'on' ? ' for room in your queue.' : '. SYNC QUEUE gets what your queue has room for.'}
          </p>
        )}
        {status.unread && (
          <p data-queue-unread>Something that you added in another app is not read yet. {state === 'on' ? 'The app tries again.' : 'SYNC QUEUE tries again.'}</p>
        )}
      </div>
      {status.joined > 0 && (
        <p data-queue-joined className="flex items-center gap-3">
          <span>{episodes(status.joined)} from this device added below the ones from your other devices. Delete what you heard already.</span>
          <button type="button" onClick={forgetQueueJoin} className="btn-ghost text-[11px] py-1 px-2 min-h-6 flex-shrink-0">OK</button>
        </p>
      )}
    </div>
  );
}
