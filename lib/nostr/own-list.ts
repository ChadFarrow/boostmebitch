/**
 * A person's lists on the app's own relay (`OWN_RELAY`, own-relay.ts): the settings and the
 * favorites, and on alpha the bookmarks, the queue and the place in an episode.
 * docs/nostr.md, "The app's own relay".
 *
 * TWO GROUPS THAT DO NOT WAIT FOR EACH OTHER: the relays of the list, and this one. The newest
 * version of both wins. An OLD copy of this relay never does: this device keeps the date of the
 * newest version it saw (`storage.listSeen`), and an older one from here is no answer. A new device
 * cannot tell, so a save over a version that this relay ALONE gave never beats a newer list that
 * is on a relay that is down (`dateOver`). Three things
 * are never decided by this relay alone:
 *   - "there is no list". On 2026-11-18 a sign-in put 2 favorites in the place of 81, because
 *     one relay said "none". So its "none" is no answer for anybody who counts answers;
 *   - "it is off Nostr": a removal, and a switch of the favorites to Private. A relay of the list
 *     must have taken it. For the favorites, which other apps write too, enough of them must also
 *     have answered the read (`ownWordOnly`, favorites.ts);
 *   - what goes over ITS copy: nothing does before it answered, or when that copy is newer than
 *     the version that the new one was made from.
 *
 * No wallet backup ever comes here. It would be refused there too.
 */
import type { Event } from 'nostr-tools';
import { OWN_RELAY } from '../beta';
import { storage } from '../storage';
import { fetchLatestEventDetailed, newestPerRelay } from './event-queries';
import { OWN_READ_WAIT_MS, ownRelay, ownSend, refused, sendOnce, waitBeside, type OwnSend } from './own-relay';
import { withPool } from './pool';
import { NoRelayAcceptedError, publishSignedEvent, type PublishedNote } from './publish';
import { readIsTrustworthy, supersedes } from './read-trust';

type Version = { id: string; created_at: number };

/** What `OWN_RELAY` says about one list. */
export interface OwnCopy {
  /** Its version, when it answered in time with one that this device may believe. */
  held: Event | null;
  /** `held` is null and proves nothing: it did not answer in time, or with an old version. */
  silent: boolean;
  /** The newest version came from this relay alone: no relay of the list gave it (`dateOver`). */
  alone: boolean;
  /** What it holds, old or not, once it answers. Null: none. Undefined: no answer, or not asked. */
  later: Promise<Event | null | undefined>;
}
export const NO_OWN: OwnCopy = { held: null, silent: false, alone: false, later: Promise.resolve(undefined) };

const newestOf = (a: Event | null, b: Event | null): Event | null => (b && supersedes(b, a) ? b : a);

/** The address of a list: `d` for the kinds that have one. */
export interface ListName { kind: number; pubkey: string; d?: string }

/** This device has seen this version, on a relay or by its own send. */
export function sawVersion({ kind, pubkey, d }: ListName, e: Version): void {
  if (ownRelay() && supersedes(e, storage.listSeen.get(pubkey, kind, d))) storage.listSeen.set(pubkey, kind, d, { id: e.id, created_at: e.created_at });
}

/** What a read of one list found. */
export interface ListLook {
  /** The newest version, of both groups. */
  event: Event | null;
  /** Each relay of the list with its own version. `OWN_RELAY` is not one of them. */
  copies: { relay: string; event: Event }[];
  own: OwnCopy;
}
export interface ListRead extends ListLook {
  /** How many relays OF THE LIST answered, and which. */
  answered: number;
  answeredRelays: string[];
  /** Not one relay of the list answered. */
  outage: boolean;
  /** Each relay of the list that was there did answer. */
  complete: boolean;
  /** A null `event` may be believed. */
  trustworthy: boolean;
}

/**
 * One list, from `relays` and from `OWN_RELAY` beside them. `all`: wait for each relay, for a
 * caller that writes over what it read. Else the first good answer ends it soon. `saves`: a save
 * can follow this read.
 *
 * `OWN_RELAY` adds a second at most (`waitBeside`), and before a save it always gets that second:
 * after an outage it can hold the only copy of the last change. In an outage it is the only
 * source, and then it is waited for.
 */
