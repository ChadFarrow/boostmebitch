'use client';

import { useWalletChange } from '@/lib/use-wallet-change';
import dynamic from 'next/dynamic';
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { ModalShell } from './modal-shell';
import { hasNwc } from '@/lib/v4v/nwc-state';
import { hasSpark, sparkAvailable, sparkLastFailure, subscribeSparkFailure } from '@/lib/v4v/spark';
import { hasWebln, isWeblnChosen, weblnEnable, weblnPicked } from '@/lib/v4v/webln';
import { clearOtherWallets } from '@/lib/v4v/wallets';
import { recordLastRail } from '@/lib/nostr';
import { markSparkBackup } from '@/lib/spark-backup-tag';
import { useApp } from '@/lib/store';
import { storage } from '@/lib/storage';
// `next/dynamic`: <NwcWallet> imports the SDK-bearing lib/v4v/nwc.ts, and this
// modal is mounted by <WalletModalHost> in the root layout — a static import
// put `@getalby/sdk` in every route's first load. See lib/v4v/nwc-state.ts.
const NwcWallet = dynamic(() => import('./nwc-wallet').then((m) => m.NwcWallet), { ssr: false });
import { useConfirm } from './confirm-dialog';
import { sparkIsFromKey } from './nostr-auth/provision-spark';
import { useSparkUnbacked } from './spark-backup-switch';
import { SparkWallet } from './spark-wallet';
import { WeblnWallet } from './webln-wallet';
import { StreamRate, StreamedLog, useStreamedLog, useStreamingSummary } from './streaming-settings';
import { DefaultAmounts, useDefaultAmountsSummary } from './boost-modal/default-amounts';

type Rail = 'nwc' | 'spark' | 'webln';

// `picked`: a tap in the picker chose this form. False when the modal opened
// straight on it because the picker would have had one row — that tap is what
// consents to the form's backup read, so without it the read waits for one.
// Also false for a tap in the picker's first PICK_SETTLE_MS on screen (below).
type WalletView =
  | { kind: 'picker'; switching: boolean }
  | { kind: 'connecting'; rail: Rail; switching: boolean; picked: boolean }
  | { kind: 'connected' };

type PickerRow = { rail: Rail; icon: string; title: string; desc: string };

// A tap this soon after the picker appeared is not consent to a backup read.
// The picker now opens BY ITSELF over a pay dialog with no wallet
// (`useWalletFirst`), so the second tap of a double-tap on a BOOST can land on
// a row one frame later — and under a signer that may not decrypt unattended
// (Amber, a bunker) the NWC form's read on mount puts the connection string in
// the signer's approval sheet. Such a tap still opens the form (it is never
// dropped); the read waits for the form's own Restore button, as after the
// one-row skip. A person reads "Connect a wallet" before tapping: far longer.
const PICK_SETTLE_MS = 500;

// The rows the picker offers. Read per call, not captured: an extension can
// inject `window.webln` after the modal mounted.
function pickerRows(): PickerRow[] {
  return [
    ...(hasWebln()
      ? [{ rail: 'webln' as const, icon: '◈', title: 'WebLN', desc: 'Use the Alby browser extension · tap to enable' }]
      : []),
    // Plain words first, the protocol name second: these three rows are the
    // first thing a newcomer reads about paying, and "NWC · Paste a
    // nostr+walletconnect:// URI" told them nothing about which to pick.
    { rail: 'nwc', icon: '⚡', title: 'NWC', desc: 'Connect a Lightning wallet you already have (Nostr Wallet Connect)' },
    // Not inside the iOS app, which holds no funds (`sparkAvailable`).
    ...(sparkAvailable()
      ? [{ rail: 'spark' as const, icon: '✶', title: 'Spark', desc: 'A wallet this app creates and backs up for you — self-custodial' }]
      : []),
  ];
}

// A picker with one row is not a choice — inside the iOS app it is NWC alone.
// The modal skips it: the wallet button opens that rail's form, Disconnect
// returns to it, and "Switch wallet" is not offered (docs/wallets.md).
function onlyPickerRow(): PickerRow | null {
  const rows = pickerRows();
  return rows.length === 1 ? rows[0] : null;
}

// Where the modal stands with nothing connected — and where it opens.
function firstView(): WalletView {
  if (getActiveRail() !== null) return { kind: 'connected' };
  const only = onlyPickerRow();
  return only
    ? { kind: 'connecting', rail: only.rail, switching: false, picked: false }
    : { kind: 'picker', switching: false };
}

