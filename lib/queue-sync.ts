// "Sync my queue" (alpha only): the rules of the shared Up Next queue, PC20-Nostr
// `pc20-queue.md`. One private list per person and app, kind 32334 with the app's name as its
// `d` tag, that every device of theirs reads and writes. An add note, kind 8334, is one press of
// "+ Queue" in another app of the same person: it asks this list to add one episode.
//
// `plan`, `mayPublish` and `settle` are the spec's own cycle, and `check:queuevectors` runs its
// vectors against THIS file. A change of what they do is a PR in PC20-Nostr first.
// Below them is this app's own half: how a change on this device becomes a line of the log
// (`logChange`), and how a list becomes the rows on screen again (`joinRows`).
//
// Pure and import-free: no relay, no signer, no clock, no storage. The wiring is
// lib/queue-sync-run.ts, the event and the signer lib/nostr/queue-list.ts.

export const LIST_KIND = 32334;
/** Whose queue: this app's, the same on every site of it. NOT per brand (CLAUDE.md, "Names"):
 *  another value is another queue. Only the app that `d` names may write one. */
export const LIST_D = 'boostmebitch';
export const NOTE_KIND = 8334;

const SHOW = 'podcast:guid:';
const ITEM = 'podcast:item:guid:';
const LIST_ALT = 'PC 2.0 Up Next queue (private)';

const DAY = 86_400;
const NOTE_LIFE = 30 * DAY;   // a note this old is never taken
const TAKEN_LIFE = 31 * DAY;  // a taken tag goes this long after its note
const AHEAD = 600;            // how far ahead of our clock an event may be
const STANDS = 30;            // seconds after the OK before our own event confirms
const CHAIN = 10;             // values in `previous`
const CHAIN_AGE = 600;        // a full chain this much newer confirms by default
const STALE_FOR = 60;         // stale reads for this long: send the mark again
const FULL = 50;              // item entries; nobody adds one by hand or by note past it
const MAX_ENTRIES = 200;      // every entry, unreadable ones included
const MAX_TAKEN = 300;
const MAX_BYTES = 60_000;     // UTF-8 bytes of plaintext
const MAX_NAME = 40;          // characters of an app name

/** An episode or a song: the pair is its identity. */
export interface Pair { feedGuid: string; itemGuid: string }

export interface ListEvent {
  id: string; kind: number; pubkey: string; created_at: number; tags: string[][]; content: string;
}

/** One change the listener made on this device, until the relays have shown it back. */
export interface Change {
  id: string;
  op: 'add' | 'remove' | 'move';
  item: Pair;
  /** For a move: up to three entries that were above it, nearest first. */
  after?: Pair[];
  /** Unix seconds, by this device's clock. */
  at: number;
  /** A start of the row that was the first already. It matters only for a "next" note that was
   *  pressed before it, so it is nothing that waits to go out. */
  still?: true;
  /** Each event it went out in that a relay accepted. */
  sent?: { id: string; created_at: number; okAt: number }[];
}

export interface QueueRead {
  event: ListEvent | null;
  /** Null when it was not opened; `''` for an empty `content`. */
  plaintext: string | null;
  /** A relay that answered returned an older event, or none. */
  behind?: boolean;
  /** Only the app's own relay gave this event. A newer list can be on a relay that is down now, so
   *  no change is final by it. */
  alone?: boolean;
}

/** An add note. `plaintext` null: not opened. `openedAt`: when this device first did. */
export interface QueueNote { event: ListEvent; plaintext: string | null; openedAt?: number | null }

export type PlanStatus = 'publish' | 'idle' | 'untrusted' | 'stale' | 'unopened' | 'closed' | 'ahead' | 'too-big';
export type Entry = Pair & { via: string | null };

export interface Plan<E extends ListEvent = ListEvent> {
  status: PlanStatus;
  publish: null | { kind: number; created_at: number; tags: string[][]; plaintext: string; changes: string[] };
  /** An event to send again as it is, its own signed bytes. */
  resend: E | null;
  log: Change[];
  /** What to show, in play order; null: the screen stays as it is. */
  queue: Entry[] | null;
  full: boolean;
  waiting: string[];
}

interface Slot { tag: string[]; key: string | null }
interface Taken { tag: string[]; id: string; at: number }
interface List { entries: Slot[]; taken: Taken[] }
interface Add { op: 'add' | 'next'; item: Pair; via: string | null; id: string; created_at: number; at: number }
type Did = Map<Change | Add, boolean | null>;

