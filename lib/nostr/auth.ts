// NIP-07 sign-in. The window globals declared here cover both the Nostr
// signer and the WebLN provider (Lightning lib in @/lib/v4v/webln also uses
// it via this same module-level declaration).
//
// Amber (NIP-55, Android) is supported by polyfilling window.nostr with an
// AmberSigner instance — see lib/nostr/signer.ts and lib/nostr/amber.ts. The
// rest of the app reads window.nostr without caring which backend it is.

import { nip19, type Event, type EventTemplate } from 'nostr-tools';
import { getPublicKey } from 'nostr-tools/pure';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import {
  activateAmberSigner,
  activateBunkerSigner,
  activateLocalSigner,
  deactivateAmberSigner,
  deactivateBunkerSigner,
  revokeBunkerSession,
  deactivateLocalSigner,
  extensionNostr,
  ownSignerMissing,
  getActiveBunker,
  closeBunkerAdapter,
  closeStaleBunkerTransport,
} from './signer';
import { clearKey, onPageSeen, pageSeen, putKey, readKey } from './local-key-store';
import { sessionNow, tellSessionEnd, type SessionEnd } from './session-end';
import { clearBunkerSession, saveBunkerSession } from './bunker-keys';
import {
  bunkerBusy,
  bunkerRefusal,
  bunkerUriForRestore,
  clearBunkerStale,
  subscribeBunkerHealth,
  connectBunkerFromUri,
  discardPendingNostrConnect,
  isRemoteSignerError,
  logSigner,
  markBunkerStale,
  pingBunkerAdapter,
  restoreBunkerFromStorage,
  setBunkerRestorePhase,
  startNostrConnect,
  type BunkerAdapter,
  type StoredBunker,
} from './bunker';
import { restoreRefusal } from './nip46-errors';
import { storage } from '../storage';
import type { ProfileMetadata } from './profile-metadata';
import { signerEndLine, signerLocalLine, signerRestoreLine, type SignerEndWay, type SignerVia } from './signer-log';

declare global {
  interface Window {
    nostr?: {
      getPublicKey: () => Promise<string>;
      signEvent: (e: EventTemplate) => Promise<Event>;
      nip04?: {
        encrypt: (pubkey: string, plaintext: string) => Promise<string>;
        decrypt: (pubkey: string, ciphertext: string) => Promise<string>;
      };
      // NIP-44 v2. Used to encrypt-to-self the Spark wallet mnemonic for the
      // Nostr-hosted backup in lib/nostr/wallet-backup.ts.
      nip44?: {
        encrypt: (pubkey: string, plaintext: string) => Promise<string>;
        decrypt: (pubkey: string, ciphertext: string) => Promise<string>;
      };
    };
    webln?: {
      enable: () => Promise<void>;
      sendPayment: (invoice: string) => Promise<{ preimage: string }>;
      keysend?: (args: {
        destination: string;
        amount: number;
        customRecords?: Record<string, string>;
      }) => Promise<{ preimage: string }>;
      lnurl?: (lnurl: string) => Promise<any>;
    };
  }
}

export interface NostrIdentity {
  pubkey: string;        // hex
  npub: string;          // bech32
  profile?: ProfileMetadata;
  writeRelays?: string[]; // from NIP-65 kind:10002 (write or unmarked entries)
}

export async function loginWithExtension(): Promise<NostrIdentity> {
  const ext = extensionNostr();
  if (!ext) {
    throw new Error(
      'No Nostr signer found. Install Alby, nos2x, or another NIP-07 extension.',
    );
  }
  const pubkey = await ext.getPublicKey();
  discardPendingNostrConnect();
  return { pubkey, npub: nip19.npubEncode(pubkey) };
}

/**
 * Sign in via the Amber Android signer (NIP-55). Installs an AmberSigner as
 * window.nostr so subsequent signEvent / nip04 / nip44 calls route through
 * the same `nostrsigner:` deep-link flow; the original window.nostr (a
 * NIP-07 extension, if any) is restored on sign-out.
 *
 * The first call opens an Amber popup tab to fetch the pubkey. Subsequent
 * page loads can call `restoreAmberSigner` instead — synchronous, no popup.
 */
export async function loginWithAmber(): Promise<NostrIdentity> {
  const signer = activateAmberSigner();
  try {
    const pubkey = await signer.getPublicKey();
    discardPendingNostrConnect();
    return { pubkey, npub: nip19.npubEncode(pubkey) };
  } catch (e) {
    // Roll back the polyfill if Amber rejected/timed out — otherwise we'd
    // leave window.nostr pointing at an Amber instance the user never agreed
    // to, and the next signEvent would silently re-prompt them through Amber.
    deactivateAmberSigner();
    throw e;
  }
}

/**
 * Reinstall the AmberSigner polyfill on page load when the user previously
 * signed in with Amber. Synchronous — does NOT call Amber. The cached pubkey
 * lets the signer answer getPublicKey() without a popup, mirroring how
 * NIP-07 extensions hold the pubkey in memory.
 */
export function restoreAmberSigner(pubkey: string) {
  activateAmberSigner(pubkey);
}

/** Drop the Amber polyfill, restoring the underlying window.nostr (if any). */
export function clearAmberSigner() {
  deactivateAmberSigner();
}

/**
 * Sign in via a NIP-46 bunker URI (paste flow). The user has copied a
 * `bunker://…` URI (or a NIP-05 like `name@example.com`) from their
 * remote signer; we generate a fresh client secret, connect, and install
 * the adapter as window.nostr.
 *
 * `onAuthUrl` fires when the bunker requires the user to open a URL to
 * approve the connection (e.g. nsec.app's first-time flow). Surface that
 * URL in the UI so the user can complete it.
 *
 * A LATE APPROVAL MUST NOT TAKE THE PAGE FROM WHOEVER HAS IT BY THEN. The signer has 90 s,
 * and in that time the person can leave this sign-in (`left`) or sign in another way. The
 * adapter was then stored and installed all the same: the page was signed in as the link's
 * account with the other account's wallet and favorites still in it (review of #1101).
 * Checked HERE, before `finalizeBunkerLogin`, because that one writes. `sessionNow` is the
 * reopen's own guard (`restoreBunkerSigner`). No logout: the signer keeps its row, and the
 * next Connect asks with a new client key.
 */
