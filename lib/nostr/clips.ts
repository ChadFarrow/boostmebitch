// A listener's own clips on Nostr (kind 35333): read, send, remove. Browser-only.
//
// The wire format and every rule about what an event says are in the import-free leaf
// `./clip-event.ts`; this module only moves events. docs/feeds.md, "Clips on Nostr".
//
// NOTHING HERE RUNS BY ITSELF except a removal that follows the maker's own DELETE or
// "Hide name". A send is always one press for one clip (Chad, 2026-12-20: "we should not be
// just sending stuff to Nostr for the user"). Only the signed-in account signs: no function
// takes a signer, so the guest key and the site key can never sign a clip.

import type { Event } from 'nostr-tools';
import { clientTag } from '../brand';
import { clipEventUrl } from '../clip-links';
import { CLIP_EVENTS_ON } from '../clips-flag';
import { fetchClip } from '../community/clip-client';
import { clipDisplayTitle, clipTimeLabel, type StoredClip } from '../community/clip-rules';
import type { NostrIdentity } from './auth';
import { BOOST_NOTE_RELAY } from './boost-relay';
import {
  CLIP_EVENT_KIND, buildClipDelete, buildClipTemplate, buildClipTombstone, clipNostrState, ownClipEvents, relayRefusal,
  type ClipEventDraft, type ClipEventTemplate, type ClipNostrState, type OwnClipEvent,
} from './clip-event';
import { collectEventsDetailed } from './event-queries';
import { deletedByKind5, newerThan, nextCreatedAt } from './playlist-event';
import { QUERY_MAX_WAIT_MS } from './pool';
import { signAndPublish, type PublishedNote } from './publish';
import { fetchRelayList, resolvePublishRelays, sanitizeRelays } from './relays';

/** What the maker's relays hold of their own clips, by clip id. */
export interface ClipEventsRead {
  own: Map<string, OwnClipEvent<Event>>;
  /** Every relay reached answered, so a clip that is not in `own` is not on Nostr. */
  complete: boolean;
}

/** An event that went out: how many relays took it, and one line per relay that did not. */
export interface ClipSent {
  accepted: number;
  refused: string[];
}

