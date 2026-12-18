// e2e for ⚡ ZAP on a clip page (components/clips/clip-zap.tsx), in a real browser at
// 390 x 844 under CDP device emulation (mobile: true), then at 1280 x 800.
// docs/money-boosts.md, "A clip maker's ZAP".
//
// ASKED FOR (Chad, 2026-12-12): "if they have a Nostr account on the main site, when someone
// is playing the clip back, let's go ahead and add a zap button" — the clip's MAKER only, no
// BOOST of the episode on the clip page.
//
// Needs a dev server with the clips switch and a LOCAL Postgres (it saves clips):
//   COMMUNITY_DB_URL=postgres://postgres:test@localhost:54329/postgres NEXT_PUBLIC_CLIPS=on \
//   npm run dev -- -p 3141
//   APP_URL=http://localhost:3141 npm run e2e:clipzap        # --headed to watch
// Run it WITHOUT NEXT_PUBLIC_BRAND: it pins the receipt hints to the default brand's origin.
// It refuses a non-local APP_URL (scripts/local-target.mjs): alpha's would land in the real DB.
// It needs the network for one thing: the server reads the clip's episode from Podcast Index.
//
// NO SATS MOVE AND NOTHING REACHES A PUBLIC RELAY OR LNURL SERVER:
//   - the clips are real rows, saved by a NIP-98-signed POST with each maker's key, so the
//     owner is the key that signed (the page is server-rendered: nothing to stub);
//   - every relay socket the page opens goes to a LOCAL relay, which holds the makers'
//     kind:0 events (the page's own dev-server socket is not redirected);
//   - the makers' LNURL endpoints are a `.test` host answered by CDP interception, and
//     `/api/lnurl` (the server fallback) is answered 502 and counted;
//   - the wallet is a stub `window.webln` that records the invoice it is handed.
// The clips it saved are deleted at the end (an owner's signed DELETE).
//
// WHAT IT PINS:
//   1. A maker with a named kind:0 and a Lightning address: ZAP is the LAST button of the
//      row (its late arrival moves nothing), 44 high; a press opens the zap dialog, which
//      names the maker and the address; Send pays ONE invoice to the maker. The kind:9734:
//      signed by the viewer, `p` the clip's owner, the maker's lnurl, the typed comment, no
//      `e`, no `client`, and the NIP-73 pairs of the clip's EPISODE (item first) with this
//      brand's PUBLIC episode links as hints, never the dev server's address or /clip/<id>.
//   2. A provider without `allowsNostr` is refused before any invoice.
//   3. The payee is read from the relays at EVERY press: a kind:0 changed after the page
//      loaded is the one the next press names.
//   4. No ZAP for: a kind:0 with no address, a typed name with no kind:0 (a guest key), a
//      kind:0 with an address but no name (the credit is the typed one), the viewer's own clip.
//   5. Signed out, the press opens the sign-in sheet, not the zap dialog.
//   6. The device's cached kind:0 only LIGHTS ZAP: with silent relays the dialog says it is
//      reading, then "Could not read", and never offers Send; a stale cached address never
//      pays; a cached address the relays no longer hold gives "no Lightning address".
//   7. At 1280 x 800 the row is on one line. Nothing throws, and nothing but the test's own
//      kind:0s reaches the relay.
// Not here: a real payment (the stub wallet pays nothing; the money path is `<ZapDialog>` +
// `sendZap`, unchanged and shared with the playlist and note zaps), a real iPhone.
import { createRelay } from './local-relay.mjs';
import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { localAppUrl } from './local-target.mjs';
import { finalizeEvent, generateSecretKey, getPublicKey, nip19, verifyEvent } from 'nostr-tools';
import { getToken } from 'nostr-tools/nip98';
import { bech32 } from '@scure/base';
import { randomBytes } from 'node:crypto';
import { WebSocketServer } from 'ws';

const APP = localAppUrl('http://localhost:3141');
await requireApp(`${APP}/privacy`,
  `Nothing is serving ${APP}. Start the dev server (see the top of this file).`);

