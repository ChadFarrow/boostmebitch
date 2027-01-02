'use client';

// Asking a signer with NOBODY AT THE SCREEN, for the four things that may do so: the now-playing
// note (now-playing.ts), the synced queue (queue-list.ts) and the clip bookmarks
// (bookmark-list.ts), these two ALPHA ONLY, and the settings of a site (site-settings-note.ts). The first
// three have a switch of their own, off until the person turns it on; the fourth has "App settings". A yes for one is no yes for another.
// docs/claude-reference/signer-rules.md: nothing else ASKS with this file. The record of a streamed payment
// (quiet-record-run.ts) has other rules, `maySignNow`, and takes only `signerKind` and `signerIsThere`.
//
//   - `testQuietSigner` when a switch comes on: only a signer that answers by itself.
//   - `askQuietly` for each request: once, for a short time, with no approval banner.
//   - `strikeOn`: two requests in a row with no answer, and that switch stops.

import { askSignerOnce, pingBunkerAdapter } from './bunker';
import { encryptForOwner, unlessStopped } from './publish';
import { activeNostr, getActiveBunker, getNip44, requireNip44, waitForListSigner } from './signer';
import { storage } from '../storage';
import { MAX_STRIKES } from '../now-sync';
import type { NostrIdentity } from './auth';
import type { EventTemplate } from 'nostr-tools';

export type SignerKind = 'extension' | 'bunker' | 'local' | 'amber';
export const signerKind = (): SignerKind => storage.signer.get() ?? 'extension';

/** A switch on disk: `<signer kind>` while on, `<signer kind>:<n>` after n failures, 'stopped'. */
interface Switch { get: (npub: string) => string | null; set: (npub: string, v: string | null) => boolean }
const strikes = (at: Switch, npub: string) => Number(at.get(npub)?.split(':')[1] ?? 0);

/** One request more that the signer did not answer, or refused. Ask first whether it is on. */
export function strikeOn(at: Switch, npub: string): void {
  const n = strikes(at, npub) + 1;
  at.set(npub, n >= MAX_STRIKES ? 'stopped' : `${signerKind()}:${n}`);
}
export const answeredOn = (at: Switch, npub: string) => { if (strikes(at, npub)) at.set(npub, signerKind()); };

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
export const quietMs = () => (signerKind() === 'bunker' ? 10_000 : 5_000);

/** One request, sent once, with nobody asked to look at it. */
export async function askQuietly<T>(ask: () => Promise<T>, ms = quietMs()): Promise<T> {
  const from = Date.now();
  try {
    return await unlessStopped(askSignerOnce(ask), AbortSignal.timeout(ms));
  } catch {
    throw new SignerQuietError(Date.now() - from > ms * 2 + 5_000);
  }
}

/** One request that the person may have to approve now. */
const askPerson = <T>(ask: () => Promise<T>) => unlessStopped(ask(), AbortSignal.timeout(60_000));

/**
 * Does this signer answer by itself? Asked when a switch comes on, with the person there.
 * The three requests of that feature go out two times: the first round may be approved (and
 * "always" chosen), the second must come back faster than a person can press. Nothing is
 * published. A key this app keeps asks nobody, so it has no test. `template` is the event of
 * the feature: a signer's "always" can be for one kind.
 */
export async function testQuietSigner({ pubkey }: NostrIdentity, template: (content: string, created_at: number) => EventTemplate): Promise<'ok' | 'asks' | 'no'> {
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
