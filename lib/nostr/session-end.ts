// WHO MAY END A SIGN-IN (issue #1077, 2026-12-26).
//
// A session ends when the person presses sign out, or when it is PROVEN that it can
// never work again. Before this file any restore that failed ended it: a page that
// iOS loaded in the background, on a locked phone, deleted the session and the
// wallet connection, and the person met a blank sign-in hours later.
//
// What counts as proof is decided where the thing is read, not here:
//   - `nokey`, `deadkey`: the sealed key is gone or can never open again, found by
//     two reads on a page that a person sees (`proven`, ./local-key-store.ts);
//   - `nopointer`, `badpointer`: the address of the remote signer is not stored, or
//     is no address;
//   - `otherkey`: the key on this device, or the one the browser extension now
//     holds, is of another account.
// A thrown error, a read that failed, a hidden page and a relay that is silent are
// never proof: the session stays and the read runs again.
//
// Every such end goes through `endSession` (./auth.ts), which writes one line in the
// bug report's log. <NostrAuth> is the one listener: it tears the session down and
// says so on screen (`sessionEndText`).
//
// Import-free at runtime: `check:sealedstore` loads it under plain Node.
import type { SignerEndVia, SignerEndWay } from './signer-log';

export interface SessionEnd {
  via: SignerEndVia;
  way: SignerEndWay;
}

// A number for the session on this page. A restore remembers the number it started
// in, and what it finds says nothing about a later one: a person who signed out and
// in again (the SAME account too) while an old read was still running must not be
// signed out by it. The account's npub alone cannot tell those two apart.
let session = 0;
export const sessionNow = (): number => session;
/** A sign-in completed, or the session ended. */
export function newSession(): void { session += 1; }

/** Returns true when it ended the session. */
type Listener = (end: SessionEnd) => boolean;
const listeners = new Set<Listener>();
export function onSessionEnd(cb: Listener): () => void {
  listeners.add(cb);
  return () => { listeners.delete(cb); };
}

/** Tell the listener. False when nothing ended: a newer session, no listener (a
 *  route without <NostrAuth>), or a listener that refused. Nothing is torn down
 *  then, and the next read finds the same proof. */
export function tellSessionEnd(end: SessionEnd, startedIn: number): boolean {
  if (startedIn !== session) return false;
  return [...listeners].some((cb) => cb(end));
}

/** What the person reads: what happened, whose account it was, and what to do. */
export function sessionEndText(via: SignerEndVia, name: string): string {
  if (via === 'bunker') {
    return `You were signed out as ${name}: this device lost its link to your signer. Sign in again with your signer app.`;
  }
  if (via === 'ext') {
    return `You were signed out as ${name}: your browser extension uses another account now. Sign in again with the account you want.`;
  }
  return `You were signed out as ${name}: this device no longer has the key of that account. Sign in again the way you did before.`;
}
