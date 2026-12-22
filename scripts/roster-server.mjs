// The server half of `e2e:democopy` and `e2e:newmusiccopy`: the REAL production build, one
// server per step, with a preload that replaces three things only:
// - Podcast Index: a small fake with a slow music list (3 s), which logs every call, so the
//   request budget is counted and not guessed. No other host is reached;
// - the Vercel request context: a store in a file, so it outlives a server as the Runtime
//   Cache outlives a deploy, and a log of CDN drops;
// - Postgres, only with `E2E_HIDES=1`: `pg` answers Chad's X's from a file. No database is
//   reached.
// The PI key and secret are made up here. Import it only after `npm run build`.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { wait } from './cdp.mjs';
import { testServerEnv } from './test-server.mjs';

if (!existsSync('.next/BUILD_ID')) {
  console.error('No build. Run npm run build first.');
  process.exit(1);
}
export const PORT = Number(process.env.E2E_PORT ?? 5188);
export const APP = `http://127.0.0.1:${PORT}`;
/** How long the fake Podcast Index takes for its music list. */
export const SLOW_MS = 3000;
const dir = mkdtempSync(join(tmpdir(), 'bmb-e2e-roster-'));
export const file = (n) => join(dir, n);
export const json = (n) => JSON.parse(readFileSync(file(n), 'utf8'));
export const put = (n, v) => writeFileSync(file(n), JSON.stringify(v));

export const row = (id, extra = {}) => ({
  id, podcastGuid: `guid-${id}`, title: `Album ${id}`, author: `Artist ${id}`, image: `https://art.example/${id}.jpg`,
  artwork: `https://art.example/${id}.jpg`, url: `https://music.example/${id}.xml`, generator: 'Sovereign Feeds',
  dead: 0, newestItemPubdate: 1_760_000_000 + id, episodeCount: id, medium: 'music', lastParseTime: 1, ...extra,
});

/** The fake Podcast Index and the fake store, run inside the server process. */
const PRELOAD = `
const fs = require('node:fs');
const read = (n) => JSON.parse(fs.readFileSync(${JSON.stringify(dir)} + '/' + n, 'utf8'));
const log = (n, line) => fs.appendFileSync(${JSON.stringify(dir)} + '/' + n, line + '\\n');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const answer = (v) => new Response(JSON.stringify(v), { headers: { 'content-type': 'application/json' } });
globalThis.fetch = async (input, init) => {
  const url = new URL(typeof input === 'string' ? input : input.url ?? String(input));
  if (url.hostname === '127.0.0.1') return new Response('', { status: 404 });
  const pi = read('pi.json');
  const at = url.pathname.replace('/api/1.0', '');
  log('calls.log', at);
  if (pi.down) return new Response('{}', { status: 503 });
  if (url.hostname === 'tracking.podcastindex.org') return answer(pi.music.map((f) => ({ id: f.id })));
  if (url.hostname !== 'api.podcastindex.org') throw new Error('no network in this test: ' + url.hostname);
  if (at === '/podcasts/bymedium') { await sleep(${SLOW_MS}); return answer({ feeds: pi.music }); }
  if (at === '/podcasts/batch/byguid') return answer({ feeds: [...pi.music, ...pi.fresh].map((f) => ({ podcastGuid: f.podcastGuid, valueBlock: '{"model":{"type":"lightning"},"destinations":[{"name":"a"}]}' })) });
  if (at === '/episodes/byfeedid') {
    const ids = url.searchParams.get('id').split(',').map(Number);
    if (ids.includes(743229)) return pi.noClock ? new Response('{}', { status: 503 }) : answer({ items: pi.clock ?? [] });
    if (pi.noTracks) return new Response('{}', { status: 503 });
    if (ids.includes(pi.flood)) return answer({ items: Array.from({ length: 1000 }, (_, i) => ({ id: i + 1, feedId: pi.flood })) });
    return answer({ items: (pi.items ?? []).filter((i) => ids.includes(i.feedId)) });
  }
  if (at === '/recent/newfeeds') return answer({ feeds: pi.fresh.map((f) => ({ id: f.id, url: f.url, dead: 0, timeAdded: Math.floor(Date.now() / 1000) })) });
  if (at === '/podcasts/byfeedid') return answer({ feed: pi.fresh.find((f) => String(f.id) === url.searchParams.get('id')) ?? null });
  return answer({});
};
// Chad's red X's live in Postgres. With E2E_HIDES=1 the one query the page makes answers the
// rows of hides.json, so a tag X can be tested with no database. The route loads pg with
// import(), which shares the CJS module cache, so patching the Pool class here reaches it.
if (process.env.E2E_HIDES === '1') {
  const pg = require(require.resolve('pg', { paths: [process.cwd()] }));
  pg.Pool.prototype.query = async () => ({ rows: read('hides.json') });
}
if (process.env.E2E_STORE === '1') {
  globalThis[Symbol.for('@vercel/request-context')] = { get: () => ({
    cache: {
      get: async (k) => (fs.existsSync(${JSON.stringify(dir)} + '/store.json') ? read('store.json')[k] : undefined),
      set: async (k, v, o) => {
        const all = fs.existsSync(${JSON.stringify(dir)} + '/store.json') ? read('store.json') : {};
        all[k] = JSON.parse(JSON.stringify(v));
        fs.writeFileSync(${JSON.stringify(dir)} + '/store.json', JSON.stringify(all));
        log('writes.log', o.name + ' ttl=' + o.ttl);
      },
    },
    purge: { dangerouslyDeleteByTag: async (t) => log('drops.log', String(t)) },
  }) };
}
`;
writeFileSync(file('preload.cjs'), PRELOAD);

let server = null;
export async function start({ store = true, env = {} } = {}) {
  for (const n of ['calls.log', 'drops.log', 'writes.log']) writeFileSync(file(n), '');
  server = spawn('node_modules/.bin/next', ['start', '-p', String(PORT), '-H', '127.0.0.1'], {
    env: testServerEnv({
      ...process.env, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --require ${file('preload.cjs')}`, E2E_STORE: store ? '1' : '0',
      PODCAST_INDEX_KEY: 'E2E', PODCAST_INDEX_SECRET: 'E2E', COMMUNITY_DB_URL: '', VERCEL_ENV: 'preview', VERCEL_GIT_COMMIT_REF: 'e2e', VERCEL_URL: '', ...env,
    }),
    stdio: 'ignore',
  });
  for (let i = 0; i < 100; i++) {
    const up = await fetch(`${APP}/robots.txt`).then(() => true).catch(() => false);
    // Another program on the port answers too, while ours has already ended.
    if (server.exitCode !== null) throw new Error(`next start ended at once: is port ${PORT} in use? (E2E_PORT)`);
    if (up) return;
    await wait(100);
  }
  throw new Error('next start did not come up');
}
export async function stop() {
  if (!server) return;
  const s = server;
  server = null;
  if (s.exitCode !== null) return;
  const gone = new Promise((r) => s.once('exit', r));
  s.kill('SIGTERM');
  await gone;
}
process.on('exit', () => { server?.kill('SIGKILL'); rmSync(dir, { recursive: true, force: true }); });
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => process.exit(1));

export const lines = (n) => readFileSync(file(n), 'utf8').split('\n').filter(Boolean);
export const calls = (path) => lines('calls.log').filter((c) => !path || c === path).length;
export const until = async (f, ms = 12_000) => { for (let t = 0; t < ms; t += 100) { if (await f()) return true; await wait(100); } return false; };
