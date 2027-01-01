// The 24-hour stations on `/live`'s 📻 24/7 tab: Chad's own list, which stations of a
// feed are hidden, and the order of the tab.
//
// IMPORT-FREE LEAF (types only): `check:livestations` loads it under plain Node, and the
// route and the page share it.
//
// Chad, 2026-12-22: "on Boost Me Bitch in the Live tab. Could I add known 24-hour streams
// from the internet?" A station of a FEED is a `<podcast:liveItem>` that spans a day or
// more (`liveItemIsAlwaysOn`). A station of HIS LIST is an address he picked, with a show
// when it has one. docs/feeds.md, "24-hour stations".
import type { LiveShow, ValueBlock } from './types';

/** One entry of Chad's own list. */
export interface OwnStation {
  /** Its own name in the list; never shown. */
  id: string;
  name: string;
  /** The stream address, http(s). */
  url: string;
  /** A picture address; without one the show's, else the app's placeholder. */
  image?: string;
  /** First on the tab, for every visitor. */
  pinned?: boolean;
  /**
   * The show it belongs to. The ID names the payee: the route reads that feed and pays
   * what the feed says. Title and picture here are for a day Podcast Index does not answer.
   */
  feed?: { id: number; url: string; guid?: string; title?: string; image?: string };
}

/**
 * The entries the list starts with, in his order (2026-12-22, "1,2,3,4,5" and Voidzero
 * first). THE ONE PLACE they are written. /admin saves its changes over them
 * (`stationsFromRows`), so a new entry here shows on every site at the next deploy.
 */
export const START_STATIONS: readonly OwnStation[] = [
  {
    id: 'voidzero-radio',
    name: 'Voidzero Community Radio',
    url: 'https://listen.voidzero.stream/radio',
    image: 'https://voidzero.stream/apple-touch-icon.png',
    pinned: true,
  },
  {
    id: 'voidzero-v4v-music',
    name: 'Voidzero V4V Music',
    url: 'https://listen.voidzero.stream/vz4vmusic',
    image: 'https://voidzero.stream/apple-touch-icon.png',
  },
  // No logo of its own on voidzero.stream, so the placeholder.
  { id: 'oo-stream', name: '#OO Stream', url: 'https://listen.voidzero.stream/oo' },
  {
    id: 'behind-the-sch3m3s',
    name: 'Behind the Sch3m3s 24/7',
    url: 'https://scream.behindthesch3m3s.com/radio/8000/.mp3',
    feed: {
      id: 150842,
      url: 'https://www.feed.behindthesch3m3s.com/feed.xml',
      guid: 'e0ac9365-689c-5043-8804-15b9dfcc545a',
      title: 'Behind the SchƎmƎs',
      image: 'https://behindthesch3m3s.com/wp-content/uploads/2024/01/75fb429c915ce139.jpeg',
    },
  },
  {
    id: 'bowl-after-bowl',
    name: 'Bowl After Bowl 24/7',
    url: 'https://stream.bowlafterbowl.com/listen/bowlafterbowl/stream.mp3',
    feed: {
      id: 946122,
      url: 'https://feed.bowlafterbowl.com/feed.xml',
      guid: '2d418249-453a-5714-8abc-5b657570b641',
      title: 'Bowl After Bowl',
      image: 'https://feed.bowlafterbowl.com/files/Bowl-After-BOWL-3k.jpg',
    },
  },
  {
    id: 'accidentally-interesting',
    name: 'Accidentally Interesting 24/7',
    url: 'https://live.accidentallyinteresting.com:8444/stream',
    feed: {
      id: 7963427,
      url: 'https://accidentallyinteresting.com/feed.xml',
      guid: '89bf141a-f4cf-575c-b09a-75dbce16332c',
      title: 'ACCIDENTALLY INTERESTING',
      image: 'https://accidentallyinteresting.com/episodes/023/cover.jpg',
    },
  },
];

// The OP3 prefix (`op3.dev/e/…`, `op3.dev/e,pg=…/…`), with or without a scheme behind it.
const OP3 = /^https?:\/\/op3\.dev\/e(?:,[^/]*)?\/(?:(https?):\/+)?/i;

