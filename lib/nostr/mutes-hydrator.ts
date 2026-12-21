'use client';

// Reconcile the user's local mute-list cache with their NIP-51 kind:10000
// event on Nostr. Mirrors lib/nostr/favorites-hydrator.ts.
//
// The state here covers both public p-tags and (best-effort) NIP-04
// private p-tags — see lib/nostr/mutes.ts for the encoding details.

import { muteJob, saveMutes, useApp } from '@/lib/store';
import { storage } from '@/lib/storage';
import { fetchMutedPubkeys, muteSaveRunning, stopMuteSave } from './mutes';
import { applyMuteEdits, hasMuteEdits, reconcileMutes, waitsForPrivateHalf, writableMuteEdits, type MuteListState } from './mute-state';
import { resolvePublishRelays } from './relays';
import { isBunkerActive, listDecryptOnLoadOk, subscribeSigner, type DecryptPurpose } from './signer';
import type { NostrIdentity } from './auth';

/**
 * Read the account's NIP-51 kind:10000 and bring this device's copy up to it.
 *
 * What the person changed here waits beside that copy and is put into the list just
 * read (`reconcileMutes`); if anything is left to send, `saveMutes` reads again and
 * publishes. THIS FUNCTION PUBLISHES NOTHING FROM ITS OWN READ, and nothing at all when
 * no relay answered: it used to send its saved copy then, dated now, over whatever the
 * relays held (`e2e:mutesafe` a).
 *
 * `purpose` is how an explicit retry differs from a page load — the same
 * distinction `hydrateFavorites` draws. `'user-initiated'` is what
 * <MutesSyncNotice> passes, and it is the only thing that spends a signer
 * prompt on an out-of-browser signer.
 */
