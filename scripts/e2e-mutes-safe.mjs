// `npm run e2e:mutesafe`: the block list is published only over a list the app has read
// (docs/nostr.md, "A block is a change, put into the list the relays hold").
//
//   ~/…/local-only.sh --read npm run e2e:server -- dev -p 5141 -H 127.0.0.1
//   APP_URL=http://127.0.0.1:5141 npm run e2e:mutesafe          # `-- --only=a,c` runs those
//
// WHY. kind:10000 is one replaceable event that several apps write, with no undo. The app
// used to publish THIS DEVICE'S WHOLE COPY: a load that no relay answered sent an old copy
// with a new date, and a block pressed before the list had loaded dropped the people another
// app had muted since. Every case below asks the same thing of the relay afterwards: is
// everybody another app put there still there?
//
// Two local relays, a throwaway key, a NIP-07 stand-in. Nothing leaves this machine.

import { createRelay } from './local-relay.mjs';
import { SEEN_WHATS_NEW, checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { REST_MS } from './page-clock.mjs';
import { localAppUrl } from './local-target.mjs';
import { finalizeEvent, generateSecretKey, getPublicKey, nip19, nip44 } from 'nostr-tools';
import { goSettings, leaveSettings } from './settings-nav.mjs';

const APP = localAppUrl('http://127.0.0.1:3000');
await requireApp(APP, `Nothing is serving ${APP}. Start it with \`npm run e2e:server -- dev -p <port>\`.`);
const t = checker();
const ONLY = process.argv.find((a) => a.startsWith('--only='))?.slice(7).split(',');
const part = (id, title) => { if (ONLY && !ONLY.includes(id)) return false; console.log(`\n${id}. ${title}`); return true; };

// ---- the relays ----------------------------------------------------------------------------
// `delay` is asked at each REQ for the mute list: ms, or Infinity for a relay that takes the
// question and says nothing.
const makeRelay = async () => {
  const r = { delay: 0, refuse: false, reads: 0, published: [] };
  r.relay = createRelay({
    port: 0, log: null,
    reqDelay: (filters) => { if (!filters.some((f) => f.kinds?.includes(10000))) return 0; r.reads += 1; return r.delay; },
    refuse: (e) => (r.refuse && e.kind === 10000 ? 'blocked: not today' : null),
    onEvent: (e) => { if (e.kind === 10000) r.published.push(e); },
    sleep: (ms) => page.hold(ms), // a slow relay is slow on the page's clock
  });
  r.url = `ws://127.0.0.1:${await r.relay.ready}`;
  return r;
};
const one = await makeRelay();
const two = await makeRelay();
// Nothing listens there: a relay that is down.
const DEAD = 'ws://127.0.0.1:9';

const hex = (c) => c.repeat(64);
const MINE = hex('1');      // blocked here, in the copy this device holds
const OTHER_APP = hex('2'); // muted by another app after that copy
const SECRET = hex('3');    // muted by another app in the private half
const FRESH = getPublicKey(generateSecretKey()); // blocked in the test
const T0 = Math.floor(Date.now() / 1000) - 3600;

let me;
const account = () => { const sk = generateSecretKey(); const pk = getPublicKey(sk); me = { sk, pk, npub: nip19.npubEncode(pk), convo: nip44.v2.utils.getConversationKey(sk, pk) }; };
const list = (at, pub, priv = null) => finalizeEvent({
  kind: 10000, created_at: at, tags: pub.map((p) => ['p', p]),
  content: priv ? nip44.v2.encrypt(JSON.stringify(priv.map((p) => ['p', p])), me.convo) : '',
}, me.sk);
const put = (r, e) => { r.relay.events.set(e.id, e); return e; };
const newest = (...rs) => rs.flatMap((r) => [...r.relay.events.values()]).filter((e) => e.kind === 10000 && e.pubkey === me.pk).sort((a, b) => b.created_at - a.created_at)[0];
/** Everybody the list names, in either half. */
const names = (e) => {
  if (!e) return null;
  const inner = e.content ? JSON.parse(nip44.v2.decrypt(e.content, me.convo)) : [];
  return [...e.tags, ...inner].filter((x) => x[0] === 'p').map((x) => x[1]).sort();
};
const sorted = (...a) => a.sort();
const published = () => [...one.published, ...two.published];

// ---- the page ------------------------------------------------------------------------------
const { page } = await launchChrome({ name: 'mutesafe', clock: true, args: ['--disable-gpu'] });
const { send, until } = page;
const js = page.jsOrThrow;
await send('Page.enable'); await send('Runtime.enable');
let deny = false;
let shut = false; // the signer refuses each decrypt
let held = null;  // an array: signatures of the list wait in it
let signs = 0;
const log = [];
await send('Runtime.addBinding', { name: 'bmbSigner' });
page.on(async (m) => {
  if (m.method === 'Runtime.consoleAPICalled') log.push(m.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 200));
  if (m.method !== 'Runtime.bindingCalled' || m.params.name !== 'bmbSigner') return;
  const { rid, fn, args } = JSON.parse(m.params.payload);
  let out = null; let err = null;
  try {
    if (fn === 'getPublicKey') out = me.pk;
    else if (fn === 'signEvent') { if (args[0].kind === 10000) signs += 1; if (deny) err = 'user denied'; else { out = finalizeEvent(args[0], me.sk); if (held && args[0].kind === 10000) await new Promise((go) => held.push(go)); } }
    else if (fn === 'encrypt') out = nip44.v2.encrypt(args[1], me.convo);
    else if (shut) err = 'user denied';
    else out = nip44.v2.decrypt(args[1], me.convo);
  } catch (e) { err = String(e?.message ?? e); }
  await page.js(`window.__done?.(${JSON.stringify(rid)}, ${JSON.stringify({ out, err })})`);
});
await send('Page.addScriptToEvaluateOnNewDocument', { source: `${SEEN_WHATS_NEW};
  (() => { const waiting = new Map(); let n = 0;
    window.__done = (rid, r) => { const p = waiting.get(rid); waiting.delete(rid); if (p) r.err ? p.reject(new Error(r.err)) : p.resolve(r.out); };
    const call = (fn, ...args) => new Promise((resolve, reject) => { const rid = 'r' + (++n); waiting.set(rid, { resolve, reject }); window.bmbSigner(JSON.stringify({ rid, fn, args })); });
    window.nostr = { getPublicKey: () => call('getPublicKey'), signEvent: (e) => call('signEvent', e),
      nip44: { encrypt: (p, x) => call('encrypt', p, x), decrypt: (p, x) => call('decrypt', p, x) } };
  })();` });

