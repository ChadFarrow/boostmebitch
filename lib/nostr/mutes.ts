import type { Event, EventTemplate } from 'nostr-tools';
import { escapeJsonForAmber } from './amber-safe-text';
import { assertPublished, encryptForOwner, signAndPublish, SignStoppedError, unlessStopped } from './publish';
import {
  getNip04,
  getNip44,
  decryptWithTimeout,
  nip04DecryptWithTimeout,
  UnattendedDecryptRefused,
  listDecryptOnLoadOk,
  waitForListSigner,
  type DecryptPurpose,
} from './signer';
import { collectEventsDetailed, fetchLatestEventDetailed } from './event-queries';
import { supersedes } from './read-trust';
import { createScheduledPublish } from './debounced-publish';

// NIP-51 mute list (kind:10000).
//
// The same event holds two parallel lists:
//   - PUBLIC mutes: tag entries on the event itself (anyone can read).
//   - PRIVATE mutes: an encrypted JSON array of tag entries inside
//     `event.content`. Only the author can decrypt, with their own pubkey.
//
// THE PRIVATE HALF IS NOT ALWAYS NIP-04, and assuming it was is what this
// module got wrong. NIP-51 originally specified NIP-04 and later moved private
// list items to NIP-44, so the relays hold a mixture; a few clients leave the
// tags unencrypted there altogether. `classifyMuteContent` decides which from
// the bytes before any signer is asked, and `privateCipher` carries the answer
// through to the republish so we never re-encode somebody else's list. See
// ./mute-state.ts for why the order of those tests matters.
//
// Damus and most modern Nostr clients default to the private form, so we
// must read and write both to interoperate. We only manage `p` tags; non-`p`
// entries (e.g. `e` thread mutes, `t` hashtags, `word` keywords) round-trip
// untouched on either side so we never clobber another client's work.

export const MUTES_KIND = 10000;

// The shape and its empty constructor live in ./mute-state, an import-free leaf,
// so lib/storage.ts can share them without closing a storage → mutes → relays →
// storage cycle. Re-exported here so this module stays the one place the rest of
// the app imports mute types from.
export {
  emptyMuteState,
  classifyMuteContent,
  parseMuteTags,
  privateHalfAlreadyOpened,
  type MuteEdits,
  type MuteListState,
  type MuteCipher,
} from './mute-state';
import {
  applyMuteEdits, classifyMuteContent, hasMuteEdits, knownMuteVersion, mayWriteMutes, parseMuteTags, pruneMuteEdits,
  reconcileMutes, waitsForPrivateHalf, writableMuteEdits,
} from './mute-state';
import type { MuteEdits, MuteListState, MuteCipher } from './mute-state';

/** Union of public + private p-tags. This is what feed surfaces filter against. */
export function unionMutedPubkeys(state: MuteListState): Set<string> {
  return new Set([...state.publicPubkeys, ...state.privatePubkeys]);
}

function partitionTags(tags: string[][]): { pubkeys: string[]; other: string[][] } {
  const pubkeys: string[] = [];
  const other: string[][] = [];
  const seen = new Set<string>();
  for (const tag of tags) {
    if (tag[0] === 'p' && typeof tag[1] === 'string' && tag[1]) {
      if (!seen.has(tag[1])) {
        seen.add(tag[1]);
        pubkeys.push(tag[1]);
      }
    } else {
      other.push(tag);
    }
  }
  return { pubkeys, other };
}

