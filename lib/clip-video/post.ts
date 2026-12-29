// Puts a made clip on the person's Blossom server and posts it as a Nostr note. Browser-only.
//
// THE FILE GOES FROM THE DEVICE TO THE BLOSSOM SERVER. It never touches our server: that is
// the cost rule of this whole folder (./make.ts).
//
// Two signatures, both only after a press: the upload permission (kind 24242, for the server,
// on no relay) and the note (kind 1). The signer may be a person with a second app, so each
// waits up to 2 minutes. docs/nostr.md, "What this app signs, and who asked".

import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { base64Utf8, fetchBlossomServers, serves } from '@/lib/community/blossom';
import { artUploadServers } from '@/lib/community/rules';
import type { NostrIdentity } from '@/lib/nostr/auth';
import { clipRelays } from '@/lib/nostr/clips';
import { assertPublished, signAndPublish, unlessStopped, WrongSignerError, type PublishedNote } from '@/lib/nostr/publish';
import { sanitizeRelays } from '@/lib/nostr/relays';
import { activeNostr } from '@/lib/nostr/signer';
import { textHoldsSecret } from '@/lib/nostr/npub-input';
import type { buildVideoNote } from './note';

const SIGN_WAIT_MS = 120_000;
/** Long enough for a 2-minute clip on a slow phone line, and for a second server after it. */
const AUTH_LIFETIME_S = 3600;
/** No byte has moved for this long: the line is gone. A total limit would stop a slow phone that works. */
const STALL_MS = 45_000;
/** After the last byte, the server may still work on the file. */
const ANSWER_MS = 120_000;
const HASH_PART = 4 * 1024 * 1024;
/** Only the status of an answer is read, so a server cannot fill the memory with its body. */
const ANSWER_MAX = 64 * 1024;

export type PostProblem = 'no-signer' | 'refused' | 'too-big' | 'network' | 'not-served' | 'secret' | 'cancelled';
export class PostError extends Error {
  constructor(public readonly problem: PostProblem, detail = '') {
    super(detail ? `${problem}: ${detail}` : problem);
    this.name = 'PostError';
  }
}

/** In parts with a pause between them, so a 50 MB file does not freeze the page. */
async function hashOf(blob: Blob, signal: AbortSignal): Promise<string> {
  const h = sha256.create();
  for (let at = 0; at < blob.size; at += HASH_PART) {
    if (signal.aborted) throw new PostError('cancelled');
    h.update(new Uint8Array(await blob.slice(at, at + HASH_PART).arrayBuffer()));
    await new Promise((r) => { setTimeout(r); });
  }
  return bytesToHex(h.digest());
}

/** One PUT. XMLHttpRequest, because `fetch` cannot say how much of an upload has gone. */
function put(server: string, blob: Blob, hash: string, auth: string, onProgress: (part: number) => void, signal: AbortSignal): Promise<number> {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    let timer: ReturnType<typeof setTimeout>;
    const wait = (ms: number) => { clearTimeout(timer); timer = setTimeout(() => x.abort(), ms); };
    const stop = () => x.abort();
    const end = (done: () => void) => { clearTimeout(timer); signal.removeEventListener('abort', stop); done(); };
    x.upload.onprogress = (e) => { wait(STALL_MS); if (e.total) onProgress(e.loaded / e.total); };
    x.upload.onload = () => wait(ANSWER_MS);
    x.onload = () => end(() => resolve(x.status));
    x.onprogress = (e) => { if (e.loaded > ANSWER_MAX) { const { status } = x; end(() => resolve(status)); x.abort(); } };
    x.onerror = () => end(() => reject(new PostError('network')));
    x.onabort = () => end(() => reject(new PostError(signal.aborted ? 'cancelled' : 'network', 'stopped')));
    if (signal.aborted) { reject(new PostError('cancelled')); return; }
    signal.addEventListener('abort', stop, { once: true });
    x.open('PUT', `${server}/upload`);
    x.setRequestHeader('Authorization', auth);
    x.setRequestHeader('Content-Type', 'video/mp4');
    x.setRequestHeader('X-SHA-256', hash);
    wait(STALL_MS);
    x.send(blob);
  });
}

/**
 * The person's own servers first, then the default. The address is made here from the file's
 * hash, never read from the answer: a server cannot put an address of its choice in the note.
 * And the server must SERVE it before a note may name it, because a note cannot be changed.
 */
export async function uploadVideo(blob: Blob, identity: NostrIdentity, onAsk: () => void, onProgress: (part: number) => void, signal: AbortSignal):
Promise<{ url: string; sha256: string; server: string }> {
  const nostr = activeNostr();
  if (!nostr) throw new PostError('no-signer');
  const [hash, own] = await unlessStopped(Promise.all([hashOf(blob, signal), fetchBlossomServers(identity)]), signal);
  // Before the call, not only around it: a signer must not open after a STOP.
  if (signal.aborted) throw new PostError('cancelled');
  onAsk();
  const now = Math.floor(Date.now() / 1000);
  // STOP inside, the time limit outside: `AbortSignal.any` is missing on iOS before 17.4.
  const signed = await unlessStopped(unlessStopped(nostr.signEvent({
    kind: 24242, created_at: now, content: 'Upload a clip video',
    tags: [['t', 'upload'], ['x', hash], ['expiration', String(now + AUTH_LIFETIME_S)]],
  }), signal), AbortSignal.timeout(SIGN_WAIT_MS));
  if (signed.pubkey !== identity.pubkey) throw new WrongSignerError();
  const auth = `Nostr ${base64Utf8(JSON.stringify(signed))}`;

  let last: unknown = new PostError('network');
  for (const server of artUploadServers(own)) {
    try {
      onProgress(0);
      const status = await put(server, blob, hash, auth, onProgress, signal);
      // Also after a refusal: a server that holds this very file already may refuse the copy.
      if (await serves(server, `${hash}.mp4`)) return { url: `${server}/${hash}.mp4`, sha256: hash, server };
      last = new PostError(status === 413 ? 'too-big' : status >= 200 && status < 300 ? 'not-served' : 'refused', String(status));
    } catch (e) {
      if (signal.aborted) throw e;
      last = e;
    }
  }
  throw last;
}

/**
 * Signs the note and sends it to the person's own relays. Throws when no relay took it. `signal`
 * stops it until the first relay: a signature that comes after it goes nowhere.
 */
export async function postVideoNote(template: ReturnType<typeof buildVideoNote>, identity: NostrIdentity, signal: AbortSignal, onSigned?: () => void): Promise<PublishedNote> {
  // The panel says it in time; this is for a caller that forgets.
  if (textHoldsSecret(template.content)) throw new PostError('secret');
  const relays = sanitizeRelays(await clipRelays(identity));
  const go = () => { if (signal.aborted) throw new PostError('cancelled'); };
  go();
  return assertPublished(await signAndPublish(template, relays, {
    owner: identity.pubkey, onSigned, signal: AbortSignal.timeout(SIGN_WAIT_MS), beforePublish: async () => go(),
  }), 'clip video');
}