// --- bytes -------------------------------------------------------------------

/** The plaintext of a tag array. No literal `?`: some NIP-55 signers cut there. */
const encode = (tags: string[][]) => JSON.stringify(tags).replace(/\?/g, '\\u003f');
const bytes = (s: string) => new TextEncoder().encode(s).length;

/** The tag array a plaintext holds, or null when it is not an array of string arrays. */
function decode(plaintext: unknown): string[][] | null {
  if (plaintext === '') return [];
  if (typeof plaintext !== 'string') return null;
  let v: unknown;
  try { v = JSON.parse(plaintext); } catch { return null; }
  const good = Array.isArray(v) && v.every((t) => Array.isArray(t) && t.every((x) => typeof x === 'string'));
  return good ? v as string[][] : null;
}

/** The pair an item entry names, or null for anything else. */
function pairOf(tag: string[]): Pair | null {
  if (tag[0] !== 'i' || tag.length < 4) return null;
  if (!tag[1].startsWith(ITEM) || !tag[3].startsWith(SHOW)) return null;
  const itemGuid = tag[1].slice(ITEM.length);
  const feedGuid = tag[3].slice(SHOW.length);
  return itemGuid && feedGuid ? { feedGuid, itemGuid } : null;
}

const known = (item: Pair | null | undefined): item is Pair => Boolean(item && item.feedGuid && item.itemGuid);
/** Feed guids match in any letter case, item guids byte for byte. */
export const pairKey = (item: Pair) => `${item.feedGuid.toLowerCase()}\n${item.itemGuid}`;

/** A new entry: the hint empty, the feed guid lower case, the app's name only when there is one. */
function entryTag(item: Pair, via: string | null = null): string[] {
  const tag = ['i', ITEM + item.itemGuid, '', SHOW + item.feedGuid.toLowerCase()];
  return via ? [...tag, via] : tag;
}

function appName(value: unknown): string | null {
  const s = typeof value === 'string' ? value.trim() : '';
  return s && [...s].length <= MAX_NAME ? s : null;
}

/**
 * The list a plaintext holds: `entries` in play order, unreadable ones in their places with
 * a null key, and the `taken` tags. Null when it did not open.
 */
function parseList(plaintext: string | null): List | null {
  const tags = decode(plaintext);
  if (!tags) return null;
  const entries: Slot[] = [];
  const taken: Taken[] = [];
  for (const tag of tags) {
    if (tag[0] === 'taken' && /^[0-9a-f]{16}$/.test(tag[1] ?? '') && /^[0-9]{1,12}$/.test(tag[2] ?? '')) {
      taken.push({ tag, id: tag[1], at: Number(tag[2]) });
    } else {
      const pair = pairOf(tag);
      entries.push({ tag, key: pair && pairKey(pair) });
    }
  }
  return { entries, taken };
}

/** Item entries, a pair that is there twice counted once. */
const itemCount = (list: Pick<List, 'entries'>) => new Set(list.entries.flatMap((e) => e.key ?? [])).size;
/** This app's queue of `pubkey`. Another `d` is another app's: never read into this one. */
export const isOwnQueue = (e: Pick<ListEvent, 'kind' | 'pubkey' | 'tags'>, pubkey: string, d = LIST_D) =>
  e.kind === LIST_KIND && e.pubkey === pubkey && e.tags.find((t) => t[0] === 'd')?.[1] === d;
const isClosed = (event: ListEvent) => event.tags.some((t) => t[0] === 'deleted' && t[1] === '1');

// --- which event is newer ----------------------------------------------------

/** NIP-01: the later created_at; on a tie, the lower id. */
export function newer(a: ListEvent, b: ListEvent): boolean {
  if (a.created_at !== b.created_at) return a.created_at > b.created_at;
  return a.id < b.id;
}

/** The newest of these events, in any order. With `queue`: of that one only. Null for none. */
export function newest<E extends ListEvent>(events: readonly E[], queue?: { pubkey: string; d: string }): E | null {
  return events.filter((e) => !queue || isOwnQueue(e, queue.pubkey, queue.d))
    .reduce<E | null>((best, e) => (!best || newer(e, best) ? e : best), null);
}

// --- what the relays say ------------------------------------------------------

/** A relay's last word on this kind: it took an event, it did not, or it said "not now" once. */
export type RelayWord = 'yes' | 'no' | 'once';

