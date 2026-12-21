// `npm run e2e:feedpause`: a return to the Home page within a minute shows the feed
// it has and reads nothing again (docs/nostr.md, "Feed loading", `revisitPauseMs`).
//
//   npm run e2e:server -- start -p 4031          # after `npm run build`, or `dev`
//   APP_URL=http://127.0.0.1:4031 npm run e2e:feedpause
//
// WHY. Every return to Home read the whole feed from five relays again, seconds after
// the last read. The pause must not hold back what somebody asked for, so most of this
// is about when it must NOT apply: the REFRESH button, a reload, this person's own new
// note, a minute gone by, and a feed that came back empty.
//
// One local relay takes every outside socket of the page (the fence's `outsideRelay`),
// the key is a throwaway, and the clock moves by a skew on the page's `Date.now`.
// About half a minute.

import { createRelay } from './local-relay.mjs';
import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { localAppUrl } from './local-target.mjs';
import { finalizeEvent, generateSecretKey, getPublicKey, nip19 } from 'nostr-tools';

const APP = localAppUrl('http://127.0.0.1:4031');
await requireApp(APP, `Nothing is serving ${APP}. Start it with \`npm run e2e:server -- start -p 4031\`.`);
const t = checker();
const now = () => Math.floor(Date.now() / 1000);

let feedReqs = 0; // the scan (kind:1 by `#k`), the replies (kind:1 by `#e`) and the deletions (kind:5)
let lastReq = Date.now();
const relay = createRelay({
  port: 0, log: null, capAt: 500,
  onReq: (filters) => {
    if (!filters.some((f) => (f.kinds?.includes(1) && (f['#k'] || f['#e'])) || f.kinds?.includes(5))) return;
    feedReqs++; lastReq = Date.now();
  },
});
const PORT = await relay.ready;
const put = (e) => relay.events.set(e.id, e);
const SHOW = '7b1c5d0e-0000-4000-8000-000000000001';
const note = (text, sk = generateSecretKey()) => finalizeEvent({
  kind: 1, created_at: now(), content: text,
  tags: [['i', `podcast:guid:${SHOW}`], ['k', 'podcast:guid'], ['i', 'podcast:item:guid:ep-1'], ['k', 'podcast:item:guid']],
}, sk);
const seed = () => { for (let i = 0; i < 60; i++) put(note(`stored note ${i}`)); };

const me = generateSecretKey();
const npub = nip19.npubEncode(getPublicKey(me));

