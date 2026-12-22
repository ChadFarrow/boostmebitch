'use client';

// Nostr-backed encrypted backup for the Spark wallet mnemonic.
//
// Storage shape:
//   - kind: 30078 (NIP-78, application-specific data)
//   - d-tag: 'boostmebitch:wallet:spark' — stable identifier, replaceable
//   - content: NIP-44 v2 encrypted-to-self ciphertext of the BIP-39 mnemonic
//
// Trust model: anyone with the user's nsec can decrypt this (same trust
// boundary as login). The Nostr backup is convenience, not the only copy —
// callers must show the mnemonic once on first generation so the user can
// also write it down.
//
// Why kind:30078 and not NIP-60 (kind:17375): NIP-60 is Cashu-specific. We
// own the schema here; sticking to NIP-78 keeps it explicit that this is
// boostmebitch app data, not a portable Cashu wallet.

import { FEED_QUERY_MAX_WAIT_MS } from './pool';
import { assertPublished, encryptForOwner, publishSignedEvent, signAndPublish, SignStoppedError, unlessStopped, type PublishedNote } from './publish';
import { collectEventsDetailed, fetchLatestEventDetailed } from './event-queries';
import { backupReadRelays, resolvePublishRelays } from './relays';
import { activeNostr, requireNip44, decryptWithTimeout, type DecryptPurpose } from './signer';
import { encodeAmberSafe, decodeAmberSafe } from './amber-safe-text';
import { signedEventMatchesTemplate } from './amber-callback-url';
import {
  newestBackup,
  restampCreatedAt,
  restampTags,
  sparkRestampVerdict,
  type SparkRestampVerdict,
} from './spark-backup-state';
import { storage } from '../storage';
import type { NostrIdentity } from './auth';
import type { Event } from 'nostr-tools';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';

export const WALLET_BACKUP_KIND = 30078;
/**
 * NOT PER-BRAND, AND IT MUST NEVER BECOME PER-BRAND.
 *
 * A kind:30078 is ADDRESSABLE at `(pubkey, kind, d)`, and the pubkey is the
 * USER's — not the site's. So this address is the same coordinate whichever
 * deploy the user signed in on, and that is the property worth keeping: someone
 * who uses boostmebuddy.com on their phone and boostmebitch.com on a laptop
 * opens ONE wallet backup, not two.
 *
 * Branding this string would not migrate anything. It would point the new deploy
 * at an address nothing has ever written, and every existing backup would read
 * back as "No backup found on Nostr for this account" — intact, unreachable, and
 * reported as never having existed. That is the same failure `decodeAmberSafe`'s
 * legacy branch exists to prevent, arriving from a different direction.
 */
export const WALLET_BACKUP_D_TAG = 'boostmebitch:wallet:spark';

/** Decrypt the user's stored mnemonic, or null if no backup exists yet. */
export async function fetchEncryptedMnemonic(
  identity: NostrIdentity,
  purpose: DecryptPurpose,
): Promise<string | null> {
  return (await fetchEncryptedMnemonicDetailed(identity, purpose)).mnemonic;
}

/**
 * As {@link fetchEncryptedMnemonic}, but also reports whether the *absence* of
 * a backup can be trusted.
 *
 * Only one caller needs this, and it needs it badly: the login-time backfill in
 * `<NostrAuth>`'s doLoadProfile, which publishes a local signer's derived seed
 * when no backup exists. kind:30078 is REPLACEABLE — publishing at this
 * coordinate destroys whatever was there before, permanently. A plain null from
 * the relay query means "nobody had it" OR "nothing answered in time", and
 * acting on the second one would overwrite the backup of a user who pasted
 * their own (funded) Primal/Blitz seed with our derived default. That's the
 * general "never record an absence you didn't reliably observe" rule with money
 * attached, so the flag is mandatory rather than advisory.
 *
 * `trustworthy` comes straight from `fetchLatestEventDetailed`, which counts
 * per relay: an event in hand, or every relay we REACHED sent a real EOSE and
 * there was at least one. Relays that never connect leave the denominator, so a
 * total blackout reads as untrustworthy rather than as proof of absence — which
 * is the case that matters here. See `readIsTrustworthy` in `./read-trust`.
 * `sparkSeedIsActive` at the call site is the second half of the guard.
 *
 * The `expect` predicate is not belt-and-braces. This app writes THREE kind:30078
 * coordinates (`boostmebitch:wallet:spark`, `boostmebitch:wallet:nwc`, and the
 * settings d-tag), and `acceptsEvent`'s own note is that the moment two `d` tags
 * share one subscription — which the spec permits as the efficient implementation
 * — `matchFilters` accepts both and only a predicate can tell them apart. Reading
 * the NWC connection string as the seed backup, finding it "present", and so
 * skipping the backfill forever is a silent version of the bug this whole path
 * exists to fix.
 *
 * Note what is deliberately NOT caught: a decrypt failure or timeout on an event
 * that exists propagates as a rejection, exactly as the plain function has
 * always done. Folding it into `{ mnemonic: null, trustworthy: true }` would
 * feed the backfill the worst possible input — a backup demonstrably present
 * and unread — so the rejection is the safe answer.
 */