/** "Not now", in the relay's own words. */
export const notNow = (why: string | null): boolean => !!why && /^\s*(rate-limited|error):/i.test(why);

/** That word after one more event. `why`: null when it took it, else what came back. */
export function relayWord(before: RelayWord | undefined, why: string | null): RelayWord | undefined {
  if (why === null) return 'yes';
  // Not the relay's words but nostr-tools': no answer came. And "it has this one, or a newer one".
  if (/^\s*(publish timed out|connection |relay connection|websocket|tried to send|duplicate url|duplicate:|replaced:)/i.test(why)) return before;
  if (notNow(why)) return before === 'no' || before === 'once' ? 'no' : 'once';
  return 'no';
}

/**
 * Step 1, from what each relay said. A relay that refuses the kind is not in the set: its
 * "nothing" is no answer, and it is never behind. An event that it returns is still an event.
 */
export function gather<E extends ListEvent>({ answers, pubkey, d }: {
  answers: readonly { relay: string; events: readonly E[]; done: boolean; refuses: boolean }[]; pubkey: string; d: string;
}): { event: E | null; trusted: boolean; resendTo: string[] } {
  const queue = { pubkey, d };
  const event = newest(answers.flatMap((a) => a.events), queue);
  const set = answers.filter((a) => !a.refuses);
  return {
    event,
    trusted: event !== null || (set.length > 0 && set.every((a) => a.done)),
    resendTo: event ? set.filter((a) => a.done && newest(a.events, queue)?.id !== event.id).map((a) => a.relay) : [],
  };
}

/**
 * Step 8, after the signer returned: may the signed event still go out? `read` is the event
 * the cycle was built on, `latest` the newest one seen since.
 */
export function mayPublish({ read, latest }: { read: ListEvent | null; latest: ListEvent | null }): boolean {
  if (!latest) return true;
  return read ? !newer(latest, read) : false;
}

// --- notes -------------------------------------------------------------------

const addressOf = (pubkey: string) => `${LIST_KIND}:${pubkey}:${LIST_D}`;

/** What an add note asks of this queue, or null when this version does nothing with it. */
function readNote(plaintext: string | null, pubkey: string): Pick<Add, 'op' | 'item' | 'via'> | null {
  const tags = plaintext === null ? null : decode(plaintext);
  if (!tags || !tags.length) return null;
  const [name, word] = tags[0];
  if (name !== 'action' || word !== 'add') return null;
  // One queue: a note for the queue of another app is that app's to take.
  const to = tags.filter((t) => t[0] === 'a');
  if (to.length !== 1 || to[0][1] !== addressOf(pubkey)) return null;
  const items = tags.filter((t) => t[0] === 'i');
  const pair = items.length === 1 ? pairOf(items[0]) : null;
  if (!pair) return null;
  // Any other place, or none, is the bottom: a word never loses the episode.
  const op = tags.find((t) => t[0] === 'position')?.[1] === 'next' ? 'next' : 'add';
  return { op, item: pair, via: appName(tags.find((t) => t[0] === 'client')?.[1]) };
}

function expired(event: ListEvent, now: number): boolean {
  if (now - event.created_at >= NOTE_LIFE) return true;
  const e = event.tags.find((t) => t[0] === 'expiration')?.[1];
  return /^[0-9]+$/.test(e ?? '') && Number(e) <= now;
}

/** When a note was pressed, among the listener's own changes: at its date, but never after the
 *  moment this device could first show it. */
const pressedAt = ({ event, openedAt = null }: QueueNote) => (openedAt === null ? event.created_at : Math.min(event.created_at, openedAt));

const shortId = (event: ListEvent) => event.id.slice(0, 16);
const takenAlready = (list: List, event: ListEvent) => list.taken.some((t) => t.id === shortId(event));
const isNote = (event: ListEvent, pubkey: string) => event.kind === NOTE_KIND && event.pubkey === pubkey;

/** Is there a deletion in the log from before this press? Then what the note names must be known,
 *  also when the list has taken it: `isOutdone`. */
const oldRemoval = (log: readonly Change[], event: ListEvent) => log.some((c) => c.op === 'remove' && c.at < event.created_at);

/** What this device knows of one add note. `text` null: the signer did not open it, `fails` times,
 *  the last time at `openedAt` (unix seconds). '' is a text that asks nothing of this queue. */
