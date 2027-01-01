// The playlist COLLECTOR (lib/community/collect.ts; docs/feeds.md, "Collected
// playlists"), each source against a local stub, and the Found tab of /admin.
//
// TWO PARTS.
//
// 1. Wiring, in this process (`--wiring` runs only this part; no app needed). The
//    SHIPPING lib/community/collect.ts through scripts/e2e-resolve-hook.mjs, with
//    `fetch` stubbed: `safeFetch` still resolves each host (example.com, .org, .net),
//    so this part sends DNS lookups only, no HTTP request. A local relay holds the
//    pointers; the LOCAL Postgres holds one stored playlist (a GUID claim) and the admin
//    words. It pins: an app list (OPML and publisher forms) adds its musicL feeds; a
//    podcast feed, a 410, a loopback address, an http redirect and an http URL do not
//    show; a curated or own feed is never read; a feed that claims a stored GUID is
//    refused, also in capitals; the maker's pointer shows and a stranger's pointer to the same feed does
//    not take its place; a pointer from a key the feed does not name is refused; a
//    deleted pointer, a songs event, a pointer with created_at 1e13 and a podping row
//    stamped in year 10000 do not show (and cost only themselves); two outside feeds that claim one GUID
//    both wait, and a yes picks one; a podping find waits for a yes, a yes shows it at
//    once, a no hides any source; a hidden find that no source names stays listed so its
//    HIDE can come off; every viewer request names itself; with every switch off, nothing
//    is asked. The DEGRADED paths: a dead relay and a viewer that answers 500 make the
//    run degraded, and a child process on a dead database (`--db-down`) shows nothing:
//    the GUID lookup fails closed and the seam answers empty and degraded, and the trust
//    rule alone (lib/playlist-trust.ts) answers unreadable for a feed it would trust.
//    A MAKER TAKES A PLAYLIST BACK (`makerDeletes`): two relays that can go silent, throwaway
//    keys. Only a delete by the approved pointer's own key ends a yes, it is saved, and the
//    playlist waits for a new yes when it is announced again, unless its site is allowed; never an official one. This part
//    drops the three pointer columns of the LOCAL table, to prove that the next yes adds them.
//
// 2. The app (default run): the Found tab and its route, against a podping viewer STUB
//    on 127.0.0.1 (the viewer is operator config, read with a plain fetch). The stub
//    names one REAL musicL feed (the first playlist of ChadF's publisher feed, read with
//    GETs only), one real podcast feed and two private addresses. Admin key: a throwaway
//    key derived from a fixed text (`--admin-npub` prints its npub). Server:
//      COMMUNITY_DB_URL=postgres://postgres@127.0.0.1:54339/postgres \
//      ADMIN_NPUBS=$(node scripts/e2e-collect.mjs --admin-npub) COMMUNITY_COLLECT_PODPING=on \
//      PODPING_VIEWER_URL=http://127.0.0.1:3152 NEXT_PUBLIC_COMMUNITY_PLAYLISTS=on \
//      NEXT_PUBLIC_COMMUNITY_FEED_ORIGIN=http://localhost:3141 npx next dev -p 3141
//      APP_URL=http://localhost:3141 COMMUNITY_DB_URL=<same> npm run e2e:collect
//    It pins, at 1280 x 800 and 390 x 844 `mobile: true`: the real musicL feed waits
//    for you; the podcast feed and the private addresses are not listed; SHOW shows it,
//    HIDE hides it, SHOW again shows it; a word on a feed not on the list is a 404, an
//    unsigned one a 401, a non-admin a 403 and "not an admin" on the tab; no sideways
//    scroll, and SHOW / HIDE are at least 24 x 24.
//   --off: a server with no COMMUNITY_COLLECT_* switch: the route is 404, and the server
//    HTML of /admin names the other tabs and not Found.
//   --beta: a server with NEXT_PUBLIC_BETA=1 and no switch: the tab is there at both
//    sizes, says the search is off, lists no new find, and the stub viewer is never
//    asked (give the server PODPING_VIEWER_URL, so a source that ran would reach it).
//   --sites: a server with COMMUNITY_COLLECT_LISTS=on and no other switch: the lists of the
//    other sites, with rows written as if each site was read just now, so none is asked.
//
// NOTHING reaches a public relay, and no podping goes anywhere: the viewer is a stub.

import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { register } from 'node:module';
import { finalizeEvent, generateSecretKey, getPublicKey, nip19 } from 'nostr-tools';
import { getToken } from 'nostr-tools/nip98';
import { createRelay } from './local-relay.mjs';
import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { localAppUrl, localDbUrl } from './local-target.mjs';
import { LOCAL_SOCKETS } from './local-sockets.mjs';
import { BRAND } from '../lib/brand.ts';
import { WHATS_NEW } from '../lib/whats-new.ts';

// The shipping collector's imports are extensionless.
register('./e2e-resolve-hook.mjs', import.meta.url);

/** The admin key: a throwaway, derived from a fixed text, so the server can name it before the run. */
const ADMIN_SK = createHash('sha256').update('boostmebitch e2e:collect admin, a test key').digest();
const ADMIN_PK = getPublicKey(ADMIN_SK);
if (process.argv.includes('--admin-npub')) {
  console.log(nip19.npubEncode(ADMIN_PK));
  process.exit(0);
}

const WIRING = process.argv.includes('--wiring');
const OFF = process.argv.includes('--off');
const BETA = process.argv.includes('--beta');
const SITES = process.argv.includes('--sites');
// Every part but --off writes the words and the sites: the local database only, before anything else.
if (!OFF && !localDbUrl()) { console.error('e2e:collect needs COMMUNITY_DB_URL (the local Postgres)'); await exit(2); }
const t = checker();
// Fixed: the server gets it in PODPING_VIEWER_URL (browser-tests-map.mjs).
const VIEWER_PORT = 3152;

// ---- 1. the wiring -------------------------------------------------------------------

const rss = ({ guid, medium = 'musicL', keys = [] }) => `<?xml version="1.0"?><rss version="2.0" xmlns:podcast="https://podcastindex.org/namespace/1.0"><channel><title>t</title>${guid ? `<podcast:guid>${guid}</podcast:guid>` : ''}<podcast:medium>${medium}</podcast:medium>${keys.map((k) => `<podcast:txt purpose="npub">${nip19.npubEncode(k)}</podcast:txt>`).join('')}<podcast:remoteItem feedGuid="e2e-song-feed" itemGuid="e2e-song"/></channel></rss>`;

/** ChadF's publisher feed, as a check reads it: what this app lists already. */
const OUR_LIST = 'https://raw.githubusercontent.com/ChadFarrow/chadf-musicl-playlists/refs/heads/main/docs/chadf-musicl-publisher.xml';
const ourList = (...own) => `<rss version="2.0" xmlns:podcast="https://podcastindex.org/namespace/1.0"><channel>${own.map((o) => `<podcast:remoteItem medium="musicL" feedGuid="${o.guid}" feedUrl="${o.url}"/>`).join('')}<podcast:remoteItem feedGuid="e2e-song-feed" itemGuid="e2e-song"/></channel></rss>`;
const OURS = { url: 'https://example.com/e2e/ours.xml', guid: 'e2e-collect-ours' };

/** A check of `lists` as if no site was ever read: what /admin does, so that a scan has their finds. */
async function checkAfresh(lists) {
  const { checkLists } = await import('../lib/community/collect-lists.ts');
  const { communityPool } = await import('../lib/community/store.ts');
  await communityPool().query('drop table if exists playlist_collect_lists');
  if (!(await checkLists(lists.map((l) => ({ form: 'feed', ...l })), { pressed: true, approved: new Set() }))) throw new Error('the check asked no site');
}

