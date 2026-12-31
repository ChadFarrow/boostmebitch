import type { Event, EventTemplate } from 'nostr-tools';
import {
  assertPublished,
  NoRelayAcceptedError,
  encryptForOwner, publishSignedEvent, signAndPublish,
  type PublishedNote,
} from './publish';
import { resend, supersedes } from './read-trust';
import { afterList, asSigned, assertRemoved, bringOwnUpToDate, NO_OWN, readList, sawVersion, sendOverOwn, type ListLook, type OwnCopy } from './own-list';
import type { OwnSend } from './own-relay';
import { OWN_RELAY } from '../beta';
import { QUERY_MAX_WAIT_MS } from './pool';
import {
  EMPTY_LOCAL,
  EMPTY_PARSED,
  FAVORITES_KIND,
  baselineHalf,
  claimsHeldHere,
  claimsOfList,
  decodePrivateFavorites,
  encodePrivateFavorites,
  PRIVATE_PLAINTEXT_WARN,
  WHOLE_LIST_PRIVACY_MOVE,
  effectiveListMode,
  foldHalves,
  mayReplaceCopies,
  mayAddUnasked,
  mergeFavoritesList,
  nextCreatedAt,
  parseFavoritesList,
  planFavoritesPublish,
  knownPrivate,
  splitKnownPrivate,
  tagsFromList,
  splitTheirs,
  newlyPublic,
  unansweredPublic,
  withdrawalClaims,
  withoutPrivateClaims,
  type FavoritesBaseline,
  type FavoritesPrivacy,
  type LocalList,
  type ParsedList,
  type PublishReason,
  type RemovalCount,
  absenceConfirmed,
} from './favorites-list';
import {
  UnattendedDecryptRefused,
  decryptWithTimeout,
  getNip44,
  isBunkerActive,
  requireNip44,
  waitForListSigner,
  type DecryptPurpose,
} from './signer';
import { bunkerRequestTooLarge } from './bunker';
import { payloadSurvivesAmber } from './amber-callback-url';
// ---------------------------------------------------------------------------
// Cross-app favorites — the I/O half. The wire format and the merge live in
// `favorites-list.ts`, which is import-free so scripts/check-favsync.mjs can
// load the real thing; everything there is re-exported below so callers only
// import this module.
//
// This event is SHARED with other podcast apps, at a single well-known address
// per pubkey, and it is REPLACEABLE — so every writer can destroy every other
// writer's data with one blind publish, and there is no partial update to fall
// back on. That is why there is no exported "publish my favorites": only
// `syncFavorites`, which reads first, and `publishFavoritesTags`, which takes
// an already-merged tag array and is not exported beyond this module's own
// callers. `resendList` (alpha only) writes nothing: it sends a signed list again.
// ---------------------------------------------------------------------------

export * from './favorites-list';

export interface FavoritesRead {
  /**
   * The signed event exactly as the relay sent it, or null when none exists.
   *
   * Every other field here is DERIVED from it, and this one is kept because a
   * derivation cannot be verified or republished: `id` and `sig` are what let
   * anything outside this app prove the list is the user's own, and they are
   * not reconstructible from `tags` (the id is a hash over the whole event,
   * and re-signing needs the secret key). It is what `<DownloadFavorites>`
   * writes to disk — a backup that cannot be re-published by another Nostr
   * tool is not a backup of a replaceable event, it is a transcript of one.
   *
   * Read-only. Nothing in the sync path may take tags from here instead of
   * from `tags`: those two are the same array today and a future intake filter
   * would have to change one of them.
   */
  event: Event | null;
  /** The parsed node list, in wire order. */
  list: ParsedList;
  /**
   * The raw tags exactly as they arrived, or [] when no event exists.
   *
   * Kept alongside the parsed form because "did anything change" is a BYTE
   * comparison against what the relay holds, not a membership one — order and
   * grouping are semantic here, so two lists with identical membership can mean
   * different things.
   */
  tags: string[][];
  /** unix seconds, from event.created_at. 0 when no event exists. */
  updatedAt: number;
  exists: boolean;
  /**
   * The read can be trusted. False means "nothing answered", NOT "the list is
   * empty" — never merge or publish on top of a false here. Under wholesale
   * replacement this is the most expensive mistake the format allows: one bad
   * read, republished, is the entire list gone.
   */
  trustworthy: boolean;
  /**
   * How many relays ANSWERED (sent an EOSE) on this read. When no event came
   * back, this is how many relays said "I hold no list" — the number the
   * planner's create rule counts (`MIN_ABSENCE_ANSWERS`, issue #600).
   * `trustworthy` alone cannot carry it: it is true for ONE such answer.
   */
  answered: number;
  /** Each relay's own newest copy, for `resendList`. */
  copies: ListLook['copies'];
  /** What the app's own relay holds. Its version counts, and its "none" is not in `answered`. */
  own: OwnCopy;

  // -- the private half -----------------------------------------------------

  /**
   * `event.content` EXACTLY as it arrived, always.
   *
   * This is the carry rule and it is not optional, whatever this app does with
   * a private half of its own. The spec's rule 4 ("carry what you can't read")
   * covers tags and says nothing about `content`, so a writer following the
   * document to the letter republishes the empty string the format has
   * specified from the start — and erases every private entry another app
   * wrote, silently, on someone else's device, with no undo. There is nothing
   * to decrypt and nothing to understand: keep the bytes.
   */
  content: string;
  /** The decrypted private half, parsed. Null when absent or unreadable. */
  privateList: ParsedList | null;
  /** The decrypted private half's raw tags. [] when absent or unreadable. */
  privateTags: string[][];
  /**
   * `content` is non-empty and we did not turn it into tags.
   *
   * ONE state for four different causes, deliberately: the caller declined to
   * spend a signer prompt, the signer exposes no NIP-44, the decrypt threw or
   * timed out, or the plaintext was not a tag array. Downstream they mean the
   * same thing — carry the ciphertext, derive nothing from it — and collapsing
   * them here is what stops a fifth cause being handled differently by
   * accident. `lib/nostr/mutes.ts` treats the fourth as readable-and-empty,
   * which is how a blob gets rewritten out of existence.
   */
  privateUnreadable: boolean;
}

