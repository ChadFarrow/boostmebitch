// ---------------------------------------------------------------------------
// A listener clip on Nostr: the wire format, and what the app makes of its own
// events there. The spec is PC20-Nostr `pc20-clips.md` (a draft).
//
// DELIBERATELY IMPORT-FREE. `scripts/check-clip-event.mjs` loads this module under
// plain Node (`node --experimental-strip-types`) to pin the real thing. What it
// needs from `./playlist-event.ts` (newest-wins, the kind 5 rule) is PASSED IN.
//
// TWO EVENTS PER CLIP (Chad, 2026-12-27; docs/feeds.md, "Clips on Nostr"):
//   - the SAVED CLIP, kind 35333: addressable, `d` = the clip's id, so a later version
//     replaces it and it shows in no timeline;
//   - the CLIP NOTE, kind 1: a comment under the episode, as a boost note is one. It is
//     signed ONCE. The app finds it again by its `q` tag, which names the saved clip.
// Neither moves money, so neither carries an amount, a `zap` tag or a boost mark.
// ---------------------------------------------------------------------------

/** The event kind. ONE constant: a later change is this one line (Chad, 2026-12-20: "35333 it is"). */
export const CLIP_EVENT_KIND = 35333;

const ITEM_PREFIX = 'podcast:item:guid:';
const FEED_PREFIX = 'podcast:guid:';
/** The NIP-73 kinds. On EVERY event, a tombstone too: a reader's query asks for them, so a
 *  delete without them never reaches it. */
const K_TAGS = [['k', 'podcast:item:guid'], ['k', 'podcast:guid']];

export interface ClipEventDraft {
  /** The clip's id, its `d`. */
  id: string;
  title: string;
  feedGuid: string;
  itemGuid: string;
  startSec: number;
  endSec: number;
  /** The clip's page (https). The one tag with a link, so a page that moves changes one tag. */
  url: string;
  /** Unix seconds the clip was made, or null when unknown. */
  publishedAt: number | null;
  /** What a client that does not know the kind shows (NIP-31). */
  alt: string;
}

export interface ClipEventTemplate {
  kind: number;
  created_at: number;
  tags: string[][];
  content: string;
}

export interface ClipEventShape extends ClipEventTemplate {
  id: string;
  pubkey: string;
}

export function clipAddress(pubkey: string, d: string): string {
  return `${CLIP_EVENT_KIND}:${pubkey}:${d}`;
}

/** Seconds as the spec writes them: digits with an optional fraction, never an exponent. */
export function clipSeconds(sec: number): string {
  return String(Math.round(sec * 100) / 100);
}

const oneLine = (s: string) => s.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').trim();

export function buildClipTemplate(c: ClipEventDraft, createdAt: number, client: string[]): ClipEventTemplate {
  const tags: string[][] = [
    ['d', c.id],
    ['title', oneLine(c.title)],
    // The item GUID byte for byte; the feed GUID in lower case, because a relay matches `#i` exactly.
    ['i', `${ITEM_PREFIX}${c.itemGuid}`],
    ['i', `${FEED_PREFIX}${c.feedGuid.toLowerCase()}`],
    ...K_TAGS.map((t) => [...t]),
    ['start', clipSeconds(c.startSec)],
    ['end', clipSeconds(c.endSec)],
    ['r', c.url],
  ];
  if (c.publishedAt !== null) tags.push(['published_at', String(c.publishedAt)]);
  tags.push(client, ['alt', oneLine(c.alt)]);
  return { kind: CLIP_EVENT_KIND, created_at: createdAt, tags, content: '' };
}

/** The deleted version: a relay that ignores NIP-09 still serves it in place of the clip. */
export function buildClipTombstone(d: string, createdAt: number, client: string[]): ClipEventTemplate {
  return {
    kind: CLIP_EVENT_KIND,
    created_at: createdAt,
    tags: [['d', d], ['title', ''], ['deleted', '1'], ...K_TAGS.map((t) => [...t]), client, ['alt', 'Deleted podcast clip']],
    content: '',
  };
}

/** The NIP-09 delete request: for the address when `d` is given, and for each clip note. Only
 *  what a relay has now is named (lib/nostr/clips.ts, `removeClipEvent`). */
export function buildClipDelete(pubkey: string, d: string | null, createdAt: number, client: string[], noteIds: string[] = []): ClipEventTemplate {
  const tags: string[][] = [];
  if (d !== null) tags.push(['a', clipAddress(pubkey, d)]);
  for (const id of noteIds) tags.push(['e', id]);
  if (d !== null) tags.push(['k', String(CLIP_EVENT_KIND)]);
  if (noteIds.length) tags.push(['k', '1']);
  return { kind: 5, created_at: createdAt, tags: [...tags, client], content: '' };
}

