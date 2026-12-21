'use client';
import { CLIPS_ON } from '@/lib/clips-flag';
import { useEffect, useRef, useState, useCallback, type ReactNode } from 'react';
import { useMenuKeys } from '../use-menu-keys';
import { usePathname, useRouter } from 'next/navigation';
import { subscribeBunkerHealth, subscribeBunkerRestore, bunkerRefusal, restoreBunkerSigner, isKeyEphemeral, shortNpub, type NostrIdentity } from '@/lib/nostr';
import { storage } from '@/lib/storage';
import { useApp } from '@/lib/store';
import { hasNwc } from '@/lib/v4v/nwc-state';
import { getErrorMessage } from '@/lib/util';
import { MutedAccountsSection } from './muted-accounts';
import { ExportKeySection } from './export-key';
import { ProfileEditor } from '../profile-editor';
import { ThemeMenuRow } from '../theme-toggle';
import { SpamMenuRow } from '../spam-toggle';
import { NewBadgeMenuRow } from '../new-badge-toggle';
import { MenuRowFrame, OnOffBox, RowChevron } from '../menu-row';
import { NOSTR_SEND_TYPES, maySendToNostr, type NostrSendType, type NostrSendTypeId } from '@/lib/nostr-send';
import { useNostrSend } from '@/lib/use-nostr-send';
import { CLIP_EVENTS_ON } from '@/lib/clips-flag';
import { BugIcon, ScissorsIcon, SignOutIcon } from '../icons';
import { ShareNostrPicker } from '../boost-modal/share-nostr-picker';
import { useSharePicker } from '../boost-modal/use-share-picker';
import { StreamReceipts, receiptsWithheld } from '../streaming-settings';
import { LABEL as FAVORITES_MODE_LABEL, useFavoritesMode } from '../favorites-privacy';
import { useFavoritesTotal } from '../favorites-settings';
import { BugReportModal } from '../bug-report-modal';
import { BunkerApprovalNotice } from '../bunker-approval-notice';
import { BunkerRestoreNotice } from '../bunker-restore-notice';
import { MutesSyncNotice } from '../mutes-sync-notice';
import { Avatar } from '../avatar';
import { isNativeIos } from '@/lib/native/platform';
import { useRoomAboveDock } from '../use-room-above-dock';
import { ScrollCue, useScrollCue } from '../scroll-cue';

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
        <span className="text-[11px] text-muted leading-snug">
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
          className="btn-ghost text-[11px] py-1 px-2 disabled:opacity-30"
        >
          {busy || restoring ? 'Reconnecting…' : 'Reconnect'}
        </button>
      </div>
      {/* Its OWN row, not the button's. Beside the button the inline slot was
          sized for three words and squeezed "Reconnect" to a character a line
          at 390px. */}
      {err && <span className="text-[11px] text-nostr/80 leading-snug">{err}</span>}
    </div>
  );
}

/**
 * The way back out of "open my private lists on load".
 *
 * It renders ONLY when the flag is set, and that is the point rather than an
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
function ListUnlockSection({ npub, on, onOff }: { npub: string; on: boolean; onOff: () => void }) {
  if (!on) return null;

  return (
    // The same block as <ExportKeySection> above it on this screen: a small
    // uppercase label, the sentence, a button (Chad, 2026-12-06: "each little
    // submenu ... needs to reflect the same style").
    <div className="border-t border-bone/15 mt-4 pt-3 space-y-2">
      <div className="text-[11px] uppercase tracking-widest text-muted">Private lists</div>
      <p className="text-[11px] text-muted leading-relaxed">
        Your private favorites and mutes open automatically on this device.
      </p>
      <button
        type="button"
        onClick={() => { storage.listUnlock.set(npub, false); onOff(); }}
        className="btn-ghost text-[11px] py-1 px-2"
      >
        ask me again instead
      </button>
    </div>
  );
}

/**
 * Whether "open my private lists on load" is set for this account — the flag
 * <ListUnlockSection> is the way out of, and half of what puts the "Keys &
 * private lists" row in the menu.
 *
 * Read in an effect rather than during render: this is localStorage, so a
 * render-time read differs between the server pass and the first client one
 * and React calls that a hydration mismatch. Again when <MutesSyncNotice>
 * starts to load: its button is in this same menu and has just set the flag,
 * so the row shows at once.
 */
