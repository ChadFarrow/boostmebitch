// A listener's own clips on Nostr: read, send, remove. Browser-only. A clip is TWO events, the
// saved clip (kind 35333) and the note under the episode (kind 1).
//
// The wire format and every rule about what an event says are in the import-free leaf
// `./clip-event.ts`; this module only moves events. docs/feeds.md, "Clips on Nostr".
//
// NOTHING HERE RUNS BY ITSELF except a removal that follows the maker's own DELETE or
// "Hide name", and what a relay missed in an outage (`passOn`). A send is always one press for one clip (Chad, 2026-12-20: "we should not be
// just sending stuff to Nostr for the user"). Only the signed-in account signs: no function
// takes a signer, so the guest key and the site key can never sign a clip.

import type { Event, Filter } from 'nostr-tools';
import { OWN_RELAY } from '../beta';
import { clientTag } from '../brand';
import { clipEventUrl } from '../clip-links';
import { CLIP_EVENTS_ON } from '../clips-flag';
import { fetchClip } from '../community/clip-client';
import { storage } from '../storage';
import { clipDisplayTitle, clipRangeLabel, clipTimeLabel, type StoredClip } from '../community/clip-rules';
import type { NostrIdentity } from './auth';
import { siteLandingUrl } from './boost-notes';
import { BOOST_NOTE_RELAY } from './boost-relay';
import {
  CLIP_EVENT_KIND, buildClipDelete, buildClipNote, buildClipTemplate, buildClipTombstone, clipAddress, clipNostrState, clipNoteFrom,
  clipNoteWords, clipNoteState, noteFiles, ownClipEvents, ownClipNotes, relayRefusal, sharedClipNotes,
  type ClipEventDraft, type ClipEventTemplate, type ClipFile, type ClipNoteDraft, type ClipNoteState, type ClipNostrState, type OwnClipEvent,
} from './clip-event';
import { textHoldsSecret } from './npub-input';
import { collectBesideOwn, ownSend } from './own-relay';
import { afterList, asSigned } from './own-list';
import { deletedByKind5, newerThan, newestPlaylistEvent, nextCreatedAt } from './playlist-event';
import { QUERY_MAX_WAIT_MS } from './pool';
import { publishSignedEvent, signAndPublish, type PublishedNote } from './publish';
import { DEFAULT_RELAYS, fetchRelayList, resolvePublishRelays, sanitizeRelays } from './relays';

/** What the maker's relays hold of their own clips, by clip id. */
export interface ClipEventsRead {
  own: Map<string, OwnClipEvent<Event>>;
  /** The notes under the episode, oldest first. One each, unless two devices posted at once. */
  notes: Map<string, Event[]>;
  /** Every relay reached answered, so a clip that is in neither map is not on Nostr. */
  complete: boolean;
  /** The clips that stand on the app's own relay alone, with their notes. */
  ownOnly?: Set<string>;
  /** That relay did not answer. `complete` speaks of the others alone. */
  ownSilent?: boolean;
}

/** A whole read found nothing of this clip, the app's own relay in it: only then is it not on Nostr. */
export const noneInRead = (read: ClipEventsRead, id: string): boolean =>
  read.complete && !read.ownSilent && !read.own.get(id)?.event && !read.notes.get(id)?.length;

/** An event that went out: how many relays took it, and one line per relay that did not. */
export interface ClipSent {
  accepted: number;
  refused: string[];
}

export type ClipPart = 'clip' | 'note';

/** What one press did with one of the two events. */
export type ClipPartResult =
  | ({ did: 'sent'; event: Event; nevent: string } & ClipSent)
  /** It was there already, as it should be: nothing was signed. `noFile`: a note with no video in it. */
  | { did: 'kept'; noFile?: boolean }
  /** Not posted: a relay did not answer, so a note could be out already. */
  | { did: 'unsure' }
  | { did: 'failed'; error: unknown };

/** The site does not give this clip as this account's own, shown with its name. Nothing was sent. */
export class ClipNotOursError extends Error {
  constructor(public readonly why: 'gone' | 'hidden' | 'changed' | 'unreadable' | 'secret' | 'stopped') {
    super(`clip not sent: ${why}`);
    this.name = 'ClipNotOursError';
  }
}

