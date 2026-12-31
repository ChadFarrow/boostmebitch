'use client';

// NIP-46 remote signer ("bunker") wrapper.
//
// Two flows:
//   1. PASTE flow ("Have URI"): user copies a bunker:// URI from their
//      remote signer (nsec.app, Amber-as-bunker, etc.) and pastes it here.
//      We parse it via parseBunkerInput, generate a client secret, and
//      connect.
//   2. GENERATE flow ("Generate URI"): we create a nostrconnect:// URI
//      with our client pubkey + a relay set, the user pastes it into
//      their signer, and the signer connects back to us.
//
// In both cases the result is a `BunkerSigner` from nostr-tools/nip46
// that exposes camelCase methods (signEvent, nip04Encrypt, etc.). We wrap
// it in a `BunkerSignerAdapter` whose shape matches `Window['nostr']` so
// the rest of the app — which already reads `window.nostr.signEvent` /
// `window.nostr.nip04.encrypt` — doesn't care which backend is active.
//
// Persisted state:
//   - uri:       the original bunker:// or nostrconnect:// URI
//                (lib/storage.ts:storage.bunker, localStorage)
//   - clientSk:  hex-encoded client secret key. Persisting this is what
//                lets a refresh keep the same logical client identity, so
//                the bunker doesn't re-auth on every page load. SEALED in
//                IndexedDB since 2026-12-15 (lib/nostr/bunker-keys.ts), never
//                in localStorage: with it a thief is this app to the bunker.

import {
  BunkerSigner,
  createNostrConnectURI,
  parseBunkerInput,
  type BunkerPointer,
} from 'nostr-tools/nip46';
import {
  generateSecretKey,
  getPublicKey,
  nip19,
  type Event,
  type EventTemplate,
  type SimplePool,
} from 'nostr-tools';
import { normalizeURL } from 'nostr-tools/utils';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { newPool } from './pool';
import { storage } from '../storage';
import {
  bunkerKeysReady,
  clearPendingPairing,
  pendingClientSk,
  readBunkerClientSk,
  savePendingPairing,
} from './bunker-keys';
import { BRAND } from '../brand';
import { CLAVE_RELAY } from './clave';
import {
  holdErrorsForResult,
  isApprovalPending,
  isHeldListenerTable,
  isRequestTooLarge,
  nip46RequestBytes,
  NIP46_MAX_REQUEST_BYTES,
  type Nip46Listener,
} from './nip46-errors';
import { installNip46Resubscribe } from './nip46-resubscribe';
import { httpUrl } from '../util';
import { logPlayback } from '../playback-log';
import {
  heldReplyNeedsLine,
  signerLineFits,
  signerNotYetLine,
  signerPairLine,
  signerReplyLine,
  signerTimeoutLine,
  type SignerEndWay,
  type SignerLogLine,
  type SignerPairVia,
} from './signer-log';
import { noRelayText, relaysThatAnswer } from './relay-reach';

/**
 * Write one signer line into the bug report's log (`lib/playback-log.ts`, the
 * same ring as the `pay.*` lines). Only a line from a `./signer-log.ts` builder
 * reaches it: every value there is a closed word or a bounded integer, never a
 * label, a relay, a key, a request's content or the signer's own text. A line
 * equal to the previous signer line is not written again, and `signerLineFits`
 * bounds the rest, so a flapping link cannot push the playback lines out of
 * the 150-line ring.
 */
let lastSignerLine = '';
const signerLineTimes: number[] = [];
let heldRepliesThisPage = 0;
export function logSigner(line: SignerLogLine): void {
  // The line this log is read for when a person was signed out: no bound applies.
  if (line.code === 'signer.end') {
    lastSignerLine = '';
    try { logPlayback(line.code, line.fields); } catch { /* as below */ }
    return;
  }
  if (line.code === 'signer.reply_held') {
    const first = heldRepliesThisPage === 0;
    heldRepliesThisPage += 1;
    if (!heldReplyNeedsLine(Number(line.fields.held), first)) return;
  }
  const key = `${line.code} ${JSON.stringify(line.fields)}`;
  if (key === lastSignerLine) return;
  if (!signerLineFits(signerLineTimes, Date.now())) return;
  lastSignerLine = key;
  try { logPlayback(line.code, line.fields); } catch { /* a log line never breaks signing */ }
}

// A RESULT BEATS AN ERROR ON THE SAME REQUEST ID, patched onto the pinned
// nostr-tools 2.19.4 — the reasoning lives beside `holdErrorsForResult` in
// ./nip46-errors.ts and in docs/signers.md ("Two signer apps, one key").
//
// THE HOOK IS `setupSubscription` AND IT HAS TO BE. The library's response
// handler is a closure inside that method which captures `this.listeners` at
// the moment it runs, so the table has to be wrapped BEFORE the original body
// executes. Every path into a live signer goes through it: `fromBunker` calls
// it straight after construction, `fromURI` calls it on the connect ack, and
// `sendRequest` calls it again whenever the subscription has closed — the
// `isHeldListenerTable` guard keeps that third call from stacking a second
// grace window on the first. The library's dispatcher itself is not copied;
// only the table under it changes, so a nostr-tools bump that rewrites the
// dispatcher still meets the same table contract or visibly fails
// `npm run e2e:twosigners`.
//
// `BunkerSigner` comes from the `nostr-tools/nip46` subpath, the SAME module
// every `fromURI`/`fromBunker` below constructs from — patching a copy from
// another entry point would type-check and do nothing (see relay-socket.ts for
// the time that happened with `AbstractRelay`).
type ListenerHost = { listeners: Record<string, Nip46Listener> };
let nip46HoldInstalled = false;
function installNip46ResultBeatsError(): void {
  if (nip46HoldInstalled) return;
  nip46HoldInstalled = true;
  const proto = BunkerSigner.prototype as unknown as {
    setupSubscription: (this: ListenerHost, params: unknown) => void;
  };
  const original = proto.setupSubscription;
  proto.setupSubscription = function setupSubscription(this: ListenerHost, params: unknown) {
    if (!isHeldListenerTable(this.listeners)) {
      // The hook writes `signer.reply_held` / `signer.reply_late` (after=grace):
      // the field number the 5 s window has never had (./signer-log.ts).
      this.listeners = holdErrorsForResult(this.listeners, undefined, undefined, {
        onReply: (r) => logSigner(signerReplyLine({ late: r.late, after: 'grace', sinceRequestMs: r.sinceRequestMs, sinceErrorMs: r.sinceErrorMs })),
      });
    }
    return original.call(this, params);
  };
}
installNip46ResultBeatsError();

// ONE DROPPED RELAY MUST NOT LOSE EVERY ANSWER. The pinned library subscribes
// again only when ALL session relays have closed, so a drop of the one Clave
// answers on (relay.powr.build) left the page deaf while Clave kept signing.
// Installed AFTER the hold above, so it wraps that wrapper and the hold still
// sees every table. Reasoning and the wrong shapes it avoids:
// ./nip46-resubscribe.ts, pinned by `check:relaysocket`.
installNip46Resubscribe(BunkerSigner, normalizeURL);

// A NIP-46 `auth_url` is the raw `error` string of a kind:24133 reply, so the
// REMOTE SIGNER chooses it — and the sign-in modal renders it as the "Approve
// in signer" href. React does not block a `javascript:` href, and this origin
// holds the NWC credential and any local nsec, so a hostile bunker (a pasted
// `bunker://`, or a NIP-05 whose nostr.json names one) could run script here.
// Guard it once, at the parse boundary, so every surface that shows it inherits
// the check (CLAUDE.md: "a feed-supplied URL rendered as an href goes through
// `httpUrl` at the PARSE boundary").
function safeAuthUrl(cb?: (url: string) => void): ((url: string) => void) | undefined {
  if (!cb) return undefined;
  return (url: string) => {
    const safe = httpUrl(url);
    if (safe) cb(safe);
    else console.warn('[bunker] refused a non-http(s) auth_url from the remote signer');
  };
}

// Relays for the GENERATE flow's nostrconnect:// URI — TWO, and the count is a
// decision rather than what was left over.
//
// CLAVE_RELAY is not redundancy, it is a requirement. Clave's own
// docs/nip46-compatibility.md: a client without `switch_relays` — nostr-tools
// ~2.17, and CLAUDE.md pins us to exactly 2.19.4 — "cannot successfully
// complete nostrconnect pairing unless the URI already embeds
// wss://relay.powr.build". It is also the persistent proxy that fires the APNs
// wake, which is how a closed Clave answers at all.
//
// THE SECOND RELAY MUST BE UP, because Clave waits for it. Clave's pairing
// (Clave/AppState+NostrConnect.swift, `RelayUtils.connectToRelays`) connects to
// EVERY relay in the URI with a 10 s timeout and publishes its connect ack only
// once the whole group has settled. So a dead relay here delays the ack by the
// full 10 s, and an iPhone user who goes back to this app sooner gets Clave
// suspended before the ack is sent: the sign-in hangs. relay.nsec.app did
// exactly that — it refused connections from 2026-09-25 — and was replaced by
// relay.nostrconnect.com, a relay run for NIP-46 pairing. Measured that day
// with a kind:24133 round trip (subscribe, publish from a second socket):
// connect 822 ms, live delivery 210 ms. The "costs nothing" argument below is
// about THIS side's wait, not the signer's.
//
// relay.nostrconnect.com went the same way: on 2026-11-20 it refused 8 of 9
// connections (HTTP 500 on the WebSocket upgrade), the evening the owner's
// first Clave sign-in in the iOS app hung after the approval. Replaced by
// offchain.pub, measured the same way: 3 of 3 round trips, connect 205–327 ms,
// live delivery 117–217 ms (relay.nsec.app, relay.nostr.net and nostr.oxtr.dev
// were all down; relay.coinos.io worked, a little slower). It shares no host
// with DEFAULT_RELAYS or anything else the app opens — the rule below.
// `npm run e2e:pairing` asks EACH relay here for its NIP-11 page, so a dead one
// fails a run instead of a sign-in, and pairs over a local stand-in of each.
//
// THIS SET USED TO CARRY damus, primal AND nos.lol, and removing them is the
// fix rather than a tidy-up. The reasoning for a wide set was ack redundancy
// across an iOS app switch. On iOS it buys the opposite: WebKit bug 302561 —
// on affected builds iCloud Private Relay allows only the FIRST WebSocket to a
// given host and port, recorded in ./clave.ts off Conduit's mobile-Safari QA
// baseline. All three of those share a host with DEFAULT_RELAYS, so the bunker's
// own SimplePool opens the SECOND socket to each and they may never connect —
// three relays in the URI that the signer can reach and this page cannot.
// offchain.pub and relay.powr.build are the two nothing else in the app
// connects to, which is exactly why they are the pair left standing.
//
// Conduit reach the same number from the other side: `pairRemoteSignerFromNostrConnect`
// (packages/core/src/protocol/remote-signer.ts) REJECTS a pairing with fewer
// than 2 or more than 3 relays. Two to three is the interoperable window; do not
// grow this list back without measuring what the extra relay answers on a phone.
// (That is a rule of Conduit's own client. A URI of ours names ONE relay when the
// other is down, below: a signer that waits for a dead relay is the worse case.)
//
// AND THIS IS NOT the "adding a relay is a latency decision" rule from
// docs/nostr.md. That rule is about broad scans, which resolve at AGGREGATE
// EOSE and therefore pay a silent relay its full ceiling. A NIP-46 exchange
// resolves on the first matching kind:24133 response, so a slow or silent relay
// here costs nothing. The cost here is the socket, not the wait.
const NOSTRCONNECT_RELAYS = [
  'wss://offchain.pub',
  CLAVE_RELAY,
];

// ---- a pairing relay that is down stays out of the URI ----------------------
//
// The comment above says why a dead relay in the URI hangs a Clave sign-in, and
// the list was changed twice for it. offchain.pub was away on 2026-12-24 too
// (#1042). So the page connects FIRST and names only the relays that answered
// (`relaysThatAnswer`; Clave's own relay always stays).
//
// THE CONNECTS ARE MADE ON THE PAIRING'S OWN POOL, handed over by
// `takePairingPool`, never on a pool of their own: a probe beside the pairing is
// the SECOND socket to each host, the one WebKit 302561 can refuse. Nobody may
// take it (the sheet closed, another screen opened), so it closes with the
// sheet, before a pasted link connects, and after a minute.
type PairingWarmup = { pool: SimplePool; relays: string[] | null; settled: Promise<void>; timer: ReturnType<typeof setTimeout> };
const PAIRING_WARMUP_TTL_MS = 60_000;
let pairingWarmup: PairingWarmup | null = null;

function warmPairingRelays(): Promise<void> {
  if (!pairingWarmup) {
    const pool = newPool();
    // The connect limit is the pairing's own, as `fromURI` sets it on a new pool:
    // the library's 4.4 s would end the listener on a relay that is only slow.
    const connects = new Map(NOSTRCONNECT_RELAYS.map((url) => [url, pool.ensureRelay(url, { connectionTimeout: NOSTRCONNECT_TIMEOUT_MS })]));
    const warmup: PairingWarmup = {
      pool,
      relays: null,
      settled: relaysThatAnswer(connects, CLAVE_RELAY).then((relays) => { warmup.relays = relays; }),
      timer: setTimeout(dropPairingWarmup, PAIRING_WARMUP_TTL_MS),
    };
    pairingWarmup = warmup;
  }
  return pairingWarmup.settled;
}

