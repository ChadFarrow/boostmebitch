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
 * first). THE ONE PLACE they are written.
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
    return `${u.host.toLowerCase()}${u.pathname.replace(/\/+$/, '')}${u.search}`;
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
): LiveShow[] {
  const out = rows.filter((r) => !r.alwaysOn || !hiddenAtStart(r));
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
export function orderStations(
  stations: readonly LiveShow[],
  isFavorite: (s: LiveShow) => boolean,
): LiveShow[] {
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