async function wiring() {
  const collect = await import('../lib/community/collect.ts');
  const decisions = await import('../lib/community/collect-decisions.ts');
  const store = await import('../lib/community/store.ts');
  const rules = await import('../lib/community/collect-rules.ts');
  const { COMMUNITY_PLAYLIST_URLS } = await import('../lib/curated-playlists.ts');

  // One stored playlist: its GUID is what a hostile feed claims.
  const owner = getPublicKey(generateSecretKey());
  const stored = await store.createPlaylist(owner, { title: 'e2e:collect claim', description: '', ownerName: '', artUrl: null, songs: [{ feedGuid: 'e2e-collect-feed', itemGuid: 'e2e-collect-item' }] });
  if (stored === 'banned') { console.error('the throwaway owner is banned?'); await exit(2); }

  const maker = generateSecretKey();
  const stranger = generateSecretKey();
  const deleter = generateSecretKey();
  const claimer = generateSecretKey();
  const farFuture = generateSecretKey();
  const pkOf = (sk) => getPublicKey(sk);
  const G = (n) => `e2e-collect-${n}-${Date.now()}`;
  const guids = { future: G('future'), good: G('good'), moved: G('moved'), pub: G('pub'), ptr: G('ptr'), wrongKey: G('wrong'), del: G('del'), pp: G('pp'), songs: G('songs'), contest: G('contest') };
  const OWN = `https://www.boostmebuddy.com/feeds/playlists/${crypto.randomUUID()}.xml`;
  const CURATED = COMMUNITY_PLAYLIST_URLS[0];
  const url = {
    list: 'https://example.com/e2e/apps/list.opml',
    list2: 'https://example.com/e2e/apps/list-2.opml',
    goodSpelled: 'https://example.com/e2e/f/good.xml?1',
    fresh: 'https://example.com/e2e/f/fresh.xml',
    good: 'https://example.com/e2e/f/good.xml',
    podcast: 'https://example.com/e2e/f/podcast.xml',
    gone: 'https://example.com/e2e/f/gone.xml',
    hop: 'https://example.com/e2e/f/hop.xml',
    claim: 'https://example.com/e2e/f/claim.xml',
    claimUp: 'https://example.com/e2e/f/claim-capitals.xml',
    ptrClaimUp: 'https://example.net/e2e/f/ptr-claim-capitals.xml',
    loop: 'https://127.0.0.1/e2e/f/loop.xml',
    plain: 'http://example.com/e2e/f/plain.xml',
    pub: 'https://example.org/e2e/f/pub.xml',
    album: 'https://example.org/e2e/f/album.xml',
    ptr: 'https://example.net/e2e/f/ptr.xml',
    wrongKey: 'https://example.net/e2e/f/wrong-key.xml',
    cA: 'https://example.com/e2e/f/contest-a.xml',
    cB: 'https://example.net/e2e/f/contest-b.xml',
    orphan: 'https://example.com/e2e/f/no-longer-found.xml',
    future: 'https://example.net/e2e/f/far-future.xml',
    ppFuture: 'https://example.org/e2e/f/pp-year-10000.xml',
    del: 'https://example.net/e2e/f/del.xml',
    moved: 'https://example.com/e2e/f/moved.xml',
    movedTo: 'https://example.net/e2e/f/moved-to.xml',
    pp: 'https://example.org/e2e/f/pp.xml',
    ppPodcast: 'https://example.org/e2e/f/pp-podcast.xml',
  };
  const opml = `<?xml version="1.0"?><opml version="2.0"><body>
    <outline text="Good list" type="rss" xmlUrl="${url.good}"/>
    <outline text="A podcast" xmlUrl="${url.podcast}"/>
    <outline text="Gone" xmlUrl="${url.gone}"/>
    <outline text="Hop" xmlUrl="${url.hop}"/>
    <outline text="Moved to another host" xmlUrl="${url.moved}"/>
    <outline text="Claims a stored GUID" xmlUrl="${url.claim}"/>
    <outline text="Claims it in capitals" xmlUrl="${url.claimUp}"/>
    <outline text="Loopback" xmlUrl="${url.loop}"/>
    <outline text="Plain http" xmlUrl="${url.plain}"/>
    <outline text="Curated" xmlUrl="${CURATED}"/>
    <outline text="Ours" xmlUrl="${OWN}"/>
    <outline text="Contest A" xmlUrl="${url.cA}"/>
  </body></opml>
  <rss xmlns:podcast="https://podcastindex.org/namespace/1.0"><channel>
    <podcast:remoteItem medium="musicL" feedUrl="${url.pub}" title="From a publisher feed"/>
    <podcast:remoteItem medium="music" feedUrl="${url.album}"/>
  </channel></rss>`;
  const feeds = {
    [url.good]: rss({ guid: guids.good }),
    [url.goodSpelled]: rss({ guid: guids.good }),
    [url.fresh]: rss({ guid: G('fresh') }),
    [url.podcast]: rss({ guid: G('podcast'), medium: 'podcast' }),
    [url.claim]: rss({ guid: stored.podcastGuid }),
    // Two spellings of one GUID are one GUID (Chad, 2026-12-16). Before that these two showed.
    [url.claimUp]: rss({ guid: stored.podcastGuid.toUpperCase() }),
    [url.ptrClaimUp]: rss({ guid: stored.podcastGuid.toUpperCase(), keys: [pkOf(claimer)] }),
    [url.pub]: rss({ guid: guids.pub }),
    [url.album]: rss({ guid: G('album'), medium: 'music' }),
    [url.ptr]: rss({ guid: guids.ptr, keys: [pkOf(maker)] }),
    [url.wrongKey]: rss({ guid: guids.wrongKey, keys: [pkOf(maker)] }),
    [url.cA]: rss({ guid: guids.contest }),
    [url.future]: rss({ guid: guids.future, keys: [pkOf(farFuture)] }),
    [url.ppFuture]: rss({ guid: G('pp-future') }),
    [url.cB]: rss({ guid: guids.contest.toUpperCase(), keys: [pkOf(claimer)] }),
    [url.del]: rss({ guid: guids.del, keys: [pkOf(deleter)] }),
    [url.movedTo]: rss({ guid: guids.moved }),
    [url.pp]: rss({ guid: guids.pp }),
    [url.ppPodcast]: rss({ guid: G('ppp'), medium: 'podcast' }),
  };
  const VIEWER = 'http://viewer.e2e.test';
  const VIEWER_500 = 'http://viewer-500.e2e.test';
  const now = Date.now();
  const podpingRows = [
    { ts: new Date(now - 60_000).toISOString(), medium: 'musicL', iris: [url.pp], feed: null },
    { ts: new Date(now - 120_000).toISOString(), medium: 'musicL', iris: [url.ppPodcast], feed: null },
    { ts: new Date(now - 180_000).toISOString(), medium: 'podcast', iris: ['https://example.org/e2e/f/a-podcast.xml'], feed: null },
    { ts: '+010000-01-01T00:00:00Z', medium: 'musicL', iris: [url.ppFuture], feed: null },
  ];

  const asked = [];
  const viewerUa = new Set();
  const real = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const u = String(input);
    asked.push(u);
    if (u.startsWith(VIEWER_500)) return new Response('down', { status: 500 });
    if (u.startsWith(VIEWER)) {
      viewerUa.add(new Headers(init?.headers).get('user-agent'));
      if (u === `${VIEWER}/api/config`) return Response.json({ mspAccount: 'e2e.msp' });
      if (u.startsWith(`${VIEWER}/api/podpings?`)) return Response.json({ podpings: podpingRows });
      return new Response('no', { status: 404 });
    }
    if (u === OUR_LIST) return new Response(ourList(OURS), { status: 200 });
    if (u === url.list) return new Response(opml, { status: 200 });
    if (u === url.list2) return new Response(`<opml version="2.0"><body><outline text="x" xmlUrl="${url.goodSpelled}"/><outline text="y" xmlUrl="${url.fresh}"/></body></opml>`, { status: 200 });
    if (u === url.gone) return new Response(null, { status: 410 });
    if (u === url.hop) return new Response(null, { status: 302, headers: { location: 'http://example.com/e2e/f/hop-plain.xml' } });
    if (u === url.moved) return new Response(null, { status: 302, headers: { location: url.movedTo } });
    if (feeds[u]) return new Response(feeds[u], { status: 200, headers: { 'content-type': 'application/rss+xml' } });
    return new Response('not here', { status: 404 });
  };

  // The relay: the maker's pointer, a stranger's pointer to the same feed (newer), a
  // pointer that its maker deleted, a pointer to one of our own feeds, a songs event.
  const relay = createRelay({ port: 0, log: null });
  const RELAY = `ws://127.0.0.1:${await relay.ready}`;
  const sec = Math.floor(now / 1000);
  const put = (sk, tags, at = sec - 30, kind = 32333) => {
    const e = finalizeEvent({ kind, created_at: at, tags, content: '' }, sk);
    relay.events.set(e.id, e);
    return e;
  };
  const pointer = (d, title, r, guid) => [['d', d], ['title', title], ['r', r], ['i', `podcast:guid:${guid}`], ['client', 'E2E Pointer App']];
  put(maker, pointer('m1', 'The maker', url.ptr, guids.ptr), sec - 60);
  put(stranger, pointer('s1', 'A stranger', url.ptr, guids.ptr), sec - 10);
  put(stranger, pointer('s2', 'Wrong key', url.wrongKey, guids.wrongKey), sec - 15);
  put(claimer, pointer('c1', 'Claims A, in capitals', url.cB, guids.contest.toUpperCase()), sec - 25);
  put(claimer, pointer('c2', 'Claims a stored GUID in capitals', url.ptrClaimUp, stored.podcastGuid.toUpperCase()), sec - 26);
  // created_at 1e13 (year 318857): `new Date(1e16)` would throw and drop every pointer.
  put(farFuture, pointer('f1', 'Far future', url.future, guids.future), 1e13);
  put(deleter, pointer('x1', 'Deleted', url.del, guids.del), sec - 50);
  put(deleter, [['a', `32333:${pkOf(deleter)}:x1`], ['k', '32333']], sec - 40, 5);
  put(maker, pointer('m2', 'Our own feed', OWN, G('own')), sec - 45);
  put(maker, [['d', 'm3'], ['title', 'Songs'], ['i', `podcast:guid:${guids.songs}`, 'podcast:item:guid:x']], sec - 20);

  const config = (sw) => ({ switches: sw, lists: [{ app: 'E2E App', url: url.list }], relays: [RELAY], viewerUrl: VIEWER });
  const ALL = { lists: true, pointers: true, podping: true };

  try {
    // Every switch off: nothing asked, nothing shown.
    const off = await collect.collectedPlaylists(config({ lists: false, pointers: false, podping: false }));
    t.equal('wiring: every switch off shows nothing', off.playlists.length, 0);
    t.equal('wiring: every switch off asks nothing', asked.length, 0);

    await decisions.setCollectDecision({ feedUrl: url.pp, source: 'podping', title: null, foundAt: null }, null, ADMIN_PK);
    await decisions.setCollectDecision({ feedUrl: url.good, source: 'list', title: null, foundAt: null }, null, ADMIN_PK);
    const before = await decisions.readCollectDecisions();
    await checkAfresh(config(ALL).lists);
    const { readSavedLists } = await import('../lib/community/collect-lists.ts');
    const asksOfCheck = asked.length;
    const scan = await collect.collectScan(config(ALL), before, [], await readSavedLists());
    t.equal('wiring: the scan asks no site for its list, and reads no feed of one', asked.slice(asksOfCheck).filter((u) => [url.list, url.good, url.pub, url.podcast, url.gone, url.claim].includes(u)), []);
    const finds = collect.judge(scan, before);
    const state = (u) => finds.find((f) => f.feedUrl === u)?.state ?? 'absent';
    t.equal('wiring: an OPML list adds its musicL feed, which waits for a yes', state(url.good), 'pending');
    t.equal('wiring: a publisher list adds its musicL remoteItem, which waits too', state(url.pub), 'pending');
    t.equal('wiring: a publisher list skips a non-musicL remoteItem', state(url.album), 'absent');
    t.equal('wiring: a podcast feed in a list drops out', state(url.podcast), 'absent');
    t.equal('wiring: a 410 in a list drops out', state(url.gone), 'absent');
    t.equal('wiring: a redirect to plain http drops out', state(url.hop), 'absent');
    t.equal('wiring: a feed that claims a stored GUID is refused', state(url.claim), 'refused');
    t.equal('wiring: so is one that claims it in capitals, from a list and from a pointer', [state(url.claimUp), state(url.ptrClaimUp)], ['refused', 'refused']);
    t.equal('wiring: a loopback feed drops out', state(url.loop), 'absent');
    t.ok('wiring: the loopback feed was never requested', !asked.includes(url.loop));
    t.equal('wiring: an http URL is never a candidate', state(url.plain), 'absent');
    t.ok('wiring: a curated feed is never read', !asked.includes(CURATED) && state(CURATED) === 'absent');
    t.ok('wiring: our own feed is never read', !asked.includes(OWN) && state(OWN) === 'absent');
    const ptr = finds.find((f) => f.feedUrl === url.ptr);
    t.equal("wiring: the maker's pointer waits, past a stranger's newer one", [ptr?.state, ptr?.source, ptr?.sourceApp, ptr?.feedGuid], ['pending', 'pointer', 'E2E Pointer App', guids.ptr]);
    t.equal('wiring: a pointer from a key the feed does not name is refused', state(url.wrongKey), 'refused');
    t.equal('wiring: a deleted pointer does not show', state(url.del), 'absent');
    t.ok('wiring: a deleted pointer is never read', !asked.includes(url.del));
    t.equal('wiring: a songs event is not a pointer', finds.some((f) => f.feedGuid === guids.songs), false);
    t.equal('wiring: a pointer with created_at 1e13 is dropped alone, and is never read', [state(url.future), asked.includes(url.future)], ['absent', false]);
    t.equal('wiring: a podping row stamped in year 10000 is skipped', [state(url.ppFuture), asked.includes(url.ppFuture)], ['absent', false]);
    t.equal('wiring: two outside feeds that claim one GUID both wait', [state(url.cA), state(url.cB)], ['contested', 'contested']);
    t.equal('wiring: a podping find waits for a yes', state(url.pp), 'pending');
    t.equal('wiring: a podping podcast feed is refused', state(url.ppPodcast), 'refused');
    t.equal('wiring: a podping row of another medium is not read', asked.includes('https://example.org/e2e/f/a-podcast.xml'), false);
    t.equal('wiring: every viewer request names itself', [...viewerUa], [BRAND.userAgent]);
    t.ok('wiring: the viewer was asked by medium, by the MSP account and for the newest page',
      ['medium=musicL', 'signer=e2e.msp', '/api/podpings?limit=200'].every((p) => asked.some((u) => u.startsWith(VIEWER) && u.includes(p))));
    t.equal('wiring: the run is not degraded', scan.degraded, false);

    // The seam, with the admin words read on each call.
    const seam = async () => (await collect.collectedPlaylists(config(ALL))).playlists;
    t.equal('seam: with no yes and no allowed site, nothing shows', await seam(), []);
    // The allowed sites (Chad, 2026-12-18), against the shipping store.
    const siteOf = (raw) => rules.parseAllowedSite(raw).site;
    const asks0 = asked.length;
    await decisions.addAllowedSite(siteOf('example.com/e2e/f/'), ADMIN_PK);
    let shown = await seam();
    t.equal('sites: an allowed path shows its finds at once, and only its own', shown.map((p) => p.feedUrl).sort(), [url.good]);
    t.equal('sites: a feed on it that redirects to another host still waits', (await collect.collectAdminList(config(ALL))).finds.find((f) => f.feedUrl === url.moved)?.state, 'pending');
    t.equal('sites: a contested GUID on it still waits', (await collect.collectAdminList(config(ALL))).finds.find((f) => f.feedUrl === url.cA)?.state, 'contested');
    await decisions.addAllowedSite(siteOf('example.net'), ADMIN_PK);
    shown = await seam();
    t.equal('sites: with the second host allowed, the moved feed and the pointer show', shown.map((p) => p.feedUrl).sort(), [url.good, url.moved, url.ptr].sort());
    await decisions.setCollectDecision({ feedUrl: url.good, source: 'list', title: null, foundAt: null }, 'no', ADMIN_PK);
    t.ok('sites: a no wins over an allowed site', !(await seam()).some((p) => p.feedUrl === url.good));
    await decisions.setCollectDecision({ feedUrl: url.good, source: 'list', title: null, foundAt: null }, null, ADMIN_PK);
    await decisions.removeAllowedSite(siteOf('example.net'));
    const back = (await collect.collectAdminList(config(ALL))).finds;
    t.equal('sites: a removed site sends its playlists back to waiting', [url.moved, url.ptr, url.good].map((u) => back.find((f) => f.feedUrl === u)?.state), ['pending', 'pending', 'show']);
    t.equal('sites: no change of the list asked a source again', asked.length, asks0);
    await decisions.addAllowedSite(siteOf('example.org'), ADMIN_PK);
    await decisions.setCollectDecision({ feedUrl: url.ptr, source: 'pointer', title: null, foundAt: null, feedGuid: guids.ptr }, 'yes', ADMIN_PK);
    shown = await seam();
    t.ok('sites: a podping find on an allowed site shows with no yes', shown.some((p) => p.feedUrl === url.pp));
    await decisions.removeAllowedSite(siteOf('example.org'));
    await decisions.setCollectDecision({ feedUrl: url.pub, source: 'list', title: null, foundAt: null, feedGuid: guids.pub }, 'yes', ADMIN_PK);
    shown = await seam();
    t.equal('seam: the shown feeds, one per URL, with their GUIDs', shown.map((p) => [p.feedUrl, p.feedGuid, p.source]).sort(),
      [[url.good, guids.good, 'list'], [url.pub, guids.pub, 'list'], [url.ptr, guids.ptr, 'pointer']].sort());
    t.ok('seam: each entry names its app and the date found', shown.every((p) => p.sourceApp && Number.isFinite(Date.parse(p.foundAt))));
    const asks = asked.length;
    await decisions.setCollectDecision({ feedUrl: url.pp, source: 'podping', title: null, foundAt: podpingRows[0].ts, feedGuid: guids.pp }, 'yes', ADMIN_PK);
    shown = await seam();
    t.ok('seam: a yes shows the podping find at once', shown.some((p) => p.feedUrl === url.pp && p.source === 'podping' && p.feedGuid === guids.pp));
    t.equal('seam: the yes needed no new read', asked.length, asks);
    await decisions.setCollectDecision({ feedUrl: url.good, source: 'list', title: null, foundAt: null }, 'no', ADMIN_PK);
    shown = await seam();
    t.ok('seam: a no hides a list feed', !shown.some((p) => p.feedUrl === url.good));
    // A yes given while the feed had ANOTHER GUID does not win the contest: the feed changed
    // its GUID to another app's after the yes (found in review, 2026-12-17).
    await decisions.setCollectDecision({ feedUrl: url.cA, source: 'list', title: null, foundAt: null, feedGuid: 'e2e-collect-a-guid-from-before' }, 'yes', ADMIN_PK);
    shown = await seam();
    t.equal('seam: a yes given under another GUID picks neither feed', shown.filter((p) => p.feedGuid === guids.contest).map((p) => p.feedUrl), []);
    await decisions.setCollectDecision({ feedUrl: url.cA, source: 'list', title: null, foundAt: null, feedGuid: guids.contest }, 'yes', ADMIN_PK);
    shown = await seam();
    t.equal('seam: a yes picks one of two feeds that claim one GUID', shown.filter((p) => p.feedGuid === guids.contest).map((p) => p.feedUrl), [url.cA]);
    await decisions.setCollectDecision({ feedUrl: url.orphan, source: 'pointer', title: 'Old', foundAt: null }, 'no', ADMIN_PK);
    const admin = await collect.collectAdminList(config(ALL));
    t.equal('admin list: shown, waiting, contested and declined, nothing else', admin.finds.map((f) => [f.feedUrl, f.state, f.orphan]).sort(),
      [[url.good, 'declined', false], [url.moved, 'pending', false], [url.pub, 'show', false], [url.ptr, 'show', false], [url.pp, 'show', false],
        [url.cA, 'show', false], [url.cB, 'contested', false], [url.orphan, 'declined', true]].sort());

    // Found in the security review of #947 (2026-12-18). Each run here is uncached.
    const run = async (cfg) => {
      const words = await decisions.readCollectDecisions();
      const sites = await decisions.readAllowedSites();
      const r = await collect.collectScan(cfg, words, sites, await readSavedLists());
      return { r, finds: collect.judge(r, words, sites) };
    };
    // A HIDE on an allowed site holds when only another spelling of the feed is named.
    await decisions.setCollectDecision({ feedUrl: url.good, source: 'list', title: null, foundAt: null, feedGuid: guids.good }, 'no', ADMIN_PK);
    await decisions.setCollectDecision({ feedUrl: url.good, source: 'list', title: null, foundAt: null, feedGuid: null }, 'no', ADMIN_PK);
    t.equal('hide: a second HIDE with no GUID keeps the saved one', (await decisions.readCollectDecisions()).find((d) => d.feedUrl === url.good)?.feedGuid, guids.good);
    await checkAfresh([{ app: 'E2E App', url: url.list2 }]);
    const respelled = await run({ ...config({ lists: true, pointers: false, podping: false }), lists: [{ app: 'E2E App', url: url.list2 }] });
    t.equal('hide: another spelling of a hidden feed waits on an allowed site; a feed beside it shows', [url.goodSpelled, url.fresh].map((u) => respelled.finds.find((f) => f.feedUrl === u)?.state), ['pending', 'show']);
    await decisions.setCollectDecision({ feedUrl: url.good, source: 'list', title: null, foundAt: null, feedGuid: null }, 'yes', ADMIN_PK);
    t.equal('hide: a yes with no GUID never takes the old one', (await decisions.readCollectDecisions()).find((d) => d.feedUrl === url.good)?.feedGuid, null);

    // A yes holds through a flood of pointers. The maker's pointer is the OLDEST here, so the
    // source cap drops it; 7 keys name 10 addresses each that do not exist.
    const relay2 = createRelay({ port: 0, log: null });
    const RELAY2 = `ws://127.0.0.1:${await relay2.ready}`;
    const put2 = (sk, tags, at, kind = 32333) => { const e = finalizeEvent({ kind, created_at: at, tags, content: '' }, sk); relay2.events.set(e.id, e); };
    put2(maker, pointer('m1', 'The maker', url.ptr, guids.ptr), sec - 600);
    for (let k = 0; k < 7; k++) {
      const sk = generateSecretKey();
      for (let i = 0; i < 10; i++) put2(sk, pointer(`f${i}`, 'Flood', `https://flood${k}.example.com/${i}.xml`, `flood-${k}-${i}`), sec - 5);
    }
    const only = { ...config({ lists: false, pointers: true, podping: false }), relays: [RELAY2] };
    const ptrOf = (x) => x.finds.filter((f) => f.feedUrl === url.ptr).map((f) => [f.state, f.source]);
    const flooded = await run(only);
    t.equal('flood: a pointer find with a yes still shows, once, and the run says it is short', [ptrOf(flooded), flooded.r.degraded], [[['show', 'pointer']], true]);
    await decisions.setCollectDecision({ feedUrl: url.ptr, source: 'pointer', title: null, foundAt: null, feedGuid: 'e2e-collect-a-guid-from-before' }, 'yes', ADMIN_PK);
    t.equal('flood: a yes for another GUID does not stand for the trust rule', ptrOf(await run(only)), []);
    t.equal('flood: a yes asks nothing while its source is off', (await run({ ...only, switches: { lists: true, pointers: false, podping: false }, lists: [] })).r.finds.filter((f) => f.candidate.source !== 'list').length, 0);
    relay2.close?.();

    // The degraded paths: a source that does not answer never passes as "nothing there".
    const dead = await collect.collectScan({ ...config({ lists: false, pointers: true, podping: false }), relays: [RELAY, 'ws://127.0.0.1:9'] }, []);
    t.equal('degraded: a dead relay makes the run degraded, and the live relay still answers', [dead.degraded, dead.finds.some((f) => f.candidate.feedUrl === url.ptr)], [true, true]);
    const v500 = await collect.collectScan({ ...config({ lists: false, pointers: false, podping: true }), viewerUrl: VIEWER_500 }, []);
    t.equal('degraded: a viewer that answers 500 makes the run degraded with no finds', [v500.degraded, v500.finds.length], [true, 0]);
  } finally {
    globalThis.fetch = real;
    await decisions.setCollectDecision({ feedUrl: url.pp, source: 'podping', title: null, foundAt: null }, null, ADMIN_PK).catch(() => {});
    for (const raw of ['example.com/e2e/f/', 'example.net', 'example.org']) await decisions.removeAllowedSite(rules.parseAllowedSite(raw).site).catch(() => {});
    for (const u of [url.good, url.cA, url.orphan, url.ptr, url.pub]) {
      await decisions.setCollectDecision({ feedUrl: u, source: 'list', title: null, foundAt: null }, null, ADMIN_PK).catch(() => {});
    }
    await store.deletePlaylist(stored.id, 'owner').catch(() => {});
    relay.close?.();
  }
}