function railConnected(rail: Rail): boolean {
  return rail === 'nwc' ? hasNwc() : rail === 'spark' ? hasSpark() : isWeblnChosen();
}

// Mirrors pickRail() exactly (rail pref first, then NWC > Spark > WebLN
// priority, `railWhenUnnamed`, lib/util.ts): WebLN is "connected" only when
// the person picked it on this device (`isWeblnChosen()`), never because the
// extension exists. The pick outlives a reload; `enable()` waits for a press
// or the first payment.
function getActiveRail(): Rail | null {
  const pref = storage.railPref.get();
  if (pref && railConnected(pref)) return pref;
  if (hasNwc()) return 'nwc';
  if (hasSpark()) return 'spark';
  if (isWeblnChosen()) return 'webln';
  return null;
}

// The connected view's screens (2026-12-05, from the design Chad picked): one
// first screen with the balance, the card's warnings, Top up, Switch wallet and
// four rows, and each row its own screen. `view` is the WalletView the screen
// was opened in: a new view object (any setView) is a new start, so a Disconnect
// from Wallet settings and a new connection open on the first screen.
type Screen = 'main' | 'streaming' | 'amounts' | 'streamed' | 'settings';
type ScreenState = { screen: Exclude<Screen, 'main'>; rail: Rail | null; view: WalletView } | null;

const SCREEN_LABEL: Record<Exclude<Screen, 'main'>, string> = {
  streaming: 'Streaming',
  amounts: 'Default amounts',
  streamed: 'Streamed',
  settings: 'Wallet settings',
};

interface Props {
  onClose: () => void;
}