export interface FavoritesReadOptions {
  /**
   * Spend a signer call on the private half. Default false.
   *
   * Off is the honest default: this read runs on every page load, and a signer
   * prompt on a cold start is not something the user asked for. See
   * `hydrateFavorites`, which additionally refuses on Amber for the reason
   * `mutes-hydrator.ts` spells out.
   */
  decryptPrivate?: boolean;
  /**
   * Whether the user asked for this. REQUIRED when decrypting, and PASSED
   * THROUGH from the call — never hardcoded here. Hardcoding it one level up is
   * how `fetchEncryptedMnemonic` silently overrode every caller and broke the
   * wallet modal's own restore button for a release.
   */
  purpose?: DecryptPurpose;
  /**
   * This device's plaintext of a private half it already opened or wrote.
   * Asked AFTER the permission above and BEFORE the signer, so an unchanged
   * list costs no request and needs no signer at all. Omitted, every read
   * decrypts, as before.
   */
  plainCache?: PrivatePlainCache;
  /**
   * Called when the half stayed shut only because the session's bunker has not
   * answered yet (`waitForListSigner`) — not a refusal, not a cipher the signer
   * lacks. The hydrator reports that calmly and reads again when it is back.
   */
  onSignerAbsent?: () => void;
  /**
   * Called when the half stayed shut because this app CHOSE not to ask: an
   * `'unattended'` decrypt on Amber, which `decryptWithTimeout` refuses before
   * dispatching. Nothing was asked and nothing failed, so it is reported as
   * withheld ("weren't opened"), never as a signer that "couldn't". An Amber
   * user who once pressed unlock (`listDecryptOnLoadOk`) reached the refusal on
   * every load whose list had changed, and read the ⚠ notice each time.
   */
  onWithheld?: () => void;
}

/**
 * The plaintext of the private half by its ciphertext (`storage.favPrivatePlain`
 * behind it). Injected, like `onSynced`, so this module stays free of browser
 * storage.
 *
 * Exact by construction: `get` answers only for a `content` byte-identical to
 * one this device decrypted or encrypted under this account's key, so the
 * answer is the plaintext a decrypt would return, without the request.
 */
export interface PrivatePlainCache {
  get(content: string): string | null;
  put(content: string, plaintext: string): void;
}

const EMPTY_READ: FavoritesRead = {
  event: null,
  list: { nodes: [], visibility: null, foreignTags: [], foreignKinds: [] },
  tags: [],
  updatedAt: 0,
  exists: false,
  trustworthy: true,
  answered: 0,
  copies: [],
  own: NO_OWN,
  content: '',
  privateList: null,
  privateTags: [],
  privateUnreadable: false,
};


/**
 * Turn `event.content` into tags, or decide we cannot.
 *
 * Every failure lands on the same answer — park the ciphertext, report
 * `privateUnreadable`, derive nothing from it — which is what lets every caller
 * downstream have one branch instead of four. The shape is lifted from
 * `lib/nostr/mutes.ts`, with the hole that file has closed: a `JSON.parse` that
 * succeeds on something that is not a tag array leaves the blob marked readable
 * and empty there, and the next republish rewrites `content` from those empty
 * lists and destroys it. `decodePrivateFavorites` returns null for that case.
 */
async function readPrivateHalf(
  pubkey: string,
  content: string,
  opts: FavoritesReadOptions,
): Promise<Pick<FavoritesRead, 'privateList' | 'privateTags' | 'privateUnreadable'>> {
  // A function, not a shared constant: each caller gets its own array, so
  // nothing downstream can mutate the "no private half" answer for everyone.
  const unreadable = () => ({ privateList: null, privateTags: [], privateUnreadable: true });
  if (!content) return { privateList: null, privateTags: [], privateUnreadable: false };

  if (!opts.decryptPrivate || !opts.purpose) {
    console.info(
      '[favorites] kind:10333 carries an encrypted half and we are not spending a signer '
      + 'call to read it here — carried verbatim, and the local cache still renders',
    );
    return unreadable();
  }
  // A bunker restored at page load installs its adapter only when the signer
  // answers, often after the relays did. Until then `getNip44()` is null for it
  // (never the page's `window.nostr`), so the half would read as a signer
  // without NIP-44. Wait for it, as the mute list does.
  if (!await waitForListSigner()) {
    console.info('[favorites] the signer has not connected yet — private favorites carried verbatim for now');
    opts.onSignerAbsent?.();
    return unreadable();
  }
  if (!getNip44()) {
    console.info(
      '[favorites] kind:10333 carries an encrypted half but this signer has no NIP-44 — '
      + 'private favorites will round-trip opaquely',
    );
    return unreadable();
  }

  // The same ciphertext this device already opened (or wrote) needs no
  // decrypt request. Asked only HERE, after the wait and the cipher check, so it
  // replaces the request and nothing else: a half that reads as open still
  // means the signer is connected and can encrypt and sign. Asked before the
  // wait, a cache hit opened the half while a bunker was still reconnecting,
  // and the publish that followed reached for a cipher that was not there yet.
  // A plaintext that no longer decodes is a miss, never an empty half.
  const known = opts.plainCache?.get(content);
  const knownTags = known == null ? null : decodePrivateFavorites(known);
  if (knownTags) {
    return { privateList: parseFavoritesList(knownTags), privateTags: knownTags, privateUnreadable: false };
  }

  try {
    // A bunker that holds the request for its user's tap gets the bunker's own
    // wait, not 10 s — see `DecryptWaitOptions`.
    const plaintext = await decryptWithTimeout(pubkey, content, opts.purpose, { bunkerApproval: true });
    const tags = decodePrivateFavorites(plaintext);
    if (!tags) {
      console.warn('[favorites] private half decrypted to something that is not a tag array — preserving as an opaque blob');
      return unreadable();
    }
    opts.plainCache?.put(content, plaintext);
    return { privateList: parseFavoritesList(tags), privateTags: tags, privateUnreadable: false };
  } catch (e) {
    if (e instanceof UnattendedDecryptRefused) {
      console.info('[favorites] not asking this signer to decrypt unattended — private favorites carried verbatim');
      opts.onWithheld?.();
      return unreadable();
    }
    console.warn(
      '[favorites] private half decrypt failed — preserving as an opaque blob:',
      (e as Error)?.message ?? e,
    );
    return unreadable();
  }
}

/**
 * Read this account's favorites list.
 *
 * `queryRelays` is REQUIRED, and the missing default is the point. It used to
 * fall back to `DEFAULT_RELAYS` while every publish went to
 * `resolvePublishRelays` (the user's NIP-65 write set ∪ the defaults), so a
 * newer event living only on the user's own write relay was invisible to the
 * read and got published over on the next merge — a narrower read than write is
 * exactly how you overwrite data you never saw. Pass the publish set.
 */
