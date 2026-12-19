// The proof of the test fence (scripts/no-public-relays.mjs): one whole boost, and not one
// byte to a public relay or to BoostBox.
//
// Usage: npm run build && npm run e2e:fence
//
// It starts its own `next start` with `testServerEnv`, as `npm run e2e:server` does, and
// leaves BoostBox at the route's own default, the PUBLIC one: an empty BOOSTBOX_URL falls
// back to it, so only the fence stands between this boost and a real BoostBox entry. The
// wallet is a WebLN stand-in that pays nothing, the payee an LNURL address answered by CDP,
// the relay list one local relay and one public-looking one, the key made for the run.
//
// A fence that is not in the path looks like one with nothing to block, so each side is
// aimed at an outside address first and must count it. Chrome's own log of the sockets it
// opened is the second witness. `--host-resolver-rules` is the belt: if the fence were
// broken, this very script would still send nothing.

import { SEEN_WHATS_NEW, PICK_WEBLN, checker, exit, launchChrome, pageRefusals, wait } from './cdp.mjs';
import { serverRefusals } from './no-public-relays.mjs';
import { testServerEnv } from './test-server.mjs';
import { createRelay } from './local-relay.mjs';
import { fakeBolt11 } from './fake-bolt11.mjs';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools/pure';
import { npubEncode } from 'nostr-tools/nip19';

if (!existsSync('.next/BUILD_ID')) { console.error('No build here. Run `npm run build` first.'); process.exit(1); }
const t = checker();
const freePort = () => new Promise((r) => { const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => r(port)); }); });

const published = [];
const RELAY = `ws://127.0.0.1:${await createRelay({ port: 0, log: null, onEvent: (e) => published.push(e) }).ready}`;
const PUBLIC = 'wss://relay.fence-e2e.example.com'; // public in form; resolves nowhere

const port = await freePort();
const APP = `http://127.0.0.1:${port}`;
const env = { ...process.env };
for (const k of ['BOOSTBOX_URL', 'BOOSTBOX_API_KEY', 'SITE_NOSTR_SK']) delete env[k];
const server = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '-p', String(port), '-H', '127.0.0.1'], { env: testServerEnv(env), stdio: 'ignore' });
process.on('exit', () => server.kill('SIGKILL'));
for (let i = 0; i < 150 && !(await serverRefusals(APP)); i++) await wait(200);

// ---- the show and its payee ------------------------------------------------------
const PAYEE_HOST = 'lnurl.fence-e2e.invalid';
const GUID = 'c0de5000-0000-4000-8000-0000000fe9ce';
const value = { type: 'lightning', method: 'keysend', suggested: '0.00000005000', recipients: [{ name: 'e2e payee', type: 'lnaddress', address: `payee@${PAYEE_HOST}`, split: 100 }] };
const show = { id: 900901, podcastGuid: GUID, title: 'Fence test show', author: 'e2e', medium: 'podcast', image: '', artwork: '', url: 'https://feeds.fence-e2e.invalid/a.xml', value };
const episode = { id: 900902, guid: 'fence-e2e-item', podcastGuid: GUID, feedId: show.id, title: 'Fence test episode', description: '', image: '', enclosureUrl: 'https://feeds.fence-e2e.invalid/a.mp3', enclosureType: 'audio/mpeg', duration: 60, datePublished: 1763800000, value };
const API = {
  '/api/by-guid': { podcast: show }, '/api/feed': { podcast: show, episodes: [episode] }, '/api/episode-by-guid': { episode },
  '/api/value-splits': { splits: [] }, '/api/item-value': { read: true, value, valueTimeSplits: [] }, '/api/live-shows': { items: [], unverifiedFeeds: 0, truncated: false },
};
const preimage = randomBytes(32).toString('hex');
const paymentHash = createHash('sha256').update(Buffer.from(preimage, 'hex')).digest('hex');

