'use client';

// The glue between the store's two favorite maps and the one shared kind:10333
// list on Nostr. Kept apart from `favorites.ts` so that module stays pure wire
// format + merge (and stays pinnable by scripts/check-favsync.mjs), and apart
// from `favorites-hydrator.ts` so <FavHeart> doesn't have to import the
// hydration path just to schedule a publish.

import { useApp } from '@/lib/store';
import { storage } from '@/lib/storage';
import { resolvePublishRelays } from './relays';
import { createScheduledPublish } from './debounced-publish';
import {
  groupLocalFavorites,
  itemId,
  showId,
  syncFavorites,
  withdrawFavorites,
  type FavoriteEntry,
  type FavoritesRead,
  type LocalList,
  type PrivatePlainCache,
  type SyncOptions,
} from './favorites';
// Straight from the import-free leaf rather than through './favorites': the
// predicate is pure and pinned by check:favsync, and routing it through the
// module that owns the network calls would only widen what this file depends on.
import {
  EMPTY_PARSED,
  baselineIsTrustworthy,
  baselineSawList,
  claimsAfterOutage,
  knownPrivate,
  privateStillHere,
  withHeldPrivate,
  withReplacedPrivate,
  withTabMarks,
  correctedModeFromWire,
  seedModeFromWire,
  EMPTY_BASELINE,
  PRIVATE_FAVORITES_ENABLED,
  type FavoritesBaseline,
  type FavoritesPrivacy,
  type PublishReason,
  parseItemGuid,
} from './favorites-list';
import type { PublishedNote } from './publish';
import { listDecryptOnLoadOk, type DecryptPurpose } from './signer';
import type { NostrIdentity } from './auth';

// ---------------------------------------------------------------------------
// Where this account's favorites go
// ---------------------------------------------------------------------------

/**
 * May this device offer the private half at all?
 *
 * `PRIVATE_FAVORITES_ENABLED` is false until every writer of kind:10333 carries
 * `content` through a republish — see the constant's own note for why shipping
 * ahead of that erases data on someone else's device. The localStorage half is
 * a per-machine escape hatch so the feature can be exercised end to end before
 * then; it is deliberately not per-npub, because it is a build switch a human
 * flips on their own machine rather than a preference.
 */
export function privateFavoritesEnabled(): boolean {
  return PRIVATE_FAVORITES_ENABLED || storage.favPrivateOptIn.get();
}

/**
 * This account's recorded choice, or null when it has never made one.
 *
 * Null is a real third state and must not be flattened to 'public'. It is what
 * `seedFavoritesMode` fills in from the wire for an account that already has a
 * list, and what makes the first-favorite prompt fire for an account that does
 * not. Defaulting it would publish a list before the user was ever offered the
 * choice — the one ordering this feature exists to get right.
 *
 * THE GATE DOES NOT REACH THIS FUNCTION, AND MUST NOT.
 *
 * It shipped downgrading a recorded 'private' to 'public' when
 * `privateFavoritesEnabled()` was false, on the reasoning that the flag should
 * be a real off switch. That is a plaintext leak: a device that already keeps
 * its favorites in `content` — one that used the hatch, or a second device the
 * choice synced to — would read 'public', put `localFavoriteList()` in the
 * PUBLIC half, and republish the user's whole library as indexed `i` tags,
 * beside the encrypted half it was quietly ignoring. The user chose private and
 * a build that cannot offer private must not silently do the opposite.
 *
 * What the gate actually governs is whether you can CHOOSE private — the
 * control offers it, and `<FavoritesPrivacyModal>` accepts it — which is the
 * whole safety property: no new private half is created until every writer
 * carries `content`. One that already exists keeps working, because abandoning
 * it is worse than maintaining it.
 */
export function favoritesMode(npub: string): FavoritesPrivacy | null {
  return storage.favPrivacy.get(npub);
}

/** Accounts whose "Also remove my entries" is pressed and has not ended yet. */
const withdrawing = new Set<string>();

/**
 * The setting that the user means NOW. The withdrawal records "Not on Nostr" only
 * when the entries are off the relays, and it waits in the queue behind the very
 * cycle that the press must stop.
 */
const settingNow = (npub: string): FavoritesPrivacy | null =>
  (withdrawing.has(npub) ? 'off' : favoritesMode(npub));

/** Record the choice. Returns whether it reached disk. */
export function setFavoritesMode(npub: string, mode: FavoritesPrivacy): boolean {
  return storage.favPrivacy.set(npub, mode);
}