/**
 * One name for a stream address, so two spellings of it compare equal: no scheme, no OP3
 * prefix (Behind the Sch3m3s publishes its own address behind one), a lower-case host, no
 * slash at the end. The query stays: on some servers it picks the stream. '' for no address.
 */
export function streamKey(url: string | undefined): string {
  const bare = (url ?? '').trim().replace(OP3, (_, scheme?: string) => `${scheme ?? 'https'}://`);
  try {
    const u = new URL(bare);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    return `${u.host.toLowerCase()}${u.pathname.replace(/(^|[^/])\/+$/, '$1')}${u.search}`;
  } catch {
    return '';
  }
}

/**
 * The key a feed's station is hidden or shown under: its feed and its stream. Not the
 * item's guid: a publisher may give each day's item a new one.
 */
export function feedStationKey(s: Pick<LiveShow, 'feedId' | 'enclosureUrl'>): string {
  return `${s.feedId}|${streamKey(s.enclosureUrl)}`;
}

/** Test copies whose title does not say "demo", each with its reason. */
const HIDDEN_AT_START: Readonly<Record<string, string>> = {
  // "Beta - Upliftd Christmas KHCB" in Adam Curry's Podcasts. The real one is KHCB On Demand's.
  '7226671|khcb.streamguys1.com/upliftd-christmas': 'A test copy of Upliftd Christmas (KHCB On Demand)',
};

/** "demo" as a whole word: DeMu, Demolition and democracy are not it. */
const DEMO_WORD = /(?:^|[^\p{L}\p{N}])demo(?![\p{L}\p{N}])/iu;

/**
 * Why a feed's station is hidden before Chad decides on it, or null. Chad, 2026-12-22:
 * "any live stream on there that says demo, I would remove … and then just leave
 * everything else."
 */
export function hiddenAtStart(s: Pick<LiveShow, 'feedId' | 'enclosureUrl' | 'title' | 'feedTitle'>): string | null {
  if (DEMO_WORD.test(s.title ?? '') || DEMO_WORD.test(s.feedTitle ?? '')) return 'The title says "demo"';
  return HIDDEN_AT_START[feedStationKey(s)] ?? null;
}

/** The most entries his list holds: each show in it is one feed read for its payee. */
export const MAX_OWN_STATIONS = 24;

/** What he chose for one station of a feed, in place of `hiddenAtStart`. */
export interface StationDecision {
  hidden: boolean;
  /** The station's title at that time, for a day no feed lists it. */
  title: string;
}

/** His list and his choices, as `/admin` saved them over the start entries. */
export interface SavedStations {
  own: OwnStation[];
  /** By `feedStationKey`. */
  decisions: ReadonlyMap<string, StationDecision>;
}

/**
 * One saved row (`live_stations`, lib/live-stations-store.ts). `own`: an entry of the list,
 * or `{ removed: true }` for a start entry he took out. `feed`: a `StationDecision`.
 */
export interface StationRow {
  id: string;
  kind: string;
  body: unknown;
}

const record = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {});
const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
/** An http(s) address, else undefined. */
const address = (v: unknown) => (typeof v === 'string' && streamKey(v) ? v : undefined);

/** A saved body as an entry; null when it is not one. An entry whose show is damaged is not one: it would lose its payee unsaid. */
function savedStation(id: string, body: unknown): OwnStation | null {
  const b = record(body);
  const name = text(b.name);
  const url = address(b.url);
  if (!name || !url) return null;
  const s: OwnStation = { id, name, url, image: address(b.image), pinned: b.pinned === true || undefined };
  if (b.feed === undefined || b.feed === null) return s;
  const f = record(b.feed);
  const feedUrl = address(f.url);
  if (typeof f.id !== 'number' || !Number.isInteger(f.id) || f.id <= 0 || !feedUrl) return null;
  return { ...s, feed: { id: f.id, url: feedUrl, guid: text(f.guid), title: text(f.title), image: address(f.image) } };
}

/**
 * The saved rows over the start entries: a row with a start entry's id changes it or takes it
 * out, every other row is an entry he added, after them, in the order of the rows. A row this
 * cannot read changes nothing.
 */