export async function readList(relays: string[], name: ListName, all: boolean, maxWait: number, saves = all): Promise<ListRead> {
  const { kind, pubkey, d } = name;
  const filter = { kinds: [kind], authors: [pubkey], ...(d === undefined ? {} : { '#d': [d] }), limit: 1 };
  // `dTag: ''` is an event with NO `d` tag (`acceptsEvent`), which a kind without one must be.
  const expect = { pubkey, kinds: [kind], dTag: d ?? '' };
  const url = ownRelay();
  const until = Date.now() + OWN_READ_WAIT_MS;
  let said: Event | null | undefined;
  const later = !url ? Promise.resolve(undefined) : newestPerRelay([url], filter, expect)
    .then(({ held, complete }) => (said = held.get(url) ?? (complete ? null : undefined)), () => undefined);
  const main = await (all
    ? newestPerRelay(relays, filter, expect, maxWait).then((r) => ({ ...r, copies: Array.from(r.held, ([relay, event]) => ({ relay, event })) }))
    : fetchLatestEventDetailed(relays, filter, maxWait, expect));
  const { reached, copies, answeredRelays } = main;
  if (url) await (reached ? waitBeside(later, until, saves) : later);
  const theirs = copies.reduce<Event | null>((best, c) => newestOf(best, c.event), null);
  const seen = url && storage.listSeen.get(pubkey, kind, d);
  const old = !!said && !!seen && seen.id !== said.id && supersedes(seen, said);
  const held = (!old && said) || null;
  const event = newestOf(theirs, held);
  if (event) sawVersion(name, event);
  const answered = answeredRelays.length;
  return {
    event, copies, own: { held, silent: !!url && (old || said === undefined), alone: !!event && !copies.some((c) => c.event.id === event.id), later },
    answered, answeredRelays, outage: !answered,
    complete: readIsTrustworthy({ eventInHand: false, reached, answered }),
    trustworthy: readIsTrustworthy({ eventInHand: !!event, reached, answered }),
  };
}

/**
 * The date of a new version: `now`, but one second after the version that it is made from when
 * `OWN_RELAY` ALONE gave that one.
 *
 * The main site and other apps do not write here, so an old version here is normal, and a new
 * device cannot tell. With the date of now, a change over it would win over the newer list on every
 * relay that is down at this moment. So that list wins, and the device adds its change to it.
 */
export const dateOver = ({ own, event }: Pick<ListLook, 'own' | 'event'>, now = Math.floor(Date.now() / 1000)): number =>
  (own.alone && event ? event.created_at + 1 : now);

/**
 * The send of a new version to `OWN_RELAY`, for `signAndPublish`. `base`: the version that the new
 * one was made from. Null: nothing goes there.
 */
export function sendOverOwn({ later }: OwnCopy, base: Version | null | undefined): OwnSend | null {
  const url = ownRelay();
  if (!url) return null;
  return async (pool, signed) => {
    const there = await later;
    if (there?.id === signed.id) return true;
    if (there === undefined || (there && there.id !== base?.id && supersedes(there, base))) {
      console.info(`[own-relay] kind ${signed.kind} does not go there:`, there ? 'it holds a newer version' : 'it did not answer');
      return false;
    }
    return !refused.has(signed.id) && sendOnce(pool, url, signed);
  };
}

/** Removed from Nostr, in the kinds that keep all of it in `content`, and in the favorites. */
const isEmptied = (e: Event) => !e.content && !e.tags.some((t) => t[0] === 'i');

/** Only the seven signed fields: a relay can add one of its own to the JSON. */
export const asSigned = ({ id, pubkey, created_at, kind, tags, content, sig }: Event): Event => ({ id, pubkey, created_at, kind, tags, content, sig });

/** `event`, the newest version that a read found, to `OWN_RELAY` when it holds an older one or
 *  none: it is a copy of the others, whatever the newest version is. The same signed bytes, so the
 *  signer is not asked. Not awaited: nobody waits for it. */
export function bringOwnUpToDate(own: OwnCopy, event: Event | null): void {
  const send = event && sendOverOwn(own, event);
  if (!send) return;
  void own.later.then((there) => (there === undefined || (!there && isEmptied(event)) ? null
    : withPool([], (pool) => send(pool, asSigned(event))))).catch(() => { /* the next read says it again */ });
}

/** `<relay> <event id>`: not again before this time. A yes holds for as long as the page is open. */
const again = new Map<string, number>();
const AGAIN_MS = 600_000;

/**
 * The newest version, as it was signed, to each relay that holds an older one: a relay that was
 * down at a save keeps its old version for good otherwise. When no relay of the list holds any,
 * because all were down, each one of `answered` gets it.
 *
 * `answered`: the relays that answered this read AND may be written to. `known`: the newest
 * version that this device knows of. When that is newer than what the relays gave, the event in
 * hand is an old one itself and goes nowhere.
 *
 * Not for the favorites: there an older copy can be the last good list (`mayReplaceCopies`).
 */
