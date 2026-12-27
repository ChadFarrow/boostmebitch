// e2e for the Nostr NOTE a boost publishes when the song was played from a PLAYLIST
// (community playlists, Task 16), in a real browser.
//
// TWO RUNS, each against the 3123 server started with its own feed origin, on the command
// line (never in .env.local):
//   COMMUNITY_DB_URL=postgres://postgres:test@localhost:54329/postgres
//   ADMIN_NPUBS=npub1nzwqkakt2cuhrlwfhme3asrvx4s0xfyadm57tkpu2a39t9hqtahs7fsn89
//   NEXT_PUBLIC_COMMUNITY_PLAYLISTS=on NEXT_PUBLIC_COMMUNITY_FEED_ORIGIN=<origin>
//   npm run dev -- -p 3123
//  1. <origin> = https://www.boostmebuddy.com, then `npm run e2e:communitynote`: the Buddy
//     words. Only a playlist on the PRODUCTION Buddy feed origin gets them (`noteBrandFor`),
//     so the local store must mint addresses there. The server reads those playlists from
//     its own store (the /api/playlist short-circuit), never over HTTP; at most it asks
//     www.boostmebuddy.com for a cover that does not exist there (a 404). Sections 0-4.
//  2. <origin> = http://localhost:3123 (the server of e2e-community-ui.mjs), then
//     `npm run e2e:communitynote -- --test-origin`: a TEST store's playlist, as on beta,
//     keeps the deploy's own words and never asks Buddy (final review C1). Sections 0, T1, T2.
// Each run refuses to go on when the server's origin does not fit it. APP_URL overrides
// the server, on this machine only (scripts/local-target.mjs).
//
// THE SECOND SERVER — the Buddy deploy — is started BY THIS SCRIPT, never by hand and never
// production. A BMB-hosted playlist's site-signed note is signed by the Buddy deploy, so the
// test needs one, and it must sign with a key nobody else has:
//   NEXT_PUBLIC_BRAND=buddy SITE_NOSTR_SK=<a key generated per run> next dev -p <free port>
// It runs in a COPY of this working tree (git's tracked and untracked files, never `.env*`,
// `.next` or `node_modules`, which is linked): two `next dev` in one folder share one `.next`
// and compile two different `NEXT_PUBLIC_BRAND`s into the same files. The copy holds no env
// file, so the only key it can sign with is the throwaway one. It and the copy are removed
// at the end, and on any exit.
//
// What it boosts, 100 sats each, through the shipping modal:
//   1. the first song of a playlist stored on the 3123 server (BMB-hosted), as "My feed";
//   2. the same, as "Anonymous", while Buddy's routes cannot be read from the page (Buddy
//      down, or its CORS gone): the stamp ladder posts the note from a ONE-TIME key and says
//      so, never from this deploy's key;
//   3. the same, as "Anonymous", stamped and signed by the LOCAL Buddy server. The page's
//      origin is not one Buddy's CORS allows, so the page's request to Buddy is handed to
//      this script over a CDP binding and POSTed to the local Buddy server; production is
//      never asked. Its stamp address is a local fake (fake-stamp-address.mjs);
//   4. the first song of a community feed that somebody hosts elsewhere, as
//      "My feed": the deploy's own words, with the Heard-on line.
//
// NOTHING LEAVES THIS MACHINE FOR MONEY OR FOR NOSTR, and each half is checked, not intended:
//  - The wallet is a stub NIP-47 service on a local relay (copied from e2e-nwc-relay.mjs),
//    and `/api/item-value` is answered here with one keysend stub node, so every leg is a
//    `pay_keysend` to the stub. The one `pay_invoice` is a note stamp the local fake address
//    minted, which the stub marks paid. There is no real wallet to pay from.
//  - Every WebSocket the page opens to anything but the local relay (or the dev server's own
//    HMR socket) is REDIRECTED to the local relay and recorded. `publishBoostNoteViaSite`
//    publishes to the hard-coded DEFAULT_RELAYS, so without this a site-signed note would
//    land on damus.io and friends.
//  - SECOND GUARD, for a socket the redirect misses: Chrome resolves every public relay host
//    named anywhere in lib/, components/ or app/, and the production hosts of both brands, to
//    NOTFOUND (`--host-resolver-rules`). Measured: `Network.setBlockedURLs` does NOT stop a
//    WebSocket, so it is set too (for HTTP) but is not this guard. The script proves the
//    guard first: an unredirected socket to each relay host must fail to open.
//  - The 3123 server's OWN signing routes (/api/nostr/site-sign, /site-stamp and
//    /zap-receipt-sign) are refused in the page and must never be asked: .env.local holds the real BoostMeBitch
//    site key. A Buddy-worded note signed by it is the failure this task forbids.
// Feed and Podcast Index reads still reach the public network through the 3123 server.
import { spawn, execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRelay } from './local-relay.mjs';
import { createFakeStampAddress } from './fake-stamp-address.mjs';
import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { testServerEnv } from './test-server.mjs';
import { localAppUrl } from './local-target.mjs';
import { PLAYLIST as ELSEWHERE, TWELVE } from './fixed-feeds.mjs';
import { finalizeEvent, generateSecretKey, getPublicKey, nip19, nip44 } from 'nostr-tools';
import { getToken } from 'nostr-tools/nip98';
import { BRANDS } from '../lib/brand.ts';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const APP = localAppUrl('http://localhost:3123');
await requireApp(APP, `Nothing is serving ${APP}. Start the dev server (see the top of this file).`);

const BUDDY = BRANDS.buddy;
const BITCH = BRANDS.bmb;
const BITCH_SITE_PK = nip19.decode(BITCH.siteNpub).data;
const BUDDY_REAL_PK = nip19.decode(BUDDY.siteNpub).data;
const SONG_SOURCE = TWELVE.url;
/** A playlist that somebody hosts elsewhere: not in this site's store, and not under Buddy's address. */
const COMMUNITY_FEED = ELSEWHERE.url;
const STUB_NODE = `02${'ab'.repeat(32)}`;
// A `wss://` publish relay that exists nowhere: the summary receipt is minted only for
// `wss://` relays, so the hosted sections use this one and the redirect delivers it locally.
const FAKE_WSS = 'wss://relay.e2e.invalid';

const TEST_ORIGIN = process.argv.includes('--test-origin');
const t = checker();
const section = (s) => console.log(`\n--- ${s} ---`);
const ip = () => `10.93.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`;

// ---- the hosts no socket and no request from the page may reach ------------------------
const scanHosts = () => {
  const hosts = new Set();
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) { walk(p); continue; }
      if (!/\.(ts|tsx)$/.test(name)) continue;
      for (const m of readFileSync(p, 'utf8').matchAll(/wss:\/\/([a-z0-9.-]+\.[a-z]{2,})/gi)) hosts.add(m[1].toLowerCase());
    }
  };
  for (const d of ['lib', 'components', 'app']) walk(join(REPO, d));
  return [...hosts].sort();
};
const RELAY_HOSTS = scanHosts();
const PRODUCTION_HOSTS = ['www.boostmebuddy.com', 'boostmebuddy.com', 'www.boostmebitch.com', 'boostmebitch.com', 'beta.boostmebitch.com'];
const NOTFOUND_HOSTS = [...RELAY_HOSTS, ...PRODUCTION_HOSTS, new URL(FAKE_WSS).host];

