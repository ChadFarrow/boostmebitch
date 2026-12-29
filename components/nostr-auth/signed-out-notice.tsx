'use client';
import { sessionEndText } from '@/lib/nostr';
import type { EndedSession } from '@/lib/storage';

/**
 * "You were signed out, and you did not do it." Shown after this app ended a sign-in
 * that can never work again (lib/nostr/session-end.ts), until the next sign-in or the
 * ×, over a reload too: iOS can load the app while nobody looks.
 *
 * It hangs under the header like the account menu's own notices, and the header's
 * right-hand cluster is its anchor, so it takes no width from that row. The routes
 * that mount <NostrAuth> hidden have no header; the sign-in window says the same
 * sentence there.
 */
export function SignedOutNotice({ ended, onSignIn, onDismiss }: {
  ended: EndedSession;
  onSignIn: () => void;
  onDismiss: () => void;
}) {
  return (
    <div
      data-signed-out-notice
      className="absolute right-0 top-full mt-2 w-[min(360px,calc(100vw-2rem))] z-30 card bg-ink p-3 shadow-xl flex flex-col items-start gap-2"
    >
      <div className="flex items-start gap-2 w-full">
        {/* `alert`, not `status`: it comes with its text, and a `status` that is new is often not read out. */}
        <p role="alert" className="flex-1 min-w-0 text-sm leading-snug break-words">{sessionEndText(ended.via, ended.name)}</p>
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss"
          className="hit-44 shrink-0 min-h-6 min-w-6 text-muted hover:text-bone"
        >
          ×
        </button>
      </div>
      <button type="button" onClick={onSignIn} className="btn-ghost">Sign in</button>
    </div>
  );
}
