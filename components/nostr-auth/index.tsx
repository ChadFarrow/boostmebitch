'use client';
import { useEffect, useState, startTransition } from 'react';
import { useSignOut } from './use-sign-out';
import { nip19 } from 'nostr-tools';
import {
  unattendedDecryptOk,
  loginWithExtension,
  normalizeAmberPubkey,
  restoreAmberSigner,
  restoreBunkerSigner,
  startBunkerRevive,
  startLocalRestore,
  endSession,
  newSession,
  onSessionEnd,
  clearAmberSigner,
  clearBunkerSigner,
  deactivateLocalSigner,
  fetchProfile,
  fetchRelayList,
  readSparkBackup,
  decryptSparkBackup,
  recordSparkBackup,
  forgetSparkBackup,
  publishEncryptedMnemonic,
  fetchEncryptedNwcDetailed,
  hydrateSettings,
  sendRemovals,
  favoritesMode,
  hydrateFavorites,
  startFavoritesReadRetry,
  hydrateMutes,
  startMutesReadRetry,
  emptyMuteState,
  shortNpub,
  type NostrIdentity,
} from '@/lib/nostr';
import { hasSpark, sparkAvailable, sparkDisconnect, sparkInitFromMnemonic, sparkKeepOnly, sparkSeedIsActive } from '@/lib/v4v/spark';
import { hasNwc, saveNwcUri, clearNwcUri, nwcStateReady } from '@/lib/v4v/nwc-state';
import { isWeblnChosen } from '@/lib/v4v/webln';
import { remoteStateOf, sparkSignInVerdict } from '@/lib/nostr/spark-backup-state';
import { useApp } from '@/lib/store';
import { storage, type EndedSession } from '@/lib/storage';
import { getErrorMessage } from '@/lib/util';
import { cancelQueuedSummaries } from '@/lib/nostr/value-playback';
// Direct import, not the barrel: lib/nostr/follows.ts is deliberately
// store-free to avoid a cycle with lib/store, and it isn't re-exported.
import { resetFollows } from '@/lib/nostr/follows';
import { deriveSparkFromLocalKey, signUpBackupSent } from './provision-spark';
import { AccountMenu } from './account-menu';
import { SignInModal } from './sign-in-modal';
import { SignedOutNotice } from './signed-out-notice';
import { markNwcRestored } from '@/lib/v4v/nwc-state';

/** The rows that another app saved. A favorite made while signed out does not take their mark off. */
const carriedOf = <T extends { carried?: boolean }>(rows: Record<string, T>): Record<string, T> =>
  Object.fromEntries(Object.entries(rows).filter(([, r]) => r.carried));

// Module-level promise cache keyed by pubkey, so the same loadProfile call
// isn't fired twice when React remounts the component (StrictMode in dev,
// Fast Refresh on every save).
const pendingProfileLoad = new Map<string, Promise<void>>();

// How long to wait between consecutive `getPublicKey()` checks during
// the account-change detector. Each call may prompt the extension if
// the user hasn't granted "always allow," so we don't want to fire on
// every focus event.
const EXTENSION_RECHECK_THROTTLE_MS = 30_000;

