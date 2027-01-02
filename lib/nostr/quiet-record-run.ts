'use client';

// From a streamed payment that settled to its public record on the relays (kind 3369, alpha
// only). The form and the rules are in ./quiet-record.ts, the design in docs/value-playback.md.
//
// The engine gives one payment (`keepQuietRecord`). It goes to the disk first, always, and from
// there one at a time (`flush`): to Podcast Index (is each feed public?), to the signer, to the
// relays. So a record that cannot be signed now waits, also when the app closes, and a record is
// asked for ONCE: it leaves the disk before the signer sees it.
//
// "My feed" signs with the listener's key (`signOne`). "Anonymous" asks this site's server to write
// and sign it (`signBySite`): no signer, no question, and nothing about the listener is sent.
//
// NOTHING HERE CAN TOUCH A PAYMENT: the sats are gone when this begins, and no error leaves it.

import { createObservable } from '../pubsub';
import { useApp } from '../store';
import { storage, subscribeStreamName, subscribeStreamRecordAs } from '../storage';
import { IS_ALPHA, OWN_RELAY } from '../beta';
import { readCappedJson } from '../capped-body';
import { COMMUNITY_FEED_ORIGIN } from '../curated-playlists';
import { fetchRemoteItemParent } from '../live-played';
import { episodeAnsweredMissing, guidAnsweredMissing, resolveEpisodeByGuid, resolvePodcastByGuid } from '../podcast-meta';
import { randomId, streamSentence } from '../util';
import { siteLandingUrl } from './boost-notes';
import { bare, BOOST_NOTE_RELAY } from './boost-relay';
import { askSignerOnce, isRemoteSignerError } from './bunker';
import { ownSend } from './own-relay';
import { publishSignedEvent, signAndPublish, SignStoppedError, WrongSignerError, type PublishedNote, type PublishSend } from './publish';
import { signerIsThere, signerKind } from './quiet-signer';
import { DEFAULT_RELAYS, resolvePublishRelays } from './relays';
import { activeNostr, waitForListSigner } from './signer';
import type { NostrIdentity } from './auth';
import {
  maySignNow, NOT_IN_THE_LIST, PERSON_MS, QUIET_RECORD_KIND, quietRecord, relayRefused, relayRefusesKind, siteRecordAsk,
  stricterRecord, tooMany, type QuietFacts, type QuietPayment, type RecordAs, type SignedRecord, type WaitingRecord,
} from './quiet-record';

/** How long the person has to answer one question. */
const SIGN_MS = 60_000;
/** The artist is a nice-to-have: the record goes without it after this. */
const ARTIST_MS = 8_000;
/** The site's own route asks Podcast Index before it signs. */
const SITE_MS = 20_000;

/** Why an account signs nothing any more in this page load. `no`: the person refused one. `other`:
 *  the signer answered with another account. A late answer counts for the account that was asked. */
type Ended = 'no' | 'silent' | 'other';
const ended = new Map<string, Ended>();
/** The extension answered the last request faster than a person can. */
let quick = false;
/** Relays that said in this page load that they do not take this kind. */
const refusing = new Set<string>();
/** The engine's own test for the parked switch, `streamingMayPublish`: no Anonymous, no None, no "Don't post". */
let mayPublish: () => boolean = () => false;

const observable = createObservable();
/** What stops the records of this account, and how many wait: for `useStreamRecords`. */
export const subscribeQuietRecords = observable.subscribe;
export const quietWaiting = (npub: string | null): number => storage.streamRecords.list(npub).length;
export function quietEnd(): Ended | 'relays' | null {
  const { identity } = useApp.getState();
  const self = identity && recordAs(identity.npub) === 'self' ? identity : null;
  return (self && ended.get(self.npub)) ?? (relaysFor(self).length ? null : 'relays');
}

/**
 * Whose record this account wants of what is heard NOW: its own choice, or that of the name on the
 * payments ("Wallet and payments") when that one says less. A payment without a name never gets a
 * record with one, and one that says nothing gets none. The choice for boosts is about boosts only.
 */
