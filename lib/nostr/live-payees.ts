// BARE NPM IMPORTS ONLY. `check:livepayees` loads this file under plain Node
// (`node --experimental-strip-types`): see scripts/import-free.mjs.
import { schnorr } from '@noble/curves/secp256k1';
import { sha256 } from '@noble/hashes/sha2.js';
import { utf8ToBytes } from '@noble/hashes/utils.js';

/**
 * WHO A NOSTR LIVE STREAM PAYS, AND WHO HOSTS IT. One rule, in one function, for
 * every surface that offers a boost on a kind:30311 broadcast (Chad, 2026-12-19):
 *
 * **The `zap` splits of a stream count when the host signed the event, when the
 * host's NIP-53 proof is on it, or when a platform in `LIVE_PLATFORMS` published it.
 * Otherwise the boost goes to the host.**
 *
 * A broadcast is often published by a key that is not the host's: a platform
 * signs the event and names the host in a `p` tag. The splits are then the
 * publisher's words, so they need one of those three to speak for the host.
 *
 * `liveHosting` names keys, never addresses: `resolveStreamV4V` reads each key's
 * kind:0 for its Lightning address. **There is no second payee behind the host.** A
 * host with no address takes no boosts, and BOOST says so: a platform that carries a
 * show is not who the listener boosts.
 */

/** The fields of a kind:30311 event that this file reads. */
export interface LiveEventFields {
  pubkey: string;
  tags: string[][];
}

export interface LivePayee {
  pubkey: string;
  /** Where the publisher says this key's profile is. */
  relay?: string;
  weight: number;
}

/**
 * Who speaks for the host on this event:
 * - `host`: the host signed it.
 * - `proof`: another key signed it, and the host's NIP-53 proof is on it.
 * - `platform`: a key of `LIVE_PLATFORMS` signed it.
 * - `other`: none of these. The splits do not count.
 */
export type HostStanding = 'host' | 'proof' | 'platform' | 'other';

/**
 * The platforms whose broadcasts speak for their hosts.
 *
 * **A key goes here only when the platform's own domain names it** (NIP-05, the URL
 * beside each key, read on 2026-12-20) **and it publishes for many hosts.** A
 * profile that claims a name or a website proves nothing: anyone writes a kind:0.
 * The counts are kind:30311 broadcasts with another host, of the 120 days before
 * that date, on ten relays. None of these puts a proof on its events.
 *
 * Left out, and why: streamstr (f6a25b87…, 7 hosts: its NIP-05 is a name at
 * zap.stream, and streamstr.net names no key), Livelier Bridge (fb3e3e0e…, 7 hosts:
 * livelier.live answers NIP-05 with a redirect, which NIP-05 does not accept),
 * Primal (81ee9471…, stream@primal.net: 2 hosts, nothing since September), Wavlake
 * (5c603365…: one test broadcast, and it carries the host's proof). Their hosts are
 * paid; only splits, which none of them published, would not count.
 */
export const LIVE_PLATFORMS: ReadonlyMap<string, string> = new Map([
  // https://shosho.live/.well-known/nostr.json?name=shobot — 90 hosts, 640 broadcasts, no splits.
  ['85df822a86599ffbe8143db1e1e1bf2d162fa60fc685c65515963e67cfd7499f', 'Shosho'],
  // https://zap.stream/.well-known/nostr.json?name=_ — 49 hosts, 489 broadcasts, no splits.
  ['cf45a6ba1363ad7ed213a078e710d24115ae721c9b47bd1ebf4458eaefb4c2a5', 'zap.stream'],
  // https://streamroad.money/.well-known/nostr.json?name=_ — 13 hosts, 190 broadcasts, each with a split.
  ['849317bd734111b02d36091af6611ffb55b85a12364a9849bc14d41c6012f95d', 'Stream Road'],
  // https://letsfo.com/.well-known/nostr.json?name=s1 — 12 hosts, 231 broadcasts, no splits.
  ['d3495bbc01ac822936ee78943d0db59768278cf834f63d6a356f85823f7121ff', "Let's Fo Live"],
]);

const isKey = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);