export interface OpenedNote { at: number; text: string | null; openedAt: number; fails?: number }

/** So many notes a device remembers, the newest, for 31 days. */
const NOTES_KEPT = 300;
/** With nobody at the screen the signer opens at most so many notes in an hour. */
const OPENS_AN_HOUR = 60;

export function keepNotes(said: Record<string, OpenedNote>, now: number): Record<string, OpenedNote> {
  return Object.fromEntries(Object.entries(said).filter(([, n]) => n.at > now - 31 * 86_400)
    .sort(([a, x], [b, y]) => y.at - x.at || (a < b ? 1 : -1)).slice(0, NOTES_KEPT));
}

/**
 * What of an opened note stays on this device: only a text that asks something of this queue. The
 * wallet backups are encrypted to the same key, and their ciphertext is public: whoever may sign
 * for the person can put one into a note. Its words must not come to rest in the storage.
 */
export const noteText = (opened: string, pubkey: string): string => (opened.length <= 4_000 && readNote(opened, pubkey) ? opened : '');

/**
 * The notes to ask the signer for, because a cycle on this list needs their text. One that did not
 * open comes after those that were never asked, or it would keep each newer one away. Never one
 * that this device could not remember: it would be asked for again and again.
 */
export function notesToOpen<E extends ListEvent>({ events, text, log, pubkey, now, said = {} }: {
  events: readonly E[]; text: string | null; log: readonly Change[]; pubkey: string; now: number; said?: Record<string, OpenedNote>;
}): E[] {
  const list = parseList(text);
  if (!list) return [];
  const kept = Object.values(said);
  const from = kept.length < NOTES_KEPT ? -Infinity : Math.min(...kept.map((n) => n.at));
  const fails = (e: E) => said[e.id]?.fails ?? 0;
  return events.filter((e) => isNote(e, pubkey) && e.created_at <= now + AHEAD && !expired(e, now)
    && (!takenAlready(list, e) || oldRemoval(log, e)))
    .sort((a, b) => b.created_at - a.created_at).slice(0, NOTES_KEPT)
    .filter((e) => (said[e.id] ? said[e.id].text === null : e.created_at > from))
    .sort((a, b) => fails(a) - fails(b) || a.created_at - b.created_at || (a.id < b.id ? -1 : 1));
}

/** Those of them that may go to the signer with nobody at the screen: one that did not open waits
 *  5 minutes, after three times a day, and an hour has its limit. `inVisit`: the requests of the last
 *  hour in this visit. A press waits for none of that. */
export function opensQuietly<E extends ListEvent>(todo: readonly E[], said: Record<string, OpenedNote>, now: number, inVisit = 0): E[] {
  const asked = Math.max(inVisit, Object.values(said).filter((n) => now - n.openedAt < 3_600).length);
  return todo.filter((e) => !said[e.id] || now - said[e.id].openedAt >= ((said[e.id].fails ?? 0) < 3 ? 300 : 86_400)).slice(0, Math.max(0, OPENS_AN_HOUR - asked));
}

/** Was this deletion made before a press for the same episode that the list has taken? Another
 *  device took it while this one was offline. Then the press stands. */
function isOutdone(change: Change, notes: readonly QueueNote[], list: List, pubkey: string): boolean {
  return change.op === 'remove' && notes.some((n) => {
    if (!isNote(n.event, pubkey) || !takenAlready(list, n.event) || change.at >= pressedAt(n)) return false;
    const add = readNote(n.plaintext, pubkey);
    return add !== null && pairKey(add.item) === pairKey(change.item);
  });
}

/**
 * Deletions that must wait: the episode is on the list, and the list took a note after the
 * deletion that this device has not read. That press can be for this very episode, and then the
 * deletion does nothing (`isOutdone`). `gone`: the tags whose note no relay has any more.
 * `tags`: those that were taken, by id and time.
 */
export function removalsInDoubt({ log, text, event, notes, gone, now }: {
  log: readonly Change[]; text: string | null; event: ListEvent | null; notes: readonly QueueNote[]; gone: ReadonlySet<string>; now: number;
}): { changes: Set<Change>; tags: { id: string; at: number }[] } {
  const list = event && parseList(text);
  const old = list ? log.filter((c) => c.op === 'remove' && !c.sent?.some((p) => p.id === event.id) && list.entries.some((e) => e.key === pairKey(c.item))) : [];
  if (!list || !old.length) return { changes: new Set(), tags: [] };
  const read = new Set(notes.filter((n) => n.plaintext !== null).map((n) => shortId(n.event)));
  const unread = list.taken.filter((t) => now - t.at < NOTE_LIFE && !read.has(t.id) && !gone.has(t.id));
  const changes = new Set(old.filter((c) => unread.some((t) => t.at > c.at)));
  const tags = unread.filter((t) => [...changes].some((c) => t.at > c.at));
  return { changes, tags: tags.map(({ id, at }) => ({ id, at })) };
}

