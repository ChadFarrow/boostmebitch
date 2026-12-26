// Preloaded by scripts/browser-tests.mjs into each app server of a run: it keeps what Podcast Index
// answered on the disk (`BMB_PI_CACHE`, a folder in `.e2e/`) and asks one question at a time.
//
// WHY. About 80 browser tests load a real show, and they ask the same few questions. The live sites use
// the same key: with some tests side by side Podcast Index answered 429 (2026-12-26). The answers are
// real ones, up to 3 hours old. Refusals (429) and faults (5xx) are never kept. The question goes on
// as the app wrote it, with its headers; the key is in no file.
//
// It is loaded BEFORE scripts/no-public-relays.mjs, whose fence wraps it and so decides first.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const MIN = 60_000;
/** What changes by the minute (live shows, the newest episodes) is kept for a short time. */
export const keepFor = (url) => (/\/(recent|episodes\/live|add|hub)\b/.test(new URL(url).pathname) ? 10 * MIN : 180 * MIN);

export function cachedFetch(realFetch, dir, now = Date.now) {
  mkdirSync(dir, { recursive: true });
  let line = Promise.resolve();
  return async function fetch(input, init) {
    const url = String(input?.url ?? input);
    const body = init?.body ?? '';
    if (!/^https:\/\/api\.podcastindex\.org\//.test(url) || typeof body !== 'string' || input?.method) return realFetch(input, init);
    const file = join(dir, `${createHash('sha256').update(`${init?.method ?? 'GET'} ${url} ${body}`).digest('hex')}.json`);
    const kept = () => {
      try {
        if (now() - statSync(file).mtimeMs > keepFor(url)) return null;
        const { status, text } = JSON.parse(readFileSync(file, 'utf8'));
        return new Response(text, { status, headers: { 'content-type': 'application/json' } });
      } catch { return null; }
    };
    const ask = async () => {
      const hit = kept(); if (hit) return hit; // also when the question before this one was the same
      const res = await realFetch(input, init);
      if (res.status === 429 || res.status >= 500) return res;
      const text = await res.text();
      writeFileSync(`${file}.${process.pid}`, JSON.stringify({ status: res.status, text })); renameSync(`${file}.${process.pid}`, file);
      return new Response(text, { status: res.status, headers: { 'content-type': res.headers.get('content-type') ?? 'application/json' } });
    };
    const mine = kept() ?? line.then(ask);
    if (mine instanceof Promise) line = mine.then(() => {}, () => {});
    return mine;
  };
}

/** The value of NODE_OPTIONS that loads this file. */
export const PI_CACHE = `--import ${import.meta.url}`;

if (process.env.BMB_PI_CACHE && process.env.BMB_TEST_SERVER) globalThis.fetch = cachedFetch(globalThis.fetch, process.env.BMB_PI_CACHE);
