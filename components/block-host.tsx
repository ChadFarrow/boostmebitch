'use client';
import { useEffect, useState } from 'react';
import { nip19 } from 'nostr-tools';
import { BRANDS } from '@/lib/brand';
import { isLiveStreamId, parseStreamId, shortNpub } from '@/lib/nostr';
import { useApp } from '@/lib/store';
import { ConfirmDialog } from './confirm-dialog';
import { ModalShell } from './modal-shell';
import { MutedAccountsSection } from './nostr-auth/muted-accounts';

/** The two sites' own keys. They sign every boost note sent with no account, so
 *  one "author" there is everybody who was not signed in. */
const SITE_KEYS: ReadonlySet<string> = new Set(Object.values(BRANDS).flatMap((b) => {
  try {
    const d = nip19.decode(b.siteNpub);
    return d.type === 'npub' ? [d.data] : [];
  } catch { return []; }
}));

/**
 * The BLOCK question and the "Blocked accounts" window, mounted once in the
 * layout. Every BLOCK control opens the question through `askBlock`: the card
 * that asked is gone as soon as the block lands, and a dialog inside it would go
 * in the middle of its own close.
 *
 * The text says what the press does on NOSTR before it is made: signed in, a
 * block is a change to the account's mute list (kind:10000), signed with its key
 * (docs/nostr.md, "What this app signs, and who asked"). Signed out, nothing
 * leaves the device.
 */
export function BlockHost() {
  const ask = useApp((s) => s.blockAsk);
  const askBlock = useApp((s) => s.askBlock);
  const signedIn = useApp((s) => !!s.identity);
  const mutePubkey = useApp((s) => s.mutePubkey);
  const listOpen = useApp((s) => s.blockedOpen);
  const setListOpen = useApp((s) => s.setBlockedOpen);

  // A broadcast of a blocked person stops: it would go on playing in the bar, and streaming
  // sats would go on paying them. Only when the block or what plays changes, so ▶ still works.
  const playing = useApp((s) => s.current?.episode);
  const blocked = useApp((s) => s.mutedPubkeys);
  useEffect(() => {
    const live = playing?.guid && isLiveStreamId(playing.guid) ? parseStreamId(playing.guid) : null;
    if (!live) return;
    if (blocked.has(live.pubkey) || blocked.has(playing?.liveHostPubkey ?? '')) useApp.getState().setPlaying(false);
  }, [playing?.guid, playing?.liveHostPubkey, blocked]);

  if (ask) {
    return (
      <ConfirmDialog
        title={`Block ${ask.name}?`}
        body={(
          <>
            <p className="font-mono text-xs text-muted" data-block-npub>{shortNpub(nip19.npubEncode(ask.pubkey))}</p>
            {SITE_KEYS.has(ask.pubkey) ? (
              <p>
                This boost was sent without an account, so the site signed it. A block hides every
                boost that was sent this way, not only this person&apos;s.
              </p>
            ) : (
              <p>Everything they post is hidden at once, everywhere in this app.</p>
            )}
            {signedIn ? (
              <p>
                Your mute list on Nostr is updated too, signed with your key. You can unblock them in
                your account menu, under Blocked accounts.
              </p>
            ) : (
              <p>
                You are not signed in, so the block is kept on this device only. You can unblock them
                under Blocked accounts, at the bottom of the home page.
              </p>
            )}
          </>
        )}
        confirmLabel="Block"
        danger
        onConfirm={() => { mutePubkey(ask.pubkey); askBlock(null); }}
        onCancel={() => askBlock(null)}
      />
    );
  }
  if (listOpen) {
    return (
      <ModalShell onClose={() => setListOpen(false)} label="Blocked accounts" className="w-full max-w-sm p-5" closeButton>
        <h2 className="font-display text-xl mb-3 pr-12">Blocked accounts</h2>
        <MutedAccountsSection />
      </ModalShell>
    );
  }
  return null;
}

/**
 * "Blocked accounts" in the site footer, only while somebody is blocked: a
 * visitor who is not signed in has no account menu, and with a wallet connected
 * no menu at all.
 */
export function BlockedFooterLink() {
  const count = useApp((s) => s.mutedPubkeys.size);
  const signedIn = useApp((s) => !!s.identity);
  const open = useApp((s) => s.setBlockedOpen);
  // After mount: the list comes out of localStorage, which the server cannot see.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  if (!mounted || signedIn || count === 0) return null;
  return (
    <button
      type="button"
      onClick={() => open(true)}
      className="inline-block py-1.5 ml-4 text-[11px] text-muted hover:text-bone"
      data-blocked-open
    >
      Blocked accounts ({count})
    </button>
  );
}
