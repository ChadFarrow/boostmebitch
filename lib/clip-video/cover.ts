// The show's cover for a clip's video. Browser-only.
//
// WHY NOT AN `<img>` AND `decode()` (Chad's iPhone, 2026-12-29: his first posted video had no cover, and
// the page showed it). The addresses were asked one after the other inside one limit of 9 s, so a single
// address that says nothing took all the time, and the good one behind it was never asked. What was
// silent on the phone is not known: Playwright's WebKit loads the same addresses. So this also says why.
import { readCappedBytes } from '@/lib/capped-body';
import type { Picture } from './looks';

/** A video never waits longer than this for something that it can do without. */
export const EXTRA_MS = 9000;
/** An address that gave no picture for this long stays asked, and the next one is asked beside it. Five
 *  addresses that say nothing (a sound look has so many) must still be asked inside `EXTRA_MS`. */
const NEXT_MS = 2000;
/** A picture waits this long for one of an address before it: the episode's cover, not the show's. */
const HOLD_MS = 2000;
/** As `/api/art` reads. */
const MAX_BYTES = 12 * 1024 ** 2;

/** What each address did, in their order: "1 HTTP 502, 2 no answer". Fixed words, nothing of the host. */
export interface Cover { picture: Picture | null; why: string }

async function open(blob: Blob): Promise<Picture> {
  try {
    const image = await createImageBitmap(blob);
    return { image, w: image.width, h: image.height };
  } catch {
    // An SVG, which no browser takes above.
    const src = URL.createObjectURL(blob);
    try {
      const image = new Image();
      await new Promise((ok, no) => { image.onload = ok; image.onerror = no; image.src = src; });
      if (!image.naturalWidth) throw new Error('no size');
      return { image, w: image.naturalWidth, h: image.naturalHeight };
    } finally { URL.revokeObjectURL(src); }
  }
}

/** The first picture in the order of `urls`, but for one that is much later than the next. Never throws. */
export function loadCover(urls: readonly string[], signal: AbortSignal): Promise<Cover> {
  const control = new AbortController();
  const did = urls.map(() => 'not asked');
  return new Promise((resolve) => {
    let next = 0;
    const running = new Set<number>();
    const found: (Picture | undefined)[] = [];
    let over = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const end = (picture: Picture | null) => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      clearTimeout(late);
      signal.removeEventListener('abort', stop);
      resolve({ picture, why: did.map((d, i) => `${i + 1} ${d}`).join(', ') || 'no address' });
      control.abort();
    };
    const best = () => end(found.find(Boolean) ?? null);
    const stop = () => end(null);
    const late = setTimeout(best, EXTRA_MS);
    signal.addEventListener('abort', stop, { once: true });

    const load = async (i: number): Promise<Picture> => {
      did[i] = 'no answer';
      const res = await fetch(urls[i], { signal: control.signal });
      did[i] = `HTTP ${res.status}`;
      if (!res.ok) { void res.body?.cancel().catch(() => {}); throw new Error('status'); }
      did[i] = 'not all came';
      if (Number(res.headers.get('content-length')) > MAX_BYTES) did[i] = 'too large';
      const bytes = await readCappedBytes(res, MAX_BYTES);
      did[i] = 'not opened';
      return open(new Blob([bytes as BlobPart], { type: res.headers.get('content-type') ?? '' }));
    };
    const go = () => {
      clearTimeout(timer);
      if (over) return;
      const first = found.findIndex(Boolean);
      if (first >= 0) {
        if ([...running].every((i) => i > first)) best();
        else timer = setTimeout(best, HOLD_MS);
        return;
      }
      if (next >= urls.length) { if (!running.size) end(null); return; }
      const i = next;
      next += 1;
      running.add(i);
      timer = setTimeout(go, NEXT_MS);
      void load(i).then((p) => { found[i] = p; did[i] = 'came'; }, () => { if (did[i] === 'no answer') did[i] = 'failed'; })
        .then(() => { running.delete(i); go(); });
    };
    go();
  });
}