export async function fetchEncryptedMnemonicDetailed(
  identity: NostrIdentity,
  purpose: DecryptPurpose,
): Promise<{ mnemonic: string | null; trustworthy: boolean }> {
  const { event, trustworthy } = await readSparkBackup(identity);
  return { mnemonic: await decryptSparkBackup(identity, event, purpose), trustworthy };
}

/**
 * The Spark backup event as the relays hold it, NOT decrypted: the head half
 * of {@link fetchEncryptedMnemonicDetailed}, for a caller that must look at the
 * event before it spends a decrypt on it.
 *
 * The page-load restore is that caller (#736). The backup can carry
 * `["status","retired"]` (OnlyBoosts writes it when the wallet is replaced or
 * disconnected there), and a retired backup is not restored by itself — so
 * the restore reads the tag first, and a signer is never asked to decrypt a
 * seed that nothing will open. The tag is a plain tag, so this read asks no
 * signer at all. See lib/nostr/spark-backup-state.ts.
 *
 * Hand the SAME event to {@link decryptSparkBackup}: a second read could
 * return a different event than the one the decision was made on.
 *
 * `trustworthy` and the `expect` predicate are exactly the ones
 * `fetchEncryptedMnemonicDetailed` documents above.
 */
export async function readSparkBackup(
  identity: NostrIdentity,
): Promise<{ event: Event | null; trustworthy: boolean }> {
  const { event, trustworthy } = await fetchLatestEventDetailed(
    backupReadRelays(identity),
    { kinds: [WALLET_BACKUP_KIND], authors: [identity.pubkey], '#d': [WALLET_BACKUP_D_TAG], limit: 1 },
    FEED_QUERY_MAX_WAIT_MS,
    { pubkey: identity.pubkey, kinds: [WALLET_BACKUP_KIND], dTag: WALLET_BACKUP_D_TAG },
  );
  return { event, trustworthy };
}

/**
 * Decrypt the seed out of an event {@link readSparkBackup} returned, or null
 * when there is no event or it is an empty tombstone.
 *
 * An event with empty content is a tombstone (`removeSparkBackup`, REMOVE BACKUP
 * FROM NOSTR). It is the user's own latest word on this coordinate, so it is a
 * *reliable* absence, and the sign-in's backfill publishes nothing over it.
 * A decrypt failure or timeout on an event that exists REJECTS, as the read
 * always has — see the note on {@link fetchEncryptedMnemonicDetailed}.
 * `purpose` passes straight through to `decryptWithTimeout`: never hardcode one
 * here (signer-rules.md).
 */
export async function decryptSparkBackup(
  identity: NostrIdentity,
  event: Event | null,
  purpose: DecryptPurpose,
): Promise<string | null> {
  if (!event || !event.content) return null;
  return decryptWithTimeout(identity.pubkey, event.content, purpose);
}

