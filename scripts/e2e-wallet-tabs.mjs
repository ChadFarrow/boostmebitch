// A TAB CHANGE ASKS THE WALLET NOTHING (docs/wallets.md; `HeaderBalanceProvider` in components/wallet-balance.tsx).
//
//   npm run e2e -- only wallettabs
//
// Each page brings its own <AppHeader>, and the balance in it was read when it mounted: 5 tab changes, 5
// `get_balance` (measured 2026-12-31). The wallet box was also missing for a frame at each change.
//
// WHAT IT PINS, on a phone page (390 x 844), for an NWC wallet:
//   1. A wallet that is not known to push its payments is asked at each tab, as before: nothing else tells of one.
//   2. A payment that the wallet pushes shows at once, and 5 tab changes after it ask nothing. Also after a reload.
//   3. A return to the app asks once. A reading older than 60 s is not fresh: the next tab asks.
//   4. A disconnect, then another wallet: its number shows, and the old number never stands again. Another tab that
//      puts another wallet in its place, with no disconnect: that one is read at once.
//   5. On a page with no header a payment makes no read, and the next header asks once.
//   6. A sign-out leaves no balance on the disk: not under the account, and not under "signed out".
//   7. In every frame of 1, 2 and 4 the header has its wallet box.
//
// NOTHING LEAVES THE MACHINE: the wallets are stand-ins on a local relay, and nothing is paid.
import { finalizeEvent, generateSecretKey, getPublicKey, nip19, nip44 } from 'nostr-tools';
import { SEEN_WHATS_NEW, checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { createRelay } from './local-relay.mjs';
import { localAppUrl } from './local-target.mjs';

const APP = localAppUrl('http://localhost:3123');
await requireApp(`${APP}/privacy`, `Nothing is serving ${APP}. Run it with \`npm run e2e -- only wallettabs\`.`);
const t = checker();
const section = (s) => console.log(`\n${s}`);

const relay = createRelay({ port: 0, log: null });
const RELAY = `ws://127.0.0.1:${await relay.ready}`;

/** A stand-in NIP-47 wallet. `reads` counts `get_balance`; `push` tells the app of a payment. */
async function wallet(sats, notifications) {
  const walletSk = generateSecretKey(); const walletPub = getPublicKey(walletSk);
  const clientSk = generateSecretKey(); const clientPub = getPublicKey(clientSk);
  const key = nip44.getConversationKey(walletSk, clientPub);
  const methods = ['get_info', 'get_balance', 'pay_invoice'];
  const ws = new WebSocket(RELAY);
  const say = (tmpl) => ws.send(JSON.stringify(['EVENT', finalizeEvent({ created_at: Math.floor(Date.now() / 1000), ...tmpl }, walletSk)]));
  const w = {
    sats, reads: 0, paid: 0,
    uri: `nostr+walletconnect://${walletPub}?relay=${RELAY}&secret=${Buffer.from(clientSk).toString('hex')}`,
    push: () => say({ kind: 23197, tags: [['p', clientPub]], content: nip44.encrypt(JSON.stringify({ notification_type: 'payment_sent', notification: { type: 'outgoing', amount: 1000, payment_hash: '00' } }), key) }),
    close: () => ws.close(),
  };
  ws.onmessage = (m) => {
    const [type, , e] = JSON.parse(m.data);
    if (type !== 'EVENT') return;
    const { method } = JSON.parse(nip44.decrypt(e.content, key));
    const answer = method === 'get_info' ? { result: { methods, ...(notifications ? { notifications } : {}), alias: 'stand-in', pubkey: walletPub, network: 'mainnet', block_height: 1, block_hash: '00', color: '#000000' } }
      : method === 'get_balance' ? { result: { balance: w.sats * 1000 } }
        : { result: null, error: { code: 'NOT_IMPLEMENTED', message: 'e2e: this wallet pays nothing' } };
    if (method === 'get_balance') w.reads++;
    if (method.startsWith('pay_')) w.paid++;
    say({ kind: 23195, tags: [['p', clientPub], ['e', e.id]], content: nip44.encrypt(JSON.stringify({ result_type: method, ...answer }), key) });
  };
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  ws.send(JSON.stringify(['REQ', 'w', { kinds: [23194], '#p': [walletPub] }]));
  say({ kind: 13194, tags: [['encryption', 'nip44_v2'], ['notifications', 'payment_received payment_sent']], content: methods.join(' ') });
  return w;
}
const one = await wallet(777_777, null);
const two = await wallet(55_555, ['payment_received', 'payment_sent']);

const { page } = await launchChrome({ name: 'wallettabs', args: ['--disable-gpu'] });
const { send, js, until } = page;
await send('Page.enable'); await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
const BOX = `document.querySelector('header button[aria-label="Manage Lightning wallet"]')`;
await send('Page.addScriptToEvaluateOnNewDocument', { source: `${SEEN_WHATS_NEW};
  window.__box = []; (function look() { if (document.querySelector('header')) window.__box.push(${BOX}?.textContent.replace(/[^0-9]/g, '') ?? 'no box'); requestAnimationFrame(look); })();` });
const go = async (path) => { await send('Page.navigate', { url: `${APP}${path}` }); await until(`document.readyState === 'complete'`, 30000); };
const shows = (n, ms = 20000) => until(`${BOX}?.textContent.includes('${n.toLocaleString('en-US')}')`, ms);

/** Goes through these tabs. How often the wallet was asked, and what the box held in the frames. */
async function tabs(w, list) {
  const before = w.reads;
  await js('window.__box.length = 0; 1');
  for (const tab of list) {
    await js(`(() => { window.__header = document.querySelector('header'); document.querySelector('nav[aria-label="Main"] a[href="${tab}"]').click(); return 1; })()`);
    if (!await until(`location.pathname === '${tab}' && document.querySelector('header') && document.querySelector('header') !== window.__header`, 15000)) t.fail(`${tab} did not open`);
    await wait(700); // longer than a read takes
  }
  return { reads: w.reads - before, held: [...new Set(await js('window.__box'))] };
}
const ROUND = ['/music', '/podcasts', '/live', '/listen', '/'];

section('1. A wallet that is not known to push its payments');
await go('/privacy');
await js(`localStorage.setItem('bmb:nwc_uri', ${JSON.stringify(one.uri)}); 1`);
await go('/');
t.ok('the header shows its balance', await shows(777_777));
await wait(1500);
let r = await tabs(one, ROUND.slice(0, 3));
t.ok('each tab asks it', r.reads >= 3, `${r.reads} reads in 3 tab changes`);
t.equal('the box and its number are there in every frame', r.held, ['777777']);

section('2. A payment that the wallet pushes');
one.sats = 700_000;
let reads = one.reads;
one.push();
t.ok('its new balance shows, with no tab change', await shows(700_000, 6000));
t.equal('one payment, one read', one.reads - reads, 1);
r = await tabs(one, ROUND);
t.equal('5 tab changes ask nothing', r.reads, 0);
t.equal('the box and its number are there in every frame', r.held, ['700000']);
one.sats = 690_000; one.push(); await wait(200);
r = await tabs(one, ['/music']);
t.ok('a payment just before a tab change shows on the next tab', await shows(690_000, 6000));

section('3. A return to the app, and an old reading');
reads = one.reads; one.sats = 680_000;
await js(`window.dispatchEvent(new Event('focus')); 1`);
t.ok('a return to the app shows the new balance', await shows(680_000, 6000));
t.equal('...with one read', one.reads - reads, 1);
one.sats = 670_000;
await js(`(() => { const now = Date.now.bind(Date); Date.now = () => now() + 61000; return 1; })()`);
r = await tabs(one, ['/live']);
t.ok('a reading older than 60 s: the next tab asks', r.reads === 1 && await shows(670_000, 6000), `${r.reads} reads`);
r = await tabs(one, ['/music', '/']);
t.equal('...once', r.reads, 0);
await go('/');
t.ok('after a reload the balance shows', await shows(670_000));
await wait(1500);
t.equal('...and the wallet is still known to push: 5 tab changes ask nothing', (await tabs(one, ROUND)).reads, 0);

section('4. Another wallet after it');
const TOP = `[...document.querySelectorAll('[role="dialog"]')].at(-1)`;
const press = async (re) => {
  const b = `[...(${TOP}?.querySelectorAll('button') ?? [])].find((x) => ${re}.test(x.textContent ?? '') && !x.disabled)`;
  if (!await until(`!!${b}`, 10000)) { t.fail(`no button ${re}`); return; }
  await js(`${b}.click(); 1`);
};
await js(`${BOX}.click(); 1`);
await press('/backup and disconnect/i');
await press('/^\\s*Disconnect\\s*$/');
t.ok('after the disconnect the header shows no number', await until(`!${BOX}`, 5000), await js(`${BOX}?.textContent`));
await press('/^\\W*NWC/');
const INPUT = `${TOP}?.querySelector('input[aria-label^="NWC connection string"]')`;
t.ok('the form is there', await until(`!!${INPUT}`, 10000));
await js(`${INPUT}.focus(); 1`);
await send('Input.insertText', { text: two.uri });
await js('window.__box.length = 0; 1');
await press('/^Connect$/');
t.ok('its balance shows in the header', await shows(55_555, 25000), await js(`${BOX}?.textContent`));
const held = await js('window.__box');
t.ok('the old number does not come back', held.includes('55555') && !held.includes('670000'), JSON.stringify([...new Set(held)]));
if (await js(`!!${TOP}`)) { await js(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); 1`); await until(`!${TOP}`, 5000); }
await wait(1500);
r = await tabs(two, ROUND);
t.equal('its get_info names the pushes: 5 tab changes ask nothing', r.reads, 0);
t.equal('the box and its number are there in every frame', r.held, ['55555']);

// What another tab of this site does when it connects a wallet (lib/v4v/nwc-state.ts listens to `storage`).
one.sats = 660_000;
await js(`(() => { const k = 'bmb:nwc_uri', v = ${JSON.stringify(one.uri)}; localStorage.setItem(k, v); window.dispatchEvent(new StorageEvent('storage', { key: k, newValue: v })); return 1; })()`);
t.ok('another wallet in its place, with no disconnect: it is read at once', await shows(660_000, 10000), await js(`${BOX}?.textContent`));
await js(`(() => { const k = 'bmb:nwc_uri', v = ${JSON.stringify(two.uri)}; localStorage.setItem(k, v); window.dispatchEvent(new StorageEvent('storage', { key: k, newValue: v })); return 1; })()`);
t.ok('...and back', await shows(55_555, 10000), await js(`${BOX}?.textContent`));

section('5. A page with no header');
await js(`window.next.router.push('/npub/${nip19.npubEncode(getPublicKey(generateSecretKey()))}'); 1`);
t.ok('the page has no header with a wallet box', await until(`location.pathname.startsWith('/npub/') && !${BOX}`, 15000));
await wait(6000); // HEADER_GONE_MS and more
reads = two.reads; two.sats = 44_444; two.push();
await wait(2500);
t.equal('a payment makes no read there', two.reads - reads, 0);
await js(`document.querySelector('nav[aria-label="Main"] a[href="/music"]').click(); 1`);
t.ok('the next header shows the new balance', await shows(44_444, 10000));
t.equal('...with one read', two.reads - reads, 1);

section('6. Sign out');
const pk = getPublicKey(generateSecretKey()); const npub = nip19.npubEncode(pk);
await go('/privacy');
await js(`localStorage.setItem('bmb:npub', '${npub}'); localStorage.setItem('bmb:profile4:${pk}', JSON.stringify({ t: Date.now(), v: { name: 'Tester' } })); for (const k of Object.keys(localStorage)) if (k.startsWith('bmb:wallet_balance')) localStorage.removeItem(k); 1`);
await go('/');
const kept = () => js(`Object.keys(localStorage).filter((k) => k.startsWith('bmb:wallet_balance')).sort()`);
t.ok('signed in, the header shows the balance', await shows(44_444) && await until(`!!document.querySelector('header button[aria-label^="Account:"]')`, 10000));
await wait(1500);
t.equal('...and it is kept under the account', await kept(), [`bmb:wallet_balance:${npub}`]);
await js(`document.querySelector('header button[aria-label^="Account:"]').click(); 1`);
const OUT = `[...document.querySelectorAll('[role=menu] button')].find((b) => /sign out/i.test(b.textContent))`;
await until(`!!${OUT}`, 5000); await js(`${OUT}.click(); 1`);
t.ok('no account and no wallet box are left', await until(`!document.querySelector('header button[aria-label^="Account:"]') && !${BOX}`, 10000));
await wait(1500);
t.equal('...and no balance on the disk', await kept(), []);

t.equal('no payment was asked of a wallet', one.paid + two.paid, 0);
one.close(); two.close(); await relay.close();
console.log(`\n${t.count - t.fails}/${t.count} passed`);
await exit(t.fails ? 1 : 0);
