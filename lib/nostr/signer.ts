'use client';

// Centralized control over which signer the rest of the app sees.
//
// The whole codebase (publish.ts, mutes.ts, wallet-backup.ts, zap.ts, auth.ts)
// reads a NIP-07 surface. `activeNostr()` IS that surface — the polyfill lives
// in this module and every consumer asks here. We ALSO publish it to
// `window.nostr` as a compatibility gesture, and that gesture is allowed to
// fail: an extension can own the property non-configurably (Sidecar does), and
// when it does the app carries on because nothing of ours depends on the
// global. Signers: AmberSigner for NIP-55, a NIP-46
// BunkerAdapter for remote signers) and restore the original (a NIP-07
// extension, if any) on sign-out.
//
// This module owns the swap. Callers should use:
//   activateAmberSigner(pubkey?)   — install AmberSigner as window.nostr
//   deactivateAmberSigner()        — restore the original window.nostr
//   isAmberActive()                — true while AmberSigner is active
//   activateBunkerSigner(adapter)  — install NIP-46 adapter as window.nostr
//   deactivateBunkerSigner()       — restore the original window.nostr
//   isBunkerActive()               — true while bunker adapter is active
//   activateLocalSigner(skHex)     — install LocalSigner as window.nostr
//   deactivateLocalSigner()        — restore the original window.nostr
//   canSignUnattended()            — signer won't prompt or hang on a timer
//   unattendedDecryptOk()          — may we decrypt on a cycle nobody asked for

import { storage } from '@/lib/storage';
import { AMBER_TIMEOUT_MS, AmberSigner } from './amber';
import { LocalSigner } from './local-signer';
import {
  BUNKER_CALL_TIMEOUT_MS, closeBunkerSigner, sendBunkerLogout, subscribeBunkerRestore, type BunkerAdapter,
} from './bunker';

let amberInstance: AmberSigner | null = null;
let bunkerInstance: BunkerAdapter | null = null;
let localInstance: LocalSigner | null = null;
// Captured once on first activation per page. We don't recapture on
// re-activation because window.nostr would already be one of our polyfills
// — the "original" we want to restore is the underlying extension, not
// ourselves.
let originalWindowNostr: Window['nostr'] | undefined;
let originalCaptured = false;

function captureOriginal() {
  if (typeof window === 'undefined') return;
  if (!originalCaptured) {
    originalWindowNostr = window.nostr;
    originalCaptured = true;
  }
}

/**
 * Point `window.nostr` at a polyfill, or say honestly that we could not.
 *
 * A PLAIN ASSIGNMENT IS NOT ENOUGH, and the failure it produces is one of the
 * worst-shaped in the app. Several NIP-07 extensions install their provider
 * with `Object.defineProperty(window, 'nostr', { … writable: false })` or as a
 * getter with no setter. Assigning to that from module code — which is strict
 * mode — throws `TypeError: "nostr" is read-only`.
 *
 * Reported from a desktop with an extension installed: the user scanned the QR,
 * **Clave paired successfully**, the ack came back, `get_public_key` answered
 * — and then `activateBunkerSigner` threw on the very last line, so the
 * rejection surfaced under the QR as the raw words *"nostr" is read-only* and
 * the app stayed signed out. Everything that matters had already worked. It is
 * not Clave-specific and not new: every signer this module installs — Amber,
 * bunker, local key — ended in the same bare assignment, so on such a browser
 * NO remote or local sign-in could ever complete.
 *
 * `defineProperty` is the fix for the common case, because an extension that
 * makes the property non-WRITABLE usually leaves it CONFIGURABLE. It is not
 * more invasive than what the assignment was already trying to do: the
 * descriptor written here is writable and configurable, so nothing is locked
 * down on the extension's behalf, and `deactivate*` still restores whatever
 * `captureOriginal` saved.
 *
 * Returns false only when the property is non-configurable too — genuinely
 * nothing this page can do. Callers that are INSTALLING must turn that into a
 * clear error; callers that are RESTORING on the way out ignore it, because a
 * sign-out that cannot put the extension back must still sign the user out.
 */
function setWindowNostr(value: Window['nostr']): boolean {
  if (typeof window === 'undefined') return false;
  try {
    window.nostr = value;
    if (window.nostr === value) return true;
  } catch {
    // Non-writable in strict mode throws; a sloppy-mode no-op is caught by the
    // identity check above. Either way, fall through to defineProperty.
  }
  try {
    Object.defineProperty(window, 'nostr', {
      value,
      writable: true,
      configurable: true,
      enumerable: true,
    });
    return window.nostr === value;
  } catch {
    return false;
  }
}