/**
 * Encrypt-to-self and publish a new wallet backup event.
 *
 * **Throws if the event reached no relay.** `signAndPublish` resolves once every
 * relay has SETTLED, accepted or not, so a total failure awaits cleanly and hands
 * back an empty `acceptedRelays` — which read as success here for as long as this
 * function existed. It bites hardest at provisioning: a seconds-old npub has no
 * kind:10002 yet, so `resolvePublishRelays` falls back to DEFAULT_RELAYS, and one
 * bad moment during signup left the account with a working derived wallet, no
 * backup, and nothing anywhere saying so.
 *
 * The assert lives HERE rather than at each call site because there are four
 * writers (both `<SparkWallet>` paths, `provisionSparkFromKey`, and the login
 * backfill) and four is four places to forget — the same rule the favorites
 * baseline learned the expensive way. Callers still choose what to do with the
 * throw; what they no longer get to do is not notice.
 *
 * **Null, and nothing asked or sent, while "Spark wallet backup" is off** for this
 * account on this device (`sparkBackupOn`). The switch lives here for the same reason.
 *
 * `wanted` is asked again after each wait for the signer: is this still the wallet, and the
 * account, that the press was for? A phone signer can take minutes, and another wallet can be
 * open by then, with its own backup at this address. Every caller that can wait for a signer
 * passes it (Create, Paste, Back up again, the switch).
 * `event` and `targets`: what a read that can be trusted found there (`readSparkBackupToReplace`),
 * so the new event goes only to the relays that answered and is newer than the one it replaces.
 */
export async function publishEncryptedMnemonic(
  identity: NostrIdentity,
  mnemonic: string,
  over?: { wanted: () => boolean; event?: Event | null; targets?: string[]; signal?: AbortSignal },
): Promise<PublishedNote | null> {
  if (!sparkBackupOn(identity.npub)) return null;
  const ciphertext = await unlessStopped(encryptForOwner(identity.pubkey, requireNip44(), mnemonic), over?.signal);
  // Turned off while the signer was asked, or another wallet is open now: nothing goes out.
  const beforePublish = async () => {
    if (!sparkBackupOn(identity.npub) || (over && !over.wanted())) throw new SignStoppedError();
  };
  await beforePublish();

  const note = assertPublished(
    await signAndPublish(
      {
        kind: WALLET_BACKUP_KIND,
        created_at: over?.event
          ? restampCreatedAt(over.event.created_at, Date.now() / 1000)
          : Math.floor(Date.now() / 1000),
        tags: [['d', WALLET_BACKUP_D_TAG]],
        content: ciphertext,
      },
      over?.targets ?? resolvePublishRelays(identity),
      { owner: identity.pubkey, beforePublish, signal: over?.signal },
    ),
    'spark wallet backup',
  );
  // Every writer puts the seed it publishes live (or already has): record the
  // backup as this device's, so a later Disconnect may tag it (#736). Here,
  // after the assert, for the same four-writers reason as the assert.
  recordSparkBackup(identity.npub, note.event);
  return note;
}

// ── The switch "Spark wallet backup" on "Nostr settings" ──────────────────
// Per account on this device, on by default (Chad, 2026-12-21). Off: this device writes
// nothing at the backup's address, whoever asks (the four writers, the retired tag). It
// does not stop the read at sign-in: a backup that is still on Nostr opens the wallet.
// docs/wallets.md, "The backup switch".

/** May this device send the Spark backup of `npub`? */
export const sparkBackupOn = (npub: string): boolean => storage.nostrSync.on('spark', npub);

/** How long a press waits for a signer that does not answer. */
const PRESS_WAIT_MS = 120_000;

/**
 * What the relays hold at the backup's address, for a caller that is about to replace it,
 * or null when that is not known: a read with NO grace exit over the whole backup read set,
 * which must be complete. `targets`: the relays of this account's publish set that answered.
 * One that did not may hold a newer backup, and a write there would replace it.
 */
async function readSparkBackupToReplace(identity: NostrIdentity): Promise<{ event: Event | null; targets: string[] } | null> {
  const read = await collectEventsDetailed(
    backupReadRelays(identity),
    { kinds: [WALLET_BACKUP_KIND], authors: [identity.pubkey], '#d': [WALLET_BACKUP_D_TAG] },
    FEED_QUERY_MAX_WAIT_MS,
    { pubkey: identity.pubkey, kinds: [WALLET_BACKUP_KIND], dTag: WALLET_BACKUP_D_TAG },
  );
  if (!read.complete) return null;
  const answered = new Set(read.answeredRelays);
  return {
    event: newestBackup(read.events),
    targets: resolvePublishRelays(identity).filter((r) => answered.has(r)),
  };
}