function dropPairingWarmup(): void {
  if (!pairingWarmup) return;
  clearTimeout(pairingWarmup.timer);
  try { pairingWarmup.pool.destroy(); } catch { /* ignore */ }
  pairingWarmup = null;
}

/** The pool for a listener on `relays`: the warmed one, without the sockets of
 *  the relays that were left out, or a new one. */
function takePairingPool(relays: string[]): SimplePool {
  if (!pairingWarmup) return newPool();
  const { pool, timer } = pairingWarmup;
  clearTimeout(timer);
  pairingWarmup = null;
  pool.close(NOSTRCONNECT_RELAYS.filter((url) => !relays.includes(url)));
  return pool;
}

/** How many relays of a sign-in are connected now, for its log line. */
function relaysUp(pool: SimplePool): number {
  return [...pool.listConnectionStatus().values()].filter(Boolean).length;
}

function logPair(via: SignerPairVia, failure: unknown, relays: number, up: number, startedAt: number): void {
  logSigner(signerPairLine({ via, failure, relays, up, ms: Date.now() - startedAt }));
}

/**
 * The NIP-46 methods the pairing URI ASKS FOR, granted once on the signer's
 * approval screen.
 *
 * OMITTING THIS WAS AN EXPENSIVE LINE. The URI used to carry no `perms` at all,
 * with a comment saying "bunker prompts per call" as though that were a safety
 * property. A signer that prompts per call queues every signature for a tap,
 * and `withApprovalWait` below then waits out a re-issue interval on each one.
 *
 * NOT THE CAUSE OF `no permission`, which is what this comment used to claim.
 * That answer came from a SECOND signer app holding the same key (Amber, on
 * another device) racing Clave for every request — see `holdErrorsForResult` in
 * ./nip46-errors.ts and docs/signers.md, "Two signer apps, one key". Clave's
 * source never sends that string. `perms` is still right to send.
 *
 * Measured against Conduit (github.com/Conduit-BTC/conduit-mono), whose iOS
 * Clave flow is tap → approve → switch back → signed in with no pause:
 * `CONDUIT_NIP46_PERMISSIONS` in packages/core/src/protocol/remote-signer.ts is
 * this list minus `nip04_encrypt`, passed straight to `createNostrConnectURI`.
 * nostr-tools 2.19.4 supports the field (`NostrConnectParams.perms`, joined with
 * commas into the query).
 *
 * `nip04_encrypt` is ours to add: `adaptToWindowNostr` exposes it, and the mute
 * list's private half must be re-encrypted in the cipher it was READ in, which
 * is NIP-04 for some writers (see docs/nostr.md).
 *
 * WHAT ASKING FOR THE DECRYPTS DOES AND DOES NOT CHANGE. It stops the signer
 * prompting for a decrypt. It does NOT widen `unattendedDecryptOk()`, which
 * governs which decrypts THIS APP issues before the user has touched anything
 * and still answers false for a bunker — nothing new is decrypted unasked. What
 * it fixes is the limitation recorded under `adaptToWindowNostr`: on a signer
 * that queues, the private mute half, the private favorites half and "Restore
 * from Nostr" die at the 10 s `withDecryptTimeout` cap, because a prompt cannot
 * be answered inside ten seconds. Granted, they return on the first ask.
 */
const NOSTRCONNECT_PERMS = [
  'get_public_key',
  'sign_event',
  'nip44_encrypt',
  'nip44_decrypt',
  'nip04_encrypt',
  'nip04_decrypt',
];

const NOSTRCONNECT_TIMEOUT_MS = 120_000;

// How long any single bunker call (signEvent / nip04 / nip44) is allowed
// to wait before we conclude the relay subscription is dead. iOS PWA
// suspends backgrounded WebSockets, so a sign call after the user
// returns can hang indefinitely without this bound. 30s is well above
// the typical 1-3s round-trip but short enough that the user can
// recover via the "Reconnect" affordance instead of staring at a
// frozen UI.
//
// Exported for `decryptWithTimeout`'s bunker wait (lib/nostr/signer.ts): a
// decrypt the signer holds for its user's tap can take this long and no longer.
export const BUNKER_CALL_TIMEOUT_MS = 30_000;

// First-time `connect()` is the slow path — Primal/Clave/nsec.app may
// surface an auth_url that the user has to tap, switch apps, approve,
// then come back. nostr-tools' connect() has no timeout, so without
// this bound the UI is stuck on "Connecting…" forever if the user
// never approves, the relay drops, or iOS suspended Safari's WebSocket
// while the user was in the signer app. 90s gives a comfortable margin
// for the round-trip + manual approval.
// `BUNKER_APPROVAL_BUDGET_MS` caps the same wait: raise both or neither.
const BUNKER_CONNECT_TIMEOUT_MS = 90_000;

// Short timeout for the automatic one-shot retry after a "subscription
// closed" failure. NIP-46 uses kind:24133 (ephemeral) events that relays
// are not supposed to store, so this retry only helps for transient
// network blips where the relay is still reachable. Keep it very short
// (3s) so we fail fast to the "go approve in Primal again" error state
// rather than leaving the user staring at "Connecting…" for 15+ seconds.
const BUNKER_RECONNECT_TIMEOUT_MS = 3_000;

// How long the reconnect's liveness probe waits for a `pong` before giving up
// on the transport it already has. See `pingBunkerAdapter`.
//
// SHORTER THAN BUNKER_CALL_TIMEOUT_MS ON PURPOSE, and the direction is the
// argument. Failing the probe costs one rebuild — the behaviour the reconnect
// had before it existed — while waiting it out delays the rebuild by the whole
// window on a transport that is genuinely gone. 10 s clears an APNs round trip
// to a closed Clave (proxy -> push -> Notification Service Extension -> publish,
// measured in low single-digit seconds) with room to spare.
const BUNKER_PING_TIMEOUT_MS = 10_000;

// How long we keep re-issuing a request the signer has QUEUED for the user,
// and how long we wait between attempts. See withApprovalWait below.
//
// 90 s is BUNKER_CONNECT_TIMEOUT_MS' number on purpose: both answer the same
// question — how long to wait for a human who is in another app — and two
// different numbers for it would only invite the question of which is right.
// The honest worst case is 90 s + BUNKER_CALL_TIMEOUT_MS, because the last
// attempt can start just under the deadline and then time out; that lands at
// 120 s, which is clave-casa's own maxWaitMs reached from the other side.
//
// THE MONEY PATH ARGUES FOR THE LARGER BUDGET, NOT THE SMALLER. publishBoostNote
// signs AFTER the sats have moved (CLAUDE.md boost invariant 1), so a long wait
// costs a spinner beside a payment the user has already been told succeeded.
// Failing early costs the note until the user acts: <PublishStatus> renders
// "Note not posted" with RETRY NOTE, and nothing else re-tries a kind:1.
//
// THE GAPS ARE A SCHEDULE, NOT ONE NUMBER, and the shape carries the argument.
// A single 8 s interval was right about the long tail and wrong about the first
// ask: it is the whole of the delay a user feels between tapping Approve and
// this page reacting.
//
// Dense first, then wide. The first two asks land while the user is
// demonstrably standing at the signer — they just approved — so a short gap
// there costs nothing and saves the wait. After that the wide gap is right for
// the reason the original 8 s existed: each re-issue is a relay round trip AND,
// on a signer that did NOT queue the request, a fresh approval prompt, so a
// short interval spams the very screen we are waiting on. The last entry
// repeats for every attempt past the end of the list.
const BUNKER_APPROVAL_GAPS_MS = [2_500, 4_000, 8_000];

/** The gap before re-issue number `attempt` (1-based), holding the last value. */
function approvalGapFor(attempt: number): number {
  const i = Math.min(Math.max(attempt, 1), BUNKER_APPROVAL_GAPS_MS.length) - 1;
  return BUNKER_APPROVAL_GAPS_MS[i];
}
const BUNKER_APPROVAL_BUDGET_MS = 90_000;

// How long a sign-out waits for the signer to acknowledge a `logout` before
// tearing the transport down anyway. Short on purpose: signing out must never
// hang on a signer that is asleep, and the local half has already happened by
// the time this is waited on. See `sendBunkerLogout`.
const BUNKER_LOGOUT_TIMEOUT_MS = 4_000;

// Module-level memo: the last clientSk we generated for a given pasted
// URI. The iOS Safari + Primal failure mode is that the user approves
// in Primal, but iOS suspended the WebSocket while they were in the
// other app, so the bunker's connect-ack is delivered to a dead
// subscription and lost. (2.19.4's filters carry no `limit`, so a relay
// that keeps kind:24133 replays the ack to a fresh subscription —
// relay.powr.build does, for at least 60 s, measured 2026-11-20 — but only
// a relay that kept it, and only within its window; 2.20+'s `limit: 0`
// would end even that. Asking again with the same key is the sure way.)
//
// On retry within the same paste session we want to reuse the SAME
// clientSk so the bunker recognizes us as the already-approved client
// and acks immediately on the next connect request, rather than
// re-prompting the user to approve a brand-new client. Keyed on the
// sanitized URI so different pastes don't collide; cleared on
// successful connect or when the user signs out/clears the textarea.
const pendingClientSks = new Map<string, Uint8Array>();

// Module-level health flag + listener set. Set when any wrapped call
// times out or throws; cleared by restoreBunkerSigner on a successful
// reconnect. The account-menu reconnect banner subscribes via
// subscribeBunkerHealth.
let bunkerStale = false;
// WHY THE SIGNER CANNOT SERVE THIS SESSION, in the signer's own words, when
// there is such an answer — see `markBunkerStale`. Null for the ordinary case,
// where nothing answered and there is nothing to quote.
let bunkerStaleReason: string | null = null;
const healthListeners = new Set<(stale: boolean) => void>();

function setBunkerStale(stale: boolean) {
  if (bunkerStale === stale) return;
  bunkerStale = stale;
  for (const fn of healthListeners) {
    try { fn(stale); } catch { /* ignore */ }
  }
}

/**
 * "This session's signer cannot serve it — say so and offer the way back."
 *
 * `reason` is the signer's OWN words, for the case where it answered and the
 * answer was no: Clave's *"Pairing limit reached"* and *"Client not paired"*
 * are the ones this app has seen. It defaults to null rather than being left
 * alone, so a later failure that has nothing to quote cannot leave an older
 * refusal on screen describing it.
 *
 * A REFUSAL SETS THIS FLAG EVEN THOUGH THE TRANSPORT IS ALIVE, and that is the
 * one place this flag is not about the link. `trackBunkerCall` is right to
 * CLEAR it when the signer answers mid-session — an answer proves the link and
 * that session is still usable. A refusal on the RESTORE is the opposite: the
 * link is fine and the session is over. This flag is the only thing that keeps
 * `<BunkerHealthBanner>` and its dot on screen, so leaving it down there would
 * have hidden the fault completely — CLAUDE.md's rule that a guard which
 * withholds must say so, failed in the quietest possible way.
 */
export function markBunkerStale(reason?: string): void {
  bunkerStaleReason = reason ?? null;
  setBunkerStale(true);
}

export function clearBunkerStale(): void {
  bunkerStaleReason = null;
  setBunkerStale(false);
}

/** The signer's own last refusal, or null when nothing answered. Read by
 *  `<BunkerHealthBanner>` so a refusal from the PAGE-LOAD restore is still on
 *  screen when the user opens the account menu, not only after a button press. */
export function bunkerRefusal(): string | null {
  return bunkerStaleReason;
}

export function subscribeBunkerHealth(fn: (stale: boolean) => void): () => void {
  healthListeners.add(fn);
  fn(bunkerStale);
  return () => { healthListeners.delete(fn); };
}

/**
 * "We are reconnecting to your signer, and we do not know yet whether it is
 * there."
 *
 * A FOURTH observable, and the case for it is the interval the other three
 * cannot describe. `bunkerStale` is set only once the restore SETTLES, and
 * `BunkerApprovalStage` fires only when the signer has answered. Between the
 * two sits the window this exists for: a relay that CONNECTS and then answers
 * nothing costs the full `BUNKER_CALL_TIMEOUT_MS` — 30 s in which the app
 * looks signed in, `window.nostr` is not installed, anything the user touches
 * that signs fails with a generic error, and the banner that would have
 * explained it has not rendered yet. A signer that is simply unreachable
 * (Airplane Mode) fails in milliseconds and never needs this; the silent relay
 * is the one that does.
 *
 * NOT A THIRD MEANING FOR `bunkerStale`, for the reason `BunkerApprovalStage`
 * is not a second one: stale claims the transport looks dead, and this claims
 * nothing at all except that we are asking. A surface that showed the reconnect
 * banner here would send the user to repair a link whose state is still
 * unknown, and the answer arriving a moment later would contradict it.
 *
 * `phase` is carried because the two halves differ in what the user can still
 * do. During `'probing'` the session's own adapter is still installed and still
 * signs — `pingBunkerAdapter` only asks it a question. `'connecting'` begins
 * after `closeStaleBunkerTransport`, so from there nothing can be signed until
 * this finishes, which is the sentence a surface needs to be able to say.
 *
 * `startedAt` is the progress half, and it is a timestamp rather than a tick
 * count so the value survives a re-subscribe: a surface that mounts 30 s into a
 * restore must be able to say how long it has been waiting, not start its own
 * clock at zero. It is also what lets a surface hold the notice back for the
 * ordinary sub-second restore — see `<BunkerRestoreNotice>`.
 */
