// e2e for the community-playlist API, over HTTP only (imports nothing from the app).
//
// Needs a dev server started with, on the command line (never in .env.local):
//   COMMUNITY_DB_URL=postgres://postgres:test@localhost:54329/postgres
//   ADMIN_NPUBS=<ADMIN_NPUB below> NEXT_PUBLIC_COMMUNITY_PLAYLISTS=on
//   NEXT_PUBLIC_COMMUNITY_FEED_ORIGIN=http://localhost:3123 npm run dev -- -p 3123
// and the schema applied (`COMMUNITY_DB_URL=… npm run community:schema`). APP_URL overrides the server,
// on this machine only, like --feeds' COMMUNITY_DB_URL (scripts/local-target.mjs).
// It signs NIP-98 headers the way the browser will, so it needs only nostr-tools.
// Prints `ok`/`FAIL` lines; exits non-zero on any FAIL. It deletes what it makes.
// It sends a new x-real-ip every 5 requests (the rate limiter reads that header first on a
// local server), so the run never waits on the 6-writes-a-minute limit.
// `--feeds` runs only the FEEDS-ONLY half (see that section): `COMMUNITY_FEEDS=on`, the
// feature switch off, and COMMUNITY_DB_URL passed to this script too.
// `--off` runs only the switch-OFF half: start the server WITHOUT
// NEXT_PUBLIC_COMMUNITY_PLAYLISTS=on for it, then restart with it on for the full run.
// It also depends on three third-party image URLs below (Fountain and headstarts.uk); if one
// moves, the art lines fail for that reason and not because of the routes.
import { randomBytes } from 'node:crypto';
import { finalizeEvent, getPublicKey } from 'nostr-tools/pure';
import { getToken } from 'nostr-tools/nip98';
import { npubEncode, nsecEncode } from 'nostr-tools/nip19';
import { requireFence } from './no-public-relays.mjs';
import { localAppUrl, localDbUrl } from './local-target.mjs';

const APP = localAppUrl('http://localhost:3123');
await requireFence(APP);
const DB_URL = localDbUrl();
const PLAYLISTS = '/api/community-playlists';

// TEST-ONLY admin key: it is public, has no value, and is not an account anyone uses.
// The dev server's ADMIN_NPUBS must be its npub (printed at the start of the run).
const ADMIN_SK = Uint8Array.from(Buffer.from('07'.repeat(32), 'hex'));
// A song source: one of COMMUNITY_PLAYLIST_URLS in lib/curated-playlists.ts
// ("New Music Nudge Unit"). Its resolved rows give real { feedGuid, itemGuid } pairs.
const SONG_SOURCE = 'https://v4vmusic.com/playlist/334bb12d-1f72-4c0e-88e1-266bd1e2dff9.xml';
// Cover art, found in that playlist's resolved tracks (2026-11-12). Checked with sharp.
// Accepted: a Fountain-hosted JPEG, 2000x2000, no alpha.
const ART_OK = 'https://feeds.fountain.fm/a43Ic3kG9KZNwtwOqTWP/files/COVER_ART---DEFAULT---54639a46-e3df-4612-8b81-f18785109ae2.jpg';
// Accepted since 2026-11-12 (square is only preferred): headstarts.uk JPEG, 1476x1472.
const ART_NOT_SQUARE = 'https://headstarts.uk/msp/the_fifty_four_plates/grey_state/grey_state_album_cover.jpg';
// Refused: headstarts.uk JPEG, 200x200 (too small).
const ART_TOO_SMALL = 'https://headstarts.uk/msp/hear-my-roar/hearmyroar%20logo.jpg';

let fails = 0;
let count = 0;
const check = (label, cond, detail = '') => {
  count++;
  console.log(`  ${cond ? 'ok  ' : 'FAIL'} ${label}`);
  if (!cond) { fails++; if (detail) console.log(`         ${detail}`); }
  return !!cond;
};
const show = (r) => `status ${r.status} body ${JSON.stringify(r.body)}`;

const newKey = () => Uint8Array.from(randomBytes(32));

// A fresh fake client address every 5 requests, to stay under the per-IP write limit.
let sent = 0;
const nextIp = () => `10.99.${Math.floor(sent++ / 5) % 250}.${Math.floor(sent / 1250) + 1}`;

