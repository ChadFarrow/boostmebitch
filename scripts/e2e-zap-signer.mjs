// `npm run e2e:zapsigner`: a sum of zaps counts only what the payee's own Lightning
// server signed (lib/nostr/zap-signer.ts), on /npub/<npub> and in a live chat.
//
// WHY. Anybody can publish a kind:9735 with any amount in it. Both totals added up
// every receipt that parsed.
//
//   1. /npub: the total is the sats of the receipts that the address's `nostrPubkey`
//      signed. The others stay in the list, marked "not confirmed".
//   2. A live chat: the same, and a receipt that pays somebody else but carries the
//      stream's `a` tag counts for nothing. That person's server is never asked.
//      A receipt whose request nobody signed has no row, and the heading does not count it.
//   3. The pay document cannot be read: no total and no mark, on both.
//   4. The address is read through /api/lnurl only: no request goes to its own host.
//
// Everything is on this machine: one local relay, /api/lnurl and the index answered here.
//
//   npm run e2e:server -- start -p 5101          # after `npm run build`, or `dev`
//   APP_URL=http://localhost:5101 npm run e2e:zapsigner
import { finalizeEvent, generateSecretKey, getPublicKey, nip19 } from 'nostr-tools';
import { createRelay } from './local-relay.mjs';
import { checker, exit, launchChrome, requireApp, SEEN_WHATS_NEW, wait } from './cdp.mjs';
import { localAppUrl } from './local-target.mjs';

const APP = localAppUrl('http://localhost:5101');
await requireApp(APP, `Nothing is serving ${APP}. See the top of this file.`);
const t = checker();
const now = Math.floor(Date.now() / 1000);
const key = () => { const sk = generateSecretKey(); return { sk, pk: getPublicKey(sk) }; };
const [HOST, MALLORY, FAN, SERVER, OLD_SERVER, MALLORY_SERVER] = [...Array(6)].map(key);
const PAY_HOST = 'pay.example.test';

const relay = createRelay({ port: 0, log: null, capAt: 500 });
const RELAY_URL = `ws://127.0.0.1:${await relay.ready}/`;
const put = (e) => relay.events.set(e.id, e);
const profile = (who, name) => put(finalizeEvent({ kind: 0, created_at: now - 9000, tags: [], content: JSON.stringify({ name, lud16: `${name}@${PAY_HOST}` }) }, who.sk));
profile(HOST, 'hostess'); profile(MALLORY, 'mallory');
put(finalizeEvent({ kind: 0, created_at: now - 9000, tags: [], content: JSON.stringify({ name: 'fan' }) }, FAN.sk));
const ROOM = `30311:${HOST.pk}:e2e`;
put(finalizeEvent({
  kind: 30311, created_at: now - 600, content: '',
  tags: [['d', 'e2e'], ['title', 'the hostess show'], ['status', 'live'], ['streaming', 'https://stream.example.test/live.m3u8'], ['starts', String(now - 1800)]],
}, HOST.sk));
/** A receipt for a request that `by` really signed, itself signed by `server`. */
function zap(words, sats, { by, to, server, age, change = {} }) {
  const extra = [['p', to.pk], ['a', ROOM]];
  const request = { ...finalizeEvent({ kind: 9734, created_at: now - age, content: words, tags: [...extra, ['amount', String(sats * 1000)]] }, by.sk), ...change };
  put(finalizeEvent({ kind: 9735, created_at: now - age, content: '', tags: [...extra, ['amount', String(sats * 1000)], ['description', JSON.stringify(request)]] }, server.sk));
}
zap('real zap', 21, { by: FAN, to: HOST, server: SERVER, age: 300 });
zap('second real zap', 42, { by: FAN, to: HOST, server: SERVER, age: 250 });
zap('zap from before', 63, { by: FAN, to: HOST, server: OLD_SERVER, age: 200 });
zap('invented zap', 7_000_000, { by: MALLORY, to: HOST, server: MALLORY, age: 150 });
zap('zap to somebody else', 9_000_000, { by: FAN, to: MALLORY, server: MALLORY_SERVER, age: 100 });
zap('words', 8_000_000, { by: FAN, to: HOST, server: MALLORY, age: 50, change: { content: 'words nobody signed' } });

