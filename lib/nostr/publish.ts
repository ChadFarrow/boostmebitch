import { nip19, type Event, type EventTemplate, type SimplePool } from 'nostr-tools';
import { withPool } from './pool';
import { activeNostr, isAmberActive, isExtensionSigner, ownSignerMissing, subscribeSigner, type Nip44Api } from './signer';
import { signerOnItsWay } from './auth';
import { asksSignerOnce } from './bunker';
import { sessionNow } from './session-end';
import { storage } from '../storage';
import { trackPending } from './debounced-publish';
import { endFeedPauses } from './feed-pause';
import { OWN_RELAY } from '../beta';
import type { OwnSend } from './own-relay';

export interface PublishedNote {
  id: string;
  nevent: string;        // bech32 nevent for shareable link
  /** The relays of the list that took it, which the screen counts. `OWN_RELAY` stands here only
   *  when none of them did, and never in `failedRelays`. */
  acceptedRelays: string[];
  failedRelays: string[];
  /**
   * What each relay of `failedRelays` said, same order: the relay's own words or the library's.
   * A STRANGER'S TEXT: show it to the person who published, as text, and never log it or store
   * it where somebody else reads it.
   */
  failedReasons: string[];
  event: Event;          // the signed source event — lets callers build an optimistic note without a refetch
}

/** Thrown by {@link assertPublished}. Distinct from a signing rejection, which
 *  is the user saying no and must not be reported as a relay problem. */
export class NoRelayAcceptedError extends Error {
  constructor(what: string) {
    super(`${what}: no relay accepted the event`);
    this.name = 'NoRelayAcceptedError';
  }
}

/**
 * Throw unless the event reached at least one relay.
 *
 * `publishSignedEvent` resolves with per-relay results and NEVER rejects, so an
 * unchecked `await` cannot tell "stored on five relays" from "refused by every
 * one of them". That gap is invisible at the call site and expensive wherever a
 * successful publish is recorded as durable state.
 *
 * The favorites baseline is exactly such a place, and it shipped broken: the
 * baseline was written on the strength of this promise merely resolving, so a
 * publish that reached nobody still entered it. From then on
 * `adds = local − baseline` is empty for that id and **the favorite is never
 * published again, on any subsequent toggle, forever** — while the UI reported
 * a successful sync. Losing a publish is recoverable only if the next one
 * retries it, and recording the baseline is precisely what stops it retrying.
 */
export function assertPublished(note: PublishedNote, what: string): PublishedNote {
  if (note.acceptedRelays.length === 0) throw new NoRelayAcceptedError(what);
  return note;
}

/** Thrown by {@link signAndPublish} when its `signal` fires before the signer
 *  answered. Nothing was published, and nothing will be: a signature that
 *  arrives afterwards is dropped. */
export class SignStoppedError extends Error {
  constructor() {
    super('stopped waiting for the signer; nothing was published');
    this.name = 'SignStoppedError';
  }
}

/**
 * `p`, unless `signal` fires first. A NIP-07 extension that goes away does not
 * reject, it HANGS — iOS Safari kills its background mid-request — so without
 * this a caller has no way out but a reload. The late value is discarded.
 */
export function unlessStopped<T>(p: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return p;
  if (signal.aborted) {
    p.catch(() => {});
    return Promise.reject(new SignStoppedError());
  }
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(new SignStoppedError());
    signal.addEventListener('abort', stop, { once: true });
    p.then(
      (v) => { signal.removeEventListener('abort', stop); resolve(v); },
      (e) => { signal.removeEventListener('abort', stop); reject(e); },
    );
  });
}

/** So long a press waits for a signer that is on its way. A phone is first woken by a push. */
const PRESS_SIGNER_WAIT_MS = 10_000;
const PRESS_LOOK_MS = 200;

/**
 * THE SIGNER OF A PRESS THAT CAME BEFORE IT. The page is on the screen long before a remote
 * signer has answered its `connect`, and a press in that time said "No Nostr signer available"
 * about a signer that was there some seconds later. The one place for it: every press that signs
 * reads `activeNostr() ?? (await lateSigner(signal))`, in that form, because with a signer
 * present nothing may stand before the request (`askSignerOnce` covers only what is called
 * before the first `await`). docs/signers.md, "A press waits for a signer that is on its way".
 *
 * `undefined`, and at once, when none is on its way: the caller says so as before. The same after
 * `PRESS_SIGNER_WAIT_MS`. Throws `SignStoppedError` when `signal` fires, and when the session of
 * the press ended or became another one: a press belongs to the account that made it, so the next
 * account's signer is not even asked.
 */