const isHostTag = (t: string[]): boolean => t[0] === 'p' && isKey(t[1]) && (t[3] ?? '').toLowerCase() === 'host';

/**
 * The stream's host: the first `p` tag with the role "host" (any case: zap.stream
 * writes `host`, Wavlake `Host`), else the event's author.
 *
 * `asked` is the key a page was opened for (`/live/<npub>`). A broadcast can name
 * several hosts, and on that page the host is the one the link names.
 */
function hostOf(e: LiveEventFields, asked?: string): string {
  const hosts = e.tags.filter(isHostTag).map((t) => t[1]);
  if (asked && hosts.includes(asked)) return asked;
  return hosts[0] ?? e.pubkey;
}

/**
 * NIP-53, "Proof of Agreement to Participate": the 5th element of a `p` tag is that
 * person's signature over the SHA-256 of the event's address,
 * `30311:<author>:<d tag>`. So a proof holds for one broadcast of one publisher.
 * One tag is read, the first that names the host: one signature check per event.
 * The signed text holds no role, split or date (NIP-53), so a proof says that this
 * person takes part in this publisher's broadcast, and no more than that.
 */
function hasHostProof(e: LiveEventFields, host: string): boolean {
  const proof = e.tags.find((t) => isHostTag(t) && t[1] === host)?.[4];
  if (!proof || !/^[0-9a-f]{128}$/i.test(proof)) return false;
  const d = e.tags.find((t) => t[0] === 'd')?.[1] ?? '';
  try {
    return schnorr.verify(proof, sha256(utf8ToBytes(`30311:${e.pubkey}:${d}`)), host);
  } catch {
    return false; // a key that is not a point on the curve
  }
}

function standingOf(e: LiveEventFields, host: string): HostStanding {
  if (e.pubkey === host) return 'host';
  if (hasHostProof(e, host)) return 'proof';
  return LIVE_PLATFORMS.has(e.pubkey) ? 'platform' : 'other';
}

/** The order `/live/<npub>` offers a host's broadcasts in: lower first. */
export const STANDING_RANK: Readonly<Record<HostStanding, number>> = { host: 0, proof: 1, platform: 2, other: 3 };

/** A boost is one payment per person, and each address is one read on every relay,
 *  where 20 open reads is the cap. The most on one event in the 120 days above: 1. */
export const MAX_SPLITS = 20;

/** NIP-53 `zap` tags: `["zap", <pubkey>, <relay>, <weight>]`. A missing or garbage
 *  weight reads as 1. An explicit 0 means the host left this person out, so the row
 *  goes: `parseFloat(…) || 1` would turn it into a share. More than `MAX_SPLITS` is
 *  no split: cutting the list would pay some of those people and not the others. */
function zapSplits(e: LiveEventFields): LivePayee[] {
  const splits = e.tags
    .filter((t) => t[0] === 'zap' && isKey(t[1]))
    .map((t) => {
      const w = parseFloat(t[3] ?? '1');
      return { pubkey: t[1], relay: t[2] || undefined, weight: Number.isFinite(w) ? w : 1 };
    })
    .filter((p) => p.weight > 0);
  return splits.length > MAX_SPLITS ? [] : splits;
}

/** What a payee's kind:0 says about where to pay them, and its date. No `address`: it names none. */
export interface PayeeAddress {
  /** `created_at` of that kind:0. */
  at: number;
  name?: string;
  address?: string;
  /** Its `lud06`, beside an `address` that can be an empty text: a zap can pay it, a boost cannot. */
  lud06?: string;
}

export interface LiveHosting {
  hostPubkey: string;
  hostStanding: HostStanding;
  /** The keys a boost on this event pays, with their weights. Never empty. */
  payees: LivePayee[];
}

/** The rule at the top of this file. `asked`: see `hostOf`. */
export function liveHosting(e: LiveEventFields, asked?: string): LiveHosting {
  const hostPubkey = hostOf(e, asked);
  const hostStanding = standingOf(e, hostPubkey);
  const splits = hostStanding === 'other' ? [] : zapSplits(e);
  return { hostPubkey, hostStanding, payees: splits.length ? splits : [{ pubkey: hostPubkey, weight: 1 }] };
}
