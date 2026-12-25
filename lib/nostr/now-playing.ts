'use client';

// The now-playing note: one private event that says what this account listened to last, and
// where in it, so the player of another device of the same person can hold it too. ALPHA ONLY
// (`IS_ALPHA`), and off until the person turns "Keep my place on my other devices" on.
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
// for a short time. Two in a row with no answer, and the switch stops (`strike`).

import { FEED_QUERY_MAX_WAIT_MS } from './pool';
import { escapeJsonForAmber } from './amber-safe-text';
import { askSignerOnce, pingBunkerAdapter } from './bunker';
import { assertPublished, encryptForOwner, signAndPublish, SignStoppedError, unlessStopped, type PublishedNote } from './publish';
import { collectEventsDetailed, fetchLatestEventDetailed } from './event-queries';
import { supersedes } from './read-trust';
import { backupReadRelays, resolvePublishRelays } from './relays';
import { activeNostr, decryptWithTimeout, getActiveBunker, getNip44, requireNip44, waitForListSigner } from './signer';
import { storage, type NowCopy } from '../storage';
import { IS_ALPHA } from '../beta';
import { BRAND } from '../brand';
import { MAX_STRIKES, noteDate, noteText, readNote, type Heard } from '../now-sync';
import type { NostrIdentity } from './auth';
import type { Event } from 'nostr-tools';

const KIND = 30078;
export const NOW_PLAYING_D_TAG = 'boostmebitch:now-playing';

type Kind = 'extension' | 'bunker' | 'local' | 'amber';
const signerKind = (): Kind => storage.signer.get() ?? 'extension';

/** `cannot`: Amber opens as its own app for each request, so it is never asked. */
export type NowSyncState = 'on' | 'off' | 'stopped' | 'cannot';

/** The switch of `npub` on this device, for the signer in use now. */
export function nowSyncState(npub: string): NowSyncState {
  const kind = signerKind();
  if (!IS_ALPHA || kind === 'amber') return 'cannot';
  const v = storage.nowSync.get(npub);
  if (v === 'stopped') return 'stopped';
  return v?.split(':')[0] === kind ? 'on' : 'off';
}

/** Read again after every wait: the switch or the account can change meanwhile. */
export const nowSyncOn = (npub: string) => storage.npub.get() === npub && nowSyncState(npub) === 'on';
const strikes = (npub: string) => Number(storage.nowSync.get(npub)?.split(':')[1] ?? 0);

/** One request more that the signer did not answer, or refused. */
export function strike(npub: string): void {
  if (!nowSyncOn(npub)) return;
  const n = strikes(npub) + 1;
  storage.nowSync.set(npub, n >= MAX_STRIKES ? 'stopped' : `${signerKind()}:${n}`);
}
const answered = (npub: string) => {
  if (nowSyncOn(npub) && strikes(npub)) storage.nowSync.set(npub, signerKind());
};

/** Is there a signer to ask? Waits for a remote one that the page load still connects. */
export const signerReady = async () => (await waitForListSigner()) && !!getNip44();

/** A remote signer that is there answers a `ping` with nobody asked. */
export async function signerIsThere(): Promise<boolean> {
  const link = getActiveBunker();
  return link ? pingBunkerAdapter(link) : signerKind() !== 'bunker';
}

/** The signer said no, or nothing. Never a relay's fault or the network's. */
export class SignerQuietError extends Error {
  /** `slept`: the phone stopped the page in the middle, so the silence proves nothing. */
  constructor(readonly slept: boolean) { super('the signer did not answer by itself'); this.name = 'SignerQuietError'; }
}

/** How long a signer that answers by itself may take for one request. A remote signer on a
 *  phone is first woken by a push. */
const quietMs = () => (signerKind() === 'bunker' ? 10_000 : 5_000);

/** One request, sent once, with nobody asked to look at it. */
async function askQuietly<T>(ask: () => Promise<T>, ms = quietMs()): Promise<T> {
  const from = Date.now();
  try {
    return await unlessStopped(askSignerOnce(ask), AbortSignal.timeout(ms));
  } catch {
    throw new SignerQuietError(Date.now() - from > ms * 2 + 5_000);
  }
}