function useListUnlock(npub: string): [boolean, (v: boolean) => void] {
  const [on, setOn] = useState(false);
  const loading = useApp((s) => s.mutesLoading);
  useEffect(() => { setOn(storage.listUnlock.get(npub)); }, [npub, loading]);
  return [on, setOn];
}

/** The sub-screens of the open menu. `main` is the list of rows. */
type Screen = 'main' | 'posting' | 'muted' | 'keys';

const SCREEN_TITLE: Record<Exclude<Screen, 'main'>, string> = {
  posting: 'Posting to Nostr',
  muted: 'Blocked accounts',
  keys: 'Keys & private lists',
};

/**
 * A row with › — it opens a screen inside this menu, or goes to the control
 * that owns its setting — the same pattern as the wallet's first screen
 * (`<WalletRow>`). It is `<MenuRowFrame>` (components/menu-row.tsx), the ONE
 * row look every row of this menu shares (Chad, 2026-12-06), with a ›.
 */
function MenuRow({
  id,
  glyph,
  glyphClass,
  label,
  value,
  warn = false,
  onClick,
  rowRef,
}: {
  id: string;
  glyph: ReactNode;
  /** `text-bolt` for a Lightning row; the default is the menu's magenta. */
  glyphClass?: string;
  label: string;
  value?: string | null;
  warn?: boolean;
  onClick: () => void;
  rowRef?: (el: HTMLButtonElement | null) => void;
}) {
  return (
    <MenuRowFrame
      id={id}
      glyph={glyph}
      glyphClass={glyphClass}
      label={label}
      value={value}
      valueWarn={warn}
      onClick={onClick}
      rowRef={rowRef}
      trailing={<RowChevron />}
    />
  );
}

/**
 * "Boosts: my feed" — the posting row's value, from the keys the boost modals
 * write. A row value is a claim: "streaming record on" only when a receipt
 * WOULD publish (`receiptsWithheld`, the test the screen's own notice uses),
 * else "streaming record on, not published", as the screen says. "Streaming
 * record" is the switch's own title ("Public record of my streaming
 * payments"), one name for one thing.
 */
function postingSummary(identity: NostrIdentity): string {
  const boosts = !storage.shareNostr.get()
    ? 'not posted'
    : storage.shareNostrAs.get() === 'site' ? 'anonymous' : 'my feed';
  const receipts = !storage.streamReceipts.get()
    ? ''
    : receiptsWithheld(identity) === 'none' ? ' · streaming record on' : ' · streaming record on, not published';
  // Each "Also send to Nostr" type that is ON, by its own label ("playlists on").
  const sends = NOSTR_SEND_TYPES.filter((x) => maySendToNostr(x.id, identity.npub)).map((x) => ` · ${x.label.toLowerCase()} on`).join('');
  return `Boosts: ${boosts}${receipts}${sends}`;
}

/**
 * One "Also send to Nostr" switch (lib/nostr-send.ts): the same value as the box beside
 * that type's SAVE (`useNostrSend`), so a change here shows in an open form at once.
 */
// A type whose text glyph reads badly gets an SVG here (lib/nostr-send.ts stays free of React):
// most fonts draw ✂ thin and small, so clips take the same ScissorsIcon as "My clips" (docs/ui.md).
const SEND_ICONS: Partial<Record<NostrSendTypeId, ReactNode>> = { clips: <ScissorsIcon /> };

function NostrSendRow({ type, npub }: { type: NostrSendType & { id: NostrSendTypeId }; npub: string }) {
  const [on, setOn, visitOnly] = useNostrSend(type.id, npub);
  return (
    <MenuRowFrame
      id={`send-${type.id}`}
      role="menuitemcheckbox"
      checked={on}
      onClick={() => setOn(!on)}
      data={{ 'data-nostr-send': type.id }}
      glyph={SEND_ICONS[type.id] ?? type.glyph}
      label={type.label}
      value={`${on ? type.sends : 'Off: saved on this site only.'}${visitOnly ? ' This visit only: this browser did not keep it.' : ''}`}
      valueWarn={visitOnly}
      trailing={<OnOffBox on={on} />}
    />
  );
}