export async function fetchFavoritesList(
  pubkey: string,
  queryRelays: string[],
  opts: FavoritesReadOptions = {},
): Promise<FavoritesRead> {
  // It takes no event of another pubkey or kind, and none with a `d` tag (`acceptsEvent`): what
  // lands here is merged over and republished under the user's key.
  const { event, trustworthy, answered, copies, own } = await readList(queryRelays, { kind: FAVORITES_KIND, pubkey }, false, QUERY_MAX_WAIT_MS, true);
  if (!event) return { ...EMPTY_READ, trustworthy, answered, own };

  const priv = await readPrivateHalf(pubkey, event.content, opts);

  return {
    ...priv,
    event,
    content: event.content,
    list: parseFavoritesList(event.tags),
    tags: event.tags,
    updatedAt: event.created_at,
    exists: true,
    trustworthy: true, // an event in hand is its own proof the query worked
    answered,
    copies,
    own,
  };
}

/**
 * Send the list this read found to the relays that still hold an older copy of
 * it: the same signed event, so nothing is signed, nothing is dated again, and a
 * relay that got a newer list meanwhile refuses it.
 *
 * NOTHING IS SENT WHILE ANYTHING IS IN DOUBT (`mayReplaceCopies`): a relay of
 * `asked` that did not answer, an encrypted half that is not open, an older copy
 * that holds much more. An older copy's encrypted half is never opened for this,
 * because that would ask the signer: it counts only when its bytes are the
 * newest list's, or when it has none. The caller's own checks come first, see
 * `runHydrate`. A repair that holds back says why in the console: the person has
 * lost nothing, so it is no notice on screen.
 *
 * The app's own relay is one of them, by the same rule. Holding none, it gets the list: nothing
 * there can be lost. `toList`: also to the relays of the list, not only to that one.
 *
 * Only the seven signed fields go out: a relay can add one of its own to the JSON.
 */
export async function resendList(read: FavoritesRead, asked: number, toList: boolean): Promise<void> {
  const there = await read.own.later;
  if (there === null) bringOwnUpToDate(read.own, read.event);
  // A newer one that came late: the next read merges it.
  if (there && supersedes(there, read.event)) return;
  const copies = there && OWN_RELAY ? [...read.copies, { relay: OWN_RELAY, event: there }] : read.copies;
  if (new Set(copies.map((c) => c.event.id)).size < 2) return; // no older copy
  const cleared = read.answered >= asked && mayReplaceCopies(
    { tags: read.tags, privateTags: read.privateUnreadable ? null : read.privateTags },
    copies.map(({ event: { tags, content } }) => ({
      tags,
      privateTags: content === '' ? [] : content === read.content ? read.privateTags : null,
    })),
  );
  const { event, relays: behind } = resend(copies.map((c) => ({ ...c, cleared })));
  if (event && behind.some((r) => r === OWN_RELAY)) bringOwnUpToDate(read.own, event);
  const relays = toList ? behind.filter((r) => r !== OWN_RELAY) : [];
  if (event && behind.length > 0 && relays.length === 0) return;
  if (!event || relays.length === 0) {
    console.info(`[favorites] a relay holds an older copy of the list, and it stays: ${read.answered < asked
      ? 'not every relay answered' : 'the newest list holds much less, or an encrypted half is not open'}`);
    return;
  }
  const { acceptedRelays } = await publishSignedEvent(asSigned(event), relays);
  console.info(`[favorites] sent the newest list to ${relays.length} relay(s) with an older copy; ${acceptedRelays.length} took it`);
}

/**
 * Publish an already-merged tag array.
 *
 * Takes tags rather than a model on purpose: the array IS the data, and a
 * function that rebuilt it here would be a second emitter to keep in step with
 * `tagsFromList`. Everything that reaches this point has been through the
 * merge.
 *
 * `content` is REQUIRED and has no default, for the same reason `queryRelays`
 * above has none. It used to be hardcoded to `''`, which is correct only while
 * no app in the world puts anything there — and one now does. Whatever reaches
 * this function must have come from the read, verbatim, or from an encryption
 * the plan asked for. A `''` written by habit is another app's private
 * favorites deleted.
 *
 * Throws {@link NoRelayAcceptedError} when the event reached nobody. The assert
 * lives HERE rather than at each call site because every writer records a
 * baseline immediately afterwards, and a baseline written for an event that
 * never landed permanently stops those entries from being retried — `local −
 * baseline` is empty for them from then on, so they are never published again
 * while the UI reports success.
 */
export async function publishFavoritesTags(
  tags: string[][],
  content: string,
  relays: string[],
  /**
   * `created_at` of the event this publish replaces (`FavoritesRead.updatedAt`,
   * 0 when none). REQUIRED, like `content`: the event must be newer than the
   * one it was merged from, or a device with a slow clock publishes a list the
   * relays discard while answering `OK` (`nextCreatedAt`).
   */
  readCreatedAt: number,
  /**
   * Hex pubkey of the account whose list this is. REQUIRED: kind:10333 is
   * replaceable and carries the whole list, so a signature by another key
   * REPLACES that account's list, with no undo. An extension or a remote
   * signer can change accounts by itself while it is asked, and the app cannot
   * see that before the answer. `signAndPublish` compares the signature's
   * pubkey and publishes nothing on a mismatch (`WrongSignerError`, #785).
   */
  owner: string,
  /** The app's own relay, for the read that this list was made from: `overOwn(read)`. REQUIRED,
   *  so that no writer forgets it. */
  own: OwnOver,
  /** Asked after the signature, before any relay: a throw publishes nothing. */
  beforePublish?: () => Promise<void>,
): Promise<PublishedNote> {
  // `signAndPublish` skips the comparison for a falsy owner, so an empty string
  // would switch the guard off without a type error.
  if (!owner) throw new Error('[favorites] no owner pubkey for this publish — nothing published');
  const template: EventTemplate = {
    kind: FAVORITES_KIND,
    created_at: nextCreatedAt(own.alone ? 0 : Date.now() / 1000, readCreatedAt),
    tags,
    content,
  };
  const note = assertPublished(await signAndPublish(template, relays, { owner, beforePublish, own: own.send }), 'favorites');
  sawVersion({ kind: FAVORITES_KIND, pubkey: owner }, note.event);
  return note;
}

/** Only the app's own relay gave this version, and too few of the others (`asked`) answered to say
 *  that they hold no newer one. */
export const ownWordOnly = (read: FavoritesRead, asked: number) =>
  read.own.alone && !absenceConfirmed({ answered: read.answered, asked });

/** The send to the app's own relay of a list that was made from `read`. `alone`: only that relay
 *  gave `read`, and then the date of the new one is right after it (`dateOver`, own-list.ts). */
