'use client';

import { useEffect, useState } from 'react';
import { getErrorMessage } from '@/lib/util';
import { isWeblnChosen, subscribeWebln, weblnDisable, weblnEnable } from '@/lib/v4v/webln';
import { RailBalance } from './wallet-balance';

interface Props {
  mode: 'form' | 'card';
  onConnected?: () => void;
  onDisconnected?: () => void;
  /** Which half of the connected card shows, as on `<NwcWallet>`. */
  part?: 'main' | 'settings' | 'none';
}

export function WeblnWallet({ mode, onConnected, onDisconnected, part = 'main' }: Props) {
  const [enabling, setEnabling] = useState(false);
  // "Connected" is the person's pick on this device (`isWeblnChosen`), which a
  // reload keeps; `enable()` itself waits for the next payment or press.
  const [enabled, setEnabled] = useState(isWeblnChosen());
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => subscribeWebln(() => setEnabled(isWeblnChosen())), []);

  async function enable() {
    setErr(null); setEnabling(true);
    try {
      await weblnEnable();
      setEnabled(true);
      onConnected?.();
    } catch (e) {
      setErr(getErrorMessage(e, 'enable failed'));
    } finally { setEnabling(false); }
  }

  function disconnect() {
    weblnDisable();
    onDisconnected?.();
  }

  if (mode === 'card') {
    if (!enabled) return null;
    return (
      <div className="space-y-2">
        {/* The halves, as on <NwcWallet>: `hidden`, never a display class. */}
        <div hidden={part !== 'main'} data-card-part="main">
          <RailBalance rail="webln" />
        </div>
        <div hidden={part !== 'settings'} className="space-y-2" data-card-part="settings">
          <div className="text-[11px] text-muted">WebLN enabled for this site.</div>
          <button
            onClick={disconnect}
            // `py-1.5` is a TOUCH TARGET, not spacing — see <CollapsibleHeading>
            // in lists/grouping.tsx. text-[11px] is a 16.5px line box, which is
            // under WCAG 2.5.8's 24x24 floor with no vertical padding. 16.5 + 12 = 28.5.
            className="btn-mini"
          >
            Disconnect
          </button>
        </div>
      </div>
    );
  }

  // mode === 'form'
  if (enabled) return null;
  return (
    <div className="space-y-2">
      <div className="text-xs text-bone/70 leading-relaxed">WebLN extension detected.</div>
      <button onClick={enable} disabled={enabling} className="btn-ghost disabled:opacity-30">
        {enabling ? 'Enabling…' : 'Enable for this site'}
      </button>
      {err && <div className="text-[11px] text-nostr/80">{err}</div>}
    </div>
  );
}
