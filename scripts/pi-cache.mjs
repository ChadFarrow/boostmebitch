// Preloaded by scripts/browser-tests.mjs into each app server of a run: it keeps what Podcast Index
// answered on the disk (`BMB_PI_CACHE`, one folder for the whole machine, so a refusal in one worktree holds for all) and asks one question at a time.
//
// WHY. About 80 browser tests load a real show, and they ask the same few questions. Podcast Index
// answers a machine that asks much with 429 for a while, also the other agents' tests (2026-12-26). The
// answers are real ones, up to 3 hours old; an older one serves only while Podcast Index refuses.
// Refusals (429, 401) and faults (5xx) are never kept, and after a 429 no server of the run asks anything until
// the time that the refusal names has passed (2026-12-26: Cloudflare said 121 seconds). The question goes on as the app wrote it, with its headers and a time limit of its own; the key is in no file.
//
// It is ONE preload with the fence (scripts/no-public-relays.mjs), which it loads first: `next dev`
// joins two `--import` options into one name and does not start. What is not kept goes through the fence.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fixedFetch } from './fixed-feeds.mjs';

const MIN = 60_000;
const HOLD_MS = 60_000; // when the refusal names no time
const HOLD_MOST_MS = 5 * MIN;
/** What changes by the minute (live shows, the newest episodes) is kept for a short time. */
export const keepFor = (url) => (/\/(recent|episodes\/live|add|hub)\b/.test(new URL(url).pathname) ? 10 * MIN : 180 * MIN);

/** Until then Podcast Index is asked nothing: a server of the run got a 429, and wrote this down. */
export function heldUntil(dir) {
  try { return Number(readFileSync(join(dir, 'refused'), 'utf8')) || 0; } catch { return 0; }
}

/** The time limit of a question starts when it is asked: the one that the app set ran while it stood in the line. */
const ASK_MS = 20_000;

export function cachedFetch(realFetch, dir, now = Date.now) {
  mkdirSync(dir, { recursive: true });
  const holds = () => now() < heldUntil(dir);
  let line = Promise.resolve();
  return async function fetch(input, init) {
    const url = String(input?.url ?? input);
    const body = init?.body ?? '';
    if (!/^https:\/\/api\.podcastindex\.org\//.test(url) || typeof body !== 'string' || input?.method) return realFetch(input, init);
    const file = join(dir, `${createHash('sha256').update(`${init?.method ?? 'GET'} ${url} ${body}`).digest('hex')}.json`);
    const kept = (old = false) => {
      try {
        if (!old && now() - statSync(file).mtimeMs > keepFor(url)) return null;
        const { status, text } = JSON.parse(readFileSync(file, 'utf8'));
        return new Response(text, { status, headers: { 'content-type': 'application/json' } });
      } catch { return null; }
    };
    const ask = async () => {
      const hit = kept(); if (hit) return hit; // also when the question before this one was the same
      if (holds()) return kept(true) ?? new Response('refused a moment ago (scripts/pi-cache.mjs)', { status: 429 });
      const res = await realFetch(input, { ...init, signal: AbortSignal.timeout(ASK_MS) });
      if (res.status === 429) {
        const text = await res.text().catch(() => '');
        const s = Number(res.headers.get('retry-after'));
        writeFileSync(join(dir, 'refused'), String(now() + (s > 0 ? Math.min(s * 1000, HOLD_MOST_MS) : HOLD_MS)));
        return kept(true) ?? new Response(text, { status: 429 });
      }
      if (!res.ok && res.status !== 400 && res.status !== 404) return res; // 400 and 404: it does not hold this feed
      const text = await res.text();
      writeFileSync(`${file}.${process.pid}`, JSON.stringify({ status: res.status, text })); renameSync(`${file}.${process.pid}`, file);
      return new Response(text, { status: res.status, headers: { 'content-type': res.headers.get('content-type') ?? 'application/json' } });
    };
    const mine = kept() ?? line.then(ask);
    if (mine instanceof Promise) line = mine.then(() => {}, () => {});
    return mine;
  };
}

/** `env` of `testServerEnv` with this file in the place of the fence that it loads. */
export function withPiCache(env, dir) {
  const fence = new URL('./no-public-relays.mjs', import.meta.url).href;
  if (!env.NODE_OPTIONS.includes(fence)) throw new Error('this server has no fence');
  return { ...env, BMB_PI_CACHE: dir, NODE_OPTIONS: env.NODE_OPTIONS.replace(fence, import.meta.url) };
}

if (process.env.BMB_TEST_SERVER) {
  await import('./no-public-relays.mjs');
  // The invented shows (scripts/fixed-feeds.mjs) stand in front: what they answer is never kept, and a refusal does not hold it.
  if (process.env.BMB_PI_CACHE) globalThis.fetch = fixedFetch(cachedFetch(globalThis.fetch, process.env.BMB_PI_CACHE));
}
