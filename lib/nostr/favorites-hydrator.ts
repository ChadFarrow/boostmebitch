'use client';

// Reconcile this device's local favorites with the SHARED cross-app kind:10333
// list on Nostr. Extracted from `components/nostr-auth.tsx` so the
// circuit-breaker probe-first pattern is reusable and the auth component stays
// focused on UI concerns.
//
// The list is shared with other podcast apps — see the spec at
// github.com/ChadFarrow/PC20-Nostr/blob/main/pc20-favorites.md — and it is ONE
// replaceable event, so four rules run through everything here:
//
//   1. A degraded read is never treated as data. It means "we couldn't ask",
//      not "the list is empty", and acting on it destroys favorites this device
//      never saw. Under wholesale replacement that is the most expensive
//      mistake the format allows: one bad read, republished, is the whole list.
//   2. What we can't render, we still carry. Interpretation is lossy on
//      purpose — identifiers and tags from apps we don't know about survive
//      untouched because the merge never looks inside them.
//   3. A degraded read is announced. Rule 1 keeps the data safe and says
//      nothing, which on a device with no cache is a blank list that reads as
//      "your favorites are gone" — see `favoritesSync` in lib/store.ts.
//   4. The merge runs EXACTLY ONCE per cycle. The previous version merged here
//      and again inside the publish planner, and the two drifted; the planner
//      now takes the already-merged list, so the store and the wire cannot
//      disagree about what this device is asserting.

import { useApp } from '@/lib/store';
import { IS_ALPHA } from '@/lib/beta';
import { storage } from '@/lib/storage';
import {
  piMaybeUp,
  resolveEpisodeByGuid,
  resolvePodcastByGuid,
  warmEpisodeCache,
  warmPodcastCache,
} from '@/lib/podcast-meta';
import type { Episode, FavoriteEpisode, FavoritePodcast, Podcast } from '@/lib/types';
import {
  EMPTY_BASELINE,
  EMPTY_LOCAL,
  EMPTY_PARSED,
  baselineFrom,
  baselineHalf,
  claimedByBaseline,
  favoritesReadRetryable,
  baselineSawList,
  itemId,
  knownPrivate,
  namedBy,
  showId,
  type ListHalf,
  fetchFavoritesList,
  overOwn,
  ownWordOnly,
  resendList,
  groupLocalFavorites,
  looksLikeFeedGuid,
  type FavoritesPrivacy,
  mayAddUnasked,
  mayAdoptRefusedRead,
  mergeFavoritesList,
  missingPrivateEntries,
  plaintextBytes,
  encodePrivateFavorites,
  PRIVATE_PLAINTEXT_WARN,
  partitionList,
  planFavoritesPublish,
  splitKnownPrivate,
  namesIn,
  splitTheirs,
  newlyPublic,
  withPaintedPrivate,
  publishFavoritesTags,
  tagsFromList,
  type ParsedList,
  type ListFeed,
  type ListItem,
  type PartitionedList,
} from './favorites';
import {
  entriesOf,
  favoritesMode,
  localFavoriteEntries,
  localFavoriteList,
  requestFavoritesSync,
  seedFavoritesMode,
  serializeFavoritesCycle,
  favoritesBaseline,
  storeFavoritesBaseline,
  syncPrivateRestore,
  onFavoritesSignerAbsent,
  agreedBefore,
  trustedBaseline,
  recordFavoritesBaseline,
  listDecryptOnLoadOk,
  favoritesPlainCache,
} from './favorites-sync';
import { getErrorMessage, mapLimit } from '@/lib/util';
import { closedService, itemOnClosedHost, mergeResolvedRow } from '@/lib/moved-feeds';
import { bringOwnUpToDate } from './own-list';
import { resolvePublishRelays } from './relays';
import { isBunkerActive, subscribeSigner, type DecryptPurpose } from './signer';
import type { NostrIdentity } from './auth';

/** A resolved show as a favorite. Exported for the OPML import, which adds
 *  shows it found by feed address — one builder, so the two cannot drift. */
export function favoriteFromPodcast(p: Podcast): FavoritePodcast | null {
  if (!p?.podcastGuid) return null;
  return {
    id: p.id,
    podcastGuid: p.podcastGuid,
    title: p.title,
    author: p.author,
    image: p.image,
    artwork: p.artwork,
    url: p.url,
    // What the FEED declared, as Podcast Index reports it — never a default and
    // never this app's own category for the show.
    medium: p.medium,
    addedAt: Date.now(),
  };
}

async function resolveGuidToFavorite(guid: string): Promise<FavoritePodcast | null> {
  const podcast = await resolvePodcastByGuid(guid);
  return podcast ? favoriteFromPodcast(podcast) : null;
}

/** A resolved item as a favorite. Exported for `<MovedOffer>`, which writes the
 *  new album's tracks on a REPLACE — one builder, so the two cannot drift. */
export function favoriteFromEpisode(ep: Episode, feedGuid: string): FavoriteEpisode | null {
  if (!ep?.guid) return null;
  return {
    itemGuid: ep.guid,
    feedGuid: ep.podcastGuid || feedGuid,
    feedId: ep.feedId,
    title: ep.title,
    podcastTitle: ep.feedTitle,
    image: ep.image || ep.feedImage,
    enclosureUrl: ep.enclosureUrl,
    datePublished: ep.datePublished,
    addedAt: Date.now(),
  };
}

/**
 * Resolve a list of unknown identifiers through PI, probe-first-then-batch.
 *
 * The probe is sequential and deliberate: if PI is dead (or the breaker already
 * tripped earlier this session) the remaining N−1 are skipped rather than
 * opening ~99 parallel sockets that are all going to fail. A returning user
 * with a 100-entry list would otherwise hammer a broken endpoint on every
 * reload, which StrictMode and Fast Refresh amplify into thousands.
 */
// Concurrency ceiling for the batch below. NOT about our own server — it is
// about the BROWSER's connection pool.
//
// A browser allows ~6 concurrent connections per host. `Promise.all` over a
// 100-entry favorites list issues 100 fetches at once, so the other 94 sit in
// the pool queue — and so does anything the USER asks for next, because it
// joins the same queue behind them. Measured on Regular 3G: clicking a show
// sat on "loading episodes…" while ~100 by-guid calls drained, with the server
// answering the feed request in 241ms once it finally arrived. On a fast link
// the queue clears instantly and the starvation is invisible, which is why this
// only ever shows up on a slow connection — i.e. for the users it hurts most.
//
// Six leaves headroom in the pool for a navigation to overtake the burst.
// Hydration is background work; the thing the user just clicked is not.
const HYDRATE_CONCURRENCY = 6;

/** Map with a bounded number of in-flight promises, preserving input order. */

async function resolveBatch<T, R>(
  pending: T[],
  resolve: (item: T) => Promise<R | null>,
): Promise<(R | null)[]> {
  if (pending.length === 0) return [];
  const first = await resolve(pending[0]);
  const remaining = piMaybeUp() ? pending.slice(1) : [];
  const rest = await mapLimit(remaining, HYDRATE_CONCURRENCY, resolve);
  return [first, ...rest];
}

let inFlight: { npub: string; promise: Promise<void>; shows: Promise<void> } | null = null;

/**
 * The SHOW half of the hydration running for `npub` right now, or null.
 * READ-ONLY: it starts nothing, unlike `hydrateFavorites`, which starts a cycle
 * when none runs. It settles once the store holds the shows this cycle
 * resolved (`setFavorites(mergedShows)` in `runHydrate`, or the paint when no
 * show needed resolving), and on EVERY other way the cycle ends — 'off', a
 * degraded read, a planner refusal, a throw — so a reader is never stranded.
 * It never rejects.
 *
 * For `<NewCheckOnOpen>`, which must not run the New checks on a library this
 * cycle is still widening. `favoritesSync` turns 'ok' as soon as the relay read
 * is merged, BEFORE Podcast Index resolves the shows this device had not cached
 * (`warmPodcastCache` + `resolveBatch` below, one request per 100 guids, in
 * series). A check in that gap asked about the cached shows only and stamped
 * `checkedAt`, so the shows that resolved a second later waited out the whole
 * 15-minute throttle (measured in `e2e:newopen` section 9).
 *
 * NOT THE WHOLE CYCLE. The saved TRACKS resolve after the shows — a batch, then
 * one request per item it did not answer, six at a time — and neither New pass
 * reads a track. Waiting for the whole cycle held the app's check behind that
 * half, so on a signed-in load it did not check by itself, and a tap on New,
 * whose own check waits for 'ok' only, ran it (Chad, 2026-12-05: "when I
 * clicked on the new tab, it looks like it launched right then").
 * `e2e:newopen` section 9 holds the tracks through the pass.
 */
export function favoritesShowsResolved(npub: string): Promise<void> | null {
  return inFlight?.npub === npub ? inFlight.shows : null;
}

// The one pending "read it again when the signer is back". One at a time: a
// second read that also found the signer away replaces the first's.
let favoritesSignerReturnStop: (() => void) | null = null;

