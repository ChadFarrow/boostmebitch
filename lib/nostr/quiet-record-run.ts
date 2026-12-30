'use client';

// From a streamed payment that settled to its public record on the relays (kind 3369, alpha
// only). The form and the rules are in ./quiet-record.ts, the design in docs/value-playback.md.
//
// The engine gives one payment (`keepQuietRecord`). It goes to the disk first, always, and from
// there one at a time (`flush`): to Podcast Index (is each feed public?), to the signer, to the
// relays. So a record that cannot be signed now waits, also when the app closes, and a record is
// asked for ONCE: it leaves the disk before the signer sees it.
//
// NOTHING HERE CAN TOUCH A PAYMENT: the sats are gone when this begins, and no error leaves it.

import { createObservable } from '../pubsub';
import { useApp } from '../store';
import { storage, subscribeBoostShare, subscribeNostrSend, subscribeStreamName } from '../storage';
import { maySendToNostr } from '../nostr-send';
import { COMMUNITY_FEED_ORIGIN } from '../curated-playlists';
import { fetchRemoteItemParent } from '../live-played';
import { episodeAnsweredMissing, guidAnsweredMissing, resolveEpisodeByGuid, resolvePodcastByGuid } from '../podcast-meta';
import { randomId, streamSentence } from '../util';
import { siteLandingUrl } from './boost-notes';
import { askSignerOnce, isRemoteSignerError } from './bunker';
import { publishSignedEvent, signAndPublish, SignStoppedError, WrongSignerError, type PublishedNote } from './publish';
import { signerIsThere, signerKind } from './quiet-signer';
import { resolvePublishRelays } from './relays';
import { activeNostr, waitForListSigner } from './signer';
import type { NostrIdentity } from './auth';
import {
  maySignNow, NOT_THESE_RELAYS, PERSON_MS, quietRecord, relayRefused, relayRefusesKind, tooMany,
  type QuietPayment, type SignedRecord, type WaitingRecord,
} from './quiet-record';

/** How long the person has to answer one question. */
const SIGN_MS = 60_000;
/** The artist is a nice-to-have: the record goes without it after this. */
const ARTIST_MS = 8_000;

/** Why an account signs nothing any more in this page load. `no`: the person refused one. `other`:
 *  the signer answered with another account. A late answer counts for the account that was asked. */
type Ended = 'no' | 'silent' | 'other';
const ended = new Map<string, Ended>();
/** The extension answered the last request faster than a person can. */
let quick = false;
/** Relays that said in this page load that they do not take this kind. */
const refusing = new Set<string>();
/** The engine's own test, `streamingMayPublish`: no Anonymous, no None, no "Don't post". */
let mayPublish: () => boolean = () => false;

const observable = createObservable();
/** What stops the records of this account, and how many wait: for the switch's row. */
export const subscribeQuietRecords = observable.subscribe;
export const quietWaiting = (npub: string): number => storage.streamRecords.list(npub).length;
export function quietEnd(): Ended | 'relays' | null {
  const { identity } = useApp.getState();
  return identity ? ended.get(identity.npub) ?? (relaysFor(identity).length ? null : 'relays') : null;
}

const wanted = (npub: string) => mayPublish() && (maySendToNostr('streamed', npub) || storage.streamReceipts.get());

/** The account that gets a record of a payment heard NOW, or null: nobody does. */
export function recordOwner(): string | null {
  const { identity } = useApp.getState();
  return identity && ended.get(identity.npub) !== 'no' && signerKind() !== 'amber' && wanted(identity.npub) ? identity.npub : null;
}

/** A payment settled. The caller has asked `recordOwner`. */
export function keepQuietRecord(payment: QuietPayment): void {
  storage.streamRecords.set(randomId(), payment);
  observable.notify();
  run();
}

let busy = false;
let again = false;
/** Send what waits. Never two at a time: one question for the person, not five. */
function run(): void {
  if (busy) { again = true; return; }
  busy = true;
  void (async () => {
    try {
      do { again = false; await flush(); } while (again);
    } catch (e) {
      console.warn('[3369] records wait', (e as Error)?.message ?? e);
    } finally {
      busy = false;
      observable.notify();
    }
  })();
}

