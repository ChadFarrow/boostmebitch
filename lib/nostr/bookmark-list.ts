'use client';

// The clip bookmarks' EVENT: one private list per person, the same on each device where "Sync my
// bookmarks" is on. ALPHA ONLY, and off until the person turns it on. docs/nostr.md, "Clip
// bookmarks on your other devices".
//
//   - kind 30078 (NIP-78), d `boostmebitch:bookmarks`, at the USER's pubkey. Not per brand, for
//     the reason `SETTINGS_D_TAG` gives.
//   - content: NIP-44 to the person's own key, the text of `bookmarkNoteText`
//     (lib/community/bookmark-rules.ts). '' = removed from Nostr.
//   - `resolvePublishRelays`: the person's write relays and the app's default ones, no other.
//
// The signer is asked with nobody at the screen, by the rules of quiet-signer.ts, which the
// playback note shares: only one that `testBookmarkSigner` saw answer by itself.

import { FEED_QUERY_MAX_WAIT_MS } from './pool';
import { escapeJsonForAmber } from './amber-safe-text';
import { askSignerOnce } from './bunker';
import { assertPublished, encryptForOwner, signAndPublish, SignStoppedError, type PublishedNote } from './publish';
import { answeredOn, askQuietly, quietMs, signerKind, SignerQuietError, strikeOn, testQuietSigner } from './quiet-signer';
import { collectEventsDetailed } from './event-queries';
import { supersedes } from './read-trust';
import { backupReadRelays, resolvePublishRelays } from './relays';
import { decryptWithTimeout, requireNip44 } from './signer';
import { storage } from '../storage';
import { IS_ALPHA } from '../beta';
import { noteDate } from '../now-sync';
import type { NostrIdentity } from './auth';
import type { Event } from 'nostr-tools';

const KIND = 30078;
export const BOOKMARKS_D_TAG = 'boostmebitch:bookmarks';

/** `cannot`: Amber opens as its own app for each request, so it is never asked. */
export type BookmarkSyncState = 'on' | 'off' | 'stopped' | 'cannot';

/** The switch of `npub` on this device, for the signer in use now. */
export function bookmarkSyncState(npub: string): BookmarkSyncState {
  const kind = signerKind();
  if (!IS_ALPHA || kind === 'amber') return 'cannot';
  const v = storage.bookmarkSync.get(npub);
  if (v === 'stopped') return 'stopped';
  return v?.split(':')[0] === kind ? 'on' : 'off';
}
/** Read again after every wait: the switch or the account can change meanwhile. */
export const bookmarkSyncOn = (npub: string) => storage.npub.get() === npub && bookmarkSyncState(npub) === 'on';
/** One request more that the signer did not answer, or refused (`strikeOn`). */
export const bookmarkStrike = (npub: string) => { if (bookmarkSyncOn(npub)) strikeOn(storage.bookmarkSync, npub); };
const answered = (npub: string) => { if (bookmarkSyncOn(npub)) answeredOn(storage.bookmarkSync, npub); };

const template = (content: string, created_at: number) => ({ kind: KIND, created_at, tags: [['d', BOOKMARKS_D_TAG]], content });

/** Does this signer answer by itself? Asked when the switch comes on. Nothing is published. */
export const testBookmarkSigner = (identity: NostrIdentity) => testQuietSigner(identity, template);

/** `relays`: those that answered and may be written to. */
export interface BookmarkLook { event: Event | null; relays: string[] }

/** The newest list on the relays, or null for a read that proves nothing: then nothing is
 *  written. One relay alone that says "none" is not the word of all of them. No signer. */
export async function readBookmarkList(identity: NostrIdentity): Promise<BookmarkLook | null> {
  const { events, answeredRelays, complete } = await collectEventsDetailed(
    backupReadRelays(identity),
    { kinds: [KIND], authors: [identity.pubkey], '#d': [BOOKMARKS_D_TAG], limit: 1 },
    FEED_QUERY_MAX_WAIT_MS,
    { pubkey: identity.pubkey, kinds: [KIND], dTag: BOOKMARKS_D_TAG },
  );
  const event = events.reduce<Event | null>((best, e) => (supersedes(e, best) ? e : best), null);
  const own = resolvePublishRelays(identity);
  if (!event && !(complete && answeredRelays.length >= Math.min(2, own.length))) return null;
  return { event, relays: own.filter((r) => answeredRelays.includes(r)) };
}

/** The plaintext of `event`. Throws `SignerQuietError`. */
export async function openBookmarkList({ npub, pubkey }: NostrIdentity, event: Event): Promise<string> {
  const text = await askQuietly(() => decryptWithTimeout(pubkey, event.content, 'unattended'));
  answered(npub);
  return text;
}

/** Another device wrote while the signer worked: the signed event is thrown away. */
export class BookmarksMovedError extends Error {
  constructor() { super('newer bookmarks arrived'); this.name = 'BookmarksMovedError'; }
}

/** Send the list over the one that `look` saw. `known`: the date of the newest one that this
 *  device knows, which a relay can have lost. Throws `SignerQuietError`, `SignStoppedError`,
 *  `BookmarksMovedError`, or that no relay took it. */
export async function sendBookmarkList(identity: NostrIdentity, plaintext: string, look: BookmarkLook, known: number): Promise<Event> {
  const { npub, pubkey } = identity;
  const mayStill = () => { if (!bookmarkSyncOn(npub)) throw new SignStoppedError(); };
  const from = Date.now();
  const content = await askQuietly(async () => await encryptForOwner(pubkey, requireNip44(), escapeJsonForAmber(plaintext)));
  mayStill();
  const ms = quietMs();
  const at = Date.now();
  let signed = false;
  const beforePublish = async () => {
    signed = true;
    mayStill();
    // A signer can hold a request for a while: then the relays are asked again.
    if (Date.now() - from > 4_000) {
      const now = await readBookmarkList(identity);
      if (!now || (now.event && now.event.id !== look.event?.id && supersedes(now.event, look.event))) throw new BookmarksMovedError();
      mayStill();
    }
  };
  const { event } = assertPublished(await askSignerOnce(() => signAndPublish(
    template(content, noteDate(Math.floor(Date.now() / 1000), Math.max(known, look.event?.created_at ?? 0))),
    look.relays,
    { owner: pubkey, signal: AbortSignal.timeout(ms), beforePublish },
  )).catch((e: unknown) => {
    throw signed ? e : new SignerQuietError(Date.now() - at > ms * 2 + 5_000);
  }), 'bookmarks');
  answered(npub);
  return event;
}

/** REMOVE FROM NOSTR, on a press, with the switch off: an empty event over the list. Null when
 *  the relays answered and hold none. */
export async function removeBookmarkList(identity: NostrIdentity): Promise<PublishedNote | null> {
  const beforePublish = async () => {
    if (bookmarkSyncOn(identity.npub) || storage.npub.get() !== identity.npub) throw new SignStoppedError();
  };
  const look = await readBookmarkList(identity);
  if (look && !look.event?.content) return null;
  await beforePublish();
  return assertPublished(await signAndPublish(
    template('', noteDate(Math.floor(Date.now() / 1000), look?.event?.created_at)),
    look?.relays.length ? look.relays : resolvePublishRelays(identity),
    { owner: identity.pubkey, signal: AbortSignal.timeout(120_000), beforePublish },
  ), 'bookmarks removal');
}
