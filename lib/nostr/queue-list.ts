'use client';

// The synced queue's EVENT: kind 32334 with `d` "boostmebitch", one private list per person that
// every device of theirs reads and writes ("Sync my queue", ALPHA ONLY, off until the person
// turns it on). The same kind with another `d` is the queue of another app: not ours to touch.
// The format is PC20-Nostr `pc20-queue.md`; its rules are lib/queue-sync.ts, the cycle that
// uses both is lib/queue-sync-run.ts. docs/nostr.md, "The queue on your other devices".
//
// `content` is NIP-44 to the person's own key and holds pairs of guids only. Never a title, an
// address or a payee: every device reads those from the feed.
//
// Two ways to ask the signer. `quiet`: nobody is at the screen, only with a signer that
// `testQueueSigner` saw answer by itself (quiet-signer.ts). `person`: a press on SYNC QUEUE or
// REMOVE FROM NOSTR, for Amber and every signer that asks each time.
//
// An add note, kind 8334, is one press of "+ Queue" in ANOTHER app of the same person. This app
// reads them and never writes one.

import { FEED_QUERY_MAX_WAIT_MS, withPool } from './pool';
import { askSignerOnce } from './bunker';
import { BOOST_NOTE_RELAY } from './boost-relay';
import { afterList, bringOwnUpToDate, dateOver, readList, sendAgain, sendOverOwn, type OwnCopy } from './own-list';
import { ownRelay, ownSend } from './own-relay';
import { encryptForOwner, signAndPublish, SignStoppedError, type PublishedNote } from './publish';
import { answeredOn, askQuietly, quietMs, signerKind, SignerQuietError, strikeOn, testQuietSigner } from './quiet-signer';
import { collectEventsDetailed, newestPerRelay } from './event-queries';
import { resolvePublishRelays, sanitizeRelays } from './relays';
import { decryptWithTimeout, requireNip44 } from './signer';
import { storage } from '../storage';
import { IS_ALPHA, OWN_RELAY } from '../beta';
import { LIST_D, LIST_KIND, NOTE_KIND, gather, isOwnQueue, mayPublish, newest, notNow, relayWord, type Plan, type RelayWord } from '../queue-sync';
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

const template = (content: string, created_at: number) => ({ kind: LIST_KIND, created_at, tags: [['d', LIST_D], ['alt', 'PC 2.0 Up Next queue (private)']], content });
const filterFor = (pubkey: string) => ({ kinds: [LIST_KIND], authors: [pubkey], '#d': [LIST_D], limit: 1 });
/** Asked when the switch comes on. Nothing is published. */
export const testQueueSigner = (identity: NostrIdentity) => testQuietSigner(identity, template);
/** The value that the switch gets after that test. */
export const queueSwitchFor = (tested: 'ok' | 'asks') => (tested === 'ok' ? signerKind() : 'press');

// The devices of one person meet on these, beside the person's own. `BOOST_NOTE_RELAY` is
// Reed's: this kind and 8334 may go there and to no other list of ours (Chad, 2026-12-25).
const SHARED = ['wss://nos.lol', 'wss://relay.primal.net', 'wss://relay.ditto.pub', BOOST_NOTE_RELAY];
// Chad's word.
const NEVER = /(^|\.)coinos\.io$/i;

/** Written to and read from, all of them. An override (`bmb:relays`, a test) stands alone. */
export function queueRelays(identity: NostrIdentity): string[] {
  const own = resolvePublishRelays(identity);
  return (storage.relays.get() ? own : sanitizeRelays([...SHARED, ...own]))
    .filter((r) => !NEVER.test(new URL(r).hostname)).slice(0, 20);
}

// A relay that does not take this kind is as if it were not in the set, until it takes one:
// nobody waits for it, its "none" is no answer, and it is never behind. It is offered each new
// list, once. Reed's starts so: he must allow the kinds, and a read of it only answers "none".
const wordOf = (r: string): RelayWord | undefined =>
  storage.queueRelays.get()[r] ?? (new URL(r).hostname === new URL(BOOST_NOTE_RELAY).hostname ? 'no' : undefined);
const refuses = (r: string) => wordOf(r) === 'no';
export const takingRelays = (identity: NostrIdentity) => queueRelays(identity).filter((r) => !refuses(r));