/** The site does not give this clip as this account's own, shown with its name. Nothing was sent. */
export class ClipNotOursError extends Error {
  constructor(public readonly why: 'gone' | 'hidden' | 'changed' | 'unreadable') {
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

/** Where `c` stands on Nostr, as `read` found it. */
export function clipStateIn(read: ClipEventsRead, c: StoredClip): ClipNostrState {
  return clipNostrState(read.own.get(c.id), read.complete, clipEventDraft(c));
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

async function clipRelays(identity: NostrIdentity): Promise<string[]> {
  const writeRelays = identity.writeRelays
    ?? (await fetchRelayList(identity.pubkey).catch(() => null))?.write;
  return resolvePublishRelays(writeRelays ? { ...identity, writeRelays } : identity)
    .filter(notBoostRelay);
}

async function readOn(relays: string[], pubkey: string): Promise<ClipEventsRead> {
  const [mine, dels] = await Promise.all([
    collectEventsDetailed(relays, { kinds: [CLIP_EVENT_KIND], authors: [pubkey] }, QUERY_MAX_WAIT_MS, { pubkey, kinds: [CLIP_EVENT_KIND] }),
    collectEventsDetailed(relays, { kinds: [5], authors: [pubkey], '#k': [String(CLIP_EVENT_KIND)] }, QUERY_MAX_WAIT_MS, { pubkey, kinds: [5] }),
  ]);
  return {
    own: ownClipEvents(mine.events, dels.events, pubkey, { newerThan, deletedByKind5 }),
    complete: mine.complete && dels.complete,
  };
}

/** What the signed-in maker has on Nostr. Reads only: it asks no signer. */
export async function readClipEvents(identity: NostrIdentity): Promise<ClipEventsRead> {
  if (!CLIP_EVENTS_ON) return { own: new Map(), complete: true };
  return readOn(await clipRelays(identity), identity.pubkey);
}

async function send(t: ClipEventTemplate, relays: string[], identity: NostrIdentity, signal?: AbortSignal,
  beforePublish?: () => Promise<void>): Promise<PublishedNote & { refused: string[] }> {
  const note = await signAndPublish(t, sanitizeRelays(relays), { owner: identity.pubkey, signal, beforePublish });
  const refused = note.failedRelays.map((r, i) => relayRefusal(r, note.failedReasons[i] ?? ''));
  if (!note.acceptedRelays.length) throw new ClipNotTakenError(refused);
  return { ...note, refused };
}

/**
 * Sends one clip, after the maker's press. The SITE's copy is read first, as anyone sees it:
 * a clip deleted, or with its name hidden, in another tab or on another device since this list was
 * read is not sent. (`publicClip` gives no owner key for a hidden name.)
 */
async function siteClip(id: string, pubkey: string): Promise<StoredClip> {
  const stored = await fetchClip(id);
  if (stored === 'gone') throw new ClipNotOursError('gone');
  if (!stored) throw new ClipNotOursError('unreadable');
  if (stored.ownerPubkey !== pubkey) throw new ClipNotOursError('hidden');
  return stored;
}

export async function sendClipEvent(id: string, identity: NostrIdentity, signal?: AbortSignal): Promise<ClipSent & { clip: StoredClip; event: Event }> {
  if (!CLIP_EVENTS_ON) throw new ClipNotOursError('unreadable');
  const [stored, relays] = await Promise.all([siteClip(id, identity.pubkey), clipRelays(identity)]);
  const at = (await readOn(relays, identity.pubkey)).own.get(id)?.at ?? null;
  const draft = clipEventDraft(stored);
  // Asked again after the signature: a signer can wait minutes, and "Hide name" or DELETE in
  // another tab in that time must still stop the send. A changed clip is not sent either: the
  // signed event would say what the site no longer says.
  const again = async () => {
    const now = await siteClip(id, identity.pubkey);
    const was = clipEventDraft(now);
    if (was.title !== draft.title || was.startSec !== draft.startSec || was.endSec !== draft.endSec) throw new ClipNotOursError('changed');
  };
  const n = await send(buildClipTemplate(draft, nextCreatedAt(nowSec(), at), clientTag()), relays, identity, signal, again);
  return { accepted: n.acceptedRelays.length, refused: n.refused, clip: stored, event: n.event };
}

/**
 * Removes one clip from Nostr: a tombstone at its address, then a NIP-09 kind 5.
 *
 * ONLY when a relay has the clip now. A delete names the maker's key beside the clip's id, so
 * one for a clip that was never sent would publish exactly what "Hide name" hides. `absent`:
 * every relay answered and none has it. `unknown`: nothing found, but not every relay answered.
 */
export async function removeClipEvent(id: string, identity: NostrIdentity, signal?: AbortSignal):
  Promise<{ state: 'absent' | 'unknown' } | ({ state: 'removed'; at: number } & ClipSent)> {
  if (!CLIP_EVENTS_ON) return { state: 'absent' };
  const relays = await clipRelays(identity);
  const read = await readOn(relays, identity.pubkey);
  const own = read.own.get(id);
  if (!own?.event) return { state: read.complete ? 'absent' : 'unknown' };
  const tomb = await send(buildClipTombstone(id, nextCreatedAt(nowSec(), own.at), clientTag()), relays, identity, signal);
  const at = Math.max(tomb.event.created_at, nowSec());
  await send(buildClipDelete(identity.pubkey, id, at, clientTag()), relays, identity, signal);
  // The tombstone's answer is the one that counts: a relay that took it no longer serves the clip.
  return { state: 'removed', at, accepted: tomb.acceptedRelays.length, refused: tomb.refused };
}