/** BRAND.origin of the default brand: the receipt's hints are this origin's links. */
const SITE = 'https://www.boostmebitch.com';
/** Chad and Reed (candr) 017: a podcast episode with its own guids. */
const FEED = '7c6f7875-2b73-491e-b32c-e2c8d6e91d53';
const ITEM = '7140a3ca-8d28-43f3-8255-016e1e8e2a85';

// ---- keys and profiles -------------------------------------------------------
const key = () => { const sk = generateSecretKey(); const pk = getPublicKey(sk); return { sk, pk, npub: nip19.npubEncode(pk) }; };
const viewer = key();
const maker = key();    // a named kind:0, lud16 on a zap-capable provider
const noZaps = key();   // a named kind:0, lud16 on a provider without allowsNostr
const noAddr = key();   // a named kind:0 with no Lightning address
const unnamed = key();  // a kind:0 with a lud16 and no name
const guestish = key(); // no kind:0 at all: what a guest key looks like
const STUB = 'zap-stub.test';
// LONG on purpose, like every real address (bech32's 90-character default; e2e:playlistzap).
const MAKER_LN = 'a-clip-maker-with-a-long-lightning-name';
const MAKER_LN_2 = 'the-same-clip-maker-with-a-new-address';
const MAKER_NAME = 'E2E Clip Maker';

const relay = createRelay({ port: 0, log: null });
const PORT = await relay.ready;
const LIVE = `ws://127.0.0.1:${PORT}`;
// A relay that accepts and then never answers: the read waits it out and settles degraded.
const silent = new WebSocketServer({ host: '127.0.0.1', port: 0 });
await new Promise((r) => silent.on('listening', r));
const SILENT = `ws://127.0.0.1:${silent.address().port}`;
const now = Math.floor(Date.now() / 1000);
const profile = (k, content, at = now - 60) => {
  const e = finalizeEvent({ kind: 0, created_at: at, tags: [], content: JSON.stringify(content) }, k.sk);
  relay.events.set(e.id, e);
  return e;
};
profile(maker, { name: 'e2eclipmaker', display_name: MAKER_NAME, lud16: `${MAKER_LN}@${STUB}` });
profile(noZaps, { name: 'nozaps', lud16: `nozap@${STUB}` });
profile(noAddr, { name: 'noaddr', about: 'no lightning here' });
profile(unnamed, { about: 'an address and no name', lud16: `unnamed@${STUB}` });

// ---- the clips: real rows on the LOCAL database, each signed by its maker ---------
const IP_RUN = 20 + (randomBytes(1)[0] % 200);
let ipn = 0;
async function call(method, path, sk, body) {
  // A fresh address per write: POST allows 6 a minute per address.
  const h = { 'x-real-ip': `10.${IP_RUN}.91.${++ipn}` };
  if (body !== undefined) h['content-type'] = 'application/json';
  if (sk) h.authorization = await getToken(`${APP}${path.split('?')[0]}`, method, (e) => finalizeEvent(e, sk), true, body);
  const res = await fetch(`${APP}${path}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, body: await res.json().catch(() => null) };
}
const made = [];
async function makeClip(k, title, ownerName = '') {
  const r = await call('POST', '/api/clips', k.sk, { draft: {
    feedGuid: FEED, itemGuid: ITEM, enclosureUrl: 'https://cdn.example.com/x.mp3', durationSec: 3600,
    startSec: 61, endSec: 95.5, title, visibility: 'public', ownerName,
    snapshot: { episodeTitle: 'e2e', showTitle: 'e2e' },
  } });
  if (r.status !== 201 || !r.body?.id) {
    console.error(`could not save the "${title}" clip: status ${r.status} ${JSON.stringify(r.body)}`);
    await cleanup();
    await exit(2);
  }
  made.push({ id: r.body.id, sk: k.sk });
  return r.body.id;
}
async function cleanup() {
  for (const c of made.splice(0)) {
    const r = await call('DELETE', `/api/clips/${c.id}`, c.sk);
    if (r.status !== 200 && r.status !== 204) console.log(`  (could not delete clip ${c.id}: status ${r.status})`);
  }
}
const CLIP_TITLE = 'E2E zap clip';
const C = {
  maker: await makeClip(maker, CLIP_TITLE),
  noZaps: await makeClip(noZaps, 'E2E no zaps'),
  noAddr: await makeClip(noAddr, 'E2E no address'),
  unnamed: await makeClip(unnamed, 'E2E unnamed', 'Typed Name'),
  guestish: await makeClip(guestish, 'E2E guest', 'Typed Guest'),
};

// ---- stub LNURL ----------------------------------------------------------------
const callbacks = []; // every invoice request the page made
const lnurlProxyHits = [];
const PAYEE_ZAPPER = getPublicKey(generateSecretKey());
const payRequest = (name, allowsNostr) => ({
  tag: 'payRequest', callback: `https://${STUB}/cb/${name}`, minSendable: 1000, maxSendable: 100_000_000_000,
  metadata: JSON.stringify([['text/plain', `${name} e2e`]]), commentAllowed: 200,
  ...(allowsNostr ? { allowsNostr: true, nostrPubkey: PAYEE_ZAPPER } : {}),
});
const lnurlOf = (name) => bech32.encode('lnurl', bech32.toWords(new TextEncoder().encode(`https://${STUB}/.well-known/lnurlp/${name}`)), false);