const values = (tags: string[][], name: string): string[] =>
  tags.filter((t) => t[0] === name && typeof t[1] === 'string').map((t) => t[1]);

const SECONDS_RE = /^\d+(\.\d+)?$/;

export type ClassifiedClip =
  | { form: 'clip'; d: string; title: string; itemGuid: string; feedGuid: string; startSec: number; endSec: number }
  | { form: 'deleted'; d: string }
  | { form: 'refused' };

/** What one event is, in the spec's order ("What a reader refuses"). The TAGS make a clip, never
 *  the kind alone: another app can use the number. */
export function classifyClipEvent(ev: { kind: number; tags: string[][] }): ClassifiedClip {
  if (ev.kind !== CLIP_EVENT_KIND || !Array.isArray(ev.tags)) return { form: 'refused' };
  const d = values(ev.tags, 'd')[0];
  if (!d) return { form: 'refused' };
  if (values(ev.tags, 'deleted')[0] === '1' && values(ev.tags, 'k').includes('podcast:item:guid')) return { form: 'deleted', d };
  const title = oneLine(values(ev.tags, 'title')[0] ?? '');
  const ids = values(ev.tags, 'i');
  const items = ids.filter((v) => v.startsWith(ITEM_PREFIX) && v.length > ITEM_PREFIX.length);
  const feeds = ids.filter((v) => v.startsWith(FEED_PREFIX) && v.length > FEED_PREFIX.length);
  const start = values(ev.tags, 'start');
  const end = values(ev.tags, 'end');
  if (!title || items.length !== 1 || feeds.length !== 1 || start.length !== 1 || end.length !== 1) return { form: 'refused' };
  if (!SECONDS_RE.test(start[0]) || !SECONDS_RE.test(end[0])) return { form: 'refused' };
  const startSec = Number(start[0]);
  const endSec = Number(end[0]);
  if (!Number.isFinite(endSec) || endSec <= startSec) return { form: 'refused' };
  return { form: 'clip', d, title, itemGuid: items[0].slice(ITEM_PREFIX.length), feedGuid: feeds[0].slice(FEED_PREFIX.length), startSec, endSec };
}

/**
 * True when the event already says what a save would send now. `alt`, `client`, `published_at`
 * and the time of the event are left out: none of them is the clip. `r` is in, so a page that
 * moved reads as changed and the next press sends the new link (only the maker can sign it).
 */
export function clipEventIsCurrent(ev: { tags: string[][] }, c: ClipEventDraft): boolean {
  const want = buildClipTemplate(c, 0, ['client', '']).tags;
  return ['title', 'i', 'start', 'end', 'r'].every((name) => {
    const a = values(ev.tags, name).sort();
    const b = values(want, name).sort();
    return a.length === b.length && a.every((v, i) => v === b[i]);
  });
}

/** One address of the maker's own, as a read of their relays found it. */
export interface OwnClipEvent<E> {
  /** The newest version when it is on Nostr now, or null when the clip is deleted there. */
  event: E | null;
  /** The newest time seen for the address, a delete included: the next version must come after it. */
  at: number;
}

/**
 * The maker's clips on Nostr by `d`: the newest version of each address, and whether a
 * tombstone or their own kind 5 deleted it. A version this reader refuses still counts as
 * there (`event`), because a save must replace it and a delete must remove it.
 */
export function ownClipEvents<E extends ClipEventShape>(
  events: E[],
  kind5s: { kind: number; pubkey: string; created_at: number; tags: string[][] }[],
  pubkey: string,
  deps: {
    newerThan: (a: E, b: E | null) => boolean;
    deletedByKind5: (newest: E, address: string, kind5s: { kind: number; pubkey: string; created_at: number; tags: string[][] }[]) => boolean;
  },
): Map<string, OwnClipEvent<E>> {
  const newest = new Map<string, E>();
  for (const e of events) {
    if (e.kind !== CLIP_EVENT_KIND || e.pubkey !== pubkey || !Array.isArray(e.tags)) continue;
    const d = values(e.tags, 'd')[0];
    if (d && deps.newerThan(e, newest.get(d) ?? null)) newest.set(d, e);
  }
  const out = new Map<string, OwnClipEvent<E>>();
  for (const [d, e] of newest) {
    const gone = classifyClipEvent(e).form === 'deleted' || deps.deletedByKind5(e, clipAddress(pubkey, d), kind5s);
    out.set(d, { event: gone ? null : e, at: e.created_at });
  }
  // A relay that honours NIP-09 drops the clip and the tombstone and keeps only the kind 5.
  const prefix = clipAddress(pubkey, '');
  for (const k of kind5s) {
    if (k.kind !== 5 || k.pubkey !== pubkey) continue;
    for (const a of values(k.tags, 'a')) {
      if (!a.startsWith(prefix)) continue;
      const d = a.slice(prefix.length);
      const cur = out.get(d);
      out.set(d, { event: cur?.event ?? null, at: Math.max(cur?.at ?? 0, k.created_at) });
    }
  }
  return out;
}