/** `ms` of the page's time, ten times as fast and evenly: the signer and the relays answer in real time. */
const pause = async (ms) => { await page.skip(ms, { rate: 10 }); await wait(REST_MS); };
/** Until `fn` is true, for `ms` of the page's time at most. */
const until2 = async (fn, ms = 15000, step = 250) => (await page.skipUntil(fn, ms, { step, rate: 10 })) !== null;
const TRIGGER = `document.querySelector('button[aria-haspopup="menu"][aria-label^="Account:"]')`;

/**
 * Sign in and open the page of the person to block. The state is set on a page of this
 * origin with no app on it, so no earlier session of the app can publish into this one.
 */
async function open(relays, { copy = null, at = T0, extra = '' } = {}) {
  await send('Page.navigate', { url: `${APP}/robots.txt` });
  await until('document.readyState === "complete"');
  for (const r of [one, two]) r.published.length = 0;
  signs = 0;
  const saved = copy && { publicPubkeys: copy, publicOtherTags: [], privatePubkeys: [], privateOtherTags: [], updatedAt: at };
  await js(`(() => { localStorage.clear(); sessionStorage.clear(); ${SEEN_WHATS_NEW}
    localStorage.setItem('bmb:relays', ${JSON.stringify(JSON.stringify(relays))});
    localStorage.setItem('bmb:npub', '${me.npub}'); localStorage.setItem('bmb:signer', 'nip07');
    ${saved ? `localStorage.setItem('bmb:muted:${me.npub}', ${JSON.stringify(JSON.stringify(saved))});` : ''} ${extra} return 1; })()`);
  await load();
}
async function load() {
  await send('Page.navigate', { url: `${APP}/npub/${nip19.npubEncode(FRESH)}` });
  await until(`!!${TRIGGER}`, 45000);
}
/** MUTE on the open page, through its question. */
async function block() {
  await until(`!!document.querySelector('[data-block="${FRESH}"]')`, 20000);
  await js(`document.querySelector('[data-block="${FRESH}"]').click()`);
  await until(`!!document.querySelector('[role=dialog]')`, 5000);
  await js(`[...document.querySelectorAll('[role=dialog] button')].find((b) => b.textContent.trim().toLowerCase() === 'mute').click()`);
  return until(`!!document.querySelector('[data-blocked-notice]')`, 5000);
}
/** Settings › `group`. A person's page has no account button on screen, so by Home, inside the app. */
async function toSettings(group) {
  await js(`[...document.querySelectorAll('nav a, a')].find((a) => a.getAttribute('href') === '/').click()`);
  await until(`location.pathname === '/'`, 15000);
  return goSettings(js, group);
}
/** What the account menu says about the block list, or null. Leaves the menu as it found it. */
async function said() {
  await js(`${TRIGGER}.click()`);
  await wait(60);
  const text = await js(`(() => { const m = document.querySelector('[role="menu"]'); const n = m && [...m.querySelectorAll('[role="status"]')].filter((e) => /mute|block/i.test(e.textContent)); return n?.length ? n.map((e) => e.textContent.replace(/\\s+/g, ' ')).join(' | ') : null; })()`);
  await js(`${TRIGGER}.click()`);
  await wait(40);
  return text;
}
/** SHOTS_DIR=<dir>: the open menu with its line, at both widths. */
async function shot(name) {
  if (!process.env.SHOTS_DIR) return;
  const { mkdirSync, writeFileSync } = await import('node:fs');
  mkdirSync(process.env.SHOTS_DIR, { recursive: true });
  // To Home inside the app: an npub page has no account button on screen.
  const SEEN = `[...document.querySelectorAll('button[aria-haspopup="menu"][aria-label^="Account:"]')].find((b) => b.getBoundingClientRect().width > 0)`;
  await js(`[...document.querySelectorAll('nav a, a')].find((a) => a.getAttribute('href') === '/').click()`);
  await until(`!!${SEEN}`, 30000);
  for (const [as, size] of [['phone', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true }], ['desktop', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false }]]) {
    await send('Emulation.setDeviceMetricsOverride', size);
    await wait(600);
    if (!(await js(`!!document.querySelector('[role="menu"]')`))) await js(`${SEEN}.click()`);
    await wait(500);
    const m = await js(`(() => { const s = document.createElement('style'); s.textContent = 'nextjs-portal{display:none}'; document.head.append(s);
      const d = document.documentElement; const r = [...document.querySelectorAll('[role="menu"] [role="status"] button')].map((b) => { const x = b.getBoundingClientRect(); return Math.round(x.width) + 'x' + Math.round(x.height); });
      return 'scrollWidth ' + d.scrollWidth + ' of ' + d.clientWidth + ', button ' + r.join(' '); })()`);
    console.log(`       ${name}-${as}: ${m}`);
    writeFileSync(`${process.env.SHOTS_DIR}/${name}-${as}.png`, Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'));
    await js(`${SEEN}.click()`);
    await wait(200);
  }
  await send('Emulation.clearDeviceMetricsOverride');
  await wait(300);
}
const dot = () => js(`!!document.querySelector('[data-account-dot]')`);