// ---- a maker takes a playlist back (Chad, 2026-12-19) ---------------------------------
//
// Every key here is a throwaway, and every relay is on 127.0.0.1.

async function makerDeletes() {
  const collect = await import('../lib/community/collect.ts');
  const decisions = await import('../lib/community/collect-decisions.ts');
  const rules = await import('../lib/community/collect-rules.ts');
  const pg = (await import('pg')).default;
  const db = new pg.Pool({ connectionString: process.env.COMMUNITY_DB_URL, max: 1 });
  const sk = () => generateSecretKey();
  const pk = (k) => getPublicKey(k);
  const maker = sk(), stranger = sk(), maker2 = sk(), maker3 = sk(), chadTest = sk();
  const n = Date.now();
  const A = { url: 'https://example.com/e2e/d/a.xml', guid: `e2e-del-a-${n}` };
  const B = { url: 'https://example.net/e2e/d/b.xml', guid: `e2e-del-b-${n}` };
  const C = { url: 'https://example.org/e2e/d/c.xml', guid: `e2e-del-c-${n}` };
  const O = { url: 'https://raw.githubusercontent.com/ChadFarrow/chadf-musicl-playlists/refs/heads/main/docs/e2e-official.xml', guid: `e2e-del-o-${n}` };
  const LIST = 'https://example.com/e2e/d/list.opml';
  const feeds = {
    [A.url]: rss({ guid: A.guid, keys: [pk(maker)] }), [B.url]: rss({ guid: B.guid, keys: [pk(maker2)] }),
    [C.url]: rss({ guid: C.guid, keys: [pk(maker3)] }), [O.url]: rss({ guid: O.guid, keys: [pk(chadTest)] }),
    [OUR_LIST]: ourList(OURS),
    [LIST]: `<opml version="2.0"><body><outline text="C" xmlUrl="${C.url}"/></body></opml>`,
  };
  const real = globalThis.fetch;
  globalThis.fetch = async (input) => (feeds[String(input)] ? new Response(feeds[String(input)], { status: 200 }) : new Response('no', { status: 404 }));

  // Two relays: `one` gets every event, `two` never hears of a delete. Each can go silent.
  let silent1 = false, silent2 = false;
  const reqs = [];
  const one = createRelay({ port: 0, log: null, capAt: 1000, reqDelay: () => (silent1 ? Infinity : 0), onReq: (filters) => reqs.push(!!filters[0]?.authors) });
  const two = createRelay({ port: 0, log: null, capAt: 1000, reqDelay: () => (silent2 ? Infinity : 0) });
  const R = [`ws://127.0.0.1:${await one.ready}`, `ws://127.0.0.1:${await two.ready}`];
  const sec = Math.floor(n / 1000) - 1000;
  const ev = (k, tags, at, kind = 32333) => finalizeEvent({ kind, created_at: at, tags, content: '' }, k);
  /** Stores an event as a relay does: a newer version of an address takes the old one's place. */
  const put = (e, ...relays) => {
    const d = (x) => x.tags.find((t) => t[0] === 'd')?.[1];
    for (const r of relays) {
      if (e.kind === 32333) for (const [id, x] of r.events) if (x.kind === 32333 && x.pubkey === e.pubkey && d(x) === d(e)) r.events.delete(id);
      r.events.set(e.id, e);
    }
  };
  const addr = (k, d) => `32333:${pk(k)}:${d}`;
  const pointer = (k, d, f, at) => ev(k, [['d', d], ['title', `E2E ${d}`], ['r', f.url], ['i', `podcast:guid:${f.guid}`], ['client', 'E2E Pointer App']], at);
  const kind5 = (k, address, at, extra = []) => ev(k, [['a', address], ...extra], at, 5);
  const tombstone = (k, d, at) => ev(k, [['d', d], ['title', ''], ['deleted', '1']], at);

  let turn = 0;
  // Each turn is another config, so the module's kept run never answers for it.
  const config = (over = {}) => ({ switches: { lists: false, pointers: true, podping: false }, lists: [{ app: `turn ${++turn}`, url: LIST }], relays: R, viewerUrl: null, ...over });
  const look = async (over) => {
    const cfg = config(over);
    const pub = await collect.collectedPlaylists(cfg);
    const admin = await collect.collectAdminList(cfg);
    return { shows: (f) => pub.playlists.some((p) => p.feedUrl === f.url), row: (f) => admin.finds.find((x) => x.feedUrl === f.url), degraded: pub.degraded };
  };
  const word = async (f) => (await decisions.readCollectDecisions()).find((d) => d.feedUrl === f.url);
  /** SHOW, as the admin route saves it: everything from the server's own row. */
  const show = async (row) => decisions.setCollectDecision({ feedUrl: row.feedUrl, source: row.source, title: row.title, foundAt: row.foundAt, feedGuid: row.feedGuid, pointer: row.pointer }, 'yes', ADMIN_PK);
  const site = rules.parseAllowedSite('example.com/e2e/d/').site;

  try {
    // A table from before the pointer columns: the words read, and the first yes adds the columns.
    await decisions.setCollectDecision({ feedUrl: A.url, source: 'pointer', title: null, foundAt: null }, 'no', ADMIN_PK);
    await db.query('alter table playlist_collect_decisions drop column pointer_address, drop column pointer_at, drop column pointer_deleted_at');
    t.equal('delete: the words of a table with no pointer columns still read', [(await word(A))?.decision, (await word(A))?.pointerAddress], ['no', null]);
    await decisions.setCollectDecision({ feedUrl: A.url, source: 'pointer', title: null, foundAt: null }, null, ADMIN_PK);

    put(pointer(maker, 'p1', A, sec), one, two);
    let l = await look();
    t.equal("delete: the maker's pointer waits for a yes", [l.row(A)?.state, l.row(A)?.pointer], ['pending', { address: addr(maker, 'p1'), at: sec }]);
    await show(l.row(A));
    t.equal('delete: the yes adds the columns and is tied to the pointer', [(await word(A))?.pointerAddress, (await word(A))?.pointerAt, (await word(A))?.pointerDeletedAt], [addr(maker, 'p1'), sec, null]);
    l = await look();
    t.ok('delete: with the yes it shows', l.shows(A));

    // What is NOT a delete.
    put(kind5(stranger, addr(maker, 'p1'), sec + 50, [['k', '32333']]), one, two);
    put(tombstone(stranger, 'p1', sec + 50), one, two);
    t.ok("delete: a stranger's kind 5 that names the maker's address, and a stranger's tombstone, change nothing", (await look()).shows(A));
    put(kind5(maker, addr(maker, 'p1'), sec - 5, [['k', '32333']]), one);
    put(kind5(maker, addr(maker, 'another'), sec + 60, [['k', '32333']]), one);
    t.ok("delete: the maker's delete of an older version, or of another playlist, changes nothing", (await look()).shows(A));
    put(pointer(maker, 'p1', A, sec + 10), one, two);
    t.ok('delete: a newer version of the pointer keeps the yes', (await look()).shows(A));
    silent1 = silent2 = true;
    l = await look();
    t.equal('delete: with every relay silent it stays, and the run says it is short', [l.shows(A), l.degraded], [true, true]);
    silent1 = silent2 = false;
    const gone = [...one.events.values()].filter((e) => e.kind === 32333 && e.pubkey === pk(maker));
    for (const r of [one, two]) for (const e of gone) r.events.delete(e.id);
    t.ok('delete: a relay that holds the pointer no more, with no delete, changes nothing', (await look()).shows(A));
    for (const e of gone) put(e, one, two);

    // The delete, with no `k` tag and behind a full window of other deletes.
    const floodKey = sk();
    const flood = [];
    for (let i = 0; i < 1000; i++) { const e = kind5(floodKey, `32333:${pk(floodKey)}:x${i}`, sec + 500 + (i % 100), [['k', '32333']]); flood.push(e.id); one.events.set(e.id, e); }
    put(kind5(maker, addr(maker, 'p1'), sec + 100), one);
    reqs.length = 0;
    l = await look();
    // Beside them, checking the flood's signatures used up the time of the read that matters.
    t.equal('delete: the approved pointers are asked for by author first, before the general windows', reqs, [true, true, false, false]);
    t.equal("delete: the maker's kind 5 takes it off, past 1000 newer deletes of another key", [l.shows(A), l.row(A)?.state, l.row(A)?.orphan], [false, 'withdrawn', true]);
    t.equal('delete: and it is saved with its signed time', (await word(A))?.pointerDeletedAt, sec + 100);
    for (const id of flood) one.events.delete(id);

    // It holds: the relay with the delete is silent, the other one still serves the old pointer.
    silent1 = true;
    l = await look();
    t.equal('delete: it stays off when only a relay with the old pointer answers', [l.shows(A), l.row(A)?.state], [false, 'withdrawn']);
    silent1 = false;
    await decisions.addAllowedSite(site, ADMIN_PK);
    t.equal('delete: an allowed site does not bring it back', (await look()).shows(A), false);
    silent1 = true;
    t.equal('delete: nor does it with the old pointer, from the relay that missed the delete', (await look()).shows(A), false);
    silent1 = false;

    // Announced again: the allowed site is the yes (Chad, 2026-12-19); with none it waits.
    put(pointer(stranger, 'p8', A, sec + 190), one, two);
    t.equal("delete: a stranger's new pointer does not bring it back", (await look()).shows(A), false);
    put(pointer(maker, 'p1', A, sec + 200), one, two);
    l = await look();
    t.equal('delete: announced again on an allowed site it shows with no new yes', [l.shows(A), l.row(A)?.state, l.row(A)?.decision], [true, 'show', null]);
    // Deleted a SECOND time: saved too, or the old pointer brings it back when that relay is silent.
    const again = kind5(maker, addr(maker, 'p1'), sec + 220); // no `k` tag: only the read by name sees it
    put(again, one);
    t.equal('delete: a second delete takes it off the allowed site again, and is saved', [(await look()).shows(A), (await word(A))?.pointerDeletedAt], [false, sec + 220]);
    silent1 = true;
    t.equal('delete: and it stays off when only a relay with the old pointer answers', (await look()).shows(A), false);
    silent1 = false;
    one.events.delete(again.id);
    put(pointer(maker, 'p1', A, sec + 240), one, two);
    await decisions.removeAllowedSite(site);
    l = await look();
    t.equal('delete: announced again with no allowed site it waits for a new yes', [l.shows(A), l.row(A)?.state, l.row(A)?.withdrawn], [false, 'pending', true]);
    silent1 = true;
    t.equal('delete: so it does when the relay with the kind 5 is silent', (await look()).row(A)?.state, 'pending');
    silent1 = false;
    await show((await look()).row(A));
    l = await look();
    t.equal('delete: the new yes shows it, and the old kind 5 does not end it', [l.shows(A), l.row(A)?.withdrawn, (await word(A))?.pointerAt], [true, false, sec + 240]);
    put(tombstone(maker, 'p1', sec + 300), one);
    l = await look();
    t.equal('delete: a tombstone with no kind 5 ends it too', [l.shows(A), l.row(A)?.state, (await word(A))?.pointerDeletedAt], [false, 'withdrawn', sec + 300]);

    // A yes given to a find of an app's list, whose maker has a pointer too.
    const both = { switches: { lists: true, pointers: true, podping: false } };
    const listOnly = { switches: { lists: true, pointers: false, podping: false } };
    await checkAfresh([{ app: 'E2E App', url: LIST }]);
    l = await look(listOnly);
    t.equal('tie: a list find has no pointer', [l.row(C)?.state, l.row(C)?.pointer], ['pending', null]);
    await show(l.row(C));
    put(pointer(maker3, 'c1', C, sec), one);
    put(pointer(stranger, 'c9', C, sec + 5), one);
    await look(both);
    t.equal("tie: once a run trusts the maker's pointer, the yes is tied to it, never to a stranger's", (await word(C))?.pointerAddress, addr(maker3, 'c1'));
    put(kind5(maker3, addr(maker3, 'c1'), sec + 20, [['k', '32333']]), one);
    l = await look(both);
    t.equal('tie: its delete ends that yes, and the list still names it, so it waits', [l.shows(C), l.row(C)?.state, l.row(C)?.source, l.row(C)?.withdrawn], [false, 'pending', 'list', true]);
    await decisions.addAllowedSite(site, ADMIN_PK);
    t.equal('tie: a list that still names it is no new announcement, also on an allowed site', (await look(both)).row(C)?.state, 'pending');
    await decisions.removeAllowedSite(site);
    await show(l.row(C));
    l = await look(both);
    t.equal('tie: a new yes outlives that delete, and keeps the address for the next one', [l.shows(C), (await word(C))?.pointerAddress, (await word(C))?.pointerAt], [true, addr(maker3, 'c1'), sec + 21]);

    // HIDE, then SHOW, with a stranger's newer pointer that has the true address and GUID (found
    // in the security review of #947, 2026-12-19): his pointer must never become the row.
    put(pointer(maker, 'p1', A, sec + 400), one);
    put(pointer(stranger, 'p9', A, sec + 450), one);
    await decisions.setCollectDecision({ feedUrl: A.url, source: 'pointer', title: null, foundAt: null, feedGuid: A.guid }, 'no', ADMIN_PK);
    l = await look();
    t.equal("stranger: the row of a hidden feed is the maker's", [l.row(A)?.state, l.row(A)?.pointer?.address], ['declined', addr(maker, 'p1')]);
    await show(l.row(A));
    put(kind5(stranger, addr(stranger, 'p9'), sec + 460, [['k', '32333']]), one);
    t.equal("stranger: after SHOW his delete of his own pointer changes nothing", [(await look()).shows(A), (await word(A))?.pointerAddress], [true, addr(maker, 'p1')]);
    put(pointer(stranger, 'b9', B, sec + 450), one);
    await decisions.setCollectDecision({ feedUrl: B.url, source: 'podping', title: 'Hidden', foundAt: null, feedGuid: B.guid }, 'no', ADMIN_PK);
    l = await look();
    t.equal('stranger: a hidden feed that only his pointer names is the saved HIDE, not his row', [l.row(B)?.state, l.row(B)?.orphan, l.row(B)?.title, l.row(B)?.pointer], ['declined', true, 'Hidden', null]);
    put(pointer(stranger, 'c9', C, sec + 455), one);
    await decisions.setCollectDecision({ feedUrl: C.url, source: 'list', title: null, foundAt: null, feedGuid: C.guid }, 'no', ADMIN_PK);
    l = await look(both);
    t.equal('stranger: beside a list find, the list find is the row', [l.row(C)?.state, l.row(C)?.source, l.row(C)?.pointer], ['declined', 'list', null]);

    // A second yes with no pointer in the run (a second device) keeps the tie.
    await decisions.setCollectDecision({ feedUrl: A.url, source: 'list', title: null, foundAt: null, feedGuid: A.guid, pointer: null }, 'yes', ADMIN_PK);
    t.equal('tie: a yes given again with no pointer keeps the tie it had', [(await word(A))?.pointerAddress, (await word(A))?.pointerAt], [addr(maker, 'p1'), sec + 400]);

    // An official playlist of Chad's.
    put(pointer(chadTest, 'o1', O, sec), one);
    await show((await look()).row(O));
    put(kind5(chadTest, addr(chadTest, 'o1'), sec + 30, [['k', '32333']]), one);
    put(tombstone(chadTest, 'o1', sec + 31), one);
    t.equal("official: a delete by the pointer's own key does not remove a playlist of Chad's", [(await look()).shows(O), (await word(O))?.pointerDeletedAt], [true, null]);

    // A copy of it at another address, with the same GUID, whose maker deleted a pointer.
    await decisions.setCollectDecision({ feedUrl: O.url, source: 'pointer', title: null, foundAt: null }, null, ADMIN_PK);
    await decisions.setCollectDecision({ feedUrl: B.url, source: 'pointer', title: null, foundAt: null, feedGuid: O.guid, pointer: { address: addr(stranger, 'copy'), at: sec } }, 'yes', ADMIN_PK);
    await decisions.saveMakerDelete({ ...(await word(B)), pointerDeletedAt: sec + 1 });
    const chadSite = rules.parseAllowedSite('raw.githubusercontent.com/ChadFarrow/chadf-musicl-playlists/refs/heads/main/').site;
    await decisions.addAllowedSite(chadSite, ADMIN_PK);
    put(pointer(chadTest, 'o1', O, sec + 90), one);
    t.ok("official: nor does the delete of another feed that has its GUID", (await look()).shows(O));
    await decisions.removeAllowedSite(chadSite);

    // A word that a slow run must not end: the admin said yes again meanwhile.
    put(pointer(maker2, 'b1', B, sec), one, two);
    await show((await look()).row(B));
    const old = await word(B);
    await decisions.setCollectDecision({ feedUrl: B.url, source: 'pointer', title: null, foundAt: null, feedGuid: B.guid, pointer: { address: addr(maker2, 'b1'), at: sec + 40 } }, 'yes', ADMIN_PK);
    await decisions.saveMakerDelete({ ...old, pointerDeletedAt: sec + 20 });
    t.equal('race: a delete saved for the old yes does not end a newer yes', (await word(B))?.pointerDeletedAt, null);
    await decisions.setCollectDecision({ feedUrl: B.url, source: 'pointer', title: null, foundAt: null }, 'no', ADMIN_PK);
    put(kind5(maker2, addr(maker2, 'b1'), sec + 60, [['k', '32333']]), one);
    t.equal('hide: a HIDE stays a HIDE through a delete', (await look()).row(B)?.state, 'declined');
  } finally {
    globalThis.fetch = real;
    for (const f of [A, B, C, O]) await decisions.setCollectDecision({ feedUrl: f.url, source: 'pointer', title: null, foundAt: null }, null, ADMIN_PK).catch(() => {});
    await decisions.removeAllowedSite(site).catch(() => {});
    await db.end().catch(() => {});
    one.close?.(); two.close?.();
  }
}