/**
 * Give an account that already has a list the mode its list already implies.
 *
 * Existing users are seeded, never interrogated: a first-favorite prompt aimed
 * at someone with 200 favorites is a question about a decision they made long
 * ago, and answering it wrong is a publish. The wire says which half they are
 * in, so ask the wire.
 *
 * Runs only on a TRUSTWORTHY read, and only when nothing is recorded yet. The
 * rule itself is `seedModeFromWire` in the import-free leaf, so `check:favsync`
 * can hold it — this half only supplies the three booleans and persists the
 * answer. Null means the wire could not say, and a null mode publishes nothing
 * at all, so the safe state is also the default one. A wire with NOTHING on it
 * says 'public' rather than nothing, per PC20-Nostr#47.
 */
export function seedFavoritesMode(npub: string, read: FavoritesRead): FavoritesPrivacy | null {
  const existing = favoritesMode(npub);
  const hasPublicNow = read.tags.some((t) => t[0] === 'i');
  const hasPrivateNow = read.privateUnreadable || read.privateTags.some((t) => t[0] === 'i');
  if (existing) {
    // A RECORDED MODE IS NOT THE LAST WORD, because it does not come only from
    // this device. `favPrivacy` rides in the kind:30078 settings backup, whose
    // d-tag is unbranded on purpose, so a stale `'public'` is restored on every
    // sign-in on every device and both deploys — and this function used to
    // return here without ever asking the wire. In public mode the private half
    // is then filtered by `claimedByBaseline`, which on a device with no
    // baseline drops all of it: measured at 218 feeds and 230 items rendering
    // as an empty library, with no error anywhere. See `correctedModeFromWire`
    // for why the correction only ever runs public → private.
    // THE STATED MODE FIRST, and in BOTH directions. `correctedModeFromWire`
    // only ever corrects public → private, because emptiness cannot tell the
    // user's intent from another app's entries and the safe direction was the
    // only one available. `visibility` IS that intent, written by an app that
    // could read both halves, so following it is not a guess.
    //
    // A stated mode that AGREES is an answer too. It fell through to the guess
    // below, so a list that states public with entries in the encrypted half only
    // turned the setting to Private on every second load.
    const corrected = read.list.visibility ?? correctedModeFromWire(existing, hasPublicNow, hasPrivateNow);
    if (corrected && corrected !== existing) {
      setFavoritesMode(npub, corrected);
      return corrected;
    }
    return existing;
  }
  const hasPublic = read.tags.some((t) => t[0] === 'i');
  // An opaque `content` counts: we cannot read it, but its presence is still
  // evidence that this account keeps a private half, and seeding 'public' over
  // it would move the whole list into plaintext on the next toggle.
  //
  // Ungated, for the reason on `favoritesMode`: seeding follows the data, never
  // the build flag.
  const hasPrivate = read.privateUnreadable || read.privateTags.some((t) => t[0] === 'i');
  // The third answer is about BYTES, not entries: `content` this writer could
  // not open is somebody's encrypted list, and `hasPrivate` above already reads
  // it that way, so this only has to keep the empty-list default off a `content`
  // that opens onto nothing. Pass the raw string, never a re-derived emptiness.
  const hasContent = read.content !== '';
  // Again the tag first. Emptiness answers for a list that HOLDS entries, and
  // now for one that holds none either — an empty list is public, per
  // PC20-Nostr#47, which is where every user starts.
  const seeded = read.list.visibility ?? seedModeFromWire(hasPublic, hasPrivate, hasContent);
  if (seeded) setFavoritesMode(npub, seeded);
  return seeded;
}

// `unattendedDecryptOk` used to live here, and now lives in ./signer beside
// `canSignUnattended`, which is the question it is a sibling of and where
// somebody looking for it would look. Re-exported so every consumer of this
// module is unaffected — see there for what it decides and why a bunker counts.
export { unattendedDecryptOk, listDecryptOnLoadOk } from './signer';

/**
 * This device's favorites as flat wire entries — both maps in one list, because
 * they share one Nostr event.
 *
 * An episode carries its parent feed guid, without which it cannot be grouped
 * (and cannot be resolved through PI, which needs a `podcastguid`). One with no
 * parent is not dropped: `groupLocalFavorites` keeps it as an orphan ahead of
 * the groups, because losing a track because we can't name its album is a worse
 * trade than an unplaceable entry.
 *
 * Neither carries a feed URL. `FavoritePodcast.url` and `FavoriteEpisode.feedUrl`
 * are still populated and still used for rendering — kind:10333 simply has no
 * slot for one, an `i` tag there being bare.
 */
