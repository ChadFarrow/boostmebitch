'use client';

/**
 * The small mono filter chip, shared by every surface that narrows a list.
 *
 * It started module-private in `<FavoritesPage>` and the search selector wanted
 * the identical control, which is the point at which this repo's other widgets
 * (`<CopyLinkButton>`, `<ValueSplitRows>`, `<RowThumb>`) have each been through
 * the same lesson: a second copy is how two surfaces come to disagree about the
 * same thing, and the drift is invisible because each screen looks right on its
 * own.
 *
 * **`aria-pressed` rather than `role="tab"`**, matching every other toggle here
 * — a real tablist owes arrow-key roving focus and a `tabpanel` to point at, and
 * these chips are filters over one list rather than pages of it.
 *
 * SIZE IS A CORRECTNESS PROPERTY, not styling. WCAG 2.5.8 puts the floor at
 * 24×24 CSS pixels and a chip is not the in-sentence-link exemption. `py-1` over
 * `text-[11px]`'s 16.5px line box lands at ~26.5px including the border, which
 * clears it — `<CollapsibleHeading>` shipped at 16.5px by leaving the padding
 * off, and the miss is invisible in review because the element looks right at
 * every size except the one a finger is. Measure before changing the padding.
 */
export function Chip({
  active,
  onClick,
  children,
  title,
  className = '',
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
  title?: string;
  /** Added to the chip, e.g. `hit-44` where the row has room for a bigger hit area. */
  className?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      title={title}
      // The off state's hover only where a pointer can hover: iOS keeps
      // :hover on the chip last tapped, so a chip just switched OFF stayed
      // bright and read as on (see the `(hover: hover)` block in globals.css).
      className={`${className} px-2.5 py-1 text-[11px] font-mono uppercase tracking-wider border transition ${
        active
          ? 'border-bolt text-bolt bg-bolt/10'
          : 'border-bone/30 text-muted [@media(hover:hover)]:hover:border-bone/60 [@media(hover:hover)]:hover:text-bone'
      }`}
    >
      {children}
    </button>
  );
}