/** The seed in a backup, for a press: a remote signer and Amber get the time their approval takes. */
const openForPress = (identity: NostrIdentity, event: Event) =>
  decryptWithTimeout(identity.pubkey, event.content, 'user-initiated', { bunkerApproval: true, amberTrip: true });

const sameSeed = (a: string, b: string) => a.trim().replace(/\s+/g, ' ') === b.trim().replace(/\s+/g, ' ');

/**
 * Back up the wallet that is open here, on a press ("on again", BACK UP NOW).
 *  - `sent`   a relay has a new backup.
 *  - `same`   the backup there is this wallet's already, by this device's record of it or
 *             else opened and compared (a local key always compares: that asks nobody, and
 *             its record can be of the wallet of the last visit). Nothing sent.
 *  - `other`  it holds ANOTHER wallet, maybe its only copy. Nothing sent: connecting a seed
 *             asks before it overwrites one, a switch does not.
 *  - `unread` a relay did not answer, so what is there is not known. Nothing sent.
 *  - `off`    turned off or signed out meanwhile, or this wallet is not the open one any more
 *             (`isOpen`): a phone signer can take its time, and these words would then replace
 *             the backup of the wallet that was opened since.
 * Throws when the signer or every relay refused. Whenever the read shows that the backup there
 * is not this wallet's, this device's record goes: the screens read it as "backed up".
 */
export async function backUpSparkWallet(
  identity: NostrIdentity,
  mnemonic: string,
  isOpen: () => boolean,
): Promise<'sent' | 'same' | 'other' | 'unread' | 'off'> {
  const wanted = () => sparkBackupOn(identity.npub) && storage.npub.get() === identity.npub && isOpen();
  const over = await readSparkBackupToReplace(identity);
  if (!wanted()) return 'off';
  if (!over || over.targets.length === 0) return 'unread';
  if (over.event?.content) {
    const known = storage.sparkBackup.get(identity.npub);
    const named = known && (known.id === over.event.id || known.fp === sparkBackupFingerprint(over.event.content));
    if (named && storage.signer.get() !== 'local') return 'same';
    const same = sameSeed(await openForPress(identity, over.event), mnemonic);
    if (!wanted()) return 'off';
    if (!same) { forgetSparkBackup(identity.npub); return 'other'; }
    recordSparkBackup(identity.npub, over.event);
    return 'same';
  }
  forgetSparkBackup(identity.npub);
  const signal = AbortSignal.timeout(PRESS_WAIT_MS);
  try {
    return (await publishEncryptedMnemonic(identity, mnemonic, { ...over, signal, wanted })) ? 'sent' : 'off';
  } catch (e) {
    if (!wanted()) return 'off';
    throw e;
  }
}

/**
 * REMOVE BACKUP FROM NOSTR, on a press only: replace the backup with an empty event.
 *
 * **The backup may be the only copy of a wallet with money in it.** So the caller passes the
 * words this device showed the person, the backup is opened, and it goes only when it holds
 * exactly those words. `other`: it holds another wallet, and stays. `none`: there is no
 * backup. `unread`: a relay did not answer. Throws when the signer said no or did not
 * answer, or when no relay took it; the backup is then as it was.
 */
export async function removeSparkBackup(
  identity: NostrIdentity,
  shownWords: string,
): Promise<'removed' | 'none' | 'other' | 'unread'> {
  // Turned on again meanwhile: the backup is wanted after all. Signed out: nobody is asked.
  const beforePublish = async () => {
    if (sparkBackupOn(identity.npub) || storage.npub.get() !== identity.npub) throw new SignStoppedError();
  };
  await beforePublish();
  const over = await readSparkBackupToReplace(identity);
  if (!over) return 'unread';
  if (!over.event?.content) {
    forgetSparkBackup(identity.npub);
    return 'none';
  }
  if (over.targets.length === 0) return 'unread';
  await beforePublish();
  const same = !!shownWords.trim() && sameSeed(await openForPress(identity, over.event), shownWords);
  await beforePublish();
  if (!same) { forgetSparkBackup(identity.npub); return 'other'; }
  assertPublished(
    await signAndPublish(
      {
        kind: WALLET_BACKUP_KIND,
        created_at: restampCreatedAt(over.event.created_at, Date.now() / 1000),
        tags: [['d', WALLET_BACKUP_D_TAG]],
        content: '',
      },
      over.targets,
      { owner: identity.pubkey, signal: AbortSignal.timeout(PRESS_WAIT_MS), beforePublish },
    ),
    'spark wallet backup removal',
  );
  forgetSparkBackup(identity.npub);
  return 'removed';
}

