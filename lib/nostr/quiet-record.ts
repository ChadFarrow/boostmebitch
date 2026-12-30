// The quiet record of ONE automatic payment: kind 3369 (Chad, 2026-12-30: "I want 3369 per auto
// boost", "covers all the same info as the nip 73 post but just quiet"). It is no post: no app
// shows it in a timeline, and any app can ask a relay for it.
//
// The form is PC20-Nostr's `nip-value-playback-events.md`, which other apps read too: a change
// is a PR there first. What this app does with it is docs/value-playback.md.
//
// NO IMPORTS AT ALL: `check:quietrecord` runs this file, and `lib/storage.ts` reads it.

/** One kind for every automatic payment. */
export const QUIET_RECORD_KIND = 3369;

/** Everything one record says, taken from the payment when it settled. */
export interface QuietPayment {
  /** Who paid. Nobody else's key ever signs it. */
  npub: string;
  pubkey: string;
  /** Unix seconds when it settled: the event's date, also when it is signed a day later. */
  at: number;
  /** What SETTLED, millisats: the legs that paid, and not what the listener owed. */
  msat: number;
  action: 'stream' | 'auto';
  /** The time that these sats were heard, unix seconds. Never time heard as Anonymous. */
  start: number;
  end: number;
  /** The boostagram's `ts`, `app_name` and `sender_name`. */
  position?: number;
  app?: string;
  name?: string;
  /** The same for each payment of one listen. */
  session?: string;
  /** What was paid. */
  feed: string;
  item?: string;
  title?: string;
  artist?: string;
  findArtist?: true;
  ask?: true;
  /** Where it was heard, when that is a place of its own (`paidPlaces`, lib/util.ts). */
  episode?: { feed: string; item?: string; title?: string; ask?: true };
  show?: { feed: string; title?: string; hosted?: true };
}

export interface SignedRecord { id: string; pubkey: string; created_at: number; kind: number; tags: string[][]; content: string; sig: string }

/** A record on the device: it waits for the signer or, signed, for a relay. */
export type WaitingRecord = QuietPayment & { signed?: SignedRecord };

/** A guid or a link longer than this is LEFT OUT, never cut: `NOTE_LINK_MAX` of the boost note. */
const MAX_TEXT = 512;

/**
 * The unsigned event. `link` makes a page's address on this app's site, `say` the sentence.
 *
 * **The FIRST feed and its item are what was paid. All later ones are where it was heard**, so a
 * reader that adds sats up counts the first pair only. An item stands right after its own feed,
 * and the `k` tags come after all `i` tags, one for each kind.
 *
 * No `p` tag, ever (Chad, 2026-12-30: "I don't want these pinging the artist"). No picture, no
 * `t` and no `q` either: a reader finds boost notes by those.
 */
