'use client';

// The now-playing note: one private event that says what this account listened to last, and
// where in it, so the player of another device of the same person can hold it too. On every
// site (`PLACE_SYNC`), and off until the person turns "Keep my place on my other devices" on.
// docs/nostr.md, "Now playing on another device".
//
//   - kind 30078 (NIP-78), d `boostmebitch:now-playing`, at the USER's pubkey. Not per brand,
//     for the reason `SETTINGS_D_TAG` gives.
//   - content: NIP-44 to the person's own key, the text of `noteText` (lib/now-sync.ts)
//   - created_at: the time of the LISTENING, not of the send
//
// THE SIGNER IS ASKED WITH NOBODY AT THE SCREEN, which nothing else here does with a remote
// signer. The switch is the person's yes, for this one event, and only after `testSigner` saw
// that this signer answers by itself. Every other request goes through `askQuietly`: once,
// for a short time. Two in a row with no answer, and the switch stops (`strike`). Those rules
// are lib/nostr/quiet-signer.ts, which "Sync my queue" shares (lib/nostr/queue-list.ts).

import { FEED_QUERY_MAX_WAIT_MS } from './pool';
import { escapeJsonForAmber } from './amber-safe-text';
import { askSignerOnce } from './bunker';
import { afterList, assertRemoved, bringUpToDate, readList, type ListRead } from './own-list';
import { ownSend } from './own-relay';
import { assertPublished, encryptForOwner, signAndPublish, SignStoppedError, type PublishedNote } from './publish';
import { answeredOn, askQuietly, quietMs, signerKind, signerReady, SignerQuietError, strikeOn, testQuietSigner } from './quiet-signer';
import { supersedes } from './read-trust';
import { backupReadRelays, resolvePublishRelays } from './relays';
import { decryptWithTimeout, requireNip44 } from './signer';
import { storage, type NowCopy } from '../storage';
import { PLACE_SYNC } from '../beta';
import { BRAND } from '../brand';
import { noteDate, noteText, readNote, type Heard } from '../now-sync';
import type { NostrIdentity } from './auth';
import type { Event } from 'nostr-tools';

const KIND = 30078;
export const NOW_PLAYING_D_TAG = 'boostmebitch:now-playing';

/** `cannot`: Amber opens as its own app for each request, so it is never asked. */
export type NowSyncState = 'on' | 'off' | 'stopped' | 'cannot';

/** The switch of `npub` on this device, for the signer in use now. */
export function nowSyncState(npub: string): NowSyncState {
  const kind = signerKind();
  if (!PLACE_SYNC || kind === 'amber') return 'cannot';
  const v = storage.nowSync.get(npub);
  if (v === 'stopped') return 'stopped';
  return v?.split(':')[0] === kind ? 'on' : 'off';
}

/** Read again after every wait: the switch or the account can change meanwhile. */
export const nowSyncOn = (npub: string) => storage.npub.get() === npub && nowSyncState(npub) === 'on';
/** One request more that the signer did not answer, or refused (`strikeOn`). */
export const strike = (npub: string) => { if (nowSyncOn(npub)) strikeOn(storage.nowSync, npub); };
const answered = (npub: string) => { if (nowSyncOn(npub)) answeredOn(storage.nowSync, npub); };

const template = (content: string, created_at: number) => ({ kind: KIND, created_at, tags: [['d', NOW_PLAYING_D_TAG]], content });

/** Does this signer answer by itself? Asked when the switch comes on (`testQuietSigner`). */
export const testSigner = (identity: NostrIdentity) => testQuietSigner(identity, template);

/** The switch, after `testSigner` or the person's "off". */
export const setNowSync = (npub: string, on: boolean) => storage.nowSync.set(npub, on ? signerKind() : null);

/** `relays`: the ones a send may go to. `ok`: a relay did answer, so "none" means none. */
export interface NowLook extends ListRead { relays: string[]; ok: boolean }

/** The newest note the relays hold, the app's own one included. `all`: wait for every relay
 *  (before a late send), else the first good answer is enough. No request to the signer. */