export function localFavoriteEntries(): FavoriteEntry[] {
  return entriesOf(useApp.getState());
}

type FavoriteRows = Pick<ReturnType<typeof useApp.getState>, 'favorites' | 'favoriteEpisodes'>;

export function entriesOf(rows: FavoriteRows): FavoriteEntry[] {
  const entries: FavoriteEntry[] = [];
  // `carried` entries are skipped, and this is the ONE place that decides it.
  // They live in the half this device does not write into and our baseline does
  // not claim them, so they are the user's to see and not ours to assert. An
  // entry that got past here would be republished into the ACTIVE half on the
  // next cycle — in public mode that is a private entry turned into a plaintext
  // `i` tag, which relays index and which cannot be taken back. See `carried`
  // in lib/types.ts.
  for (const fav of Object.values(rows.favorites)) {
    if (fav.carried) continue;
    entries.push({ id: showId(fav.podcastGuid), medium: fav.medium });
  }
  for (const ep of Object.values(rows.favoriteEpisodes)) {
    if (ep.carried) continue;
    entries.push({ id: itemId(ep.itemGuid), feedRef: ep.feedGuid, medium: ep.medium });
  }
  return entries;
}

/** The same, grouped for the wire. */
export function localFavoriteList(): LocalList {
  return groupLocalFavorites(localFavoriteEntries());
}

// What THIS TAB knows as private, for each account. See `withTabMarks`.
const tabPrivate = new Map<string, string[]>();

/**
 * The stored baseline, for every reader that asks what is PRIVATE. The marks that
 * another tab cleared for entries that this one still holds are put back, on the
 * disk too: this tab's rows go there with its next change (see below).
 */
export function favoritesBaseline(npub: string): FavoritesBaseline {
  const stored = storage.favBaseline.get(npub);
  // The store is one account's. After a switch it cannot say what `npub` holds.
  if (useApp.getState().identity?.npub !== npub) return stored;
  const seen = [...new Set([...(tabPrivate.get(npub) ?? []), ...knownPrivate(stored)])];
  tabPrivate.set(npub, seen);
  const marked = withTabMarks(stored, seen, localFavoriteList());
  if (marked !== stored) storage.favBaseline.set(npub, marked);
  return marked;
}

// THE MARKS GO TO THE DISK WITH THE ROWS. A change of the favorites writes all the
// rows of this tab to the disk, where another tab can have cleared the marks; the
// next page load would read those rows as new. Here, in one place, so that a ♡, a
// paint, a REPLACE and an import cannot forget it. The paint of the cached rows
// comes through here as well, so a tab knows its marks before the relays answer.
useApp.subscribe((s, prev) => {
  if (!s.identity) return;
  if (s.favorites === prev.favorites && s.favoriteEpisodes === prev.favoriteEpisodes && s.identity === prev.identity) return;
  favoritesBaseline(s.identity.npub);
});

/**
 * The stored baseline, or an empty one when it cannot be believed.
 *
 * Both reads are per-npub localStorage. See `baselineIsTrustworthy` for why the
 * pair can fall out of step and why the empty answer is the safe one.
 */
export function trustedBaseline(npub: string): FavoritesBaseline {
  const baseline = favoritesBaseline(npub);
  const deliberatelyEmpty = storage.favCleared.get(npub);
  const localHasEntries =
    Object.keys(storage.favorites.get(npub)).length > 0
    || Object.keys(storage.favoriteEpisodes.get(npub)).length > 0;
  if (baselineIsTrustworthy(baseline, localHasEntries, deliberatelyEmpty)) return baseline;
  console.warn(
    '[favorites] ignoring the baseline this cycle — it names '
    + `${baseline.feeds.length + baseline.items.length} id(s) while this device caches none. `
    + 'Treating every entry on the relay as another writer\'s rather than as our removal.',
  );
  // The claims go, the marks stay. The rows can be gone from the disk alone
  // (another tab, a full store) while this tab still holds them.
  return useApp.getState().identity?.npub === npub
    ? withTabMarks(EMPTY_BASELINE, knownPrivate(baseline), localFavoriteList())
    : EMPTY_BASELINE;
}

