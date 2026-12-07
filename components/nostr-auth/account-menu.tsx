'use client';
import { useEffect, useRef, useState, useCallback } from 'react';
import { useMenuKeys } from '../use-menu-keys';
import { usePathname, useRouter } from 'next/navigation';
import { subscribeBunkerHealth, subscribeBunkerRestore, bunkerRefusal, restoreBunkerSigner, isKeyEphemeral, listDecryptOptOutOffered, shortNpub, type NostrIdentity } from '@/lib/nostr';
import { storage } from '@/lib/storage';
import { useApp } from '@/lib/store';
import { getErrorMessage } from '@/lib/util';
import { MutedAccountsSection } from './muted-accounts';
import { ExportKeySection } from './export-key';
import { ProfileEditor } from '../profile-editor';
import { ThemeMenuLink } from '../theme-toggle';
import { SpamMenuRow } from '../spam-toggle';
import { BugReportModal } from '../bug-report-modal';
import { BunkerApprovalNotice } from '../bunker-approval-notice';
import { BunkerRestoreNotice } from '../bunker-restore-notice';
import { MutesSyncNotice } from '../mutes-sync-notice';
import { Avatar } from '../avatar';
import { isNativeIos } from '@/lib/native/platform';

// Surfaced inside AccountMenu when the NIP-46 bunker subscription has
// gone stale (typically because iOS suspended the PWA's WebSocket while
// it was backgrounded). Lives here rather than inside SparkWallet /
// NwcWallet because the failure is signer-side, not wallet-side. The
// reconnect button calls restoreBunkerSigner which reuses the same
// persisted client_sk, so the bunker treats us as the same logical
// client and skips re-auth.
// Storage-restricted browsers (private mode, partitioned storage) leave the
// local key in memory only — the session works, a reload loses it. A soft
// hint, mirroring the storage.nwcUri.isEphemeral() line in nwc-wallet.tsx,
// rather than a banner demanding action: the Drive backup still exists, so the
// recovery is just signing in again.
function LocalKeyEphemeralBanner() {
  if (storage.signer.get() !== 'local' || !isKeyEphemeral()) return null;
  return (
    <div className="text-[11px] text-bolt/80 border border-bolt/40 bg-bolt/10 px-2 py-1.5 mb-3">
      Storage is restricted in this browser — you&apos;ll be signed out when you
      reload. {isNativeIos()
        ? 'Paste your nsec again to come back.'
        : 'Sign in with Google and your PIN to come back.'}
    </div>
  );
}