// ── The backup's "retired" tag (#736) ────────────────────────────────────
// OnlyBoosts opens the same wallet and both apps follow one rule: retiring
// the wallet republishes the backup's OWN content with ["status","retired"],
// and reopening it republishes it without. The rule and its pure halves live
// in ./spark-backup-state.ts; this is the half that reads, signs and writes.

/** SHA-256 of a backup's content, hex. Names the ciphertext, never the seed. */
export function sparkBackupFingerprint(content: string): string {
  return bytesToHex(sha256(utf8ToBytes(content)));
}

/**
 * Remember `event` as the backup this device's wallet came from or wrote.
 * Call it only after a CONFIRMED publish, or after the wallet opened from
 * exactly this event: the record is what lets a Disconnect tag the backup, so
 * a record naming another wallet's backup would retire that one.
 */
export function recordSparkBackup(npub: string, event: Pick<Event, 'id' | 'content'>): void {
  if (!event.content) return;
  storage.sparkBackup.set(npub, { id: event.id, fp: sparkBackupFingerprint(event.content) });
}

/** Forget it: a different seed is about to go live with no backup yet. */
export function forgetSparkBackup(npub: string): void {
  storage.sparkBackup.clear(npub);
}

/**
 * What `restampSparkBackup` did. The verdicts are `sparkRestampVerdict`'s;
 * the rest:
 *  - `unread`  — the read was not complete (a relay we reached never
 *                answered), so the newest backup is not known. Nothing written.
 *  - `stale`   — the press this ran for was overtaken (a later press changed
 *                this device's mark, or the account changed). Nothing written.
 *  - `unsent`  — the signer refused or never answered, signed something other
 *                than what it was asked (another account, kind, tag or time),
 *                or no relay took the event. Nothing of ours landed, so the
 *                wallet window says so.
 *  - `off`     — "Spark wallet backup" is off on this device, so it writes
 *                nothing there. The mark on this device stands.
 *  - `stamped` — the backup now says what the press meant.
 */
export type SparkRestampOutcome = Exclude<SparkRestampVerdict, 'stamp'> | 'unread' | 'stale' | 'unsent' | 'off' | 'stamped';

// One restamp at a time. Disconnect then Restore in quick succession would
// otherwise race two publishes at one coordinate, and the later created_at
// wins whichever press came last.
let restampChain: Promise<unknown> = Promise.resolve();
// A NIP-07 extension that goes away does not reject, it hangs, and the chain
// above would then hold every later press behind it. A signature that arrives
// after this is dropped, never published.
const RESTAMP_SIGN_WAIT_MS = 120_000;

/**
 * Republish the Spark backup with the retired tag set (`retired: true`) or
 * cleared, keeping its content byte for byte. Only from a press (Disconnect,
 * a Spark replaced with another wallet, Restore from Nostr): nothing at
 * sign-in calls this, because nothing unattended signs a publish.
 *
 * The coordinate is REPLACEABLE and the backup may be the only copy of a
 * funded seed, so every step below refuses rather than guesses:
 *
 *  - A FRESH read, with no grace exit (`collectEventsDetailed`), across the
 *    whole backup read set, and it must be complete. `readSparkBackup`'s
 *    first-event grace can return an old backup while a slow relay holds a
 *    newer one of another seed; this restamp is newer than what it read, so
 *    it would replace that one. Never restamp an event handed in.
 *  - Only this device's backup (`sparkRestampVerdict` against the record).
 *  - The mark is read again just before signing: a later press wins.
 *  - Signed, then checked to be THIS account's signature and session, then
 *    published. The read takes seconds, and a signer that changed accounts
 *    meanwhile would otherwise publish one account's ciphertext at another's
 *    coordinate.
 *  - Published only to the relays that are both in this account's publish set
 *    and answered the read. A relay that did not answer may hold a newer
 *    backup; a write there would replace it.
 */
export function restampSparkBackup(identity: NostrIdentity, retired: boolean): Promise<SparkRestampOutcome> {
  const run = restampChain.then(() => restampOnce(identity, retired));
  restampChain = run.catch(() => {});
  return run;
}

