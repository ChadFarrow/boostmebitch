import type { ReactNode } from 'react';

/**
 * The "← back to …" control of a pushed view (a show, an album, an episode,
 * a discussion), PINNED under `<AppHeader>` while the view scrolls.
 *
 * WHY (Apple HIG check 2026-12-10, finding 8; Chad, 2026-12-11: "8 pin it").
 * The control sat in the content, so on a long episode list the only way back
 * was to scroll to the top or press the lit tab. The Home Screen app has no
 * browser Back button, and the HIG keeps Back at the leading edge of the top
 * bar. NOT in the header: docs/ui.md ("The header holds no navigation") has
 * the measurements, so this is a band UNDER it, as `<SectionNav>` pins the
 * section switches.
 *
 * THE SAME BAND AS `<SectionNav>`'s. Sticky at `top: var(--app-header-h)`,
 * `z-10` (under the header's `z-20`, over the rows), SOLID `bg-ink` on a
 * `before:` layer as wide as the screen right of the rail, reaching UP through
 * the page's top padding (`--band-reach`, set by `<HomePage>`'s section to
 * its own `pt-6` or `pt-2`), so at the top of the page the header and the
 * band are one solid block. No view that renders this also pins a
 * `<SectionNav>`, so the two never cover each other.
 *
 * ITS HEIGHT IS `--back-row-h` (app/globals.css), in rem so it grows with the
 * text, because one thing pins UNDER it: `<EpisodeList>`'s show header from
 * `sm:` (`top: calc(var(--app-header-h) + var(--back-row-h))`), and its scroll
 * target (`scroll-mt`). Change the height there, not here.
 *
 * The parent must be the view's whole wrapper: a sticky element stays pinned
 * only inside its parent's box, and the wrapper holds the list below it.
 */
export function BackBand({ children }: { children: ReactNode }) {
  return (
    <div
      data-back-band
      className="sticky top-[var(--app-header-h)] z-10 flex h-[var(--back-row-h)] items-center before:absolute before:top-[calc(-1*var(--band-reach,0px))] before:bottom-0 before:left-1/2 before:-z-10 before:w-[calc(100vw-var(--rail-w))] before:-translate-x-1/2 before:bg-ink"
    >
      {children}
    </div>
  );
}
