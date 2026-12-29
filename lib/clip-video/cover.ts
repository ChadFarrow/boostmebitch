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
/** An address that said nothing for this long stays asked, and the next one is asked beside it. */
const NEXT_MS = 2500;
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

/** The first of `urls` that gives a picture, in their order as long as they answer. Never throws. */
export function loadCover(urls: readonly string[], signal: AbortSignal): Promise<Cover> {
  const control = new AbortController();
  const did = urls.map(() => 'not asked');
  return new Promise((resolve) => {
    let next = 0;
    let running = 0;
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
    const stop = () => end(null);
    const late = setTimeout(stop, EXTRA_MS);
    signal.addEventListener('abort', stop, { once: true });

    const load = async (i: number): Promise<Picture> => {
      did[i] = 'no answer';
      const res = await fetch(urls[i], { signal: control.signal });
      did[i] = `HTTP ${res.status}`;
      if (!res.ok) { void res.body?.cancel().catch(() => {}); throw new Error('status'); }
      did[i] = 'not all came';
      const bytes = await readCappedBytes(res, MAX_BYTES);
      did[i] = 'not opened';
      return open(new Blob([bytes as BlobPart], { type: res.headers.get('content-type') ?? '' }));
    };
    const go = () => {
      clearTimeout(timer);
      if (over) return;
      if (next >= urls.length) { if (!running) end(null); return; }
      const i = next;
      next += 1;
      running += 1;
      timer = setTimeout(go, NEXT_MS);
      load(i).then(end, () => { if (did[i] === 'no answer') did[i] = 'refused'; running -= 1; go(); });
    };
    go();
  });
}