async function restampOnce(identity: NostrIdentity, retired: boolean): Promise<SparkRestampOutcome> {
  if (!sparkBackupOn(identity.npub)) return 'off';
  const read = await readSparkBackupToReplace(identity);
  if (!read) return 'unread';
  const { event, targets } = read;
  const verdict = sparkRestampVerdict(
    event,
    event?.content ? sparkBackupFingerprint(event.content) : null,
    storage.sparkBackup.get(identity.npub),
    retired,
  );
  if (verdict !== 'stamp' || !event) return verdict === 'stamp' ? 'absent' : verdict;

  const stillMeant = () =>
    storage.npub.get() === identity.npub && !!storage.sparkOptOut.mark(identity.npub)?.out === retired
    && sparkBackupOn(identity.npub);
  if (!stillMeant()) return 'stale';
  if (targets.length === 0) return 'unread';

  const nostr = activeNostr();
  if (!nostr) return 'unsent';
  const template = {
    kind: WALLET_BACKUP_KIND,
    created_at: restampCreatedAt(event.created_at, Date.now() / 1000),
    tags: restampTags(event.tags, WALLET_BACKUP_D_TAG, retired),
    content: event.content,
  };
  let signed: Event;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    signed = await Promise.race([
      nostr.signEvent(template),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('signer did not answer')), RESTAMP_SIGN_WAIT_MS); }),
    ]);
  } catch {
    return 'unsent';
  } finally {
    clearTimeout(timer);
  }
  // A later press, or another session, overtook this one while the signer
  // was open: that one speaks for itself.
  if (!stillMeant()) return 'stale';
  // What was signed must be what was asked, for EVERY signer (Amber checks
  // this itself; NIP-07, bunker and local do not): another kind or d tag is
  // another coordinate, a dropped status tag is a mark that silently did not
  // happen, and another created_at may no longer be newer than what was read.
  // Refused as `unsent`, never `stale`: the mark did not land and nothing else
  // will say so, so the wallet window must.
  if (
    signed.pubkey !== identity.pubkey
    || !signedEventMatchesTemplate(signed, template)
    || signed.created_at !== template.created_at
  ) return 'unsent';
  const note = await publishSignedEvent(signed, targets);
  if (note.acceptedRelays.length === 0) return 'unsent';
  recordSparkBackup(identity.npub, signed);
  return 'stamped';
}

// ── NWC connection backup ──────────────────────────────────────────────
// Same kind:30078 + NIP-44 encrypted-to-self mechanism, different d-tag.
// Opt-in only (an NWC URI is a budgeted spending credential), and deletable
// via `deleteEncryptedNwc` when the user turns the backup off / disconnects.

/** Not per-brand either — see WALLET_BACKUP_D_TAG above for why. */
export const WALLET_NWC_D_TAG = 'boostmebitch:wallet:nwc';

/** Decrypt the user's stored NWC URI, or null if no backup exists. */
export async function fetchEncryptedNwc(
  identity: NostrIdentity,
  purpose: DecryptPurpose,
): Promise<string | null> {
  return (await fetchEncryptedNwcDetailed(identity, purpose)).uri;
}

/**
 * As {@link fetchEncryptedNwc}, but separates the three answers a caller with a
 * screen has to tell apart. All three used to be `null`.
 *
 *  - `{ uri: null, unreadable: false }` — nobody published a backup, or the
 *    latest event at the coordinate is `deleteEncryptedNwc`'s tombstone.
 *  - `{ uri: null, unreadable: true }` — an event IS there, it decrypted, and
 *    no connection string came out of it. That is a backup this account owns
 *    and cannot use, and the only repair is to publish over it.
 *  - a **throw** — the decrypt failed or timed out, so we learned nothing at
 *    all. Swallowing it into `null` reports a backup as absent on the strength
 *    of a signer that never answered, which is the general "never record an
 *    absence you didn't reliably observe" rule one layer down. Both unattended
 *    callers already `.catch`, so nothing regresses.
 *
 * The middle state is not hypothetical. Amber truncates a payload at the first
 * `?`, an NWC connection string always has one, and the encrypt step still
 * SUCCEEDS on the truncated text — so backups written from an Android device
 * before `encodeAmberSafe` shipped hold a prefix like
 * `{"uri":"nostr+walletconnect://<pubkey>` and nothing more. Reported as "no
 * backup found", that reads as the feature never having run; reported as
 * unreadable, it names the repair.
 *
 * `trustworthy` separates the first state from "nothing answered". A null
 * event is only "nobody published a backup" when every relay we reached sent a
 * real EOSE — see `readIsTrustworthy`. This read used the plain
 * `fetchLatestEvent`, so a relay blackout or a slow phone radio reached the
 * card as "No backup found on Nostr for this account" about a backup that was
 * sitting on the relays, and the user reasonably concluded it had never saved.
 * `removed` separates the tombstone from "never published": both used to read
 * "No backup found", which sent a user looking for a backup they had made
 * rather than for the Disconnect that deleted it.
 * The `expect` predicate is the one `readNwcBackupHead` passes, for the reason
 * given on `fetchEncryptedMnemonicDetailed`: three d-tags share this kind.
 */
