'use client';
import Link from 'next/link';
import { BoltIcon } from '@/components/icons';
import { AuthControl } from '@/components/auth-control';
import { NostrAuth } from '@/components/nostr-auth';
import { clearShowSelection } from '@/lib/store';
import { BRAND } from '@/lib/brand';

/**
 * The app header, shared by `/`, `/live`, `/favorites`, `/playlists` and `/downloads`.
 *
 * It was inline JSX in `<HomePage>` while `/npub`, `/live` and `/stream` went
 * without a header at all, which was fine for those three: two are player
 * overlays and the third is something you read. A favorites page is neither —
 * it is a place people stay, and every affordance its empty state points at
 * (sign in, connect a wallet) lives in this cluster.
 *
 * IT IS BRAND + ACCOUNT, AND NOTHING ELSE. Navigation used to live in the
 * right-hand cluster too — `<FavoritesLink>` and `<PlaylistsLink>` — and every
 * pixel they took came straight off the wordmark: the row had zero slack from
 * sm: to ~810px, the playlists chip had to hide below lg: and reappear as a
 * hero button, and the favorites chip shed its word and count on phones just
 * to keep "Boost Me Bitch" whole at 390px. Those destinations are the bottom
 * tab bar now (`<TabBar>`, mounted in the root layout on every route), so this
 * row holds the wordmark, the wallet half (`<AuthControl>`) and the identity
 * half (`<NostrAuth>`). The measurements in the comments below predate that
 * move and are kept as the record of why the sizes are what they are; the
 * pressure they describe is gone, which is the point.
 *
 * `--app-header-h` (`app/globals.css`) is a HARD-CODED 71px derived from this
 * markup: `py-4` (32) + the tallest control (38, a `.btn-ghost`) + a 1px
 * border. `<EpisodeList>`'s show header pins against it with
 * `sm:top-[var(--app-header-h)]`. That is the real argument for one component
 * rather than a second hand-rolled header: two headers of different heights
 * breaks a sticky offset on the OTHER route, where nobody is looking. Nothing
 * added to this cluster may exceed 38px tall without updating that variable.
 *
 * `<NostrAuth>` rides along, which is not decoration — it owns identity
 * hydration and is the only caller of `hydrateFavorites` outside the sync
 * notice's retry. A favorites page without it shows a signed-in visitor stale
 * local state and never backfills it.
 */