export function WalletModal({ onClose }: Props) {
  const identity = useApp((s) => s.identity);
  const setSignInOpen = useApp((s) => s.setSignInOpen);
  // A Spark wallet the page-load restore could not open: the picker is the
  // first thing the person sees, so its row says so and the form says why (#304).
  const sparkDidNotOpen = useSyncExternalStore(subscribeSparkFailure, sparkLastFailure, () => null)?.op === 'connect';
  const backupWithheld = useApp((s) => s.walletBackupWithheld);
  // A press meant to mark the Spark backup on Nostr and it did not land (#736).
  const sparkTagNote = useApp((s) => (identity && s.sparkTagNote?.npub === identity.npub ? s.sparkTagNote.kind : null));
  const [view, setView] = useState<WalletView>(firstView);
  const [opened, setOpened] = useState<ScreenState>(null);
  // The Wallet settings row's value, sent up by the NWC card (its backup on
  // Nostr) or the Spark card (a wallet with no backup), for the rail that sent it.
  const [settingsValue, setSettingsValue] = useState<{ rail: Rail; value: { text: string; warn: boolean } | null } | null>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const rowRefs = useRef<Partial<Record<Exclude<Screen, 'main'>, HTMLButtonElement | null>>>({});
  const lastScreen = useRef<Screen>('main');
  // When the picker last came on screen. A layout effect runs before the
  // browser paints or dispatches the next input, so no tap can beat it.
  const pickerShownAt = useRef(0);
  useLayoutEffect(() => {
    if (view.kind === 'picker') pickerShownAt.current = performance.now();
  }, [view.kind]);
  // Sync view when wallet state changes externally (e.g. auto-restore completes
  // after the modal is already open, or a disconnect fires from outside).
  useWalletChange(() => {
    setView((v) => {
      const active = getActiveRail();
      if (v.kind === 'connected' && !active) return firstView();
      if (v.kind === 'picker' && !v.switching && active) return { kind: 'connected' };
      // Auto-restore completing while the form for that rail is showing:
      // flip straight to connected without requiring the user to re-paste.
      if (v.kind === 'connecting' && active === v.rail) return { kind: 'connected' };
      return v;
    });
  });


  // Another wallet that connects closes the open one. For a Spark wallet with no known backup
  // that is a Disconnect, so it asks what Disconnect asks.
  const { noBackup, count } = useSparkUnbacked(identity);
  const [confirm, confirmEl] = useConfirm();
  async function switchWallet() {
    if (hasSpark() && noBackup && !(await sparkIsFromKey().catch(() => false)) && !(await confirm({
      title: 'Switch wallet?',
      body: (
        <p>
          This device knows of no backup of your Spark wallet on Nostr. When another wallet connects
          here, only its {count} words open it again. Wallet settings shows them.
        </p>
      ),
      confirmLabel: 'Switch wallet',
      danger: true,
    }))) return;
    setView({ kind: 'picker', switching: true });
  }

  // A new wallet that replaced a connected Spark retires Spark's backup on
  // Nostr too (#736), without waiting: the new wallet is already the payer.
  function retireReplacedSpark(replaced: boolean) {
    if (replaced && identity) void markSparkBackup(identity, true);
  }

  async function handleConnected(rail: Rail, opts?: { keepOpen?: boolean }) {
    retireReplacedSpark(await clearOtherWallets(rail, identity?.npub));
    // WebLN ranks last when no preference names a rail (NWC > Spark > WebLN),
    // so a wallet that comes up later by itself (the Spark restore at sign-in)
    // would outrank the WebLN the person just connected. The pick stays until
    // they pick something else (Chad, 2026-12-17), so it names the rail too.
    if (rail === 'webln') recordLastRail('webln', identity);
    // A connect that worked but left the card something to say — Spark's pasted
    // seed whose backup reached no relay — stays open on that card. The other
    // rails are cleared either way: this IS the new wallet.
    if (opts?.keepOpen) { setView({ kind: 'connected' }); return; }
    onClose();
  }

  // Tapping an ALREADY-CONNECTED rail in the switch picker makes it the
  // active payer (rail pref → pickRail / balance chip / menu summary follow)
  // without touching the other connections. Only connecting a NEW wallet
  // disconnects the others (clearOtherWallets in handleConnected).
  function handlePickerClick(rail: Rail, switching: boolean) {
    if (switching && railConnected(rail)) {
      // A press on the WebLN row is a pick even when WebLN is already enabled
      // (a fallback payment enables it without one), so its balance may be
      // read from now on (`weblnPicked`, lib/v4v/webln.ts).
      if (rail === 'webln') weblnPicked();
      recordLastRail(rail, identity);
      setView({ kind: 'connected' });
      return;
    }
    if (rail === 'webln') { void handleWeblnPickerClick(switching); return; }
    const settled = performance.now() - pickerShownAt.current >= PICK_SETTLE_MS;
    setView({ kind: 'connecting', rail, switching, picked: settled });
  }

  async function handleWeblnPickerClick(switching: boolean) {
    // WebLN has only one action — skip the form, enable inline, close on success.
    try {
      await weblnEnable();
      await handleConnected('webln');
    } catch {
      // Enable failed (user denied) — fall back to the form so they see the error.
      setView({ kind: 'connecting', rail: 'webln', switching, picked: true });
    }
  }

  function handleDisconnected() {
    setView(firstView());
  }

  const activeRail = getActiveRail();
  const onlyRow = onlyPickerRow();
  const screen: Screen = view.kind === 'connected' && opened && opened.view === view && opened.rail === activeRail
    ? opened.screen : 'main';

  // The focus follows the screen: into a screen, onto its "← Wallet"; back out,
  // onto the row that opened it. Without it a keyboard or screen-reader user is
  // left on a button that no longer exists.
  useEffect(() => {
    const prev = lastScreen.current;
    lastScreen.current = screen;
    if (prev === screen) return;
    if (screen !== 'main') backRef.current?.focus();
    else if (prev !== 'main') rowRefs.current[prev]?.focus();
  }, [screen]);

  function openScreen(next: Screen) {
    setOpened(next === 'main' ? null : { screen: next, rail: activeRail, view });
  }

  let headerTitle = 'Connect a wallet';
  let headerSub: string | null = 'Pick one to send Lightning payments.';
  if (view.kind === 'connected') {
    headerTitle = activeRail === 'nwc' ? 'NWC'
      : activeRail === 'spark' ? 'Spark'
      : activeRail === 'webln' ? 'WebLN'
      : 'Lightning Wallet';
    headerSub = null;
  } else if (view.kind === 'connecting') {
    headerTitle = view.rail === 'nwc' ? 'NWC' : view.rail === 'spark' ? 'Spark' : 'WebLN';
    // No picker row explained this rail, so the header does.
    headerSub = view.picked ? null : onlyRow?.desc ?? null;
  } else if (view.kind === 'picker' && view.switching) {
    headerTitle = 'Switch wallet';
    headerSub = null;
  }

  // The Spark mark that did not land (#736), shown where the wallet it is
  // about stands: over the Spark card after a reopen, and anywhere Spark is
  // not running after a retire.
  const tagNote = sparkTagNote === 'reopen' && activeRail === 'spark' ? (
    <div className="text-[11px] text-muted border border-bone/15 rounded p-3">
      Spark is open on this device, but its backup on Nostr still says it is
      turned off, so OnlyBoosts and your other devices will{' '}
      <strong className="text-bone">not</strong> open it by themselves.
    </div>
  ) : sparkTagNote === 'key' && activeRail === 'spark' ? (
    <div className="text-[11px] text-muted border border-bone/15 rounded p-3" data-spark-key-note>
      No backup was found on Nostr. This is the wallet that your Nostr key makes.
    </div>
  ) : sparkTagNote === 'retire' && activeRail !== 'spark' ? (
    <div className="text-[11px] text-muted border border-bone/15 rounded p-3">
      Spark is turned off on this device <strong className="text-bone">only</strong>.
      The Spark backup on Nostr was not marked as turned off, so OnlyBoosts or
      your other devices may still open a wallet from it.
    </div>
  ) : null;
  const note = view.kind === 'connected' && screen !== 'main' ? null : tagNote;

  function renderBody() {
    if (view.kind === 'connected') {
      const part = screen === 'main' ? 'main' : screen === 'settings' ? 'settings' : 'none';
      const railValue = settingsValue && settingsValue.rail === activeRail ? settingsValue.value : null;
      return (
        <div className="p-5 space-y-4">
          {screen !== 'main' && (
            <div className="space-y-3">
              <button ref={backRef} onClick={() => openScreen('main')} className="btn-mini" data-wallet-back>
                ← Wallet
              </button>
              {/* Streaming and Default amounts carry their own heading. */}
              {(screen === 'settings' || screen === 'streamed') && (
                <h4 className="font-display text-lg leading-tight">{SCREEN_LABEL[screen]}</h4>
              )}
            </div>
          )}
          {/* The rail card, mounted ONCE for as long as this view lasts, on
              every screen: it holds the top-up invoice, the one-time "restored"
              notice and the backup read, and a remount would lose or repeat
              them. Each card hides the half a screen does not show. */}
          <div hidden={part === 'none'}>
            {activeRail === 'nwc' && (
              <NwcWallet
                mode="card"
                part={part}
                onDisconnected={handleDisconnected}
                onSettingsValue={(value) => setSettingsValue({ rail: 'nwc', value })}
              />
            )}
            {activeRail === 'spark' && (
              <SparkWallet
                mode="card"
                part={part}
                onDisconnected={handleDisconnected}
                onSettingsValue={(value) => setSettingsValue({ rail: 'spark', value })}
              />
            )}
            {activeRail === 'webln' && (
              <WeblnWallet mode="card" part={part} onDisconnected={handleDisconnected} />
            )}
            {!activeRail && (
              <div className="text-[11px] text-muted">No wallet active.</div>
            )}
          </div>
          {screen === 'main' && (
            <>
              {!onlyRow && (
                <div>
                  {confirmEl}
                  <button
                    onClick={() => void switchWallet()}
                    className="btn-mini"
                  >
                    Switch wallet →
                  </button>
                </div>
              )}
              <WalletRows
                npub={identity?.npub}
                settingsValue={railValue}
                onOpen={openScreen}
                rowRef={(key, el) => { rowRefs.current[key] = el; }}
              />
            </>
          )}
          {/* The amount each boost surface opens with, all three together. It
              opens ON TOP of an open boost modal, so it and that modal's SET AS
              DEFAULT re-read on subscribeAmountDefaults (docs/money-boosts.md,
              "Default amounts"). */}
          {screen === 'amounts' && <DefaultAmounts />}
          {/* Streaming lives with the wallet, not in a settings page: it's a
              standing instruction to spend from THIS wallet without asking
              again, so the place it's turned on should be the place the user
              is looking at their balance — and the same place the record of
              what it has cost them lives. */}
          {screen === 'streaming' && <StreamRate />}
          {screen === 'streamed' && <StreamedScreen npub={identity?.npub} />}
        </div>
      );
    }

    if (view.kind === 'connecting') {
      const { rail, switching, picked } = view;
      // Nothing to go back to when the modal opened straight on this form.
      const back: WalletView | null = switching
        ? { kind: 'connected' }
        : onlyRow ? null : { kind: 'picker', switching: false };
      return (
        <div className="p-5 space-y-4">
          {back && (
            <button
              onClick={() => setView(back)}
              className="btn-mini"
            >
              ← Back
            </button>
          )}
          {/* The picker's withheld-backup note, for the form that stands in for
              a one-row picker. No tap chose this form, so it does not read the
              backup on mount; the tap that asks the signer is the button. */}
          {rail === 'nwc' && !picked && backupWithheld && !activeRail && (
            <div className="text-[11px] text-muted border border-bone/15 rounded p-3">
              Your wallet backup was <strong className="text-bone">not</strong> read
              automatically, so that your signer is not asked for it before you
              touch anything. Tap{' '}
              <strong className="text-bone">Restore from Nostr backup</strong> below
              to restore it; your signer will ask once.
            </div>
          )}
          {rail === 'nwc' && (
            <NwcWallet
              mode="form"
              onConnected={() => handleConnected('nwc')}
              autoRestore={picked || !backupWithheld}
            />
          )}
          {rail === 'spark' && (
            <SparkWallet mode="form" onConnected={(o) => handleConnected('spark', o)} />
          )}
          {rail === 'webln' && (
            <WeblnWallet mode="form" onConnected={() => handleConnected('webln')} />
          )}
        </div>
      );
    }

    // State 1 (nothing connected) or State 4 (switching)
    const { switching } = view;
    const rows = pickerRows();

    return (
      <div className="p-5 space-y-3">
        {/* A withholding the user cannot otherwise account for. On Amber the
            page-load restore of the Spark seed and the NWC backup is skipped on
            purpose — Amber renders decrypted plaintext in its approval sheet, so
            reading them uninvited puts a SEED PHRASE on screen before the user
            has touched anything. Refusing is right; leaving someone to wonder
            why their wallet did not come back is not, which is why this says so
            here, where they look when it is missing. */}
        {backupWithheld && !activeRail && !sparkAvailable() && (
          <div className="text-[11px] text-muted border border-bone/15 rounded p-3">
            Your wallet backup was <strong className="text-bone">not</strong> read
            automatically, so that your signer is not asked for it before you
            touch anything. Pick <strong className="text-bone">NWC</strong> below to
            restore it; your signer will ask once.
          </div>
        )}
        {backupWithheld && !activeRail && sparkAvailable() && (
          <div className="text-[11px] text-muted border border-bone/15 rounded p-3">
            Your wallet backup was <strong className="text-bone">not</strong> read
            automatically, because Amber shows the decrypted text on screen — and
            for the Spark wallet that text is your seed phrase. To restore it,
            pick <strong className="text-bone">Spark</strong> below and tap{' '}
            <strong className="text-bone">Restore from Nostr</strong>; Amber will
            ask once, and this time you are expecting it.
          </div>
        )}
        {switching && (
          <>
            <button
              onClick={() => setView({ kind: 'connected' })}
              className="btn-mini"
            >
              ← Back
            </button>
            {activeRail && (
              <div className="text-[11px] text-muted border border-bone/15 rounded p-3">
                Tap a connected wallet to make it the active payer. Connecting a
                new wallet will disconnect the others.
              </div>
            )}
          </>
        )}
        <div className="space-y-2">
          {rows.map(({ rail, icon, title, desc }) => {
            const connected = railConnected(rail);
            // Spark encrypts its seed to the user's Nostr key and backs it up to
            // their relays, so it genuinely can't run without an identity — its
            // connect card would dead-end on the same guard. Signed out, the row
            // OPENS SIGN IN instead (UI review, 2026-12-08, finding 14: a
            // disabled row with a pink hint looked pressable and did nothing,
            // and Spark is the easiest wallet for a new listener). Sign in opens
            // ON TOP of this sheet, which stays mounted, so after the sign-in
            // the same picker is there with this row live (or, when the account
            // has a Spark backup, the restore flips it to the connected card).
            // It is never a close-then-open: since #617 the close's history
            // step would close the new modal. NWC/WebLN work fully signed-out.
            const needsNostr = rail === 'spark' && !identity;
            return (
              <button
                key={rail}
                onClick={() => (needsNostr ? setSignInOpen(true) : handlePickerClick(rail, switching))}
                data-needs-nostr={needsNostr || undefined}
                className="w-full text-left card p-3 transition hover:border-bone/40"
              >
                <div className="text-sm font-medium">
                  {icon} {title}
                  {needsNostr && (
                    <span className="ml-2 text-[11px] text-nostr">◆ Sign in with Nostr first →</span>
                  )}
                  {rail === 'spark' && !needsNostr && !connected && sparkDidNotOpen && (
                    <span className="ml-2 text-[11px] text-nostr" data-spark-did-not-open>did not open · tap for why</span>
                  )}
                  {switching && activeRail === rail && (
                    <span className="ml-2 text-[11px] text-bolt">(active)</span>
                  )}
                  {switching && connected && activeRail !== rail && (
                    <span className="ml-2 text-[11px] text-muted">(connected — tap to switch)</span>
                  )}
                </div>
                <div className="text-xs text-bone/70 mt-0.5">{desc}</div>
              </button>
            );
          })}
        </div>
      </div>
    );
  }

  return (
    <ModalShell onClose={onClose} label={headerTitle} className="w-full max-w-md" closeButton>
      <div className="p-5 border-b border-bone/15">
        <div className="stamp text-bolt border-bolt/60 mb-2">⚡ LIGHTNING WALLET</div>
        <h3 className="font-display text-2xl leading-tight">{headerTitle}</h3>
        {headerSub && <p className="text-xs text-muted mt-1">{headerSub}</p>}
      </div>
      {/* One place for the note, mounted before it speaks: a screen reader announces a change,
          not a new region. A connected wallet has it on its first screen, with the card's warnings. */}
      <div role="status" className={note ? 'px-5 pt-5 -mb-1' : undefined}>{note}</div>
      {renderBody()}
    </ModalShell>
  );
}