export async function hydrateMutes(
  identity: NostrIdentity,
  purpose: DecryptPurpose = 'unattended',
): Promise<void> {
  const { setMutes, setMutesSync } = useApp.getState();
  // THE ACCOUNT CAN CHANGE WHILE THIS WAITS, and everything below writes into
  // a store that has ONE mute list and ONE status. Without this test a read
  // that A started and B's sign-in overtook put A's mutes and A's notice on B's
  // screen, then scheduled A's list for a publish B's signer signed (#785).
  // Nothing of A's is lost by returning: A's copy on this device is untouched
  // and A's next sign-in reads again. The store's identity, not
  // `storage.npub`: another tab may sign in as someone else.
  const signedIn = () => useApp.getState().identity?.pubkey === identity.pubkey;
  if (!signedIn()) return;
  const syncOn = () => storage.nostrSync.on('mutes', identity.npub);
  if (!syncOn()) { keepMutesHere(identity); return; }
  // NOT ON A USER-INITIATED RETRY. `<MutesSyncNotice>` renders on
  // `mutesSync === 'degraded'`, so clearing it here unmounted the notice the
  // instant its button was pressed: `loading…` never appeared, and a retry that
  // then FAILED read as a success that undid itself a moment later. On a page
  // load this still matters — it drops a status left by the previous identity —
  // and `reportPrivateHalf` overwrites it either way before this returns.
  // Not on the retry of a read that nothing answered either: the line would blink.
  if (purpose !== 'user-initiated' && useApp.getState().mutesSyncReason !== 'unread') setMutesSync('idle');
  // DO NOT SPEND AN OUT-OF-BROWSER SIGNER PROMPT HERE. This runs on every page
  // load, before the user has touched anything, and decrypting the private half
  // of the mute list is a signer call — which on Amber leaves the browser for
  // another app. Measured on a Pixel 6: the app opened, demanded
  // `nip04_decrypt`, and approving returned the user to the LAUNCHER rather
  // than to the page, so the request never resolved and the prompt came
  // straight back. That happened in an ordinary Brave tab as much as in the
  // Trusted Web Activity, so it is not a packaging problem — see
  // docs/signers.md.
  //
  // THIS USED TO SAY "AMBER ONLY", on the reasoning that a bunker answers
  // inside the browser. A bunker hosted on the user's own phone does not, and
  // Clave is one: signing in with it on iOS fired this decrypt at the phone
  // uninvited, and the answer that came back was
  // `nip04_decrypt failed: Invalid base64`. `unattendedDecryptOk` now covers
  // both; see there.
  //
  // The cost of skipping is bounded: the parked ciphertext still round-trips
  // verbatim on republish, the branch below keeps applying whatever private
  // list this device already cached, and <MutesSyncNotice> now says so on
  // screen with a control that spends the prompt on purpose.
  const decryptPrivate = purpose === 'user-initiated' || listDecryptOnLoadOk(identity.npub);
  // READ FROM THE RELAYS WE WRITE TO. This used to pass `undefined`, which
  // `fetchMutedPubkeys` reads as DEFAULT_RELAYS, while the republish below has
  // always targeted `resolvePublishRelays` — the user's NIP-65 write set unioned
  // with those defaults.
  //
  // The union means a defaults-only read still finds anything WE published, so
  // this matters most for the case that is normal here and not for favorites:
  // this app never CREATES a kind:10000. Damus, Amethyst and Coracle do, and
  // they publish to the user's own outbox, which need not intersect our five
  // defaults at all. A device with a local cache hides that; a fresh one reads
  // an empty mute list. Same fix, same reason, as `fetchFavoritesList` requiring
  // its relay set rather than defaulting to one.
  const relays = resolvePublishRelays(identity);
  // `alreadyOpened` spares the signer a decrypt of bytes this device has
  // already decoded — which, since an unlock became a standing permission, was
  // every cold start. It reads the cache at the moment of the decision; see
  // `fetchMutedPubkeys`.
  // Set when the half stayed shut only because the session's bunker had not
  // answered yet (`waitForListSigner`). Nothing was asked and nothing failed,
  // so it is reported as withheld, never as "couldn't open", and the half is
  // opened when the signer comes back — see `openWhenSignerReturns`.
  let signerAbsent = false;
  // Set when the decrypt was refused before it was sent (an unattended one on
  // Amber with `list_unlock` set). Nothing was asked, so it is withheld too.
  let withheld = false;
  const { list: read, trustworthy } = await fetchMutedPubkeys(identity.pubkey, relays, {
    decryptPrivate,
    purpose,
    alreadyOpened: (content) => storage.muted.get(identity.npub).knownPrivateContent === content,
    onSignerAbsent: () => { signerAbsent = true; },
    onWithheld: () => { withheld = true; },
    stillOn: syncOn,
  });

  if (!signedIn()) return;
  // Turned off while it read. The list on this device stays what it was.
  if (!syncOn()) { keepMutesHere(identity); return; }

  // READ THE CACHE AFTER THE AWAIT, NEVER BEFORE IT. This used to be the first
  // line of the function, and the gap it left is not small: this hydration does
  // not start until the account's NIP-65 write set resolves (up to 4 s), then
  // spends up to another 4 s on `fetchLatestEvent`, plus a NIP-04 decrypt. So
  // the reconcile lands the better part of ten seconds into the session —
  // exactly while the user is scrolling the feed the page just painted, which
  // is when someone mutes a spam account.
  //
  // A mute made in that window was invisible here, and what follows then
  // wrote a state without it: to the store, so the note came straight back on
  // screen, and to `storage.muted`, so it did not survive the reload either.
  // It then republished the loss, which is how muting the same account over and
  // over never took. Everything after this
  // line is synchronous, so reading here closes the window rather than
  // narrowing it.
  const job = muteJob(identity);
  const { saved, edits, keptHere } = job.load();

  // NOTHING ANSWERED IS NOT "NO LIST". Filter by what this device has, publish nothing,
  // say so, and read again (`startMutesReadRetry`).
  if (!read && !trustworthy) {
    setMutes(applyMuteEdits(saved, edits));
    setMutesSync('degraded', 'unread');
    return;
  }

  const next = reconcileMutes(read, saved, edits, keptHere);
  job.store(next.list, next.edits);
  // On this device only, because its signer could not encrypt. The menu says so from
  // the first load; the save below asks the signer of THIS session again.
  if (keptHere) job.keptHere(next.edits.add.length > 0 || next.list.privateOtherTags.length > 0);
  // REPORT ON THE RESOLVED STATE, not on the raw read: only it knows that a parked
  // blob is one this device has opened before.
  reportPrivateHalf(next.list, decryptPrivate && !signerAbsent && !withheld);
  const shut = !!next.list.unreadablePrivateContent;
  if ((keptHere && !shut) || hasMuteEdits(writableMuteEdits(next.list, next.edits, shut))) saveUnlessRunning(identity);
  else job.unsaved(waitsForPrivateHalf(next.list, next.edits) ? 'shut' : null);

  if (signerAbsent && useApp.getState().mutesSync === 'degraded') openWhenSignerReturns(identity);
}

/**
 * "Mute list" is off on this device (`storage.nostrSync`): show the list it holds, stop a
 * save that has no signature yet, and drop every line about Nostr. Nothing is lost: the
 * changes stay in `storage.muted.edits`, and what the relays hold stays as it is.
 */
function keepMutesHere(identity: NostrIdentity): void {
  signerReturnStop?.();
  stopMuteSave(identity.pubkey);
  const { setMutes, setMutesSync } = useApp.getState();
  setMutes(storage.muted.shown(identity.npub));
  setMutesSync('idle');
  useApp.setState({ mutesUnsaved: null, mutesKeptHere: null });
}

/** A save that nobody pressed for (`muteSaveRunning` says why it may not stop another). */
function saveUnlessRunning(identity: NostrIdentity): void {
  if (!muteSaveRunning(identity.pubkey)) saveMutes(identity);
}

// The one pending "open it when the signer is back". One at a time: a second
// read that also found the signer away replaces the first's.
let signerReturnStop: (() => void) | null = null;