export async function lateSigner(signal?: AbortSignal): Promise<Window['nostr'] | undefined> {
  if (asksSignerOnce() || !signerOnItsWay()) return undefined;
  const [session, npub, kind] = [sessionNow(), storage.npub.get(), storage.signer.get()];
  const over = () => signal?.aborted || sessionNow() !== session || storage.npub.get() !== npub || storage.signer.get() !== kind;
  const until = Date.now() + PRESS_SIGNER_WAIT_MS;
  await new Promise<void>((resolve) => {
    const look = () => {
      if (!over() && ownSignerMissing() && Date.now() < until && signerOnItsWay()) return;
      clearInterval(poll);
      off();
      resolve();
    };
    // The poll sees all the ends of the wait. The listener only makes the good one quick: see
    // `signerOnItsWay` for why it asks nothing else.
    const poll = setInterval(look, PRESS_LOOK_MS);
    const off = subscribeSigner(() => { if (!ownSignerMissing()) look(); });
  });
  if (over()) throw new SignStoppedError();
  if (ownSignerMissing()) return undefined;
  const nostr = activeNostr();
  // A sign-in installs its signer BEFORE the session counts as another one, so the signer says
  // whose it is. That asks nobody: a remote signer's adapter and a local key know it.
  if (!nostr || isAmberActive() || nip19.npubEncode(await nostr.getPublicKey()) !== npub || over()) throw new SignStoppedError();
  return nostr;
}

/** Thrown by {@link signAndPublish} when the signature is not `owner`'s. Nothing
 *  was published. */
export class WrongSignerError extends Error {
  constructor() {
    super('the signer answered with another account\'s key; nothing was published');
    this.name = 'WrongSignerError';
  }
}

/**
 * Encrypt `plaintext` to `owner`'s own key, and refuse when the signer is on
 * another account by then. Use it for every event that replaces a stored one
 * with content its author must be able to open again: a wallet backup, the
 * settings, the private half of a list.
 *
 * WHY THE SIGNATURE CHECK IS NOT ENOUGH. The encrypt and the signature are two
 * requests, often two prompts, and a browser extension can change its account
 * between them. A text encrypted by B and signed by A passes `owner`, replaces
 * A's good copy, and A cannot open it. The ciphertext does not say who wrote it.
 *
 * So an extension is asked for its account right after the encrypt, which it
 * answers without a prompt for a site it already knows. Not a decrypt of what it
 * just wrote: that would put a seed phrase in a second prompt. The other signers
 * are not asked: each one holds one account for the whole session, and Amber and
 * a remote signer would open another app for it.
 */
export async function encryptForOwner(
  owner: string,
  api: Pick<Nip44Api, 'encrypt'>,
  plaintext: string,
): Promise<string> {
  const content = await api.encrypt(owner, plaintext);
  if (isExtensionSigner() && (await activeNostr()?.getPublicKey()) !== owner) {
    throw new WrongSignerError();
  }
  return content;
}

// Sign + publish a single event template across the given relays. Used by
// both publishBoostNote (kind:1) and the shared favorites list (kind:30078).
//
// `signal` is opt-in and gates the SIGNATURE only: fired before the signer
// answers, it rejects with SignStoppedError and nothing is ever published —
// a signature that arrives afterwards is dropped. Once the publish has begun
// it changes nothing (relay publishes carry their own timeouts). Without it
// the wait is unbounded, as it always was; the episode like passes one so a
// hung extension has a way out short of a reload.
//
// `onSigned` fires once the signer has answered and before any relay gets the
// event, so a caller can tell "waiting on the signer" from "waiting on the
// relays" — the episode like's WAITING label blamed the signer for both.
//
// `owner` is the hex pubkey whose event this is. The signer is whatever is
// active when it answers, and an extension or a remote signer can change
// accounts by itself, so an account's list could go out under another
// account's key — and a replaceable event signed that way REPLACES that
// account's own, with no undo (#785). Checked on the signature, the one thing
// every signer kind returns, and it costs no extra prompt. Pass it for every
// replaceable event that carries a whole list.
//
// `settle: 'first'` resolves on the FIRST relay that accepts — see
// `publishSignedEvent`. Opt-in; every other caller waits for all relays.
//
// `send` replaces the send itself — see `PublishSend`. Boost notes and quiet records (3369) only.
//
// `own` sends it to the app's own relay too — see `ownSend` (own-relay.ts).
export async function signAndPublish(
  template: EventTemplate,
  relays: string[],
  opts: {
    signal?: AbortSignal; onSigned?: () => void; settle?: PublishSettle; owner?: string; send?: PublishSend;
    own?: OwnSend | null;
    /** Asked after the signature and before any relay: a throw publishes nothing. For a fact that
     *  can change while a person looks at their signer (a clip whose name was hidden meanwhile). */
    beforePublish?: (signed: Event) => Promise<void>;
  } = {},
): Promise<PublishedNote> {
  // Not in `trackPending`: a sign-out ends this wait, so it has nothing to ask about.
  const nostr = activeNostr() ?? (await lateSigner(opts.signal));
  if (!nostr) {
    throw new Error('No Nostr signer available');
  }
  // Counted while the signer has it, so a sign-out asks first (`useSignOut`).
  const signed = await trackPending(unlessStopped(nostr.signEvent(template), opts.signal));
  if (opts.signal?.aborted) throw new SignStoppedError();
  if (opts.owner && signed.pubkey !== opts.owner) throw new WrongSignerError();
  if (opts.beforePublish) await opts.beforePublish(signed);
  opts.onSigned?.();
  return publishSignedEvent(signed, relays, opts.settle, opts.send, opts.own);
}

