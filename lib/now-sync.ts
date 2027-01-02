// "Keep my place on my other devices" (alpha only): which device listened last, what goes
// out, and when. Pure and import-free, so `npm run check:nowsync` runs these functions and
// not a copy. The reads, the signer and the player are in `lib/nostr/now-playing.ts` and
// `lib/now-sync-run.ts`. The whole design: docs/nostr.md, "Now playing on another device".
//
// ONE RULE DECIDES EVERYTHING: the time of the last real LISTENING, in unix seconds (`at`).
// Never the time the app was opened, and never which place is further on: somebody who went
// back on purpose listened later, so the earlier place wins. The event carries that time as
// its own date too (`noteDate`), so a relay refuses an older place by itself (NIP-01).

/** One item and the place in it. `item: ''`: something that is not synced (a live show, a
 *  feed Podcast Index does not know), or a note that names nothing. Its time still counts. */
export interface Heard {
  /** The `<podcast:guid>` of the feed the item lives in. */
  feed: string;
  /** The item's `<guid>`. */
  item: string;
  /** The place, and the length (0 = not known), in seconds. */
  t: number;
  d: number;
  /** When somebody last listened to it, unix seconds. */
  at: number;
  /** It played to its end and nothing came after it. */
  end?: boolean;
}

/** This device's own last listening. `by`: the account it was for, null while signed out. */
export interface HeardHere extends Heard { by: string | null }

/** A time more than this ahead of our clock is wrong, and is not believed. */
export const CLOCK_AHEAD_SEC = 600;
/** Playback shorter than this is not listening: a press by mistake, a start with no sound. */
export const HEARD_MIN_SEC = 5;
/**
 * While it plays, one note in this many seconds. A phone can freeze the page right after a
 * pause on the lock screen, so the note from before it is what the other device gets: two
 * minutes is the most a person then hears again. Each note is two requests to the signer
 * (encrypt, sign), so 60 an hour, which only a signer that answers by itself may get.
 */
export const PACE_SEC = 120;
/** A new item is told sooner, but a person who skips through a list sends one, not ten. */
export const NEW_ITEM_SEC = 30;
/** After a signer did not answer, playback alone does not ask it again for this long. */
export const REST_SEC = 600;
/** Two in a row that failed, and the switch stops until the person turns it on again. */
export const MAX_STRIKES = 2;
/** The thresholds of lib/resume-position.ts: under the first a place is the start, and
 *  within the second of the end the episode is over. `check:nowsync` holds them equal. */
export const START_SEC = 15;
export const TAIL_SEC = 30;

const believed = (at: number, now: number) => at <= now + CLOCK_AHEAD_SEC;

/** The time to write for listening NOW: later than what this device knows of, also when its
 *  own clock is behind, or its next place would lose to one it has already passed. */
export function heardNow(now: number, knownAt: number | null | undefined): number {
  return knownAt && believed(knownAt, now) ? Math.max(now, knownAt + 1) : now;
}

/** The date of the event: the time of the listening, and always after the one it replaces. */
export function noteDate(at: number, knownDate: number | null | undefined): number {
  return Math.max(at, (knownDate ?? 0) + 1);
}

/** This device's listening as far as `npub` may use it. Another account's counts for
 *  nothing. A signed-out one keeps the player as it is, and is never sent. */
const usable = (here: HeardHere | null, npub: string, now: number) =>
  (here && believed(here.at, now) && (here.by === null || here.by === npub) ? here : null);

/** Can an event of this date be newer than what was heard here? If not, the signer is not
 *  asked to open it. */
export function worthOpening(date: number, here: HeardHere | null, npub: string, now: number): boolean {
  return believed(date, now) && date > (usable(here, npub, now)?.at ?? 0);
}

/** Does `mine` tell the other device something that `last` does not? */
export function saysMore(mine: Heard, last: Heard | null): boolean {
  if (!last) return true;
  return mine.item !== last.item || mine.feed !== last.feed || !!mine.end !== !!last.end
    || Math.abs(mine.t - last.t) >= START_SEC || mine.at - last.at >= 60;
}

