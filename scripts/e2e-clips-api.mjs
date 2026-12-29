// e2e for the listener-clip API (/api/clips), over HTTP only (imports nothing from the app).
//
// Needs a dev server started with, on the command line (never in .env.local):
//   COMMUNITY_DB_URL=postgres://postgres:test@localhost:54329/postgres
//   ADMIN_NPUBS=<ADMIN_NPUB printed below> NEXT_PUBLIC_CLIPS=on NEXT_PUBLIC_COMMUNITY_PLAYLISTS=on \
//   npm run dev -- -p 3123
// (the playlists switch for its admin route, which the ban case uses; the PI key from
// .env.local, because every saved clip is checked against Podcast Index)
// and the schema applied (`COMMUNITY_DB_URL=… npm run community:schema`). APP_URL overrides
// the server, on this machine only (scripts/local-target.mjs). It signs NIP-98 headers the
// way the browser does. Prints `ok`/`FAIL` lines; exits non-zero on any FAIL. Clips it makes
// are deleted (a delete keeps the row: `/clip/<id>` must answer 410 forever).
// `--off` runs only the switch-OFF half: start the server WITHOUT NEXT_PUBLIC_CLIPS=on.
import { randomBytes } from 'node:crypto';
import { finalizeEvent } from 'nostr-tools/pure';
import { getToken } from 'nostr-tools/nip98';
import { npubEncode, nsecEncode } from 'nostr-tools/nip19';
import { getPublicKey } from 'nostr-tools/pure';
import { requireFence } from './no-public-relays.mjs';
import { localAppUrl } from './local-target.mjs';

const APP = localAppUrl('http://localhost:3123');
await requireFence(APP);
// TEST-ONLY admin key (the same public, valueless key as e2e:communityapi).
const ADMIN_SK = Uint8Array.from(Buffer.from('07'.repeat(32), 'hex'));

let fails = 0;
const check = (label, cond, detail = '') => {
  console.log(`  ${cond ? 'ok  ' : 'FAIL'} ${label}`);
  if (!cond) { fails++; if (detail) console.log(`         ${detail}`); }
  return !!cond;
};
const show = (r) => `status ${r.status} body ${JSON.stringify(r.body)}`;
const newKey = () => Uint8Array.from(randomBytes(32));
let sent = 0;
// A fresh second octet per run: the limits are per IP for a minute, so a rerun inside that
// minute on the same addresses read 429 for every write.
const IP_RUN = 20 + (randomBytes(1)[0] % 200);
const nextIp = () => `10.${IP_RUN}.${Math.floor(sent++ / 5) % 250}.${Math.floor(sent / 1250) + 1}`;