// ---- the browser -----------------------------------------------------------------
const { page } = await launchChrome({ name: 'fence', args: ['--disable-gpu', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'] });
const { send, js, until } = page;
const opened = []; // Chrome's own word on every socket of the page
const boxAnswers = [];
page.on(async (m) => {
  if (m.method === 'Network.webSocketCreated') opened.push(m.params.url);
  if (m.method === 'Network.responseReceived' && m.params.response.url.endsWith('/api/lightning/boostbox')) boxAnswers.push(m.params.response.status);
  if (m.method !== 'Fetch.requestPaused') return;
  const { requestId, request } = m.params;
  const u = new URL(request.url);
  if (u.pathname === '/api/lightning/boostbox') { await send('Fetch.continueRequest', { requestId }); return; } // the real route
  const body = u.host === PAYEE_HOST
    ? (u.pathname.startsWith('/.well-known/')
      ? { tag: 'payRequest', callback: `https://${PAYEE_HOST}/cb`, minSendable: 1000, maxSendable: 1e9, metadata: '[["text/plain","e2e"]]', commentAllowed: 255 }
      : { pr: fakeBolt11({ amountMsat: Number(u.searchParams.get('amount')), fields: [{ tag: 's', hex: '22'.repeat(32) }, { tag: 'p', hex: paymentHash }, { tag: 'd', text: 'e2e' }] }), routes: [] })
    : API[u.pathname];
  await send('Fetch.fulfillRequest', {
    requestId, responseCode: body ? 200 : 404,
    responseHeaders: [{ name: 'content-type', value: 'application/json' }, { name: 'access-control-allow-origin', value: '*' }],
    body: Buffer.from(JSON.stringify(body ?? { error: 'e2e: not here' })).toString('base64'),
  });
});
await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/*' }, { urlPattern: `https://${PAYEE_HOST}/*` }] });

const sk = generateSecretKey();
const pk = getPublicKey(sk);
await send('Runtime.addBinding', { name: 'bmbSigner' });
page.on(async (m) => {
  if (m.method !== 'Runtime.bindingCalled' || m.params.name !== 'bmbSigner') return;
  const { rid, fn, args } = JSON.parse(m.params.payload);
  await js(`window.__bmbResolve(${JSON.stringify(rid)}, ${JSON.stringify(fn === 'signEvent' ? finalizeEvent(args[0], sk) : pk)})`);
});
await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
  ${PICK_WEBLN}
  ${SEEN_WHATS_NEW}
  const waiting = new Map(); let n = 0;
  window.__bmbResolve = (rid, v) => { waiting.get(rid)?.(v); waiting.delete(rid); };
  const call = (fn, ...args) => new Promise((r) => { const rid = 'r' + (++n); waiting.set(rid, r); window.bmbSigner(JSON.stringify({ rid, fn, args })); });
  window.nostr = { getPublicKey: () => call('getPublicKey'), signEvent: (e) => call('signEvent', e) };
  window.__paid = 0;
  window.webln = { enable: async () => {}, isEnabled: async () => true, getInfo: async () => ({ node: { alias: 'e2e' }, methods: ['getInfo', 'sendPayment'] }),
    getBalance: async () => ({ balance: 1000000 }), sendPayment: async () => { window.__paid++; return { preimage: ${JSON.stringify(preimage)} }; } };
})();` });

console.log('\n1. Each side refuses, and says so');
await send('Page.navigate', { url: `${APP}/privacy` });
await until('document.readyState === "complete"');
t.equal('the test server answers that it is fenced', (await serverRefusals(APP))?.fence, true);
await js(`(() => { new WebSocket('${PUBLIC}/control'); return 1; })()`);
t.equal('an outside POST from the page rejects', await js(`fetch('https://webhook.fence-e2e.example.com/hook', { method: 'POST', body: 'x' }).then(() => 'sent', () => 'refused')`), 'refused');
t.equal('...a beacon too', await js(`navigator.sendBeacon('https://webhook.fence-e2e.example.com/beacon', 'x')`), false);
await wait(300);
for (const line of [`socket ${PUBLIC}/control`, 'POST https://webhook.fence-e2e.example.com/hook', 'POST https://webhook.fence-e2e.example.com/beacon']) t.ok(`counted: ${line}`, pageRefusals.includes(line), pageRefusals.join(', '));

console.log('\n2. One boost, from the press to the note');
await js(`(() => { localStorage.clear(); localStorage.setItem('bmb:relays', ${JSON.stringify(JSON.stringify([RELAY, PUBLIC]))});
  localStorage.setItem('bmb:npub', ${JSON.stringify(npubEncode(pk))}); localStorage.setItem('bmb:signer', 'nip07'); localStorage.setItem('bmb:rail_pref', 'webln'); return 1; })()`);
await send('Page.navigate', { url: `${APP}/?podcast=${GUID}&episode=${episode.guid}` });
t.ok('the episode opens', await until(`!!document.querySelector('button[aria-label="Boost this episode"]')`, 30000), await js('document.body.innerText.slice(0, 300)'));
await wait(1000);
await js(`document.querySelector('button[aria-label="Boost this episode"]').click()`);
const SEND = `[...(document.querySelector('[role="dialog"]')?.querySelectorAll('button') ?? [])].find((b) => /^send [\\d,]+ sats?$/i.test(b.textContent.trim()))`;
const FIELD = `document.querySelector('[role="dialog"]')?.querySelector('input[inputmode="numeric"], input[type="number"]')`;
await until(`!!(${FIELD})`, 15000);
await js(`(() => { const f = ${FIELD}; f.focus(); f.select(); return 1; })()`);
await send('Input.insertText', { text: '100' });
t.ok('the boost sheet takes 100 sats', await until(`!!(${SEND}) && !(${SEND}).disabled`, 10000), await js(`document.querySelector('[role="dialog"]')?.innerText.slice(0, 400)`));
await wait(900); // the pay sheet's tap guard (lib/use-pay-arm.ts)
await js(`(${SEND}).click()`);
t.ok('the stand-in wallet is asked to pay', await until('window.__paid > 0', 20000), await js(`document.querySelector('[role="dialog"]')?.innerText.slice(0, 400)`));
const notes = () => published.filter((e) => e.kind === 1 && e.pubkey === pk);
for (let i = 0; i < 100 && !notes().length; i++) await wait(200);
t.equal('the boost note is on the LOCAL relay, once', notes().length, 1);

console.log('\n3. What tried to leave');
const refused = await serverRefusals(APP);
t.ok('the server tried the PUBLIC BoostBox, and the fence refused it', refused.sends.some((l) => /^POST https:\/\/[^/]+\/boost$/.test(l)), JSON.stringify(refused));
t.ok('the boost went on without it (the route answered an error)', boxAnswers.length > 0 && boxAnswers.every((s) => s >= 500), boxAnswers.join(', '));
const sockets = pageRefusals.filter((l) => l.startsWith('socket '));
t.ok(`the pages tried outside relays, all refused: ${sockets.length}`, sockets.includes(`socket ${PUBLIC}/`) && sockets.length > 1, sockets.join(', '));
const outside = opened.filter((u) => !/^ws:\/\/(127\.0\.0\.1|localhost):/.test(u));
t.equal(`Chrome opened ${opened.length} sockets, to this machine only`, outside, []);

console.log(`\n${t.fails ? `${t.fails} of ${t.count} FAILED` : `all ${t.count} passed`}`);
await exit(t.fails ? 1 : 0);