/**
 * Read the list again by itself once the session's bunker installs — the
 * favorites twin of `openWhenSignerReturns` in ./mutes-hydrator.
 *
 * The read runs once per page load, and on an iPhone the bunker can install
 * after it (a Clave that answered after `LIST_SIGNER_WAIT_MS`, a restore revived
 * later). The decrypt was already allowed (`listDecryptOnLoadOk`, or there would
 * be no `signerAbsent`), so the second read spends nothing new. Driven by the
 * signer's own event, never a timer; it re-checks the account and the status
 * when it fires, so a sign-out, a switch or a press that opened the half make
 * it do nothing. A publish that holds a new favorite for the same reason
 * (`'private-unknown'`) arms it too.
 */
function openFavoritesWhenSignerReturns(identity: NostrIdentity): void {
  favoritesSignerReturnStop?.();
  const fire = () => {
    if (!isBunkerActive()) return;
    stop();
    // The cycle that gave up may still be running — it is, for the call at the
    // end of this function. `hydrateFavorites` would hand that cycle's promise
    // back and read nothing, so wait for it to end, then read again.
    const pending = inFlight?.npub === identity.npub ? inFlight.promise : Promise.resolve();
    void pending.catch(() => {}).then(() => {
      const { identity: now, favoritesSync, favoritesSyncReason } = useApp.getState();
      if (now?.pubkey !== identity.pubkey || favoritesSync !== 'degraded'
        || (favoritesSyncReason !== 'private-withheld' && favoritesSyncReason !== 'private-unknown')) return;
      return hydrateFavorites(identity);
    }).catch(() => { /* it reports its own state */ });
  };
  const unsubscribe = subscribeSigner(fire);
  const stop = () => {
    unsubscribe();
    if (favoritesSignerReturnStop === stop) favoritesSignerReturnStop = null;
  };
  favoritesSignerReturnStop = stop;
  // It may have installed between the read giving up and this line.
  fire();
}
onFavoritesSignerAbsent(openFavoritesWhenSignerReturns);

/**
 * Hydrate favorites for `identity`, deduped per npub and serialized against any
 * other favorites cycle.
 */
/**
 * `purpose` is how an explicit retry differs from a page load.
 *
 * The default read is 'unattended' and must stay that way — this runs on every
 * load, and Amber's approval sheet shows the PLAINTEXT. But a signer that
 * refuses an unattended decrypt then leaves the private half unpainted with no
 * way to repaint it: `<FavoritesSyncNotice>`'s "unlock" published under a
 * user-initiated decrypt and never came back here, so the entries it unlocked
 * stayed off the screen while the notice explaining their absence disappeared.
 * Passing 'user-initiated' spends exactly one prompt, under a control the user
 * pressed, and paints.
 *
 * `confirmRemoval` is the count the user approved in the "missing from your
 * list on Nostr" question (`'private-missing'`): this pass may then adopt that
 * removal, and paint a library without those entries. See
 * `removePrivateFavoritesHere`.
 */
export function hydrateFavorites(
  identity: NostrIdentity,
  purpose: DecryptPurpose = 'unattended',
  confirmRemoval?: number,
): Promise<void> {
  if (inFlight?.npub === identity.npub) {
    // An answer must not be folded into a pass that started before it was
    // given: that pass never heard it, and would ask the same question again.
    if (confirmRemoval === undefined) return inFlight.promise;
    return inFlight.promise.catch(() => {}).then(() => hydrateFavorites(identity, purpose, confirmRemoval));
  }
  let showsResolved = () => {};
  const shows = new Promise<void>((resolve) => { showsResolved = resolve; });
  const promise = serializeFavoritesCycle(() => runHydrate(identity, purpose, showsResolved, confirmRemoval))
    .finally(() => {
      // Every exit ends the wait, the early returns and a throw included.
      showsResolved();
      if (inFlight?.npub === identity.npub) inFlight = null;
    });
  inFlight = { npub: identity.npub, promise, shows };
  return promise;
}

/** Is this account set to "Not on Nostr"? Then the status says so too. */
function stoppedSyncing(npub: string): boolean {
  if (favoritesMode(npub) !== 'off') return false;
  useApp.getState().setFavoritesSync('off');
  return true;
}