// ===========================================================================================
if (part('a', 'no relay answers at the load: an old copy is never sent')) {
  account();
  put(one, list(T0 + 500, [MINE, OTHER_APP]));
  one.delay = Infinity;
  await open([one.url], { copy: [MINE], at: T0 });
  await until2(() => one.reads > 0);
  await pause(7000); // the read gives up at 4 s, the old code published 1.5 s later
  t.equal('nothing was published', published().length, 0);
  t.equal('...and no signature was asked for', signs, 0);
  t.ok('the account menu says that the list could not be loaded', /couldn’t be loaded/.test(await said() ?? ''), await said());
  await shot('menu-list-not-loaded');
  one.delay = 0;
  t.ok('it reads again by itself, and the message goes', await until2(async () => !(await dot()), 25000));
  await toSettings('general');
  t.ok('the newer list is here', await until(`/2 accounts/.test(document.querySelector('[data-menu-row="muted"]')?.innerText ?? '')`, 5000));
  t.equal('...and it is untouched on the relay', names(newest(one)), sorted(MINE, OTHER_APP));
}

if (part('b', 'MUTE before the list has loaded keeps what another app added')) {
  account();
  put(one, list(T0 + 500, [MINE, OTHER_APP], [SECRET]));
  one.delay = 3500; // the list is on its way while the person presses
  await open([one.url], { copy: [MINE], at: T0 });
  t.ok('blocked at once', await block());
  t.ok('the block went out', await until2(() => published().length > 0));
  t.equal('everybody is in the list', names(newest(one)), sorted(MINE, OTHER_APP, SECRET, FRESH));
  t.ok('the new one is in the private half', !JSON.stringify(newest(one).tags).includes(FRESH));
  one.delay = 0;
  await pause(2500);
  t.equal('one publish', published().length, 1);
}