/** Every relay refused, or none answered. `refused`: one line for each. */
export class ClipNotTakenError extends Error {
  constructor(public readonly refused: string[]) {
    super('clip: no relay accepted the event');
    this.name = 'ClipNotTakenError';
  }
}

const nowSec = () => Math.floor(Date.now() / 1000);

/** The event a clip makes. The fallback title is for a row saved before titles were required. */
export function clipEventDraft(c: StoredClip): ClipEventDraft {
  const title = clipDisplayTitle(c);
  const made = Math.floor(Date.parse(c.createdAt) / 1000);
  const where = [c.snapshot.episodeTitle, c.snapshot.showTitle].filter(Boolean).join(', ');
  return {
    id: c.id, title, feedGuid: c.feedGuid, itemGuid: c.itemGuid, startSec: c.startSec, endSec: c.endSec,
    url: clipEventUrl(c.id),
    publishedAt: Number.isFinite(made) && made > 0 ? made : null,
    alt: `Podcast clip: ${title}, ${clipTimeLabel(c.startSec)} to ${clipTimeLabel(c.endSec)} of ${where}`,
  };
}

export function clipNoteDraft(c: StoredClip): ClipNoteDraft {
  return {
    ...clipEventDraft(c),
    from: clipNoteFrom(c.snapshot.showTitle, c.snapshot.episodeTitle),
    range: clipRangeLabel(c.startSec, c.endSec),
    showUrl: siteLandingUrl(c.feedGuid),
    episodeUrl: siteLandingUrl(c.feedGuid, c.itemGuid),
  };
}

/** Where `c` stands on Nostr, as `read` found it. */
export function clipStateIn(read: ClipEventsRead, c: StoredClip): { clip: ClipNostrState; note: ClipNoteState } {
  return {
    clip: clipNostrState(read.own.get(c.id), read.complete, clipEventDraft(c)),
    note: clipNoteState(read.notes.get(c.id), read.complete),
  };
}

/**
 * The maker's publish set, read and write alike. Their NIP-65 list is asked for when the
 * profile has not brought it yet, or a clip sent to their own relays would read as not sent.
 * `BOOST_NOTE_RELAY` is left out even when their list names it: it takes boosts and refuses
 * clips. `OWNER_RELAY` gets no clip of its own accord either (lib/nostr/boost-relay.ts).
 */
const notBoostRelay = (u: string): boolean => {
  try { return new URL(u).hostname.toLowerCase().replace(/\.$/, '') !== new URL(BOOST_NOTE_RELAY).hostname; } catch { return false; }
};

export async function clipRelays(identity: NostrIdentity): Promise<string[]> {
  const writeRelays = identity.writeRelays
    ?? (await fetchRelayList(identity.pubkey).catch(() => null))?.write;
  return resolvePublishRelays(writeRelays ? { ...identity, writeRelays } : identity)
    .filter(notBoostRelay);
}

/** `#e` values in one query: a relay limits how many it takes. */
const IDS_PER_QUERY = 100;

type Beside = Awaited<ReturnType<typeof collectBesideOwn>>;
/** What this tab handed on, by event id. */
const passedOn = new Set<string>();
/** An older note that a relay does not have is one that it dropped. */
const NOTE_AGAIN_SEC = 7 * 86_400;

/**
 * What only the app's own relay holds goes to the others, as it was signed: a clip and its note
 * that were posted while all of them were gone. The other way round, when this one missed a
 * change or a removal, it gets the newest word.
 *
 * THE SITE IS ASKED BEFORE A CLIP GOES OUT, as at each other send: the maker may have hidden their
 * name on it, or deleted it, since. A removal goes to the other relays only when one of them has
 * the clip: it names the maker's key beside the clip's id, which is what "Hide name" hides.
 *
 * A read that is not whole hands nothing to the others. This relay gets the newest word all the
 * same: it is a copy of them, and a clip that was removed elsewhere must not stay there.
 */