// ---- the lists of the other sites: how often, and how gently (Chad, 2026-12-19) ---------

async function siteChecks() {
  const decisions = await import('../lib/community/collect-decisions.ts');
  const { checkLists, readSavedLists } = await import('../lib/community/collect-lists.ts');
  const { listCounts, listDrop } = await import('../lib/community/collect-list-rules.ts');
  const collect = await import('../lib/community/collect.ts');
  const { communityPool } = await import('../lib/community/store.ts');
  const { COMMUNITY_PLAYLIST_URLS } = await import('../lib/curated-playlists.ts');
  const db = communityPool();
  const F = (n, host = 'example.com') => `https://${host}/e2e/s/${n}.xml`;
  const V4V = 'https://example.net/e2e/api/playlists?public=true';
  const OB = 'https://example.org/e2e/api/v1/playlists';
  const lists = [{ app: 'v4v.e2e', url: V4V, form: 'v4vmusic' }, { app: 'ob.e2e', url: OB, form: 'onlyboosts' }];
  const songs = (n) => Array.from({ length: n }, (_, i) => ({ id: i }));
  const v = (n, over = {}) => ({ feedUrl: F(n), feedGuid: `g-${n}`, title: `v4v ${n}`, playlistSongs: songs(3), ...over });
  const all = [v('new1'), v('empty', { playlistSongs: [] }), v('nofeed', { feedUrl: null }), v('copy', { feedGuid: OURS.guid.toUpperCase() }), v('moved'),
    v('dead'), v('podcast'), v('nosongs'), v('curated', { feedUrl: COMMUNITY_PLAYLIST_URLS[0], feedGuid: 'g-curated' }), v('curatedcopy', { feedGuid: 'G-Curated' })];
  let page1 = null; // another newest page, once the site has a new playlist
  let obState = { modified: 'Sat, 19 Dec 2026 10:00:00 GMT', rows: [{ feed: F('ob1', 'example.org'), guid: 'g-ob1', title: 'ob 1', songs: 4 }, { feed: F('new1'), guid: 'g-new1', title: 'both', songs: 3 }, { feed: F('ob2', 'example.org'), guid: 'g-ob2', title: 'ob 2', songs: 4 }] };
  let v4vDown = false; let oursDown = false; let feedDown = false;
  const item = '<item/><podcast:remoteItem feedGuid="a" itemGuid="b"/>';
  const feed = (guid, medium, body = item) => `<rss version="2.0" xmlns:podcast="https://podcastindex.org/namespace/1.0"><channel><title>Feed ${guid}</title><podcast:guid>${guid}</podcast:guid><podcast:medium>${medium ?? 'musicL'}</podcast:medium>${body}</channel></rss>`;

  const asked = []; const open = {}; let peak = 0; const agents = new Set(); const sent = {};
  const real = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const u = String(input); const h = new Headers(init?.headers); const host = new URL(u).hostname;
    asked.push(u); agents.add(h.get('user-agent')); sent[u] = Object.fromEntries(h);
    open[host] = (open[host] ?? 0) + 1; peak = Math.max(peak, open[host]);
    await new Promise((r) => setTimeout(r, 15));
    open[host]--;
    if (u === OUR_LIST) return oursDown ? new Response('x', { status: 503 }) : new Response(ourList(OURS), { status: 200 });
    if (u.startsWith(V4V)) {
      if (v4vDown) return new Response('x', { status: 500 });
      const p = Number(new URL(u).searchParams.get('page') ?? 1);
      const rows = p === 1 && page1 ? page1 : all.slice((p - 1) * 4, p * 4);
      return Response.json({ playlists: rows, total: all.length, page: p, hasMore: p * 4 < all.length });
    }
    if (u.startsWith(OB)) {
      const off = Number(new URL(u).searchParams.get('offset') ?? 0);
      if (!off && h.get('if-modified-since') === obState.modified) return new Response(null, { status: 304 });
      return Response.json({ playlists: obState.rows.slice(off, off + 2), total: obState.rows.length, next_offset: off + 2 < obState.rows.length ? off + 2 : null }, { headers: { 'last-modified': obState.modified } });
    }
    if (u === F('moved')) return new Response(null, { status: 302, headers: { location: OURS.url } });
    if (u === F('dead')) return new Response('x', { status: 404 });
    if (u === F('podcast')) return new Response(feed('g-podcast', 'podcast'));
    if (u === F('nosongs')) return new Response(feed('g-nosongs', 'musicL', ''));
    if (u === F('new1') && h.get('if-none-match') === '"v1"') return new Response(null, { status: 304 });
    if (u === F('new1')) return feedDown ? new Response('x', { status: 500 }) : new Response(feed('g-new1'), { headers: { etag: '"v1"' } });
    if (u.includes('/e2e/')) return new Response(feed(`g-${u.split('/').pop().replace('.xml', '')}`));
    return new Response('x', { status: 404 });
  };
  const row = async (app) => (await readSavedLists()).find((r) => r.app === app);
  const back = (app, hours) => db.query(`update playlist_collect_lists set tried_at = tried_at - interval '${hours} hours' where app = $1`, [app]);
  const age = (hours) => db.query(`update playlist_collect_lists set finds = (select coalesce(jsonb_agg(case when jsonb_typeof(f->'read') = 'object' then jsonb_set(f, '{read,at}', to_jsonb(to_char((f->'read'->>'at')::timestamptz - interval '${hours} hours', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))) else f end), '[]') from jsonb_array_elements(finds) f)`);
  const run = async (pressed, approved = []) => { const n = asked.length; const did = await checkLists(lists, { pressed, approved: new Set(approved) }); return { did, asked: asked.slice(n) }; };
  const drops = (r) => Object.fromEntries(r.finds.map((f) => [f.url.split('/').pop().replace('.xml', ''), listDrop(f)]));
  const cfg = { switches: { lists: true, pointers: false, podping: false }, lists, relays: [], viewerUrl: null };
  try {
    await db.query('drop table if exists playlist_collect_lists');
    // A visitor: nothing is asked, before the first check and after it.
    await collect.collectedPlaylists(cfg);
    t.equal('sites: a visitor before the first check asks nobody', asked.length, 0);
    // A yes whose read is not in the table (the table was dropped, or never made) is not read live.
    const yes = { feedUrl: F('new1'), source: 'list', title: 'x', foundAt: new Date().toISOString(), feedGuid: 'g-new1' };
    await decisions.setCollectDecision(yes, 'yes', ADMIN_PK);
    const bare = await collect.collectedPlaylists({ ...cfg, viewerUrl: 'bare' });
    t.equal('sites: nor with a yes that has no saved read, which then does not show', [asked.length, bare.playlists.length], [0, 0]);
    await decisions.setCollectDecision(yes, null, ADMIN_PK);

    const two = await Promise.all([run(true), run(false)]);
    t.equal('sites: two checks at once read each site once', [two.filter((r) => r.did).length, asked.filter((u) => u === V4V).length, asked.filter((u) => u === OB).length], [1, 1, 1]);
    t.equal('sites: the first read takes every page', asked.filter((u) => u.startsWith(V4V) || u.startsWith(OB)).sort(), [V4V, `${V4V}&page=2`, `${V4V}&page=3`, OB, `${OB}?offset=2`].sort());
    t.equal('sites: one request at a time to each host', peak, 1);
    t.equal('sites: every request names this app', [...agents], [BRAND.userAgent]);
    let r = await row('v4v.e2e');
    const first = drops(r);
    t.equal('sites: each find drops for its own reason, and the new one waits', first,
      { new1: null, empty: 'empty', copy: 'have', moved: 'have', dead: 'no-answer', podcast: 'not-playlist', nosongs: 'empty', [COMMUNITY_PLAYLIST_URLS[0].split('/').pop().replace('.xml', '')]: 'have', curatedcopy: 'have' });
    const c = listCounts(r.finds, r.listed, r.noFeed);
    t.equal('sites: the counts add up to what the site lists', [c.listed, c.noFeed + c.have + c.empty + c.noAnswer + c.notPlaylist + c.unread + c.kept], [10, 10]);
    t.ok('sites: a playlist with no songs, one we have, and one with no feed are never read', !asked.some((u) => [F('empty'), F('copy'), F('curatedcopy'), COMMUNITY_PLAYLIST_URLS[0]].includes(u)));
    t.equal('sites: a feed that two sites list is read once', asked.filter((u) => u === F('new1')).length, 1);
    const n = asked.length;
    const admin = await collect.collectAdminList(cfg);
    t.equal('sites: the admin list has one row per new playlist, and asks nobody', [admin.finds.map((f) => [f.feedUrl, f.state]).sort(), asked.length - n], [[[F('new1'), 'pending'], [F('ob1', 'example.org'), 'pending'], [F('ob2', 'example.org'), 'pending']].sort(), 0]);
    await collect.collectedPlaylists({ ...cfg, viewerUrl: 'x' });
    t.equal('sites: a visitor after it asks nobody', asked.length - n, 0);

    // How often.
    t.equal('sites: a press again within 10 minutes asks nobody', [(await run(true)).did, (await run(false)).did], [false, false]);
    await back('v4v.e2e', 1); await back('ob.e2e', 1);
    t.equal('sites: an hour later the daily look is not due', (await run(false)).did, false);
    page1 = [v('new2'), ...all.slice(0, 3)];
    r = await run(true);
    t.equal('sites: a press after 10 minutes reads only the newest page of the big list', r.asked.filter((u) => u.startsWith(V4V)), [V4V]);
    t.equal('sites: the new playlist waits, and the older ones stay', [drops(await row('v4v.e2e')).new2, Object.keys(drops(await row('v4v.e2e'))).length], [null, 10]);
    t.equal('sites: an unchanged list is a 304, and keeps its finds', [sent[OB]['if-modified-since'], r.asked.filter((u) => u.startsWith(OB)).length, (await row('ob.e2e')).finds.length, (await row('ob.e2e')).fails], [obState.modified, 1, 3, 0]);
    t.equal('sites: no feed was read again', r.asked.filter((u) => u.includes('/e2e/s/')), [F('new2')]);

    // A site that fails.
    v4vDown = true;
    await back('v4v.e2e', 25); await back('ob.e2e', 25);
    r = await run(false);
    t.ok('sites: the daily look is due after a day', r.did);
    let x = await row('v4v.e2e');
    t.equal('sites: a list that fails keeps what it had, and counts the failure', [x.finds.length, x.fails, !!x.okAt], [10, 1, true]);
    await back('v4v.e2e', 0.25);
    t.equal('sites: after one failure a press waits 20 minutes, not 10', (await run(true)).asked.filter((u) => u.startsWith(V4V)).length, 0);
    await back('v4v.e2e', 0.25);
    await run(true);
    await back('v4v.e2e', 40);
    t.equal('sites: after two failures the daily look waits four days', [(await row('v4v.e2e')).fails, (await run(false)).asked.filter((u) => u.startsWith(V4V)).length], [2, 0]);
    v4vDown = false;
    await run(true);
    t.equal('sites: a good read sets the failures back to 0', (await row('v4v.e2e')).fails, 0);

    // A feed again: once a day with a yes, else once a week, and with its ETag.
    await back('v4v.e2e', 1); await age(30);
    r = await run(true);
    t.ok('sites: a feed that only waits is not read again after a day', !r.asked.includes(F('new1')));
    await back('v4v.e2e', 1);
    r = await run(true, [F('new1')]);
    t.equal('sites: one with a yes is, with its ETag', [r.asked.includes(F('new1')), sent[F('new1')]['if-none-match'], drops(await row('v4v.e2e')).new1], [true, '"v1"', null]);
    feedDown = true;
    const bad = [];
    for (let i = 0; i < 3; i++) {
      await db.query(`update playlist_collect_lists set finds = jsonb_set(finds, '{0,read,etag}', 'null') where app = 'v4v.e2e' and finds->0->>'url' = $1`, [F('new1')]);
      await db.query(`update playlist_collect_lists set finds = (select jsonb_agg(case when f->>'url' = $1 then jsonb_set(f, '{read,etag}', 'null') else f end) from jsonb_array_elements(finds) f)`, [F('new1')]);
      await back('v4v.e2e', 1); await age(30); await run(true, [F('new1')]);
      bad.push(drops(await row('v4v.e2e')).new1);
    }
    t.equal('sites: a good feed is dropped only after three reads with no answer', bad, [null, null, 'no-answer']);
    feedDown = false;

    // The whole list names a playlist no more.
    obState = { modified: 'Sat, 19 Dec 2026 12:00:00 GMT', rows: obState.rows.slice(0, 2) };
    await back('ob.e2e', 48); await run(true);
    t.equal('sites: a playlist that a whole list names no more goes', (await row('ob.e2e')).finds.map((f) => f.url), [F('ob1', 'example.org'), F('new1')]);

    // Our own list does not answer: nothing new may wait, because it can be one of ours.
    oursDown = true; page1 = [v('new3'), ...all.slice(0, 3)];
    await back('v4v.e2e', 1); r = await run(true);
    t.equal('sites: while our own list does not answer, a new find is not settled', [drops(await row('v4v.e2e')).new3, r.asked.includes(F('new3'))], ['unread', false]);
    oursDown = false; await back('v4v.e2e', 1); await run(true);
    t.equal('sites: the next check settles it', drops(await row('v4v.e2e')).new3, null);
  } finally {
    globalThis.fetch = real;
    await db.query('drop table if exists playlist_collect_lists').catch(() => {});
  }
}