/** Returns the relays that said "not now" to this one, for the first time. */
function noteWords({ acceptedRelays, failedRelays, failedReasons }: PublishedNote): string[] {
  const said = [...acceptedRelays.filter((r) => r !== OWN_RELAY).map((r) => [r, null] as const), ...failedRelays.map((r, i) => [r, failedReasons[i] ?? ''] as const)];
  const words = { ...storage.queueRelays.get() };
  for (const [r, why] of said) { const w = relayWord(wordOf(r), why); if (w) words[r] = w; }
  storage.queueRelays.set(words);
  return said.flatMap(([r, why]) => (notNow(why) && words[r] === 'once' ? [r] : []));
}

/** One that said yes to a list and does not hold it: some do. Until the next new list it refuses. */
export const keepsNothing = (relays: readonly string[]) =>
  storage.queueRelays.set({ ...storage.queueRelays.get(), ...Object.fromEntries(relays.map((r) => [r, 'no' as const])) });
/** At the start of the app: when every relay refuses, each one gets a new chance. */
export function forgetNoes(identity: NostrIdentity): void {
  if (!takingRelays(identity).length) storage.queueRelays.set({});
}

/** What the relays hold. `event` null means "none", and is only said when it may be believed.
 *  `beside`: the relays that refused until now. A yes of theirs counts as one of `answered`. */
export interface QueueLook { event: Event | null; behind: string[]; answered: string[]; beside: string[]; own: OwnCopy }

/** The most that a list on a relay that refuses may add to a read. */
const BESIDE_WAIT_MS = 1_000;

/** The newest list on the relays, or null for a read that proves nothing. No signer. */
export async function readQueueList(identity: NostrIdentity): Promise<QueueLook | null> {
  const { pubkey } = identity;
  const set = takingRelays(identity);
  const beside = queueRelays(identity).filter((r) => !set.includes(r));
  const [main, more] = await Promise.all([
    readList(set, { kind: LIST_KIND, pubkey, d: LIST_D }, true, FEED_QUERY_MAX_WAIT_MS),
    beside.length ? newestPerRelay(beside, filterFor(pubkey), { pubkey, kinds: [LIST_KIND], dTag: LIST_D }, BESIDE_WAIT_MS).catch(() => null) : null,
  ]);
  const { own, answeredRelays: answered } = main;
  const held = new Map([...main.copies.map((c) => [c.relay, c.event] as const), ...more?.held ?? []]);
  const said = (r: string, done: boolean, no: boolean) => ({ relay: r, events: [held.get(r)].filter((e) => !!e), done, refuses: no });
  const { event, resendTo: behind } = gather({
    answers: [
      ...set.map((r) => said(r, answered.includes(r), false)), ...beside.map((r) => said(r, !!more?.answeredRelays.includes(r), true)),
      // The app's own relay: its list is a list, its "none" is no answer (own-list.ts).
      { relay: OWN_RELAY ?? '', events: own.held ? [own.held] : [], done: false, refuses: true },
    ], pubkey, d: LIST_D,
  });
  // One relay alone that says "none" is not the word of all of them: a list this device has
  // never seen would be written over by its own. (`complete`: each one that was reached did answer.)
  if (!event && !(main.complete && answered.length >= Math.min(2, set.length))) return null;
  return { event, behind, answered, beside, own: { ...own, alone: own.alone && ![...held.values()].some((e) => e.id === event?.id) } };
}

/** The add notes of 30 days: one press of "+ Queue" in another app each. No read of them needs
 *  trust, one that is missed now comes later, so relays that refuse the kind are asked too. */
const notesOf = (pubkey: string, between?: { since: number; until: number }) =>
  ({ kinds: [NOTE_KIND], authors: [pubkey], since: Math.floor(Date.now() / 1000) - 30 * 86_400, limit: 500, ...between });
const isMyNote = (e: Event, pubkey: string) => e.kind === NOTE_KIND && e.pubkey === pubkey;

/** For a press on SYNC QUEUE, which holds no subscription, and for a deletion in doubt: that one
 *  asks `between` two dates only, because a relay can cut a long answer. `complete`: a note of
 *  those dates that is not here is on no relay. Null when no relay answered. */
export async function readQueueNotes(identity: NostrIdentity, between?: { since: number; until: number }): Promise<{ events: Event[]; complete: boolean } | null> {
  const { pubkey } = identity;
  const got = await collectEventsDetailed(queueRelays(identity), notesOf(pubkey, between), 4_000, { pubkey, kinds: [NOTE_KIND] }).catch(() => null);
  return got?.answered ? got : null;
}

/** Tells of each newer list, and of each add note, also those that are there already, while the
 *  app is on screen. Returns its stop. */