export type BunkerRestorePhase = 'probing' | 'connecting';

export type BunkerRestoreStage = {
  restoring: boolean;
  /** Which half of the restore is on the wire. Null when idle. */
  phase: BunkerRestorePhase | null;
  /** `Date.now()` when THIS restore began. Null when idle. */
  startedAt: number | null;
};

let restoreStage: BunkerRestoreStage = { restoring: false, phase: null, startedAt: null };
const restoreListeners = new Set<(s: BunkerRestoreStage) => void>();

/**
 * ONE SETTER FOR BOTH TRANSITIONS, so `restoring` cannot disagree with `phase`.
 * A phase begins or continues a restore; `null` ends it.
 *
 * `startedAt` is kept across a phase change rather than restamped — probing and
 * connecting are two halves of one wait, and restarting the clock at the
 * handover would hide the 10 s the probe is allowed to take from the count the
 * user is reading.
 */
export function setBunkerRestorePhase(phase: BunkerRestorePhase | null): void {
  const next: BunkerRestoreStage = phase === null
    ? { restoring: false, phase: null, startedAt: null }
    : { restoring: true, phase, startedAt: restoreStage.startedAt ?? Date.now() };
  if (restoreStage.restoring === next.restoring
    && restoreStage.phase === next.phase
    && restoreStage.startedAt === next.startedAt) return;
  restoreStage = next;
  for (const fn of restoreListeners) { try { fn(next); } catch { /* a listener must not break the restore */ } }
}

export function subscribeBunkerRestore(fn: (s: BunkerRestoreStage) => void): () => void {
  restoreListeners.add(fn);
  fn(restoreStage);
  return () => { restoreListeners.delete(fn); };
}


/**
 * "Your signer has the request and is waiting for you to approve it."
 *
 * A THIRD observable rather than a second meaning for bunkerStale, because the
 * two say opposite things: stale means the transport looks dead, this means it
 * demonstrably is not — the signer answered, it just answered "not yet". A
 * surface that shows the reconnect banner here would send the user to fix a
 * connection that is working, which is the exact fault
 * docs/signers.md's "A bunker that answers with an error is not a bunker that
 * is gone" was written against.
 *
 * It exists because withApprovalWait can otherwise sit for a minute and a half
 * with nothing on screen, and CLAUDE.md's rule is that a guard which withholds
 * must say so. `attempt` is 1-based and included so a surface can show progress
 * rather than a frozen sentence.
 */
export type BunkerApprovalStage = {
  waiting: boolean;
  /** The NIP-46 method being waited on, e.g. 'get_public_key', or
   *  'sign_event kind:10333' — a signature carries its event kind, because
   *  "signing" alone cannot tell the user (or a bug report) which of a dozen
   *  publishers is being refused. Display text only. Null when idle. */
  label: string | null;
  /** Which re-issue we are on, 1-based. 0 when idle. */
  attempt: number;
};

let approvalStage: BunkerApprovalStage = { waiting: false, label: null, attempt: 0 };
const approvalListeners = new Set<(s: BunkerApprovalStage) => void>();
// Which waits are CURRENTLY sitting on an approval. A set rather than a boolean
// because calls overlap — a background nip44_encrypt can settle while a
// signEvent is still waiting — and a `finally` that cleared unconditionally
// would take the banner down out from under the call still waiting on it.
// Whichever wait most recently entered the waiting branch owns the label and
// the count; the banner goes away when the set empties.
const activeApprovalWaits = new Set<symbol>();
// Bumped by cancelBunkerApprovalWait; every loop captures it and gives up if it
// moves. A counter rather than a boolean so a cancel cannot leak into the NEXT
// wait — the user cancelling one signature must not pre-cancel the next.
let approvalGeneration = 0;
// How many of OUR requests are on the wire right now. Incremented by
// `trackBunkerCall`, which every method of the adapter goes through, so this
// counts the whole surface rather than one path through it. See `bunkerBusy`.
let callsInFlight = 0;

/**
 * "A request of ours is on the wire, or a human is being asked about one."
 *
 * THE ONE QUESTION A LIVENESS PROBE HAS TO ASK FIRST. `restoreBunkerSigner`
 * rebuilds the transport when its ping goes unanswered, and `closeStaleBunkerTransport`
 * takes the pending kind:24133 subscription down with it — so a probe fired
 * while a `sign_event` is in flight can destroy the very request it is meant to
 * protect. That is the money path: `publishBoostNote` signs AFTER the sats have
 * moved, so the note fails, and only the user's RETRY NOTE can post it again.
 *
 * BOTH HALVES ARE NEEDED, and each covers an interval the other does not.
 * `callsInFlight` is zero during `withApprovalWait`'s gap between re-issues —
 * the request is settled, the loop is sleeping, and the signer is still showing
 * the user a prompt. `activeApprovalWaits` is empty for the first attempt of
 * every call, before any signer has answered "not yet". Reading one alone leaves
 * a window where this answers false about a session that is demonstrably busy.
 *
 * It is NOT a health signal: busy means the link is being used, which says
 * nothing about whether it works. `bunkerStale` is that question.
 */
export function bunkerBusy(): boolean {
  return callsInFlight > 0 || activeApprovalWaits.size > 0;
}

function setApprovalStage(next: BunkerApprovalStage) {
  if (approvalStage.waiting === next.waiting
    && approvalStage.label === next.label
    && approvalStage.attempt === next.attempt) return;
  approvalStage = next;
  for (const fn of approvalListeners) { try { fn(next); } catch { /* a listener must not break the wait */ } }
}

export function subscribeBunkerApproval(fn: (s: BunkerApprovalStage) => void): () => void {
  approvalListeners.add(fn);
  fn(approvalStage);
  return () => { approvalListeners.delete(fn); };
}

/**
 * Stop waiting, now — the escape hatch for the risk withApprovalWait accepts.
 *
 * NIP-46 standardises no error strings, so a signer that is refusing outright
 * may well phrase it as "permission denied" and be indistinguishable from one
 * that is queueing. That user would otherwise watch a spinner for the whole
 * budget. This makes it one tap, and the pending call rejects with the signer's
 * own last answer rather than a message we invented.
 */
export function cancelBunkerApprovalWait(): void {
  approvalGeneration += 1;
  activeApprovalWaits.clear();
  // Clear here rather than leaving it to the loop's `finally`. That branch is
  // guarded on the generation still matching — which cancelling has just made
  // false — so without this line the banner the user pressed "Stop waiting" on
  // would stay on screen until the next signature.
  setApprovalStage({ waiting: false, label: null, attempt: 0 });
}

/**
 * OUR OWN clock running out, told apart from every other `Error`.
 *
 * `isRemoteSignerError` answers "did the signer reply"; this answers "did WE
 * give up". They are different questions and the second one has no other
 * discriminator — the message string was the only marker, and nothing may
 * depend on a sentence. A `BunkerTimeoutError` is still an `Error`, so
 * `isRemoteSignerError` is unchanged by this.
 */
class BunkerTimeoutError extends Error {}

/**
 * THE REQUEST NEVER LEFT THE BROWSER, so it says nothing about the signer.
 *
 * NIP-44 v2 caps one plaintext at 65535 bytes and nostr-tools enforces it
 * before publishing anything, so an over-sized request rejects with a local
 * `Error` and no relay is ever contacted. `trackBunkerCall` used to read that
 * as "a local throw we did not author" and mark the transport stale, which put
 * *"Signer disconnected — your iPhone may have suspended the relay link."* in
 * front of a user whose link was untouched. Reported on Clave AND on Primal for
 * the same action, which is the tell: the throw is on this side of the wire.
 *
 * IT IS FOLLOWING THAT HITS IT, and only following. A NIP-02 kind:3 carries the
 * user's whole follow list in one event at 77 request-bytes per pubkey, so
 * **849 follows** is the ceiling (836 with a 1 KB legacy relay list in
 * `content`); every other event this app signs is orders of magnitude smaller.
 * Past that, no remote signer can sign a kind:3 for that user at all — there is
 * no retry, no reconnect and no re-pairing that helps — so the only thing worth
 * doing is saying which limit was hit, in a form a surface can render.
 * See lib/nostr/nip46-errors.ts.
 */
export class BunkerRequestTooLargeError extends Error {
  // Declared and assigned, never `constructor(readonly bytes: number, …)`: a
  // parameter property emits runtime code, so `node --experimental-strip-types`
  // refuses the whole module — and `npm run e2e:mentions` loads this file that
  // way. It could not run at all while this read the tidier way. Same trap as
  // `PiHttpError` in lib/pi-error.ts.
  readonly bytes: number;
  readonly limit: number;

  constructor(bytes: number, limit: number, label: string) {
    super(`Bunker ${label}: request is ${bytes} bytes, and NIP-46 allows at most ${limit}`);
    this.name = 'BunkerRequestTooLargeError';
    this.bytes = bytes;
    this.limit = limit;
  }
}

/**
 * Was this failure the request being too big to send?
 *
 * TWO SOURCES, ONE ANSWER, and that is deliberate: `adaptToWindowNostr`
 * measures first and rejects with the class above, and `nip46RequestBytes`
 * measures the `id` as empty so a request inside that 8-20 byte margin still
 * reaches nostr-tools and throws there instead. Both mean the same thing to
 * every caller, so both must answer the same question the same way — a surface
 * that only knew about one of them would be right most of the time, which is
 * the worst way to be wrong.
 */
export function bunkerRequestTooLarge(e: unknown): boolean {
  return e instanceof BunkerRequestTooLargeError || isRequestTooLarge(e);
}

function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new BunkerTimeoutError(`Bunker ${label} timed out after ${ms}ms`)), ms);
    p.then(
      (v) => { clearTimeout(t); resolve(v); },
      (e) => { clearTimeout(t); reject(e); },
    );
  });
}

/**
 * Did this rejection come back OFF THE WIRE, from the remote signer?
 *
 * nostr-tools 2.19.4, `lib/esm/nip46.js`: the subscription handler decrypts the
 * NIP-46 response, reads `{ id, result, error }`, and runs `handler.reject(error)`
 * — passing the signer's error STRING straight through, unwrapped. Every other
 * rejection on this path is an `Error` instance: our own `withTimeout` below,
 * `sendRequest`'s "this signer is not open anymore", and the `AggregateError`
 * that `Promise.any(pool.publish(...))` throws when no relay accepts. So
 * "not an Error" is an exact test for "the round trip completed".
 *
 * WHY IT MATTERS. An error RESPONSE is proof the link is alive. Treating it as a
 * dead transport put *"Signer disconnected — your iPhone may have suspended the
 * relay link."* in front of a user whose signer had just answered, correctly,
 * that it could not read a payload this app had sent in the wrong cipher. The
 * banner sent them to reconnect a connection that was working, and said nothing
 * about the real fault.
 *
 * VERSION-COUPLED, and it cannot be pinned by a `check:*` — this module imports
 * `nostr-tools` and touches browser globals, so it will not load under
 * `node --experimental-strip-types`. `nostr-tools` is pinned to exact 2.19.4 in
 * package.json (CLAUDE.md forbids bumping it for an unrelated reason); if that
 * ever moves, re-read `nip46.js` by hand. If a future version wraps `o.error`
 * in an `Error`, this silently reverts to the old behaviour rather than
 * breaking loudly.
 */
export function isRemoteSignerError(e: unknown): boolean {
  return !(e instanceof Error);
}

/**
 * ASK THE LIVE TRANSPORT WHETHER IT IS STILL THERE, before building a second one.
 *
 * `ping` is the one NIP-46 method whose answer is a fact about the link and
 * nothing else: Clave auto-allows it (`LightSigner.swift` lists it beside
 * `connect` and `get_public_key`, never prompting) and answers the literal
 * `"pong"`, and the proxy pushes the wake at `interruption-level: passive`, so
 * a probe costs the user no banner and no tap.
 *
 * WHY THE RECONNECT ASKS IT FIRST. Two reasons, and they are independent.
 *
 * A pong PROVES BOTH DIRECTIONS of the link, which is the one thing
 * `bunkerStale` cannot: the flag is set by any local throw, including a
 * `BUNKER_CALL_TIMEOUT_MS` timeout on a request the signer is holding open for
 * the user (see docs/signers.md, "Clave stopped answering at prompt-time"). A
 * transport marked stale by that is working, and rebuilding it is the wrong
 * act — so is telling the user their signer did not answer.
 *
 * And on iOS the rebuild is not free: a second socket to a host the suspended
 * transport still holds may never open at all (WebKit 302561 — see
 * NOSTRCONNECT_RELAYS in ./clave.ts, which is the same hazard reached from the
 * pairing side). Probing costs nothing the live transport was not already
 * holding; the rebuild opens a competitor to it.
 *
 * NEVER THROWS, and never touches `bunkerStale` through `trackBunkerCall`. A
 * failed probe is the ordinary case here — it is what says "go ahead and
 * rebuild" — and letting it clear or set the health flag would mean the
 * diagnosis moved the state it is diagnosing.
 */