// ---- the feeds of found playlists: once an hour ----------------------------------------

/** A feed of a found playlist, as a site with Apache's ETag fault serves it. `site`: what it does now. */
const HOUR_FEED = 'https://example.com/e2e/h/one.xml';
const hourSite = (site, asked) => async (input, init) => {
  const u = String(input); const h = new Headers(init?.headers);
  asked.push(u);
  await new Promise((r) => setTimeout(r, site.slow ?? 20));
  if (site.status && site.status !== 200) return new Response('x', { status: site.status });
  if (site.page) return new Response(site.page, { status: 200 });
  // It knows its ETag only without `-gzip`.
  if (u === HOUR_FEED && (h.get('if-none-match') ?? '').split(', ').includes(`"${site.version}"`)) { site.unchanged = (site.unchanged ?? 0) + 1; return new Response(null, { status: 304 }); }
  return new Response(`<rss version="2.0" xmlns:podcast="https://podcastindex.org/namespace/1.0"><channel><title>${site.version}</title><podcast:guid>g-hour</podcast:guid><podcast:medium>musicL</podcast:medium><item><title>s</title><guid>s</guid></item><podcast:remoteItem feedGuid="a" itemGuid="b"/></channel></rss>`,
    { headers: u === HOUR_FEED ? { etag: `"${site.version}-gzip"` } : {} });
};

/** `--hour-twin`: one more server instance, which opens the playlist when its own clock says so. */
if (process.argv.includes('--hour-twin')) {
  process.env.COMMUNITY_COLLECT_LISTS = 'on';
  const asked = [];
  globalThis.fetch = hourSite({ version: 'v1', slow: 300 }, asked);
  const { getPlaylistChannel } = await import('../lib/pi.ts');
  const { communityPool } = await import('../lib/community/store.ts');
  await communityPool().query('select 1');
  await wait(Math.max(0, Number(process.env.TWIN_AT) - Date.now()));
  const ch = await getPlaylistChannel(HOUR_FEED);
  await wait(900);
  console.log(`RESULT ${JSON.stringify({ asked: asked.length, title: ch?.podcast.title ?? null })}`);
  process.exit(0);
}

