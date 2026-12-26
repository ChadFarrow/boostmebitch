'use client';
import { useWalletChange } from '@/lib/use-wallet-change';
import { useMenuKeys } from './use-menu-keys';
import { useEffect, useRef, useState, useCallback } from 'react';
import { useApp } from '@/lib/store';
import { isGoogleAuthConfigured, preloadGis, startGoogleSignIn } from '@/lib/nostr/google-auth';
import { isLikelyAndroid, isLikelyIOS } from '@/lib/nostr';
import { hasAnyWallet } from '@/lib/v4v/wallets';
import { WalletBalanceChip } from './wallet-balance';
import { ThemeMenuRow, ThemeToggle } from './theme-toggle';
import { SpamMenuRow } from './spam-toggle';
import { NewBadgeMenuRow } from './new-badge-toggle';
import { BugReportModal } from './bug-report-modal';
import { useRoomAboveDock } from './use-room-above-dock';
import { ScrollCue, useScrollCue } from './scroll-cue';

// The header auth control — one entry point for two independent logins.
// Lightning (wallet) and Nostr are separate: a wallet connects without any
// Nostr identity. This component renders:
//   • the wallet balance chip inline once a wallet is connected (opens the
//     wallet modal),
//   • a single "Sign in ▾" dropdown listing both options when NOTHING is
//     connected, or a direct button for whichever one remains,
//   • nothing (delegating to <NostrAuth>'s AccountMenu) once both are set.
// The Nostr account menu itself is still owned/rendered by <NostrAuth>, which
// sits right after this in the header; both modals' open-state lives in the
// store (walletOpen / signInOpen) so triggering either from here just flips a
// flag. <WalletModal> itself is rendered by <WalletModalHost> in the root
// layout, not here.
//
// TWO HOSTS, NOT ONE. <AppHeader> renders it on `/`, `/live`, `/favorites` and
// `/playlists`; <FullscreenPlayer> renders a second instance with `overlay`,
// because that overlay is `fixed z-50` and covers <TabBar> (`z-30`) — so on
// `/live/<npub>`, `/npub/<npub>` and `/stream/<naddr>`, where there is no
// header at all, neither login had a trigger. Google was the visible half of
// that: this dropdown is the only place the "Continue with Google" row has
// ever existed. Two mounted instances are safe — nothing here is module-level,
// and `useWalletChange`/`useMenuKeys` are per-instance.
export function AuthControl({ overlay = false }: { overlay?: boolean } = {}) {
  const identity = useApp((s) => s.identity);
  // Read once on the client, like <SignInModal>'s own flags, so `navigator`
  // stays off the server render. They name the signer in the Nostr row's
  // subtitle and nothing else — no control is gated on them here.
  const [ios] = useState(() => isLikelyIOS());
  const [android] = useState(() => isLikelyAndroid());
  const setWalletOpen = useApp((s) => s.setWalletOpen);
  const setSignInOpen = useApp((s) => s.setSignInOpen);
  const walletRestoring = useApp((s) => s.walletRestoring);
  const [, setTick] = useState(0);
  const [menuOpen, setMenuOpen] = useState(false);
  // Outside the menu's lifetime: the modal must survive the menu closing.
  const [reporting, setReporting] = useState(false);
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  // Wallet state is read from localStorage (hasAnyWallet), which the server
  // can't see — so gate it behind mount. Without this, SSR renders the
  // signed-out "Sign in" control while the client's first render sees the
  // connected wallet, a hydration mismatch that made React discard and
  // regenerate the whole header subtree on every load. First client render now
  // matches SSR; the real wallet state paints one tick later.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  // Re-render on rail-state changes so the control flips between the
  // "Sign in" affordance and the connected chip without a remount.
  // railPref included: this control renders the EFFECTIVE rail, which moves when
  // the preference moves even though no readiness flag changed.
  useWalletChange(() => setTick((t) => t + 1), { railPref: true });

  // Dismiss the dropdown on outside-click / Escape.
  useEffect(() => {
    if (!menuOpen) return;
    function onDown(e: MouseEvent) {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') setMenuOpen(false);
    }
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [menuOpen]);

  const authTriggerRef = useRef<HTMLButtonElement | null>(null);
  const authMenuRef = useRef<HTMLDivElement | null>(null);
  const closeMenu = useCallback(() => setMenuOpen(false), []);
  useMenuKeys({ open: menuOpen, menuRef: authMenuRef, triggerRef: authTriggerRef, close: closeMenu });
  // Capped to the room above the dock, and it scrolls with a "more" cue: at
  // 375×667 "Report a bug" sat under the tab bar, where no scroll reached it
  // (2026-12-09). The overlay form is inside the fullscreen player, which
  // covers the dock, so it is not capped by it.
  const authMenuRoom = useRoomAboveDock(authTriggerRef, menuOpen && !overlay);
  const authMenuCue = useScrollCue(authMenuRef, menuOpen);

  // THE OVERLAY'S CONTROLS ARE 26px, not `.btn-ghost`'s 38. That bar is
  // <FullscreenPlayer>'s — ← BACK, the ⋯ menu, the balance box and ✕ are all
  // `px-2 py-1` with a 16px line box — and a 38px SIGN IN among them read as a
  // different control rather than a peer. `text-xs`'s line-height is 1rem, so
  // 16 + 8 + 2 = 26, the same arithmetic ← BACK does.
  // The overlay's lg: half is the fullscreen player's BAR_CHIP_LG, written out
  // here because that file imports this one.
  const trigger = `btn-ghost flex items-center ${overlay ? 'px-2 py-1 text-xs lg:h-[38px] lg:px-3 lg:text-sm' : 'px-[var(--header-rem)]'}`;


  const walletConnected = mounted && hasAnyWallet();
  const needNostr = !identity;
  // After mount, like walletConnected: it reads the inlined client id AND
  // whether this page runs inside the iOS app, where Google cannot sign in —
  // and the server cannot know that, so a first-render read would differ.
  const googleConfigured = mounted && isGoogleAuthConfigured();

  // NOTHING TO RENDER IS A NULL, not an empty wrapper. In the overlay the two
  // wallet chips are gone, so a signed-in user leaves this component with no
  // children — and an empty `flex` div still takes one of the bar's `gap-2`s,
  // which puts 8px between ✕ and the control before it for no reason.
  if (overlay && !needNostr) return null;

  return (
    <div ref={wrapperRef} className="relative flex items-center gap-[calc(0.5*var(--header-rem))]">
      {/* NOT IN THE OVERLAY. <FullscreenPlayer>'s bar had this chip because the
          wallet had no other route from a screen that covers <AppHeader> and
          the dock — and the boost modal, opened from that same screen, now
          carries its own ⚡ WALLET button in BOTH states (see its note). Two
          controls for one modal on one screen, and the player's bar is the one
          with no room: it holds ← BACK, the ⋯ menu and ✕, and the six tiles
          moved into that menu to give the cover its space back. The SIGN IN
          entries below stay — those are a different question, and #413's gap
          was about them too. */}
      {walletConnected && !overlay && (
        <button
          onClick={() => setWalletOpen(true)}
          className="btn-ghost flex items-center gap-[calc(0.5*var(--header-rem))] px-[var(--header-rem)] max-sm:text-[length:calc(0.875*var(--header-rem))]"
          aria-label="Manage Lightning wallet"
        >
          <span className="text-bolt">⚡</span>
          {/* Renders null until a balance is known (or for rails that expose
              none, e.g. WebLN) — the lit ⚡ still reads as "connected".

              THE OVERLAY FORM DROPS THE NUMBER, and that is a money-path
              decision rather than a layout one. `useWalletBalance` re-reads on
              every `payment_sent` notification and each read opens a NIP-47
              connection; wallet-balance.tsx records that burst as "the single
              largest contributor to the socket leak that took payments down
              mid-session", which is why it is debounced and why the number of
              MOUNTED instances matters. Header chip + boost modal is two; a
              third, mounted for the rest of the session once the player has
              been opened, would make every leg of a boost sent from the
              fullscreen player three reads instead of two. The lone ⚡ is what
              reads as "connected" anyway — see the null case above. */}
          {!overlay && <WalletBalanceChip />}
        </button>
      )}

      {/* Nothing connected → one combined dropdown with both logins. */}
      {!walletConnected && needNostr && (
        <>
          <button
            ref={authTriggerRef}
            onClick={() => {
              // Fetch the GIS script one gesture BEFORE the Google item is
              // tapped. That tap has to open the consent popup synchronously
              // (see startGoogleSignIn), which it can only do once the script
              // is on the page — and reading the menu is the time we have.
              if (googleConfigured) preloadGis();
              setMenuOpen((o) => !o);
            }}
            className={`${trigger} gap-[calc(0.25*var(--header-rem))]${overlay ? '' : ' hit-44'}`}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
          >
            <span>Sign in</span>
            <span className="opacity-50 text-[11px]">{menuOpen ? '▴' : '▾'}</span>
          </button>
          {menuOpen && (
            <div
              ref={authMenuRef}
              role="menu"
              className="absolute right-0 top-full mt-2 w-60 card bg-ink p-2 z-40 shadow-xl overflow-y-auto overscroll-contain"
              style={authMenuRoom ? { maxHeight: authMenuRoom } : undefined}
            >
              {/* Order: the two Nostr-identity options first (Nostr proper, then
                  Google, which also ends in a Nostr identity — it just mints the
                  key for you), wallet last since it's a different axis entirely:
                  Lightning with no identity at all. */}
              <button
                role="menuitem"
                onClick={() => { setMenuOpen(false); setSignInOpen(true); }}
                className="w-full text-left px-3 py-2 rounded hover:bg-bone/5 transition flex items-start gap-2 text-sm"
              >
                {/* Fixed-width, centred glyph column: ◆ / ◉ / ⚡ have different
                    advance widths (⚡ is an emoji and widest), so without it the
                    three labels start at three different x positions. leading-5
                    matches text-sm's line box, so items-start lands the glyph on
                    the TITLE's line rather than centring it against the whole
                    two-line block — which is what put it beside the subtitle. */}
                <span className="text-nostr w-4 shrink-0 text-center leading-5">◆</span>
                <span className="flex flex-col">
                  <span>Sign in with Nostr</span>
                  {/* Names the prerequisite rather than the benefit. The benefits
                      ("notes, favorites, sync") are identical to the Google
                      option's, so leading with them gave no basis to choose.

                      NAMING THE PHONE'S SIGNER HERE IS WHY THERE IS NO SECOND
                      ROW. Clave had one of its own for a while, on the argument
                      that reaching it cost three taps. It did not: this row
                      already lands on the Remote Signer tab — an iPhone has no
                      extension, so `hasExt` is false and that is the default
                      view — and the Clave box is the first thing in it. The
                      extra row was a second door into the same room, and the
                      cost of one was a menu that listed the same sign-in twice.
                      So the signer goes in the subtitle instead, where it does
                      the one job the row actually did: telling someone who owns
                      Clave that this is their way in. */}
                  <span className="text-[11px] text-muted">
                    {ios
                      ? 'Already have a key — Clave, Primal or an extension'
                      : android
                        ? 'Already have a key — Amber, Primal or an extension'
                        : 'Already have a key — extension or signer'}
                  </span>
                </span>
              </button>
              {/* A peer of the option above, not a detail inside it. This used to
                  live only INSIDE the sign-in modal, which meant the people it
                  exists for had to first pick "Sign in with Nostr" to reach the
                  thing that exists precisely because they don't have Nostr.

                  It is back on that modal's method list as well now — last,
                  under a rule — because this dropdown renders on four routes
                  and the modal opens on every one. Two entry points into one
                  screen, not two screens: the wording is shared verbatim, so
                  change it in one place and change it in both. */}
              {googleConfigured && (
                <button
                  role="menuitem"
                  onClick={() => {
                    // FIRST and synchronously: this click is the only moment
                    // the browser will let the consent popup open. The panel
                    // mounts in a later task and picks the request up from
                    // there — it cannot start one of its own.
                    startGoogleSignIn();
                    setMenuOpen(false);
                    setSignInOpen(true, 'google');
                  }}
                  className="w-full text-left px-3 py-2 rounded hover:bg-bone/5 transition flex items-start gap-2 text-sm"
                >
                  <span className="text-bone w-4 shrink-0 text-center leading-5">◉</span>
                  <span className="flex flex-col">
                    <span>Continue with Google</span>
                    {/* Names the wallet as well as the account, because the
                        new-account branch really does provision one
                        (`provisionSparkFromKey`) — and without it this option
                        reads as strictly less capable than "Connect wallet"
                        below, the only row that mentions a wallet at all. A
                        person who came to boost picked that one and ended up
                        with a wallet and no identity. Only the NEW-account
                        branch derives a wallet; a returning user restores the
                        one they have, so "New here?" carries the condition for
                        both halves of the sentence, not just the account. */}
                    <span className="text-[11px] text-muted">New here? Creates an account and wallet for you</span>
                  </span>
                </button>
              )}
              <button
                role="menuitem"
                onClick={() => { setMenuOpen(false); setWalletOpen(true); }}
                className="w-full text-left px-3 py-2 rounded hover:bg-bone/5 transition flex items-start gap-2 text-sm"
              >
                <span className="text-bolt w-4 shrink-0 text-center leading-5">⚡</span>
                <span className="flex flex-col">
                  <span>Connect wallet</span>
                  <span className="text-[11px] text-muted">Boost with Lightning — no Nostr needed</span>
                </span>
              </button>
              {/* Below a rule, because it is not a fourth way to sign in. It is
                  here at all because search, playback and favorites all work
                  signed out, so hosting the theme control only where an
                  identity exists would take it away from every visitor who
                  hasn't got one — the same reason the tab bar's Favorites tab is not gated
                  on `identity`. Leaves the menu open: you want to see the
                  palette land. */}
              {/* Not in the overlay form: the fullscreen player is a media
                  surface with its own chrome, and a palette switch inside it
                  was asked to go. Every route that renders this menu without
                  `overlay` still carries it. */}
              {!overlay && (
                <div className="border-t border-bone/15 mt-1 pt-1">
                  <ThemeMenuRow />
                  <SpamMenuRow />
                  <NewBadgeMenuRow />
                  <button
                    role="menuitem"
                    type="button"
                    onClick={() => { setMenuOpen(false); setReporting(true); }}
                    className="w-full text-left px-3 py-2 rounded hover:bg-bone/5 transition flex items-start gap-2 text-sm"
                  >
                    <span className="text-bone w-4 shrink-0 text-center leading-5">✎</span>
                    <span className="flex flex-col">
                      <span>Report a bug</span>
                      <span className="text-[11px] text-muted">Tell us what went wrong</span>
                    </span>
                  </button>
                </div>
              )}
              <ScrollCue shown={authMenuCue.shown} bottom={authMenuCue.bottom} />
            </div>
          )}
        </>
      )}

      {/* Only the wallet is missing → direct connect button, UNLESS one is
          already on its way back up. hasAnyWallet() is false for the whole
          Spark SDK-import + operator-handshake window on a cold load, so
          without this the header spends those seconds inviting the user to
          connect a wallet they already have. Still opens the modal on tap —
          it's a status label, not a lock. */}
      {/* Also not in the overlay, and for the same reason: the boost modal's
          button reads "⚡ NO WALLET — CONNECT ONE" in exactly this state. */}
      {!walletConnected && !needNostr && !overlay && (
        <button
          onClick={() => setWalletOpen(true)}
          className="btn-ghost flex items-center gap-[calc(0.5*var(--header-rem))] px-[var(--header-rem)] max-sm:text-[length:calc(0.875*var(--header-rem))]"
          aria-label={walletRestoring ? 'Wallet connecting' : 'Connect Lightning wallet'}
        >
          <span className={walletRestoring ? 'text-bolt animate-bolt' : 'text-muted'}>⚡</span>
          <span className="hidden sm:inline">
            {walletRestoring ? 'connecting…' : 'Connect wallet'}
          </span>
        </button>
      )}

      {/* Only Nostr is missing → direct sign-in button.
          This is the ONE state with no dropdown anywhere in the header:
          <AccountMenu> needs an identity and the combined sign-in menu only
          renders when nothing at all is connected. So the bare theme icon
          comes back here, and only here — moving a control into a menu is an
          improvement only where the menu exists. The overlay form drops it
          with the rest of the theme control; the header on `/` is one tap
          away and still carries it. */}
      {walletConnected && needNostr && (
        <>
          <button
            onClick={() => setSignInOpen(true)}
            className={`${trigger} gap-2 ${overlay ? '' : 'max-sm:text-[length:calc(0.875*var(--header-rem))]'}`}
          >
            <span className="text-nostr">◆</span>
            <span className="hidden sm:inline">Sign in</span>
          </button>
          {!overlay && <ThemeToggle />}
        </>
      )}

      {/* Outside the menu's `menuOpen &&` block, like <AccountMenu>'s profile
          editor: it portals to <body> and must survive the menu closing. */}
      {reporting && <BugReportModal onClose={() => setReporting(false)} />}
    </div>
  );
}