// ---- the browser ---------------------------------------------------------------
const { page } = await launchChrome({ name: `clipzap-${process.env.CLAUDE_CODE_SESSION_ID || 'local'}`, args: ['--disable-gpu'] });
const { send, js } = page;
const exceptions = [];
page.on((m) => {
  if (m.method === 'Runtime.exceptionThrown') {
    exceptions.push((m.params.exceptionDetails?.exception?.description ?? 'exception').slice(0, 300));
  }
});
await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
await send('Network.setCacheDisabled', { cacheDisabled: true });
const PHONE = { width: 390, height: 844, deviceScaleFactor: 3, mobile: true };
await send('Emulation.setDeviceMetricsOverride', PHONE);

await send('Fetch.enable', { patterns: [
  { urlPattern: '*/api/lnurl*', requestStage: 'Request' },
  { urlPattern: `https://${STUB}/*`, requestStage: 'Request' },
] });
page.on(async (m) => {
  if (m.method !== 'Fetch.requestPaused') return;
  const { requestId, request } = m.params;
  const u = new URL(request.url);
  let status = 200;
  let body;
  if (u.hostname === STUB) {
    if (u.pathname === `/.well-known/lnurlp/${MAKER_LN}`) body = payRequest('maker', true);
    else if (u.pathname === `/.well-known/lnurlp/${MAKER_LN_2}`) body = payRequest('maker2', true);
    else if (u.pathname === '/.well-known/lnurlp/nozap') body = payRequest('nozap', false);
    else if (u.pathname.startsWith('/cb/')) {
      callbacks.push(request.url);
      const sats = Number(u.searchParams.get('amount')) / 1000;
      body = { pr: `lnbc${sats * 10}n1pe2estubinvoice`, routes: [] };
    } else { status = 404; body = { status: 'ERROR', reason: 'no such stub' }; }
  } else {
    lnurlProxyHits.push(request.url);
    status = 502; body = { error: 'blocked by e2e' };
  }
  await send('Fetch.fulfillRequest', {
    requestId, responseCode: status,
    responseHeaders: [{ name: 'Content-Type', value: 'application/json' }, { name: 'Access-Control-Allow-Origin', value: '*' }],
    body: Buffer.from(JSON.stringify(body)).toString('base64'),
  });
});