// `stale` is a PROP rather than this component's own subscription, because the
// trigger button carries a marker for the same flag — see <AccountMenu>. Two
// subscriptions to one observable would be two things to keep in step, and the
// failure mode is the one that makes this whole area hard: a dot with no banner
// behind it, or a banner nothing points at.
function BunkerHealthBanner({ stale, restoring }: { stale: boolean; restoring: boolean }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  // The signer's OWN last refusal, when the fault is a refusal rather than a
  // dead link. Seeded from the module rather than only set by the button below,
  // so a refusal that happened during the PAGE-LOAD restore is already on
  // screen the first time the user opens this menu — the press that would
  // otherwise be needed to learn it is a press against a signer that has
  // already given its answer.
  const [refusal, setRefusal] = useState<string | null>(null);
  useEffect(() => { setRefusal(bunkerRefusal()); }, [stale]);

  if (!stale) return null;

  // THE THREE FAILURES NEED THREE SENTENCES, because they need three different
  // acts from the user, and two of them used to share one.
  //
  // `unreachable` means the pointer is intact and nothing answered — waking the
  // signer app and pressing this again is the fix, and telling that user to
  // sign out is advice that costs them a Clave pairing for nothing.
  //
  // `refused` means the signer ANSWERED and said no: the link works, the
  // pairing does not. Clave sends this when its side of the pairing is gone, or
  // at its cap of five connections. It used to be reported as `unreachable`, so
  // the banner told an iPhone user *"No answer from your signer. Open it, then
  // try again."* about a signer that had just answered — and the retry it asked
  // for could never work, because the fix is to pair again. The signer's own
  // words are QUOTED rather than paraphrased: "Pairing limit reached" and
  // "Client not paired" want different next moves and only the reader can pick
  // between them.
  //
  // `no-session` means the pointer is gone, and only a fresh sign-in brings it
  // back.
  async function reconnect() {
    setBusy(true); setErr(null);
    try {
      const r = await restoreBunkerSigner();
      setRefusal(r.kind === 'refused' ? r.message : null);
      if (r.kind === 'unreachable') {
        // THE SECOND HALF OF THE INSTRUCTION IS NOW THE APP'S JOB. This used to
        // read "Open it, then try again", which is two app switches and a press
        // — and the press was carrying only the timing, which the page already
        // has: `startBunkerRevive` retries on the foreground return that ending
        // the first half produces. Telling someone to do what the app is about
        // to do teaches them the app does not.
        setErr('No answer from your signer. Open it — this reconnects on its own when you come back.');
      } else if (r.kind === 'no-session') {
        setErr('Reconnect failed. Try signing out and back in.');
      }
    } catch (e) {
      setErr(getErrorMessage(e, 'reconnect failed'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="border border-nostr/40 bg-nostr/10 p-2 mb-3 flex flex-col gap-1">
      {/* The headline states the FAULT, and a refusal is a different fault from
          a suspended socket. Naming the iPhone at someone whose signer just
          answered sends them to fix the one thing that is working.

          IT NAMES NO DEVICE, and that is a fix rather than a softening. This
          said "your iPhone" for every signer on every platform, so the largest
          group that reads it — Amber in bunker mode, which is Android and
          nothing else — was told about hardware they do not own, on the one
          screen that is supposed to explain what went wrong. Android suspends a
          backgrounded socket exactly as iOS does; the sentence is true for both
          the moment it stops picking one. */}
      <span className="text-[11px] text-bone leading-snug">
        {refusal
          ? <>Your signer refused this connection: “{refusal}”</>
          : <>Signer disconnected — your phone may have suspended the link to it.</>}
      </span>
      {refusal && (
        <span className="text-[10px] text-muted leading-snug">
          Sign out and pair it again. If it says the limit is reached, remove this
          site in your signer first.
        </span>
      )}
      <div className="flex items-center gap-2">
        {/* DISABLED BY THE MODULE'S RESTORE FLAG, not only by `busy`, and the
            case that needs it is a menu that was CLOSED. `busy` is this
            component's own state and this component only exists while the panel
            is open — so pressing Reconnect, closing the menu and opening it
            again showed a fresh, pressable RECONNECT with a restore still on the
            wire, for about 30 s if a relay connected and then went quiet. The
            module flag outlives the panel, so the control says what is actually
            happening. `restoreBunkerSigner` coalesces, so a press there joins
            the attempt rather than opening a competing transport — but a control
            that silently does nothing is still worse than one that says it is
            already running. <BunkerRestoreNotice> above carries the elapsed
            count; this is the control's own state. */}
        <button
          onClick={reconnect}
          disabled={busy || restoring}
          className="btn-ghost text-[10px] py-1 px-2 disabled:opacity-30"
        >
          {busy || restoring ? 'Reconnecting…' : 'Reconnect'}
        </button>
      </div>
      {/* Its OWN row, not the button's. Beside the button the inline slot was
          sized for three words and squeezed "Reconnect" to a character a line
          at 390px. */}
      {err && <span className="text-[10px] text-nostr/80 leading-snug">{err}</span>}
    </div>
  );
}

/**
 * The way back out of "open my private lists on load".
 *
 * It renders ONLY when the lists open on load for a signer outside the browser
 * (`listDecryptOptOutOffered`) — after a press, or by default for a NIP-46
 * bunker since 2026-12-06 — and that is the point rather than an
 * optimisation. Granting it removes the two notices, so the
 * control the user granted it from is gone; without this there is no surface
 * left that mentions the setting at all. Showing it unconditionally would be
 * worse in the other direction — a preference nobody has expressed, sitting in
 * the menu explaining a state that does not apply to them.
 *
 * Turning it off does not re-lock anything that is already on screen. The next
 * load simply stops asking the signer, and the notices come back, which is
 * exactly the state the user is asking to return to.
 */
function ListUnlockSection({ npub }: { npub: string }) {
  // Read in an effect rather than during render: this is localStorage, so a
  // render-time read differs between the server pass and the first client one
  // and React calls that a hydration mismatch.
  const [on, setOn] = useState(false);
  // Again when <MutesSyncNotice> starts to load: its button is in this same menu
  // and has just set the flag, so the way back shows at once.
  const loading = useApp((s) => s.mutesLoading);
  useEffect(() => { setOn(listDecryptOptOutOffered(npub)); }, [npub, loading]);

  if (!on) return null;

  return (
    <div className="border-t border-bone/15 mt-4 pt-3">
      <p className="text-[10px] text-muted leading-snug">
        Your private favorites and mutes open automatically on this device.
      </p>
      <button
        type="button"
        onClick={() => { storage.listUnlock.set(npub, false); setOn(false); }}
        className="btn-inline text-[11px] text-muted hover:text-nostr mt-1"
      >
        ask me again instead
      </button>
    </div>
  );
}

export function AccountMenu({
  identity,
  onSignOut,
  overlay = false,
  triggerClassName = '',
}: {
  identity: NostrIdentity;
  onSignOut: () => void;
  /**
   * Drawn on the now-playing screen (`<NowPlayingAccountMenu>`) rather than in
   * the header. Asked for from that screen on 2026-11-13: *"if I click my
   * avatar in the top right, I'd like it to open the same menu that it does on
   * the home screen."* The same menu, with two differences: no theme link — a
   * palette switch inside the player was asked to go (see <AuthControl>'s
   * `overlay`) — and "my boosts" closes the player first, or the page it opens
   * would load hidden under it.
   */
  overlay?: boolean;
  /** Sizing from the host's bar (the player's `BAR_CHIP_LG`). */
  triggerClassName?: string;
}) {
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [reporting, setReporting] = useState(false);
  // `overlay` only: where the panel's top goes, just under the button. In the
  // header the button is the last thing on the right, so `right-0` lines the
  // panel up with the screen; in the player's bar the ✕ (and SIGN IN) sit to
  // its right, and a 358px panel anchored to the button ran off the LEFT edge
  // of a 390px phone (measured, e2e:npmenu). So there the panel is `fixed`,
  // 16px from the right edge, at this height. The player's root carries a
  // transform, which makes it the containing block for `fixed` — and it covers
  // the whole viewport, so the button's viewport coordinates are the right ones.
  //
  // MEASURED AGAINST THAT CONTAINING BLOCK, not the viewport. The menu mounts
  // with the player, mid slide-in, while the root is still translated a screen
  // down — the viewport reading put the closed-menu notice anchor ~100dvh low,
  // off-screen, until the menu was opened once (review of #549). Relative to
  // the nearest transformed ancestor, the slide cancels out.
  const [overlayTop, setOverlayTop] = useState<number | null>(null);
  const measureOverlayTop = useCallback(() => {
    const el = triggerRef.current;
    if (!overlay || !el) return;
    let block: Element | null = el.parentElement;
    while (block && getComputedStyle(block).transform === 'none') block = block.parentElement;
    const base = block ? block.getBoundingClientRect().top : 0;
    setOverlayTop(Math.round(el.getBoundingClientRect().bottom - base + 8));
  }, [overlay]);
  useEffect(() => { measureOverlayTop(); }, [measureOverlayTop, open]);
  const [signerStale, setSignerStale] = useState(false);
  // Subscribed ONCE here and passed down, like `signerStale` and for the same
  // reason: the banner's disabled Reconnect and the notice's sentence are two
  // readings of one module flag, and two subscriptions would be two things to
  // keep in step.
  const [restoring, setRestoring] = useState(false);
  const router = useRouter();
  const pathname = usePathname();
  // `overlay` only: "my boosts" closes the player once the ADDRESS has reached
  // the boosts page, not before. A live page (`/live/<npub>`, `/stream/<naddr>`)
  // sends a closing player home, and that newer push discarded the pending one
  // — the press ended on `/` (review of #549). Once the address has changed,
  // that page is gone and its effect cannot run.
  const collapseOnArrival = useRef<string | null>(null);
  useEffect(() => {
    if (collapseOnArrival.current && pathname === collapseOnArrival.current) {
      collapseOnArrival.current = null;
      useApp.getState().setPlayerExpanded(false);
    }
  }, [pathname]);
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const close = useCallback(() => setOpen(false), []);
  useMenuKeys({ open, menuRef, triggerRef, close });

  // BOTH SIGNER SIGNALS LIVE INSIDE THE CLOSED MENU, AND THAT IS WHY NEITHER
  // ARRIVED. The page-load bunker restore is the one handshake nobody is
  // watching: it runs on its own on every cold load, and until it settles the
  // account button is the only thing on screen that knows anything about it.
  // Reported for Clave on the iOS PWA — a new deploy is a cold load, so each
  // one ran this, and the user met the result as an app that had quietly
  // stopped being able to sign.
  //
  // The two signals get different treatment on purpose. The approval wait is
  // TRANSIENT and it is asking for an act in another app, so it is rendered in
  // full below the button where it can say so. Staleness is a STATE with no
  // natural end, so it gets a dot and not a box: an undismissable panel under
  // the header for a socket the OS suspends whenever the user backgrounds the
  // app would be on screen more often than not.
  useEffect(() => subscribeBunkerHealth(setSignerStale), []);
  useEffect(() => subscribeBunkerRestore((r) => setRestoring(r.restoring)), []);

  // Dismiss on click-outside / Escape so the menu doesn't trap focus.
  useEffect(() => {
    if (!open) return;
    function onMouseDown(e: MouseEvent) {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') setOpen(false);
    }
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  // The private mute list stayed shut, and <MutesSyncNotice> in the menu below
  // says so. The notice was a box on the home page until 2026-12-03 (Chad: "It
  // interrupts the sites home page"); with it in here, this dot is the only
  // thing a closed menu shows about it.
  const mutesShut = useApp((s) => s.mutesSync === 'degraded');

  const name = identity.profile?.display_name || identity.profile?.name;
  const pic = identity.profile?.picture;

  return (
    <div ref={wrapperRef} className="relative">
      <button
        ref={triggerRef}
        onClick={() => { measureOverlayTop(); setOpen((o) => !o); }}
        className={`btn-ghost group flex items-center gap-2 ${overlay ? 'px-2 py-1 text-xs' : ''} ${triggerClassName}`}
        aria-haspopup="menu"
        aria-expanded={open}
        // The visible name is `hidden` below `sm:` — display:none is out of
        // the accessibility tree — so on a phone this button had NO name: an
        // `alt=""` avatar and a ▾. The label is the same text at every width.
        aria-label={
          `Account: ${name || shortNpub(identity.npub, 6)}` +
          // The dot below is the only thing that says this, and a dot has no
          // accessible name of its own. It reads as part of the button's name
          // rather than as a `title`, because a hover tooltip is not reachable
          // on the phone this whole path exists for.
          (signerStale ? ' — signer disconnected' : mutesShut ? ' — private mute list not opened' : '')
        }
      >
        {/* THE MARKER IS AN OVERLAY, NEVER ITS OWN COLUMN. This row has no width
            to give: at 390px the wordmark already needs 142px of a 141.6px box,
            so a 6px dot plus the flex gap would come out of the one measurement
            <AppHeader> is pinned against. Positioned over the avatar it costs
            zero layout, at any width. */}
        <span className="relative inline-flex flex-shrink-0">
          {/* <Avatar>, not a bare <img>: a picture that fails to load gives the
              generated 20x20 avatar in the same box, where the old one hid
              itself and left the name with no mark beside it. */}
          {pic ? (
            <Avatar
              pubkey={identity.pubkey}
              picture={pic}
              name={name}
              className="w-5 h-5 rounded-full border border-nostr/40"
            />
          ) : (
            <span className="text-nostr">◆</span>
          )}
          {/* ONE dot for both, and it pulses for the signer alone: a dead link
              stops every signature, a shut mute list only shortens the list. */}
          {(signerStale || mutesShut) && (
            <span
              aria-hidden
              data-account-dot
              className={`absolute -top-0.5 -right-0.5 w-1.5 h-1.5 rounded-full bg-nostr ${signerStale ? 'animate-bolt' : ''}`}
            />
          )}
        </span>
        <span className="hidden sm:inline truncate max-w-[160px] lg:max-w-[280px]">
          {name || shortNpub(identity.npub, 6)}
        </span>
        <span className="opacity-40 group-hover:opacity-100 transition text-[10px]">
          {open ? '▴' : '▾'}
        </span>
      </button>

      {/* The approval wait, where someone who has not opened the menu can read
          it. Same anchor and same width as the menu itself, so the two never
          disagree about where this belongs, and `!open` because the menu
          renders its own copy — one signal, never two boxes.

          It contributes NO layout: the wrapper is absolute, and
          <BunkerApprovalNotice> renders null unless a wait is live, which
          leaves a zero-height box nothing can be clicked through.

          `bg-ink` because both notices tint with `bg-bone/5`, which is
          translucent: floating over the page, the search box and the episode
          title read straight through the sentence. Inside the menu the card
          is already opaque. A zero-height box paints nothing, so the fill
          costs nothing while idle. */}
      {!open && (
        <div
          className={`${overlay ? 'fixed right-4' : 'absolute right-0 top-full mt-2'} w-[min(360px,calc(100vw-2rem))] z-30 flex flex-col gap-2 bg-ink`}
          style={overlay ? { top: overlayTop ?? 64 } : undefined}
        >
          <BunkerApprovalNotice />
          {/* The restore's own window, which the two signals above cannot
              describe: the approval notice needs the signer to have ANSWERED,
              and the dot needs the attempt to have SETTLED. On a cold load this
              anchor is the only place it can appear at all — the restore runs
              unprompted, and nobody opens a menu to watch a handshake they have
              not been told about. It renders null while the approval notice is
              up, so this stack is never two boxes about one wait. */}
          <BunkerRestoreNotice />
        </div>
      )}

      {open && (
        <div
          ref={menuRef}
          role="menu"
          // `overlay`: CAPPED to the room under it, and it scrolls. A `fixed`
          // box never scrolls with the page, so on a phone in landscape (~320px
          // under Safari's bars) an open mute list or a banner pushed "sign out"
          // and "report a bug" below the edge, unreachable (review of #549) —
          // the ⋯ panel in the same bar caps itself the same way.
          className={`${overlay ? 'fixed right-4 overflow-y-auto overscroll-contain' : 'absolute right-0 top-full mt-2'} w-[min(360px,calc(100vw-2rem))] card bg-ink p-4 z-30 shadow-xl`}
          style={overlay ? {
            top: overlayTop ?? 64,
            maxHeight: `calc(100dvh - ${overlayTop ?? 64}px - max(0.5rem, env(safe-area-inset-bottom)))`,
          } : undefined}
        >
          <div className="border-b border-bone/15 pb-3 mb-3">
            <div className="text-sm">{name || 'Anon'}</div>
            <div className="text-[10px] text-muted truncate">{shortNpub(identity.npub, 8)}</div>
            <div className="flex items-center gap-2 mt-2">
              <button
                onClick={() => { setEditing(true); setOpen(false); }}
                className="btn-ghost text-[10px] py-1 px-2"
              >
                edit profile
              </button>
              {/* The one place "my boosts" belongs now that the lookup lives in
                  the podcast search box: that box takes an npub the user has to
                  have to hand, and nobody has their own npub to hand. This is
                  where the rest of their identity already is. */}
              <button
                onClick={() => {
                  setOpen(false);
                  const to = `/npub/${identity.npub}`;
                  if (overlay) {
                    if (pathname === to) useApp.getState().setPlayerExpanded(false);
                    else collapseOnArrival.current = to;
                  }
                  router.push(to);
                }}
                className="btn-ghost text-[10px] py-1 px-2"
              >
                my boosts
              </button>
            </div>
          </div>

          {/* Beside the health banner, never instead of it: they say opposite
              things. Stale means the transport looks dead; this means it
              demonstrably is not — the signer answered, it just answered "not
              yet". The one that matters here is the "Stop waiting" control,
              which is otherwise only reachable from the boost modal. */}
          <BunkerApprovalNotice className="mb-3" />
          {/* Repeated inside the panel because opening the menu unmounts the
              anchored copy above, and a user who opens it MID-RESTORE is the one
              most likely to be looking for exactly this. It counts from the
              module's own timestamp, so it opens at the real elapsed figure
              rather than restarting at zero. */}
          <BunkerRestoreNotice className="mb-3" />
          <BunkerHealthBanner stale={signerStale} restoring={restoring} />
          <LocalKeyEphemeralBanner />
          {/* Beside the mute list it is about. It renders null unless a private
              half exists and stayed shut. */}
          <MutesSyncNotice />

          {/* A reading preference, beside the mute list it works with. The `-mx-3`
              wrapper puts the row's label on the same x as the name above while its
              hover fill reaches toward the card's edge. Not in the overlay
              form, as the theme link is not: the fullscreen player is a media
              surface, and the header on every other route carries it. */}
          {!overlay && <div className="-mx-3"><SpamMenuRow /></div>}

          <MutedAccountsSection />

          <ExportKeySection />

          <ListUnlockSection npub={identity.npub} />


          {/* The theme control lives here now rather than in the page header,
              where a rarely-touched preference sat among primary actions as
              the one bare icon in a row of bordered chips. It does NOT close
              the menu: flipping the palette is something you want to see land,
              and closing the thing you are looking at to show you the result
              hides half of it. "sign out" closes because it has to. */}
          <div className="border-t border-bone/15 mt-4 pt-3 flex flex-wrap items-center justify-between gap-3">
            <button
              onClick={() => { onSignOut(); setOpen(false); }}
              className="btn-mini"
            >
              sign out
            </button>
            <div className="flex flex-wrap items-center justify-end gap-2">
              {/* Opens <BugReportModal>, which asks first and then opens a
                  pre-filled GitHub issue; see lib/bug-report.ts. */}
              <button
                type="button"
                onClick={() => { setOpen(false); setReporting(true); }}
                className="btn-mini"
              >
                report a bug
              </button>
              {!overlay && <ThemeMenuLink />}
            </div>
          </div>
        </div>
      )}

      {/* Outside the `open &&` block: the editor portals to <body> and must
          survive the menu closing behind it. */}
      {editing && <ProfileEditor identity={identity} onClose={() => setEditing(false)} />}
      {reporting && <BugReportModal onClose={() => setReporting(false)} />}
    </div>
  );
}