// NOT AN ERROR ANY MORE, and deleting the throw is the point. A locked global
// used to fail the sign-in; now it only means the compatibility gesture did not
// land, because `activeNostr()` holds the polyfill instead. Left as a one-line
// console note so the situation is still findable from a bug report.
function noteLockedGlobal() {
  if (typeof console === 'undefined') return;
  console.info(
    '[signer] window.nostr is locked by an extension — using the in-app signer instead. '
    + 'Anything on this page reading window.nostr directly will still see the extension.',
  );
}

/**
 * THE SIGNER THIS APP IS USING — read this, not `window.nostr`.
 *
 * WHY THE GLOBAL IS NOT THE ANSWER. Publishing our polyfill to `window.nostr`
 * is a COMPATIBILITY gesture, not the mechanism: it is there so anything that
 * reads the standard global sees the active signer. Our own code reading it
 * back made the global load-bearing, and then a browser extension that owns
 * that property took the whole app down with it.
 *
 * Measured: Sidecar defines `window.nostr` **non-configurable**, so neither an
 * assignment nor `defineProperty` can replace it — `setWindowNostr` returns
 * false and there is nothing a page can do about it. Before this accessor that
 * was fatal: the Clave QR paired, the ack arrived, `get_public_key` answered,
 * and the sign-in still failed on the last line because the polyfill had
 * nowhere to go. With it, the polyfill lives HERE and the locked global is
 * merely a global we did not get to write.
 *
 * Falls through to `window.nostr` when no polyfill is installed, which is the
 * plain NIP-07 case and the reason most call sites need no other change.
 *
 * **BUT NOT WHILE THIS SESSION'S OWN SIGNER IS MISSING: then the app has no signer.**
 * The bunker and the key this app holds install after the page load, and either can
 * take a long time: a phone signer that must be woken, a device that does not open
 * the key (#1077 keeps that session). The page's `window.nostr` is another signer,
 * possibly of another account, so nothing of this session may go to it, a
 * signature and a cipher call alike. `waitForListSigner` is how a read waits.
 */
export function activeNostr(): Window['nostr'] | undefined {
  if (amberInstance) return amberInstance as unknown as Window['nostr'];
  if (bunkerInstance) return bunkerInstance.nostrApi;
  if (localInstance) return localInstance.nostrApi as unknown as Window['nostr'];
  if (ownSignerMissing()) return undefined;
  return typeof window === 'undefined' ? undefined : window.nostr;
}

/** This session has a signer of its own, and it is not installed (yet). Amber is not
 *  here: its adapter is installed in the same tick that paints the session. */
export function ownSignerMissing(): boolean {
  if (amberInstance || bunkerInstance || localInstance) return false;
  const kind = storage.signer.get();
  return kind === 'bunker' || kind === 'local';
}

/**
 * The NIP-07 BROWSER EXTENSION specifically, which is a different question.
 *
 * `activeNostr()` answers "who signs for this app". This answers "what did the
 * browser bring", and the two diverge the moment a polyfill is installed — so
 * "sign in with the extension" and "has the extension switched accounts?" must
 * ask this one or they end up talking to our own adapter about itself.
 *
 * Prefers what `captureOriginal` saved, because after an activation the global
 * may be ours; before any activation nothing has been captured and the global
 * IS the extension.
 */
export function extensionNostr(): Window['nostr'] | undefined {
  if (originalCaptured) return originalWindowNostr;
  return typeof window === 'undefined' ? undefined : window.nostr;
}

/**
 * Tell a surface that WHO SIGNS changed — an adapter installed or removed.
 *
 * `getNip44()` and friends are read during render, and the bunker and local
 * adapters install asynchronously after page load. A surface that asks once,
 * too early, keeps the answer: the NWC card on an iPhone signed in with Clave
 * read "Your signer doesn't support NIP-44 encryption" beside a checked backup
 * box, for a signer that supports it and had simply not reconnected yet.
 * Subscribing and re-rendering is the fix; the answer itself stays a read.
 */
const signerListeners = new Set<() => void>();

export function subscribeSigner(fn: () => void): () => void {
  signerListeners.add(fn);
  return () => { signerListeners.delete(fn); };
}

function notifySigner() {
  for (const fn of signerListeners) {
    try { fn(); } catch { /* one bad listener must not stop the rest */ }
  }
}

