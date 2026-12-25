'use client';

// The synced queue's EVENT: kind 10334, one private list per person that every device of
// theirs reads and writes ("Sync my queue", ALPHA ONLY, off until the person turns it on).
// The format is PC20-Nostr `pc20-queue.md`; its rules are lib/queue-sync.ts, the cycle that
// uses both is lib/queue-sync-run.ts. docs/nostr.md, "The queue on your other devices".
//
// `content` is NIP-44 to the person's own key and holds pairs of guids only. Never a title, an
// address or a payee: every device reads those from the feed.
//
// Two ways to ask the signer. `quiet`: nobody is at the screen, only with a signer that
// `testQueueSigner` saw answer by itself (quiet-signer.ts). `person`: a press on SYNC QUEUE or
// REMOVE FROM NOSTR, for Amber and every signer that asks each time.

import { FEED_QUERY_MAX_WAIT_MS, withPool } from './pool';
import { askSignerOnce } from './bunker';
import { encryptForOwner, publishSignedEvent, signAndPublish, SignStoppedError } from './publish';
import { answeredOn, askQuietly, quietMs, signerKind, SignerQuietError, strikeOn, testQuietSigner } from './quiet-signer';
import { newestPerRelay } from './event-queries';
import { resolvePublishRelays, sanitizeRelays } from './relays';
import { decryptWithTimeout, requireNip44 } from './signer';
import { storage } from '../storage';
import { IS_ALPHA } from '../beta';
import { LIST_KIND, mayPublish, newest, type Plan } from '../queue-sync';
import type { NostrIdentity } from './auth';
import type { Event } from 'nostr-tools';

/** `press`: on, but only a press asks the signer. `stopped`: it no longer answered by itself. */
export type QueueSyncState = 'on' | 'press' | 'stopped' | 'off';

/** The switch of `npub` on this device, for the signer in use now. */
export function queueSyncState(npub: string): QueueSyncState {
  if (!IS_ALPHA) return 'off';
  const v = storage.queueSync.get(npub);
  if (v === null) return 'off';
  if (v === 'stopped') return 'stopped';
  // Another kind of signer than the one that was tested: it is asked with a press.
  const kind = signerKind();
  return kind !== 'amber' && v.split(':')[0] === kind ? 'on' : 'press';
}

const queueSyncOn = (npub: string) => storage.npub.get() === npub && queueSyncState(npub) === 'on';
/** One request more that the signer did not answer, or refused. */
export const queueStrike = (npub: string) => { if (queueSyncOn(npub)) strikeOn(storage.queueSync, npub); };

const template = (content: string, created_at: number) => ({ kind: LIST_KIND, created_at, tags: [['alt', 'PC 2.0 Up Next queue (private)']], content });
/** Asked when the switch comes on. Nothing is published. */
export const testQueueSigner = (identity: NostrIdentity) => testQuietSigner(identity, template);
/** The value that the switch gets after that test. */
export const queueSwitchFor = (tested: 'ok' | 'asks') => (tested === 'ok' ? signerKind() : 'press');

// Every queue app reads and writes these three beside the person's own (the spec, "Relays and
// updates"): two apps on different relays do not see each other's list.
const SHARED = ['wss://nos.lol', 'wss://relay.primal.net', 'wss://relay.ditto.pub'];
// The boost relay takes boost notes only (boost-relay.ts), and Chad's word on the other.
const NEVER = /(^|\.)(onlyboosts\.social|coinos\.io)$/i;

/** Read from and written to, all of them. An override (`bmb:relays`, a test) stands alone. */
export function queueRelays(identity: NostrIdentity): string[] {
  const own = resolvePublishRelays(identity);
  return (storage.relays.get() ? own : sanitizeRelays([...SHARED, ...own]))
    .filter((r) => !NEVER.test(new URL(r).hostname)).slice(0, 20);
}

/** What the relays hold. `event` null means "none", and is only said when it may be believed. */
export interface QueueLook { event: Event | null; behind: string[]; answered: string[] }