export function quietRecord(
  p: QuietPayment,
  link: (feed: string, item?: string, hosted?: boolean) => string,
  say: (a: { msat: number; what?: string; artist?: string; episode?: string; show?: string; via?: string }) => string,
): { kind: number; created_at: number; tags: string[][]; content: string } | null {
  const ids: string[][] = [];
  const add = (id: string, url: string) => {
    if (id.length <= MAX_TEXT) ids.push(url.length <= MAX_TEXT ? ['i', id, url] : ['i', id]);
  };
  const place = (feed: string, item?: string, hosted?: boolean) => {
    // An item with no feed before it would read as an item of the last feed.
    if (`podcast:guid:${feed}`.length > MAX_TEXT) return;
    add(`podcast:guid:${feed}`, link(feed, undefined, hosted));
    if (item) add(`podcast:item:guid:${item}`, link(feed, item, hosted));
  };
  place(p.feed, p.item);
  if (!ids.length) return null;
  if (p.episode && p.episode.feed !== p.feed) place(p.episode.feed, p.episode.item);
  if (p.show && p.show.feed !== p.feed && p.show.feed !== p.episode?.feed) place(p.show.feed, undefined, p.show.hosted);
  const page = link(p.feed, p.item);
  const optional = (tag: string, value: string | number | undefined) => (value === undefined || value === '' ? [] : [[tag, String(value)]]);
  return {
    kind: QUIET_RECORD_KIND,
    created_at: p.at,
    content: '',
    tags: [
      ...ids,
      ...['podcast:guid', 'podcast:item:guid'].filter((k) => ids.some(([, id]) => id.startsWith(`${k}:`))).map((k) => ['k', k]),
      ['amount', String(p.msat)],
      ['action', p.action],
      ['start', String(p.start)],
      ['end', String(p.end)],
      ...optional('position', p.position),
      ...optional('session', p.session),
      ...optional('app', p.app),
      ...optional('name', p.name),
      ...(page.length <= MAX_TEXT ? [['r', page]] : []),
      ['alt', say({ msat: p.msat, what: p.title, artist: p.artist, episode: p.episode?.title, show: p.show?.title, via: p.app })],
    ],
  };
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === 'string' && v !== '';
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

/** A record from the disk, or null. It becomes a PUBLIC event, so half a record is none. */
export function readWaitingRecord(raw: string | null): WaitingRecord | null {
  if (!raw) return null;
  try {
    const v: unknown = JSON.parse(raw);
    if (!isObject(v) || ![v.npub, v.pubkey, v.feed].every(isText)) return null;
    if (![v.at, v.msat, v.start, v.end].every(isCount) || (v.action !== 'stream' && v.action !== 'auto')) return null;
    const optional = [v.app, v.name, v.session, v.item, v.title, v.artist];
    if (!optional.every((x) => x === undefined || typeof x === 'string') || !(v.position === undefined || isCount(v.position))) return null;
    if (![v.episode, v.show].every((x) => x === undefined || (isObject(x) && isText(x.feed)))) return null;
    if (v.signed !== undefined && !(isObject(v.signed) && isText(v.signed.sig) && v.signed.pubkey === v.pubkey && v.signed.kind === QUIET_RECORD_KIND)) return null;
    return v as unknown as WaitingRecord;
  } catch {
    return null;
  }
}

/** How long a record waits for its signer, and how many wait at once. The oldest go first. */
export const WAITING_MAX_AGE_SEC = 7 * 86_400;
export const WAITING_MAX = 100;

/** The records that wait too long, or that are too many: they are dropped. */
export function tooMany(waiting: Array<{ id: string; at: number }>, nowSec: number): string[] {
  const newest = [...waiting].sort((a, b) => b.at - a.at);
  return newest.filter((r, i) => i >= WAITING_MAX || nowSec - r.at > WAITING_MAX_AGE_SEC).map((r) => r.id);
}

/** An answer that comes faster than this came from a program, and not from a person. */
export const PERSON_MS = 1_000;

/**
 * May the signer be asked now? **Never a question to a person out of a tab that they do not
 * see**: on 2026-12-11 a signer asked for this same kind from a background tab, and the whole
 * thing was switched off that day.
 *
 *  - The key that this app keeps asks nobody.
 *  - An extension can answer by itself or ask, and nobody can tell before. So it is asked with
 *    the app on the screen, until it once answered faster than a person can (`quick`).
 *  - A remote signer can ask on another device: only with the app on the screen.
 *  - Amber opens as an app of its own each time: never.
 */
export function maySignNow(signer: 'local' | 'extension' | 'bunker' | 'amber', onScreen: boolean, quick: boolean): boolean {
  return signer === 'local' || (signer !== 'amber' && onScreen) || (signer === 'extension' && quick);
}

/**
 * Did the relay ANSWER that it does not take this? No answer, or a relay that is busy, is no such
 * thing. One that refuses the KIND (below) is not asked again in this session: `relay.fountain.fm`
 * closes with "kinds not supported", and a payment comes every few minutes.
 */
export function relayRefused(reason: string): boolean {
  return !!reason && !/^(rate-limited|error):|timed out|websocket|connection|invalid url|duplicate|failed to|network/i.test(reason);
}

/** `invalid:` is about THIS event (its id, its date), unless it names the kind: the next one can be fine. */
export const relayRefusesKind = (reason: string): boolean => relayRefused(reason) && !/^invalid:(?!.*\bkind)/i.test(reason);

/** Relays that never get one: they are for boost notes, and what reads them shows each event as a boost. */
export const NOT_THESE_RELAYS = ['relay.onlyboosts.social', 'relay.wavlake.com'];
