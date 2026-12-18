'use client';

import { useEffect, useRef } from 'react';
import { useApp } from '@/lib/store';
import { pickRail } from '@/lib/v4v/boost';

/**
 * A pay dialog opened with NO wallet opens the wallet modal ON TOP of itself,
 * once. Called by every dialog that pays — `<BoostModal>`, `<BoostAllModal>`,
 * `<ZapDialog>` — so every BOOST and ZAP button on every route, on both brands
 * and inside the Android and iOS shells, gets it from one place, and a new
 * surface that renders one of those dialogs cannot forget it.
 *
 * Asked for on 2026-12-07 by the owner, from an iPhone: "if my wallet's not
 * connected and there's a boost option, if I just click boost, it takes me to
 * the connect thing ... site wide". The dialog already carried
 * "⚡ NO WALLET — CONNECT ONE", one press further in; he had gone back to the
 * home screen to connect instead.
 *
 * WHY ON TOP, AND NEVER "WALLET FIRST, THEN THE BOOST". `<WalletModal>` closes
 * itself when a wallet connects (`handleConnected` → `onClose`), and a modal
 * opened in the same step as another one's close is closed by that close's
 * history step (#617, docs/ui.md). Stacked, the wallet closes onto the dialog
 * that was already open, and `useWalletChange` in that dialog picks the new
 * rail without losing the amount or the message. It is the path the
 * "⚡ NO WALLET — CONNECT ONE" button has always taken; this only takes it
 * without the press.
 *
 * WHAT "NO WALLET" MEANS IS `pickRail() === null` — the dialog's own first rail,
 * the same answer the payment gets. A WebLN extension that is only present is
 * no wallet: the person picks it by a press, and the pick (`bmb:webln_picked`)
 * stays across reloads (Chad, 2026-12-17; docs/wallets.md). So a person with an
 * extension and no pick IS sent to connect, and the WebLN row there picks it;
 * a person who picked it pays and is not sent.
 *
 * NOT WHILE A WALLET IS COMING BACK (`walletRestoring`). That flag is set only on
 * positive evidence that this account had a wallet last session, and the
 * restore can take seconds behind a signer that is reconnecting (the case that
 * was on the owner's screen). The dialog's `useWalletChange` brings the rail in
 * when it lands; offering "connect a wallet" over one would be a lie.
 *
 * ONCE PER OPEN. A wallet modal dismissed without connecting stays dismissed:
 * in a boost or zap dialog its own ⚡ NO WALLET button is the way back to it. The ref also absorbs React
 * StrictMode's second effect run in development.
 *
 * `ready` is false while the dialog has nobody it could pay — a zap whose
 * recipient has no Lightning address, or whose address is still being looked up.
 * Connecting a wallet there would be a detour to a dead end, so the ask waits
 * for the first render that can pay, and is still made only once.
 *
 * The wallet modal's own gates are untouched: it opens exactly as a press of the
 * wallet button would, so the NWC form's backup read still waits for a tap
 * under a signer that may not decrypt unattended (`autoRestore`, wallets.md).
 */
export function useWalletFirst(ready = true): void {
  const asked = useRef(false);
  useEffect(() => {
    if (!ready || asked.current) return;
    asked.current = true;
    const s = useApp.getState();
    if (s.walletOpen || s.walletRestoring) return;
    if (pickRail() !== null) return;
    s.setWalletOpen(true);
  }, [ready]);
}
