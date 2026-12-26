'use client';

import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { backUpSparkWallet, removeSparkBackup, sparkBackupOn, type NostrIdentity } from '@/lib/nostr';
import { storage, subscribeNostrSettings } from '@/lib/storage';
import { markSparkBackup } from '@/lib/spark-backup-tag';
import { useApp } from '@/lib/store';
import { sparkTurn, sparkWords } from '@/lib/v4v/spark';
import { useWalletChange } from '@/lib/use-wallet-change';
import { MenuRowFrame, OnOffBox } from './menu-row';
import { sparkIsFromKey } from './nostr-auth/provision-spark';
import { SWITCH_ONLY } from './nostr-auth/site-settings';

/**
 * "Spark wallet backup": the switch, SHOW 12 WORDS and REMOVE BACKUP FROM NOSTR (Chad,
 * 2026-12-21). ONE control in two places: "Nostr settings", and the Spark card's Wallet
 * settings. docs/wallets.md, "The backup switch".
 *
 * **The backup can be the only copy of a wallet with money in it**, so no single press loses it:
 * - Off, while a wallet is open here, only after its words were on this screen.
 * - Off stops the sends of this device. The backup on Nostr stays, and still opens the wallet.
 * - REMOVE only after those words were shown since this screen opened, after a second press,
 *   and `removeSparkBackup` opens the backup and compares it with them.
 * - "Shown" is about ONE wallet. The open wallet can change by itself (at a load the key's
 *   wallet opens first, then the backup's one), so every state of a press holds the
 *   `sparkTurn()` it was made in and counts only in that turn. Never a boolean and an effect
 *   that resets it: that one comes late.
 *
 * The words are on the screen only after a press on SHOW. This component reads them while a
 * wallet is open, to know which wallet it speaks of, and drops them with it. They never go in
 * a log, a URL, storage or a test picture.
 */

type Busy = 'send' | 'remove';
type Said = { text: string; bad?: boolean };

const wordCount = (words: string | null) => (words ? words.split(' ').length : 12);

/**
 * Is the open wallet one that only its words bring back, as far as this device knows? No backup
 * of it is known here, and the account's own key does not make it. **The switch has no say in
 * this**: it can be on with no backup there (RESET, a refusal, another wallet's backup).
 */
export function useSparkUnbacked(identity: NostrIdentity | null): { on: boolean; unbacked: boolean; noBackup: boolean; count: number } {
  const npub = identity?.npub ?? '';
  const on = useSyncExternalStore(subscribeNostrSettings, () => sparkBackupOn(npub), () => true);
  const known = useKnownBackup(npub);
  const words = identity ? sparkWords(identity.pubkey) : null;
  const fromKey = useFromKey(!!words);
  const noBackup = !!words && !known;
  return { on, unbacked: noBackup && fromKey === false, noBackup, count: wordCount(words) };
}

/** Does this device know of a backup of its wallet on Nostr? */
export const useKnownBackup = (npub: string): boolean =>
  useSyncExternalStore(subscribeNostrSettings, () => !!storage.sparkBackup.get(npub), () => false);

/** Does this app make the open wallet from the account's own key? Null until it is known. */
function useFromKey(open: boolean): boolean | null {
  const turn = sparkTurn();
  const [from, setFrom] = useState<{ turn: number; yes: boolean } | null>(null);
  useEffect(() => {
    let live = true;
    if (open) void sparkIsFromKey().catch(() => false).then((yes) => { if (live && sparkTurn() === turn) setFrom({ turn, yes }); });
    return () => { live = false; };
  }, [open, turn]);
  return open && from?.turn === turn ? from.yes : null;
}