// The signer: whichever key `cur` names, behind a NIP-07 `window.nostr`.
let cur = viewer;
await send('Runtime.addBinding', { name: 'bmbSigner' });
page.on(async (m) => {
  if (m.method !== 'Runtime.bindingCalled' || m.params.name !== 'bmbSigner') return;
  const { rid, fn, args } = JSON.parse(m.params.payload);
  let out, err = null;
  try {
    if (fn === 'getPublicKey') out = cur.pk;
    else if (fn === 'signEvent') out = finalizeEvent(args[0], cur.sk);
    else err = `no such method ${fn}`;
  } catch (e) { err = String(e?.message ?? e); }
  await js(`window.__bmbResolve(${JSON.stringify(rid)}, ${JSON.stringify({ out, err })})`);
});
await send('Page.addScriptToEvaluateOnNewDocument', { source: `
  (() => {
    const waiting = new Map(); let n = 0;
    window.__bmbResolve = (rid, r) => { const p = waiting.get(rid); waiting.delete(rid); if (!p) return; r.err ? p.reject(new Error(r.err)) : p.resolve(r.out); };
    const call = (fn, ...args) => new Promise((resolve, reject) => {
      const rid = 'r' + (++n); waiting.set(rid, { resolve, reject });
      window.bmbSigner(JSON.stringify({ rid, fn, args }));
    });
    window.nostr = { getPublicKey: () => call('getPublicKey'), signEvent: (e) => call('signEvent', e) };
    // The stub wallet. It pays nothing: it records the invoice and hands back a preimage.
    window.__paid = [];
    // The picked wallet: a present extension is no wallet until a press picks it
    // (Chad, 2026-12-17); without the pick the wallet modal opens over the zap.
    try { localStorage.setItem('bmb:webln_picked', 'balance'); } catch {}
    window.webln = {
      enable: async () => {}, getInfo: async () => ({ node: { alias: 'e2e stub' } }), getBalance: async () => ({ balance: 0 }),
      sendPayment: async (pr) => { window.__paid.push(pr); return { preimage: 'ab'.repeat(32) }; },
    };
    // Every relay socket goes to THIS machine, read per socket, so a test can silence the
    // relays without a reload. The page counts the kind:0 REQs it sends for the maker.
    window.__relayTarget = localStorage.getItem('e2e:relay') || ${JSON.stringify(LIVE)};
    window.__profileReqs = 0;
    const Real = window.WebSocket;
    function Redirected(url, protocols) {
      const u = String(url);
      const local = /^wss?:\\/\\/(localhost|127\\.0\\.0\\.1)(:\\d+)?\\/_next\\//.test(u);
      const target = local ? u : window.__relayTarget;
      const ws = protocols === undefined ? new Real(target) : new Real(target, protocols);
      if (!local) {
        const realSend = ws.send.bind(ws);
        ws.send = (data) => {
          try { const m = JSON.parse(String(data)); if (m[0] === 'REQ' && m.slice(2).some((f) => f?.kinds?.includes(0) && (f.authors ?? []).includes(${JSON.stringify(maker.pk)}))) window.__profileReqs++; } catch {}
          return realSend(data);
        };
      }
      return ws;
    }
    Redirected.prototype = Real.prototype;
    Object.assign(Redirected, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 });
    window.WebSocket = Redirected;
  })();
` });

