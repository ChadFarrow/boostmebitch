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
 * `before:` layer as wide as the screen, reaching UP through
 * the page's top padding (`--band-reach`, set by `<HomePage>`'s section to
 * its own `pt-6` or `pt-2`), so at the top of the page the header and the
 * band are one solid block. No view that renders this also pins a
 * `<SectionNav>`, so the two never cover each other.
 *
 * ITS HEIGHT IS `--back-row-h` (app/globals.css), in rem so it grows with the
 * text, because one thing pins UNDER it: `<EpisodeList>`'s show header from
 * `sm:` (`top: calc(var(--app-header-h) + var(--back-row-h))`), and its scroll
 * target (`VIEW_TOP`). Change the height there, not here.
 *
 * NOTHING THAT SCROLLS WITH THE VIEW MAY BE `z-10` OR MORE: this comes first in
 * the document, so an equal z-index later in it paints over the control. That
 * header was `z-10` and did (Chad, 2026-12-21); it is `z-[5]`. Pinned by
 * `e2e:backband`. The exception is a popup the reader opened, which may lie over
 * the band until it closes: the ⋯ menu, `<MessageInput>`'s mention list.
 *
 * The parent must be the view's whole wrapper: a sticky element stays pinned
 * only inside its parent's box, and the wrapper holds the list below it.
 */
export function BackBand({ children }: { children: ReactNode }) {
  return (
    <div
      data-back-band
      className="sticky top-[var(--app-header-h)] z-10 flex h-[var(--back-row-h)] items-center before:absolute before:top-[calc(-1*var(--band-reach,0px))] before:bottom-0 before:left-1/2 before:-z-10 before:w-screen before:-translate-x-1/2 before:bg-ink"
    >
      {children}
    </div>
  );
}