export async function loginWithBunker(
  input: string,
  onAuthUrl?: (url: string) => void,
  left?: AbortSignal,
): Promise<NostrIdentity> {
  const startedIn = sessionNow();
  const adapter = await connectBunkerFromUri(input, onAuthUrl, left);
  if (left?.aborted || sessionNow() !== startedIn) {
    closeBunkerAdapter(adapter);
    throw new Error('Your sign-in changed while this link was waiting. Tap Connect to use the link.');
  }
  return finalizeBunkerLogin(adapter);
}

/**
 * Sign in via a NIP-46 nostrconnect:// URI (generate flow). Returns the
 * URI immediately for the caller to display, plus a `ready` promise that
 * resolves to a `NostrIdentity` once the signer connects back. Caller is
 * responsible for showing the URI to the user (paste / QR / copy) until
 * the promise settles.
 *
 * `abandon` is passed straight through from `startNostrConnect` rather than
 * wrapped: a caller that opens a second listener on this pairing has to be able
 * to close the first, and this is the only layer between it and the UI.
 */
export function loginWithNostrConnect(
  onAuthUrl?: (url: string) => void,
): { uri: string; ready: Promise<NostrIdentity>; abandon: () => void } {
  const { uri, ready: adapterReady, abandon } = startNostrConnect(onAuthUrl);
  const ready = adapterReady.then((adapter) => finalizeBunkerLogin(adapter));
  // Same reason as `startNostrConnect`'s own: `.then` makes a NEW promise, and
  // an abandoned attempt rejecting it with nobody attached is an unhandled
  // rejection for a routine event.
  ready.catch(() => { /* the caller's own handler reports what matters */ });
  return { uri, ready, abandon };
}

function finalizeBunkerLogin(adapter: BunkerAdapter): NostrIdentity {
  // The adapter's `uri` is whatever we connected with (bunker:// or
  // nostrconnect://). For restore-on-reload we need a bunker:// pointer,
  // so build one from the underlying signer's BunkerPointer if needed.
  const persistUri = bunkerUriForRestore(adapter);
  const sessionSaved = saveBunkerSession(persistUri, adapter.clientSkHex, adapter.pubkey);
  activateBunkerSigner(adapter);
  if (adapter.uri.startsWith('nostrconnect://')) {
    // THE PAIRING IS DROPPED ONLY ONCE THE SESSION'S KEY IS ON DISK. The two
    // live in different stores since #919: the pairing record is cleared from
    // localStorage at once, the session key is sealed in IndexedDB later. A
    // page that dies between them (the ack landed as iOS reloaded it) kept
    // neither: no session to restore and no pairing to resume, though the
    // signer had approved. Kept until the write settles, the next load resumes
    // the pairing and the signer's re-ack signs the user in. Only THIS
    // pairing's record: a newer one started meanwhile is not ours to drop.
    const pairedUri = adapter.uri;
    void sessionSaved.finally(() => {
      if (storage.ncPending.get()?.uri === pairedUri) discardPendingNostrConnect();
    });
  } else {
    // A paste sign-in leaves a parked nostrconnect pairing behind.
    discardPendingNostrConnect();
  }
  return {
    pubkey: adapter.pubkey,
    npub: nip19.npubEncode(adapter.pubkey),
  };
}

/**
 * The three outcomes of a bunker restore, and **they are three because the
 * caller has to act differently on each.** This used to be a `boolean`, and
 * collapsing the last two is what made a dropped network connection sign the
 * user out of Nostr *and* disconnect their wallet.
 *
 * `no-session` is a PROVEN fact about storage: no pointer, a pointer that does not
 * parse, or a client key that is gone for good (`way`; ./session-end.ts). It ends
 * the session, through `endSession`. `locked`: the client key did not open on this
 * load (a phone that is locked, a slow disk), or the proof was found on a page that
 * nobody sees. It keeps everything, as `unreachable` does, and the revive reads
 * again when the person opens the app. `unreachable` is a fact about the transport: the pointer is
 * intact and the signer did not answer within `BUNKER_CALL_TIMEOUT_MS`.
 * A phone that suspends a WebSocket produces the second one every time, and
 * `abandonRestoredSession` — the only thing the old `false` could lead to —
 * clears `bmb:npub`, `bmb:signer`, the NWC URI *and* `storage.bunker`. Losing
 * the pointer is the part that has no way back: the account menu's Reconnect
 * button calls this function, and it needs the pointer that was just deleted,
 * so the user has to pair Clave from scratch. `clearBunkerSigner` is called
 * without `revoke` there, so the signer keeps its half of the dead pairing —
 * and Clave caps a user at five. Every network drop burned a slot.
 *
 * The two cannot be told apart downstream, which is why the discrimination is
 * here: `restoreBunkerFromStorage` returns `gone` for the storage fact and
 * THROWS for the transport one. That is safe to lean on because a stored
 * pointer is always `bunker://` (`bunkerUriForRestore`), and nostr-tools'
 * `parseBunkerInput` parses that form with a regex and no network — so an
 * offline device cannot manufacture a `no-session`.
 *
 * Marking the transport case stale here rather than at the call site keeps the
 * two reconnect paths (page load, and the account menu's button) in step, and
 * satisfies CLAUDE.md's rule that a guard which withholds must say so: the flag
 * is what renders `<BunkerHealthBanner>`.
 *
 * Async — it has to reconnect the NIP-46 transport. The fast-path useEffect
 * kicks it off in the background; signing operations that arrive before it
 * resolves will throw, but nothing signs unprompted right after page load.
 */
export type BunkerRestoreResult =
  | { kind: 'ok' }
  | { kind: 'no-session'; way: SignerEndWay }
  | { kind: 'locked' }
  | { kind: 'unreachable' }
  /** The signer ANSWERED and the answer was no. `message` is its own words. */
  | { kind: 'refused'; message: string };

// The restore currently on the wire, and the pointer it is for. See
// `restoreBunkerSigner` — a second press must join this one, not race it.
let restoreInFlight: Promise<BunkerRestoreResult> | null = null;
let restoreInFlightUri: string | null = null;