/** The notes this list may take: ours, for this queue, in date, not taken yet, and readable. Oldest first. */
function candidates({ notes, list, pubkey, now }: { notes: readonly QueueNote[]; list: List; pubkey: string; now: number }): Add[] {
  const takenIds = new Set(list.taken.map((t) => t.id));
  const seen = new Set<string>();
  const out: Add[] = [];
  for (const note of notes) {
    const { event, plaintext } = note;
    if (!isNote(event, pubkey) || seen.has(event.id)) continue;
    seen.add(event.id);
    if (takenIds.has(shortId(event))) continue;
    if (event.created_at > now + AHEAD || expired(event, now)) continue;
    const add = readNote(plaintext, pubkey);
    if (!add) continue;
    out.push({ ...add, id: event.id, created_at: event.created_at, at: pressedAt(note) });
  }
  return out.sort((a, b) => a.created_at - b.created_at || (a.id < b.id ? -1 : 1));
}

// --- the replay --------------------------------------------------------------

/** One change on one list. True when the list changed, null when it had no room. `next` is a
 *  note's: `playing` is the key of the item in this device's player. */
function apply(entries: Slot[], change: Pick<Change, 'item' | 'after'> & { op: Change['op'] | 'next'; via?: string | null }, playing: string | null): boolean | null {
  if (!known(change.item)) return null;
  const key = pairKey(change.item);
  const from = entries.findIndex((e) => e.key === key);
  if (change.op === 'add') {
    if (from !== -1) return false;
    if (entries.length >= MAX_ENTRIES) return null;
    entries.push({ tag: entryTag(change.item, change.via), key });
    return true;
  }
  if (change.op === 'next') {
    // Under the first entry when that is the one in the player, else at the top. An entry that
    // is there moves, whole; the one in the player stays where it is.
    const head = entries.findIndex((e) => e.key);
    const under = head !== -1 && entries[head].key === playing;
    if (under && from === head) return false;
    if (from === -1 && entries.length >= MAX_ENTRIES) return null;
    const entry = from === -1 ? { tag: entryTag(change.item, change.via), key } : entries.splice(from, 1)[0];
    const to = under ? head + 1 : 0;
    entries.splice(to, 0, entry);
    return to !== from;
  }
  if (from === -1) return false;
  if (change.op === 'remove') {
    for (let i = entries.length - 1; i >= 0; i--) if (entries[i].key === key) entries.splice(i, 1);
    return true;
  }
  const [entry] = entries.splice(from, 1);
  let to = 0;
  for (const a of change.after ?? []) {
    const i = entries.findIndex((e) => e.key === pairKey(a));
    if (i !== -1) { to = i + 1; break; }
  }
  entries.splice(to, 0, entry);
  return to !== from;
}

/**
 * The log and the notes, applied to what was read. The log keeps its own order; each note
 * goes in before the first change made at or after the note's time. The changes in `applied`
 * keep their place in that order and do nothing.
 */
function replay(list: List, log: readonly Change[], applied: ReadonlySet<Change>, notes: readonly Add[], playing: string | null): List & { did: Did } {
  const entries = [...list.entries];
  const taken = [...list.taken];
  const did: Did = new Map();
  const slot = (n: Add) => { const i = log.findIndex((c) => c.at >= n.at); return i === -1 ? log.length : i; };
  for (let i = 0; i <= log.length; i++) {
    for (const n of notes) {
      if (slot(n) !== i) continue;
      did.set(n, apply(entries, { op: n.op, item: n.item, via: n.via }, playing));
      const id = n.id.slice(0, 16);
      taken.push({ tag: ['taken', id, String(n.created_at)], id, at: n.created_at });
    }
    if (i < log.length) did.set(log[i], applied.has(log[i]) ? false : apply(entries, log[i], playing));
  }
  return { entries, taken, did };
}