// ---- the local Buddy server, in a copy of this working tree --------------------------------
const buddySk = generateSecretKey();
const BUDDY_TEST_PK = getPublicKey(buddySk);
const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer();
  s.once('error', reject);
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});
const BUDDY_PORT = Number(process.env.BUDDY_PORT) || await freePort();
// The Buddy server's stamp address: a local fake, so a stamp is an invoice nobody can pay
// for real. The --test-origin run asks no stamp of anyone, so it starts none.
const stampAddr = TEST_ORIGIN ? null : createFakeStampAddress({ name: 'stamp' });
if (stampAddr) await stampAddr.ready;
const LOCAL_BUDDY = `http://localhost:${BUDDY_PORT}`;
// The --test-origin run never asks Buddy, so it starts no Buddy server.
const buddyDir = TEST_ORIGIN ? null : mkdtempSync(join(tmpdir(), `bmb-e2e-buddy-${process.env.CLAUDE_CODE_SESSION_ID || 'local'}-`));
let buddy = null;
let buddyStopped = false;
const stopBuddySync = () => {
  if (buddyStopped) return;
  buddyStopped = true;
  if (buddy?.pid) { try { process.kill(-buddy.pid, 'SIGKILL'); } catch { /* gone */ } }
  if (buddyDir) { try { rmSync(buddyDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* best effort */ } }
};
// BEFORE the copy and the spawn. The Buddy server is DETACHED (its own process group), so
// nothing stops it but this hook. `cdp.mjs` turns Ctrl-C into `process.exit` only once
// Chrome starts; a Ctrl-C before that skipped every `exit` hook and left `next dev`
// running on its port, in a copy of the tree under $TMPDIR (final review L210).
process.on('exit', stopBuddySync);
process.on('SIGINT', () => process.exit(130));
process.on('SIGTERM', () => process.exit(143));
const buddyLog = buddyDir ? join(buddyDir, 'e2e-buddy-server.log') : null;
if (buddyDir) {
  // A copy of `npm run e2e` is no git checkout: the runner wrote down what is in it.
  const listed = join(REPO, '.e2e-files');
  const files = (existsSync(listed) ? JSON.parse(readFileSync(listed, 'utf8')) : execFileSync('git', ['ls-files', '-co', '--exclude-standard', '-z'], { cwd: REPO, encoding: 'utf8' }).split('\0'))
    .filter((f) => f && !/(^|\/)\.env/.test(f) && !f.startsWith('.next/') && !f.startsWith('node_modules/') && existsSync(join(REPO, f)));
  for (const f of files) {
    mkdirSync(dirname(join(buddyDir, f)), { recursive: true });
    copyFileSync(join(REPO, f), join(buddyDir, f));
  }
  symlinkSync(join(REPO, 'node_modules'), join(buddyDir, 'node_modules'));
  const logFd = openSync(buddyLog, 'w');
  buddy = spawn(process.execPath, [join(buddyDir, 'node_modules/next/dist/bin/next'), 'dev', '-p', String(BUDDY_PORT)], {
    cwd: buddyDir,
    // A minimal environment: nothing of this shell's, no key but the throwaway one.
    env: testServerEnv({
      PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR ?? tmpdir(),
      NEXT_TELEMETRY_DISABLED: '1',
      NEXT_PUBLIC_BRAND: 'buddy',
      SITE_NOSTR_SK: Buffer.from(buddySk).toString('hex'),
      SITE_STAMP_LNADDRESS: stampAddr.address,
    }),
    detached: true,
    stdio: ['ignore', logFd, logFd],
  });
}
const stopBuddy = async () => {
  if (buddyStopped) return;
  if (buddy?.pid && buddy.exitCode === null) {
    const gone = new Promise((r) => buddy.once('exit', r));
    try { process.kill(-buddy.pid, 'SIGTERM'); } catch { /* gone */ }
    await Promise.race([gone, wait(8000)]);
  }
  stopBuddySync();
};
let browserPage = null;
// CDP `Browser.close` first, as the machine's rules ask: the SIGTERM `cdp.mjs` sends
// left Chrome's crashpad handler running as an orphan. It can still outlive a run, so
// look for one with `ps` afterwards (docs/testing.md).
const finish = async (code) => {
  if (browserPage) {
    try { await Promise.race([browserPage.send('Browser.close'), wait(3000)]); } catch { /* the socket closes with it */ }
    await wait(1000);
  }
  await stopBuddy();
  try { await stampAddr?.close(); } catch { /* already closed */ }
  await exit(code);
};
if (buddyDir) console.log(`  local Buddy server: ${LOCAL_BUDDY} (NEXT_PUBLIC_BRAND=buddy, a throwaway SITE_NOSTR_SK), in ${buddyDir}`);
else console.log('  --test-origin: no Buddy server (nothing in this run may ask Buddy)');

// ---- the local relay: notes, the wallet's requests and replies ------------------------
const published = [];
const relay = createRelay({ port: 0, log: null, onEvent: (e) => published.push(e) });
const PORT = await relay.ready;
const LOCAL = `ws://127.0.0.1:${PORT}`;

// ---- a stub NIP-47 wallet (e2e-nwc-relay.mjs), recording every payment's params --------
const walletSk = generateSecretKey();
const walletPub = getPublicKey(walletSk);
const clientSk = generateSecretKey();
const clientPub = getPublicKey(clientSk);
const conversation = nip44.getConversationKey(walletSk, clientPub);
const wallet = { payments: [] };
const METHODS = ['get_info', 'get_balance', 'pay_keysend', 'pay_invoice'];
const walletWs = new WebSocket(LOCAL);
const signAndSend = (tmpl) => walletWs.send(JSON.stringify(['EVENT', finalizeEvent({ created_at: Math.floor(Date.now() / 1000), ...tmpl }, walletSk)]));
const answerFor = (method, params) => {
  if (method === 'get_info') return { methods: METHODS, alias: 'stub', pubkey: walletPub, network: 'mainnet', block_height: 1, block_hash: '00', color: '#000000' };
  if (method === 'get_balance') return { balance: 1_000_000 * 1000 };
  if (method === 'pay_keysend' || method === 'pay_invoice') {
    // A stamp invoice is "paid" at the fake address, so Buddy's verify link says settled.
    const stamp = method === 'pay_invoice' && !!stampAddr?.markPaid(params?.invoice);
    wallet.payments.push({ method, params, stamp });
    return { preimage: 'ab'.repeat(32) };
  }
  return null;
};
walletWs.onmessage = (m) => {
  const msg = JSON.parse(m.data);
  if (msg[0] !== 'EVENT' || msg[1] !== 'wallet') return;
  const e = msg[2];
  const { method, params } = JSON.parse(nip44.decrypt(e.content, conversation));
  const result = answerFor(method, params);
  const body = result
    ? { result_type: method, result }
    : { result_type: method, result: null, error: { code: 'NOT_IMPLEMENTED', message: `${method} is not stubbed` } };
  signAndSend({ kind: 23195, tags: [['p', clientPub], ['e', e.id]], content: nip44.encrypt(JSON.stringify(body), conversation) });
};
await new Promise((resolve, reject) => { walletWs.onopen = resolve; walletWs.onerror = reject; });
walletWs.send(JSON.stringify(['REQ', 'wallet', { kinds: [23194], '#p': [walletPub] }]));
signAndSend({ kind: 13194, tags: [['encryption', 'nip44_v2']], content: METHODS.join(' ') });
const NWC_URI = `nostr+walletconnect://${walletPub}?relay=${LOCAL}&secret=${Buffer.from(clientSk).toString('hex')}`;
/** The boostagram JSON a keysend carried in TLV 7629169. */
const boostagramOf = (p) => {
  const rec = (p?.params?.tlv_records ?? []).find((r) => Number(r.type) === 7629169);
  try { return rec ? JSON.parse(Buffer.from(rec.value, 'hex').toString('utf8')) : null; } catch { return null; }
};

// ---- two throwaway keys: the playlist's maker, and the listener who boosts -------------
const makerSk = generateSecretKey();
const makerPk = getPublicKey(makerSk);
const makerNpub = nip19.npubEncode(makerPk);
const userSk = generateSecretKey();
const userPk = getPublicKey(userSk);
const userNpub = nip19.npubEncode(userPk);

// ---- a playlist stored on the 3123 server, made by the maker ---------------------------
const nodeIp = ip();
const src = await fetch(`${APP}/api/playlist?url=${encodeURIComponent(SONG_SOURCE)}&limit=40`, { headers: { 'x-real-ip': nodeIp } })
  .then((r) => r.json()).catch(() => ({}));
const resolved = [...new Map((src.episodes ?? [])
  .filter((e) => !e.unresolved && e.guid && e.podcastGuid && e.title)
  .map((e) => [e.guid, e])).values()];
// The first song is one whose album is titled differently from it, so "the header names
// the album, not the song or the playlist" can tell the three apart.
const lead = resolved.find((e) => e.feedTitle && e.feedTitle !== e.title);
const real = lead ? [lead, ...resolved.filter((e) => e !== lead)].slice(0, 12) : [];
t.ok('twelve real songs to store, led by one whose album has its own title', real.length === 12, `got ${real.length}; the server gave ${JSON.stringify({ rows: src.episodes?.length, resolved: resolved.length, notFound: src.notFound, couldNotAsk: src.couldNotAsk, error: src.error })}`);
const PLAYLIST_TITLE = `e2e note playlist ${Math.random().toString(36).slice(2, 7)}`;
const draft = { title: PLAYLIST_TITLE, description: 'made by e2e-community-note', artUrl: null, songs: real.map((e) => ({ feedGuid: e.podcastGuid, itemGuid: e.guid })) };
const signAs = (sk) => (e) => finalizeEvent(e, sk);
const created = await (async () => {
  const url = `${APP}/api/community-playlists`;
  const payload = { draft };
  const token = await getToken(url, 'POST', signAs(makerSk), true, payload);
  const r = await fetch(url, { method: 'POST', headers: { Authorization: token, 'Content-Type': 'application/json', 'x-real-ip': nodeIp }, body: JSON.stringify(payload) });
  return { status: r.status, ...(await r.json().catch(() => ({}))) };
})();
t.ok('the maker stored a playlist (201)', created.status === 201 && created.id && created.feedUrl, JSON.stringify(created));
if (!created.id) await finish(1);
/** The maker deletes the stored playlist. */
const tidy = async () => {
  const url = `${APP}/api/community-playlists/${created.id}`;
  const token = await getToken(url, 'DELETE', signAs(makerSk), true);
  const r = await fetch(url, { method: 'DELETE', headers: { Authorization: token, 'x-real-ip': nodeIp } });
  return r.status;
};
const HOSTED_ORIGIN = new URL(created.feedUrl).origin;
{
  const fits = TEST_ORIGIN ? HOSTED_ORIGIN !== BUDDY.origin : HOSTED_ORIGIN === BUDDY.origin;
  t.ok(TEST_ORIGIN
    ? `--test-origin: the server's feed origin is a test origin (${HOSTED_ORIGIN}), not ${BUDDY.origin}`
    : `the server's feed origin is ${BUDDY.origin} (the Buddy words need it)`, fits,
  `restart the 3123 server with NEXT_PUBLIC_COMMUNITY_FEED_ORIGIN=${TEST_ORIGIN ? 'http://localhost:3123' : BUDDY.origin} (see the top of this file)`);
  if (!fits) { await tidy(); await finish(1); }
}
const stored = await fetch(`${APP}/api/playlist?url=${encodeURIComponent(created.feedUrl)}&limit=5`, { headers: { 'x-real-ip': nodeIp } }).then((r) => r.json());
const PL_GUID = stored.podcast?.podcastGuid;
const song = stored.episodes?.[0];
t.ok('the stored playlist reads back with a guid and its first song', !!PL_GUID && song?.guid === real[0].guid, JSON.stringify({ PL_GUID, first: song?.guid }));
console.log(`  stored playlist ${created.id} on ${HOSTED_ORIGIN}; first song "${song?.title}" from "${song?.feedTitle}"`);

// ---- the local Buddy server is up, and signs as the throwaway key -----------------------
if (buddyDir) {
  let up = false;
  for (let i = 0; i < 240 && !up; i++) {
    const r = await fetch(`${LOCAL_BUDDY}/.well-known/nostr.json?name=_`, { signal: AbortSignal.timeout(30000) }).catch(() => null);
    if (r?.ok) {
      const j = await r.json().catch(() => ({}));
      up = true;
      t.equal("the local Buddy server's site key is the throwaway one", j.names?._, BUDDY_TEST_PK);
    } else {
      if (buddy.exitCode !== null) break;
      await wait(500);
    }
  }
  if (!up) {
    t.fail('the local Buddy server came up', readFileSync(buddyLog, 'utf8').slice(-2000));
    await finish(1);
  }
  t.ok('...and it is not the real Buddy key', BUDDY_TEST_PK !== BUDDY_REAL_PK);
}

// ---- the browser ------------------------------------------------------------------------
const { page } = await launchChrome({
  name: `communitynote-${process.env.CLAUDE_CODE_SESSION_ID || 'local'}`,
  args: ['--disable-gpu', `--host-resolver-rules=${NOTFOUND_HOSTS.map((h) => `MAP ${h} ~NOTFOUND`).join(', ')}`],
});
browserPage = page;
const { send, on } = page;
const js = page.jsOrThrow;
await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
await send('Network.setBlockedURLs', { urls: NOTFOUND_HOSTS.flatMap((h) => [`*://${h}/*`, `*://${h}:*`]) });

// A window.nostr indistinguishable from an extension, over a CDP binding (e2e-favorites.mjs).
await send('Runtime.addBinding', { name: 'bmbSigner' });
// The Buddy hand-off: the page's request to Buddy, POSTed to the LOCAL Buddy server.
await send('Runtime.addBinding', { name: 'bmbBuddy' });
// What the page did, kept HERE: a page record would be wiped by every navigation.
await send('Runtime.addBinding', { name: 'bmbRecord' });
const rec = { ws: [], events: [], sign: [] };
const buddyAsked = [];
on(async (m) => {
  if (m.method !== 'Runtime.bindingCalled') return;
  const { name, payload } = m.params;
  if (name === 'bmbRecord') {
    const r = JSON.parse(payload);
    rec[r.type]?.push(r);
    return;
  }
  if (name === 'bmbSigner') {
    const { rid, fn, args } = JSON.parse(payload);
    let out, err = null;
    try {
      if (fn === 'getPublicKey') out = userPk;
      else if (fn === 'signEvent') out = finalizeEvent(args[0], userSk);
      else err = `no such method ${fn}`;
    } catch (e) { err = String(e?.message ?? e); }
    await js(`window.__bmbResolve(${JSON.stringify(rid)}, ${JSON.stringify({ out, err })})`);
    return;
  }
  if (name === 'bmbBuddy') {
    const { rid, url, body } = JSON.parse(payload);
    let out;
    const m2 = /^https:\/\/www\.boostmebuddy\.com(\/api\/nostr\/(?:site-sign|site-stamp|zap-receipt-sign))$/.exec(url);
    if (!m2) {
      out = { status: 599, text: '{"error":"e2e: not a Buddy signing route"}' };
    } else {
      // Production is never asked: the path goes to the local Buddy server.
      try {
        const r = await fetch(`${LOCAL_BUDDY}${m2[1]}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, signal: AbortSignal.timeout(60000) });
        out = { status: r.status, text: await r.text() };
      } catch (e) { out = { status: 599, text: JSON.stringify({ error: String(e?.message ?? e) }) }; }
      buddyAsked.push({ path: m2[1], body, status: out.status, text: out.text });
    }
    await js(`window.__bmbBuddyResolve(${JSON.stringify(rid)}, ${JSON.stringify(out)})`);
  }
});

// `/api/item-value` answers one keysend stub node, so no leg can pay anyone real.
const VALUE = {
  read: true,
  value: { type: 'lightning', method: 'keysend', recipients: [{ name: 'E2E stub node', type: 'node', address: STUB_NODE, split: 100 }] },
  valueTimeSplits: [],
};
await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/item-value*', requestStage: 'Request' }] });
on(async (m) => {
  if (m.method !== 'Fetch.requestPaused') return;
  await send('Fetch.fulfillRequest', {
    requestId: m.params.requestId,
    responseCode: 200,
    responseHeaders: [{ name: 'content-type', value: 'application/json' }],
    body: Buffer.from(JSON.stringify(VALUE)).toString('base64'),
  });
});

await send('Page.addScriptToEvaluateOnNewDocument', { source: `
  (() => {
    // The signer.
    const waiting = new Map(); let n = 0;
    window.__bmbResolve = (rid, r) => { const p = waiting.get(rid); waiting.delete(rid); if (!p) return; r.err ? p.reject(new Error(r.err)) : p.resolve(r.out); };
    const call = (fn, ...args) => new Promise((resolve, reject) => {
      const rid = 'r' + (++n); waiting.set(rid, { resolve, reject });
      window.bmbSigner(JSON.stringify({ rid, fn, args }));
    });
    window.nostr = { getPublicKey: () => call('getPublicKey'), signEvent: (e) => call('signEvent', e) };

    // Every socket goes to the local relay, except the dev server's own (HMR).
    const LOCAL = ${JSON.stringify(LOCAL)};
    const record = (r) => { try { window.bmbRecord(JSON.stringify(r)); } catch {} };
    const Real = window.WebSocket;
    class Redirecting extends Real {
      constructor(url, protocols) {
        const asked = String(url);
        let keep = asked.startsWith(LOCAL);
        try { keep = keep || new URL(asked).host === location.host; } catch {}
        super(keep ? asked : LOCAL, protocols);
        this.__asked = asked;
        record({ type: 'ws', asked, to: keep ? asked : LOCAL });
      }
      send(d) {
        try {
          if (typeof d === 'string' && d.startsWith('["EVENT"')) {
            const e = JSON.parse(d)[1];
            record({ type: 'events', asked: this.__asked, to: this.url, kind: e.kind, id: e.id });
          }
        } catch {}
        return super.send(d);
      }
    }
    window.WebSocket = Redirecting;

    // The signing routes, the stamp's included: this deploy's are refused; Buddy's are
    // unreadable ('nocors', what a browser sees while Buddy cannot be reached) or handed
    // to the script, which asks the LOCAL Buddy server ('proxy').
    const buddyWaiting = new Map(); let b = 0;
    window.__bmbBuddyResolve = (rid, r) => { const p = buddyWaiting.get(rid); buddyWaiting.delete(rid); if (p) p(r); };
    const real = window.fetch;
    window.fetch = function (input, init) {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url ?? '';
      let abs = url;
      try { abs = new URL(url, location.href).href; } catch {}
      if (/\\/api\\/nostr\\/(site-sign|site-stamp|zap-receipt-sign)(\\?|$)/.test(abs)) {
        let mode = 'nocors';
        try { mode = localStorage.getItem('__e2eBuddy') || 'nocors'; } catch {}
        record({ type: 'sign', url: abs, body: typeof init?.body === 'string' ? init.body : null, mode });
        if (abs.startsWith(location.origin)) return Promise.reject(new TypeError('e2e: this deploy signs nothing here'));
        if (mode !== 'proxy') return Promise.reject(new TypeError('Failed to fetch'));
        return new Promise((resolve) => {
          const rid = 'b' + (++b); buddyWaiting.set(rid, resolve);
          window.bmbBuddy(JSON.stringify({ rid, url: abs, body: init?.body ?? null }));
        }).then((r) => new Response(r.text, { status: r.status, headers: { 'content-type': 'application/json' } }));
      }
      return real.call(this, input, init);
    };
  })();
` });

// ---- helpers ----------------------------------------------------------------------------
const until = async (expr, ms = 20000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await js(`!!(${expr})`).catch(() => false)) return true; await wait(250); }
  return false;
};
const untilNode = async (fn, ms = 20000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return true; await wait(150); }
  return false;
};
const go = async (path) => { await send('Page.navigate', { url: `${APP}${path}` }); await wait(1200); };
const dialogText = () => js(`document.querySelector('[role="dialog"]')?.innerText ?? ''`);
const pressInDialog = (re) => js(`(() => {
  const b = [...(document.querySelector('[role="dialog"]')?.querySelectorAll('button') ?? [])].find((x) => ${re}.test(x.innerText) && !x.disabled);
  if (!b) return false; b.click(); return true; })()`);
const seed = (shareAs, relays) => js(`(() => {
  localStorage.setItem('bmb:relays', ${JSON.stringify(JSON.stringify(relays))});
  localStorage.setItem('bmb:npub', ${JSON.stringify(userNpub)});
  localStorage.setItem('bmb:signer', 'nip07');
  localStorage.setItem('bmb:nwc_uri', ${JSON.stringify(NWC_URI)});
  localStorage.setItem('bmb:share_nostr', '1');
  localStorage.setItem('bmb:share_nostr_as', ${JSON.stringify(shareAs)});
  localStorage.setItem('bmb:fav_privacy:${userNpub}', 'off');
  return 1; })()`);
const tagsOf = (e, name) => (e?.tags ?? []).filter((x) => x[0] === name);
const tag1 = (e, name) => tagsOf(e, name)[0] ?? null;
const BUDDY_WORDS = /boostmebuddy|boost ?me ?buddy/i;
const BITCH_WORDS = /boostmebitch|boost ?me ?bitch/i;
const wordsIn = (e) => `${e?.content ?? ''}\n${JSON.stringify(e?.tags ?? [])}`;
/** The note's one sentence (`boostSentence`): "<sender> boosted N sats to <what>[ by …][ from …] via <app>". */
const sentenceOf = (e) => (e?.content.split('\n') ?? []).find((l) => / boosted \d+ sats\b/.test(l)) ?? '';
const ONE_TIME = (brand) => `Posted from a one-time key, not ${brand.displayName}`;
const parse = (s) => { try { return JSON.parse(s ?? 'null'); } catch { return null; } };
/** The note as published, for the log: the body, then the tags. */
const show = (e) => {
  if (!e) return;
  for (const l of e.content.split('\n')) console.log(`    | ${l}`);
  for (const x of e.tags) console.log(`    # ${JSON.stringify(x)}`);
};
/** Every URL hint a summary-receipt request carries: a site spec's refs, or a signed 9734's `i` tags. */
const receiptHints = (body) => {
  const b = parse(body);
  if (b?.spec) return [b.spec.refs?.podcastUrl, b.spec.refs?.episodeUrl].filter(Boolean);
  if (b?.request) return (b.request.tags ?? []).filter((x) => x[0] === 'i' && x[2]).map((x) => x[2]);
  return [];
};

/**
 * Open `feedUrl` as a playlist, press BOOST on the row titled `title`, send 100 sats with
 * the share picker on `shareAs`. `buddy` is how the page treats Buddy's signing routes:
 * 'nocors' (unreadable) or 'proxy' (handed to the local Buddy server). Returns once the
 * publish status settles (published, or failed).
 */
async function boostSong(feedUrl, title, shareAs, { buddy = 'nocors', relays = [LOCAL] } = {}) {
  await go('/');
  await seed(shareAs, relays);
  await js(`localStorage.setItem('__e2eBuddy', ${JSON.stringify(buddy)}); 1`);
  await go(`/?playlist=${encodeURIComponent(feedUrl)}`);
  const row = `[...document.querySelectorAll('ul.divide-y > li')].find((li) => li.innerText.includes(${JSON.stringify(title)}))`;
  const listed = await until(`${row}?.querySelector('button.btn-bolt-soft')`, 60000);
  t.ok(`the row "${title}" has a BOOST button`, listed);
  if (!listed) return false;
  await js(`${row}.querySelector('button.btn-bolt-soft').click()`);
  t.ok('the boost modal opens', await until(`document.querySelector('[role="dialog"]')`, 20000));
  await js(`(() => {
    const i = document.querySelector('[role="dialog"] input[inputmode="numeric"]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, '100');
    i.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
  t.ok('Send 100 sats is live', await until(`[...document.querySelectorAll('[role="dialog"] button')].some((b) => /send 100 sat/i.test(b.innerText) && !b.disabled)`, 30000), await dialogText());
  await pressInDialog('/send 100 sat/i');
  const settled = await until(`/Published to|Note not posted/.test(document.querySelector('[role="dialog"]')?.innerText ?? '')`, 60000);
  t.ok('the note publish settles (published or failed)', settled, await dialogText());
  return settled;
}
const newNote = async (before, ms = 8000) => {
  await untilNode(() => published.slice(before).some((e) => e.kind === 1 && tagsOf(e, 't').some((x) => x[1] === 'boostagram')), ms);
  return published.slice(before).filter((e) => e.kind === 1 && tagsOf(e, 't').some((x) => x[1] === 'boostagram')).at(-1) ?? null;
};

// ---- 0. the second guard holds before anything is published -------------------------------
section('0. the second guard: an unredirected socket to any public relay cannot open');
await go('/');
{
  // From a worker: it has the browser's own WebSocket, not the page's fence (`pageFence`), which sends
  // each of these to a relay on this machine. The last one is the control: this machine does open.
  const ask = `onmessage = ({ data }) => Promise.all(data.map((url) => new Promise((r) => {
    let w; try { w = new WebSocket(url); } catch { r([url, 'threw']); return; }
    const t = setTimeout(() => { try { w.close(); } catch {} r([url, 'timeout']); }, 6000);
    w.onopen = () => { clearTimeout(t); w.close(); r([url, 'OPEN']); };
    w.onerror = () => { clearTimeout(t); r([url, 'error']); };
  }))).then(postMessage)`;
  const results = await js(`new Promise((r) => {
    const w = new Worker(URL.createObjectURL(new Blob([${JSON.stringify(ask)}], { type: 'text/javascript' })));
    w.onmessage = (e) => { w.terminate(); r(e.data); }; w.onerror = (e) => r([['the worker', String(e.message)]]);
    w.postMessage(${JSON.stringify([...RELAY_HOSTS.map((h) => `wss://${h}`), LOCAL])});
  })`);
  console.log(`  ${RELAY_HOSTS.length} relay hosts named in lib/, components/, app/: ${RELAY_HOSTS.join(', ')}`);
  t.equal('none of them opens, and this machine does', results.filter(([, r]) => r === 'OPEN').map(([url]) => url), [LOCAL]);
}

if (TEST_ORIGIN) {
  // ---- T1. a TEST store's playlist, "My feed" ---------------------------------------------
  section("T1. a song from a playlist on a TEST origin (as on beta), shared to my feed: the deploy's own words, never Buddy's");
  let before = published.length;
  let signBefore = rec.sign.length;
  await boostSong(created.feedUrl, song.title, 'self', { relays: [FAKE_WSS] });
  const t1 = await newNote(before);
  t.ok('a kind:1 boost note reached the LOCAL relay', !!t1);
  show(t1);
  t.equal('it is signed by the listener', t1?.pubkey, userPk);
  t.equal('client = BoostMeBitch, not BoostMeBuddy', tag1(t1, 'client'), ['client', BITCH.wireName]);
  t.ok('no Buddy word anywhere in the note', !BUDDY_WORDS.test(wordsIn(t1)), wordsIn(t1));
  t.ok(`imeta is on ${BITCH.origin}/api/og/boost.png?`, tag1(t1, 'imeta')?.[1]?.startsWith(`url ${BITCH.origin}/api/og/boost.png?`), JSON.stringify(tag1(t1, 'imeta')));
  t.ok("the default sender name is the deploy's own", t1?.content.includes(`${BITCH.senderName} boosted 100 sats`), t1?.content);
  const sentenceT1 = sentenceOf(t1);
  t.ok(`the sentence names the song, then the playlist it was heard on, via ${BITCH.wireName}`,
    sentenceT1.startsWith(`${BITCH.senderName} boosted 100 sats to ${song.title}`) && sentenceT1.endsWith(` from ${PLAYLIST_TITLE} via ${BITCH.wireName}`), sentenceT1);
  t.ok(`🎧 Heard on ${PLAYLIST_TITLE} by nostr:<maker npub>`, t1?.content.includes(`🎧 Heard on ${PLAYLIST_TITLE} by nostr:${makerNpub}`), t1?.content);
  // The body prints no playlist link (Chad, 2026-11-19); the playlist's i tag
  // keeps it as its hint, on the origin where the playlist exists.
  t.ok("the body prints no playlist link", !t1?.content.includes(`/?podcast=${encodeURIComponent(PL_GUID)}`), t1?.content);
  t.equal(`the playlist's i tag hint is on the test origin (${HOSTED_ORIGIN}), where it exists`,
    tagsOf(t1, 'i').find((x) => x[1] === `podcast:guid:${PL_GUID}`)?.[2], `${HOSTED_ORIGIN}/?podcast=${encodeURIComponent(PL_GUID)}`);
  const askedT1 = rec.sign.slice(signBefore);
  t.equal("the summary receipt was asked of THIS deploy's route only (refused here), never Buddy's", askedT1.map((x) => x.url), [`${APP}/api/nostr/zap-receipt-sign`]);
  // The deploy's own brand builds the receipt's hints with `showShareUrl({ podcastGuid })`
  // (`receiptRefUrls`): this origin's `?podcast=` links to the SONG's own feed. #631 made a
  // playlist's app link `?playlist=`; a hint signed into a receipt must keep `?podcast=`.
  const hintsT1 = receiptHints(askedT1[0]?.body);
  const ownT1 = `${APP}/?podcast=${encodeURIComponent(song.podcastGuid)}`;
  t.ok(`its URL hints are ${ownT1} and its &episode= form, never ?playlist=`, hintsT1.includes(ownT1) && hintsT1.every((h) => h.startsWith(ownT1)), JSON.stringify(hintsT1));

  // ---- T2. a TEST store's playlist, "Anonymous" ---------------------------------------------
  section("T2. Anonymous, a playlist on a TEST origin: the note goes to THIS deploy's signing route, never Buddy's production one");
  before = published.length;
  const paidBefore = wallet.payments.length;
  signBefore = rec.sign.length;
  await boostSong(created.feedUrl, song.title, 'site', { relays: [FAKE_WSS] });
  t.ok('the payment went out', wallet.payments.length - paidBefore === 1, `payments +${wallet.payments.length - paidBefore}`);
  const askedT2 = rec.sign.slice(signBefore);
  t.equal("the page asked THIS deploy's receipt and stamp routes and no other (the page refuses them: .env.local holds the real key)",
    askedT2.map((x) => x.url), [`${APP}/api/nostr/zap-receipt-sign`, `${APP}/api/nostr/site-stamp`]);
  const tmplT2 = parse(askedT2[1]?.body)?.template;
  t.equal('the note template says client BoostMeBitch', tag1(tmplT2, 'client'), ['client', BITCH.wireName]);
  t.ok('the template has no Buddy word', !!tmplT2 && !BUDDY_WORDS.test(wordsIn(tmplT2)), wordsIn(tmplT2));
  t.ok(`the template's imeta is on ${BITCH.origin}`, tag1(tmplT2, 'imeta')?.[1]?.startsWith(`url ${BITCH.origin}/api/og/boost.png?`), JSON.stringify(tag1(tmplT2, 'imeta')));
  t.ok("the template names the deploy's own anonymous sender", tmplT2?.content?.includes(`${BITCH.senderName} boosted 100 sats`), tmplT2?.content);
  t.ok(`the modal says a one-time key posted it (only because this test refuses the stamp), not ${BITCH.displayName}`, (await dialogText()).includes(ONE_TIME(BITCH)), await dialogText());
  const nT2 = await newNote(before);
  t.ok('the note reached the LOCAL relay', !!nT2);
  t.ok('signed by a one-time key: not the listener, not either real site key', !!nT2 && ![userPk, BITCH_SITE_PK, BUDDY_REAL_PK].includes(nT2.pubkey), nT2?.pubkey);
  t.equal('over the same template the site would have signed', nT2?.content, tmplT2?.content);
} else {
  // ---- 1. a BMB-hosted playlist, "My feed" -------------------------------------------------
  section('1. a song from a playlist BMB hosts, shared to my feed: Buddy\'s words, the album, the Heard-on line');
  let before = published.length;
  let paidBefore = wallet.payments.length;
  let signBefore = rec.sign.length;
  await boostSong(created.feedUrl, song.title, 'self', { relays: [FAKE_WSS] });
  const n1 = await newNote(before);
  t.ok('a kind:1 boost note reached the LOCAL relay', !!n1);
  show(n1);
  t.equal('it is signed by the listener', n1?.pubkey, userPk);
  const sentence1 = sentenceOf(n1);
  t.ok(`the sentence names the song, then the playlist it was heard on: "… to ${song.title} … from ${PLAYLIST_TITLE}"`,
    sentence1.startsWith(`${BUDDY.senderName} boosted 100 sats to ${song.title}`) && sentence1.includes(` from ${PLAYLIST_TITLE} via `), sentence1);
  t.ok(`it ends "via ${BUDDY.wireName}": the note brand's name, not the boostagram's app_name (decision 17)`, sentence1.endsWith(` via ${BUDDY.wireName}`), sentence1);
  t.ok(`🎧 Heard on ${PLAYLIST_TITLE} by nostr:<maker npub>`, n1?.content.includes(`🎧 Heard on ${PLAYLIST_TITLE} by nostr:${makerNpub}`), n1?.content);
  const lines1 = n1?.content.split('\n') ?? [];
  const heard1 = lines1.indexOf(`🎧 Heard on ${PLAYLIST_TITLE} by nostr:${makerNpub}`);
  // Chad, 2026-11-29: the note's one link line is the playlist's page, with no
  // scheme, on the hosted origin (`noteSiteLine`) — a block of its own after
  // Heard-on, and never the `https://…/?podcast=` link a client draws a card for.
  const playlistLine1 = `${new URL(HOSTED_ORIGIN).host}/?playlist=${encodeURIComponent(PL_GUID)}`;
  t.ok(`the link line after Heard-on is the playlist page with no scheme: ${playlistLine1}`, lines1[heard1 + 1] === ''
    && lines1[heard1 + 2] === playlistLine1
    && !n1?.content.includes(`/?podcast=${encodeURIComponent(PL_GUID)}`), n1?.content);
  t.equal(`the playlist's i tag hint is on the hosted origin (${HOSTED_ORIGIN})`,
    tagsOf(n1, 'i').find((x) => x[1] === `podcast:guid:${PL_GUID}`)?.[2], `${HOSTED_ORIGIN}/?podcast=${encodeURIComponent(PL_GUID)}`);
  t.ok('the Heard-on line is a block of its own under the sentence (one blank line between)',
    heard1 > 0 && heard1 === lines1.indexOf(sentence1) + 2 && lines1[heard1 - 1] === '', n1?.content);
  // The `https://…/?podcast=<album>` listen link left the body on 2026-11-22 (docs/nostr.md,
  // "ONE link in the body"); the song's page stays in the `r` tag, checked below.
  t.equal("the playlist line is the ONLY page link in the body: no listen link to the song's album, with or without a scheme",
    lines1.filter((l) => /\/\?(?:playlist|album|podcast)=/i.test(l)), [playlistLine1]);
  t.ok("the maker's npub is printed once, not again in the trailing run", (n1?.content.split(`nostr:${makerNpub}`).length ?? 0) - 1 === 1, n1?.content);
  t.ok('a p tag names the maker', tagsOf(n1, 'p').some((x) => x[1] === makerPk), JSON.stringify(tagsOf(n1, 'p')));
  t.equal('client = BoostMeBuddy', tag1(n1, 'client'), ['client', BUDDY.wireName]);
  t.ok(`imeta is on ${BUDDY.origin}/api/og/boost.png?`, tag1(n1, 'imeta')?.[1]?.startsWith(`url ${BUDDY.origin}/api/og/boost.png?`), JSON.stringify(tag1(n1, 'imeta')));
  t.ok('the banner in the body is on Buddy', n1?.content.includes(`${BUDDY.origin}/api/og/boost.png?`), n1?.content);
  t.ok("the default sender name is Buddy's", n1?.content.includes(`${BUDDY.senderName} boosted 100 sats`), n1?.content);
  t.ok('the deep link r tag is on Buddy', tagsOf(n1, 'r').some((x) => x[1].startsWith(`${BUDDY.origin}/?podcast=${encodeURIComponent(song.podcastGuid)}`)), JSON.stringify(tagsOf(n1, 'r')));
  const iTags = tagsOf(n1, 'i').map((x) => x[1]);
  t.equal("the FIRST i tags are the song's own feed, then its item", iTags.slice(0, 2), [`podcast:guid:${song.podcastGuid}`, `podcast:item:guid:${song.guid}`]);
  t.ok("the playlist's own podcast:guid i tag is kept, after them", iTags.indexOf(`podcast:guid:${PL_GUID}`) > 1, JSON.stringify(iTags));
  t.ok('no word of the other brand anywhere in the note', !BITCH_WORDS.test(wordsIn(n1)), wordsIn(n1));
  const asked1 = rec.sign.slice(signBefore);
  t.equal("the summary receipt was asked of Buddy's route, and only there", asked1.map((x) => x.url), [`${BUDDY.origin}/api/nostr/zap-receipt-sign`]);
  const hints1 = receiptHints(asked1[0]?.body);
  t.ok(`its request is the listener's own 9734, with URL hints on ${BUDDY.origin} only`, hints1.length > 0 && hints1.every((h) => h.startsWith(`${BUDDY.origin}/`)), JSON.stringify(hints1));
  const pay1 = wallet.payments.slice(paidBefore);
  t.equal('one payment, a keysend to the stub node', pay1.map((p) => [p.method, p.params?.pubkey]), [['pay_keysend', STUB_NODE]]);
  const bg1 = boostagramOf(pay1[0]);
  t.equal('the boostagram still says app_name BoostMeBitch', bg1?.app_name, BITCH.wireName);
  t.equal("the boostagram's sender name is the deploy's own", bg1?.sender_name, BITCH.senderName);
  t.equal("the boostagram's remote_feed_guid is the song's album", bg1?.remote_feed_guid, song.podcastGuid);

  // ---- 2. "Anonymous", while Buddy's routes cannot be read -----------------------------------
  section("2. Anonymous, Buddy's routes unreadable from the page (Buddy down, or no CORS): a ONE-TIME key posts it, never the bitch key");
  before = published.length;
  paidBefore = wallet.payments.length;
  signBefore = rec.sign.length;
  await boostSong(created.feedUrl, song.title, 'site', { relays: [FAKE_WSS] });
  t.equal('the payment still went out, and no stamp (none was minted)', wallet.payments.slice(paidBefore).map((p) => p.method), ['pay_keysend']);
  t.ok(`the modal says a one-time key posted it, not ${BUDDY.displayName}`, (await dialogText()).includes(ONE_TIME(BUDDY)), await dialogText());
  const asked2 = rec.sign.slice(signBefore);
  t.equal("the page asked Buddy's receipt and stamp routes, and only those", asked2.map((x) => x.url), [`${BUDDY.origin}/api/nostr/zap-receipt-sign`, `${BUDDY.origin}/api/nostr/site-stamp`]);
  const hints2 = receiptHints(asked2[0]?.body);
  t.ok(`the receipt spec's URL hints are on ${BUDDY.origin} only`, hints2.length === 2 && hints2.every((h) => h.startsWith(`${BUDDY.origin}/`)), JSON.stringify(hints2));
  const tmpl2 = parse(asked2[1]?.body)?.template;
  t.equal('the note template says client BoostMeBuddy', tag1(tmpl2, 'client'), ['client', BUDDY.wireName]);
  t.ok("the template's imeta passes Buddy's own banner rule", tag1(tmpl2, 'imeta')?.[1]?.startsWith(`url ${BUDDY.origin}/api/og/boost.png?`), JSON.stringify(tag1(tmpl2, 'imeta')));
  t.ok("the template names Buddy's anonymous sender", tmpl2?.content?.includes(`${BUDDY.senderName} boosted 100 sats`), tmpl2?.content);
  t.ok('the template is within the route limits (4800 / 40 / 4096)',
    (tmpl2?.content?.length ?? 9e9) <= 4800 && (tmpl2?.tags?.length ?? 99) <= 40
    && (tmpl2?.tags ?? []).flat().reduce((s, x) => s + x.length, 0) <= 4096);
  const n2 = await newNote(before);
  t.ok('the note reached the LOCAL relay', !!n2);
  t.ok('signed by a one-time key: not the listener, not any site key', !!n2 && ![userPk, BITCH_SITE_PK, BUDDY_REAL_PK, BUDDY_TEST_PK].includes(n2.pubkey), n2?.pubkey);
  t.equal('over the same template Buddy would have signed', n2?.content, tmpl2?.content);
  t.ok('no word of the other brand anywhere in it', !BITCH_WORDS.test(wordsIn(n2)), wordsIn(n2));
  const bg2 = boostagramOf(wallet.payments.at(-1));
  t.ok("the anonymous boostagram drops sender_id and keeps the deploy's default name", bg2 && bg2.sender_id === undefined && bg2.sender_name === BITCH.senderName && bg2.app_name === BITCH.wireName, JSON.stringify(bg2));

  // ---- 3. "Anonymous", signed by the LOCAL Buddy server --------------------------------------
  section('3. Anonymous, stamped and signed by the local Buddy server (a throwaway key): Buddy signs, nothing else does');
  before = published.length;
  paidBefore = wallet.payments.length;
  const buddyBefore = buddyAsked.length;
  await boostSong(created.feedUrl, song.title, 'site', { buddy: 'proxy', relays: [FAKE_WSS] });
  const n3 = await newNote(before, 15000);
  show(n3);
  const asked3 = buddyAsked.slice(buddyBefore);
  t.equal('the local Buddy server was asked for the receipt, the stamp, then the note', asked3.map((x) => [x.path, x.status]), [['/api/nostr/zap-receipt-sign', 200], ['/api/nostr/site-stamp', 200], ['/api/nostr/site-sign', 200]]);
  t.equal('a keysend for the boost, then the stamp: an invoice the local fake minted', wallet.payments.slice(paidBefore).map((p) => [p.method, p.stamp]), [['pay_keysend', false], ['pay_invoice', true]]);
  t.ok('...for 1% of 100 sats: 1 sat (1000 msat)', stampAddr.minted.at(-1)?.amount === 1000, JSON.stringify(stampAddr.minted.at(-1)));
  const receipt3 = parse(asked3[0]?.text)?.event;
  t.ok('it answered with a 9735 signed by its throwaway key', receipt3?.kind === 9735 && receipt3?.pubkey === BUDDY_TEST_PK, JSON.stringify(receipt3 && { kind: receipt3.kind, pubkey: receipt3.pubkey }));
  t.ok(`...whose URL hints are on ${BUDDY.origin} only`, (receipt3?.tags ?? []).filter((x) => x[0] === 'i' && x[2]).every((x) => x[2].startsWith(`${BUDDY.origin}/`))
    && (receipt3?.tags ?? []).some((x) => x[0] === 'i' && x[2]), JSON.stringify(receipt3?.tags));
  t.ok('the note reached the LOCAL relay', !!n3);
  t.equal("its author is the local Buddy server's throwaway key", n3?.pubkey, BUDDY_TEST_PK);
  t.ok("a receipt signed by a key other than Buddy's own is NOT quoted (no q tag, no nevent)", !!n3 && !tagsOf(n3, 'q').length && !n3.content.includes('nostr:nevent'), wordsIn(n3));
  t.ok('nor published', !published.some((e) => e.kind === 9735));
  t.equal('client = BoostMeBuddy', tag1(n3, 'client'), ['client', BUDDY.wireName]);
  t.ok(`🎧 Heard on ${PLAYLIST_TITLE} by nostr:<maker npub>`, n3?.content.includes(`🎧 Heard on ${PLAYLIST_TITLE} by nostr:${makerNpub}`), n3?.content);
  t.ok('no word of the other brand anywhere in it', !BITCH_WORDS.test(wordsIn(n3)), wordsIn(n3));
  const sent3 = rec.events.filter((e) => e.id === n3?.id);
  t.ok('the page published it to DEFAULT_RELAYS, and each went to the local relay instead', sent3.length > 0 && sent3.every((e) => e.asked.startsWith('wss://') && e.to.startsWith(LOCAL)), JSON.stringify(sent3));

  // ---- 4. a community feed that somebody hosts elsewhere, "My feed" ---------------------------
  section("4. a song from a community feed hosted elsewhere: the deploy's own words, with the Heard-on line");
  const cf = await fetch(`${APP}/api/playlist?url=${encodeURIComponent(COMMUNITY_FEED)}&limit=10`, { headers: { 'x-real-ip': ip() } }).then((r) => r.json()).catch(() => ({}));
  const cfSong = (cf.episodes ?? []).find((e) => !e.unresolved && e.title && e.podcastGuid && e.guid);
  t.ok('the community feed reads, with a resolved first song', !!cfSong && !!cf.podcast?.title, JSON.stringify({ title: cf.podcast?.title, first: cfSong?.title }));
  before = published.length;
  paidBefore = wallet.payments.length;
  if (cfSong) {
    await boostSong(COMMUNITY_FEED, cfSong.title, 'self');
    const n4 = await newNote(before);
    t.ok('a kind:1 boost note reached the LOCAL relay', !!n4);
    show(n4);
    t.equal('client = BoostMeBitch', tag1(n4, 'client'), ['client', BITCH.wireName]);
    t.ok(`🎧 Heard on ${cf.podcast.title}`, n4?.content.includes(`🎧 Heard on ${cf.podcast.title}`), n4?.content);
    if (cf.podcast.podcastGuid) {
      t.ok('the body prints no playlist link', !n4?.content.includes(`/?podcast=${encodeURIComponent(cf.podcast.podcastGuid)}`), n4?.content);
      t.equal(`the playlist's i tag hint is on ${BITCH.origin}`,
        tagsOf(n4, 'i').find((x) => x[1] === `podcast:guid:${cf.podcast.podcastGuid}`)?.[2], `${BITCH.origin}/?podcast=${encodeURIComponent(cf.podcast.podcastGuid)}`);
      t.ok("the playlist's podcast:guid i tag is kept, after the song's", tagsOf(n4, 'i').findIndex((x) => x[1] === `podcast:guid:${cf.podcast.podcastGuid}`) > 1, JSON.stringify(tagsOf(n4, 'i')));
    }
    const sentence4 = sentenceOf(n4);
    t.ok(`the sentence names the song, then the playlist: "… to ${cfSong.title} … from ${cf.podcast.title} via ${BITCH.wireName}"`,
      sentence4.includes(` boosted 100 sats to ${cfSong.title}`) && sentence4.endsWith(` from ${cf.podcast.title} via ${BITCH.wireName}`), sentence4);
    t.ok('no Buddy words anywhere in the note', !BUDDY_WORDS.test(wordsIn(n4)), wordsIn(n4));
    t.ok(`imeta is on ${BITCH.origin}`, tag1(n4, 'imeta')?.[1]?.startsWith(`url ${BITCH.origin}/api/og/boost.png?`), JSON.stringify(tag1(n4, 'imeta')));
    const bg4 = boostagramOf(wallet.payments.slice(paidBefore)[0]);
    t.equal('the boostagram says app_name BoostMeBitch', bg4?.app_name, BITCH.wireName);
  }
}

// ---- nothing left the machine -------------------------------------------------------------
section('nothing left the machine');
const { events, ws: sockets, sign: signAsked } = rec;
t.ok('every EVENT the page sent went to the local relay', events.length > 0 && events.every((e) => e.to.startsWith(LOCAL)), JSON.stringify(events.filter((e) => !e.to.startsWith(LOCAL))));
t.equal('no socket of any kind reached a public relay', sockets.filter((s) => !s.to.startsWith(LOCAL) && !s.to.includes(new URL(APP).host)), []);
const notes = events.filter((e) => e.kind === 1);
console.log(`  (${sockets.length} sockets, ${events.length} EVENT frames, ${notes.length} of them kind:1, asked for: ${[...new Set(notes.map((e) => e.asked))].join(', ')})`);
console.log(`  (the page asked for ${new Set(sockets.filter((s) => s.to !== s.asked).map((s) => s.asked)).size} other relay URL(s); each went to the local relay instead)`);
if (TEST_ORIGIN) {
  t.equal("Buddy's signing routes were never asked", signAsked.filter((x) => x.url.startsWith(BUDDY.origin)).map((x) => x.url), []);
} else {
  t.equal("this deploy's own signing routes were never asked", signAsked.filter((x) => x.url.startsWith(APP)).map((x) => x.url), []);
}
t.ok('nothing signed by either REAL site key, ever', !published.some((e) => e.pubkey === BITCH_SITE_PK || e.pubkey === BUDDY_REAL_PK));
t.ok('every keysend went to the stub node, and every invoice paid was a stamp the local fake minted', wallet.payments.length > 0
  && wallet.payments.every((p) => (p.method === 'pay_keysend' && p.params?.pubkey === STUB_NODE) || (p.method === 'pay_invoice' && p.stamp)),
  JSON.stringify(wallet.payments.map((p) => [p.method, p.params?.pubkey ?? p.params?.invoice?.slice(0, 24), p.stamp])));

// ---- tidy: the maker deletes the stored playlist; the Buddy server and its copy go --------
t.equal('the maker deleted the stored playlist', await tidy(), 200);

console.log(`\n${t.fails ? `${t.fails} of ${t.count} checks FAILED.` : `All ${t.count} checks passed.`}`);
try { walletWs.close(); relay.close(); } catch { /* already gone */ }
await finish(t.fails ? 1 : 0);