/** `onShowsResolved`: see `favoritesShowsResolved`. */
async function runHydrate(
  identity: NostrIdentity,
  purpose: DecryptPurpose = 'unattended',
  onShowsResolved: () => void = () => {},
  confirmRemoval?: number,
): Promise<void> {
  const {
    setFavorites, setFavoriteEpisodes, setFavoritesSync, setFavoritesPrivateHalf, setFavoritesPrivateBytes,
  } = useApp.getState();
  const cached = storage.favorites.get(identity.npub);
  const cachedEpisodes = storage.favoriteEpisodes.get(identity.npub);
  const relays = resolvePublishRelays(identity);

  // 'off' is this device only: no read, no publish, and nothing on a relay is
  // touched. Returning BEFORE the query is the point — a read here would be
  // harmless but the status it sets would not, and an 'ok' on a list we have
  // stopped syncing invites the next surface to believe it.
  //
  // What is already on the relay stays there. We do not delete on someone's
  // behalf from a settings change; `withdrawThisDevice` is the explicit route,
  // and the dialog that offers it says what happens either way.
  //
  // 'off' rather than 'idle': both mean "no read happened", but a surface
  // waiting on 'idle' is waiting for something that will never start, and
  // <FavoritesPage> renders that as "loading your favorites…" with nothing
  // behind it.
  if (stoppedSyncing(identity.npub)) return;

  setFavoritesSync('loading');

  // The read, and only the read, decides the status. A throw anywhere in here
  // means we never got an answer we could trust, and the caller in nostr-auth
  // swallows it (`.catch(() => {})`) — without this the status would sit on
  // 'loading' forever and the notice would never appear.
  // Hoisted so the degraded branch below can tell "we asked and it did not
  // open" from "we chose not to ask" — the planner cannot, see there.
  const decryptPrivate = purpose === 'user-initiated' || listDecryptOnLoadOk(identity.npub);
  // Set when the half stayed shut only because the session's bunker had not
  // answered yet (`waitForListSigner`). Nothing was asked and nothing failed,
  // so it is reported as withheld, and read again when the signer is back —
  // see `openFavoritesWhenSignerReturns`.
  let signerAbsent = false;
  // Set when this app chose not to ask (Amber, unattended) — the same calm
  // state as `signerAbsent`, never "couldn't open".
  let withheld = false;
  let read: Awaited<ReturnType<typeof fetchFavoritesList>>;
  try {
    // DO NOT SPEND A SIGNER PROMPT HERE. This runs on every page load and on
    // every sign-in, and a decrypt approval sheet on a cold start is something
    // nobody asked for — Amber's shows the PLAINTEXT, and on a Pixel 6 it was
    // measured returning the user to the launcher, so the request never
    // resolved and the prompt came straight back. The ciphertext rides through
    // opaquely instead, the local cache still renders, and the retry on
    // <FavoritesSyncNotice> is the user's explicit way in.
    //
    // Since 2026-12-06 that holds for Amber only: a NIP-46 bunker decrypts here
    // by default (`listDecryptOnLoadOk`; Chad: the user sets permissions in
    // the signer), and `plainCache` keeps it to one request per new version of
    // the list.
    //
    // **The feature flag governs CHOOSING private, never READING it, and
    // conflating the two is a total block with no way out.** With
    // `privateFavoritesEnabled()` in this condition, an account already in
    // private mode — set on another device, arriving through
    // `applySyncedSettings`, or seeded off an opaque `content` — hydrates with
    // `privateUnreadable: true` on every load, which makes `wantsPrivateWrite`
    // true, which returns 'private-unreadable', which returns before the paint.
    // `favoritesSync` then sits on 'degraded' forever and <FavoritesSyncNotice>'s
    // retry cannot help, because it re-enters this same gated path. The list is
    // on the relays, readable, and no screen in the app can show it.
    //
    // It also poisons `seedFavoritesMode`: never attempting the decrypt makes
    // `privateUnreadable` true for ANY non-empty `content`, so a third app's
    // field seeds mode 'private' on a build that cannot use one. The flag stays
    // where it belongs — on the two `gated` checks in <FavoritesPrivacy*>, which
    // is what stops a NEW private half being created.
    read = await fetchFavoritesList(identity.pubkey, relays, {
      // A user-initiated pass may always decrypt: the prompt is the thing the
      // user just pressed. An unattended one asks only when it can do so
      // without a sheet.
      decryptPrivate,
      purpose,
      // This device's copy of a private half it already opened: an unchanged
      // list asks the signer nothing (Chad, 2026-12-06).
      plainCache: favoritesPlainCache(identity.npub),
      onSignerAbsent: () => { signerAbsent = true; },
      onWithheld: () => { withheld = true; },
    });
  } catch (e) {
    setFavoritesSync('degraded');
    throw e;
  }

  // The signer can hold the read for 30 s (a remote signer waiting for a tap).
  // The store below is one account's, so after a sign-out or a switch this read
  // is nobody's: painted, it would put this account's list into the other one's.
  if (useApp.getState().identity?.npub !== identity.npub) return;
  // "Not on Nostr" was pressed while it ran. That starts no cycle of its own, so
  // going on here would put the list's mode back and keep the app syncing.
  if (stoppedSyncing(identity.npub)) return;

  if (!read.trustworthy) {
    // Nothing answered. Keep whatever is on screen and publish nothing — the
    // next toggle or page load retries. Silently adopting the empty result here
    // is how a relay wobble turns into a wiped favorites list.
    setFavoritesSync('degraded');
    console.warn('[favorites] relay read was degraded — keeping local favorites as-is');
    return;
  }
  if (read.exists) agreedBefore(identity.npub, read.own.alone, read, false);
  // Before each refusal below, and with no measure of what is gone: that relay is a copy of the
  // others, and its own job makes it so each hour. A list that was removed or made shorter where
  // nothing writes to it (the main site, another app) must not stay readable there.
  bringOwnUpToDate(read.own, read.event);

  // Does this account carry an encrypted half at all — the free half of the
  // question, answered here because this is the one trustworthy read of the
  // cycle and `content` arrives with it whether or not anything decrypted it.
  // It costs no signer prompt, which is what lets /favorites hide the repair
  // tool from the accounts that will never need it.
  //
  // Set only past the `trustworthy` return above. A degraded read leaves it
  // 'unknown', and the tool stays reachable on that state — see the field.
  setFavoritesPrivateHalf(read.content !== '' || read.privateUnreadable ? 'present' : 'none');
  // How large the private half is, for the size warning in the privacy control
  // (PRIVATE_PLAINTEXT_WARN). Only when it opened: a half we could not read
  // has no size we know, and the last answer stands.
  if (!read.privateUnreadable) {
    setFavoritesPrivateBytes(read.privateTags.some((t) => t[0] === 'i')
      ? plaintextBytes(encodePrivateFavorites(read.privateTags))
      : 0);
  }

  // An account that already HAS a list is never asked which half it wants — the
  // wire already says. Seeding here, off the one trustworthy read of the cycle,
  // is what keeps the first-favorite prompt aimed at people whose first
  // favorite it really is. A wire with nothing on it at all now records
  // 'public' rather than nothing (PC20-Nostr#47) — so a brand-new account gets
  // no prompt either, and the prompt is left to the states that genuinely
  // cannot be answered from the bytes.
  //
  // **`?? 'public'` is a FALLBACK, not an answer, and it withholds.** A null
  // from `seedFavoritesMode` on a wire holding both halves is deliberate — the
  // account's own private entries may sit beside a public tag, and no device can
  // tell from the wire alone which half is its own. Flattening to 'public' then
  // filters the private half through `claimedByBaseline`, which on a device with
  // no private claims drops every one of them, and the cycle still reports 'ok'.
  // The user sees a shorter library and no explanation. So the fallback stays
  // (there is nothing better to render from) but it is ANNOUNCED.
  const seeded = seedFavoritesMode(identity.npub, read);
  const recorded = favoritesMode(identity.npub);
  const modeAmbiguous = !seeded && !recorded
    && read.tags.some((t) => t[0] === 'i')
    && (read.privateUnreadable || read.privateTags.some((t) => t[0] === 'i'));
  const mode = seeded ?? recorded ?? 'public';
  // Before the status turns 'ok' below: the move of a device-only playlist waits for both.
  const mayAdd = (under: FavoritesPrivacy | null) => mayAddUnasked({ exists: read.exists, tags: read.tags, mode: under });
  const settled = favoritesMode(identity.npub);
  useApp.getState().setFavoritesMayAdd(mayAdd(settled) ? settled : null);

  // First sign-in on a device that already has local favorites: adopt them and
  // push them up. This is why nostr-auth must clear favorites on an account
  // switch — otherwise account A's list gets published under account B's key.
  //
  // ONE local list, split by the mode: everything this device holds goes into
  // one half, and the other is still read, merged and carried so another app's
  // entries — or our own, mid-switch — survive.
  //
  // But in a public list, never what this device knows as private: this plan
  // schedules the publish. See `splitKnownPrivate`.
  //
  // Nor what another writer keeps in the encrypted half: the paint below gives it
  // the `carried` mark. See `splitTheirs`.
  const held = groupLocalFavorites(localFavoriteEntries());
  // Same guard the publish path uses. Read directly and this function becomes
  // the one place that still believes a baseline no other caller does.
  const baseline = trustedBaseline(identity.npub);
  const all = mode === 'private' ? held : splitTheirs(held, read.privateList, baseline, read.tags).ours;
  const split = splitKnownPrivate(all, baseline, read.tags);
  const local = mode === 'private' ? EMPTY_LOCAL : split.open;
  const privateLocal = mode === 'private' ? all : split.hidden;
  // The user answered "remove them here" to the 'private-missing' question, for
  // at least as many entries as are missing now. That answers for THOSE
  // entries only: the planner gets the count (`removalConfirmed`), never
  // `emptyIsIntentional`, so a public removal in the same pass that the user
  // did not see still gets its own question; and the empty-cache guard below
  // is excused only when the planner did not refuse.
  const missingNow = missingPrivateEntries({
    readTags: read.tags,
    readPrivateTags: read.privateTags,
    privateUnreadable: read.privateUnreadable || !read.exists,
    previousBaseline: baseline,
    held: all,
    mode,
  });
  const removalAnswered = mode === 'private' && confirmRemoval !== undefined && missingNow > 0 && missingNow <= confirmRemoval;
  const deliberatelyEmpty = storage.favCleared.get(identity.npub);
  const merged = mergeFavoritesList({
    read: read.list,
    local,
    baseline: baselineHalf(baseline, 'public'),
  });
  // Null, not an empty merge, when we could not read it: "carry these bytes"
  // and "there is nothing there" are different claims and only one is safe to
  // paint from.
  const privateMerged: ParsedList | null = read.privateUnreadable
    ? null
    : mergeFavoritesList({
      read: read.privateList ?? EMPTY_PARSED,
      local: privateLocal,
      baseline: baselineHalf(baseline, 'private'),
    });

  // PLAN BEFORE PAINTING, because `setFavorites` writes THROUGH to localStorage
  // and this device's cache is an INPUT to the next hydrate, not a copy of the
  // output. `cached[feed.feedGuid]` below is the only thing that tells a real
  // album favorite from a group opened purely to place a track — the wire cannot
  // restate that — so painting an empty merge doesn't blank a screen, it
  // destroys the one record that keeps those rows recoverable, and the next load
  // reads every one of them as placement-only. Forever.
  //
  // `planFavoritesPublish` already knows the shape that must never be believed;
  // it was simply consulted too late and too narrowly. Two things were wrong:
  // it ran AFTER the store had been replaced, and only `plan.publish` was read,
  // so `wholesale-delete` fell through to the `else` and called `onSynced` with
  // `baselineFrom(local)` — an EMPTY baseline recorded as agreement, plus an
  // 'ok' status, for a list the planner had just refused to write. That is
  // exactly what CLAUDE.md forbids: the next cycle then diffs against "we
  // published nothing" and quietly agrees with the emptiness.
  const plan = planFavoritesPublish({
    merged,
    readTags: read.tags,
    exists: read.exists,
    trustworthy: true, // the untrustworthy case returned above
    local,
    mode,
    privateMerged,
    readPrivateTags: read.privateTags,
    readContent: read.content,
    privateUnreadable: read.privateUnreadable,
    privateLocal,
    // What this device HOLDS, before the mode split, and NOT optional here.
    // This path records `plan.baseline` on 'unchanged' and 'nothing-to-create',
    // so without it a claim on an entry we still hold retires on every page
    // load — the same defect the publish path guards, arriving through the door
    // nothing watches. Spec vector 31.
    held: all,
    // A reload lands here with the removal still unpublished, so the hydrator
    // has to honour the same intent the publish path does — otherwise it
    // re-adopts everything off the relay and the user's delete is undone
    // before the debounce that would have carried it ever fires.
    emptyIsIntentional: deliberatelyEmpty,
    previousBaseline: baseline,
    // How many relays said "no list" — the create rule's count. Issue #600.
    absence: { answered: read.answered, asked: relays.length },
    sawList: baselineSawList(storage.favBaseline.get(identity.npub)),
    removalConfirmed: confirmRemoval,
    // The same ceiling the publish path uses, so the plan here and the publish
    // it schedules agree about a remote signer's size limit.
    privateMax: isBunkerActive() ? PRIVATE_PLAINTEXT_WARN : undefined,
  });

  // THE READ FOUND NO LIST, AND TOO FEW RELAYS SAID SO TO BELIEVE IT.
  //
  // The planner answers 'degraded' here only through its create rule
  // (`absenceConfirmed`) — `trustworthy` is passed as true above. It is the
  // same state as an untrustworthy read and gets the same treatment: keep what
  // is on screen, paint nothing, record nothing. On 2026-11-18 this shape — one
  // empty answer while the relays holding the list were not reached — replaced
  // an 81-entry list with the 2 favorites this browser held (issue #600).
  // THE READ FOUND NO LIST, BUT THIS DEVICE SAW ONE — so the read missed it.
  // Same treatment as above, with its own notice: retry only, never "save as
  // new list", and the read retry re-reads on its own (`favoritesReadRetryable`).
  if (plan.reason === 'create-held') {
    setFavoritesSync('degraded', 'create-held');
    console.warn('[favorites] no list on the relays, but this device saw one — not creating it (issue #600)');
    return;
  }

  if (plan.reason === 'degraded') {
    setFavoritesSync('degraded');
    console.warn(
      `[favorites] the read found no list, but only ${read.answered} relay(s) answered — `
      + 'not enough to believe there is none. Keeping local favorites as-is.',
    );
    return;
  }

  // MOST OF THE LIST WOULD LEAVE IT, so nothing is painted and nothing is
  // signed until the user answers. Painting first would write the shrunk list
  // THROUGH to localStorage, and the next cycle would then hold only that —
  // the question would answer itself. `<FavoritesSyncNotice>` asks, with the
  // numbers; its "Keep them" is `keepFavoritesOnRelays`. Issue #600.
  if (plan.reason === 'mass-removal') {
    setFavoritesSync('degraded', 'mass-removal', plan.removal);
    console.warn(
      `[favorites] HOLDING — this device's state would remove ${plan.removal.removed} of the `
      + `${plan.removal.total} entries on the list. Waiting for the user to confirm.`,
    );
    return;
  }

  // "This device holds nothing" is not the same claim as "the user cleared their
  // favorites" — one is an unhydrated store, and the store is rebuilt from
  // scratch on every load while the baseline is read from disk. The planner
  // tests that against the RELAY's tags; the second half here tests it against
  // this device's CACHE, which catches the same mistake when the relay copy is
  // also missing (a narrowed read, another app's delete). Both refuse the same
  // way a degraded read does: keep what is on screen, publish nothing, and
  // record NO baseline — `onSynced` here would make the next cycle agree.
  // THE PRIVATE HALF CAME BACK EMPTY, AND THIS DEVICE STILL HOLDS WHAT IT HAD
  // AGREED WAS IN IT. Painting the merge would delete those favorites from this
  // device as well — and when another writer emptied `content` without carrying
  // it, this device's copy is the only one left. So nothing is painted and
  // nothing is signed until the user answers: "restore them"
  // (`restorePrivateFavorites`) or "remove them here"
  // (`removePrivateFavoritesHere`). See `missingPrivateEntries`.
  if (plan.reason === 'private-missing') {
    setFavoritesSync('degraded', 'private-missing', plan.removal);
    console.warn(
      `[favorites] HOLDING — the list's private half is empty, and this device still holds `
      + `${plan.removal.removed} private favorite(s) it last agreed were in it. Asking before `
      + 'removing them here.',
    );
    return;
  }

  // A private half we could not open is not a private half that is empty, and
  // painting from the public half alone would show the user a list missing
  // everything they chose to hide. Keep what is on screen and say why. The
  // planner has already refused the publish for the same reason; this is the
  // rendering half of the same decision.
  //
  // A PUBLIC list can have such a half too, with entries of this device in it.
  // The planner publishes there (it carries `content`), but the paint would
  // still drop them from this device.
  const hiddenUnread = mode !== 'private' && read.privateUnreadable
    && (split.hidden.groups.length > 0 || split.hidden.loose.length > 0);
  if (plan.reason === 'private-unreadable' || hiddenUnread) {
    // Two states behind one planner answer. With `decryptPrivate` false the
    // half was never asked for — Amber would put the plaintext on its approval
    // sheet uninvited, a bunker on the user's phone would prompt — so nothing
    // is broken and the notice must not say a signer "couldn't". It shipped
    // saying exactly that, and an Amber user read it as an error on every load.
    // A bunker that has not answered yet is the same calm state: nothing was
    // asked, and the half opens by itself when the signer is back.
    setFavoritesSync('degraded', decryptPrivate && !signerAbsent && !withheld ? 'private-unreadable' : 'private-withheld');
    console.warn(
      '[favorites] this list has an encrypted half we could not read — keeping local '
      + 'favorites as-is and carrying the ciphertext untouched',
    );
    if (signerAbsent) openFavoritesWhenSignerReturns(identity);
    return;
  }

  // BOTH halves count here, for the same reason they do in the planner: a mode
  // switch legitimately empties one of them, so a per-half test would refuse
  // the feature it exists to protect.
  //
  // **And for the same reason as the planner, the count is `localFed`, not
  // `nodes.length`.** A merge also CARRIES another writer's entries, which no
  // local state feeds — so one foreign private entry makes the total non-zero
  // while the local list is empty, this refusal is skipped, and an empty store
  // is painted through to localStorage. That destroys `cached[feed.feedGuid]`,
  // the only record separating a real album favorite from a group opened to
  // place a track; every one of those rows reads as placement-only from then
  // on. Fixing the planner alone does NOT fix this — the two guards are
  // independent, and this one runs even when the planner said 'publish'.
  const mergedTotal =
    (merged.localFed ?? merged.nodes.length)
    + (privateMerged ? privateMerged.localFed ?? privateMerged.nodes.length : 0);
  // ANOTHER WRITER'S ENTRIES ARE NOTHING TO PROTECT when the half that has them is
  // open: the paint draws them from there. Counted, a public list with an empty
  // public half refused to paint on a device that holds only such rows.
  const cachedHere = groupLocalFavorites(entriesOf({ favorites: cached, favoriteEpisodes: cachedEpisodes }));
  const cachedOurs = splitTheirs(cachedHere, read.privateList, baseline, read.tags).ours;
  const cacheHasEntries = mode === 'private' || !read.privateList
    ? Object.keys(cached).length > 0 || Object.keys(cachedEpisodes).length > 0
    : cachedOurs.groups.length + cachedOurs.loose.length > 0;
  // `deliberatelyEmpty` excuses BOTH halves of this, for the same reason it
  // excuses the planner's: the user asked. Without it the cache half still
  // fires on the load right after a delete-all, where the cache is empty but
  // some other entry is not.
  //
  // ONE EXCEPTION, AND IT IS ABOUT RENDERING, NOT PUBLISHING. The refusal above
  // is `return`, so it withholds the PAINT as well — and on a device that holds
  // nothing there is nothing for that to protect. This repo builds two deploys,
  // and `localStorage` is per-origin, so the same account arriving at the second
  // one has an empty cache, an empty `local`, `localFed` 0 on both halves, and a
  // merge CARRYING every relay node. The planner is right to refuse the publish;
  // rendering an empty library over 880 entries is not part of that decision.
  //
  // `mayAdoptRefusedRead` is the rule, in the import-free leaf so `check:favsync`
  // holds it. The baseline it asks about is the RAW stored one, never
  // `trustedBaseline` — that has already dropped a claim made over an empty
  // cache, which is precisely the dangerous shape this must keep refusing.
  const rawBaseline = storage.favBaseline.get(identity.npub);
  const carriedNodes = merged.nodes.length + (privateMerged?.nodes.length ?? 0);
  const adoptable = mayAdoptRefusedRead({
    cacheHasEntries,
    baselineClaimsEntries: baselineSawList(rawBaseline),
    carriedNodes,
  });
  // A 'mass-removal' has already returned above with its own question.
  const removalExcusesEmpty = removalAnswered && plan.reason !== 'wholesale-delete';
  if (!deliberatelyEmpty && !removalExcusesEmpty
    && (plan.reason === 'wholesale-delete' || (mergedTotal === 0 && cacheHasEntries))) {
    if (adoptable) {
      // Fall THROUGH to the paint, and only the paint. `plan` is untouched, so
      // nothing is published and `onSynced` is never called — no baseline is
      // recorded for a list this device has not agreed to. The adoption is
      // one-way: the next cycle sees a populated store, `localFed` is non-zero,
      // and the ordinary path takes over from there.
      console.warn(
        '[favorites] this device holds nothing yet, so there is nothing for the wipe guard '
        + `to protect — adopting the ${carriedNodes} entr(y/ies) the relay carries so they render. `
        + 'Still publishing nothing and recording no baseline.',
      );
    } else {
      setFavoritesSync('degraded', 'wholesale-delete');
      console.warn(
        '[favorites] REFUSING to adopt an empty merge — this device holds favorites '
        + `(cache: ${Object.keys(cached).length} feeds, ${Object.keys(cachedEpisodes).length} items; `
        + `relay: ${read.tags.filter((t) => t[0] === 'i').length} public entries, `
        + `${read.privateTags.filter((t) => t[0] === 'i').length} private) and both halves came out `
        + 'empty. Keeping local state, publishing nothing, recording no baseline.',
      );
      return;
    }
  }


  // Set here rather than at the end of the function: everything below is
  // Podcast Index resolution, which fails for its own unrelated reasons and must
  // not be reported as "couldn't reach the relays". Set here rather than ABOVE
  // the merge, too — the refusal branch has to be able to report 'degraded'.
  //
  // `mode-ambiguous` is 'degraded' rather than 'ok' because the paint below is
  // genuinely incomplete: the private half was filtered out by
  // `claimedByBaseline` under a mode this device only assumed. Everything else
  // proceeds normally — the public half renders and resolves — but the user is
  // told why the list is short instead of being left to notice.
  if (modeAmbiguous) {
    setFavoritesSync('degraded', 'mode-ambiguous');
    console.warn(
      '[favorites] this list has entries in BOTH halves, so which one this device owns '
      + 'is unknowable from the wire — rendering the public half only and asking the user to choose',
    );
  } else {
    setFavoritesSync('ok');
  }

  // Rows come from BOTH halves — one library, two places it is stored. Public
  // first, so that where the same feed guid appears in both, an unambiguous
  // (itemless) public favorite is not overwritten by a private group that
  // exists only to place a track. `partitionList` is run per half rather than
  // over a spliced node list, because splicing two ordered lists would put an
  // item under whichever group happened to precede it after the join.
  //
  // THE INACTIVE HALF IS FILTERED TO WHAT THIS DEVICE'S BASELINE CLAIMS, and
  // that is a privacy gate rather than a tidy-up. The store is not a render
  // cache: it writes through to localStorage and comes back as `local` on the
  // next cycle, which goes wholly into the ACTIVE half. So an entry adopted out
  // of the other half is republished into this one — for our own entries that
  // is exactly how a mode switch moves them, and for another writer's it is a
  // migration nobody asked for. In the private-to-public direction it is a
  // disclosure: the entry comes back as a plaintext `i` tag, relays index `i`,
  // and a `#i` filter answers which pubkeys favorited that feed. See
  // `claimedByBaseline`.
  const publicPart = partitionList(merged);
  const privatePart = privateMerged ? partitionList(privateMerged) : null;

  // The inactive half is RENDERED WHOLE and PUBLISHED SELECTIVELY, and those
  // used to be one decision. `claimedByBaseline` filtered it down to what this
  // device claims for BOTH purposes, so an entry another app put there — or one
  // of ours written by an app whose baseline we cannot see — was dropped from
  // the store and therefore from the screen. On the account this was found on
  // that was 287 entries showing as none, with the app reporting 'ok'. It is
  // the failure the format's private-half note names outright: filtering the
  // half you do not write down to your own claims "hides the user's own
  // favorites from them, on the device they just made the choice on".
  //
  // The filter still decides what we PUBLISH — that half of it was never wrong.
  // Everything it excludes is now marked `carried` instead of deleted, and
  // `localFavoriteEntries()` skips those, so the wire is unchanged by this.
  const inactivePart = mode === 'private' ? publicPart : privatePart;
  const activePart = mode === 'private' ? privatePart : publicPart;
  const inactiveHalf: ListHalf = mode === 'private' ? 'public' : 'private';
  const claimedInactive = inactivePart
    ? claimedByBaseline(inactivePart, baseline, inactiveHalf)
    : null;

  // Present in the ACTIVE half wins: a feed in both halves is ours to publish,
  // and `joinPartitions` keeps only the first copy anyway. Without this
  // subtraction the same entry would be rendered as carried and then omitted
  // from the publish it belongs in.
  const activeFeedIds = new Set((activePart?.feeds ?? []).map((f) => f.feedGuid));
  const activeItemIds = new Set((activePart?.items ?? []).map((i) => i.itemGuid));
  const claimedFeedIds = new Set((claimedInactive?.feeds ?? []).map((f) => f.feedGuid));
  const claimedItemIds = new Set((claimedInactive?.items ?? []).map((i) => i.itemGuid));
  const carriedFeeds = new Set(
    (inactivePart?.feeds ?? [])
      .filter((f) => !claimedFeedIds.has(f.feedGuid) && !activeFeedIds.has(f.feedGuid))
      .map((f) => f.feedGuid),
  );
  const carriedItems = new Set(
    (inactivePart?.items ?? [])
      .filter((i) => !claimedItemIds.has(i.itemGuid) && !activeItemIds.has(i.itemGuid))
      .map((i) => i.itemGuid),
  );

  // No longer a per-mode branch: the mode decides what is CARRIED, above, and
  // both halves are joined the same way either way. It was a ternary with two
  // identical arms for one commit — harmless, and exactly the kind of leftover
  // that reads as a distinction the next person tries to preserve. Public
  // first in both directions, because `joinPartitions` keeps the first copy of
  // a guid and the public half is the one whose entries carry a resolved
  // `medium` more often.
  const part = joinPartitions(publicPart, privatePart);

  // PUBLIC malformed only. `bmbCleanFavorites` edits `event.tags` and carries
  // `content` verbatim — it has to, since it never decrypts — so offering to
  // remove a malformed entry that lives in the private half would print a
  // count and take nothing away.
  if (publicPart.malformed.length > 0) installCleanupHook(identity, publicPart.malformed);

  // Paint from cache immediately, queue the rest. Cached entries missing
  // `artwork` are re-resolved too, so caches written before that field existed
  // get backfilled — otherwise the row keeps falling back to the placeholder
  // whenever `image` 404s.
  //
  // EVERY entry on the merged list gets a row here, resolved or not. That is not
  // a rendering preference, it is the fix for a real deletion: `setFavorites`
  // below REPLACES the store and writes through to localStorage, and
  // `localFavoriteEntries()` publishes from that same store. Building these maps
  // from PI-resolved entries only meant an outage pruned the store while the
  // baseline still named the un-pruned set — so the next page load read every
  // unresolved entry as a local removal and published the deletion to a list
  // other apps read. One outage plus one reload. A placeholder row costs a line;
  // that cost a user's library.
  const nextShows: Record<string, FavoritePodcast> = {};
  const unresolvedShows: string[] = [];
  for (const feed of part.feeds) {
    // A group is opened for every parent of a favorited item, so a group WITH
    // items may exist only to name that parent — reading it as a favorite
    // manufactures albums the user never chose (159 of 197 groups on the list
    // this was written against). Only an itemless group is unambiguous.
    //
    // One exception: this device's own cache. The user favorited it HERE, and
    // the wire's inability to restate that is not evidence against it. On a
    // device without that cache the group reads as placement-only, which is the
    // safe reading — it self-corrects as soon as its last item goes, whereas
    // inventing a favorite never corrects itself.
    const hit = cached[feed.feedGuid];
    if (!feed.itemless && !hit) continue;
    // addedAt 0 = "not known yet", so the first real resolve stamps its own
    // rather than inheriting a placeholder's. A resolved medium always wins over
    // the wire hint; the hint only fills a gap.
    const carried = carriedFeeds.has(feed.feedGuid);
    const painted = hit
      ? (hit.medium ? hit : { ...hit, medium: feed.medium })
      : { id: 0, podcastGuid: feed.feedGuid, medium: feed.medium, addedAt: 0 };
    // Set or CLEARED on every cycle, never left from last time: an entry stops
    // being carried the moment this device claims it, and a stale `true` would
    // quietly drop it from the next publish.
    nextShows[feed.feedGuid] = carried ? { ...painted, carried: true } : { ...painted, carried: undefined };
    // Also re-resolved: a cached row on a CLOSED host (RSS Blue, 2026-11-14). The
    // server now follows it to its live same-guid copy, but this cache has no TTL,
    // so without this the device that reported the dead covers keeps them. A row
    // with no copy re-asks once per load; the answer comes from memory after that.
    if (!hit || !hit.artwork || closedService(hit.url)) unresolvedShows.push(feed.feedGuid);
  }

  const nextEpisodes: Record<string, FavoriteEpisode> = {};
  const unresolvedEpisodes: Array<{ itemGuid: string; feedGuid?: string }> = [];
  for (const item of part.items) {
    const hit = cachedEpisodes[item.itemGuid];
    // An item's medium is its PARENT FEED's — Podcasting 2.0 has no per-item
    // one. If that feed is also favorited under its own podcast:guid, its entry
    // wins: never derive a feed's medium from one of its items.
    const hint = (item.feedGuid ? nextShows[item.feedGuid]?.medium : undefined) ?? item.medium;
    const carriedItem = carriedItems.has(item.itemGuid);
    const paintedItem = hit
      ? (hit.medium ? hit : { ...hit, medium: hint })
      : { itemGuid: item.itemGuid, feedGuid: item.feedGuid, medium: hint, addedAt: 0 };
    nextEpisodes[item.itemGuid] = carriedItem
      ? { ...paintedItem, carried: true }
      : { ...paintedItem, carried: undefined };
    // PI's /episodes/byguid wants a parent guid, so an entry without one can't
    // be resolved. Nor can one whose parent ref isn't guid-shaped — that gate
    // decides only whether to spend a request, never whether the favorite is
    // kept. Either way it still gets a row, still rides through every republish,
    // and renders unresolved: it is the user's favorite regardless.
    // A cached item on a closed host is re-resolved too, for the reason above.
    if ((!hit || itemOnClosedHost(hit)) && item.feedGuid && looksLikeFeedGuid(item.feedGuid)) {
      unresolvedEpisodes.push({ itemGuid: item.itemGuid, feedGuid: item.feedGuid });
    }
  }

  // A HALF THAT DID NOT OPEN SAYS NOTHING ABOUT WHAT IS IN IT. In a public list its
  // `carried` rows are not in `part` then, and dropped here they came back as an
  // empty heart, over a favorite that another app keeps private.
  if (mode !== 'private' && read.privateUnreadable) {
    for (const fav of Object.values(cached)) if (fav.carried) nextShows[fav.podcastGuid] ??= fav;
    for (const ep of Object.values(cachedEpisodes)) if (ep.carried) nextEpisodes[ep.itemGuid] ??= ep;
  } else if (mode !== 'private' && read.privateList) {
    // It opened, and names an artist in a form that draws no row (`namesIn`). Held here, it gets the mark.
    const there = namesIn(read.privateList);
    for (const fav of Object.values(cached)) {
      if (nextShows[fav.podcastGuid] || !there.feed(showId(fav.podcastGuid))) continue;
      nextShows[fav.podcastGuid] = { ...fav, carried: true };
      // The same show, painted above under that writer's capitals: one row, not two.
      for (const k of Object.keys(nextShows)) {
        if (k !== fav.podcastGuid && nextShows[k].carried && k.toLowerCase() === fav.podcastGuid.toLowerCase()) delete nextShows[k];
      }
    }
  }

  const landed = [setFavorites(nextShows), setFavoriteEpisodes(nextEpisodes)].every(Boolean);

  // PAINTED FROM THE ENCRYPTED HALF, SO KNOWN AS PRIVATE FROM NOW ON. The full
  // baseline waits for the publish below, and the signer can deny that. In
  // private mode only: in a public one that half is painted `carried`, which is
  // not held. And only when the rows reached disk: a claim over an older cache
  // reads as a removal.
  if (landed && mode === 'private' && read.privateList) {
    storeFavoritesBaseline(identity.npub, withPaintedPrivate(
      storage.favBaseline.get(identity.npub), read.privateList, groupLocalFavorites(localFavoriteEntries()),
    ));
  }

  if (unresolvedShows.length > 0) {
    // Fill the caches in one request first. Purely additive: `resolveBatch`
    // below is unchanged and, after this, finds every entry in memory and
    // issues no network calls. A failure here is a silent no-op and the
    // per-guid path runs exactly as it always did.
    //
    // What it buys is the burst, not the latency. One request per favorited
    // show, drained six at a time (HTTP connections per host), is what exhausts
    // the per-IP limiter mid-list — and until recently a 429 arriving there was
    // negative-cached as "PI does not hold this feed" for the life of the tab.
    await warmPodcastCache(unresolvedShows);
    const resolved = await resolveBatch(unresolvedShows, resolveGuidToFavorite);
    const mergedShows = { ...useApp.getState().favorites };
    for (const fav of resolved) {
      if (!fav) continue;
      // Preserve the original addedAt when refreshing an existing entry;
      // resolveGuidToFavorite stamps Date.now(), which would otherwise bubble
      // the favorite to the top of the list on every backfill. `prev` is now
      // always present (placeholders included), so test the timestamp rather
      // than the row — a placeholder's 0 must not be inherited as a real one.
      const prev = mergedShows[fav.podcastGuid];
      // A resolved medium wins, but PI not reporting one must not blank the hint
      // another app put on the wire — that hint is the only answer that exists
      // for a feed PI has delisted. And `carried` is KEPT: the paint loop set it
      // this cycle, and a row rebuilt without it looks like this device's to
      // publish (`localFavoriteEntries`). `mergeResolvedRow`, pinned by
      // check:moved, because re-resolving closed-host rows sends more rows here.
      // Null: the row left the store since the paint (a heart, a REPLACE) — skip.
      const mergedShow = mergeResolvedRow(prev, fav);
      if (mergedShow) mergedShows[fav.podcastGuid] = mergedShow;
    }
    setFavorites(mergedShows);
  }

  // THE SHOWS ARE SETTLED, so the New checks may ask now
  // (`favoritesShowsResolved`). What follows changes no show.
  onShowsResolved();

  if (unresolvedEpisodes.length > 0) {
    // Same prefetch for tracks, and this is the half that runs out of budget
    // first: 232 items against 213 shows on the list this was measured against.
    // Every entry here has a feedGuid — the push above requires one.
    await warmEpisodeCache(
      unresolvedEpisodes.map((ep) => ({ feedGuid: ep.feedGuid!, itemGuid: ep.itemGuid })),
    );
    const resolved = await resolveBatch(unresolvedEpisodes, async (ep) => {
      const episode = await resolveEpisodeByGuid(ep.feedGuid!, ep.itemGuid);
      return episode ? favoriteFromEpisode(episode, ep.feedGuid!) : null;
    });
    const mergedEpisodes = { ...useApp.getState().favoriteEpisodes };
    for (const fav of resolved) {
      if (!fav) continue;
      const prev = mergedEpisodes[fav.itemGuid];
      // /episodes/byguid returns an Episode, which has no medium — so the only
      // sources are the parent feed's entry and the wire hint, both already in
      // `prev`. Deliberately NOT a per-parent /podcasts/byguid fan-out: a
      // request per entry whose sole purpose is a hint is exactly the cost the
      // hint exists to avoid. `carried` is kept, as for shows above.
      const mergedEpisode = mergeResolvedRow(prev, fav);
      if (mergedEpisode) mergedEpisodes[fav.itemGuid] = mergedEpisode;
    }
    setFavoriteEpisodes(mergedEpisodes);
  }

  // The rows above came from Podcast Index, so the account can have changed
  // since the paint. What follows publishes and records from the store.
  if (useApp.getState().identity?.npub !== identity.npub) return;
  if (stoppedSyncing(identity.npub)) return;

  // The half was asked for and did not open. Not asked, or no signer yet: the
  // cycle asks. Nor with no mode yet: `requestFavoritesSync` asks for that first.
  const unsure = mode !== 'private' && !modeAmbiguous && read.privateUnreadable && decryptPrivate && !signerAbsent && !withheld
    ? newlyPublic(plan.tags, read.tags)
    : [];
  // Publish only when the bytes actually differ from what the relay holds. A
  // no-op republish on every page load would bump created_at for nothing, race
  // other devices, and put a signing prompt on screen for a load that changed
  // nothing. The plan is the one computed above, before the store was touched.
  if (plan.publish && !read.exists) {
    // A CREATE IS ASKED FOR, NEVER DONE BY A PAGE LOAD OR A SIGN-IN.
    //
    // The read found no list, so this publish would make one — and a create is
    // the one publish that cannot know what it replaces. This branch used to
    // call `requestFavoritesSync`, so signing in on a browser that held two
    // favorites put a signer prompt on screen for a new list, and the list it
    // made replaced the user's 81-entry one (issue #600). The rows are painted
    // above, so nothing is hidden; the notice offers "Save as a new list", and
    // the next ♡ does the same, because a tap is the user asking.
    setFavoritesSync('degraded', 'create-pending', {
      total: plan.tags.filter((t) => t[0] === 'i').length,
    });
    console.info('[favorites] no list on the relays — asking before creating one (issue #600)');
  } else if (plan.publish && !mayAdd(favoritesMode(identity.npub))) {
    // THE LIST DOES NOT SAY WHERE FAVORITES GO, AND NOBODY PRESSED ANYTHING.
    //
    // It is empty with no stated mode, where 'public' is this app's own default
    // and no choice; or no mode is known at all, and `requestFavoritesSync` would
    // open the question on a page load. So nothing goes out and nothing opens:
    // the rows are painted above, the notice says so, and the next ♡ does what a
    // ♡ does. A list with both halves has a notice of its own already.
    // Asked with the setting of NOW: the rows above waited for Podcast Index, and
    // the settings of another device can have arrived in that time.
    // The plan is for the setting of the read, so a Private one holds them in its
    // private half. When that half had entries already, the list is not empty and
    // it says Private itself: read again, as the next page load would.
    const isEntry = (t: string[]) => t[0] === 'i';
    const total = ((mode === 'private' ? plan.privateTags : null) ?? plan.tags).filter(isEntry).length;
    if (mode === 'private' && read.privateTags.some(isEntry)) setFavoritesSync('degraded', 'degraded');
    else if (!modeAmbiguous && total > 0) setFavoritesSync('degraded', 'add-pending', { total });
    console.info('[favorites] the list does not say where favorites go — asking before adding to it');
  } else if (plan.publish && unsure.length > 0) {
    // The cycle would ask the signer once more and hold it: see `'private-unknown'`.
    setFavoritesSync('degraded', 'private-unknown', { removed: unsure.length, total: unsure.length, named: unsure });
  } else if (plan.publish) {
    requestFavoritesSync(identity);
  } else if (plan.reason === 'unchanged' || plan.reason === 'nothing-to-create') {
    // The relay already agrees with us. Record the baseline: without it the
    // first unfavorite on this device has nothing to diff against and silently
    // fails to propagate.
    //
    // RECOMPUTED FROM THE PAINTED STORE, not `plan.baseline`. The plan is built
    // BEFORE the paint, on purpose, so its `local` is whatever this device held
    // when it walked in — which on a device seeing this account for the first
    // time is NOTHING. The list it then adopts off the relay would therefore be
    // recorded as "I published none of this".
    //
    // Harmless while a list has only a public half: an empty baseline yields no
    // removals, so the next publish is a pure union, and the spec says so
    // outright. It stops being harmless the moment there are two halves. A mode
    // switch expresses itself as a REMOVAL from one half and an addition to the
    // other, and a baseline naming nothing cannot remove anything — so the
    // switch copies instead of moving, and the favorites the user just asked to
    // hide stay in plaintext `i` tags beside the encrypted copy. Reported from a
    // real account: 12 entries, public and private at once.
    //
    // Recording it is truthful rather than optimistic: this ran on a
    // TRUSTWORTHY read, and every id came off the relay a moment ago. "I agree
    // with the relay about these" is exactly what a baseline claims.
    // `plan.baseline` is now derived from the MERGED halves rather than from
    // the pre-paint store, so it already describes what this device has just
    // adopted — in the half each entry actually lives in. Recomputing it here
    // from the store would put everything in the current mode's half and
    // disown the other, which is the bug this replaced.
    recordFavoritesBaseline(identity, plan.baseline);
    // Agreeing with the relay is no answer to "public or private?": the notice stays.
    if (modeAmbiguous) setFavoritesSync('degraded', 'mode-ambiguous');
    // ALPHA ONLY (Chad, 2026-12-25). Here, because every refusal above has
    // returned, the account is still this one, and a cycle that publishes sends its
    // own newer list to all relays. Not awaited: a ♡ must not wait for a slow relay.
    else if (IS_ALPHA) {
      void resendList(read, relays.length)
        .catch((e) => console.warn('[favorites] could not repair an older copy:', (e as Error)?.message ?? e));
    }
  } else {
    // A REFUSAL. Record nothing, and say so.
    //
    // This branch used to be the `else` above, so every reason that is not a
    // publish recorded a baseline — including the two the planner invents to
    // refuse one. A baseline is a promise that these ids are already asserted,
    // so recording it for entries that never left the device makes `local −
    // baseline` empty for them from then on and they are NEVER PUBLISHED
    // AGAIN, while the UI reports success. That is the same permanent loss
    // `assertPublished` exists to prevent.
    //
    // Reached today by 'private-too-large' — the read was fine and the rows are
    // painted, so this deliberately does not return early; only the promise is
    // withheld.
    setFavoritesSync('degraded', plan.reason);
    console.warn(`[favorites] not recording a baseline — the planner refused this publish (${plan.reason})`);
  }
}