/** `visible`: false while the wallet window shows another screen (the card stays mounted). */
export function SparkBackupSwitch({ identity, place, visible = true }: { identity: NostrIdentity; place: 'menu' | 'wallet'; visible?: boolean }) {
  const { npub } = identity;
  const on = useSyncExternalStore(subscribeNostrSettings, () => sparkBackupOn(npub), () => true);
  const [, bump] = useState(0);
  useWalletChange(() => bump((n) => n + 1));
  const words = sparkWords(identity.pubkey);
  const turn = sparkTurn();
  const known = useKnownBackup(npub);
  const fromKey = useFromKey(!!words) === true;
  const n = `${wordCount(words)} words`;

  const ask = useId();
  // Each of these holds the turn of its press (`sparkTurn`), or null. Another wallet is open
  // now: none of them counts, in this same render.
  // `asking`: the switch was pressed while it is on. The warning is open, and it is still ON.
  const [askingIn, setAskingIn] = useState<number | null>(null);
  const [showingIn, setShowingIn] = useState<number | null>(null);
  const [sureIn, setSureIn] = useState<number | null>(null);
  // The words were in the list on this screen, since it opened.
  const [seenIn, setSeenIn] = useState<number | null>(null);
  const [saidIn, setSaidIn] = useState<(Said & { turn: number }) | null>(null);
  const asking = askingIn === turn;
  const showing = showingIn === turn;
  const sure = sureIn === turn;
  const saw = !!words && seenIn === turn;
  const said = saidIn?.turn === turn ? saidIn : null;
  const setAsking = (v: boolean) => setAskingIn(v ? turn : null);
  const setShowing = (v: boolean) => setShowingIn(v ? turn : null);
  const setSure = (v: boolean) => setSureIn(v ? turn : null);
  const setSaid = (v: Said | null) => setSaidIn(v && { ...v, turn });
  const [busy, setBusy] = useState<Busy | null>(null);
  const [lost, setLost] = useState(false);
  // The buttons and the list. `listed`: the list is in the output below, not only asked for.
  const tools = !!words && !busy && (asking || !on || !known);
  const listed = tools && showing && visible;
  useEffect(() => { if (listed) setSeenIn(turn); }, [listed, turn]);
  // Back on this screen, the words need a new press.
  useEffect(() => { if (!visible) { setShowingIn(null); setSureIn(null); } }, [visible]);

  // A press can take its own button away. The focus then goes to the row, not to the page.
  const row = useRef<HTMLButtonElement | null>(null);
  const keep = useRef<HTMLButtonElement | null>(null);
  const keepFocus = () => requestAnimationFrame(() => {
    if (!document.activeElement || document.activeElement === document.body) row.current?.focus({ preventScroll: true });
  });
  useEffect(() => { if (sure) keep.current?.focus({ preventScroll: true }); }, [sure]);

  function set(v: boolean) {
    setLost(!storage.nostrSync.set('spark', npub, v));
    setAsking(false); setShowing(false); setSure(false); setSaid(null);
    keepFocus();
  }

  /** Is the wallet of this render still the open one, now? */
  const still = () => !!words && sparkTurn() === turn;

  function turnOff() {
    if (saw && still()) set(false);
  }

  async function backUp() {
    if (!words || !still()) return;
    setBusy('send'); setSaid(null); setShowing(false);
    try {
      const done = await backUpSparkWallet(identity, words, still);
      // Restored while the switch was off, so the backup still says "turned off" (#736).
      const note = useApp.getState().sparkTagNote;
      if (done === 'same' && note?.npub === npub && note.kind === 'reopen') void markSparkBackup(identity, false);
      // "No backup was found on Nostr" (Restore of the key's wallet) is not true any more.
      if ((done === 'sent' || done === 'same') && note?.npub === npub && note.kind === 'key') useApp.getState().setSparkTagNote(null);
      setSaid({
        sent: { text: 'Backed up: a new encrypted backup is on Nostr.' },
        same: { text: 'The backup on Nostr is of this wallet. Nothing was sent.' },
        other: { text: `Not sent: the backup on Nostr is of another wallet, and it stays. Write down your ${n}: this switch does not replace that backup.`, bad: true },
        unread: { text: 'Not sent: a relay did not answer, so the app cannot know what is there. Try again.', bad: true },
        off: null,
      }[done]);
    } catch {
      setSaid({ text: 'Not sent: your signer or your relays did not accept it. Try again.', bad: true });
    } finally {
      setBusy(null); keepFocus();
    }
  }

  async function remove() {
    if (!words || !saw || !still()) return;
    setBusy('remove'); setSaid(null);
    try {
      const done = await removeSparkBackup(identity, words);
      setSaid({
        removed: {
          text: `Removed: the backup on Nostr is empty now. ${fromKey
            ? 'Your Nostr key still opens this wallet in this app.'
            : `Only your ${n} open this wallet again.`} A relay that did not take the change can keep the old, encrypted copy.`,
        },
        none: { text: 'There is no backup on Nostr.' },
        other: { text: 'Not removed: the backup on Nostr is of another wallet, not of the words you saw.', bad: true },
        unread: { text: 'Not removed: a relay did not answer. Try again.', bad: true },
      }[done]);
    } catch {
      setSaid({ text: 'Not removed: your signer or your relays did not accept it. Try again.', bad: true });
    } finally {
      setBusy(null); setSure(false); keepFocus();
    }
  }

  function press() {
    if (busy) return;
    if (!on) { set(true); if (words) void backUp(); return; }
    // No wallet is open here, so no words are at risk: a backup on Nostr stays as it is.
    if (!words) { set(false); return; }
    setAsking(!asking); setShowing(false); setSaid(null);
  }

  const text = on
    ? !words ? 'On: a Spark wallet that you open here gets an encrypted backup.'
      : known ? `On: your ${n}, encrypted with your key. Sign in anywhere to get the wallet back.`
        : 'On, but this device knows of no backup of this wallet.'
    : `Off: this device sends no wallet backup.${words && !known ? ' It knows of no backup of this wallet on Nostr.' : ' A backup that is on Nostr stays, and still opens your wallet.'}${words ? '' : ' To remove it, open the wallet here first.'}`;
  const button = 'btn-ghost text-[11px] py-1 px-2 min-h-6';
  const panel = asking || !!busy || (!!words && (!on || !known)) || !!said;

  return (
    <>
      <MenuRowFrame
        id="spark-backup"
        role={place === 'menu' ? 'menuitemcheckbox' : 'switch'}
        checked={on}
        onClick={press}
        data={{ 'data-nostr-sync': 'spark' }}
        glyph="⚡"
        glyphClass="text-bolt"
        label={place === 'menu' ? 'Spark wallet backup' : 'Back up this wallet to Nostr'}
        value={`${text}${lost ? ' This visit only: this browser did not keep it.' : ''}`}
        valueWarn={lost || (on && !!words && !known)}
        note={place === 'menu' ? `Default: on${SWITCH_ONLY ? ` · ${SWITCH_ONLY}` : ''}` : 'Default: on. For this account on this device.'}
        trailing={<OnOffBox on={on} />}
        rowRef={(el) => { row.current = el; }}
      />
      {/* Mounted before it speaks: a screen reader announces a change, not a new region. */}
      <div role="status" data-spark-warning>
        {asking && (
          <div className="pl-7 pt-2 text-xs leading-relaxed">
            <div className="border border-bolt/60 bg-bolt/5 p-2 space-y-2 text-bone">
              <p>
                {fromKey
                  ? `Your Nostr key makes this wallet, and this app can open it again from that key. Other apps need the backup or your ${n}. Write them down first.`
                  : `Your Nostr key does not make this wallet. Without the backup, only your ${n} bring it back. Write them down first.`}
              </p>
              <p>The backup on Nostr stays until you press REMOVE BACKUP FROM NOSTR.</p>
            </div>
          </div>
        )}
      </div>
      {/* The same for the status line at its end, so this box stays when it is empty. */}
      <div
        className={panel ? 'pl-7 py-2 space-y-2 border-b border-bone/15 text-[11px]' : '!m-0'}
        data-spark-backup={!panel ? undefined : asking ? 'asking' : on ? 'on' : 'off'}
      >
        {words && tools && (
          <>
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={() => setShowing(!showing)} aria-expanded={showing} data-spark-show className={button}>
                {showing ? `HIDE ${n}` : `SHOW ${n}`}
              </button>
              {asking && (
                <button type="button" onClick={() => { setAsking(false); setShowing(false); keepFocus(); }} className={button}>KEEP IT ON</button>
              )}
              {on && !asking && (
                <button type="button" onClick={() => void backUp()} data-spark-send className={button}>BACK UP NOW</button>
              )}
              {!on && !sure && (
                <button type="button" onClick={() => setSure(true)} disabled={!saw} data-spark-remove className={`${button} disabled:opacity-40`}>
                  REMOVE BACKUP FROM NOSTR
                </button>
              )}
            </div>
            {listed && (
              <div className="space-y-2">
                <ol data-spark-words translate="no" aria-label={`Your ${n}, in order`} className="card p-3 grid grid-cols-2 gap-x-3 gap-y-1 font-mono text-sm text-bone">
                  {words.split(' ').map((w, i) => (
                    <li key={i}><span className="text-muted select-none">{i + 1}. </span>{w}</li>
                  ))}
                </ol>
                <p className="text-muted">Whoever has these words has the money. Write them on paper, in this order.</p>
              </div>
            )}
            {asking && saw && (
              <button type="button" onClick={turnOff} data-spark-off className={button}>
                I WROTE THEM DOWN: TURN IT OFF
              </button>
            )}
            {!on && !saw && <p className="text-muted">To remove the backup, first press SHOW {n.toUpperCase()}.</p>}
          </>
        )}
        {words && !on && sure && (
          <div className="border border-nostr/60 p-2 space-y-2 text-xs leading-relaxed" role="group" aria-labelledby={ask}>
            <p id={ask} className="text-bone">
              {fromKey
                ? `Remove the backup? Your Nostr key still opens this wallet in this app. Other apps need your ${n}.`
                : `Remove the backup? Then only your ${n} open this wallet again: here after a reload, on your other devices and in other apps.`}
            </p>
            <div className="flex flex-wrap gap-2">
              <button type="button" ref={keep} onClick={() => { setSure(false); keepFocus(); }} disabled={!!busy} className={button}>KEEP THE BACKUP</button>
              <button type="button" onClick={() => void remove()} disabled={!!busy || !saw} data-spark-remove-yes className={`${button} border-nostr text-nostr disabled:opacity-40`}>
                {busy === 'remove' ? 'REMOVING…' : 'YES, REMOVE IT'}
              </button>
            </div>
          </div>
        )}
        <p role="status" className={said?.bad ? 'text-nostr' : 'text-muted'} data-spark-said>
          {busy === 'send' ? 'Backing up: the app reads your relays first. Your signer may ask you to approve this.'
            : busy ? 'Your signer may ask you to approve this.' : said?.text}
        </p>
      </div>
    </>
  );
}
