'use client';

// The NIP-57 zap dialog: one amount, one optional comment, one Send.
//
// Shared by three surfaces that zap a PERSON, never a value block:
//   - ⚡ zap on a Nostr note (`components/note-zap.tsx`), which zaps the
//     note's author and names the note (`eventId`);
//   - ⚡ ZAP on a community playlist (`components/lists/maker-zap.tsx`),
//     which zaps the playlist's maker and names the playlist (`refs`);
//   - ⚡ ZAP on a clip page (`components/clips/clip-zap.tsx`), which zaps the
//     clip's maker and names the clip's episode (`refs`).
// It moved here out of the note card on 2026-11-25 so the second surface did
// not grow a second copy of the indeterminate-wallet handling below. The note
// card's behaviour is unchanged: the same field, presets, default and Send.
//
// It pays through `sendZap`, which picks the rail with `pickRail()` (the rail
// preference first, then NWC > Spark > WebLN). A zap is never a boost (boost
// invariant 12): no boostagram, no value block, no keysend. docs/money-boosts.md,
// "A playlist maker's ZAP".

import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from 'react';
import { ModalShell } from './modal-shell';
import { cancelBunkerApprovalWait, resolvePublishRelays, shortNpub } from '@/lib/nostr';
import type { Nip73Refs } from '@/lib/nostr/zap-request';
import { sendZap, NwcIndeterminateError, ZapNotSignedError } from '@/lib/v4v/zap';
import { DefaultAmountControl, MIN_BOOST_SATS, readAmountDefault } from './boost-modal/amount-input';
import { useWalletFirst } from './boost-modal/use-wallet-first';
import { useApp } from '@/lib/store';
import { fireZapBolt, playBoostSound, preloadZapBolt, primeBoostSound } from '@/lib/format';
import { getErrorMessage } from '@/lib/util';
import { usePayArm, PAY_ARM_MS } from '@/lib/use-pay-arm';
import { pickRail } from '@/lib/v4v/boost';
import { useWalletChange } from '@/lib/use-wallet-change';

type ZapState = 'idle' | 'busy' | 'done' | 'error';

/** The person a zap pays: a pubkey and what their kind:0 says. */
export interface ZapRecipient {
  pubkey: string;
  npub: string;
  /** `display_name || name` from the kind:0, when it has one. */
  name?: string;
  lud16?: string;
  lud06?: string;
}

/**
 * Stop a zap that is not with the wallet yet: a late signature is dropped and
 * nothing is paid. It also ends a bunker's re-issues, as the approval notice's
 * Stop waiting does. Once the invoice is with the wallet this stops nothing: the
 * payment is the wallet's then.
 */
function stopUnpaid(stopRef: RefObject<AbortController | null>, payingRef: RefObject<boolean>) {
  const stop = stopRef.current;
  if (!stop || stop.signal.aborted || payingRef.current) return;
  stop.abort();
  cancelBunkerApprovalWait();
}