/** `take`: the other device's listening is the later one, so this device may ask about it
 *  (`worthAsking`). `send`: tell the other device about this one's. */
export function decide(here: HeardHere | null, npub: string, there: Heard | null, now: number): 'take' | 'send' | 'keep' {
  const mine = usable(here, npub, now);
  const theirs = there && believed(there.at, now) ? there : null;
  if (theirs && theirs.at > (mine?.at ?? 0)) return theirs.item ? 'take' : 'keep';
  if (mine?.item && mine.by === npub && mine.at > (theirs?.at ?? 0) && saysMore(mine, theirs)) return 'send';
  return 'keep';
}

/**
 * Is there something to choose, so that a person is asked? No, when the other device played its
 * item to the end, and no, when this device holds the same item at nearly the same place. A song
 * always starts at 0:00, so the same song is never a choice. `here`: what the player holds.
 */
export function worthAsking(there: Heard, here: Pick<Heard, 'feed' | 'item' | 't'> | null, song: boolean): boolean {
  if (there.end) return false;
  if (here?.item !== there.item || here.feed !== there.feed) return true;
  return !song && Math.abs(here.t - startOf(there, song)) >= START_SEC;
}

/** May a note of the time `at` go over the newest event, dated `after`? Not when that one is
 *  newer listening. And not when its clock is wrong: only a date still further ahead would
 *  replace it, so this waits until that time is reached. */
export function maySend(at: number, after: number, now: number): boolean {
  return at > after && believed(after, now);
}

/** Is it time to send while the person listens? `stopped`: a pause, or the page went away. */
export function sendDue(o: {
  stopped: boolean; mine: Heard; last: Heard | null; now: number; lastTry: number; resting: boolean;
}): boolean {
  if (!saysMore(o.mine, o.last)) return false;
  if (o.stopped) return true;
  const other = o.mine.item !== o.last?.item || o.mine.feed !== o.last?.feed;
  return o.now - o.lastTry >= (o.resting ? REST_SEC : other ? NEW_ITEM_SEC : PACE_SEC);
}

/** Where the item starts on this device. `song`: a song always starts at 0:00, as after a
 *  reload (docs/ui.md, "A resume keeps the list"). */
export function startOf(h: Heard, song: boolean): number {
  if (song || h.end || h.t < START_SEC) return 0;
  return h.d > 0 && h.d - h.t <= TAIL_SEC ? 0 : h.t;
}

/** The text of the note. Made so that a shared format can take it over: the ids that every
 *  Podcasting 2.0 app knows, and no title, address or payee. */
export function noteText(h: Heard, app: string): string {
  return JSON.stringify({
    v: 1, feed: h.feed, item: h.item, t: Math.floor(h.t), d: Math.floor(h.d), at: h.at, app, ...(h.end ? { end: true } : {}),
  });
}

const seconds = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
const id = (v: unknown, max: number) => (typeof v === 'string' && v.length > 0 && v.length <= max ? v : null);

/** What a note says. A text this app cannot read names nothing, at the event's own date: it
 *  is not "no note", so an older place never goes over it. */
export function readNote(text: string, date: number): Heard {
  const nothing: Heard = { feed: '', item: '', t: 0, d: 0, at: date };
  let v: Record<string, unknown> | null;
  try { v = JSON.parse(text) as Record<string, unknown> | null; } catch { return nothing; }
  if (!v || typeof v !== 'object' || v.v !== 1) return nothing;
  const feed = id(v.feed, 200);
  const item = id(v.item, 2000);
  const t = seconds(v.t);
  const at = seconds(v.at);
  if (!feed || !item || t === null || !at) return nothing;
  // Never later than the event itself: only a made-up note says that.
  return { feed, item, t, d: seconds(v.d) ?? 0, at: Math.min(Math.floor(at), date), ...(v.end === true ? { end: true } : {}) };
}
