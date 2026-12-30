'use client';
import type { PublishedNote, SignerCheck } from '@/lib/nostr';
import { BunkerApprovalNotice } from '../bunker-approval-notice';
import { BunkerRestoreNotice } from '../bunker-restore-notice';

export type PublishState =
  | { kind: 'idle' }
  /**
   * `step: 'stamp'` while a site-signed note's stamp (1% of the boost, `sats`) is being paid.
   * `stop`: the user's signer has not answered for `NOTE_SIGNER_WAIT_MS`; pressing
   * it stops the wait (nothing is posted, a late signature is dropped) and
   * leaves RETRY NOTE.
   */
  | { kind: 'publishing'; step?: 'stamp'; sats?: number; stop?: () => void }
  /**
   * `notice`: why the note went out from a one-time key instead of the site's
   * (lib/site-stamp.ts). The note IS posted; this says by whom.
   */
  | { kind: 'done'; note: PublishedNote; notice?: string }
  /**
   * `retry` posts the SAME note again — same boost, same receipt if one was
   * already published. Absent where there is nothing to retry with.
   */
  | { kind: 'error'; message: string; retry?: () => void };

/**
 * Why a boost note was not signed, when the signer check said so BEFORE the
 * signature was asked for. A refusal is quoted, never paraphrased — the same
 * rule <BunkerHealthBanner> follows: "Pairing limit reached" and "Client not
 * paired" want different next moves, and only the reader can pick.
 */
export function signerCheckMessage(check: Exclude<SignerCheck, { kind: 'ok' }>): string {
  if (check.kind === 'refused') return `your signer refused: “${check.message}”`;
  // No RETRY NOTE with this one: the window still belongs to the account that is gone.
  if (check.kind === 'ended') return 'you were signed out, so nothing was signed. Sign in again to post notes';
  return check.kind === 'locked'
    ? 'this device did not open your key, so nothing was signed. Unlock the device, then try again'
    : 'your signer did not answer, so nothing was signed';
}

export function PublishStatus({ state }: { state: PublishState }) {
  if (state.kind === 'idle') return null;

  if (state.kind === 'publishing') {
    // The notice renders nothing unless a bunker is actually waiting on the
    // user, so this costs a signed-out or extension user nothing. It is here
    // because this is where the wait bites: a signer that queues its approvals
    // can hold a boost note for up to 90 s, and "Publishing to nostr…" alone
    // would read as a hang.
    //
    // The restore notice is the other wait: `checkSignerLink` runs before the
    // note signs, and on a dead link it probes for 10 s and then reconnects.
    // It renders nothing for the first five seconds, so a healthy check — one
    // ping — never shows it.
    // A signer that does not answer is SAID, and can be walked away from — the
    // episode like's rule. A NIP-07 extension that goes away (iOS Safari kills
    // its background while the app is away) does not reject, it hangs, and the
    // note is the one part of the boost still waiting: the sats have moved.
    //
    // QUIET, not magenta: this is a wait, and the magenta is kept for the note
    // that was NOT posted below, so the two never look alike (Chad's Clave
    // report, 2026-11-29: "many red messages").
    if (state.stop) {
      return (
        <div role="status" className="text-xs text-muted space-y-1">
          <div>◆ Waiting for your signer to answer. You can stop waiting and post the note later.</div>
          <BunkerApprovalNotice />
          <button onClick={state.stop} className="btn-ghost" data-note-stop>
            Stop waiting
          </button>
        </div>
      );
    }
    return (
      <div role="status" className="text-xs text-muted space-y-1">
        <div>
          {state.step !== 'stamp'
            ? '◆ Publishing to nostr…'
            : state.sats
              ? `◆ Paying the ${state.sats.toLocaleString()}-sat stamp (1%)…`
              : '◆ Paying the stamp (1%)…'}
        </div>
        <BunkerApprovalNotice />
        <BunkerRestoreNotice />
      </div>
    );
  }

  if (state.kind === 'error') {
    // The note is the one part of a boost that nothing else re-attempts: the
    // sats have moved, the modal's payment Retry covers legs, and a kind:1
    // that was never signed is gone unless this button posts it. A retry is
    // safe against a duplicate — nothing published the first attempt, since
    // the event is published only after the signer's answer arrives.
    return (
      <div role="status" className="text-xs text-nostr space-y-1">
        <div>◆ Note not posted: {state.message}</div>
        {state.retry && (
          <button onClick={state.retry} className="btn-ghost text-nostr">
            Retry note
          </button>
        )}
      </div>
    );
  }

  // state.kind === 'done'
  const total = state.note.acceptedRelays.length + state.note.failedRelays.length;
  // `role="status"` on every branch: the payment rows beside this announce
  // each leg (splits-preview.tsx), and the note's publishing → done/failed
  // sequence changed silently in the same modal.
  return (
    <div role="status" className="text-xs space-y-1">
      <div className="text-nostr">
        ◆ Published to {state.note.acceptedRelays.length}/{total} relays
      </div>
      {state.notice && <div className="text-muted leading-relaxed">{state.notice}</div>}
      <a
        href={`https://njump.me/${encodeURIComponent(state.note.nevent)}`}
        target="_blank"
        rel="noopener noreferrer"
        className="btn-inline text-muted hover:text-nostr"
      >
        view note ↗
      </a>
    </div>
  );
}