async function passOn(mine: Beside, posts: Beside, kind5s: Event[], read: ClipEventsRead, pubkey: string): Promise<void> {
  const out = (e: Event, to: string[]) => void publishSignedEvent(asSigned(e), to, 'all', undefined, ownSend()).catch(() => {});
  for (const id of new Set([...read.own.keys(), ...read.notes.keys()])) {
    const versions = mine.events.filter((e) => e.tags.find((t) => t[0] === 'd')?.[1] === id);
    const at = read.own.get(id);
    const clip = at?.event;
    const held = clip && mine.ownOnly.has(clip.id) ? clip : null;
    if (!held && versions.some((e) => mine.ownOnly.has(e.id))) {
      const newest = newestPlaylistEvent(versions)!;
      const word = kind5s.find((k) => deletedByKind5(newest, clipAddress(pubkey, id), [k])) ?? newest;
      const once = read.complete ? word.id : `own ${word.id}`;
      if (!passedOn.has(once)) out(word, read.complete && !clip && versions.some((e) => !mine.ownOnly.has(e.id)) ? mine.answeredRelays : []);
      passedOn.add(once);
    }
    if (!read.complete) continue;
    // The clip is removed, or its maker asked for that and no relay did it.
    const asked = () => storage.askedGone.has(clipAddress(pubkey, id));
    if ((at && !clip) || asked()) continue;
    const notes = (read.notes.get(id) ?? []).filter((e) => posts.ownOnly.has(e.id) && e.created_at > nowSec() - NOTE_AGAIN_SEC);
    const live = [...(held ? [held] : []), ...notes].filter((e) => !passedOn.has(e.id));
    if (!live.length) continue;
    for (const e of live) passedOn.add(e.id);
    // A changed clip does not go out either: SEND AGAIN makes the version that the site has.
    const same = await siteClip(id, pubkey).then((c) => !clip || clipNostrState({ event: clip, at: 0 }, true, clipEventDraft(c)) === 'saved', () => false);
    for (const e of live) if (same && !asked()) out(e, mine.answeredRelays); else passedOn.delete(e.id);
  }
}

async function readOn(relays: string[], pubkey: string): Promise<ClipEventsRead> {
  const k = [String(CLIP_EVENT_KIND)];
  const ask = (filter: Filter & { kinds: number[] }) =>
    collectBesideOwn(relays, { ...filter, authors: [pubkey] }, QUERY_MAX_WAIT_MS, { pubkey, kinds: filter.kinds }, true);
  const [mine, posts, dels] = await Promise.all([
    ask({ kinds: [CLIP_EVENT_KIND] }), ask({ kinds: [1], '#k': k }), ask({ kinds: [5], '#k': k }),
  ]);
  // A note can be deleted in any app, and that kind 5 names the note's id only.
  const ids = posts.events.map((e) => e.id);
  const more = await Promise.all(Array.from({ length: Math.ceil(ids.length / IDS_PER_QUERY) }, (_, i) =>
    ask({ kinds: [5], '#e': ids.slice(i * IDS_PER_QUERY, (i + 1) * IDS_PER_QUERY) })));
  const kind5s = [dels, ...more].flatMap((d) => d.events);
  const read: ClipEventsRead = {
    own: ownClipEvents(mine.events, dels.events, pubkey, { newerThan, deletedByKind5 }),
    notes: ownClipNotes(posts.events, kind5s, pubkey),
    complete: [mine, posts, dels, ...more].every((r) => r.complete),
    ownSilent: [mine, posts].some((r) => r.ownSilent),
  };
  if (read.complete) {
    const elsewhere = new Set(mine.events.filter((e) => !mine.ownOnly.has(e.id)).map((e) => e.tags.find((t) => t[0] === 'd')?.[1]));
    // A relay that is down counts for nothing in `complete`. One of the app's own can hold the clip.
    const all = [mine, posts].every((r) => relays.every((u) => !DEFAULT_RELAYS.includes(u) || r.answeredRelays.includes(u)));
    read.ownOnly = new Set([...read.own.keys(), ...read.notes.keys()].filter((id) => all && !elsewhere.has(id)
      && (read.notes.get(id) ?? []).every((n) => posts.ownOnly.has(n.id))));
  }
  void passOn(mine, posts, dels.events, read, pubkey);
  return read;
}