/**
 * `storage.favPrivatePlain` for one account, in the shape the read and the
 * cycle take. Bound to the npub here, once, so no caller can hand one
 * account's plaintext to another account's read.
 */
export function favoritesPlainCache(npub: string): PrivatePlainCache {
  return {
    get: (content) => storage.favPrivatePlain.get(npub, content),
    put: (content, plaintext) => { storage.favPrivatePlain.set(npub, content, plaintext); },
  };
}

export function syncOptionsFor(identity: NostrIdentity): SyncOptions {
  return {
    pubkey: identity.pubkey,
    plainCache: favoritesPlainCache(identity.npub),
    relays: resolvePublishRelays(identity),
    // Getters, not values: the debounce re-reads at fire time, so a burst of
    // heart-taps publishes once with the final set.
    local: localFavoriteList,
    baseline: () => trustedBaseline(identity.npub),
    stillOurs: () => useApp.getState().identity?.npub === identity.npub,
    // The RAW baseline, never `trustedBaseline`: an empty cache beside a list
    // that did not load is exactly when a create must not run. Issue #600.
    sawList: () => baselineSawList(storage.favBaseline.get(identity.npub)),
    // Both callbacks also move `favoritesSync`, so the whole feature reports its
    // relay health from one place: hydration routes its own success through this
    // same `onSynced` (see favorites-hydrator.ts), and a publish that lands is
    // proof the relays are answering again — it clears a notice an earlier
    // degraded read put up.
    //
    // ONE flag, where there used to be two. That is not a simplification of the
    // old rule but its replacement: two flags existed because two events could
    // fail independently, and a single flag across them let a good read on one
    // clear a notice the other's failure had raised. There is one event now, so
    // a partial failure is not expressible and a single flag cannot lie.
    onOwnRelay: (alone, read) => agreedBefore(identity.npub, alone, read),
    onSynced: (baseline) => recordFavoritesBaseline(identity, baseline),
    onMayAdd: (under) => {
      if (useApp.getState().identity?.npub === identity.npub) useApp.getState().setFavoritesMayAdd(under);
    },
    onTheirs: markTheirs,
    // The person's own choice wins with every signer, here as on a page load.
    mayAskAlone: () => listDecryptOnLoadOk(identity.npub),
    onSignerAbsent: () => readWhenSignerReturns?.(identity),
    onDegraded: (reason, removal) => useApp.getState().setFavoritesSync('degraded', reason, removal),
  };
}

let readWhenSignerReturns: ((identity: NostrIdentity) => void) | null = null;
/** The hydrator registers its re-read here: it imports this module, not the other way round. */
export function onFavoritesSignerAbsent(fn: (identity: NostrIdentity) => void) { readWhenSignerReturns = fn; }

/**
 * Every baseline write that is not "this device forgets the account" goes
 * through here, so none of them can drop the mark that an entry it still holds
 * is private. See `privateStillHere`.
 */
export function storeFavoritesBaseline(npub: string, next: FavoritesBaseline): void {
  const previous = favoritesBaseline(npub);
  // The store is one account's. After a switch it cannot say what `npub` holds,
  // so nothing is forgotten on its word.
  const ours = useApp.getState().identity?.npub === npub;
  const known = { ...previous, privateHere: [...(previous.privateHere ?? []), ...(next.privateHere ?? [])] };
  // Held by this tab, or on the disk for the next load: another tab can have
  // written those rows, and a removal can have failed to reach the disk.
  const held = groupLocalFavorites([
    ...localFavoriteEntries(),
    ...entriesOf({ favorites: storage.favorites.get(npub), favoriteEpisodes: storage.favoriteEpisodes.get(npub) }),
  ]);
  const here = privateStillHere(known, next, ours ? held : null);
  const { feeds, items, privateFeeds, privateItems } = next;
  const stored = { feeds, items, privateFeeds, privateItems, ...(here.length > 0 ? { privateHere: here } : {}) };
  storage.favBaseline.set(npub, stored);
  if (ours) tabPrivate.set(npub, knownPrivate(stored));
}

/**
 * A SAVE THAT ONLY THE APP'S OWN RELAY HAS CAN STILL LOSE. A newer list on a relay that is down
 * now wins over it (`dateOver`, own-list.ts), and the baseline of that save would then read this
 * device's own changes as taken off elsewhere. So before the first such save (`alone`) the
 * baseline is kept beside, and it counts again at the next version that a relay of the list
 * gives (`read`): what was favorited in the outage is added to that one, and what was taken off is
 * removed. That version can also be a later one of this device: `claimsAfterOutage`.
 *
 * Each half on its own: a page load that does not ask the signer (Amber, a bunker that connects
 * late) reads the public one only. The claims of the encrypted one then wait (`sealed`) for the
 * read that opens it, in a second outage too, else a heart of the first one is lost there.
 * `saves` false: a page load, which only reads.
 */