export function NostrAuth() {
  const identity = useApp((s) => s.identity);
  const setIdentity = useApp((s) => s.setIdentity);
  // Signing out is shared with the now-playing menu: see use-sign-out.tsx.
  const [signout, confirmEl] = useSignOut();
  const setFavorites = useApp((s) => s.setFavorites);
  const setFavoriteEpisodes = useApp((s) => s.setFavoriteEpisodes);
  const setListenQueue = useApp((s) => s.setListenQueue);
  const resetFavoritesSync = useApp((s) => s.resetFavoritesSync);
  const setMutes = useApp((s) => s.setMutes);
  const setMutesSync = useApp((s) => s.setMutesSync);
  // One button opens the sign-in modal, which owns the per-method (extension
  // / remote-signer / Amber) flows and their own busy/error state. Open-state
  // lives in the store so other surfaces (fullscreen player, live chat) can
  // open it without leaving the page.
  const modalOpen = useApp((s) => s.signInOpen);
  const setModalOpen = useApp((s) => s.setSignInOpen);
  const setWalletRestoring = useApp((s) => s.setWalletRestoring);
  const setWalletBackupWithheld = useApp((s) => s.setWalletBackupWithheld);
  const setSparkRetiredFor = useApp((s) => s.setSparkRetiredFor);
  // The sign-in that this app ended by itself. Read after mount: the server cannot know it.
  const [ended, setEnded] = useState<EndedSession | null>(null);

  async function loadProfile(id: NostrIdentity) {
    // Dedupe across remounts (StrictMode runs effects twice in dev; Fast
    // Refresh re-runs them on every save). Without this, a returning user
    // re-fetches profile/relay-list/favorites/wallet every keystroke.
    const existing = pendingProfileLoad.get(id.pubkey);
    if (existing) return existing;
    // Delete the entry once it settles so the dedup only covers *concurrent*
    // loads. Keeping a resolved promise forever meant a sign-out → sign-in
    // with the SAME pubkey (e.g. Alby then Primal on one account) short-
    // circuited here and never re-applied the profile to the fresh bare
    // identity — the header stuck on "Anon" despite the profile being cached.
    //
    // Hard cap: if doLoadProfile hangs (e.g. a NIP-44 decrypt call to a
    // suspended iOS extension never resolves), the dedup entry stays in the
    // Map forever and every subsequent sign-in returns the stale promise
    // instead of starting a fresh restore. The race below guarantees the
    // entry is cleaned up within 25s regardless of what hangs inside.
    const timeout = new Promise<void>((resolve) => setTimeout(resolve, 25_000));
    const p = Promise.race([doLoadProfile(id), timeout]).finally(() => {
      pendingProfileLoad.delete(id.pubkey);
    });
    pendingProfileLoad.set(id.pubkey, p);
    return p;
  }

  async function doLoadProfile(id: NostrIdentity) {
    // The NWC string is sealed in IndexedDB (lib/v4v/nwc-state.ts) and read
    // after the page loads. `hasNwc()` is right from the first tick, but a
    // connection whose sealed copy turns out to be gone (a write that never
    // landed) is dropped only by that read — and the restore below must see
    // the dropped state, or this device keeps "a wallet" it cannot pay with
    // and never restores the backup. Milliseconds; never the network.
    await nwcStateReady();

    // Fast-path NWC restore: if the user just signed out + back in on the same
    // tab, the URI was stashed in sessionStorage at sign-out. Read it back now,
    // before any relay queries, while the signer extension is freshly active.
    // This avoids the iOS issue where nostash's background service worker is
    // killed during the 8+ second relay wait, causing NIP-44 decrypt to hang.
    if (!hasNwc()) {
      const sessionUri = storage.nwcSessionUri.get(id.npub);
      if (sessionUri) {
        saveNwcUri(sessionUri);
        storage.nwcBackup.set(id.npub);
        markNwcRestored(id.npub);
        storage.nwcSessionUri.clear(id.npub);
      }
    }

    // Start the local-signer Spark derive HERE, before the relay phase below.
    //
    // It reads nothing off the network: the IndexedDB key, plus `npub` and
    // `pubkey` — and those two are identical on `id` and the `enriched`
    // identity built later, since enriching only adds `profile` and
    // `writeRelays`. So the "fast path" was being gated on a 4s-bounded relay
    // round trip it had no dependency on, and a Google account's wallet took
    // seconds to appear on every reload while the local seed sat right there.
    // The relay-backed half (readSparkBackup) still runs on `enriched`,
    // where the NIP-65 write relays genuinely matter.
    //
    // The condition is captured ONCE, here: after a successful derive
    // `hasSpark()` flips true, so re-evaluating it below would skip the backup
    // check that exists to notice a user's own pasted seed differing from the
    // derived default.
    // DO NOT SPEND AN UNATTENDED PROMPT ON A SIGNER THAT LIVES OUTSIDE THE
    // BROWSER. Everything this app stores encrypted-to-self is read here, on
    // page load, before the user has touched anything — and Amber's approval
    // sheet renders the DECRYPTED PLAINTEXT so they can see what they are
    // approving. Observed on a Pixel 6: launching the app put the Spark **seed
    // phrase** on screen, twelve BIP-39 words, full-screen and unmasked,
    // uninvited. The NWC backup is a spending credential and would do the same.
    //
    // So we do not ask. `decryptWithTimeout` refuses an `'unattended'`
    // decrypt as a backstop, but refusing there alone would mean querying the
    // relays and then throwing, and the throw would land in an outer
    // `.catch(() => {})` — invisible. Not asking is both cheaper and honest,
    // and `walletBackupWithheld` is what puts it on screen.
    //
    // Same shape and same reasoning as `hydrateMutes`' `decryptPrivate: false`,
    // and it now covers a NIP-46 BUNKER too, not Amber alone. The old reading
    // was that a bunker answers inside the browser; a bunker hosted on the
    // user's own phone does not, and signing in with Clave on iOS demanded four
    // decrypts before the user had touched anything. `unattendedDecryptOk`
    // owns that judgement now — one predicate, three call sites.
    //
    // The cost is real and accepted: a bunker user's wallet no longer restores
    // itself on load. "Restore from Nostr" in the wallet modal is
    // `'user-initiated'`, spends the prompt on purpose, and already works.
    const decryptOk = unattendedDecryptOk();
    setWalletBackupWithheld(!decryptOk);
    // Not inside the iOS app (`sparkAvailable`): the init would refuse anyway,
    // but only after the signer was asked to decrypt a seed nothing will use,
    // and after the header said "connecting…" for a wallet that never comes.
    //
    // THE BACKUP CAN OVERRULE THIS DEVICE'S MARK (#736). OnlyBoosts opens the
    // same wallet and tags its backup `["status","retired"]` when the wallet
    // is replaced or disconnected there, and the NEWER of that tag and this
    // device's mark wins (`sparkSignInVerdict`). So the backup is read even
    // when this device opted out with a TIMED mark: a newer untagged backup
    // (the wallet reopened in OnlyBoosts) brings it back unless another wallet
    // is connected here. An opt-out from before the time was kept beats every
    // backup (`markTime`), so its read could only answer "stay down" and is
    // skipped. `shouldRestoreSpark` is the DEVICE's own word: it alone drives
    // "connecting…" and the local fast path, which must never bring up a
    // wallet this device opted out of before the read has spoken.
    setSparkRetiredFor(null);
    const sparkMarkAtStart = storage.sparkOptOut.mark(id.npub);
    const sparkReadOk = decryptOk && sparkAvailable() && !hasSpark()
      && !(sparkMarkAtStart?.out && sparkMarkAtStart.at === null);
    const shouldRestoreSpark = sparkReadOk && !sparkMarkAtStart?.out;

    // Tell the header a wallet is on its way, so it shows "connecting…" rather
    // than offering "Connect wallet" for one the user already has —
    // hasAnyWallet() is false for the whole SDK-import + handshake window.
    //
    // Gated on positive evidence, deliberately. shouldRestoreSpark alone is
    // true for anyone without a connected Spark wallet, including people who
    // have never had one — they'd sit on a false "connecting…" for the length
    // of the backup query and then be told to connect after all. A local
    // signer always derives a wallet from the key it holds, and a cached
    // balance means this npub had one last session; anything else stays quiet.
    const expectWallet = shouldRestoreSpark
      && (storage.signer.get() === 'local' || storage.walletBalance.get(id.npub) !== null);
    if (expectWallet) setWalletRestoring(true);

    // Asked here, while a sign-up that started this load still runs.
    const signUpSent = signUpBackupSent(id.npub);
    const derivedSparkPromise = shouldRestoreSpark
      ? (async () => {
          const m = await deriveSparkFromLocalKey(id).catch(() => null);
          // The session can have ended meanwhile. Its wallet closed with it (`sparkDisconnect`),
          // so there is nothing to close here: an open one is the next account's.
          return storage.npub.get() === id.npub ? m : null;
        })()
      : Promise.resolve(null);

    // Fire profile and the relay list in parallel. Each has a 4s
    // QUERY_MAX_WAIT_MS bound, so this phase is ~4s of wall time.
    const profilePromise = fetchProfile(id.pubkey).catch(() => null);
    const relayListPromise = fetchRelayList(id.pubkey).catch(() => null);

    // THE SHARED LISTS ARE READ FROM THE RELAYS THEY ARE WRITTEN TO, and that
    // is why hydration is no longer simply fired alongside the relay-list
    // query. Favorites (kind:10333) and mutes (kind:10000) both read, merge and
    // republish; the republish goes to `resolvePublishRelays`, the user's NIP-65
    // write set unioned with DEFAULT_RELAYS. Started in parallel with the query
    // that PRODUCES that write set, the read saw only the defaults.
    //
    // How much that costs depends on WHO wrote the event, and the union absorbs
    // most of it: the defaults are always in our publish set, so a defaults-only
    // read is a subset of where WE sent it and normally finds it. It is the
    // third-party writers that are not covered — this app never creates a
    // kind:10000 at all, and kind:10333 is shared by design, and neither Damus
    // nor StableKraft has any reason to publish to our five. `resolvePublishRelays`
    // lists the remaining holes (the 20 cap, partial acceptance, an override).
    // So this is the invariant, not a fix for an observed disappearance.
    //
    // The cached write set is what keeps this cheap. When we have one,
    // `resolvePublishRelays` picks it up from the bare identity and hydration
    // starts immediately, exactly as before. Only an account this device has
    // never resolved a kind:10002 for waits, once, for the query already in
    // flight.
    const writeRelaysPromise = relayListPromise.then((rl) => {
      const write = rl?.write ?? [];
      // Never cache an empty answer: "no kind:10002" and "nothing answered" are
      // the same `null` here, and adopting the second would drop a good hint.
      if (write.length) storage.writeRelays.set(id.npub, write);
      return write;
    });
    const hydrateIdentity: Promise<NostrIdentity> = storage.writeRelays.get(id.npub).length
      ? Promise.resolve(id)
      : writeRelaysPromise.then((write) => (write.length ? { ...id, writeRelays: write } : id));

    // **Sequenced behind the settings read WHEN THIS DEVICE HAS NO MODE**, which
    // is the case the ordering note on `settingsPromise` is about. Started here
    // unconditionally, `runHydrate` can seed a mode off the wire and record a
    // baseline under it before `hydrateSettings` returns the phone's 'private' or
    // 'off' — a kind:30078 read plus a NIP-44 decrypt routinely outlasts the
    // 1500 ms debounce that was the only thing narrowing the window. When a mode
    // IS recorded locally there is nothing to race, so it keeps the parallelism.
    const favoritesNeedsSettings = !favoritesMode(id.npub);
    const favoritesPromise = favoritesNeedsSettings
      ? null
      : hydrateIdentity.then((hid) => hydrateFavorites(hid)).catch(() => {});
    const mutesPromise = hydrateIdentity.then((hid) => hydrateMutes(hid)).catch(() => {});

    // Apply profile + relay list as soon as both land. Both feed the
    // identity object, so we wait for them together to avoid two re-renders.
    const [profile, relayList] = await Promise.all([profilePromise, relayListPromise]);
    // A session proven dead (see abandonRestoredSession) can sign the user
    // out while these queries are in flight. Re-applying the enriched identity
    // would resurrect a session with no window.nostr — the exact state that
    // path exists to fix — and the wallet/settings restores below would then
    // run needing a signer that isn't there. The cached npub is the
    // authoritative "still signed in" flag.
    if (storage.npub.get() !== id.npub) {
      // This return is upstream of where sparkPromise's .finally() clears the
      // flag, so it has to clear it itself — otherwise a session abandoned in
      // this window leaves the header stuck on "connecting…" forever.
      if (expectWallet) setWalletRestoring(false);
      return;
    }
    const enriched: NostrIdentity = { ...id };
    if (profile) enriched.profile = profile;
    if (relayList?.write?.length) enriched.writeRelays = relayList.write;
    if (profile || relayList?.write?.length) setIdentity(enriched);

    // Wallet restores and settings run with the enriched identity so the
    // relay query includes the user's actual NIP-65 write relays. Running
    // them with the bare `id` queries only DEFAULT_RELAYS, silently missing
    // backups published from a session that had custom write relays — the
    // primary reason NWC and Spark failed to auto-restore on mobile.
    const sparkPromise = sparkReadOk
      ? (async () => {
          // Already in flight since before the relay phase above — for a local
          // signer the wallet is typically up by now. Null for every other
          // signer kind, and when this device opted out.
          const derived = await derivedSparkPromise;

          // A sign-up sends this account's first backup itself. Wait for its answer: a read
          // beside it finds nothing yet, and the repair below then sent the same wallet twice.
          // A relay took it: nothing to restore and nothing to repair. None did: go on.
          if (await signUpSent) return;

          // Read the backup's HEAD first and decide before any decrypt (#736):
          // a retired backup is not restored by itself, so the signer is never
          // asked to decrypt a seed nothing will open. The tag is plain, so the
          // read asks no signer. The SAME event goes to the decrypt below.
          const { event, trustworthy } = await readSparkBackup(enriched);
          if (storage.npub.get() !== id.npub) return;
          const remote = remoteStateOf(event);
          // The mark is read NOW, not at the top: a press during the read
          // ("Restore from Nostr", Disconnect) wrote a newer word, and it wins.
          const verdict = sparkSignInVerdict(storage.sparkOptOut.mark(id.npub), remote, {
            otherWallet: hasNwc() || isWeblnChosen(),
          });
          if (verdict.adopt) storage.sparkOptOut.adopt(id.npub, verdict.adopt);
          if (verdict.retiredWithheld) setSparkRetiredFor(id.npub);
          if (!verdict.restore) {
            // The local fast path brought the derived wallet up before the
            // read. Take it down, but only while it is still the running
            // wallet: a seed pasted during the read is the user's choice, also
            // while its wallet still opens.
            if (derived && sparkSeedIsActive(derived)) {
              await sparkDisconnect({ onlyOpen: true });
              storage.walletBalance.clear(id.npub);
            }
            // NEVER fall through to the backfill below. With an event in hand
            // `trustworthy` is true, and `derived` is the running wallet, so
            // every one of its guards would pass and the publish would REPLACE
            // the retired backup — which may hold a pasted, funded seed.
            return;
          }

          if (remote) {
            // The backup is still authoritative — a user who pasted their own
            // seed has one that differs from the derived default, and it must
            // win. Only re-init when it actually disagrees, so the common case
            // (never changed wallets) costs nothing beyond the query we were
            // already making. A backup is THERE, so nothing below may publish
            // over it, whatever the decrypt returned.
            const mnemonic = await decryptSparkBackup(enriched, event, 'unattended');
            if (mnemonic && mnemonic !== derived) {
              // The key's wallet runs until the backup's one is open, and it has no backup: a
              // record left from the last visit would say on screen that it has.
              if (derived && sparkSeedIsActive(derived)) forgetSparkBackup(id.npub);
              await sparkInitFromMnemonic({ mnemonic, ownerPubkey: id.pubkey });
            }
            // The running wallet is this backup's seed (opened from it, or the
            // derived wallet it already matched): record the event as this
            // device's backup, so a later Disconnect may tag it (#736). Only
            // while it IS the running wallet — a seed pasted during the read
            // has no backup yet, and recording this one would let a Disconnect
            // retire a wallet the user had already moved off.
            if (event && mnemonic && sparkSeedIsActive(mnemonic) && storage.npub.get() === id.npub) {
              recordSparkBackup(id.npub, event);
            }
            return;
          }

          // No backup on the relays, and we derived this wallet from a key we
          // hold: publish one. `provisionSparkFromKey` does this on the
          // new-account branch, but nothing ever did it again — so an account
          // whose signup publish failed, or that predates that publish, kept a
          // working derived wallet with no Nostr copy of it forever. "Restore
          // from Nostr" on a second device found nothing, and the seed was
          // reachable only through OUR derivation label, which no other client
          // reproduces. This is the self-heal; it retries on each sign-in.
          //
          // Four guards, none redundant, because the publish target is a
          // REPLACEABLE event and a wrong one destroys a real backup for good:
          //
          //  - `derived` — only ever publish a seed we derived ourselves this
          //    session. It's null for every non-local signer, so Amber, bunker
          //    and NIP-07 users are untouched; a seed we merely READ is never a
          //    candidate to write back.
          //  - `trustworthy` — the load-bearing one. A bare null means "nobody
          //    had it" OR "nothing answered", and acting on the second would
          //    overwrite the backup of a user whose funded Primal/Blitz seed the
          //    query simply missed.
          //  - `sparkSeedIsActive(derived)` — the query above is capped at 8s and
          //    the wallet modal is reachable throughout. If the user pasted their
          //    own seed in that window, theirs is the live wallet and publishing
          //    the derived one would replace their real backup. Same guard, same
          //    reason, as provisionSparkFromKey.
          //  - the npub re-check — a session proven dead runs
          //    abandonRestoredSession(); don't publish under a session that has
          //    already been torn down.
          //
          // And two answers of the person. AN EMPTY EVENT is REMOVE BACKUP FROM NOSTR,
          // pressed here or on another device: a missing backup is repaired, a removed one
          // is not. And with "Spark wallet backup" off on this device
          // `publishEncryptedMnemonic` sends nothing.
          if (!trustworthy) return;
          // Two screens read the record as "backed up", and the relays just said it is not.
          if (!hasSpark() || (derived && sparkSeedIsActive(derived))) forgetSparkBackup(id.npub);
          if (event || !derived) return;
          if (!sparkSeedIsActive(derived) || storage.npub.get() !== id.npub) return;

          // `publishEncryptedMnemonic` throws when the event reached no relay.
          // Caught here rather than left to the outer `.catch(() => {})` so it
          // is at least visible: message only, never the error object or the
          // seed. Nothing else to do — the next sign-in retries, which is the
          // whole recovery mechanism and why this needs no `bmb:*` key.
          await publishEncryptedMnemonic(enriched, derived).catch((e) => {
            console.warn('[spark] wallet backup backfill failed:', getErrorMessage(e, 'unknown'));
          });
        })().catch(() => {}).finally(() => { if (expectWallet) setWalletRestoring(false); })
      : Promise.resolve();
    // Synced settings: the last-used boost rail, and where this account's
    // favorites go. The second is why this is applied through one helper rather
    // than field by field — a privacy choice made on a phone has to reach this
    // device before it publishes the same list in plaintext.
    // With the switch "App settings" off it resolves at once, so the favorites below
    // hydrate without it.
    const settingsPromise = hydrateSettings(enriched).catch(() => {});
    void sendRemovals(enriched.pubkey).catch(() => {});
    // NWC backup: restore the encrypted connection string if this device has
    // no NWC URI yet.
    // Not for an account whose Disconnect still owes the backup's delete
    // (`nwcBackupOwed`): that backup is the connection the user removed.
    const nwcPromise = decryptOk && !hasNwc() && !storage.nwcBackupOwed.get(id.npub)
      ? fetchEncryptedNwcDetailed(enriched, 'unattended')
          .then(({ uri, event }) => {
            // `event` too, so the card can later tell this device's backup
            // from one another device wrote over it.
            // The signer can take minutes: the connection comes back only while its account is here.
            if (uri && storage.npub.get() === id.npub) { saveNwcUri(uri); storage.nwcBackup.set(id.npub, event ?? undefined); markNwcRestored(id.npub); }
          })
          .catch(() => {})
      : Promise.resolve();

    // The deferred half of the favorites hydration — see `favoritesNeedsSettings`.
    // `settingsPromise` already swallows its own failures, so a settings read
    // that never lands delays this rather than cancelling it.
    const favoritesReady = favoritesPromise
      ?? settingsPromise
        .then(() => hydrateIdentity)
        .then((hid) => hydrateFavorites(hid))
        .catch(() => {});

    // Wait for the rest so the dedup map's resolved promise doesn't release
    // before everything settles (in_flight guards re-entrant remounts).
    await Promise.allSettled([favoritesReady, mutesPromise, sparkPromise, settingsPromise, nwcPromise]);
  }

  // THE ONE PLACE WHERE A SESSION ENDS WITH NO PRESS (lib/nostr/session-end.ts says
  // what counts as proof). Before the restore effect below, so that it listens when
  // that one starts. The account's name is written down first: the teardown forgets
  // it, and a blank sign-in would not say who was signed out, or why.
  useEffect(() => {
    setEnded(storage.sessionEnded.get());
    return onSessionEnd(({ via }) => {
      const id = useApp.getState().identity;
      // Another tab signed out or in: that session is not this page's to end.
      if (!id || via === 'other' || storage.npub.get() !== id.npub) return false;
      const gone: EndedSession = {
        npub: id.npub, name: id.profile?.display_name || id.profile?.name || shortNpub(id.npub, 6), via,
      };
      storage.sessionEnded.set(gone);
      setEnded(gone);
      // The extension signs as another account now, so this is a whole sign-out. It
      // asks nothing: "Still saving" would sign this account's list with that other
      // key (use-sign-out.tsx, "A TEARDOWN NOBODY PRESSED").
      if (via === 'ext') void signout({ ask: false });
      else abandonRestoredSession();
      return true;
    });
    // `signout` and `abandonRestoredSession` read the store and disk, never a render.
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  function forgetEnded() {
    storage.sessionEnded.clear();
    setEnded(null);
  }

  useEffect(() => {
    // Fast-path: hydrate everything we have cached locally before any relay
    // round-trip so the page paints immediately on reload —
    //   - identity (pubkey/npub) decoded from `bmb:npub`
    //   - kind:0 profile (display name, picture) from storage.profile
    //   - favorites set from storage.favorites
    //   - mute list from storage.muted
    // The signer (window.nostr.signEvent / nip44) isn't called here; it's
    // only needed when an action requires signing and we lazy-call it then.
    // `loadProfile` then runs in the background to refresh from relays.
    if (identity || typeof window === 'undefined') return;

    // AMBER CALLBACK RESUME. Runs before the `bmb:npub` fast path, because on a
    // first Amber sign-in there IS no stored npub — the whole point of this
    // branch is that the answer arrived by navigation and nothing on this load
    // knows who the user is yet.
    //
    // Amber returns a `callbackUrl` result by navigating, which reloads the page
    // and destroys the promise `loginWithAmber` was awaiting. /amber-callback
    // parks the value; this picks it up. Without it the round trip still
    // completes, but only if the user taps "Sign in with Amber" a second time —
    // `invokeAmber` would find the same parked result and resolve without a
    // second prompt. This is what makes it automatic.
    const parkedAmber = storage.amberResult.get();
    if (parkedAmber && parkedAmber.type === 'get_public_key') {
      // Consume FIRST, act second. A result that throws must not sit in
      // sessionStorage replaying its failure on every subsequent load.
      storage.amberResult.clear();
      try {
        const pk = normalizeAmberPubkey(parkedAmber.value);
        const npub = nip19.npubEncode(pk);
        const already = storage.npub.get();
        if (already && already !== npub) {
          // Never switch accounts on the strength of a navigation. A stale or
          // forged callback answering with a different key would otherwise
          // silently re-point the session — and every subsequent publish — at
          // an identity the user did not choose. Dropping it is the safe
          // direction: they can sign in again deliberately.
          console.warn('[amber] callback returned a different account than the signed-in one; ignoring');
        } else {
          storage.signer.set('amber');
          restoreAmberSigner(pk);
          storage.npub.set(npub);
          // Fall through: the fast path below now finds `bmb:npub` and paints
          // the session exactly as it does for any other restored signer. No
          // second sign-in code path to keep in step with this one.
        }
      } catch (e) {
        console.warn('[amber] parked callback result was unusable:', (e as Error)?.message ?? e);
      }
    }

    const stored = storage.npub.get();
    if (!stored) return;
    let pubkey: string;
    try {
      const decoded = nip19.decode(stored);
      if (decoded.type !== 'npub') return;
      pubkey = decoded.data;
    } catch { return; }
    // A session is painted, so an older end is over. Not only in `completeSignIn`: a
    // sign-in that comes back by navigation (Amber, above) does not go through it.
    // Before the restores below, which can end THIS session and write it again.
    forgetEnded();
    // If the user signed in with Amber, reinstall the AmberSigner polyfill on
    // window.nostr before any signing operation runs. Synchronous; no popup.
    const signerKindStored = storage.signer.get();
    // A RESTORE ENDS ONLY THE SESSION IT WAS STARTED FOR.
    //
    // Both restores below are async, and a user can complete a whole sign-in
    // while one is still in flight — completeSignIn writes a fresh `bmb:npub`
    // and a new identity. A stale restore that then ended "the session" wiped
    // `bmb:npub`, `bmb:signer`, the identity, favorites and mutes belonging to
    // the sign-in that JUST SUCCEEDED. So each restore carries the number of its
    // session (`sessionNow`, lib/nostr/session-end.ts), `completeSignIn` starts a
    // new one, and an end for an older number does nothing.
    //
    // Found in production, and it only reproduces on an origin with a past:
    // page load must find a `bmb:npub` + `bmb:signer` to attempt a restore at
    // all, and the restore must then find the session dead — e.g. the IndexedDB
    // key belongs to a different identity than the cached npub. On a clean origin
    // the fast path returns before any of this, which is why local testing never
    // saw it. Symptom was brutal to read: the header showed the right npub, Spark
    // came up, favorites loaded, but no avatar and no synced settings ever
    // arrived — because doLoadProfile bails on that same sentinel — and a reload
    // landed you signed out.
    if (signerKindStored === 'amber') {
      restoreAmberSigner(pubkey);
    } else if (signerKindStored === 'bunker') {
      // Bunker reconnect is async (NIP-46 transport handshake). Kick it off
      // in the background; signing operations that race ahead of it will
      // throw, but nothing signs unprompted right after page load.
      //
      // NOTHING HERE SIGNS ANYONE OUT, not the answer and not an error. Only a
      // proven `no-session` ends the session, and `restoreBunkerSigner` tells the
      // listener above itself, so that the revive and the Reconnect button end a
      // dead session too. The split is the whole point of `BunkerRestoreResult`. A remote signer on a phone — Clave,
      // Amber-as-bunker, nsec.app's mobile mode — loses its relay socket
      // whenever the OS suspends it, so a failed reconnect is the ORDINARY
      // case, not evidence the pairing is gone. Treating it as the same fact
      // as "nothing was ever stored" ran abandonRestoredSession(), which signs
      // out, clears the NWC URI and deletes `storage.bunker` — so the user
      // came back to the app signed out, with their wallet disconnected, and
      // with the Reconnect button unable to help because the pointer it needs
      // had just been thrown away. Reported after an iOS PWA relaunch: two
      // symptoms, one cause.
      //
      // `unreachable` therefore keeps the identity, the wallet and the
      // pointer. restoreBunkerSigner has already marked the transport stale,
      // which is what renders <BunkerHealthBanner> — so the session that is
      // now missing its signer SAYS SO on screen and offers the retry, rather
      // than looking signed in and failing at the next thing that signs. That
      // banner is the answer to the state abandonRestoredSession was written
      // against; without it this change would just hide the fault.
      //
      // `refused` keeps them too, and for a reason that is not obvious: the
      // signer has said this client is not paired any more, so the pointer is
      // dead — but it is the ONLY thing that can tell the user WHY, and
      // signing out here would replace that sentence with a blank sign-in
      // screen. <BunkerHealthBanner> renders the signer's own words instead.
      //
      // `locked` keeps them as well: the client key did not open on this load.
      // iOS loads this page in the background on a locked phone, and one such
      // load signed a person out for good (issue #1077). `startBunkerRevive`
      // reads it again when they open the app.
      void restoreBunkerSigner();
    } else if (signerKindStored === 'local') {
      // Async like the bunker path, not synchronous like Amber: the key has to
      // come back out of IndexedDB and be decrypted under the origin's
      // non-extractable wrap key. Identity still paints immediately from the
      // cached npub below; only signing waits. A key that opens LATER (the phone
      // was locked) needs the profile load again: the wallet comes from that key.
      // AFTER the load that ran without it: `loadProfile` hands back a load that is
      // still running, so a call now would add nothing.
      startLocalRestore(stored, () => {
        void (pendingProfileLoad.get(pubkey) ?? Promise.resolve()).catch(() => {}).then(() => {
          const now = useApp.getState().identity;
          if (now?.npub === stored) void loadProfile(now);
        });
      });
    }
    const bare: NostrIdentity = { pubkey, npub: stored };
    const cachedProfile = storage.profile.get(pubkey);
    if (cachedProfile) bare.profile = cachedProfile;
    setIdentity(bare);
    const cachedFavorites = storage.favorites.get(stored);
    if (Object.keys(cachedFavorites).length > 0) setFavorites(cachedFavorites);
    const cachedFavEpisodes = storage.favoriteEpisodes.get(stored);
    if (Object.keys(cachedFavEpisodes).length > 0) setFavoriteEpisodes(cachedFavEpisodes);
    const cachedMutes = storage.muted.shown(stored);
    if (cachedMutes.publicPubkeys.length || cachedMutes.privatePubkeys.length) {
      setMutes(cachedMutes);
    }
    // REPLACES rather than unions, which is the mutes rule and not the
    // favorites one. Favorites are a set and a union of two sets is still a
    // set; a queue is an ordering, and interleaving this account's with
    // whatever the guest bucket left in the store produces an order nobody
    // chose. The store was seeded from `:guest` at module scope, so this is
    // the line that makes a signed-in reload show the right queue.
    // UNCONDITIONALLY, and the `if (cachedQueue.length)` guard that used to be
    // here defeated the paragraph above it. The store is seeded from `:guest`
    // at module scope, so skipping the write for an account whose own queue is
    // EMPTY left that account looking at the guest bucket's queue — and the
    // first press then persisted it under their npub. Switching accounts showed
    // you the previous one's list. An empty account queue is an ANSWER, not a
    // reason to keep whatever was in the store.
    //
    // This is why favorites and mutes above can guard on length and this cannot:
    // those union, so an empty read adds nothing, while a queue REPLACES.
    setListenQueue(storage.listenQueue.get(stored));
    loadProfile(bare);
    // loadProfile is re-created each render; the effect self-guards on
    // `identity` so listing it would only add no-op re-runs.
  }, [identity, setIdentity, setFavorites, setFavoriteEpisodes, setMutes, setListenQueue]); // eslint-disable-line react-hooks/exhaustive-deps

  // BRING THE NIP-46 TRANSPORT BACK WITH THE APP. Both mobile OSes suspend the
  // page's WebSocket while the browser is backgrounded, and for a remote signer
  // that socket IS the signer: the session comes back unable to sign, says so at
  // the next thing that signs, and the user presses RECONNECT — the same call
  // this makes, at the moment they had to make it themselves. Reported as "I
  // have to reconnect Amber every time I use the app". `startBunkerRevive` owns
  // the guards (busy session, refusal, throttle) and probes before it rebuilds.
  //
  // IT MUST BE MOUNTED EVEN THOUGH THE RESTORE ABOVE ALREADY RAN, because on
  // Android every launch is a cold one: the Zapstore build is a TWA and
  // docs/android.md row 7 records that each launch is a full network page load.
  // So the restore above fires at t=0 against a radio that may not be up, fails
  // in milliseconds, and — before this — was never tried again, because a
  // document that has been visible since it existed never fires a
  // `visibilitychange`. This arms the retry ladder off that failure.
  //
  // Mounted on `identity` rather than on the signer kind, because `bmb:signer`
  // is not reactive: it is written by completeSignIn one render before the
  // identity lands, and the revive re-reads it on every wake anyway. Signed out
  // there is nothing to revive.
  useEffect(() => {
    if (!identity) return;
    return startBunkerRevive();
  }, [identity]);

  // AND THE SAME LADDER FOR THE FAVORITES READ, which races the same radio.
  // The restore above fails at t=0 on a cold Android launch and is retried; the
  // hydrate fired beside it fails in the same instant, raises the degraded
  // notice — correctly, nothing answered — and had nothing to retry it. The
  // user read the two as one Amber fault, because the notice appears while the
  // signer's red light is still on and outlives it: *"the retry message gets
  // displayed before the red light disappears."*
  //
  // Mounted HERE rather than in <FavoritesSyncNotice>, which renders on two
  // routes and would arm two ladders against one list. Signed out there is no
  // read to retry, and `hydrateFavorites` is the same call this component's own
  // restore makes.
  useEffect(() => {
    if (!identity) return;
    return startFavoritesReadRetry();
  }, [identity]);

  // The mute list races the same radio. By key, not by object: a profile that arrives
  // must not give the ladder a fresh budget.
  const signedInAs = identity?.pubkey;
  useEffect(() => (signedInAs ? startMutesReadRetry() : undefined), [signedInAs]);

  // Account-change detector for multi-identity NIP-07 extensions
  // (Alby and nos2x both let the user switch active accounts in their
  // own UI). When the tab regains focus we re-call getPublicKey() and,
  // if it differs from the cached identity, re-sign-in with the new
  // pubkey so the rest of the app sees the right user. Only runs on
  // the implicit-extension path — Amber/bunker have their own caching.
  // Throttled to EXTENSION_RECHECK_THROTTLE_MS to avoid hammering the
  // extension (each call may prompt if "always allow" isn't set).
  useEffect(() => {
    if (!identity) return;
    if (typeof window === 'undefined') return;
    if (storage.signer.get() !== null) return;
    if (!window.nostr) return;

    let cancelled = false;
    let lastCheck = 0;
    // THE CHECK BELONGS TO THIS ACCOUNT. Both extension answers are awaited, and
    // React re-runs this effect (the cleanup below) only when it commits a new
    // account. A refusal that landed between the store's change and that
    // commit signed out the account that had just become active (review gate,
    // PR #787). So `cancelled` also turns true the moment the store holds
    // another account. Pinned by `npm run e2e:extrecheck`.
    const unsubscribe = useApp.subscribe((st) => {
      if ((st.identity?.pubkey ?? null) !== identity.pubkey) cancelled = true;
    });
    // A change between React's commit and this effect is not an event the
    // subscription sees: then the check is stale from the start.
    if ((useApp.getState().identity?.pubkey ?? null) !== identity.pubkey) cancelled = true;

    const onFocus = async () => {
      if (cancelled) return;
      const now = Date.now();
      if (now - lastCheck < EXTENSION_RECHECK_THROTTLE_MS) return;
      lastCheck = now;
      if (!window.nostr) return;
      try {
        const current = await window.nostr.getPublicKey();
        if (cancelled) return;
        if (!current || current === identity.pubkey) return;
        // Extension switched accounts. Re-sign-in fresh — this clears
        // identity/favorites/mutes and re-hydrates against the new
        // pubkey via loadProfile.
        try {
          const newId = await loginWithExtension();
          if (!cancelled) completeSignIn(newId, 'extension');
        } catch {
          // If the second call fails (extension locked, denied), drop
          // identity so the user can sign in fresh manually, and say why: the
          // extension holds another key now (the listener above).
          if (!cancelled) endSession({ via: 'ext', way: 'otherkey' });
        }
      } catch {
        // Extension may be locked or have transiently disconnected;
        // ignore and try again next focus.
      }
    };

    window.addEventListener('focus', onFocus);
    return () => {
      cancelled = true;
      unsubscribe();
      window.removeEventListener('focus', onFocus);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [identity]);

  /**
   * A session was proven dead (the listener above) after identity already painted
   * from the cached npub. Clearing only the `bmb:signer` sentinel isn't enough: the user looks
   * signed in while window.nostr is undefined, and the next thing that signs
   * dies with a generic error. Fall all the way back to signed out.
   *
   * Deliberately does NOT call clearLocalSigner(): a restore failure can be a
   * transient IndexedDB error, and wiping the wrap key would turn a bad reload
   * into permanent key loss ("proven" is our reading of a browser, not a fact). Explicit sign-out is the only place that erases.
   */
  function abandonRestoredSession() {
    newSession();
    const npub = storage.npub.get();
    // Wallet teardown is NOT optional here, and leaving it out was a real leak.
    // `bmb:nwc_uri` is a single global key and the Spark SDK is a module
    // singleton, so both survive this function. Worse, setting identity to null
    // below makes completeSignIn's cross-identity cleanup guard
    // (`identity && identity.pubkey !== id.pubkey`) false on the NEXT sign-in,
    // so it doesn't clean up either — and the next account boosts through the
    // abandoned one's wallet, with its balance in the header chip.
    if (npub) {
      storage.walletBalance.clear(npub);
      storage.walletBalance.clear(null);
      storage.nwcBackup.clear(npub);
    }
    clearNwcUri();
    sparkDisconnect();
    // Nothing is coming back up, so stop the header promising it is.
    setWalletRestoring(false);
    // Drop the polyfill too: a half-restored bunker adapter can be left on
    // window.nostr with a live socket, and a queued local restore could
    // otherwise install a signer *after* this ran. Deliberately NOT
    // clearLocalSigner() — that wipes the wrap key, and a transient IndexedDB
    // error must not become permanent key loss. Explicit sign-out erases.
    clearAmberSigner();
    clearBunkerSigner();
    deactivateLocalSigner();
    storage.signer.clear();
    storage.npub.clear();
    // An in-flight doLoadProfile for this pubkey has already bailed (it
    // re-checks storage.npub); leaving its settled promise in the dedupe map
    // would short-circuit a re-sign-in within 25s and skip hydration entirely.
    pendingProfileLoad.clear();
    // Anything queued belongs to the account going away — see flushSummaries.
    cancelQueuedSummaries();
    setIdentity(null);
    setFavorites({});
    setFavoriteEpisodes({});
    resetFavoritesSync();
    setMutes(emptyMuteState());
    setMutesSync('idle');
    setListenQueue([]);
  }

  if (identity) {
    return (
      <>
        {confirmEl}
        <AccountMenu identity={identity} onSignOut={signout} />
      </>
    );
  }

  // Common sign-in completion path used by the modal's extension / Amber /
  // remote-signer flows. The login function has already
  // installed whichever polyfill it needs and persisted bmb:bunker /
  // amber state; we just propagate identity to the store and hydrate.
  function completeSignIn(id: NostrIdentity, kind: 'extension' | 'amber' | 'bunker' | 'local') {
    newSession();
    forgetEnded();
    // Switching to a different npub — disconnect the previous wallets so they
    // don't leak across identities. NWC's global URI is cleared here so the
    // new identity's own backup restores cleanly in loadProfile (!hasNwc()).
    // Spark's owner says whose wallet it is, so this one asks nothing about the
    // account before: a sign-up's own wallet is open already, and stays.
    sparkKeepOnly(id.pubkey);
    if (identity && identity.pubkey !== id.pubkey) {
      storage.walletBalance.clear(identity.npub);
      storage.walletBalance.clear(null);
      clearNwcUri();
      storage.nwcBackup.clear(identity.npub);

      // Wipe in-memory identity state too, not just the wallets. This is
      // load-bearing beyond the obvious "don't show A's favorites under B":
      // hydrateFavorites reads `useApp.getState().favorites` — deliberately, so
      // a signed-OUT user's favorites get adopted when they first sign in — and
      // when the incoming identity has no shared list yet it PUBLISHES whatever
      // it finds there as that identity's list. Carrying A's favorites into B
      // therefore doesn't just display wrong, it writes A's list to relays
      // under B's key. Clearing here is what keeps that adoption path safe,
      // because it only ever runs on an identity SWITCH — signed-out → signed-in
      // leaves `identity` null, skips this block, and still adopts as intended.
      //
      // hydrateMutes reads the per-npub cache instead, so it's already correct;
      // clearing keeps the two consistent and avoids showing A's mutes in the
      // window before B's hydration lands.
      setFavorites({});
      setFavoriteEpisodes({});
      // Same wipe, and the adoption below depends on it for the same reason:
      // this block runs on a SWITCH only, so emptying here is what keeps
      // "signed-out queue is adopted" from becoming "A's queue follows the
      // user into B".
      setListenQueue([]);
      // Same reason as sign-out: the stored play list is device-wide, and A's
      // favorites shuffle must not come back on B's next load. Not on
      // abandonRestoredSession: a session that the app ended is not a new person.
      useApp.getState().forgetPlayList();
      useApp.getState().forgetSyncedItem(identity.npub);
      // The relay-health flag is per-account too: without this, B inherits A's
      // "couldn't reach the relays" notice over B's own freshly-hydrated list.
      resetFavoritesSync();
      setMutes(emptyMuteState());
      setMutesSync('idle');
      // The follow singleton is module state shared by every FollowButton.
      // ensureFollowsLoaded resets it on an identity change, but only once a
      // button mounts and its effect runs — until then followsSnapshot() still
      // reports A's list, and a stale `ok:true` is what gates the publish path.
      resetFollows();
    }
    startTransition(() => setIdentity(id));
    storage.npub.set(id.npub);
    if (kind === 'amber') storage.signer.set('amber');
    else if (kind === 'bunker') storage.signer.set('bunker');
    else if (kind === 'local') storage.signer.set('local');
    else storage.signer.clear();

    // PAINT THIS ACCOUNT'S CACHES BEFORE HYDRATION RUNS. The page-load restore
    // effect above does this and an explicit sign-in did not, and the gap was
    // not cosmetic — it fed `hydrateFavorites` a false premise.
    //
    // `localFavoriteEntries()` reads the STORE, and the store is seeded from the
    // `:guest` bucket. `storage.favBaseline` is read from disk and names every
    // id this device last agreed with the relay on. So a sign-in on a device
    // that already had favorites handed the merge an empty `local` beside a full
    // baseline — which is `mergeFavoritesList`'s removal test ("ours, and we no
    // longer hold it") satisfied for every entry at once. The merge came out
    // empty, and `setFavorites` writes THROUGH to localStorage, so the device's
    // own cache went with it. `planFavoritesPublish` refused the publish, so the
    // relay copy survived; the local one did not, and it is the cache that tells
    // a real album favorite from a group opened only to place a track. Losing it
    // downgrades every one of those to placement-only on the next load, for good.
    //
    // Mutes had the milder half of the same gap: the store kept the `:guest` set
    // until `hydrateMutes` resolved, so a hydration that hung left the account's
    // mute list empty for the whole session instead of falling back to the cache
    // it already had on disk.
    //
    // Favorites UNION rather than replace, unlike the restore path. A signed-out
    // user's favorites live in the store and are adopted on first sign-in, on
    // purpose — replacing would delete them. The identity-switch block above has
    // already cleared the store when this is a switch, so nothing leaks from A
    // into B. Mutes replace, matching the restore effect: there is no guest-mute
    // adoption path, because this list is PUBLISHED. The people a visitor blocked
    // on this device stay hidden beside it (`blockedPubkeys`, lib/store.ts).
    const cachedProfileOnSignIn = storage.profile.get(id.pubkey);
    if (cachedProfileOnSignIn && !id.profile) {
      startTransition(() => setIdentity({ ...id, profile: cachedProfileOnSignIn }));
    }
    const cachedFavs = storage.favorites.get(id.npub);
    if (Object.keys(cachedFavs).length > 0) {
      setFavorites({ ...cachedFavs, ...useApp.getState().favorites, ...carriedOf(cachedFavs) });
    }
    const cachedFavEps = storage.favoriteEpisodes.get(id.npub);
    if (Object.keys(cachedFavEps).length > 0) {
      setFavoriteEpisodes({ ...cachedFavEps, ...useApp.getState().favoriteEpisodes, ...carriedOf(cachedFavEps) });
    }
    const cachedMuteState = storage.muted.shown(id.npub);
    if (cachedMuteState.publicPubkeys.length || cachedMuteState.privatePubkeys.length) {
      setMutes(cachedMuteState);
    }
    // This account's own queue wins. Otherwise, a queue built while signed
    // OUT is ADOPTED — the same asymmetry favorites have two blocks up, and
    // for the same reason: the user assembled it, and deleting it at the
    // moment they sign in is a loss they did not ask for. The switch block
    // above has already emptied the store when this is a switch, so A's queue
    // can never reach B. With "Sync my queue" on, both are kept, joined.
    // Through the store, so `listenQueueSaved` learns whether the bytes reached
    // disk. Calling `storage.listenQueue.set` here dropped that answer.
    useApp.getState().adoptListenQueue(id.npub);

    loadProfile(id);
  }

  // Signed out: the modal, and the notice after a sign-out that nobody pressed. The
  // visible "Sign in" trigger lives in <AuthControl> (the combined header login),
  // which flips signInOpen in the store. Keeping the modal owned here preserves
  // completeSignIn + all the identity-hydration effects above.
  if (modalOpen) {
    return (
      <SignInModal
        ended={ended}
        onClose={() => setModalOpen(false)}
        onSuccess={(id, kind) => completeSignIn(id, kind)}
      />
    );
  }
  return ended && <SignedOutNotice ended={ended} onSignIn={() => setModalOpen(true)} onDismiss={forgetEnded} />;
}
