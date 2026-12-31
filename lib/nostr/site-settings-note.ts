'use client';

// The note with the settings of ONE SITE (alpha today): kind 30078, d
// `boostmebitch:settings:<site>` at the USER's pubkey, NIP-44 to the person's own key, the text
// of `noteText` (site-settings.ts). docs/nostr.md, "The settings of a site".
//
// WHO MAY BE ASKED WITH NOBODY AT THE SCREEN: a signer that answers by itself, and no other
// (`siteQuiet`). The switch "App settings" is the person's yes for this note. That the signer
// answers by itself is a fact about the signer: a test on a press here, or the same test for
// "Keep my place". Every other signer is asked by a press on SYNC NOW alone.

import { escapeJsonForAmber } from './amber-safe-text';
import { askSignerOnce } from './bunker';
import { assertPublished, encryptForOwner, signAndPublish, SignStoppedError, unlessStopped } from './publish';
import { answeredOn, askQuietly, quietMs, signerIsThere, signerKind, signerReady, SignerQuietError, strikeOn, testQuietSigner } from './quiet-signer';
import { readSettingsToReplace, SETTINGS_KIND, SITE_SETTINGS_D_TAG, type SettingsLook } from './settings-backup';
import { decryptWithTimeout, requireNip44 } from './signer';
import { nowSyncOn } from './now-playing';
import { readNote, noteText, type Doc } from './site-settings';
import { bringUpToDate, sendOverOwn } from './own-list';
import { SETTINGS_SITE } from '../beta';
import { BRAND } from '../brand';
import { storage } from '../storage';
import type { NostrIdentity } from './auth';
import type { Event } from 'nostr-tools';

/** No signer to ask: a remote one that is not connected, an extension that is gone. */
export class SignerGoneError extends SignStoppedError {}
/** How long a press waits for one answer. A person may have to find the phone first, but an
 *  extension that went away never answers, and the next look must not wait for it for ever. */
const PRESS_MS = 120_000;
const pressed = <T>(ask: Promise<T>): Promise<T> => {
  const end = AbortSignal.timeout(PRESS_MS);
  return unlessStopped(ask, end).catch((e: unknown) => { throw end.aborted ? new SignerQuietError(false) : e; });
};

const D_TAG = SITE_SETTINGS_D_TAG ?? '';
const template = (content: string, created_at: number) => ({ kind: SETTINGS_KIND, created_at, tags: [['d', D_TAG]], content });

/** On for this account on this device? Read again after every wait. */
export const siteOn = (npub: string) => !!SETTINGS_SITE && storage.npub.get() === npub && storage.nostrSync.on('settings', npub);

/** `press`: only SYNC NOW asks it. `stopped`: it answered by itself once, and no longer does. */
export type SiteSigner = 'self' | 'press' | 'stopped';
export function siteSigner(npub: string): SiteSigner {
  const kind = signerKind();
  if (kind === 'local') return 'self';
  const v = storage.siteSigner.get(npub);
  if (v === 'stopped' && kind !== 'amber') return 'stopped';
  return kind !== 'amber' && (v?.split(':')[0] === kind || (v === null && nowSyncOn(npub))) ? 'self' : 'press';
}
export const siteQuiet = (npub: string) => siteSigner(npub) === 'self';

/** No press here has tested this signer yet. */
export const siteSignerUntested = (npub: string) => signerKind() !== 'amber' && !siteQuiet(npub) && storage.siteSigner.get(npub) !== `asks:${signerKind()}`;

/** Test the signer, on a press. 'ok': from now on it is asked by itself. The other answers are
 *  kept too, so the next press asks for what it needs and not for a test again. */
export async function testSiteSigner(identity: NostrIdentity): Promise<'ok' | 'asks' | 'no'> {
  const kind = signerKind();
  const answer = await testQuietSigner(identity, template);
  if (siteOn(identity.npub) && signerKind() === kind && answer !== 'no') storage.siteSigner.set(identity.npub, answer === 'ok' ? kind : `asks:${kind}`);
  return answer;
}