export async function readNowPlaying(identity: NostrIdentity, all: boolean): Promise<NowLook> {
  const read = await readList(backupReadRelays(identity), { kind: KIND, pubkey: identity.pubkey, d: NOW_PLAYING_D_TAG }, all, FEED_QUERY_MAX_WAIT_MS);
  const publish = resolvePublishRelays(identity);
  return {
    ...read,
    relays: all ? publish.filter((r) => read.answeredRelays.includes(r)) : publish,
    ok: all ? read.answered > 0 || !!read.event : read.trustworthy,
  };
}

/** The newest note, as it was signed, to the relays that are behind. */
export const repairNowPlaying = (npub: string, look: NowLook) =>
  bringUpToDate(look, look.relays.filter((r) => look.answeredRelays.includes(r)), storage.nowCopy.get(npub));

/** What `event` says, asked of the signer once per event (`storage.nowCopy`). Null when the
 *  signer is not there yet; throws `SignerQuietError`. An emptied note names nothing. */
export async function openNowPlaying({ npub, pubkey }: NostrIdentity, event: Event): Promise<NowCopy | null> {
  let text = '';
  if (event.content) {
    if (!(await signerReady()) || !nowSyncOn(npub)) return null;
    text = await askQuietly(() => decryptWithTimeout(pubkey, event.content, 'unattended'));
    answered(npub);
  }
  const copy: NowCopy = { ...readNote(text, event.created_at), id: event.id, created_at: event.created_at };
  if (storage.npub.get() === npub && supersedes(event, storage.nowCopy.get(npub))) storage.nowCopy.set(npub, copy);
  return copy;
}

/** Send one note. `after`: the date of the event it replaces. Throws `SignerQuietError`,
 *  `SignStoppedError` when the switch or the account changed, or that no relay took it. */
export async function sendNowPlaying(identity: NostrIdentity, heard: Heard, after: number, relays = resolvePublishRelays(identity)): Promise<void> {
  const { npub, pubkey } = identity;
  const mayStill = async () => { if (!nowSyncOn(npub)) throw new SignStoppedError(); };
  // Amber never gets this one; the escape keeps the text safe if the format moves on.
  const text = escapeJsonForAmber(noteText(heard, BRAND.wireName));
  const content = await askQuietly(async () => await encryptForOwner(pubkey, requireNip44(), text));
  await mayStill();
  const ms = quietMs();
  const from = Date.now();
  let signed = false;
  const beforePublish = async () => { signed = true; await mayStill(); };
  const { event } = assertPublished(await askSignerOnce(() => signAndPublish(
    template(content, noteDate(heard.at, after)),
    relays,
    // No look at what the app's own relay holds: the date is the time of the listening, so a
    // relay with a later one refuses this, and that is right.
    { owner: pubkey, signal: AbortSignal.timeout(ms), beforePublish, own: ownSend() },
  )).catch((e: unknown) => {
    throw signed ? e : new SignerQuietError(Date.now() - from > ms * 2 + 5_000);
  }), 'now playing');
  answered(npub);
  if (storage.npub.get() === npub) storage.nowCopy.set(npub, { ...readNote(text, event.created_at), id: event.id, created_at: event.created_at });
}

/** REMOVE FROM NOSTR, on a press, with the switch off: an empty event over the note. Null
 *  when the relays answered and hold none. */
export async function removeNowPlaying(identity: NostrIdentity): Promise<PublishedNote | null> {
  const beforePublish = async () => {
    if (nowSyncOn(identity.npub) || storage.npub.get() !== identity.npub) throw new SignStoppedError();
  };
  const look = await readNowPlaying(identity, true);
  const { event, own, relays } = look;
  if (look.ok && !event?.content && (event || !own.silent)) {
    bringUpToDate(look, relays, null);
    return null;
  }
  storage.nowCopy.clear(identity.npub);
  await beforePublish();
  return assertRemoved(await signAndPublish(
    template('', noteDate(Math.floor(Date.now() / 1000), event?.created_at)),
    relays.length ? relays : resolvePublishRelays(identity),
    { owner: identity.pubkey, signal: AbortSignal.timeout(120_000), beforePublish, own: afterList(ownSend()) },
  ), 'now playing removal');
}
