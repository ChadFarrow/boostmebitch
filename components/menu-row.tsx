'use client';

import { createContext, useContext, type MouseEvent, type ReactNode } from 'react';
import Link from 'next/link';

/**
 * True inside the settings page (`<SettingsPage>`): the same rows, at page size. A label is
 * 16px and a value 13px, a row is 56px or more, and a switch is a `switch`, because a page is
 * no menu. A context, so one row component serves the menu, the wallet window and the page.
 */
export const PageRows = createContext(false);

/** The colour of what is ON: Nostr magenta, Lightning yellow, or neither (a general setting). */
export type RowTone = 'nostr' | 'bolt';

/**
 * THE ONE ROW LOOK of the two top-right menus and of the settings page.
 *
 * Asked for by Chad, 2026-12-06: "each little setting has its own color scheme
 * and style", with the wallet's first screen as the model ("lightning one here
 * is nice and consistent", `<WalletRow>` in `components/wallet-modal.tsx`).
 * Every row renders through this, so they cannot drift apart again: one glyph cell, one label line, the value on its
 * own line under it, a divider, and a trailing slot (`›`, an ON/OFF box, or
 * nothing).
 *
 * - At least 52px, a full thumb's height. The value goes UNDER the label:
 *   beside it, a 320px menu wrapped label and value to three lines (#806).
 * - The glyph is magenta (`nostr`) because this is the Nostr menu, as every
 *   wallet glyph is yellow (`bolt`). A Lightning row in this menu passes
 *   `glyphClass="text-bolt"` (Chad: Lightning yellow, Nostr magenta).
 * - The hover colour is for a device that HOVERS only
 *   (`[@media(hover:hover)]`). iOS Safari keeps `:hover` on the last element a
 *   finger tapped, which is the likely reason one row's label was magenta in
 *   Chad's photo of 2026-12-06 (not reproduced on a device): it read as one
 *   more colour scheme. Tailwind's `hoverOnlyWhenSupported` is NOT set: it
 *   would change every `hover:` in the app.
 * - Report a bug and Sign out take SVG icons, never a text glyph: the glyph
 *   cell is `aria-hidden` but still in the button's `textContent`, and
 *   `e2e:accountmenu` and other scripts find those two by exact text.
 *
 */
export function MenuRowFrame({
  id,
  glyph,
  glyphClass = 'text-nostr',
  label,
  value,
  valueWarn = false,
  note,
  trailing,
  muted = false,
  role,
  checked,
  data,
  onClick,
  href,
  current = false,
  expanded,
  controls,
  disabled = false,
  rowRef,
}: {
  /** `data-menu-row`: how tests and the focus return find the row. */
  id: string;
  glyph: ReactNode;
  glyphClass?: string;
  label: ReactNode;
  value?: ReactNode;
  valueWarn?: boolean;
  /** One more line under the value: "Default: on" on Settings › Nostr. */
  note?: ReactNode;
  trailing?: ReactNode;
  /** The label in the secondary colour (Sign out). */
  muted?: boolean;
  /** `menuitem` for each row of a `role="menu"`; `switch`: the same row outside a menu. */
  role?: 'menuitem' | 'menuitemcheckbox' | 'switch';
  /** `aria-checked`, for a `menuitemcheckbox` and a `switch`. */
  checked?: boolean;
  /** Extra `data-*` attributes a caller's tests select by. */
  data?: Record<`data-${string}`, string>;
  /** Absent: a row that only says something, the same look and nothing to press. */
  onClick?: (e: MouseEvent<HTMLElement>) => void;
  /** The row is a link: a page of the settings, or a page of the app. */
  href?: string;
  /** The link of the page that is open (`aria-current`). */
  current?: boolean;
  /** The row opens something under itself: `aria-expanded`, and what it opens. */
  expanded?: boolean;
  controls?: string;
  disabled?: boolean;
  rowRef?: (el: HTMLButtonElement | null) => void;
}) {
  const page = useContext(PageRows);
  const box = `w-full ${page ? 'min-h-14 text-base leading-snug' : 'min-h-[52px] text-sm'} py-2 flex items-center gap-3 border-b border-bone/15 text-left ${muted ? 'text-muted' : ''}`;
  const small = page ? 'text-[0.8125rem] leading-normal' : 'text-[11px]';
  const hover = page ? '[@media(hover:hover)]:hover:bg-bone/5' : '[@media(hover:hover)]:hover:text-nostr';
  const inside = (
    <>
      <span aria-hidden data-row-glyph className={`${page ? 'w-5' : 'w-4'} shrink-0 flex justify-center ${glyphClass}`}>{glyph}</span>
      <span className="min-w-0 flex-1">
        <span data-row-label className="block">{label}</span>
        {value && (
          <span data-row-value className={`block ${small} ${valueWarn ? 'text-nostr' : 'text-muted'}`}>{value}</span>
        )}
        {note && <span data-row-note className={`block ${small} text-muted mt-0.5`}>{note}</span>}
      </span>
      {trailing}
    </>
  );
  if (href) {
    return (
      <Link href={href} onClick={onClick} role={page ? undefined : role} aria-current={current ? 'page' : undefined} data-menu-row={id} {...data} className={`${box} ${hover}`}>
        {inside}
      </Link>
    );
  }
  if (!onClick) return <div data-menu-row={id} {...data} className={box}>{inside}</div>;
  return (
    <button
      ref={rowRef}
      type="button"
      role={page ? (role === 'menuitemcheckbox' ? 'switch' : role === 'menuitem' ? undefined : role) : role}
      aria-expanded={expanded}
      aria-controls={controls}
      disabled={disabled}
      aria-checked={role === 'menuitemcheckbox' || role === 'switch' ? checked : undefined}
      data-menu-row={id}
      onClick={onClick}
      {...data}
      className={`${box} ${hover} disabled:opacity-50`}
    >
      {inside}
    </button>
  );
}

/** The `›` of a row that opens a page or a window; `▾` while what a row opens under itself shows. */
export function RowChevron({ open = false }: { open?: boolean }) {
  return <span aria-hidden className="text-muted shrink-0">{open ? '▾' : '›'}</span>;
}

const TONE_ON: Record<RowTone, string> = {
  nostr: 'border-nostr text-nostr',
  bolt: 'border-bolt text-bolt',
};

/** The ON/OFF box: the one look of a switch in the menus, the wallet window and the settings page.
 *  ON is pink (Chad, 2026-12-27: "have the pink like the other ones do on other tabs"), and yellow
 *  only where the switch spends sats. `idleWord`: it is on, under a main switch that is off, so
 *  nothing happens now. Then it has that word and a dashed grey border, never the look of ON. */
export function OnOffBox({ on, tone = 'nostr', idleWord }: { on: boolean; tone?: RowTone; idleWord?: string }) {
  const page = useContext(PageRows);
  return (
    <span
      aria-hidden
      data-row-onoff
      className={`shrink-0 font-mono uppercase tracking-wider rounded border text-center ${
        page ? 'text-xs px-2 py-1 min-w-[2.75rem]' : 'text-[11px] px-1.5 py-0.5'
      } ${on && !idleWord ? TONE_ON[tone] : `border-bone/40 text-muted ${on ? 'border-dashed' : ''}`}`}
    >
      {on ? idleWord ?? 'On' : 'Off'}
    </span>
  );
}