async function hourly() {
  const { spawn } = await import('node:child_process');
  const found = await import('../lib/community/found-feeds.ts');
  const { getFeedFromRss, getItemPaymentFromRss, getPlaylistChannel } = await import('../lib/pi.ts');
  const { checkLists } = await import('../lib/community/collect-lists.ts');
  const { communityPool } = await import('../lib/community/store.ts');
  const db = communityPool();
  const real = globalThis.fetch; const asked = []; const site = { version: 'v1' };
  globalThis.fetch = hourSite(site, asked);
  const since = async (f) => { const n = asked.length; const r = await f(); await wait(120); return { r, asked: asked.length - n }; };
  const open = () => since(() => found.readFoundFeed(HOUR_FEED));
  const titleOf = (c) => /<title>([^<]*)/.exec(c?.xml ?? '')?.[1] ?? null;
  const back = (minutes) => db.query(`update playlist_feed_copies set tried_at = tried_at - interval '${minutes} minutes'`);
  const row = async () => (await db.query('select fails, status, body is not null as body from playlist_feed_copies where url = $1', [HOUR_FEED])).rows[0];
  const OTHER = 'https://example.com/e2e/h/other.xml';
  // Vercel's store, as a test has it: what a fresh instance knows with no query.
  const store = {}; const CTX = Symbol.for('@vercel/request-context');
  try {
    await db.query('drop table if exists playlist_feed_copies');
    t.equal('hour: with the switch off no feed is a found one', await found.readFoundFeed(HOUR_FEED), undefined);
    process.env.COMMUNITY_COLLECT_LISTS = 'on';
    globalThis[CTX] = { get: () => ({ cache: { get: async (k) => store[k], set: async (k, v) => { store[k] = v; } } }) };
    t.equal('hour: before any playlist shows, every feed is read as before', [await found.readFoundFeed(HOUR_FEED), Object.values(store)], [undefined, [[]]]);
    await found.noteFoundFeeds([HOUR_FEED]);
    t.equal('hour: the first one that shows makes the table, and the store names it', [asked.length, Object.values(store)], [0, [[HOUR_FEED]]]);

    let r = await since(() => getPlaylistChannel(HOUR_FEED));
    t.equal('hour: the first open reads the site', [r.asked, r.r?.podcast.title], [1, 'v1']);
    r = await open();
    t.equal('hour: the next open is the copy', [r.asked, titleOf(r.r)], [0, 'v1']);
    site.version = 'v2'; await back(59);
    r = await open();
    t.equal('hour: 59 minutes later it is still the copy', [r.asked, titleOf(r.r)], [0, 'v1']);
    // A page that holds other song windows makes the app ask a feed again (#1067): never this one.
    const clock = Date.now;
    try {
      r = await since(async () => {
        const out = [];
        for (const later of [0, 1_000, 10_000]) {
          Date.now = () => clock() + later;
          out.push((await getItemPaymentFromRss(HOUR_FEED, 's', '1-otherwindows')).unproven);
        }
        return out;
      });
    } finally { Date.now = clock; }
    t.equal('hour: other song windows ask the site no sooner, and the copy never settles them', [r.asked, r.r], [0, [true, true, true]]);
    await back(2);
    r = await open();
    t.equal('hour: after the hour the visitor has the copy at once, and the site is asked behind it', [r.asked, titleOf(r.r)], [1, 'v1']);
    t.equal('hour: the next one has the change', [(await open()).asked, titleOf((await open()).r)], [0, 'v2']);
    await back(61); await open();
    r = await open();
    t.equal('hour: a feed that did not change is a 304 with no body, and the copy stays', [site.unchanged, titleOf(r.r), await row()], [1, 'v2', { fails: 0, status: 200, body: true }]);
    await back(61);
    r = await since(() => Promise.all([1, 2, 3, 4].map(() => found.readFoundFeed(HOUR_FEED))));
    t.equal('hour: four visitors at once ask the site once', r.asked, 1);

    // A site that fails.
    site.status = 503; await back(61); await open();
    r = await open();
    t.equal('hour: a site that fails keeps the copy', [titleOf(r.r), await row()], ['v2', { fails: 1, status: 503, body: true }]);
    await back(61);
    t.equal('hour: and is asked again after two hours, not one', [(await open()).asked, (await back(60), await open()).asked], [0, 1]);
    site.status = null; site.page = '<html>maintenance</html>'; await back(241); await open();
    t.equal('hour: a page that is no feed never takes the copy\'s place', [titleOf((await open()).r), (await row()).fails], ['v2', 3]);
    site.page = null; await back(481); await open();
    t.equal('hour: a good answer sets the wait back to an hour', (await row()).fails, 0);

    // The daily check uses the copy, so it is no second read.
    const lists = [{ app: 'hour.e2e', url: 'https://example.net/e2e/hour.json', form: 'onlyboosts' }];
    const plain = globalThis.fetch;
    globalThis.fetch = async (input, init) => (String(input) === lists[0].url ? Response.json({ playlists: [{ feed: HOUR_FEED, guid: 'g-hour', title: 'x', songs: 1 }], total: 1 })
      : String(input) === OUR_LIST ? new Response(ourList(OURS)) : plain(input, init));
    await db.query('drop table if exists playlist_collect_lists');
    const feedsAsked = () => asked.filter((u) => u === HOUR_FEED).length;
    let n = feedsAsked();
    // No yes: it shows because its site is allowed, as the podtunes.app ones do.
    await checkLists(lists, { pressed: true, approved: new Set() });
    const { readSavedLists } = await import('../lib/community/collect-lists.ts');
    let kept = (await readSavedLists()).find((l) => l.app === 'hour.e2e')?.finds[0]?.read;
    t.equal('hour: the daily check in the same hour takes the facts from the copy', [feedsAsked() - n, kept?.status, kept?.guid, kept?.songs, kept?.title], [0, 200, 'g-hour', 1, 'v2']);
    // Gone for good at its site.
    site.status = 410; await back(61);
    await db.query("update playlist_collect_lists set tried_at = tried_at - interval '30 hours', finds = jsonb_set(finds, '{0,read,at}', to_jsonb((now() - interval '30 hours')::text))");
    n = feedsAsked();
    await checkLists(lists, { pressed: true, approved: new Set([HOUR_FEED]) });
    kept = (await readSavedLists()).find((l) => l.app === 'hour.e2e')?.finds[0]?.read;
    t.equal('hour: a daily check after the hour reads the site, and learns that it is gone', [feedsAsked() - n, kept?.status], [1, 410]);
    t.equal('hour: the copy of a feed that is gone goes too', [await row(), (await open()).r?.xml], [{ fails: 0, status: 410, body: false }, null]);
    site.status = null;

    // Any other feed: read as before, and it costs no query.
    let queries = 0; const q = db.query.bind(db);
    db.query = (...a) => { queries++; return q(...a); };
    r = await since(() => getFeedFromRss(OTHER));
    delete db.query;
    t.equal('hour: any other feed is read at its site, with no query', [r.asked, r.r?.podcast.title, queries], [1, 'v1', 0].map((x) => (x === 'v1' ? site.version : x)));

    // Two fresh server instances open it in the same moment.
    await db.query('update playlist_feed_copies set tried_at = null, fails = 0, status = null, body = null');
    const at = String(Date.now() + 6_000);
    const twins = await Promise.all([1, 2, 3].map(() => new Promise((done) => {
      const p = spawn(process.execPath, ['--experimental-strip-types', '--no-warnings', new URL(import.meta.url).pathname, '--hour-twin'], { env: { ...process.env, TWIN_AT: at } });
      let o = ''; p.stdout.on('data', (d) => { o += d; }); p.stderr.on('data', (d) => { o += d; });
      p.on('close', () => { const l = o.split('\n').find((x) => x.startsWith('RESULT ')); done(l ? JSON.parse(l.slice(7)) : o.slice(-400)); });
    })));
    t.equal('hour: three server instances at once ask the site once', twins.map((x) => x.asked).sort(), [0, 0, 1]);
    t.ok('hour: the one that asked has the playlist', twins.some((x) => x.asked === 1 && x.title === 'v1'));
  } finally {
    globalThis.fetch = real; delete globalThis[CTX]; delete process.env.COMMUNITY_COLLECT_LISTS;
    await db.query('drop table if exists playlist_feed_copies, playlist_collect_lists').catch(() => {});
  }
}

// ---- the dead database, in a child process (the pool is made once per process) --------

async function dbDown() {
  const collect = await import('../lib/community/collect.ts');
  const FEED = 'https://example.com/e2e/f/db-down.xml';
  globalThis.fetch = async () => new Response('no', { status: 404 });
  const config = { switches: { lists: true, pointers: false, podping: false }, lists: [], relays: [], viewerUrl: null };
  const at = new Date().toISOString();
  const read = { at, status: 200, finalUrl: FEED, guid: `e2e-collect-db-down-${Date.now()}`, medium: 'musicL', songs: 1, title: 'x', etag: null, lastModified: null, misses: 0 };
  const scan = await collect.collectScan(config, [], [], [{ app: 'E2E', triedAt: at, okAt: at, fails: 0, finds: [{ url: FEED, guid: null, title: 'x', songs: 1, foundAt: at, read, have: false }] }]);
  const seam = await collect.collectedPlaylists(config);
  // The shipping trust rule alone, on a feed that passes every other check: its own GUID
  // lookup fails closed too (Chad, 2026-12-17), so a dead store never makes it a pass.
  const { trustPlaylistPointer } = await import('../lib/playlist-trust.ts');
  const key = getPublicKey(generateSecretKey());
  const tGuid = `e2e-collect-db-down-trust-${Date.now()}`;
  const TRUST = 'https://example.com/e2e/f/db-down-trust.xml';
  const listFetch = globalThis.fetch;
  globalThis.fetch = async (input) => String(input) === TRUST
    ? new Response(rss({ guid: tGuid, keys: [key] }), { status: 200 })
    : listFetch(input);
  const trust = await trustPlaylistPointer({ pubkey: key, feedUrl: TRUST, feedGuid: tGuid });
  console.log(`RESULT ${JSON.stringify({ degraded: scan.degraded, states: collect.judge(scan, []).map((f) => f.state), seam, trust })}`);
}

if (process.argv.includes('--db-down')) {
  await dbDown();
  process.exit(0);
}

async function dbDownChild() {
  const { spawnSync } = await import('node:child_process');
  const r = spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', new URL(import.meta.url).pathname, '--db-down'], {
    env: { ...process.env, COMMUNITY_DB_URL: 'postgres://postgres@127.0.0.1:9/postgres' },
    encoding: 'utf8',
    timeout: 60_000,
  });
  const line = (r.stdout ?? '').split('\n').find((l) => l.startsWith('RESULT '));
  const got = line ? JSON.parse(line.slice(7)) : null;
  t.equal('dead database: the GUID lookup fails closed (unreadable, degraded)', got && [got.degraded, got.states], [true, ['unreadable']]);
  t.equal('dead database: the seam shows nothing and says degraded', got?.seam, { playlists: [], degraded: true });
  t.equal('dead database: the trust rule\'s own GUID lookup fails closed (unreadable)', got?.trust, 'unreadable');
}

if (!OFF && !BETA && !SITES) {
  await wiring();
  await makerDeletes();
  await siteChecks();
  await hourly();
  await dbDownChild();
}
if (WIRING) {
  console.log(`\n${t.fails ? `${t.fails} of ${t.count} FAILED` : `all ${t.count} passed`}`);
  await exit(t.fails ? 1 : 0);
}

// ---- 2. the app ----------------------------------------------------------------------

const APP = localAppUrl('http://localhost:3141');
await requireApp(APP, `Nothing is serving ${APP}. Start the dev server (see the top of this file).`);
const ROUTE = `${APP}/api/community-playlists/collect`;
// A fresh client address per run: the routes count per address.
const IP = `10.80.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`;

const signedReq = async (method, sk, body) => {
  const text = body === undefined ? undefined : JSON.stringify(body);
  const token = await getToken(ROUTE, method, (e) => finalizeEvent(e, sk), true, body);
  return fetch(ROUTE, { method, headers: { Authorization: token, 'content-type': 'application/json', 'x-real-ip': IP }, body: text });
};

/** The groups of `/feeds/directory.opml`, in order, with their entries. The server's feed origin must be APP. */
const directoryGroups = async () => {
  const res = await fetch(`${APP}/feeds/directory.opml`, { redirect: 'manual', headers: { 'x-real-ip': IP } });
  if (res.status !== 200) return [{ title: `status ${res.status}`, entries: [] }];
  const groups = [];
  for (const line of (await res.text()).split('\n')) {
    const g = /^ {4}<outline text="([^"]*)"/.exec(line);
    if (g) { groups.push({ title: g[1], entries: [] }); continue; }
    const e = /^ {6}<outline type="rss" text="([^"]*)" title="[^"]*" xmlUrl="([^"]*)"(?: podcast:guid="([^"]*)")?/.exec(line);
    if (e) groups.at(-1).entries.push({ title: e[1], url: e[2], guid: e[3] });
  }
  return groups;
};

if (OFF) {
  t.equal('off: the route answers 404', (await signedReq('GET', ADMIN_SK)).status, 404);
  const html = await fetch(`${APP}/admin`, { headers: { 'x-real-ip': IP } }).then((r) => r.text()).catch(() => '');
  // The menu is server HTML, so its names are in it: the others are, Found playlists is not.
  t.ok('off: /admin has its other sections and no Found playlists', html.includes('href="/admin/not-in-pi"') && !html.includes('href="/admin/found"'));
  t.equal('off: /admin/found is a 404', (await fetch(`${APP}/admin/found`, { headers: { 'x-real-ip': IP } })).status, 404);
  t.equal('off: the public route is a 404', (await fetch(`${APP}/api/collected-playlists`, { headers: { 'x-real-ip': IP } })).status, 404);
  const titles = (await directoryGroups()).map((g) => g.title);
  t.ok('off: /feeds/directory.opml has its groups and no found one', titles.at(-1) === 'Curated music playlists' && !titles.some((x) => x.startsWith('From ')), titles.join(' | '));
  console.log(`\n${t.fails ? `${t.fails} of ${t.count} FAILED` : `all ${t.count} passed`}`);
  await exit(t.fails ? 1 : 0);
}

// The real feeds the stub viewer names (GETs only).
const pubXml = await fetch('https://raw.githubusercontent.com/ChadFarrow/chadf-musicl-playlists/refs/heads/main/docs/chadf-musicl-publisher.xml', { headers: { 'User-Agent': BRAND.userAgent } }).then((r) => r.text()).catch(() => '');
const REAL_MUSICL = /<podcast:remoteItem[^>]*\bfeedUrl="([^"]+)"/.exec(pubXml)?.[1];
if (!REAL_MUSICL) { console.error('no musicL feed in the publisher feed'); await exit(2); }
// A second real playlist, in the same public repo, that no list of /playlists names.
const REAL_EXTRA = 'https://raw.githubusercontent.com/ChadFarrow/chadf-musicl-playlists/refs/heads/main/docs/onlyboosts-top-songs-month-playlist.xml';
/** The entry that lets both in: a path on GitHub counts only with its repository and branch. */
const REPO_SITE = 'raw.githubusercontent.com/ChadFarrow/chadf-musicl-playlists/refs/heads/main/';
const REAL_PODCAST = 'https://feeds.podcastindex.org/pc20.xml';
const LOOP = `https://127.0.0.1:${new URL(APP).port || 80}/feeds/x.xml`;
const PRIVATE = 'https://10.1.2.3/feed.xml';
const viewerAsked = [];
const viewer = createServer((req, res) => {
  viewerAsked.push(`${req.url} ${req.headers['user-agent']}`);
  res.setHeader('content-type', 'application/json');
  if (req.url === '/api/config') return res.end(JSON.stringify({ mspAccount: 'e2e.msp' }));
  if (req.url.startsWith('/api/podpings?')) {
    const ts = (m) => new Date(Date.now() - m * 60_000).toISOString();
    return res.end(JSON.stringify({ podpings: [
      { ts: ts(1), medium: 'musicL', iris: [REAL_MUSICL, REAL_EXTRA], feed: null },
      { ts: ts(2), medium: 'musicL', iris: [REAL_PODCAST], feed: null },
      { ts: ts(3), medium: 'musicL', iris: [LOOP, PRIVATE], feed: null },
    ] }));
  }
  res.statusCode = 404;
  res.end('{}');
});
await new Promise((r) => viewer.listen(VIEWER_PORT, '127.0.0.1', r));

// No earlier word on the real feed: the run starts from "waits for you". One HIDE on a
// feed no source names: it must stay listed, so it can come off.
const OLD_FIND = 'https://example.com/e2e/collect/an-old-find.xml';
const decisionsMod = await import('../lib/community/collect-decisions.ts');
for (const u of [REAL_MUSICL, REAL_EXTRA]) await decisionsMod.setCollectDecision({ feedUrl: u, source: 'podping', title: null, foundAt: null }, null, ADMIN_PK).catch(() => {});
for (const s of await decisionsMod.readAllowedSites()) if (s.host === 'raw.githubusercontent.com') await decisionsMod.removeAllowedSite(s);
await decisionsMod.setCollectDecision({ feedUrl: OLD_FIND, source: 'pointer', title: 'An old find', foundAt: '2026-12-01T00:00:00Z' }, 'no', ADMIN_PK);

// A yes that its maker ended, and nothing names now. Not on beta: there no source runs.
const DELETED_FIND = 'https://example.com/e2e/collect/deleted-by-its-maker.xml';
if (!BETA && !SITES) {
  const pointer = { address: `32333:${getPublicKey(generateSecretKey())}:gone`, at: 1_000 };
  await decisionsMod.setCollectDecision({ feedUrl: DELETED_FIND, source: 'pointer', title: 'A playlist its maker deleted', foundAt: '2026-12-02T00:00:00Z', feedGuid: 'e2e-collect-deleted', pointer }, 'yes', ADMIN_PK);
  await decisionsMod.saveMakerDelete({ feedUrl: DELETED_FIND, pointerAddress: pointer.address, pointerAt: pointer.at, pointerDeletedAt: 2_000 });
}