export interface OwnOver { send: OwnSend | null; alone: boolean }
export const overOwn = (read: FavoritesRead): OwnOver => ({ send: sendOverOwn(read.own, read.event), alone: read.own.alone });

/** The user answered again while the signer held the signature. */
class OverruledError extends Error {}

export interface SyncOptions {
  pubkey: string;
  relays: string[];
  /** This device's current favorites, grouped for the wire. */
  local: () => LocalList;
  /** What this device last agreed with the relay on. */
  baseline: () => FavoritesBaseline;
  /**
   * The RAW stored baseline names an entry (`baselineSawList`). Separate from
   * `baseline`, which is `trustedBaseline` and drops a claim over an empty
   * cache. Omitted, a create is never held for it. Issue #600.
   */
  sawList?: () => boolean;
  /** Called with the new baseline once the event lands. */
  onSynced: (baseline: FavoritesBaseline) => void;
  /**
   * The app's own relay (own-list.ts). `alone`: this cycle saves over a version that only that
   * relay gave, called before `onSynced`. Else: a relay of the list gave the version, called after
   * the read and before `baseline`. See `agreedBefore`.
   */
  onOwnRelay?: (alone: boolean, read: FavoritesRead) => void;
  /** Called just before `onSynced`: may a later publish that nobody pressed for add to this
   *  list (`mayAddUnasked`)? The setting that the yes is for, or null. */
  onMayAdd?: (under: FavoritesPrivacy | null) => void;
  /**
   * Called instead of publishing when the read came back untrustworthy. The
   * skip is correct but invisible, and a heart-tap that never propagates looks
   * exactly like one that did — so the caller gets told. Injected like
   * `onSynced` rather than reaching for the store here, which keeps this module
   * free of React and browser globals.
   */
  onDegraded?: (reason: PublishReason | 'private-withheld', removal?: RemovalCount & { named?: string[] }) => void;
  /**
   * Entries of this device that another writer keeps in the encrypted half: the
   * rows are marked `carried`, and no cycle publishes them. See `splitTheirs`.
   */
  onTheirs?: (theirs: LocalList) => void;
  /**
   * "add as public", the answer to `'private-unknown'`: the entries it named, as
   * claims, and no other.
   */
  answeredPublic?: string[];
  /**
   * May a cycle nobody pressed for ask the signer to open the half
   * (`listDecryptOnLoadOk`)? The person can have turned that off. Omitted: no.
   */
  mayAskAlone?: () => boolean;
  /** An entry is held only because the bunker is not back yet: read again when it is. */
  onSignerAbsent?: () => void;
  // -- the private half -----------------------------------------------------

  /**
   * Where this device puts the favorites it owns. Defaults to 'public'.
   *
   * ONE choice for the whole list: `local()` goes wholly into one half, and the
   * other half is still read, merged and carried so another app's entries
   * survive.
   *
   * **'off' DOES reach here, and the early return below is why it is safe.**
   * `requestFavoritesSync` tests the mode at SCHEDULE time and then hands the
   * work to a debounce; `cycleOptionsFor` re-reads it at fire time, so a user
   * who taps a heart and immediately chooses "Not on Nostr" arrives here with
   * mode 'off'. Without a check, anything that is not 'private' is treated as
   * public and the whole library is published seconds after the dialog said
   * "Kept on this device only. Nothing is sent to Nostr." A withdrawal is the
   * one exception: it is how entries are taken OFF the relays, and it is always
   * user-initiated.
   */
  mode?: FavoritesPrivacy;
  /**
   * The setting as it is when it is asked. The read waits for the signer, up to
   * 30 s on a bunker, and the user can answer again meanwhile.
   */
  settingNow?: () => FavoritesPrivacy | null;
  /** Whether the store is still this account's. The same wait can outlive a sign-out. */
  stillOurs?: () => boolean;
  /**
   * Is the user CHOOSING this mode right now, rather than it being the setting
   * this device happens to hold?
   *
   * Only a choice may write the `visibility` tag for the first time or change
   * one already there. Set it where the user actually answers — the privacy
   * dialog and the privacy control — and NOWHERE else. A heart toggle says
   * "save this", not "move the whole list between halves of a shared event",
   * and a page load says nothing at all. See `effectiveListMode`.
   */
  userChose?: boolean;
  /**
   * The entries (as claims) that the answer "Public" covers, when a confirmation
   * named them: "move them into my public list". Omitted, it covers everything
   * this device holds, because that is what the privacy dialog says.
   */
  covers?: string[];
  /**
   * Whether the user asked for this, for the private half's decrypt. Passed
   * through to `fetchFavoritesList`; omitted, the private half is not decrypted
   * at all and is carried opaquely.
   */
  purpose?: DecryptPurpose;
  /**
   * This device's plaintext of the private half, by ciphertext. Read by the
   * cycle's own read, and written after a publish that encrypted a new half.
   * See `FavoritesReadOptions.plainCache`.
   */
  plainCache?: PrivatePlainCache;
  /**
   * Take this device's entries OFF the relays and publish nothing further.
   *
   * Both halves get an empty local list, so the merge drops exactly what this
   * device's baseline claims and carries everything else — another app's
   * entries are untouched, including a group of ours that is the only thing
   * naming a surviving foreign item's parent. It is also the one caller allowed
   * past the wholesale-delete refusal, because here the empty merge IS the
   * request.
   */
  withdraw?: boolean;
  /**
   * This device is holding nothing ON PURPOSE — the user unfavorited their
   * whole list, recorded by the store's removers at the moment it happened.
   *
   * It is not the same claim as `withdraw`, which also empties the halves
   * itself. Here the locals are already empty and this only says the emptiness
   * is meant, so the two guards that refuse an empty merge can tell it from an
   * unhydrated store. Passed in rather than read here, so this module stays
   * free of storage.
   */
  localCleared?: boolean;
  /**
   * The removal the user approved in the "This removes N of your M favorites"
   * prompt. Without it a publish that takes more than half of the list is held
   * (`'mass-removal'`) and nothing is signed. Issue #600.
   */
  confirmRemoval?: number;
  /**
   * "Restore them", the answer to `'private-missing'`: private entries that the
   * list lost go back into the encrypted half. Honoured only when this cycle
   * settles on private; otherwise the question stands. Never a stored state.
   */
  restorePrivate?: boolean;
}

