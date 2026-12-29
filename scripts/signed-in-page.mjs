// A page of the app with a throwaway account, for the tests of the menu and of the settings
// (e2e:accountmenu, e2e:settings): a key behind `window.nostr` that stays in this process, an
// in-memory relay as the account's only relay, and a WebLN stand-in that can pay nothing.
// Nothing reaches a public relay or Podcast Index.
import { finalizeEvent, generateSecretKey, getPublicKey, nip04, nip19, nip44 } from 'nostr-tools';
import { SEEN_WHATS_NEW, launchChrome, requireApp, wait } from './cdp.mjs';
import { createRelay } from './local-relay.mjs';

export async function openSignedInPage(name) {
  const APP = process.env.APP_URL ?? 'http://127.0.0.1:3000';
  await requireApp(APP, `Nothing is serving ${APP}.`);
  const sk = generateSecretKey(); const pk = getPublicKey(sk); const npub = nip19.npubEncode(pk);
  const convo = nip44.v2.utils.getConversationKey(sk, pk);
  const relay = createRelay({ port: 0, log: null, onEvent: () => {} });
  const RELAY = `ws://127.0.0.1:${await relay.ready}`;
  const { page } = await launchChrome({ name, args: ['--disable-gpu'] });
  const { send, js, until } = page;
  const errors = [];
  await send('Page.enable'); await send('Runtime.enable');
  await send('Runtime.addBinding', { name: 'bmbSigner' });
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
    const waiting = new Map(); let n = 0;
    window.__bmbResolve = (rid, out, err) => { const p = waiting.get(rid); if (!p) return; waiting.delete(rid); err ? p.reject(new Error(err)) : p.resolve(out); };
    const call = (fn, args) => new Promise((resolve, reject) => { const rid = 'r' + (++n); waiting.set(rid, { resolve, reject }); window.bmbSigner(JSON.stringify({ rid, fn, args })); });
    window.nostr = {
      getPublicKey: () => call('getPublicKey', []), signEvent: (e) => call('signEvent', [e]),
      nip44: { encrypt: (p, t) => call('nip44.encrypt', [p, t]), decrypt: (p, c) => call('nip44.decrypt', [p, c]) },
      nip04: { encrypt: (p, t) => call('nip04.encrypt', [p, t]), decrypt: (p, c) => call('nip04.decrypt', [p, c]) },
    };
    const no = async () => { throw new Error('e2e: this wallet pays nothing'); };
    window.webln = { enable: async () => {}, isEnabled: async () => true, getBalance: async () => ({ balance: 2169 }),
      getInfo: async () => ({ node: { alias: 'e2e' }, methods: ['getInfo', 'getBalance'] }), keysend: no, sendPayment: no, makeInvoice: no };
  })();` });
  page.on(async (m) => {
    if (m.method === 'Runtime.exceptionThrown') { errors.push((m.params.exceptionDetails?.exception?.description ?? '').slice(0, 300)); return; }
    if (m.method !== 'Runtime.bindingCalled' || m.params.name !== 'bmbSigner') return;
    const { rid, fn, args } = JSON.parse(m.params.payload);
    let out = null; let err = null;
    try {
      if (fn === 'getPublicKey') out = pk;
      else if (fn === 'signEvent') out = finalizeEvent(args[0], sk);
      else if (fn === 'nip44.encrypt') out = nip44.v2.encrypt(args[1], convo);
      else if (fn === 'nip44.decrypt') out = nip44.v2.decrypt(args[1], convo);
      else if (fn === 'nip04.encrypt') out = await nip04.encrypt(sk, args[0], args[1]);
      else if (fn === 'nip04.decrypt') out = await nip04.decrypt(sk, args[0], args[1]);
      else err = `no such method ${fn}`;
    } catch (e) { err = String(e?.message ?? e); }
    await send('Runtime.evaluate', { expression: `window.__bmbResolve(${JSON.stringify(rid)}, ${JSON.stringify(out)}, ${JSON.stringify(err)})` });
  });

  const TRIGGER = `document.querySelector('header button[aria-haspopup="menu"]')`;
  const MENU = `${TRIGGER}?.parentElement?.querySelector('[role="menu"]')`;
  const go = async (path) => { await send('Page.navigate', { url: `${APP}${path}` }); await until(`document.readyState === 'complete'`, 30000); };
  const p = {
    APP, npub, pk, relay, page, send, js, until, errors, TRIGGER, MENU, go,
    /** A list of mutes on the relay, older than what the app publishes itself. */
    seedMutes(pubkeys) {
      for (const [id, e] of relay.events) if (e.kind === 10000) relay.events.delete(id);
      if (!pubkeys.length) return;
      const e = finalizeEvent({ kind: 10000, created_at: Math.floor(Date.now() / 1000) - 3600, tags: pubkeys.map((x) => ['p', x]), content: '' }, sk);
      relay.events.set(e.id, e);
    },
    /** A load of `path` with a clean storage: the throwaway account, or nobody. */
    async start({ signedIn = true, extra = {}, path = '/listen' } = {}) {
      await go('/llms.txt');
      const set = { 'bmb:relays': JSON.stringify([RELAY]), ...(signedIn ? { 'bmb:npub': npub, 'bmb:signer': 'nip07', [`bmb:fav_privacy:${npub}`]: 'off' } : {}), ...extra };
      await js(`(() => { localStorage.clear(); sessionStorage.clear(); ${SEEN_WHATS_NEW}
        for (const [k, v] of Object.entries(${JSON.stringify(set)})) localStorage.setItem(k, v); return 1; })()`);
      await go(path);
      return until(signedIn ? `/^Account:/.test(${TRIGGER}?.getAttribute('aria-label') ?? '')` : `/sign in/i.test(${TRIGGER}?.textContent ?? '')`, 30000);
    },
    size: (width, height, mobile = true) => send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile }).then(() => wait(300)),
    /** A real press in the middle of what `expr` is: what has no box cannot be pressed. */
    async press(expr) {
      const at = await js(`(() => { const el = ${expr}; if (!el) return null; el.scrollIntoView({ block: 'center' });
        const r = el.getBoundingClientRect(); return r.width && r.height ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null; })()`);
      if (!at) return false;
      await wait(120);
      for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: 1 });
      return true;
    },
    async key(k, code, vk) {
      // Enter needs its `text`, or Chrome makes no click from it.
      for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: k, code, windowsVirtualKeyCode: vk, ...(k === 'Enter' && type === 'keyDown' ? { text: '\r' } : {}) });
    },
    async openMenu() { if (!(await js(`!!${MENU}`))) await p.press(TRIGGER); return until(`!!${MENU}`, 5000); },
    async closeMenu() { if (await js(`!!${MENU}`)) await p.press(TRIGGER); return until(`!${MENU}`, 5000); },
    row: (id) => `document.querySelector('[data-menu-row="${id}"]')`,
    value: (id) => js(`document.querySelector('[data-menu-row="${id}"] [data-row-value]')?.textContent ?? null`),
    ls: (k) => js(`localStorage.getItem(${JSON.stringify(k)})`),
  };
  return p;
}