/**
 * A REFUSAL IS NOT AN ABSENCE, and this function used to report one as the
 * other.
 *
 * `restoreBunkerFromStorage` throws for two completely different facts and this
 * caught both with a bare `catch`. One is a dead transport. The other is the
 * signer answering, over a link that demonstrably works, that it will not take
 * this client — and Clave has three of those on `connect` alone
 * (`Shared/LightSigner.swift`): *"Invalid or missing bunker secret"* and
 * *"Client not paired — send connect with valid bunker secret first"* when the
 * pairing is gone from its side, and *"Pairing limit reached"* at its cap of
 * five. None of them is approval-pending, so each propagates on the first
 * answer.
 *
 * Reported from an iPhone: RECONNECT rendered *"No answer from your signer.
 * Open it, then try again."* — both halves false, and the retry it asks for
 * cannot work, because the fix is to PAIR AGAIN (or free a slot in Clave), not
 * to open the app. `markBunkerStale()` compounded it by pointing the reconnect
 * banner at a link that was never down.
 *
 * This is CLAUDE.md's *"a bunker that answers with an error is not a bunker
 * that is gone"* reached one level up: `trackBunkerCall` already gets this
 * right and CLEARS the flag on a signer's answer, and this function then set it
 * again on the way out. `isRemoteSignerError` is the same discriminator, with
 * the same coupling to the exact `nostr-tools` 2.19.4 pin — the library rejects
 * with the signer's error STRING, unwrapped, and every other rejection on that
 * path is an `Error`.
 *
 * THE PROBE IS THE OTHER HALF, and it runs before anything is built. See
 * `pingBunkerAdapter`: a pong proves the link this session already holds is
 * alive, which the `bunkerStale` flag cannot — that flag is set by any local
 * throw, a timeout on a request the signer is holding open for the user
 * included. Without it the reconnect rebuilds a working transport, and on iOS
 * the rebuild competes with the sockets the old one still holds.
 *
 * IT SAYS SO WHILE IT RUNS, and the window it covers is the reason this stopped
 * being an implementation detail. `bunkerStale` is only set once this SETTLES,
 * so the interval before that showed nothing at all — and the two ways it can
 * fail are nothing like each other in length. No network at all rejects in
 * milliseconds: `s.connect()` publishes over `Promise.any(pool.publish(...))`
 * and every socket fails at once. A relay that CONNECTS and then answers
 * nothing costs the whole `BUNKER_CALL_TIMEOUT_MS` — 30 s during which the
 * app looks signed in, `window.nostr` is not installed, and anything the user
 * touches that signs fails with a generic error. `setBunkerRestorePhase`
 * publishes the progress state that `<BunkerRestoreNotice>` renders; see its
 * header in ./bunker.ts for why it is a fourth observable rather than a second
 * meaning for an existing one.
 *
 * CONCURRENT RESTORES ARE COALESCED, and that is a transport fact rather than a
 * tidy-up. Both entry points call this — the page-load effect in
 * <NostrAuth> and the account menu's RECONNECT button — and a user who presses
 * the button during that window used to start a SECOND handshake, with its
 * own pool and its own sockets, against the same relays the first one is still
 * holding. On iOS that is the WebKit 302561 hazard this file already documents
 * from the pairing side: the second socket to a host may never open at all, so
 * the press could make the wait worse rather than shorter. Joining the attempt
 * already running gives that press the honest answer instead — the same one the
 * page-load restore is about to get.
 */
export function restoreBunkerSigner(via: SignerVia = 'app'): Promise<BunkerRestoreResult> {
  // Keyed on the stored pointer, never on "a restore is running". A restore
  // still in flight for a pairing the user has since replaced is about a
  // different signer, and joining it would report the OLD pairing's answer
  // about the new one. `null` never shares: there is nothing stored to be the
  // same as, and that path returns `no-session` immediately anyway.
  const uri = storage.bunker.get()?.uri ?? null;
  if (restoreInFlight && uri !== null && uri === restoreInFlightUri) return restoreInFlight;
  // A caller that JOINS a running restore adds no line: the owner's `via` is
  // what started it.
  const p = runBunkerRestore(uri, via).finally(() => {
    // Only the OWNER clears. A restore superseded by one for a different
    // pointer must not take down the live one's progress state on its way out.
    if (restoreInFlight !== p) return;
    restoreInFlight = null;
    restoreInFlightUri = null;
    setBunkerRestorePhase(null);
  });
  restoreInFlight = p;
  restoreInFlightUri = uri;
  return p;
}

async function runBunkerRestore(storedUri: string | null, via: SignerVia): Promise<BunkerRestoreResult> {
  const startedIn = sessionNow();
  let startedAt = 0;
  // A live link at the start means this restore, if it does anything, REBUILDS
  // one (`signer.reconnect`); none means it builds the first (`signer.connect`).
  let hadLive = false;
  let r: BunkerRestoreResult;
  try {
    startedAt = Date.now();
    hadLive = getActiveBunker() !== null;
    r = await runBunkerRestoreSteps(storedUri, startedIn);
  } catch (e) {
    // A FAULT OF OURS IS NOT A FACT ABOUT THE SESSION. A throw from here signed the
    // person out (<NostrAuth> caught it with its teardown). It is a restore that did
    // not work: the banner says so and the ladder tries again.
    console.warn('[bunker] the restore failed:', (e as Error)?.message ?? 'unknown');
    logSigner(signerRestoreLine({ rebuilt: hadLive, via, kind: 'fault', ms: 0 }));
    markBunkerStale();
    return { kind: 'unreachable' };
  }
  // ONE line per restore, in fixed words (`signerRestoreLine`), and none for the
  // two that say nothing: a live link that answered its ping (every healthy wake
  // and every boost's link check — the 150-line ring is shared with playback),
  // and a `no-session` with nothing stored to connect to. A refusal's text
  // stays on screen; the line says only `refused`.
  if (!PONGS.has(r) && !(r.kind === 'no-session' && storedUri === null)) {
    logSigner(signerRestoreLine({ rebuilt: hadLive, via, kind: r.kind, ms: Date.now() - startedAt }));
  }
  // Only for the pointer it read: a pairing made meanwhile is another session.
  if (r.kind === 'no-session' && storage.signer.get() === 'bunker' && (storage.bunker.get()?.uri ?? null) === storedUri) {
    endSession({ via: 'bunker', way: r.way }, startedIn);
  }
  return r;
}

// The `ok` a live link's PONG produced, as opposed to one a rebuild produced.
const PONGS = new WeakSet<BunkerRestoreResult>();