/**
 * When `publishSignedEvent` resolves. `'all'` waits for every relay to accept,
 * refuse or time out; `'first'` resolves on the first acceptance, or once every
 * relay has settled when none accepts.
 */
export type PublishSettle = 'all' | 'first';

/** The longest that a send which no relay of the list took waits for `OWN_RELAY`. */
const OWN_ONLY_WAIT_MS = 5000;

/**
 * How an event goes out: one promise per relay of `relays`, IN THAT ORDER, because
 * `publishSignedEvent` names each result by its place. The default sends to all at once;
 * a boost note has an order (`sendBoostNote`, boost-relay.ts).
 */
export type PublishSend = (pool: SimplePool, signed: Event) => Promise<unknown>[];

// Publish an already-signed event across the given relays. Split out of
// signAndPublish so callers that obtain a signature elsewhere — e.g. the
// site-key path, which signs server-side (app/api/nostr/site-sign) — can reuse
// the identical relay-fan-out + PublishedNote assembly.
//
// WITH `settle: 'first'`, THE SLOWEST RELAY NO LONGER SETS THE PACE. The default
// waits on every relay in the publish set — up to 20, each with nostr-tools'
// own 4.4 s publish timeout on top of its connect — so one slow relay held an
// episode like on screen for seconds after another relay had already stored it.
// The remaining publishes keep running on the shared pool, which is never
// closed; only the wait for them ends. `acceptedRelays` is then a LOWER BOUND
// (the relays that had accepted when it resolved), which is all
// `assertPublished` reads — not for a caller that reports where the event
// landed.
//
// `own` IS THE APP'S OWN RELAY, and nobody waits for it while a relay of the list
// took the event: the result then names that list alone, or the number on the screen
// would depend on which one was faster. When none did, its answer is enough, so it is
// waited for, `OWN_ONLY_WAIT_MS` at most. A refusal counts nowhere. The one exception is
// `settle: 'first'` (a like): its yes can end the wait before a relay of the list spoke.
export async function publishSignedEvent(
  signed: Event,
  relays: string[],
  settle: PublishSettle = 'all',
  send: PublishSend = (pool) => pool.publish(relays, signed),
  own: OwnSend | null = null,
): Promise<PublishedNote> {
  // Before and after: a feed opened while the note is still on its way must read,
  // and what that read found may not hold the note yet.
  const isNote = signed.kind === 1;
  if (isNote) endFeedPauses();
  return withPool(relays, async (pool) => {
    const accepted: string[] = [];
    const failed: string[] = [];
    const reasons: string[] = [];
    // The first ACCEPTANCE, never the first settle: a fast refusal must not end
    // the wait while a slower relay is still about to store the event. Resolved
    // after the push, so the snapshot below always holds the relay that ended it.
    let firstAccepted!: () => void;
    const first = new Promise<void>((resolve) => { firstAccepted = resolve; });
    let ownTook = false;
    let listSaid!: (took: boolean) => void;
    const ownSent = own?.(pool, signed, new Promise((resolve) => { listSaid = resolve; })).then((took) => {
      ownTook = took;
      if (took) firstAccepted();
    });
    const publishes = send(pool, signed);
    const all = Promise.allSettled(
      publishes.map((p, i) =>
        p
          .then(() => { accepted.push(relays[i]); firstAccepted(); listSaid?.(true); })
          .catch((e: unknown) => {
            failed.push(relays[i]);
            reasons.push(e instanceof Error ? e.message : String(e ?? ''));
          }),
      ),
    );
    void all.then(() => listSaid?.(accepted.length > 0));
    await (settle === 'first' ? Promise.race([first, all]) : all);
    if (ownSent && !ownTook && !accepted.length) {
      await Promise.race([ownSent, new Promise((r) => setTimeout(r, OWN_ONLY_WAIT_MS))]);
    }
    if (isNote) endFeedPauses();
    // A copy: under 'first' the background publishes keep pushing into `accepted`.
    const took = !accepted.length && ownTook && OWN_RELAY ? [OWN_RELAY] : [...accepted];
    return {
      id: signed.id,
      nevent: nip19.neventEncode({ id: signed.id, relays: took.slice(0, 3) }),
      acceptedRelays: took,
      failedRelays: [...failed],
      failedReasons: [...reasons],
      event: signed,
    };
  });
}