export function activateAmberSigner(pubkey?: string): AmberSigner {
  if (typeof window === 'undefined') {
    throw new Error('Amber signer requires a browser environment');
  }
  captureOriginal();
  // Drop any other polyfill first — only one signer at a time. The bunker is
  // CLOSED rather than merely dropped: it owns a live relay subscription, so
  // nulling the reference alone would leave it running unreachable. Today the
  // sign-out paths close first, which is what kept this latent.
  closeBunkerTransport();
  bunkerInstance = null;
  localInstance = null;
  amberInstance = new AmberSigner(pubkey);
  // Cast: AmberSigner satisfies the structural shape declared in auth.ts.
  if (!setWindowNostr(amberInstance as unknown as Window['nostr'])) noteLockedGlobal();
  notifySigner();
  return amberInstance;
}

export function deactivateAmberSigner() {
  if (typeof window === 'undefined') return;
  amberInstance = null;
  if (originalCaptured) {
    // Best-effort: a sign-out that cannot put the extension back must still
    // sign the user out.
    setWindowNostr(originalWindowNostr);
  }
  notifySigner();
}

/** Does this TAB sign with the browser's extension? The stored signer kind is
 *  shared by every tab. When another tab signs in with a signer of its own, this
 *  tab has none until it loads again (`ownSignerMissing`): it signs nothing. */
export function isExtensionSigner(): boolean {
  return !amberInstance && !bunkerInstance && !localInstance && !ownSignerMissing();
}

export function isAmberActive(): boolean {
  return amberInstance !== null;
}

/**
 * Install the BunkerAdapter as window.nostr. The adapter's `nostrApi`
 * already matches the expected shape, so we install it directly.
 */
/**
 * Close the NIP-46 transport `bunkerInstance` currently holds, if any.
 *
 * **Every path that stops pointing at a bunker adapter must go through this,
 * not just sign-out.** A `BunkerSigner` owns a live kind:24133 subscription
 * over its own relay connections, so dropping the reference without closing
 * leaves the transport running for the life of the tab with nothing able to
 * reach it. `activateBunkerSigner` overwrote the field directly, and the
 * control that reaches it is RECONNECT in the account menu — the button an iOS
 * user presses repeatedly, because iOS suspends the socket. Each press added a
 * transport. Relays cap connections per client, so a long enough session ends
 * up refused by the relay the reconnect needs.
 *
 * Best-effort and never throws: every caller is switching signer or signing
 * out, and a transport that is already gone must not block that.
 */
function closeBunkerTransport() {
  if (bunkerInstance) closeBunkerAdapter(bunkerInstance);
}

/** The same for an adapter that was never installed. */
export function closeBunkerAdapter(adapter: BunkerAdapter) {
  // BOTH halves. `inner.close()` ends the kind:24133 subscription and stops the
  // signer accepting further calls; it does NOT touch the sockets, because the
  // pool is a separate object. Destroying the pool is what actually returns the
  // connections — and it is safe to destroy outright only because lib/nostr/
  // bunker.ts hands us a pool it created for this one connection.
  closeBunkerSigner(adapter.inner);
  try { adapter.pool.destroy(); } catch { /* ignore */ }
}

/**
 * Tear down the transport a proven-dead bunker session is still holding, and
 * keep the adapter installed.
 *
 * FOR THE RECONNECT PATH ONLY, and only AFTER a `ping` has failed — see
 * `pingBunkerAdapter` in ./bunker.ts. On iOS the transport a suspended PWA
 * leaves behind still owns its sockets, and a second socket to the same host
 * may never open (WebKit 302561), so the replacement the reconnect is about to
 * build is competing with a corpse. Closing first hands it the slot.
 *
 * IT DELIBERATELY DOES NOT CLEAR `bunkerInstance`, and that is not an
 * oversight. Clearing it would restore the extension's `window.nostr` mid-
 * reconnect, so a call landing in that window would be signed by a DIFFERENT
 * key — and on a phone there is no extension to fall back to, so the app would
 * read as signed out for as long as the handshake takes. The adapter stays
 * installed and answers every call with nostr-tools' "this signer is not open
 * anymore", which is an `Error`, which is exactly the honest answer for a
 * transport we have just proved dead. `activateBunkerSigner` replaces it on
 * success; on failure the reconnect banner is already on screen.
 */
export function closeStaleBunkerTransport() {
  closeBunkerTransport();
}

export function activateBunkerSigner(adapter: BunkerAdapter) {
  if (typeof window === 'undefined') {
    throw new Error('Bunker signer requires a browser environment');
  }
  captureOriginal();
  // Close the one being replaced BEFORE overwriting the reference — a
  // reconnect installs a second adapter over a first that is still subscribed.
  if (bunkerInstance && bunkerInstance !== adapter) closeBunkerTransport();
  amberInstance = null;
  localInstance = null;
  bunkerInstance = adapter;
  if (!setWindowNostr(adapter.nostrApi)) noteLockedGlobal();
  notifySigner();
}