async function runBunkerRestoreSteps(storedUri: string | null, startedIn: number): Promise<BunkerRestoreResult> {
  // The transport this session already has, if any. Null on a page-load
  // restore, which is the path with nothing to probe and nothing to close.
  const live = getActiveBunker();
  if (live) {
    // Still signable: the adapter stays installed while the probe runs, so a
    // surface reading this phase must not claim otherwise.
    setBunkerRestorePhase('probing');
    if (await pingBunkerAdapter(live)) {
      clearBunkerStale();
      const pong: BunkerRestoreResult = { kind: 'ok' };
      PONGS.add(pong);
      return pong;
    }
    // Proven dead: hand its sockets back BEFORE opening their replacement.
    closeStaleBunkerTransport();
  }

  // Announced only when there is something to connect TO. Without the guard a
  // signed-out load would raise and drop the progress state inside one tick,
  // and a surface that renders it would flicker for no wait at all.
  if (storedUri !== null) setBunkerRestorePhase('connecting');

  let stored: StoredBunker;
  try {
    stored = await restoreBunkerFromStorage();
  } catch (e) {
    // The signer answered. The link works, the pairing does not — say so in the
    // signer's own words. It still marks the session stale, because that flag
    // is the only thing keeping <BunkerHealthBanner> and its dot on screen and
    // a refusal is exactly as unusable as a dead link; `markBunkerStale` says
    // why at more length.
    //
    // A NON-EMPTY STRING, not merely "not an Error". `isRemoteSignerError` is
    // the repo's discriminator for "this came off the wire" and it is right —
    // but the branch below shows the value to a human, and a signer that put an
    // object in `error` would render as "[object Object]". Same guard
    // `isApprovalPending` applies for the same reason. Anything else falls
    // through to `unreachable`, which asks for a retry that costs nothing.
    //
    // AND NOT A "NOT YET". `withApprovalWait` throws the last answer when its
    // budget runs out, so a signer that kept saying "no permission" for 90 s
    // lands here as a string — and that is a second app holding the same key
    // (Amber) while the paired one (Clave) is asleep, not a refusal.
    // `restoreRefusal` (./nip46-errors.ts, `check:nip46error`) says which; read
    // as a refusal it told the user to pair again and stopped every revive.
    const message = isRemoteSignerError(e) ? restoreRefusal(e) : null;
    if (message) {
      markBunkerStale(message);
      return { kind: 'refused', message };
    }
    // The relay did not answer. The user asked for nothing and decided
    // nothing, so nothing they own is torn down — see `clearBunkerSigner`,
    // which already states this rule for the pairing and was not being
    // followed here.
    markBunkerStale();
    return { kind: 'unreachable' };
  }
  if (stored.kind === 'locked' || (stored.kind === 'gone' && !pageSeen())) {
    // Stale, so the account button and the menu say that nothing can be signed now.
    markBunkerStale();
    return { kind: 'locked' };
  }
  if (stored.kind === 'gone') return { kind: 'no-session', way: stored.way };
  // A restore can take 90 s. A sign-out or a sign-in made meanwhile owns this page now,
  // so the signer of the session before it must not be put over that one.
  if (sessionNow() !== startedIn) {
    closeBunkerAdapter(stored.adapter);
    return { kind: 'unreachable' };
  }
  activateBunkerSigner(stored.adapter);
  clearBunkerStale();
  return { kind: 'ok' };
}

/**
 * EVERY SIGN-OUT THAT NOBODY PRESSED COMES THROUGH HERE. Call it only with a proof
 * (./session-end.ts says what counts). `startedIn` is the session that the proof is
 * about (`sessionNow()` when the read began). One line in the bug report's log, in
 * fixed words, says which way it was; <NostrAuth> tears the session down. False when
 * nothing ended (`tellSessionEnd`).
 */
export function endSession(end: SessionEnd, startedIn: number = sessionNow()): boolean {
  const ended = tellSessionEnd(end, startedIn);
  if (ended) logSigner(signerEndLine(end));
  return ended;
}

/**
 * The shortest gap between two automatic revives. It bounds what a user flipping
 * between apps can cost the relays, and nothing else — a revive that finds a
 * healthy link is one `ping` round trip, and one that finds a dead one is doing
 * the work the user would otherwise do by hand.
 *
 * Short enough that the return that matters is never the one skipped: every
 * report of this begins with the app having been away long enough for the OS to
 * suspend its socket, which is far more than half a minute.
 */
const BUNKER_REVIVE_MIN_GAP_MS = 30_000;

/**
 * THE LADDER THAT COVERS A COLD START, which is the only kind of start the
 * Android app has. `docs/android.md` row 7: *"Every launch is a full network
 * page load."* So the page-load restore fires at t=0 of a process the OS has
 * just created, against a radio that may not be up — and `s.connect()`
 * publishes over `Promise.any(pool.publish(...))`, so with no network every
 * socket fails at once and `unreachable` comes back in MILLISECONDS. The banner
 * is then on screen before the first frame, about a signer nobody managed to
 * ask, and nothing in this app ever tried again.
 *
 * Dense first, then wide, for the same reason as `BUNKER_APPROVAL_GAPS_MS`: the
 * case this is for resolves in the first few seconds, and anything past that is
 * a different fault being given one last chance rather than a race being waited
 * out.
 */
const BUNKER_RETRY_GAPS_MS = [2_000, 8_000, 20_000];

/**
 * A FAILURE SLOWER THAN THIS IS NOT THE ONE THE LADDER CAN FIX, and the
 * distinction is what stops this becoming a reconnect storm.
 *
 * The two ways a restore fails are nothing like each other in length, and
 * `docs/signers.md` measures both. No network rejects in milliseconds — nothing
 * was reached, which is exactly what a cold launch looks like for its first
 * second or two, and exactly what comes back on its own. A relay that CONNECTS
 * and then answers nothing costs the whole 30 s `BUNKER_CALL_TIMEOUT_MS`;
 * repeating that spends another 30 s on the same silence and opens another
 * socket to a host that already has one (WebKit 302561, and Alby's relay
 * rate-limits connections OPENED — 28 dials in 83 s earned a 10-minute 429).
 *
 * So a slow failure ends the ladder and leaves the banner, which is the honest
 * answer for it.
 */
const BUNKER_SLOW_ATTEMPT_MS = 20_000;

let reviveLastAt = 0;
// The pointer a `refused` answer was about. A refusal is the signer saying this
// client is not paired any more, so no amount of probing fixes it and every
// retry is a request at a signer that has already answered — see the guard in
// `maybeReviveBunker`. Keyed on the URI rather than a bare flag so that pairing
// again clears it by construction.
let reviveRefusedFor: string | null = null;
let reviveStop: (() => void) | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
// How far up `BUNKER_RETRY_GAPS_MS` this stale episode has climbed. Reset when
// the transport comes back, and when the user returns to the app — a fresh
// visit gets a fresh budget, because the thing that changed is the one the
// ladder cannot see.
let retryStep = 0;