export async function pingBunkerAdapter(adapter: BunkerAdapter): Promise<boolean> {
  try {
    await withTimeout(adapter.inner.ping(), BUNKER_PING_TIMEOUT_MS, 'ping');
    return true;
  } catch {
    return false;
  }
}

/**
 * The one transient failure worth a second attempt: nostr-tools gave up on the
 * relay subscription before the handshake completed.
 *
 * CASE-INSENSITIVE, and that is a fix rather than defensiveness. nostr-tools
 * 2.19.4 throws `new Error("Subscription closed before connection was
 * established.")` — capital S — while both retry guards here tested
 * `String(e).includes('subscription closed')`. That never matched, so the
 * one-shot reconnect below has never fired since it was written, and the four
 * places the sign-in modal offers friendly copy for a dropped connection showed
 * the raw library sentence instead. The case that retry exists for is precisely
 * the one Clave and Amber hit: the OS suspends a backgrounded WebSocket while
 * the user is approving in the signer app.
 */
function isSubscriptionClosed(e: unknown): boolean {
  return /subscription closed/i.test(String(e));
}

// Wrap a bunker call with the timeout + stale-flag side effect.
//
// The flag means "the transport looks dead, offer a reconnect" — so only a
// failure that is EVIDENCE of that may set it. A timeout and a local throw
// qualify; an answer from the signer is the opposite of evidence and clears it,
// exactly as a success does. An Error we did not author still sets it, which
// fails toward offering the reconnect — the right direction for a genuine
// disconnect.
//
// IT TAKES A FACTORY, NOT A PROMISE, and that is not a style choice. A promise
// handed in here is already on the wire and can only settle once, so
// withApprovalWait below — which has to RE-ISSUE — could not be built around
// it. Typed as `() => Promise<T>` so `npm run typecheck` catches the one
// mistake this shape invites: passing `signer.signEvent(t)` instead of
// `() => signer.signEvent(t)`, which would re-await a single settled rejection
// in a tight loop until the budget expired.
/**
 * What a caller hands `trackBunkerCall` so it can tell a queued request from a
 * dead link. Both are omitted during the handshake, where there is no session to
 * ask about yet — and with both omitted this function behaves exactly as it did
 * before they existed.
 */
type BunkerCallOpts = {
  /**
   * Ask the transport whether it is still there. Must never throw and never
   * touch `bunkerStale` — see `pingBunkerAdapter`, whose rule this shares: the
   * diagnosis may not move the state it is diagnosing.
   */
  probe?: () => Promise<boolean>;
  /**
   * Absolute deadline (ms) for the liveness-extended wait. `withApprovalWait`
   * passes ITS deadline so the two budgets cannot stack into one call.
   */
  deadline?: number;
  /**
   * Whether the transport this call rides has been CLOSED under it — by a
   * reconnect that rebuilt it, or by a sign-out. See `closeBunkerSigner`.
   */
  superseded?: () => boolean;
  /**
   * A SIGN-IN'S OWN HANDSHAKE (`connect`, `get_public_key`), before any session
   * exists. Its failure says nothing about a session, so it never SETS the
   * health flag — that flag renders "Signer disconnected" in `<AccountMenu>`,
   * which does not ask which signer the session uses. A paste or a QR pairing
   * that timed out raised it while signed out, and the user's next sign-in, by
   * extension or Google, opened onto a banner about a signer it never used
   * (full-code review 2026-11-19). A handshake that SUCCEEDS still clears it,
   * as every answered call does. The restore (`restoreBunkerFromStorage`) is not
   * a handshake: it IS the session's health, and `runBunkerRestore` sets it.
   */
  handshake?: boolean;
  /**
   * How long this call may wait in silence when there is no `probe` to ask
   * (`BUNKER_CALL_TIMEOUT_MS` unless set). The first `connect` of a sign-in sets it: a
   * person has to find the signer app and approve, and that is `BUNKER_CONNECT_TIMEOUT_MS`.
   * A `withTimeout` INSIDE the call cannot say it: this bound is the outer one, and at 30 s
   * it ended a 90 s connect from #378 until 2026-12-27.
   */
  silenceMs?: number;
};

/**
 * OUR TIMEOUT IS NOT EVIDENCE THE SIGNER IS GONE, and treating it as such is
 * what put the reconnect banner over a working Clave.
 *
 * Clave changed in `dc59364` (2026-06-14): it used to answer `permission denied`
 * at prompt-time and deliver the real result later on the same id, and it now
 * HOLDS the request and sends nothing at all until the user taps approve —
 * because a populated `error` field is terminal under NIP-46, so every compliant
 * client stops listening the moment one arrives. See docs/signers.md, "Clave
 * stopped answering at prompt-time".
 *
 * Against that signer the old shape failed twice over. The 30 s bound expired
 * while the user was still walking to the notification, and the expiry is an
 * `Error`, so `isRemoteSignerError` was false and `markBunkerStale()` ran: the
 * account menu said *"Signer disconnected — your iPhone may have suspended the
 * relay link."* over a link that was fine. Pressing Reconnect rebuilt a working
 * transport, and the next action put the banner straight back. Reported from an
 * iPhone on a `nostrconnect://` (auto-Clave) pairing, which shares this adapter
 * with `bunker://` — the pairing differs, the signing path does not.
 *
 * TWO CHANGES, and the second depends on the first.
 *
 * 1. A timeout now ASKS before it accuses. `probe` is a `ping`, the one NIP-46
 *    method whose answer is a fact about the link and nothing else: Clave
 *    auto-allows it, so it costs no banner and no tap. A pong proves both
 *    directions, so the flag stays clear and the banner never appears. Only
 *    silence marks it stale. **This can only make the banner rarer, never more
 *    common, and only on positive proof** — with no `probe` the old path runs
 *    unchanged.
 *
 * 2. It then KEEPS WAITING on the request already in flight, rather than giving
 *    up at 30 s. `inFlight` is issued ONCE and awaited again each slice, so no
 *    second request reaches the signer. That distinction is the whole reason
 *    this is not `withApprovalWait`'s re-issue: the original request is still
 *    live on nostr-tools' side (no response means no `delete listeners[id]`), so
 *    re-issuing on a new id would queue a SECOND approval at the signer, and the
 *    user would be asked twice for one action.
 *
 * THE COUNTING IS SPLIT OFF INTO A WRAPPER so the body below keeps its own
 * shape: it returns and throws from inside a `for(;;)`, and a decrement written
 * at each of those exits is one `throw` away from leaking. `bunkerBusy()` is
 * what reads the count, and a count that drifts up never comes back down —
 * every later foreground revive would skip itself, silently, forever.
 */
async function trackBunkerCall<T>(
  issue: () => Promise<T>,
  label: string,
  opts: BunkerCallOpts = {},
): Promise<T> {
  callsInFlight += 1;
  try {
    return await runBunkerCall(issue, label, opts);
  } finally {
    callsInFlight -= 1;
  }
}

/** The body of `trackBunkerCall`; see its header for all of the reasoning. */
async function runBunkerCall<T>(
  issue: () => Promise<T>,
  label: string,
  { probe, deadline, superseded, handshake, silenceMs = BUNKER_CALL_TIMEOUT_MS }: BunkerCallOpts = {},
): Promise<T> {
  // ISSUED ONCE, outside the loop. Awaiting a settled promise again is free and
  // cannot re-send; calling `issue()` again would be the second approval.
  const inFlight = issue();
  const issuedAt = Date.now();
  const stop = deadline ?? Date.now() + silenceMs;
  // A session call that gives up on silence writes `signer.timeout`, and a
  // result that still comes afterwards writes `signer.reply_late after=timeout`
  // with the signer's real reply time. Session calls only (`probe`): a restore's
  // own failure is its `signer.connect` line, and its pool is closed with it.
  const gaveUp = (ping: 'pong' | 'dead') => {
    if (!probe) return;
    logSigner(signerTimeoutLine(label, ping));
    inFlight.then(
      () => logSigner(signerReplyLine({ late: true, after: 'timeout', sinceRequestMs: Date.now() - issuedAt, label })),
      () => {},
    );
  };
  for (;;) {
    // Never longer than `silenceMs` in one go. A session call sets none, so a genuinely
    // dead link is still noticed on the schedule it always was (30 s).
    const slice = Math.max(1, Math.min(silenceMs, stop - Date.now()));
    try {
      const v = await withTimeout(inFlight, slice, label);
      if (bunkerStale) clearBunkerStale();
      return v;
    } catch (e) {
      // ITS TRANSPORT WAS CLOSED UNDER IT, so the health flag is not this
      // call's to move. Only a reconnect or a sign-out closes a live signer,
      // and each owns the flag: the reconnect sets or clears it on its own
      // answer. This call cannot know that answer — and the probe it would ask
      // is a ping on the CLOSED signer, which fails every time. That is how the
      // red dot went up 30 s after a revive had rebuilt a working link: a
      // request issued while the revive was still probing rode the old
      // transport, `inner.close()` does not reject what is pending on it, so it
      // sat out its bound and then accused the session. Reported as "the red
      // reconnect thing pops up with Clave a lot" (docs/signers.md).
      if (superseded?.()) throw e;
      // No session yet, so no flag to move — see `BunkerCallOpts.handshake`.
      // Without a probe every branch below throws anyway; this skips only the
      // flag, never the error.
      if (handshake) throw e;
      if (isRemoteSignerError(e)) {
        // The signer answered. An error RESPONSE proves the round trip worked.
        if (bunkerStale) clearBunkerStale();
        throw e;
      }
      if (!(e instanceof BunkerTimeoutError)) {
        // A LOCAL THROW, AND THEY ARE NOT ALL ABOUT THE TRANSPORT. This branch
        // used to mark the session stale outright, on the argument that failing
        // toward the reconnect is the right direction for a genuine
        // disconnect. It is — for the throws that are evidence of one.
        if (bunkerRequestTooLarge(e)) {
          // Nothing was published, no relay was contacted and the signer was
          // never told anything: this is the app asking for something NIP-44
          // cannot carry. The flag is left exactly as it was — setting it
          // accuses a working link, and clearing it would erase a real fault
          // some earlier call recorded. See BunkerRequestTooLargeError.
          throw e;
        }
        // Everything else still fails toward the reconnect, but ASKS FIRST, on
        // the same rule the timeout below follows: a pong proves both
        // directions of a link this failure only guessed about. A dead
        // transport answers nothing here either, so the banner appears on the
        // same schedule it always did — this can only make it rarer.
        const answered = probe ? await probe() : false;
        if (answered) { if (bunkerStale) clearBunkerStale(); } else markBunkerStale();
        throw e;
      }
      const alive = probe ? await probe() : false;
      if (!alive) {
        // Nothing answered the ping either: this is what a dead transport looks
        // like. No reason passed — there is nothing to quote, and passing none
        // is what drops a refusal an earlier failure had recorded.
        markBunkerStale();
        gaveUp('dead');
        throw e;
      }
      if (Date.now() >= stop) {
        // Out of budget, but the link ANSWERED. The request failed and the
        // caller must hear so; the transport is demonstrably fine, so the
        // reconnect banner stays down.
        if (bunkerStale) clearBunkerStale();
        gaveUp('pong');
        throw e;
      }
      // Alive, in budget, no answer yet: the signer is holding this request for
      // its user. Wait on the same promise.
    }
  }
}

/**
 * The pause between two re-issues, which ends on the FIRST of three things.
 *
 * A PLAIN `setTimeout` IS THE WRONG TRIGGER ON iOS, and that is what this
 * exists for. Coming back to the tab is the one signal that says "they just
 * approved" — the approval happens in another app, so the switch back is part
 * of the act. Waiting out a timer instead means the page learns about it
 * whenever the clock says so, and on iOS the clock is not even running: Safari
 * throttles and suspends timers in a backgrounded tab, so the gap resumes on
 * return with an arbitrary remainder still to go. Measured as "I approve in
 * Clave, switch back, and it sits there".
 *
 * The three ends, and why each is needed:
 *   - the visibility wake, for an approval given in the signer app;
 *   - the timer, for one given without leaving the page — Clave signs from a
 *     Notification Service Extension, so a notification tap never fires a
 *     visibilitychange;
 *   - the generation, so `cancelBunkerApprovalWait` ends the loop at once
 *     rather than after the rest of the gap.
 *
 * ONE WAKE PER SLEEP. The listener is removed as soon as it fires, so a user
 * flapping between apps cannot turn one wait into a burst of re-issues at the
 * signer — the bound is one re-issue per attempt, whatever the tab does.
 *
 * Conduit's `waitForVisibleDocument`
 * (Conduit-BTC/conduit-mono, packages/core/src/protocol/interactive-signer.ts)
 * is the same primitive, reached from the other side: theirs gates a dispatch
 * on the page being visible, this ends a wait when it becomes visible.
 */
