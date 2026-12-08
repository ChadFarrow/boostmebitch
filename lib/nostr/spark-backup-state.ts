// The Spark backup's "retired" mark: what it is on the wire, and which word
// wins — the backup's or this device's. Pinned by `npm run check:sparkretired`.
//
// ⚠️ IMPORT-FREE ON PURPOSE. `scripts/check-spark-retired.mjs` loads this file
// under plain `node --experimental-strip-types`; one relative import (even a
// type-only one) breaks that, and a copy of these rules in the script would
// stay green while the shipping rules drift. docs/claude-reference/check-scripts.md.
//
// WHY IT EXISTS (ReedBTC, issue #736, 2026-11-29). OnlyBoosts opens the same
// Spark wallet this app does — the same derivation and the same backup
// (kind:30078, d `boostmebitch:wallet:spark`, NIP-44 to self). This app kept
// its "do not restore" mark in ONE browser (`bmb:spark:opted_out:<npub>`),
// while the wallet comes back from the account's backup on the relays. So a
// wallet the user replaced came back at sign-in on any other browser, a cleared
// one, a phone, or the other app, and with no other wallet on that device it
// paid. Reed's report from OnlyBoosts: "the starter wallet kept loading at
// login after he had replaced it with his own NWC wallet".
//
// THE RULE BOTH APPS FOLLOW (OnlyBoosts' docs/onboarding.md, "Replacing It
// Without It Coming Back", and its starterWallet.js `mergeState`):
//
//   1. Retired is a TAG on the wallet's own backup, `["status","retired"]`.
//      Replacing or disconnecting the wallet republishes the SAME content with
//      the tag; reopening it republishes the same content without. The tag is
//      plain, so reading it decrypts nothing and asks no signer.
//   2. The NEWER of the backup and this device's own mark wins. A wallet
//      retired in the other app stays down here; one reopened there comes back
//      here, unless this device opted out later.
//   3. A tagged backup is never restored by itself at sign-in. It is still
//      offered by hand ("Restore from Nostr" reopens it and clears the tag).
//   4. Only a press republishes. Nothing unattended signs a publish.
//
// WHERE THIS APP FOLLOWS THEM. Rules 2 and 3: the sign-in in
// components/nostr-auth/index.tsx (#741). Rule 1 and the untag of rule 3:
// `restampSparkBackup` in lib/nostr/wallet-backup.ts, run by Disconnect, by a
// connected Spark replaced with another rail (`clearOtherWallets`), and by a
// manual restore of a retired backup — each one a press (rule 4).

/** The tag, exactly as OnlyBoosts writes and reads it. */
export const SPARK_RETIRED_TAG: readonly [string, string] = ['status', 'retired'];

/** The subset of a Nostr event these rules read. Structural, so no import. */
export interface SparkBackupEventShape {
  id: string;
  created_at: number;
  tags: string[][];
  content: string;
}

/** True when the backup carries `["status","retired"]`. */
export function isRetiredBackup(ev: { tags?: string[][] } | null | undefined): boolean {
  return !!ev?.tags?.some((t) => t[0] === SPARK_RETIRED_TAG[0] && t[1] === SPARK_RETIRED_TAG[1]);
}

/**
 * The tags of a restamped backup: the `d` tag first, then every tag the read
 * event carried except `d` and `status` (another app may have written one, and
 * a restamp is not ours to strip it), then the retired tag when retiring.
 * OnlyBoosts' `backupTemplate` writes `[['d', D], ['status','retired']]` from a
 * backup this app wrote, which this reproduces exactly.
 */
export function restampTags(readTags: string[][], dTag: string, retired: boolean): string[][] {
  const kept = readTags.filter((t) => t[0] !== 'd' && t[0] !== 'status').map((t) => [...t]);
  return [['d', dTag], ...kept, ...(retired ? [[...SPARK_RETIRED_TAG]] : [])];
}

/**
 * The restamp's `created_at`. A replaceable event replaces the stored one only
 * when it is NEWER; at an equal `created_at` the lower id wins, which is a coin
 * toss. So never the read event's second or an earlier one, even when this
 * device's clock is behind the device that wrote it.
 */
export function restampCreatedAt(readCreatedAt: number, nowSec: number): number {
  return Math.max(Math.floor(nowSec), Math.floor(readCreatedAt) + 1);
}

// ── This device's mark ─────────────────────────────────────────────────────

/**
 * This device's word on the wallet: `out` is the "do not restore" mark, `at`
 * when it was written (ms). `at` is null for a mark written before the time
 * was kept (#736): see `markTime` for what such a mark is worth.
 */
export interface SparkDeviceMark {
  out: boolean;
  at: number | null;
}

/**
 * Read the two stored values. The mark stays `'1'`/`'0'` in its old key, so a
 * build from before this rule (a rollback) still reads it the same way; the
 * time lives in a second key. A time that is not a plain integer reads as no
 * time, never as 0 or NaN.
 */
export function parseSparkMark(value: string | null, at: string | null): SparkDeviceMark | null {
  if (value !== '1' && value !== '0') return null;
  const n = at !== null && /^\d{1,16}$/.test(at) ? Number(at) : null;
  return { out: value === '1', at: n };
}

/**
 * The time a mark counts as, for "which is newer". A mark with no time was
 * written before any app wrote the tag, so:
 *   - an old opt-out ('1') beats every backup without the tag. Treating it as
 *     time 0 would bring back, at the next sign-in, the wallet of every user
 *     who disconnected Spark before this shipped — Reed's bug, made by the fix.
 *   - an old opt-in ('0') loses to every backup, tagged or not: the tag is
 *     newer than anything written before the tag existed.
 */