async function call(method, path, { sk, body } = {}) {
  const h = { 'x-real-ip': nextIp() };
  if (body !== undefined) h['content-type'] = 'application/json';
  if (sk) h.authorization = await getToken(`${APP}${path.split('?')[0]}`, method, (e) => finalizeEvent(e, sk), true, body);
  let res;
  try {
    res = await fetch(`${APP}${path}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch (e) {
    return { status: 0, body: { error: String(e) } };
  }
  return { status: res.status, body: await res.json().catch(() => null), headers: res.headers };
}

// A real episode: the server checks every saved clip against Podcast Index (Bowl After Bowl 456),
// so the dev server needs the PI key. The snapshot and enclosure here are a SPOOF on purpose:
// what the server stores must be Podcast Index's, never these.
const FEED = '2d418249-453a-5714-8abc-5b657570b641';
const ITEM = 'https://bowlafterbowl.com/episodes/episode-456/';
const draft = (o = {}) => ({
  feedGuid: FEED, itemGuid: ITEM, enclosureUrl: 'https://cdn.example.com/other-show.mp3',
  durationSec: 3600, startSec: 61, endSec: 95.5, title: 'e2e clip', visibility: 'public', ownerName: 'e2e',
  snapshot: { episodeTitle: 'Words the show never said', showTitle: 'Not this show', transcript: 'a made-up quote', feedUrl: 'https://spoof.example.com/rss' },
  ...o,
});

if (process.argv.includes('--off')) {
  console.log(`switch OFF half against ${APP}`);
  const sk = newKey();
  for (const [m, p, body] of [
    ['GET', `/api/clips?item=x`], ['POST', '/api/clips', { draft: draft() }],
    ['GET', '/api/clips/abcdefghij'], ['PUT', '/api/clips/abcdefghij', { patch: {} }], ['DELETE', '/api/clips/abcdefghij'],
    ['GET', '/api/clips/admin'], ['POST', '/api/clips/admin', { action: 'delete', id: 'abcdefghij' }],
    ['POST', '/api/clips/drop'],
  ]) {
    const r = await call(m, p, { sk, body });
    check(`${m} ${p} → 404 with the switch off`, r.status === 404, show(r));
  }
  for (const path of ['/clips', '/feeds/clips.xml']) {
    const res = await fetch(`${APP}${path}`, { headers: { 'x-real-ip': nextIp() } });
    check(`${path} → 404 with the switch off`, res.status === 404, `status ${res.status}`);
  }
  const page = await fetch(`${APP}/clip/abcdefghij`, { headers: { 'x-real-ip': nextIp() } });
  check('/clip/<id> → 404 with the switch off', page.status === 404, `status ${page.status}`);
  console.log(fails ? `${fails} FAILED` : 'all ok');
  process.exit(fails ? 1 : 0);
}

console.log(`clips API against ${APP}; ADMIN_NPUB=${npubEncode(getPublicKey(ADMIN_SK))}`);
const owner = newKey();
const stranger = newKey();

let r = await call('POST', '/api/clips', { body: { draft: draft() } });
check('unsigned POST → 401', r.status === 401, show(r));

r = await call('POST', '/api/clips', { sk: owner, body: { draft: draft({ endSec: 40 }) } });
check('end before start → 400 end', r.status === 400 && r.body?.problems?.includes('end'), show(r));

r = await call('POST', '/api/clips', { sk: owner, body: { draft: draft({ title: 'look ' + nsecEncode(newKey()) }) } });
check('nsec in title → 400 title-secret, not echoed', r.status === 400 && r.body?.problems?.includes('title-secret')
  && !JSON.stringify(r.body).includes('nsec1'), show(r));

// A title is required (Chad, 2026-12-16: "for clips in alpha require a title"). 403 with the line
// in `error` and no `problems`: a tab opened before the rule shows a 403's `error` as it is.
for (const [label, title] of [['empty', ''], ['spaces only', '   '], ['tabs and new lines', '\n\t '],
  ['zero-width only', '\u200B\u200D'], ['missing', undefined], ['not a string', 42]]) {
  r = await call('POST', '/api/clips', { sk: owner, body: { draft: draft({ title }) } });
  check(`a POST with a title ${label} → 403 "Give the clip a title.", nothing saved`,
    r.status === 403 && r.body?.error === 'Give the clip a title.' && !r.body?.problems && !r.body?.id, show(r));
}

r = await call('POST', '/api/clips', { sk: owner, body: { draft: draft({ itemGuid: `e2e-unlisted-${Date.now()}` }) } });
check('an episode Podcast Index does not list → 422 episode', r.status === 422 && r.body?.problems?.includes('episode'), show(r));

r = await call('POST', '/api/clips', { sk: owner, body: { draft: draft() } });
const id = r.body?.id;
check('owner POST → 201 with an id and /clip/<id>', r.status === 201 && /^[0-9a-z]{10}$/.test(id ?? '') && r.body?.url === `/clip/${id}`, show(r));

// Every clip is public (Chad, 2026-12-12): a request that still asks for link-only (a tab opened
// before the change) is refused with a reload line, never quietly published.
r = await call('POST', '/api/clips', { sk: owner, body: { draft: draft({ visibility: 'link', title: 'asked for link only' }) } });
check('a link-only POST → 410 with the reload line, nothing saved', r.status === 410 && /Reload the page/.test(r.body?.error ?? '') && !r.body?.id, show(r));
r = await call('POST', '/api/clips', { sk: owner, body: { draft: draft({ visibility: undefined, title: 'second clip' }) } });
const linkId = r.body?.id;
check('a POST with no visibility → 201', r.status === 201 && !!linkId, show(r));

r = await call('GET', `/api/clips/${id}`);
check('GET one → the stored fields', r.status === 200 && r.body?.clip?.startSec === 61 && r.body?.clip?.endSec === 95.5
  && r.body?.clip?.feedGuid === FEED, show(r));
{
  const c = r.body?.clip ?? {};
  check('the stored titles are Podcast Index\'s, not the request\'s', /456/.test(c.snapshot?.episodeTitle ?? '')
    && /Bowl After Bowl/i.test(c.snapshot?.showTitle ?? '') && !JSON.stringify(c).includes('never said'), show(r));
  check('the stored enclosure is Podcast Index\'s', !!c.enclosureUrl && !c.enclosureUrl.includes('other-show'), c.enclosureUrl);
  check('the stored feed address is Podcast Index\'s, not the request\'s', /^https?:/.test(c.snapshot?.feedUrl ?? '') && !c.snapshot.feedUrl.includes('spoof'), c.snapshot?.feedUrl);
  check('no transcript text is stored', !!c.id && !c.snapshot?.transcript && !JSON.stringify(c).includes('made-up quote'), show(r));
  check('the Podcast Index ids come from the index', Number.isSafeInteger(c.feedId) && Number.isSafeInteger(c.itemId), show(r));
}
// "Video" is only a word: the address comes from the index, or from the show's own feed
// (docs/feeds.md, "Video clips"). The main file of this episode is sound, and its feed has an
// extra video.
{
  const spoof = { file: 'main', url: 'https://spoof.example.com/x.mp4', type: 'video/mp4' };
  const [main, extra] = await Promise.all(['main', 'alternate'].map((video) => call('POST', '/api/clips',
    { sk: owner, body: { draft: draft({ title: `says ${video}`, video, snapshot: { episodeTitle: 'E', showTitle: 'S', video: spoof } }) } })));
  check('"video: main" of an episode whose main file is sound → a sound clip', main.status === 201 && !!main.body?.clip && !main.body.clip.snapshot?.video, show(main));
  const tag = extra.body?.clip?.snapshot?.video;
  check('"video: alternate" → the address of the show\'s feed', extra.status === 201 && tag?.file === 'alternate' && /bowlafterbowl\.com\/.*\.mp4/.test(tag.url), show(extra));
  check('...and the address in the request is stored nowhere', !JSON.stringify([main.body, extra.body]).includes('spoof'));
  for (const m of [main, extra]) if (m.body?.id) await call('DELETE', `/api/clips/${m.body.id}`, { sk: owner });
}
check('GET one is never cached', (r.headers?.get('cache-control') ?? '').includes('no-store'));

r = await call('GET', `/api/clips/${linkId}`);
check('...and the clip is stored public', r.status === 200 && r.body?.clip?.visibility === 'public', show(r));

r = await call('GET', `/api/clips?item=${encodeURIComponent(ITEM)}`);
const ids = (r.body?.clips ?? []).map((c) => c.id);
check('item list has both clips', r.status === 200 && ids.includes(id) && ids.includes(linkId), show(r));

r = await call('GET', `/api/clips?feed=${FEED}`);
check('feed list has the public clip', r.status === 200 && (r.body?.clips ?? []).some((c) => c.id === id), show(r));
// The episode and show lists are read on every page open, so the CDN keeps them 15 minutes
// (each uncached read wakes the database: docs/ops.md); `fresh` (the tab that just saved) skips it.
check('the item and feed lists are CDN-cached 15 min, never in the browser',
  /s-maxage=900/.test(r.headers?.get('cache-control') ?? '') && /(^|[ ,])max-age=0/.test(r.headers?.get('cache-control') ?? ''), r.headers?.get('cache-control'));
check('...with a stale tail of at most 60 s (a delete must leave the lists in ~16 min)',
  Number(/stale-while-revalidate=(\d+)/.exec(r.headers?.get('cache-control') ?? '')?.[1] ?? 'NaN') <= 60, r.headers?.get('cache-control'));
r = await call('GET', `/api/clips?item=${encodeURIComponent(ITEM)}&fresh=1`);
check('...with fresh: never cached, and the same clips', (r.headers?.get('cache-control') ?? '').includes('no-store')
  && (r.body?.clips ?? []).some((c) => c.id === id), r.headers?.get('cache-control'));

r = await call('GET', '/api/clips?recent=1');
const recentIds = (r.body?.clips ?? []).map((c) => c.id);
check('recent list has both clips', r.status === 200 && recentIds.includes(id) && recentIds.includes(linkId), show(r));
// Public and read by everyone who opens /clips, so the CDN keeps it too, with the clips' tag: every
// write drops it (lib/community/clip-cdn.ts; a local server has no CDN, so the drop is `off` here).
check('the recent list is CDN-cached with the clips tag', /s-maxage=900/.test(r.headers?.get('cache-control') ?? '')
  && r.headers?.get('vercel-cache-tag') === 'community-clips', r.headers?.get('cache-control'));
check('...and says whether more follows', typeof r.body?.more === 'boolean', show(r));
r = await call('GET', '/api/clips?recent=1&fresh=1');
check('...with fresh: never cached', (r.headers?.get('cache-control') ?? '').includes('no-store'));
r = await call('GET', `/api/clips?recent=1&before=${recentIds[0]}`);
check('`before` starts after that clip', r.status === 200 && JSON.stringify((r.body?.clips ?? []).slice(0, recentIds.length - 1).map((c) => c.id))
  === JSON.stringify(recentIds.slice(1, 50)), show(r));
r = await call('GET', `/api/clips?recent=1&before=${encodeURIComponent("x' or 1=1")}`);
check('a malformed `before` → 400', r.status === 400, show(r));

// ── The public feed of every clip ────────────────────────────────────────────
const readFeed = async (path = '/feeds/clips.xml') => {
  const res = await fetch(`${APP}${path}`, { headers: { 'x-real-ip': nextIp() }, redirect: 'manual' });
  return { status: res.status, headers: res.headers, text: await res.text() };
};
const itemOf = (xml, clipId) => xml.split('<item>').slice(1).find((x) => x.includes(`/clip/${clipId}</guid>`)) ?? '';
{
  let f = await readFeed();
  const it = itemOf(f.text, id);
  check('the feed answers RSS with the clip', f.status === 200 && /application\/rss\+xml/.test(f.headers.get('content-type') ?? '') && !!it, f.text.slice(0, 300));
  check('...names the show, the episode and the maker', /Bowl After Bowl/i.test(it) && it.includes(`itemGuid="${ITEM}"`) && it.includes(`feedGuid="${FEED}"`)
    && it.includes('<itunes:author>e2e</itunes:author>') && it.includes(npubEncode(getPublicKey(owner))), it);
  check('...the times', it.includes('startTime="61" duration="34.5"') && it.includes('#t=61,95.5'), it);
  check('...and the show\'s own feed address, read from Podcast Index', /<source url="https?:\/\//.test(it), it);
  check('...and no address the request made up', !f.text.includes('spoof.example.com') && !f.text.includes('other-show'));
  check('every address in it is on the Buddy site', f.text.includes('rel="self"') && !/localhost|127\.0\.0\.1/.test(f.text));
  check('it is CDN-cached with the clips tag', f.headers.get('vercel-cache-tag') === 'community-clips'
    && /max-age=3600/.test(f.headers.get('vercel-cdn-cache-control') ?? ''), JSON.stringify([...f.headers]));
  f = await readFeed('/feeds/clips.xml?n=1');
  check('a query moves to the bare address', f.status === 301 && f.headers.get('location') === `${APP}/feeds/clips.xml`, `${f.status} ${f.headers.get('location')}`);
}
r = await call('POST', '/api/clips/drop');
check('the drop route answers 204', r.status === 204, show(r));
r = await call('PUT', `/api/clips/${id}`, { sk: owner, body: { hideName: true } });
check('"hide my name" → 200', r.status === 200, show(r));
{
  const it = itemOf((await readFeed()).text, id);
  check('a hidden name leaves the feed: no name, no key, the clip stays', !!it && !it.includes('itunes:author')
    && !it.includes(npubEncode(getPublicKey(owner))) && !/Clipped by/.test(it), it);
}
r = await call('PUT', `/api/clips/${id}`, { sk: owner, body: { hideName: false } });
check('...and comes back when shown again', r.status === 200 && itemOf((await readFeed()).text, id).includes('<itunes:author>e2e'), show(r));

r = await call('GET', '/api/clips');
check('list with no item or feed → 400', r.status === 400, show(r));

r = await call('POST', '/api/clips', { sk: owner, body: { draft: draft({ startSec: 1e9, endSec: 1e9 + 30 }) } });
check('a start past the time cap → 400, not 500', r.status === 400 && r.body?.problems?.includes('start'), show(r));

r = await call('GET', '/api/clips?mine=1');
check('unsigned mine → 401', r.status === 401, show(r));
r = await call('GET', '/api/clips?mine=1', { sk: owner });
const mine = (r.body?.clips ?? []).map((c) => c.id);
check('signed mine lists both', r.status === 200 && mine.includes(id) && mine.includes(linkId), show(r));
r = await call('GET', '/api/clips?mine=1', { sk: stranger });
check('a stranger\'s mine is empty', r.status === 200 && (r.body?.clips ?? []).length === 0, show(r));

const patch = { startSec: 62, endSec: 90, title: 'renamed', visibility: 'public', ownerName: 'e2e' };
r = await call('PUT', `/api/clips/${id}`, { sk: stranger, body: { patch } });
check('stranger PUT → 403', r.status === 403, show(r));
r = await call('PUT', `/api/clips/${id}`, { sk: owner, body: { patch: { ...patch, endSec: 3700 } } });
check('owner PUT past the stored duration → 400 past-end', r.status === 400 && r.body?.problems?.includes('past-end'), show(r));
for (const [label, title] of [['empty', ''], ['spaces only', '  '], ['missing', undefined]]) {
  r = await call('PUT', `/api/clips/${id}`, { sk: owner, body: { patch: { ...patch, title } } });
  check(`owner PUT with a title ${label} → 403 "Give the clip a title."`, r.status === 403 && r.body?.error === 'Give the clip a title.', show(r));
}
r = await call('GET', `/api/clips/${id}`);
check('...and the stored title did not change', r.status === 200 && r.body?.clip?.title === 'e2e clip', show(r));
r = await call('PUT', `/api/clips/${id}`, { sk: owner, body: { patch } });
check('owner PUT → 200 with the new title and times', r.status === 200 && r.body?.clip?.title === 'renamed' && r.body?.clip?.startSec === 62, show(r));

// A ban takes down the links already shared, not only the lists.
r = await call('POST', '/api/community-playlists/admin', { sk: ADMIN_SK, body: { action: 'ban', pubkey: getPublicKey(owner) } });
check('admin ban → 200', r.status === 200 && r.body?.ok === true, show(r));
r = await call('GET', `/api/clips/${id}`);
check('a banned owner\'s clip → 404 by its id', r.status === 404, show(r));
{
  const banned = await fetch(`${APP}/clip/${id}`, { headers: { 'x-real-ip': nextIp() } });
  check('a banned owner\'s /clip/<id> page → 404', banned.status === 404, `status ${banned.status}`);
}
r = await call('GET', '/api/clips?recent=1');
check('a banned owner\'s clip leaves the lists', !(r.body?.clips ?? []).some((c) => c.id === id), show(r));
check('...and the feed', !itemOf((await readFeed()).text, id));
r = await call('PUT', `/api/clips/${id}`, { sk: owner, body: { patch } });
check('a banned owner cannot edit → 403', r.status === 403, show(r));
r = await call('POST', '/api/community-playlists/admin', { sk: ADMIN_SK, body: { action: 'unban', pubkey: getPublicKey(owner) } });
check('admin unban → 200', r.status === 200 && r.body?.ok === true, show(r));
r = await call('GET', `/api/clips/${id}`);
check('after the unban the link works again', r.status === 200, show(r));

r = await call('GET', '/api/clips/ABCDEFGHIJ');
check('a malformed id → 404', r.status === 404, show(r));
r = await call('GET', '/api/clips/zzzzzzzzzz');
check('an unknown id → 404', r.status === 404, show(r));

r = await call('DELETE', `/api/clips/${id}`, { sk: stranger });
check('stranger DELETE → 403', r.status === 403, show(r));
r = await call('DELETE', `/api/clips/${id}`, { sk: owner });
check('owner DELETE → 200', r.status === 200 && r.body?.deleted === true, show(r));
r = await call('GET', `/api/clips/${id}`);
check('a deleted clip → 410', r.status === 410, show(r));
r = await call('PUT', `/api/clips/${id}`, { sk: owner, body: { patch } });
check('PUT on a deleted clip → 410', r.status === 410, show(r));
r = await call('GET', `/api/clips?item=${encodeURIComponent(ITEM)}`);
check('a deleted clip leaves the list', r.status === 200 && !(r.body?.clips ?? []).some((c) => c.id === id), show(r));
check('...and the feed', !itemOf((await readFeed()).text, id));
r = await call('GET', `/api/clips?recent=1&before=${id}`);
check('a deleted clip still marks its place for `before`', r.status === 200 && (r.body?.clips ?? []).every((c) => c.id !== id && c.id !== linkId), show(r));

r = await call('DELETE', `/api/clips/${linkId}`, { sk: ADMIN_SK });
check('admin DELETE → 200', r.status === 200, show(r));

// ── /admin › Clips: /api/clips/admin ─────────────────────────────────────────
r = await call('GET', '/api/clips/admin');
check('admin list unsigned → 401', r.status === 401, show(r));
r = await call('GET', '/api/clips/admin', { sk: owner });
check('admin list by a non-admin → 403', r.status === 403, show(r));
r = await call('POST', '/api/clips/admin', { sk: owner, body: { action: 'delete', id: 'abcdefghij' } });
check('admin action by a non-admin → 403', r.status === 403, show(r));
const maker = newKey();
r = await call('POST', '/api/clips', { sk: maker, body: { draft: draft({ title: 'admin a' }) } });
const adA = r.body?.id;
r = await call('POST', '/api/clips', { sk: maker, body: { draft: draft({ title: 'admin b' }) } });
const adB = r.body?.id;
r = await call('POST', '/api/clips', { sk: stranger, body: { draft: draft({ title: 'admin c' }) } });
const adC = r.body?.id;
check('three clips seeded for the admin run', !!adA && !!adB && !!adC, show(r));
r = await call('GET', '/api/clips/admin', { sk: ADMIN_SK });
{
  const rows = r.body?.clips ?? [];
  const a = rows.find((c) => c.id === adA);
  check('the admin list has the clip, public, not banned', r.status === 200 && !!a && a.visibility === 'public' && a.ownerBanned === false, show(r));
  check('the admin list is newest first', rows.findIndex((c) => c.id === adC) < rows.findIndex((c) => c.id === adA), show(r));
  check('the admin list leaves deleted clips out', !rows.some((c) => c.id === id), show(r));
  check('the admin list is never cached', (r.headers?.get('cache-control') ?? '').includes('no-store'));
}
r = await call('POST', '/api/clips/admin', { sk: ADMIN_SK, body: { action: 'delete', id: 'NOT-AN-ID' } });
check('admin delete of a malformed id → 400', r.status === 400, show(r));
r = await call('POST', '/api/clips/admin', { sk: ADMIN_SK, body: { action: 'ban', pubkey: 'nsec1notakey' } });
check('admin ban of a non-pubkey → 400', r.status === 400, show(r));
r = await call('POST', '/api/clips/admin', { sk: ADMIN_SK, body: { action: 'delete', id: adC } });
check('admin delete → deleted 1', r.status === 200 && r.body?.deleted === 1, show(r));
r = await call('GET', `/api/clips/${adC}`);
check('the admin-deleted clip → 410', r.status === 410, show(r));
r = await call('POST', '/api/clips/admin', { sk: ADMIN_SK, body: { action: 'ban', pubkey: npubEncode(getPublicKey(maker)), deleteAll: true } });
check('admin BAN AND DELETE ALL (by npub) → deleted 2', r.status === 200 && r.body?.deleted === 2, show(r));
r = await call('GET', `/api/clips/${adB}`);
// Banned AND deleted: the ban answers first (getClip's hideBanned), so 404, never 200.
check('the banned maker\'s clip is gone (404)', r.status === 404, show(r));
r = await call('GET', '/api/clips/admin', { sk: ADMIN_SK });
check('the admin list leaves the maker\'s deleted clips out', r.status === 200 && !(r.body?.clips ?? []).some((c) => c.id === adA || c.id === adB), show(r));
r = await call('POST', '/api/clips', { sk: maker, body: { draft: draft({ title: 'after ban' }) } });
check('the banned maker cannot save → 403', r.status === 403, show(r));
r = await call('POST', '/api/clips/admin', { sk: ADMIN_SK, body: { action: 'unban', pubkey: getPublicKey(maker) } });
check('admin unban → 200', r.status === 200 && r.body?.ok === true, show(r));

// A page cannot answer 410 in the app router; it says so in its text and is noindex.
const page = await fetch(`${APP}/clip/${id}`, { headers: { 'x-real-ip': nextIp() } });
const html = await page.text();
check('/clip/<deleted id> page says it was deleted, noindex', html.includes('This clip was deleted') && /noindex/.test(html), `status ${page.status}`);

console.log(fails ? `${fails} FAILED` : 'all ok');
process.exit(fails ? 1 : 0);