const inDate = (now: number) => (t: Taken) => now - t.at < TAKEN_LIFE;
const toTags = (list: List, now: number) => [...list.entries.map((e) => e.tag), ...list.taken.filter(inDate(now)).map((t) => t.tag)];

/** Splits the notes into those this list takes now and those that wait for room. */
function admit(list: List, log: readonly Change[], applied: ReadonlySet<Change>, notes: readonly Add[], playing: string | null, now: number) {
  const takes: Add[] = [];
  const waiting: string[] = [];
  let base = replay(list, log, applied, takes, playing);
  for (const n of notes) {
    const next = replay(list, log, applied, [...takes, n], playing);
    const grows = next.entries.length > base.entries.length;
    const room = !(grows && itemCount(base) >= FULL)
      && [...takes, n].every((t) => next.did.get(t) !== null)
      && next.taken.filter(inDate(now)).length <= MAX_TAKEN
      && bytes(encode(toTags(next, now))) <= MAX_BYTES;
    if (room) { takes.push(n); base = next; } else waiting.push(n.id);
  }
  return { result: base, takes, waiting };
}

// --- the cycle ---------------------------------------------------------------

/** Step 4: is this change final, by the event just read? */
function isFinal(change: Change, { event, behind = false }: QueueRead, now: number): boolean {
  if (!event) return false;
  const chain = event.tags.find((t) => t[0] === 'previous')?.slice(1) ?? [];
  const sent = change.sent ?? [];
  // Our own event proves nothing until it has stood, on every relay that answered, also when
  // it names an earlier one of ours.
  const own = sent.find((p) => p.id === event.id);
  if (own) return !behind && now - own.okAt >= STANDS;
  return sent.some((p) => {
    if (chain.includes(p.id.slice(0, 8))) return true;
    return chain.length >= CHAIN && event.created_at - p.created_at >= CHAIN_AGE;
  });
}

function outerTags(event: ListEvent | null, closed: boolean): string[][] {
  const chain = event ? [event.id.slice(0, 8), ...(event.tags.find((t) => t[0] === 'previous')?.slice(1) ?? [])] : [];
  const head = [['d', LIST_D], ['alt', LIST_ALT], ...(chain.length ? [['previous', ...chain.slice(0, CHAIN)]] : [])];
  if (closed) return [...head, ['deleted', '1']];
  const ours = new Set(['d', 'alt', 'previous', 'deleted']);
  return [...head, ...(event?.tags.filter((t) => !ours.has(t[0])) ?? [])];
}