export function ZapDialog({
  recipient,
  identity,
  onClose,
  eventId,
  refs,
  subtitle,
  noAddressText = "This author has no Lightning address on their Nostr profile, so they can't receive zaps.",
  commentPlaceholder = 'great post',
  payeePending = false,
  covered = false,
}: {
  recipient: ZapRecipient;
  identity: NonNullable<ReturnType<typeof useApp.getState>['identity']>;
  onClose: () => void;
  /** The note being zapped. Omit for a profile zap. */
  eventId?: string;
  /** What the zap is for, as NIP-73 refs on the kind:9734. */
  refs?: Nip73Refs;
  /**
   * One line under the title: what the zap is for and where it goes. A node, so
   * a caller can put text a stranger wrote (a clip's title) in a `<bdi>`.
   */
  subtitle?: ReactNode;
  /** Shown instead of the form when `recipient` has no lud16/lud06. */
  noAddressText?: string;
  /**
   * The payee is still being read (each surface opens on a hint). The
   * dialog says so, in place of `noAddressText`, and offers no Send until the
   * caller passes the address the settled read found.
   */
  payeePending?: boolean;
  /** Another pay window is on top: Send stays off, and its tap guard starts when that one closes. */
  covered?: boolean;
  commentPlaceholder?: string;
}) {
  // The zap dialog's OWN saved default (SET AS DEFAULT, below the field),
  // never a boost surface's. Both zap surfaces share it: each sends ONE
  // payment of the typed amount, so nothing multiplies it (Chad, 2026-11-25).
  // docs/money-boosts.md, "Default amounts".
  const [amount, setAmount] = useState(() => readAmountDefault('zap') ?? 100);
  const [comment, setComment] = useState('');
  const [state, setState] = useState<ZapState>('idle');
  const [err, setErr] = useState<string | null>(null);
  // The wallet was asked and never answered: the zap MAY have been paid. Send
  // stays disabled, because pressing it again is how the same sats go out twice.
  const [unanswered, setUnanswered] = useState(false);
  // WHERE THE ZAP IS, for what a close does. A NIP-57 zap is SIGNED before it
  // is paid, and a signer can take as long as its user does — or, a NIP-07
  // extension that went away, forever. The × always closed the dialog, but the
  // zap went on without it: a signature that came after the close (the user
  // approved in Clave a minute later) PAID a zap whose dialog was gone, with
  // nothing on screen to say so. Until `onPaying` nothing is paid, so a close
  // now stops the zap (`signal`) and Escape and the backdrop work too; from
  // `onPaying` the invoice is with the wallet, Escape and the backdrop are off
  // as before, and the × closes without stopping anything (ModalShell's rule).
  // The ref answers the close handler at once; the state re-renders the shell.
  const stopRef = useRef<AbortController | null>(null);
  const payingRef = useRef(false);
  // A dialog can also go away with no close: the playlist's header or the clip's
  // page that drew it goes (a note's stands in <PayWindows>). Same rule, so the same stop runs on unmount.
  // And a zap that ends later may not call the parent's `onClose` then: it would
  // close the next dialog that the reader opened on the same note.
  const goneRef = useRef(false);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    goneRef.current = false;
    return () => {
      goneRef.current = true;
      clearTimeout(closeTimer.current);
      stopUnpaid(stopRef, payingRef);
    };
  }, []);
  const [signed, setSigned] = useState(false);
  const [paying, setPaying] = useState(false);
  // The signer did not sign: the user's own choice (or no answer), nothing
  // paid. Said in the quiet colour, not as a failure.
  const [notSigned, setNotSigned] = useState(false);
  // The note card renders inside feeds, which sit in the layout's `relative z-0`
  // content wrapper, so this dialog's z-index couldn't rise above the
  // body-level mini-player (z-30) without escaping it. <ModalShell> owns the
  // portal that does the escaping.

  const canZap = !!(recipient.lud16 || recipient.lud06);
  // No wallet: the wallet modal opens on top, once, when there is someone to pay.
  useWalletFirst(canZap);
  // The wallet that will pay, as `sendZap` will pick it. None: the person has
  // not picked one (a present WebLN extension is no wallet until they do, Chad
  // 2026-12-17), so Send stays off and the boost modal's button opens the
  // wallet modal instead of a Send that can only fail. Re-read on every wallet
  // change, so a wallet connected over this dialog turns Send on.
  const setWalletOpen = useApp((s) => s.setWalletOpen);
  const [, setWalletTick] = useState(0);
  useWalletChange(() => setWalletTick((t) => t + 1), { railPref: true });
  const noWallet = pickRail() === null;
  // The tap guard (lib/use-pay-arm.ts): Send is off for 0.7 s after it first
  // shows. This dialog opens payable (the saved zap default, else 100), and
  // its Send is where the opener's finger may still be. Counted from Send's
  // first frame (`canZap`), not the dialog's: it opens before the payee's
  // address is read, and Send appears when the address does.
  const sendArm = usePayArm(PAY_ARM_MS, canZap && !covered);

  async function onZap(press?: { timeStamp?: number }) {
    // A tap inside the guard's window pays nothing, even one the browser
    // queued past the button's re-enable.
    if (!sendArm.allows(press)) return;
    if (!canZap || amount < MIN_BOOST_SATS) return;
    // Before the first await, inside the tap: iOS plays the success ping only
    // from an element unlocked during the gesture, and the ping comes seconds
    // later (docs/money-boosts.md, "Success celebration"). `appIsPlaying` is
    // read live, never captured at render.
    primeBoostSound({ appIsPlaying: useApp.getState().isPlaying });
    preloadZapBolt();
    setState('busy');
    setErr(null);
    setNotSigned(false);
    setSigned(false);
    setPaying(false);
    payingRef.current = false;
    const stop = new AbortController();
    stopRef.current = stop;
    try {
      await sendZap({
        recipientPubkey: recipient.pubkey,
        recipientLud16: recipient.lud16,
        recipientLud06: recipient.lud06,
        amountSats: amount,
        comment: comment.trim() || undefined,
        eventId,
        refs,
        relays: resolvePublishRelays(identity),
        signal: stop.signal,
        onSigned: () => setSigned(true),
        onPaying: () => { payingRef.current = true; setPaying(true); },
      });
      payingRef.current = false;
      // `sendZap` resolved, so the wallet returned a preimage: the zap is paid.
      // Celebrate ONCE and only here: a lightning bolt and the boost's ping
      // (Chad, 2026-11-25: "some kinda confirmation would be nice", then "Let's
      // just do like a Lightning bolt" — a bolt, not a boost's confetti).
      // Never on a failure, and never on an unanswered wallet: a chime over a
      // payment that may not have happened is the same false claim as a ✗ on
      // one that may have.
      const shown = fireZapBolt();
      playBoostSound({ appIsPlaying: useApp.getState().isPlaying });
      setState('done');
      // Open while the bolt is on screen, and never shorter than a boost's
      // 1.5 s: under reduced motion the bolt fades for 2.2 s, so the dialog
      // and its "✓ zapped" outlast it.
      if (!goneRef.current) closeTimer.current = setTimeout(onClose, Math.max(1500, shown + 400));
    } catch (e) {
      payingRef.current = false;
      // Closed while the signer was asked: the dialog is gone, nothing was paid.
      if (stop.signal.aborted) return;
      // `sendZap` keeps a reply timeout as `NwcIndeterminateError`: the request
      // was published and the wallet may have paid. A plain failure re-enables
      // Send; this one must not (boost invariant 11, docs/money-boosts.md).
      if (e instanceof NwcIndeterminateError) setUnanswered(true);
      setNotSigned(e instanceof ZapNotSignedError);
      setErr(getErrorMessage(e, 'zap failed'));
      setState('error');
    } finally {
      // This zap is over: a later close has nothing of it to stop.
      if (stopRef.current === stop) stopRef.current = null;
    }
  }

  function close() {
    stopUnpaid(stopRef, payingRef);
    onClose();
  }

  const zapTarget = recipient.name || shortNpub(recipient.npub, 6);
  // htmlFor/id — both fields were bare siblings, so neither had an accessible
  // name, on the dialog that sends the zap.
  const amountId = useId();
  const commentId = useId();

  return (
    // Not dismissable while paying — this is a real Lightning send. While the
    // signer is asked nothing is paid yet, so it may close (`close`).
    <ModalShell
      onClose={close}
      label={`Zap ${zapTarget}`}
      className="p-4 [--modal-pad:1rem] max-w-sm w-full"
      dismissable={state !== 'busy' || !paying}
      closeButton
    >
        {/* `pr-8` keeps the title clear of the shell's × in the corner. */}
        <header className="mb-3 pr-8">
          <h3 className="font-display text-lg">⚡ Zap {zapTarget}</h3>
          {subtitle && <p className="text-xs text-muted mt-1 break-words">{subtitle}</p>}
        </header>
        {/* What the read of the payee says, in ONE region that is always rendered, as the two
            below Send are and for the same reason. Empty (0 px) with the form. */}
        <div role="status" data-zap-payee>
          {!canZap && (payeePending ? (
            <p className="text-sm text-muted" data-zap-payee-pending>
              Reading the {eventId ? 'author' : 'maker'}&apos;s Lightning address from their Nostr profile…
            </p>
          ) : (
            <p className="text-sm text-red-400">{noAddressText}</p>
          ))}
        </div>
        {canZap && (
          <>
            <label htmlFor={amountId} className="block text-[11px] uppercase tracking-widest text-muted mb-1">amount (sats)</label>
            <input
              id={amountId}
              type="number"
              min={MIN_BOOST_SATS}
              step={1}
              value={amount}
              // Math.round: the field accepts decimals, and a fractional sat is
              // not a thing that can be sent. No clamp to the minimum here — that
              // would rewrite the field mid-keystroke; the send button gates it.
              onChange={(e) => setAmount(Math.max(0, Math.round(Number(e.target.value) || 0)))}
              className="input w-full mb-2"
            />
            <div className="flex justify-end mb-3">
              <DefaultAmountControl kind="zap" typed={amount} disabled={state === 'busy'} />
            </div>
            <div className="flex gap-2 mb-3">
              {[100, 500, 1000, 5000].map((n) => (
                <button
                  key={n}
                  onClick={() => setAmount(n)}
                  className="btn-ghost text-xs flex-1"
                >
                  {n}
                </button>
              ))}
            </div>
            <label htmlFor={commentId} className="block text-[11px] uppercase tracking-widest text-muted mb-1">comment (optional)</label>
            <input
              id={commentId}
              type="text"
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              placeholder={commentPlaceholder}
              className="input w-full mb-3"
            />
            {amount < MIN_BOOST_SATS && (
              <p className="text-[11px] text-muted mb-2">minimum {MIN_BOOST_SATS} sats</p>
            )}
            {noWallet && state !== 'done' && (
              <button
                type="button"
                onClick={() => setWalletOpen(true)}
                className="btn-mini w-full justify-center mb-2 border-nostr/60 text-nostr hover:border-nostr hover:text-nostr"
                data-zap-no-wallet
              >
                ⚡ NO WALLET — CONNECT ONE
              </button>
            )}
            <button
              onClick={onZap}
              disabled={!sendArm.armed || noWallet || state === 'busy' || state === 'done' || unanswered || amount < MIN_BOOST_SATS}
              // Dimmed only for "no wallet": that off state lasts until a pick,
              // so it must look off. The tap guard, "paying…" and "✓ zapped"
              // keep the full colour, as before.
              className={`btn-bolt w-full${noWallet ? ' opacity-40' : ''}`}
              data-zap-done={state === 'done' ? '' : undefined}
            >
              {state === 'busy' ? (signed ? 'paying…' : 'asking your signer…') : state === 'done' ? `✓ zapped ${amount} sats ⚡` : unanswered ? 'check your wallet' : `Send ${amount} sats`}
            </button>
            {/* The result of Send is a status message (WCAG 4.1.3), and the button it
                came from goes disabled, so a screen reader would hear nothing. Both
                regions are ALWAYS rendered: a region mounted together with its text is
                often not announced. The alert is empty (0 px) until a failure. */}
            <div role="alert" data-zap-alert>
              {err && (notSigned
                ? <p className="text-xs text-muted mt-2" data-zap-not-signed>Not sent: {err}.</p>
                : <p className="text-xs text-red-400 mt-2">{err}</p>)}
              {unanswered && (
                <p className="text-xs text-muted mt-2">
                  Your wallet did not answer, so this zap may have been paid. Check your wallet before you zap again.
                </p>
              )}
            </div>
            <p role="status" className="sr-only" data-zap-status>
              {state === 'busy' ? (signed ? 'Paying…' : 'Asking your signer…') : state === 'done' ? `Zapped ${amount} sats.` : ''}
            </p>
          </>
        )}
    </ModalShell>
  );
}