/**
 * Fetch the user's kind:10000 from the relays and decode both its public
 * tags and (best-effort) its encrypted private content.
 *
 * `list: null` with `trustworthy: false` means that NOTHING ANSWERED, never that there
 * is no list. For the screen only: this read stops a grace period after its first event,
 * so a publish reads again (`saveMuteList`).
 *
 * WHICH CIPHER IS DECIDED FROM THE BYTES, not assumed. `classifyMuteContent`
 * answers `'plaintext'`, `'nip04'`, `'nip44'` or `'unknown'`, and the verdict is
 * recorded on the returned state as `privateCipher` so the republish writes the
 * form it read. A `'plaintext'` half needs no signer at all.
 *
 * If the content is non-empty but we cannot open it — the signer doesn't expose
 * the cipher it is written in, we declined to ask, the decrypt failed, or the
 * plaintext was not a tag array — the raw ciphertext is parked in
 * `unreadablePrivateContent` so a future republish preserves it verbatim
 * instead of clobbering private mutes set in another client (e.g. Damus).
 *
 * `decryptPrivate: false` parks the blob WITHOUT asking the signer, and is
 * not an optimization — it is how a caller declines to spend a user-facing
 * approval prompt. A decrypt is a signer round trip, and on Amber or a
 * phone-hosted bunker that round trip leaves the browser entirely. Callers that
 * run without the user having asked for anything (page-load hydration) pass
 * `false`; callers acting on something the user just did pass the default
 * `true`. The parked blob is the same first-class state the no-cipher path
 * already produces, so a later republish still round-trips the private list
 * verbatim. **It does not suppress the `'plaintext'` branch**, which spends no
 * prompt because it needs no signer.
 *
 * `purpose` rides down to `decryptWithTimeout` on the NIP-44 branch, which
 * refuses an `'unattended'` decrypt on Amber as a backstop. It belongs to the
 * CALL, never hardcoded here — see the note on `decryptWithTimeout`.
 *
 * A half we DID open records the ciphertext it came from in
 * `knownPrivateContent`, so a later load can recognize the same document and
 * reuse this device's plaintext instead of asking again. See
 * `privateHalfAlreadyOpened` in ./mute-state.
 *
 * `alreadyOpened(content)` is asked BEFORE the signer is, and a yes parks the
 * blob without decrypting it — the hydrator's reopen path then takes this
 * device's plaintext, exactly as it does on a load that may not decrypt at all.
 * It matters on the loads that MAY: since a user's unlock became a standing
 * permission (`listDecryptOnLoadOk`), every cold start decrypted the same
 * unchanged ciphertext again, which is a prompt on every start for a signer
 * that approves each request by hand. A callback, not a value read up front:
 * it is evaluated after the relay answered, with nothing awaited between it
 * and the hydrator's own read of the cache, so the two cannot disagree.
 */
export async function fetchMutedPubkeys(
  pubkey: string,
  queryRelays: string[],
  opts?: MuteReadOptions,
): Promise<{ list: MuteListState | null; trustworthy: boolean }> {
  try {
    const { event, trustworthy } = await fetchLatestEventDetailed(queryRelays, muteFilter(pubkey), undefined, muteExpect(pubkey));
    return { list: event ? await decodeMuteEvent(event, opts) : null, trustworthy };
  } catch {
    return { list: null, trustworthy: false };
  }
}

const muteFilter = (pubkey: string) => ({ kinds: [MUTES_KIND], authors: [pubkey], limit: 1 });
const muteExpect = (pubkey: string) => ({ kinds: [MUTES_KIND], pubkey });

export interface MuteReadOptions {
  decryptPrivate?: boolean;
  purpose?: DecryptPurpose;
  alreadyOpened?: (content: string) => boolean;
  /** Asked right before the signer is. False: the person turned the mute list off meanwhile. */
  stillOn?: () => boolean;
  /**
   * Called when the half was left shut because the session's bunker is not
   * connected (yet) — not a refusal, not a cipher this signer lacks. The
   * hydrator says that calmly and opens the half when the signer is back.
   */
  onSignerAbsent?: () => void;
  /**
   * Called when the decrypt was refused before it was sent, because it was
   * unattended on a signer that leaves the page (`UnattendedDecryptRefused`).
   * Nothing was asked, so the hydrator reports the half as withheld, never as
   * "couldn't open".
   */
  onWithheld?: () => void;
}

