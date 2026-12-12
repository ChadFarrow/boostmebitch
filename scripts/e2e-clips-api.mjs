// e2e for the listener-clip API (/api/clips), over HTTP only (imports nothing from the app).
//
// Needs a dev server started with, on the command line (never in .env.local):
//   COMMUNITY_DB_URL=postgres://postgres:test@localhost:54329/postgres
//   ADMIN_NPUBS=<ADMIN_NPUB printed below> NEXT_PUBLIC_CLIPS=on npm run dev -- -p 3123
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
import { localAppUrl } from './local-target.mjs';

const APP = localAppUrl('http://localhost:3123');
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
const nextIp = () => `10.98.${Math.floor(sent++ / 5) % 250}.${Math.floor(sent / 1250) + 1}`;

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

const run = Date.now().toString(36);
const draft = (o = {}) => ({
  feedGuid: `e2e-feed-${run}`, itemGuid: `e2e-item-${run}`, enclosureUrl: 'https://cdn.example.com/ep.mp3',
  durationSec: 3600, startSec: 61, endSec: 95.5, title: 'e2e clip', visibility: 'public', ownerName: 'e2e',
  snapshot: { episodeTitle: 'E2E episode', showTitle: 'E2E show' },
  ...o,
});

if (process.argv.includes('--off')) {
  console.log(`switch OFF half against ${APP}`);
  const sk = newKey();
  for (const [m, p, body] of [
    ['GET', `/api/clips?item=x`], ['POST', '/api/clips', { draft: draft() }],
    ['GET', '/api/clips/abcdefghij'], ['PUT', '/api/clips/abcdefghij', { patch: {} }], ['DELETE', '/api/clips/abcdefghij'],
  ]) {
    const r = await call(m, p, { sk, body });
    check(`${m} ${p} → 404 with the switch off`, r.status === 404, show(r));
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

r = await call('POST', '/api/clips', { sk: owner, body: { draft: draft() } });
const id = r.body?.id;
check('owner POST → 201 with an id and /clip/<id>', r.status === 201 && /^[0-9a-z]{10}$/.test(id ?? '') && r.body?.url === `/clip/${id}`, show(r));

r = await call('POST', '/api/clips', { sk: owner, body: { draft: draft({ visibility: 'link', title: 'link only' }) } });
const linkId = r.body?.id;
check('link-only POST → 201', r.status === 201 && !!linkId, show(r));

r = await call('GET', `/api/clips/${id}`);
check('GET one → the stored fields', r.status === 200 && r.body?.clip?.startSec === 61 && r.body?.clip?.endSec === 95.5
  && r.body?.clip?.feedGuid === `e2e-feed-${run}` && r.body?.clip?.snapshot?.episodeTitle === 'E2E episode', show(r));
check('GET one is never cached', (r.headers?.get('cache-control') ?? '').includes('no-store'));

r = await call('GET', `/api/clips/${linkId}`);
check('a link-only clip opens by its id', r.status === 200 && r.body?.clip?.visibility === 'link', show(r));

r = await call('GET', `/api/clips?item=e2e-item-${run}`);
const ids = (r.body?.clips ?? []).map((c) => c.id);
check('item list has the public clip, not the link-only one', r.status === 200 && ids.includes(id) && !ids.includes(linkId), show(r));

r = await call('GET', `/api/clips?feed=e2e-feed-${run}`);
check('feed list has the public clip', r.status === 200 && (r.body?.clips ?? []).some((c) => c.id === id), show(r));

r = await call('GET', '/api/clips?recent=1');
const recentIds = (r.body?.clips ?? []).map((c) => c.id);
check('recent list has the public clip, not the link-only one', r.status === 200 && recentIds.includes(id) && !recentIds.includes(linkId), show(r));

r = await call('GET', '/api/clips');
check('list with no item or feed → 400', r.status === 400, show(r));

r = await call('GET', '/api/clips?mine=1');
check('unsigned mine → 401', r.status === 401, show(r));
r = await call('GET', '/api/clips?mine=1', { sk: owner });
const mine = (r.body?.clips ?? []).map((c) => c.id);
check('signed mine lists both, link-only too', r.status === 200 && mine.includes(id) && mine.includes(linkId), show(r));
r = await call('GET', '/api/clips?mine=1', { sk: stranger });
check('a stranger\'s mine is empty', r.status === 200 && (r.body?.clips ?? []).length === 0, show(r));

const patch = { startSec: 62, endSec: 90, title: 'renamed', visibility: 'public', ownerName: 'e2e' };
r = await call('PUT', `/api/clips/${id}`, { sk: stranger, body: { patch } });
check('stranger PUT → 403', r.status === 403, show(r));
r = await call('PUT', `/api/clips/${id}`, { sk: owner, body: { patch: { ...patch, endSec: 3700 } } });
check('owner PUT past the stored duration → 400 past-end', r.status === 400 && r.body?.problems?.includes('past-end'), show(r));
r = await call('PUT', `/api/clips/${id}`, { sk: owner, body: { patch } });
check('owner PUT → 200 with the new title and times', r.status === 200 && r.body?.clip?.title === 'renamed' && r.body?.clip?.startSec === 62, show(r));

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
r = await call('GET', `/api/clips?item=e2e-item-${run}`);
check('a deleted clip leaves the list', r.status === 200 && !(r.body?.clips ?? []).some((c) => c.id === id), show(r));

r = await call('DELETE', `/api/clips/${linkId}`, { sk: ADMIN_SK });
check('admin DELETE → 200', r.status === 200, show(r));

// A page cannot answer 410 in the app router; it says so in its text and is noindex.
const page = await fetch(`${APP}/clip/${id}`, { headers: { 'x-real-ip': nextIp() } });
const html = await page.text();
check('/clip/<deleted id> page says it was deleted, noindex', html.includes('This clip was deleted') && /noindex/.test(html), `status ${page.status}`);

console.log(fails ? `${fails} FAILED` : 'all ok');
process.exit(fails ? 1 : 0);