function cancelBunkerRetry(): void {
  if (retryTimer === null) return;
  clearTimeout(retryTimer);
  retryTimer = null;
}

/**
 * Schedule the next rung, if there is one. One pending timer at a time — the
 * health subscription and a failed attempt can both ask, and two ladders on one
 * episode would double every gap's worth of relay dials.
 */
function armBunkerRetry(): void {
  if (retryTimer !== null) return;
  if (retryStep >= BUNKER_RETRY_GAPS_MS.length) return;
  if (storage.signer.get() !== 'bunker') return;
  const gap = BUNKER_RETRY_GAPS_MS[retryStep];
  retryStep += 1;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    // NOT throttled: the ladder's own schedule is the throttle, and the wake
    // gap exists to bound app-flipping rather than to pace this.
    void maybeReviveBunker({ throttled: false });
  }, gap);
}

/**
 * BRING THE SIGNER'S TRANSPORT BACK WHEN THE APP COMES BACK, because nothing
 * else in this app does and the user was doing it by hand.
 *
 * Reported as *"I have to reconnect Amber every time I use the app"*. A NIP-46
 * signer — Amber in bunker mode, Clave, Primal, nsec.app — talks over a
 * WebSocket this page holds, and both mobile OSes suspend that socket whenever
 * the browser is backgrounded. Backgrounding is not an edge case here: approving
 * anything in the signer app IS leaving the browser, and so is every launch of a
 * PWA that was left open. So the session comes back with a dead subscription,
 * `trackBunkerCall` marks it stale at the next thing that signs, and the user
 * meets <BunkerHealthBanner> and presses RECONNECT — which calls
 * `restoreBunkerSigner`, the same function this one calls, at the same moment
 * this one could have.
 *
 * Every other socket-backed surface in this app already re-polls on
 * `visibilitychange`/`focus` — the player, live chat, live value, the wallet
 * balance, live status. The signer transport, whose death is the one that stops
 * the whole app being able to act, was the one that did not.
 *
 * IT PROBES BEFORE IT REBUILDS, and that is inherited rather than re-derived:
 * `runBunkerRestore` pings the live adapter first and only rebuilds on silence.
 * A pong costs no approval prompt and no tap (Clave auto-allows `ping`), so the
 * common case — the socket survived — is one relay round trip and no UI at all.
 * `<BunkerRestoreNotice>` stays silent for the first five seconds, so a healthy
 * revive is invisible.
 *
 * FOUR GUARDS, and the first is the one that could cost money.
 *
 *  - **Never while the session is busy.** A failed probe closes the transport,
 *    taking a pending `sign_event` with it — and `publishBoostNote` signs after
 *    the sats have moved. `bunkerBusy()` covers both the request on the wire and
 *    the gap between `withApprovalWait`'s re-issues, which is exactly when the
 *    user is standing at the signer having just come back from approving.
 *  - **Never after a refusal**, for this pointer. `refused` means the signer
 *    answered that the pairing is gone; only pairing again helps, and retrying
 *    on every foreground return is a request at a signer that has already said
 *    no. The banner carries its words, so the state is on screen either way.
 *  - **Never while one is already running.** `restoreBunkerSigner` coalesces on
 *    the stored pointer, so this is belt to that braces — but it also keeps the
 *    throttle honest, since a restore that outlives the gap must not be followed
 *    by a second one the moment it ends.
 *  - **Never while hidden.** `focus` and `online` can both fire for a document
 *    the user is not looking at.
 *
 * `online` is listened for beside the two foreground signals because the case it
 * covers is the same one with the tab never having left: the radio came back,
 * and the socket that died with it will not return on its own.
 *
 * A WAKE SIGNAL IS NOT ENOUGH ON ANDROID, which is the half this function
 * learned second. `docs/android.md` row 7: the Zapstore app is a TWA, and
 * **every launch of it is a full network page load**. So the case that produced
 * the report is not a tab coming back at all — it is a cold start, where the
 * page-load restore is the FIRST thing to touch the network in a process the OS
 * created moments ago, and `visibilitychange` never fires because the document
 * has been visible since it existed. A failure there used to be final. The
 * health subscription below arms `BUNKER_RETRY_GAPS_MS` on the transition to
 * stale, so a restore that lost the race to the radio is retried two seconds
 * later instead of waiting for a finger.
 *
 * Returns its own teardown. Idempotent — a second call replaces the first rather
 * than stacking listeners, which matters because React remounts this in dev on
 * every save.
 */
export function startBunkerRevive(): () => void {
  if (typeof window === 'undefined') return () => {};
  reviveStop?.();

  const onWake = () => {
    // A FRESH VISIT GETS A FRESH BUDGET. The ladder gives up after three rungs
    // because a fault that survives them is not the cold-start race — but the
    // user coming back is new information it could not have had, and it is also
    // the exact moment they would otherwise press RECONNECT.
    retryStep = 0;
    void maybeReviveBunker({ throttled: true });
  };
  document.addEventListener('visibilitychange', onWake);
  window.addEventListener('focus', onWake);
  window.addEventListener('online', onWake);

  // THE COLD-START ARM, and it is a subscription rather than a call because the
  // restore it is about has already been started by <NostrAuth> and this module
  // has no handle on it. `subscribeBunkerHealth` fires on subscribe with the
  // current value, so a session that mounts this while already stale is armed
  // too. `setBunkerStale` only notifies on a CHANGE, so a failed rung cannot
  // arm a second ladder through here; the rung re-arms itself deliberately.
  //
  // It deliberately covers `markBunkerStale` from a mid-session call failure as
  // well as from a restore. `trackBunkerCall` already pings before it accuses,
  // so reaching that flag means the probe went unanswered too — a transport
  // worth rebuilding, by the same test the reconnect button applies.
  const unsubscribeHealth = subscribeBunkerHealth((stale) => {
    if (!stale) { cancelBunkerRetry(); retryStep = 0; return; }
    // A refusal sets this flag too, and it is the one fault no retry can touch.
    if (bunkerRefusal() !== null) { cancelBunkerRetry(); return; }
    armBunkerRetry();
  });

  const stop = () => {
    document.removeEventListener('visibilitychange', onWake);
    window.removeEventListener('focus', onWake);
    window.removeEventListener('online', onWake);
    unsubscribeHealth();
    cancelBunkerRetry();
    if (reviveStop === stop) reviveStop = null;
  };
  reviveStop = stop;
  return stop;
}

