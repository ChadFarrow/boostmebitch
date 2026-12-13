'use client';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useMenuKeys } from './use-menu-keys';
import { createPortal } from 'react-dom';

/**
 * One choice out of a fixed set: a button naming the current choice, and a menu.
 *
 * TWO SURFACES USE IT and that is the whole reason it exists here rather than
 * inside either. The search box's content-type selector and `/favorites`'
 * library filter are the same control — a short list of mutually exclusive
 * options over a list the user is looking at — and both arrived at the same
 * shape by the same route. Each shipped as a ROW of chips, and each row ran off
 * the edge of a phone: the search chips wrapped to two lines at 320px, a filter
 * standing taller than the box it filters, and the favorites row (up to sixteen
 * segments once every medium carries three) clipped mid-word at 390px with
 * `⚡ N…` and `PO…` sliced in half. A row that scrolls does not read as
 * scrollable when its last option is cut, it reads as broken — and the options
 * past the cut are exactly the ones nobody thinks to look for.
 *
 * A menu states the current choice in one word and costs one line at every
 * width. It is also how podcastindex.org presents the same choice, which is
 * worth something by itself: these users are already reading that site.
 *
 * **`role="menuitemradio"`, not `menuitem`.** This is one choice out of a fixed
 * set, and `aria-checked` is what makes the ✓ mean something to a screen reader
 * rather than being decoration next to a name.
 *
 * **Dismissal is the mousedown-outside + Escape pair**, and it needs both:
 * Escape alone strands the menu open under a thumb, and click-outside alone
 * strands it open for anyone on a keyboard. Both tests are `?.` so an unmounted
 * trigger closes rather than no-ops — see the MORE menu in
 * `episode-detail-view.tsx` for the leak that guard exists to prevent.
 *
 * **It PORTALS to `document.body`.** `app/layout.tsx` wraps `{children}` in
 * `relative z-0`, a stacking context, so nothing a page renders can rise above
 * `<TabBar>`'s `z-30` however high its own z-index. Both of today's callers sit
 * near the top of their page and would get away with `absolute`; a third one
 * lower down would not, and would fail by being painted under the dock rather
 * than by erroring.
 */
export type SelectOption<T extends string> = {
  id: T;
  /** The word in the menu. */
  label: string;
  /**
   * A glyph before the word, in the row's own colour — it follows the ✓ row to
   * bolt and the hovered row to bone. **When ANY option has one, EVERY row
   * keeps the slot**, so the words still start at one x: the search menu's
   * `♫ MUSIC` and `⚡ NPUB` were the only two with a glyph, and their words
   * began a glyph and a space to the right of ALL's. The trigger shows it too,
   * so the closed button and the open menu name the mode the same way.
   */
  icon?: ReactNode;
  /**
   * What the TRIGGER says when this option is active. Defaults to `label`.
   * An indented option needs it: "albums" alone does not say which medium's.
   */
  triggerLabel?: string;
  /** Dimmed trailing number. Omitted rather than rendered as 0. */
  count?: number;
  /** A sub-choice of the option above it — one indent step, no separators. */
  indent?: boolean;
  /**
   * Offered but not choosable. It still RENDERS: a control that hides the
   * option it is withholding cannot explain itself, and `title` is where the
   * reason goes. Never disable the option that is currently active — that
   * reads as a broken app rather than a withheld feature.
   */
  disabled?: boolean;
  /** Tooltip on the row, and on the trigger while this option is active. */
  title?: string;
};

