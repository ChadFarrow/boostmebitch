'use client';

// Nostr-backed sync for non-sensitive user preferences (the last-used boost
// rail, and where the favorites go). Same NIP-78 + NIP-44 encrypted-to-self pattern as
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
import { afterList, assertRemoved, bringUpToDate, readList, sendOverOwn, type ListRead } from './own-list';
import { ownRelay, ownSend, type OwnSend } from './own-relay';
import { supersedes } from './read-trust';
import { backupReadRelays, resolvePublishRelays } from './relays';
import { requireNip44, getNip44, decryptWithTimeout, unattendedDecryptOk, type DecryptPurpose } from './signer';
import { createScheduledPublish } from './debounced-publish';
import { boostWrites, storage, type RailPref, type SyncedSettingsField } from '../storage';
import { SETTINGS_SITE } from '../beta';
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
/**
 * The settings of ONE SITE, in a note of its own (docs/nostr.md, "The settings of a site"),
 * null where that is not on. There the rail lives in that note. In the shared one it is then
 * an older version's: never applied here, never changed here, and carried as it stands. The
 * FAVORITES choice stays in the shared note on every site, because the list is one list.
 */
export const SITE_SETTINGS_D_TAG = SETTINGS_SITE && `${SETTINGS_D_TAG}:${SETTINGS_SITE}`;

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

/** The fields this app knows, from JSON that a relay or this device's disk gave. */
function knownFields(v: { railPref?: unknown; favPrivacy?: unknown } | null): SyncedSettings {
  const { railPref: rail, favPrivacy: fav } = v ?? {};
  return {
    railPref: rail === 'nwc' || rail === 'spark' || rail === 'webln' ? rail : undefined,
    favPrivacy: fav === 'public' || fav === 'private' || fav === 'off' ? fav : undefined,
  };
}

/** A favorites switch whose move is on its way (`tryFavoritesPrivacy`): not a choice yet. */
let trying: { npub: string; was: FavoritesPrivacy | null } | null = null;
/** The favorites choice that stands: during a move, the one from before it. */
const favPrivacyOf = (npub: string) => (trying?.npub === npub ? trying.was : storage.favPrivacy.get(npub));

/** What this device holds. It goes out whole only where the relays hold no copy. */
function localSettings(npub: string): SyncedSettings {
  return { railPref: (SETTINGS_SITE ? null : storage.railPref.get()) ?? undefined, favPrivacy: favPrivacyOf(npub) ?? undefined };
}

const STRICT: Record<FavoritesPrivacy, number> = { public: 0, private: 1, off: 2 };

/**
 * Write what the copy says into this device's local state. False: the favorites choice
 * changed here while the copy was read, so this copy is not settled yet.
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
 *
 * **A favorites choice gets LOOSER only on news**: the copy says something else than the
 * last one this device knew. A remote signer or Amber opens its first copy at a change, not
 * at a load, so there the first one is no news: which of the two is older cannot be told.
 */
function applySyncedSettings(
  npub: string,
  settings: SyncedSettings,
  copyAt: number,
  privacyBefore: FavoritesPrivacy | null,
): boolean {
  const waiting = storage.settingsWaiting.get(npub);
  const take = (field: SyncedSettingsField) => {
    const mine = waiting[field];
    if (!settings[field] || (mine && (copyAt <= mine.at || settings[field] === mine.was))) return false;
    if (mine) { delete waiting[field]; storage.settingsWaiting.set(npub, waiting); }
    return true;
  };
  if (settings.railPref && !SETTINGS_SITE && take('railPref')) storage.railPref.set(settings.railPref);
  const theirs = settings.favPrivacy;
  const here = favPrivacyOf(npub);
  if (!theirs || theirs === here) return true;
  if (here !== privacyBefore) return false;
  const last = storage.settingsCopy.get(npub);
  const news = last ? last.favPrivacy !== theirs : unattendedDecryptOk();
  if (here && STRICT[theirs] < STRICT[here] && !news) return true;
  if (take('favPrivacy')) {
    // During a move this is what a put-back restores.
    if (trying?.npub === npub) trying.was = theirs;
    else storage.favPrivacy.set(npub, theirs);
  }
  return true;
}