const other = generateSecretKey();
let signer = ADMIN_SK;
const { page } = await launchChrome({ name: `collect-${process.env.CLAUDE_CODE_SESSION_ID || 'local'}`, args: ['--disable-gpu'] });
const { send, js } = page;
await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
await send('Network.setExtraHTTPHeaders', { headers: { 'x-real-ip': IP } });
await send('Runtime.addBinding', { name: 'bmbSigner' });
page.on(async (m) => {
  if (m.method !== 'Runtime.bindingCalled' || m.params.name !== 'bmbSigner') return;
  const { rid, fn, args } = JSON.parse(m.params.payload);
  let out, err = null;
  try {
    if (fn === 'getPublicKey') out = getPublicKey(signer);
    else if (fn === 'signEvent') out = finalizeEvent(args[0], signer);
    else err = `no such method ${fn}`;
  } catch (e) { err = String(e?.message ?? e); }
  await js(`window.__bmbResolve(${JSON.stringify(rid)}, ${JSON.stringify({ out, err })})`);
});
// Every page WebSocket goes nowhere: this test reads no relay.
await send('Page.addScriptToEvaluateOnNewDocument', { source: LOCAL_SOCKETS });
await send('Page.addScriptToEvaluateOnNewDocument', { source: `
  (() => {
    const waiting = new Map(); let n = 0;
    window.__bmbResolve = (rid, r) => { const p = waiting.get(rid); waiting.delete(rid); r.err ? p.reject(new Error(r.err)) : p.resolve(r.out); };
    const call = (fn, ...args) => new Promise((resolve, reject) => {
      const rid = 'r' + (++n); waiting.set(rid, { resolve, reject });
      window.bmbSigner(JSON.stringify({ rid, fn, args }));
    });
    window.nostr = { getPublicKey: () => call('getPublicKey'), signEvent: (e) => call('signEvent', e) };
  })();
` });

const waitFor = async (expr, ms = 60000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await js(`!!(${expr})`)) return true; await wait(250); }
  return false;
};
const shot = async (name, label) => {
  if (!process.env.SHOTS) return;
  const { mkdirSync, writeFileSync } = await import('node:fs');
  mkdirSync(process.env.SHOTS, { recursive: true });
  const { result } = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(`${process.env.SHOTS}/${name}-${label.startsWith('phone') ? 'phone' : 'desktop'}.png`, Buffer.from(result.data, 'base64'));
};
const open = async (sk) => {
  signer = sk;
  await send('Page.navigate', { url: `${APP}/` });
  await wait(1500);
  await js(`(() => { localStorage.clear();
    localStorage.setItem('bmb:npub', ${JSON.stringify(nip19.npubEncode(getPublicKey(sk)))});
    localStorage.setItem('bmb:whats_new', ${JSON.stringify(WHATS_NEW[0].id)}); // else its box covers /playlists
    localStorage.setItem('bmb:signer', 'nip07'); return 1; })()`);
  await send('Page.navigate', { url: `${APP}/admin/found` });
};
/** One LOAD AGAIN whose answer has `change` applied to the row of `u`: for a state no real feed here is in. */
const loadWith = async (u, change) => {
  await js(`(() => { const real = window.fetch; window.fetch = async (input, init) => {
    const r = await real(input, init);
    if (!String(input?.url ?? input).includes('/api/community-playlists/collect')) return r;
    window.fetch = real;
    const j = await r.json();
    j.finds = j.finds.map((f) => (f.feedUrl === ${JSON.stringify(u)} ? { ...f, ...${JSON.stringify(change)} } : f));
    return new Response(JSON.stringify(j), { status: r.status, headers: { 'content-type': 'application/json' } });
  }; [...document.querySelectorAll('[data-testid="admin-collect"] button')].find((b) => b.textContent.trim() === 'LOAD AGAIN').click(); return 1; })()`);
};
const ROW = (u) => `document.querySelector('[data-collect-row="${u}"]')`;
const press = (u, what) => js(`(() => { const b = ${ROW(u)}?.querySelector('[data-collect-${what}]'); if (!b || b.disabled) return false; b.click(); return true; })()`);

// ---- the lists of the other sites in /admin (`--sites`). The rows are written as if each
// site was read just now, so the server asks none of them: the real sites never see a test.
if (SITES) {
  const { communityPool } = await import('../lib/community/store.ts');
  const { COLLECT_APP_LISTS, COLLECT_LISTS_SCHEMA } = await import('../lib/community/collect-list-rules.ts');
  const db = communityPool();
  const now = new Date().toISOString();
  const read = { at: now, status: 200, finalUrl: REAL_EXTRA, guid: 'e2e-collect-sites', medium: 'musicL', songs: 1, title: 'A playlist of another site', etag: null, lastModified: null, misses: 0 };
  const find = (url, over = {}) => ({ url, guid: null, title: 'x', songs: 3, foundAt: now, read, have: false, ...over });
  await db.query('drop table if exists playlist_collect_lists');
  await db.query(COLLECT_LISTS_SCHEMA);
  const [a, b, c] = COLLECT_APP_LISTS.map((l) => l.app);
  const put = (app, over) => db.query('insert into playlist_collect_lists (app, tried_at, ok_at, fails, listed, no_feed, finds) values ($1, $2, $3, $4, $5, $6, $7)', [app, now, over.ok ?? now, over.fails ?? 0, over.listed, over.noFeed ?? 0, JSON.stringify(over.finds ?? [])]);
  await put(a, { listed: 1, finds: [find(REAL_EXTRA)] });
  await put(b, { listed: 6, noFeed: 1, finds: [find('https://example.com/e2e/x/1', { have: true }), find('https://example.com/e2e/x/2', { songs: 0 }), find('https://example.com/e2e/x/3', { read: null }), find('https://example.com/e2e/x/4', { read: { ...read, status: 403 } }), find('https://example.com/e2e/x/5', { read: { ...read, medium: 'podcast' } })] });
  await put(c, { listed: 42, fails: 2, finds: [find('https://example.com/e2e/x/6', { have: true })] });
  const tried = async () => (await db.query('select tried_at from playlist_collect_lists order by app')).rows.map((x) => x.tried_at.toISOString());
  const line = (app) => js(`document.querySelector('[data-checked-site="${app}"]')?.textContent ?? ''`);
  const button = `document.querySelector('[data-check-now]')`;
  for (const [label, metrics] of [['desktop 1280', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false }], ['phone 390', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true }]]) {
    await send('Emulation.setDeviceMetricsOverride', metrics);
    await open(ADMIN_SK);
    t.ok(`${label}: the page names each site`, await waitFor(`document.querySelectorAll('[data-checked-site]').length === 3`, 90000));
    t.ok(`${label}: a site with one new playlist`, (await line(a)).includes('1 playlist: 1 to look at below.'), await line(a));
    t.ok(`${label}: a site says why each one drops out`, (await line(b)).includes('6 playlists: 1 that we have, 1 with no songs, 1 with no published feed, 1 whose feed does not answer, 1 that are not a playlist feed, 1 not checked yet.'), await line(b));
    t.ok(`${label}: a site that failed says so`, (await line(c)).includes('The last try got no list. The next try is after'), await line(c));
    t.equal(`${label}: only the new playlist is a row, and it waits`, await js(`[...document.querySelectorAll('[data-collect-row]')].filter((r) => r.dataset.state !== 'declined').map((r) => [r.dataset.collectRow, r.dataset.state])`), [[REAL_EXTRA, 'pending']]);
    t.ok(`${label}: CHECK NOW waits for its 10 minutes, and says until when`, await js(`${button}.disabled && ${button}.parentElement.textContent.includes('You can look again after')`));
    const size = await js(`(() => { const x = ${button}.getBoundingClientRect(); return [x.width, x.height]; })()`);
    t.ok(`${label}: CHECK NOW is at least 24 x 24 (${size.map(Math.round)})`, size.every((n) => n >= 24));
    t.ok(`${label}: no sideways scroll, and no text runs off`, await js(`document.documentElement.scrollWidth <= document.documentElement.clientWidth && [...document.querySelectorAll('[data-testid="admin-checked"] p')].every((p) => p.scrollWidth <= p.clientWidth)`));
    await js(`document.querySelector('[data-testid="admin-checked"]').scrollIntoView({ block: 'start' })`);
    await wait(300);
    await shot('found-sites', label);
  }
  const was = await tried();
  t.equal('route: a press inside the 10 minutes answers, and asks no site', [(await signedReq('POST', ADMIN_SK, { check: true })).status, await tried()], [200, was]);
  t.equal('route: a non-admin cannot check', [(await signedReq('POST', other, { check: true })).status, await tried()], [403, was]);
  t.ok('SHOW pressed', await press(REAL_EXTRA, 'show'));
  t.ok('SHOW shows it', await waitFor(`${ROW(REAL_EXTRA)}?.dataset.state === 'show'`));
  t.equal('/playlists names the site it came from', (await (await fetch(`${APP}/api/collected-playlists`, { headers: { 'x-real-ip': IP } })).json()).rows?.map((x) => [x.from, x.feed.url]), [[a, REAL_EXTRA]]);
  t.equal('and no visitor read started a check', await tried(), was);
  await decisionsMod.setCollectDecision({ feedUrl: REAL_EXTRA, source: 'list', title: null, foundAt: null }, null, ADMIN_PK);
  await decisionsMod.setCollectDecision({ feedUrl: OLD_FIND, source: 'pointer', title: null, foundAt: null }, null, ADMIN_PK);
  await db.query('drop table playlist_collect_lists');
  await new Promise((r) => viewer.close(r));
  console.log(`\n${t.fails ? `${t.fails} of ${t.count} FAILED` : `all ${t.count} passed`}`);
  await exit(t.fails ? 1 : 0);
}