/**
 * Sign out AND revoke: detach the adapter now, ask the signer to forget us, and
 * tear the transport down once it answers.
 *
 * THE ORDER IS THE WHOLE FUNCTION. The reference is dropped and `window.nostr`
 * restored FIRST, synchronously, so nothing can sign with a session the user has
 * just ended — but the socket and the subscription stay up until the `logout`
 * settles, because closing them first would leave nothing to publish the request
 * on or to hear the ack with. `deactivateBunkerSigner` does the opposite and is
 * right for its own callers; this one is for the deliberate disconnect, where
 * the connection ALSO exists on the signer's side and only it can remove it.
 *
 * Fire-and-forget from the caller's point of view: `signout()` stays synchronous
 * and the teardown lands within `BUNKER_LOGOUT_TIMEOUT_MS` either way. The cost
 * of that is a few seconds where an abandoned pool is still open, which is
 * bounded and is the price of the pairing not outliving the session.
 *
 * NOT for `abandonRestoredSession`. The APP ended that session, on a proof
 * (./session-end.ts), and the user has not asked to disconnect anything. A
 * revoke cannot be taken back, so it needs a press.
 */
export function revokeBunkerSession() {
  const adapter = bunkerInstance;
  bunkerInstance = null;
  if (typeof window !== 'undefined' && originalCaptured) {
    setWindowNostr(originalWindowNostr);
  }
  notifySigner();
  if (!adapter) return;
  void sendBunkerLogout(adapter).finally(() => {
    closeBunkerAdapter(adapter);
  });
}

export function deactivateBunkerSigner() {
  if (typeof window === 'undefined') return;
  // Best-effort close of the underlying NIP-46 transport. Ignored if it
  // throws — the user is signing out, the connection's already past its
  // useful life.
  closeBunkerTransport();
  bunkerInstance = null;
  if (originalCaptured) {
    // Best-effort: a sign-out that cannot put the extension back must still
    // sign the user out.
    setWindowNostr(originalWindowNostr);
  }
  notifySigner();
}

export function isBunkerActive(): boolean {
  return bunkerInstance !== null;
}

export function getActiveBunker(): BunkerAdapter | null {
  return bunkerInstance;
}

/**
 * Install a LocalSigner (a key this app holds) as window.nostr. Unlike the
 * other two this signs in-process, so the key's storage is handled separately
 * — see lib/nostr/local-key-store.ts.
 */
export function activateLocalSigner(skHex: string): LocalSigner {
  if (typeof window === 'undefined') {
    throw new Error('Local signer requires a browser environment');
  }
  captureOriginal();
  amberInstance = null;
  // Same as the Amber path above: close the transport, don't just drop it.
  closeBunkerTransport();
  bunkerInstance = null;
  localInstance = new LocalSigner(skHex);
  // Publish the plain API object, NOT the instance — `private sk` is erased at
  // runtime, so assigning the instance would put the raw secret key on
  // window.nostr.sk for any script on this origin. Mirrors the bunker's
  // adapter.nostrApi above. See the comment on LocalSigner.nostrApi.
  if (!setWindowNostr(localInstance.nostrApi as unknown as Window['nostr'])) noteLockedGlobal();
  notifySigner();
  return localInstance;
}

export function deactivateLocalSigner() {
  if (typeof window === 'undefined') return;
  localInstance = null;
  if (originalCaptured) {
    // Best-effort: a sign-out that cannot put the extension back must still
    // sign the user out.
    setWindowNostr(originalWindowNostr);
  }
  notifySigner();
}

/**
 * Can this signer be asked for a signature with nobody looking at the screen?
 *
 * Streaming sats settle on a timer, and the kind:3369 receipt for a settle is
 * signed at that moment — six times an hour on a plain show, once per song on a
 * live one. Two of the four signer types cannot serve that:
 *
 *  - **Amber leaves the app.** Every `sign_event` dispatches a `nostrsigner:`
 *    intent and puts an approval sheet in front of the user; some of them need
 *    a page reload to come back at all, which is why `RESUMABLE_TYPES` exists.
 *    An approval sheet every ten minutes during playback is exactly what the
 *    unattended-payer rules in CLAUDE.md exist to prevent.
 *  - **A bunker is a network round trip**, so it inherits the hang this file
 *    already documents for `withDecryptTimeout`: a remote signer that goes away
 *    does not reject, it simply never settles.
 *
 * A local key signs in-process and a NIP-07 extension signs without leaving the
 * page, so both are fine. Signed out there is no key at all.
 *
 * The predicate lives HERE, next to the three `is*Active` accessors it reads,
 * rather than at the call site — a fifth signer type added later then gets its
 * answer in one place instead of wherever someone remembers to look. Note it
 * says nothing about whether a signature is *safe* to ask for, only whether
 * asking is free: `decryptWithTimeout`'s `purpose` argument is the guard for
 * the other question and is not replaced by this one.
 */