/**
 * "Keep them": the answer to "This removes 79 of your 81 favorites".
 *
 * Every entry the publish would have removed is one this device's BASELINE
 * claims and its store does not hold — so the removal is the baseline's doing,
 * and dropping the baseline is what keeps them. With no claims the merge is a
 * pure union: it cannot remove anything, so the entries come back into the
 * store, and anything this device holds that the list lacks is added. Nothing
 * on the wire is lost by forgetting a claim; the cost is only that an entry
 * this device removed elsewhere, unpublished, comes back.
 *
 * Then a hydrate, user-initiated, because the user just pressed the button.
 * Issue #600.
 */
export async function keepFavoritesOnRelays(identity: NostrIdentity): Promise<void> {
  storeFavoritesBaseline(identity.npub, EMPTY_BASELINE);
  storage.favBefore.set(identity.npub, null);
  await hydrateFavorites(identity, 'user-initiated');
}

/**
 * "Restore them": the answer to "N private favorites on this device are no
 * longer in your list on Nostr" (`'private-missing'`). One cycle puts them back
 * into the encrypted half; it stores nothing first, so a denied signature
 * throws here and leaves the claims, the entries and the question.
 *
 * The hydrate after it is not optional. The question held the paint, so what
 * the other app ADDED is not on this device yet; and when the list went public
 * behind the question, the cycle refuses and only a hydrate moves the stored
 * mode, without which the notice offers this same button again. It costs no
 * signer prompt: a landed publish put its own plaintext in the cache.
 */