for (const [label, metrics] of [
  ['desktop 1280', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false }],
  ['phone 390', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true }],
]) {
  await send('Emulation.setDeviceMetricsOverride', metrics);
  await open(ADMIN_SK);
  if (label.startsWith('desktop')) {
    const html = await fetch(`${APP}/admin`, { headers: { 'x-real-ip': IP } }).then((r) => r.text()).catch(() => '');
    t.ok('on: the server HTML names the Found playlists section', html.includes('href="/admin/found"'));
  }
  if (BETA) {
    const line = (id) => js(`document.querySelector('[data-testid="${id}"]')?.textContent.trim() ?? null`);
    t.ok(`${label}: beta, every source off: the tab says the search is off`, await waitFor(`document.querySelector('[data-testid="admin-collect-off"]')`, 90000));
    t.equal(`${label}: the earlier HIDE is the only row`, await js(`[...document.querySelectorAll('[data-collect-row]')].map((r) => r.dataset.collectRow)`), [OLD_FIND]);
    await decisionsMod.setCollectDecision({ feedUrl: OLD_FIND, source: 'pointer', title: null, foundAt: null }, null, ADMIN_PK);
    await js(`[...document.querySelectorAll('[data-testid="admin-collect"] button')].find((b) => b.textContent === 'LOAD AGAIN').click()`);
    t.ok(`${label}: with no saved word the list is empty`, await waitFor(`document.querySelector('[data-testid="admin-collect-off"]') && !document.querySelector('[data-collect-row]')`));
    t.equal(`${label}: an empty list has no count line`, await line('admin-collect-count'), null);
    t.ok(`${label}: no sideways scroll`, await js(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`));
    await shot('found-beta-empty', label);
    await decisionsMod.setCollectDecision({ feedUrl: OLD_FIND, source: 'pointer', title: 'An old find', foundAt: '2026-12-01T00:00:00Z' }, 'no', ADMIN_PK);
    await open(other);
    t.ok(`${label}: a non-admin is told so`, await waitFor(`document.querySelector('[data-testid="admin-collect"]')?.textContent.includes('not an admin')`));
    continue;
  }
  t.ok(`${label}: the Found tab loads its list`, await waitFor(`document.querySelector('[data-testid="admin-collect-count"]')`, 90000));
  t.equal(`${label}: the real musicL feed waits for you`, await js(`${ROW(REAL_MUSICL)}?.dataset.state ?? null`), 'pending');
  t.equal(`${label}: the podcast feed and the private addresses are not listed`,
    await js(`[${JSON.stringify(REAL_PODCAST)}, ${JSON.stringify(LOOP)}, ${JSON.stringify(PRIVATE)}].filter((u) => document.querySelector('[data-collect-row="' + u + '"]')).length`), 0);
  t.equal(`${label}: a HIDE that no source names stays listed, with SHOW only`,
    await js(`(() => { const r = ${ROW(OLD_FIND)}; return r ? [r.dataset.state, r.textContent.includes('No source names it now'), !!r.querySelector('[data-collect-show]'), !!r.querySelector('[data-collect-hide]')] : null; })()`),
    ['declined', true, true, false]);
  t.equal(`${label}: the count line counts that row apart`, await js(`document.querySelector('[data-testid="admin-collect-count"]')?.textContent.trim()`),
    '2 playlists found: 0 shown, 2 waiting for you, 0 hidden. 1 hidden feed no source names now. 1 playlist deleted by its maker.');
  t.equal(`${label}: a playlist its maker deleted says so, with nothing to press`,
    await js(`(() => { const r = ${ROW(DELETED_FIND)}; return r ? [r.dataset.state, r.textContent.includes('Its maker deleted it'), r.querySelectorAll('button').length] : null; })()`),
    ['withdrawn', true, 0]);
  await js(`${ROW(DELETED_FIND)}.scrollIntoView({ block: 'center' })`);
  await wait(300);
  await shot('found-deleted', label);
  await shot('found-pending', label);
  t.ok(`${label}: no sideways scroll`, await js(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`));
  const sizes = await js(`[...${ROW(REAL_MUSICL)}.querySelectorAll('button')].map((b) => { const r = b.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; })`);
  t.ok(`${label}: SHOW and HIDE are at least 24 x 24 (${JSON.stringify(sizes)})`, sizes.length === 2 && sizes.every(([w, h]) => w >= 24 && h >= 24));

  await loadWith(REAL_EXTRA, { source: 'pointer', sourceApp: 'E2E Pointer App', title: 'A playlist that came back', withdrawn: true });
  t.ok(`${label}: one that was deleted and announced again says so, and waits with SHOW and HIDE`,
    await waitFor(`${ROW(REAL_EXTRA)}?.textContent.includes('Its maker deleted it, then announced it again: waits for you') && ${ROW(REAL_EXTRA)}.querySelectorAll('button').length === 2`));
  await js(`${ROW(REAL_EXTRA)}.scrollIntoView({ block: 'center' })`);
  await wait(300);
  await shot('found-back', label);
  t.ok(`${label}: no sideways scroll with both rows`, await js(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`));

  t.ok(`${label}: SHOW pressed`, await press(REAL_MUSICL, 'show'));
  t.ok(`${label}: SHOW shows it`, await waitFor(`${ROW(REAL_MUSICL)}?.dataset.state === 'show'`));
  await shot('found-shown', label);
  t.ok(`${label}: HIDE pressed`, await press(REAL_MUSICL, 'hide'));
  t.ok(`${label}: HIDE hides it`, await waitFor(`${ROW(REAL_MUSICL)}?.dataset.state === 'declined'`));
  t.ok(`${label}: SHOW pressed again`, await press(REAL_MUSICL, 'show'));
  t.ok(`${label}: SHOW shows it again`, await waitFor(`${ROW(REAL_MUSICL)}?.dataset.state === 'show'`));
  const after = await (await signedReq('GET', ADMIN_SK)).json();
  t.equal(`${label}: the route reads the word back`, after.finds?.find((f) => f.feedUrl === REAL_MUSICL)?.state, 'show');

  // ---- the allowed sites ----
  const sel = (q) => `document.querySelector('[data-testid="admin-sites"] ${q}')`;
  const type = (text) => js(`(() => { const i = ${sel('[data-site-input]')}; i.focus(); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${JSON.stringify(text)}); i.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
  const tap = (expr) => js(`(() => { const b = ${expr}; if (!b || b.disabled) return false; b.click(); return true; })()`);
  // The page clips what is too wide, so its scrollWidth does not show a text that runs off.
  const noTextCut = () => js(`[...document.querySelectorAll('[data-testid="admin-sites"] p')].every((p) => p.scrollWidth <= p.clientWidth)`);
  const siteRows = () => js(`[...document.querySelectorAll('[data-site-row]')].map((x) => x.dataset.siteRow)`);
  t.equal(`${label}: no site is allowed yet`, await siteRows(), []);
  await type('http://example.com'); await tap(sel('[data-site-add]'));
  t.ok(`${label}: a bad site says why, and nothing is sent`, await waitFor(`document.querySelector('[data-testid="admin-site-problem"]')?.textContent.includes('https')`, 3000));
  await type('raw.githubusercontent.com'); await tap(sel('[data-site-add]'));
  t.ok(`${label}: a shared host with no path asks for a path, and saves nothing`, await waitFor(`document.querySelector('[data-testid="admin-site-whole"]')?.textContent.includes('Anybody can publish on raw.githubusercontent.com')`, 3000));
  t.equal(`${label}: and the list is still empty`, await siteRows(), []);
  await shot('sites-whole-host', label);
  t.ok(`${label}: no text of the question runs off`, await noTextCut());
  t.ok(`${label}: no sideways scroll with that question open`, await js(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`));
  await type('raw.githubusercontent.com/ChadFarrow/'); await tap(sel('[data-site-add]'));
  t.ok(`${label}: a GitHub path with no branch says why, and saves nothing`, await waitFor(`document.querySelector('[data-testid="admin-site-problem"]')?.textContent.includes('Name the repository and the branch')`, 3000));
  t.equal(`${label}: the route refuses it too`, (await signedReq('POST', ADMIN_SK, { addSite: 'raw.githubusercontent.com/ChadFarrow/' })).status, 400);
  t.equal(`${label}: and the list is still empty after both`, await siteRows(), []);
  // One saved before that rule: listed, lets in nothing, says so, and comes off.
  await decisionsMod.addAllowedSite({ host: 'raw.githubusercontent.com', path: '/ChadFarrow' }, ADMIN_PK);
  await tap(`[...document.querySelectorAll('[data-testid="admin-collect"] button')].find((b) => b.textContent.trim() === 'LOAD AGAIN')`);
  t.ok(`${label}: an old entry with no branch says that it lets in nothing`, await waitFor(`document.querySelector('[data-site-row="raw.githubusercontent.com/ChadFarrow/"]')?.textContent.includes('It lets in nothing')`));
  t.equal(`${label}: and its playlist still waits`, await js(`${ROW(REAL_EXTRA)}?.dataset.state`), 'pending');
  await js(`document.querySelector('[data-testid="admin-sites"]').scrollIntoView({ block: 'center' })`);
  await wait(300);
  await shot('sites-old-entry', label);
  t.ok(`${label}: no text of the reason or the old entry runs off`, await noTextCut());
  await tap(sel('[data-site-row="raw.githubusercontent.com/ChadFarrow/"] [data-site-remove]'));
  t.ok(`${label}: REMOVE takes it off`, await waitFor(`!document.querySelector('[data-site-row]')`));
  await type(REPO_SITE); await tap(sel('[data-site-add]'));
  t.ok(`${label}: an allowed path is listed`, await waitFor(`document.querySelector('[data-site-row="${REPO_SITE}"]')`));
  t.ok(`${label}: its other playlist shows with no yes, and the row says why`, await waitFor(`${ROW(REAL_EXTRA)}?.dataset.state === 'show' && ${ROW(REAL_EXTRA)}.textContent.includes('on an allowed site (${REPO_SITE})')`));
  await shot('sites-allowed', label);
  const siteSizes = await js(`[...document.querySelectorAll('[data-testid="admin-sites"] button, [data-testid="admin-sites"] input')].map((b) => { const r = b.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; })`);
  t.ok(`${label}: the site controls are at least 24 x 24 (${JSON.stringify(siteSizes)})`, siteSizes.every(([w, h]) => w >= 24 && h >= 24));

  // ---- /playlists shows the same collection ----
  const PUB = `${APP}/api/collected-playlists`;
  const pub = async () => (await fetch(PUB, { headers: { 'x-real-ip': IP } })).json();
  const got = await pub();
  t.equal(`${label}: the public route has both, each from its site`, got.rows?.map((x) => [x.feed.url, x.from]).sort(),
    [[REAL_MUSICL, 'raw.githubusercontent.com/ChadFarrow'], [REAL_EXTRA, 'raw.githubusercontent.com/ChadFarrow']].sort());
  await send('Page.navigate', { url: `${APP}/playlists` });
  t.ok(`${label}: /playlists has a group for the site`, await waitFor(`document.querySelector('[data-playlist-app="found"] h3')?.textContent === 'From raw.githubusercontent.com/ChadFarrow'`));
  await wait(1000);
  t.equal(`${label}: with the one playlist that the page does not list already`, await js(`document.querySelector('[data-playlist-app="found"]').textContent.includes('1 playlist')`), true);
  await wait(500);
  await js(`document.querySelector('[data-playlist-app="found"]').scrollIntoView({ block: 'center' })`);
  await wait(800);
  await shot('playlists-found', label);
  // The file for other apps lists the same found playlists, between the apps and the curated ones.
  const file = await directoryGroups();
  const inFile = file.filter((g) => g.title.startsWith('From '));
  t.equal(`${label}: /feeds/directory.opml has that group and no other found one`, inFile.map((g) => [g.title, g.entries.length]), [['From raw.githubusercontent.com/ChadFarrow', 1]]);
  t.equal(`${label}: it is the group before the curated one`, file.map((g) => g.title).slice(-2), ['From raw.githubusercontent.com/ChadFarrow', 'Curated music playlists']);
  t.ok(`${label}: it names the playlist that the page shows, with its GUID`, !!inFile[0]?.entries[0]?.guid && await js(`document.querySelector('[data-playlist-app="found"]').textContent.includes(${JSON.stringify(inFile[0]?.entries[0]?.title ?? '-')})`), JSON.stringify(inFile[0]?.entries));
  t.ok(`${label}: /playlists has no sideways scroll`, await js(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`));

  // ---- the whole collection under Playlists ----
  await send('Page.navigate', { url: `${APP}/admin/playlists` });
  t.ok(`${label}: /admin/playlists has the found ones beside the rest`, await waitFor(`document.querySelector('[data-admin-part="found"] [data-collect-row="${REAL_EXTRA}"]')`));
  t.ok(`${label}: the lists from other apps and from Chad load`, await waitFor(`document.querySelector('[data-admin-part="apps"] [data-public-row]') && document.querySelector('[data-admin-part="curated"] [data-public-row]')`));
  t.ok(`${label}: /admin/playlists has no sideways scroll`, await js(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`));
  await js(`document.querySelector('[data-admin-part="found"]').scrollIntoView()`);
  await shot('admin-collection', label);
  t.ok(`${label}: HIDE works there too`, await press(REAL_EXTRA, 'hide') && await waitFor(`${ROW(REAL_EXTRA)}?.dataset.state === 'declined'`));
  t.equal(`${label}: and the public route drops it`, (await pub()).rows?.map((x) => x.feed.url), [REAL_MUSICL]);
  t.equal(`${label}: and so does the file for other apps`, (await directoryGroups()).filter((g) => g.title.startsWith('From ')), []);
  await js(`[...document.querySelectorAll('#admin-menu a')].find((a) => a.getAttribute('href') === '/admin/found').click()`);
  t.ok(`${label}: the Found section shows the same word, with no second read`, await waitFor(`document.querySelector('[data-testid="admin-collect"] [data-collect-row="${REAL_EXTRA}"]')?.dataset.state === 'declined'`, 5000));
  t.ok(`${label}: REMOVE takes the site off`, await tap(sel('[data-site-remove]')) && await waitFor(`!document.querySelector('[data-site-row]')`));
  await signedReq('POST', ADMIN_SK, { feedUrl: REAL_EXTRA, decision: null });
  t.equal(`${label}: its playlist waits again`, (await (await signedReq('GET', ADMIN_SK)).json()).finds?.find((f) => f.feedUrl === REAL_EXTRA)?.state, 'pending');
  // Back to no word, for the next width.
  await signedReq('POST', ADMIN_SK, { feedUrl: REAL_MUSICL, decision: null });

  await open(other);
  t.ok(`${label}: a non-admin is told so`, await waitFor(`document.querySelector('[data-testid="admin-collect"]')?.textContent.includes('not an admin')`));
}

if (BETA) {
  await decisionsMod.setCollectDecision({ feedUrl: OLD_FIND, source: 'pointer', title: null, foundAt: null }, null, ADMIN_PK);
  t.equal('beta: the route says no source is on', (await (await signedReq('GET', ADMIN_SK)).json()).collecting, false);
  t.equal('beta: a yes on a feed no source named is a 404', (await signedReq('POST', ADMIN_SK, { feedUrl: REAL_MUSICL, decision: 'yes' })).status, 404);
  t.equal('beta: the viewer was never asked', viewerAsked, []);
  await new Promise((r) => viewer.close(r));
  console.log(`\n${t.fails ? `${t.fails} of ${t.count} FAILED` : `all ${t.count} passed`}`);
  await exit(t.fails ? 1 : 0);
}

t.equal('route: the HIDE no source names comes off', (await signedReq('POST', ADMIN_SK, { feedUrl: OLD_FIND, decision: null })).status, 200);
t.ok('route: then it is no longer listed', !(await (await signedReq('GET', ADMIN_SK)).json()).finds?.some((f) => f.feedUrl === OLD_FIND));
t.equal('route: a word on a feed not on the list is a 404', (await signedReq('POST', ADMIN_SK, { feedUrl: 'https://example.com/not-found.xml', decision: 'yes' })).status, 404);
t.equal('route: a yes on a playlist its maker deleted is a 409, and changes nothing',
  [(await signedReq('POST', ADMIN_SK, { feedUrl: DELETED_FIND, decision: 'yes' })).status, (await (await signedReq('GET', ADMIN_SK)).json()).finds?.find((f) => f.feedUrl === DELETED_FIND)?.state], [409, 'withdrawn']);
await decisionsMod.setCollectDecision({ feedUrl: DELETED_FIND, source: 'pointer', title: null, foundAt: null }, null, ADMIN_PK);
t.equal('route: a bad word is a 400', (await signedReq('POST', ADMIN_SK, { feedUrl: REAL_MUSICL, decision: 'maybe' })).status, 400);
t.equal('route: a whole host needs its own yes (409), a bad site is a 400, and neither is saved',
  [(await signedReq('POST', ADMIN_SK, { addSite: 'github.io' })).status, (await signedReq('POST', ADMIN_SK, { addSite: '*.example.com' })).status, (await (await signedReq('GET', ADMIN_SK)).json()).sites], [409, 400, []]);
t.equal('route: a non-admin cannot allow a site', (await signedReq('POST', other, { addSite: 'example.com/a/' })).status, 403);
t.equal('route: an unsigned word is a 401', (await fetch(ROUTE, { method: 'POST', headers: { 'content-type': 'application/json', 'x-real-ip': IP }, body: '{}' })).status, 401);
t.equal('route: a non-admin is a 403', (await signedReq('GET', other)).status, 403);
// The server keeps a run 10 minutes, so a second run in that time asks the viewer
// nothing; the wiring part pins the User-Agent on every viewer request in any case.
if (viewerAsked.length) {
  t.ok('viewer: every request named itself', viewerAsked.every((l) => l.endsWith(BRAND.userAgent)),
    JSON.stringify(viewerAsked.filter((l) => !l.endsWith(BRAND.userAgent)).slice(0, 5)));
} else console.log('  (viewer: not asked: the server kept its last run)');

await new Promise((r) => viewer.close(r));
console.log(`\n${t.fails ? `${t.fails} of ${t.count} FAILED` : `all ${t.count} passed`}`);
await exit(t.fails ? 1 : 0);