/** Steps 1 to 7 of one cycle: decided, not signed and not sent. */
export function plan<E extends ListEvent>({ now, pubkey, read, mark = null, staleSince = null, log = [], notes = [], playing = null, paused = false, turn = null }: {
  now: number;
  pubkey: string;
  /** Null means the read is not trusted. It never means "empty". */
  read: (QueueRead & { event: E | null }) | null;
  /** The newest event this device has read, or had accepted. */
  mark?: E | null;
  /** Since when every read has been stale; null when the last one was not. */
  staleSince?: number | null;
  log?: Change[];
  notes?: readonly QueueNote[];
  /** The item in this device's player. `paused`: it makes no sound, so the list's order is the
   *  screen's, also when another device put a row above it. */
  playing?: Pair | null;
  paused?: boolean;
  /** The listener just pressed the switch, and no relay has that press yet. */
  turn?: 'on' | 'off' | null;
}): Plan<E> {
  const stop = (status: PlanStatus, resend: E | null = null): Plan<E> => ({ status, publish: null, resend, log, queue: null, full: false, waiting: [] });

  // 1. A read you do not trust.
  if (!read) return stop('untrusted');
  const { event } = read;

  // 2. A read older than the mark, or one that found nothing where a mark says there is something.
  if (mark && (!event || newer(mark, event))) {
    return stop('stale', staleSince !== null && now - staleSince >= STALE_FOR ? mark : null);
  }

  // A relay answered with an older event, or none: it gets the newest one's own bytes.
  const heal = event && read.behind && event.created_at <= now + AHEAD ? event : null;

  // A closed queue: only the listener's own switch opens it again.
  if (event && isClosed(event) && turn !== 'on') return stop('closed', heal);
  if (!event && turn === 'off') return stop('closed');

  // 3. Open it.
  const list = event ? parseList(read.plaintext) : { entries: [], taken: [] };
  if (!list) return stop('unopened', heal);

  // 4. Drop what is final.
  const pending = turn === 'off' ? [] : log.filter((c) => read.alone || !isFinal(c, read, now));

  // 5. Replay the log and the notes, but no change that is in this event already: a second
  // time it could undo what came after it. And no deletion that a later press has undone.
  const applied = new Set(pending.filter((c) => c.sent?.some((p) => p.id === event?.id) || isFinal(c, read, now) || isOutdone(c, notes, list, pubkey)));
  const inPlayer = known(playing) ? pairKey(playing) : null;
  const { result, takes, waiting } = turn === 'off'
    ? { result: { entries: [] as Slot[], taken: list.taken, did: new Map() as Did }, takes: [] as Add[], waiting: [] as string[] }
    : admit(list, pending, applied, candidates({ notes, list, pubkey, now }), inPlayer, now);
  const kept = pending.filter((c) => c.sent?.length || result.did.get(c) !== false);

  const seen = new Set<string>();
  const queue: Entry[] = [];
  for (const e of result.entries) {
    if (!e.key || seen.has(e.key)) continue;
    seen.add(e.key);
    // What plays here is shown first, wherever another device has put it.
    queue[e.key === inPlayer && !paused ? 'unshift' : 'push']({ ...pairOf(e.tag)!, via: appName(e.tag[4]) });
  }
  const done = (status: PlanStatus, publish: Plan['publish'] = null): Plan<E> => ({
    status, publish, resend: publish ? null : heal, log: kept, queue, full: queue.length >= FULL, waiting,
  });

  // 6. Only when the list changed. An old taken tag that may go is no reason.
  const same = encode(result.entries.map((e) => e.tag)) === encode(list.entries.map((e) => e.tag));
  const mustSay = turn === 'off' || (turn === 'on' && (!event || isClosed(event)));
  if (same && !takes.length && !mustSay) return done('idle');

  // 7. What to sign.
  if (event && event.created_at > now + AHEAD) return done('ahead');
  const tags = toTags(result, now);
  const plaintext = tags.length ? encode(tags) : '';
  if (bytes(plaintext) > MAX_BYTES) return done('too-big');
  return done('publish', {
    kind: LIST_KIND,
    created_at: Math.max(now, event ? event.created_at + 1 : 0),
    tags: outerTags(event, turn === 'off'),
    plaintext,
    changes: kept.filter((c) => result.did.get(c) !== null).map((c) => c.id),
  });
}

/**
 * Step 9: what the device keeps after a publish. `okAt` is when a relay that was read answered
 * OK true, or null when none did. Only the changes that were in the event count as sent in it,
 * not one the listener made while the signer worked.
 */
export function settle<E extends ListEvent>({ log, mark, event, changes, okAt }: {
  log: Change[]; mark: E | null; event: E; changes: readonly string[]; okAt: number | null;
}): { log: Change[]; mark: E | null } {
  if (okAt === null) return { log, mark };
  const sent = { id: event.id, created_at: event.created_at, okAt };
  return {
    log: log.map((c) => (changes.includes(c.id) ? { ...c, sent: [...(c.sent ?? []), sent] } : c)),
    mark: !mark || newer(event, mark) ? event : mark,
  };
}

// --- this app: from a change on the device to the log --------------------------

/** One row of the queue on this device: its pair, or null for one that stays here. */
export type RowPair = Pair | null;

const pairsBefore = (rows: readonly RowPair[], at: number): Pair[] => {
  const out: Pair[] = [];
  for (let i = at - 1; i >= 0 && out.length < 3; i--) if (rows[i]) out.push(rows[i]!);
  return out;
};

/**
 * The log after the queue on this device went from `before` to `after`. Every writer of the
 * queue passes here, so a finished episode, a skip, a delete and CLEAR are all the same thing:
 * rows that went. `moved` is the row the listener moved, for a change of order.
 *
 * Unsent lines that the new one makes pointless go: everything about a row that is deleted
 * now, and an earlier move of a row that moves again. A delete stays when the row is added
 * again (it goes to the bottom), and what a relay has stays until it is final. The same rows
 * as `before` and as `after`, with `moved`: the first one started (`Change.still`).
 */
