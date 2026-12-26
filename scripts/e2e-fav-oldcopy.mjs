// End-to-end: an older copy of the favorites list on one relay (alpha only).
//
// Usage:
//   NEXT_PUBLIC_ALPHA=1 npm run e2e:server -- dev -p 4040          # in another terminal
//   BMB_APP=http://127.0.0.1:4040 npm run e2e:favoldcopy
//   EXPECT=off BMB_APP=... npm run e2e:favoldcopy   # against a build without the flag, and beta's
//   ONLY=reed npm run e2e:favoldcopy                # the cases whose name has the word
//
// WHAT IT PINS. A relay that was down at a publish keeps its old copy of the list. On
// alpha a page load sends that relay the newest signed event it read, unchanged
// (`resendList`, lib/nostr/favorites.ts). The older copy can also be the last good list,
// when the newest is another app's wipe, so most cases here end in NOTHING SENT: a big
// removal, an emptied list, a relay that did not answer, an encrypted half that is not
// open, a sign-out or an account switch in the middle of the read. The first two are
// Reed Bender's, found on OnlyBoosts. With EXPECT=off no case may send anything: beta
// and the main site do not have the repair.
//
// Each case has its own key, its own three relays on this machine and its own browser
// storage, so they run side by side. Every /api/ request is answered here. Nothing
// leaves this machine.

import { createRelay } from './local-relay.mjs';
import { checker, exit, launchChrome, requireApp, SEEN_WHATS_NEW, wait } from './cdp.mjs';
import { finalizeEvent, generateSecretKey, getPublicKey, nip19, nip44 } from 'nostr-tools';

const APP = process.env.BMB_APP ?? 'http://127.0.0.1:3000';
const ON = process.env.EXPECT !== 'off';
await requireApp(APP, `Nothing is serving ${APP}.`);

const t = checker();
const browser = await launchChrome({ name: 'fav-oldcopy', args: ['--disable-gpu'] });

// ---- lists ------------------------------------------------------------------
const NOW = Math.floor(Date.now() / 1000);
const entries = (n, from = 0) => Array.from({ length: n },
  (_, i) => ['i', `podcast:guid:${String(from + i).padStart(8, '0')}-0000-4000-8000-000000000000`]);
const half = (n, from) => (n ? [['medium', 'podcast'], ...entries(n, from), ['k', 'podcast:guid']] : []);

function account() {
  const sk = generateSecretKey();
  const pk = getPublicKey(sk);
  const key = nip44.v2.utils.getConversationKey(sk, pk);
  const seal = (tags) => nip44.v2.encrypt(JSON.stringify(tags), key);
  /** The account's list `age` seconds ago: `pub` public entries, `content` as given. */
  const list = (age, pub, content = '', head = []) => finalizeEvent({
    kind: 10333, created_at: NOW - age, tags: [['alt', 'PC 2.0 Favorites'], ...head, ...half(pub)], content,
  }, sk);
  const hidden = (age, n) => list(age, 0, seal(half(n)), [['visibility', 'private']]);
  return { sk, pk, key, npub: nip19.npubEncode(pk), list, hidden, seal };
}

// ---- relays -----------------------------------------------------------------
/** A relay that holds `event`. `got` is every kind 10333 that the app sent it, taken or refused. */
async function relay(event) {
  const x = { got: [], asked: 0, delay: 0, afterAnswer: null };
  const isList = (filters) => filters.some((f) => f.kinds?.includes(10333));
  const r = createRelay({
    port: 0,
    log: null,
    refuse: (e) => { if (e.kind === 10333) x.got.push(e); return null; },
    reqDelay: (filters) => { if (!isList(filters)) return 0; x.asked += 1; return x.delay; },
    onReq: (filters) => { if (isList(filters)) x.afterAnswer?.(); },
  });
  x.hold = (e) => { for (const [id, prev] of r.events) if (prev.kind === 10333 && prev.pubkey === e.pubkey) r.events.delete(id); r.events.set(e.id, e); };
  x.held = () => [...r.events.values()].find((e) => e.kind === 10333);
  if (event) x.hold(event);
  x.url = `ws://127.0.0.1:${await r.ready}`;
  return x;
}

