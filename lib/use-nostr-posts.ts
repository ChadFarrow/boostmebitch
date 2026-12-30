'use client';

import { useMemo, useSyncExternalStore } from 'react';
import { IS_ALPHA } from './beta';
import { stricterRecord } from './nostr/quiet-record';
import { quietEnd, subscribeQuietRecords } from './nostr/quiet-record-run';
import { POST_AS, rowUnder, type PostAs, type PostRow } from './nostr-posts';
import { maySendToNostr, NOSTR_SEND_TYPES, type NostrSendTypeId } from './nostr-send';
import { storage, subscribeBoostShare, subscribeNostrSend, subscribeStreamName, subscribeStreamRecordAs } from './storage';

/**
 * The rows of "What I post to Nostr", over the keys that the code that posts reads: the boost window's
 * choice, the record of streamed sats (alpha), and each type of lib/nostr-send.ts. Rules and words:
 * lib/nostr-posts.ts. **Nothing here is stored**, and nothing that posts asks this file.
 */
export type PostKind = 'boosts' | 'streamed' | NostrSendTypeId;
export type NostrPostRow = PostRow & { kind: PostKind };

const SENDS = NOSTR_SEND_TYPES.filter((x) => x.offered);
/** With boosts alone there is nothing to set all at once: that site keeps the row "When I boost". */
export const ONE_CHOICE: boolean = IS_ALPHA || SENDS.length > 0;

function postRows(npub: string): NostrPostRow[] {
  const boosts: PostAs = storage.shareNostr.get() ? storage.shareNostrAs.get() : 'none';
  const rows: NostrPostRow[] = [{ kind: 'boosts', noun: 'boosts', as: boosts, goes: boosts, picked: true, can: POST_AS }];
  if (IS_ALPHA) {
    // As `recordAs` and `recordBy` have it (quiet-record-run.ts), FROM THE STORED CHOICE: the name on
    // the payments makes a record less, never more, and Amber, which opens as its own app for each
    // signature, signs none.
    const amber = storage.signer.get() === 'amber';
    const can: PostAs[] = amber ? ['site', 'none'] : [...POST_AS];
    const chosen = storage.streamRecordAs.get(npub);
    const name = storage.streamName.get();
    const sent = stricterRecord(chosen ?? 'none', name === 'name' ? 'self' : name === 'anonymous' ? 'site' : 'none');
    const goes = amber && sent === 'self' ? 'none' : sent;
    // A My feed that was stored with another signer has no box with Amber, so the row shows what it
    // comes to. It stays stored, for that signer, until a press.
    const as = chosen && can.includes(chosen) ? chosen : goes;
    // A signer or the relays can hold the records back too: `useStreamRecords` says why.
    rows.push({ kind: 'streamed', noun: 'streamed sats', as, goes: quietEnd() ? 'none' : goes, picked: chosen !== null, can });
  }
  for (const x of SENDS) {
    const as = maySendToNostr(x.id, npub) ? 'self' : 'none';
    rows.push({ kind: x.id, noun: x.label.toLowerCase(), as, goes: as, picked: storage.nostrSend.answered(x.id, npub), can: ['self', 'none'] });
  }
  return rows;
}

/** One row. False: it did not reach the disk, so it holds for this visit only. */
export function setPost(npub: string, kind: PostKind, as: PostAs): boolean {
  if (kind === 'streamed') return storage.streamRecordAs.set(npub, as);
  if (kind !== 'boosts') return storage.nostrSend.set(kind, npub, as === 'self');
  // Whose name first: a boost note must not be on with the name of the choice before.
  const who = as === 'none' || storage.shareNostrAs.set(as);
  return storage.shareNostr.set(as !== 'none') && who;
}

/** Every row at once: the press on the top choice. */
export const setAllPosts = (npub: string, rows: readonly NostrPostRow[], top: PostAs): boolean =>
  rows.map((r) => setPost(npub, r.kind, rowUnder(r, top))).every(Boolean);

/** This tab, and another one: a screen that stays open must not name a choice that is gone. */
const subscribe = (fn: () => void): (() => void) => {
  const offs = [subscribeBoostShare, subscribeStreamRecordAs, subscribeNostrSend, subscribeStreamName, subscribeQuietRecords].map((on) => on(fn));
  window.addEventListener('storage', fn);
  return () => { offs.forEach((off) => off()); window.removeEventListener('storage', fn); };
};

/** The rows of this account, live. None signed out: there the page has the row of streamed sats alone. */
export function useNostrPosts(npub: string | null): NostrPostRow[] {
  const text = useSyncExternalStore(subscribe, () => (npub ? JSON.stringify(postRows(npub)) : '[]'), () => '[]');
  return useMemo(() => JSON.parse(text) as NostrPostRow[], [text]);
}
