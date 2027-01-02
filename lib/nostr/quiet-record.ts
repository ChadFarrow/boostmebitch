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

/**
 * The listener's choice for streamed sats, on Settings › Nostr (Chad, 2026-12-30: "these should have the same
 * setting as boosts do with my feed, anon or none for auto boosts"). `self`: their own key signs,
 * with the name on their boosts. `site`: the site's key signs, and nothing in it is about them.
 */
export type RecordAs = 'self' | 'site' | 'none';

/** The one of the two that says less. */
export const stricterRecord = (a: RecordAs, b: RecordAs): RecordAs => (
  a === 'none' || b === 'none' ? 'none' : a === 'site' || b === 'site' ? 'site' : 'self');

/** What one record says, taken from the payment when it settled. */
export interface QuietFacts {
  /** Unix seconds when it settled: the event's date, also when it is signed a day later. */
  at: number;
  /** What SETTLED, millisats: the legs that paid, and not what the listener owed. */
  msat: number;
  action: 'stream' | 'auto';
  /** The time that these sats were heard, unix seconds. Never time heard as Anonymous.
   *  This, the position, the name and the session of a listen stand in a `self` record only. */
  start?: number;
  end?: number;
  /** The boostagram's `ts`, `app_name` and `sender_name`. */
  position?: number;
  app?: string;
  name?: string;
  /** The same for each payment of one listen. In a `site` record: this record's own random id. */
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

/** The facts, and whose record it is. This half stays on the device. */
export interface QuietPayment extends QuietFacts {
  as: 'self' | 'site';
  /** The account that made the choice, null signed out. A `self` record is signed by its key only. */
  npub: string | null;
  pubkey?: string;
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
  p: QuietFacts,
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
      ...optional('start', p.start),
      ...optional('end', p.end),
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

/**
 * What the browser sends for a record that the SITE signs (`/api/nostr/stream-record-sign`). Guids
 * and numbers only: the server takes every word from Podcast Index and writes the event itself.
 *
 * **Nothing in it is about the listener, and nothing ties two records together**: no name, no
 * session, and no `start`, `end` or `position`, because the end of one is the start of the next.
 * `one` is a random number of this record alone. Two listeners who pay the same in the same second
 * then make two events, and a record that is asked for twice is one.
 */
export interface SiteRecordAsk {
  one: string;
  at: number;
  msat: number;
  action: 'stream' | 'auto';
  feed: string;
  item?: string;
  ask?: true;
  episode?: { feed: string; item?: string; ask?: true };
  show?: { feed: string; hosted?: true };
}

export function siteRecordAsk(one: string, p: QuietFacts): SiteRecordAsk {
  const { at, msat, action, feed, item, ask } = p;
  // The server refuses the whole request for a guid of another form. One of a place where it was
  // heard must not cost the record.
  const [episode, show] = [p.episode, p.show].map((x) => (x && UUID.test(x.feed) ? x : undefined)) as [typeof p.episode, typeof p.show];
  return {
    one, at, msat, action, feed, item, ask,
    episode: episode && { feed: episode.feed, item: episode.item, ask: episode.ask },
    show: show && { feed: show.feed, hosted: show.hosted },
  };
}

/** No streamed payment is near this. It bounds what a false one can claim. */
export const SITE_RECORD_MAX_MSAT = 100_000_000;
/** Half a character makes no link, and no look-up. */
const isWhole = (s: string) => { try { return !!encodeURIComponent(s); } catch { return false; } };
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** The body of that request as the server may use it, or null. Anyone can send one. */
export function readSiteRecordAsk(v: unknown, nowSec: number): SiteRecordAsk | null {
  if (!isObject(v) || typeof v.one !== 'string' || !UUID.test(v.one)) return null;
  if (!isCount(v.at) || v.at > nowSec + 300 || v.at < nowSec - WAITING_MAX_AGE_SEC) return null;
  if (!isCount(v.msat) || v.msat < 1000 || v.msat % 1000 || v.msat > SITE_RECORD_MAX_MSAT) return null;
  if (v.action !== 'stream' && v.action !== 'auto') return null;
  const place = (x: unknown): { feed: string; item?: string; ask?: true } | null => {
    if (!isObject(x) || typeof x.feed !== 'string' || !UUID.test(x.feed)) return null;
    if (x.item !== undefined && !(isText(x.item) && x.item.length <= MAX_TEXT && isWhole(x.item))) return null;
    return { feed: x.feed, ...(x.item ? { item: x.item as string } : {}), ...(x.ask === true ? { ask: true as const } : {}) };
  };
  const paid = place(v);
  const episode = v.episode === undefined ? undefined : place(v.episode);
  const show = v.show === undefined ? undefined : place(v.show);
  if (!paid || episode === null || show === null) return null;
  return {
    one: v.one, at: v.at, msat: v.msat, action: v.action, ...paid,
    ...(episode ? { episode } : {}),
    ...(show ? { show: { feed: show.feed, ...(isObject(v.show) && v.show.hosted === true ? { hosted: true as const } : {}) } } : {}),
  };
}

/** What the server's own look-ups know: a feed, an item of it, a playlist of this app. Null: not
 *  public. `guid` is how the feed itself writes it: a filter for a record finds that form only. */
export interface PublicPlaces {
  feed: (guid: string) => Promise<{ guid: string; title?: string; artist?: string } | null>;
  item: (feed: string, guid: string) => Promise<{ title?: string } | null>;
  playlist: (guid: string) => Promise<{ guid: string; title?: string } | null>;
}

/**
 * The facts of a record that the site signs, every word from `places`, or null: there is none.
 *
 * An item that nobody knows is left out, and the sats are the feed's (a live show is in no
 * directory). **With `ask` it can be a private copy of a public show** (`paidPlaces`): paid, there
 * is no record; heard in, not one word of that show.
 */
export async function siteRecordFacts(a: SiteRecordAsk, app: string, places: PublicPlaces): Promise<QuietFacts | null> {
  const none = Promise.resolve(null);
  const [paid, song, inFeed, inItem, show] = await Promise.all([
    places.feed(a.feed), a.item ? places.item(a.feed, a.item) : none,
    a.episode ? places.feed(a.episode.feed) : none, a.episode?.item ? places.item(a.episode.feed, a.episode.item) : none,
    !a.show ? none : a.show.hosted ? places.playlist(a.show.feed) : places.feed(a.show.feed),
  ]);
  if (!paid || (a.ask && !song)) return null;
  const secret = !!a.episode?.ask && !inItem && show?.guid === inFeed?.guid;
  const facts: QuietFacts = {
    at: a.at, msat: a.msat, action: a.action, app, session: a.one, feed: paid.guid,
    ...(song ? { item: a.item, title: song.title, artist: paid.artist } : { title: paid.title }),
  };
  if (a.episode && inFeed && inItem) facts.episode = { feed: inFeed.guid, item: a.episode.item, title: inItem.title };
  // With no item, the paid feed is named already.
  if (a.show && show && !secret && (song || show.guid !== paid.guid)) facts.show = { feed: show.guid, title: show.title, hosted: a.show.hosted };
  return facts;
}

/** A record from the disk, or null. It becomes a PUBLIC event, so half a record is none. */
export function readWaitingRecord(raw: string | null): WaitingRecord | null {
  if (!raw) return null;
  try {
    const v: unknown = JSON.parse(raw);
    if (!isObject(v) || !isText(v.feed) || (v.as !== 'self' && v.as !== 'site')) return null;
    if (v.as === 'self' ? ![v.npub, v.pubkey].every(isText) || ![v.start, v.end].every(isCount) : v.npub !== null && !isText(v.npub)) return null;
    if (![v.at, v.msat].every(isCount) || (v.action !== 'stream' && v.action !== 'auto')) return null;
    const optional = [v.app, v.name, v.session, v.item, v.title, v.artist];
    if (!optional.every((x) => x === undefined || typeof x === 'string') || !(v.position === undefined || isCount(v.position))) return null;
    if (![v.episode, v.show].every((x) => x === undefined || (isObject(x) && isText(x.feed)))) return null;
    if (v.signed !== undefined && !(isObject(v.signed) && isText(v.signed.sig) && (v.as === 'site' || v.signed.pubkey === v.pubkey) && v.signed.kind === QUIET_RECORD_KIND)) return null;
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

/**
 * Hosts that are never in the list of relays for a record, also when the person lists them.
 * `relay.wavlake.com` is for boost notes, and what reads it shows each event as a boost.
 * `relay.onlyboosts.social` does get each record, BESIDE the list (`sendRecord`, quiet-record-run.ts).
 */
export const NOT_IN_THE_LIST = ['relay.onlyboosts.social', 'relay.wavlake.com'];