/** One kind:10000 event as a list: see `fetchMutedPubkeys`. Never throws. */
async function decodeMuteEvent(newest: Event, opts?: MuteReadOptions): Promise<MuteListState> {
  const pubkey = newest.pubkey;
  const decryptPrivate = opts?.decryptPrivate ?? true;
  const purpose: DecryptPurpose = opts?.purpose ?? 'unattended';
  const { pubkeys: publicPubkeys, other: publicOtherTags } = partitionTags(newest.tags);

  let privatePubkeys: string[] = [];
  let privateOtherTags: string[][] = [];
  let unreadablePrivateContent: string | undefined;
  let privateCipher: MuteCipher | undefined;
  // Set ONLY where the half was actually decoded, and set to the ciphertext we
  // decoded rather than to a flag: the next cold start compares it byte for
  // byte against what the wire is carrying, which is the only thing that makes
  // reusing this device's plaintext safe. Every `park()` below leaves it
  // undefined, and so does the catch.
  let knownPrivateContent: string | undefined;

  if (newest.content) {
    privateCipher = classifyMuteContent(newest.content);
    // One park for every way of not reading it, so the blob is preserved
    // byte-for-byte on republish whichever way we failed.
    const park = (why: string) => {
      unreadablePrivateContent = newest.content;
      console.info(`[mutes] private mute list left unread — ${why}`);
    };

    if (privateCipher === 'plaintext') {
      // Not encrypted at all. No signer, no prompt, and so no reason to
      // honour `decryptPrivate` — that flag exists to avoid spending an
      // approval, and this branch spends none.
      const tags = parseMuteTags(newest.content);
      if (tags) {
        const split = partitionTags(tags);
        privatePubkeys = split.pubkeys;
        privateOtherTags = split.other;
        knownPrivateContent = newest.content;
      } else {
        park('it looked like a plaintext tag array and did not parse as one');
      }
    } else if (privateCipher === 'unknown') {
      park('this app does not recognize the shape of its content');
    } else if (opts?.alreadyOpened?.(newest.content)) {
      // Not a failure to read: the exact bytes this device decoded before.
      // Parked so the hydrator's reopen path reuses that plaintext.
      park('this device already opened this exact ciphertext — reusing it, not asking the signer');
    } else if (!decryptPrivate) {
      park('not spending a signer prompt here — the local cache still filters');
    } else if (!await waitForListSigner()) {
      // A bunker session whose signer has not answered since this page
      // loaded. Asking `window.nostr` instead would ask ANOTHER signer (a
      // Safari extension), and "no cipher" is not this signer's fault — see
      // `activeNostr` in ./signer.
      park('the signer is not connected yet — opening it when the signer is back');
      opts?.onSignerAbsent?.();
    } else if (opts?.stillOn?.() === false) {
      park('the mute list was turned off on this device');
    } else {
      const api = privateCipher === 'nip44' ? getNip44() : getNip04();
      if (!api) {
        park(`the signer does not expose ${privateCipher.toUpperCase().replace('NIP', 'NIP-')}`);
      } else {
        try {
          // Bounded, not bare. A NIP-07 extension in Safari can have its
          // background killed while the relay query above is in flight, and the
          // decrypt issued afterwards then never settles — no rejection, no
          // error, just a promise that stays pending. `hydrateMutes` awaits
          // this, and its caller swallows failures, so the whole mute list is
          // lost in silence. A timeout turns that into the park below, which
          // preserves the ciphertext verbatim and keeps this device's cached
          // private entries.
          //
          // The NIP-44 branch goes through `decryptWithTimeout` instead, which
          // adds the same bound plus the refusal that stops an unattended
          // Amber decrypt rendering a plaintext the user never asked to see.
          //
          // `bunkerApproval`: a phone signer that holds the request until
          // its user taps answers after the 10 s cap, and the late answer was
          // dropped under "couldn't open" — see `DecryptWaitOptions`.
          const plaintext = privateCipher === 'nip44'
            ? await decryptWithTimeout(pubkey, newest.content, purpose, { bunkerApproval: true })
            : await nip04DecryptWithTimeout(pubkey, newest.content, purpose, { bunkerApproval: true });
          const tags = parseMuteTags(plaintext);
          if (tags) {
            const split = partitionTags(tags);
            privatePubkeys = split.pubkeys;
            privateOtherTags = split.other;
            knownPrivateContent = newest.content;
          } else {
            // A decrypt that "succeeded" against the wrong key looks exactly
            // like this. Parking is the whole point: the shipping code took
            // the empty list and left the blob unparked, so the next
            // republish wrote `content: ''` over another client's mutes.
            park('it decrypted to something that is not a tag array');
          }
        } catch (e) {
          unreadablePrivateContent = newest.content;
          if (e instanceof UnattendedDecryptRefused) {
            opts?.onWithheld?.();
            console.info('[mutes] private mute list left unread — not opened unattended on this signer');
          } else {
            console.warn(
              `[mutes] ${privateCipher} decrypt failed — preserving as opaque blob:`,
              (e as Error)?.message ?? e,
            );
          }
        }
      }
    }
  }

  return {
    publicPubkeys,
    publicOtherTags,
    privatePubkeys,
    privateOtherTags,
    unreadablePrivateContent,
    knownPrivateContent,
    privateCipher,
    updatedAt: newest.created_at,
  };
}

