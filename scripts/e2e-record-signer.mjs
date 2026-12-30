// The signer of an Anonymous record: `/api/nostr/stream-record-sign`, on the real server with a
// stand-in for Podcast Index (docs/security.md, "The record that the site signs").
//
// Usage:
//   NEXT_PUBLIC_ALPHA=1 npm run build && npm run e2e:recordsigner
//   ALPHA=0 on a build without NEXT_PUBLIC_ALPHA: there is no such route
//
// Anyone can call it, with no proof of a payment, and what it signs carries the site's name for
// good. So this has what no unit check sees: the words come from Podcast Index and never from
// the caller, a feed that it does not hold gets no signature, and there is a limit.
// `check:quietrecord` pins the form, `e2e:streamrecord` the browser's side.
//
// No relay and no money: the route signs and answers, it sends nothing.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateSecretKey, getPublicKey, verifyEvent } from 'nostr-tools';
import { checker, exit, wait } from './cdp.mjs';
import { testServerEnv } from './test-server.mjs';

if (!existsSync('.next/BUILD_ID')) { console.error('No build. Run npm run build first.'); process.exit(1); }
const PORT = Number(process.env.E2E_PORT ?? 4010);
const ALPHA = process.env.ALPHA !== '0';
const SITE = generateSecretKey();
const dir = mkdtempSync(join(tmpdir(), 'bmb-e2e-recordsigner-'));
const CALLS = join(dir, 'calls.log');

// ---- what Podcast Index holds ---------------------------------------------------------
const uuid = (n) => `bada5500-0000-4000-8000-${String(n).padStart(12, '0')}`;
const feed = (n, title, medium, author) => ({ id: 700 + n, podcastGuid: uuid(n), title, author, medium, url: `https://f${n}.e2e.example/feed.xml` });
const FEEDS = [feed(1, 'Example Podcast', 'podcast', 'The host'), feed(2, 'Example Album', 'music', 'Example Artist'), feed(3, 'My list', 'musicL', 'The curator')];
const EPISODES = [
  { id: 1, guid: 'https://podcast.e2e.example/42', title: 'Episode 42', feedId: 701, podcastGuid: uuid(1), enclosureUrl: 'https://f1.e2e.example/42.mp3' },
  { id: 2, guid: 'song-1', title: 'Example Song', feedId: 702, podcastGuid: uuid(2), enclosureUrl: 'https://f2.e2e.example/1.mp3' },
];
/** Podcast Index has a fault for this one. */
const DOWN = uuid(8);
writeFileSync(CALLS, '');
writeFileSync(join(dir, 'preload.cjs'), `
const fs = require('node:fs');
const FEEDS = ${JSON.stringify(FEEDS)}, EPISODES = ${JSON.stringify(EPISODES)};
const answer = (v, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });
globalThis.fetch = async (input) => {
  const u = new URL(typeof input === 'string' ? input : input.url ?? String(input));
  fs.appendFileSync(${JSON.stringify(CALLS)}, u.hostname + ' ' + u.pathname + u.search + '\\n');
  if (u.hostname !== 'api.podcastindex.org') throw new Error('no network in this test: ' + u.hostname);
  const path = u.pathname.replace('/api/1.0', '');
  const q = (n) => u.searchParams.get(n);
  if ([...u.searchParams.values()].includes('${DOWN}')) return answer({}, 500);
  if (path === '/podcasts/byguid') { const f = FEEDS.find((x) => x.podcastGuid === q('guid')); return f ? answer({ status: 'true', feed: f }) : answer({ status: 'false' }, 400); }
  if (path === '/episodes/byguid') {
    const e = EPISODES.find((x) => x.guid === q('guid') && (x.podcastGuid === q('podcastguid') || String(x.feedId) === q('feedid')));
    return e ? answer({ status: 'true', episode: e }) : answer({ status: 'false' }, 400);
  }
  return answer({});
};
`);