// ---- a browser with the account's extension ------------------------------------
async function device(who, relays, { refuseDecrypt = false, privacy = null } = {}) {
  const space = await browser.openSpace();
  const page = await space.openTab();
  const d = { page, js: page.jsOrThrow, active: who, signed: 0, decrypts: 0, held: [] };
  const { send } = page;
  await send('Page.enable'); await send('Runtime.enable');
  await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/*', requestStage: 'Request' }] });
  await send('Runtime.addBinding', { name: 'bmbSigner' });
  page.on(async (m) => {
    if (m.method === 'Fetch.requestPaused') {
      return void send('Fetch.fulfillRequest', {
        requestId: m.params.requestId, responseCode: 404,
        responseHeaders: [{ name: 'content-type', value: 'application/json' }], body: Buffer.from('{}').toString('base64'),
      }).catch(() => {});
    }
    if (m.method === 'Runtime.consoleAPICalled') {
      const line = String(m.params.args[0]?.value ?? '');
      if (line.includes('and it stays: ')) d.held.push(line.split('and it stays: ')[1]);
      return;
    }
    if (m.method !== 'Runtime.bindingCalled' || m.params.name !== 'bmbSigner') return;
    const { rid, fn, args } = JSON.parse(m.params.payload);
    const { sk, pk, key } = d.active;
    let out = null, err = null;
    try {
      if (fn === 'getPublicKey') out = pk;
      else if (fn === 'signEvent') { if (args[0].kind === 10333) d.signed += 1; out = finalizeEvent(args[0], sk); }
      else if (fn === 'nip44.encrypt') out = nip44.v2.encrypt(args[1], key);
      else if (fn === 'nip44.decrypt') { d.decrypts += 1; if (refuseDecrypt) throw new Error('denied'); out = nip44.v2.decrypt(args[1], key); }
      else err = `no such method ${fn}`;
    } catch (e) { err = String(e?.message ?? e); }
    await d.js(`window.__bmbResolve?.(${JSON.stringify(rid)}, ${JSON.stringify({ out, err })})`).catch(() => {});
  });
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
    ${SEEN_WHATS_NEW}
    const waiting = new Map(); let n = 0;
    window.__bmbResolve = (rid, r) => { const p = waiting.get(rid); if (!p) return; waiting.delete(rid); r.err ? p.reject(new Error(r.err)) : p.resolve(r.out); };
    const call = (fn, ...args) => new Promise((resolve, reject) => { const rid = 'r' + (++n); waiting.set(rid, { resolve, reject }); window.bmbSigner(JSON.stringify({ rid, fn, args })); });
    window.nostr = {
      getPublicKey: () => call('getPublicKey'),
      signEvent: (e) => call('signEvent', e),
      nip44: { encrypt: (p, x) => call('nip44.encrypt', p, x), decrypt: (p, x) => call('nip44.decrypt', p, x) },
    };
  })();` });
  await send('Page.navigate', { url: `${APP}/manifest.json` }); // this origin, with no app running on it
  await page.until('document.readyState === "complete"');
  await d.js(`(() => { localStorage.clear();
    localStorage.setItem('bmb:relays', ${JSON.stringify(JSON.stringify(relays.map((r) => r.url)))});
    localStorage.setItem('bmb:npub', ${JSON.stringify(who.npub)});
    ${privacy ? `localStorage.setItem('bmb:fav_privacy:${who.npub}', '${privacy}');` : ''}
    return 1; })()`);

  /** One page load, up to the moment every relay got the read's question. */
  d.open = async () => {
    const before = relays.map((r) => r.asked);
    await send('Page.navigate', { url: `${APP}/favorites` });
    for (let i = 0; i < 600 && relays.some((r, k) => r.asked === before[k]); i++) await wait(100);
    if (relays.some((r, k) => r.asked === before[k])) throw new Error('the page never read the list');
  };
  /** ...and to its end. A read waits 1.5 s after the first list, 4 s at most. */
  d.load = async () => {
    await d.open();
    await wait(relays.some((r) => r.delay) ? 5500 : 3000);
  };
  d.library = () => d.js(`Object.keys(JSON.parse(localStorage.getItem('bmb:favorites:${who.npub}') ?? '{}')).length`);
  d.close = () => space.close();
  return d;
}

