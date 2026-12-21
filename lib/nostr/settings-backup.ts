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
import { fetchLatestEvent, fetchLatestEventDetailed } from './event-queries';
import { backupReadRelays, resolvePublishRelays } from './relays';
import { requireNip44, getNip44, decryptWithTimeout, unattendedDecryptOk, type DecryptPurpose } from './signer';
import { createScheduledPublish } from './debounced-publish';
import { storage, type RailPref, type SyncedSettingsField } from '../storage';
import type { FavoritesPrivacy } from './favorites-list';
import type { NostrIdentity } from './auth';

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

function isRail(v: unknown): v is RailPref {
  return v === 'nwc' || v === 'spark' || v === 'webln';
}

function isPrivacy(v: unknown): v is FavoritesPrivacy {
  return v === 'public' || v === 'private' || v === 'off';
}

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
  const privacy = storage.favPrivacy.get(npub);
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
 * setting that changed meanwhile is newer than the backup, so it stays. So does a
 * field changed here while the switch was off (`storage.settingsWaiting`): the backup
 * never heard of it.
 */
export function applySyncedSettings(
  npub: string,
  settings: SyncedSettings | null,
  privacyBefore: FavoritesPrivacy | null,
): void {
  if (!settings) return;
  const newerHere = storage.settingsWaiting.get(npub);
  if (settings.railPref && !newerHere.includes('railPref')) storage.railPref.set(settings.railPref);
  if (settings.favPrivacy && !newerHere.includes('favPrivacy') && storage.favPrivacy.get(npub) === privacyBefore) {
    storage.favPrivacy.set(npub, settings.favPrivacy);
  }
}

/** This app's settings event, without opening it. */
const readSettingsEvent = (identity: NostrIdentity) => fetchLatestEventDetailed(
  backupReadRelays(identity),
  { kinds: [SETTINGS_KIND], authors: [identity.pubkey], '#d': [SETTINGS_D_TAG], limit: 1 },
  FEED_QUERY_MAX_WAIT_MS,
  { pubkey: identity.pubkey, kinds: [SETTINGS_KIND], dTag: SETTINGS_D_TAG },
);

async function noCopyOnNostr(identity: NostrIdentity): Promise<boolean> {
  const { event, trustworthy } = await readSettingsEvent(identity).catch(() => ({ event: null, trustworthy: false }));
  return trustworthy && !event?.content;
}

/** Decrypt the user's synced settings, or null if none exist / unreadable. */
export async function fetchSettings(
  identity: NostrIdentity,
  purpose: DecryptPurpose,
): Promise<SyncedSettings | null> {
  const event = await fetchLatestEvent(
    backupReadRelays(identity),
    { kinds: [SETTINGS_KIND], authors: [identity.pubkey], '#d': [SETTINGS_D_TAG], limit: 1 },
    FEED_QUERY_MAX_WAIT_MS,
  );
  if (!event || !event.content) return null;
  if (!syncOn(identity.npub)) return null; // turned off while the relays were asked: no decrypt request
  try {
    const parsed = JSON.parse(await decryptWithTimeout(identity.pubkey, event.content, purpose));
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
 * A remote signer and Amber are not asked to open the backup by themselves
 * (`unattendedDecryptOk`), so there only the second half runs.
 *
 * `turnedOn`: the person pressed the switch now. Where the relays answered and hold no copy
 * (REMOVE FROM NOSTR), this device's own goes out, as the switch says. A load never does that.
 */
export async function hydrateSettings(identity: NostrIdentity, turnedOn = false): Promise<void> {
  const { npub } = identity;
  if (!syncOn(npub)) return;
  if (unattendedDecryptOk()) {
    const privacyBefore = storage.favPrivacy.get(npub);
    const read = await fetchSettings(identity, 'unattended').catch(() => null);
    if (!syncOn(npub)) return;
    applySyncedSettings(npub, read, privacyBefore);
  }
  const owed = storage.settingsWaiting.get(npub).length > 0 || (turnedOn && await noCopyOnNostr(identity));
  if (!owed || !syncOn(npub) || !getNip44() || !Object.keys(localSettings(npub)).length) return;
  scheduleSettings(() => publishSettings(identity, {}));
}

/**
 * Encrypt-to-self and publish the settings event (replaceable).
 *
 * `patch` is merged over this device's whole view — see {@link localSettings}.
 * A caller that sends only its own field replaces the event with that field
 * alone, which un-sets every other one on every other device.
 *
 * With the switch off nothing is asked and nothing goes out; `patch` then waits here.
 */
export async function publishSettings(
  identity: NostrIdentity,
  patch: SyncedSettings,
): Promise<void> {
  const { npub } = identity;
  const stopped = () => {
    if (syncOn(npub)) return false;
    storage.settingsWaiting.add(npub, Object.keys(patch) as SyncedSettingsField[]);
    return true;
  };
  if (stopped()) return;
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
    resolvePublishRelays(identity),
    { owner: identity.pubkey, beforePublish },
  );
  if (note.acceptedRelays.length && syncOn(npub)) storage.settingsWaiting.clear(npub);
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
  const { event, trustworthy } = await readSettingsEvent(identity);
  if (trustworthy && !event?.content) return null;
  return assertPublished(
    await signAndPublish(
      {
        kind: SETTINGS_KIND,
        created_at: Math.max(Math.floor(Date.now() / 1000), (event?.created_at ?? 0) + 1),
        tags: [['d', SETTINGS_D_TAG]],
        content: '',
      },
      resolvePublishRelays(identity),
      { owner: identity.pubkey, signal: AbortSignal.timeout(REMOVE_WAIT_MS) },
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
  const changed = storage.railPref.get() !== rail;
  storage.railPref.set(rail);
  if (!changed || !identity) return;
  if (!syncOn(identity.npub)) { storage.settingsWaiting.add(identity.npub, ['railPref']); return; }
  if (!getNip44()) return;
  scheduleSettings(() => publishSettings(identity, { railPref: rail }));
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
  const landed = storage.favPrivacy.set(npub, privacy);
  if (!landed) {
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
  if (!syncOn(npub)) storage.settingsWaiting.add(npub, ['favPrivacy']);
  else if (identity && identity.npub === npub && getNip44()) {
    scheduleFavPrivacy(() => publishSettings(identity, { favPrivacy: privacy }));
  }
  return true;
}
