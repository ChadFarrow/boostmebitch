'use client';

// Nostr-backed sync for non-sensitive user preferences (currently the
// last-used boost rail). Same NIP-78 + NIP-44 encrypted-to-self pattern as
// the wallet backup (lib/nostr/wallet-backup.ts), separate d-tag.
//
//   - kind: 30078 (NIP-78, application-specific data)
//   - d-tag: 'boostmebitch:settings' — stable, replaceable
//   - content: NIP-44 v2 encrypted-to-self JSON of SyncedSettings
//
// Encrypted even though the payload isn't secret: it keeps one uniform
// pattern with the wallet backup and lets future (possibly sensitive)
// settings join the same event without a schema change.

import { FEED_QUERY_MAX_WAIT_MS } from './pool';
import { escapeJsonForAmber } from './amber-safe-text';
import { assertPublished, encryptForOwner, signAndPublish, SignStoppedError, type PublishedNote } from './publish';
import { collectEventsDetailed, fetchLatestEventDetailed } from './event-queries';
import { supersedes } from './read-trust';
import { backupReadRelays, resolvePublishRelays } from './relays';
import { requireNip44, getNip44, decryptWithTimeout, unattendedDecryptOk, type DecryptPurpose } from './signer';
import { createScheduledPublish } from './debounced-publish';
import { storage, type RailPref, type SyncedSettingsField } from '../storage';
import type { FavoritesPrivacy } from './favorites-list';
import type { NostrIdentity } from './auth';
import type { Event } from 'nostr-tools';

export const SETTINGS_KIND = 30078;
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
export const SETTINGS_D_TAG = 'boostmebitch:settings';

export interface SyncedSettings {
  railPref?: RailPref;
  /**
   * Where this account's favorites go — see `lib/nostr/favorites-list.ts`.
   *
   * It rides here so a phone set to Private stops a laptop publishing the same
   * list in plaintext. It is a CORROBORATOR, not the authority: the kind:10333
   * event itself says which half the entries are in, and `seedFavoritesMode`
   * reads that. This carries the two answers the wire cannot state — 'off', and
   * the choice made by an account whose list is still empty.
   */
  favPrivacy?: FavoritesPrivacy;
}

/**
 * The switch "App settings" on "Nostr settings" (Chad, 2026-12-21): off means no read, no
 * request to the signer and no publish of this event from this device. Asked again after
 * every wait, because the person can turn it off while a signer or a relay is asked.
 */
const syncOn = (npub: string) => storage.nostrSync.on('settings', npub);
/** ...and is it still the account that is signed in? */
const mayAsk = (npub: string) => syncOn(npub) && storage.npub.get() === npub;

function isRail(v: unknown): v is RailPref {
  return v === 'nwc' || v === 'spark' || v === 'webln';
}

function isPrivacy(v: unknown): v is FavoritesPrivacy {
  return v === 'public' || v === 'private' || v === 'off';
}

/** A favorites switch whose move is on its way (`tryFavoritesPrivacy`): not a choice yet. */
let trying: { npub: string; was: FavoritesPrivacy | null } | null = null;
/** The favorites choice that stands: during a move, the one from before it. */
const favPrivacyOf = (npub: string) => (trying?.npub === npub ? trying.was : storage.favPrivacy.get(npub));

/** Counts the reads that ended an `unread` time: what was encrypted before one is old. */
let firstReads = 0;

/**
 * This device's whole view of the synced settings.
 *
 * Every publish sends the FULL object, built from local state, rather than the
 * one field the caller happens to be changing. `publishSettings` used to send
 * `{ railPref }` alone, which was correct only while `railPref` was the only
 * field there could ever be — the moment a second one exists, a boost publishes
 * `{ railPref }` over it and silently un-sets the user's privacy choice on
 * every other device.
 *
 * Built from local state rather than from a relay read on purpose: a read needs
 * a decrypt, `recordLastRail` fires right after a payment, and an approval
 * sheet there is the last thing anyone wants. Local state is this device's best
 * knowledge and is refreshed by `applySyncedSettings` on every page load.
 */
function localSettings(npub: string): SyncedSettings {
  const rail = storage.railPref.get();
  const privacy = favPrivacyOf(npub);
  return {
    ...(rail ? { railPref: rail } : {}),
    ...(privacy ? { favPrivacy: privacy } : {}),
  };
}

/**
 * Write what a relay told us into this device's local state.
 *
 * `privacyBefore` is this device's favorites setting from BEFORE the fetch. A
 * remote signer can hold that decrypt while the user answers in the dialog; a
 * setting that changed meanwhile is newer than the backup, so it stays.
 *
 * `copyAt` is the date of the copy. A field changed here that still waits
 * (`storage.settingsWaiting`) stays too, unless another device changed the same field
 * later: the copy is newer than the change AND no longer holds the value from before it.
 * The date alone is not enough, because one date covers every field: another wallet on the
 * phone makes the copy newer without a word about the favorites.
 */