const { page, close } = await launchChrome({
  name: 'zap-signer', outsideRelay: RELAY_URL,
  args: ['--disable-gpu', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'],
});
const { send, js, until, on } = page;
await send('Page.enable');
await send('Runtime.enable');
await send('Network.enable');
await send('Page.addScriptToEvaluateOnNewDocument', { source: SEEN_WHATS_NEW });

let readable = true;
const asked = []; // the pay documents the app asked our proxy for
const direct = []; // requests to the address's own host
await send('Fetch.enable', { patterns: ['*/api/lnurl*', '*/api/nostr/index*'].map((urlPattern) => ({ urlPattern, requestStage: 'Request' })) });
on(async (m) => {
  if (m.method === 'Network.requestWillBeSent' && new URL(m.params.request.url).hostname === PAY_HOST) direct.push(m.params.request.url);
  if (m.method !== 'Fetch.requestPaused') return;
  let body = {};
  if (m.params.request.url.includes('/api/lnurl')) {
    const { url } = JSON.parse(m.params.request.postData);
    asked.push(url);
    const signer = url.includes('hostess') ? SERVER.pk : MALLORY_SERVER.pk;
    body = readable
      ? { status: 200, text: JSON.stringify({ tag: 'payRequest', callback: `https://${PAY_HOST}/cb`, allowsNostr: true, nostrPubkey: signer }) }
      : { status: 503, text: 'busy' };
  }
  await send('Fetch.fulfillRequest', {
    requestId: m.params.requestId, responseCode: 200,
    responseHeaders: [{ name: 'Content-Type', value: 'application/json' }],
    body: Buffer.from(JSON.stringify(body)).toString('base64'),
  });
});

const shotsDir = process.env.SHOTS_DIR;
const shot = async (name) => {
  if (!shotsDir) return;
  const { mkdirSync, writeFileSync } = await import('node:fs');
  mkdirSync(shotsDir, { recursive: true });
  const r = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(`${shotsDir}/${name}.png`, Buffer.from((r.result ?? r).data, 'base64'));
};
const size = (phone) => send('Emulation.setDeviceMetricsOverride', phone
  ? { width: 390, height: 844, deviceScaleFactor: 2, mobile: true }
  : { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
const open = async (path) => { // a fresh load, so nothing asked before is remembered
  await send('Page.navigate', { url: `${APP}${path}` });
  await wait(300);
  await until('document.readyState === "complete"', 30000);
};
const SUMMARY = `(document.querySelector('[data-zap-summary]')?.textContent ?? '')`;
const toSummary = async () => {
  await js(`document.querySelector('[data-zap-summary]').scrollIntoView({ block: 'start' }), window.scrollBy(0, -160)`);
  await wait(400);
};
const cards = () => js(`Object.fromEntries([...document.querySelectorAll('article')].filter((a) => /zap/.test(a.innerText)).map((a) => [a.querySelector('p')?.innerText ?? '?', /not confirmed/i.test(a.innerText)]))`);
const chatRow = (words) => js(`(() => { const row = [...document.querySelectorAll('.stamp')].map((s) => s.closest('div')).find((d) => d.textContent.includes(${JSON.stringify(words)})); return row ? /not confirmed/i.test(row.textContent) : null; })()`);
const TOTAL = `(document.querySelector('[data-chat-total]')?.textContent.trim() ?? null)`;
const noSideways = () => js('document.documentElement.scrollWidth <= document.documentElement.clientWidth');
const npubPath = `/npub/${nip19.npubEncode(HOST.pk)}`;
const streamPath = `/stream/${nip19.naddrEncode({ kind: 30311, pubkey: HOST.pk, identifier: 'e2e' })}`;

for (const phone of [true, false]) {
  const at = phone ? 'phone' : 'desktop';
  await size(phone);
  console.log(`\n${at}: /npub`);
  await open(npubPath);
  t.ok('the total is the sats of the two receipts the server signed', await until(`/ 63 sats across the 2 that/.test(${SUMMARY})`, 30000), await js(SUMMARY));
  t.equal('all four stay in the list, and only the other keys\' are marked', await cards(), {
    'invented zap': true, 'zap from before': true, 'second real zap': false, 'real zap': false,
  });
  t.ok('the page says what "not confirmed" means', await js(`/means that another key signed the receipt/.test(document.body.innerText)`));
  await toSummary();
  await shot(`npub-zaps-${at}`);
  t.ok('no sideways scroll', await noSideways());

  console.log(`\n${at}: the live chat`);
  asked.length = 0;
  await open(streamPath);
  t.ok('the chat shows the zaps', await until(`document.body.innerText.includes('zap to somebody else')`, 30000));
  t.ok('the total is the two receipts the host\'s server signed', await until(`${TOTAL} === '⚡ 63 sats'`, 15000), await js(TOTAL));
  t.equal('the marks: real, invented, to somebody else', [await chatRow('second real zap'), await chatRow('invented zap'), await chatRow('zap to somebody else')], [false, true, true]);
  t.equal('the request that nobody signed has no row, and the heading counts the five rows', await js(`[document.body.innerText.includes('words nobody signed'), /live chat\\s*· (\\d+)/i.exec(document.body.innerText)?.[1]]`), [false, '5']);
  t.equal('only the host\'s address was asked for', [...new Set(asked)], [`https://${PAY_HOST}/.well-known/lnurlp/hostess`]);
  await shot(`live-chat-zaps-${at}`);
  t.ok('no sideways scroll', await noSideways());
}

console.log('\nthe pay document cannot be read');
readable = false;
await size(true);
await open(npubPath);
t.ok('/npub lists the four and adds nothing up', await until(`/4 here, not added up/.test(${SUMMARY})`, 30000), await js(SUMMARY));
await wait(1500);
t.equal('...and marks none of them', Object.values(await cards()), [false, false, false, false]);
await toSummary();
await shot('npub-zaps-unread-phone');
await open(streamPath);
await until(`document.body.innerText.includes('second real zap')`, 30000);
await wait(2500);
t.equal('the chat has no total', await js(TOTAL), null);
t.equal('...and marks a zap to the host nowhere', [await chatRow('second real zap'), await chatRow('invented zap')], [false, false]);
t.equal('no request went to the address\'s own host', direct, []);

await close?.();
console.log(`\n${t.count - t.fails}/${t.count} ok`);
await exit(t.fails ? 1 : 0);
