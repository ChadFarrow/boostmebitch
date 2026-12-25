'use client';
import { nip19, type Event } from 'nostr-tools';
import type { NostrIdentity } from './auth';
import { DEFAULT_RELAYS, PROFILE_RELAYS, resolvePublishRelays, sanitizeRelays } from './relays';
import { collectEventsByAuthors, collectEventsDetailed } from './event-queries';
import { withPool, FEED_QUERY_MAX_WAIT_MS, FEED_QUIET_MS, QUERY_MAX_WAIT_MS } from './pool';
import { trackPending } from './debounced-publish';
import { signAndPublish, assertPublished } from './publish';
import { mayWriteMutes } from './mute-state';
import { supersedes } from './read-trust';
import { storage } from '../storage';

// NIP-02 kind:3 contact-list ("follow list") read/write. The rest of the app
// deliberately doesn't touch kind:3 — this is the only module that does, so the
// canonical follow list stays behind one careful surface.

export interface FollowListState {
  /** The latest kind:3 we found, or null when the user genuinely has none. */
  event: Event | null;
  /** Hex pubkeys the user follows. */
  following: Set<string>;
  /** True ONLY when the fetch is trustworthy: an event arrived, or every relay
   *  EOSE'd confirming there isn't one. A degraded fetch (no EOSE, no event) is
   *  NOT ok — publishing from it could overwrite a real list with a partial one,
   *  so callers must refuse to publish until this is true. */
  ok: boolean;
}

function followingFromTags(tags: string[][]): Set<string> {
  const out = new Set<string>();
  for (const t of tags) if (t[0] === 'p' && t[1]) out.add(t[1]);
  return out;
}

/** Where a kind:3 is read: a broad relay union (their write relays ∪ defaults ∪
 *  profile relays), so a list living only on an outbox relay isn't missed — the
 *  same union rationale as the Spark backup restore. */
const followRelays = (identity: NostrIdentity): string[] => sanitizeRelays([
  ...resolvePublishRelays(identity),
  ...DEFAULT_RELAYS,
  ...PROFILE_RELAYS,
]).slice(0, 20);

/** This device's record of the newest kind:3 it saw. An older one never replaces it. */
function rememberFollows(npub: string, event: Event): void {
  if (event.created_at < (storage.follows.get(npub)?.at ?? 0)) return;
  storage.follows.set(npub, { at: event.created_at, hexes: [...followingFromTags(event.tags)] });
}

/** Fetch the user's kind:3 TO SHOW IT. It stops at the first list that arrives, so a
 *  slow relay may hold a newer one: a publish reads again (`readFollowsToReplace`). */
export async function fetchFollowList(identity: NostrIdentity): Promise<FollowListState> {
  const relays = followRelays(identity);
  const filter = { kinds: [3], authors: [identity.pubkey], limit: 1 };
  try {
    const { events, allEosed, gotAnyEvent } = await withPool(relays, (pool) =>
      collectEventsByAuthors(pool, relays, filter, [identity.pubkey], FEED_QUERY_MAX_WAIT_MS, FEED_QUIET_MS),
    );
    // kind:3 is replaceable — newest wins.
    const event = events.sort((a, b) => b.created_at - a.created_at)[0] ?? null;
    const following = event ? followingFromTags(event.tags) : new Set<string>();
    // Cache ONLY a real kind:3 (never a possibly-false-empty result) as the
    // last-known-good nuke-guard signal read by setFollow.
    if (event) rememberFollows(identity.npub, event);
    return { event, following, ok: gotAnyEvent || allEosed };
  } catch {
    return { event: null, following: new Set(), ok: false };
  }
}

/** The waits before the second and the third read of a press, as for the mute list. */
const READ_AGAIN_MS = [2_000, 8_000];

/**
 * The follow list to put a press into, read NOW: what goes out replaces everybody's list, and
 * the one from the page load may be hours old (`e2e:follows`). The rule is the mute list's
 * (docs/claude-reference/relay-publishing.md): no grace exit, because a slow relay may hold the
 * newest list, `mayWriteMutes` decides if the read is good enough, and `targets` are only the
 * publish relays that answered. Throws when three reads were not good enough.
 *
 * `inHand` is the newest list this page has. It stays the base when every relay answered with
 * an older one. `known` is the date of the newest list this DEVICE saw, also before a reload.
 */