export async function restorePrivateFavorites(identity: NostrIdentity): Promise<void> {
  await syncPrivateRestore(identity);
  await hydrateFavorites(identity);
}

/**
 * "Remove them here": the other answer. The list on Nostr already lacks them,
 * so nothing is published for this; the hydrate adopts the removal and paints
 * this device's library without them. `count` is the number the question
 * showed — if more are missing by the time it runs, it asks again.
 *
 * IN A PUBLIC LIST THE MERGE CANNOT DO IT. Every entry this device holds feeds
 * the PUBLIC merge there, and only the private baseline claims these, so the
 * merge reads them as new local favorites: the question came back on every
 * load, and an answer that only lifted it would publish them as plaintext tags.
 * So they come off this device FIRST, with their private claims, and the
 * cycle that follows sees neither. An entry the public read still names comes
 * back from the read, as any other app's entry does.
 */
export function removePrivateFavoritesHere(identity: NostrIdentity, count: number): Promise<void> {
  if (favoritesMode(identity.npub) !== 'private') {
    dropPrivateClaimsHere(identity.npub);
    return hydrateFavorites(identity, 'user-initiated');
  }
  return hydrateFavorites(identity, 'user-initiated', count);
}

/** Take every entry this device knows as private off it, then the claims. */
function dropPrivateClaimsHere(npub: string): void {
  const b = favoritesBaseline(npub);
  // Together: a feed whose guid is not a UUID is claimed among the ITEMS.
  const claims = knownPrivate(b);
  if (claims.length === 0) return;
  const known = namedBy(claims);
  const s = useApp.getState();
  const favs = { ...s.favorites };
  for (const [k, f] of Object.entries(favs)) {
    if (!f.carried && known.feed(showId(f.podcastGuid))) delete favs[k];
  }
  const eps = { ...s.favoriteEpisodes };
  for (const [k, e] of Object.entries(eps)) {
    if (!e.carried && known.item(itemId(e.itemGuid), e.feedGuid)) delete eps[k];
  }
  const landed = [s.setFavorites(favs), s.setFavoriteEpisodes(eps)].every(Boolean);
  // A removal that did not reach disk is undone by the next load, and those
  // entries must still be known as private then.
  if (!landed) return;
  storeFavoritesBaseline(npub, { ...storage.favBaseline.get(npub), privateFeeds: [], privateItems: [] });
}

