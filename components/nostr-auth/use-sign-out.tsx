'use client';

// Signing out, as ONE function both account menus call — the header's (drawn
// by <NostrAuth>) and the now-playing screen's (<NowPlayingAccountMenu>).
//
// It lived inside <NostrAuth>, and a second menu could only have reached it by
// asking that instance to sign out. That fails on any route that mounts no
// <NostrAuth> — `/privacy` mounts nothing, and the fullscreen player opens over
// every route — and a sign-out control that does nothing there is the dead
// control docs/ui.md keeps paying for. So the function moved, unchanged, into a
// hook: each menu holds a working copy, and the body exists once.
//
// The body is the one <NostrAuth> had, line for line: the `'local'`-only
// confirm (docs/signers.md), the NWC stash into sessionStorage, the store
// resets, the guest Up Next cleared on disk, and `revoke` — HERE AND NOWHERE
// ELSE. The caller renders `confirmEl`, the dialogs that confirm and the
// "Still saving" question draw.
//
// "STILL SAVING" COMES FIRST, before the erase confirm: a list still waiting to
// be published, or still being signed, belongs to the account that is about to
// leave, so the user chooses to wait for it or to go (`useSavingCheck`,
// ./saving-dialog.tsx). Nothing pending: no question, one press, as before.
//
// A SIGN-OUT BELONGS TO THE ACCOUNT THAT PRESSED IT. Every `await` below (the
// question, the erase confirm) can outlast that account: the app's own end of a
// dead session (`abandonRestoredSession`) or a sign-in can change it meanwhile. Run on, the
// old sign-out stashed account B's NWC URI under A's npub — handed to A at
// A's next sign-in in this tab — signed B out and revoked B's bunker pairing,
// with no press from B (review gate, PR #787). So after each wait it stops
// unless the store's account is still the one that pressed, and it reads that
// account from the store, never from a render that may be older.
//
// A TEARDOWN NOBODY PRESSED DOES NOT ASK (`ask: false`). <NostrAuth>'s focus
// check signs out when the extension reports another account and then will not
// give it. The extension already holds the other key, so "Wait" would sign the
// leaving account's list with it, and × would keep the leaving account signed
// in over that key (review gate, PR #787). That caller goes at once, as every
// sign-out did before the question existed.

import type { ReactNode } from 'react';
import { useConfirm } from '../confirm-dialog';
import { useSavingCheck } from './saving-dialog';
import { forgetPendingSaves } from '@/lib/nostr/debounced-publish';
import { clearAmberSigner, clearBunkerSigner, clearLocalSigner, emptyMuteState, newSession } from '@/lib/nostr';
import { sparkDisconnect } from '@/lib/v4v/spark';
import { clearNwcUri, loadNwcUri } from '@/lib/v4v/nwc-state';
import { useApp } from '@/lib/store';
import { storage } from '@/lib/storage';
import { cancelQueuedSummaries } from '@/lib/nostr/value-playback';
import { resetFollows } from '@/lib/nostr/follows';
import { isNativeIos } from '@/lib/native/platform';

export type SignOutOptions = {
  /** `false`: no "Still saving" question. Only for a sign-out nobody pressed. */
  ask?: boolean;
};

