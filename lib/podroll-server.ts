/**
 * Podcasts › Recommended, the server half: the `<podcast:podroll>` of each saved
 * show, read from the CHANNEL HEAD of its RSS only. Podcast Index does not index
 * podroll, so the feed is the one source, and the show page reads it the same
 * way (`parsePodroll(channelSlice(xml))` in lib/pi.ts).
 *
 * SERVER-ONLY (lib/pi.ts, `safeFetch`). The client sends show GUIDS, never a
 * URL: the feed address comes from Podcast Index here, so this route cannot be
 * pointed at an address of the caller's choosing.
 *
 * `null` is "could not read" (no Podcast Index record, a failed or non-200
 * fetch, a channel head past `HEAD_MAX_BYTES`, a 200 that is not RSS — a parked
 * domain or a login page), and it is a different answer
 * from `[]` ("read, no podroll"): the client records the second and never the
 * first (lib/podroll-recs.ts `mergePodrolls`).
 */
import { readUntil } from './capped-body';
import { channelSlice } from './feed-xml';
import { parsePodroll } from './pi';
import { batchPodcasts } from './pi-batch';
import { cleanPodroll, looksLikeFeedHead, type PodrollRef } from './podroll-recs';
import { safeFetch } from './safe-fetch';
import { serverUserAgent } from './user-agent';
import { mapLimit, PI_FANOUT } from './util';

/** Shows per request: each is one Podcast Index answer and one RSS read, `PI_FANOUT` at a time. */
export const MAX_PODROLL_GUIDS = 20;
/** A channel head longer than this is not read; real ones are a few KB to a few hundred. */
const HEAD_MAX_BYTES = 512 * 1024;
const FETCH_TIMEOUT_MS = 8000;

/** The podroll in one feed's channel head, or `null` when the head could not be read. */
async function readPodrollAt(url: string): Promise<PodrollRef[] | null> {
  try {
    const res = await safeFetch(url, {
      headers: { 'User-Agent': serverUserAgent() },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return null;
    }
    // Stops at the first <item: the podroll is in the channel head, and a feed
    // can be 10 MB of items after it.
    const { bytes, found, truncated } = await readUntil(res, HEAD_MAX_BYTES, '<item');
    if (!found && truncated) return null;
    const head = new TextDecoder().decode(bytes);
    if (!looksLikeFeedHead(head)) return null;
    // Cleaned HERE too (UUID guids, http(s) addresses, the per-show cap), so the
    // answer is bounded before it leaves, whatever the feed wrote.
    return cleanPodroll(parsePodroll(channelSlice(head)) ?? []);
  } catch {
    return null;
  }
}

/**
 * One answer per asked GUID: the show's podroll, `[]` when it has none, `null`
 * when it could not be read. Throws only when Podcast Index does (the probe of
 * `batchPodcasts`), so a 429 reaches the client as a 429, never as "no podroll".
 */
export async function readPodrolls(guids: string[]): Promise<Record<string, PodrollRef[] | null>> {
  const wanted = guids.slice(0, MAX_PODROLL_GUIDS);
  const shows = await batchPodcasts(wanted);
  const answers = await mapLimit(wanted, PI_FANOUT, async (g) => {
    const url = shows[g]?.url;
    return url ? readPodrollAt(url) : null;
  });
  const out: Record<string, PodrollRef[] | null> = {};
  wanted.forEach((g, i) => { out[g] = answers[i] ?? null; });
  return out;
}