/**
 * Two partitioned halves, rendered as one library.
 *
 * Public first and private second, so a `for` loop that skips a duplicate feed
 * guid keeps the FIRST verdict: an itemless public group is an unambiguous
 * favorite, and a private group carrying items may exist only to place a track.
 * Order is the tie-break, and it is the safe way round.
 */
/**
 * One library out of two halves — DEDUPED, which a plain concatenation is not.
 *
 * The halves legitimately overlap: mid-switch, one still carries what the other
 * has just gained. Concatenating meant a feed present in both was pushed onto
 * `unresolvedShows` twice and resolved twice, so an ordinary mode switch doubled
 * a ~213-show / ~232-item cold hydration against `/api/by-guid`'s 300/min per-IP
 * budget — and the 429s land in `lib/podcast-meta.ts` as `COULD_NOT_ASK` for
 * whatever ran after it expired.
 *
 * PUBLIC WINS A TIE, matching the paint order below: an unambiguous (itemless)
 * public feed favorite must not be replaced by a private group that exists only
 * to place a track. `itemless` is the field that carries that distinction, and
 * it is the one a second copy would silently overwrite.
 */
function joinPartitions(pub: PartitionedList, priv: PartitionedList | null): PartitionedList {
  if (!priv) return pub;
  const feeds: ListFeed[] = [];
  const seenFeeds = new Set<string>();
  for (const f of [...pub.feeds, ...priv.feeds]) {
    if (seenFeeds.has(f.feedGuid)) continue;
    seenFeeds.add(f.feedGuid);
    feeds.push(f);
  }
  const items: ListItem[] = [];
  const seenItems = new Set<string>();
  for (const it of [...pub.items, ...priv.items]) {
    if (seenItems.has(it.itemGuid)) continue;
    seenItems.add(it.itemGuid);
    items.push(it);
  }
  return {
    feeds,
    items,
    loose: [...pub.loose, ...priv.loose],
    malformed: [...pub.malformed, ...priv.malformed],
  };
}

