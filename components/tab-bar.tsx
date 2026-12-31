'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { startKeyboardInsetSync } from '@/lib/keyboard-inset';
import { landAtTop, useLandAtTop } from '@/lib/land-at-top';
import { useListPlace } from '@/lib/list-place';
import { clearShowSelection, useApp } from '@/lib/store';
import { newBadgeText, tabForPath, tabHref, type TabId } from '@/lib/tabs';
import { useOnline } from '@/lib/use-online';
import { useNewCounts } from '@/lib/use-new-counts';
import { KbDebug } from './kb-debug';

/**
 * The bottom tab bar — the navigation half of the dock. The mini-player
 * (`<Player>`) is the other half and sits directly above it.
 *
 * WHY THIS EXISTS. Navigation used to live in `<AppHeader>`'s right-hand
 * cluster, beside the wallet chip and the account menu, in a row that had zero
 * slack from sm: up to ~810px. Every link added there cost the wordmark
 * characters, `<PlaylistsLink>` had to hide below lg: and reappear as a hero
 * button, and the height of that row leaked into `--app-header-h`, which
 * `<EpisodeList>` pins against. Moving the destinations down here gives the
 * header one job (brand + account) and gives every route the same way around.
 *
 * GEOMETRY. The bar is `--tabbar-h` tall (globals.css) plus the bottom safe
 * area, and it is the ONLY element that pays that inset. `<Player>`'s mini-bar
 * sits at `bottom: var(--dock-b)` — the tab bar's full height — and no longer
 * carries `pb-[env(safe-area-inset-bottom)]` of its own; two elements each
 * adding the inset was the visible gap on notched phones. Anything else in the
 * normal flow that must clear the bottom chrome (the layout footer,
 * `<HomePage>`'s bottom padding) reads `--dock-b`, never a literal. The two
 * full-viewport overlays are the exception and still pay the inset: they cover
 * this bar rather than stacking on it.
 *
 * ONE BOTTOM BAR AT EVERY WIDTH (Chad, 2026-12-11, after a half-screen look
 * on a 1920px desktop: "I think we'll just leave it at the bottom for
 * everything"). #869 turned this nav into a left rail from `lg:`; that was
 * removed. A desktop gets the same bar as a phone, across the width, with the
 * mini-bar above it. docs/ui.md, "Navigation is a bottom tab bar".
 *
 * THE ON-SCREEN KEYBOARD, AND THE VIEWPORT IT LEAVES BEHIND.
 * `translateY(var(--kb-inset))` pushes the whole dock down by two things at
 * once: the keyboard's height while a field is focused, so the bar hides
 * behind it rather than riding the composer, and whatever iOS has left
 * `visualViewport.offsetTop` holding afterwards. `bottom: 0` is measured from
 * the LAYOUT viewport, so that leftover is the bar stranded in the middle of
 * the page after a reply. It is the identity every other moment. This
 * component mounts the one publisher of that variable; see
 * `lib/keyboard-inset.ts`.
 *
 * z-30, level with the mini-bar and below `<FullscreenPlayer>`'s z-50 and
 * `<ModalShell>`'s z-[60], so the expanded player and every dialog cover it
 * without a hide-on-route rule.
 *
 * IT IS ON EVERY ROUTE, `/live/<npub>` and `/stream/<naddr>` included, and
 * that was decided rather than inherited (2026-09-05). Those two had no
 * `<AppHeader>` by design, so this is the first navigation they carry — and it
 * is wanted, because a listener who opens a live stream from a shared link has
 * otherwise no route into the app at all. Their full-screen `z-40`
 * "connecting…" covers paint under it, which is the same answer: a cover you
 * can leave beats one you cannot. Do not add a hide list without a new
 * reason.
 *
 * TOUCH. Each item is the full `--tabbar-h` (56px) tall and a fifth (today) of
 * the width wide, so it clears the 44px floor without a min-h — the
 * icon-and-label stack is centred inside the tap area, not the tap area itself.
 * At 390px five columns are 78px each, and height is the binding dimension at
 * 56 > 44. The floor is not threatened until SEVEN tabs (390/7 = 55.7px), which
 * is the number to check against rather than re-deriving it.
 *
 * THE HOME TAB CLEARS THE SELECTION. The store is module-level and survives
 * a route change on purpose (see `<AppHeader>`'s wordmark for the same rule):
 * without `clearShowSelection` a tap on Home from /favorites re-opens the
 * last show the visitor had open, and the selection-to-URL mirror rewrites
 * the address bar to `?podcast=<old>`.
 *
 * WALLET IS NOT A TAB ANY MORE. It was the only `kind: 'modal'` entry, and the
 * Queue tab took its place — so every tab is a link and the union type that
 * carried both collapsed to one shape. The wallet is still reachable from
 * `<AuthControl>` on every route that renders `<AppHeader>`, and from the boost
 * modal's own control everywhere else, which is what had to land first.
 *
 * PLAYLISTS IS NOT A TAB, deliberately. Playlists are content: the search box
 * has a Playlists lane and `/playlists` stays a linkable page, but it is not a
 * place people live.
 *
 * LIVE IS ONE, and it is the entry this comment used to say was missing. It
 * needed an index route to point at, which `/live` now is. Its arrival also
 * moved the Nostr live row OFF the home page: that row was the only way to find
 * a live broadcast, `<podcast:liveItem>` shows had no discovery surface at all,
 * and putting both behind one tab is what let the home page stop paying for a
 * relay scan on every first paint. `tabForPath` (lib/tabs.ts) also lights it
 * on `/live/<npub>` — correct, that route is a live stream, and until now
 * nothing lit there.
 *
 * LAYOUT B (Chad, 2026-12-08: "I like b", of three mockups): Home · Music ·
 * Podcasts · Live · Up Next. It replaced layout E (2026-12-05: Home · Live · New
 * · Up Next · Library). Chad: "there is a music section with this new music
 * addition, DeMu and playlist", and "podcast also having a dedicated section in
 * the library and the app". It had a sixth tab, Library, until the same day:
 * "Maybe we move favorites into music and podcast and remove the library tab?"
 * (mockup B "no Library tab"). Five cells clear the 44px floor at 320px (64px
 * each); seven would not.
 *
 * - MUSIC is New music (`/music`, every value-block album, newest first), For
 *   you (`/music/for-you`, new albums from followed artists — the old New ›
 *   Music half), DeMu, Playlists and Saved (`/music/saved`: albums, tracks,
 *   playlists, artists and music downloads), one switch on each (`<MusicNav>`). Its
 *   badge counts the For you rows that page has not shown yet
 *   (`useNewCounts().unseenMusic`).
 * - PODCASTS is For you (`/podcasts`, the old New › Episodes half) and Saved
 *   (`/podcasts/saved`: shows, episodes and podcast downloads), one switch on
 *   each (`<PodcastsNav>`). Its badge counts the
 *   episode rows Podcasts has not shown yet (`unseenEpisodes`). `/new` redirects
 *   to one of the two and lights Podcasts, so old links land.
 * - Each badge clears when ITS page opens and leaves the rows (Chad, 2026-12-07:
 *   "When I click the new tab can the notification clear?"); opening one never
 *   clears the other (`nextSeenRecord`, lib/tabs.ts). The checks run when the
 *   page opens AND when the app opens or comes back (`<NewCheckOnOpen>`), so the
 *   numbers are current on every route. The menu's "New count on the tab"
 *   switch turns both numbers, and the check on open, off.
 * - UP NEXT is the /listen page under the name of what it holds first. The URL
 *   stays, and so does `/queue`'s redirect, so old links still land.
 * - OFFLINE, Music and Podcasts open their Saved page (`tabHref`): Chad,
 *   "Offline: Music and Podcasts open Saved with Downloaded first".
 * - /favorites and /downloads stay as pages and light no tab: each Saved page
 *   links to both (its footer, and DOWNLOADED's list), its ALL → opens a list
 *   on the Saved page itself, and the account menu reaches All favorites. Downloads left the dock in layout E, the Library tab in layout B.
 *
 * Which tab a route lights is `tabForPath` (lib/tabs.ts, `check:tabs`): a route
 * belongs to a tab at its root or one segment under it, never on a bare prefix,
 * so `/musical` lights nothing.
 */

