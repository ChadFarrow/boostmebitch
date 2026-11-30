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
//      offered by hand ("Restore from Nostr").
//   4. Only a press republishes. Nothing unattended signs a publish.
//
// WHAT THIS APP DOES TODAY: it READS the tag (rules 2 and 3) and writes
// nothing. A disconnect here still records the mark on this device only, and
// "Restore from Nostr" opens a tagged backup without clearing the tag, so
// OnlyBoosts still sees it retired. Writing the tag (rule 1) is the second
// half of #736, a separate change.

/** The tag, exactly as OnlyBoosts writes and reads it. */
export const SPARK_RETIRED_TAG: readonly [string, string] = ['status', 'retired'];

/** True when the backup carries `["status","retired"]`. */
export function isRetiredBackup(ev: { tags?: string[][] } | null | undefined): boolean {
  return !!ev?.tags?.some((t) => t[0] === SPARK_RETIRED_TAG[0] && t[1] === SPARK_RETIRED_TAG[1]);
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