export function agreedBefore(npub: string, alone: boolean, read: FavoritesRead, saves = true): void {
  const kept = storage.favBefore.get(npub);
  const now = storage.favBaseline.get(npub);
  // The public half of a `sealed` one is agreed: what counts for it is what is claimed now.
  const before = kept?.sealed ? { ...kept, feeds: now.feeds, items: now.items } : kept;
  const hidden = read.privateUnreadable ? null : read.privateList ?? EMPTY_PARSED;
  if (before && (!alone || kept?.sealed)) storeFavoritesBaseline(npub, claimsAfterOutage(before, now, read.list, hidden));
  if (alone && saves) storage.favBefore.set(npub, { ...(before ?? now), sealed: false });
  if (!alone && before) storage.favBefore.set(npub, hidden ? null : { ...before, sealed: true });
}

/**
 * While this account is set to Private, what it holds is private from the press
 * on, not from the publish on. See `withHeldPrivate`.
 */
export function markHeldPrivate(npub: string): void {
  // The store is one account's: see `storeFavoritesBaseline`.
  if (favoritesMode(npub) !== 'private' || useApp.getState().identity?.npub !== npub) return;
  storeFavoritesBaseline(npub, withHeldPrivate(storage.favBaseline.get(npub), localFavoriteList()));
}

/** `list` is another writer's (`splitTheirs`): the rows stay, marked `carried`, so no cycle publishes them. */
function markTheirs(list: LocalList): void {
  const { favorites, favoriteEpisodes, setFavorites, setFavoriteEpisodes } = useApp.getState();
  const shows = { ...favorites };
  const items = { ...favoriteEpisodes };
  const item = (guid: string | null) => { if (guid && items[guid]) items[guid] = { ...items[guid], carried: true }; };
  for (const g of list.groups) {
    if (g.favorited !== false && shows[g.feedGuid]) shows[g.feedGuid] = { ...shows[g.feedGuid], carried: true };
    g.itemGuids.forEach(item);
  }
  for (const e of list.loose) item(parseItemGuid(e.tag[1] ?? ''));
  setFavorites(shows);
  setFavoriteEpisodes(items);
}

/** REPLACE put `to` in the place of `from`, in the store already. See `withReplacedPrivate`. */
export function markReplacedPrivate(
  identity: NostrIdentity | null | undefined,
  moves: { from: FavoriteEntry; to: FavoriteEntry }[],
): void {
  if (!identity) return;
  const b = favoritesBaseline(identity.npub);
  const next = withReplacedPrivate(b, moves);
  if (next !== b) storeFavoritesBaseline(identity.npub, next);
}

/**
 * Agree with the relay: record what this device is now asserting, retire the
 * deliberate-clear marker, and clear the notice.
 *
 * Named rather than inlined in `onSynced` because the hydrator needs the same
 * three steps on a cycle that did not publish, and reached them by building a
 * whole `SyncOptions` — relays, both getters, mode, purpose — to call one
 * callback off it. That reads as though the options mattered, and it put the
 * definition of "we agree with the relay" one indirection away from both
 * callers.
 *
 * The marker retires HERE, with the publish, and not on a timer or a reload:
 * left set, a later empty merge — an unhydrated store on the next load — would
 * ride through the wholesale-delete guard on a permission granted for a
 * different act.
 */
export function recordFavoritesBaseline(identity: NostrIdentity, baseline: FavoritesBaseline): void {
  storeFavoritesBaseline(identity.npub, baseline);
  storage.favCleared.set(identity.npub, false);
  useApp.getState().setFavoritesSync('ok');
}

/** What a person can answer about where the list goes on Nostr. */
export type FavoritesAnswer = Exclude<FavoritesPrivacy, 'off'>;