/** The person's own notes about a clip that somebody else made. */
async function readShared(relays: string[], pubkey: string, url: string): Promise<{ notes: Event[]; complete: boolean }> {
  const ask = (filter: Filter & { kinds: number[] }) =>
    collectBesideOwn(relays, { ...filter, authors: [pubkey] }, QUERY_MAX_WAIT_MS, { pubkey, kinds: filter.kinds }, true);
  const posts = await ask({ kinds: [1], '#r': [url] });
  const ids = posts.events.map((e) => e.id).slice(0, IDS_PER_QUERY);
  const dels = ids.length ? await ask({ kinds: [5], '#e': ids }) : { events: [], complete: true };
  return { notes: sharedClipNotes(posts.events, dels.events, pubkey, url), complete: posts.complete && dels.complete };
}

/** What the signed-in maker has on Nostr. Reads only: it asks no signer. */
export async function readClipEvents(identity: NostrIdentity): Promise<ClipEventsRead> {
  if (!CLIP_EVENTS_ON) return { own: new Map(), notes: new Map(), complete: true };
  return readOn(await clipRelays(identity), identity.pubkey);
}

async function send(t: ClipEventTemplate, relays: string[], identity: NostrIdentity, signal?: AbortSignal,
  beforePublish?: () => Promise<void>, removes = false): Promise<PublishedNote & { refused: string[] }> {
  const note = await signAndPublish(t, sanitizeRelays(relays), { owner: identity.pubkey, signal, beforePublish, own: removes && relays.length ? afterList(ownSend()) : ownSend() });
  const refused = note.failedRelays.map((r, i) => relayRefusal(r, note.failedReasons[i] ?? ''));
  // With the app's own relay alone a removal is not one: the clip still stands on every other
  // relay. `relays` empty: it stands on that one alone.
  if (!note.acceptedRelays.some((r) => !removes || !relays.length || r !== OWN_RELAY)) throw new ClipNotTakenError(refused);
  return { ...note, refused };
}

/**
 * The SITE's copy of a clip, read after the maker's press as anyone sees it: a clip deleted,
 * or with its name hidden, in another tab or on another device since this list was read is
 * not sent. (`publicClip` gives no owner key for a hidden name.) `pubkey` null: anybody's clip.
 */
async function siteClip(id: string, pubkey: string | null): Promise<StoredClip> {
  const stored = await fetchClip(id);
  if (stored === 'gone') throw new ClipNotOursError('gone');
  if (!stored) throw new ClipNotOursError('unreadable');
  if (pubkey !== null && stored.ownerPubkey !== pubkey) throw new ClipNotOursError('hidden');
  return stored;
}

export interface ClipSendResult {
  stored: StoredClip;
  /** Undefined: this press was not about that event. */
  clip?: ClipPartResult;
  note?: ClipPartResult;
  /** The video in the note. Without one, the note is a link only. */
  file?: ClipFile;
}

/**
 * Puts the video that the person made on their upload server (`lib/clip-video/clip-file.ts`). A
 * throw means that NOTHING goes out: a post never turns into a link with no video by itself.
 */
export type Attach = (stored: StoredClip, mayUpload: () => Promise<void>) => Promise<ClipFile>;

export interface ClipSendOptions {
  fresh?: boolean;
  wait?: () => AbortSignal;
  /** Not given: the note is a link with no video, which a person must have chosen. */
  attach?: Attach;
  /** The person's own words in place of the clip's names. */
  words?: string;
  /** Somebody else's clip: one note, and no saved clip. */
  shared?: boolean;
  /** False after a STOP, and once the account that pressed is signed out: what the signer signs after that stays here. */
  still?: () => boolean;
}

/** The time of a note that was signed and that no relay took, never of one that was refused or stopped at the signer. The same words then make the same
 *  event, so a relay that took it without an answer gets no second post. */
const signedAt = new Map<string, number>();
function noteAgain(t: ClipEventTemplate, pubkey: string): { note: ClipEventTemplate; key: string } {
  const key = JSON.stringify([pubkey, t.tags, t.content]);
  return { note: { ...t, created_at: signedAt.get(key) ?? t.created_at }, key };
}