/**
 * Is the missing signer of this session ON ITS WAY: does a restore run, or is its next try
 * planned? False: nothing here brings it by itself (no signer at all, one that said no, a ladder
 * that is over), and a press has nothing to wait for (`lateSigner`, ./publish.ts).
 *
 * Ask it in a task of its own, never inside the callback of an observable. A rung that failed
 * plans the next one some microtasks after it settled, and in between this says false.
 */
export function signerOnItsWay(): boolean {
  if (!ownSignerMissing()) return false;
  if (storage.signer.get() === 'local') return localKeyOnItsWay();
  return restoreInFlight !== null || retryTimer !== null;
}

async function maybeReviveBunker({ throttled }: { throttled: boolean }): Promise<void> {
  if (typeof document === 'undefined' || document.visibilityState !== 'visible') return;
  if (storage.signer.get() !== 'bunker') return;
  // No pointer is a session that can never work: `restoreBunkerSigner` ends it, and
  // says so. A page load on a hidden page left that to this return (issue #1077).
  const uri = storage.bunker.get()?.uri ?? null;
  if (uri && reviveRefusedFor === uri) return;
  // Offline is known, not guessed: skip rather than spend a 30 s connect on a
  // radio that is down. `navigator.onLine === true` says nothing, so only the
  // explicit false is acted on.
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
  if (bunkerBusy()) {
    // A RUNG THAT LANDS ON A BUSY SESSION IS NOT SPENT — it waits its turn.
    // Returning here used to END the ladder: nothing armed it again, because
    // the health subscription that arms it fires only on a CHANGE of the flag,
    // and the flag was already up. So a dot raised while any request was in
    // flight — the commonest case, since a failed request is what raises it
    // and the next one is often already queued behind it — stayed up until a
    // foreground return or a press. Reported as "the red reconnect thing pops
    // up with Clave a lot … usually I click that and it reconnects".
    //
    // Same rung again, not the next: the step counts attempts at the LINK, and
    // a skip made none. A wake (`throttled`) is not re-armed — it is not part
    // of the ladder, and the next wake will come on its own.
    if (!throttled) {
      retryStep = Math.max(0, retryStep - 1);
      armBunkerRetry();
    }
    return;
  }
  // JOIN A RESTORE ALREADY RUNNING, never skip past it — and the case that made
  // this an `await` rather than a `return` is the one the whole feature is
  // about. The user presses RECONNECT, walks to their signer, opens it, and
  // comes back: the press is still on the wire (a silent relay holds it for
  // BUNKER_CALL_TIMEOUT_MS), so the foreground return finds one in flight.
  // Returning there leaves the failure it is about to report with nothing
  // behind it, which is the state they would then have to press through again.
  // Arming the ladder off its ANSWER means the retry lands seconds after it
  // settles, with the signer now awake.
  const running = restoreInFlight;
  if (running) {
    const joined = await running.catch(() => null);
    if (joined?.kind === 'ok' || joined?.kind === 'no-session') return;
    if (joined?.kind === 'refused') { reviveRefusedFor = uri; cancelBunkerRetry(); return; }
    armBunkerRetry();
    return;
  }
  if (throttled && Date.now() - reviveLastAt < BUNKER_REVIVE_MIN_GAP_MS) return;
  const startedAt = Date.now();
  reviveLastAt = startedAt;
  let kind: BunkerRestoreResult['kind'] | null = null;
  try {
    kind = (await restoreBunkerSigner(throttled ? 'wake' : 'ladder')).kind;
  } catch {
    // `restoreBunkerSigner` reports through `bunkerStale`; a revive nobody asked
    // for has nothing else to say. It stays `null`, which the ladder reads as a
    // failure of unknown shape and treats exactly like `unreachable`.
  }
  // Stamped again on the way out so the wake gap runs from the END of a restore
  // that outlived it, not from its start.
  reviveLastAt = Date.now();

  if (kind === 'refused') { reviveRefusedFor = uri; cancelBunkerRetry(); return; }
  reviveRefusedFor = null;
  // `ok` and `no-session` both end the ladder, for opposite reasons: one has
  // nothing left to fix, the other has nothing left to fix it with. The health
  // subscription resets the step count on `ok`.
  if (kind === 'ok' || kind === 'no-session') return;
  // Unreachable. Climb only while the failure is the FAST kind — see
  // BUNKER_SLOW_ATTEMPT_MS for why a slow one ends the ladder instead.
  if (Date.now() - startedAt <= BUNKER_SLOW_ATTEMPT_MS) armBunkerRetry();
  else cancelBunkerRetry();
}

/** What `checkSignerLink` found. `refused` carries the signer's own words. */
export type SignerCheck =
  | { kind: 'ok' }
  | { kind: 'unreachable' }
  /** This device did not open the key: nobody asked a signer. */
  | { kind: 'locked' }
  /** Nobody is signed in any more: the session ended while the caller's window was open. */
  | { kind: 'ended' }
  | { kind: 'refused'; message: string };