async function readFollowsToReplace(
  identity: NostrIdentity,
  inHand: Event | null,
  mine: () => boolean,
): Promise<{ event: Event | null; targets: string[] }> {
  const relays = followRelays(identity);
  for (let tries = 0; ; tries += 1) {
    const { events, reached, answered, answeredRelays } = await collectEventsDetailed(
      relays,
      { kinds: [3], authors: [identity.pubkey], limit: 1 },
      QUERY_MAX_WAIT_MS,
      { pubkey: identity.pubkey, kinds: [3] },
    );
    if (!mine()) throw new Error('the account changed — not publishing');
    const found = events.reduce<Event | null>((best, e) => (supersedes(e, best) ? e : best), null);
    const known = Math.max(inHand?.created_at ?? 0, storage.follows.get(identity.npub)?.at ?? 0);
    const last = tries >= READ_AGAIN_MS.length;
    const targets = resolvePublishRelays(identity).filter((r) => answeredRelays.includes(r));
    const good = mayWriteMutes({ found: found?.created_at ?? null, known, listed: relays.length, reached, answered, last });
    if (good && targets.length) {
      return { event: found && supersedes(found, inHand) ? found : inHand, targets };
    }
    if (last) throw new Error(`the follow list could not be read safely (${answered} of ${relays.length} relays answered) — not publishing`);
    await new Promise((r) => setTimeout(r, READ_AGAIN_MS[tries]));
    if (!mine()) throw new Error('the account changed — not publishing');
  }
}

/**
 * Publish an updated kind:3 that PRESERVES the existing `content` (legacy relay
 * list) and every existing tag, adding or removing exactly one `p` tag. `read` MUST
 * be what `readFollowsToReplace` just answered, or the republish wipes the real list.
 *
 * **Throws unless at least one relay accepted.** `signAndPublish` uses
 * `Promise.allSettled` and never rejects, so resolving proves nothing landed —
 * `acceptedRelays` can be `[]`. That matters more here than almost anywhere
 * else, because `setFollow` writes `storage.follows` on the strength of this
 * return value and labels it "last-known-good", and the guards of the next press
 * READ the same record. So a publish that reached nobody would promote a phantom
 * list to last-known-good, show the user as following, and leave the guard
 * protecting their kind:3 comparing against state no relay holds.
 *
 * The assert lives here, in the feature's own publish wrapper, rather than at
 * the call site — one wrapper is one place to remember, three call sites is
 * three places to forget.
 */
async function publishFollow(
  identity: NostrIdentity,
  read: { event: Event | null; targets: string[] },
  targetHex: string,
  follow: boolean,
): Promise<Event> {
  const tags = (read.event?.tags ?? []).filter((t) => !(t[0] === 'p' && t[1] === targetHex));
  if (follow) tags.push(['p', targetHex]);
  const template = {
    kind: 3,
    // Later than the list it replaces, also when the other app's clock is ahead.
    created_at: Math.max(Math.floor(Date.now() / 1000), (read.event?.created_at ?? 0) + 1),
    tags,
    content: read.event?.content ?? '',
  };
  // A signer can take minutes. A newer list that another tab saw meanwhile makes this one old.
  const known = storage.follows.get(identity.npub)?.at ?? 0;
  const beforePublish = async () => {
    if ((storage.follows.get(identity.npub)?.at ?? 0) > known) throw new Error('a newer follow list arrived — not publishing');
  };
  const published = await signAndPublish(template, read.targets, { owner: identity.pubkey, beforePublish });
  return assertPublished(published, 'follows').event;
}

/** Decode an npub/nprofile (optionally `nostr:`-prefixed) to a hex pubkey. */
export function refToHex(ref: string): string | null {
  try {
    const d = nip19.decode(ref.replace(/^nostr:/i, ''));
    if (d.type === 'npub') return d.data as string;
    if (d.type === 'nprofile') return (d.data as { pubkey: string }).pubkey;
    return null;
  } catch {
    return null;
  }
}

// ── Shared follow-state singleton ──────────────────────────────────────────
// One kind:3 fetch for the whole app, so every follow button (note cards, show
// notes) reads/writes the same set instead of each fetching its own list.
// Deliberately store-free (no React/zustand imports) to avoid a cycle with
// lib/store; components subscribe via the useFollows() hook in follow-button.tsx.