/** What was learned from the test of "Keep my place" stays when that switch goes off. */
export function keepSignerFact(npub: string): void {
  if (storage.siteSigner.get(npub) === null && siteQuiet(npub) && signerKind() !== 'local') storage.siteSigner.set(npub, signerKind());
}

/** The newest note on every relay, and the ones a send may go to (null: one stayed silent). */
export const readSiteNote = (identity: NostrIdentity) => readSettingsToReplace(identity, D_TAG);

const answered = (npub: string) => { if (signerKind() !== 'local') answeredOn(storage.siteSigner, npub); };

/** A signer that was asked with nobody there and gave nothing. No network is not its fault. */
export async function siteStrike(identity: NostrIdentity, e: unknown): Promise<void> {
  const { npub } = identity;
  if (!(e instanceof SignerQuietError) || e.slept || signerKind() === 'local') return;
  const { targets } = await readSiteNote(identity).catch(() => ({ targets: null }));
  if (targets && (await signerIsThere()) && siteOn(npub) && siteQuiet(npub)) strikeOn(storage.siteSigner, npub);
}

/** Open a note: null for a text that this version cannot read. Throws when the signer did not. */
export async function openSiteNote({ npub, pubkey }: NostrIdentity, event: Event, press: boolean): Promise<Doc | null> {
  if (!(await signerReady())) throw new SignerGoneError();
  const raw = press
    ? await pressed(decryptWithTimeout(pubkey, event.content, 'user-initiated', { bunkerApproval: true, amberTrip: true }))
    : await askQuietly(() => decryptWithTimeout(pubkey, event.content, 'unattended'));
  if (!press) answered(npub);
  return readNote(raw);
}

type Version = { id: string; created_at: number };
/** The newest note, as it was signed, to the relays that are behind. `known`: the newest one that
 *  this device knows. */
export const repairSiteNote = (look: SettingsLook, known: Version | null) => bringUpToDate(look, look.writers, known);

/** Send `doc` to `relays`, and to the app's own relay. `over`: the newest version of the note,
 *  which `doc` was joined with; it goes out with a later date. Nothing goes out when the switch or
 *  the account changed meanwhile. Resolves once a relay has it. */
export async function sendSiteNote(identity: NostrIdentity, doc: Doc, over: Version | null, { own }: SettingsLook, relays: string[], press: boolean): Promise<Version> {
  const { npub, pubkey } = identity;
  const mayStill = async () => { if (!siteOn(npub)) throw new SignStoppedError(); };
  if (!(await signerReady())) throw new SignerGoneError();
  await mayStill();
  // A name can hold a `?`, which cuts a request to Amber (lib/nostr/amber-safe-text.ts).
  const plain = escapeJsonForAmber(noteText(doc, SETTINGS_SITE!, BRAND.wireName));
  const seal = async () => { const sealed = await encryptForOwner(pubkey, requireNip44(), plain); return sealed; };
  const content = press ? await pressed(seal()) : await askQuietly(seal);
  await mayStill();
  const event = template(content, Math.max(Math.floor(Date.now() / 1000), (over?.created_at ?? 0) + 1));
  const from = Date.now();
  let signed = false;
  const beforePublish = async () => { signed = true; await mayStill(); };
  const go = (ms: number) => signAndPublish(event, relays, { owner: pubkey, signal: AbortSignal.timeout(ms), beforePublish, own: sendOverOwn(own, over) });
  const note = await (press ? go(PRESS_MS) : askSignerOnce(() => go(quietMs()))).catch((e: unknown) => {
    throw signed ? e : new SignerQuietError(!press && Date.now() - from > quietMs() * 2 + 5_000);
  });
  const { event: out } = assertPublished(note, 'site settings');
  if (!press) answered(npub);
  return { id: out.id, created_at: out.created_at };
}