export function useSignOut(): [(opts?: SignOutOptions) => Promise<void>, ReactNode] {
  const setIdentity = useApp((s) => s.setIdentity);
  const [confirm, confirmEl] = useConfirm();
  const [savingCheck, savingEl] = useSavingCheck();
  const setFavorites = useApp((s) => s.setFavorites);
  const setFavoriteEpisodes = useApp((s) => s.setFavoriteEpisodes);
  const setListenQueue = useApp((s) => s.setListenQueue);
  const resetFavoritesSync = useApp((s) => s.resetFavoritesSync);
  const setMutes = useApp((s) => s.setMutes);
  const setMutesSync = useApp((s) => s.setMutesSync);
  const setWalletRestoring = useApp((s) => s.setWalletRestoring);
  const setSparkRetiredFor = useApp((s) => s.setSparkRetiredFor);
  const setSparkTagNote = useApp((s) => s.setSparkTagNote);
  const forgetPlayList = useApp((s) => s.forgetPlayList);

  async function signout(opts?: SignOutOptions) {
    const pressedFor = useApp.getState().identity?.pubkey ?? null;
    const sameAccount = () => (useApp.getState().identity?.pubkey ?? null) === pressedFor;
    if (opts?.ask !== false) {
      if (!(await savingCheck())) return;
      if (!sameAccount()) return;
    }
    // The local signer is the only kind where signing out destroys something:
    // clearLocalSigner wipes the ciphertext AND the non-extractable wrap key,
    // and the only way back in is the same Google account plus the PIN. An
    // extension or bunker sign-out costs nothing, so it stays one click. Read
    // the kind before the storage.signer.clear() below. Inside the iOS app the
    // only local key is a pasted nsec (Google is off there), so the way back in
    // is that nsec, not a Google account and a PIN.
    if (storage.signer.get() === 'local') {
      const ok = await confirm({
        title: 'Sign out and erase this key?',
        body: isNativeIos() ? (
          <>
            <p>Signing out erases this account&apos;s key from this phone.</p>
            <p>
              You can only get back in by pasting the same nsec. If you have no other copy
              of it, this account is gone for good.
            </p>
          </>
        ) : (
          <>
            <p>Signing out erases this account&apos;s key from this browser.</p>
            <p>
              You can only get back in with the same Google account and the PIN you set. If
              you&apos;ve forgotten the PIN, this account is gone for good.
            </p>
          </>
        ),
        confirmLabel: 'Sign out and erase',
        danger: true,
      });
      if (!ok || !sameAccount()) return;
    }
    // A restore that still reads must not end, or sign for, the next session.
    newSession();
    const identity = useApp.getState().identity;
    if (identity) {
      storage.walletBalance.clear(identity.npub);
      storage.walletBalance.clear(null); // a wallet connected before the sign-in kept its number here
      // Stash the NWC URI in sessionStorage before clearing it. On same-account
      // sign-in within the same tab, doLoadProfile reads it back instantly —
      // no relay query or NIP-44 decrypt needed. This avoids the iOS issue where
      // the nostash extension background is killed during the long relay wait,
      // causing the NIP-44 decrypt to hang and the restore to silently fail.
      // sessionStorage is cleared automatically on tab close, and the key is
      // per-npub so it can't leak to a different account signing in.
      const nwcUri = loadNwcUri();
      if (nwcUri) storage.nwcSessionUri.set(identity.npub, nwcUri);
      clearNwcUri();
      storage.nwcBackup.clear(identity.npub);
    }
    sparkDisconnect();
    setWalletRestoring(false);
    setSparkRetiredFor(null);
    setSparkTagNote(null);
    // Anything queued belongs to the account going away — see flushSummaries.
    cancelQueuedSummaries();
    setIdentity(null);
    setFavorites({});
    setFavoriteEpisodes({});
    resetFavoritesSync();
    setMutes(emptyMuteState());
    setMutesSync('idle');
    // EMPTY, not the `:guest` bucket. Reading that back would resurrect a
    // queue from some earlier signed-out session on this device, which is
    // nobody's current intent. The account's own key is left on disk
    // untouched, exactly like its favorites cache, so signing back in finds
    // the queue where it was.
    //
    // CLEARING MEMORY IS NOT ENOUGH, and that is what this used to do. The
    // store seeds `listenQueue` from `storage.listenQueue.get(null)` at module
    // scope, so the `:guest` bytes this comment says must not come back came
    // back on the very next page load. The guest bucket is cleared on disk too.
    //
    // `clear`, not `set(null, [])`. That went through `safeSet`, whose boolean
    // was DROPPED here — so on a full or blocked store the `[]` landed in the
    // memory mirror, the old bytes stayed on disk, and the guest queue came
    // back on the next load. That is precisely the failure the paragraph above
    // is about, reintroduced by the fix for it.
    setListenQueue([]);
    storage.listenQueue.clear(null);
    // The list that owned the song in the player (`bmb:play_list`) is
    // DEVICE-wide, and a favorites shuffle is this account's whole list,
    // private entries included, so the next person on this device must not get
    // it back on their next load. Removed from disk only: the song playing now
    // and its ⏮/⏭ stay until the page goes, as they did before it was stored;
    // `forgetPlayList` also keeps that shuffle off disk if it changes later.
    forgetPlayList();
    if (identity) useApp.getState().forgetSyncedItem(identity.npub);
    // Same reason as the identity-switch path: useFollows resets this when
    // identity goes null, but not until a FollowButton's effect runs.
    resetFollows();
    storage.npub.clear();
    storage.signer.clear();
    clearAmberSigner();
    // `revoke` HERE AND NOWHERE ELSE. Signing out is the one moment the user has
    // said they are done with this signer, so it is the one moment we may ask it
    // to forget us — which matters because a NIP-46 pairing lives on the
    // signer's side too, and Clave caps a user at five connections. The other
    // caller, abandonRestoredSession, deliberately does not: a session that the
    // app ended is not a decision to disconnect.
    clearBunkerSigner({ revoke: true });
    // Wipes the ciphertext AND the wrap key, so nothing left behind can
    // decrypt a later blob.
    clearLocalSigner().catch(() => { /* storage already gone */ });
    // A NEW COUNT FOR THE NEXT SESSION. A signature the old signer never
    // answered stays pending for the life of the tab, and every later
    // sign-out — another account's too — would ask "Still saving" about it.
    // Nothing is cancelled: a waiting timer still fires and its run counts.
    forgetPendingSaves();
  }

  return [signout, <>{savingEl}{confirmEl}</>];
}