/** One account's block list, as the store and the disk hold it (`muteJob`, lib/store.ts). */
export interface MuteSaveJob {
  npub: string;
  pubkey: string;
  /** Is this account still the one signed in? Asked again after every wait. */
  signedIn: () => boolean;
  /** Is the switch "Mute list" on for this account (`storage.nostrSync`)? Asked again too. */
  syncOn: () => boolean;
  /** Read at the moment of use, never before a wait: a press can land in between. */
  load: () => { saved: MuteListState; edits: MuteEdits | null; keptHere: boolean };
  store: (list: MuteListState, edits: MuteEdits) => void;
  /** The signer cannot encrypt, so blocks stay on this device (true), or none does. */
  keptHere: (kept: boolean) => void;
  /** Null: nothing waits any more. Else why the changes are still only on this device. */
  unsaved: (why: MuteUnsaved | null) => void;
}

/** `read`: no read could be trusted, or the one that was signed is old. `signer`: it is not connected.
 *  `save`: it said no, or no relay took the list. `shut`: the private half is not open. */
export type MuteUnsaved = 'read' | 'signer' | 'save' | 'shut';

class MuteWaitError extends Error {
  constructor(readonly why: 'read' | 'signer', message: string) { super(message); this.name = 'MuteWaitError'; }
}

/**
 * Refuse a list whose account is no longer the one signed in (#785). The signer
 * is whatever is active NOW, and kind:10000 is replaceable: account A's list
 * signed by account B's key replaces B's list, with no undo.
 *
 * A refusal loses no change: it waits on this device under its own account
 * (`storage.muted.edits`), and that account's next sign-in here sends it.
 *
 * And stop when the person turned "Mute list" off meanwhile: from then on nothing is asked
 * of the signer and nothing goes out. The changes wait here until it is on again.
 */
function assertMaySave(job: MuteSaveJob): void {
  if (!job.syncOn()) throw new SignStoppedError();
  if (job.signedIn()) return;
  throw new Error(
    'its account signed out or was switched first. The change is saved on this device '
    + 'and is published the next time that account signs in here',
  );
}