/**
 * The sync options for one cycle, with the private half wired in.
 *
 * `purpose` is what decides whether the private half is decrypted at all, and
 * it is threaded from the CALLER rather than chosen here. A background cycle
 * passes nothing and the ciphertext rides through opaquely; a cycle the user
 * pressed a button for passes 'user-initiated' and spends the one prompt they
 * asked for. Hardcoding either here is the `fetchEncryptedMnemonic` mistake —
 * one level up, silently overriding every caller.
 *
 * `answer` is what the user just pressed, never "the user pressed something": a
 * press on Private must not run under the setting of the moment, Public.
 */
function cycleOptionsFor(
  identity: NostrIdentity,
  purpose?: DecryptPurpose,
  answer?: FavoritesAnswer,
  confirmRemoval?: number,
): SyncOptions {
  // This runs when the QUEUE reaches the cycle. A read that was ahead of it can
  // have put the list's own mode over the setting since the press, so the answer
  // comes with the press, and is recorded again here.
  if (answer && favoritesMode(identity.npub) !== answer) setFavoritesMode(identity.npub, answer);
  const mode = answer ?? favoritesMode(identity.npub);
  return {
    ...syncOptionsFor(identity),
    // Only `syncFavoritesNow` passes this, from the "Remove them" button of the
    // "This removes N of your M favorites" notice. A heart toggle never does.
    confirmRemoval,
    // A null mode never reaches a publish — `requestFavoritesSync` returns
    // before that — so treating it as 'public' here only affects the paths that
    // have already established one.
    mode: mode ?? 'public',
    settingNow: () => settingNow(identity.npub),
    // Only a real answer may state or change the list's `visibility`. Every
    // background cycle and every heart toggle leaves this false, which is what
    // stops one app's standing setting overruling the app the user last
    // answered in — and stops a legacy list being stamped with a mode nobody
    // picked. See `effectiveListMode`.
    userChose: !!answer,
    localCleared: storage.favCleared.get(identity.npub),
    // IN PRIVATE MODE THE DECRYPT IS NOT OPTIONAL, AND THE DEFAULT MUST NOT BE
    // "don't spend a prompt".
    //
    // This shipped as a bare `purpose`, which is undefined on every background
    // cycle — so `syncFavorites` read with `decryptPrivate: false`, got
    // `privateUnreadable`, and the planner correctly refused to write over a
    // blob it could not read. The FIRST private publish worked (an empty
    // `content` needs no decrypt) and every one after it silently refused. The
    // symptom is the worst kind: hearts fill, nothing propagates, and the only
    // sign is a console warn.
    //
    // A public-mode cycle does not decrypt HERE: it carries `content` verbatim.
    // Only one that would add an entry opens the half, to learn whether another
    // app keeps that entry private there. See `splitTheirs` in `syncFavorites`.
    //
    // 'unattended' rather than 'user-initiated' because a heart toggle is not a
    // request to decrypt: on Amber this refuses, parks the ciphertext, and
    // surfaces the notice with its "unlock" button. That is the intended
    // degradation, not a failure to work around here.
    purpose: purpose ?? (mode === 'private' ? 'unattended' : undefined),
  };
}

/**
 * One favorites read-merge-publish cycle at a time.
 *
 * Hydration and a heart-toggle publish are the SAME cycle as far as the relays
 * are concerned: both read the list, merge a delta over what came back, and
 * replace the whole event. Run two concurrently and they merge against the same
 * `latest`, so whichever publishes second silently overwrites the first's
 * changes with a `next` computed before they existed — the multi-writer clobber
 * this feature exists to prevent, committed against ourselves.
 *
 * It became reachable when `<FavoritesSyncNotice>` grew a retry button: that
 * fires a hydrate while a debounced publish is already pending. The hydrator's
 * own npub-keyed guard doesn't cover it, because that guard dedupes *identical*
 * work and these are two different jobs.
 *
 * So: serialized, not deduped — a publish queues behind a hydrate rather than
 * joining it. `chain` swallows failures so one rejected cycle can't wedge every
 * later one, the same shape as the settle chain in lib/v4v/streaming.ts.
 */
let chain: Promise<unknown> = Promise.resolve();

export function serializeFavoritesCycle<T>(fn: () => Promise<T>): Promise<T> {
  const next = chain.then(fn, fn);
  chain = next.catch(() => {});
  return next;
}

// Collapses rapid heart-toggles into one cycle, and so one signing prompt. The
// getters in SyncOptions are re-read at fire time, so a burst publishes once
// with the final set.
const scheduleFavoritesPublish = createScheduledPublish('favorites');