function relaysFor(identity: NostrIdentity): string[] {
  return resolvePublishRelays(identity).filter((r) => {
    try { return !refusing.has(r) && !NOT_THESE_RELAYS.includes(new URL(r).hostname); } catch { return false; }
  });
}

async function flush(): Promise<void> {
  // The limits are for the device, so also for what waits for an account that signed out.
  const all = storage.streamRecords.list().map(({ id, record }) => ({ id, at: record.at }));
  for (const id of tooMany(all, Date.now() / 1000)) storage.streamRecords.take(id);
  const { identity } = useApp.getState();
  if (!identity) return; // They wait for this same account.
  const { npub } = identity;
  // "Don't post", Anonymous or None since: what waits is dropped, never kept for later.
  if (!wanted(npub)) return storage.streamRecords.drop(npub);
  for (const { id, record } of storage.streamRecords.list(npub)) {
    if (useApp.getState().identity?.npub !== npub || !wanted(npub)) { again = true; return; }
    const relays = relaysFor(identity);
    if (!relays.length) return;
    const go = record.signed ? sent(id, await publishSignedEvent(record.signed, relays)) : await signOne(id, record, relays);
    if (!go) return;
  }
}

/** Tell what the relays said. False: nobody took it, so it waits, signed, and so do the rest.
 *  When each relay ANSWERED no, it never goes out, and it must not stop the ones behind it. */
function sent(id: string, note: PublishedNote): boolean {
  note.failedRelays.forEach((r, i) => { if (relayRefusesKind(note.failedReasons[i] ?? '')) refusing.add(r); });
  console.log(`[3369] record on ${note.acceptedRelays.length} of ${note.acceptedRelays.length + note.failedRelays.length} relays`);
  const never = note.failedRelays.length > 0 && note.failedRelays.every((_, i) => relayRefused(note.failedReasons[i] ?? ''));
  if (!note.acceptedRelays.length && !never) return false;
  storage.streamRecords.take(id);
  observable.notify();
  return true;
}

type Place = { feed: string; item?: string; title?: string; ask?: true };
/** The public names of this place and of its feed, false when it is not public, or null: nobody could ask. */
async function isPublic({ feed, item, title, ask }: Place): Promise<{ title?: string; show?: string } | false | null> {
  const podcast = await resolvePodcastByGuid(feed);
  if (!podcast) return guidAnsweredMissing(feed) ? false : null;
  if (!(podcast.id > 0)) return false;
  if (!ask) return { title, show: podcast.title };
  if (!item) return false;
  const known = await resolveEpisodeByGuid(feed, item);
  return known ? { title: known.title, show: podcast.title } : episodeAnsweredMissing(feed, item) ? false : null;
}

/** Only the feeds that Podcast Index knows by their guid: any other one can be private. */
async function publicPart({ episode, show, findArtist, ask, ...paid }: WaitingRecord): Promise<QuietPayment | 'wait' | 'none'> {
  const [it, heardIn, list] = await Promise.all([
    isPublic({ ...paid, ask }), episode ? isPublic(episode) : (false as const),
    show?.hosted ? { show: show.title } : show ? isPublic({ feed: show.feed }) : (false as const),
  ]);
  if (it === false) return 'none';
  if (it === null || heardIn === null || list === null) return 'wait';
  // Heard in a private copy of a show: not one word of that show.
  const secret = !!episode && !heardIn && show?.feed === episode.feed;
  const artist = paid.artist ?? (findArtist && paid.item
    ? await Promise.race([
      fetchRemoteItemParent(paid.feed, paid.item).then((p) => p?.artist),
      new Promise<undefined>((done) => { setTimeout(done, ARTIST_MS); }),
    ]) : undefined);
  return {
    ...paid, title: it.title, artist,
    ...(episode && heardIn ? { episode: { ...episode, title: heardIn.title } } : {}),
    // Never the name that a copy has for it: a members' feed can have one of its own.
    ...(show && list && !secret ? { show: { ...show, title: list.show || (ask || episode?.ask ? undefined : show.title) } } : {}),
  };
}