/**
 * Expose a one-shot purge for malformed `podcast:guid:` entries — feed IDs and
 * live-episode strings written by old versions of this app, which 404 against
 * PI. It stays an explicit user action rather than an automatic cleanup: the
 * merge preserves every identifier by design, and "this app can't read it" is
 * not the same claim as "this is junk".
 */
function installCleanupHook(identity: NostrIdentity, malformed: string[]) {
  if (typeof window !== 'undefined') {
    // Queued like every other cycle: this reads the list and replaces it, so
    // running it while a debounced toggle publish is pending would have the two
    // merge against the same read.
    (window as any).bmbCleanFavorites = async () => serializeFavoritesCycle(async () => {
      const relays = resolvePublishRelays(identity);
      const read = await fetchFavoritesList(identity.pubkey, relays);
      if (!read.trustworthy || ownWordOnly(read, relays.length)) return 'could not read the current list — try again';
      const doomed = new Set(malformed);
      const kept = {
        ...read.list,
        nodes: read.list.nodes.filter(
          (n) => !(n.t === 'loose' && !!n.loose.tag[1] && doomed.has(n.loose.tag[1])),
        ),
      };
      const removed = read.list.nodes.length - kept.nodes.length;
      if (removed === 0) return 'nothing to remove';
      try {
        // `read.content` verbatim: this hook edits the PUBLIC half only, and
        // rewriting a private half it never decrypted would delete it.
        await publishFavoritesTags(tagsFromList(kept), read.content, relays, read.updatedAt, identity.pubkey, overOwn(read));
      } catch (e) {
        // Reporting "removed N" for an event no relay took would be a lie the
        // user acts on — they'd stop running it. The baseline below stays
        // unwritten either way, so a retry is still a real retry.
        return `nothing removed — ${getErrorMessage(e, String(e))}`;
      }
      // **Rewrite the ACTIVE half only, and keep the other one's claims.**
      // `baselineForHalves(local, EMPTY_LOCAL)` writes `privateFeeds: []` /
      // `privateItems: []`, which disowns every private entry this device
      // published — and in private mode the ternary flips and it disowns the
      // public ones instead. Either way the discarded half stops being claimed,
      // so `mergeFavoritesList` reads those entries as another writer's and
      // carries them forever: the app still renders them and the heart does
      // nothing. That is the "I unfavorited 2 and they came back" report, and
      // `planFavoritesPublish`'s `carried()` exists precisely to prevent it —
      // this hook, which only means to purge malformed PUBLIC entries, was the
      // one remaining caller reproducing the shipped bug.
      const previous = storage.favBaseline.get(identity.npub);
      const active = baselineFrom(localFavoriteList());
      storeFavoritesBaseline(
        identity.npub,
        favoritesMode(identity.npub) === 'private'
          ? { ...previous, privateFeeds: active.feeds, privateItems: active.items }
          : { ...previous, feeds: active.feeds, items: active.items },
      );
      return `removed ${removed} malformed entries`;
    });
  }
  console.warn(
    `[favorites] ${malformed.length} entries in your shared list aren't valid podcast guids:`,
    malformed,
    '\nThey are preserved on relays. To remove them permanently, run:',
    '  bmbCleanFavorites()',
  );
}