if (part('c', 'another app changed the list after this page loaded it')) {
  account();
  put(one, list(T0, [MINE]));
  await open([one.url]);
  await until2(() => one.reads > 0);
  await pause(2500);
  one.relay.events.clear();
  put(one, list(T0 + 500, [MINE, OTHER_APP], [SECRET]));
  t.ok('blocked', await block());
  t.ok('the block went out', await until2(() => published().length > 0));
  t.equal('everybody is in the list', names(newest(one)), sorted(MINE, OTHER_APP, SECRET, FRESH));
}

if (part('d', 'the newer list is on the slow relay')) {
  account();
  put(one, list(T0, [MINE]));
  put(two, list(T0 + 500, [MINE, OTHER_APP]));
  two.delay = 3000; // later than the 1.5 s a plain read waits after its first answer
  await open([one.url, two.url]);
  t.ok('blocked', await block());
  t.ok('the block went out', await until2(() => published().length > 0));
  t.equal('everybody is in the list', names(newest(one, two)), sorted(MINE, OTHER_APP, FRESH));
  two.delay = 0;
}

if (part('e', 'a first device, and the one relay with the list is down')) {
  account();
  await open([one.url, DEAD]);
  t.ok('blocked', await block());
  t.ok('hidden here', await until(`!!document.querySelector('[data-blocked-notice]')`, 3000));
  t.ok('after its tries the menu says that it is not saved', await until2(async () => /not saved/i.test(await said() ?? ''), 40000, 1000), await said());
  t.equal('nothing was published over a list nobody could read', published().length, 0);
  await shot('menu-block-not-saved');
  // The relay is back, with the list.
  put(two, list(T0, [MINE], [SECRET]));
  await js(`localStorage.setItem('bmb:relays', ${JSON.stringify(JSON.stringify([one.url, two.url]))})`);
  await load();
  t.ok('the next load sends the block by itself', await until2(() => published().length > 0));
  t.equal('...into the list that was there', names(newest(one, two)), sorted(MINE, SECRET, FRESH));
  t.ok('...and the message is gone', await until2(async () => (await said()) === null, 5000), await said());
}

if (part('f', 'the signer says no, then yes; and a relay that refuses')) {
  account();
  put(one, list(T0, [MINE]));
  await open([one.url]);
  deny = true;
  t.ok('blocked', await block());
  t.ok('the menu says that it is not saved', await until2(async () => /not saved/i.test(await said() ?? ''), 12000), await said());
  t.ok('...and the closed menu has the dot', await dot());
  const asked = signs;
  await pause(4000);
  t.equal('the signer is not asked again by itself', signs, asked);
  deny = false;
  await js(`${TRIGGER}.click()`);
  await wait(300);
  await js(`[...document.querySelectorAll('[role="menu"] [role="status"] button')].find((b) => /retry/i.test(b.textContent)).click()`);
  t.ok('RETRY sends it', await until2(() => published().length === 1, 8000));
  t.equal('with everybody in it', names(newest(one)), sorted(MINE, FRESH));
  await js(`${TRIGGER}.click()`);
  t.ok('the message is gone', await until2(async () => (await said()) === null, 5000), await said());
  one.refuse = true;
  await js(`document.querySelector('[data-blocked-notice] button').click()`);
  t.ok('an UNMUTE that the relay refuses is not saved either', await until2(async () => /not saved/i.test(await said() ?? ''), 12000), await said());
  one.refuse = false;
  await load();
  t.ok('...and goes out at the next load', await until2(() => published().length === 2, 15000));
  t.equal('without the unblocked person', names(newest(one)), [MINE]);
}