function waitBeforeReissue(ms: number, generation: number): Promise<void> {
  return new Promise<void>((resolve) => {
    const doc = typeof document === 'undefined' ? null : document;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearInterval(poll);
      doc?.removeEventListener('visibilitychange', onVisible);
      resolve();
    };
    const onVisible = () => { if (doc?.visibilityState === 'visible') finish(); };
    const timer = setTimeout(finish, ms);
    // The cancel arm. A poll rather than a listener set because the generation
    // is a plain counter several call sites bump; a second observable for it
    // would be one more thing to keep in step, and the resolution only has to
    // beat a human noticing that "Stop waiting" did nothing.
    const poll = setInterval(() => { if (approvalGeneration !== generation) finish(); }, 250);
    doc?.addEventListener('visibilitychange', onVisible);
  });
}

let askingOnce = false;

/**
 * Run `ask` so that a request it makes goes to the signer ONCE: no re-issue after a "not
 * yet", and no "waiting for your approval" banner. For the one thing this app asks for with
 * nobody at the screen, the now-playing note (`lib/nostr/now-playing.ts`): there a "not yet"
 * means that the signer asks its person each time, and then the app must stop asking.
 *
 * It covers what `ask` calls before its first `await`, so hand it one signer call.
 */
export function askSignerOnce<T>(ask: () => Promise<T>): Promise<T> {
  askingOnce = true;
  try { return ask(); } finally { askingOnce = false; }
}
/** Inside `askSignerOnce`, before its first `await`: nobody pressed for this request. */
export const asksSignerOnce = (): boolean => askingOnce;

/**
 * Re-issue a request the signer has QUEUED for the user's approval.
 *
 * WHY THIS EXISTS. Clave (lib/nostr/clave.ts) used to answer a request it was
 * holding for its user immediately with `permission denied`, and then — once
 * the user tapped approve — send the real result on the same request id.
 * nostr-tools 2.19.4 settles on the FIRST response, so the caller got a
 * rejection and the signature was delivered to a handler already gone. Clave
 * stopped answering that way in `dc59364`; other signers still do.
 *
 * AN ANSWER REACHES THIS LOOP ONLY AFTER `holdErrorsForResult` HAS HELD IT
 * (`NIP46_ERROR_GRACE_MS`, ./nip46-errors.ts), so a "not yet" here means no
 * signer app produced a result in that window — not merely that the fastest
 * one said no. That is what stopped a second app holding the same key (Amber's
 * `no permission`) from winning every re-issue against the paired signer.
 *
 * So we ask again, on a NEW request id, until the signer stops saying "not yet".
 * A new id rather than a second listen, because there is nothing left to listen
 * with: nostr-tools 2.19.4 `lib/esm/nip46.js` runs `delete listeners[id]`
 * immediately after `handler.reject(error)` (read in node_modules, not
 * inferred), so the real result arriving later on that id is dropped by the
 * dispatcher before anything of ours could see it. `sendRequest` allocates
 * `${idPrefix}-${++serial}` per call, so each re-issue is a fresh kind:24133
 * the signer treats as a new request.
 *
 * RE-ISSUING IS SAFE HERE, and the reason is a property of THIS repo rather
 * than of NIP-46: every publisher stamps `created_at` into the template before
 * calling `signAndPublish` (lib/nostr/publish.ts), so a re-signed template is a
 * byte-identical event, not a second one. If a caller ever lets the signer pick
 * `created_at`, that stops being true and this wrapper has to come off
 * `signEvent`. There is also never a first signature to duplicate: we only
 * re-issue after a rejection.
 *
 * `isApprovalPending` is the whole gate and it fails closed on anything that is
 * not a bare string off the wire — see lib/nostr/nip46-errors.ts. A timeout or a
 * dead transport is an `Error`, is never approval-pending, and propagates
 * immediately, so the reconnect banner still fires for a genuine disconnect.
 *
 * The budget is enforced as a DEADLINE CHECK BEFORE THE NEXT ATTEMPT, never as
 * an outer race. A race would reject while a request is still in flight, and
 * the signer would then deliver a real signature that nobody consumes.
 *
 * THE RISK IT ACCEPTS, so it is not rediscovered as a bug: NIP-46 standardises
 * no error strings, so a signer REFUSING outright may phrase it identically and
 * now waits the full budget instead of failing fast. That is what
 * `subscribeBunkerApproval` and `cancelBunkerApprovalWait` are for; narrowing
 * the patterns instead would risk missing the string this exists for.
 */
async function withApprovalWait<T>(
  issue: () => Promise<T>,
  label: string,
  opts: BunkerCallOpts = {},
): Promise<T> {
  if (askingOnce) return trackBunkerCall(issue, label, opts);
  const generation = approvalGeneration;
  const token = Symbol(label);
  const started = Date.now();
  let attempt = 0;
  try {
    for (;;) {
      attempt += 1;
      try {
        // ONE DEADLINE FOR BOTH WAITS. `trackBunkerCall` can now keep waiting on
        // a request the signer is holding, and this loop can re-issue one the
        // signer ANSWERED as pending — different signers, different eras. Giving
        // the inner wait its own budget would let them stack: 90 s of re-issues
        // and then a further 90 s on the last attempt, double the 120 s ceiling
        // recorded for this path. Sharing the deadline keeps the worst case
        // where it was.
        return await trackBunkerCall(issue, label, {
          ...opts,
          deadline: started + BUNKER_APPROVAL_BUDGET_MS,
        });
      } catch (e) {
        if (!isApprovalPending(e)) throw e;
        // A CANCEL IS READ BEFORE THE BANNER GOES BACK UP, and the order is the
        // whole fix. "Stop waiting" can only land while this attempt is on the
        // wire — up to BUNKER_CALL_TIMEOUT_MS — and the check used to sit after
        // the sleep instead. So a cancelled wait re-armed the banner, slept,
        // and then left through the `finally`, whose generation guard refused
        // to clear what the loop had just set: nothing waiting, banner up,
        // until some later wait happened to end cleanly. Reported as the notice
        // sticking after Stop waiting.
        if (approvalGeneration !== generation) throw e;
        const gap = approvalGapFor(attempt);
        // No room for another attempt inside the budget — give the caller the
        // signer's own last answer rather than a message we made up.
        if (Date.now() - started + gap > BUNKER_APPROVAL_BUDGET_MS) {
          logSigner(signerNotYetLine(label, attempt, true));
          throw e;
        }
        // The first "not yet" of this wait only; the re-issues between are the
        // same fact, and the end of the wait is the line above.
        if (attempt === 1) logSigner(signerNotYetLine(label, attempt, false));
        activeApprovalWaits.add(token);
        setApprovalStage({ waiting: true, label, attempt });
        await waitBeforeReissue(gap, generation);
        if (approvalGeneration !== generation) throw e;
      }
    }
  } finally {
    activeApprovalWaits.delete(token);
    // THE SET IS THE AUTHORITY: the banner is up if and only if something is
    // waiting, so an empty set means clear it, whatever generation this loop
    // belongs to. The generation used to be a second condition here, guarding
    // against a superseded loop wiping a fresh one's state on its way out — but
    // a fresh wait that is waiting has its own token in the set, so the size
    // check already covers that, and one that has not reached its first
    // rejection yet has no state to wipe. Keeping both is what let a cancelled
    // loop leave the notice on screen with nothing behind it.
    if (activeApprovalWaits.size === 0) {
      setApprovalStage({ waiting: false, label: null, attempt: 0 });
    }
  }
}

/**
 * Tell the signer to FORGET this client, so signing out here also removes the
 * connection there.
 *
 * WHY IT IS WORTH A ROUND TRIP ON THE WAY OUT. A NIP-46 pairing is state on the
 * signer's side, and closing our socket does not touch it: the app keeps
 * listing this site as connected forever. **Clave caps a user at five
 * connections**, so a few sign-in/sign-out cycles while testing fills the list
 * with dead entries that only the user can prune, by hand, in another app.
 *
 * `logout` is the NIP-46 method for it (nips#2373, Amber #460). Clave
 * implements it — `Shared/LightSigner.swift` lists it in `describe`, answers
 * `"ack"`, and runs `performLogoutTeardown` **only once that ack has actually
 * been published**, so the session survives a failed round trip rather than
 * vanishing on one. It is auto-allowed there, so this costs the user no prompt.
 *
 * SENT WITH `sendRequest`, NOT A LIBRARY METHOD, and that is a version fact
 * rather than a preference: nostr-tools **2.19.4 has no `logout()`** — the
 * pinned version exposes `close()` and the generic `sendRequest` and nothing
 * else. A later version added the wrapper, and CLAUDE.md forbids the bump for
 * an unrelated reason, so the method name is written out here.
 *
 * BEST-EFFORT, ALWAYS. A signer that does not implement it answers with an
 * error string, an asleep one answers not at all, and neither may stand between
 * the user and being signed out — hence the timeout and the swallowed
 * rejection. It deliberately does NOT go through `trackBunkerCall`
 * (a stale-transport flag is meaningless for a transport being destroyed) or
 * `withApprovalWait` (a ninety-second approval loop on the way out is absurd).
 *
 * Returns whether the signer acknowledged, for a caller that wants to say so.
 */
export async function sendBunkerLogout(adapter: BunkerAdapter): Promise<boolean> {
  try {
    await withTimeout(adapter.inner.sendRequest('logout', []), BUNKER_LOGOUT_TIMEOUT_MS, 'logout');
    return true;
  } catch {
    return false;
  }
}

export interface BunkerAdapter {
  /** Underlying nostr-tools BunkerSigner. Exposed for close() in disconnect. */
  inner: BunkerSigner;
  /**
   * The relay pool this connection runs on, which THIS module owns.
   *
   * `BunkerSigner` builds its own `SimplePool` when none is passed, and that
   * one is `private` — unreachable, and never closed by `inner.close()`, which
   * only ends the kind:24133 subscription. So the sockets outlived every
   * sign-out and every reconnect. Passing a pool in makes the lifetime ours:
   * `closeBunkerTransport` in lib/nostr/signer.ts destroys it alongside the
   * signer, and the connect paths below destroy it when a handshake fails.
   *
   * Never share this with the app's long-lived pool from lib/nostr/pool.ts —
   * it is destroyed outright, which would take the shared connections with it.
   */
  pool: SimplePool;
  /** The user's key. A sign-in asks the signer once (inner.getPublicKey()); a
   *  restore reads it from the session record when the record names it. */
  pubkey: string;
  /** The window.nostr-shaped surface we polyfill. */
  nostrApi: NonNullable<Window['nostr']>;
  /** Original URI we connected with — re-used on reload for restore. */
  uri: string;
  /** Client secret key as hex; persisted alongside uri for restore. */
  clientSkHex: string;
}

/**
 * Every `BunkerSigner` this app has closed. A signer cannot say so itself: its
 * `isOpen` is private in the pinned nostr-tools 2.19.4. A WeakSet, so a closed
 * signer is still collected once nothing else holds it.
 */
const closedSigners = new WeakSet<BunkerSigner>();

/**
 * Close a session's signer, and remember that it is closed — the one way every
 * live signer is closed (`closeBunkerTransport` and the sign-out in
 * ./signer.ts). The memory is what `superseded` reads: a call still pending on
 * this signer must not move the health flag when it fails.
 *
 * NEVER THROWS, AND IT MUST CATCH THE PROMISE, NOT THE CALL. `close()` is async
 * in 2.19.4, so a `try` around it catches nothing, and a signer closed twice
 * rejects — `close()` reads `this.subCloser`, which the first close ended.
 * Every reconnect after a failed ping closes one twice
 * (`closeStaleBunkerTransport`, then `activateBunkerSigner` over the same
 * adapter), and each used to leave an unhandled "Cannot read properties of
 * undefined (reading 'close')".
 */
export function closeBunkerSigner(inner: BunkerSigner): void {
  closedSigners.add(inner);
  try { Promise.resolve(inner.close()).catch(() => { /* already closed */ }); } catch { /* ignore */ }
}