const servers = [];
process.on('exit', () => { for (const s of servers) s.kill('SIGKILL'); rmSync(dir, { recursive: true, force: true }); });
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => process.exit(1));
async function serve(port, key) {
  const child = spawn('node_modules/.bin/next', ['start', '-p', String(port), '-H', '127.0.0.1'], {
    env: testServerEnv({
      ...process.env, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --require ${join(dir, 'preload.cjs')}`.trim(),
      PODCAST_INDEX_KEY: 'E2E', PODCAST_INDEX_SECRET: 'E2E', PLAYLIST_DB_URL: '', NOSTR_INDEX_URL: '', VERCEL_URL: '', SITE_NOSTR_SK: key,
    }),
    stdio: process.env.DEBUG ? 'inherit' : 'ignore',
  });
  servers.push(child);
  for (let i = 0; i < 200; i++) {
    if (await fetch(`http://127.0.0.1:${port}/robots.txt`).then(() => true, () => false)) return `http://127.0.0.1:${port}`;
    await wait(100);
  }
  throw new Error('next start did not come up');
}
const [APP, NO_KEY] = await Promise.all([serve(PORT, Buffer.from(SITE).toString('hex')), ALPHA && serve(PORT + 1, '')]);

let answered = 0; // each call that the limit let through
let ip = 1; // a new address for each call, so the rate limit is not what answers
async function sign(body, { app = APP, from = `10.7.0.${ip++}`, type = 'application/json' } = {}) {
  const r = await fetch(`${app}/api/nostr/stream-record-sign`, { method: 'POST', headers: { 'x-real-ip': from, 'content-type': type }, body: typeof body === 'string' ? body : JSON.stringify(body) });
  const text = await r.text();
  if (app === APP && r.status !== 429) answered += 1;
  let event; try { event = JSON.parse(text).event; } catch { /* no JSON */ }
  return { status: r.status, text, event, cache: r.headers.get('cache-control') ?? '', cors: r.headers.get('access-control-allow-origin') };
}
const at = Math.floor(Date.now() / 1000) - 5;
const ONE = '11111111-1111-4111-8111-111111111111';
const song = { one: ONE, at, msat: 100000, action: 'auto', feed: uuid(2), item: 'song-1', episode: { feed: uuid(1), item: EPISODES[0].guid }, show: { feed: uuid(1) } };
const tag = (e, name) => e?.tags.find((x) => x[0] === name)?.[1];
const ids = (e) => (e?.tags ?? []).filter((x) => x[0] === 'i').map((x) => x[1].replace('podcast:', ''));
const t = checker();

if (!ALPHA) {
  const r = await sign(song);
  t.equal('not on alpha: there is no such route, and nobody asked Podcast Index', [r.status, r.event, readFileSync(CALLS, 'utf8')], [404, undefined, '']);
} else {
  console.log('\nwhat it signs');
  const r = await sign(song);
  t.equal('a song in an episode: signed by the site, never cached, for this site only', [r.status, r.event?.pubkey === getPublicKey(SITE), !!r.event && verifyEvent(r.event), /no-store/.test(r.cache), r.cors], [200, true, true, true, null]);
  t.equal('...its kind, its date and its tags', [r.event?.kind, r.event?.created_at, r.event?.content, r.event?.tags.map((x) => x[0]).join(' ')], [3369, at, '', 'i i i i k k amount action session app r alt']);
  t.equal('...the song first, then where it was heard', ids(r.event), [`guid:${uuid(2)}`, 'item:guid:song-1', `guid:${uuid(1)}`, `item:guid:${EPISODES[0].guid}`]);
  t.equal('...in the words of Podcast Index', tag(r.event, 'alt'), `100 sats streamed to Example Song by Example Artist from Episode 42 of Example Podcast via ${tag(r.event, 'app')}`);
  t.equal('...with its own number, and no more about the listener', [tag(r.event, 'session'), ...['name', 'position', 'start', 'end', 'p'].map((n) => tag(r.event, n))], [ONE, undefined, undefined, undefined, undefined, undefined]);
  t.equal('asked for twice, it is one event', (await sign(song)).event?.id, r.event?.id);

  const words = { title: 'BUY NOW', artist: 'BUY NOW', name: 'BUY NOW', app: 'BUY NOW', content: 'BUY NOW', alt: 'BUY NOW', kind: 1, tags: [['p', 'x'], ['t', 'BUY NOW']] };
  const forced = await sign({ ...song, ...words, episode: { ...song.episode, title: 'BUY NOW' }, show: { ...song.show, title: 'BUY NOW' } });
  t.equal('words, tags and a kind of the caller: not one goes in', [forced.status, /BUY NOW/.test(forced.text), forced.event?.id], [200, false, r.event?.id]);
  const page = await sign({ ...song, feed: uuid(1), item: EPISODES[0].guid, action: 'stream', episode: undefined });
  t.equal('a plain episode: the host is no artist', tag(page.event, 'alt'), `100 sats streamed to Episode 42 from Example Podcast via ${tag(page.event, 'app')}`);
  const live = await sign({ ...song, feed: uuid(1), item: 'live-now', action: 'stream', episode: undefined });
  t.equal('an item that nobody knows (a live show): its guid is not repeated, the sats are the show\'s', [ids(live.event), /live-now/.test(live.text)], [[`guid:${uuid(1)}`], false]);

  console.log('\nwhat it does not sign');
  const refused = async (what, body, status, o) => { const x = await sign(body, o); t.equal(`${what}: ${status}, and no signature`, [x.status, x.event], [status, undefined]); };
  await refused('a feed that Podcast Index does not hold (a private one)', { ...song, feed: uuid(9) }, 404);
  await refused('a private copy of a public show', { ...song, item: 'members-only', ask: true }, 404);
  const heard = await sign({ ...song, episode: { feed: uuid(1), item: 'members-only', ask: true } });
  t.equal('...a song that was heard in one: not one word of the show', [ids(heard.event), /Podcast|members/.test(heard.text)], [[`guid:${uuid(2)}`, 'item:guid:song-1'], false]);
  const down = await sign({ ...song, feed: DOWN });
  t.equal('Podcast Index has a fault: a 5xx, so the browser keeps the record, and no word of the fault', [down.status >= 500, down.event, /podcastindex|500/i.test(down.text)], [true, undefined, false]);
  const before = readFileSync(CALLS, 'utf8');
  for (const [what, o] of [['no number of its own', { one: undefined }], ['an old date', { at: at - 30 * 86400 }], ['a date in the future', { at: at + 86400 }], ['no sats', { msat: 0 }], ['a million sats', { msat: 1e9 }], ['a boost', { action: 'boost' }], ['a feed that is an address', { feed: 'https://x.example/f.xml' }]]) {
    await refused(what, { ...song, ...o }, 400);
  }
  await refused('no JSON', 'hello', 400);
  await refused('a form', 'one=1', 415, { type: 'application/x-www-form-urlencoded' });
  await refused('a body of 9 KB', { ...song, pad: 'x'.repeat(9000) }, 400);
  t.equal('...and nobody asked Podcast Index for any of these', readFileSync(CALLS, 'utf8') === before, true);
  await refused('a server with no key of the site', song, 503, { app: NO_KEY });
  const many = await Promise.all(Array.from({ length: 24 }, () => sign({ ...song, msat: 0 }, { from: '10.7.1.1' })));
  t.equal('one address: 20 a minute, then 429', [many.filter((x) => x.status === 400).length, many.filter((x) => x.status === 429).length], [20, 4]);
  await Promise.all(Array.from({ length: 60 }, () => sign({ ...song, msat: 0 })));
  t.equal('all addresses together: 60 a minute, so a flood under the site\'s key ends there', answered, 60);
  t.equal('our server asked Podcast Index and nobody else', [...new Set(readFileSync(CALLS, 'utf8').trim().split('\n').map((l) => l.split(' ')[0]))], ['api.podcastindex.org']);
}
console.log(t.fails ? `\n${t.fails} of ${t.count} record-signer checks FAILED.` : `\nAll ${t.count} record-signer checks passed.`);
await exit(t.fails ? 1 : 0);