if (part('g', 'an UNMUTE before the list has loaded')) {
  account();
  put(one, list(T0 + 500, [MINE, FRESH, OTHER_APP]));
  one.delay = 3500;
  await open([one.url], { copy: [MINE, FRESH], at: T0 });
  await until(`!!document.querySelector('[data-blocked-notice] button')`, 15000);
  await js(`document.querySelector('[data-blocked-notice] button').click()`);
  t.ok('it went out', await until2(() => published().length > 0));
  t.equal('only that person left the list', names(newest(one)), sorted(MINE, OTHER_APP));
  one.delay = 0;
  await pause(1500);
  t.ok('and they stay unblocked here', !(await js(`!!document.querySelector('[data-blocked-notice]')`)));
}

/** Press the button of the menu's line about the block list. */
async function pressLine() {
  await js(`${TRIGGER}.click()`);
  await wait(300);
  await js(`[...document.querySelectorAll('[role="menu"] [role="status"]')].find((e) => /mute|block/i.test(e.textContent)).querySelector('button').click()`);
  await wait(200);
  await js(`${TRIGGER}.click()`);
}

if (part('h', 'another app rewrote the private half, and the signer does not open it')) {
  account();
  put(one, list(T0, [MINE], [SECRET]));
  await open([one.url]);
  await until2(() => js(`(JSON.parse(localStorage.getItem('bmb:muted:${me.npub}') ?? '{}').privatePubkeys ?? []).length === 1`));
  const theirs = put(one, list(T0 + 500, [MINE], [SECRET, OTHER_APP]));
  shut = true;
  t.ok('blocked', await block());
  t.ok('the menu says that it is not saved, and why', await until2(async () => /not saved.*private/i.test(await said() ?? ''), 12000), await said());
  t.equal('...in one line, not two', (await said())?.includes(' | '), false);
  t.equal('nothing was published', published().length, 0);
  await shot('menu-private-half-shut');
  shut = false;
  await pressLine();
  t.ok('opened from that line, the block goes out', await until2(() => published().length > 0));
  t.ok('...dated after the other app\'s list', newest(one).created_at > theirs.created_at);
  t.equal('...with everybody in it', names(newest(one)), sorted(MINE, SECRET, OTHER_APP, FRESH));
  t.ok('...and the message is gone', await until2(async () => (await said()) === null, 5000), await said());
}

if (part('i', 'coming back to the page does not ask a signer twice')) {
  account();
  put(one, list(T0, [MINE]));
  await open([one.url]);
  await until2(() => one.reads > 0);
  await pause(1500);
  one.delay = Infinity;
  t.ok('blocked', await block());
  t.ok('no relay answered its tries', await until2(async () => /not saved/i.test(await said() ?? ''), 45000, 1000), await said());
  one.delay = 0;
  held = [];
  await pressLine();
  t.ok('RETRY asks for the signature', await until2(() => signs === 1, 8000));
  await js(`window.dispatchEvent(new Event('focus')); document.dispatchEvent(new Event('visibilitychange'))`);
  await pause(4000);
  t.equal('a return to the page asks for no second one', signs, 1);
  const go = held; held = null; go.forEach((f) => f());
  t.ok('the signature that was given is used', await until2(() => published().length === 1, 6000));
  t.equal('with everybody in it', names(newest(one)), sorted(MINE, FRESH));
}

if (part('j', 'the relay with the newer list cannot be reached at first')) {
  account();
  put(one, list(T0, [MINE]));
  const { createServer } = await import('node:net');
  const port = await new Promise((done) => { const s = createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => done(p)); }); });
  await open([one.url, `ws://127.0.0.1:${port}`, DEAD]);
  await until2(() => one.reads > 0);
  await pause(1500);
  const before = one.reads;
  t.ok('blocked', await block());
  await until2(() => one.reads > before);
  await pause(500);
  const late = createRelay({ port, log: null, onEvent: (e) => { if (e.kind === 10000) two.published.push(e); } });
  await late.ready;
  const theirs = list(T0 + 500, [MINE, OTHER_APP]);
  late.events.set(theirs.id, theirs);
  t.ok('the block went out', await until2(() => published().length > 0, 25000));
  t.equal('into the newer list', names(published().sort((a, b) => b.created_at - a.created_at)[0]), sorted(MINE, OTHER_APP, FRESH));
  late.close?.();
}