export function applySyncedSettings(
  npub: string,
  settings: SyncedSettings | null,
  copyAt: number,
  privacyBefore: FavoritesPrivacy | null,
): void {
  if (!settings) return;
  const waiting = storage.settingsWaiting.get(npub);
  const take = (field: SyncedSettingsField) => {
    const mine = waiting[field];
    if (!settings[field] || (mine && (copyAt <= mine.at || settings[field] === mine.was))) return false;
    if (mine) { delete waiting[field]; storage.settingsWaiting.set(npub, waiting); }
    return true;
  };
  if (settings.railPref && take('railPref')) storage.railPref.set(settings.railPref);
  if (settings.favPrivacy && favPrivacyOf(npub) === privacyBefore && take('favPrivacy')) {
    // During a move this is what a put-back restores.
    if (trying?.npub === npub) trying.was = settings.favPrivacy;
    else storage.favPrivacy.set(npub, settings.favPrivacy);
  }
}

const settingsRead = (identity: NostrIdentity): Parameters<typeof collectEventsDetailed> => [
  backupReadRelays(identity),
  { kinds: [SETTINGS_KIND], authors: [identity.pubkey], '#d': [SETTINGS_D_TAG], limit: 1 },
  FEED_QUERY_MAX_WAIT_MS,
  { pubkey: identity.pubkey, kinds: [SETTINGS_KIND], dTag: SETTINGS_D_TAG },
];

/** This app's settings event, without opening it. For a reader: it may miss a slow relay. */
const readSettingsEvent = (identity: NostrIdentity) => fetchLatestEventDetailed(...settingsRead(identity));

/**
 * The same for a PUBLISH over it: it waits for every relay, because a slow one may hold the
 * newest copy. `targets`: the publish relays that answered, or null when one did not, and
 * then nothing may go out (docs/claude-reference/relay-publishing.md).
 */
async function readSettingsToReplace(identity: NostrIdentity) {
  const { events, complete, answeredRelays } = await collectEventsDetailed(...settingsRead(identity));
  const targets = resolvePublishRelays(identity).filter((r) => answeredRelays.includes(r));
  return {
    event: events.reduce<Event | null>((best, e) => (supersedes(e, best) ? e : best), null),
    targets: complete && targets.length ? targets : null,
  };
}

/** Open the settings in one event, or null when the signer says no, is silent, or cannot. */
async function openSettings(identity: NostrIdentity, content: string, purpose: DecryptPurpose): Promise<SyncedSettings | null> {
  try {
    const parsed = JSON.parse(await decryptWithTimeout(identity.pubkey, content, purpose));
    return {
      railPref: isRail(parsed?.railPref) ? parsed.railPref : undefined,
      favPrivacy: isPrivacy(parsed?.favPrivacy) ? parsed.favPrivacy : undefined,
    };
  } catch {
    return null;
  }
}

/**
 * Bring this device and the backup together: at sign-in, at a page load, and when the
 * switch is turned on. Read first, then send what changed here while it was off. With the
 * switch off it does nothing at all, and it resolves at once, so whoever waits for it (a
 * new device's favorites) goes on. Never rejects.
 *
 * **It sends only over a copy it KNOWS**: every relay it reached answered, and it opened
 * the newest copy or there is none (`readSettingsToReplace`). A publish is this device's
 * whole view, and after a time with the switch off that view is old: sent over a copy nobody
 * answered for, it would set a favorites choice of "private" back to "public" on every other
 * device. What could not go out keeps waiting, and the row says so. The first change after
 * the switch came on waits too, when no such read was made yet
 * (`storage.nostrSync.settingsUnread`).
 *
 * A remote signer and Amber are not asked to open the backup by themselves
 * (`unattendedDecryptOk`), so a load does nothing there. The press on the switch asks them.
 *
 * `turnedOn`: the person pressed the switch now. Where the relays hold no copy (REMOVE FROM
 * NOSTR), this device's own goes out, as the switch says. A load never does that.
 *
 * After every wait it stops when the switch is off or the account is no longer the one
 * signed in: the signer is whatever is active NOW, and it is not asked for who left.
 */
