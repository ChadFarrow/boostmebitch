import Link from 'next/link';

/**
 * The Library switch — one row over the three pages the Library tab owns
 * (layout E, Chad, 2026-12-05): /favorites, /downloads and /playlists.
 *
 * LINKS, NOT ARIA TABS. Each half is its own page with its own URL, so a
 * `role="tablist"` would promise arrow-key panel switching that a navigation
 * cannot keep; `aria-current="page"` is the right claim. It is DRAWN like
 * `<UnderlineTabs>` — the same height, type and 2px bolt bar — so the two
 * kinds of switch read as one control family.
 *
 * Rendered by each route file under `<AppHeader>`, above the page body, so the
 * three pages start at the same place and the switch does not move between them.
 *
 * NARROWER BELOW 360px. At `px-3.5` and `tracking-widest` the three labels
 * need about 320px, and a 320px phone has 288px inside the page padding, so
 * "PLAYLISTS" sat cut at the edge of the scroll strip. Below 360px the padding
 * and the letter spacing step down one size, and the bar's inset follows the
 * padding; from 360px up the switch is drawn as `<UnderlineTabs>` is
 * (`e2e:layout` section 7 measures 320px).
 *
 * PLAIN LINKS IN THE NAV, NOT A `<ul>`. On these pages `main li` is the page's
 * rows — the favorites, the downloads, the playlists — and the e2e scripts
 * count them by that selector; three more `<li>` made every count three too
 * high. The `nav` landmark and its label are what a screen reader needs here.
 */
const PAGES = [
  { id: 'favorites', href: '/favorites', label: 'Favorites' },
  { id: 'downloads', href: '/downloads', label: 'Downloaded' },
  { id: 'playlists', href: '/playlists', label: 'Playlists' },
] as const;

export type LibraryPage = (typeof PAGES)[number]['id'];

export function LibraryNav({ active }: { active: LibraryPage }) {
  return (
    <nav
      aria-label="Library"
      className="mb-6 flex max-w-full overflow-x-auto overscroll-x-contain border-b border-bone/15"
    >
      {PAGES.map((p) => {
        const on = p.id === active;
        return (
          <Link
            key={p.id}
            href={p.href}
            aria-current={on ? 'page' : undefined}
            className={`relative shrink-0 flex items-center h-11 px-2 min-[360px]:px-3.5 text-xs font-semibold uppercase tracking-wider min-[360px]:tracking-widest whitespace-nowrap transition ${
              on ? 'text-bone' : 'text-muted hover:text-bone'
            }`}
          >
            {p.label}
            {/* `bottom-0`, not `-bottom-px` — `<UnderlineTabs>` says why:
                a bar below the box is a pixel of vertical scroll in an
                `overflow-x-auto` strip. */}
            {on && <span aria-hidden className="absolute left-2 right-2 min-[360px]:left-3.5 min-[360px]:right-3.5 bottom-0 h-0.5 bg-bolt" />}
          </Link>
        );
      })}
    </nav>
  );
}