export function canSignUnattended(): boolean {
  if (!activeNostr()) return false;
  return !isAmberActive() && !isBunkerActive();
}

/**
 * Whether to spend a signer call decrypting something on a cycle nobody asked
 * for — page-load hydration, a background restore.
 *
 * **A SIGNER THAT LIVES OUTSIDE THE BROWSER IS NOT ASKED UNPROMPTED**, and that
 * is two signers, not one. Amber renders its approval sheet over whatever app
 * is in front and, for a decrypt, shows the PLAINTEXT — so an unattended one on
 * a cold start is a prompt the user did not ask for, over content they did not
 * ask to see. `mutes-hydrator.ts` measured the worse half on a Pixel 6:
 * approving returned the user to the LAUNCHER, so the request never resolved
 * and the prompt came straight back.
 *
 * A NIP-46 bunker was excluded from that on the reasoning that it "answers
 * inside the browser". **That is false for a bunker hosted on the user's own
 * phone**, which Clave, Amber-as-bunker and nsec.app's mobile mode all are: the
 * request leaves for another app exactly as a NIP-55 intent does. Sign in with
 * Clave on iOS and the cold start demanded four decrypts — the private mute
 * list, the Spark seed phrase, the NWC spending credential and settings —
 * before the user had touched anything.
 *
 * The cost of not asking is bounded and already handled everywhere this is
 * read: a parked ciphertext round-trips verbatim, this device's cached entries
 * keep filtering, and the withholding is put on screen with a control that
 * spends the prompt on purpose. The cost of asking is a prompt nobody wanted,
 * or — on a signer that cannot answer — a doomed request and a 30 s timeout.
 *
 * **It reads the PERSISTED signer kind, not `window.nostr`, and that is not
 * interchangeable with `canSignUnattended()`.** Both the bunker and the local
 * signer install their adapter asynchronously, so at cold start `window.nostr`
 * may not be there yet; `canSignUnattended()` would answer false for a
 * local-key/Google user and silently stop their wallet restoring. The persisted
 * kind is written before the adapter and is deterministic.
 *
 * `decryptWithTimeout` refuses an unattended Amber decrypt on its own, but that
 * refusal arrives as a rejection inside a `.catch(() => {})` — invisible. Not
 * asking is both cheaper and honest, and the library check stays the backstop
 * for the next caller.
 */
export function unattendedDecryptOk(): boolean {
  const kind = storage.signer.get();
  return kind !== 'amber' && kind !== 'bunker';
}

/**
 * May we decrypt the private half of the FAVORITES and MUTES lists on load?
 *
 * `unattendedDecryptOk()` is the general answer and stays the answer for
 * everything else. This is the one widening, and the argument for it is that the
 * measurement behind that gate was about a different secret.
 *
 * What was measured: an out-of-browser signer renders the decrypted plaintext on
 * its approval sheet, and a cold start reading three encrypted-to-self
 * coordinates put twelve BIP-39 words full-screen on a Pixel 6 before the user
 * touched anything. That is the WALLET MNEMONIC, and it keeps the unconditional
 * gate — `components/nostr-auth` still calls `unattendedDecryptOk()` directly and
 * must keep doing so.
 *
 * The two lists were swept into the same predicate because it was one predicate
 * for three call sites, not because they were weighed. Their plaintext is a list
 * of podcast ids and muted pubkeys. The cost of withholding them is paid on every
 * cold start by every Amber user, as two notices that read as errors over a state
 * that is a deliberate choice — and one tap opens both, so for a signer set to
 * auto-approve the gate buys nothing at all while charging for it every time.
 *
 * So: once the user has explicitly opened them on this device, remember it.
 * `storage.listUnlock` is written from a control they pressed and from nowhere
 * else. It is consent; it is never inferred, and it is never assumed for a
 * device that has not seen it.
 *
 * THE RISK THIS ACCEPTS, stated so it is not rediscovered as a bug: a signer set
 * to approve each request manually will now prompt on cold start instead of
 * showing a notice. That is a worse trade for that user, which is why the
 * account menu grows a way to turn it back off, shown exactly when the flag is
 * set. The failure is visible and one tap from reversible, which is the
 * direction to fail in — the same asymmetry `storage.sparkOptOut` argues.
 *
 * **A NIP-46 BUNKER NO LONGER WAITS FOR THE PRESS (Chad, 2026-12-06).** Asked
 * whether apps decrypt a private mute list at all ("Jumble does, on load"), he
 * chose it for both lists: "the user could set permissions in their signer for
 * this … the pop-up thing is kind of annoying." So a never-chosen flag (`null`)
 * reads as ON for `bunker`. Two things keep the cost to one request per change
 * of the list rather than one per load: the mute list's
 * `knownPrivateContent` and the favorites' `storage.favPrivatePlain`, both
 * answered before the signer is. The way back out stays, now as an explicit
 * `false`, and still shows only after a press: a bunker that is on by default
 * shows no block, because the signer's own permission is the control Chad
 * named.
 *
 * **Amber over NIP-55 keeps the press.** Its decrypt leaves the page for another
 * app, and `decryptWithTimeout` refuses an `'unattended'` one outright, so a
 * default-on Amber would only trade the calm notice for a refusal.
 *
 * **The person's own choice wins with EVERY signer (Chad, 2026-12-21).** "Open my private
 * lists by themselves" (Settings › Account and key: "Open private lists without asking") is a switch, so an extension or a key this app
 * keeps can be turned off too: before, a stored `false` did nothing there. It is still
 * only these two lists; the wallet's gate above does not read it.
 */