/**
 * "Posting to Nostr": everything this app posts in the user's name, in one
 * place (Chad's design canvas, 2026-12-05). Nothing here is a new setting:
 *
 *   - the boost share choice is the SAME pair of keys the two boost modals
 *     write (`useSharePicker`), drawn by the same `<ShareNostrPicker>`, so a
 *     change in either place is a change in both. The modals keep their picker
 *     for one boost;
 *   - the streaming receipts and running totals (`<StreamReceipts>`, the same
 *     control the wallet's Streaming screen shows), beside the share choice
 *     that withholds them;
 *   - favorites and the wallet backup keep their own controls, where their
 *     confirmations and warnings live. This screen shows their state and goes
 *     there.
 */
function PostingScreen({
  identity,
  onFavorites,
  onWallet,
}: {
  identity: NostrIdentity;
  onFavorites: () => void;
  onWallet: () => void;
}) {
  const { shareNostr, setShareNostr, shareAs, setShareAs } = useSharePicker(identity);
  const sendTypes = NOSTR_SEND_TYPES.filter((x) => x.offered);
  const { mode, mounted } = useFavoritesMode();
  const favorites = !mounted ? null : mode ? FAVORITES_MODE_LABEL[mode] : 'Not chosen yet';
  // NWC is the one rail whose backup is a choice (the checkbox on its Wallet
  // settings screen). Spark backs its seed up by itself and WebLN has nothing
  // to back up, so for those the row only goes to the wallet.
  const backup = hasNwc()
    ? (storage.nwcBackup.get(identity.npub) ? 'NWC: on, encrypted' : 'NWC: off')
    : null;
  return (
    <div data-menu-screen="posting">
      {/* Each block opens with the wallet's small uppercase label (Boost
          notes, the receipts switch, Your data on Nostr), so this screen reads
          like the wallet's Streaming screen (Chad, 2026-12-06). */}
      <p className="text-[11px] text-muted mb-3">Everything this app can post to Nostr in your name.</p>
      <p className="text-[11px] uppercase tracking-widest text-muted mb-1.5">Boost notes</p>
      <ShareNostrPicker
        signedIn
        share={shareNostr}
        shareAs={shareAs}
        onShareChange={setShareNostr}
        onShareAsChange={setShareAs}
        noteNoun="A public note"
      />
      <p className="text-[11px] text-muted mt-1.5">
        The boost window shows the same choice. A change there changes it here.
        On a live stream, “My feed” also posts the boost as a line in the stream&apos;s chat.
      </p>
      <StreamReceipts recheck={`${shareNostr}:${shareAs}`} tone="nostr" />
      {/* "Also send to Nostr" (Chad, 2026-12-20): what a SAVE on this site may also send.
          Off until the person turns it on; the box beside that SAVE is the same value. Only
          the types this build can send (lib/nostr-send.ts), so none on a site without them. */}
      {sendTypes.length > 0 && (
        <>
          <p className="text-[11px] uppercase tracking-widest text-muted mt-4 mb-1.5">Also send to Nostr</p>
          <p className="text-[11px] text-muted mb-1">
            What you save stays on this site. When a switch is on, it also goes to Nostr, signed with your key. The box “Also send to Nostr” beside SAVE is the same switch.
          </p>
          <div className="border-t border-bone/15">
            {sendTypes.map((x) => <NostrSendRow key={x.id} type={x} npub={identity.npub} />)}
          </div>
        </>
      )}
      <p className="text-[11px] uppercase tracking-widest text-muted mt-4 mb-1.5">Your data on Nostr</p>
      <div className="border-t border-bone/15">
        <MenuRow id="favorites" glyph="♡" label="Favorites list" value={favorites} onClick={onFavorites} />
        <MenuRow id="wallet-backup" glyph="⚡" glyphClass="text-bolt" label="Wallet backup" value={backup} onClick={onWallet} />
      </div>
      {/* The check of 2026-12-20 (docs/nostr.md, "What this app signs, and who asked"):
          these go out after a change the person made, with no second press. */}
      <p className="text-[11px] text-muted mt-2" data-posting-by-itself>
        These go out by themselves, a moment after a change you make: your favorites list
        (as chosen above), your mute list, app settings such as the last wallet you paid
        with (encrypted), and a Spark wallet&apos;s backup (encrypted).
      </p>
      <p className="text-[11px] text-muted mt-2">
        Everything else goes out only when you press it, and is public: likes, replies,
        reposts, follows, zaps, chat messages{CLIP_EVENTS_ON ? ', a clip you send to Nostr' : ''} and profile edits.
      </p>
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
  // Which screen of the open menu shows. Every open starts on `main`.
  const [screen, setScreen] = useState<Screen>('main');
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
  // The header form: capped to the room above the dock, and it scrolls, as
  // the `overlay` form does (components/use-room-above-dock.ts).
  const headerRoom = useRoomAboveDock(triggerRef, !overlay && open);
  // "More below" at the panel's foot while it scrolls (components/scroll-cue.tsx).
  const cue = useScrollCue(menuRef, open);
  const close = useCallback(() => setOpen(false), []);
  useMenuKeys({ open, menuRef, triggerRef, close });

  // Focus follows the screen, as in the wallet's screens: a sub-screen focuses
  // its "← Account", and back focuses the row that opened it. Without it, the
  // pressed row unmounts and focus falls to <body>, outside the menu, where the
  // arrow keys of `useMenuKeys` do nothing and Tab does not close the menu.
  const backRef = useRef<HTMLButtonElement | null>(null);
  const rowRefs = useRef<Partial<Record<Screen, HTMLButtonElement | null>>>({});
  const lastScreen = useRef<Screen>('main');
  useEffect(() => {
    const from = lastScreen.current;
    lastScreen.current = screen;
    if (!open || from === screen) return;
    if (screen !== 'main') backRef.current?.focus();
    else rowRefs.current[from]?.focus();
  }, [screen, open]);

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
  const mutesUnread = useApp((s) => s.mutesSyncReason === 'unread');
  const muteUnsaved = useApp((s) => (s.mutesUnsaved?.pubkey === identity.pubkey ? s.mutesUnsaved.why : null));
  // A block that waits for the shut half: the half is the cause, and the name says that.
  const muteName = (muteUnsaved === 'shut' || (mutesShut && !mutesUnread && !muteUnsaved)) ? ' — private mute list not opened'
    : muteUnsaved ? ' — a block is not saved' : mutesUnread ? ' — mute list not loaded' : '';
  const mutedCount = useApp((s) => s.mutedPubkeys.size);
  const [listUnlock, setListUnlock] = useListUnlock(identity.npub);
  // YOUR FAVORITES (PR 4, mockup B). The count is the one /favorites shows
  // (`useFavoritesTotal`), and like the page it says nothing rather than "0".
  const favTotal = useFavoritesTotal();
  const { mode: favMode, mounted: favModeMounted } = useFavoritesMode();
  const favModeValue = !favModeMounted ? null : favMode ? FAVORITES_MODE_LABEL[favMode] : 'Not set';

  const name = identity.profile?.display_name || identity.profile?.name;
  const pic = identity.profile?.picture;

  // Read only while open: the menu body renders on the client only, after a
  // press, so this localStorage read cannot differ from a server pass.
  const keysValue = open
    ? [
        storage.signer.get() === 'local' && 'Your private key',
        listUnlock && 'Private lists open by themselves',
      ].filter(Boolean).join(' · ') || null
    : null;

  // Leave the menu for a page. `overlay`: the player closes once the ADDRESS
  // has reached the page, not before. A live page (`/live/<npub>`,
  // `/stream/<naddr>`) sends a closing player home, and that newer push
  // discarded the pending one — the press ended on `/` (review of #549). Once
  // the address has changed, that page is gone and its effect cannot run.
  function goTo(to: string) {
    setOpen(false);
    if (overlay) {
      if (pathname === to) useApp.getState().setPlayerExpanded(false);
      else collapseOnArrival.current = to;
    }
    router.push(to);
  }

  // The favorites settings open in the "Your favorites" window, never inside
  // this menu: they publish kind:10333 from dialogs of their own, and this
  // menu closes on any press outside it, which would unmount such a dialog
  // mid-publish (components/favorites-settings.tsx). Close, then open, as the
  // wallet row does; this menu adds no history entry, so the window's stays.
  function openFavSettings() {
    setOpen(false);
    useApp.getState().setFavSettings(true);
  }

  return (
    <div ref={wrapperRef} className="relative">
      <button
        ref={triggerRef}
        onClick={() => {
          measureOverlayTop();
          lastScreen.current = 'main';
          setScreen('main');
          setOpen((o) => !o);
        }}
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
          (signerStale ? ' — signer disconnected' : muteName)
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
          {/* ONE dot for all of them, and it pulses for the signer alone: a dead link
              stops every signature, a shut mute list only shortens the list. */}
          {(signerStale || muteName) && (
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
        <span className="opacity-40 group-hover:opacity-100 transition text-[11px]">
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
          className={`${overlay ? 'fixed right-4' : 'absolute right-0 top-full mt-2'} overflow-y-auto overscroll-contain w-[min(360px,calc(100vw-2rem))] card bg-ink p-4 z-30 shadow-xl`}
          style={overlay ? {
            top: overlayTop ?? 64,
            maxHeight: `calc(100dvh - ${overlayTop ?? 64}px - max(0.5rem, env(safe-area-inset-bottom)))`,
          } : headerRoom ? { maxHeight: headerRoom } : undefined}
        >
          {screen === 'main' ? (
            <>
              <div className="border-b border-bone/15 pb-3 mb-3">
                {/* The wallet's stamp, in this menu's colour: "⚡ LIGHTNING
                    WALLET" is yellow there, so this one is magenta (Chad,
                    2026-12-06: Lightning yellow, Nostr magenta). */}
                <div data-menu-stamp className="stamp text-nostr border-nostr/60 mb-2">◆ NOSTR ACCOUNT</div>
                <div className="text-sm">{name || 'Anon'}</div>
                <div className="text-[11px] text-muted truncate">{shortNpub(identity.npub, 8)}</div>
                <div className="flex items-center gap-2 mt-2">
                  <button
                    onClick={() => { setEditing(true); setOpen(false); }}
                    className="btn-ghost text-[11px] py-1 px-2"
                  >
                    edit profile
                  </button>
                  {/* The one place "my boosts" belongs now that the lookup lives in
                      the podcast search box: that box takes an npub the user has to
                      have to hand, and nobody has their own npub to hand. This is
                      where the rest of their identity already is. */}
                  <button
                    onClick={() => goTo(`/npub/${identity.npub}`)}
                    className="btn-ghost text-[11px] py-1 px-2"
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

              {/* THE ROWS (Chad's design canvas, 2026-12-05: "rows, not
                  buttons"). A row with › opens a screen inside this menu; the
                  switches change in place and do NOT close the menu, because
                  their change lands on the page behind it and a visitor wants to
                  see it land. Nothing that was in this menu went away: muted
                  accounts and the keys moved one level down, and "Posting to
                  Nostr" is new. */}
              <div data-menu-screen="main">
                {/* Chad's mockup B (2026-12-08): the favorites group first, then
                    the account. "Who can see them" and "Backup, restore, OPML"
                    open the same window; the mode is the value, so a closed
                    window still says where the list lives. */}
                <p className="text-[11px] uppercase tracking-widest text-muted mb-1">Your favorites</p>
                <MenuRow
                  id="all-favorites"
                  glyph="♡"
                  label="All favorites"
                  value={favTotal > 0 ? String(favTotal) : null}
                  onClick={() => goTo('/favorites')}
                />
                <MenuRow id="fav-privacy" glyph="◐" label="Who can see them" value={favModeValue} onClick={openFavSettings} />
                <MenuRow id="fav-tools" glyph="⇅" label="Backup, restore, OPML" onClick={openFavSettings} />
                {/* Alpha only (NEXT_PUBLIC_CLIPS): the listener's own clips, link-only ones too. */}
                {CLIPS_ON && <MenuRow id="my-clips" glyph={<ScissorsIcon />} label="My clips" onClick={() => goTo('/podcasts/clips')} />}
                <p className="text-[11px] uppercase tracking-widest text-muted mt-3 mb-1">Account</p>
                <MenuRow
                  id="posting"
                  glyph="◆"
                  label="Posting to Nostr"
                  value={postingSummary(identity)}
                  onClick={() => setScreen('posting')}
                  rowRef={(el) => { rowRefs.current.posting = el; }}
                />
                {/* Only with a mute in the list, as before the rows: an empty
                    list is a screen with nothing to do. */}
                {mutedCount > 0 && (
                  <MenuRow
                    id="muted"
                    glyph="⊖"
                    label="Blocked accounts"
                    value={`${mutedCount} ${mutedCount === 1 ? 'account' : 'accounts'}`}
                    onClick={() => setScreen('muted')}
                    rowRef={(el) => { rowRefs.current.muted = el; }}
                  />
                )}
                {/* Reading preferences. The same three rows as the signed-out
                    "Sign in ▾" dropdown, in this menu's row look
                    (`look="account"`: the glyph cell, a divider, a magenta
                    ON/OFF box), so they read as rows of THIS menu (Chad,
                    2026-12-06). Not in the overlay form: the fullscreen player
                    is a media surface, and the header on every other route
                    carries them. The theme row was a "light mode" chip in this
                    menu's footer. */}
                {!overlay && (
                  <>
                    <SpamMenuRow look="account" />
                    <NewBadgeMenuRow look="account" />
                    <ThemeMenuRow look="account" />
                  </>
                )}
                {/* Only when one of its two applies — a key stored on this
                    device, or private lists that open by themselves — as each
                    section rendered only then before the rows. */}
                {keysValue && (
                  <MenuRow
                    id="keys"
                    glyph="⚿"
                    label="Keys & private lists"
                    value={keysValue}
                    onClick={() => setScreen('keys')}
                    rowRef={(el) => { rowRefs.current.keys = el; }}
                  />
                )}
                {/* Opens <BugReportModal>, which asks first and then opens a
                    pre-filled GitHub issue; see lib/bug-report.ts. No ›: it
                    leaves the menu. The bug (Chad, 2026-12-06: "put a little
                    bug in front of" it) and Sign out's door are SVGs, so each
                    button's text stays exactly its label. */}
                <MenuRowFrame
                  id="bug"
                  glyph={<BugIcon />}
                  label="Report a bug"
                  onClick={() => { setOpen(false); setReporting(true); }}
                />
                <MenuRowFrame
                  id="signout"
                  glyph={<SignOutIcon />}
                  label="Sign out"
                  muted
                  onClick={() => { onSignOut(); setOpen(false); }}
                />
              </div>
            </>
          ) : (
            <div>
              <button
                ref={backRef}
                type="button"
                data-menu-back
                onClick={() => setScreen('main')}
                className="btn-mini mb-3"
              >
                ← Account
              </button>
              <h4 className="font-display text-lg leading-tight mb-2">{SCREEN_TITLE[screen]}</h4>
              {screen === 'posting' && (
                <PostingScreen
                  identity={identity}
                  onFavorites={openFavSettings}
                  onWallet={() => { setOpen(false); useApp.getState().setWalletOpen(true); }}
                />
              )}
              {screen === 'muted' && <MutedAccountsSection />}
              {screen === 'keys' && (
                <div data-menu-screen="keys">
                  <ExportKeySection />
                  <ListUnlockSection npub={identity.npub} on={listUnlock} onOff={() => setListUnlock(false)} />
                  {!keysValue && (
                    <p className="text-[11px] text-muted">Nothing to set here on this device now.</p>
                  )}
                </div>
              )}
            </div>
          )}
          <ScrollCue shown={cue.shown} bottom={cue.bottom} />
        </div>
      )}

      {/* Outside the `open &&` block: the editor portals to <body> and must
          survive the menu closing behind it. */}
      {editing && <ProfileEditor identity={identity} onClose={() => setEditing(false)} />}
      {reporting && <BugReportModal onClose={() => setReporting(false)} />}
    </div>
  );
}