const EMPTY: ReadonlySet<string> = new Set();
let state: FollowListState = { event: null, following: new Set(), ok: false };
let loadedFor: string | null = null;   // pubkey the current state belongs to
let pendingFor: string | null = null;  // pubkey of an in-flight fetch
let loading = false;
const subs = new Set<() => void>();
const notify = () => subs.forEach((fn) => fn());

export function subscribeFollows(fn: () => void): () => void {
  subs.add(fn);
  return () => { subs.delete(fn); };
}

export interface FollowsSnapshot {
  following: ReadonlySet<string>;
  ok: boolean;      // list loaded reliably — toggles allowed
  loading: boolean;
}
export function followsSnapshot(): FollowsSnapshot {
  return { following: state.following, ok: state.ok, loading };
}

/** Load the user's follow list once per identity. No-op if already loaded /
 *  in flight for the same pubkey. Switching identity resets first. */
export async function ensureFollowsLoaded(identity: NostrIdentity): Promise<void> {
  if (loadedFor === identity.pubkey) return;
  if (loading && pendingFor === identity.pubkey) return;
  loadedFor = null;
  loading = true;
  pendingFor = identity.pubkey;
  state = { event: null, following: new Set(), ok: false };
  notify();
  const fetched = await fetchFollowList(identity);
  if (pendingFor !== identity.pubkey) return; // superseded by an identity switch
  state = fetched;
  loading = false;
  // Only mark loaded when the fetch was TRUSTWORTHY (an event arrived or every
  // relay EOSE'd). Pinning loadedFor on a degraded fetch (ok:false) made the
  // entry guard a permanent no-op, so a transient relay outage left every
  // follow button disabled ("Loading your follows…") until reload. Leaving it
  // null lets a re-invocation (button retry) fetch again. Never wipes — the
  // list-safety invariant holds either way.
  if (fetched.ok) loadedFor = identity.pubkey;
  notify();
}

// Serialize presses: two buttons clicked in quick succession must not each read the
// same list and republish it without the other's change. Failures don't block the chain.
let chain: Promise<void> = Promise.resolve();

/** Follow or unfollow a pubkey: `follow` is what the person pressed, never the opposite of
 *  what a list says. Reads the list again, puts the change into it and publishes that; when it
 *  says so already, publishes nothing. Requires a reliably-loaded list (throws otherwise — the
 *  caller keeps the button in an error/retry state). Serialized app-wide. */
export function setFollow(identity: NostrIdentity, hex: string, follow: boolean): Promise<void> {
  // `state` belongs to whoever `pendingFor` names (set by the load, cleared by
  // resetFollows). Asked again after EVERY await: a press that outlives its
  // account must neither read the next account's list nor write its own over it.
  // The `owner` check cannot see that: signer and identity then agree on the
  // new account, and only the list is the old one's.
  const mine = () => pendingFor === identity.pubkey;
  const run = chain.then(async () => {
    if (!state.ok || !mine()) throw new Error('follow list not loaded');
    const read = await readFollowsToReplace(identity, state.event, mine);
    // Nuke-guard: every relay answered "none", or an older list, but this device saw a newer
    // real one. The relay that holds it is then not among those asked (NIP-65 not loaded yet),
    // and it is not here to build on. A user who emptied the list elsewhere has an event with
    // no `p` tags; a genuinely new user has no record here and may start a first list.
    const saw = storage.follows.get(identity.npub);
    if (saw && (read.event ? read.event.created_at < saw.at : saw.hexes.length > 0)) {
      throw new Error('your follow list looks temporarily unavailable — reload and try again');
    }
    const show = (event: Event) => {
      rememberFollows(identity.npub, event);
      if (!mine()) return;
      state = { event, following: followingFromTags(event.tags), ok: true };
      notify();
    };
    if (read.event) show(read.event); // the buttons and the counts, also when the signer then says no
    if (state.following.has(hex) === follow) return;
    show(await publishFollow(identity, read, hex, follow));
  });
  chain = run.catch(() => {}); // keep the chain alive after a failed press
  // Counted from the press, not from the signature: the read before it can take 20 s, and a
  // sign-out in that time would drop the press with nothing said ("Still saving").
  return trackPending(run);
}

/** Clear on sign-out / account switch so a new account never sees the old set. */
export function resetFollows(): void {
  state = { event: null, following: EMPTY as Set<string>, ok: false };
  loadedFor = null;
  pendingFor = null;
  loading = false;
  chain = Promise.resolve(); // a signer that never answers must not hold the next account's presses
  notify();
}
