'use client';

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { backUpSparkWallet, removeSparkBackup, sparkBackupOn, type NostrIdentity } from '@/lib/nostr';
import { storage, subscribeNostrSettings } from '@/lib/storage';
import { sparkWords } from '@/lib/v4v/spark';
import { useWalletChange } from '@/lib/use-wallet-change';
import { MenuRowFrame, OnOffBox } from './menu-row';
import { sparkIsFromKey } from './nostr-auth/provision-spark';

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
 *
 * The words are in this component's render only while they are shown. They never go in a log,
 * a URL, storage or a test picture.
 */

type Busy = 'send' | 'remove';
type Said = { text: string; bad?: boolean };

const wordCount = (words: string | null) => (words ? words.split(' ').length : 12);

/** "This wallet has no backup on Nostr, and nothing here makes one": the switch is off. */
export function useSparkUnbacked(identity: NostrIdentity | null): { on: boolean; unbacked: boolean; count: number } {
  const npub = identity?.npub ?? '';
  const on = useSyncExternalStore(subscribeNostrSettings, () => sparkBackupOn(npub), () => true);
  const known = useKnownBackup(npub);
  const words = identity ? sparkWords(identity.pubkey) : null;
  const fromKey = useFromKey(words);
  return { on, unbacked: !on && !!words && !fromKey && !known, count: wordCount(words) };
}

/** Does this device know of a backup of its wallet on Nostr? */
export const useKnownBackup = (npub: string): boolean =>
  useSyncExternalStore(subscribeNostrSettings, () => !!storage.sparkBackup.get(npub), () => false);

/** Does this app make the open wallet from the account's own key? False until it is known. */
function useFromKey(words: string | null): boolean {
  const [from, setFrom] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    if (words) void sparkIsFromKey().then((yes) => { if (live) setFrom(yes ? words : null); }).catch(() => {});
    return () => { live = false; };
  }, [words]);
  return !!words && from === words;
}