/**
 * Sends what `parts` names of one clip, and only what is missing: the saved clip when it is not
 * there or has changed, the note when none is out. A NOTE IS NEVER POSTED TWICE: it cannot be
 * replaced, so with a relay that did not answer it is not posted either (`unsure`). The limit:
 * a relay that cannot be reached at all counts for nothing, here as in every read of this app.
 * A note that is on such a relay only is not found, and a press can then post a second one.
 *
 * `fresh`: the clip was saved by this press, so nothing about it can be on a relay yet.
 * `wait`: a signal for each request to the signer, which may be a person with a second app.
 *
 * BOTH ARE SIGNED BEFORE ONE GOES OUT, so a STOP at the signer leaves nothing on Nostr. The saved
 * clip goes first. When no relay takes it the note still goes out, because many relays take a kind 1
 * and refuse a kind they do not know. When the SIGNER does not sign the saved clip, nothing more is
 * asked of it; when it does not sign the note, the saved clip goes out alone.
 *
 * THE VIDEO COMES BEFORE BOTH, and only when a note will go out: a STOP while it is uploaded then
 * leaves nothing on Nostr.
 */
export async function sendClip(id: string, identity: NostrIdentity, parts: readonly ClipPart[],
  { fresh = false, wait, attach, words, shared = false, still = () => true }: ClipSendOptions = {}): Promise<ClipSendResult> {
  if (!CLIP_EVENTS_ON) throw new ClipNotOursError('unreadable');
  const { pubkey } = identity;
  const owner = shared ? null : pubkey;
  const [stored, relays] = await Promise.all([siteClip(id, owner), clipRelays(identity)]);
  const draft = clipNoteDraft(stored);
  const none: ClipEventsRead = { own: new Map(), notes: new Map(), complete: true };
  const look = async (): Promise<ClipEventsRead> => {
    if (!shared) return readOn(relays, pubkey);
    const { notes, complete } = await readShared(relays, pubkey, draft.url);
    return { own: new Map(), notes: new Map([[id, notes]]), complete };
  };
  if (owner) storage.askedGone.set(clipAddress(owner, id), false);
  let read = fresh && !shared ? none : await look();
  let at = clipStateIn(read, stored);
  // Asked again after each signature: a signer can wait minutes, and "Hide name" or DELETE in
  // another tab in that time must still stop the send. A changed clip is not sent either: the
  // signed event would say what the site no longer says.
  const here = () => { if (!still()) throw new ClipNotOursError('stopped'); };
  const again = async () => {
    here();
    const was = clipEventDraft(await siteClip(id, owner));
    if (was.title !== draft.title || was.startSec !== draft.startSec || was.endSec !== draft.endSec) throw new ClipNotOursError('changed');
    here();
  };
  const go = async (t: ClipEventTemplate, before = again): Promise<ClipPartResult> => {
    here();
    const n = await send(t, relays, identity, wait?.(), before);
    return { did: 'sent', event: n.event, nevent: n.nevent, accepted: n.acceptedRelays.length, refused: n.refused };
  };
  const out: ClipSendResult = { stored };
  // The names come from a feed and from the clip's maker, and `words` from a box to type in.
  if (textHoldsSecret(words ?? clipNoteWords(draft))) throw new ClipNotOursError('secret');
  if (parts.includes('note') && at.note === 'none' && attach) {
    out.file = await attach(stored, again);
    // That can take minutes. Another tab or device may have posted it by now, and the clip may be hidden.
    const now = await look();
    if (clipStateIn(now, stored).note === 'there') { read = now; at = clipStateIn(now, stored); }
    await again();
  }
  /** `signed` is called once the note is signed or was refused, and it goes out after `may`. */
  const postNote = async (signed = () => {}, may?: Promise<void>): Promise<ClipPartResult> => {
    const t = noteAgain(buildClipNote(draft, owner, nowSec(), clientTag(), { file: out.file, words }), pubkey);
    const did = await go(t.note, async () => { signed(); await may; await again(); }).catch((error: unknown): ClipPartResult => {
      if (error instanceof ClipNotTakenError) signedAt.set(t.key, t.note.created_at);
      return { did: 'failed', error };
    });
    signed();
    // Out: a note after a removal is a new one, with a time of its own.
    if (did.did === 'sent') signedAt.delete(t.key);
    return did;
  };
  const noteGoes = parts.includes('note') && at.note === 'none';
  let note: Promise<ClipPartResult> | null = null;
  if (parts.includes('clip') && !shared) {
    if (at.clip === 'saved') out.clip = { did: 'kept' };
    else {
      const after = read.own.get(id)?.at ?? null;
      let mayPost = () => {};
      out.clip = await go(buildClipTemplate(draft, nextCreatedAt(nowSec(), after), clientTag()), async () => {
        if (noteGoes) await new Promise<void>((signed) => { note = postNote(signed, new Promise((r) => { mayPost = r; })); });
        await again();
      }).catch((error: unknown): ClipPartResult => {
        if (!(error instanceof ClipNotTakenError)) throw error;
        return { did: 'failed', error };
      });
      mayPost();
    }
  }
  if (parts.includes('note')) {
    if (at.note === 'there') out.note = { did: 'kept', noFile: !read.notes.get(id)?.some((n) => noteFiles(n.tags).length) };
    else if (at.note === 'unknown') out.note = { did: 'unsure' };
    else out.note = await (note ?? postNote());
  }
  return out;
}