export function SelectMenu<T extends string>({
  options,
  active,
  onChange,
  label,
  placeholder,
  className = '',
  triggerClassName = '',
}: {
  options: SelectOption<T>[];
  /**
   * `null` is a real state and is NOT the first option. The favorites privacy
   * control is the case: an account that has never chosen is not Public, and
   * showing Public selected tells the user something about their data that is
   * not true yet. With `active` null nothing is checked and the trigger says
   * `placeholder`.
   */
  active: T | null;
  onChange: (id: T) => void;
  /** Names the control for a screen reader: "Search type: music". */
  label: string;
  /** Trigger text while `active` is null. Required to reach that state. */
  placeholder?: string;
  /** Positioning for the wrapper. */
  className?: string;
  /**
   * Appended to the trigger's `.btn-mini`. For HEIGHT, so the menu can match
   * the row it is in — the favorites filter sits beside a 44px input and a
   * 44px sort toggle, and a 27px control centred between them reads as
   * something dropped in rather than placed. Not for restyling the trigger:
   * `.btn-mini` is what makes every one of these look like the same control.
   */
  triggerClassName?: string;
}) {
  const [open, setOpen] = useState(false);
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [at, setAt] = useState<{ top?: number; bottom?: number; left: number; width: number } | null>(null);
  const close = useCallback(() => setOpen(false), []);
  // Arrow keys, Home/End, and focus that goes INTO the menu on open and back to
  // the trigger on close — a `role="menu"` promised those. See the hook.
  useMenuKeys({ open, menuRef, triggerRef: btnRef, close });
  const current = active === null ? null : options.find((o) => o.id === active);
  const withIcons = options.some((o) => o.icon);

  // Measured from the trigger, and again on scroll and resize: a `fixed`
  // element does not follow the page. Below when there is room, above
  // otherwise, and never wider than the viewport allows.
  const place = useCallback(() => {
    const el = btnRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const left = Math.min(r.left, Math.max(8, window.innerWidth - 8 - 220));
    const width = Math.min(280, window.innerWidth - left - 8);
    const below = window.innerHeight - r.bottom;
    setAt(
      below >= 220 || below >= r.top
        ? { top: r.bottom + 4, left, width }
        : { bottom: window.innerHeight - r.top + 4, left, width },
    );
  }, []);

  useEffect(() => {
    if (!open) return;
    place();
    function onMouseDown(e: MouseEvent) {
      const t = e.target as Node;
      if (btnRef.current?.contains(t) || menuRef.current?.contains(t)) return;
      setOpen(false);
    }
    function onKey(e: KeyboardEvent) { if (e.key === 'Escape') setOpen(false); }
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKey);
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', place, true);
      window.removeEventListener('resize', place);
    };
  }, [open, place]);

  const triggerText = current ? current.triggerLabel ?? current.label : placeholder;
  if (!triggerText) return null;

  return (
    <div className={`relative ${className}`}>
      <button
        ref={btnRef}
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`${label}: ${triggerText}`}
        title={current?.title}
        className={`btn-mini ${triggerClassName}`}
      >
        <span className="inline-flex items-center gap-1.5 text-bone">
          {current?.icon ? <span className="flex" aria-hidden>{current.icon}</span> : null}
          {triggerText}
        </span>
        {current?.count === undefined ? null : <span className="opacity-60">{current.count}</span>}
        <span className="text-[11px] opacity-40">{open ? '▴' : '▾'}</span>
      </button>

      {open && at && createPortal(
        <div
          ref={menuRef}
          role="menu"
          // `max-h` + scroll because the favorites list is as long as the
          // library has media; the search box's five never reach it.
          className="fixed z-40 card bg-ink p-1 shadow-xl max-h-[60vh] overflow-y-auto overscroll-contain"
          style={{ top: at.top, bottom: at.bottom, left: at.left, width: at.width }}
        >
          {/* Each row is 44px tall (`min-h-11`), flush with the next (Apple
              HIG check 2026-12-10, finding 9; Chad, 2026-12-11: "9 fix"). At
              `py-2` they were 32px rows with no gap, so a `.hit-44` would only
              have moved taps onto the neighbour row; a taller row is the one
              fix. The six search types make the menu 72px taller. */}
          {options.map((o) => (
            <button
              key={o.id}
              type="button"
              role="menuitemradio"
              aria-checked={o.id === active}
              disabled={o.disabled}
              title={o.title}
              onClick={() => { onChange(o.id); setOpen(false); }}
              className={`flex w-full min-h-11 items-center gap-2 py-2 pr-2 text-left text-xs font-mono uppercase tracking-wider transition ${
                o.indent ? 'pl-7' : 'pl-2'
              } ${
                o.disabled
                  ? 'text-muted/40 cursor-not-allowed'
                  : o.id === active
                    ? 'text-bolt'
                    : 'text-muted hover:bg-bone/5 hover:text-bone'
              }`}
            >
              {/* A fixed gutter for the ✓, so every label starts at the same x
                  whether or not its row is the checked one. A tick that shifts
                  the text makes the list appear to jitter as you move down it. */}
              <span className="w-3 shrink-0" aria-hidden>{o.id === active ? '✓' : ''}</span>
              {withIcons ? <span className="flex w-4 shrink-0 justify-center" aria-hidden>{o.icon}</span> : null}
              <span className="min-w-0 flex-1 truncate">{o.label}</span>
              {o.count === undefined ? null : <span className="opacity-60 shrink-0">{o.count}</span>}
            </button>
          ))}
        </div>,
        document.body,
      )}
    </div>
  );
}