if (part('k', 'a private word kept here survives a relay that refuses')) {
  account();
  put(one, list(T0, [MINE]));
  one.refuse = true;
  const kept = { publicPubkeys: [MINE], publicOtherTags: [], privatePubkeys: [], privateOtherTags: [['word', 'spoiler']], updatedAt: T0 };
  await open([one.url], { extra: `localStorage.setItem('bmb:muted:${me.npub}', ${JSON.stringify(JSON.stringify(kept))});
    localStorage.setItem('bmb:mutes_edits:${me.npub}', ${JSON.stringify(JSON.stringify({ at: T0, add: [FRESH], remove: [] }))}); localStorage.setItem('bmb:mutes_kept_here:${me.npub}', '1');` });
  t.ok('the save that the relay refuses is tried', await until2(() => signs === 1, 20000));
  await pause(1500);
  one.refuse = false;
  await load();
  t.ok('the next load sends it', await until2(() => published().length > 0, 15000));
  const inner = newest(one).content ? JSON.parse(nip44.v2.decrypt(newest(one).content, me.convo)) : [];
  t.equal('...with the word and the block', inner.map((x) => x[1]).sort(), sorted('spoiler', FRESH));
}

/** The switch "My mutes" on Settings › Nostr, pressed; what it says then. Goes back to Home. */
async function pressSwitch() {
  await toSettings('nostr');
  await until(`!!document.querySelector('[data-nostr-sync="mutes"]')`, 5000);
  await js(`document.querySelector('[data-nostr-sync="mutes"]').click()`);
  await wait(100);
  const on = await js(`document.querySelector('[data-nostr-sync="mutes"]').getAttribute('aria-checked')`);
  await leaveSettings(js);
  return on;
}
if (part('l', '"Mute list" turned off while a save is on its way, and on again')) {
  // Off while the signer holds the signature: the list is signed, and still does not go out.
  account();
  put(one, list(T0, [MINE], [SECRET]));
  await open([one.url]);
  await until2(() => one.reads > 0);
  await pause(3000);
  held = [];
  await block();
  t.ok('the signer has the list', await until2(() => held.length > 0, 15000));
  t.equal('the switch goes off', await pressSwitch(), 'false');
  for (const go of held.splice(0)) go();
  held = null;
  await pause(3000);
  t.equal('nothing was published', published().length, 0);
  t.equal('...the relay has the list it had', names(newest(one)), sorted(MINE, SECRET));
  t.equal('...and the menu says nothing about the list', await said(), null);
  // Another app adds a name while it is off. No read here sees it.
  put(one, list(T0 + 500, [MINE, OTHER_APP], [SECRET]));
  one.reads = 0; signs = 0;
  await load();
  await pause(6000);
  t.equal('a reload with it off: no read, no signature', [one.reads, signs], [0, 0]);
  t.ok('the mute still works here', await js(`!!document.querySelector('[data-blocked-notice]')`));
  // On again while the relay is silent: nothing may go out over a list that was not read.
  one.delay = Infinity;
  t.equal('the switch goes on', await pressSwitch(), 'true');
  await pause(6000);
  t.equal('on, and no relay answers: nothing is published', [published().length, signs], [0, 0]);
  t.ok('...and the menu says so', /couldn’t be loaded/.test(await said() ?? ''), await said());
  one.delay = 0;
  t.ok('the relay answers: the mute goes out', await until2(() => published().length > 0, 30000));
  t.equal('...with every name of both sides', names(newest(one)), sorted(MINE, OTHER_APP, SECRET, FRESH));
  await pause(3000);
  t.equal('...once', published().length, 1);
  // Off during the load itself: a late answer changes nothing and asks nothing.
  one.delay = 2500; signs = 0;
  await load();
  await pressSwitch();
  await pause(5000);
  t.equal('off while the list is read: no signature, no line', [signs, await said()], [0, null]);
  one.delay = 0;
}

if (t.fails) { console.log('\n--- page log ---'); log.filter((l) => /mute/i.test(l)).slice(-25).forEach((l) => console.log('  ' + l)); }
console.log(t.fails ? `\n${t.fails} of ${t.count} FAILED` : `\n${t.count} of ${t.count} passed`);
await exit(t.fails ? 1 : 0);