/**
 * The cipher the private half goes out in, and the signer's hand for it (null: none).
 *
 * **IT IS THE CIPHER THAT WAS READ.** `privateCipher` carries what the wire had, and
 * rewriting a NIP-44 list as NIP-04 (or the reverse) makes it unreadable to the client
 * that wrote it — a silent loss on someone else's device, from a publish that looks
 * successful here. So a signer without it does NOT swap to the other one. With none
 * read, this app is creating the half and prefers NIP-44: NIP-51 specifies it today.
 * A half read as plaintext is malformed, not another writer's choice, and re-encoding
 * it loses nothing: treated as none.
 */
function privateCipherFor(list: MuteListState) {
  const nip44 = getNip44();
  const nip04 = getNip04();
  const cipher: 'nip04' | 'nip44' = list.privateCipher === 'nip04' || list.privateCipher === 'nip44'
    ? list.privateCipher
    : nip44 || !nip04 ? 'nip44' : 'nip04';
  return { cipher, api: cipher === 'nip44' ? nip44 : nip04 };
}

/** `encryptForOwner`, awaited where it is called: `check:mutes` reads that form. */
async function encryptPrivateHalf(pubkey: string, api: Parameters<typeof encryptForOwner>[1], plaintext: string): Promise<string> {
  return await encryptForOwner(pubkey, api, plaintext);
}

/**
 * Sign and publish `list`, dated after the version it replaces. Returns that version as
 * this device now knows it. Throws unless a relay took it.
 *
 * A private half we never opened (`unreadablePrivateContent`) goes out unchanged, so we
 * don't destroy private mutes we couldn't decrypt. A PRIVATE ENTRY NEVER GOES OUT IN
 * CLEAR: with no cipher the half goes out as this device read it.
 */
async function publishMuteList(job: MuteSaveJob, list: MuteListState, relays: string[], stop: AbortSignal): Promise<MuteListState> {
  // A BUNKER THAT IS STILL RECONNECTING IS NOT A SIGNER WITHOUT A CIPHER, and the page may
  // have another signer that would sign (`activeNostr` in ./signer, `e2e:mutes` 5k D).
  if (!await unlessStopped(waitForListSigner(), stop)) throw new MuteWaitError('signer', 'the signer is not connected — nothing published');
  // Before the encrypt, which is the first thing here that asks a signer.
  assertMaySave(job);
  const tags: string[][] = [...list.publicOtherTags, ...list.publicPubkeys.map((pk) => ['p', pk])];

  let content = '';
  let privateCipher = list.privateCipher;
  if (list.unreadablePrivateContent) {
    content = list.unreadablePrivateContent;
  } else if (list.privatePubkeys.length > 0 || list.privateOtherTags.length > 0) {
    const { cipher, api } = privateCipherFor(list);
    if (api) {
      // Escaped, not encoded: another client reads this half, so it must stay
      // plain JSON, and `\u003f` is `?` to every JSON reader while being no `?`
      // to Amber's URI splitter. A muted word with a question mark otherwise
      // fails the whole publish on Android — see lib/nostr/amber-safe-text.ts.
      const plaintext = escapeJsonForAmber(JSON.stringify([
        ...list.privateOtherTags,
        ...list.privatePubkeys.map((pk) => ['p', pk]),
      ]));
      content = await unlessStopped(encryptPrivateHalf(job.pubkey, api, plaintext), stop);
      assertMaySave(job);
      privateCipher = cipher;
    } else if (list.privateCipher !== undefined) {
      // The relays hold a private half. Without its exact bytes an empty
      // `content` would delete it, so publish nothing: the change stays here.
      if (!list.knownPrivateContent) {
        throw new Error('the signer cannot encrypt and the private half on the relays is not known here — nothing published');
      }
      content = list.knownPrivateContent;
    }
  }

  const template: EventTemplate = {
    kind: MUTES_KIND,
    // Later than the version it replaces, also when both fall in one second or the other
    // app's clock is ahead: on a tie the relays keep the lower id, which may be the old one.
    created_at: Math.max(Math.floor(Date.now() / 1000), list.updatedAt + 1),
    tags,
    content,
  };
  // A signer can take minutes, and a load meanwhile can bring a newer list. Then this one is old.
  const beforePublish = async () => {
    if (!job.syncOn()) throw new SignStoppedError();
    if ((job.load().edits?.at ?? 0) > list.updatedAt) throw new MuteWaitError('read', 'a newer list arrived while the signer had this one — nothing published');
  };
  const note = assertPublished(await signAndPublish(template, relays, { signal: stop, owner: job.pubkey, beforePublish }), 'mutes');
  return {
    ...list,
    updatedAt: note.event.created_at,
    // WHICH CIPHERTEXT THIS DEVICE HOLDS THE PLAINTEXT OF. Encryption is
    // non-deterministic, so it cannot be recomputed: forgotten here, the next load on a
    // signer that opens nothing by itself meets an unrecognized blob, and the notice is
    // back after every block. Never for a half we did not open.
    knownPrivateContent: list.unreadablePrivateContent ? undefined : content || undefined,
    privateCipher: content ? privateCipher : undefined,
  };
}

