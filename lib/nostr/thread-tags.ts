/**
 * NIP-10 for kind:1 notes: which note a reply answers, which note started its
 * thread, and the `e` tags a new reply carries.
 *
 * Reading and writing stand in one file so that they cannot disagree. This app
 * draws a thread from the PARENT alone, so a reply with a missing `root` looks
 * right here and stands outside its thread in every client that reads the root
 * (Hopp, 2026-12-23). `check:replytags` reads the written tags with a second
 * reader, made from the spec text.
 *
 * IMPORT-FREE on purpose (`scripts/import-free.mjs`), so the check loads this
 * exact module under plain Node.
 */

/** The fields of a note this reads. A nostr-tools `Event` satisfies it. */
export interface ThreadNote {
  id: string;
  tags: string[][];
}

/** The `e` tags that place a note in a thread: every one but a `mention`. */
function threadTags(e: { tags: string[][] }): string[][] {
  return e.tags.filter(
    (t) =>
      t[0] === 'e' &&
      typeof t[1] === 'string' &&
      t[1].length === 64 &&
      t[3] !== 'mention',
  );
}

/**
 * Resolve the direct parent event id for a kind:1 reply per NIP-10:
 *  - `mention` markers are ignored.
 *  - If any e-tag has marker `reply`, that's the parent.
 *  - Else if any e-tag has marker `root`, that's the parent (direct reply to root).
 *  - Else (legacy positional), the last unmarked e-tag is the parent.
 *  - Returns null when the event has no e-tag — i.e. it's top-level.
 */
export function getParentEventId(e: { tags: string[][] }): string | null {
  const eTags = threadTags(e);
  if (eTags.length === 0) return null;
  const replyTag = eTags.find((t) => t[3] === 'reply');
  if (replyTag) return replyTag[1];
  const rootTag = eTags.find((t) => t[3] === 'root');
  if (rootTag) return rootTag[1];
  return eTags[eTags.length - 1][1];
}

/**
 * Split events into the notes that stand by themselves on a page, newest first, and the
 * replies that go under them. Each id counts once (relays return overlapping copies).
 * `publishReply` inherits the parent's NIP-73 i/k tags, so a reply authored by this app
 * arrives on the same tag query as its parent boost and must be pulled out of the
 * top-level list or it renders twice.
 *
 * `anchorId` is the note a THREAD was asked for by id. It stands at the top whatever its own
 * tags say: a feed may name a reply, or a zap receipt (which names the note it paid in an
 * `e` tag), as the first note of an episode's thread. Taken for a reply it had no parent in
 * hand, so the whole thread was dropped and the page said "no comments yet" (2026-12-24).
 */
export function splitTopLevel<T extends ThreadNote & { created_at: number }>(
  events: readonly T[],
  anchorId?: string,
): { topLevel: T[]; replies: T[] } {
  const byId = new Map<string, T>();
  for (const e of events) byId.set(e.id, e);
  const topLevel: T[] = [];
  const replies: T[] = [];
  for (const e of byId.values()) {
    if (e.id === anchorId || getParentEventId(e) === null) topLevel.push(e);
    else replies.push(e);
  }
  topLevel.sort((a, b) => b.created_at - a.created_at);
  return { topLevel, replies };
}

/** `id` if it can be an event id, else null. The reader above takes any 64
 *  characters, as it always has; what goes into an event the user SIGNS is
 *  copied out of a stranger's note, so it is held to the real form. */
function eventId(id: string | null | undefined): string | null {
  return typeof id === 'string' && /^[0-9a-f]{64}$/.test(id) ? id : null;
}

/**
 * The id of the note that started the thread `note` stands in, or null when
 * that is not known.
 *
 * `above` is the answer for the note that `note` replies to, when that one is
 * on the screen: `<NoteCard>` hands it down the tree it draws. It also finds
 * the root for the replies this app published before 2026-12-24, which name
 * their parent and nothing else. **`undefined` and `null` are two answers:** no
 * card stands above `note`, or one does and it does not know its own root.
 *
 * In order:
 *  1. No thread tag: `note` starts the thread.
 *  2. `above`. **Before the note's own `root` tag, and that order is a guard.**
 *     The chain on the screen was walked parent by parent to a note that starts
 *     a thread; a `root` tag is one claim by whoever wrote the note. A stranger
 *     can answer a note with `reply` and put any id in `root`: another thread,
 *     or a kind:9735, which another app may read as the reply's own payment
 *     (this one did until 2026-12-24, `./note-payment.ts`).
 *     A card above that does not know its root (null) settles it too: the
 *     thread's own page has no better answer, so a stranger's claim is no
 *     answer. An episode thread that opens on a reply is such a page.
 *  3. Its own `root` tag, when nothing above it is on the screen (undefined).
 *  4. Two or more `e` tags and no marker at all: the first (NIP-10's deprecated
 *     positional form).
 *  5. Null. **A lone `reply`, or one unmarked tag, names the note's PARENT, and
 *     whether that parent is the root is exactly what it does not say.** Taking
 *     it for the root would sign a wrong fact into a kind:1 nobody can edit.
 */
export function threadRootId(note: ThreadNote, above?: string | null): string | null {
  const tags = threadTags(note);
  if (tags.length === 0) return note.id;
  if (above !== undefined) return eventId(above);
  const named = eventId(tags.find((t) => t[3] === 'root')?.[1]);
  if (named) return named;
  const positional = tags.length > 1 && !tags.some((t) => t[3] === 'root' || t[3] === 'reply');
  return positional ? eventId(tags[0][1]) : null;
}

/**
 * The `e` tags of a reply to `parent`, root first (NIP-10's marked form).
 *
 *  - `parent` starts the thread: ONE tag, marked `root`. The spec asks for that
 *    and not for a `reply` beside it.
 *  - `parent` is a reply: its thread's `root`, then `parent` as `reply`.
 *  - The root is not known: `parent` as `reply` alone. That is true as far as
 *    it goes, every client threads by it, and it is what this app always wrote.
 *
 * `relayHint` is the caller's own relay on both tags. The hint inside the
 * parent's `root` tag is not copied: it is a URL a stranger chose, and clients
 * open a socket to the hints of the notes they show.
 */
export function replyThreadTags(
  parent: ThreadNote,
  relayHint: string,
  above?: string | null,
): string[][] {
  const root = threadRootId(parent, above);
  if (root === parent.id) return [['e', parent.id, relayHint, 'root']];
  const reply = ['e', parent.id, relayHint, 'reply'];
  return root ? [['e', root, relayHint, 'root'], reply] : [reply];
}
