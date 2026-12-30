// Closed reads of a podcast file, for the parts that this app finds by itself (`mp3.ts`, `sound-parts.ts`),
// and what the sound of a clip costs. Browser-only, and without the video library: the panel asks before a press.

import { readCappedBytes } from '@/lib/capped-body';
import type { ReadRange } from './mp3';
import { partReader, type PartReader } from './part-reader';
import { findSound, soundDataUse } from './sound-parts';

export function rangeOf(host: PartReader, url: string, signal?: AbortSignal): ReadRange {
  return async (from, to) => {
    // Past the browser's cache: Chrome lets one request at a time through to an address that it may keep, so the
    // hundreds of pieces of `sound-read.ts` went one after the other (20 s, and 6 s without it; measured 2026-12-29).
    const res = await host.fetch(url, { headers: { Range: `bytes=${from}-${to}` }, signal, cache: 'no-store' });
    // A 200 is the whole episode: it is not read here.
    if (res.status !== 206) { void res.body?.cancel().catch(() => {}); return res.status === 416 ? 'end' : null; }
    // Not every host shows this header to a page. One that does must have sent the right bytes.
    const sent = /^bytes (\d+)-/.exec(res.headers.get('content-range') ?? '');
    if (sent && Number(sent[1]) !== from) { void res.body?.cancel().catch(() => {}); return null; }
    return readCappedBytes(res, to - from + 1);
  };
}

/** The most that the question below may read: some looks of 16 KB. */
const ASK_MAX = 1e6;

/** About how many bytes a look with the sound only reads of a video file. Null when its sound cannot be read alone.
 *  Throws when the question itself fails: a line that broke says nothing about the file.
 *  `url`: where the redirects of the file end. */
export async function soundUseOf(url: string, fileBytes: number, fileSec: number, seconds: number, signal: AbortSignal): Promise<number | null> {
  const found = await findSound(rangeOf(partReader(url, ASK_MAX, () => {}), url, signal));
  return found && soundDataUse(found, fileBytes, fileSec, seconds);
}