/**
 * Removes one clip from Nostr: a tombstone at the saved clip's address, then one NIP-09 kind 5
 * for the address and for each note.
 *
 * ONLY what a relay has now is named. A delete names the maker's key beside the clip's id, so
 * one for a clip that was never sent would publish exactly what "Hide name" hides. `absent`:
 * every relay answered and none has it. `unknown`: nothing found, but not every relay answered.
 * For the same reason a clip that stands on the app's own relay alone is removed there alone.
 *
 * Until it is removed, the press stands: no look hands the clip to a relay that lacks it (`passOn`).
 */
export async function removeClipEvent(id: string, identity: NostrIdentity, wait?: () => AbortSignal):
  Promise<{ state: 'absent' | 'unknown' } | ({ state: 'removed'; at: number; sure: boolean } & ClipSent)> {
  if (!CLIP_EVENTS_ON) return { state: 'absent' };
  const address = clipAddress(identity.pubkey, id);
  // Before the read, so that the read does not send the clip to a relay first.
  if (OWN_RELAY) storage.askedGone.set(address, true);
  const all = await clipRelays(identity);
  const read = await readOn(all, identity.pubkey);
  const relays = read.ownOnly?.has(id) ? [] : all;
  const own = read.own.get(id);
  const notes = (read.notes.get(id) ?? []).map((e) => e.id);
  if (!own?.event && !notes.length) {
    if (!noneInRead(read, id)) return { state: 'unknown' };
    storage.askedGone.set(address, false); // it stands nowhere, so there is nothing to hold back
    return { state: 'absent' };
  }
  let at = nowSec();
  let tomb: ClipSent | null = null;
  let tombRefused: string[] = [];
  if (own?.event) {
    try {
      const t = await send(buildClipTombstone(id, nextCreatedAt(at, own.at), clientTag()), relays, identity, wait?.(), undefined, true);
      tomb = { accepted: t.acceptedRelays.length, refused: t.refused };
      at = Math.max(t.event.created_at, nowSec());
    } catch (e) {
      // No relay took the tombstone. The note is what people see, so its removal still goes out.
      if (!notes.length || !(e instanceof ClipNotTakenError)) throw e;
      tombRefused = e.refused;
      at = nextCreatedAt(at, own.at);
    }
  }
  // The next note of this clip is a new event: a relay may refuse the id that the kind 5 names.
  for (const key of signedAt.keys()) if (key.includes(id)) signedAt.delete(key);
  const del = await send(buildClipDelete(identity.pubkey, own?.event ? id : null, at, clientTag(), notes), relays, identity, wait?.(), undefined, true);
  // With no note, the tombstone's answer is the one that counts: a relay that took it no longer
  // serves the clip, whatever it does with a kind 5. A note has only the kind 5.
  const said: ClipSent = tomb && !notes.length ? tomb : { accepted: del.acceptedRelays.length, refused: [...new Set([...del.refused, ...(tomb?.refused ?? tombRefused)])] };
  storage.askedGone.set(address, false);
  // A relay that did not answer can hold a note this read never saw.
  return { state: 'removed', at, sure: read.complete, ...said };
}