/**
 * Put this device's changes into the list the relays hold NOW, and publish that.
 *
 * Read, then write, in one step and in this order (`e2e:mutesafe`): the saved copy may be
 * old, and what goes out replaces everybody's list. The read has no grace exit, because a
 * slow relay may hold the newest version, and only the relays that answered are written to
 * (docs/claude-reference/relay-publishing.md). `last`: see `mayWriteMutes`. `stop` ends every
 * wait up to the signature; from there the run finishes, since a relay may have the list.
 * Resolves to `'shut'` when a change still waits for the private half, else null.
 */
async function saveMuteList(job: MuteSaveJob, relays: string[], last: boolean, stop: AbortSignal): Promise<'shut' | null> {
  assertMaySave(job);
  if (!await unlessStopped(waitForListSigner(), stop)) throw new MuteWaitError('signer', 'the signer is not connected — nothing published');
  assertMaySave(job);
  if (!hasMuteEdits(job.load().edits) && !job.load().keptHere) return null;

  const { events, reached, answered, answeredRelays } =
    await unlessStopped(collectEventsDetailed(relays, muteFilter(job.pubkey), undefined, muteExpect(job.pubkey)), stop);
  assertMaySave(job);
  const newest = events.reduce<Event | null>((best, e) => (supersedes(e, best) ? e : best), null);
  const before = job.load();
  const found = newest?.created_at ?? null;
  const known = knownMuteVersion(found !== null, before.saved, before.edits);
  if (!mayWriteMutes({ found, known, listed: relays.length, reached, answered, last })) {
    throw new MuteWaitError('read', `the list could not be read safely (${answered} of ${relays.length} relays answered) — nothing published`);
  }
  const read = newest && await unlessStopped(decodeMuteEvent(newest, {
    decryptPrivate: listDecryptOnLoadOk(job.npub),
    alreadyOpened: (content) => job.load().saved.knownPrivateContent === content,
    stillOn: job.syncOn,
  }), stop);
  assertMaySave(job);

  const now = job.load();
  const { list, edits } = reconcileMutes(read, now.saved, now.edits, now.keptHere);
  job.store(list, edits);
  const noCipher = !privateCipherFor(list).api;
  const shut = !!list.unreadablePrivateContent;
  // Private words and tags an earlier signer could not encrypt. They are no change of a
  // person, so the mark is all that keeps them: it goes once a relay has them, not before.
  const wordsWait = now.keptHere && (shut || list.privateOtherTags.length > (read?.privateOtherTags.length ?? 0));
  const kept = wordsWait || (noCipher && !shut && edits.add.length > 0);
  job.keptHere(kept);
  const out = writableMuteEdits(list, edits, shut || noCipher);
  if (!hasMuteEdits(out) && !(wordsWait && !shut && !noCipher)) return waitsForPrivateHalf(list, edits) ? 'shut' : null;

  const next = await publishMuteList(job, applyMuteEdits(list, out), answeredRelays, stop);
  const pressed = job.load().edits; // with whatever was pressed while the signer had it
  const rest = pruneMuteEdits(next, { add: pressed?.add ?? [], remove: pressed?.remove ?? [], at: next.updatedAt });
  job.store(next, rest);
  if (kept && !shut && !noCipher) job.keptHere(false);
  return waitsForPrivateHalf(next, rest) ? 'shut' : null;
}