// ---------------------------------------------------------------------------
// Retrying a degraded read
// ---------------------------------------------------------------------------

/**
 * The same ladder the NIP-46 transport got in #428, for the same fault.
 *
 * `lib/nostr/auth.ts` measures it: on Android every launch is a cold page load,
 * so anything issued at t=0 races a radio that is not up. That branch gave the
 * SIGNER a retry ladder and the signer now comes back in 5–10 seconds. The
 * favorites read goes out in the same instant, fails the same way — nothing
 * answered, so `trustworthy` is false and the notice is raised, correctly — and
 * had no ladder at all. Its only retries were the user's: the RETRY link, the
 * favorites page, a heart toggle, or another launch.
 *
 * So the report that produced this is a description of exactly that gap:
 * *"I still get this retry message but the Amber login seems to reconnect ok …
 * the retry message gets displayed before the red light disappears."* Two
 * readers, one dead radio, one ladder.
 */
const READ_RETRY_GAPS_MS = [2_000, 8_000, 20_000];

let readRetryStep = 0;
let readRetryTimer: ReturnType<typeof setTimeout> | null = null;
let readRetryStop: (() => void) | null = null;

/** Degraded, for a reason a second read can actually clear. */
function readWorthRetrying(): boolean {
  const { favoritesSync, favoritesSyncReason, identity } = useApp.getState();
  return !!identity && favoritesSync === 'degraded' && favoritesReadRetryable(favoritesSyncReason);
}

function cancelReadRetry(): void {
  if (readRetryTimer !== null) { clearTimeout(readRetryTimer); readRetryTimer = null; }
}

function armReadRetry(): void {
  if (readRetryTimer !== null) return;
  if (readRetryStep >= READ_RETRY_GAPS_MS.length) return;
  const gap = READ_RETRY_GAPS_MS[readRetryStep];
  readRetryStep += 1;
  readRetryTimer = setTimeout(() => {
    readRetryTimer = null;
    void runReadRetry();
  }, gap);
}

async function runReadRetry(): Promise<void> {
  // Re-ASKED rather than remembered: the rung was scheduled up to 20 seconds
  // ago, and anything that clears a degraded read in the meantime — the user's
  // own RETRY, a heart toggle, a sign-out — must end the ladder rather than be
  // overwritten by it.
  if (!readWorthRetrying()) return;
  const identity = useApp.getState().identity;
  if (!identity) return;
  // UNATTENDED, always. This runs on a timer with nobody watching, which is the
  // one condition `decryptWithTimeout`'s purpose argument exists to protect:
  // an Amber sheet showing the plaintext of somebody's private list, raised by
  // a clock. The retry that may spend a prompt is the one on
  // <FavoritesSyncNotice>, under a press.
  //
  // The cycle is single-flight per npub and serialized (`hydrateFavorites`), so
  // a rung landing on top of a user's toggle queues behind it rather than
  // merging against the same read — which is the failure `serializeFavoritesCycle`
  // exists for.
  await hydrateFavorites(identity).catch(() => {});
  // Still degraded? Take the next rung — `armReadRetry` is what stops after the
  // third. The budget is NOT reset here: see the subscription below for why
  // resetting it on anything but a success is an unbounded loop.
  if (readWorthRetrying()) armReadRetry();
}

/**
 * Arm the ladder for as long as a session lasts, and re-arm it when the app
 * comes back. Returns its own teardown, like `startBunkerRevive`.
 *
 * THE WAKE EVENTS ARE NOT THE MAIN ARM, and that is the difference from the
 * signer's copy. A phone that launches into this fault never fires
 * `visibilitychange` — the document has been visible since it existed — and
 * `navigator.onLine` is usually already true, because a radio that has not
 * finished associating is not "offline" to the page. So the timed rungs are
 * what actually clear the notice; the wake events are there for the case the
 * ladder has already spent itself, where a fresh visit is new information and
 * gets a fresh budget.
 */
export function startFavoritesReadRetry(): () => void {
  if (typeof window === 'undefined') return () => {};
  readRetryStop?.();

  const onWake = () => {
    readRetryStep = 0;
    if (readWorthRetrying()) { cancelReadRetry(); void runReadRetry(); }
  };
  document.addEventListener('visibilitychange', onWake);
  window.addEventListener('focus', onWake);
  window.addEventListener('online', onWake);

  // The store is the signal, exactly as `subscribeBunkerHealth` is for the
  // transport: whichever pass raised the notice — the load's, a toggle's, the
  // privacy dialog's — arms this one ladder.
  //
  // **ONLY A SUCCESS RESETS THE BUDGET, and getting that wrong is a retry
  // storm rather than a wasted rung.** The first version reset it on anything
  // that was not degraded, and a retry's own pass passes through 'loading' on
  // its way back to 'degraded' — so every rung handed the ladder a fresh budget
  // and re-armed rung 1. Measured against a relay port nothing listens on: two
  // reads every four seconds, for as long as the page was open, instead of
  // three reads and silence. `'loading'` is the retry working, not news.
  const unsubscribe = useApp.subscribe(() => {
    if (useApp.getState().favoritesSync === 'ok') {
      cancelReadRetry();
      readRetryStep = 0;
      return;
    }
    if (readWorthRetrying()) armReadRetry();
  });
  // Mounted after the first pass already failed is the ordinary case on a cold
  // launch, and a subscription alone would never hear about it.
  if (readWorthRetrying()) armReadRetry();

  const stop = () => {
    document.removeEventListener('visibilitychange', onWake);
    window.removeEventListener('focus', onWake);
    window.removeEventListener('online', onWake);
    unsubscribe();
    cancelReadRetry();
    readRetryStep = 0;
    if (readRetryStop === stop) readRetryStop = null;
  };
  readRetryStop = stop;
  return stop;
}