/**
 * The first screen's four rows. Each value is a claim about money or about a
 * backup, so each comes from the same source as the screen it opens: the
 * streaming keys `<StreamRate>` reads, the defaults the boost modals open with,
 * the `bmb:streamed` log `<StreamedLog>` lists, and the NWC card's own reading
 * of the backup on Nostr (`onSettingsValue`). A value that is not known yet is
 * left out, never guessed.
 */
function WalletRows({ npub, settingsValue, onOpen, rowRef }: {
  npub?: string | null;
  settingsValue: { text: string; warn: boolean } | null;
  onOpen: (screen: Screen) => void;
  rowRef: (key: Exclude<Screen, 'main'>, el: HTMLButtonElement | null) => void;
}) {
  const streaming = useStreamingSummary();
  const amounts = useDefaultAmountsSummary();
  const { entries, total } = useStreamedLog(npub);
  const streamed = entries.length === 0 ? 'none yet' : `${entries.length} · ${total.toLocaleString()} sats`;
  return (
    <div className="border-t border-bone/15">
      <WalletRow screen="streaming" glyph="≋" value={streaming} onOpen={onOpen} rowRef={rowRef} />
      <WalletRow screen="amounts" glyph="⚡" value={amounts} onOpen={onOpen} rowRef={rowRef} />
      <WalletRow screen="streamed" glyph="◷" value={streamed} onOpen={onOpen} rowRef={rowRef} />
      <WalletRow
        screen="settings"
        glyph="⚙"
        value={settingsValue?.text ?? null}
        warn={settingsValue?.warn}
        onOpen={onOpen}
        rowRef={rowRef}
      />
    </div>
  );
}