export async function fetchEncryptedNwcDetailed(
  identity: NostrIdentity,
  purpose: DecryptPurpose,
): Promise<{
  uri: string | null;
  unreadable: boolean;
  trustworthy: boolean;
  /** The newest event at the coordinate is `deleteEncryptedNwc`'s tombstone:
   *  a Disconnect or an unticked box, on SOME device, removed the backup. */
  removed: boolean;
  event: { id: string; created_at: number } | null;
}> {
  const { event, trustworthy } = await fetchLatestEventDetailed(
    backupReadRelays(identity),
    { kinds: [WALLET_BACKUP_KIND], authors: [identity.pubkey], '#d': [WALLET_NWC_D_TAG], limit: 1 },
    FEED_QUERY_MAX_WAIT_MS,
    { pubkey: identity.pubkey, kinds: [WALLET_BACKUP_KIND], dTag: WALLET_NWC_D_TAG },
  );
  if (!event || !event.content) {
    return { uri: null, unreadable: false, trustworthy, removed: !!event, event: null };
  }
  // Deliberately outside the try below: a decrypt that fails or times out is
  // not a finding about the backup, so it propagates.
  const plaintext = await decryptWithTimeout(identity.pubkey, event.content, purpose);
  try {
    // Backups written before `encodeAmberSafe` shipped hold bare JSON, and they
    // are the ones a returning user has. `decodeAmberSafe` returns null for
    // anything without its prefix, which is the signal to read the plaintext
    // as-is — so both formats round-trip and no existing backup is orphaned.
    const parsed = JSON.parse(decodeAmberSafe(plaintext) ?? plaintext);
    const uri = typeof parsed?.uri === 'string' && parsed.uri ? parsed.uri : null;
    return { uri, unreadable: uri === null, trustworthy, removed: false, event: uri ? { id: event.id, created_at: event.created_at } : null };
  } catch {
    return { uri: null, unreadable: true, trustworthy, removed: false, event: null };
  }
}

/**
 * What sits at the NWC backup coordinate right now, WITHOUT decrypting it.
 *
 * One account on two devices is two writers at one address, and only the last
 * publish survives — so "this device backed up its connection" stops being true
 * the moment the other device does the same, while this device's box stays
 * checked. Comparing the event's id with the one this device recorded
 * (`storage.nwcBackup.written`) answers "is the backup still MY connection"
 * with a plain read: no decrypt, so no signer prompt, and no NWC secret on an
 * approval sheet.
 *
 *  - `unknown` — the read did not answer well enough to say. Callers do
 *    nothing on it, per "never record an absence you didn't reliably observe".
 *  - `none` — no backup, or the latest event is the empty tombstone.
 *  - `present` — the latest event, by id and time.
 */
export type NwcBackupHead =
  | { state: 'unknown' }
  | { state: 'none' }
  | { state: 'present'; id: string; createdAt: number };

export async function readNwcBackupHead(identity: NostrIdentity): Promise<NwcBackupHead> {
  const read = await fetchLatestEventDetailed(
    backupReadRelays(identity),
    { kinds: [WALLET_BACKUP_KIND], authors: [identity.pubkey], '#d': [WALLET_NWC_D_TAG], limit: 1 },
    FEED_QUERY_MAX_WAIT_MS,
    { pubkey: identity.pubkey, kinds: [WALLET_BACKUP_KIND], dTag: WALLET_NWC_D_TAG },
  );
  if (!read.trustworthy) return { state: 'unknown' };
  if (!read.event || !read.event.content) return { state: 'none' };
  return { state: 'present', id: read.event.id, createdAt: read.event.created_at };
}

