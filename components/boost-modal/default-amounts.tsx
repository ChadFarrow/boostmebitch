'use client';
import { useEffect, useId, useState } from 'react';
import { storage, subscribeAmountDefaults, type AmountDefaultKind } from '@/lib/storage';
import { MIN_BOOST_SATS, readAmountDefault } from './amount-input';

/**
 * "Amounts to start with", on Settings › Wallet and payments: the amount that a boost and a
 * zap OPEN with. The surfaces set the same keys from their
 * own SET AS DEFAULT control (`<DefaultAmountControl>`); both read and write
 * through `storage.amountDefault` and re-read on `subscribeAmountDefaults`,
 * because a surface and this page can be open in two tabs.
 *
 * One field per surface, never a shared one. BOOST ALL has no field here (Chad, 2026-12-29:
 * "remove this setting - Boost all, per track"): its number, PER TRACK, is set, changed and
 * cleared in its own window alone. docs/money-boosts.md, "Default amounts".
 *
 * A field commits on blur or Enter, like the streaming rate beside it. Blank
 * clears the default; a number under the minimum is refused and the field goes
 * back to the saved value. Nothing here sends anything.
 */
const ROWS: { kind: AmountDefaultKind; label: string }[] = [
  { kind: 'boost', label: 'Boost' },
  { kind: 'zap', label: 'Zap' },
];

export function DefaultAmounts() {
  const hintId = useId();
  return (
    <div data-default-amounts>
      {ROWS.map((row) => (
        <DefaultAmountRow key={row.kind} kind={row.kind} label={row.label} hintId={hintId} />
      ))}
      <p id={hintId} className="text-[0.8125rem] leading-normal text-muted mt-2">
        The amount each one opens with. Blank means none: a boost opens blank, a zap opens
        at 100. Minimum {MIN_BOOST_SATS} sats. Nothing is sent until you press Send.
      </p>
    </div>
  );
}

function DefaultAmountRow({
  kind,
  label,
  hintId,
}: {
  kind: AmountDefaultKind;
  label: string;
  hintId: string;
}) {
  const id = useId();
  const [saved, setSaved] = useState<number | null>(() => readAmountDefault(kind));
  const [draft, setDraft] = useState(() => (saved === null ? '' : String(saved)));
  const [visitOnly, setVisitOnly] = useState(() => storage.amountDefault.isEphemeral(kind));

  useEffect(() => subscribeAmountDefaults(() => {
    const n = readAmountDefault(kind);
    setSaved(n);
    setDraft(n === null ? '' : String(n));
    setVisitOnly(storage.amountDefault.isEphemeral(kind));
  }), [kind]);

  function commit() {
    if (!draft) {
      if (saved !== null) storage.amountDefault.clear(kind);
      return;
    }
    const n = Number(draft);
    if (!Number.isSafeInteger(n) || n < MIN_BOOST_SATS) {
      setDraft(saved === null ? '' : String(saved));
      return;
    }
    if (n !== saved) storage.amountDefault.set(kind, n);
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 min-h-14 py-1.5 pl-8 border-b border-bone/15">
      <label htmlFor={id} className="text-base grow basis-24">{label}</label>
      <span className="inline-flex items-center gap-1.5 ml-auto">
        {visitOnly && saved !== null && (
          <span className="text-[11px] text-bolt/80">this visit only</span>
        )}
        <input
          id={id}
          type="text"
          inputMode="numeric"
          pattern="[0-9]*"
          aria-describedby={hintId}
          placeholder="none"
          className="input !w-24 min-h-11 text-base text-right tabular-nums"
          value={draft}
          onChange={(e) => setDraft(e.target.value.replace(/\D/g, ''))}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur();
          }}
        />
        <span className="text-[11px] text-muted">sats</span>
      </span>
    </div>
  );
}