const browser = await launchChrome({
  name: 'feedpause',
  outsideRelay: `ws://127.0.0.1:${PORT}/`,
  args: ['--disable-gpu', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'],
});
const { page } = browser;
const { send, until } = page;
const js = page.jsOrThrow;
await send('Page.enable');
await send('Runtime.enable');
await send('Network.enable');
let bytes = 0;
page.on((m) => { if (m.method === 'Network.webSocketFrameReceived') bytes += m.params.response.payloadData.length; });
await send('Runtime.addBinding', { name: 'bmbSigner' });
page.on(async (m) => {
  if (m.method !== 'Runtime.bindingCalled' || m.params.name !== 'bmbSigner') return;
  const { rid, event } = JSON.parse(m.params.payload);
  await js(`window.__signed(${rid}, ${JSON.stringify(finalizeEvent(event, me))})`).catch(() => {});
});
await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
  const real = Date.now.bind(Date); window.__skew = 0; Date.now = () => real() + window.__skew;
  const waiting = new Map(); let n = 0;
  window.__signed = (rid, e) => { waiting.get(rid)?.(e); waiting.delete(rid); };
  window.nostr = {
    getPublicKey: async () => ${JSON.stringify(getPublicKey(me))},
    signEvent: (event) => new Promise((ok) => { waiting.set(++n, ok); window.bmbSigner(JSON.stringify({ rid: n, event })); }),
  };
})();` });

const shows = (text) => until(`document.body.textContent.includes(${JSON.stringify(text)})`, 15000);
const go = async (path) => {
  const ok = await until(`(() => { const a = [...document.querySelectorAll('a[href]')].find((x) => new URL(x.href).pathname === ${JSON.stringify(path)}); if (!a) return false; a.click(); return true; })()`, 10000);
  await until(`location.pathname === ${JSON.stringify(path)}`, 10000);
  return ok;
};
/** Wait until the feed has asked nothing for a second and a half. */
const settle = async () => { await wait(1500); while (Date.now() - lastReq < 1500) await wait(200); };
const count = async (fn) => { const r = feedReqs; const b = bytes; await fn(); await settle(); return { reqs: feedReqs - r, kB: Math.round((bytes - b) / 1024) }; };
/** Leave for the Live page and come back to Home. */
const back = () => count(async () => { await go('/live'); await wait(400); await go('/'); });

await send('Page.navigate', { url: `${APP}/manifest.json` });
await until('document.readyState === "complete"');
await js(`(() => { localStorage.clear(); sessionStorage.clear(); localStorage.setItem('bmb:npub', ${JSON.stringify(npub)}); localStorage.setItem('bmb:signer', 'nip07'); return 1; })()`);

console.log('--- 0. an empty answer starts no pause ---');
const none = await count(async () => { await send('Page.navigate', { url: `${APP}/` }); await until('document.readyState === "complete"'); await wait(3000); });
t.ok(`the first load reads the feed (${none.reqs} REQs)`, none.reqs > 0);
seed();
const afterNone = await back();
t.ok(`a return after an empty read reads again (${afterNone.reqs} REQs)`, afterNone.reqs > 0 && await shows('stored note 59'));

console.log('--- 1. a return within the minute ---');
const quick = await back();
t.ok('the feed is on screen', await shows('stored note 59'));
t.ok('and nothing was read again', quick.reqs === 0, `${quick.reqs} REQs`);
console.log(`         a return that reads: ${afterNone.reqs} feed REQs, ${afterNone.kB} kB; within the minute: ${quick.reqs}, ${quick.kB} kB (both with the Live page's own)`);

console.log('--- 2. REFRESH reads at once ---');
put(note('somebody wrote this meanwhile'));
const press = await count(() => js(`[...document.querySelectorAll('button[title="Re-query relays"]')][0].click()`));
t.ok(`the button reads (${press.reqs} REQs) and brings the new note`, press.reqs > 0 && await shows('somebody wrote this meanwhile'));

console.log('--- 3. my own note ends the pause ---');
await until(`!!document.querySelector('button[aria-label="Reply"]')`, 15000);
await js(`document.querySelector('button[aria-label="Reply"]').click()`);
await until(`!!document.querySelector('textarea')`, 5000);
await js(`(() => { const x = document.querySelector('textarea'); x.focus(); return 1; })()`);
await send('Input.insertText', { text: 'my own reply' });
await until(`(() => { const b = [...document.querySelectorAll('button')].find((q) => q.textContent.trim() === 'send reply' && !q.disabled); if (!b) return false; b.click(); return true; })()`, 5000);
let sent = false;
for (let i = 0; i < 50 && !sent; i++) { sent = [...relay.events.values()].some((e) => e.kind === 1 && e.content === 'my own reply'); await wait(100); }
t.ok('the reply reached the local relay', sent);
await settle();
const own = await back();
t.ok(`the next return reads (${own.reqs} REQs) and shows it`, own.reqs > 0 && await shows('my own reply'));
const again = await back();
t.ok('and the one after that is paused again', again.reqs === 0, `${again.reqs} REQs`);

console.log('--- 4. a minute later, and after a reload ---');
put(note('a later note'));
await js('window.__skew += 61000');
const later = await back();
t.ok(`a return after 61 s reads (${later.reqs} REQs)`, later.reqs > 0 && await shows('a later note'));
await js('window.__skew -= 3600000');
const setBack = await back();
t.ok('a clock set back does not hold the feed', setBack.reqs > 0, `${setBack.reqs} REQs`);
const reload = await count(async () => { await send('Page.reload'); await wait(1500); });
t.ok(`a reload reads (${reload.reqs} REQs)`, reload.reqs > 0);

await browser.close();
relay.close();
console.log(`\n${t.count - t.fails} of ${t.count} passed`);
await exit(t.fails ? 1 : 0);