/** What a read of the settings found. `writers`: the publish relays that answered it. */
export interface SettingsLook extends ListRead { writers: string[] }

async function readSettings(identity: NostrIdentity, d: string, all: boolean, saves = all): Promise<SettingsLook> {
  const read = await readList(backupReadRelays(identity), { kind: SETTINGS_KIND, pubkey: identity.pubkey, d }, all, FEED_QUERY_MAX_WAIT_MS, saves);
  return { ...read, writers: resolvePublishRelays(identity).filter((r) => read.answeredRelays.includes(r)) };
}

/** This app's settings event, without opening it. For a reader: it may miss a slow relay. */
const readSettingsEvent = (identity: NostrIdentity, dTag = SETTINGS_D_TAG) => readSettings(identity, dTag, false);

/**
 * The same for a PUBLISH over it: it waits for every relay, because a slow one may hold the
 * newest copy. `targets`: the publish relays that answered, or null when one did not, and
 * then nothing may go out (docs/claude-reference/relay-publishing.md).
 *
 * In an outage with a copy on the app's own relay, `targets` is empty and not null: that relay
 * alone is enough for a save. Its "none" is not (own-list.ts).
 */
export async function readSettingsToReplace(identity: NostrIdentity, dTag = SETTINGS_D_TAG): Promise<SettingsLook & { targets: string[] | null }> {
  const look = await readSettings(identity, dTag, true);
  return { ...look, targets: (look.complete && look.writers.length) || (look.outage && look.own.held) ? look.writers : null };
}

/**
 * Open the settings in one event, or null when the signer says no, is silent, or cannot.
 * An answer with neither field is null too: Amber answers through the clipboard, which may
 * hold something else, and this app never sends an event without one of the two.
 */
async function openSettings(identity: NostrIdentity, content: string, purpose: DecryptPurpose): Promise<SyncedSettings | null> {
  try {
    // A person who made the change now can approve it: on a phone signer that takes its time.
    const wait = { bunkerApproval: purpose === 'user-initiated', amberTrip: true };
    const copy = knownFields(JSON.parse(await decryptWithTimeout(identity.pubkey, content, purpose, wait)));
    return copy.railPref || copy.favPrivacy ? copy : null;
  } catch {
    return null;
  }
}

/** A rail that a build from before the site's own note marked as waiting. */
function dropRailMark(npub: string): void {
  const { railPref, ...left } = storage.settingsWaiting.get(npub);
  if (railPref) storage.settingsWaiting.set(npub, left);
}

/** The waits before the second and the third read of a change, when a relay did not answer. */
const READ_AGAIN_MS = [2_000, 8_000];

/** The newest run. An older one that still waits for a relay or a signer sends nothing. */
let latestRun = 0;
/** The date of the newest event signed here, per account: on a tie the relays keep the lower id. */
const lastDate = new Map<string, number>();

/**
 * Bring this device and the copy on Nostr together: at a page load or sign-in ('load'),
 * when the switch comes on ('on'), and after a setting changed here ('change'). Never rejects.
 *
 * **Every send reads first, and sends the copy it read with only this device's own changes
 * in it** (`storage.settingsWaiting`): the other values here can be older than the copy.
 * Nothing goes out when a relay stayed silent (a change and the switch read again two
 * times), or when the signer does not open the copy: the change waits, and the row on "Nostr
 * settings" says so.
 *
 * **The newest run is the one that sends**, so nothing before that may stop it because an
 * older run was faster, and an older run never touches the timer: the newest one may have
 * its next read on it.
 *
 * **The signer opens a copy once** (`storage.settingsCopy`): the one this device sent or
 * opened last costs no request. A remote signer and Amber are asked nothing at a page load
 * (`unattendedDecryptOk`); there the change or the press on the switch is what asks.
 *
 * With the switch off it resolves at once, so whoever waits for it (a new device's
 * favorites) goes on. After every wait it stops when the switch is off or the account is no
 * longer the one signed in: the signer is whatever is active NOW, and it is not asked for
 * who left. The call itself stops an older run, so a press on "off" does too.
 */