/**
 * Wrap a connected BunkerSigner in the Window['nostr'] shape. Every call that
 * goes to the signer goes through trackBunkerCall so timeouts / errors flip the
 * stale flag for the reconnect UI, and three of those five also go through
 * withApprovalWait so a signer that queues the request for its user is asked
 * again rather than reported as having refused. `getPublicKey` goes to no one:
 * it answers the key the adapter was built with (below), so it is NOT a
 * liveness check — use `ping` (`pingBunkerAdapter`) for that.
 *
 * THE TWO DECRYPTS ARE DELIBERATELY LEFT OUT, and this is the inconsistency a
 * future reader will try to tidy away. Both of them already run inside a 10 s
 * cap that this module cannot see: `decryptWithTimeout` / `withDecryptTimeout`
 * in lib/nostr/signer.ts (NIP44_DECRYPT_TIMEOUT_MS), and lib/nostr/mutes.ts
 * puts the NIP-04 half through the same one. That cap is a `Promise.race`, so
 * it does not cancel what it outran. An approval loop underneath it would
 * therefore be unreachable — the outer race rejects at ten seconds with an
 * Error — AND would leave an orphaned loop firing re-issued requests at the
 * signer for another eighty, each one potentially a fresh prompt, with nobody
 * left to consume the answer. That is worse than not retrying at all.
 *
 * The cost is real and belongs on the record: on a signer that queues, a
 * private mute list, a private favorites half and a "Restore from Nostr" still
 * fail at ten seconds. Closing that means teaching `withDecryptTimeout` about
 * the bunker case FIRST, in signer.ts, and only then wrapping these two lines.
 *
 * The four encrypt/sign paths have no such outer cap — `wallet-backup.ts`,
 * `settings-backup.ts` and `favorites.ts` all await `requireNip44().encrypt`
 * bare — so the wait is reachable there. Re-issuing an encrypt produces a fresh
 * nonce, which is harmless because only one attempt ever returns and nothing in
 * this app compares ciphertexts.
 *
 * `pubkey` is the user's key, already known when the adapter is built: asked
 * of the signer on a sign-in, read from the session record on a restore. So
 * `getPublicKey` answers from it and never goes to the wire. On a sign-in that
 * changes nothing (nostr-tools caches its first answer); on a restore it is
 * what keeps the one `get_public_key` the restore skipped from being sent on
 * the first `window.nostr.getPublicKey()` instead.
 */
function adaptToWindowNostr(signer: BunkerSigner, pubkey: string): NonNullable<Window['nostr']> {
  /**
   * The liveness probe every call on THIS session hands to `trackBunkerCall`.
   *
   * Same method and same rules as `pingBunkerAdapter` — never throws, never
   * touches `bunkerStale` — but taking the signer directly, because here the
   * session is the live one rather than an adapter being considered for rebuild.
   * It is only ever reached after one of our own timeouts, so on a healthy call
   * it costs nothing at all.
   */
  const probe = async (): Promise<boolean> => {
    try {
      await withTimeout(signer.ping(), BUNKER_PING_TIMEOUT_MS, 'ping');
      return true;
    } catch {
      return false;
    }
  };
  /** Closed under a pending call — see `closeBunkerSigner` and `runBunkerCall`. */
  const superseded = (): boolean => closedSigners.has(signer);
  /**
   * MEASURE BEFORE SENDING, so the failure names itself.
   *
   * `sizedBy` reproduces the plaintext nostr-tools is about to encrypt — the
   * `params` a NIP-46 request carries, which for `sign_event` is the template
   * re-escaped as a JSON STRING inside another JSON document. Over the NIP-44
   * ceiling it rejects here, where the request has cost nothing and the error
   * can say which limit was hit, instead of inside the library, where the same
   * fault arrives as a bare `Error` indistinguishable from a dead socket.
   *
   * IT IS A GUARD, NOT A GATE: under the limit it does not change a single
   * call. And it deliberately does NOT try to shrink anything — a kind:3 is the
   * user's whole follow list and dropping entries from it to fit would publish
   * a list they never asked for, which CLAUDE.md forbids for reasons that
   * outlast this one.
   */
  const sizedBy = <T>(method: string, params: string[], run: () => Promise<T>): Promise<T> => {
    const bytes = nip46RequestBytes(method, params);
    if (bytes > NIP46_MAX_REQUEST_BYTES) {
      return Promise.reject(new BunkerRequestTooLargeError(bytes, NIP46_MAX_REQUEST_BYTES, method));
    }
    return run();
  };
  return {
    getPublicKey: () => Promise.resolve(pubkey),
    // The params are the ones nostr-tools itself builds for this method —
    // `sendRequest('sign_event', [JSON.stringify(event)])` — so the measurement
    // is of the real payload rather than of a shape that resembles it.
    signEvent: (template: EventTemplate): Promise<Event> =>
      sizedBy('sign_event', [JSON.stringify(template)], () =>
        withApprovalWait(() => signer.signEvent(template), `sign_event kind:${template.kind}`, { probe, superseded })) as Promise<Event>,
    nip04: {
      encrypt: (peerPubkey, plaintext) =>
        sizedBy('nip04_encrypt', [peerPubkey, plaintext], () =>
          withApprovalWait(() => signer.nip04Encrypt(peerPubkey, plaintext), 'nip04_encrypt', { probe, superseded })),
      // No approval wait — capped at 10 s by withDecryptTimeout above this. See
      // the block comment.
      //
      // IT STILL GETS THE PROBE, and that is the half of the fix that reaches
      // here. The outer 10 s race rejects long before this call's own bound, so
      // extending the wait is unreachable exactly as the block comment says —
      // but this call keeps running underneath, and when ITS clock expired it
      // used to mark the transport stale. That is why the banner appeared on its
      // own, with nobody touching anything: a private favorites half and a
      // private mute list are decrypted on every load for a user who has
      // unlocked them. The probe stops a capped decrypt from accusing a live
      // signer; it does not make the decrypt succeed.
      decrypt: (peerPubkey, ciphertext) =>
        trackBunkerCall(() => signer.nip04Decrypt(peerPubkey, ciphertext), 'nip04_decrypt', { probe, superseded }),
    },
    nip44: {
      encrypt: (peerPubkey, plaintext) =>
        sizedBy('nip44_encrypt', [peerPubkey, plaintext], () =>
          withApprovalWait(() => signer.nip44Encrypt(peerPubkey, plaintext), 'nip44_encrypt', { probe, superseded })),
      // No approval wait — capped at 10 s by decryptWithTimeout above this, and
      // the probe for the same reason as the NIP-04 half above.
      decrypt: (peerPubkey, ciphertext) =>
        trackBunkerCall(() => signer.nip44Decrypt(peerPubkey, ciphertext), 'nip44_decrypt', { probe, superseded }),
    },
  };
}

/**
 * Normalize a pasted bunker URI so we tolerate the cruft mobile clipboards
 * (and copy buttons in signers like Primal) tend to introduce:
 *   - leading/trailing whitespace, newlines from copy-paste UI
 *   - zero-width / BOM / NBSP characters that some "share sheet" flows
 *     prepend on iOS
 *   - uppercase hex in the bunker pubkey (NIP-46's reference regex is
 *     strict-lowercase; signers don't always agree)
 * Anything else is left intact so URL-encoded relay/secret values pass
 * through untouched.
 */
function sanitizeBunkerUri(input: string): string {
  // Strip whitespace + common invisible code points anywhere in the string.
  // \s covers ASCII + unicode whitespace; explicit escapes cover
  // ZWSP (U+200B), ZWNJ (U+200C), ZWJ (U+200D), BOM (U+FEFF), NBSP (U+00A0).
  let cleaned = input.replace(/[\s\u200B-\u200D\uFEFF\u00A0]/g, '');
  const m = cleaned.match(/^bunker:\/\/([0-9a-fA-F]{64})(.*)$/);
  if (m) {
    cleaned = `bunker://${m[1].toLowerCase()}${m[2]}`;
  }
  return cleaned;
}

/**
 * PASTE flow. Parses a bunker:// URI (or NIP-05 like name@example.com),
 * generates a fresh client secret, connects, and returns the adapter.
 *
 * `onAuthUrl` fires if the bunker requires the user to open an approval
 * URL during connect (Primal, nsec.app, Clave first-time flows).
 *
 * `left` is aborted when the person leaves this sign-in (closes the window, goes Back,
 * changes the link, starts over). The signer is then asked nothing more, and the attempt
 * ends and takes its sockets with it: at once, or, when the signer had said "not yet",
 * after the pause before the next question (8 s at most).
 */
export async function connectBunkerFromUri(
  uri: string,
  onAuthUrl?: (url: string) => void,
  left?: AbortSignal,
): Promise<BunkerAdapter> {
  const cleaned = sanitizeBunkerUri(uri);
  if (!cleaned) {
    throw new Error('Empty bunker URI. Paste a `bunker://…` URI from your remote signer.');
  }
  const pointer = await parseBunkerInput(cleaned);
  if (!pointer) {
    throw new Error(
      'Could not parse bunker URI. Expected `bunker://<64-hex-pubkey>?relay=…` or a NIP-05 like `name@domain`. ' +
        'On Primal: Settings → Keys → Remote Signer → copy the connection string.',
    );
  }
  // Reuse a previous attempt's clientSk on retry so an already-approved
  // bunker doesn't re-prompt. See pendingClientSks comment above.
  let clientSk = pendingClientSks.get(cleaned);
  if (!clientSk) {
    clientSk = generateSecretKey();
    pendingClientSks.set(cleaned, clientSk);
  }
  // Stable narrowed references after the null/undefined checks above.
  // TypeScript doesn't carry control-flow narrowing into closures, so we
  // capture explicit consts here that the `attempt` function can safely use.
  const sk = clientSk;
  const bp = pointer;
  // The link can name a relay that the warmed pairing holds a socket to.
  dropPairingWarmup();
  const startedAt = Date.now();
  let up = 0;
  const LEFT = 'This sign-in was left.';
  const gone = new Promise<never>((_, reject) => {
    left?.addEventListener('abort', () => reject(new Error(LEFT)), { once: true });
  });
  gone.catch(() => { /* read in `ask`, if a call is on its way */ });
  // Asked before each call too: `withApprovalWait` issues again after a pause.
  const ask = <T>(call: () => Promise<T>) => () => {
    if (left?.aborted) throw new Error(LEFT);
    return Promise.race([call(), gone]);
  };

  // Try to connect. If the relay subscription closes immediately (iOS
  // suspended the WebSocket while the user switched to Primal), wait 1s
  // and retry once with a shorter window. relay.primal.net buffers recent
  // ACKs, so the fresh subscription usually picks it up within a few
  // seconds. On any other error (timeout, parse failure) throw immediately.
  // **A FAILED handshake must take its transport down with it.** `fromBunker`
  // subscribes to the bunker relays the moment it is called, so an attempt that
  // then times out leaves a live subscription and up to four open sockets with
  // nothing holding a reference to them. The retry below made it two per call,
  // and the control that reaches this path is RECONNECT in the account menu —
  // pressed repeatedly on iOS, which suspends the socket. They accumulated for
  // the life of the tab until the relay refused the connection the reconnect
  // needed, which presents as the reconnect simply not working.
  async function attempt(timeoutMs: number): Promise<{ inner: BunkerSigner; pubkey: string; pool: SimplePool }> {
    if (left?.aborted) throw new Error(LEFT);
    const pool = newPool();
    const s = BunkerSigner.fromBunker(sk, bp, { onauth: safeAuthUrl(onAuthUrl), pool });
    try {
      // `connect` GOES THROUGH THE APPROVAL WAIT TOO, and leaving it out is the
      // same omission this file has now made twice — see the `get_public_key`
      // line below, which was excluded on the same reasoning and had to be put
      // back after a field report. A signer that queues answers EVERY method it
      // wants a tap for with an immediate `permission denied`, and `connect` is
      // the first method of the session, so on that signer the handshake never
      // reaches the call the wait protects. `isApprovalPending` fails closed on
      // anything that is not a bare string off the wire, so a timeout or a dead
      // transport still propagates on the first answer.
      await withApprovalWait(ask(() => s.connect()), 'connect', { handshake: true, silenceMs: timeoutMs });
      const pk = await withApprovalWait(ask(() => s.getPublicKey()), 'get_public_key', { handshake: true });
      up = relaysUp(pool);
      return { inner: s, pubkey: pk, pool };
    } catch (e) {
      up = relaysUp(pool);
      // Both halves, in that order, and neither may throw over the real error:
      // `close()` ends the subscription, `destroy()` closes the sockets.
      try { await s.close(); } catch { /* ignore */ }
      try { pool.destroy(); } catch { /* ignore */ }
      throw e;
    }
  }

  let conn: { inner: BunkerSigner; pubkey: string; pool: SimplePool };
  try {
    conn = await attempt(BUNKER_CONNECT_TIMEOUT_MS).catch(async (e: unknown) => {
      if (!isSubscriptionClosed(e)) throw e;
      await new Promise<void>(r => setTimeout(r, 1_000));
      return attempt(BUNKER_RECONNECT_TIMEOUT_MS);
    });
  } catch (e) {
    if (left?.aborted) throw e; // the person's choice, not a failure for the log
    logPair('link', e, bp.relays.length, up, startedAt);
    // No relay took the request: say WHICH (#1042). The error itself has no
    // message in WebKit, and the sheet showed "bunker connect failed".
    const text = noRelayText(e, bp.relays);
    throw text ? new Error(text) : e;
  }
  logPair('link', undefined, bp.relays.length, up, startedAt);

  pendingClientSks.delete(cleaned);
  return {
    inner: conn.inner,
    pool: conn.pool,
    pubkey: conn.pubkey,
    nostrApi: adaptToWindowNostr(conn.inner, conn.pubkey),
    uri: cleaned,
    clientSkHex: bytesToHex(sk),
  };
}