/**
 * Debounced read-merge-publish. Signed out, favorites stay local — no-op.
 *
 * THIS IS THE ONE FUNNEL every heart goes through, which is why the two gates
 * below live here rather than in `components/fav-heart.tsx`. There are five
 * hearts across thirteen render sites; a check placed at the toggle is five
 * places to forget, and forgetting one means a favorite published into a half
 * the user was never asked about.
 *
 *   'off'  — this device only. Nothing is read, nothing is published, and the
 *            entries already on the relay are left exactly where they are. We
 *            do not delete on someone's behalf; `withdrawThisDevice` is the
 *            explicit way to take them down.
 *   null   — never chosen. The favorite has ALREADY been applied to the store
 *            by the time we get here, so the heart is filled and the question
 *            comes after: ask, and publish nothing until it is answered.
 *            Publishing publicly and then asking "public or private?" is
 *            backwards, and it is not undoable once a relay has the bytes.
 *
 * `onPromptNeeded` is injected rather than reached for, so this module keeps
 * knowing nothing about React.
 */
let promptForMode: (() => void) | null = null;

/** Register the surface that asks the never-chosen question. */
export function onFavoritesModeNeeded(fn: (() => void) | null) {
  promptForMode = fn;
}

export function requestFavoritesSync(identity: NostrIdentity | null | undefined) {
  if (!identity) return;
  const mode = favoritesMode(identity.npub);
  if (mode === 'off') return;
  if (!mode) {
    // Suppressed while a read is still in flight: `seedFavoritesMode` runs off
    // that read and settles this for every account that already has a list, so
    // asking first would put the question to people who never needed it. The
    // hydrator re-arms this cycle on its way out, or its notice asks
    // (`mayAddUnasked`): the question itself never opens on a page load.
    const status = useApp.getState().favoritesSync;
    if (status === 'loading' || status === 'idle') return;
    promptForMode?.();
    return;
  }
  markHeldPrivate(identity.npub); // now, not in the debounced cycle: the page can close first
  scheduleFavoritesPublish(() =>
    serializeFavoritesCycle(() => syncFavorites(cycleOptionsFor(identity))),
  );
}

/**
 * Immediate read-merge-publish, for callers that must await the result.
 *
 * `purpose` is how a user-initiated retry differs from a background cycle: pass
 * 'user-initiated' and the private half is decrypted, spending exactly one
 * signer prompt, which is the route in for an Amber user whose cold start
 * deliberately never asks.
 */
export function syncFavoritesNow(
  identity: NostrIdentity,
  purpose?: DecryptPurpose,
  confirmRemoval?: number,
) {
  return serializeFavoritesCycle(async () => (askedFirst(identity)
    ? null : syncFavorites(cycleOptionsFor(identity, purpose, undefined, confirmRemoval))));
}

/** A NULL MODE PUBLISHES NOTHING, also after a press on a notice: "public or private?"
 *  comes first. "unlock" can open a list that has both halves and no stated mode. */
function askedFirst(identity: NostrIdentity): boolean {
  if (favoritesMode(identity.npub)) return false;
  promptForMode?.();
  return true;
}

/** The publish half of "restore them": see `restorePrivateFavorites`. */
export function syncPrivateRestore(identity: NostrIdentity) {
  return serializeFavoritesCycle(() =>
    syncFavorites({ ...cycleOptionsFor(identity, 'user-initiated'), restorePrivate: true }),
  );
}

/** "add as public": the answer to `'private-unknown'`, for the entries that the notice counted. */
export function addAsPublic(identity: NostrIdentity, named: string[]) {
  return serializeFavoritesCycle(async () => (askedFirst(identity)
    ? null : syncFavorites({ ...cycleOptionsFor(identity), answeredPublic: named })));
}

/**
 * What one cycle a person pressed a button for actually did.
 *
 * `syncFavorites` answers `null` for TWO different things: a REFUSAL (a
 * degraded read, 'mass-removal', 'private-unreadable', a publish that reached
 * no relay …) and "nothing to say", where the relay already holds these exact
 * bytes and the baseline is recorded. A caller that tells a person what
 * happened cannot read one null as both. The privacy dialog read it as neither
 * and closed as though the move were done while the entries sat where they
 * were (full-code review 2026-11-19, finding 14); reading every null as a
 * refusal instead reports a failure for a list that needed no publish.
 *
 * The two callbacks tell them apart: every return path of `syncFavorites`
 * calls exactly one of them, or neither when it refuses before reading (the
 * 'off' guard). "Unchanged" is a CLAIM, so only `onSynced` may make it; a null
 * nothing explains is a refusal with no reason.
 */
