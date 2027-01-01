'use client';
import dynamic from 'next/dynamic';
import { useApp } from '@/lib/store';
import { ErrorBoundary } from './error-boundary';
import { ModalShell } from './modal-shell';

// Deferred: this file is in the layout, and most visits open neither. A `dynamic()` of a
// NAMED export must resolve the export, or it renders nothing and throws no error.
const BoostModal = dynamic(() => import('./boost-modal').then((m) => m.BoostModal), { ssr: false });
const NoteZap = dynamic(() => import('./note-zap').then((m) => m.NoteZap), { ssr: false });

/**
 * The boost and zap windows that a LIST opened (`openPayWindow`), mounted once in the layout:
 * a card on /live, a history row, a row or the header of a show, a note in a feed. Each of
 * those lists changes by itself, and a window drawn inside one went with it while the wallet
 * still had the payment. Here a window stays until the person closes it, or until it closes
 * itself over a boost that paid everybody, and it keeps the payee it was opened for.
 * `<Player>` has its own window, which follows the item that plays.
 * docs/money-boosts.md, "A window that a list opened".
 */
export function PayWindows() {
  const windows = useApp((s) => s.payWindows);
  const close = useApp((s) => s.closePayWindow);
  return windows.map((w, i) => {
    const onClose = () => close(w.id);
    const covered = i < windows.length - 1;
    return (
      // One boundary for each window: one that failed does not hold the next one shut.
      <ErrorBoundary key={w.id} label="Pay window" fallback={<Failed onClose={onClose} />}>
        {w.kind === 'boost' ? (
          <BoostModal episode={w.episode} podcast={w.podcast} positionSec={w.positionSec} covered={covered} onClose={onClose} />
        ) : (
          <NoteZap person={w.person} eventId={w.eventId} identity={w.identity} covered={covered} onClose={onClose} />
        )}
      </ErrorBoundary>
    );
  });
}

function Failed({ onClose }: { onClose: () => void }) {
  return (
    <ModalShell onClose={onClose} label="This window stopped" className="w-full max-w-sm p-5" closeButton>
      <p className="pr-8 text-sm">
        This window stopped because of an error. If you had pressed Send, look in your wallet before
        you do anything else: the payment may have gone out. Then reload the page to open it again.
      </p>
    </ModalShell>
  );
}