const link = (feed: string, item?: string, hosted?: boolean) => siteLandingUrl(feed, item, hosted ? COMMUNITY_FEED_ORIGIN : undefined);
const onScreen = () => document.visibilityState === 'visible';

/** Sign one and send it. False: stop here, the rest waits. */
async function signOne(id: string, record: WaitingRecord, relays: string[]): Promise<boolean> {
  const { npub, pubkey } = record;
  const kind = signerKind();
  const mayAsk = () => !ended.has(npub) && signerKind() === kind && maySignNow(kind, onScreen(), quick) && recordOwner() === npub;
  if (!mayAsk()) return false;
  const facts = await publicPart(record);
  // Its feed could not be looked up now. The next one can be of another feed.
  if (facts === 'wait') return true;
  let template: ReturnType<typeof quietRecord> = null;
  // A guid with half a character in it makes no link, and never will.
  try { if (facts !== 'none') template = quietRecord(facts, link, streamSentence); } catch { /* no record */ }
  if (!template) { storage.streamRecords.take(id); return true; }
  // A remote signer that is not there was not asked, so nobody said no.
  if (!(await waitForListSigner()) || !(await signerIsThere())) return false;
  // Asked again AFTER the waits, and nothing waits between here and the request.
  if (!activeNostr() || !mayAsk()) return false;
  // Another tab may have it, or the switch went off.
  if (!storage.streamRecords.take(id)) return true;
  const asked = Date.now();
  let signature: SignedRecord | null = null;
  const beforePublish = async (signed: SignedRecord) => {
    signature = signed;
    if (kind === 'extension') quick = Date.now() - asked < PERSON_MS;
    // The person can have pressed Anonymous while the signer had it.
    if (recordOwner() !== npub) throw new Error('the choice changed');
    // From here on it is only sent again, never signed again: a second signature would count twice.
    storage.streamRecords.set(id, { ...record, signed });
  };
  try {
    return sent(id, await askSignerOnce(() => signAndPublish(template, relays, { owner: pubkey, signal: AbortSignal.timeout(SIGN_MS), beforePublish })));
  } catch (e) {
    if (signature) return false;
    // A remote signer's own words are a bare string; every other failure there is the line's.
    const no = kind === 'bunker' ? isRemoteSignerError(e) : kind === 'extension' && !(e instanceof SignStoppedError) && !(e instanceof WrongSignerError);
    // The phone stopped the page in the middle: that silence proves nothing.
    if (!no && e instanceof SignStoppedError && Date.now() - asked > SIGN_MS * 2) return false;
    ended.set(npub, no ? 'no' : e instanceof WrongSignerError ? 'other' : 'silent');
    if (no) storage.streamRecords.drop(npub);
    observable.notify();
    return false;
  }
}

/** Started and stopped with the streaming engine. `may` is its test of the person's choices. */
export function startQuietRecords(may: () => boolean): () => void {
  mayPublish = may;
  const isOn = () => { const n = storage.npub.get(); return !!n && maySendToNostr('streamed', n); };
  let on = isOn();
  const front = () => { if (onScreen()) run(); };
  const stops = [
    useApp.subscribe((s, prev) => {
      if (s.identity?.npub === prev.identity?.npub) return;
      quick = false;
      run();
    }),
    subscribeNostrSend(() => {
      const now = isOn();
      // Switched on again: the person asks for it, so the signer may be asked again.
      if (now && !on) ended.delete(storage.npub.get() ?? '');
      on = now;
      run();
    }),
    subscribeBoostShare(run),
    subscribeStreamName(run),
  ];
  const events = [[document, 'visibilitychange'], [window, 'pageshow'], [window, 'focus'], [window, 'online']] as const;
  for (const [at, name] of events) at.addEventListener(name, front);
  run();
  return () => {
    for (const stop of stops) stop();
    for (const [at, name] of events) at.removeEventListener(name, front);
  };
}