/** The waits before the second and the third try of a read that could not be trusted. */
const SAVE_RETRY_GAPS_MS = [2_000, 8_000];

// ONE TIMER PER ACCOUNT. With one for all, account B's first block cancelled a
// publish account A still had waiting, and nothing refused it out loud. And ONE SAVE AT A
// TIME per account: the debounce does not make runs take turns, and two that read the
// same list would each publish it without the other's change (`e2e:mutes` 5k D). A new run
// does not queue behind a signer: it STOPS the one before it, unless that one already has
// its signature. It sends every change, so nothing is lost, and a signature that never
// comes would otherwise hold every later save in this tab (`e2e:signoutsaving` 6).
interface Slot { schedule: ReturnType<typeof createScheduledPublish>; turn: Promise<void>; stop: AbortController; running: boolean }
const slots = new Map<string, Slot>();
function slotFor(pubkey: string): Slot {
  const known = slots.get(pubkey);
  if (known) return known;
  const made: Slot = { schedule: createScheduledPublish('mutes'), turn: Promise.resolve(), stop: new AbortController(), running: false };
  slots.set(pubkey, made);
  return made;
}

/** Is a save of this account at work, perhaps with its signer? What starts one without a
 *  press (a load, a return to the page) must then leave it alone: a second run stops the
 *  first, and the person who just approved it would be asked again. */
export function muteSaveRunning(pubkey: string): boolean {
  return slots.get(pubkey)?.running ?? false;
}

/** The account left, or turned "Mute list" off. A save that has no signature yet ends here:
 *  the changes wait on this device, and an extension that never answers would else count as
 *  `muteSaveRunning` at this account's next sign-in in the same tab, which then sends nothing. */
export function stopMuteSave(pubkey: string): void {
  slots.get(pubkey)?.stop.abort();
}

/**
 * Save this account's changes, `delayMs` after the last press. A read that could not be
 * trusted is tried again by itself, on the same timer, so a sign-out in between asks
 * "Still saving". A signer that said no is never asked again for that press: that is
 * RETRY's, or the next load's. It is asked again only for a list that became old while
 * it had it (`beforePublish`).
 */
export function scheduleMuteSave(job: MuteSaveJob, relays: () => string[], attempt = 0, delayMs = 1500): void {
  if (!job.syncOn()) return;
  const slot = slotFor(job.pubkey);
  slot.schedule(async () => {
    slot.stop.abort();
    const { signal } = (slot.stop = new AbortController());
    const run = slot.turn.then(() => saveMuteList(job, relays(), attempt >= SAVE_RETRY_GAPS_MS.length, signal));
    slot.turn = run.then(() => {}, () => {});
    slot.running = true;
    try {
      const waits = await run;
      if (job.signedIn()) job.unsaved(waits);
    } catch (e) {
      // The run that stopped it carries the changes, or the switch is off and they wait here.
      if (e instanceof SignStoppedError) return;
      if (job.signedIn()) {
        const why: MuteUnsaved = e instanceof MuteWaitError ? e.why : 'save';
        if (why === 'read' && attempt < SAVE_RETRY_GAPS_MS.length) {
          scheduleMuteSave(job, relays, attempt + 1, SAVE_RETRY_GAPS_MS[attempt]);
        } else job.unsaved(why);
      }
      throw e; // the scheduler says it in the console
    } finally {
      if (slot.stop.signal === signal) slot.running = false; // else a later run has the slot
    }
  }, delayMs);
}