/** One request that the person may have to approve now. */
const askPerson = <T>(ask: () => Promise<T>) => unlessStopped(ask(), AbortSignal.timeout(60_000));

const template = (content: string, created_at: number) => ({ kind: KIND, created_at, tags: [['d', NOW_PLAYING_D_TAG]], content });

/**
 * Does this signer answer by itself? Asked when the switch comes on, with the person there.
 * The three requests of this feature go out two times: the first round may be approved (and
 * "always" chosen), the second must come back faster than a person can press. Nothing is
 * published. A key this app keeps asks nobody, so it has no test.
 */
export async function testSigner({ pubkey }: NostrIdentity): Promise<'ok' | 'asks' | 'no'> {
  const kind = signerKind();
  if (kind === 'local') return 'ok';
  if (kind === 'amber' || !(await signerReady())) return 'no';
  const round = async (ask: typeof askPerson) => {
    const content = await ask(() => encryptForOwner(pubkey, requireNip44(), '{"v":1}'));
    if ((await ask(() => requireNip44().decrypt(pubkey, content))) !== '{"v":1}') throw new Error('not the same text');
    const signed = await ask(() => activeNostr()!.signEvent(template(content, Math.floor(Date.now() / 1000))));
    if (signed.pubkey !== pubkey) throw new Error('another key');
  };
  try { await round(askPerson); } catch { return 'no'; }
  const from = Date.now();
  try { await round(askQuietly); } catch { return 'asks'; }
  return Date.now() - from <= (kind === 'bunker' ? 15_000 : 2_000) ? 'ok' : 'asks';
}

/** The switch, after `testSigner` or the person's "off". */
export const setNowSync = (npub: string, on: boolean) => storage.nowSync.set(npub, on ? signerKind() : null);

/** The newest note the relays hold. `all`: wait for every relay (before a late send), else
 *  the first good answer is enough. `relays`: the ones a send may go to. `ok`: a relay did
 *  answer, so "none" means none. No request to the signer. */
export async function readNowPlaying(identity: NostrIdentity, all: boolean): Promise<{ event: Event | null; relays: string[]; ok: boolean }> {
  const query: Parameters<typeof collectEventsDetailed> = [
    backupReadRelays(identity),
    { kinds: [KIND], authors: [identity.pubkey], '#d': [NOW_PLAYING_D_TAG], limit: 1 },
    FEED_QUERY_MAX_WAIT_MS,
    { pubkey: identity.pubkey, kinds: [KIND], dTag: NOW_PLAYING_D_TAG },
  ];
  const publish = resolvePublishRelays(identity);
  if (!all) {
    const { event, trustworthy } = await fetchLatestEventDetailed(...query);
    return { event, relays: publish, ok: trustworthy };
  }
  const { events, answeredRelays } = await collectEventsDetailed(...query);
  return {
    event: events.reduce<Event | null>((best, e) => (supersedes(e, best) ? e : best), null),
    relays: publish.filter((r) => answeredRelays.includes(r)),
    ok: answeredRelays.length > 0,
  };
}

/** What `event` says, asked of the signer once per event (`storage.nowCopy`). Null when the
 *  signer is not there yet; throws `SignerQuietError`. An emptied note names nothing. */
export async function openNowPlaying({ npub, pubkey }: NostrIdentity, event: Event): Promise<Heard | null> {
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
    { owner: pubkey, signal: AbortSignal.timeout(ms), beforePublish },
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
  const { event, ok, relays } = await readNowPlaying(identity, true);
  if (ok && !event?.content) return null;
  storage.nowCopy.clear(identity.npub);
  await beforePublish();
  return assertPublished(await signAndPublish(
    template('', noteDate(Math.floor(Date.now() / 1000), event?.created_at)),
    relays.length ? relays : resolvePublishRelays(identity),
    { owner: identity.pubkey, signal: AbortSignal.timeout(120_000), beforePublish },
  ), 'now playing removal');
}