/** Where a clip stands on Nostr. `unknown`: not every relay answered, which is NOT "not saved". */
export type ClipNostrState = 'none' | 'saved' | 'changed' | 'unknown';

export function clipNostrState(own: OwnClipEvent<{ tags: string[][] }> | undefined, complete: boolean, c: ClipEventDraft): ClipNostrState {
  if (own?.event) return clipEventIsCurrent(own.event, c) ? 'saved' : 'changed';
  return complete ? 'none' : 'unknown';
}

/**
 * One relay that did not take an event, as one line a person can read. `why` is the relay's
 * own text (NIP-01 `OK false`, "<prefix>: <words>") or the library's: a stranger's text, so it
 * is cut and shown as text only.
 */
export function relayRefusal(relay: string, why: string): string {
  const host = relay.replace(/^wss?:\/\//i, '').replace(/(^|[^/])\/+$/, '$1');
  const w = oneLine(why);
  if (/timed out/i.test(w)) return `${host}: no answer`;
  if (!w || /connection|websocket|closed|errored/i.test(w)) return `${host}: could not connect`;
  const said = [...w.replace(/^(blocked|restricted|invalid|error|pow|rate-limited|auth-required|duplicate|mute):\s*/i, '')].slice(0, 100).join('');
  return `${host}: ${said || w}`;
}

// ---------------------------------------------------------------------------
// The clip NOTE (kind 1). Its `clip` tag is the Hopp app's, format version 1:
// https://gitlab.com/nodesignal/hopp/-/blob/main/docs/clip-format.md
// ---------------------------------------------------------------------------

const NOTE_KIND = 1;
/** Seconds in a `clip` tag: decimal, at most three decimals. Hopp's own reader has the same limit. */
const NOTE_SECONDS_RE = /^\d{1,8}(\.\d{1,3})?$/;
/** The longest stretch a note may name, and the latest start: `CLIP_MAX_SEC` and
 *  `CLIP_TIME_MAX_SEC` (lib/community/clip-rules.ts), held equal by `check:clipevent`. */
export const NOTE_CLIP_MAX_SEC = 300;
export const NOTE_CLIP_TIME_MAX_SEC = 10_000_000;
/** A first line longer than this is somebody's sentence, not a title. */
const NOTE_TITLE_MAX = 140;
/** As in a boost note: a longer page link is left off, never cut (lib/nostr/boost-notes.ts). */
const HINT_MAX = 512;
/** The longest name of a show or an episode in the text, as in a boost note. */
const NAME_MAX = 120;
/** Marks that turn the direction of text, or that show as nothing. */
const HIDDEN_MARKS = /[\u061c\u200b\u200e\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/g;

export interface ClipNoteDraft extends ClipEventDraft {
  /** `clipNoteFrom`: the show and the episode, for people. */
  from: string;
  /** "12:34 to 13:32", for people. A reader takes the times from the `clip` tag only. */
  range: string;
  /** The show's and the episode's page, as the `i` tags of a boost note name them. */
  showUrl: string;
  episodeUrl: string;
}

/** A clip as a video file on the maker's upload server. */
export interface ClipFile { url: string; sha256: string; size: number; width: number; height: number; seconds: number }

/** The words of the note, before its links. A person may write others (`words`). */
export function clipNoteWords(c: Pick<ClipNoteDraft, 'title' | 'from' | 'range'>): string {
  return `${plainLine(c.title)}\n\n${c.from}\n${c.range}`;
}

const hinted = (id: string, url: string): string[] => (url && url.length <= HINT_MAX ? ['i', id, url] : ['i', id]);

/**
 * The note under the episode. `q` names the saved clip by its address and `k` its kind: `q`
 * is a quote (NIP-18), so no client takes the note for a reply to something, and one query
 * (`#k` 35333, kind 1) finds every clip note of a maker again. The times are the clip's own,
 * also when it is shorter than the 3 s that Hopp plays: Hopp then shows a comment, so the text
 * alone must be complete: the title, the times, and the link ALONE on a line (Hopp
 * takes such a line off where it plays the clip itself).
 *
 * ONE NOTE HOLDS THE LINK AND THE FILE (Chad, 2026-12-29: "maybe both"). The MP4's own address is
 * alone on the last line, because that is what a client plays in the timeline; `imeta` (NIP-92)
 * only describes it. With no file the note is the link alone.
 *
 * `maker`: the key of the person who posts, when the clip is their own. Null for somebody else's
 * clip: a `q` would name a saved clip that may not be there. Their note is found by its `r`.
 */
export function buildClipNote(c: ClipNoteDraft, maker: string | null, createdAt: number, client: string[],
  { file, words }: { file?: ClipFile | null; words?: string } = {}): ClipEventTemplate {
  const length = (Math.round(c.endSec * 100) - Math.round(c.startSec * 100)) / 100;
  return {
    kind: NOTE_KIND,
    created_at: createdAt,
    tags: [
      hinted(`${FEED_PREFIX}${c.feedGuid.toLowerCase()}`, c.showUrl), ['k', 'podcast:guid'],
      hinted(`${ITEM_PREFIX}${c.itemGuid}`, c.episodeUrl), ['k', 'podcast:item:guid'],
      ['clip', clipSeconds(c.startSec), clipSeconds(length)],
      ...(maker ? [['q', clipAddress(maker, c.id)], ['k', String(CLIP_EVENT_KIND)]] : []),
      ['r', c.url],
      ...(file ? [['imeta', `url ${file.url}`, 'm video/mp4', `x ${file.sha256}`, `size ${file.size}`, `dim ${file.width}x${file.height}`, `duration ${file.seconds}`]] : []),
      client,
    ],
    content: `${(words ?? clipNoteWords(c)).trim()}\n${c.url}${file ? `\n\n${file.url}` : ''}`.trim(),
  };
}

/** One line of somebody else's words, without the marks that show as nothing. */
export const plainLine = (v: string): string => oneLine(v.replace(HIDDEN_MARKS, '')).replace(/\s+/g, ' ');

/** "Clip from <show>: <episode>". Both names are the feed's own words: one line, cut, and with
 *  no mark that turns the text after them backwards. */
export function clipNoteFrom(show: string, episode: string): string {
  const name = (v: string) => {
    const flat = [...plainLine(v)];
    return flat.length > NAME_MAX ? `${flat.slice(0, NAME_MAX - 1).join('').trimEnd()}…` : flat.join('');
  };
  return `Clip from ${[name(show), name(episode)].filter(Boolean).join(': ') || 'a podcast'}`;
}

/** The stretch a note names, and its episode. */
export interface NoteClip {
  feedGuid: string;
  itemGuid: string;
  startSec: number;
  endSec: number;
}

/**
 * The clip a note carries, or null: then the note is an ordinary comment. A STRANGER WROTE
 * EVERY VALUE. Two `clip` tags name none (Hopp's rule); a number is digits with an optional
 * fraction, so no `1e9`, sign, `NaN` or `12:34`; and the note must name exactly one episode
 * and one show. The format only asks for the show ("should"), but an item GUID is unique only
 * inside its feed, so without it there is no episode to play. Kind 1 only: the format also reads
 * kind 1111, which waits (Chad).
 */
export function clipOfNote(ev: { kind: number; tags: string[][] } | null | undefined): NoteClip | null {
  if (!ev || ev.kind !== NOTE_KIND || !Array.isArray(ev.tags)) return null;
  const tags = ev.tags.filter((t) => Array.isArray(t));
  const clips = tags.filter((t) => t[0] === 'clip');
  if (clips.length !== 1) return null;
  const [, start, length] = clips[0];
  const seconds = (v: unknown): number => (typeof v === 'string' && NOTE_SECONDS_RE.test(v) ? Number(v) : NaN);
  const startSec = seconds(start);
  const lengthSec = seconds(length);
  if (!(startSec <= NOTE_CLIP_TIME_MAX_SEC) || !(lengthSec > 0 && lengthSec <= NOTE_CLIP_MAX_SEC)) return null;
  const one = (prefix: string): string | null => {
    const found = new Set(values(tags, 'i').filter((v) => v.startsWith(prefix) && v.length > prefix.length));
    return found.size === 1 ? [...found][0].slice(prefix.length) : null;
  };
  const itemGuid = one(ITEM_PREFIX);
  const feedGuid = one(FEED_PREFIX);
  if (!itemGuid || !feedGuid) return null;
  // Rounded: 0.1 + 0.2 must not become the end of a clip.
  return { feedGuid: feedGuid.toLowerCase(), itemGuid, startSec, endSec: Math.round((startSec + lengthSec) * 1000) / 1000 };
}

/**
 * A clip note's text as the card shows it: the first line as the title, and what is left.
 * A first line with a link or a `nostr:` name in it, or as long as a sentence, is no title: it
 * stays in the text, which the card draws as for any comment, and `title` is ''. `range` is the
 * card's own wording of the times: a line that says only that is left out. `link` is an https
 * address that stands ALONE on the last line, where this app and Hopp both put the clip's page:
 * the card names its host in place of the raw address (Hopp's has some 200 characters). One with
 * a user name in it stays in the text, because `https://known.example@evil.example` is a trick.
 * `files`: the addresses that the note's own `imeta` tags describe (`noteFiles`). One alone on the
 * last line is the clip as a file: the card plays the clip itself, so that line goes.
 */
export function clipNoteText(body: string, range: string, files: readonly string[] = []): { title: string; rest: string; link: string } {
  const lines = body.trimEnd().split(/\r?\n/);
  if (files.includes(lines[lines.length - 1].trim())) lines.pop();
  const at = lines.findIndex((l) => l.trim());
  let title = '';
  if (at >= 0) {
    const first = oneLine(lines[at].replace(HIDDEN_MARKS, ''));
    if (first && [...first].length <= NOTE_TITLE_MAX && !/:\/\/|nostr:/i.test(first)) {
      title = first;
      lines.splice(0, at + 1);
    }
  }
  const text = lines.filter((l) => l.trim() !== range).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  const link = pageLink(text.slice(text.lastIndexOf('\n') + 1).trim());
  return { title, rest: link ? text.slice(0, text.lastIndexOf('\n') + 1).trim() : text, link };
}

/** The addresses that a note's `imeta` tags describe. */
export function noteFiles(tags: readonly string[][] | undefined): string[] {
  return (tags ?? []).filter((t) => t[0] === 'imeta').flatMap((t) => t.slice(1))
    .filter((v) => typeof v === 'string' && v.startsWith('url ')).map((v) => v.slice(4).trim());
}

/** `line` when it is one https address and nothing else, else ''. */
function pageLink(line: string): string {
  if (!/^https:\/\/[^\s<>"']+$/i.test(line)) return '';
  try {
    const u = new URL(line);
    return u.username || u.password ? '' : u.href;
  } catch {
    return '';
  }
}

/**
 * The maker's own clip notes that are out, by clip id, oldest first. A note that quotes the
 * saved clip with no `clip` tag is something the maker wrote about it elsewhere: not ours, so
 * a removal never takes it.
 */
export function ownClipNotes<E extends ClipEventShape>(
  events: E[],
  kind5s: { kind: number; pubkey: string; tags: string[][] }[],
  pubkey: string,
): Map<string, E[]> {
  const gone = new Set(kind5s.filter((k) => k.kind === 5 && k.pubkey === pubkey).flatMap((k) => values(k.tags, 'e')));
  const prefix = clipAddress(pubkey, '');
  const out = new Map<string, E[]>();
  for (const e of [...events].sort((a, b) => a.created_at - b.created_at)) {
    if (e.kind !== NOTE_KIND || e.pubkey !== pubkey || gone.has(e.id) || !values(e.tags, 'clip').length) continue;
    const d = values(e.tags, 'q').find((v) => v.startsWith(prefix) && v.length > prefix.length)?.slice(prefix.length);
    if (d) out.set(d, [...(out.get(d) ?? []), e]);
  }
  return out;
}

/** The notes of one person about somebody else's clip, oldest first: a `clip` tag, and the clip's
 *  page in an `r` tag. */
export function sharedClipNotes<E extends ClipEventShape>(
  events: E[],
  kind5s: { kind: number; pubkey: string; tags: string[][] }[],
  pubkey: string,
  url: string,
): E[] {
  const gone = new Set(kind5s.filter((k) => k.kind === 5 && k.pubkey === pubkey).flatMap((k) => values(k.tags, 'e')));
  return events
    .filter((e) => e.kind === NOTE_KIND && e.pubkey === pubkey && !gone.has(e.id) && values(e.tags, 'clip').length > 0 && values(e.tags, 'r').includes(url))
    .sort((a, b) => a.created_at - b.created_at);
}

/** Whether the note of one clip is out. `unknown`: not found, and a relay did not answer, so a
 *  new note could be a second one. */
export type ClipNoteState = 'there' | 'none' | 'unknown';

export function clipNoteState(notes: unknown[] | undefined, complete: boolean): ClipNoteState {
  if (notes?.length) return 'there';
  return complete ? 'none' : 'unknown';
}