export function bringUpToDate({ event, copies, own }: ListLook, answered: readonly string[], known: Version | null | undefined): void {
  // On a site without this relay a load sends nothing, as before.
  if (!OWN_RELAY || !event || (known && known.id !== event.id && supersedes(known, event))) return;
  bringOwnUpToDate(own, event);
  const held = new Map(copies.map((c) => [c.relay, c.event]));
  if (!held.size && isEmptied(event)) return;
  const now = Date.now();
  const to = answered.filter((r) => {
    const there = held.get(r);
    return (there ? supersedes(event, there) && there.id !== event.id : !held.size) && now >= (again.get(`${r} ${event.id}`) ?? 0);
  });
  if (!to.length) return;
  for (const r of to) again.set(`${r} ${event.id}`, now + AGAIN_MS);
  void sendAgain(event, to, own.alone).then((note) => {
    if (!note) return;
    const { acceptedRelays } = note;
    for (const r of acceptedRelays) again.set(`${r} ${event.id}`, Infinity);
    console.info(`[lists] sent kind ${event.kind} again to ${to.length} relay(s) with an older version; ${acceptedRelays.length} took it`);
  }).catch(() => { /* the next read says it again */ });
}

/**
 * The same signed bytes of a list to `relays`. `alone`: only `OWN_RELAY` gave this version. Then
 * the others may have dropped it for a deletion of its address (NIP-09) from another app, and
 * they keep that deletion. So they are asked for it first. It goes to `OWN_RELAY`, the list goes
 * nowhere, and the answer is null.
 */
export async function sendAgain(e: Event, relays: string[], alone: boolean): Promise<PublishedNote | null> {
  if (alone) {
    const address = `${e.kind}:${e.pubkey}:${e.tags.find((t) => t[0] === 'd')?.[1] ?? ''}`;
    const { held } = await newestPerRelay(relays, { kinds: [5], authors: [e.pubkey], '#a': [address], limit: 1 }, { pubkey: e.pubkey, kinds: [5] });
    const gone = [...held.values()].find((k) => k.created_at >= e.created_at);
    if (gone) {
      await withPool([], async (pool) => ownSend()?.(pool, asSigned(gone)));
      return null;
    }
  }
  return publishSignedEvent(asSigned(e), relays);
}

/**
 * The send of a removal: `OWN_RELAY` gets it after a relay OF THE LIST took it. With the empty
 * version there alone, after a removal that failed, the next press reads it as the newest one and
 * says "There is no copy on Nostr", while every other relay still holds the list.
 *
 * The device keeps it until this relay has it (`sendRemovals`): after a removal the app reads that
 * list no more, so no later look would bring it there.
 */
export const afterList = (send: OwnSend | null): OwnSend | null => send
  && (async (pool, signed, listTook) => ((await listTook) ? keepUntilThere(signed, send(pool, signed)) : false));

/** The send of a removal that waits for no other relay: with `OWN_RELAY` alone a like counts as
 *  taken back. The device keeps it in the same way once a relay of the list took it. */
export const besideList = (send: OwnSend | null): OwnSend | null => send && ((pool, signed, listTook) => {
  const run = send(pool, signed);
  void listTook?.then((took) => took && keepUntilThere(signed, run));
  return run;
});

async function keepUntilThere(signed: Event, run: Promise<boolean>): Promise<boolean> {
  storage.ownRemovals.put(asSigned(signed));
  const took = await run;
  if (took || refused.has(signed.id)) storage.ownRemovals.drop(signed);
  return took;
}

/** At a page load: the removals that this relay missed, as they were signed. When it holds a newer
 *  version, because the person saved that list again, it says so (`replaced:`) and keeps that one. */
export async function sendRemovals(pubkey: string): Promise<void> {
  const send = afterList(ownSend());
  const kept = send ? storage.ownRemovals.get(pubkey) : [];
  if (send && kept.length) await withPool([], async (pool) => { for (const e of kept) await send(pool, e, Promise.resolve(true)); });
}

/** Throw unless a relay OF THE LIST took this removal. With `OWN_RELAY` alone the list still
 *  stands on every other one, and "removed" would not be true. */
export function assertRemoved(note: PublishedNote, what: string): PublishedNote {
  if (!note.acceptedRelays.some((r) => r !== OWN_RELAY)) throw new NoRelayAcceptedError(what);
  return note;
}