/** Drop the in-flight attempts (paste flow + nostrconnect generate flow) when
 *  the sign-in sheet closes — and PARK the nostrconnect pairing rather than
 *  forget it.
 *
 *  WHY PARK. Clave saves its connection row BEFORE it sends the ack
 *  (`runSingleConnect`), and stops re-sending the ack after ~15 s. So a user
 *  who approved, came back to a page that never heard the ack, and closed the
 *  sheet already has a row in Clave for this client key. Forgetting the key
 *  made the next try mint a new one, and Clave listed a second connection for
 *  one device (reproduced in `e2e:claveentries` 7). Kept, the next open offers
 *  the SAME key: Clave updates its row instead of adding one, and an ack that
 *  relay.powr.build still holds signs the user in with no second approval (7b).
 *
 *  Parked, not live: `hasPendingNostrConnect` ignores it, so a deliberate close
 *  does not land the next desktop sheet on the QR screen. It keeps the 10-minute
 *  TTL it was made with and is DELETED once past it (`sweepExpiredNostrConnect`,
 *  on every read and on page load), and any sign-in or sign-out discards it
 *  (`discardPendingNostrConnect`). The in-memory state still goes: the listener
 *  is the modal's to abandon, and the paste flow's memos are per attempt. */
export function clearPendingBunkerAttempts(): void {
  dropPairingWarmup();
  pendingClientSks.clear();
  nostrconnectMemo = null;
  const saved = sweepExpiredNostrConnect();
  if (saved) savePendingPairing({ uri: saved.uri, ts: saved.ts, parked: true });
  // Nothing shadows that memo any more. There used to be a Clave handoff record
  // beside it — which URI had already been handed to the app — because the
  // header row launched Clave itself and the modal had to know not to launch it
  // again. Reaching Clave is now an `<a href>` the user taps, so there is no
  // second launcher and nothing to keep in step.
}

/** Forget the nostrconnect pairing entirely, parked or not. Called when a
 *  sign-in of any kind succeeds and on sign-out: the pairing was for a sign-in
 *  that is now done, or a session the user has ended. */
export function discardPendingNostrConnect(): void {
  dropPairingWarmup();
  nostrconnectMemo = null;
  clearPendingPairing();
}

/**
 * Does this look like something `connectBunkerFromUri` could take?
 *
 * A cheap SHAPE test, not a parse — `sanitizeBunkerUri` + `parseBunkerInput`
 * below do the real work and throw usefully. This exists so a clipboard read can
 * tell "the user copied their bunker URI" from "the user last copied a shopping
 * list", and decline to fire a connect attempt at the latter. Failing it costs
 * a hint; passing junk costs a real error message, so it is deliberately loose
 * on the two forms NIP-46 allows.
 */
