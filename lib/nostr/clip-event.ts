// ---------------------------------------------------------------------------
// A listener clip on Nostr: the wire format, and what the app makes of its own
// events there. The spec is PC20-Nostr `pc20-clips.md` (a draft).
//
// DELIBERATELY IMPORT-FREE. `scripts/check-clip-event.mjs` loads this module under
// plain Node (`node --experimental-strip-types`) to pin the real thing. What it
// needs from `./playlist-event.ts` (newest-wins, the kind 5 rule) is PASSED IN.
//
// A clip is SAVED DATA, not a post (Chad, 2026-12-20): one addressable event per
// clip, `d` = the clip's id, so a save replaces it and it shows in no timeline.
// It moves no money, so it carries no amount, no `zap` tag and no boost mark.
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

/** The NIP-09 delete request for the address. */
export function buildClipDelete(pubkey: string, d: string, createdAt: number, client: string[]): ClipEventTemplate {
  return {
    kind: 5,
    created_at: createdAt,
    tags: [['a', clipAddress(pubkey, d)], ['k', String(CLIP_EVENT_KIND)], client],
    content: '',
  };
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
  const host = relay.replace(/^wss?:\/\//i, '').replace(/\/+$/, '');
  const w = oneLine(why);
  if (/timed out/i.test(w)) return `${host}: no answer`;
  if (!w || /connection|websocket|closed|errored/i.test(w)) return `${host}: could not connect`;
  const said = [...w.replace(/^(blocked|restricted|invalid|error|pow|rate-limited|auth-required|duplicate|mute):\s*/i, '')].slice(0, 100).join('');
  return `${host}: ${said || w}`;
}
