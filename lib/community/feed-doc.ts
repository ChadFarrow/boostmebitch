// The musicL RSS document BMB serves for a community playlist. Pure: no I/O.
// Loaded by check:community under plain Node, so it imports only `node:crypto`
// and erased types.
import { createHash } from 'node:crypto';
import type { StoredPlaylist } from './rules';
import type { ClipFeedEntry } from './clip-rules';

// XML 1.0 forbids these: C0 controls except tab/LF/CR, U+FFFE/U+FFFF, and lone
// surrogates. One in a listener's title would make the public feed ill-formed.
const XML_FORBIDDEN = /[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

export function escapeXml(s: string): string {
  return s
    .replace(XML_FORBIDDEN, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * When the CHANNEL TEMPLATE below last changed: a tag added, removed or reworded for
 * every feed at once (Chad, 2026-11-13: he updates all hosted feeds with a push, and no
 * listener has to republish). `<lastBuildDate>` is the later of this and the playlist's
 * own `updatedAt`, so an app that checks it reads every feed again after the change.
 * Set it to the time of the commit that changes the template. `<pubDate>` is the row's own
 * `updatedAt` alone: the content (songs, order, title, name) changed then, and a
 * template change publishes nothing new. The songs, their order,
 * the title, description, art and guid come only from the stored row, never from here.
 */
export const FEED_TEMPLATE_UPDATED_AT = '2026-11-16T18:30:00.000Z';

/**
 * The maker's role on each playlist, written the same on both sides of the publisher link:
 * the publisher feed's entry and the playlist's back-link (podcast-namespace PR #793).
 * musicindex.org counts a role only when both sides agree, and with no agreed role it
 * calls a publisher an artist when the names match. A playlist maker curates, and makes no
 * music (Chad, 2026-11-16). `curator` is not one of the PR's starting tokens yet; it is
 * proposed there.
 */
export const PLAYLIST_MAKER_REL = 'curator';

// Podcasting 2.0 guid namespace (podcastindex-org/podcast-namespace, `guid`).
const PODCAST_GUID_NAMESPACE = 'ead4c236-bf58-58c6-a2c6-a6b28d128cb6';

/** UUIDv5 of the feed URL minus scheme and trailing slashes. */
export function communityFeedGuid(feedUrl: string): string {
  const name = feedUrl.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/\/+$/, '');
  const ns = Buffer.from(PODCAST_GUID_NAMESPACE.replace(/-/g, ''), 'hex');
  const h = createHash('sha1').update(ns).update(name, 'utf8').digest();
  h[6] = (h[6]! & 0x0f) | 0x50;
  h[8] = (h[8]! & 0x3f) | 0x80;
  const x = h.subarray(0, 16).toString('hex');
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20, 32)}`;
}

/**
 * `o.podcastGuid` is the guid STORED with the row when it was created
 * (`community_playlists.podcast_guid`), never one recomputed here from
 * `o.feedUrl`: it is the feed's identity for good — favorites, the by-guid
 * lookup and Podcast Index hold it — so a deploy whose feed origin differs from
 * the one the row was made under must not print a second one.
 */
export function buildPlaylistFeedXml(
  p: StoredPlaylist,
  o: {
    feedUrl: string; coverUrl: string; ownerNpub: string; fallbackDescription: string; podcastGuid: string; generator: string;
    /** The maker's publisher feed (`buildPublisherFeedXml`), named back in `<podcast:publisher>`. */
    publisher: { feedUrl: string; podcastGuid: string };
  },
): string {
  const e = escapeXml;
  const description = p.description || o.fallbackDescription;
  const items = p.songs
    .map((s) => `    <podcast:remoteItem feedGuid="${e(s.feedGuid)}" itemGuid="${e(s.itemGuid)}"`
      + (s.feedUrl ? ` feedUrl="${e(s.feedUrl)}"` : '') + ' medium="music"/>')
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:podcast="https://podcastindex.org/namespace/1.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd">
  <channel>
    <title>${e(p.title)}</title>
    <description>${e(description)}</description>
    <link>${e(o.feedUrl)}</link>
    <language>en</language>
    <pubDate>${new Date(p.updatedAt).toUTCString()}</pubDate>
    <lastBuildDate>${new Date(Math.max(Date.parse(p.updatedAt), Date.parse(FEED_TEMPLATE_UPDATED_AT))).toUTCString()}</lastBuildDate>
    <generator>${e(o.generator)}</generator>
    <podcast:guid>${e(o.podcastGuid)}</podcast:guid>
    <podcast:publisher>
      <podcast:remoteItem medium="publisher" rel="${PLAYLIST_MAKER_REL}" feedGuid="${e(o.publisher.podcastGuid)}" feedUrl="${e(o.publisher.feedUrl)}"/>
    </podcast:publisher>
    <podcast:medium>musicL</podcast:medium>
    <podcast:txt purpose="npub">${e(o.ownerNpub)}</podcast:txt>
${p.ownerName ? `    <itunes:author>${e(p.ownerName)}</itunes:author>\n` : ''}    <itunes:image href="${e(o.coverUrl)}"/>
    <image>
      <url>${e(o.coverUrl)}</url>
      <title>${e(p.title)}</title>
      <link>${e(o.feedUrl)}</link>
    </image>
${items}
  </channel>
</rss>
`;
}

