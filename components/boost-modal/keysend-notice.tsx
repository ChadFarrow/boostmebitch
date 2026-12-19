'use client';
import { useEffect, useReducer, useRef } from 'react';
import { askNwcMethods, keysendCapability, type Rail } from '@/lib/v4v/boost';
import { nwcConnectionId } from '@/lib/v4v/nwc-state';
import { useWalletChange } from '@/lib/use-wallet-change';
import { noKeysendGap, noKeysendText, type PayableLeg } from '@/lib/util';

/**
 * Before the press: what this wallet cannot pay, when it is KNOWN to have no
 * keysend. "This wallet can pay 20 of 420 sats. It has no keysend, so it cannot
 * pay CityBeach and DV." It was said only in the wallet window, which nobody
 * reads while boosting.
 *
 * Information, never a gate: SEND works as before. `'unknown'` says nothing,
 * because an NWC wallet may leave `methods` out of its `get_info` and still pay
 * a keysend.
 *
 * The NWC list is asked for once per open sheet, unless the stored one already
 * names `pay_keysend`: a stored "no" can be old, and this line states it as a
 * fact. `get_info` moves no sats, and it uses the connection the balance read
 * has open.
 */
export function KeysendNotice({
  rail,
  legs,
  totalSats,
}: {
  rail: Rail | null;
  /** Every leg this boost would pay: the objects the rows and the send use. */
  legs: readonly PayableLeg[];
  /** All the sats the press would spend. */
  totalSats: number;
}) {
  const [, repaint] = useReducer((n: number) => n + 1, 0);
  useWalletChange(repaint);
  const gap = noKeysendGap(legs);
  const wallet = rail === 'nwc' && gap ? nwcConnectionId() : null;
  const asked = useRef<string | null>(null);
  useEffect(() => {
    if (!wallet || asked.current === wallet || keysendCapability('nwc') === 'yes') return;
    asked.current = wallet;
    void askNwcMethods().then(repaint);
  }, [wallet]);

  if (!rail || !gap || keysendCapability(rail) !== 'no') return null;
  return (
    <p className="text-xs text-bolt/80 leading-snug break-words" data-keysend-notice>
      {noKeysendText(gap, totalSats)}
    </p>
  );
}