export function looksLikeBunkerInput(text: string): boolean {
  const t = text.trim();
  if (!t || t.length > 2000) return false;
  if (/^bunker:\/\//i.test(t)) return true;
  // The NIP-05 form the paste box already accepts, e.g. name@example.com.
  return /^[^\s@]+@[^\s@.]+\.[^\s@]+$/.test(t);
}

// Session-scoped memo for the GENERATE flow. iOS Safari kills the
// fromURI subscription the moment the user backgrounds Safari to scan
// the QR with Primal — so the connect event Primal sends back can land
// while we have no listener, raising "subscription closed before
// connection was established." On retry we want the SAME clientSk +
// URI so:
//   1. The QR the user already scanned in Primal is still valid (no
//      need to re-scan).
//   2. Primal sees the second subscription as a re-listen for the same
//      pairing and (with relays that buffer recent events) can replay
//      the connect event we missed.
let nostrconnectMemo:
  | { uri: string; clientSk: Uint8Array; secret: string }
  | null = null;

/**
 * One live listener on the session's pairing.
 *
 * `abandon` is the half that is easy to leave out and expensive to. A pairing
 * outlives its listener: the URI, the client key and the secret are memoized
 * and reused, while the SUBSCRIPTION behind them is replaced whenever the page
 * comes back from the signer app and cannot trust the socket it left with. The
 * replacement must not be added to the old one — see `abandon`'s own comment
 * for why closing is not the same as logging out, and NOSTRCONNECT_RELAYS for
 * why an abandoned socket is not free on iOS.
 */
export type NostrConnectAttempt = {
  uri: string;
  ready: Promise<BunkerAdapter>;
  /** Close this listener and destroy its sockets. Safe to call twice. */
  abandon: () => void;
};

/**
 * GENERATE flow. Creates a nostrconnect:// URI for the user to paste into
 * their remote signer; the returned promise resolves once the signer
 * connects back.
 *
 * The URI carries `perms` (NOSTRCONNECT_PERMS), so the methods this app uses
 * are granted once on the signer's approval screen rather than prompted for on
 * every call. It did not, once, and `withApprovalWait` is the machinery that
 * bought.
 *
 * On a retry within the same session (memo present), reuses the
 * previously generated clientSk + URI so the QR the user already
 * scanned remains valid — and the caller `abandon()`s the attempt it is
 * replacing first.
 */
/**
 * The session's `nostrconnect://` URI, WITHOUT opening a subscription.
 *
 * `startNostrConnect` builds its `ready` eagerly — `BunkerSigner.fromURI`
 * subscribes inside the constructor path — so calling it merely to read the URI
 * leaves a live transport behind. That matters because a caller that only wants
 * to build a deep link would then have TWO subscriptions on one pairing, and
 * both would resolve on the single ack: two `finalizeBunkerLogin` calls, two
 * transports, and the second closing the first out from under it.
 *
 * The header's Clave row is exactly that caller — it needs the URI inside the
 * click, for the app-scheme activation, and wants the sign-in modal that mounts
 * afterwards to own the one subscription. So the memo is created here and both
 * paths read it.
 */
export function nostrConnectUri(): string {
  return ensureNostrConnectMemo().uri;
}

/** Is there a pairing this device was in the middle of, still inside its TTL?
 *  Read WITHOUT creating one — the sign-in modal uses it to decide whether to
 *  resume a handshake the page lost, and asking must not manufacture the thing
 *  it is asking about. */
export function hasPendingNostrConnect(): boolean {
  if (nostrconnectMemo) return true;
  const saved = sweepExpiredNostrConnect();
  // A PARKED pairing is one the user closed the sheet on: kept for reuse, never
  // a reason to open the sheet on its QR screen.
  return !!saved && !saved.parked;
}

// How long a pairing stays resumable across a page load. Deliberately longer
// than NOSTRCONNECT_TIMEOUT_MS: the promise giving up is not the same event as
// the pairing becoming unusable, and after a navigation the user needs time to
// come back and press "again". Same distinction AMBER_PENDING_TTL_MS draws.
const NC_PENDING_TTL_MS = 10 * 60_000;

/** The stored pairing if it is inside its TTL; an expired one is DELETED, not
 *  just ignored. A parked key may be one the signer already approved (Clave
 *  saves its row before the ack), so it must not outlive the reason it was kept.
 *  Run on every read and once per page load (below). */
function sweepExpiredNostrConnect(): ReturnType<typeof storage.ncPending.get> {
  const saved = storage.ncPending.get();
  if (!saved) return null;
  if (Date.now() - saved.ts < NC_PENDING_TTL_MS) return saved;
  clearPendingPairing();
  return null;
}
// After the sealed key's migration, so an expired pairing's key goes with it.
if (typeof window !== 'undefined') void bunkerKeysReady().then(() => { sweepExpiredNostrConnect(); });

/** The client pubkey a `nostrconnect://` URI names (its host), lower-case. */
function nostrConnectClientPk(uri: string): string | null {
  const m = /^nostrconnect:\/\/([0-9a-f]{64})(?:[/?]|$)/i.exec(uri);
  return m ? m[1].toLowerCase() : null;
}

// How long a pairing screen waits for the sealed key of a stored pairing
// before it gives up on resuming it. The read takes milliseconds. A cold
// WebKit can take seconds per IndexedDB open, and the preload reads the bunker
// key and then this one through one queue, each open bounded at 5 s
// (OPEN_TIMEOUT_MS, local-key-store.ts): 8 s covers one slow open beside a
// fast one. Past it the store has failed, and a new pairing is the honest
// fallback. (2.5 s lost the WebKit probe's 3 s-per-open case.)
const NC_KEY_WAIT_MS = 8_000;

/**
 * Resolves once a stored pairing's client key is readable, so a screen that
 * prepares a pairing RESUMES the one the signer may already have approved
 * instead of minting a new one beside it. Before 2026-12-15 the key sat in the
 * same localStorage record as the URI and was there synchronously; it is
 * sealed now (bunker-keys.ts), and its read lands after the page loads. A sheet
 * opened first — an app reopened after the user approved in Clave — minted a
 * new pairing, so Clave's approval was for a key the page had already dropped.
 *
 * With nothing to resume, it waits until the page knows which pairing relays
 * answer (`warmPairingRelays`), so the new URI names no dead one. A pairing that
 * exists keeps its URI: the signer may hold it.
 *
 * Never rejects; time-limited. Only for a prepare that does not navigate: a tap
 * that launches a signer app must keep its user activation and does not wait.
 */
export async function nostrConnectReady(): Promise<void> {
  if (typeof window === 'undefined' || nostrconnectMemo) return;
  if (sweepExpiredNostrConnect() && !pendingClientSk()) {
    await new Promise<void>((resolve) => {
      const t = setTimeout(resolve, NC_KEY_WAIT_MS);
      void bunkerKeysReady().then(() => { clearTimeout(t); resolve(); });
    });
  }
  // Asked again: another screen can have made the pairing during that wait.
  if (nostrconnectMemo || (storage.ncPending.get() && pendingClientSk())) return;
  await warmPairingRelays();
}

function ensureNostrConnectMemo(): { uri: string; clientSk: Uint8Array; secret: string } {
  if (nostrconnectMemo) return nostrconnectMemo;
  // RESUME A PAIRING THIS TAB HAS LOST. Module state dies with the document,
  // and handing the URI to a signer app can navigate the tab — measured on an
  // iPhone, where Clave ended up holding an approved connection the page knew
  // nothing about. Reusing the persisted clientSk is what lets the signer
  // recognise an already-approved client and re-ack without a second approval;
  // minting a fresh one here would make that recovery impossible.
  const saved = sweepExpiredNostrConnect();
  // The key is sealed and was preloaded at module load (bunker-keys.ts). Not
  // read yet, or unreadable: this pairing cannot be resumed, so a new one is
  // made (the cost is a second row in the signer's list, never a wrong key).
  const savedSk = saved ? pendingClientSk() : null;
  if (saved && savedSk) {
    try {
      const sk = hexToBytes(savedSk);
      // THE KEY MUST BE THIS URI'S KEY. The URI is in localStorage and the key
      // is sealed in IndexedDB: two writes, and only the first is synchronous.
      // A page that dies before its sealed write lands (an app closed while the
      // user is in Clave) leaves the NEW pairing's URI beside an OLDER pairing's
      // key. Resumed as one, the sheet hands Clave that URI and listens on the
      // other key's pubkey: Clave's approval reaches nobody, on every try, for
      // the whole TTL. A mismatch is a pairing that cannot be resumed (#919).
      if (getPublicKey(sk) !== nostrConnectClientPk(saved.uri)) throw new Error('pairing key does not match its URI');
      const restored = {
        uri: saved.uri,
        clientSk: sk,
        // The secret only matters for verifying the ack we already missed; the
        // URI carries the one the signer will echo, so an empty value here is
        // never compared against anything.
        secret: '',
      };
      nostrconnectMemo = restored;
      // In use again, so no longer parked: a reload from here resumes it.
      if (saved.parked) savePendingPairing({ uri: saved.uri, ts: saved.ts });
      return restored;
    } catch {
      clearPendingPairing();
    }
  }
  const clientSk = generateSecretKey();
  const clientPubkey = getPublicKey(clientSk);
  // Random secret echoes back from the bunker's "connect" reply so we know
  // the connection paired correctly (NIP-46 requires this).
  const secret = bytesToHex(generateSecretKey()).slice(0, 16);
  // See the `url` field below for why this is the live origin rather than
  // BRAND.origin, and why the fallback exists at all.
  const origin = typeof window !== 'undefined' ? window.location.origin : BRAND.origin;
  const uri = createNostrConnectURI({
    clientPubkey,
    relays: pairingWarmup?.relays ?? NOSTRCONNECT_RELAYS,
    secret,
    // WHAT THE SIGNER IS BEING ASKED TO GRANT, once, on its approval screen.
    // See NOSTRCONNECT_PERMS: leaving this off makes a signer that prompts per
    // call queue every later request for a tap.
    perms: NOSTRCONNECT_PERMS,
    // `wireName`, NOT `displayName`, and the reason is the encoder rather
    // than taste: createNostrConnectURI builds the query with
    // URLSearchParams, which writes a space as `+`. Amber percent-decodes and
    // leaves `+` alone, so "Boost Me Bitch" reached its approval screen as
    // "Boost+Me+Bitch" — measured on a Pixel 6, Amber 6.5.2. That screen is
    // where a user decides whether to trust this app, so the name has to be
    // right. `wireName` is the brand's no-spaces form and already serves the
    // same purpose in the boostagram `app_name` and the note `client` tag.
    //
    // It also keeps the two deploys apart in Amber's CONNECTION LIST, which
    // is not a bonus but the second half of the same measurement: Amber keys
    // a connection by this name, so while both deploys sent the identical
    // string it offered to REPLACE the existing connection — the live site's
    // signer link — when the other one signed in.
    name: BRAND.wireName,
    // WHO THE SIGNER SAYS IS ASKING. Without this Clave's approval sheet
    // headlines the raw client pubkey — `b6ce606e…fc96` — with our name below
    // it as an unverified self-claim. Conduit send it and their sheet reads
    // `shop.conduit.market`; screenshots of the two side by side are what
    // found this. It is the one field on that screen the user can check
    // against their own address bar, so omitting it makes the most important
    // decision in the flow harder for no reason.
    //
    // THE LIVE ORIGIN, NOT `BRAND.origin`, and that is deliberate. This is a
    // security prompt: it must describe where the request actually came from.
    // Printing the canonical domain while the user stands on a preview deploy
    // would be the app asserting something they cannot confirm — which is
    // exactly what the signer's own "unverified" label is warning about. The
    // cost is that a preview host earns its own entry in the signer's
    // connection list, which is the honest outcome rather than a bug.
    //
    // BRAND.origin is the fallback for a non-browser caller. `lib/brand.ts` is
    // still the only place a brand STRING may come from; a runtime origin is
    // not one.
    url: origin,
    // Same screen, same reason. A signer that has an icon renders it; one that
    // does not falls back to initials in a coloured circle, which is what ours
    // has been showing. Served from the origin above so the two always agree,
    // and it is the manifest's 192px PNG rather than the SVG because signers
    // render these in a native image view.
    image: `${origin}${BRAND.iconDir}/icon-192.png`,
  });
  nostrconnectMemo = { uri, clientSk, secret };
  savePendingPairing({ uri, ts: Date.now() }, bytesToHex(clientSk));
  return nostrconnectMemo;
}

export function startNostrConnect(
  onAuthUrl?: (url: string) => void,
): NostrConnectAttempt {
  const { uri, clientSk } = ensureNostrConnectMemo();
  const memoUri = uri;
  // Our pool, for the reason on `BunkerAdapter.pool`: this flow waits up to
  // NOSTRCONNECT_TIMEOUT_MS for a signer that may never scan the QR at all, so
  // the abandoned-transport case is the EXPECTED one here rather than the
  // exception. Built OUT HERE rather than inside the async body so `abandon`
  // below can reach it — that is the whole reason for the hoist.
  //
  // `newPool()` and never `new SimplePool()`, like every other pool in this
  // file: it installs the patch `lib/nostr/relay-socket.ts` applies to the
  // pinned nostr-tools, without which a failed connect leaks a CONNECTING
  // socket. That matters most HERE — this is the flow that opens a pool per
  // pairing attempt and abandons the ones a foreground return replaces.
  const relays = new URL(memoUri).searchParams.getAll('relay');
  const pool = takePairingPool(relays);
  const startedAt = Date.now();
  let up = 0;
  let listener: BunkerSigner | null = null;
  let abandoned = false;
  // "This attempt WON." The transport it returned is the app's live signer from
  // that moment, so `abandon` must become a no-op — see its guard.
  let succeeded = false;
  const ready = (async () => {
    let signer: BunkerSigner;
    try {
      signer = await BunkerSigner.fromURI(
        clientSk,
        memoUri,
        { onauth: safeAuthUrl(onAuthUrl), pool },
        NOSTRCONNECT_TIMEOUT_MS,
      );
    } catch (e) {
      up = relaysUp(pool);
      try { pool.destroy(); } catch { /* ignore */ }
      throw e;
    }
    listener = signer;
    // A handshake that lands after `abandon` must take itself down rather than
    // hand back a live adapter. Its replacement owns the pairing now, and two
    // adapters on one pairing is what `abandon` exists to prevent.
    if (abandoned) {
      try { await signer.close(); } catch { /* ignore */ }
      try { pool.destroy(); } catch { /* ignore */ }
      throw new Error('This pairing attempt was replaced by a newer one.');
    }
    let pubkey: string;
    try {
      // THE HANDSHAKE'S OWN get_public_key NEEDS THE APPROVAL WAIT TOO. This
      // was a deliberate exclusion once, on the reasoning that the connect paths
      // own their own timeouts and a retry underneath one would stall sign-in.
      // Without the retry an error answer does not stall sign-in, it FAILS it.
      //
      // The field report behind this — the phone listing `get_public_key` twice
      // with a green tick while this page showed "no permission" — was read as
      // Clave answering with an error first. It was a SECOND signer app holding
      // the same key (Amber) answering faster, which `holdErrorsForResult` now
      // handles underneath this call; see docs/signers.md, "Two signer apps,
      // one key".
      //
      // `withApprovalWait` keeps BUNKER_CALL_TIMEOUT_MS per attempt, so the
      // only behaviour added is the re-issue, and only on an approval-pending
      // answer. A terminal refusal still throws on the first response.
      pubkey = await withApprovalWait(() => signer.getPublicKey(), 'get_public_key', { handshake: true });
      up = relaysUp(pool);
    } catch (e) {
      up = relaysUp(pool);
      try { await signer.close(); } catch { /* ignore */ }
      try { pool.destroy(); } catch { /* ignore */ }
      throw e;
    }
    // The memo goes now; the stored pairing stays until the session's key is
    // sealed (`finalizeBunkerLogin`), so a page that dies in between can
    // still resume it.
    nostrconnectMemo = null;
    succeeded = true;
    return {
      inner: signer,
      pool,
      pubkey,
      nostrApi: adaptToWindowNostr(signer, pubkey),
      uri,
      clientSkHex: bytesToHex(clientSk),
    };
  })();
  const abandon = () => {
    // A WINNING ATTEMPT CANNOT BE ABANDONED, and this guard is the difference
    // between tidying up and signing the user straight back out. Once `ready`
    // has resolved, this pool and this subscription ARE the app's live signer —
    // `finalizeBunkerLogin` installed them as `window.nostr`. A caller cannot
    // reasonably know that: the sign-in modal closes an attempt whenever it
    // starts another or the user dismisses it, and the winner is holding the
    // handle at exactly that moment.
    if (succeeded || abandoned) return;
    abandoned = true;
    // CLOSE, NEVER LOGOUT. `close()` ends this listener's kind:24133
    // subscription; `logout()` is a NIP-46 method that tells the signer to
    // forget the client — and the client key is SHARED with the replacement
    // listener, because the whole point is to keep the pairing the user already
    // approved. Logging out here would revoke the approval they just gave.
    // Conduit make the same distinction, in the same place, for the same
    // reason: "Never logout a superseded listener: its key may now belong to
    // the winning listener for this same pairing."
    try { void listener?.close(); } catch { /* ignore */ }
    try { pool.destroy(); } catch { /* ignore */ }
  };
  // `ready` rejects when the attempt is abandoned, and nothing may be left
  // holding that rejection: an abandoned attempt is routine, not a fault, and
  // gets no log line. The caller's own handler reports what matters.
  ready.then(
    () => logPair('code', undefined, relays.length, up, startedAt),
    (e: unknown) => { if (!abandoned) logPair('code', e, relays.length, up, startedAt); },
  );
  return { uri, ready, abandon };
}

export type StoredBunker = { kind: 'live'; adapter: BunkerAdapter } | { kind: 'gone'; way: SignerEndWay } | { kind: 'locked' };

/**
 * On page reload, rebuild the BunkerSigner from the persisted URI +
 * client secret. The signer's transport (NIP-04 DMs over a relay) is
 * stateless on the wire, so passing the same clientSk lets us resume
 * without a new auth round-trip.
 *
 * `gone`: the session can never work again, and `way` says what proved it
 * (./session-end.ts). It DELETES NOTHING: the caller ends the session, and until
 * then the next load can find the same proof. `locked`: the client key did not open
 * on this load, which proves nothing. Throws when the signer or its relay fails.
 *
 * A nostrconnect:// URI is `badpointer`: we don't have the bunker pubkey to
 * reconnect to in that case — the bunker has to initiate. In practice users
 * paste a bunker:// or get one from the GENERATE flow's resolved
 * BunkerPointer; we persist the bunker:// form below.
 */
export async function restoreBunkerFromStorage(): Promise<StoredBunker> {
  const cached = storage.bunker.get();
  if (!cached) return { kind: 'gone', way: 'nopointer' };
  // The client key is sealed (bunker-keys.ts).
  const sk = await readBunkerClientSk();
  if (sk.kind === 'error') return { kind: 'locked' };
  if (sk.kind === 'gone') return { kind: 'gone', way: sk.dead ? 'deadkey' : 'nokey' };
  let pointer: BunkerPointer | null = null;
  try {
    pointer = await parseBunkerInput(cached.uri);
  } catch {
    pointer = null;
  }
  if (!pointer) return { kind: 'gone', way: 'badpointer' };
  const clientSk = hexToBytes(sk.sk);
  const bp = pointer;
  // ONE QUESTION, NOT TWO, when the record names the user's key (Chad,
  // 2026-12-16: "1-step"). Each request is a push Clave must wake for and
  // answer, and the user's pubkey cannot change under one session: the signer
  // named it when the session was made, and it was written down then
  // (`saveBunkerSession`). Nothing compared this answer with the identity on
  // the page (`bmb:npub`) before, so skipping it removes no check. A record
  // from before 2026-12-16 has no pubkey: it asks, and the answer is written
  // back below, so only its first restore costs two.
  //
  // ONLY WHEN IT IS THE SIGNED-IN USER'S KEY. The record is a second copy of
  // the key `bmb:npub` already holds; when the two disagree, neither is trusted
  // and the signer is asked, as the local-key restore refuses the same
  // mismatch (`readLocalKey`, ./auth.ts).
  const knownPubkey = cached.pubkey && nip19.npubEncode(cached.pubkey) === storage.npub.get() ? cached.pubkey : null;
  // Same ownership and same teardown as `connectBunker`'s attempt above — and
  // this is the one the Reconnect button actually calls.
  async function attempt(timeoutMs: number): Promise<{ inner: BunkerSigner; pubkey: string; pool: SimplePool }> {
    const pool = newPool();
    const s = BunkerSigner.fromBunker(clientSk, bp, { pool });
    try {
      // Same wrap as `connectBunkerFromUri`'s attempt, and this is the site it
      // matters most on: this one runs UNPROMPTED on every page load, so the
      // user is not standing in front of a sign-in modal waiting for it. On a
      // signer that queues, a bare `connect` turns an approval the user has not
      // been asked for yet into `'unreachable'` — the app then says "no answer
      // from your signer" about a signer that answered.
      await withApprovalWait(() => s.connect(), 'reconnect', { silenceMs: timeoutMs });
      const pk = knownPubkey ?? await withApprovalWait(() => s.getPublicKey(), 'get_public_key');
      return { inner: s, pubkey: pk, pool };
    } catch (e) {
      try { await s.close(); } catch { /* ignore */ }
      try { pool.destroy(); } catch { /* ignore */ }
      throw e;
    }
  }
  let conn: { inner: BunkerSigner; pubkey: string; pool: SimplePool };
  try {
    // 30 s OF SILENCE, NOT THE SIGN-IN'S 90. Nobody has to approve a pairing that exists;
    // what this meets is a phone signer that slept through the question, and only asking
    // again reaches it. The retry ladder (./auth.ts) does that 2 s after this gives up.
    conn = await attempt(BUNKER_CALL_TIMEOUT_MS);
  } catch (e) {
    if (!isSubscriptionClosed(e)) throw e;
    await new Promise<void>(r => setTimeout(r, 1_000));
    conn = await attempt(BUNKER_RECONNECT_TIMEOUT_MS);
  }
  // Write the answer back for the next restore — only into the record it was
  // asked for, still as it was read: a pairing or a sign-in made during the
  // restore (up to 90 s) is not this one. And never over a plaintext `clientSk`
  // a tab on an older build wrote meanwhile: `set` writes `{ uri, pubkey }`
  // only, so it would drop that newer key before the migration moves it.
  const now = storage.bunker.get();
  if (knownPubkey === null && now?.uri === cached.uri && now.pubkey === cached.pubkey
    && storage.bunker.legacyClientSk() === null) {
    storage.bunker.set({ uri: cached.uri, pubkey: conn.pubkey });
  }
  return {
    kind: 'live',
    adapter: {
      inner: conn.inner,
      pool: conn.pool,
      pubkey: conn.pubkey,
      nostrApi: adaptToWindowNostr(conn.inner, conn.pubkey),
      uri: cached.uri,
      clientSkHex: sk.sk,
    },
  };
}

/**
 * Convert the GENERATE flow's adapter (whose `uri` is nostrconnect://)
 * into a persistable bunker:// pointer once the signer has actually
 * connected. After connect we know the bunker's pubkey + relays from the
 * underlying signer, so we can build a bunker:// URI for restore.
 */
export function bunkerUriForRestore(adapter: BunkerAdapter): string {
  // If it's already bunker://, keep it.
  if (adapter.uri.startsWith('bunker://')) return adapter.uri;
  // Otherwise build one from the underlying signer's BunkerPointer.
  const bp = adapter.inner.bp;
  const params = new URLSearchParams();
  for (const r of bp.relays) params.append('relay', r);
  if (bp.secret) params.set('secret', bp.secret);
  return `bunker://${bp.pubkey}?${params.toString()}`;
}