/** One playlist as its maker's publisher feed lists it. */
export interface PublisherFeedEntry { feedUrl: string; podcastGuid: string; coverUrl: string; updatedAt: string }

/**
 * A maker's publisher feed (`<podcast:medium>publisher`): one `<podcast:remoteItem>` per
 * published playlist, newest first, and nothing else. Each playlist names this feed back
 * in `<podcast:publisher>` (`buildPlaylistFeedXml`); the spec trusts the link only both
 * ways. Each entry is `medium="musicL"`, never `music` (a playlist, not an album), and
 * carries `rel="curator"` like the back-link (`PLAYLIST_MAKER_REL`), so a music index does
 * not call the maker a musician (Chad, 2026-11-16). `entries` must not be
 * empty: the spec requires at least one remoteItem, and the route answers 404 instead.
 * `podcastGuid` is the UUIDv5 of the feed URL (`communityFeedGuid`), so it moves if
 * COMMUNITY_FEED_ORIGIN ever moves; no row stores it.
 */
export function buildPublisherFeedXml(
  entries: PublisherFeedEntry[],
  o: { feedUrl: string; podcastGuid: string; ownerNpub: string; ownerName: string; siteName: string; generator: string },
): string {
  const e = escapeXml;
  const newest = entries.reduce((t, x) => Math.max(t, Date.parse(x.updatedAt)), 0);
  const title = o.ownerName ? `${o.ownerName}'s playlists` : `Playlists by ${o.ownerNpub.slice(0, 16)}…`;
  const items = entries
    .map((x) => `    <podcast:remoteItem medium="musicL" rel="${PLAYLIST_MAKER_REL}" feedGuid="${e(x.podcastGuid)}" feedUrl="${e(x.feedUrl)}" feedImg="${e(x.coverUrl)}"/>`)
    .join('\n');
  const cover = entries[0]?.coverUrl ?? '';
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:podcast="https://podcastindex.org/namespace/1.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd">
  <channel>
    <title>${e(title)}</title>
    <description>${e(`Every playlist ${o.ownerName || 'this listener'} published on ${o.siteName}.`)}</description>
    <link>${e(o.feedUrl)}</link>
    <language>en</language>
    <pubDate>${new Date(newest).toUTCString()}</pubDate>
    <lastBuildDate>${new Date(Math.max(newest, Date.parse(FEED_TEMPLATE_UPDATED_AT))).toUTCString()}</lastBuildDate>
    <generator>${e(o.generator)}</generator>
    <podcast:guid>${e(o.podcastGuid)}</podcast:guid>
    <podcast:medium>publisher</podcast:medium>
    <podcast:txt purpose="npub">${e(o.ownerNpub)}</podcast:txt>
${o.ownerName ? `    <itunes:author>${e(o.ownerName)}</itunes:author>\n` : ''}    <itunes:image href="${e(cover)}"/>
    <image>
      <url>${e(cover)}</url>
      <title>${e(title)}</title>
      <link>${e(o.feedUrl)}</link>
    </image>
${items}
  </channel>
</rss>
`;
}

/** When the clips feed's channel or item template last changed (as `FEED_TEMPLATE_UPDATED_AT`,
 *  for this feed alone). Set it to the time of the commit that changes the template. */
export const CLIPS_FEED_TEMPLATE_UPDATED_AT = '2026-12-19T20:30:00.000Z';

/** The feed stops adding clips here: Vercel refuses a function answer over 4.5 MB, so a feed
 *  that grew past it would answer an error to every reader instead of dropping the oldest. */
export const CLIPS_FEED_MAX_BYTES = 4_000_000;

/**
 * Every public listener clip as ONE RSS feed, newest first (Chad, 2026-12-19: "I just want
 * RSS-based apps to be able to see my clip list across everything and get the info from it,
 * you know, the show, episode, who made it"). `/feeds/clips.xml`.
 *
 * AN ITEM IS A REFERENCE, NOT A FILE (Chad, 2026-12-12: clips play from the real episode):
 *  - `<enclosure>` is the episode's own file. `#t=` and `<podcast:soundbite>` say which part;
 *    an app that reads neither plays the whole episode.
 *  - `<podcast:remoteItem>` names the episode by its own guids. The namespace defines that tag
 *    under `<channel>` and not under `<item>`, so this place is OUR extension, written down in
 *    /llms.txt; a reader that does not know it skips it.
 *  - `<source url>` (RSS 2.0) is the show's own feed, when the store has its address.
 *  - NO `<podcast:value>`, ever: this feed must not name a payee for somebody else's episode.
 *    An app that pays reads the episode's own feed.
 *  - `<itunes:author>` and `<dc:creator>` are the name the maker typed, not verified
 *    (`clipFeedEntry`); the maker's key is the item's `<podcast:txt purpose="npub">`. Not
 *    `<podcast:person>`: with no role it means "host", and no role of the list is a clip maker.
 *
 * `<guid>` is the clip's permanent public address, so an edit changes an item and never adds one.
 */
export function buildClipsFeedXml(
  entries: readonly ClipFeedEntry[],
  o: {
    feedUrl: string; pageUrl: string; podcastGuid: string; imageUrl: string; siteName: string;
    generator: string; docs: string; clipUrl: (id: string) => string;
  },
): string {
  const e = escapeXml;
  const newest = entries.reduce((t, x) => Math.max(t, Date.parse(x.createdAt)), 0);
  const changed = entries.reduce((t, x) => Math.max(t, Date.parse(x.updatedAt)), Date.parse(CLIPS_FEED_TEMPLATE_UPDATED_AT));
  const title = `${o.siteName} clips`;
  const items: string[] = [];
  let bytes = 0;
  for (const x of entries) {
    const url = o.clipUrl(x.id);
    const item = `    <item>
      <title>${e(x.title)}</title>
      <link>${e(url)}</link>
      <guid isPermaLink="true">${e(url)}</guid>
      <pubDate>${new Date(x.createdAt).toUTCString()}</pubDate>
      <description>${e(x.description)}</description>
${x.makerName ? `      <itunes:author>${e(x.makerName)}</itunes:author>\n      <dc:creator>${e(x.makerName)}</dc:creator>\n` : ''}${
  x.makerNpub ? `      <podcast:txt purpose="npub">${e(x.makerNpub)}</podcast:txt>\n` : ''}${
  x.art ? `      <itunes:image href="${e(x.art)}"/>\n` : ''}      <enclosure url="${e(x.audioUrl)}" length="0" type="${e(x.audioType)}"/>
      <podcast:soundbite startTime="${x.startSec}" duration="${x.durationSec}">${e(x.title)}</podcast:soundbite>
      <podcast:remoteItem feedGuid="${e(x.feedGuid)}" itemGuid="${e(x.itemGuid)}"${
  x.feedUrl ? ` feedUrl="${e(x.feedUrl)}"` : ''} title="${e(x.episodeTitle)}"/>
${x.feedUrl ? `      <source url="${e(x.feedUrl)}">${e(x.showTitle)}</source>\n` : ''}    </item>`;
    bytes += Buffer.byteLength(item) + 1;
    if (bytes > CLIPS_FEED_MAX_BYTES) break;
    items.push(item);
  }
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:podcast="https://podcastindex.org/namespace/1.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:dc="http://purl.org/dc/elements/1.1/">
  <channel>
    <title>${e(title)}</title>
    <description>${e(`Moments from podcast episodes, clipped by listeners of ${o.siteName}. Each item names the show, the episode, the times and the maker. The audio is the episode's own file. A maker's name is the one they typed.`)}</description>
    <link>${e(o.pageUrl)}</link>
    <atom:link href="${e(o.feedUrl)}" rel="self" type="application/rss+xml"/>
    <docs>${e(o.docs)}</docs>
    <language>en</language>
${newest ? `    <pubDate>${new Date(newest).toUTCString()}</pubDate>\n` : ''}    <lastBuildDate>${new Date(changed).toUTCString()}</lastBuildDate>
    <generator>${e(o.generator)}</generator>
    <podcast:guid>${e(o.podcastGuid)}</podcast:guid>
    <podcast:medium>podcast</podcast:medium>
    <itunes:author>${e(o.siteName)}</itunes:author>
    <itunes:image href="${e(o.imageUrl)}"/>
    <image>
      <url>${e(o.imageUrl)}</url>
      <title>${e(title)}</title>
      <link>${e(o.pageUrl)}</link>
    </image>
${items.join('\n')}${items.length ? '\n' : ''}  </channel>
</rss>
`;
}