export function stationsFromRows(rows: readonly StationRow[]): SavedStations {
  const list = new Map<string, OwnStation | null>(START_STATIONS.map((s) => [s.id, s]));
  const decisions = new Map<string, StationDecision>();
  for (const { id, kind, body } of rows) {
    const b = record(body);
    if (kind === 'feed') {
      if (typeof b.hidden === 'boolean') decisions.set(id, { hidden: b.hidden, title: text(b.title) ?? '' });
    } else if (kind === 'own') {
      const s = b.removed === true ? null : savedStation(id, body);
      if (s || b.removed === true) list.set(id, s);
    }
  }
  return { own: [...list.values()].filter((s) => s !== null).slice(0, MAX_OWN_STATIONS), decisions };
}

/** What `/admin` sends for one entry, checked. */
export interface StationInput {
  name?: string;
  url: string;
  image?: string;
  pinned: boolean;
  feedId?: number;
}

const NAME_MAX = 100;
const ADDRESS_MAX = 500;
// Control characters, and the marks that turn text around: a name is one plain line.
const NOT_PLAIN = /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u2028-\u202e\u2066-\u2069]/;

/** The name of an entry that has a show and no name of its own, held to the same limits. */
export const stationNameOf = (showTitle: string): string =>
  `${[...showTitle].filter((c) => !NOT_PLAIN.test(c)).join('').trim().slice(0, NAME_MAX - 5)} 24/7`;

/**
 * Checks one entry from the form: the value, or the reason in words that the page shows.
 * `assertPublic` is `assertSafeFetchUrl` (lib/safe-fetch.ts), handed in because this file
 * imports nothing; the route also looks the host up.
 */
export function readStationInput(body: unknown, assertPublic: (url: string) => void): StationInput | { error: string } {
  const b = record(body);
  const checked = (v: unknown, what: string): { url?: string; error?: string } => {
    const raw = text(v);
    if (!raw) return {};
    if (raw.length > ADDRESS_MAX) return { error: `The ${what} is longer than ${ADDRESS_MAX} characters.` };
    let u: URL;
    try { u = new URL(raw); } catch { return { error: `The ${what} is not a web address.` }; }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return { error: `The ${what} must start with https:// or http://.` };
    if (u.username || u.password) return { error: `The ${what} holds a user name or a password. Everybody can read this address.` };
    try {
      assertPublic(u.href);
      if (!u.hostname.includes('.') && !u.hostname.includes(':')) throw new Error('one word is a name on a home network');
    } catch { return { error: `The ${what} is on a private network. Visitors cannot reach it.` }; }
    return { url: u.href };
  };
  const url = checked(b.url, 'stream address');
  if (url.error) return { error: url.error };
  if (!url.url) return { error: 'Give the stream address.' };
  const image = checked(b.image, 'picture address');
  if (image.error) return { error: image.error };
  const name = text(b.name);
  if (name && name.length > NAME_MAX) return { error: `The name is longer than ${NAME_MAX} characters.` };
  if (name && NOT_PLAIN.test(name)) return { error: 'The name holds a character that is not plain text.' };
  const feedId = b.feedId ?? undefined;
  if (feedId !== undefined && (typeof feedId !== 'number' || !Number.isInteger(feedId) || feedId <= 0)) return { error: 'That show is not valid.' };
  if (!name && feedId === undefined) return { error: 'Give a name, or pick a show.' };
  return { name, url: url.url, image: image.url, pinned: b.pinned === true, feedId };
}

/** One station of a feed as `/admin` lists it. */
export interface FeedStation {
  key: string;
  title: string;
  feedId: number;
  feedTitle?: string;
  /** Why the code hides it, before his choice. null: it shows. */
  reason: string | null;
}

/** Every station the feeds gave, one row for each key: hidden ones too. */
export function feedStations(rows: readonly LiveShow[]): FeedStation[] {
  const byKey = new Map<string, FeedStation>();
  for (const r of rows) {
    const key = feedStationKey(r);
    if (!r.alwaysOn || byKey.has(key)) continue;
    byKey.set(key, { key, title: r.title, feedId: r.feedId, feedTitle: r.feedTitle, reason: hiddenAtStart(r) });
  }
  return [...byKey.values()];
}