/**
 * Open the private half by itself once the session's bunker installs.
 *
 * WITHOUT THIS THE NOTICE WOULD WAIT FOR A PRESS THAT IS NOT NEEDED. The read
 * runs once per page load, and on an iPhone the bunker can install after it —
 * a relaunch whose restore came back `unreachable` and was revived a minute
 * later, or a Clave that answered after `LIST_SIGNER_WAIT_MS`. The user already
 * granted the decrypt (`listDecryptOnLoadOk` was true, or there would be no
 * `signerAbsent`), so the second read spends nothing they have not agreed to.
 *
 * Driven by the signer's own event (`activateBunkerSigner` → `subscribeSigner`),
 * never a timer, so it costs at most one read per time the signer comes back.
 * It re-checks the account and the status at that moment: a sign-out, a switch
 * or a press that already opened the half each make it do nothing.
 */
function openWhenSignerReturns(identity: NostrIdentity): void {
  signerReturnStop?.();
  const fire = () => {
    if (!isBunkerActive()) return;
    stop();
    const { identity: now, mutesSync } = useApp.getState();
    if (now?.pubkey !== identity.pubkey || mutesSync !== 'degraded') return;
    void hydrateMutes(identity).catch(() => { /* it reports its own state */ });
  };
  const unsubscribe = subscribeSigner(fire);
  const stop = () => {
    unsubscribe();
    if (signerReturnStop === stop) signerReturnStop = null;
  };
  signerReturnStop = stop;
  // It may have installed between the read giving up and this line.
  fire();
}

/**
 * Put the state of the PRIVATE half on screen, or clear it.
 *
 * Gated on `unreadablePrivateContent` on purpose: an account with no private
 * half must never see a banner, and an account whose private half we opened has
 * nothing to report. Only a half that EXISTS and stayed shut is worth a
 * sentence, because that is the case that renders as a shorter list with no
 * other symptom.
 *
 * The two reasons are not interchangeable. `decryptPrivate` false means we
 * did not ask — we chose not to, or the session's bunker was not connected yet —
 * so nothing is wrong and the control simply spends the prompt. True means we
 * asked and it did not open, which is worth a retry and may mean this signer
 * does not implement the cipher the list is written in.
 */
function reportPrivateHalf(read: MuteListState, decryptPrivate: boolean): void {
  const setMutesSync = useApp.getState().setMutesSync;
  if (!read.unreadablePrivateContent) {
    setMutesSync('ok');
    return;
  }
  setMutesSync('degraded', decryptPrivate ? 'private-unreadable' : 'withheld');
}

// ---------------------------------------------------------------------------
// The read that nothing answered, tried again by itself. The same ladder as
// `startFavoritesReadRetry` (its comments say why): on a phone the radio is late, not
// broken; a wake gets a fresh budget; only a read that ANSWERED resets it, or every
// rung would re-arm the first.
// ---------------------------------------------------------------------------
const READ_RETRY_GAPS_MS = [2_000, 8_000, 20_000];

/** Mounted once per session (components/nostr-auth). Returns its teardown. */
export function startMutesReadRetry(): () => void {
  if (typeof window === 'undefined') return () => {};
  let step = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running = false;
  const unread = () => useApp.getState().mutesSyncReason === 'unread';
  const cancel = () => { if (timer) clearTimeout(timer); timer = null; };
  const run = async () => {
    cancel();
    const { identity } = useApp.getState();
    if (!identity || running || !unread()) return;
    running = true;
    await hydrateMutes(identity).catch(() => { /* it reports its own state */ });
    running = false;
    arm();
  };
  const arm = () => {
    if (timer || running || !unread() || step >= READ_RETRY_GAPS_MS.length) return;
    timer = setTimeout(() => void run(), READ_RETRY_GAPS_MS[step]);
    step += 1;
  };
  const onWake = () => {
    if (document.visibilityState === 'hidden') return;
    step = 0;
    void run();
    // A block that waits only for a relay or the signer's return. Not one that a signer
    // refused, or that needs a decrypt: a wake must not ask for that again.
    const { identity, mutesUnsaved } = useApp.getState();
    if (identity && mutesUnsaved?.pubkey === identity.pubkey && (mutesUnsaved.why === 'read' || mutesUnsaved.why === 'signer')) saveUnlessRunning(identity);
  };
  document.addEventListener('visibilitychange', onWake);
  window.addEventListener('focus', onWake);
  window.addEventListener('online', onWake);
  const offSigner = subscribeSigner(() => {
    const { identity, mutesUnsaved } = useApp.getState();
    if (identity && isBunkerActive() && mutesUnsaved?.pubkey === identity.pubkey && mutesUnsaved.why === 'signer') saveUnlessRunning(identity);
  });
  const offStore = useApp.subscribe((s) => {
    if (s.mutesSyncReason === 'unread') arm();
    else if (s.mutesSync !== 'idle') { cancel(); step = 0; }
  });
  arm();
  return () => {
    document.removeEventListener('visibilitychange', onWake);
    window.removeEventListener('focus', onWake);
    window.removeEventListener('online', onWake);
    offSigner();
    offStore();
    cancel();
  };
}