export async function hydrateSettings(identity: NostrIdentity, turnedOn = false): Promise<void> {
  const { npub } = identity;
  const mayOpen = unattendedDecryptOk();
  if (!mayAsk(npub) || !(mayOpen || turnedOn)) return;
  const privacyBefore = favPrivacyOf(npub);
  const waits = () => storage.settingsWaiting.any(npub);
  const unread = () => storage.nostrSync.settingsUnread(npub);
  // A load with nothing to send only reads, and a new device's favorites wait for it.
  const { event, targets } = await (waits() || unread() || turnedOn
    ? readSettingsToReplace(identity)
    : readSettingsEvent(identity).then((r) => ({ event: r.event, targets: null }))
  ).catch(() => ({ event: null, targets: null }));
  if (!mayAsk(npub)) return;
  let known = !event?.content;
  // A signer that opens nothing by itself is asked only when the read can settle something.
  if (event?.content && (mayOpen || ((waits() || unread()) && targets))) {
    const read = await openSettings(identity, event.content, turnedOn ? 'user-initiated' : 'unattended');
    if (!mayAsk(npub)) return;
    applySyncedSettings(npub, read, event.created_at, privacyBefore);
    known = read !== null;
  }
  if (!targets || !known) return;
  if (unread()) { firstReads += 1; storage.nostrSync.settingsRead(npub); }
  if (!(waits() || (turnedOn && !event?.content))) return;
  if (!getNip44() || !Object.keys(localSettings(npub)).length) return;
  scheduleSettings(() => publishSettings(identity, {}, {}, targets));
}

/**
 * May a setting that changed on this device go out now? When not, it waits: the switch is
 * off, the copy was not read since it came on, or an older change still waits for its read.
 * `was`: its value before.
 */
function maySendNow(identity: NostrIdentity, field: SyncedSettingsField, was: string | null): boolean {
  const { npub } = identity;
  const on = syncOn(npub);
  if (on && !storage.settingsWaiting.any(npub) && !storage.nostrSync.settingsUnread(npub)) return true;
  storage.settingsWaiting.add(npub, field, was);
  if (on) void hydrateSettings(identity);
  return false;
}

/**
 * Encrypt-to-self and publish the settings event (replaceable).
 *
 * `patch` is merged over this device's whole view — see {@link localSettings}.
 * A caller that sends only its own field replaces the event with that field
 * alone, which un-sets every other one on every other device.
 *
 * With the switch off nothing is asked and nothing goes out; `patch` then waits here, with
 * `was`, the values before it. The same when its account signed out first, or the switch
 * went off and on while a signer held the request: then it reads once more, and goes out.
 *
 * `relays`: where it may go after a read (`readSettingsToReplace`). Default: all of them.
 */
export async function publishSettings(
  identity: NostrIdentity,
  patch: SyncedSettings,
  was: SyncedSettings = {},
  relays = resolvePublishRelays(identity),
): Promise<void> {
  const { npub } = identity;
  const at = Math.floor(Date.now() / 1000);
  const readsBefore = firstReads;
  const stopped = () => {
    if (mayAsk(npub) && !storage.nostrSync.settingsUnread(npub) && firstReads === readsBefore) return false;
    const fields = Object.keys(patch) as SyncedSettingsField[];
    for (const f of fields) storage.settingsWaiting.add(npub, f, was[f] ?? null, at);
    if (fields.length) void hydrateSettings(identity);
    return true;
  };
  if (stopped()) return;
  const waiting = () => JSON.stringify(storage.settingsWaiting.get(npub));
  const sent = waiting();
  const settings = { ...localSettings(npub), ...patch };
  // `senderName` is typed by the user, so a `?` in it would truncate the
  // request inside Amber's URI parser; `\u003f` is the same JSON to the reader
  // below and no `?` on the wire — see lib/nostr/amber-safe-text.ts.
  const ciphertext = await encryptForOwner(
    identity.pubkey,
    requireNip44(),
    escapeJsonForAmber(JSON.stringify(settings)),
  );
  if (stopped()) return;
  // Asked once more between the signature and the relays.
  const beforePublish = async () => { if (stopped()) throw new SignStoppedError(); };
  const note = await signAndPublish(
    {
      kind: SETTINGS_KIND,
      created_at: Math.floor(Date.now() / 1000),
      tags: [['d', SETTINGS_D_TAG]],
      content: ciphertext,
    },
    relays,
    { owner: identity.pubkey, beforePublish },
  );
  // Nothing waits any more, unless something changed again while this was on its way.
  if (note.acceptedRelays.length && syncOn(npub) && waiting() === sent) storage.settingsWaiting.set(npub, {});
}

/** How long REMOVE FROM NOSTR waits for a signer that does not answer. */
const REMOVE_WAIT_MS = 120_000;

/**
 * Replace this app's settings event with an empty one: REMOVE FROM NOSTR on "Nostr
 * settings", on a press only. Null when the relays answered and hold none. Throws when the
 * signer says no or does not answer, or when no relay took it.
 *
 * The read before it is that press's own, and gives the date to beat: on a tie the relays
 * keep the lower id, which may be the old copy.
 */