export function recordAs(npub: string | null): RecordAs {
  const chosen = IS_ALPHA ? storage.streamRecordAs.get(npub) ?? 'none' : 'none';
  const name = storage.streamName.get();
  const as = stricterRecord(chosen, name === 'name' ? 'self' : name === 'anonymous' ? 'site' : 'none');
  // The parked switch, in a build that offers it (NEXT_PUBLIC_STREAM_RECEIPTS): no deploy does.
  return as === 'none' && npub && storage.streamReceipts.get() && mayPublish() ? 'self' : as;
}

/** The account in this page, null signed out, or undefined: its sign-in is not read yet. */
function account(): string | null | undefined {
  const npub = useApp.getState().identity?.npub ?? null;
  return npub ?? (storage.npub.get() ? undefined : null);
}

/** Heard under "Anonymous", whoever heard it. */
export const BY_SITE = 'site';
/** Whose record the time heard NOW may get: the npub, `BY_SITE`, or null for none. */
export function recordBy(): string | null {
  const npub = account();
  const as = npub === undefined ? 'none' : recordAs(npub);
  if (as === 'site') return BY_SITE;
  return as === 'self' && npub && ended.get(npub) !== 'no' && signerKind() !== 'amber' ? npub : null;
}

/** A payment settled. The caller has asked `recordBy`. */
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

/** Null: the app's own relays, for a record of the site. Any list of the listener would point to them. */
function relaysFor(identity: NostrIdentity | null): string[] {
  return (identity ? resolvePublishRelays(identity) : DEFAULT_RELAYS).filter((r) => {
    try { return !refusing.has(r) && !NOT_IN_THE_LIST.includes(new URL(r).hostname); } catch { return false; }
  });
}

/**
 * To `relays`, and to `relay.onlyboosts.social` BESIDE them (Chad, 2027-01-01: that relay takes this kind
 * since then, and nothing on onlyboosts.social shows one as a boost).
 *
 * Nobody waits for it and its answer counts nowhere, so a limit there (120 an hour for one key, and the
 * site's key signs for all listeners), a "no" or a silence stops no record. It is never in `refusing`:
 * its "blocked" can be about one show. A record that it alone took still waits for the others.
 *
 * A list that the person wrote by hand (`bmb:relays`) is the whole list, as with a boost note, and
 * that is what keeps a test on its local relay. A record of the site never reads that list.
 */
const sendRecord = (relays: string[], as: 'self' | 'site'): PublishSend => (pool, signed) => {
  const results = pool.publish(relays, signed);
  const exact = as === 'self' ? storage.relays.get() : null;
  if (!exact || exact.some((r) => bare(r) === BOOST_NOTE_RELAY)) {
    pool.publish([BOOST_NOTE_RELAY], signed)[0]?.catch((e: unknown) => console.info(`[3369] ${BOOST_NOTE_RELAY} did not take the record:`, e instanceof Error ? e.message : e));
  }
  return results;
};

async function flush(): Promise<void> {
  // The limits are for the device, so also for what waits for an account that signed out.
  const all = storage.streamRecords.list().map(({ id, record }) => ({ id, at: record.at }));
  for (const id of tooMany(all, Date.now() / 1000)) storage.streamRecords.take(id);
  const npub = account();
  if (npub === undefined) return; // They wait for this same account.
  const as = recordAs(npub);
  for (const { id, record } of storage.streamRecords.list(npub)) {
    const { identity } = useApp.getState();
    if (account() !== npub || recordAs(npub) !== as) { again = true; return; }
    // Made under another choice: dropped, never kept for later and never changed into this one.
    if (record.as !== as) { storage.streamRecords.take(id); continue; }
    const relays = relaysFor(as === 'self' ? identity : null);
    if (!relays.length) return;
    const go = record.signed ? sent(id, await publishSignedEvent(record.signed, relays, 'all', sendRecord(relays, record.as), ownSend()))
      : await (as === 'self' ? signOne : signBySite)(id, record, relays);
    if (!go) return;
  }
}