/**
 * Encrypt the private half to the author's own key.
 *
 * The `payloadSurvivesAmber` check is a backstop for a bug, not a user-facing
 * state, which is why it throws rather than becoming a plan reason.
 * `encodePrivateFavorites` writes `?` as `\u003f` precisely so this can never
 * fire; if it ever does, the escaping has regressed and the alternative is
 * handing Amber a URI it will silently truncate at the first `?`, encrypting
 * the truncated text, and storing a private favorites list that is missing
 * everything after one item guid. A throw reaches the debounce's warn. A
 * truncated publish reaches the relays.
 */
async function encryptPrivateHalf(pubkey: string, tags: string[][]): Promise<{ content: string; plaintext: string }> {
  const plaintext = encodePrivateFavorites(tags);
  if (!payloadSurvivesAmber(plaintext)) {
    throw new Error(
      'favorites: private plaintext contains "?" after encoding — refusing to hand an '
      + 'external signer a payload it will truncate. encodePrivateFavorites has regressed.',
    );
  }
  return { content: await encryptForOwner(pubkey, requireNip44(), plaintext), plaintext };
}

/**
 * Take this device's favorites off the relays, and leave every other writer's
 * alone.
 *
 * Deliberately a separate export rather than a flag on the sync options the UI
 * can reach: it is the one path allowed past the wholesale-delete refusal, and
 * a caller that could set that flag by accident is a caller that can empty a
 * shared list. It still reads first, and it still refuses on an untrustworthy
 * read — "remove my entries" is not a licence to publish over a list we could
 * not see.
 */
export async function withdrawFavorites(
  opts: Omit<SyncOptions, 'withdraw'>,
): Promise<PublishedNote | null> {
  return syncFavorites({ ...opts, withdraw: true });
}

/**
 * Read → merge → publish, in one step. The read is what makes the write safe,
 * so they are never separated: a caller that could publish without reading is a
 * caller that can wipe another app's favorites.
 *
 * Returns null without recording anything in three cases: the read was
 * degraded, nothing changed, or the publish reached no relay. Losing a
 * republish is recoverable — the next toggle or page load retries it — whereas
 * publishing over a list we couldn't read is not.
 */