export function listDecryptOnLoadOk(npub: string | null | undefined): boolean {
  return storage.listUnlock.chosen(npub) ?? listDecryptDefault();
}

/** What `listDecryptOnLoadOk` answers for the signer in use while nobody chose: on, but
 *  for Amber. The switch names this as its default. */
export function listDecryptDefault(): boolean {
  return unattendedDecryptOk() || storage.signer.get() === 'bunker';
}

// Deliberately NO getActiveLocal() accessor, unlike getActiveBunker, which
// hands out an adapter that talks to a signer living elsewhere; a LocalSigner
// holds the raw key in-process. `private sk` is erased
// at runtime, so a general-purpose accessor for the instance is a standing
// offer of the secret key to anything that imports it — three lines below the
// comment explaining why activateLocalSigner publishes `nostrApi` and not the
// instance. loginWithLocalKey uses activateLocalSigner's own return value,
// which is scoped to that one call. Don't add one back, and don't add a
// key-export method either (one existed, had zero call sites, and was deleted).

// NIP-04 / NIP-44 capability accessors — see signer-shape comment at top
// of file. Both AmberSigner and the BunkerAdapter expose nip04 / nip44
// directly, so the optional chain works the same as for a NIP-07
// extension.

type Nip04Api = NonNullable<NonNullable<Window['nostr']>['nip04']>;
export type Nip44Api = NonNullable<NonNullable<Window['nostr']>['nip44']>;

export function getNip04(): Nip04Api | null {
  return activeNostr()?.nip04 ?? null;
}

// THROUGH `activeNostr`, NOT THE GLOBAL. These two are how the mute list, the
// favorites private half and the wallet backup reach a cipher, so a signer that
// could not be published to `window.nostr` — see `setWindowNostr` — would still
// be unreachable for every one of them if these read the global directly.
export function getNip44(): Nip44Api | null {
  return activeNostr()?.nip44 ?? null;
}

/**
 * How long a page-load read of a private list waits for this session's own signer
 * (a bunker restore that is still on the wire, a key that did not open). Mirrored as SIGNER_WAIT_MS in scripts/e2e-mutes.mjs.
 *
 * Long enough for a phone signer woken by a push (Clave measured at a few
 * seconds); shorter than `BUNKER_CALL_TIMEOUT_MS` (30 s), which is how
 * long a SILENT relay holds a restore. Nothing is on screen while the read
 * waits — this device's cached mutes keep filtering — so the cost of waiting is
 * only that a list another client changed shows its old private half a little
 * longer. Past the bound the read parks the half, says so calmly, and opens it
 * when the adapter installs (`hydrateMutes`).
 */
export const LIST_SIGNER_WAIT_MS = 20_000;

/**
 * Resolve once the session's signer can serve a cipher call: true at once when it
 * is there. A signer of this session's own that is missing (`ownSignerMissing`) is
 * waited for — true when it installs, false when a bunker's restore ends without
 * one (unreachable, refused) or `maxMs` passes first.
 *
 * Waits on the two observables, never on a timer loop: `subscribeSigner` fires
 * when an adapter installs, `subscribeBunkerRestore` when a restore settles.
 */