export function logChange(log: readonly Change[], before: readonly RowPair[], after: readonly RowPair[], o: {
  now: number; newId: () => string; moved?: RowPair;
}): Change[] {
  const had = new Set(before.flatMap((p) => (p ? pairKey(p) : [])));
  const has = new Set(after.flatMap((p) => (p ? pairKey(p) : [])));
  let out = [...log];
  const line = (op: Change['op'], item: Pair, above?: Pair[], still = false) => {
    out = out.filter((c) => op === 'add' || c.sent?.length || pairKey(c.item) !== pairKey(item) || (op === 'move' && c.op !== 'move'));
    out.push({ id: o.newId(), op, item: { feedGuid: item.feedGuid.toLowerCase(), itemGuid: item.itemGuid }, ...(above ? { after: above } : {}), ...(still ? { still } : {}), at: o.now });
  };
  for (const p of before) if (p && !has.has(pairKey(p))) line('remove', p);
  for (const p of after) if (p && !had.has(pairKey(p))) line('add', p);
  if (o.moved && had.has(pairKey(o.moved))) {
    const at = after.findIndex((p) => p && pairKey(p) === pairKey(o.moved!));
    // Unless it takes the place of a move that has not gone out: then it is that move.
    const still = after === before && !log.some((c) => c.op === 'move' && !c.still && !c.sent?.length && pairKey(c.item) === pairKey(o.moved!));
    if (at >= 0) line('move', o.moved, pairsBefore(after, at), still);
  }
  return out;
}

/** The log of a switch that just came on: one add per row, in the order of this device. */
export function firstLog(rows: readonly RowPair[], o: { now: number; newId: () => string }): Change[] {
  return logChange([], [], rows, o);
}

/**
 * The log of a device that has never read or sent a list: each row on it is an add, also one
 * that the log does not name (it was lost, or the disk was full). Without this the first list
 * from another device would take such a row away.
 */
export function wholeLog(log: readonly Change[], rows: readonly RowPair[], o: { now: number; newId: () => string }): Change[] {
  const named = new Set(log.filter((c) => c.op === 'add').map((c) => pairKey(c.item)));
  return [...firstLog(rows.filter((r) => r && !named.has(pairKey(r))), o), ...log];
}

/**
 * The rows on screen after a cycle: `entries` in their order, each with this device's own row
 * for it when there is one, and the rows that stay on this device (`pair` null) where they
 * were, each under the row it stood under.
 */
export function joinRows<R>(rows: readonly { row: R; pair: RowPair }[], entries: readonly Entry[], make: (e: Entry) => R): R[] {
  const own = new Map<string, R>();
  for (const { row, pair } of rows) if (pair && !own.has(pairKey(pair))) own.set(pairKey(pair), row);
  const out: { row: R; key: string | null }[] = entries.map((e) => ({ row: own.get(pairKey(e)) ?? make(e), key: pairKey(e) }));
  rows.forEach(({ row, pair }, i) => {
    if (pair) return;
    let at = 0;
    for (let j = i - 1; j >= 0; j--) {
      const above = rows[j];
      const k = out.findIndex((x) => (above.pair ? x.key === pairKey(above.pair) : x.row === above.row));
      if (k >= 0) { at = k + 1; break; }
    }
    out.splice(at, 0, { row, key: null });
  });
  return out.map((x) => x.row);
}

/** How many entries of `after` are not on `before`: what a join added. */
export const addedTo = (before: readonly Pair[], after: readonly Pair[]): number => {
  const had = new Set(before.map(pairKey));
  return new Set(after.map(pairKey).filter((k) => !had.has(k))).size;
};

/** The pairs a plaintext holds, or null when it did not open. */
export function entriesOf(plaintext: string | null): Pair[] | null {
  return parseList(plaintext)?.entries.flatMap((e) => pairOf(e.tag) ?? []) ?? null;
}

/** A log read back from disk: a line of the wrong shape is no line. */
export function readLog(raw: unknown): Change[] {
  if (!Array.isArray(raw)) return [];
  const pair = (p: unknown): p is Pair => !!p && typeof (p as Pair).feedGuid === 'string' && typeof (p as Pair).itemGuid === 'string' && known(p as Pair);
  return (raw as Change[]).filter((c) => !!c && typeof c.id === 'string' && typeof c.at === 'number'
    && (c.op === 'add' || c.op === 'remove' || c.op === 'move') && pair(c.item)
    && (c.after === undefined || (Array.isArray(c.after) && c.after.every(pair)))
    && (c.sent === undefined || (Array.isArray(c.sent) && c.sent.every((s) => !!s && typeof s.id === 'string' && typeof s.created_at === 'number' && typeof s.okAt === 'number'))));
}
