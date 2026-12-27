'use client';
import { createContext, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { storage } from '../storage';
import { noteHasSubstance, type DiscoveredNote } from './discover';
import { dropBoostEchoes } from './boost-echo';
import { withoutDeleted } from './note-deletions';
import { feedPaused, noteFeedRead } from './feed-pause';
import { savedStampHolds } from './note-payment';
import { isTestBoostNote } from './test-boost-notes';
import { mutedWordHit, spamReplyIds } from './reply-spam';
import { BRANDS } from '../brand';
import { CLIP_EVENT_ORIGIN } from '../clip-links';

/**
 * Stale-while-revalidate hook for any DiscoveredNote[] surface.
 *
 *   - Initial render is deterministic (`notes === null`) so SSR and client
 *     produce matching markup — no hydration mismatch.
 *   - Right after mount, read `storage.feedNotes.get(cacheKey)` so revisits
 *     paint cached notes within one frame instead of through the empty
 *     "searching nostr relays…" state for the full network round-trip.
 *   - Then the read index, if one is configured — one request that carries the
 *     notes, their whole reply forest, quoted events and author profiles.
 *   - Then relays, which stay authoritative and always run.
 *   - Re-seed + re-fetch whenever any of `deps` change (the per-podcast feed
 *     passes `[podcastGuid]`; the global feed passes `[]`).
 *   - Both mount and user-triggered `refresh()` do a full fetch (no `since`
 *     filter) so stale cached state never prevents seeing recent relay activity.
 *     The one exception is a mount within `revisitPauseMs` of the last full read
 *     (`feed-pause.ts`), which shows the cache; only the Home feed asks for it.
 *   - Cache the result on every successful load.
 *
 * THE THREE SOURCES UNION, THEY DO NOT REPLACE.
 *
 * The relay pass finishes many seconds after the index one and asks a different
 * question — the index holds what it has seen since it was deployed, relays
 * hold whatever each of them kept. Letting the slower answer replace the faster
 * one would make notes VANISH from a feed the user is already reading, several
 * seconds after they appeared, with nothing on screen explaining it. Notes are
 * append-only and carry their own id, so a union keyed by id is both correct
 * and the only shape that cannot lose one.
 *
 * A note the index holds and relays have dropped therefore survives. That is
 * the intended behaviour for a cache of public, immutable events.
 *
 * THE ONE REMOVAL IS A NOTE ITS AUTHOR DELETED (NIP-09). That is positive,
 * signed evidence, never an absence: the relay pass reads the kind:5 events and
 * reports the ids through `onDeleted`, and they leave `shown`, the cache, and
 * every later commit from any source. The index tombstones the same notes at
 * ingest, but it can miss a kind:5 and a relay that ignores NIP-09 keeps
 * serving the note, so the union alone would hold it on screen for good.
 */
export function useNostrFeed({
  cacheKey,
  fetcher,
  indexFetcher,
  deps = [],
  revisitPauseMs = 0,
}: {
  cacheKey: string;
  fetcher: (opts?: {
    since?: number;
    /** Called with the top-level notes the moment the relay scan returns,
     *  before the reply / profile / quote stages. Optional on purpose — the
     *  boost-explorer fetchers must not implement it (see `FetchOpts.onRoots`),
     *  and a fetcher that ignores it simply commits once at the end. */
    onRoots?: (roots: DiscoveredNote[]) => void;
    /** Ids whose own author published a kind:5 naming them. */
    onDeleted?: (ids: string[]) => void;
  }) => Promise<DiscoveredNote[]>;
  /** Optional fast path. Returns null when there is no index, it is
   *  unreachable, or it has nothing — never an empty array meaning "none". */
  indexFetcher?: () => Promise<DiscoveredNote[] | null>;
  deps?: unknown[];
  /** A mount this soon after the last full read shows the cache and reads nothing.
   *  `refresh()`, a page reload and this device's own new note always read. */
  revisitPauseMs?: number;
}): {
  notes: DiscoveredNote[] | null;
  loading: boolean;
  err: string | null;
  refresh: () => Promise<void>;
  addLocal: AddLocalNote;
} {
  const [notes, setNotes] = useState<DiscoveredNote[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  // Monotonic generation. Two fetches can overlap — a fast podcast switch, or a
  // mount-refresh racing a user refresh() — and whichever resolved LAST would
  // otherwise win, so a slow fetch for podcast A could overwrite podcast B's
  // notes. Only the newest generation commits; the effect cleanup bumps it so
  // an in-flight fetch also can't setState after unmount / deps change.
  const gen = useRef(0);
  // What is currently on screen, readable without making `refresh` depend on
  // render state. The index and relay passes each merge into this rather than
  // replacing it.
  const shown = useRef<DiscoveredNote[]>([]);
  // Notes their author deleted, kept for the life of the hook. Every commit
  // filters by it, because the index pass, a later relay commit, or the cache
  // on the next deps change can each bring one back.
  const deleted = useRef<Set<string>>(new Set());
  // Replies this device published, re-attached under their parent on EVERY
  // commit. One insert is not enough: `richer` takes the incoming copy's
  // `replies` whenever it has any, so a relay pass that answers before the
  // reply has reached it would carry the parent back without it.
  const pendingReplies = useRef<PendingReply[]>([]);

  // Memoised, and so is `addLocal` below: `addLocal` is the value of
  // `LocalNoteSink`, and a new function per render would re-render every
  // `<NoteCard>` in the feed past its `memo`. Everything it reads is a ref, a
  // state setter or `cacheKey`.
  const commit = useCallback((incoming: DiscoveredNote[], myGen: number): void => {
    if (myGen !== gen.current) return; // superseded
    const merged = withPendingReplies(
      withoutDeleted(mergeNotes(shown.current, incoming), deleted.current),
      pendingReplies.current,
    );
    shown.current = merged;
    setNotes(merged);
    // `loading` means "there is nothing to show yet", NOT "a fetch is running".
    // Anything else makes it a claim the screen contradicts: the index pass
    // commits a full feed in well under a second while the relay pass runs on
    // for tens of seconds, and clearing this only in the relay `finally` left
    // the control reading `loading…` and DISABLED over a feed the reader was
    // already scrolling. The relay pass keeps going and keeps committing —
    // `mergeNotes` unions by id, so a later answer can only add to what is on
    // screen, never take it away, which is what makes an early clear safe.
    setLoading(false);
    storage.feedNotes.set(cacheKey, merged);
  }, [cacheKey]);

  async function refresh() {
    const myGen = ++gen.current;
    const startedAt = Date.now();
    setLoading(true);
    setErr(null);

    // The index pass is fire-and-forget alongside the relay pass, not before
    // it. Awaiting it first would make an index that is merely SLOW worse than
    // no index at all — the relay query would not even have started.
    const indexPass = indexFetcher
      ? indexFetcher()
          .then((r) => { if (r?.length) commit(r, myGen); })
          .catch(() => { /* the index is never a reason to fail a feed */ })
      : Promise.resolve();

    try {
      // Three commits on a cold relay-only load, not one: the roots as soon as
      // the kind:1 scan returns, then the assembled tree. `commit` unions by
      // id, so each can only add.
      const result = await fetcher({
        onRoots: (roots) => commit(roots, myGen),
        onDeleted: (ids) => {
          for (const id of ids) deleted.current.add(id);
          // An empty commit: it re-filters what is on screen and rewrites the
          // cache without the deleted notes.
          commit([], myGen);
        },
      });
      if (myGen !== gen.current) return; // superseded
      commit(result, myGen);
      if (result.length) noteFeedRead(cacheKey, startedAt);
    } catch (e) {
      if (myGen !== gen.current) return;
      // Only surface the error if nothing is on screen. An index hit followed
      // by a relay failure is a working feed, and saying otherwise is a lie the
      // user cannot check.
      await indexPass;
      if (myGen === gen.current && !shown.current.length) {
        setErr(e instanceof Error ? e.message : 'failed to load nostr feed');
      }
    } finally {
      if (myGen === gen.current) setLoading(false);
    }
  }

  useEffect(() => {
    shown.current = [];
    pendingReplies.current = [];
    const cached = storage.feedNotes.get(cacheKey);
    if (cached) {
      shown.current = withoutDeleted(cached.filter(savedStampHolds), deleted.current);
      setNotes(shown.current);
    }
    if (cached?.length && feedPaused(cacheKey, revisitPauseMs)) {
      // A read that a change of `deps` cut off can no longer clear these.
      setLoading(false);
      setErr(null);
    } else {
      refresh();
    }
    // Bump the invalidation counter on cleanup so any in-flight fetch bails.
    // `gen` is a plain counter ref (not a DOM node), so the exhaustive-deps
    // "ref may have changed" heuristic doesn't apply — changing it is the point.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    return () => { gen.current++; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  /**
   * Put a note this device just published on screen without waiting for a
   * relay to echo it. Same union as every other commit, so the relay copy that
   * arrives later merges into it rather than doubling it. With `parentId` it is
   * a reply, nested under that note wherever it sits in the tree.
   */
  const addLocal = useCallback((note: DiscoveredNote, parentId?: string): void => {
    if (parentId) {
      pendingReplies.current = [...pendingReplies.current, { parentId, note }];
      commit([], gen.current);
    } else {
      commit([note], gen.current);
    }
  }, [commit]);

  return { notes, loading, err, refresh, addLocal };
}

export type AddLocalNote = (note: DiscoveredNote, parentId?: string) => void;

/**
 * The feed a `<NoteCard>` sits in, so the card's reply and quote composers can
 * put what they publish on screen. Without it a reply appeared only after a
 * manual refresh — the card published it and closed, and nothing told the list.
 *
 * Null outside a feed (the `socialInteract` thread keeps its own optimistic
 * list), and a card treats null as "nothing to tell".
 */
export const LocalNoteSink = createContext<AddLocalNote | null>(null);

interface PendingReply {
  parentId: string;
  note: DiscoveredNote;
}

function treeHas(notes: readonly DiscoveredNote[], id: string): boolean {
  return notes.some((n) => n.id === id || treeHas(n.replies, id));
}

/** `notes` with `reply` appended under `parentId`, copying only the path to it. */
function insertReply(notes: DiscoveredNote[], parentId: string, reply: DiscoveredNote): DiscoveredNote[] {
  let changed = false;
  const out = notes.map((n) => {
    if (changed) return n;
    if (n.id === parentId) {
      changed = true;
      return { ...n, replies: [...n.replies, reply] };
    }
    const replies = insertReply(n.replies, parentId, reply);
    if (replies === n.replies) return n;
    changed = true;
    return { ...n, replies };
  });
  return changed ? out : notes;
}

/**
 * Each pending reply whose id is not already in the tree, under its parent. A
 * reply whose parent is not on screen waits for a commit that brings it.
 */
function withPendingReplies(notes: DiscoveredNote[], pending: readonly PendingReply[]): DiscoveredNote[] {
  let out = notes;
  for (const { parentId, note } of pending) {
    if (!treeHas(out, note.id)) out = insertReply(out, parentId, note);
  }
  return out;
}

/**
 * Union two note lists by event id, newest first.
 *
 * `incoming` wins on a collision because it is the more recently resolved copy
 * — it carries whatever replies and profiles that pass found, and a note whose
 * author profile resolved on the second pass must not be reverted to the
 * anonymous version from the first.
 *
 * **Except that a wholesale replace does not deliver that, which is the whole
 * reason `richer` exists.** Every commit is one pass's best answer about the
 * same immutable event, and the passes do not arrive in order of how much they
 * know: the index answers in tens of milliseconds with profiles and a whole
 * reply forest, and the relay pass then paints its top-level notes seconds
 * later carrying neither. Replacing on id made that a downgrade the reader
 * watches happen — an avatar and a thread that were on screen vanish and only
 * return when the last relay stage finishes, which is exactly the "profiles
 * load slowly" this is downstream of. So the newer copy wins field by field,
 * and only where it actually has something.
 */
function mergeNotes(existing: DiscoveredNote[], incoming: DiscoveredNote[]): DiscoveredNote[] {
  if (!existing.length) return incoming;
  const byId = new Map<string, DiscoveredNote>();
  for (const n of existing) byId.set(n.id, n);
  for (const n of incoming) {
    const prev = byId.get(n.id);
    byId.set(n.id, prev ? richer(prev, n) : n);
  }
  return Array.from(byId.values()).sort((a, b) => b.createdAt - a.createdAt);
}

/**
 * The newer copy of one note, with anything the older copy knew and it doesn't.
 *
 * A kind:1 is immutable, so the two copies differ only in how much enrichment
 * the pass that produced them had done. Nothing here can be legitimately
 * *withdrawn* by a later pass; each field below is one a pass either resolved
 * or never looked up.
 *
 *  - `author` — the profile stage; null until a kind:0 lands.
 *  - `replies` — the reply-tree stage; empty on a root-only paint.
 *  - `amountMsat` / `isBoost` — adopted from a quoted kind:9735 for a Fountain
 *    wrapper note, which needs the quoted-event stage. `isBoost` also gates
 *    `noteHasSubstance`, so losing it takes the whole note off the feed.
 *  - `receipt` — the same stage; without it a bot's card can come back beside this one.
 *  - `quotesResolved` — the same stage. The relay pass's root paint arrives
 *    after an index copy that already resolved the quotes, so replacing it
 *    would take a COMMENT stamp back off the card until the last stage lands.
 */
function richer(existing: DiscoveredNote, incoming: DiscoveredNote): DiscoveredNote {
  return {
    ...incoming,
    author: incoming.author ?? existing.author,
    replies: incoming.replies.length ? incoming.replies : existing.replies,
    amountMsat: incoming.amountMsat ?? existing.amountMsat,
    isBoost: incoming.isBoost || existing.isBoost,
    quotesResolved: incoming.quotesResolved || existing.quotesResolved,
    receipt: incoming.receipt ?? existing.receipt,
    // Same field-by-field rule as `author`. The index pass and the relay pass
    // carry different profile sets, so one can resolve a mention the other
    // could not; replacing on id would let the later, thinner copy take a
    // resolved @name back off the screen.
    mentioned: incoming.mentioned ?? existing.mentioned,
  };
}

/**
 * The notes a feed actually renders: the muted authors dropped, the notes with
 * nothing to show (`noteHasSubstance`) dropped, the test notes this repo's own
 * scripts leaked to public relays dropped (`isTestBoostNote`, docs/nostr.md
 * "Test notes a script leaked"), and a bot's announcement of a boost dropped
 * when a better card about the same boost is on screen too: the sender's own note,
 * else the show's, else one bot's. Its answers move there
 * (`dropBoostEchoes`, docs/nostr.md "One boost, one card").
 *
 * ONE definition, because the podcast feed and the episode feed each carried a
 * byte-identical copy of this filter, and the global feed and the boost
 * explorer carried two more — the shape that drifts. A surface that renders
 * `<NoteCard>`s from a fetched list goes through this.
 *
 * The echo pass runs LAST, on what survived the other three, on purpose: it may
 * only hide an announcement when the card that stands for it is actually rendered.
 * Run first, a muted sender or an empty-bodied note would take the bot's card
 * with it and the boost would leave the feed altogether.
 *
 * The test-note pass reads `rawEvent`, the signed wire event, because its marks
 * are tags the parsed note does not keep. Top level only: the leaked notes are
 * boosts, never replies.
 *
 * `mutedWords` is the viewer's NIP-51 `word` mutes (`mutedWordHit`). Required,
 * not defaulted: a surface that forgot it would show the word it was told to
 * hide, and only `<NoteCard>`'s own early return would catch it.
 */
export function visibleNotes(
  notes: readonly DiscoveredNote[],
  mutedPubkeys: ReadonlySet<string>,
  mutedWords: readonly string[],
): DiscoveredNote[] {
  return dropBoostEchoes(notes.filter((n) =>
    !mutedPubkeys.has(n.pubkey) && !mutedWordHit(n.content, mutedWords) &&
    noteHasSubstance(n) && !isTestBoostNote(n.rawEvent)));
}

/** `visibleNotes`, memoised on its inputs: a feed can hold hundreds of
 *  notes and `mutedPubkeys` changes identity on every mute-list hydrate. */
export function useVisibleNotes(
  notes: DiscoveredNote[] | null,
  mutedPubkeys: ReadonlySet<string>,
  mutedWords: readonly string[],
): DiscoveredNote[] | null {
  return useMemo(
    () => (notes ? visibleNotes(notes, mutedPubkeys, mutedWords) : notes),
    [notes, mutedPubkeys, mutedWords],
  );
}

/** The deploys' own hosts, alpha too: every clip note links there (`CLIP_EVENT_ORIGIN`). A link
 *  to this site never marks a reply as spam. A `clip` tag does not help a reply: anyone can add one. */
const SITE_HOSTS: readonly string[] = [...Object.values(BRANDS).map((b) => b.origin), CLIP_EVENT_ORIGIN].map((o) => new URL(o).host);

function collectReplies(notes: readonly DiscoveredNote[], out: DiscoveredNote[]): DiscoveredNote[] {
  for (const n of notes) {
    if (!n.replies?.length) continue;
    out.push(...n.replies);
    collectReplies(n.replies, out);
  }
  return out;
}

/**
 * The ids of the replies, at any depth under `notes`, that `<NoteCard>` folds
 * behind "N replies hidden as likely spam · SHOW" (`spamReplyIds`,
 * docs/nostr.md "Spam replies"). Pass the whole list a surface renders: the
 * spam spreads one or two replies over many threads, so the count that finds
 * it is across the feed, not inside one thread.
 */
export function spamReplyIdsIn(notes: readonly DiscoveredNote[]): ReadonlySet<string> {
  return spamReplyIds(collectReplies(notes, []), SITE_HOSTS);
}

/**
 * `spamReplyIdsIn`, memoised on the list — and the SAME Set returned while its
 * members do not change. The answer is a context value, and a new context
 * value re-renders every memoized `<NoteCard>` under it; the list itself is
 * rebuilt on every mute press and every mute hydrate, which rarely changes
 * what is spam.
 */
export function useSpamReplyIds(notes: readonly DiscoveredNote[] | null): ReadonlySet<string> {
  const last = useRef<ReadonlySet<string>>(new Set());
  return useMemo(() => {
    const next = spamReplyIdsIn(notes ?? []);
    const prev = last.current;
    if (next.size === prev.size && [...next].every((id) => prev.has(id))) return prev;
    last.current = next;
    return next;
  }, [notes]);
}

/**
 * The fold set of the feed a `<NoteCard>` sits in. A surface that renders a
 * LIST of cards provides it (`useSpamReplyIds`), so the count runs over the
 * whole list. Null elsewhere, and then each top-level card counts over its
 * own thread — weaker, never absent.
 */
export const SpamReplies = createContext<ReadonlySet<string> | null>(null);

/**
 * The feed guid of the show that a list of notes stands under: an episode's comments, a show's
 * page, the thread in the player. Replies inherit it. A clip note gets its ▶ only when it names
 * THIS show (`<NoteCard>`): a note is found by its item GUID alone, which any feed can copy, so
 * without this a stranger's note could start another show from this page, and streaming sats
 * would pay that show. `undefined`: the list stands under no show. `null`: under one that can
 * have no clips.
 */
export const NotesOfShow = createContext<string | null | undefined>(undefined);