function WalletRow({ screen, glyph, value, warn = false, onOpen, rowRef }: {
  screen: Exclude<Screen, 'main'>;
  glyph: ReactNode;
  value: string | null;
  warn?: boolean;
  onOpen: (screen: Screen) => void;
  rowRef: (key: Exclude<Screen, 'main'>, el: HTMLButtonElement | null) => void;
}) {
  return (
    <button
      type="button"
      ref={(el) => rowRef(screen, el)}
      onClick={() => onOpen(screen)}
      data-wallet-row={screen}
      className="w-full min-h-[52px] py-2 flex items-center gap-3 border-b border-bone/15 text-left text-sm hover:text-bolt"
    >
      <span aria-hidden className="w-4 text-center text-bolt shrink-0">{glyph}</span>
      {/* The value sits UNDER the label, not beside it: beside a label it had
          a third of a 320px row and broke into three lines. */}
      <span className="min-w-0 flex-1">
        <span className="block">{SCREEN_LABEL[screen]}</span>
        {value && (
          <span data-row-value className={`block text-[11px] ${warn ? 'text-bolt' : 'text-muted'}`}>{value}</span>
        )}
      </span>
      <span aria-hidden className="text-muted shrink-0">›</span>
    </button>
  );
}

/** The Streamed screen: the log, open, or a line saying there is none yet. */
function StreamedScreen({ npub }: { npub?: string | null }) {
  const { entries } = useStreamedLog(npub);
  if (entries.length === 0) {
    return <p className="text-xs text-muted">Nothing streamed yet on this device.</p>;
  }
  return <StreamedLog npub={npub} defaultExpanded />;
}
