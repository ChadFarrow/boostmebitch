// Every byte that a clip's video takes from the podcast host comes through here, in parts, and never
// more than a limit. Browser-only.
//
// WHY (Chad's iPhone, 2026-12-29: a clip that needs 71 MB had read 730 MB of his mobile data). Two
// faults of WebKit, both measured (`e2e:clipread`):
//   1. On a page with a service worker, as ours is, it DROPS the Range header when the host answers
//      with a redirect to another origin (op3.dev does). The end host then sends the whole file with a
//      200, and the video library reads it from byte 0 up to the clip.
//   2. It goes on with a download that nobody reads. An open range ("from here on", what the library
//      asks) then brings the rest of a file of some GB.
//
// Import-free, so `check:clipread` can load it.

/** One request. Large enough that the waits between them cost little on a phone line, small enough
 *  that a part which is asked and not used does not matter. */
export const PART_BYTES = 4 * 1024 ** 2;
/** A host with no ranges sends the whole file. One this small is read. */
export const SMALL_FILE = 25e6;
/** No answer and no byte for this long: the line is dead, also when the browser does not say so. */
const STALL_MS = 20_000;
/** What a 200 that is ended at once is counted as: some of it was on the way, and no one can say how much. */
const REFUSED_BYTES = 1e6;

/** For good: no other try. `no-parts`: the host sends the whole episode. `too-much`: the limit. */
export class ReadOverError extends Error {
  readonly problem: 'no-parts' | 'too-much';
  constructor(problem: 'no-parts' | 'too-much') {
    super(problem);
    this.problem = problem;
    this.name = 'ReadOverError';
  }
}

export interface PartReader {
  /** For the library in place of `fetch`. A status that is not ok comes back as it is, but a busy server throws. */
  fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  /** Why the last read failed, or null after a byte. */
  error: unknown;
  /** Set once, and then every read is ended and none begins. */
  over: ReadOverError | null;
}

/** A page in the background reads nothing on a phone: its tries would be used up when the person is back. */
const seen = (signal?: AbortSignal | null): Promise<void> => new Promise((resolve) => {
  if (!document.hidden || signal?.aborted) { resolve(); return; }
  const go = () => {
    if (document.hidden && !signal?.aborted) return;
    document.removeEventListener('visibilitychange', go);
    signal?.removeEventListener('abort', go);
    resolve();
  };
  document.addEventListener('visibilitychange', go);
  signal?.addEventListener('abort', go);
});

/** `limit`: bytes in all, of every request, tries too (`readLimit`). `onBytes`: each time some come. */
export function partReader(url: string, limit: number, onBytes: (n: number) => void): PartReader {
  const all = new AbortController();
  /** Where the redirects of `url` end. Asked straight, so that no redirect takes the range away. */
  let straight: string | null = null;
  let spent = 0;
  const self: PartReader = { fetch: read, error: null, over: null };

  function end(problem: ReadOverError['problem']): ReadOverError {
    self.over ??= new ReadOverError(problem);
    all.abort(self.over);
    return self.over;
  }
  function spend(bytes: number): void {
    spent += bytes;
    if (spent > limit) end('too-much');
  }

  async function read(_: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    if (self.error) await seen(init?.signal);
    const range = /^bytes=(\d+)-(\d*)$/.exec(new Headers(init?.headers).get('range') ?? '');
    const from = Number(range?.[1] ?? 0);
    const to = range?.[2] ? Number(range[2]) : from + PART_BYTES - 1;

    // The address, where it leads to, and both once more when that one ran out.
    for (let asks = 0; asks < 4; asks += 1) {
      if (self.over) throw self.over;
      const at = straight ?? url;
      const control = new AbortController();
      const stop = () => control.abort(init?.signal?.reason ?? all.signal.reason);
      const free = () => { init?.signal?.removeEventListener('abort', stop); all.signal.removeEventListener('abort', stop); };
      if (init?.signal?.aborted) stop();
      init?.signal?.addEventListener('abort', stop, { once: true });
      all.signal.addEventListener('abort', stop, { once: true });
      /** Only while something is waited for: the library reads ahead, and then takes nothing for a while. */
      const inTime = async <T>(p: Promise<T>): Promise<T> => {
        const timer = setTimeout(() => control.abort(new Error('no byte came')), STALL_MS);
        try { return await p; } finally { clearTimeout(timer); }
      };
      /** `abort`, because WebKit reads on after a `cancel` of the body. */
      const leave = () => { free(); control.abort(); };

      let res: Response;
      try {
        res = await inTime(fetch(at, { ...init, headers: { Range: `bytes=${from}-${to}` }, signal: control.signal }));
      } catch (e) {
        free();
        straight = null;
        throw self.over ?? e;
      }

      if (!res.ok) {
        // 416 is an answer about the file: there is nothing after its end.
        if (res.status !== 416 && at !== url) { leave(); straight = null; continue; }
        // The words of an error are not read, also when they have no end.
        leave();
        if (res.status !== 416) self.error = new Error(`HTTP ${res.status}`);
        // A server that is busy: worth another try. The library takes every other one as final.
        if (res.status >= 500 || res.status === 429) throw self.error;
        return new Response(null, { status: res.status, statusText: res.statusText, headers: res.headers });
      }
      const whole = res.status !== 206;
      const size = Number(res.headers.get('content-length'));
      if (whole && !(size > 0 && size <= SMALL_FILE)) {
        leave();
        spend(REFUSED_BYTES);
        // Fault 1 above, or a host that sends no parts: the end address tells which.
        const next = at === url && res.redirected ? res.url : '';
        if (!next) throw end('no-parts');
        straight = next;
        continue;
      }
      // Not every host shows this header to a page. One that does must have sent the right bytes.
      const sent = /^bytes (\d+)-/.exec(res.headers.get('content-range') ?? '');
      if (!whole && sent && Number(sent[1]) !== from) { leave(); throw end('no-parts'); }
      if (res.redirected) straight = res.url;

      const headers = new Headers(res.headers);
      // The library takes the length of a part for "up to the end of the file".
      if (!whole) headers.delete('content-length');
      let left = whole ? size : to - from + 1;
      const body = res.body?.getReader();
      const copy = new Response(body && new ReadableStream<Uint8Array>({
        async pull(c) {
          let got: ReadableStreamReadResult<Uint8Array>;
          try { got = await inTime(body.read()); } catch (e) { free(); straight = null; throw self.over ?? e; }
          if (got.done) { free(); c.close(); return; }
          const bytes = got.value.subarray(0, left);
          left -= bytes.byteLength;
          self.error = null;
          onBytes(bytes.byteLength);
          spend(got.value.byteLength);
          if (self.over) throw self.over;
          c.enqueue(bytes);
          // More than was asked: a host that takes the start of a range and not its end.
          if (got.value.byteLength > bytes.byteLength) { leave(); c.close(); }
        },
        cancel: leave,
      }, { highWaterMark: 0 }), { status: res.status, statusText: res.statusText, headers });
      // A made Response has no `url`, and the library reads it after a redirect.
      Object.defineProperty(copy, 'url', { value: res.url });
      return copy;
    }
    throw new Error('The address of the file leads nowhere.');
  }
  return self;
}