export function waitForListSigner(maxMs: number = LIST_SIGNER_WAIT_MS): Promise<boolean> {
  if (!ownSignerMissing()) return Promise.resolve(true);
  const bunker = storage.signer.get() === 'bunker';
  return new Promise<boolean>((resolve) => {
    let done = false;
    const stops: Array<() => void> = [];
    const finish = (v: boolean) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      for (const s of stops) s();
      resolve(v);
    };
    const timer = setTimeout(() => finish(false), maxMs);
    stops.push(subscribeSigner(() => { if (bunkerInstance || localInstance) finish(true); }));
    // Called at once with the current stage. A restore that is not running and
    // left no adapter has already given its answer, and it was no.
    if (bunker) stops.push(subscribeBunkerRestore((s) => {
      if (bunkerInstance) finish(true);
      else if (!s.restoring) finish(false);
    }));
    // `finish` may have run inside a subscribe call above, before its own
    // unsubscribe was in the list.
    if (done) for (const s of stops) s();
  });
}

export function requireNip44(): Nip44Api {
  const n44 = getNip44();
  if (!n44) {
    throw new Error(
      'Nostr signer does not expose NIP-44. Use Alby or nos2x with NIP-44 support.',
    );
  }
  return n44;
}

// NIP-44 decrypt calls go through the user's signer (extension, Amber,
// bunker). On iOS, the extension background service worker can be killed
// between the relay query and the decrypt call, leaving the promise pending
// forever. Cap every background decrypt so it rejects instead of hanging.
//
// This lives here rather than in a caller because it was duplicated verbatim —
// same body, same 10 s constant — in lib/nostr/wallet-backup.ts and
// lib/nostr/settings-backup.ts, which are the two background restore paths and
// so exactly the places a hang is invisible. Both already import from this
// module, so sharing it adds no import edge. Any new encrypted-to-self backup
// should use this rather than awaiting requireNip44().decrypt directly.
const NIP44_DECRYPT_TIMEOUT_MS = 10_000;

/**
 * Cap any signer decrypt so a signer that never answers rejects instead of
 * hanging.
 *
 * Exported because NIP-04 needs it too, and for the same measured reason: a
 * Safari extension's background is killed while a relay query is in flight, and
 * the decrypt issued after it comes back never settles. There is no rejection
 * to catch and no timeout of its own — the promise simply stays pending, which
 * silently wedges whatever awaited it. `hydrateMutes` is exactly that shape:
 * `fetchMutedPubkeys` awaits up to 4 s of relay time and then decrypts, and its
 * caller swallows failures with `.catch(() => {})`, so a hang there costs the
 * user their whole mute list with nothing on screen and nothing in the console.
 *
 * The bound is the same 10 s the NIP-44 path uses. A decrypt is local work in
 * every signer that answers at all; ten seconds is generous for the ones that
 * are merely slow and finite for the ones that are gone.
 */
export function withDecryptTimeout<T>(p: Promise<T>, what: string, ms: number = NIP44_DECRYPT_TIMEOUT_MS): Promise<T> {
  return Promise.race([
    p,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error(`${what} timed out`)), ms),
    ),
  ]);
}

/**
 * Why a decrypt is happening. REQUIRED, so a new caller has to decide rather
 * than inherit a permissive default.
 *
 *  - `'user-initiated'` — someone pressed something and is watching.
 *  - `'unattended'` — page-load hydration. Nobody asked for it and nobody is
 *    expecting a signer prompt.
 */
export type DecryptPurpose = 'user-initiated' | 'unattended';

/** Thrown instead of dispatching an unattended decrypt to an external signer. */
export class UnattendedDecryptRefused extends Error {
  constructor() {
    super('refusing to ask an external signer to decrypt without the user asking');
    this.name = 'UnattendedDecryptRefused';
  }
}