// Every tab is a LINK. The Wallet tab was the only `kind: 'modal'` one and it
// is gone — see the Queue entry below for why that swap needed the boost
// modal's own connect control to land first.
type Tab = {
  /** What `tabForPath` answers for this tab's routes (lib/tabs.ts). */
  id: TabId;
  href: '/' | '/music' | '/podcasts' | '/live' | '/listen';
  label: string;
  icon: React.ReactNode;
};

const stroke = { fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round' } as const;

const TABS: Tab[] = [
  {
    id: 'home',
    href: '/',
    label: 'Home',
    icon: (
      <svg viewBox="0 0 24 24" className="w-5 h-5" aria-hidden {...stroke}>
        <path d="M3 10.5 12 3l9 7.5" />
        <path d="M5.5 9.5V20h13V9.5" />
      </svg>
    ),
  },
  {
    // MUSIC — see LAYOUT B above. A beamed pair of notes: music, not one
    // single song. The badge carries the For you count.
    id: 'music',
    href: '/music',
    label: 'Music',
    icon: (
      <svg viewBox="0 0 24 24" className="w-5 h-5" aria-hidden {...stroke}>
        <path d="M9 18V6l10-2v12" />
        <circle cx="6.5" cy="18" r="2.5" />
        <circle cx="16.5" cy="16" r="2.5" />
      </svg>
    ),
  },
  {
    // PODCASTS — see LAYOUT B above. A studio microphone on its stand: speech,
    // where the notes are music. The badge carries the new-episode count.
    id: 'podcasts',
    href: '/podcasts',
    label: 'Podcasts',
    icon: (
      <svg viewBox="0 0 24 24" className="w-5 h-5" aria-hidden {...stroke}>
        <rect x="9" y="3" width="6" height="11" rx="3" />
        <path d="M5.5 11a6.5 6.5 0 0 0 13 0" />
        <path d="M12 17.5V21M9 21h6" />
      </svg>
    ),
  },
  {
    id: 'live',
    href: '/live',
    label: 'Live',
    icon: (
      // A broadcast glyph: a filled centre with two pairs of arcs radiating.
      // Deliberately NOT a red dot — the `● LIVE` stamp owns that colour, and a
      // tab that looks permanently on air is a lie every hour of the day.
      <svg viewBox="0 0 24 24" className="w-5 h-5" aria-hidden {...stroke}>
        <circle cx="12" cy="12" r="2.25" fill="currentColor" stroke="none" />
        <path d="M8.2 8.2a5.5 5.5 0 0 0 0 7.6" />
        <path d="M15.8 8.2a5.5 5.5 0 0 1 0 7.6" />
        <path d="M5.3 5.3a10 10 0 0 0 0 13.4" />
        <path d="M18.7 5.3a10 10 0 0 1 0 13.4" />
      </svg>
    ),
  },
  {
    // REPLACED THE WALLET TAB, and the order of the two changes mattered.
    // The wallet was reachable from the header on `/`, /live, /favorites,
    // /playlists and /downloads — and NOWHERE ELSE, because those are the only
    // routes that render <AppHeader>. This tab was the only way to reach a
    // wallet from /stream/<naddr>, /npub/<npub> and /live/<npub>, which are
    // exactly the routes a shared link lands on and where BOOST is the point —
    // and from <FullscreenPlayer>, which covers the header on every route. So
    // the boost modal grew its own wallet control FIRST; that message used to
    // point at "top right", which on those surfaces is empty space. Since #413
    // <FullscreenPlayer> also carries an `overlay` <AuthControl>. What is left
    // without a trigger is /npub/<npub> and /privacy with nothing playing and no
    // boost open — accepted, and recorded in docs/ui.md.
    //
    // LISTEN, not Queue, since 2026-10-01: the tab holds Up Next AND the play
    // history (the episodes the queue drained, kept so they can be boosted).
    // `/queue` redirects to `/listen`, so an old link still lands here.
    //
    // UP NEXT, not Listen, since layout E (2026-12-05): the label names the
    // queue, which is what Chad wants one tap away. The page and its History
    // half did not change, and neither did the URL.
    id: 'upnext',
    href: '/listen',
    label: 'Up Next',
    icon: (
      // A stack of rows with a play glyph at the head: a list that plays,
      // rather than a bare list (which reads as another favorites) or a bare
      // triangle (which reads as the transport).
      <svg viewBox="0 0 24 24" className="w-5 h-5" aria-hidden {...stroke}>
        <path d="M4 7h10M4 12h10M4 17h6" />
        <path d="M17 11.2v5.6l4.5-2.8z" fill="currentColor" stroke="none" />
      </svg>
    ),
  },
];

/**
 * THE LABEL IS `font-display`, NOT THE MONO THE REST OF THE APP INHERITS, and
 * the reason is arithmetic rather than taste.
 *
 * `html, body` set JetBrains Mono, so every label costs a FIXED advance per
 * character: `Downloads` and `Favorites` were nine characters and measured 56px
 * against `Home`'s 25px (since layout B the longest is the eight of `Podcasts`), inside cells that are all the same width. The gaps a
 * reader actually sees are between label EDGES, so the dock read as evenly
 * spaced on the left and crowded on the right — 49px between the first two
 * labels and 22px between the last two at 390px, and only 8px at 320px.
 *
 * Measured against the real font files at 320 / 390 / 430px:
 *
 *   mono 10px + tracking-wide (was)   widest 56px   min gap  8px @320   22px @390
 *   font-display 10px, no tracking    widest 52px   min gap 16px @320   30px @390
 *   font-display 11px (2026-12-11)    widest 48px   min gap 24px @320   38px @390
 *
 * 11px, not 10, since the Apple HIG check of 2026-12-10 (finding 6; Chad,
 * 2026-12-11: "6 yes"): no text in the app is under 11px. Layout B's labels
 * are shorter than the nine-letter ones measured above, so the larger size
 * still leaves the widest label (`Podcasts`) 24px clear of its neighbour at
 * 320px (measured under CDP device emulation).
 *
 * `tracking-wide` goes with it: letter-spacing on a nine-character label is
 * width spent where there is least of it.
 *
 * The gaps are still not EQUAL, and they cannot be while the cells are. That is
 * deliberate — the tap area is the grid cell, and equal cells are what keeps
 * every tab over the 44px floor. Proportional columns would even the gaps and
 * put the narrowest tab under that floor at 320px.
 */
/*
 * THE CURRENT TAB IS NOT MARKED BY COLOUR ALONE (Apple HIG check 2026-12-10,
 * finding 11; Chad, 2026-12-11: "11 fix"). At every width the current item
 * draws a 3px bolt bar, 32px wide, centred on the TOP edge of its cell, the
 * edge the bar meets the page. It is a `before:` layer, so the cell, the icon
 * and the label do not move. The bar paints `--bolt-fg`, the TEXT amber, not
 * the `bolt` fill: a state mark needs 3:1 against its
 * neighbour (WCAG 1.4.11), and the light fill is 2.06:1 on cream, the dark
 * amber 5.6:1. In dark the two tokens are the same yellow.
 */
const itemClass = (current: boolean) =>
  `relative flex flex-col items-center justify-center gap-1 font-display text-[11px] transition ${
    current
      ? 'text-bolt before:absolute before:top-0 before:left-1/2 before:-translate-x-1/2 before:w-8 before:h-[3px] before:bg-[rgb(var(--bolt-fg))]'
      : 'text-muted hover:text-bone'
  }`;

export function TabBar() {
  const pathname = usePathname() ?? '/';
  const active = tabForPath(pathname);
  const counts = useNewCounts();
  // The "New count on the tab" switch (Settings › General): off, no number and no
  // `, N new` in the tab's name (components/new-badge-toggle.tsx).
  const showBadge = useApp((s) => s.newBadge);
  // Unseen rows, not every row waiting: each page clears ITS number when it
  // opens and keeps the rows (`useNewCounts`). One number per tab.
  const badges: Partial<Record<TabId, string | null>> = showBadge
    ? { music: newBadgeText(counts.unseenMusic), podcasts: newBadgeText(counts.unseenEpisodes) }
    : {};
  // Offline, Music and Podcasts open their Saved page (`tabHref`): one tap to
  // the downloads, as the old Downloads and Library tabs gave.
  const online = useOnline();

  /**
   * ON `/` THE HOME TAB IS A VIEW CHANGE, NOT A NAVIGATION.
   *
   * `<HomePage>` pushes a history entry for each view change once it has landed
   * (lib/view-history.ts), so clearing the selection there already pushes `/`.
   * Left to `<Link>` as well, Next.js navigated too: a second entry for the same
   * view — one Back press that does nothing — or, when the URL was already `/`,
   * a same-URL REPLACE that drops the entry's view id. So on `/` a plain click
   * clears in place and scrolls up, which is what the navigation amounted to.
   * A modified click (new tab, new window) is left to the browser.
   */
  const onHomeTab = (e: React.MouseEvent<HTMLAnchorElement>) => {
    clearShowSelection();
    if (pathname !== '/') return;
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    window.scrollTo({ top: 0 });
  };
  // Mounted here rather than in the layout because this is the component the
  // variable exists for, and it is on every route already.
  useEffect(() => startKeyboardInsetSync(), []);
  // A tab opens its page at the top, and so does a switch link
  // (`lib/land-at-top.ts`: Next keeps a scroll up to the header's height). Here
  // because this component is on every route; the switch only marks its press.
  useLandAtTop();
  // Back to a list from a show it handed over puts the reader's place back
  // (`lib/list-place.ts`): most lists draw their rows after the browser has
  // already restored, and clamped, the scroll.
  useListPlace();

  /**
   * THE PRESS LIGHTS ITS TAB AT ONCE, BEFORE THE PAGE ARRIVES (Chad,
   * 2026-12-13, on the alpha and beta PWAs: "when I switch tabs, it seems to
   * take a little bit for it to even register that I hit the button").
   *
   * Every page renders per request since the CSP nonce (#880: the root layout
   * reads `headers()`), so a client navigation waits for a server render, and
   * `usePathname` — which is what lights a tab — moves only when it lands.
   * Measured under iPhone emulation, 4× CPU, Wi-Fi: 230–830 ms with a warm
   * function, and over a second and a half when the function was cold.
   * Nothing on screen changed in that time, so the tap read as missed.
   *
   * `pressed` is the tab the reader pressed, drawn with the CURRENT look
   * (the bolt bar and colour) from the click — the finger's lift, one frame
   * on a phone — until the route changes. Not on `pointerdown`: a press that
   * slides off and lifts elsewhere sends no click, and its mark would stay.
   * `aria-current` stays on the real page: the mark is a promise of where the
   * press goes, not a claim about where the reader is.
   *
   * It counts only on the pathname it was pressed from (`from`), so the first
   * render on the new route already draws the real tab, and the effect then
   * drops it: kept, it would light again on a later return to that path. A
   * press on the page already open, or Home's in-place view change
   * (`onHomeTab`), never sets it, since no route change would clear it.
   */
  const [pressed, setPressed] = useState<{ id: TabId; from: string } | null>(null);
  useEffect(() => setPressed(null), [pathname]);
  const lit = pressed && pressed.from === pathname ? pressed.id : active;

  return (
    <>
      {/* Renders nothing without `?kbdebug=1`. Mounted here because this is the
          component whose position it reports on. */}
      <KbDebug />
      <nav
        aria-label="Main"
        className="fixed inset-x-0 bottom-0 z-30 bg-ink/95 backdrop-blur border-t border-bone/15 pb-[env(safe-area-inset-bottom)]"
        style={{ transform: 'translateY(var(--kb-inset, 0px))' }}
      >
        <div
          className="max-w-7xl mx-auto grid h-[var(--tabbar-h)]"
          style={{ gridTemplateColumns: `repeat(${TABS.length}, minmax(0, 1fr))` }}
        >
          {TABS.map((tab) => {
            const current = active === tab.id;
            const count = badges[tab.id] ?? null;
            const href = tabHref(tab.id, online);
            return (
              <Link
                key={tab.id}
                href={href}
                // A FULL prefetch, not Next's default. Every route is dynamic
                // since the CSP nonce (#880), and the default prefetch of a
                // dynamic route stops at the first loading boundary, so a tap
                // still waited for the server. The five dock pages are shells
                // whose content loads in the browser, so their payloads are
                // small and the same for every visitor; with them in the
                // router cache a tap opens its page with no request. Next
                // keeps a full prefetch for its static stale time (5 min) and
                // fetches it again on the next press when it is older.
                prefetch
                // The home tab is the one that must clear the selection — see
                // the header comment. Harmless elsewhere but not needed: the
                // other routes read the store as a handoff, not a filter.
                // Every tab then marks its page to open at the top; on `/`,
                // `onHomeTab` has already prevented the navigation and scrolled.
                onClick={(e) => {
                  if (tab.href === '/') onHomeTab(e);
                  landAtTop(e, href);
                  // After `onHomeTab`, which prevents the navigation on `/`.
                  // The same plain-press test `landAtTop` uses: a press that
                  // opens a new tab or window, or one that goes nowhere, moves
                  // no mark.
                  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                  // A press on the open page's own tab still navigates (Next
                  // replaces the earlier, unfinished one), but the pathname
                  // never changes, so the effect would not drop an earlier
                  // mark: press Music, then Up Next again on /listen before
                  // Music lands, and Music stayed lit over Up Next. That
                  // second press is what a reader who thinks the first one
                  // missed does. Home on `/` prevents its navigation above,
                  // so the earlier press goes on and keeps its mark.
                  setPressed(href !== pathname ? { id: tab.id, from: pathname } : null);
                }}
                aria-current={current ? 'page' : undefined}
                data-pressed={lit === tab.id && !current ? '' : undefined}
                className={itemClass(lit === tab.id)}
              >
                {/* The badge rides the icon's corner, so the label row keeps one
                    height on every tab. It is hidden from the accessibility
                    tree; the `sr-only` words carry the count in the name. */}
                <span className="relative">
                  {tab.icon}
                  {count && (
                    <span
                      aria-hidden
                      className="absolute -top-1.5 left-3 min-w-4 h-4 px-1 rounded-full bg-bolt text-on-bolt font-mono text-[11px] leading-4 text-center"
                    >
                      {count}
                    </span>
                  )}
                </span>
                <span>{tab.label}</span>
                {count && <span className="sr-only">, {count} new</span>}
              </Link>
            );
          })}
        </div>
      </nav>
    </>
  );
}
