// SERVER-ONLY. The three things the Vercel runtime gives a route that Next does not:
// a small store that outlives a deploy (the Runtime Cache), a way to drop a CDN entry by
// its tag, and, through Next's `after()`, work that runs once the answer is sent.
//
// This reads the same request context as the official `@vercel/functions` package, whose
// `getCache` and `dangerouslyDeleteByTag` are wrappers of a few lines around it. The
// package is not installed, because its sign-in half brings 18 more packages, two of them
// made to start other programs, into an app that holds wallet credentials.
//
// Nothing here is needed for a right answer. Off Vercel, or if the context ever changes,
// every call is a quiet "no": reads answer `null`, writes and drops do nothing.
import { createHash } from 'node:crypto';
import { after } from 'next/server';

interface RuntimeCache {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown, options?: { ttl?: number; tags?: string[]; name?: string }): Promise<void>;
}

interface RuntimeContext {
  cache?: RuntimeCache;
  purge?: { dangerouslyDeleteByTag(tag: string | string[]): Promise<void> };
}

/** A read never holds an answer longer than this. The caller's other way is a rebuild of ~5 s. */
const READ_MS = 2000;

export interface VercelRuntime {
  /** The stored value, or `null`: nothing stored, too slow, failed, or not on Vercel. */
  read(key: string): Promise<unknown>;
  write(key: string, value: unknown, ttlSeconds: number): Promise<void>;
  /**
   * Drop every CDN answer sent with this `Vercel-Cache-Tag`. `off`: no CDN here (not on
   * Vercel, or a read-only runtime), so there is nothing to drop; `failed`: the drop threw.
   */
  dropCdn(tag: string): Promise<'dropped' | 'off' | 'failed'>;
}

const hash = (key: string) => createHash('sha256').update(key).digest('hex').slice(0, 32);

/**
 * Take this INSIDE the request and keep it: the context belongs to the request, and work
 * after the answer must not go looking for it. `mayWrite: false` reads only.
 */
export function vercelRuntime(mayWrite: boolean): VercelRuntime {
  let ctx: RuntimeContext | undefined;
  try {
    const slot = (globalThis as Record<symbol, { get?: () => RuntimeContext | undefined } | undefined>)[
      Symbol.for('@vercel/request-context')
    ];
    ctx = slot?.get?.();
  } catch {
    ctx = undefined;
  }
  const { cache, purge } = ctx ?? {};
  const warn = (what: string, e: unknown) => console.warn(`[vercel-runtime] ${what} failed:`, e instanceof Error ? e.message : e);
  return {
    async read(key) {
      if (!cache) return null;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return (
          (await Promise.race([
            cache.get(hash(key)),
            new Promise<null>((resolve) => {
              timer = setTimeout(() => { warn('read', `no answer in ${READ_MS} ms`); resolve(null); }, READ_MS);
            }),
          ])) ?? null
        );
      } catch (e) {
        warn('read', e);
        return null;
      } finally {
        if (timer) clearTimeout(timer);
      }
    },
    async write(key, value, ttlSeconds) {
      if (!cache || !mayWrite) return;
      try {
        await cache.set(hash(key), value, { ttl: ttlSeconds, name: key });
      } catch (e) {
        warn('write', e);
      }
    },
    async dropCdn(tag) {
      if (!purge || !mayWrite) return 'off';
      try {
        await purge.dangerouslyDeleteByTag(tag);
        return 'dropped';
      } catch (e) {
        warn('CDN drop', e);
        return 'failed';
      }
    },
  };
}

/**
 * Run `work` once the answer is sent; `after()` keeps the function alive for it. Outside a
 * request it starts at once and nobody waits for it. `work` must not throw.
 */
export function runAfter(work: () => Promise<void>): void {
  try {
    after(work);
  } catch {
    void work();
  }
}