export async function hydrateSettings(identity: NostrIdentity, why: 'load' | 'on' | 'change' = 'load', reads = 0): Promise<void> {
  const { npub } = identity;
  const mayOpen = unattendedDecryptOk();
  if (why === 'load' && !mayOpen && syncOn(npub)) {
    if (ownRelay()) void repairSettings(identity);
    return;
  }
  // A timer of the account that left: it must not stop the run of the one signed in now.
  if (storage.npub.get() !== npub) return;
  const run = ++latestRun;
  if (!mayAsk(npub)) return;
  if (SETTINGS_SITE) dropRailMark(npub);
  // The press on the switch is the person's own: it also sends what a "Don't post" boost kept.
  // Not at a repeated read: a boost can be paid between the press and that.
  if (why === 'on' && !reads) storage.settingsWaiting.free(npub);
  const privacyBefore = favPrivacyOf(npub);
  const waits = () => storage.settingsWaiting.any(npub);
  // A load with nothing to send only reads, and a new device's favorites wait for it.
  const look = await (waits() || why !== 'load'
    ? readSettingsToReplace(identity)
    : readSettingsEvent(identity).then((r) => ({ ...r, targets: null }))
  ).catch(() => null);
  const { event, targets } = look ?? { event: null, targets: null };
  if (!mayAsk(npub)) return;
  // A newer change reads for this one too. No request to the signer for the old one.
  if (why === 'change' && run !== latestRun) return;
  const readAgain = () => {
    if (run === latestRun && reads < READ_AGAIN_MS.length) scheduleSettings(() => hydrateSettings(identity, why, reads + 1), READ_AGAIN_MS[reads]);
  };
  // Not a request to the signer yet: this read cannot settle anything.
  if (!targets && (why === 'change' || !mayOpen)) return readAgain();

  // The newest copy: what the relays sent, or the one this device knows when that is newer.
  const isNew = () => !!event && supersedes(event, storage.settingsCopy.get(npub));
  let copy: SyncedSettings | null = null;
  let copyAt = event?.created_at ?? 0;
  if (event?.content && isNew()) {
    copy = await openSettings(identity, event.content, why === 'load' ? 'unattended' : 'user-initiated');
    if (!mayAsk(npub) || (!copy && isNew())) return;
  }
  // Known already, or another run settled this copy or a newer one while the signer was asked.
  if (!event || !isNew()) {
    const last = storage.settingsCopy.get(npub);
    copy = last && knownFields(last);
    copyAt = last?.created_at ?? 0;
  }
  if (copy && applySyncedSettings(npub, copy, copyAt, privacyBefore) && event && isNew()) {
    storage.settingsCopy.set(npub, { id: event.id, created_at: event.created_at, ...copy });
  }
  if (run !== latestRun) return;
  const known = storage.settingsCopy.get(npub);
  if (!(waits() || (why === 'on' && !event?.content))) {
    if (look) bringUpToDate(look, look.writers, known);
    return;
  }
  if (!targets) return why === 'on' ? readAgain() : undefined;
  const own = look && sendOverOwn(look.own, event && isNewest(event, known) ? event : known);
  // A copy that only the app's own relay gave: the relays of the list get it, and the change waits on.
  const alone = !!look?.own.alone;
  if (look && alone) bringUpToDate(look, look.writers, known);
  scheduleSettings(() => sendSettings(identity, { copy, copyAt, onRelays: !!event?.content, own, alone }, targets, run), 0);
}

/** Is `event` the newest version that this device knows of? */
const isNewest = (event: Event, known: { id: string; created_at: number } | null) => !known || known.id === event.id || supersedes(event, known);