/**
 * Is the backup on Nostr a NEWER connection than the one this device wrote?
 *
 * The one case where this device must not tombstone the coordinate on
 * Disconnect or on turning the box off: the backup there belongs to another
 * device, and deleting it removes that device's restore, not this one's.
 * NEWER, not merely different — a relay that missed this device's publish can
 * answer with an older event, and treating that as "someone else's" would skip
 * the tombstone and leave this device's credential to be restored after the
 * user disconnected it. Anything short of proof keeps the old behaviour.
 */
export function backupIsAnotherDevices(
  head: NwcBackupHead,
  written: { id: string; createdAt: number } | null,
): boolean {
  return head.state === 'present' && written !== null
    && head.id !== written.id && head.createdAt > written.createdAt;
}

/**
 * Encrypt-to-self and publish the NWC connection backup.
 *
 * **The plaintext goes through `encodeAmberSafe`, and that is a correctness
 * requirement rather than a style choice.** On Amber the encrypt is a NIP-55
 * round trip, the plaintext travels inside the `nostrsigner:` URI, and Amber
 * URL-decodes that URI before splitting it on `?`. An NWC connection string
 * always carries one — NIP-47 writes `nostr+walletconnect://<pubkey>?relay=…` —
 * so the raw JSON truncated at `?relay=` and Amber answered "Invalid request"
 * to every backup attempt ever made from an Android device. The failure was
 * total, silent from this side, and indistinguishable from "Amber didn't come
 * back". `fetchEncryptedNwc` reads both formats; see ./amber-safe-text.
 *
 * **Throws if the event reached no relay**, for the reason spelled out on
 * `publishEncryptedMnemonic`: `signAndPublish` resolves once every relay has
 * SETTLED, accepted or not, so a total failure awaits cleanly with an empty
 * `acceptedRelays`. Both callers record durable state on this promise resolving
 * — they set `bmb:nwc_backup:<npub>`, which is what the connected card renders
 * as "backed up" and what `disconnect` reads to decide whether a tombstone is
 * owed. Recording that against a publish nobody accepted tells the user their
 * spending credential is safe on relays when it is nowhere.
 */
export async function publishEncryptedNwc(
  identity: NostrIdentity,
  uri: string,
): Promise<PublishedNote> {
  const ciphertext = await encryptForOwner(
    identity.pubkey,
    requireNip44(),
    encodeAmberSafe(JSON.stringify({ uri })),
  );
  return assertPublished(
    await signAndPublish(
      {
        kind: WALLET_BACKUP_KIND,
        created_at: Math.floor(Date.now() / 1000),
        tags: [['d', WALLET_NWC_D_TAG]],
        content: ciphertext,
      },
      resolvePublishRelays(identity),
      { owner: identity.pubkey },
    ),
    'NWC connection backup',
  );
}

/**
 * Tombstone the NWC backup: publish the same replaceable (kind+pubkey+d)
 * coordinate with empty content + a newer timestamp, so the latest version
 * carries no secret. (Relays SHOULD drop the superseded event; some may
 * retain it — the ciphertext stays decryptable only by the user's key.)
 *
 * **Throws if the tombstone reached no relay.** `disconnect` awaits this and
 * keeps the local connection on a throw so the user can retry; without the
 * assert a tombstone that reached nobody clears `bmb:nwc_backup:<npub>` anyway,
 * the credential stays live on relays, and the next sign-in on a device with no
 * local URI restores the very connection the user just disconnected.
 */
export async function deleteEncryptedNwc(
  identity: NostrIdentity,
): Promise<PublishedNote> {
  return assertPublished(
    await signAndPublish(
      {
        kind: WALLET_BACKUP_KIND,
        created_at: Math.floor(Date.now() / 1000),
        tags: [['d', WALLET_NWC_D_TAG]],
        content: '',
      },
      resolvePublishRelays(identity),
      { owner: identity.pubkey },
    ),
    'NWC connection backup removal',
  );
}