export function AppHeader({ onHome }: { onHome?: () => void }) {
  // Identical inner markup either way. The wordmark's limit is load-bearing —
  // two lines below sm:, `truncate` from it — and so is the `min-w-0` beside it. A flex item's min-width is
  // `auto`, i.e. min-content, which for this element is its widest WORD — so
  // without them "Boost Me Bitch" broke onto three lines at 390px, tripling the
  // header and pushing the show header's own `sticky top-[var(--app-header-h)]`
  // underneath it. `shrink-0` is NOT the fix: signed in with a wallet the
  // right-hand cluster is ~230px, leaving ~128px for a ~200px title, and
  // `html { overflow-x: clip }` CLIPS rather than scrolls — the account menu
  // would be silently cut off. An ellipsis is the better failure.
  // `--app-header-h` assumes the name takes two lines at most.
  //
  // THE WORDMARK IS PER-BRAND NOW, AND THE BRANDS ARE NOT THE SAME WIDTH.
  // Measured under CDP `Emulation.setDeviceMetricsOverride` (mobile: true), in
  // the real Bricolage Grotesque at the 20px this renders below sm:, signed
  // out: "Boost Me Bitch" is 141.67px and "Boost Me Buddy" is 154.03px. The
  // box is 154.03px at 390px and 151.22px at 360px — so the longer wordmark had
  // ZERO margin on one common phone width and ellipsized on the other, while
  // the shorter one cleared both. That is why the icon is `w-5` below sm:
  // rather than `w-6`: 4px, which is the whole margin. Re-measure at 360px on
  // the BUDDY brand before adding anything to this row; the bmb brand fits
  // either way and will not show you the failure.
  //
  // TWO ICONS, ONE PER BREAKPOINT. Below sm: it stays the plain `BoltIcon` at
  // w-5, for the margin above — the brand mark's face is unreadable at 20px
  // anyway. From sm: up the row has room, so it shows the brand mark
  // (`BRAND.iconDir/header-mark.svg`: the stamp frame and the face bolt, the
  // same art as the favicon and app icon). 34px, under the 38px `.btn-ghost`
  // that sets the row height, so `--app-header-h` does not move. It is an
  // <img> of the per-brand file, not an inline copy of the artwork, so the
  // two deploys and `brand/src` cannot drift apart. Decorative: the wordmark
  // beside it already names the app, so `alt=""`.
  //
  // THE MARK CANNOT FOLLOW THE THEME, so its frame is FILLED with ink. An
  // <img> never sees `--ink`/`--bolt`, and the light theme's `--ink` is the
  // bmb frame's own cream (#fdfaf3): with a transparent frame the bmb mark
  // lost its frame and its yellow bolt on a light header. Filled, it reads as
  // a dark badge there and is unchanged on the dark header.
  const wordmark = (
    <>
      <BoltIcon className="w-[calc(1.25*var(--header-rem))] h-[calc(1.25*var(--header-rem))] sm:hidden text-bolt shrink-0" />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={`${BRAND.iconDir}/header-mark.svg`}
        alt=""
        width={34}
        height={34}
        className="hidden sm:block w-[34px] h-[34px] shrink-0"
      />
      {/* Below sm: a name with no room WRAPS, to two lines and no more: 38px, the
          row's own height, so `--app-header-h` holds beside a wallet's balance at
          320px too. The 1.5px of padding keep the tail of a "y" out of the clamp's
          cut, and end above the letters of a third line. The sizes are `--header-rem`, which stops at 16px (app/globals.css). */}
      <span data-wordmark className="min-w-0 font-display text-[length:calc(1.25*var(--header-rem))] leading-[0.95] sm:text-2xl max-sm:line-clamp-2 max-sm:pb-[1.5px] max-sm:-mb-[1.5px] sm:truncate">{BRAND.displayName}</span>
      <span className="text-[11px] text-muted uppercase tracking-widest hidden sm:inline shrink-0">
        podcasting 2.0
      </span>
    </>
  );
  const wordmarkClass = 'hit-44 flex items-center gap-[calc(0.5*var(--header-rem))] min-w-0 hover:opacity-80 transition';

  // SOLID `bg-ink`, no `backdrop-blur` (Chad, 2026-12-05: "that should be solid
  // across the top"). It was `bg-ink/90 backdrop-blur`, and the page photo in
  // app/layout.tsx is `fixed`, so a blurred 10% of it sat behind the logo and
  // SIGN IN on every device at every scroll position. The iOS 27 system blur
  // over the top of the screen is a separate thing: components/top-blur-guard.tsx.
  return (
    <header className="border-b border-bone/15 sticky top-0 z-20 bg-ink pt-[env(safe-area-inset-top)]">
      {/* `gap-1` below sm:, where it used to be `gap-2`. The wordmark needs
          142px and had 141.6 before the FAVORITES chip joined this row, so the
          chip's width had to come from somewhere or "Boost Me Bitch"
          ellipsizes at 390px — and `truncate` is all-or-nothing about it, so a
          sub-pixel shortfall eats three characters, not a hair. Between two
          items this is worth 4px; the chip gives back the rest by shedding its
          word and count below sm:. Unchanged from sm: up. */}
      <div className="max-w-7xl mx-auto px-safe [--px-floor:var(--header-rem)] py-4 flex items-center gap-[calc(0.25*var(--header-rem))] sm:gap-4">
        {/* A button on the home page, because "home" there means clearing the
            search and the selection in place — a <Link href="/"> would leave
            all of it standing.
            Everywhere else it is a real link, but it still has to CLEAR THE
            SELECTION, and that is not symmetry for its own sake. The store is
            module-level and survives a route change on purpose — it is what
            <FavoritesPage>'s store-then-navigate handoff runs on — so a user
            who opened one favorite has a selection standing when they come
            back here. <HomePage> never clears it on mount, so without this the
            control labelled "Go to home" re-opens the last show and the
            selection-to-URL mirror rewrites the address bar to `?podcast=<old>`
            with nothing on screen saying why. See `clearShowSelection`. */}
        {onHome ? (
          <button type="button" onClick={onHome} className={wordmarkClass} aria-label="Go to home">
            {wordmark}
          </button>
        ) : (
          <Link
            href="/"
            onClick={clearShowSelection}
            className={wordmarkClass}
            aria-label="Go to home"
          >
            {wordmark}
          </Link>
        )}
        {/* `ml-auto` rather than a `flex-1` spacer: the spacer sat between two
            gaps and cost a whole gap of width on mobile for nothing. Identical
            on desktop — an auto margin and a flex-1 spacer lay out the same
            wherever there is slack. `relative`: <SignedOutNotice> hangs from it. */}
        <div className="ml-auto relative flex items-center gap-[calc(0.25*var(--header-rem))] sm:gap-4 shrink-0">
          {/* The theme control is NOT here. It was, as the one bare 32px
              icon in a row of 38px bordered chips, and it read as a control
              dropped in rather than placed — a rarely-touched preference
              sitting among the primary actions. It lives in the menus now:
              <ThemeMenuRow> in <AccountMenu> (rendered by <NostrAuth>) and
              in <AuthControl>'s signed-out dropdown. One state
              has neither menu — a wallet connected with no Nostr identity —
              and <AuthControl> renders the bare icon itself for exactly that
              case, because it is the component that knows.
              The two names mislead about what they draw, which is worth
              knowing before you move anything else in this row: <AuthControl>
              is the WALLET half (balance chip, connect / sign-in buttons) and
              <NostrAuth> draws <AccountMenu> as well as owning identity
              hydration. */}
          {/* No navigation here — Favorites and Wallet are tabs in <TabBar>,
              and /playlists is reached from the home page's Playlists section
              and the search box's Playlists lane. See the header comment. */}
          <AuthControl />
          <NostrAuth />
        </div>
      </div>
    </header>
  );
}