/** For a signer that a page load does not ask: the relays that are behind get the newest copy,
 *  as it was signed, and this device reads nothing out of it. */
async function repairSettings(identity: NostrIdentity): Promise<void> {
  const look = await readSettingsEvent(identity).catch(() => null);
  if (look && mayAsk(identity.npub)) bringUpToDate(look, look.writers, storage.settingsCopy.get(identity.npub));
}

/**
 * Encrypt-to-self and publish: the copy that was just read with this device's changes in it,
 * or this device's whole view where there is none. A change stops waiting only once a relay
 * has it; one that is made meanwhile starts a run of its own, and this one then stops.
 * `alone`: over a copy that the app's own relay alone gave, it goes out and still waits, because
 * a newer copy on a relay that is down now wins over this one (`dateOver`, own-list.ts).
 */
async function sendSettings(
  identity: NostrIdentity,
  { copy, copyAt, onRelays, own, alone }: { copy: SyncedSettings | null; copyAt: number; onRelays: boolean; own: OwnSend | null; alone: boolean },
  relays: string[],
  run: number,
): Promise<void> {
  const { npub, pubkey } = identity;
  const stopIfOld = async () => { if (run !== latestRun || !mayAsk(npub)) throw new SignStoppedError(); };
  await stopIfOld();
  const local = localSettings(npub);
  const waiting = storage.settingsWaiting.get(npub);
  const next: SyncedSettings = {
    railPref: (!copy || waiting.railPref ? local.railPref : undefined) ?? copy?.railPref,
    favPrivacy: (!copy || waiting.favPrivacy ? local.favPrivacy : undefined) ?? copy?.favPrivacy,
  };
  const isSent = () => {
    const now = localSettings(npub);
    const left = storage.settingsWaiting.get(npub);
    for (const f of ['railPref', 'favPrivacy'] as const) {
      if (now[f] === next[f]) delete left[f];
      else if (left[f]) left[f] = { ...left[f], was: next[f] ?? null };
    }
    storage.settingsWaiting.set(npub, left);
  };
  if (onRelays && next.railPref === copy?.railPref && next.favPrivacy === copy?.favPrivacy) return alone ? undefined : isSent();
  if (!getNip44() || !(next.railPref || next.favPrivacy)) return;
  // A `?` in the text would truncate the request inside Amber's URI parser; `\u003f` is the
  // same JSON to the reader and no `?` on the wire (lib/nostr/amber-safe-text.ts).
  const content = await encryptForOwner(pubkey, requireNip44(), escapeJsonForAmber(JSON.stringify(next)));
  await stopIfOld();
  const date = Math.max(alone ? 0 : Math.floor(Date.now() / 1000), copyAt + 1, (lastDate.get(npub) ?? 0) + 1);
  lastDate.set(npub, date);
  const { event } = assertPublished(
    await signAndPublish(
      {
        kind: SETTINGS_KIND,
        created_at: date,
        tags: [['d', SETTINGS_D_TAG]],
        content,
      },
      relays,
      // Asked once more between the signature and the relays.
      { owner: pubkey, beforePublish: stopIfOld, own },
    ),
    'app settings',
  );
  // Slower than a newer send, which had this one's changes in it: that one stands.
  if (!supersedes(event, storage.settingsCopy.get(npub))) return;
  storage.settingsCopy.set(npub, { id: event.id, created_at: event.created_at, ...next });
  if (!alone) isSent();
}

/** How long REMOVE FROM NOSTR waits for a signer that does not answer. */
const REMOVE_WAIT_MS = 120_000;

/**
 * Replace this app's settings event with an empty one: REMOVE FROM NOSTR on "Nostr
 * settings", on a press only. On a site with a note of its own, that one: the shared one stays. Null when the relays answered and hold none. Throws when the
 * signer says no or does not answer, or when no relay took it.
 *
 * The read before it is that press's own, and gives the date to beat: on a tie the relays
 * keep the lower id, which may be the old copy.
 */
