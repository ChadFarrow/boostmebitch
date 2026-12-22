'use client';

import type { ReactNode } from 'react';

/**
 * Which menu a shared row sits in. The three switch rows (spam, New count,
 * theme) are in BOTH top-right menus: `'dropdown'` is the signed-out
 * "Sign in ▾" dropdown's own look (`auth-control.tsx`, unchanged), and
 * `'account'` is the row look below.
 */
export type MenuLook = 'dropdown' | 'account';

/**
 * THE ONE ROW LOOK of the account menu (`components/nostr-auth/account-menu.tsx`).
 *
 * Asked for by Chad, 2026-12-06: "each little setting has its own color scheme
 * and style", with the wallet's first screen as the model ("lightning one here
 * is nice and consistent", `<WalletRow>` in `components/wallet-modal.tsx`).
 * Every row of the menu's first screen — the rows that open a screen, the
 * three switches, Report a bug and Sign out — renders through this, so they
 * cannot drift apart again: one glyph cell, one label line, the value on its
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
 * Import-free leaf (React types only).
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
  rowRef,
}: {
  /** `data-menu-row`: how tests and the focus return find the row. */
  id: string;
  glyph: ReactNode;
  glyphClass?: string;
  label: ReactNode;
  value?: ReactNode;
  valueWarn?: boolean;
  /** One more line under the value: "Default: on" on "Nostr settings". */
  note?: ReactNode;
  trailing?: ReactNode;
  /** The label in the secondary colour (Sign out). */
  muted?: boolean;
  /** `switch`: the same row outside a menu (the wallet's Spark backup). */
  role?: 'menuitem' | 'menuitemcheckbox' | 'switch';
  /** `aria-checked`, for a `menuitemcheckbox` and a `switch`. */
  checked?: boolean;
  /** Extra `data-*` attributes a caller's tests select by. */
  data?: Record<`data-${string}`, string>;
  /** Absent: a row that only says something, the same look and nothing to press. */
  onClick?: () => void;
  rowRef?: (el: HTMLButtonElement | null) => void;
}) {
  const box = `w-full min-h-[52px] py-2 flex items-center gap-3 border-b border-bone/15 text-left text-sm ${muted ? 'text-muted' : ''}`;
  const inside = (
    <>
      <span aria-hidden data-row-glyph className={`w-4 shrink-0 flex justify-center ${glyphClass}`}>{glyph}</span>
      <span className="min-w-0 flex-1">
        <span data-row-label className="block">{label}</span>
        {value && (
          <span data-row-value className={`block text-[11px] ${valueWarn ? 'text-nostr' : 'text-muted'}`}>{value}</span>
        )}
        {note && <span data-row-note className="block text-[11px] text-muted mt-0.5">{note}</span>}
      </span>
      {trailing}
    </>
  );
  if (!onClick) return <div data-menu-row={id} {...data} className={box}>{inside}</div>;
  return (
    <button
      ref={rowRef}
      type="button"
      role={role}
      aria-checked={role === 'menuitemcheckbox' || role === 'switch' ? checked : undefined}
      data-menu-row={id}
      onClick={onClick}
      {...data}
      className={`${box} [@media(hover:hover)]:hover:text-nostr`}
    >
      {inside}
    </button>
  );
}

/** The `›` of a row that opens a screen inside the menu. */
export function RowChevron() {
  return <span aria-hidden className="text-muted shrink-0">›</span>;
}

/**
 * The ON/OFF box of a switch row in the account menu: magenta while on, the
 * Nostr colour of the menu it sits in. The signed-out "Sign in ▾" dropdown
 * keeps its own yellow box (the rows' default `look`).
 */
export function OnOffBox({ on }: { on: boolean }) {
  return (
    <span
      aria-hidden
      data-row-onoff
      className={`shrink-0 text-[11px] font-mono uppercase tracking-wider px-1.5 py-0.5 rounded border ${
        on ? 'border-nostr text-nostr' : 'border-bone/40 text-muted'
      }`}
    >
      {on ? 'On' : 'Off'}
    </span>
  );
}