/** Tell what the relays said. False: nobody is there, so it waits, signed, and so do the rest.
 *  A record that a relay ANSWERED no to must not stop the ones behind it: it waits for the relays
 *  that gave no answer, and it is dropped when each one said no. */
function sent(id: string, note: PublishedNote): boolean {
  note.failedRelays.forEach((r, i) => { if (relayRefusesKind(note.failedReasons[i] ?? '')) refusing.add(r); });
  // With the app's own relay alone it waits too: other apps read their sats from the others.
  const took = note.acceptedRelays.filter((r) => r !== OWN_RELAY).length;
  console.log(`[3369] record on ${took} of ${took + note.failedRelays.length} relays`);
  const no = note.failedRelays.filter((_, i) => relayRefused(note.failedReasons[i] ?? '')).length;
  if (!took && (!no || no < note.failedRelays.length)) return no > 0;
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
async function publicPart({ episode, show, findArtist, ask, ...paid }: WaitingRecord): Promise<QuietFacts | 'wait' | 'none'> {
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

/** The site signs one: its server reads each name itself, and gets guids and sats only. It asks
 *  nobody, so it may go out of a tab that is not on the screen. False: stop here, the rest waits. */
async function signBySite(id: string, record: WaitingRecord, relays: string[]): Promise<boolean> {
  let res: Response;
  try {
    res = await fetch('/api/nostr/stream-record-sign', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(siteRecordAsk(id, record)), signal: AbortSignal.timeout(SITE_MS),
    });
  } catch { return false; }
  // It could not sign now (408: Podcast Index was too slow). The next one can be of another feed,
  // but a limit is for all of them.
  if (res.status === 429) return false;
  if (res.status === 408 || res.status >= 500) return true;
  const event = res.ok ? ((await readCappedJson(res).catch(() => null)) as { event?: SignedRecord } | null)?.event : undefined;
  if (res.ok && !event) return true;
  // Another tab may have sent it, or the choice changed since: then it is dropped.
  if (!storage.streamRecords.take(id) || !event || event.kind !== QUIET_RECORD_KIND) return true;
  if (account() !== record.npub || recordAs(record.npub) !== 'site') return true;
  storage.streamRecords.set(id, { ...record, signed: event });
  return sent(id, await publishSignedEvent(event, relays, 'all', sendRecord(relays, 'site'), ownSend()));
}

/** Sign one and send it. False: stop here, the rest waits. */
async function signOne(id: string, record: WaitingRecord, relays: string[]): Promise<boolean> {
  const { npub, pubkey } = record;
  if (!npub) return true;
  const kind = signerKind();
  const mayAsk = () => !ended.has(npub) && signerKind() === kind && maySignNow(kind, onScreen(), quick) && recordBy() === npub;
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
  // Another tab may have it, or the choice changed.
  if (!storage.streamRecords.take(id)) return true;
  const asked = Date.now();
  let signature: SignedRecord | null = null;
  const beforePublish = async (signed: SignedRecord) => {
    signature = signed;
    if (kind === 'extension') quick = Date.now() - asked < PERSON_MS;
    // The person can have pressed Anonymous while the signer had it.
    if (recordBy() !== npub) throw new Error('the choice changed');
    // From here on it is only sent again, never signed again: a second signature would count twice.
    storage.streamRecords.set(id, { ...record, signed });
  };
  try {
    return sent(id, await askSignerOnce(() => signAndPublish(template, relays, { owner: pubkey, signal: AbortSignal.timeout(SIGN_MS), beforePublish, send: sendRecord(relays, 'self'), own: ownSend() })));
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
  const front = () => { if (onScreen()) run(); };
  const stops = [
    useApp.subscribe((s, prev) => {
      if (s.identity?.npub === prev.identity?.npub) return;
      quick = false;
      run();
    }),
    subscribeStreamRecordAs(() => {
      const npub = account();
      // A press on "My feed", also when it is on: the person asks for it, so the signer may be asked again.
      if (npub && recordAs(npub) === 'self') ended.delete(npub);
      run();
    }),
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