/**
 * "Can the user's signer answer right now?" — asked BEFORE a boost signs, and
 * the answer is what decides whether the signature is attempted at all.
 *
 * Reported from an iPhone on Clave: a boost paid, its note never reached Nostr,
 * and RECONNECT in the account menu then worked first time. The shape is the
 * one docs/signers.md keeps meeting from different sides: a PUBLISH can still
 * get out after the page has lost the subscription its answer arrives on. In
 * the pinned nostr-tools 2.19.4 the pool forgets a relay whose socket closed
 * and `publish` dials it afresh, while `BunkerSigner.sendRequest` subscribes
 * again only once EVERY relay's subscription has closed — so one dropped relay
 * of the two leaves a new socket that carries the request out and has no
 * subscription on it, and a suspended socket that fires no close event at all
 * leaves the other one deaf. The request reached Clave, Clave signed it, and
 * the answer had nowhere to land. A boost signs twice after the sats move
 * (the summary receipt's kind:9734, then the kind:1), and each one sat out
 * `BUNKER_CALL_TIMEOUT_MS` plus a ping before failing. The note was gone, and
 * the modal had closed 1.5 s after the payment, so nothing on screen said so.
 *
 * THE CHECK IS THE RECONNECT BUTTON'S OWN FUNCTION, run at the moment the
 * button would have been needed. `restoreBunkerSigner` pings the live adapter
 * first — Clave auto-allows `ping`, so a healthy link costs one round trip and
 * no prompt — and rebuilds only on silence. The rebuild is the thing the user
 * did by hand and which worked.
 *
 * Callers START it at the tap and await it after the payment, so on a healthy
 * link it has finished before the wallet has, and on a dead one the 10 s probe
 * runs while the sats move instead of after. No payment rail touches the
 * signer (lib/v4v/boost.ts imports nothing from lib/nostr), so the rebuild's
 * `closeStaleBunkerTransport` cannot take a payment down with it. A session PROVEN
 * dead by the check is the one exception: `abandonRestoredSession` disconnects its
 * wallet, so a leg that had not started is not sent, and one that waits for its
 * answer reads "unconfirmed", which no RETRY pays again.
 *
 * `ok` FOR EVERYTHING THAT IS NOT A BUNKER. An extension, Amber over NIP-55
 * and a local key sign in-process or by intent; there is no link to probe, and
 * their own failures still report through the signature as they always did. The
 * one exception is a local key that this device did not open: `locked`.
 *
 * `ended` WHEN THE SESSION IS GONE, found by this check or before it (RETRY NOTE). The
 * caller still holds the account it started with, and what signs in the page now is not
 * that account's signer. Callers ask only for a signed-in person.
 *
 * `ok` WHILE THE SESSION IS BUSY, unprobed — the revive's first guard, for the
 * revive's reason: a failed probe closes the transport and every request
 * pending on it, and a pending one may be an earlier boost's note waiting on
 * the user's approval. Answering `ok` there is the behaviour before this
 * existed, which is the safe direction: the signature is attempted and reports
 * its own failure.
 *
 * `join`: a restore that is running makes the session busy too, with its own `connect`, and
 * until that ends the closed adapter is the installed one. A caller that can wait, and whose
 * failed request counts against the signer (lib/now-sync-run.ts), waits for that restore.
 */
export async function checkSignerLink({ join = false } = {}): Promise<SignerCheck> {
  if (!storage.npub.get()) return { kind: 'ended' };
  if (storage.signer.get() !== 'bunker') return { kind: ownSignerMissing() ? 'locked' : 'ok' };
  // A 'bunker' session with no stored pointer has nothing to rebuild FROM, and
  // `restoreBunkerSigner` would answer `no-session` — a storage fact, not a
  // link fact. The signature reports whatever is wrong there.
  if (!storage.bunker.get()?.uri) return { kind: 'ok' };
  const joins = join && restoreInFlight !== null && restoreInFlightUri === storage.bunker.get()?.uri;
  if (bunkerBusy() && !joins) return { kind: 'ok' };
  let r: BunkerRestoreResult;
  try {
    r = await restoreBunkerSigner('check');
  } catch {
    return { kind: 'unreachable' };
  }
  if (r.kind === 'refused') return r;
  if (r.kind === 'unreachable' || r.kind === 'locked') return { kind: r.kind };
  return { kind: r.kind === 'no-session' ? 'ended' : 'ok' };
}

/**
 * Drop the bunker polyfill + persisted session, restoring the underlying
 * window.nostr (if any).
 *
 * `revoke` also tells the SIGNER to forget this client, and the two callers want
 * opposite things. A deliberate sign-out should remove the connection at both
 * ends — a NIP-46 pairing is state on the signer's side that closing our socket
 * does not touch, and **Clave caps a user at five connections**, so dead entries
 * from old sessions are a real cost the user can only clear by hand in another
 * app. A session that THE APP ended is the opposite case: the user asked for
 * nothing, and a revoke cannot be taken back. So it is opt-in, and
 * `abandonRestoredSession` does not opt in.
 *
 * Still synchronous. `revokeBunkerSession` detaches the adapter immediately and
 * lets the round trip finish on its own — see its header.
 */
export function clearBunkerSigner({ revoke = false }: { revoke?: boolean } = {}) {
  // `revoke` is the explicit sign-out and nothing else, so only it discards a
  // parked pairing. The abandon path must not: it runs on a page load that may
  // be the very reload a nostrconnect pairing has to survive.
  if (revoke) { revokeBunkerSession(); discardPendingNostrConnect(); }
  else deactivateBunkerSigner();
  clearBunkerSession();
  // THE HEALTH FLAG GOES WITH THE SESSION IT DESCRIBES. It is module state, and
  // `<AccountMenu>` renders "Signer disconnected" (and the signer's quoted
  // refusal) off it alone, so a flag left up here outlived the sign-out and sat
  // on the NEXT session — an extension or Google sign-in showing a bunker's
  // fault, with a RECONNECT that had no pointer left to use (full-code review
  // 2026-11-19). Safe on the abandon path too: that one signs out, and only a
  // `no-session` restore reaches it, which never set the flag.
  clearBunkerStale();
}

/**
 * Sign in with a key this app holds itself (the Google-onboarding path — see
 * components/nostr-auth/google-auth-panel.tsx). Installs the LocalSigner
 * polyfill and persists the key behind a non-extractable CryptoKey.
 *
 * The multi-step Google UX (PIN entry, account picker) deliberately stays in
 * the component; this is the thin part, mirroring finalizeBunkerLogin.
 */
export async function loginWithLocalKey(skHex: string): Promise<NostrIdentity> {
  const signer = activateLocalSigner(skHex);
  try {
    await putKey(skHex);
    const pubkey = await signer.getPublicKey();
    discardPendingNostrConnect();
    return { pubkey, npub: nip19.npubEncode(pubkey) };
  } catch (e) {
    // Roll the polyfill back rather than leaving window.nostr pointing at a
    // signer whose key we failed to persist.
    deactivateLocalSigner();
    throw e;
  }
}

/**
 * Turn what the user pasted into a secret key, or throw a message the screen
 * can show. Only the `nsec1…` form is accepted: a 64-character hex string is
 * as often a PUBLIC key, and signing in as a key nobody holds is a silent dead
 * end. The thrown messages never contain the input — `nip19.decode`'s own
 * errors quote the string they failed on, so they are replaced, never passed on.
 */
export function nsecToHex(input: string): string {
  const v = input.trim().replace(/^nostr:/i, '').toLowerCase();
  if (v.startsWith('npub1')) {
    throw new Error('That is your public key (npub). Paste your private key: it starts with nsec1.');
  }
  if (v.startsWith('ncryptsec1')) {
    throw new Error('That key is encrypted (ncryptsec). Paste the plain key that starts with nsec1.');
  }
  if (!v.startsWith('nsec1')) {
    throw new Error('A private key starts with nsec1.');
  }
  let decoded: ReturnType<typeof nip19.decode>;
  try {
    decoded = nip19.decode(v);
  } catch {
    throw new Error('That nsec is not complete or has a typing error. Copy it again.');
  }
  if (decoded.type !== 'nsec') throw new Error('A private key starts with nsec1.');
  return bytesToHex(decoded.data);
}