const sent = (...relays) => relays.map((r) => r.got.length);
const FIELDS = ['content', 'created_at', 'id', 'kind', 'pubkey', 'sig', 'tags'];
/** An event as its signed fields and nothing else, for a comparison byte for byte. */
const signed = (e) => JSON.stringify([Object.keys(e).sort(), FIELDS.map((k) => e[k])]);

// ---- the cases ----------------------------------------------------------------
const cases = {
  /** The repair itself: a relay that missed an ordinary change. */
  async 'normal repair'(ok) {
    const me = account();
    const [old, newest] = [me.list(900, 5), me.list(300, 6)];
    // A relay can add a field of its own to the JSON. It is not signed, and not sent on.
    const served = { ...newest, seen_by_relay: 1 };
    const [a, b, c] = [await relay(old), await relay(served), await relay(served)];
    const d = await device(me, [a, b, c]);
    await d.load(); await d.load();
    ok.equal('the library shows the newest list', await d.library(), 6);
    ok.equal('the relay with the old copy gets it once, the others nothing', sent(a, b, c), ON ? [1, 0, 0] : [0, 0, 0]);
    if (ON) ok.equal('the same signed event, byte for byte, and no other field', signed(a.got[0]), signed(newest));
    ok.equal('that relay now holds', a.held().id, (ON ? newest : old).id);
    await d.load();
    ok.equal('a later load sends nothing more', sent(a, b, c), ON ? [1, 0, 0] : [0, 0, 0]);
    ok.equal('nothing was signed and nothing was decrypted', [d.signed, d.decrypts], [0, 0]);
    await d.close();
    // A second device of the same person finds the relays equal.
    const two = await device(me, [a, b, c]);
    await two.load();
    ok.equal('a second device sends nothing after it', sent(a, b, c), ON ? [1, 0, 0] : [0, 0, 0]);
    await two.close();
  },

  async 'reed 1: twenty favorites behind a relay that the first read missed'(ok) {
    const me = account();
    const wiped = me.list(300, 1);
    const [a, b, c] = [await relay(me.list(900, 20)), await relay(wiped), await relay(wiped)];
    a.delay = Infinity;
    const d = await device(me, [a, b, c]);
    await d.load(); // believes the wipe, and saves it as this device's own copy
    a.delay = 0;
    await d.load(); await d.load();
    ok.equal('the library shows the newest list', await d.library(), 1);
    ok.equal('nothing is sent to any relay', sent(a, b, c), [0, 0, 0]);
    ok.equal('the twenty are still there', a.held().tags.filter((x) => x[0] === 'i').length, 20);
    await d.close();
  },

  async 'reed 2: 81, a wipe to 2, then 3, all private'(ok) {
    const me = account();
    const three = me.hidden(300, 3);
    const [a, b, c] = [await relay(me.hidden(900, 81)), await relay(me.hidden(600, 2)), await relay(three)];
    const d = await device(me, [a, b, c]);
    await d.load(); await d.load();
    ok.equal('the library shows the newest list', await d.library(), 3);
    ok.equal('nothing is sent to any relay', sent(a, b, c), [0, 0, 0]);
    ok.equal('the signer opened the newest list only, once', d.decrypts, 1);
    await d.close();
  },

  async 'the same three lists, public'(ok) {
    const me = account();
    const [a, b, c] = [await relay(me.list(900, 81)), await relay(me.list(600, 2)), await relay(me.list(300, 3))];
    const d = await device(me, [a, b, c]);
    await d.load(); await d.load();
    ok.equal('the library shows the newest list', await d.library(), 3);
    ok.equal('nothing is sent, not to the relay with the 2 either', sent(a, b, c), [0, 0, 0]);
    await d.close();
  },

  async 'a list emptied by another app'(ok) {
    const me = account();
    const [a, b, c] = [await relay(me.list(900, 2)), await relay(me.list(300, 0)), await relay(me.list(300, 0))];
    const d = await device(me, [a, b, c]);
    await d.load(); await d.load();
    ok.equal('nothing is sent', sent(a, b, c), [0, 0, 0]);
    await d.close();
  },

  async 'a list that shrank'(ok) {
    const me = account();
    const small = me.list(300, 4);
    const [a, b, c] = [await relay(me.list(900, 10)), await relay(small), await relay(small)];
    const d = await device(me, [a, b, c]);
    await d.load(); await d.load();
    ok.equal('6 of 10 gone: nothing is sent', sent(a, b, c), [0, 0, 0]);
    ok.equal('and the console says why', d.held.at(-1),
      ON ? 'the newest list holds much less, or an encrypted half is not open' : undefined);
    const usual = me.list(200, 8); // another device put four back
    b.hold(usual); c.hold(usual);
    await d.load(); await d.load();
    ok.equal('2 of 10 gone is an ordinary change: sent', a.got.map((e) => e.id), ON ? [usual.id] : []);
    await d.close();
  },

  async 'a relay that does not answer'(ok) {
    const me = account();
    const newest = me.list(300, 6);
    const [a, b, c] = [await relay(me.list(900, 5)), await relay(newest), await relay(newest)];
    c.delay = Infinity;
    const d = await device(me, [a, b, c]);
    await d.load(); await d.load();
    ok.equal('the library shows the newest list', await d.library(), 6);
    ok.equal('nothing is sent while one is silent', sent(a, b, c), [0, 0, 0]);
    ok.equal('and the console says why', d.held.at(-1), ON ? 'not every relay answered' : undefined);
    c.delay = 0;
    await d.load();
    ok.equal('it answers again: the old copy is replaced', a.got.map((e) => e.id), ON ? [newest.id] : []);
    await d.close();
  },

  async 'another device publishes between the read and the send'(ok) {
    const me = account();
    const newest = me.list(300, 6);
    const newer = me.list(100, 7);
    const [a, b, c] = [await relay(me.list(900, 5)), await relay(newest), await relay(newest)];
    const d = await device(me, [a, b, c]);
    await d.load(); // the first load of a new device adopts the list
    a.hold(me.list(900, 5)); a.got.length = 0;
    a.afterAnswer = () => a.hold(newer);
    await d.load();
    ok.equal('the relay keeps the newer list', a.held().id, newer.id);
    ok.equal('what it was sent is the list of the read', a.got.map((e) => e.id), ON ? [newest.id] : []);
    await d.close();
  },

  async 'private, and the signer refuses to open it'(ok) {
    const me = account();
    const newest = me.hidden(300, 6);
    const [a, b, c] = [await relay(me.hidden(900, 5)), await relay(newest), await relay(newest)];
    const d = await device(me, [a, b, c], { refuseDecrypt: true });
    await d.load(); await d.load();
    ok.equal('nothing is sent', sent(a, b, c), [0, 0, 0]);
    ok.equal('the signer is asked once on each load, as before', d.decrypts, 2);
    await d.close();
  },

  async 'private, and only the newest list was opened'(ok) {
    const me = account();
    const newest = me.hidden(300, 6);
    const [a, b, c] = [await relay(me.hidden(900, 5)), await relay(newest), await relay(newest)];
    const d = await device(me, [a, b, c]);
    await d.load(); await d.load();
    ok.equal('the library shows the newest list', await d.library(), 6);
    ok.equal('the older copy was not opened, so nothing is sent', sent(a, b, c), [0, 0, 0]);
    ok.equal('and the signer is not asked for it', d.decrypts, 1);
    await d.close();
  },

  async 'public, with the same encrypted half in every copy'(ok) {
    const me = account();
    const content = me.seal(half(2, 200));
    const newest = me.list(300, 6, content);
    const [a, b, c] = [await relay(me.list(900, 5, content)), await relay(newest), await relay(newest)];
    const d = await device(me, [a, b, c], { privacy: 'public' });
    await d.load(); await d.load();
    ok.equal('the older copy is compared without the signer, and replaced', a.got.map((e) => e.id), ON ? [newest.id] : []);
    ok.equal('the signer opened the half once', [d.signed, d.decrypts], [0, 1]);
    await d.close();
  },

  async 'sign-out in the middle of the read'(ok) {
    const me = account();
    const newest = me.list(300, 6);
    const [a, b, c] = [await relay(me.list(900, 5)), await relay(newest), await relay(newest)];
    const d = await device(me, [a, b, c]);
    await d.load(); // the account button is there from now on
    for (const r of [a, b, c]) r.delay = 3500;
    a.hold(me.list(900, 5)); a.got.length = 0;
    await d.open();
    const answers = Date.now() + 3500;
    const press = (find) => d.page.until(`(() => { const el = ${find}; if (!el) return false; el.click(); return true; })()`, 3000);
    const menu = `[...document.querySelectorAll('[role="menu"]')].find((m) => /sign out/i.test(m.innerText))`;
    await press(`[...document.querySelectorAll('button[aria-haspopup="menu"]')].find((b) => /^Account:/.test(b.getAttribute('aria-label') ?? ''))`);
    await press(`[...(${menu}?.querySelectorAll('button') ?? [])].find((b) => /^sign out$/i.test(b.textContent.trim()))`);
    await d.page.until(`!localStorage.getItem('bmb:npub')`, 3000);
    ok.ok('signed out before a relay answered', Date.now() < answers && !(await d.js(`localStorage.getItem('bmb:npub')`)));
    await wait(5500);
    ok.equal('nothing is sent', sent(a, b, c), [0, 0, 0]);
    await d.close();
  },

  async 'account switch in the middle of the read'(ok) {
    const [me, other] = [account(), account()];
    const newest = me.list(300, 6);
    const [a, b, c] = [await relay(me.list(900, 5)), await relay(newest), await relay(newest)];
    const d = await device(me, [a, b, c]);
    await d.load();
    for (const r of [a, b, c]) r.delay = 3500;
    a.hold(me.list(900, 5)); a.got.length = 0;
    await d.open();
    const answers = Date.now() + 3500;
    d.active = other; // the extension is on another account when the window gets the focus
    await d.page.until(`(window.dispatchEvent(new Event('focus')), localStorage.getItem('bmb:npub') === ${JSON.stringify(other.npub)})`, 3000);
    ok.ok('the other account is signed in before a relay answered',
      Date.now() < answers && (await d.js(`localStorage.getItem('bmb:npub')`)) === other.npub);
    await wait(9000); // both reads end
    ok.equal('nothing is sent', sent(a, b, c), [0, 0, 0]);
    ok.equal('nothing was signed', d.signed, 0);
    await d.close();
  },
};

// The dev server compiles the page once, before the cases share it.
await fetch(`${APP}/favorites`).then((r) => r.text());
const queue = Object.entries(cases).filter(([name]) => name.includes(process.env.ONLY ?? ''));
await Promise.all(Array.from({ length: 7 }, async () => {
  for (let next = queue.shift(); next; next = queue.shift()) {
    const [name, run] = next;
    // The lines of a case are printed together: seven of them run at the same time.
    const lines = [];
    const own = checker((line) => lines.push(line));
    await run(own).catch((e) => own.fail('the case ran to its end', String(e?.stack ?? e)));
    console.log(`\n--- ${name} ---\n${lines.join('\n')}`);
    if (own.fails) t.fail(name); else t.pass(name);
  }
}));

console.log(t.fails ? `\n${t.fails} of ${t.count} cases FAILED` : `\nall ${t.count} cases passed (${ON ? 'alpha' : 'no repair in this build'})`);
await exit(t.fails ? 1 : 0);
