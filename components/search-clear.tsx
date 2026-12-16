'use client';

import type { RefObject } from 'react';

/**
 * The × that clears a search box — ONE drawing for every search and filter box
 * in the app (Chad, 2026-12-16, beta on the iPhone: "That search box needs an X
 * on the far right to clear it", then "All boxes should have an X to clear them
 * that's in the search box to the far right").
 *
 * HOW TO USE IT. Put the input and this button in one `relative` box that holds
 * nothing else, give the input `SEARCH_CLEAR_PAD` (room for the ×, so typed
 * text never runs under it), and pass the input's ref:
 *
 *   <div className="relative">
 *     <input ref={ref} type="text" enterKeyHint="search" className={`input ${SEARCH_CLEAR_PAD}`} … />
 *     <SearchClear value={q} onClear={() => setQ('')} inputRef={ref} />
 *   </div>
 *
 * - The box is `type="text"` with `enterKeyHint="search"`, never
 *   `type="search"`: WebKit and Chrome paint their own cancel control on a
 *   search input, so the box would show two × (and `app/globals.css` hides that
 *   control for any `type="search"` left anywhere).
 * - Never put this button inside a `<label>`: a button is a labelable element,
 *   so the label would hold two controls. Name the input with `htmlFor` on the
 *   label or with `aria-label`.
 * - It shows only while the box has text, it is 44px wide and as tall as the
 *   box (WCAG 2.5.8's 24×24 at the smallest box, a 26px transcript search), and
 *   it sits at the far right INSIDE the box.
 * - It keeps the focus in the box: `mousedown` is cancelled, so the box never
 *   blurs (on a phone the keyboard stays up), and the click puts the focus back
 *   in case a browser moved it anyway. The focus call is inside the tap, which
 *   is what iOS needs to keep its keyboard.
 */
export const SEARCH_CLEAR_PAD = 'pr-11';

export function SearchClear({
  value,
  onClear,
  inputRef,
  label = 'Clear search',
  disabled = false,
}: {
  value: string;
  onClear: () => void;
  inputRef: RefObject<HTMLInputElement | null>;
  /** The button's accessible name. */
  label?: string;
  /** No × while the box itself is disabled. */
  disabled?: boolean;
}) {
  if (!value || disabled) return null;
  return (
    <button
      type="button"
      aria-label={label}
      data-search-clear
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => {
        onClear();
        inputRef.current?.focus();
      }}
      className="absolute inset-y-0 right-0 flex w-11 min-h-6 items-center justify-center text-lg leading-none text-muted hover:text-bone focus-visible:text-bone"
    >
      <span aria-hidden="true">×</span>
    </button>
  );
}