/**
 * Sign in with a pasted nsec — the iOS app's own key, because Google is off
 * there and a remote signer costs a relay round trip per signature. The key
 * goes the Google path's way from here: `loginWithLocalKey` keeps it behind a
 * non-extractable CryptoKey on this device. Nothing here touches the network.
 */
export async function loginWithNsec(input: string): Promise<NostrIdentity> {
  return loginWithLocalKey(nsecToHex(input));
}

type LocalRead = { kind: 'value'; sk: string } | { kind: 'gone'; way: SignerEndWay } | { kind: 'wait' } | { kind: 'moved' };

/** The key this app holds, for the account on this page. `gone` is proven. `moved`:
 *  another tab signed out or in meanwhile, so the key says nothing about this page. */
async function readLocalKey(npub: string): Promise<LocalRead> {
  try {
    const r = await readKey();
    if (storage.npub.get() !== npub || storage.signer.get() !== 'local') return { kind: 'moved' };
    if (r.kind === 'error') return { kind: 'wait' };
    if (r.kind !== 'value') return { kind: 'gone', way: r.kind === 'absent' ? 'nokey' : 'deadkey' };
    // The stored key must match the identity the rest of the app is about to
    // paint from `bmb:npub`. These CAN disagree: putKey swallows IndexedDB
    // failures, so signing in as B on a device that already held A's key can
    // leave A's ciphertext on disk while the session runs off the in-memory
    // copy. After a reload the app would then sign every event as A while the
    // header, favorites, mutes and wallet all say B — and the resulting
    // nip44 failures are swallowed by their callers, so nothing surfaces it.
    // Refusing here sends the user back through sign-in instead.
    if (nip19.npubEncode(getPublicKey(hexToBytes(r.value))) !== npub) {
      return pageSeen() ? { kind: 'gone', way: 'otherkey' } : { kind: 'wait' };
    }
    return { kind: 'value', sk: r.value };
  } catch {
    return { kind: 'wait' };
  }
}

// "The key of this account has not opened on this page." The account button and the
// menu say so: until it opens, nothing can be signed.
let localKeyWaiting = false;
const localWaitListeners = new Set<(waiting: boolean) => void>();
function setLocalKeyWaiting(v: boolean): void {
  if (localKeyWaiting === v) return;
  localKeyWaiting = v;
  for (const cb of [...localWaitListeners]) { try { cb(v); } catch { /* a listener's fault is its own */ } }
}
export function subscribeLocalKeyWait(cb: (waiting: boolean) => void): () => void {
  localWaitListeners.add(cb);
  cb(localKeyWaiting);
  return () => { localWaitListeners.delete(cb); };
}

const LOCAL_RETRY_GAPS_MS = [2_000, 8_000, 20_000];
let stopLocalRestore: (() => void) | null = null;
/** Does the read of the local key run, or is its next one planned? (`signerOnItsWay`) */
let localKeyOnItsWay = (): boolean => false;

/**
 * Reinstall the LocalSigner on page load. Async, unlike restoreAmberSigner —
 * the key has to come back out of IndexedDB and be decrypted. Modeled on the
 * bunker restore: signing calls that race ahead of it throw, but nothing signs
 * unprompted right after load.
 *
 * It ends the session only on a proof (`endSession`). A key that did not open
 * (a locked phone, a slow disk, a page that nobody sees) keeps the session, and the
 * read runs again: on a short ladder while the page is seen, and each time the
 * person comes back to it. `onLate` runs when such a later read brought the key.
 */
export function startLocalRestore(npub: string, onLate: () => void): void {
  stopLocalRestore?.();
  const startedIn = sessionNow();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let step = 0;
  let late = false;
  let reading = false;
  let stopped = false;
  const stop = () => {
    stopped = true;
    if (timer !== null) clearTimeout(timer);
    offSeen();
    setLocalKeyWaiting(false);
    if (stopLocalRestore === stop) stopLocalRestore = null;
  };
  const read = async () => {
    // Another session owns this page now: what was read is not about it, and its
    // signer must not be replaced by this one.
    if (sessionNow() !== startedIn) { stop(); return; }
    if (reading || stopped) return;
    reading = true;
    const r = await readLocalKey(npub);
    reading = false;
    if (stopped) return;
    if (sessionNow() !== startedIn || r.kind === 'moved') { stop(); return; }
    if (r.kind === 'value') {
      stop();
      activateLocalSigner(r.sk);
      if (late) { logSigner(signerLocalLine(true)); onLate(); }
    } else if (r.kind === 'gone') {
      // Nobody to end it (a route without <NostrAuth>): read again on the next return.
      if (endSession({ via: 'local', way: r.way }, startedIn)) stop();
    } else {
      if (!late) logSigner(signerLocalLine(false));
      late = true;
      setLocalKeyWaiting(true);
      if (pageSeen() && step < LOCAL_RETRY_GAPS_MS.length) timer = setTimeout(() => { timer = null; void read(); }, LOCAL_RETRY_GAPS_MS[step++]);
    }
  };
  const offSeen = onPageSeen(() => {
    if (timer !== null) { clearTimeout(timer); timer = null; }
    step = 0;
    void read();
  });
  stopLocalRestore = stop;
  localKeyOnItsWay = () => !stopped && (reading || timer !== null);
  void read();
}

/** Drop the local polyfill and wipe the stored key. */
export async function clearLocalSigner() {
  stopLocalRestore?.();
  deactivateLocalSigner();
  await clearKey();
}



// `ProfileMetadata`, `coerceProfileMetadata` and `parseProfileContent` moved to
// ./profile-metadata, an import-free leaf, so `lib/storage.ts` can reach them
// without importing this file — that one edge was what made
// storage → auth → signer → amber → storage a real cycle. Re-exported here so
// every existing import site (and the `lib/nostr` barrel) is unchanged.
//
// `shortNpub` moved down for the same reason and by the same rule: it is a pure
// string elision that `lib/format.tsx` needs to render a mention, and 18
// modules import `lib/format.tsx` — reaching it through here would pull the
// signer stack into all of them.
export {
  coerceProfileMetadata,
  parseProfileContent,
  shortNpub,
  type ProfileMetadata,
} from './profile-metadata';