export type FavoritesCycleOutcome =
  | { kind: 'published'; note: PublishedNote }
  | { kind: 'unchanged' }
  | { kind: 'refused'; reason: PublishReason | null };

async function observeCycle(
  opts: SyncOptions,
  run: (o: SyncOptions) => Promise<PublishedNote | null>,
): Promise<FavoritesCycleOutcome> {
  let synced = false;
  let refused: PublishReason | null | undefined;
  const note = await run({
    ...opts,
    onSynced: (baseline) => { synced = true; opts.onSynced(baseline); },
    // A bunker still reconnecting is the calm 'private-withheld' on the notice;
    // to a surface that reports this cycle's result it is still "could not
    // open the private half", which is what its copy already says.
    onDegraded: (reason, removal) => {
      refused = reason === 'private-withheld' ? 'private-unreadable' : reason;
      opts.onDegraded?.(reason, removal);
    },
  });
  if (note) return { kind: 'published', note };
  if (synced && refused === undefined) return { kind: 'unchanged' };
  return { kind: 'refused', reason: refused ?? null };
}

/**
 * `syncFavoritesNow`, answering what the cycle DID rather than a bare
 * `PublishedNote | null` — for a surface that tells the person the result.
 */
export function syncFavoritesNowDetailed(
  identity: NostrIdentity,
  purpose?: DecryptPurpose,
  answer?: FavoritesAnswer,
): Promise<FavoritesCycleOutcome> {
  return serializeFavoritesCycle(() =>
    observeCycle(cycleOptionsFor(identity, purpose, answer), syncFavorites),
  );
}

/**
 * "move them into my public list": the answer "Public" for the entries that the
 * confirmation named, `named` as claims, and for no other.
 *
 * The setting must still be what it was at the press. The privacy control stays
 * usable while this waits in the queue, and a later answer there wins.
 */
export function movePrivateToPublic(identity: NostrIdentity, named: string[]): Promise<FavoritesCycleOutcome> {
  const before = favoritesMode(identity.npub);
  return serializeFavoritesCycle(async () => {
    if (before === 'off' || settingNow(identity.npub) !== before) return { kind: 'refused', reason: null };
    return observeCycle({ ...cycleOptionsFor(identity, 'user-initiated', 'public'), covers: named }, syncFavorites);
  });
}

/**
 * Take this device's entries off the relays, then stop syncing.
 *
 * Always user-initiated — it is reached from a confirmation the user read — so
 * it decrypts the private half and can therefore remove entries from both. It
 * refuses on an untrustworthy read like every other cycle: "remove my entries"
 * is not a licence to publish over a list we could not see.
 *
 * Answers a `FavoritesCycleOutcome`, or 'nothing-there': the relays hold none of
 * the entries this device claims, which is a success for the person asking. A
 * bare 'unchanged' does not say that much, see below. Or 'rows-gone': this device
 * lost its own copy of the entries, so nothing ran. The next page load reads them
 * back from the list.
 */
export function withdrawThisDevice(
  identity: NostrIdentity,
): Promise<FavoritesCycleOutcome | { kind: 'nothing-there' | 'rows-gone' }> {
  withdrawing.add(identity.npub);
  return serializeFavoritesCycle(async () => {
    // Read BEFORE the cycle, which records a new one. An empty answer proves
    // nothing: `trustedBaseline` drops the claims of a device that caches no
    // favorites, and the cycle then finds nothing to remove.
    const claimed = baselineSawList(trustedBaseline(identity.npub));
    // With the claims dropped, only the marks are left. Taking off those alone
    // would report a part of the entries as all of them. And no cycle at all: it
    // would store its own empty claims over the ones on the disk, and those are
    // what the dialog offers the removal for.
    if (!claimed && baselineSawList(storage.favBaseline.get(identity.npub))) return { kind: 'rows-gone' as const };
    const out = await observeCycle(cycleOptionsFor(identity, 'user-initiated'), withdrawFavorites);
    // A list in hand that names none of our claims: another app took them off,
    // so the user has what the press asked for. NO list, or one relay's word
    // for it, never gets here: the planner refuses both on a device that saw
    // the list, because the entries can still be on a relay that did not answer.
    return out.kind === 'unchanged' && claimed ? { kind: 'nothing-there' as const } : out;
  }).finally(() => withdrawing.delete(identity.npub));
}