export async function removeSettingsFromNostr(identity: NostrIdentity): Promise<PublishedNote | null> {
  // Turned on again meanwhile: the copy is wanted after all. Signed out: nobody is asked.
  const beforePublish = async () => {
    if (syncOn(identity.npub) || storage.npub.get() !== identity.npub) throw new SignStoppedError();
  };
  const { event, trustworthy } = await readSettingsEvent(identity);
  if (trustworthy && !event?.content) return null;
  await beforePublish();
  return assertPublished(
    await signAndPublish(
      {
        kind: SETTINGS_KIND,
        created_at: Math.max(Math.floor(Date.now() / 1000), (event?.created_at ?? 0) + 1),
        tags: [['d', SETTINGS_D_TAG]],
        content: '',
      },
      resolvePublishRelays(identity),
      { owner: identity.pubkey, signal: AbortSignal.timeout(REMOVE_WAIT_MS), beforePublish },
    ),
    'app settings removal',
  );
}

const scheduleSettings = createScheduledPublish('settings');

/**
 * Record the rail the user just paid with as their preference: always
 * locally, and — when signed in with a NIP-44-capable signer — debounced to
 * Nostr so it follows their npub across devices. No-op publish when the rail
 * is unchanged, signed out, or the signer can't encrypt.
 */
export function recordLastRail(rail: RailPref, identity: NostrIdentity | null): void {
  const previous = storage.railPref.get();
  storage.railPref.set(rail);
  if (previous === rail || !identity) return;
  if (!maySendNow(identity, 'railPref', previous) || !getNip44()) return;
  scheduleSettings(() => publishSettings(identity, { railPref: rail }, { railPref: previous ?? undefined }));
}

const scheduleFavPrivacy = createScheduledPublish('fav-privacy');

/**
 * Record where this account's favorites go: always locally, and — when signed
 * in with a NIP-44-capable signer — debounced to Nostr so the choice follows
 * the npub instead of the machine.
 *
 * Local first and unconditionally. The publish is best-effort: a signer that
 * cannot encrypt still gets a working setting on this device, and the kind:10333
 * event itself carries the answer for the case that matters most.
 */
export function recordFavoritesPrivacy(
  npub: string,
  privacy: FavoritesPrivacy,
  identity: NostrIdentity | null,
): boolean {
  const previous = storage.favPrivacy.get(npub);
  if (!keepFavoritesPrivacy(npub, privacy)) return false;
  sendFavoritesPrivacy(npub, privacy, identity, previous);
  return true;
}

/**
 * The same for a SWITCH that moves the list and is put back when the move is refused.
 *
 * **A put-back is not a choice.** Recorded as one, it was newer than what the person chose on
 * another device meanwhile, and an old "public" replaced that "off" everywhere. So the value
 * is only on this device while the move is on its way, and no settings publish carries it.
 *
 * Null when it did not reach disk. Else call `settle` once: `true`, the list moved and the
 * choice is recorded; `false`, it is put back. It returns the setting that stands then.
 */
export function tryFavoritesPrivacy(
  identity: NostrIdentity,
  privacy: FavoritesPrivacy,
): ((moved: boolean) => FavoritesPrivacy | null) | null {
  const { npub } = identity;
  const move = { npub, was: storage.favPrivacy.get(npub) };
  if (!keepFavoritesPrivacy(npub, privacy)) return null;
  trying = move;
  return (moved) => {
    trying = null;
    if (moved) sendFavoritesPrivacy(npub, privacy, identity, move.was);
    else if (move.was) storage.favPrivacy.set(npub, move.was);
    return storage.favPrivacy.get(npub);
  };
}

/** This device's half. False when it did not reach disk, and then nothing changed. */
function keepFavoritesPrivacy(npub: string, privacy: FavoritesPrivacy): boolean {
  const previous = storage.favPrivacy.get(npub);
  if (storage.favPrivacy.set(npub, privacy)) return true;
  // Put it back, and publish nothing. `safeSet` mirrors a write it cannot
  // land into memory, so without this the choice silently applies for the
  // rest of the session and is gone on the next reload — and the caller has
  // just told the user nothing was changed. A half-applied privacy setting is
  // worse than a refused one: it is the state where the app and the user
  // disagree about where the next favorite goes.
  if (previous) storage.favPrivacy.set(npub, previous);
  else storage.favPrivacy.clear(npub);
  return false;
}

/** The other devices' half: it goes out, or it waits. */
function sendFavoritesPrivacy(
  npub: string,
  privacy: FavoritesPrivacy,
  identity: NostrIdentity | null,
  previous: FavoritesPrivacy | null,
): void {
  if (!identity || identity.npub !== npub) {
    if (!syncOn(npub) || storage.nostrSync.settingsUnread(npub)) storage.settingsWaiting.add(npub, 'favPrivacy', previous);
  } else if (maySendNow(identity, 'favPrivacy', previous) && getNip44()) {
    scheduleFavPrivacy(() => publishSettings(identity, { favPrivacy: privacy }, { favPrivacy: previous ?? undefined }));
  }
}