function markTime(m: SparkDeviceMark | null): number {
  if (!m) return -Infinity;
  if (m.at !== null) return m.at;
  return m.out ? Infinity : -Infinity;
}

// ── The sign-in verdict ────────────────────────────────────────────────────

/** The backup as a state: retired or not, and when it was written (ms). */
export interface SparkRemoteState {
  retired: boolean;
  at: number;
}

/** The backup's state, or null when there is none (or an empty tombstone). */
export function remoteStateOf(ev: { created_at: number; tags?: string[][]; content?: string } | null | undefined): SparkRemoteState | null {
  if (!ev || !ev.content) return null;
  return { retired: isRetiredBackup(ev), at: Number(ev.created_at) * 1000 };
}

export interface SparkSignInVerdict {
  /** Bring the wallet up from the backup (or keep the derived one). */
  restore: boolean;
  /** A mark to record on this device: the backup's word, adopted. */
  adopt: SparkDeviceMark | null;
  /** A retired backup was left down: the Spark form says it can be reopened. */
  retiredWithheld: boolean;
}

/**
 * What the sign-in does with the backup it read. OnlyBoosts' `mergeState`:
 * the newer word wins; on a tie the device's does. One addition, also
 * OnlyBoosts': a newer UNtagged backup does not overrule this device's
 * opt-out while another wallet is connected here (`otherWallet`), because two
 * live wallets on one device is how an unchosen one ends up paying. It stays
 * offered by hand.
 *
 * `remote` null (no backup, a tombstone, or nothing read) leaves the device's
 * word in charge, as before this rule.
 */
export function sparkSignInVerdict(
  device: SparkDeviceMark | null,
  remote: SparkRemoteState | null,
  opts: { otherWallet?: boolean } = {},
): SparkSignInVerdict {
  const deviceOut = !!device?.out;
  if (!remote) return { restore: !deviceOut, adopt: null, retiredWithheld: false };
  if (!(remote.at > markTime(device))) {
    return { restore: !deviceOut, adopt: null, retiredWithheld: deviceOut && remote.retired };
  }
  if (remote.retired) return { restore: false, adopt: { out: true, at: remote.at }, retiredWithheld: true };
  if (deviceOut && opts.otherWallet) return { restore: false, adopt: null, retiredWithheld: false };
  return { restore: true, adopt: deviceOut ? { out: false, at: remote.at } : null, retiredWithheld: false };
}

// ── Which backup is this device's ──────────────────────────────────────────

/**
 * The backup this device's wallet came from or wrote: its event id and a
 * fingerprint of its content. A restamp (here or in OnlyBoosts) changes the id
 * and keeps the content, so the fingerprint is what still matches after one.
 * Never the content itself.
 */
export interface SparkBackupRecord {
  id: string;
  fp: string;
}

const HEX64 = /^[0-9a-f]{64}$/;

export function formatSparkBackupRecord(r: SparkBackupRecord): string {
  return `${r.id}:${r.fp}`;
}

export function parseSparkBackupRecord(raw: string | null): SparkBackupRecord | null {
  if (!raw) return null;
  const [id, fp, extra] = raw.split(':');
  if (extra !== undefined || !HEX64.test(id ?? '') || !HEX64.test(fp ?? '')) return null;
  return { id, fp };
}

/**
 * May this device republish the backup with the tag set (or cleared)?
 *
 *  - `absent`   — no backup, or an empty tombstone: nothing to mark.
 *  - `same`     — it already says what we would write.
 *  - `unknown`  — this device has no record of which backup its wallet is,
 *                 so it cannot tell. Never stamp on a guess: the backup may be
 *                 another wallet's. Distinct from `not-ours` because the
 *                 screen says something different (the mark stayed on this
 *                 device only, and the backup may still be this wallet).
 *  - `not-ours` — it is not the wallet this device ran. A wallet replaced on
 *                 another device or in the other app since is not this
 *                 device's to retire: tagging it would take down, everywhere,
 *                 the wallet the user now uses.
 *  - `stamp`    — republish its own content with the new tags.
 *
 * `event` MUST be the newest backup from a COMPLETE read (`newestBackup` over
 * `collectEventsDetailed`, no grace exit): the restamp's `created_at` is later
 * than the read event's, so restamping a stale one replaces a newer backup.
 * `fingerprint` is the read event's content fingerprint (null when unknown).
 */
export type SparkRestampVerdict = 'absent' | 'same' | 'unknown' | 'not-ours' | 'stamp';

export function sparkRestampVerdict(
  event: SparkBackupEventShape | null,
  fingerprint: string | null,
  record: SparkBackupRecord | null,
  retired: boolean,
): SparkRestampVerdict {
  if (!event || !event.content) return 'absent';
  if (isRetiredBackup(event) === retired) return 'same';
  if (!record) return 'unknown';
  if (event.id === record.id) return 'stamp';
  if (fingerprint !== null && fingerprint === record.fp) return 'stamp';
  return 'not-ours';
}

/**
 * The backup a replaceable read resolves to: the newest `created_at`, and on a
 * tie the LOWER id, which is the one NIP-01 relays keep. Null for none.
 */
export function newestBackup<T extends { id: string; created_at: number }>(events: readonly T[]): T | null {
  let best: T | null = null;
  for (const e of events) {
    if (!best || e.created_at > best.created_at || (e.created_at === best.created_at && e.id < best.id)) best = e;
  }
  return best;
}
