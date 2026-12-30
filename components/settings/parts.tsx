'use client';

import type { ReactNode } from 'react';
import type { RowTone } from '../menu-row';

/** A group's name and what it is about, then its sections (components/settings/settings-page.tsx). */
export function Section({ title, children, note }: { title: string; children: ReactNode; note?: ReactNode }) {
  return (
    <section className="mt-7 first:mt-5">
      <h3 className="text-xs uppercase tracking-[0.12em] text-muted pb-2 border-b border-bone/15">{title}</h3>
      {children}
      {note && <p className="text-[0.8125rem] leading-normal text-muted mt-2">{note}</p>}
    </section>
  );
}

/** What a control below a row says or holds, in line with the row's words. */
export function UnderRow({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <div className={`py-3 pl-8 border-b border-bone/15 ${className}`}>{children}</div>;
}

const PRESSED: Record<RowTone, string> = {
  nostr: 'border-nostr text-nostr',
  bolt: 'border-bolt text-bolt',
};

export interface Segment<T extends string> { value: T; label: string; disabled?: boolean }

/** One choice of two or three, each at least 44px high, and never narrower than its longest word
 *  (text at 200%). `value` null: nothing is chosen yet. */
export function Segmented<T extends string>({ labelledBy, options, value, onChange, tone }: {
  labelledBy: string;
  options: readonly Segment<T>[];
  value: T | null;
  onChange: (v: T) => void;
  tone: RowTone;
}) {
  return (
    <div role="group" aria-labelledby={labelledBy} className="flex flex-wrap gap-2 mt-2">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={value === o.value}
          disabled={o.disabled}
          onClick={() => onChange(o.value)}
          className={`flex-1 min-w-min min-h-11 px-1 border font-mono text-xs uppercase tracking-wide transition active:translate-y-px disabled:opacity-40 ${
            value === o.value ? PRESSED[tone] : 'border-bone/40 text-bone'
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** A question with its choice under it: "When I boost [My feed] [Anonymous] [Don't post]". */
export function ChoiceRow<T extends string>({ id, glyph, glyphClass = '', label, help, children, ...choice }: {
  id: string;
  glyph?: ReactNode;
  glyphClass?: string;
  label: string;
  help?: ReactNode;
  options: readonly Segment<T>[];
  value: T | null;
  onChange: (v: T) => void;
  tone: RowTone;
  children?: ReactNode;
}) {
  const labelId = `choice-${id}`;
  return (
    <div data-choice={id} className="py-3 border-b border-bone/15">
      <div className="flex items-center gap-3 text-base leading-snug">
        <span aria-hidden className={`w-5 shrink-0 flex justify-center ${glyphClass}`}>{glyph}</span>
        <span id={labelId}>{label}</span>
      </div>
      <Segmented labelledBy={labelId} {...choice} />
      {help && <p className="text-[0.8125rem] leading-normal text-muted mt-2">{help}</p>}
      {children}
    </div>
  );
}