export async function removeSettingsFromNostr(identity: NostrIdentity): Promise<PublishedNote | null> {
  const dTag = SITE_SETTINGS_D_TAG ?? SETTINGS_D_TAG;
  // Turned on again meanwhile: the copy is wanted after all. Signed out: nobody is asked.
  const beforePublish = async () => {
    if (syncOn(identity.npub) || storage.npub.get() !== identity.npub) throw new SignStoppedError();
  };
  const look = await readSettings(identity, dTag, false, true);
  const { event, own } = look;
  // Removed already, or never there. The app's own relay can have missed the removal.
  if (look.trustworthy && !event?.content && (event || !own.silent)) {
    bringUpToDate(look, look.writers, null);
    return null;
  }
  await beforePublish();
  return assertRemoved(
    await signAndPublish(
      {
        kind: SETTINGS_KIND,
        created_at: Math.max(Math.floor(Date.now() / 1000), (event?.created_at ?? 0) + 1),
        tags: [['d', dTag]],
        content: '',
      },
      resolvePublishRelays(identity),
      { owner: identity.pubkey, signal: AbortSignal.timeout(REMOVE_WAIT_MS), beforePublish, own: afterList(ownSend()) },
    ),
    'app settings removal',
  );
}

const scheduleSettings = createScheduledPublish('settings');

/**
 * A synced setting changed on this device: it waits on disk FIRST, then a run reads the copy
 * and sends it. So a signer that says no, a relay that refuses, a closed page, the switch or
 * a sign-out loses nothing: the next change sends it, and so does the next load where the
 * signer may be asked by itself. `previous`: this device's value before. `stays`: kept, and
 * nothing starts (`boostWrites`).
 */
function settingChanged(npub: string, identity: NostrIdentity | null, field: SyncedSettingsField, previous: string | null, stays = false): void {
  const last = storage.settingsCopy.get(npub);
  storage.settingsWaiting.add(npub, field, last ? last[field] ?? null : previous, stays);
  if (!stays && identity?.npub === npub && syncOn(npub)) scheduleSettings(() => hydrateSettings(identity, 'change'));
}

/**
 * Record the rail the user just paid with as their preference: always locally, and, when
 * signed in, debounced to Nostr so it follows their npub across devices. `stays`: paid by a
 * boost with "Don't post", which sends nothing to Nostr, so not this either (`boostWrites`).
 */
export function recordLastRail(rail: RailPref, identity: NostrIdentity | null, stays = false): void {
  const previous = storage.railPref.get();
  boostWrites(stays, () => storage.railPref.set(rail));
  // On a site with a note of its own, that write is what its runner hears of.
  if (!identity || SETTINGS_SITE) return;
  // The same wallet again is no change, unless it stayed here until now and may go out.
  const kept = !stays && storage.settingsWaiting.get(identity.npub).railPref?.stays;
  if (previous !== rail || kept) settingChanged(identity.npub, identity, 'railPref', previous, stays);
}

/**
 * Record where this account's favorites go: always locally, and, when signed in, debounced
 * to Nostr so the choice follows the npub instead of the machine.
 *
 * Local first and unconditionally: a signer that cannot encrypt still gets a working setting
 * on this device, and the kind:10333 event itself carries the answer for the case that
 * matters most.
 */
export function recordFavoritesPrivacy(
  npub: string,
  privacy: FavoritesPrivacy,
  identity: NostrIdentity | null,
): boolean {
  const previous = storage.favPrivacy.get(npub);
  if (!keepFavoritesPrivacy(npub, privacy)) return false;
  settingChanged(npub, identity, 'favPrivacy', previous);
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
    if (moved) settingChanged(npub, identity, 'favPrivacy', move.was);
    // Not over a choice that another tab made meanwhile.
    else if (move.was && storage.favPrivacy.get(npub) === privacy) storage.favPrivacy.set(npub, move.was);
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