export function watchQueueList(identity: NostrIdentity, onEvent: (e: Event) => void, onNote: (e: Event) => void): () => void {
  let closed = false;
  let subs: { close: () => void }[] = [];
  void withPool([], async (pool) => {
    if (closed) return;
    const relays = queueRelays(identity);
    subs = [
      pool.subscribeMany([...relays, ...(ownRelay() ? [ownRelay()!] : [])], filterFor(identity.pubkey), { onevent: (e: Event) => { if (!closed && isOwnQueue(e, identity.pubkey)) onEvent(e); } }),
      pool.subscribeMany(relays, notesOf(identity.pubkey), { onevent: (e: Event) => { if (!closed && isMyNote(e, identity.pubkey)) onNote(e); } }),
    ];
  }).catch(() => { /* the next return to the app opens it again */ });
  return () => { closed = true; for (const s of subs) try { s.close(); } catch { /* closed already */ } };
}

/** The plaintext of `event`. Quiet: throws `SignerQuietError`. */
export async function openQueueList({ npub, pubkey }: NostrIdentity, event: Event, person: boolean): Promise<string> {
  if (!event.content) return '';
  if (person) return decryptWithTimeout(pubkey, event.content, 'user-initiated', { bunkerApproval: true, amberTrip: true });
  const text = await askQuietly(() => decryptWithTimeout(pubkey, event.content, 'unattended'));
  if (queueSyncOn(npub)) answeredOn(storage.queueSync, npub);
  return text;
}

/** Could this open at all? What is no NIP-44 text is not worth a request: a signer that must say
 *  no to it would look like one that does not answer. */
const isSealed = (content: string) => content.length >= 132 && content.length <= 87_472 && /^A[A-Za-z0-9+/]+=*$/.test(content);

/** What an add note says, or '' for one that nobody can open. Quiet: throws `SignerQuietError`. */
export async function openQueueNote({ npub, pubkey }: NostrIdentity, note: Event, person: boolean): Promise<string> {
  if (!isSealed(note.content)) return '';
  if (person) return decryptWithTimeout(pubkey, note.content, 'user-initiated', { bunkerApproval: true, amberTrip: true });
  const text = await askQuietly(() => decryptWithTimeout(pubkey, note.content, 'unattended'));
  if (queueSyncOn(npub)) answeredOn(storage.queueSync, npub);
  return text;
}

/** Another device wrote while the signer worked: the signed event is thrown away. */
export class QueueMovedError extends Error {
  constructor(readonly event: Event | null) { super('a newer queue arrived'); this.name = 'QueueMovedError'; }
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
    const latest = newest([o.latest(), again?.event ?? null].filter((e) => e !== null));
    if (!mayPublish({ read: o.look.event, latest })) throw new QueueMovedError(latest);
    mayStill();
  };
  const ms = quietMs();
  const at = Date.now();
  // A removal goes there whatever it holds, after a relay of the list took it.
  const closes = publish.tags.some((t) => t[0] === 'deleted');
  const send = () => signAndPublish(
    { kind: publish.kind, created_at: closes ? publish.created_at : dateOver(o.look, publish.created_at), tags: publish.tags, content },
    queueRelays(identity),
    { owner: pubkey, signal: AbortSignal.timeout(o.person ? 120_000 : ms), beforePublish, own: closes ? afterList(ownSend()) : sendOverOwn(o.look.own, o.look.event) },
  );
  const note = await (o.person ? send() : askSignerOnce(send)).catch((e: unknown) => {
    throw signed || o.person ? e : new SignerQuietError(Date.now() - at > ms * 2 + 5_000);
  });
  noteWords(note);
  if (!o.person && queueSyncOn(npub)) answeredOn(storage.queueSync, npub);
  const ok = note.acceptedRelays.some((r) => o.look.answered.includes(r) || o.look.beside.includes(r) || (r === OWN_RELAY && !closes));
  return { event: note.event, okAt: ok ? Math.floor(Date.now() / 1000) : null };
}

/** The same for the app's own relay. It is asked beside the others, so it is in no list of theirs. */
export const repairOwnQueue = (look: QueueLook, event: Event | null) => bringOwnUpToDate(look.own, event);

/** The same signed bytes again, for relays that hold an older list or none. No signer. `alone`: `sendAgain`.
 *  `again`: those that said "not now" to it, and may be asked once more. */
export async function resendQueueList(event: Event, relays: string[], alone = false): Promise<{ took: string[]; again: string[] }> {
  if (!relays.length) return { took: [], again: [] };
  const note = await sendAgain(event, relays, alone);
  return note ? { took: note.acceptedRelays, again: noteWords(note) } : { took: [], again: [] };
}
