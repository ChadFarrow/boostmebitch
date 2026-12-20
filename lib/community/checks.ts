import sharp from 'sharp';
import { safeFetch } from '../safe-fetch';
import { BRAND } from '../brand';
import { readCappedBytes } from '../capped-body';
import { batchEpisodes, batchPodcasts, episodeKey, MAX_BATCH } from '../pi-batch';
import { closedService } from '../moved-feeds';
import { MAX_ART_PIXELS } from '../util';
import { artVerdict, type ArtRefusal, type PlaylistSong } from './rules';

// Process-wide, and for every sharp call of cover.ts too: see app/api/art/route.ts.
sharp.cache(false);

// SERVER-ONLY. The two checks a draft passes before it is stored: the cover
// art is fetched and measured, and every song is looked up in Podcast Index.

/**
 * Fetch an image through the SSRF-safe fetcher, capped at 12 MB and 10 s. Throws
 * on an unsafe address, a non-200, a timeout or a body that is too large. The one
 * fetch helper both the art check and the cover builder (cover.ts) use.
 */
export async function fetchImageBytes(url: string): Promise<Buffer> {
  const res = await safeFetch(url, {
    headers: { accept: 'image/*', 'User-Agent': BRAND.userAgent },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    throw new Error(`image fetch ${res.status}`);
  }
  return Buffer.from(await readCappedBytes(res, 12 * 1024 * 1024));
}

/** Fetch the cover and judge it. A cover that cannot be read is `not-image`. */
export async function checkArt(url: string): Promise<{ ok: true } | { ok: false; reason: ArtRefusal }> {
  try {
    const buf = await fetchImageBytes(url);
    const m = await sharp(buf, { limitInputPixels: MAX_ART_PIXELS }).metadata();
    return artVerdict({ format: m.format, width: m.width, height: m.height });
  } catch {
    // Unsafe address, timeout, too large, undecodable: none of them is a usable cover.
    return { ok: false, reason: 'not-image' };
  }
}

/**
 * Which songs Podcast Index does not know, and which sit in a feed whose medium
 * is known and is not `music`. Three states from `batchEpisodes`: a value is
 * found, `null` is not found, and an absent key means nobody could be asked,
 * which passes (a Podcast Index outage must not refuse a listener's playlist).
 *
 * `feedUrls` is the address Podcast Index holds for each feed guid it answered,
 * from the same `batchPodcasts` read as the medium. The routes store THAT as the
 * song's `feedUrl` (`withIndexFeedUrls`), never the client's; a guid the index
 * could not answer has none, and its remoteItem goes out without one.
 */
export async function verifySongs(
  songs: PlaylistSong[],
): Promise<{ notFound: string[]; notMusic: string[]; gone: { itemGuid: string; service: string }[]; feedUrls: Map<string, string> }> {
  // Stop at the first chunk that holds a missing song: the draft is refused
  // already, and a 500-song draft of made-up guids must not cost five PI calls.
  const notFound = new Set<string>();
  // A song whose AUDIO is on a host that closed (`lib/moved-feeds.ts`): Podcast
  // Index still serves its record as healthy, so "found" is not "playable" —
  // RSS Blue's files all answer 410 (Chad, 2026-11-15: "if it's not findable,
  // don't let them add it"). The host list, not a probe: a probe here would be
  // one third-party fetch per song, up to MAX_SONGS per publish. The maker's
  // Add songs sheet also probes each song's file when it is added.
  const gone = new Map<string, string>();
  for (let i = 0; i < songs.length && notFound.size === 0; i += MAX_BATCH) {
    const chunk = songs.slice(i, i + MAX_BATCH);
    const found = await batchEpisodes(chunk.map((s) => ({ feedGuid: s.feedGuid, itemGuid: s.itemGuid })));
    for (const s of chunk) {
      const k = episodeKey(s);
      if (k in found && found[k] === null) notFound.add(s.itemGuid);
      const service = closedService(found[k]?.enclosureUrl);
      if (service) gone.set(s.itemGuid, service);
    }
  }
  const goneList = [...gone].map(([itemGuid, service]) => ({ itemGuid, service }));
  // A refused draft needs no medium lookup.
  if (notFound.size) return { notFound: [...notFound], notMusic: [], gone: goneList, feedUrls: new Map() };

  const mediums = new Map<string, string | undefined>();
  const feedUrls = new Map<string, string>();
  const guids = [...new Set(songs.map((s) => s.feedGuid))];
  for (let i = 0; i < guids.length; i += MAX_BATCH) {
    const chunk = guids.slice(i, i + MAX_BATCH);
    const pods = await batchPodcasts(chunk);
    for (const g of chunk) {
      const p = pods[g];
      if (p) mediums.set(g, p.medium);
      if (p?.url) feedUrls.set(g, p.url);
    }
  }
  const notMusic = songs
    .filter((s) => {
      const m = mediums.get(s.feedGuid);
      return !!m && m !== 'music';
    })
    .map((s) => s.itemGuid);
  return { notFound: [], notMusic: [...new Set(notMusic)], gone: goneList, feedUrls };
}
