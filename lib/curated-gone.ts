/**
 * Which playlists of `COMMUNITY_PLAYLIST_URLS` did their owner delete?
 *
 * Chad, 2026-12-29: "If a user deletes a playlist on v4vmusic.com we need to remove it
 * from the BMB playlist." The proof is the feed's OWN address: 404 or 410. Podcast Index
 * is none: it keeps a record of a deleted feed (feed 8138322, `title: ""`, its address a
 * 404), and `/playlists` drew that record as a row with no name.
 *
 * Nothing is remembered and nothing is written, so a playlist whose address answers again
 * is back at the next read. The requests are made in `lib/curated-gone-server.ts`; this
 * module is import-free, so `check:curatedgone` loads the shipping rule. docs/feeds.md,
 * "A playlist that its owner deleted".
 */

/** The time all the questions of one read get TOGETHER: a hung host costs this once. */
export const GONE_ASK_MS = 4_000;

/** What an opened link or a saved favorite says when `/api/playlist` answers `gone`. */
export const PLAYLIST_GONE_TEXT = 'This playlist is not there any more. Its owner deleted it or moved it.';
/** The same, when only Podcast Index's record is left and it does not say what the feed was. */
export const FEED_GONE_TEXT = 'This show or playlist is not there any more. Its owner deleted it or moved it.';

/** The status a feed's own address gave, or null when it gave none that counts. */
export type FeedStatus = number | null;

/** HEAD answers that a GET must confirm: a host may know no HEAD, or answer it wrongly. */
const ASK_AGAIN = new Set([404, 405, 410, 501]);

/** One address: HEAD, and GET where the HEAD would prove a delete or was refused. Never throws. */
export async function askFeedStatus(
  url: string,
  ask: (url: string, method: 'HEAD' | 'GET') => Promise<FeedStatus>,
): Promise<FeedStatus> {
  try {
    const head = await ask(url, 'HEAD');
    return head !== null && ASK_AGAIN.has(head) ? await ask(url, 'GET') : head;
  } catch {
    // A timeout, DNS, TLS: an answer about this read, never about the feed.
    return null;
  }
}

export const hostOf = (url: string): string => {
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
};

/**
 * The addresses of `urls` whose playlist is deleted. `statuses` is by position.
 *
 * - **410 counts always.** No broken host says it by accident.
 * - **404 counts when another feed of the same host answers 2xx in the same read**, or when
 *   the list holds no other feed of that host. A host whose feeds ALL answer 404, or 404
 *   and nothing, has lost its folder or its server: a fault of the host, so its rows stay.
 * - Nothing else counts: a 5xx, 403, 429, a timeout, or a page that is not a feed.
 */
export function goneFeeds(urls: readonly string[], statuses: readonly FeedStatus[]): Set<string> {
  const listed = new Map<string, number>();
  const well = new Set<string>();
  urls.forEach((url, i) => {
    const host = hostOf(url);
    const status = statuses[i] ?? 0;
    listed.set(host, (listed.get(host) ?? 0) + 1);
    if (status >= 200 && status < 300) well.add(host);
  });
  return new Set(urls.filter((url, i) => {
    if (statuses[i] === 410) return true;
    const host = hostOf(url);
    return statuses[i] === 404 && (well.has(host) || listed.get(host) === 1);
  }));
}