const t = checker();
const waitFor = async (expr, ms = 20000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await js(`!!(${expr})`)) return true; await wait(250); }
  return false;
};
const TILE = `document.querySelector('[data-clip-zap]')`;
const CREDIT = `document.querySelector('[data-clip-credit]')`;
const DIALOG_NAMES = `[...document.querySelectorAll('[role=dialog]')].map((d) => document.getElementById(d.getAttribute('aria-labelledby'))?.textContent ?? '')`;
const zapDialog = `[...document.querySelectorAll('[role=dialog]')].find((d) => (document.getElementById(d.getAttribute('aria-labelledby'))?.textContent ?? '').startsWith('Zap '))`;
const SEND = `[...(${zapDialog}?.querySelectorAll('button') ?? [])].find((b) => /^Send /.test(b.textContent.trim()))`;
// Send is off for 0.7 s after it first shows (the tap guard, lib/use-pay-arm.ts): a
// press made sooner is dropped and pays nothing, so every press here waits for it to arm,
// as a reader does. e2e:playlistzap pins the guard itself.
const pressSend = async () => {
  if (!(await waitFor(`!!(${SEND}) && !(${SEND}).disabled`, 5000))) return false;
  await js(`(${SEND}).click()`);
  return true;
};
const overflowFree = () => js(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`);
const SHOTS = process.env.SHOTS_DIR;
const shot = async (name) => {
  if (!SHOTS) return;
  const { mkdirSync, writeFileSync } = await import('node:fs');
  mkdirSync(SHOTS, { recursive: true });
  const r = await send('Page.captureScreenshot', { format: 'png' });
  const data = r.result?.data ?? r.data;
  if (data) writeFileSync(`${SHOTS}/${name}.png`, Buffer.from(data, 'base64'));
};

await send('Page.navigate', { url: `${APP}/privacy` });
await wait(800);
const setup = async ({ as, relayTarget = LIVE }) => {
  cur = as ?? viewer;
  await js(`(() => {
    localStorage.clear();
    localStorage.setItem('e2e:relay', ${JSON.stringify(relayTarget)});
    localStorage.setItem('bmb:relays', ${JSON.stringify(JSON.stringify([LIVE]))});
    ${as ? `localStorage.setItem('bmb:npub', ${JSON.stringify(as.npub)}); localStorage.setItem('bmb:signer', 'nip07');
    localStorage.setItem('bmb:fav_privacy:${as.npub}', 'off');` : ''}
    return 1; })()`);
};
const open = async (id) => {
  await send('Page.navigate', { url: `${APP}/clip/${id}` });
  return waitFor(`document.querySelector('[data-clip-page="${id}"] h1')`, 45000);
};
// The credit is drawn once the maker reads answer; "no ZAP" is only a claim after that.
const creditText = () => js(`(${CREDIT}?.innerText ?? '').trim()`);
const noTileAfterCredit = async () => {
  if (!(await waitFor(`/Clipped by/.test(${CREDIT}?.innerText ?? '')`, 30000))) return false;
  await wait(3000);
  return js(`!${TILE}`);
};
const clickTile = () => js(`(() => { const b = ${TILE}; if (b) b.click(); return !!b; })()`);
const setValue = (sel, v) => js(`(() => { const el = ${sel};
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(v)});
  el.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
const closeDialog = () => js(`(() => { const d = ${zapDialog}; d?.querySelector('button[aria-label=Close]')?.click(); return !!d; })()`);
const cacheProfile = (k, v) => js(`(() => { localStorage.setItem('bmb:profile4:${k.pk}', ${JSON.stringify(JSON.stringify({ t: Date.now(), v }))}); return 1; })()`);
const lastZapRequest = () => JSON.parse(new URL(callbacks.at(-1) ?? `https://${STUB}/none`).searchParams.get('nostr') ?? '{}');

// ---- 1. a maker with a named kind:0 and an address -------------------------------
console.log('--- 1. signed in: ZAP, the dialog, and one stubbed zap (390 x 844) ---');
await setup({ as: viewer });
t.ok('the maker\'s clip page opens', await open(C.maker));
t.ok('the credit is the maker\'s own kind:0 name', await waitFor(`(${CREDIT}?.innerText ?? '').trim() === 'Clipped by ${MAKER_NAME}'`, 30000), await creditText());
t.ok('ZAP shows', await waitFor(TILE, 20000));
const row = await js(`(() => { const z = ${TILE}; const r = z.getBoundingClientRect(); const cells = [...z.parentElement.children];
  return { last: cells.at(-1) === z, labels: cells.map((c) => c.innerText.trim()), w: Math.round(r.width), h: Math.round(r.height) }; })()`);
t.ok('...as the LAST button of the row (its late arrival moves nothing)', row?.last, JSON.stringify(row));
t.equal('...reading ZAP', await js(`${TILE}.innerText.trim()`), 'ZAP');
t.ok('...44 high and at least 24 wide', row && row.h >= 44 && row.w >= 24, JSON.stringify(row));
t.ok('no sideways scroll at 390 px', await overflowFree());
console.log(`      row: ${JSON.stringify(row?.labels)}`);
if (SHOTS) await waitFor(`document.querySelector('[data-clip-full]')`, 30000); // the picture shows the whole row
await shot('clip-zap-page-phone');
const reqsBefore = await js(`window.__profileReqs`);
t.ok('a press opens the zap dialog', (await clickTile()) && await waitFor(zapDialog, 8000));
t.ok('...and asks the relays for the maker\'s kind:0 again', await waitFor(`window.__profileReqs > ${reqsBefore}`, 5000), `${reqsBefore} → ${await js(`window.__profileReqs`)}`);
t.ok('...Send comes once that read lands', await waitFor(SEND, 15000), await js(`${zapDialog}?.innerText`));
t.equal('the dialog names the maker from the kind:0', await js(`${DIALOG_NAMES}.find((n) => n.startsWith('Zap '))`), `Zap ${MAKER_NAME}`);
const sub = await js(`${zapDialog}.innerText`);
t.ok('it says which clip and which address', sub.includes(`For the clip “${CLIP_TITLE}”, to ${MAKER_LN}@${STUB}.`), sub);
t.ok('...the clip title and the address each in a <bdi>', await js(`(() => { const b = [...${zapDialog}.querySelectorAll('bdi')].map((x) => x.textContent); return b.includes(${JSON.stringify(CLIP_TITLE)}) && b.includes(${JSON.stringify(`${MAKER_LN}@${STUB}`)}); })()`));
t.ok('the comment field says "great clip"', await js(`${zapDialog}.querySelector('input[type=text]').placeholder === 'great clip'`));
t.ok('the dialog fits at 390 px', await overflowFree());
await shot('clip-zap-dialog-phone');
await setValue(`${zapDialog}.querySelector('input[type=text]')`, 'great clip, thanks');
t.ok('Send arms and is pressed', await pressSend());
t.ok('the dialog says it zapped', await waitFor(`/zapped 100 sats/i.test(${zapDialog}?.innerText ?? '')`, 15000), await js(`${zapDialog}?.innerText`));
t.ok('the dialog then closes', await waitFor(`!${zapDialog}`, 8000));

t.equal('ONE invoice request reached the maker\'s LNURL callback', callbacks.length, 1);
const cb = new URL(callbacks[0] ?? `https://${STUB}/none`);
t.equal('it asked for 100 sats', cb.searchParams.get('amount'), '100000');
t.equal('the LUD-21 comment is the typed message', cb.searchParams.get('comment'), 'great clip, thanks');
const zr = lastZapRequest();
const tag = (n) => (zr.tags ?? []).filter((x) => x[0] === n);
t.equal('the zap request is a kind:9734', zr.kind, 9734);
t.ok('signed by the VIEWER, and the signature verifies', zr.pubkey === viewer.pk && verifyEvent(zr), zr.pubkey);
t.equal('exactly one p tag: the clip\'s owner, the key that signed the clip', tag('p').map((x) => x[1]), [maker.pk]);
t.equal('the amount tag', tag('amount').map((x) => x[1]), ['100000']);
t.equal('the lnurl tag is the maker\'s address', tag('lnurl').map((x) => x[1]), [lnurlOf(MAKER_LN)]);
t.equal('the content is the typed message', zr.content, 'great clip, thanks');
t.equal('no e tag: a person zap', tag('e').length, 0);
t.equal('no client tag', tag('client').length, 0);
t.equal('the k tags: the item, then the show', tag('k').map((x) => x[1]), ['podcast:item:guid', 'podcast:guid']);
const encode = encodeURIComponent;
t.equal('the item i tag names the clip\'s EPISODE, with this brand\'s public episode link',
  tag('i')[0], ['i', `podcast:item:guid:${ITEM}`, `${SITE}/?podcast=${encode(FEED)}&episode=${encode(ITEM)}`]);
t.equal('the show i tag names its show, with the show link',
  tag('i')[1], ['i', `podcast:guid:${FEED}`, `${SITE}/?podcast=${encode(FEED)}`]);
t.ok('no hint names this server or a /clip/ address', tag('i').length === 2 && tag('i').every((x) => x[2]?.startsWith(`${SITE}/?`) && !/localhost|127\.0\.0\.1|\/clip\//.test(x[2])), JSON.stringify(tag('i')));
t.ok('relays tag: 1 to 8 relays', tag('relays').length === 1 && tag('relays')[0].length >= 2 && tag('relays')[0].length <= 9);
t.equal('the stub wallet paid exactly that invoice, once', await js(`window.__paid`), ['lnbc1000n1pe2estubinvoice']);

// ---- 2. the provider does not support zaps -------------------------------------
console.log('--- 2. a provider without allowsNostr: refused before any invoice ---');
callbacks.length = 0;
await setup({ as: viewer });
t.ok('the clip opens', await open(C.noZaps));
t.ok('ZAP shows (the address exists)', await waitFor(TILE, 30000));
t.ok('the dialog opens with Send', (await clickTile()) && await waitFor(SEND, 15000));
t.ok('Send arms and is pressed', await pressSend());
t.ok('the dialog says the provider does not support zaps', await waitFor(`/does not support Nostr zaps/.test(${zapDialog}?.innerText ?? '')`, 10000), await js(`${zapDialog}?.innerText`));
t.equal('no invoice was requested', callbacks.length, 0);
t.equal('the wallet was not asked', await js(`window.__paid.length`), 0);
await closeDialog();

// ---- 3. every press reads the relays again ----------------------------------------
console.log('--- 3. a kind:0 changed after the page loaded: the next press names the new address ---');
callbacks.length = 0;
await setup({ as: viewer });
t.ok('the maker\'s clip opens', await open(C.maker));
t.ok('a first press shows the address the page loaded with', (await waitFor(TILE, 30000)) && (await clickTile())
  && await waitFor(`(${zapDialog}?.innerText ?? '').includes('to ${MAKER_LN}@${STUB}.')`, 15000), await js(`${zapDialog}?.innerText`));
await closeDialog();
await waitFor(`!${zapDialog}`, 5000);
const newer = profile(maker, { name: 'e2eclipmaker', display_name: MAKER_NAME, lud16: `${MAKER_LN_2}@${STUB}` }, now);
t.ok('after the maker changes it, the next press names the NEW address', (await clickTile())
  && await waitFor(`(${zapDialog}?.innerText ?? '').includes('to ${MAKER_LN_2}@${STUB}.')`, 15000), await js(`${zapDialog}?.innerText`));
t.ok('Send arms and is pressed', await pressSend());
t.ok('...and zaps it', await waitFor(`/zapped 100 sats/i.test(${zapDialog}?.innerText ?? '')`, 15000), await js(`${zapDialog}?.innerText`));
t.equal('...to the new lnurl', lastZapRequest().tags?.filter((x) => x[0] === 'lnurl').map((x) => x[1]), [lnurlOf(MAKER_LN_2)]);
await waitFor(`!${zapDialog}`, 8000);
relay.events.delete(newer.id);

// ---- 4. no ZAP where there is nothing to zap, or nobody verified ------------------
console.log('--- 4. no ZAP: no address, a typed name, an address with no name, the viewer\'s own clip ---');
await setup({ as: viewer });
t.ok('a maker whose kind:0 has no address: opens', await open(C.noAddr));
t.ok('...credited by the kind:0 name, and no ZAP', await noTileAfterCredit() && (await creditText()) === 'Clipped by noaddr', await creditText());
t.ok('a typed name with no kind:0 (a guest key): opens', await open(C.guestish));
t.ok('...credited "(not verified)", and no ZAP', await noTileAfterCredit() && (await creditText()) === 'Clipped by Typed Guest (not verified)', await creditText());
t.ok('a kind:0 with an address and no name: opens', await open(C.unnamed));
t.ok('...credited by the typed name, and no ZAP', await noTileAfterCredit() && (await creditText()) === 'Clipped by Typed Name (not verified)', await creditText());
await setup({ as: maker });
t.ok('the maker opens their own clip', await open(C.maker));
t.ok('...and sees no ZAP', await noTileAfterCredit(), await creditText());

// ---- 5. signed out: the press opens the sign-in sheet -----------------------------
console.log('--- 5. signed out ---');
await setup({});
t.ok('signed out, the clip opens', await open(C.maker));
t.ok('ZAP shows', await waitFor(TILE, 30000));
t.ok('a press opens a dialog', (await clickTile()) && await waitFor(`document.querySelector('[role=dialog]')`, 8000));
t.ok('it is the sign-in sheet, not the zap dialog', await js(`!${zapDialog}`), JSON.stringify(await js(DIALOG_NAMES)));
console.log(`      dialogs: ${JSON.stringify(await js(DIALOG_NAMES))}`);

// ---- 6. the cache lights ZAP; only the relays name the payee ------------------------
console.log('--- 6. a cached kind:0 lights ZAP; Send waits for the relays ---');
callbacks.length = 0;
await setup({ as: viewer, relayTarget: SILENT });
await cacheProfile(maker, { name: 'e2eclipmaker', display_name: MAKER_NAME, lud16: `stale-name@${STUB}` });
t.ok('the clip opens while every relay is silent', await open(C.maker));
t.ok('the cached profile lights ZAP', await waitFor(TILE, 8000));
t.ok('...the press opens the dialog', (await clickTile()) && await waitFor(zapDialog, 5000));
t.ok('...which says it is reading the address', await js(`!!${zapDialog}.querySelector('[data-zap-payee-pending]')`), await js(`${zapDialog}?.innerText`));
t.ok('...and offers no Send while it reads', await js(`!${SEND}`));
t.ok('...and never shows the cached address', !(await js(`${zapDialog}.innerText`)).includes('stale-name'));
await shot('clip-zap-reading-phone');
t.ok('when the silent read settles: "Could not read", still no Send', await waitFor(`/Could not read the maker's Nostr profile/.test(${zapDialog}?.innerText ?? '')`, 20000), await js(`${zapDialog}?.innerText`));
t.ok('...and no Send', await js(`!${SEND}`));
await closeDialog();
t.equal('no invoice was requested on the cache alone', callbacks.length, 0);

await setup({ as: viewer });
await cacheProfile(maker, { name: 'e2eclipmaker', display_name: MAKER_NAME, lud16: `stale-name@${STUB}` });
t.ok('a stale cached address, live relays: the clip opens', await open(C.maker));
t.ok('...ZAP opens the form once the read lands', (await waitFor(TILE, 8000)) && (await clickTile()) && await waitFor(SEND, 15000));
t.ok('...naming the relays\' address', (await js(`${zapDialog}.innerText`)).includes(`to ${MAKER_LN}@${STUB}.`), await js(`${zapDialog}?.innerText`));
t.ok('Send arms and is pressed', await pressSend());
t.ok('...it zaps', await waitFor(`/zapped 100 sats/i.test(${zapDialog}?.innerText ?? '')`, 15000), await js(`${zapDialog}?.innerText`));
t.equal('...to the address the RELAYS hold, never the cached one', lastZapRequest().tags?.filter((x) => x[0] === 'lnurl').map((x) => x[1]), [lnurlOf(MAKER_LN)]);
await waitFor(`!${zapDialog}`, 8000);

await setup({ as: viewer });
await cacheProfile(noAddr, { name: 'noaddr', lud16: `old@${STUB}` });
t.ok('a cached address the maker has since removed: the clip opens', await open(C.noAddr));
t.ok('...the cache lights ZAP', await waitFor(TILE, 8000));
t.ok('...the press says "no Lightning address"', (await clickTile()) && await waitFor(`/has no Lightning address/.test(${zapDialog}?.innerText ?? '')`, 15000), await js(`${zapDialog}?.innerText`));
t.ok('...and offers no Send', await js(`!${SEND}`));
await closeDialog();

// ---- 7. desktop ------------------------------------------------------------------
console.log('--- 7. 1280 x 800 ---');
await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
await setup({ as: viewer });
t.ok('the maker\'s clip opens', await open(C.maker));
t.ok('ZAP shows', await waitFor(TILE, 30000));
await waitFor(`document.querySelector('[data-clip-full]')`, 30000);
const wide = await js(`(() => { const z = ${TILE}; const cells = [...z.parentElement.children];
  return { tops: [...new Set(cells.map((c) => Math.round(c.getBoundingClientRect().top)))], labels: cells.map((c) => c.innerText.trim()) }; })()`);
t.equal('the row is on one line', wide?.tops.length, 1);
t.ok('no sideways scroll', await overflowFree());
console.log(`      row: ${JSON.stringify(wide?.labels)}`);
await shot('clip-zap-page-desktop');
t.ok('the dialog opens', (await clickTile()) && await waitFor(SEND, 15000));
await shot('clip-zap-dialog-desktop');
await closeDialog();

// ---- 8. the rest ------------------------------------------------------------------
console.log('--- 8. the rest ---');
t.equal('the server LNURL fallback was never used', lnurlProxyHits.length, 0);
t.equal('nothing but the test\'s kind:0s reached the relay', [...relay.events.values()].filter((e) => e.kind !== 0).map((e) => e.kind), []);
t.equal('no page exception', exceptions, []);

await cleanup();
console.log(`\n${t.count - t.fails}/${t.count} passed`);
silent.close();
relay.close();
await exit(t.fails ? 1 : 0);
