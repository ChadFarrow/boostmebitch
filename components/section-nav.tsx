'use client';

import { Fragment } from 'react';
import Link from 'next/link';
import { landAtTop } from '@/lib/land-at-top';

/**
 * One row of links over the pages a dock tab owns: the Music switch
 * (`<MusicNav>`), the Podcasts switch (`<PodcastsNav>`), and the pair over
 * /favorites and /downloads (`<LibraryNav>`). One drawing, so the switches
 * cannot drift apart.
 *
 * LINKS, NOT ARIA TABS. Each half is its own page with its own URL, so a
 * `role="tablist"` would promise arrow-key panel switching that a navigation
 * cannot keep; `aria-current="page"` is the right claim. It is DRAWN like
 * `<UnderlineTabs>` — the same height, type and 2px bolt bar — so the two
 * kinds of switch read as one control family.
 *
 * Rendered by each route file under `<AppHeader>`, above the page body, so the
 * pages start at the same place and the switch does not move between them.
 *
 * NARROWER ON A PHONE. At `px-3.5` and `tracking-widest` the Library labels
 * needed about 320px, and a 320px phone has 288px inside the page padding, so
 * "PLAYLISTS" sat cut at the edge of the scroll strip. Since Music gained a
 * fifth page (Saved, 2026-12-08) its labels need about 375px at that size and
 * cut "SAVED" at 390px too. So the padding steps: `px-1.5` and
 * `tracking-wider` below 360px, `px-2` from 360px, and `px-3.5` (as
 * `<UnderlineTabs>` is drawn) from 430px; the bar's inset and the dot follow
 * the padding. `e2e:layout` section 7 measures every label whole against the
 * STRIP's box at 320, 360 and 390px.
 *
 * DENSER WITH SIX PAGES. Music's sixth page (Top, Most favorited, 2026-12-08)
 * left the strip 26px short at 320 and 28px at 360 even with a three-letter
 * label, and the full `px-3.5` left it 30px short at 430 and 20px at 440, the
 * Pro Max phones (measured). So a strip of six or more steps one size down:
 * `px-1` and `tracking-wide` below 360, `px-1.5` and `tracking-wider` from 360,
 * `px-2` and `tracking-widest` from 430, and `px-3.5` only from 480. A strip of
 * five or fewer keeps the steps above (until 2026-12-14: LONGER MUSIC WORDS).
 * `e2e:layout` section 7 measures 430 and 440 too.
 *
 * LONGER MUSIC WORDS (2026-12-14). Chad renamed For you to Following and
 * Saved to Library ("For you" and "New" both read as "new for me"), 7
 * characters more on the six-page strip, which then ran 28px past the strip
 * at 320, 22px at 360 and 19px at 480 (measured). So the dense steps moved:
 * 11px type and no added letter-spacing below 360 (11px is the app's
 * smallest size, docs/ui.md), `px-1` and `tracking-wide` from 360, `px-1.5`
 * and `tracking-wider` from 390, `px-2` and `tracking-widest` from 430, and
 * `px-3.5` only from 520. The room left (CDP, "New · DeMu · Playlists · Top ·
 * Library · Following"): 4px at 320, 12px at 360, 8px at 390, 3px at 430,
 * 21px at 520. A longer label on that strip does not fit at 320 or 430: find
 * a shorter word before a smaller size. The same words made Podcasts with
 * Clips (alpha, five pages: "Top · Recommended · Library · Clips ·
 * Following") run 49px past at 320 and 40px at 430 on the normal look (it
 * already ran 18px past at 320 with the old words), so the dense look now
 * starts at FIVE pages: room 13px at 320, 21 at 360 and 390, 20 at 430, 50
 * at 520. Podcasts without Clips (four) and Library (two) keep the normal
 * look. The rooms above were measured in the 2026-12-14 order; the 2026-12-15
 * order (Library last on both bars, `<MusicNav>`, THE ORDER) has the same
 * labels, and every label still measured whole from 320 to 1280.
 *
 * A DIVIDER BETWEEN LINKS. The dense padding leaves about one word space
 * between two labels, and "For you" has a space of its own, so on a phone the
 * Music row read as one line of words: "FOR YOU NEW TOP DEMU PLAYLISTS SAVED"
 * (Chad, 2026-12-08, iPhone at 390px: "The tabs all run together"). A 1px by
 * 12px hairline between each pair marks where one label ends; it takes 1px
 * of width, so every label stays whole at 320px. It is decoration
 * (`aria-hidden`), and a span, not a border on the link, so the 44px link
 * boxes and the bar inset do not move. `e2e:layout` section 7 checks a divider
 * between each pair at every width.
 *
 * PLAIN LINKS IN THE NAV, NOT A `<ul>`. On these pages `main li` is the page's
 * rows — the favorites, the downloads, the playlists — and the e2e scripts
 * count them by that selector; more `<li>` made every count too high. The `nav`
 * landmark and its label are what a screen reader needs here.
 *
 * PINNED UNDER THE APP HEADER (Chad, 2026-12-08: "I think they should maybe
 * we pin those ... if you're kind of scroll down the list and then you can
 * switch back-and-forth"). The strip sits in a sticky band at
 * `top: var(--app-header-h)`, so it stays flush under `<AppHeader>` while the
 * list scrolls. The band is SOLID `bg-ink`, as the header is (rows that scroll
 * under a see-through bar showed through it, `<AppHeader>`), with no shadow:
 * the strip's own hairline is the edge, as the header's is. The ink is a
 * `before:` layer as wide as the SCREEN, not the strip's box: a band only as
 * wide as `max-w-7xl` read as a black box floating on the hero photo at
 * 1440px. The layer also reaches 32px UP, through the page's `pt-8` to the
 * header, so at the top of the page the header and the switch are one solid
 * block rather than two bars with a stripe of photo between them; pinned, that
 * 32px sits under the header. The strip itself keeps its width, so the label
 * measurements above do not move. `z-10`: under the header's `z-20`, over the
 * rows. A press on a link marks its page to open at
 * the top (`landAtTop`, `lib/land-at-top.ts`): Next keeps a scroll up to the
 * header's height, which put the page's title under this band.
 * `pin={false}` is for `<LibraryNav>`: `/favorites` pins its own "Go to
 * section" row at the same place, and two pinned rows would cover each other.
 * `e2e:layout` section 12 checks the band flush under the header and nothing
 * over it, at 320, 390 and 1280px.
 *
 * `marks` puts a bolt dot on a page that holds new rows, with ", N new" in its
 * name — the dock tab's badge, at the page the number belongs to. Music needs
 * it: its tab opens New music, while its number counts For you, and a number
 * with no pointer on the page it opens was a number that never went away (the
 * final review of layout B). The dot sits over the label's corner and takes no
 * width, so the 320px measurement in `e2e:layout` still holds.
 */