/** The newest list on the relays, or null for a read that proves nothing. No signer. */
export async function readQueueList(identity: NostrIdentity): Promise<QueueLook | null> {
  const relays = queueRelays(identity);
  if (!relays.length) return null;
  const { held, answeredRelays, complete } = await newestPerRelay(
    relays,
    { kinds: [LIST_KIND], authors: [identity.pubkey], limit: 1 },
    { pubkey: identity.pubkey, kinds: [LIST_KIND] },
    FEED_QUERY_MAX_WAIT_MS,
  );
  const event = newest([...held.values()]);
  // One relay alone that says "none" is not the word of all of them: a list this device has
  // never seen would be written over by its own.
  if (!event && !(complete && answeredRelays.length >= Math.min(2, relays.length))) return null;
  return { event, behind: event ? answeredRelays.filter((r) => held.get(r)?.id !== event.id) : [], answered: answeredRelays };
}

/** Tells of each newer list while the app is on screen. Returns its stop. */
export function watchQueueList(identity: NostrIdentity, onEvent: (e: Event) => void): () => void {
  let closed = false;
  let sub: { close: () => void } | null = null;
  void withPool([], async (pool) => {
    if (closed) return;
    sub = pool.subscribeMany(queueRelays(identity), { kinds: [LIST_KIND], authors: [identity.pubkey], limit: 1 }, {
      onevent: (e: Event) => { if (!closed && e.kind === LIST_KIND && e.pubkey === identity.pubkey) onEvent(e); },
    });
  }).catch(() => { /* the next return to the app opens it again */ });
  return () => { closed = true; try { sub?.close(); } catch { /* closed already */ } };
}

/** The plaintext of `event`. Quiet: throws `SignerQuietError`. */
export async function openQueueList({ npub, pubkey }: NostrIdentity, event: Event, person: boolean): Promise<string> {
  if (!event.content) return '';
  if (person) return decryptWithTimeout(pubkey, event.content, 'user-initiated', { bunkerApproval: true, amberTrip: true });
  const text = await askQuietly(() => decryptWithTimeout(pubkey, event.content, 'unattended'));
  if (queueSyncOn(npub)) answeredOn(storage.queueSync, npub);
  return text;
}

/** Another device wrote while the signer worked: the signed event is thrown away. */
export class QueueMovedError extends Error {
  constructor() { super('a newer queue arrived'); this.name = 'QueueMovedError'; }
}

/** What the plan says goes out: encrypted, signed and sent. `okAt`: when a relay that was read
 *  took it, else null. `latest`: the newest list this device has seen by now. */
export async function sendQueueList(identity: NostrIdentity, publish: NonNullable<Plan['publish']>, o: {
  look: QueueLook; person: boolean; still: () => boolean; latest: () => Event | null;
}): Promise<{ event: Event; okAt: number | null }> {
  const { npub, pubkey } = identity;
  const from = Date.now();
  const mayStill = () => { if (!o.still()) throw new SignStoppedError(); };
  const seal = async () => await encryptForOwner(pubkey, requireNip44(), publish.plaintext);
  const content = !publish.plaintext ? '' : o.person ? await seal() : await askQuietly(seal);
  mayStill();
  let signed = false;
  const beforePublish = async () => {
    signed = true;
    mayStill();
    // A signer can hold a request for minutes: then the relays are asked again.
    const again = Date.now() - from > 4_000 ? await readQueueList(identity) : null;
    if (!mayPublish({ read: o.look.event, latest: newest([o.latest(), again?.event ?? null].filter((e) => e !== null)) })) throw new QueueMovedError();
    mayStill();
  };
  const ms = quietMs();
  const at = Date.now();
  const send = () => signAndPublish(
    { kind: publish.kind, created_at: publish.created_at, tags: publish.tags, content },
    queueRelays(identity),
    { owner: pubkey, signal: AbortSignal.timeout(o.person ? 120_000 : ms), beforePublish },
  );
  const note = await (o.person ? send() : askSignerOnce(send)).catch((e: unknown) => {
    throw signed || o.person ? e : new SignerQuietError(Date.now() - at > ms * 2 + 5_000);
  });
  if (!o.person && queueSyncOn(npub)) answeredOn(storage.queueSync, npub);
  const ok = note.acceptedRelays.some((r) => o.look.answered.includes(r));
  return { event: note.event, okAt: ok ? Math.floor(Date.now() / 1000) : null };
}

/** The same signed bytes again, for relays that hold an older list or none. No signer. */
export const resendQueueList = (event: Event, relays: string[]) =>
  (relays.length ? publishSignedEvent(event, relays) : Promise.resolve(null));