/** One request. `sk` signs a NIP-98 header; `ageSeconds` backdates it. */
async function call(method, path, { sk, body, ageSeconds = 0, headers = {} } = {}) {
  const h = { ...headers, 'x-real-ip': nextIp() };
  if (body !== undefined) h['content-type'] = 'application/json';
  if (sk) {
    h.authorization = await getToken(`${APP}${path.split('?')[0]}`, method, (e) => {
      e.created_at -= ageSeconds;
      return finalizeEvent(e, sk);
    }, true, body);
  }
  let res;
  try {
    res = await fetch(`${APP}${path}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch (e) {
    return { status: 0, body: { error: String(e) }, headers: new Headers() };
  }
  const json = await res.json().catch(() => null);
  return { status: res.status, body: json, headers: res.headers };
}


// ── the switch OFF half ─────────────────────────────────────────────────────
if (process.argv.includes('--off')) {
  const l = await call('GET', PLAYLISTS);
  check('switch off: GET list -> 404', l.status === 404, show(l));
  const x = await fetch(`${APP}/feeds/playlists/00000000-0000-4000-8000-000000000000.xml`);
  check('switch off: GET feed .xml -> 404', x.status === 404, String(x.status));
  const j = await fetch(`${APP}/feeds/playlists/00000000-0000-4000-8000-000000000000.jpg`);
  check('switch off: GET cover .jpg -> 404', j.status === 404, String(j.status));
  // The limiter is the route's first line, before the switch: 240 a minute from one
  // address, then 429, whether the feature is on or off.
  const flood = `10.98.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`;
  let last = 0;
  for (let i = 0; i < 241; i++) {
    last = (await fetch(`${APP}/feeds/playlists/00000000-0000-4000-8000-000000000000.xml`, { headers: { 'x-real-ip': flood } })).status;
  }
  check('switch off: the 241st feed request in a minute from one address -> 429 (rateLimit runs first)', last === 429, String(last));
  console.log(`${count - fails}/${count} passed`);
  process.exit(fails ? 1 : 0);
}

// ── the FEEDS-ONLY half ─────────────────────────────────────────────────────
// `--feeds`: start the server with `COMMUNITY_FEEDS=on` and WITHOUT
// NEXT_PUBLIC_COMMUNITY_PLAYLISTS=on (production with the maker switched off), and pass the same
// COMMUNITY_DB_URL to this script. A playlist published elsewhere (beta) must keep
// working here — feed, cover, play by URL, find by guid — while the maker, the list,
// search, the playlists admin and every write stay 404 (/admin itself shows its DeMu tab). Nothing can be written through the API with
// the feature off, so the row goes straight into the store, and is deleted at the end.
if (process.argv.includes('--feeds')) {
  const { default: pg } = await import('pg');
  if (!DB_URL) { console.log('FAIL --feeds needs COMMUNITY_DB_URL (the server\'s)'); process.exit(1); }
  const db = new pg.Client({ connectionString: DB_URL });
  await db.connect();
  const src = await call('GET', `/api/playlist?url=${encodeURIComponent(SONG_SOURCE)}&limit=40`);
  const real = (src.body?.episodes ?? []).filter((e) => !e.unresolved && e.guid && e.podcastGuid).slice(0, 12)
    .map((e) => ({ feedGuid: e.podcastGuid, itemGuid: e.guid }));
  check('feeds only: 12 real songs to store', real.length === 12, show(src));
  const id = crypto.randomUUID();
  const guid = crypto.randomUUID();
  const title = `e2e feeds-only ${id.slice(0, 8)}`;
  const ownerHex = getPublicKey(newKey());
  try {
    await db.query(
      `insert into community_playlists (id, owner_pubkey, title, description, art_url, songs, podcast_guid)
       values ($1, $2, $3, '', null, $4::jsonb, $5)`,
      [id, ownerHex, title, JSON.stringify(real), guid],
    );
    const feedUrl = `${APP}/feeds/playlists/${id}.xml`;
    const x = await fetch(feedUrl);
    const xml = await x.text();
    check('feeds only: GET feed .xml -> 200 with its stored guid and 12 songs',
      x.status === 200 && xml.includes(`<podcast:guid>${guid}</podcast:guid>`) && (xml.match(/<podcast:remoteItem [^>]*itemGuid=/g) ?? []).length === 12,
      `${x.status} ${xml.slice(0, 200)}`);
    const pubUrl = `${APP}/feeds/publishers/${npubEncode(ownerHex)}.xml`;
    const pr = await fetch(pubUrl);
    const pubXml = await pr.text();
    check('feeds only: the maker\'s publisher feed -> 200, lists the playlist, and the playlist names it back',
      pr.status === 200 && pubXml.includes(`feedGuid="${guid}"`) && pubXml.includes(`feedUrl="${feedUrl}"`)
      && xml.includes(`medium="publisher"`) && xml.includes(`feedUrl="${pubUrl}"`), `${pr.status} ${pubXml.slice(0, 300)}`);
    const cover = (xml.match(/<itunes:image href="([^"]+)"/) ?? [])[1] ?? '';
    const c = await fetch(cover.replace(/&amp;/g, '&'));
    check('feeds only: GET its cover -> 200 image/jpeg', c.status === 200 && c.headers.get('content-type') === 'image/jpeg', `${c.status} ${cover}`);
    const play = await call('GET', `/api/playlist?url=${encodeURIComponent(feedUrl)}`);
    check('feeds only: /api/playlist plays it from its feed URL (12 songs, its title)',
      play.status === 200 && play.body?.episodes?.length === 12 && play.body?.podcast?.title === title, show(play).slice(0, 300));
    const byGuid = await call('GET', `/api/by-guid?guid=${guid}`);
    check('feeds only: /api/by-guid finds it by its guid', byGuid.status === 200 && byGuid.body?.podcast?.title === title, show(byGuid).slice(0, 300));
    const list = await call('GET', PLAYLISTS);
    check('feeds only: GET list -> 404 (no Community list yet)', list.status === 404, show(list));
    const one = await call('GET', `${PLAYLISTS}/${id}`);
    check('feeds only: GET one playlist through the API -> 404', one.status === 404, show(one));
    const write = await call('POST', PLAYLISTS, { sk: newKey(), body: { draft: { title: 'nope', description: '', artUrl: null, songs: real } } });
    check('feeds only: POST a playlist -> 404 (the maker is off)', write.status === 404, show(write));
    const search = await call('GET', `/api/search?q=${encodeURIComponent(title)}`);
    check('feeds only: search does not list it', !JSON.stringify(search.body ?? {}).includes(id), show(search).slice(0, 200));
    const make = await fetch(`${APP}/playlists/make`);
    check('feeds only: /playlists/make -> 404', make.status === 404, String(make.status));
    // /admin itself stays, because the server names an admin (ADMIN_NPUBS, as production does):
    // its DeMu tab alone (lib/admin-gate.ts). The playlists admin route stays 404 with the switch.
    const adminPage = await fetch(`${APP}/admin`);
    check('feeds only: /admin -> 200 (an admin is named; the DeMu tab only)', adminPage.status === 200, String(adminPage.status));
    const adminApi = await call('GET', `${PLAYLISTS}/admin`, { sk: ADMIN_SK });
    check('feeds only: the playlists admin GET, signed by the admin -> 404', adminApi.status === 404, show(adminApi));
  } finally {
    await db.query('delete from community_playlists where id = $1', [id]);
    await db.end();
  }
  console.log(`${count - fails}/${count} passed`);
  process.exit(fails ? 1 : 0);
}

// ── set-up: 12 real songs ───────────────────────────────────────────────────
const src = await call('GET', `/api/playlist?url=${encodeURIComponent(SONG_SOURCE)}&limit=40`);
// A row Podcast Index could not resolve carries `unresolved`; take the first 12 that resolved.
const songs = (src.body?.episodes ?? [])
  .filter((e) => !e.unresolved && e.guid && e.podcastGuid)
  .slice(0, 12)
  .map((e) => ({ feedGuid: e.podcastGuid, itemGuid: e.guid }));
if (songs.length < 12) {
  console.log(`FAIL could not read 12 songs from ${APP}/api/playlist (got ${songs.length}): ${show(src)}`);
  process.exit(1);
}

const owner = newKey();
const other = newKey();
const ownerPub = getPublicKey(owner);
console.log(`admin npub (for ADMIN_NPUBS): ${npubEncode(getPublicKey(ADMIN_SK))}`);
const draft = (over = {}) => ({ title: 'e2e playlist', description: 'made by e2e-community-api', artUrl: null, songs, ...over });
const created = [];

// ── reads ───────────────────────────────────────────────────────────────────
const empty = await call('GET', PLAYLISTS);
check('GET list answers 200 with a playlists array', empty.status === 200 && Array.isArray(empty.body?.playlists), show(empty));
// no-store, never an edge cache: the "playlist deleted" screen links straight to
// /playlists, and a CDN copy from before the delete showed the deleted playlist
// there (beta, 2026-11-20). A local server has no CDN, so the header is the pin.
check('GET list answers no-store without owner too', empty.headers.get('cache-control') === 'no-store', empty.headers.get('cache-control'));
const byOwner = await call('GET', `${PLAYLISTS}?owner=${ownerPub}`);
check('GET list?owner answers no-store and is empty for a new key',
  byOwner.status === 200 && byOwner.headers.get('cache-control') === 'no-store' && byOwner.body?.playlists?.length === 0, show(byOwner));

// ── auth ────────────────────────────────────────────────────────────────────
const unsigned = await call('POST', PLAYLISTS, { body: { draft: draft() } });
check('unsigned POST -> 401', unsigned.status === 401, show(unsigned));
const stale = await call('POST', PLAYLISTS, { sk: owner, body: { draft: draft() }, ageSeconds: 120 });
check('POST signed 120 s ago -> 401 naming the device clock',
  stale.status === 401 && /device clock/.test(stale.body?.error ?? ''), show(stale));
const wrongUrl = await call('POST', PLAYLISTS, {
  body: { draft: draft() },
  headers: { authorization: await getToken(`${APP}/somewhere/else`, 'POST', (e) => finalizeEvent(e, owner), true, { draft: draft() }) },
});
check('POST with a token for another URL -> 401', wrongUrl.status === 401, show(wrongUrl));

// A token signed for body A must not carry body B.
const bodyA = { draft: draft({ title: 'body A' }) };
const bodyB = { draft: draft({ title: 'body B' }) };
const swapped = await call('POST', PLAYLISTS, {
  body: bodyB,
  headers: { authorization: await getToken(`${APP}${PLAYLISTS}`, 'POST', (e) => finalizeEvent(e, owner), true, bodyA) },
});
check('POST signed for body A but sent with body B -> 401', swapped.status === 401, show(swapped));

// ── validation ──────────────────────────────────────────────────────────────
const few = await call('POST', PLAYLISTS, { sk: owner, body: { draft: draft({ songs: songs.slice(0, 9) }) } });
check('POST with 9 songs -> 400 too-few-songs',
  few.status === 400 && few.body?.problems?.some((p) => p.kind === 'too-few-songs'), show(few));
const fake = await call('POST', PLAYLISTS, {
  sk: owner,
  body: { draft: draft({ songs: [...songs.slice(0, 11), { feedGuid: songs[0].feedGuid, itemGuid: `made-up-${Date.now()}` }] }) },
});
check('POST with a made-up itemGuid -> 400 song-not-found',
  fake.status === 400 && fake.body?.problems?.some((p) => p.kind === 'song-not-found'), show(fake));
const badArt2 = await call('POST', PLAYLISTS, { sk: owner, body: { draft: draft({ artUrl: ART_TOO_SMALL }) } });
check('POST with a 200 px cover -> 400 { kind: art, reason: too-small }',
  badArt2.status === 400 && badArt2.body?.problems?.some((p) => p.kind === 'art' && p.reason === 'too-small'), show(badArt2));
const httpArt = await call('POST', PLAYLISTS, { sk: owner, body: { draft: draft({ artUrl: 'http://example.com/a.jpg' }) } });
check('POST with an http cover -> 400 art-not-https',
  httpArt.status === 400 && httpArt.body?.problems?.some((p) => p.kind === 'art-not-https'), show(httpArt));
const bareArt = await call('POST', PLAYLISTS, { sk: owner, body: { draft: draft({ artUrl: 'https://' }) } });
if (bareArt.status === 201) created.push(bareArt.body.id);
check('POST with a bare https:// cover -> 400 art-bad-link',
  bareArt.status === 400 && bareArt.body?.problems?.some((p) => p.kind === 'art-bad-link'), show(bareArt));
const longArt = await call('POST', PLAYLISTS, { sk: owner, body: { draft: draft({ artUrl: `https://example.com/${'a'.repeat(2048)}.jpg` }) } });
if (longArt.status === 201) created.push(longArt.body.id);
check('POST with a cover link over 2048 characters -> 400 art-bad-link',
  longArt.status === 400 && longArt.body?.problems?.some((p) => p.kind === 'art-bad-link'), show(longArt));

// ── a secret key in the title or description is refused, and not echoed ────
// A throwaway key made for this line: it belongs to nobody.
const NSEC = nsecEncode(newKey());
const nsecTitle = await call('POST', PLAYLISTS, { sk: owner, body: { draft: draft({ title: `my mix ${NSEC}` }) } });
if (nsecTitle.status === 201) created.push(nsecTitle.body.id);
check('POST with an nsec in the title -> 400 { kind: secret, field: title }',
  nsecTitle.status === 400 && nsecTitle.body?.problems?.some((p) => p.kind === 'secret' && p.field === 'title'), show(nsecTitle));
check('...and the answer does not carry the key', !JSON.stringify(nsecTitle.body ?? {}).includes(NSEC.slice(5, 20)), show(nsecTitle));
const nsecDesc = await call('POST', PLAYLISTS, { sk: owner, body: { draft: draft({ description: `songs I like. key=nostr:${NSEC.toUpperCase()}` }) } });
if (nsecDesc.status === 201) created.push(nsecDesc.body.id);
check('POST with an upper-case nostr:NSEC inside a word of the description -> 400 { kind: secret, field: description }',
  nsecDesc.status === 400 && nsecDesc.body?.problems?.some((p) => p.kind === 'secret' && p.field === 'description'), show(nsecDesc));
const nwcDesc = await call('POST', PLAYLISTS, {
  sk: owner, body: { draft: draft({ description: `nostr+walletconnect://${'ab'.repeat(32)}?relay=wss://r.example&secret=${'cd'.repeat(32)}` }) },
});
if (nwcDesc.status === 201) created.push(nwcDesc.body.id);
check('POST with a wallet connection string in the description -> 400 { kind: secret }',
  nwcDesc.status === 400 && nwcDesc.body?.problems?.some((p) => p.kind === 'secret' && p.field === 'description'), show(nwcDesc));
const npubTitle = await call('POST', PLAYLISTS, { sk: owner, body: { draft: draft({ title: npubEncode(ownerPub).slice(0, 60), songs: songs.slice(0, 9) }) } });
check('an npub in the title is not a secret (the draft is refused for its 9 songs only)',
  npubTitle.status === 400 && !npubTitle.body?.problems?.some((p) => p.kind === 'secret')
  && npubTitle.body?.problems?.some((p) => p.kind === 'too-few-songs'), show(npubTitle));

// ── the body cap fits 500 songs ─────────────────────────────────────────────
// 500 entries with 300-character item guids, one of them twice: the rules refuse the
// duplicate before Podcast Index is asked, which proves the body was read and parsed.
const big = Array.from({ length: 499 }, (_, i) => ({ feedGuid: songs[0].feedGuid, itemGuid: `e2e-big-${i}-${'x'.repeat(290)}` }));
big.push(big[0]);
const bigBody = { draft: draft({ songs: big }) };
const bigBytes = JSON.stringify(bigBody).length;
const bigRes = await call('POST', PLAYLISTS, { sk: owner, body: bigBody });
check(`a 500-song body of ${Math.round(bigBytes / 1024)} KB is read, not refused for its size (400 duplicate-song)`,
  bigBytes > 150 * 1024 && bigRes.status === 400 && bigRes.body?.problems?.some((p) => p.kind === 'duplicate-song'), show(bigRes).slice(0, 300));
const hugeRes = await call('POST', PLAYLISTS, { sk: owner, body: { draft: draft({ description: 'x'.repeat(300 * 1024) }) } });
check('a 300 KB body -> 400 payload too large', hugeRes.status === 400 && hugeRes.body?.error === 'payload too large', show(hugeRes).slice(0, 300));

// ── create, read, list ──────────────────────────────────────────────────────
// The first song carries a feedUrl the client made up: the public feed must carry the
// address Podcast Index holds for that feed, or none, never this one.
const FORGED = 'https://forged.e2e.invalid/not-the-artist.xml';
const forgedSongs = songs.map((s, i) => (i === 0 ? { ...s, feedUrl: FORGED } : s));
const post = await call('POST', PLAYLISTS, { sk: owner, body: { draft: draft({ title: 'fuck yeah', artUrl: ART_OK, songs: forgedSongs }) } });
const id = post.body?.id;
if (id) created.push(id);
check('POST 12 songs and a good cover -> 201 { id, feedUrl }',
  post.status === 201 && typeof id === 'string' && post.body?.feedUrl === `${APP}/feeds/playlists/${id}.xml`, show(post));
if (!id) { console.log('cannot go on without a playlist'); process.exit(1); }


const got = await call('GET', `${PLAYLISTS}/${id}`);
check('GET playlist -> title is masked', got.status === 200 && got.body?.playlist?.title === '**** yeah', show(got));
check('GET playlist -> 12 songs, art kept, owner set',
  got.body?.playlist?.songs?.length === 12 && got.body.playlist.artUrl === ART_OK && got.body.playlist.ownerPubkey === ownerPub);
check('the stored song 0 does not keep the client\'s made-up feedUrl', got.body?.playlist?.songs?.[0]?.feedUrl !== FORGED,
  JSON.stringify(got.body?.playlist?.songs?.[0]));
const list = await call('GET', PLAYLISTS);
const first = list.body?.playlists?.[0];
check('list -> the new id is first', first?.id === id, show(list));
check('list summary carries feedUrl, podcastGuid, npub, cover and count',
  first?.feedUrl === post.body.feedUrl && /^[0-9a-f-]{36}$/.test(first?.podcastGuid ?? '')
  && first?.ownerNpub === npubEncode(ownerPub) && /\.jpg\?v=\d+$/.test(first?.coverUrl ?? '') && first?.songCount === 12,
  JSON.stringify(first));
const mine = await call('GET', `${PLAYLISTS}?owner=${ownerPub}`);
check('list?owner -> exactly the new playlist', mine.body?.playlists?.length === 1 && mine.body.playlists[0].id === id, show(mine));
const missing = await call('GET', `${PLAYLISTS}/00000000-0000-4000-8000-000000000000`);
check('GET unknown id -> 404', missing.status === 404, show(missing));
const notUuid = await call('GET', `${PLAYLISTS}/not-a-uuid`);
check('GET a non-uuid id -> 404', notUuid.status === 404, show(notUuid));

// ── feed, cover, short-circuit, guid lookup, search lane ────────────────────
// One address per feed: a request that reaches this route on another host (beta, the
// bitch site) is sent to the feed origin for good, path and query kept.
for (const ext of ['xml', 'jpg?v=1']) {
  const r = await fetch(`${APP}/feeds/playlists/${id}.${ext}`, { redirect: 'manual', headers: { 'x-forwarded-host': 'beta.example.test', 'x-forwarded-proto': 'https' } });
  check(`feed .${ext} on another host -> 301 to the same path on the feed origin, no Cache-Control`,
    r.status === 301 && r.headers.get('location') === `${APP}/feeds/playlists/${id}.${ext}` && !r.headers.get('cache-control'),
    `${r.status} ${r.headers.get('location')} ${r.headers.get('cache-control')}`);
}
// Who keeps this answer? Readers and any cache but Vercel's must keep none: `max-age=0, must-revalidate`,
// no `s-maxage`, no CDN-Cache-Control. Vercel's CDN keeps a day's copy, TAGGED, because
// every write drops the tag before it announces itself (lib/community/feed-cdn.ts,
// docs/feeds.md "The CDN copy of a feed"). A local server has no CDN, so the headers are
// the only thing a test here can read: a copy without the tag could never be dropped.
const readerCacheOk = (h) => h.get('cache-control') === 'max-age=0, must-revalidate'
  && !/(^|[,\s])s-maxage=/i.test(h.get('cache-control') ?? '') && !h.has('cdn-cache-control');
const vercelCopyDroppable = (h) => /^max-age=\d+$/.test(h.get('vercel-cdn-cache-control') ?? '')
  && (h.get('vercel-cache-tag') ?? '').split(',').map((t) => t.trim()).includes('community-feeds');
// The checks can fail: the header the feeds sent before 2026-11-19 (60 s shared, no tag) fails both.
{
  const old = new Headers({ 'cache-control': 'public, max-age=60, s-maxage=60, stale-while-revalidate=600' });
  check('the old feed header fails both checks (shared for readers, and no tag to drop)',
    !readerCacheOk(old) && !vercelCopyDroppable(old));
}
const feedRes = await fetch(`${APP}/feeds/playlists/${id}.xml`);
const feedXml = await feedRes.text();
check('GET feed .xml -> 200 rss+xml, max-age=0 for readers, and only a TAGGED Vercel copy (a write drops it)',
  feedRes.status === 200 && /^application\/rss\+xml; charset=utf-8$/i.test(feedRes.headers.get('content-type') ?? '')
  && readerCacheOk(feedRes.headers) && vercelCopyDroppable(feedRes.headers),
  `${feedRes.status} ${feedRes.headers.get('content-type')} ${feedRes.headers.get('cache-control')} ${feedRes.headers.get('vercel-cdn-cache-control')} ${feedRes.headers.get('vercel-cache-tag')}`);
{
  // The drop every write calls on the feed origin: no input, no answer body. A local server
  // has no CDN, so 204 here proves the route answers; on Vercel it also drops the tag.
  const drop = await fetch(`${APP}/api/community-feeds/drop`, { method: 'POST', headers: { 'x-real-ip': nextIp() } });
  check('POST /api/community-feeds/drop -> 204, no-store', drop.status === 204 && drop.headers.get('cache-control') === 'no-store',
    `${drop.status} ${drop.headers.get('cache-control')}`);
}
check('feed has 12 song remoteItems, the owner npub and medium musicL',
  (feedXml.match(/<podcast:remoteItem [^>]*itemGuid=/g) ?? []).length === 12 && feedXml.includes(npubEncode(ownerPub))
  && feedXml.includes('<podcast:medium>musicL'), feedXml.slice(0, 300));
check('the feed names where it was made: <generator>Boost Me Buddy (https://www.boostmebuddy.com)</generator>',
  feedXml.includes('<generator>Boost Me Buddy (https://www.boostmebuddy.com)</generator>'), (feedXml.match(/<generator>[^<]*<\/generator>/) ?? ['none'])[0]);
check('the client\'s made-up feedUrl is NOT in the public feed', !feedXml.includes('forged.e2e.invalid'),
  (feedXml.match(/<podcast:remoteItem [^>]*itemGuid=[^>]*>/) ?? [''])[0]);
{
  // What Podcast Index holds for song 0's feed, read the way the app reads it.
  const pi = await call('GET', `/api/by-guid?guid=${encodeURIComponent(songs[0].feedGuid)}`);
  const piUrl = pi.body?.podcast?.url;
  // The first SONG: the channel's first remoteItem is the <podcast:publisher> back-link.
  const item0 = (feedXml.match(/<podcast:remoteItem [^>]*itemGuid=[^>]*>/) ?? [''])[0];
  check('song 0\'s remoteItem carries Podcast Index\'s feedUrl for its feed (or none when PI has none)',
    piUrl ? item0.includes(`feedUrl="${piUrl.replace(/&/g, '&amp;')}"`) : !item0.includes('feedUrl='), `${item0} / PI: ${piUrl}`);
}
check('the feed\'s podcast:guid is the stored one', feedXml.includes(`<podcast:guid>${got.body?.playlist?.podcastGuid}</podcast:guid>`),
  (feedXml.match(/<podcast:guid>[^<]*<\/podcast:guid>/) ?? [''])[0]);

// ── the maker's publisher feed ──────────────────────────────────────────────
// /feeds/publishers/<npub>.xml lists every playlist of the maker, and each playlist names
// it back in <podcast:publisher>: the spec trusts the link only both ways.
const pubUrl = `${APP}/feeds/publishers/${npubEncode(ownerPub)}.xml`;
const pubRes = await fetch(pubUrl);
const pubXml = await pubRes.text();
const pubGuid = (pubXml.match(/<podcast:guid>([^<]+)<\/podcast:guid>/) ?? [])[1] ?? '';
const pubItems = pubXml.match(/<podcast:remoteItem [^>]*\/>/g) ?? [];
check('publisher feed -> 200 rss+xml, medium publisher, a guid, max-age=0 for readers and only a tagged Vercel copy',
  pubRes.status === 200 && /^application\/rss\+xml; charset=utf-8$/i.test(pubRes.headers.get('content-type') ?? '')
  && pubXml.includes('<podcast:medium>publisher</podcast:medium>') && /^[0-9a-f-]{36}$/.test(pubGuid)
  && readerCacheOk(pubRes.headers) && vercelCopyDroppable(pubRes.headers),
  `${pubRes.status} ${pubRes.headers.get('cache-control')} ${pubXml.slice(0, 300)}`);
check('publisher feed lists the owner\'s one playlist, medium="musicL", with its guid and feed URL',
  pubItems.length === 1 && pubItems[0].includes('medium="musicL"') && pubItems[0].includes('rel="curator"')
  && pubItems[0].includes(`feedGuid="${got.body?.playlist?.podcastGuid}"`) && pubItems[0].includes(`feedUrl="${post.body.feedUrl}"`),
  pubItems.join(' '));
{
  const back = (feedXml.match(/<podcast:publisher>[\s\S]*?<\/podcast:publisher>/) ?? [''])[0];
  check('the playlist feed names that publisher feed back (guid and URL)',
    back.includes('medium="publisher"') && back.includes('rel="curator"') && back.includes(`feedGuid="${pubGuid}"`) && back.includes(`feedUrl="${pubUrl}"`), back);
}
{
  const r = await fetch(pubUrl, { redirect: 'manual', headers: { 'x-forwarded-host': 'beta.example.test', 'x-forwarded-proto': 'https' } });
  check('publisher feed on another host -> 301 to the same path on the feed origin, no Cache-Control',
    r.status === 301 && r.headers.get('location') === pubUrl && !r.headers.get('cache-control'), `${r.status} ${r.headers.get('location')}`);
}
for (const [label, file] of [
  ['a key with no playlist', npubEncode(getPublicKey(newKey()))],
  ['the hex key', ownerPub],
  ['an upper-case npub', npubEncode(ownerPub).toUpperCase()],
  ['a bad checksum', npubEncode(ownerPub).slice(0, -1) + (npubEncode(ownerPub).endsWith('q') ? 'p' : 'q')],
  ['junk', 'npub1nope'],
]) {
  const r = await fetch(`${APP}/feeds/publishers/${file}.xml`);
  check(`publisher feed for ${label} -> 404, no Cache-Control`, r.status === 404 && !r.headers.get('cache-control'), String(r.status));
}

const coverRes = await fetch(`${APP}/feeds/playlists/${id}.jpg`);
const coverBuf = Buffer.from(await coverRes.arrayBuffer());
// JPEG size: the first SOF marker holds height then width.
const nopeCC = (r) => r.headers.get('cache-control');
const jpegSize = (b) => {
  for (let i = 2; i + 9 < b.length;) {
    if (b[i] !== 0xff) { i++; continue; }
    const m = b[i + 1];
    if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return [b.readUInt16BE(i + 7), b.readUInt16BE(i + 5)];
    i += 2 + b.readUInt16BE(i + 2);
  }
  return null;
};
const dims = jpegSize(coverBuf);
// The cover version, as lib/curated-playlists.ts `coverVersion` makes it (this script imports nothing from the app).
const coverVersionOf = (updatedAt) => Math.floor(Date.parse(updatedAt) / 1000);
check('cover of the playlist with a valid art link -> x-cover-source: art', coverRes.headers.get('x-cover-source') === 'art', coverRes.headers.get('x-cover-source'));
// The current cover address, as the listing names it. Any other query is redirected to it,
// temporarily (the version moves with every edit), with no Cache-Control.
const currentCover = first?.coverUrl ?? '';
for (const [label, q] of [['a stale ?v=', '?v=1'], ['no query', ''], ['?v=<current> plus junk', `${new URL(currentCover || APP).search}&x=1`]]) {
  const r = await fetch(`${APP}/feeds/playlists/${id}.jpg${q}`, { redirect: 'manual' });
  check(`cover with ${label} -> 307 to the current ?v= address, no Cache-Control`,
    r.status === 307 && r.headers.get('location') === currentCover && !r.headers.get('cache-control'),
    `${r.status} ${r.headers.get('location')} ${r.headers.get('cache-control')}`);
}
const atCurrent = await fetch(currentCover, { redirect: 'manual' });
check('cover at the current ?v= -> 200 (no redirect)', atCurrent.status === 200, String(atCurrent.status));
await atCurrent.arrayBuffer().catch(() => {});
check('404 feed answer carries no Cache-Control', !nopeCC(await fetch(`${APP}/feeds/playlists/nope.xml`)));
check('GET cover .jpg -> 200 image/jpeg, 1400 x 1400',
  coverRes.status === 200 && coverRes.headers.get('content-type') === 'image/jpeg' && dims?.[0] === 1400 && dims?.[1] === 1400, `${coverRes.status} ${dims}`);
check('the cover is shared-cached for an hour, not a day (a deleted cover must not stay)',
  /(^|, )s-maxage=3600(,|$)/.test(coverRes.headers.get('cache-control') ?? ''), coverRes.headers.get('cache-control'));
const nope = await fetch(`${APP}/feeds/playlists/nope.xml`);
check('GET feed with a bad name -> 404', nope.status === 404, String(nope.status));
const unknownXml = await fetch(`${APP}/feeds/playlists/00000000-0000-4000-8000-000000000000.xml`);
check('GET feed for an unknown uuid -> 404', unknownXml.status === 404, String(unknownXml.status));

const viaPlaylist = await call('GET', `/api/playlist?url=${encodeURIComponent(post.body.feedUrl)}&limit=100`);
check('/api/playlist?url=<feedUrl> answers the 12 songs in order, from the store',
  viaPlaylist.status === 200 && viaPlaylist.body?.total === 12
  && viaPlaylist.body.episodes?.length === 12
  && viaPlaylist.body.episodes.every((e, i) => e.guid === songs[i].itemGuid && e.podcastGuid === songs[i].feedGuid)
  && viaPlaylist.body.podcast?.medium === 'musicL', show(viaPlaylist).slice(0, 300));
check('/api/playlist for a stored playlist is cached 30 s, not the remote-playlist 300 s (an edit shows soon)',
  /(^|, )s-maxage=30(,|$)/.test(viaPlaylist.headers.get('cache-control') ?? ''), viaPlaylist.headers.get('cache-control'));
check('...and the browser keeps it too (max-age), or /playlists re-asks on every visit and meets the rate limit',
  /(^|, )max-age=30(,|$)/.test(viaPlaylist.headers.get('cache-control') ?? ''), viaPlaylist.headers.get('cache-control'));

const g = got.body.playlist;
const byGuid = await call('GET', `/api/by-guid?guid=${g.podcastGuid}`);
check('/api/by-guid answers the playlist for its podcastGuid',
  byGuid.status === 200 && byGuid.body?.podcast?.podcastGuid === g.podcastGuid
  && byGuid.body.podcast.medium === 'musicL' && byGuid.body.podcast.url === post.body.feedUrl, show(byGuid).slice(0, 300));
const searched = await call('GET', `/api/search?q=${encodeURIComponent('yeah')}&type=playlist`);
check('/api/search?type=playlist finds it by title',
  searched.status === 200 && JSON.stringify(searched.body).includes(g.podcastGuid), show(searched).slice(0, 300));

// ── edit ────────────────────────────────────────────────────────────────────
const v1 = got.body.playlist.updatedAt;
const byOther = await call('PUT', `${PLAYLISTS}/${id}`, { sk: other, body: { draft: draft({ title: 'hijack' }), expectedUpdatedAt: v1 } });
check('PUT by a second key -> 403', byOther.status === 403, show(byOther));
// Song 1 is already stored: an edit may not swap its feedUrl for a made-up one either.
const storedFeedUrl1 = got.body?.playlist?.songs?.[1]?.feedUrl;
const put1 = await call('PUT', `${PLAYLISTS}/${id}`, {
  sk: owner, body: { draft: draft({ title: 'second', songs: songs.map((s, i) => (i === 1 ? { ...s, feedUrl: FORGED } : s)) }), expectedUpdatedAt: v1 },
});
check('PUT by the owner with a fresh expectedUpdatedAt -> 200',
  put1.status === 200 && put1.body?.playlist?.title === 'second' && put1.body.playlist.updatedAt !== v1, show(put1));
check('a PUT keeps a stored song\'s feedUrl, not the client\'s made-up one',
  put1.body?.playlist?.songs?.[1]?.feedUrl === storedFeedUrl1, JSON.stringify(put1.body?.playlist?.songs?.[1]));
{
  // The SAVE is what a podping and a Podcast Index ping announce, so the feed read right
  // after it must be the new one. (Locally this is a read of the row; behind Vercel's CDN
  // it is true because the SAVE dropped the tagged copy before it answered, which the
  // header checks above and the server's `[community-feed] CDN copy dropped` line show.)
  const r = await fetch(`${APP}/feeds/playlists/${id}.xml`);
  const t = ((await r.text()).match(/<title>([^<]*)<\/title>/) ?? [])[1];
  check('the feed read right after the SAVE is the saved one (<title>second</title>), readers max-age=0, copy tagged',
    r.status === 200 && t === 'second' && readerCacheOk(r.headers) && vercelCopyDroppable(r.headers),
    `${r.status} ${t} ${r.headers.get('cache-control')}`);
}
const nsecPut = await call('PUT', `${PLAYLISTS}/${id}`, {
  sk: owner, body: { draft: draft({ title: 'second', description: `paste: ${NSEC}` }), expectedUpdatedAt: put1.body?.playlist?.updatedAt },
});
check('PUT with an nsec in the description -> 400 { kind: secret }, nothing saved',
  nsecPut.status === 400 && nsecPut.body?.problems?.some((p) => p.kind === 'secret' && p.field === 'description'), show(nsecPut));
// A RED run (old code) saves it: put the version back so the rest of the edit half still runs.
if (nsecPut.status === 200) put1.body.playlist.updatedAt = nsecPut.body.playlist.updatedAt;
const put2 = await call('PUT', `${PLAYLISTS}/${id}`, { sk: owner, body: { draft: draft({ title: 'third' }), expectedUpdatedAt: v1 } });
check('PUT with the old expectedUpdatedAt -> 409 changed elsewhere',
  put2.status === 409 && put2.body?.error === 'changed elsewhere', show(put2));
const put3 = await call('PUT', `${PLAYLISTS}/${id}`, { sk: owner, body: { draft: draft({ title: 'third' }), expectedUpdatedAt: put1.body.playlist.updatedAt } });
check('PUT with a fresh one -> 200', put3.status === 200 && put3.body?.playlist?.title === 'third', show(put3));
const noExpected = await call('PUT', `${PLAYLISTS}/${id}`, { sk: owner, body: { draft: draft() } });
check('PUT without expectedUpdatedAt -> 400', noExpected.status === 400, show(noExpected));

// ── admin and bans ──────────────────────────────────────────────────────────
const adminGetNon = await call('GET', `${PLAYLISTS}/admin`, { sk: other });
check('non-admin admin GET -> 403', adminGetNon.status === 403, show(adminGetNon));
const adminGetNone = await call('GET', `${PLAYLISTS}/admin`);
check('unsigned admin GET -> 401', adminGetNone.status === 401, show(adminGetNone));
const adminPostNon = await call('POST', `${PLAYLISTS}/admin`, { sk: other, body: { action: 'ban', pubkey: ownerPub } });
check('non-admin admin POST -> 403', adminPostNon.status === 403, show(adminPostNon));
const adminGet = await call('GET', `${PLAYLISTS}/admin`, { sk: ADMIN_SK });
check('admin GET -> 200 with playlists and bans',
  adminGet.status === 200 && Array.isArray(adminGet.body?.playlists) && Array.isArray(adminGet.body?.bans)
  && adminGet.body.playlists.some((p) => p.id === id), show(adminGet));
const ban = await call('POST', `${PLAYLISTS}/admin`, { sk: ADMIN_SK, body: { action: 'ban', pubkey: ownerPub } });
check('admin ban -> 200', ban.status === 200 && ban.body?.ok === true, show(ban));
const bans = await call('GET', `${PLAYLISTS}/admin`, { sk: ADMIN_SK });
check('admin GET lists the ban', bans.body?.bans?.some((b) => b.pubkey === ownerPub), show(bans));
const putBanned = await call('PUT', `${PLAYLISTS}/${id}`, { sk: owner, body: { draft: draft(), expectedUpdatedAt: put3.body.playlist.updatedAt } });
check('banned owner PUT -> 403', putBanned.status === 403, show(putBanned));
const postBanned = await call('POST', `${PLAYLISTS}`, { sk: owner, body: { draft: draft() } });
check('banned owner POST -> 403 with the account message',
  postBanned.status === 403 && postBanned.body?.error === 'This account cannot publish playlists.', show(postBanned));
const unban = await call('POST', `${PLAYLISTS}/admin`, { sk: ADMIN_SK, body: { action: 'unban', pubkey: ownerPub } });
check('admin unban -> 200', unban.status === 200 && unban.body?.ok === true, show(unban));
const putAfter = await call('PUT', `${PLAYLISTS}/${id}`, { sk: owner, body: { draft: draft({ title: 'fourth' }), expectedUpdatedAt: put3.body.playlist.updatedAt } });
check('owner PUT after unban -> 200', putAfter.status === 200, show(putAfter));

// A token made for one method must not work for another.
const putToken = await getToken(`${APP}${PLAYLISTS}/${id}`, 'PUT', (e) => finalizeEvent(e, owner), true);
const wrongMethod = await call('DELETE', `${PLAYLISTS}/${id}`, { headers: { authorization: putToken } });
check('a token signed for PUT sent as DELETE -> 401', wrongMethod.status === 401, show(wrongMethod));
const stillThere = await call('GET', `${PLAYLISTS}/${id}`);
check('and the playlist is still there', stillThere.status === 200, show(stillThere));

const badExpected = await call('PUT', `${PLAYLISTS}/${id}`, { sk: owner, body: { draft: draft(), expectedUpdatedAt: 'not a date' } });
check('PUT with an unparseable expectedUpdatedAt -> 400 bad expectedUpdatedAt',
  badExpected.status === 400 && badExpected.body?.error === 'bad expectedUpdatedAt', show(badExpected));

// An unchanged cover link is not fetched again; the song list is checked only for new songs.
const keepArt = await call('GET', `${PLAYLISTS}/${id}`);
const withArt = await call('PUT', `${PLAYLISTS}/${id}`, {
  sk: owner, body: { draft: draft({ artUrl: ART_OK, title: 'with art' }), expectedUpdatedAt: keepArt.body.playlist.updatedAt },
});
check('PUT setting the cover -> 200', withArt.status === 200 && withArt.body?.playlist?.artUrl === ART_OK, show(withArt));
const sameArt = await call('PUT', `${PLAYLISTS}/${id}`, {
  sk: owner, body: { draft: draft({ artUrl: ART_OK, title: 'same art' }), expectedUpdatedAt: withArt.body.playlist.updatedAt },
});
check('PUT keeping the same cover -> 200', sameArt.status === 200, show(sameArt));
const squareless = await call('PUT', `${PLAYLISTS}/${id}`, {
  sk: owner, body: { draft: draft({ artUrl: ART_NOT_SQUARE, title: 'not square' }), expectedUpdatedAt: sameArt.body.playlist.updatedAt },
});
check('PUT with a cover that is not square (1476 x 1472) -> 200', squareless.status === 200 && squareless.body?.playlist?.artUrl === ART_NOT_SQUARE, show(squareless));
{
  const x = await (await fetch(`${APP}/feeds/playlists/${id}.xml`)).text();
  const esc = ART_NOT_SQUARE.replace(/&/g, '&amp;');
  check('the feed names that link itself as itunes:image and image url', x.includes(`<itunes:image href="${esc}"/>`) && x.includes(`<url>${esc}</url>`),
    (x.match(/<itunes:image [^>]*>/) ?? [''])[0]);
  const c = await fetch(`${APP}/feeds/playlists/${id}.jpg?v=${coverVersionOf(squareless.body.playlist.updatedAt)}`);
  const d = jpegSize(Buffer.from(await c.arrayBuffer()));
  check('our own cover of it is still a 1400 x 1400 crop (x-cover-source: art)',
    c.status === 200 && c.headers.get('x-cover-source') === 'art' && d?.[0] === 1400 && d?.[1] === 1400, `${c.status} ${c.headers.get('x-cover-source')} ${d}`);
}
const newSong = await call('PUT', `${PLAYLISTS}/${id}`, {
  sk: owner,
  body: { draft: draft({ songs: [...songs, { feedGuid: songs[0].feedGuid, itemGuid: `made-up-${Date.now()}` }] }), expectedUpdatedAt: squareless.body.playlist.updatedAt },
});
check('PUT adding a made-up song -> 400 song-not-found',
  newSong.status === 400 && newSong.body?.problems?.some((p) => p.kind === 'song-not-found'), show(newSong));

// ── a second playlist: admin delete and ban + deleteAll ─────────────────────
const p2 = await call('POST', PLAYLISTS, { sk: other, body: { draft: draft({ title: 'other one' }) } });
if (p2.body?.id) created.push(p2.body.id);
check('second key POST -> 201', p2.status === 201, show(p2));
const gridRes = await fetch(`${APP}/feeds/playlists/${p2.body?.id}.jpg`);
const gridDims = jpegSize(Buffer.from(await gridRes.arrayBuffer()));
check('cover of a playlist with no art link (song grid) -> x-cover-source: grid', gridRes.headers.get('x-cover-source') === 'grid', gridRes.headers.get('x-cover-source'));
check('cover of a playlist with no art link (song grid) -> 200 JPEG 1400 x 1400',
  gridRes.status === 200 && gridRes.headers.get('content-type') === 'image/jpeg' && gridDims?.[0] === 1400 && gridDims?.[1] === 1400,
  `${gridRes.status} ${gridDims}`);
const adminDel = await call('POST', `${PLAYLISTS}/admin`, { sk: ADMIN_SK, body: { action: 'delete', id: p2.body?.id } });
check('admin delete by id -> 200 { ok, deleted: 1 }', adminDel.status === 200 && adminDel.body?.deleted === 1, show(adminDel));
const p2gone = await call('GET', `${PLAYLISTS}/${p2.body?.id}`);
check('admin-deleted playlist -> 410', p2gone.status === 410, show(p2gone));
const p3 = await call('POST', PLAYLISTS, { sk: other, body: { draft: draft({ title: 'other two' }) } });
if (p3.body?.id) created.push(p3.body.id);
const banAll = await call('POST', `${PLAYLISTS}/admin`, { sk: ADMIN_SK, body: { action: 'ban', pubkey: getPublicKey(other), deleteAll: true } });
check('admin ban with deleteAll -> 200, deleted 1', banAll.status === 200 && banAll.body?.deleted === 1, show(banAll));
await call('POST', `${PLAYLISTS}/admin`, { sk: ADMIN_SK, body: { action: 'unban', pubkey: getPublicKey(other) } });
const badAction = await call('POST', `${PLAYLISTS}/admin`, { sk: ADMIN_SK, body: { action: 'nope' } });
check('admin POST with an unknown action -> 400', badAction.status === 400, show(badAction));

// ── admin delete through DELETE /[id] ──
const p4 = await call('POST', PLAYLISTS, { sk: other, body: { draft: draft({ title: 'admin will delete' }) } });
if (p4.body?.id) created.push(p4.body.id);
const nonAdminDel = await call('DELETE', `${PLAYLISTS}/${p4.body?.id}`, { sk: newKey() });
check('DELETE by a stranger who is not an admin -> 403', nonAdminDel.status === 403, show(nonAdminDel));
const adminDel2 = await call('DELETE', `${PLAYLISTS}/${p4.body?.id}`, { sk: ADMIN_SK });
check('DELETE by an admin of another listener\'s playlist -> 200', adminDel2.status === 200 && adminDel2.body?.deleted === true, show(adminDel2));
const p4gone = await call('GET', `${PLAYLISTS}/${p4.body?.id}`);
check('and that playlist -> 410', p4gone.status === 410, show(p4gone));

// ── delete ──────────────────────────────────────────────────────────────────
const delOther = await call('DELETE', `${PLAYLISTS}/${id}`, { sk: other });
check('DELETE by a non-owner -> 403', delOther.status === 403, show(delOther));
const del = await call('DELETE', `${PLAYLISTS}/${id}`, { sk: owner });
check('owner DELETE -> 200 { deleted: true }', del.status === 200 && del.body?.deleted === true, show(del));
const feedGone = await fetch(`${APP}/feeds/playlists/${id}.xml`);
check('feed .xml after delete -> 410 with no Cache-Control', feedGone.status === 410 && !feedGone.headers.get('cache-control'), String(feedGone.status));
const coverGone = await fetch(`${APP}/feeds/playlists/${id}.jpg`);
check('cover .jpg after delete -> 410', coverGone.status === 410, String(coverGone.status));
const viaGone = await call('GET', `/api/playlist?url=${encodeURIComponent(post.body.feedUrl)}`);
check('/api/playlist?url=<feedUrl> after delete -> 404', viaGone.status === 404, show(viaGone));
const after = await call('GET', `${PLAYLISTS}/${id}`);
check('GET after delete -> 410', after.status === 410, show(after));
const listAfter = await call('GET', `${PLAYLISTS}?owner=${ownerPub}`);
check('list no longer has it', !listAfter.body?.playlists?.some((p) => p.id === id), show(listAfter));
const putGone = await call('PUT', `${PLAYLISTS}/${id}`, { sk: owner, body: { draft: draft(), expectedUpdatedAt: v1 } });
check('PUT on a deleted playlist -> 410', putGone.status === 410, show(putGone));

// ---- the ZAP tile's stored hint (maker_ln) ---------------------------------------
// `makerLn` rides beside the draft; the hint route answers { owner, zappable }, never
// the address. MAKER_LN_COLUMN=absent runs against a database WITHOUT the column (the
// schema before it): every write must still succeed, and the hint says null (unknown).
// Its own playlists, made and deleted here, so the checks above see none of them.
{
  const NO_COLUMN = process.env.MAKER_LN_COLUMN === 'absent';
  const want = (v) => (NO_COLUMN ? null : v);
  const p2 = await call('POST', PLAYLISTS, { sk: owner, body: { draft: draft({ title: 'e2e zap hint' }) } });
  const id2 = p2.body?.id;
  if (id2) created.push(id2);
  check('POST with no makerLn -> 201', p2.status === 201, show(p2));
  const read = async () => (await call('GET', `${PLAYLISTS}/${id2}`)).body?.playlist;
  const g = (await read())?.podcastGuid;
  const hint = () => call('GET', `${PLAYLISTS}/maker-hint?guid=${g}`);
  let h = await hint();
  check(`...maker-hint -> owner, zappable ${want(false)}`,
    h.status === 200 && h.body?.owner === ownerPub && h.body?.zappable === want(false), show(h));
  const put = async (extra) => call('PUT', `${PLAYLISTS}/${id2}`, { sk: owner, body: { draft: draft({ title: 'e2e zap hint' }), expectedUpdatedAt: (await read())?.updatedAt, ...extra } });
  let r = await put({ makerLn: '  E2E-Maker@Example.com ' });
  check('PUT with a makerLn -> 200', r.status === 200, show(r));
  h = await hint();
  check(`...maker-hint zappable ${want(true)}, and no address in the answer`, h.body?.zappable === want(true) && !JSON.stringify(h.body).includes('example.com'), show(h));
  r = await put({});
  check('PUT with no makerLn -> 200, and the hint is left as it was', r.status === 200 && (await hint()).body?.zappable === want(true), show(r));
  r = await put({ makerLn: nsecEncode(randomBytes(32)) });
  check('PUT with a secret key as makerLn -> 200, nothing stored', r.status === 200 && (await hint()).body?.zappable === want(false), show(r));
  await put({ makerLn: 'again@example.com' });
  r = await put({ makerLn: null });
  check('PUT with makerLn null -> 200, the hint is cleared', r.status === 200 && (await hint()).body?.zappable === want(false), show(r));
  const p3 = await call('POST', PLAYLISTS, { sk: owner, body: { draft: draft({ title: 'e2e zap hint 2' }), makerLn: 'maker@example.com' } });
  if (p3.body?.id) created.push(p3.body.id);
  check('POST with a makerLn -> 201', p3.status === 201, show(p3));
  const g3 = (await call('GET', `${PLAYLISTS}/${p3.body?.id}`)).body?.playlist?.podcastGuid;
  const h3 = await call('GET', `${PLAYLISTS}/maker-hint?guid=${g3}`);
  check(`...its maker-hint zappable ${want(true)}`, h3.status === 200 && h3.body?.zappable === want(true), show(h3));
  const bad = await call('GET', `${PLAYLISTS}/maker-hint?guid=not-a-guid`);
  check('maker-hint with a bad guid -> 400', bad.status === 400, show(bad));
  const none = await call('GET', `${PLAYLISTS}/maker-hint?guid=${crypto.randomUUID()}`);
  check('maker-hint for no playlist -> 404', none.status === 404, show(none));
}

// Anything still live (after a failed run) is removed with its owner's key.
for (const pid of created) {
  for (const sk of [owner, other]) await call('DELETE', `${PLAYLISTS}/${pid}`, { sk });
}
{
  // The owner has no live playlist left, so the owner has no publisher feed.
  const r = await fetch(`${APP}/feeds/publishers/${npubEncode(ownerPub)}.xml`);
  check('publisher feed after the owner\'s last playlist is deleted -> 404', r.status === 404, String(r.status));
}
console.log(`${count - fails}/${count} passed`);
process.exit(fails ? 1 : 0);