/** The two looks: the padding, the dot's inset and the bar's inset step together. */
const LOOK = {
  normal: {
    link: 'text-xs px-1.5 min-[360px]:px-2 min-[430px]:px-3.5 tracking-wider min-[360px]:tracking-widest',
    dot: 'right-0 min-[360px]:right-0.5 min-[430px]:right-1.5',
    bar: 'left-1.5 right-1.5 min-[360px]:left-2 min-[360px]:right-2 min-[430px]:left-3.5 min-[430px]:right-3.5',
  },
  dense: {
    link: 'text-[11px] min-[360px]:text-xs px-1 min-[390px]:px-1.5 min-[430px]:px-2 min-[520px]:px-3.5 tracking-normal min-[360px]:tracking-wide min-[390px]:tracking-wider min-[430px]:tracking-widest',
    dot: 'right-0 min-[430px]:right-0.5 min-[520px]:right-1.5',
    bar: 'left-1 right-1 min-[390px]:left-1.5 min-[390px]:right-1.5 min-[430px]:left-2 min-[430px]:right-2 min-[520px]:left-3.5 min-[520px]:right-3.5',
  },
} as const;

export function SectionNav<Id extends string>({ label, pages, active, marks, pin = true }: {
  label: string;
  pages: readonly { id: Id; href: string; label: string }[];
  active: Id;
  /** Per page: the count text of its new rows (`newBadgeText`), or null for none. */
  marks?: Partial<Record<Id, string | null>>;
  /** Pinned under the app header (the default); see PINNED above. */
  pin?: boolean;
}) {
  const strip = (
    <nav
      aria-label={label}
      className={`${pin ? '' : 'mb-6 '}flex max-w-full overflow-x-auto overscroll-x-contain border-b border-bone/15`}
    >
      {pages.map((p, i) => {
        const on = p.id === active;
        const look = pages.length >= 5 ? LOOK.dense : LOOK.normal;
        const mark = marks?.[p.id] ?? null;
        return (
          <Fragment key={p.id}>
            {i > 0 && <span aria-hidden="true" data-switch-sep className="shrink-0 self-center h-3 w-px bg-bone/25" />}
            <Link
              href={p.href}
              // A FULL prefetch, as the dock's (`<TabBar>` says why): every
              // route is dynamic since the CSP nonce, and the default prefetch
              // of a dynamic route leaves the press waiting for the server.
              // Each page here is a shell whose lists load in the browser.
              // A full prefetch RUNS THE PAGE'S SERVER RENDER for every link
              // on screen, so a page added to any switch must stay a shell:
              // no Podcast Index read, no database, nothing per visitor on
              // the server (docs/ui.md, the dock section).
              prefetch
              onClick={(e) => landAtTop(e, p.href)}
              aria-current={on ? 'page' : undefined}
              className={`relative shrink-0 flex items-center h-11 ${look.link} font-semibold uppercase whitespace-nowrap transition ${
                on ? 'text-bone' : 'text-muted hover:text-bone'
              }`}
            >
              {p.label}
              {mark && (
                <>
                  <span
                    aria-hidden="true"
                    data-new-mark
                    className={`absolute top-2.5 ${look.dot} h-1.5 w-1.5 rounded-full bg-bolt`}
                  />
                  <span className="sr-only">, {mark} new</span>
                </>
              )}
              {/* `bottom-0`, not `-bottom-px` — `<UnderlineTabs>` says why:
                  a bar below the box is a pixel of vertical scroll in an
                  `overflow-x-auto` strip. */}
              {on && <span aria-hidden className={`absolute ${look.bar} bottom-0 h-0.5 bg-bolt`} />}
            </Link>
          </Fragment>
        );
      })}
    </nav>
  );
  return pin ? (
    <div className="sticky top-[var(--app-header-h)] z-10 mb-6 before:absolute before:-top-8 before:bottom-0 before:left-1/2 before:-z-10 before:w-screen before:-translate-x-1/2 before:bg-ink">
      {strip}
    </div>
  ) : (
    strip
  );
}