export function SparkBackupSwitch({ identity, place }: { identity: NostrIdentity; place: 'menu' | 'wallet' }) {
  const { npub } = identity;
  const on = useSyncExternalStore(subscribeNostrSettings, () => sparkBackupOn(npub), () => true);
  const [, bump] = useState(0);
  useWalletChange(() => bump((n) => n + 1));
  const words = sparkWords(identity.pubkey);
  const known = useKnownBackup(npub);
  const fromKey = useFromKey(words);
  const n = `${wordCount(words)} words`;

  // The switch was pressed while it is on: the warning is open, and it is still ON.
  const [asking, setAsking] = useState(false);
  const [showing, setShowing] = useState(false);
  const [sure, setSure] = useState(false);
  const [busy, setBusy] = useState<Busy | null>(null);
  const [said, setSaid] = useState<Said | null>(null);
  const [lost, setLost] = useState(false);
  // The words the person saw since this screen opened. Another wallet has other words.
  const seen = useRef<string | null>(null);
  if (showing && words) seen.current = words;
  const saw = !!words && seen.current === words;

  function set(v: boolean) {
    setLost(!storage.nostrSync.set('spark', npub, v));
    setAsking(false); setShowing(false); setSure(false); setSaid(null);
  }

  async function backUp() {
    if (!words) return;
    setBusy('send'); setSaid(null);
    try {
      const done = await backUpSparkWallet(identity, words, () => sparkWords(identity.pubkey) === words);
      setSaid({
        sent: { text: 'Backed up: a new encrypted backup is on Nostr.' },
        same: { text: 'The backup on Nostr is of this wallet. Nothing was sent.' },
        other: { text: 'Not sent: the backup on Nostr is of another wallet, and it stays.', bad: true },
        unread: { text: 'Not sent: a relay did not answer, so the app cannot know what is there. Try again.', bad: true },
        off: null,
      }[done]);
    } catch {
      setSaid({ text: 'Not sent: your signer or your relays did not accept it.', bad: true });
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    if (!saw || !seen.current) return;
    setBusy('remove'); setSaid(null);
    try {
      const done = await removeSparkBackup(identity, seen.current);
      setSaid({
        removed: {
          text: fromKey
            ? 'Removed: the backup on Nostr is empty now. Your Nostr key still opens this wallet in this app.'
            : `Removed: the backup on Nostr is empty now. Only your ${n} open this wallet again.`,
        },
        none: { text: 'There is no backup on Nostr.' },
        other: { text: 'Not removed: the backup on Nostr is of another wallet, not of the words you saw.', bad: true },
        unread: { text: 'Not removed: a relay did not answer. Try again.', bad: true },
      }[done]);
    } catch {
      setSaid({ text: 'Not removed: your signer or your relays did not accept it.', bad: true });
    } finally {
      setBusy(null); setSure(false);
    }
  }

  function press() {
    if (busy) return;
    if (!on) { set(true); if (words) void backUp(); return; }
    // No wallet is open here, so no words are at risk: a backup on Nostr stays as it is.
    if (!words) { set(false); return; }
    setAsking((v) => !v); setShowing(false); setSaid(null);
  }

  const text = on
    ? !words ? 'On: a Spark wallet that you open here gets an encrypted backup.'
      : known ? `On: your ${n}, encrypted with your key. Sign in anywhere to get the wallet back.`
        : 'On, but this device knows of no backup of this wallet.'
    : `Off: this device sends no wallet backup.${words && !known ? ' It knows of no backup of this wallet on Nostr.' : ' A backup that is on Nostr stays, and still opens your wallet.'}${words ? '' : ' To remove it, open the wallet here first.'}`;
  const button = 'btn-ghost text-[11px] py-1 px-2 min-h-6';
  const panel = asking || (!on && !!words) || (on && !!words && !known) || !!said;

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
        note={place === 'menu' ? 'Default: on' : 'Default: on. For this account on this device.'}
        trailing={<OnOffBox on={on} />}
      />
      {panel && (
        <div className="pl-7 py-2 space-y-2 border-b border-bone/15 text-[11px]" data-spark-backup={asking ? 'asking' : on ? 'on' : 'off'}>
          {asking && (
            <div className="border border-bolt/60 bg-bolt/5 p-2 space-y-2 text-bone text-xs leading-relaxed" role="status">
              <p>
                {fromKey
                  ? `This wallet comes from your Nostr key, and this app can open it again from that key. Other apps need the backup or your ${n}. Write them down first.`
                  : `This wallet came from a seed, not from your key. Without the backup, only your ${n} bring it back. Write them down first.`}
              </p>
              <p>The backup on Nostr stays until you press REMOVE BACKUP FROM NOSTR.</p>
            </div>
          )}
          {words && (asking || !on) && (
            <>
              <div className="flex flex-wrap gap-2">
                <button type="button" onClick={() => setShowing((v) => !v)} aria-expanded={showing} data-spark-show className={button}>
                  {showing ? `HIDE ${n}` : `SHOW ${n}`}
                </button>
                {asking && (
                  <button type="button" onClick={() => setAsking(false)} className={button}>KEEP IT ON</button>
                )}
                {!on && !sure && (
                  <button type="button" onClick={() => setSure(true)} disabled={!saw || !!busy} data-spark-remove className={`${button} disabled:opacity-40`}>
                    REMOVE BACKUP FROM NOSTR
                  </button>
                )}
              </div>
              {showing && (
                <div className="space-y-2">
                  <ol data-spark-words aria-label={`Your ${n}, in order`} className="card p-3 grid grid-cols-2 sm:grid-cols-3 gap-x-3 gap-y-1 font-mono text-sm text-bone">
                    {words.split(' ').map((w, i) => (
                      <li key={i}><span className="text-muted select-none">{i + 1}. </span>{w}</li>
                    ))}
                  </ol>
                  <p className="text-muted">Whoever has these words has the money. Write them on paper, in this order.</p>
                </div>
              )}
              {asking && saw && (
                <button type="button" onClick={() => set(false)} data-spark-off className={button}>
                  I WROTE THEM DOWN: TURN IT OFF
                </button>
              )}
              {!on && !saw && <p className="text-muted">To remove the backup, first press SHOW {n.toUpperCase()}.</p>}
            </>
          )}
          {!on && sure && (
            <div className="border border-nostr/60 p-2 space-y-2 text-xs leading-relaxed" role="status">
              <p className="text-bone">
                {fromKey
                  ? `Remove the backup? Your Nostr key still opens this wallet in this app. Other apps need your ${n}.`
                  : `Remove the backup? Then only your ${n} open this wallet again: here after a reload, on your other devices and in other apps.`}
              </p>
              <div className="flex flex-wrap gap-2">
                <button type="button" onClick={() => setSure(false)} disabled={!!busy} className={button}>KEEP THE BACKUP</button>
                <button type="button" onClick={() => void remove()} disabled={!!busy || !saw} data-spark-remove-yes className={`${button} border-nostr text-nostr disabled:opacity-40`}>
                  {busy === 'remove' ? 'REMOVING…' : 'YES, REMOVE IT'}
                </button>
              </div>
            </div>
          )}
          {on && !asking && !!words && !known && (
            <button type="button" onClick={() => void backUp()} disabled={!!busy} data-spark-send className={`${button} disabled:opacity-40`}>
              {busy === 'send' ? 'BACKING UP…' : 'BACK UP NOW'}
            </button>
          )}
          <p role="status" className={said?.bad ? 'text-nostr' : 'text-muted'} data-spark-said>
            {busy ? 'Your signer may ask you to approve this.' : said?.text}
          </p>
        </div>
      )}
    </>
  );
}