/**
 * NIP-44 decrypt with a timeout, and a refusal.
 *
 * **On Amber, an `'unattended'` decrypt is refused before it is dispatched, and
 * that is a privacy decision rather than a UX one.** Amber's approval sheet
 * renders the DECRYPTED PLAINTEXT so the user can see what they are approving.
 * That is reasonable of Amber. It is not reasonable of us to trigger it on
 * page load, because of what this app stores encrypted-to-self:
 *
 *   - `boostmebitch:wallet` is the Spark **seed phrase**. Observed on a Pixel 6:
 *     launching the app put twelve BIP-39 words full-screen and unmasked, before
 *     the user had touched anything.
 *   - `boostmebitch:wallet:nwc` is an NWC URI — a budgeted **spending
 *     credential**.
 *   - `boostmebitch:settings` is harmless in content, but still an uninvited
 *     trip to another app.
 *
 * A seed on screen at a moment the user did not choose is a shoulder, a
 * screenshot, or a screen recording away from being someone else's. The three
 * cold-start callers therefore do not ask at all on Amber (see
 * `doLoadProfile`); this refusal is the backstop that makes a FOURTH one, added
 * later by someone who never read this, fail loudly instead of quietly showing
 * a seed.
 *
 * **`'user-initiated'` is the escape hatch, and it has to reach here from the
 * CALL, never from the function.** `fetchEncryptedMnemonic` is used by both the
 * page-load restore and the wallet modal's "Restore from Nostr" button, so a
 * purpose hardcoded inside it is wrong for one of them — and the first version
 * of this guard hardcoded `'unattended'`, which refused the button too. The
 * user pressed it, was expecting the prompt, and got nothing. So every backup
 * reader takes `purpose` as a required argument and passes it straight down.
 *
 * Amber only, deliberately, and for the same reason
 * [`hydrateMutes`](./mutes-hydrator.ts) is: a NIP-07 extension and a bunker
 * answer inside the browser and the local signer is in-process, so none of them
 * render anything and refusing there would cost a fresh device its wallet for
 * nothing.
 */
export function decryptWithTimeout(
  pubkey: string,
  ciphertext: string,
  purpose: DecryptPurpose,
  opts: DecryptWaitOptions = {},
): Promise<string> {
  if (purpose === 'unattended' && isAmberActive()) {
    return Promise.reject(new UnattendedDecryptRefused());
  }
  return withDecryptTimeout(requireNip44().decrypt(pubkey, ciphertext), 'nip44 decrypt', decryptWaitMs(opts));
}

/**
 * NIP-04 decrypt with the same timeout and the same unattended-Amber refusal as
 * {@link decryptWithTimeout}.
 *
 * The mute list's NIP-04 half called `getNip04().decrypt` bare, so the refusal
 * above never saw it: with Amber and `list_unlock` set, a page load sent
 * `nip04_decrypt` out of the page uninvited — the request the comment in
 * `hydrateMutes` measured returning the user to the launcher, with the prompt
 * straight back on the next load — while a NIP-44 half of the same list was
 * refused. One rule for both ciphers.
 */
export function nip04DecryptWithTimeout(
  pubkey: string,
  ciphertext: string,
  purpose: DecryptPurpose,
  opts: DecryptWaitOptions = {},
): Promise<string> {
  if (purpose === 'unattended' && isAmberActive()) {
    return Promise.reject(new UnattendedDecryptRefused());
  }
  const api = getNip04();
  if (!api) return Promise.reject(new Error('This signer does not support NIP-04.'));
  return withDecryptTimeout(api.decrypt(pubkey, ciphertext), 'nip04 decrypt', decryptWaitMs(opts));
}

export interface DecryptWaitOptions {
  /**
   * On a NIP-46 bunker, wait as long as the bunker's own call does
   * (`BUNKER_CALL_TIMEOUT_MS`, 30 s) rather than the 10 s every other signer
   * gets. Opt-in per caller; the favorites half is the one that asks today.
   *
   * WHY. A phone signer set to approve each request (Clave without "always
   * allow") HOLDS the decrypt until its user taps, and answers on the same
   * request id afterwards. The 10 s race rejected first, so a person who
   * approved at second 12 read "⚠ Your signer couldn't open the private half"
   * over a list that had just opened — and the late answer was dropped. The
   * bunker adapter has no approval loop for a decrypt (lib/nostr/bunker.ts, the
   * block above `adaptToWindowNostr`'s cipher methods), so a longer outer cap
   * re-issues nothing: it only stops cutting short the one request in flight.
   * Every other signer keeps 10 s: a decrypt is local work there.
   */
  bunkerApproval?: boolean;
  /**
   * On Amber, wait as long as Amber's own request does (`AMBER_TIMEOUT_MS`). Each request is
   * a trip to another app and back, which a person seldom makes in 10 s; the answer that came
   * later was dropped, and the next change asked again. The app settings ask for it, and the
   * presses of the Spark backup switch.
   */
  amberTrip?: boolean;
}

/** The outer cap for one decrypt — see {@link DecryptWaitOptions}. */
export function decryptWaitMs(opts: DecryptWaitOptions = {}): number {
  if (opts.amberTrip && isAmberActive()) return AMBER_TIMEOUT_MS;
  return opts.bunkerApproval && bunkerInstance ? BUNKER_CALL_TIMEOUT_MS : NIP44_DECRYPT_TIMEOUT_MS;
}