export async function syncFavorites(opts: SyncOptions): Promise<PublishedNote | null> {
  const stored: FavoritesPrivacy = opts.mode ?? 'public';
  // See `mode` in SyncOptions. A queued cycle can land after the user has turned
  // syncing off, and publishing then is the one thing the setting promises will
  // not happen. Returning null is the same "nothing recorded" answer every other
  // refusal gives, so nothing downstream writes a baseline off it.
  if (stored === 'off' && !opts.withdraw) return null;
  // Set when the private half stayed shut only because the session's bunker
  // has not reconnected yet: the refusal below is then the calm
  // 'private-withheld', which the hydrator's "read again when the signer is
  // back" answers, not a "couldn't open".
  let signerAbsent = false;
  // Set when the decrypt was not asked for at all (Amber, unattended): the
  // refusal below is then the calm 'private-withheld' too.
  let withheld = false;
  const read = await fetchFavoritesList(opts.pubkey, opts.relays, {
    decryptPrivate: !!opts.purpose,
    purpose: opts.purpose,
    plainCache: opts.plainCache,
    onSignerAbsent: () => { signerAbsent = true; },
    onWithheld: () => { withheld = true; },
  });

  // Signed out, or another account, while the signer held the read: `local()` is
  // somebody else's list now. `runHydrate` stops at the same place.
  if (opts.stillOurs && !opts.stillOurs()) return null;
  if (read.exists && !read.own.alone) opts.onOwnRelay?.(false, read);

  // THE LIST'S OWN ANSWER OUTRANKS THIS DEVICE'S SETTING.
  //
  // `visibility` is a fact about the list; `favPrivacy` is a preference held
  // per app and per device, and it rides in the kind:30078 settings backup, so
  // a stale one is restored on every sign-in on every device and both deploys.
  // Two apps therefore hold opposite answers about one shared event, and
  // letting whichever published last win is how a list flips halves with
  // nothing on screen. `effectiveListMode` is the whole decision, including
  // whether this cycle may say anything on the wire at all.
  const { mode: effective, stating } = effectiveListMode({
    stored,
    stated: read.list.visibility,
    // An answer for named entries is no answer about the list: it states nothing
    // new, because an entry that it leaves encrypted would then be in a list that
    // says public, and another writer moves it there.
    userChose: opts.userChose && !opts.covers,
    // An unreadable half is one we cannot move, so we may not claim to have.
    canReadPrivate: !read.privateUnreadable,
    privateIsEmpty: !read.privateUnreadable && read.privateTags.every((t) => t[0] !== 'i'),
  });
  const mode: FavoritesPrivacy = effective ?? stored;
  if (mode === 'off' && !opts.withdraw) return null;
  // THE PRESS WAS OVERRULED, SO THERE IS NOTHING TO DO FOR IT. The list states the
  // other mode, and only a writer that can open the encrypted half may change that
  // (`effectiveListMode`), so that half did not open. Going on would act on the
  // OPPOSITE of the answer.
  if (opts.userChose && !opts.withdraw && mode !== stored) {
    // With `covers` the half can be open: the list turned private meanwhile.
    if (read.privateUnreadable) opts.onDegraded?.(signerAbsent || withheld ? 'private-withheld' : 'private-unreadable');
    return null;
  }
  // WHAT MUST LEAVE EVERY RELAY: a removal, and a switch to Private while entries stand in plain
  // text. Neither is decided on a version that the app's own relay alone gave, and neither is done
  // when that relay alone took it. In review (2026-12-31) a removal made from its old copy, dated
  // now, went over a newer list on every relay that came back before the signature; and a switch
  // in an outage closed its dialog while the others still showed the whole list.
  const takesOff = !!opts.withdraw || (mode === 'private' && !!opts.userChose && read.tags.some((t) => t[0] === 'i'));
  if (takesOff && ownWordOnly(read, opts.relays.length)) {
    opts.onDegraded?.('degraded');
    console.warn('[favorites] only the own relay gave the list, so nothing is taken off');
    return null;
  }
  // The one press that makes private entries public, by its name.
  const chosePublic = mode === 'public' && !opts.withdraw && !!opts.userChose;

  // ONE local list, split by the mode. Withdrawal empties both, which is what
  // makes it a removal of exactly this device's baseline rather than of the
  // event: `mergeFavoritesList` only drops what the baseline claims.
  let all = opts.local();
  let trusted = opts.baseline();
  // WHAT ANOTHER WRITER KEEPS PRIVATE STAYS THAT WRITER'S, and only the encrypted
  // half can say what that is. So a public cycle that would add something reads it
  // first: from this device's copy when the bytes are the same (no signer needed,
  // because nothing is written there), else with one request, if the person lets the
  // app ask by itself. `purpose` set means it was asked for above: one press, one ask.
  // The half is used to SORT only. `read` still says unreadable, so `content` goes
  // back byte for byte. Still shut: `unsure`, held below.
  let half = read.privateList;
  let unsure: string[] = [];
  if (mode === 'public' && !opts.withdraw && !chosePublic) {
    const adds = () => newlyPublic(tagsFromList(mergeFavoritesList({
      read: read.list,
      local: splitKnownPrivate(all, trusted, read.tags).open,
      baseline: baselineHalf(trusted, 'public'),
    })), read.tags, opts.answeredPublic);
    if (read.privateUnreadable && adds().length > 0) {
      const copy = opts.plainCache?.get(read.content);
      const copied = copy == null ? null : decodePrivateFavorites(copy);
      if (copied) half = parseFavoritesList(copied);
      else if (!opts.purpose && opts.mayAskAlone?.()) {
        const opened = await readPrivateHalf(opts.pubkey, read.content, {
          decryptPrivate: true, purpose: 'unattended', plainCache: opts.plainCache,
          onSignerAbsent: () => { signerAbsent = true; },
        });
        if (opts.stillOurs && !opts.stillOurs()) return null;
        half = opened.privateList;
        all = opts.local(); // the signer can hold it for a while
        trusted = opts.baseline();
      }
      if (!half) unsure = adds();
    }
    const { ours, theirs } = splitTheirs(all, half, trusted, read.tags);
    if (theirs !== EMPTY_LOCAL) opts.onTheirs?.(theirs);
    all = ours;
  }
  // GOING PUBLIC FOLDS THE WHOLE LIST TOO, AND ONLY A PRESS DOES IT.
  //
  // private → public is a disclosure: it publishes `i` tags relays index and
  // cannot be taken back. So it needs the user choosing public right now, in an
  // app that can read the other half.
  //
  // NARROWER THAN THE SPEC, ON PURPOSE: there, a writer that can read both
  // halves converges toward the stated mode by itself. With that, a heart press
  // could move the encrypted half because another writer changed the tag. A move
  // that waits for a press loses nothing. An answer that
  // `covers` named entries folds nothing: what it did not name stays encrypted.
  const licensedPublic = chosePublic && !opts.covers && !read.privateUnreadable && (read.list.visibility === 'public' || stating === 'public');
  // Every other public cycle leaves what is known as private out of the public
  // half, whether or not the encrypted one opened: see `splitKnownPrivate`.
  const split = mode === 'public' && !opts.withdraw && !chosePublic
    ? splitKnownPrivate(all, trusted, read.tags)
    : { open: all, hidden: EMPTY_LOCAL };
  const publicLocal = opts.withdraw || mode === 'private' ? EMPTY_LOCAL : split.open;
  const privateLocal = opts.withdraw ? EMPTY_LOCAL : mode === 'private' ? all : split.hidden;

  // TWO PRESSES COVER EVERYTHING THIS DEVICE HOLDS: "restore them", and an
  // answer in the privacy dialog, in either direction. With the old private
  // claims the merge reads the entries an emptied half lost as removed
  // elsewhere, so a switch to Private, which is what the notice of a public
  // list tells the user to do, was refused or left them out.
  //
  // A restore counts only when THIS READ settled on private: another app can
  // state the list public between the question and the press. And it is for
  // this cycle only, so a denied signature leaves the claims and the question.
  // A half that did not open keeps its claims: they may all still be in it.
  const coversHeld = !opts.withdraw && !opts.covers && !!(opts.userChose || (opts.restorePrivate && mode === 'private'));
  const baseline = !coversHeld
    ? (opts.withdraw ? withdrawalClaims(trusted) : trusted)
    : read.privateUnreadable ? { ...trusted, privateHere: [] } : withoutPrivateClaims(trusted, all);
  const merged = mergeFavoritesList({
    read: read.list,
    local: publicLocal,
    baseline: baselineHalf(baseline, 'public'),
  });
  // Null, not an empty merge, when we could not read it — the difference is
  // "carry these bytes" versus "there is nothing there", and only one of those
  // is safe to act on.
  const privateMerged = read.privateUnreadable
    ? null
    : mergeFavoritesList({
      read: read.privateList ?? EMPTY_PARSED,
      local: privateLocal,
      baseline: baselineHalf(baseline, 'private'),
    });

  // GOING PRIVATE TAKES THE WHOLE LIST — spec vector 13.
  //
  // Everything left in the public half after the merge above is another
  // writer's: ours was just removed from it, because the baseline claims it and
  // `publicLocal` is empty. The spec requires it to move too, and the asymmetry
  // is what makes that safe — public → private only ever REDUCES exposure and
  // is reversible by anything that can decrypt, while private → public is a
  // disclosure and stays limited to what our baseline claims.
  //
  // Without this the user gets "97% private": a choice the format honoured for
  // most of their list, with nothing on screen naming the part it did not.
  //
  // `foldHalves`, never a concatenation — see its own note, and vector 15.
  //
  // The moved entries are deliberately NOT claimed in the baseline. Nothing
  // local backs them, so a claim would read as our own removal on the next
  // cycle and delete them.
  const movingWholeList = WHOLE_LIST_PRIVACY_MOVE && mode === 'private'
    && !opts.withdraw && privateMerged !== null;

  const movingWholePublic = licensedPublic && privateMerged!.nodes.length > 0;

  // A MOVE BETWEEN HALVES IS A MERGE, NOT A COPY, AND IT FOLDS ON THE READ SIDE.
  //
  // Both halves above were merged against a local list split by the mode, which
  // hands the half we are NOT in `EMPTY_LOCAL`. That is right for an ordinary
  // cycle and wrong for a move, in two ways at once. It turns the append pass
  // off — wanted, since the receiving merge appends what we hold, once — but it
  // takes the `held` set with it, and the removal test needs that set: without
  // it every entry in the emptying half reads as unheld, so the whole half is
  // dropped and re-appended by the receiving merge in LOCAL order. The wire
  // order is the data, and it was gone before the fold ever ran. Spec vector 30.
  //
  // So the emptying half is re-merged against the REAL local state with
  // `append: false`, and the result is folded into the receiving half's READ,
  // before that half's append pass rather than after it. The entries this
  // device holds are then already present and are appended once, where they
  // belong. `foldHalves`, never a concatenation — see its own note, and vector 15.
  //
  // The removal tests run on both merges, which is the point: an entry we claim
  // in the emptying half and no longer hold is an unfavorite the user made
  // here, and carrying it across is permanent — the baseline written beside the
  // move cannot claim what this device does not hold, so no later cycle can
  // drop it. Spec vector 29.
  //
  // `merged` and `privateMerged` stay exactly as they are: `movingWholePublic`
  // reads `privateMerged.nodes.length`, and that count is the one that answers
  // "is there anything in there to disclose" after removals.
  const moving = movingWholeList || movingWholePublic
    ? mergeFavoritesList({
      read: movingWholeList ? read.list : (read.privateList ?? EMPTY_PARSED),
      local: all,
      baseline: baselineHalf(baseline, movingWholeList ? 'public' : 'private'),
      append: false,
    })
    : null;

  const activeMerged = movingWholeList
    ? mergeFavoritesList({
      read: foldHalves(read.privateList ?? EMPTY_PARSED, moving!),
      local: all,
      baseline: baselineHalf(baseline, 'private'),
    })
    : movingWholePublic
      ? EMPTY_PARSED
      : privateMerged;
  const publicMerged = movingWholeList
    ? EMPTY_PARSED
    : movingWholePublic
      ? mergeFavoritesList({
        read: foldHalves(read.list, moving!),
        local: all,
        baseline: baselineHalf(baseline, 'public'),
      })
      : merged;

  const plan = planFavoritesPublish({
    merged: publicMerged,
    readTags: read.tags,
    exists: read.exists,
    trustworthy: read.trustworthy,
    local: publicLocal,
    mode,
    privateMerged: activeMerged,
    readPrivateTags: read.privateTags,
    readContent: read.content,
    privateUnreadable: read.privateUnreadable,
    privateLocal,
    // What this device HOLDS, before the mode split. `local` and `privateLocal`
    // are that same list split, so neither answers the question the inactive
    // half's claims turn on. Empty on a withdrawal, which claims nothing.
    held: opts.withdraw ? EMPTY_LOCAL : all,
    // Both provenances of an emptiness a person asked for: the withdrawal
    // dialog, and unfavoriting the whole list. See `emptyIsIntentional`.
    emptyIsIntentional: opts.withdraw || opts.localCleared,
    // Narrower than `emptyIsIntentional`, and the baseline needs the narrower
    // claim: a withdrawal feeds NEITHER half, so neither may be recomputed from
    // its merge, while an ordinary delete-all still feeds (and empties) the
    // active one.
    withdraw: opts.withdraw,
    previousBaseline: baseline,
    stating,
    // How many relays said "no list". Consulted only when the read found none,
    // i.e. when this publish would CREATE the list. Issue #600.
    absence: { answered: read.answered, asked: opts.relays.length },
    sawList: opts.sawList?.() ?? false,
    removalConfirmed: opts.confirmRemoval,
    // A bunker signs through one NIP-46 request, which cannot carry a private
    // half past this line at all — see PRIVATE_PLAINTEXT_WARN.
    privateMax: isBunkerActive() ? PRIVATE_PLAINTEXT_WARN : undefined,
  });
  // This cycle paints nothing, so it may not claim what another app added.
  const claims = claimsHeldHere(plan.baseline, all, trusted);

  if (plan.reason === 'degraded') {
    opts.onDegraded?.(plan.reason);
    console.warn('[favorites] skipping publish — could not read the current list');
    return null;
  }

  // Withheld, and it MUST be reported like a degraded read rather than falling
  // through to the `!plan.publish` branch below. That branch records the
  // baseline, and recording an empty baseline here is what would make the
  // refusal useless: the next cycle would diff against "we published nothing",
  // conclude there is nothing to remove, and quietly agree with the empty list
  // it just declined to write. `onDegraded` also surfaces <FavoritesSyncNotice>,
  // because a guard that silently withholds is indistinguishable from a broken
  // one — that is the same rule the degraded branch above exists for.
  if (plan.reason === 'wholesale-delete') {
    opts.onDegraded?.(plan.reason);
    console.warn(
      '[favorites] REFUSING to publish — the merge came out empty over a list that is not. '
      + 'This device is holding no favorites while the relay holds some, which is what an '
      + 'unhydrated store looks like as much as a real "remove everything".',
    );
    return null;
  }

  // The private half is a blob we never decoded, and this publish would have to
  // write over it. Same shape as a degraded read — keep local state, publish
  // nothing, record NO baseline — and the same reason for reporting it: the
  // user cannot otherwise tell "hidden here by choice" from "this app has not
  // been able to open it", and both render as a shorter list.
  if (plan.reason === 'private-unreadable') {
    opts.onDegraded?.(signerAbsent || withheld ? 'private-withheld' : plan.reason);
    console.warn(
      '[favorites] REFUSING to publish — this list has an encrypted half we could not read, '
      + 'and this change would replace it. Carried verbatim instead.',
    );
    return null;
  }

  // Most of the list would leave it. Held for the user's answer, and reported
  // like the refusals above: no baseline, no signer prompt. The count travels
  // with it, because the question the notice asks is "remove 79 of 81?", and
  // that is the one thing no signer's approval sheet shows. Issue #600.
  // No list on the relays, but this device saw one: the read missed it. A ♡
  // here used to CREATE a list holding only what was new. Issue #600.
  if (plan.reason === 'create-held') {
    opts.onDegraded?.(plan.reason);
    console.warn('[favorites] HOLDING this publish — no list on the relays, but this device saw one, '
      + 'so the read missed it. Not creating a new list.');
    return null;
  }

  // The private half came back empty while this device still holds private
  // favorites it agreed were in it. Held for the user's answer, like the
  // removal below — see `missingPrivateEntries`. No baseline: recording this
  // plan's would disown them, and the next cycle would then append them back
  // without anyone having been asked.
  if (plan.reason === 'private-missing') {
    opts.onDegraded?.(plan.reason, plan.removal);
    console.warn(
      `[favorites] HOLDING this publish — the list's private half is empty, and this device `
      + `still holds ${plan.removal.removed} private favorite(s) it last agreed were in it. `
      + 'Waiting for the user to restore them or remove them here.',
    );
    return null;
  }

  if (plan.reason === 'mass-removal') {
    opts.onDegraded?.(plan.reason, plan.removal);
    console.warn(
      `[favorites] HOLDING this publish — it removes ${plan.removal.removed} of the `
      + `${plan.removal.total} entries on the list. Waiting for the user to confirm.`,
    );
    return null;
  }

  if (plan.reason === 'private-too-large') {
    opts.onDegraded?.(plan.reason);
    console.warn(
      '[favorites] REFUSING to publish — the private half is over the NIP-44 plaintext '
      + 'ceiling, and a payload past it reads back as EMPTY on an older signer rather than '
      + 'as an error.',
    );
    return null;
  }

  if (!plan.publish) {
    // Nothing to say: the relay already holds exactly these bytes. Still record
    // the baseline — without it the first unfavorite on this device has nothing
    // to diff against and silently fails to propagate.
    opts.onMayAdd?.(mayAddUnasked({ exists: read.exists, tags: read.tags, mode }) ? stored : null);
    opts.onSynced(claims);
    return null;
  }

  // THE ENCRYPTED HALF DID NOT OPEN, AND THIS WOULD ADD TO THE PUBLIC ONE. Nobody
  // can say here whether an added entry is private in there, and a public tag
  // cannot be taken back: held for the user, who can open the half or answer for
  // the entries named (`answeredPublic`).
  if (unsure.length > 0) {
    opts.onDegraded?.('private-unknown', { removed: unsure.length, total: unsure.length, named: unsure });
    console.warn(`[favorites] HOLDING this publish — the encrypted half did not open, so ${unsure.length} new favorite(s) could be private in it.`);
    if (signerAbsent) opts.onSignerAbsent?.();
    return null;
  }

  // A LATER ANSWER WINS. The setting turned to "Not on Nostr", or to Private under
  // a public cycle, while the signer held the read, the encryption or the
  // signature: nothing goes out.
  const overruled = () => {
    const setting = opts.settingNow?.() ?? stored;
    if (opts.withdraw || setting === stored || !(setting === 'off' || (setting === 'private' && mode === 'public'))) return false;
    console.warn(`[favorites] skipping publish — the setting changed to ${setting} while this cycle ran`);
    return true;
  };
  if (overruled()) return null;

  // Whatever path led here: see `unansweredPublic`. What the encrypted half of THIS
  // read holds is private too, also when an answer names its entries: another
  // device can have put one there since the confirmation counted them.
  const unanswered = chosePublic && !opts.covers ? 0 : unansweredPublic({
    tags: plan.tags,
    readTags: read.tags,
    known: [...knownPrivate(trusted), ...claimsOfList(half ?? EMPTY_PARSED)],
    covered: opts.covers ?? [],
  });
  if (unanswered > 0) {
    opts.onDegraded?.('private-missing', { removed: unanswered, total: unanswered });
    console.warn(`[favorites] HOLDING this publish — ${unanswered} private favorite(s) would become public tags with no answer for them.`);
    return null;
  }

  // **Ask whether we can encrypt BEFORE trying to, or the failure is silent.**
  // `readPrivateHalf` only reaches its own `getNip44()` guard when `content` is
  // non-empty, so a FIRST private publish (`content === ''`) never establishes
  // that the signer can encrypt at all. `requireNip44()` inside
  // `encryptPrivateHalf` then throws, and the throw is not a
  // `NoRelayAcceptedError`, so it leaves this function entirely: no
  // `onDegraded`, no `PublishReason`, no notice — on the background path just
  // one line in `createScheduledPublish`'s console warn, while the user's
  // favorites quietly stop propagating. It is the same state as
  // 'private-unreadable', which does get a reason and a notice, so it gets the
  // same treatment.
  if (plan.encryptPrivate && plan.privateTags && !getNip44()) {
    opts.onDegraded?.('private-unreadable');
    console.warn(
      '[favorites] this signer cannot NIP-44 encrypt, so the private half cannot be written — '
      + 'keeping local favorites as-is and publishing nothing',
    );
    return null;
  }

  const encrypting = !!(plan.encryptPrivate && plan.privateTags);
  try {
    const encrypted = plan.encryptPrivate && plan.privateTags
      ? await encryptPrivateHalf(opts.pubkey, plan.privateTags)
      : null;
    if (encrypted && overruled()) return null; // the signer can hold this one too
    const content = encrypted ? encrypted.content : plan.content;
    // A refusal by `owner` (WrongSignerError) rethrows below like a signer's
    // "no": `onSynced` does not run, so the baseline still lacks the change and
    // this account's next cycle publishes it under its own key, as #785 keeps
    // a mute change.
    const published = await publishFavoritesTags(plan.tags, content, opts.relays, read.updatedAt, opts.pubkey, takesOff ? { send: afterList(overOwn(read).send), alone: false } : overOwn(read),
      async () => { if (overruled()) throw new OverruledError(); });
    // Off the app's own relay alone is not "off the relays".
    if (takesOff) assertRemoved(published, opts.withdraw ? 'favorites removal' : 'favorites');
    // This line is why `assertPublished` exists: the baseline is a promise that
    // `local` will keep asserting these ids, and it may only be made about an
    // event that actually landed.
    opts.onMayAdd?.(mayAddUnasked({ exists: true, tags: plan.tags, mode }) ? stored : null);
    // Taken off with a relay of the list: these claims are the agreed ones, and no older ones count.
    if (read.own.alone) opts.onOwnRelay?.(!takesOff, read);
    opts.onSynced(claims);
    // Our own write: the next load reads these exact bytes back, and must not
    // spend a signer request to learn what it just encrypted.
    if (encrypted) opts.plainCache?.put(encrypted.content, encrypted.plaintext);
    return published;
  } catch (e) {
    if (e instanceof OverruledError) return null;
    // A private half too large for the bunker's request, found where the
    // request was built (the public tags count too, so `privateMax` alone
    // cannot rule it out). It is the size refusal, reported as one: before
    // this it rethrew to a console line and the favorites stopped syncing
    // with nothing on screen.
    if (encrypting && bunkerRequestTooLarge(e)) {
      opts.onDegraded?.('private-too-large');
      console.warn('[favorites] the signer request for this private half is too large to send — nothing published');
      return null;
    }
    // Only the reached-nobody case is a relay problem. A signing rejection is
    // the user saying no, and reporting that as "couldn't reach the relays"
    // would be a lie — it rethrows to the debounce's own warn instead.
    if (!(e instanceof NoRelayAcceptedError)) throw e;
    opts.onDegraded?.('degraded');
    console.warn('[favorites] publish reached no relay — baseline unchanged, next toggle retries');
    return null;
  }
}

// The debounce that used to live here now sits in `favorites-sync.ts`, next to
// the serializer it has to compose with: every cycle must be both debounced AND
// queued behind any other in-flight cycle, and a scheduler exported from here
// would be a second, unserialized way in. This module can't import
// favorites-sync (that's the cycle it exists to avoid), so the pair lives
// there. See `serializeFavoritesCycle`.