/** What one read of a show's own feed found, for an entry that names the show. */
export interface OwnStationFeed {
  /** Podcast Index's current title and picture, when it answered. */
  title?: string;
  image?: string;
  /** The show's own `<podcast:value>`. null when the feed names nobody or was not read. */
  value: ValueBlock | null;
  /** False: the feed did not answer, so nothing is known about who it pays. */
  read: boolean;
}

/**
 * The rows `/api/live-shows` answers: every row the feeds gave, less the hidden stations,
 * with Chad's own entries added.
 *
 * NO DOUBLES. "The same" is the same SHOW and the same stream, never the stream alone:
 * Homegrown Hits and Unrelenting go live on an address of this list, and each stays its
 * own card.
 *  - The show itself is on air on that stream: the entry steps aside, and the Live tab
 *    shows the broadcast.
 *  - The feed lists the same 24-hour station: the feed's row stays, because it carries the
 *    guid, the payee and the live-value socket, and takes the entry's place in the order.
 *
 * An entry carries NO guid. The live-value watcher looks a guid up in the show's feed, would
 * not find this one, and would tell the streaming engine that the broadcast ended.
 */
export function withStations(
  rows: readonly LiveShow[],
  own: readonly OwnStation[],
  feeds: ReadonlyMap<number, OwnStationFeed>,
  decisions: SavedStations['decisions'],
): LiveShow[] {
  const out = rows.filter((r) => !r.alwaysOn || !(decisions.get(feedStationKey(r))?.hidden ?? hiddenAtStart(r) !== null));
  own.forEach((o, i) => {
    const mark = { ownRank: i, ...(o.pinned ? { pinned: true as const } : {}) };
    const key = streamKey(o.url);
    const read = o.feed && feeds.get(o.feed.id);
    // "Nobody to pay" is a claim about the show's feed, so it needs a read of that feed.
    const unread = o.feed && !read?.read ? { valueUnread: true as const } : {};
    const same = o.feed
      ? out.filter((r) => r.liveStatus === 'live' && r.feedId === o.feed!.id && streamKey(r.enclosureUrl) === key)
      : [];
    if (same.length) {
      // A 24-hour item with no value block of its own pays the show, as the entry would have.
      const twin = same.find((r) => r.alwaysOn);
      if (twin) out[out.indexOf(twin)] = { ...twin, ...mark, ...(twin.value ? {} : { value: read?.value ?? null, ...unread }) };
      return;
    }
    const showImage = read?.image ?? o.feed?.image;
    out.push({
      title: o.name,
      image: o.image ?? showImage,
      enclosureUrl: o.url,
      liveStatus: 'live',
      value: read?.value ?? null,
      ...unread,
      feedId: o.feed?.id ?? 0,
      feedTitle: read?.title ?? o.feed?.title,
      feedImage: showImage,
      feedUrl: o.feed?.url,
      podcastGuid: o.feed?.guid,
      verified: true,
      alwaysOn: true,
      ...mark,
    });
  });
  return out;
}

/**
 * The order of the 24/7 tab (Chad, 2026-12-22):
 *   1. pinned entries of his list
 *   2. stations of the visitor's favorites
 *   3. the other entries of his list, in the list's order
 *   4. every other station
 * Groups 2 and 4 go by start time, newest first ("the newer live streams are at the top"),
 * and a station with no start time goes last. A tie keeps the order it came in.
 */
export function orderStations<T extends LiveShow>(
  stations: readonly T[],
  isFavorite: (s: LiveShow) => boolean,
): T[] {
  const group = (s: LiveShow) => (s.pinned ? 0 : isFavorite(s) ? 1 : s.ownRank !== undefined ? 2 : 3);
  return stations
    .map((s) => ({ s, g: group(s) }))
    .sort((a, b) => {
      if (a.g !== b.g) return a.g - b.g;
      if (a.g === 0 || a.g === 2) return (a.s.ownRank ?? 0) - (b.s.ownRank ?? 0);
      return (b.s.liveStartTime ?? 0) - (a.s.liveStartTime ?? 0);
    })
    .map((x) => x.s);
}
