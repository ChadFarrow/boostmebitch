// End-to-end for HOW MANY CONNECTIONS A REMOTE SIGNER ENDS UP LISTING FOR THIS
// APP, against nothing but this machine.
//
// Usage:
//   npm run build && npx next start -p 3461      # in another terminal
//   APP_URL=http://127.0.0.1:3461 npm run e2e:claveentries
//   add --headed to watch, --keep to leave the browser open
//   E2E_SLOW=1 also runs the 90 s "not yet for the whole budget" scenario
//
// THE REPORT. Chad, on an iPhone with Clave, 2026-11-29: *"between the main app
// on the phone and the beta, and kind of sometimes it disconnecting, I'll have
// three or four listed in Clave."* Clave keeps ONE ROW PER CLIENT KEY
// (`SharedStorage.saveClientPermissions` upserts on (signer, client); a second
// approval of the same client key updates its row and is exempt from the cap of
// five — `ApprovalSheet.buildAndApprove`). So a row the user did not ask for is
// a client key this app minted while the signer still held the old one.
//
// THE STUB IS CLAVE AS ITS SOURCE READS (DocNR/clave, Shared/LightSigner.swift
// and Clave/AppState+NostrConnect.swift), not a generic responder:
//   - approving a `nostrconnect://` URI saves the row FIRST, then publishes the
//     ack — so an ack the page never receives still leaves a row behind;
//   - `connect` from a known client is "Already-paired client reconnecting",
//     from an unknown one "Invalid or missing bunker secret";
//   - every other method needs a row, else "Client not paired — …";
//   - `logout` removes the row, and only when it ARRIVES.
// The local relay keeps every kind:24133 and replays it to a new subscription,
// as relay.powr.build does for at least 60 s; a LOST ack is therefore one the
// stub never publishes, which is what a page that came back after the relay's
// window — or after Clave's three 2 s publishes — sees.
//
// HOW IT RUNS OFFLINE. The two pairing relays are a constant in
// lib/nostr/bunker.ts, so a page script swaps `window.WebSocket` before the app
// loads and points both hosts at the local relay (the e2e:qrretry approach);
// `bmb:relays` points everything else there too, and Chrome resolves no host
// but this one. Every key is per run. NOTHING LEAVES THE MACHINE.

import { createRelay } from './local-relay.mjs';
import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { REST_MS } from './page-clock.mjs';
import { finalizeEvent, generateSecretKey, getPublicKey, nip19, nip44 } from 'nostr-tools';
import { readFileSync } from 'node:fs';

const APP = process.env.APP_URL ?? 'http://127.0.0.1:3000';
// The newest "What's new" entry (lib/whats-new.ts), marked as seen on every
// fresh profile: the note opens as a dialog on a first visit, and the sign-in
// sheet never opens behind it. A tree without the note has no file: '' then.
const WHATS_NEW_ID = (() => {
  try { return /id: '([^']+)'/.exec(readFileSync(new URL('../lib/whats-new.ts', import.meta.url), 'utf8'))?.[1] ?? ''; } catch { return ''; }
})();
await requireApp(`${APP}/privacy`,
  `Nothing is serving ${APP}. Start it with \`npm run build && npx next start -p <port>\` and pass APP_URL.`);
const SLOW = process.env.E2E_SLOW === '1';

const t = checker();
const section = (s) => console.log(`\n${s}`);

// The shipped pairing relays (lib/nostr/bunker.ts, NOSTRCONNECT_RELAYS);
// e2e:pairing pins the list itself against the real hosts.
// Each host gets its OWN local relay, so one of them can be dropped alone: the
// Clave stand-in listens on the powr one only, the way Clave's proxy reaches it
// first (Clave docs/nip46-compatibility.md: the proxy keeps a primary
// subscription on relay.powr.build), and `bmb:relays` points at the other.
const LOCAL = `ws://127.0.0.1:${await createRelay({ port: 0, log: null }).ready}`;
const POWR = `ws://127.0.0.1:${await createRelay({ port: 0, log: null }).ready}`;
const ROUTES = { 'wss://offchain.pub': LOCAL, 'wss://relay.powr.build': POWR };

// ---- the Clave model ----------------------------------------------------------
const userSk = generateSecretKey();
const userPk = getPublicKey(userSk);
const userNpub = nip19.npubEncode(userPk);

/** The phones, each with a page clock of its own. What a stand-in dates is on the clock that is ahead
 *  the most, so no page takes an answer for an old one. `clientsSince` and `methodsSince` count on this
 *  process's clock alone. */
const phones = [];
const nowSec = () => Math.floor((Date.now() + Math.max(0, ...phones.map((p) => p.ahead()))) / 1000);

function claveModel() {
  /** clientPk -> { at } — Clave's ClientPermissions rows for this account. */
  const rows = new Map();
  const seen = []; // { client, method, at }
  /** 'answer' | 'deaf' — deaf reads every request and answers none. */
  let mode = 'answer';
  /** ms to hold a `sign_event` before answering (a late signer). */
  let signDelay = 0;
  /** ms to hold EVERY answer (an APNs wake that is slow). */
  let answerDelay = 0;
  const ws = new WebSocket(POWR);
  const opened = new Promise((r) => ws.addEventListener('open', r));
  const keyFor = (clientPk) => nip44.v2.utils.getConversationKey(userSk, clientPk);
  const publish = (clientPk, obj) => ws.send(JSON.stringify(['EVENT', finalizeEvent({
    kind: 24133,
    created_at: nowSec(),
    tags: [['p', clientPk]],
    content: nip44.v2.encrypt(JSON.stringify(obj), keyFor(clientPk)),
  }, userSk)]));
  ws.addEventListener('message', (m) => {
    const msg = JSON.parse(m.data);
    if (msg[0] !== 'EVENT' || msg[1] !== 'clave') return;
    const ev = msg[2];
    let req;
    try { req = JSON.parse(nip44.v2.decrypt(ev.content, keyFor(ev.pubkey))); } catch { return; }
    // The relay replays every stored request to this subscription when it
    // opens; only requests made while this stub runs are Clave's business.
    if (ev.created_at < startedAt) return;
    seen.push({ client: ev.pubkey, method: req.method, at: Date.now() });
    if (mode === 'deaf') return;
    const client = ev.pubkey;
    let reply;
    if (req.method === 'connect') {
      reply = rows.has(client) ? { id: req.id, result: 'ack' } : { id: req.id, result: '', error: 'Invalid or missing bunker secret' };
    } else if (req.method === 'logout') {
      if (!rows.has(client)) return; // Clave: a logout from an unpaired client is a silent no-op
      rows.delete(client);
      reply = { id: req.id, result: 'ack' };
    } else if (!rows.has(client)) {
      reply = { id: req.id, result: '', error: 'Client not paired — send connect with valid bunker secret first' };
    } else if (req.method === 'get_public_key') {
      reply = { id: req.id, result: userPk };
    } else if (req.method === 'ping') {
      reply = { id: req.id, result: 'pong' };
    } else if (req.method === 'sign_event') {
      reply = { id: req.id, result: JSON.stringify(finalizeEvent(JSON.parse(req.params[0]), userSk)) };
    } else {
      reply = { id: req.id, result: '', error: `unsupported: ${req.method}` };
    }
    const delay = answerDelay + (req.method === 'sign_event' ? signDelay : 0);
    // On session A's clock, the only one that a slow answer is tested on.
    if (delay) phones[0].hold(delay).then(() => publish(client, reply)); else publish(client, reply);
  });
  const startedAt = Math.floor(Date.now() / 1000);
  opened.then(() => ws.send(JSON.stringify(['REQ', 'clave', { kinds: [24133], '#p': [userPk] }])));
  return {
    opened,
    rows,
    seen,
    setMode: (m) => { mode = m; },
    setSignDelay: (ms) => { signDelay = ms; },
    setAnswerDelay: (ms) => { answerDelay = ms; },
    /** The user taps Approve on Clave's sheet for this URI. */
    approve(uri, { ack = true } = {}) {
      const u = new URL(uri);
      const clientPk = u.hostname || u.pathname.replace(/^\/+/, '');
      // Row FIRST, as `runSingleConnect` does — before any relay is reached.
      rows.set(clientPk, { at: Date.now() });
      if (ack) publish(clientPk, { id: Math.random().toString(36).slice(2), result: u.searchParams.get('secret') });
      return clientPk;
    },
    clientsSince: (at) => [...new Set(seen.filter((s) => s.at >= at).map((s) => s.client))],
    methodsSince: (at) => seen.filter((s) => s.at >= at).map((s) => s.method),
    close: () => ws.close(),
  };
}

/** Another app holding the SAME key, answering every request at once with
 *  Amber's words for a client it has no row for (docs/signers.md, "Two signer
 *  apps, one key"). */
function imposter() {
  const ws = new WebSocket(LOCAL);
  const opened = new Promise((r) => ws.addEventListener('open', r));
  const startedAt = Math.floor(Date.now() / 1000);
  ws.addEventListener('message', (m) => {
    const msg = JSON.parse(m.data);
    if (msg[0] !== 'EVENT' || msg[1] !== 'imposter') return;
    const ev = msg[2];
    if (ev.created_at < startedAt) return;
    const key = nip44.v2.utils.getConversationKey(userSk, ev.pubkey);
    let req;
    try { req = JSON.parse(nip44.v2.decrypt(ev.content, key)); } catch { return; }
    ws.send(JSON.stringify(['EVENT', finalizeEvent({
      kind: 24133, created_at: nowSec(), tags: [['p', ev.pubkey]],
      content: nip44.v2.encrypt(JSON.stringify({ id: req.id, result: '', error: 'no permission' }), key),
    }, userSk)]));
  });
  opened.then(() => ws.send(JSON.stringify(['REQ', 'imposter', { kinds: [24133], '#p': [userPk] }])));
  return { opened, close: () => ws.close() };
}

// ---- the browser: an iPhone -----------------------------------------------------
// ---- what the page shows while it waits ---------------------------------------
// Every signer notice by its own words, and whether its box wears the magenta
// that the failure banner wears (`border-nostr`), read off the DOM.
const NOTICE_RE = 'Checking the link to your signer|Reconnecting to your signer|Waiting for you to approve|Signer disconnected|No answer from your signer|refused this connection|not open anymore|Waiting for your signer';
const NOTICES = `(() => {
  const out = [];
  const re = new RegExp(${JSON.stringify(NOTICE_RE)}, 'i');
  for (const el of document.querySelectorAll('p, span, div, [role="status"]')) {
    if (el.children.length > 3) continue;
    const t = (el.innerText || '').replace(/\\s+/g, ' ').trim();
    if (!t || t.length > 300 || !re.test(t)) continue;
    let box = el, magenta = false;
    for (let i = 0; i < 6 && box; i += 1, box = box.parentElement) {
      const c = typeof box.className === 'string' ? box.className : '';
      if (/(^|\\s)border-nostr/.test(c) || /(^|\\s)text-nostr/.test(c) || /(^|\\s)bg-nostr/.test(c)) { magenta = true; break; }
    }
    out.push((magenta ? 'MAGENTA ' : 'plain ') + t.match(re)[0]);
  }
  return [...new Set(out)];
})()`;

const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
const ROUTE = `(() => {
  const routes = ${JSON.stringify(ROUTES)};
  const Real = window.WebSocket;
  window.__e2eSockets = [];
  function Routed(url, protocols) {
    const bare = String(url).replace(/\\/+$/, '');
    const host = routes[bare] ? bare : null;
    if (host) url = routes[bare];
    const s = protocols === undefined ? new Real(url) : new Real(url, protocols);
    s.__e2eHost = host;
    window.__e2eSockets.push(s);
    return s;
  }
  Routed.prototype = Real.prototype;
  for (const k of ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED']) Routed[k] = Real[k];
  window.WebSocket = Routed;
  // A tap on the Clave anchor must run the page's own onClick (it marks the
  // pairing as handed over) WITHOUT leaving for clave.casa, which this machine
  // cannot reach. Capture runs before React's root listener; preventDefault
  // stops only the navigation. The escape button's scripted click (openAppLink)
  // lands here too, so each link handed to an app is recorded.
  window.addEventListener('click', (e) => {
    const a = e.target && e.target.closest && e.target.closest('a[href^="https://clave.casa/"], a[href^="clave://"], a[href^="nostrconnect:"]');
    if (!a) return;
    e.preventDefault();
    (window.__e2eAppLinks = window.__e2eAppLinks || []).push(a.getAttribute('href'));
  }, true);
})();`;

// `localStorage['e2e:idb'] = 'slow:<ms>'` delays every IndexedDB open on the
// NEXT page load: the sealed store (`bmb-keys`) of a cold WebKit, which can
// take seconds. Read once per document, so a test sets it, then reloads.
const IDB_FAULT = `(() => {
  const mode = localStorage.getItem('e2e:idb');
  if (!mode || !mode.startsWith('slow:')) return;
  const ms = Number(mode.slice(5)) || 0;
  const realOpen = IDBFactory.prototype.open;
  const desc = Object.getOwnPropertyDescriptor(IDBRequest.prototype, 'onsuccess');
  IDBFactory.prototype.open = function (...args) {
    const req = realOpen.apply(this, args);
    Object.defineProperty(req, 'onsuccess', {
      configurable: true,
      set(fn) { desc.set.call(req, fn ? (e) => setTimeout(() => fn.call(req, e), ms) : null); },
      get() { return desc.get.call(req); },
    });
    return req;
  };
})();`;

async function phone(name) {
  const b = await launchChrome({
    name,
    clock: true,
    args: ['--disable-gpu', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'],
  });
  const p = b.page;
  phones.push(p);
  /** `ms` of the page's time, ten times as fast and evenly: the signer and the relays answer in real time. */
  p.pause = async (ms) => { await p.skip(ms, { rate: 10 }); await wait(REST_MS); };
  await p.send('Page.enable');
  await p.send('Runtime.enable');
  await p.send('Network.enable');
  await p.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
  await p.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await p.send('Network.setUserAgentOverride', { userAgent: IPHONE_UA, platform: 'iPhone' });
  await p.send('Page.addScriptToEvaluateOnNewDocument', { source: ROUTE });
  await p.send('Page.addScriptToEvaluateOnNewDocument', { source: IDB_FAULT });
  p.exceptions = [];
  p.on((m) => {
    if (m.method === 'Runtime.exceptionThrown') {
      p.exceptions.push((m.params.exceptionDetails?.exception?.description ?? 'exception').slice(0, 300));
    }
  });
  return p;
}

const H = (p) => {
  const { send, js, until } = p;
  const load = async (path = '/') => {
    await send('Page.navigate', { url: `${APP}${path}` });
    await until('document.readyState === "complete"', 30000);
    await p.pause(1500);
  };
  const clickText = (sel, re) => js(`(() => { const b = [...document.querySelectorAll(${JSON.stringify(sel)})].find((x) => ${re}.test((x.innerText || x.textContent || '').trim())); if (!b || b.disabled) return false; b.click(); return true; })()`);
  return {
    load,
    async fresh() {
      await load('/privacy');
      await js(`(() => { localStorage.clear(); sessionStorage.clear(); localStorage.setItem('bmb:relays', ${JSON.stringify(JSON.stringify([LOCAL]))}); if (${JSON.stringify(WHATS_NEW_ID)}) localStorage.setItem('bmb:whats_new', ${JSON.stringify(WHATS_NEW_ID)}); return 1; })()`);
    },
    signedIn: () => js(`localStorage.getItem('bmb:npub') === ${JSON.stringify(userNpub)} && !!window.nostr`),
    /** Open the sign-in modal and return the URI behind the Clave anchor, or null: `done` (page code) came true
     *  first. A page that signs in by itself has no Sign in button left to look for. */
    async openClave(done = 'false') {
      for (let i = 0; i < 40; i += 1) {
        if (await js(done)) return null;
        if (await js(`!!document.querySelector('a[href^="https://clave.casa/connect/"]')`)) break;
        if (!(await js(`!!document.querySelector('[role="dialog"]')`))) {
          if (!(await clickText('header button, header a', '/^Sign in/i'))) await clickText('button', '/^Sign in/i');
          await wait(300);
          await clickText('[role="menuitem"], button', '/Sign in with Nostr/i');
        }
        await wait(500);
      }
      const href = await js(`document.querySelector('a[href^="https://clave.casa/connect/"]')?.getAttribute('href') ?? null`);
      if (!href) return null;
      return new URL(href).searchParams.get('uri');
    },
    /** The tap on the anchor (navigation suppressed by ROUTE). */
    tapClave: () => js(`(() => { const a = document.querySelector('a[href^="https://clave.casa/connect/"]'); if (!a) return false; a.click(); return true; })()`),
    /** What the browser fires when the user switches back from Clave. */
    returnToTab: () => js(`(() => { document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('focus')); return 1; })()`),
    async closeModal() {
      for (let i = 0; i < 4; i += 1) {
        if (!(await js(`!!document.querySelector('[role="dialog"]')`))) return true;
        const x = await js(`(() => { const b = document.querySelector('[role="dialog"] button[aria-label="Close"]') || document.querySelector('button[aria-label="Close"]'); if (b) { b.click(); return true; } return false; })()`);
        if (!x) {
          await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
          await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
        }
        await wait(500);
      }
      return !(await js(`!!document.querySelector('[role="dialog"]')`));
    },
    async openAccountMenu() {
      for (let i = 0; i < 20; i += 1) {
        if (await js(`!!document.querySelector('[role="menu"]')`)) return true;
        await js(`(() => { const b = document.querySelector('button[aria-haspopup="menu"][aria-label^="Account"]') || document.querySelector('button[aria-haspopup="menu"]'); b && b.click(); return 1; })()`);
        await wait(400);
      }
      return false;
    },
    menuText: () => js(`document.querySelector('[role="menu"]')?.innerText ?? null`),
    async signOut() {
      if (!(await this.openAccountMenu())) return false;
      return clickText('[role="menu"] button', '/^sign out$/i');
    },
    startSign: (tag) => js(`(() => {
      window.__r = window.__r || {};
      window.__r[${JSON.stringify(tag)}] = 'pending';
      window.nostr.signEvent({ kind: 1, created_at: Math.floor(Date.now() / 1000), tags: [], content: ${JSON.stringify(tag)} })
        .then(() => { window.__r[${JSON.stringify(tag)}] = 'ok'; })
        .catch((e) => { window.__r[${JSON.stringify(tag)}] = 'err: ' + (e && e.message ? e.message : e); });
      return 1;
    })()`),
    signResult: (tag) => js(`(window.__r || {})[${JSON.stringify(tag)}] ?? null`),
    dotUp: () => js(`[...document.querySelectorAll('button[aria-haspopup="menu"]')].some((b) => /signer disconnected|signer refused/i.test(b.getAttribute('aria-label') || ''))`),
    dropSockets: (host = null) => js(`(() => { let n = 0; for (const s of window.__e2eSockets || []) { if (${JSON.stringify(host)} !== null && s.__e2eHost !== ${JSON.stringify(host)}) continue; if (s.readyState <= 1) { s.close(); n += 1; } } return n; })()`),
    notices: () => js(NOTICES),
    /** Poll `done` for `ms` of the page's time while collecting every notice shown; returns the set. */
    async watch(done, ms) {
      const seen = new Set();
      await p.skipUntil(async () => {
        for (const n of (await js(NOTICES)) ?? []) seen.add(n);
        return done();
      }, ms, { step: 500, rate: 10 });
      return [...seen];
    },
  };
};

/** Pair a fresh origin through the iPhone Clave row; returns the client key. */
async function pairFresh(h, p, clave) {
  await h.fresh();
  await h.load('/');
  const uri = await h.openClave();
  if (!uri) return { ok: false, why: 'no Clave anchor' };
  await h.tapClave();
  const clientPk = clave.approve(uri);
  await h.returnToTab();
  const ok = await p.until(`localStorage.getItem('bmb:npub') === ${JSON.stringify(userNpub)} && !!window.nostr`, 30000);
  return { ok, clientPk, uri };
}

const clave = claveModel();
await clave.opened;
await wait(300);
const p1 = await phone('clave-entries-a');
const h1 = H(p1);

// ---------------------------------------------------------------------------
section('1. Pair once through the Clave row: one row in Clave');
{
  const r = await pairFresh(h1, p1, clave);
  t.ok('signed in through the Clave anchor', r.ok, r.why ?? '');
  t.equal('Clave lists one connection', clave.rows.size, 1);
}

// ---------------------------------------------------------------------------
section('2. Reload three times: the restore reuses the client key, no new row');
{
  const t0 = Date.now();
  for (let i = 0; i < 3; i += 1) {
    await h1.load('/listen');
    await p1.until('!!window.nostr', 20000);
  }
  await h1.startSign('after-reloads');
  t.ok('it still signs', await p1.until(`(window.__r || {})['after-reloads'] === 'ok'`, 15000), await h1.signResult('after-reloads'));
  t.equal('one client key reached Clave across the reloads', clave.clientsSince(t0).length, 1);
  t.equal('Clave still lists one connection', clave.rows.size, 1);
}

// ---------------------------------------------------------------------------
section('3. Every relay socket drops, then the page comes back to the front: same key');
{
  const t0 = Date.now();
  t.ok('sockets dropped', (await h1.dropSockets()) > 0);
  await wait(500);
  await h1.returnToTab();
  await h1.startSign('after-drop');
  t.ok('it signs after the drop', await p1.until(`(window.__r || {})['after-drop'] === 'ok'`, 30000), await h1.signResult('after-drop'));
  t.ok('only the paired client key reached Clave', clave.clientsSince(t0).length <= 1, JSON.stringify(clave.clientsSince(t0)));
  t.equal('Clave still lists one connection', clave.rows.size, 1);
}

// ---------------------------------------------------------------------------
section('3b. Only the powr.build socket drops (the relay Clave reads): the app still reaches Clave');
{
  // Both pairing relays stay in the session; the stand-in, like Clave's proxy,
  // reads relay.powr.build only. The page stays in front: no return to the tab,
  // so nothing but the transport itself can recover.
  const since = Date.now(); const t0 = since + p1.ahead();
  const n = await h1.dropSockets('wss://relay.powr.build');
  t.ok('the powr.build sockets dropped', n > 0, String(n));
  await wait(500);
  await h1.startSign('powr-drop');
  const seen = await h1.watch(async () => (await h1.signResult('powr-drop')) !== 'pending', 60_000);
  const res = await h1.signResult('powr-drop');
  console.log(`  · after ${Math.round((Date.now() + p1.ahead() - t0) / 1000)} s: ${res}; notices: ${JSON.stringify(seen)}; dot: ${await h1.dotUp()}`);
  console.log(`  · Clave was asked: ${JSON.stringify(clave.methodsSince(since))}`);
  t.equal('it signs after a drop of the one relay Clave reads', res, 'ok');
  t.equal('Clave still lists one connection', clave.rows.size, 1);
  // Whatever happened, the next section starts from a working session.
  await h1.load('/listen');
  await p1.until('!!window.nostr', 30000);
}

// ---------------------------------------------------------------------------
section('4. A late signer (sign_event answered after 35 s): no dot, no alarm, no new row');
{
  clave.setSignDelay(35_000);
  const t0 = Date.now() + p1.ahead();
  await h1.startSign('late');
  let dot = false;
  const seen = await h1.watch(async () => {
    if (await h1.dotUp()) dot = true;
    return (await h1.signResult('late')) !== 'pending';
  }, 45_000);
  clave.setSignDelay(0);
  console.log(`  · after ${Math.round((Date.now() + p1.ahead() - t0) / 1000)} s; notices: ${JSON.stringify(seen)}`);
  t.equal('the late signature arrived', await h1.signResult('late'), 'ok');
  t.equal('no "signer disconnected" dot while it waited', dot, false);
  t.equal('no magenta notice while it waited', seen.filter((x) => x.startsWith('MAGENTA')), []);
  t.equal('Clave still lists one connection', clave.rows.size, 1);
}

// ---------------------------------------------------------------------------
section('4b. Clave on automatic signing (Full Trust): no "Waiting for you to approve"');
{
  // THE MODEL. Clave's public source (main, 2026-09-06) has no setting named
  // "automatic"; the one that signs with no tap is Full Trust, "Auto-sign all
  // requests" (Clave/Views/Home/ApprovalSheet.swift). Under it LightSigner
  // answers every method ONCE, with the result, from the app or from the
  // notification extension on an APNs wake — never a "not yet" first. That is
  // what the stand-in above does. The only writer of the approval notice is
  // withApprovalWait's `isApprovalPending` catch, so the text can come only from
  // a second app with the key (Amber's "no permission"), not from Clave.
  //
  // Each cell is read with the ACCOUNT MENU OPEN, where <BunkerApprovalNotice>
  // renders; a "no notice" with no surface mounted would prove nothing. The
  // imposter + 6 s cell is the positive control: it must show the text today.
  const APPROVE = /Waiting for you to approve/i;
  async function cell(tag, { delay = 0, dropPowr = false, limit = 45_000 } = {}) {
    clave.setAnswerDelay(delay);
    const t0 = Date.now(); const at = t0 + p1.ahead();
    if (dropPowr) { await h1.dropSockets('wss://relay.powr.build'); await wait(500); }
    await h1.openAccountMenu();
    await h1.startSign(tag);
    let approveSeen = false;
    const seen = await h1.watch(async () => {
      if (APPROVE.test((await h1.menuText()) ?? '')) approveSeen = true;
      return approveSeen || (await h1.signResult(tag)) !== 'pending';
    }, limit);
    if ((await h1.signResult(tag)) === 'pending') {
      // End a wait the cell has seen enough of, so the next cell starts clean.
      await p1.js(`(() => { const b = [...document.querySelectorAll('button')].find((x) => /stop waiting/i.test(x.textContent || '')); b && b.click(); return 1; })()`);
      await p1.until(`(window.__r || {})[${JSON.stringify(tag)}] !== 'pending'`, 15_000);
    }
    clave.setAnswerDelay(0);
    const res = await h1.signResult(tag);
    const signs = clave.methodsSince(t0).filter((m) => m === 'sign_event').length;
    console.log(`  · ${tag}: ${Math.round((Date.now() + p1.ahead() - at) / 1000)} s, ${res}; Clave signed ${signs}× with no tap; notices: ${JSON.stringify(seen)}`);
    await p1.js(`(() => { document.body.click(); return 1; })()`);
    if (dropPowr || res !== 'ok') { await h1.load('/listen'); await p1.until('!!window.nostr', 30_000); }
    return { res, approveSeen };
  }
  for (const delay of [1_000, 6_000, 25_000]) {
    const r = await cell(`auto-${delay / 1000}s`, { delay });
    t.equal(`Clave alone, ${delay / 1000} s: it signs`, r.res, 'ok');
    t.equal(`Clave alone, ${delay / 1000} s: no approval text`, r.approveSeen, false);
  }
  const bad = imposter();
  await bad.opened;
  {
    const r = await cell('auto-amber-1s', { delay: 1_000 });
    t.equal('with Amber, Clave 1 s: it signs', r.res, 'ok');
    t.equal('with Amber, Clave 1 s: no approval text', r.approveSeen, false);
  }
  {
    // OPEN, recorded rather than asserted: a reply later than the 5 s error
    // grace loses to Amber's "no permission". Whether Clave's extension ever
    // takes that long on a real phone is not measured; see the PR body.
    const r = await cell('auto-amber-6s', { delay: 6_000, limit: 20_000 });
    console.log(`  · CONTROL (open): with Amber, Clave 6 s → approval text shown: ${r.approveSeen}, result: ${r.res}`);
  }
  {
    const r = await cell('auto-amber-powr-drop', { delay: 0, dropPowr: true, limit: 40_000 });
    t.equal('with Amber and the powr socket dropped: Clave\'s no-tap signature lands', r.res, 'ok');
    t.equal('...and the page never asks the user to approve', r.approveSeen, false);
  }
  bad.close();
}

// ---------------------------------------------------------------------------
section('5. Two sessions for one key (a second storage partition): two rows, both sign');
const p2 = await phone('clave-entries-b');
const h2 = H(p2);
{
  const r = await pairFresh(h2, p2, clave);
  t.ok('the second session signed in', r.ok, r.why ?? '');
  t.equal('Clave lists two connections, one per partition', clave.rows.size, 2);
  await h1.startSign('a-two');
  await h2.startSign('b-two');
  t.ok('session A signs', await p1.until(`(window.__r || {})['a-two'] === 'ok'`, 15000), await h1.signResult('a-two'));
  t.ok('session B signs', await p2.until(`(window.__r || {})['b-two'] === 'ok'`, 15000), await h2.signResult('b-two'));
}

// ---------------------------------------------------------------------------
section('6. Sign out session B with the signer awake: its row goes');
{
  t.ok('sign out pressed', await h2.signOut());
  t.ok('signed out', await p2.until(`localStorage.getItem('bmb:npub') === null`, 10000));
  await p2.pause(1500);
  t.equal('Clave lists one connection again', clave.rows.size, 1);
}

// ---------------------------------------------------------------------------
section('7. Approve in Clave, the ack is lost, close the sheet, try again');
{
  // Session B is signed out and on the same origin it paired from.
  await h2.load('/');
  const before = clave.rows.size;
  const uri1 = await h2.openClave();
  t.ok('the Clave row is ready', !!uri1);
  await h2.tapClave();
  clave.approve(uri1, { ack: false }); // Clave saved its row; the page never hears
  await h2.returnToTab();
  await p2.pause(3000);
  t.ok('the modal closes', await h2.closeModal());
  const uri2 = await h2.openClave();
  t.ok('the Clave row is ready again', !!uri2);
  const sameKey = !!uri1 && !!uri2 && new URL(uri1).hostname === new URL(uri2).hostname;
  t.ok('the retry offers the SAME client key', sameKey, sameKey ? '' : 'a new client key was minted');
  await h2.tapClave();
  clave.approve(uri2);
  await h2.returnToTab();
  t.ok('signed in on the retry', await p2.until(`localStorage.getItem('bmb:npub') === ${JSON.stringify(userNpub)} && !!window.nostr`, 30000));
  t.equal('the retry added no second row for this partition', clave.rows.size, before + 1);
}

// ---------------------------------------------------------------------------
section('8. Sign out while the signer cannot be reached: the logout is lost');
{
  const before = clave.rows.size;
  clave.setMode('deaf');
  t.ok('sign out pressed', await h2.signOut());
  t.ok('signed out locally', await p2.until(`localStorage.getItem('bmb:npub') === null`, 10000));
  await p2.pause(6000); // past BUNKER_LOGOUT_TIMEOUT_MS
  clave.setMode('answer');
  // RECORDED, not asserted: Clave cannot remove a row it never heard about, and
  // nothing on this side can send the logout later without keeping a working
  // key on disk after the user signed out.
  console.log(`  · rows after a sign-out the signer never heard: ${clave.rows.size} (was ${before})`);
}

// ---------------------------------------------------------------------------
section('7b. Clave approves while the sheet is closed: reopening it finishes the sign-in');
{
  // Session B is signed out (section 8). The user handed the pairing to Clave,
  // closed the sheet, and approved in Clave afterwards: the ack sits on the
  // relay with nobody listening. Reopening the sheet is asking to sign in; it
  // must not need a second approval, and must not leave a second row.
  clave.setMode('answer');
  await h2.load('/');
  const before = clave.rows.size;
  const uri1 = await h2.openClave();
  t.ok('the Clave row is ready', !!uri1);
  await h2.tapClave();
  await p2.pause(1000);
  t.ok('the modal closes', await h2.closeModal());
  clave.approve(uri1);
  await p2.pause(1000);
  await p2.js(`(() => { const b = [...document.querySelectorAll('header button, header a')].find((x) => /^Sign in/i.test((x.innerText || '').trim())); b && b.click(); return 1; })()`);
  await wait(300);
  await p2.js(`(() => { const b = [...document.querySelectorAll('[role="menuitem"], button')].find((x) => /Sign in with Nostr/i.test((x.innerText || '').trim())); b && b.click(); return 1; })()`);
  const signedIn = await p2.until(`localStorage.getItem('bmb:npub') === ${JSON.stringify(userNpub)} && !!window.nostr`, 20000);
  t.ok('reopening signs in from the kept ack, with no second approval', signedIn);
  t.equal('one row for this pairing', clave.rows.size, before + 1);
  if (signedIn) {
    t.ok('sign out pressed', await h2.signOut());
    await p2.until(`localStorage.getItem('bmb:npub') === null`, 10000);
    await p2.pause(1500);
  }
}

// ---------------------------------------------------------------------------
section('7c. iOS reloads the page while the user is in Clave: the pairing is RESUMED, never replaced');
{
  // Session B is signed out (7b). The user taps the Clave row, approves in
  // Clave, and comes back to a page iOS RELOADED meanwhile: module state is
  // gone, and the pairing's client key exists only where it was persisted —
  // since #919, SEALED in IndexedDB, read after the page loads. The page must
  // listen on the key Clave approved, or Clave's ack reaches nobody and the
  // sheet waits for an approval that never comes.
  //
  // `slow sealed store` is the case #919 broke: a cold WebKit can take seconds
  // to open IndexedDB, and a sheet opened first minted a NEW key beside the one
  // Clave had just approved (fixed by `nostrConnectReady`).
  const pkOf = (uri) => new URL(uri).hostname.toLowerCase();
  const signedInJs = `localStorage.getItem('bmb:npub') === ${JSON.stringify(userNpub)} && !!window.nostr`;
  const setIdb = (mode) => p2.js(`(() => { ${mode ? `localStorage.setItem('e2e:idb', ${JSON.stringify(mode)})` : `localStorage.removeItem('e2e:idb')`}; return 1; })()`);
  /** The reload iOS did, then the user reopening the sheet AT ONCE. */
  async function backAfterReload(idb) {
    await setIdb(idb);
    await p2.send('Page.navigate', { url: `${APP}/` });
    await p2.until('document.readyState === "complete"', 30000);
    if (!(await p2.until(signedInJs, 300))) await h2.openClave(signedInJs);
    return p2.until(signedInJs, 20000);
  }
  // The record ids in the sealed store, read straight from IndexedDB (null
  // when it cannot be read).
  const SEALED_IDS_JS = `new Promise((res) => { const r = indexedDB.open('bmb-keys'); r.onerror = () => res(null); r.onsuccess = () => { const db = r.result; try { const q = db.transaction('keys').objectStore('keys').getAllKeys(); q.onsuccess = () => { db.close(); res(q.result.map(String)); }; q.onerror = () => { db.close(); res(null); }; } catch { db.close(); res(null); } }; })`;
  async function signOutB(signedIn) {
    await setIdb(null);
    if (signedIn) {
      t.ok('  sign out pressed', await h2.signOut());
      await p2.until(`localStorage.getItem('bmb:npub') === null`, 10000);
      // The sign-out's sealed delete is async, and on a page loaded with a slow
      // store it takes seconds. A load before it lands kills it, and the next
      // case then finds this session's key beside its own session's URI.
      t.ok('  the session key is off disk', await p2.until(`(${SEALED_IDS_JS}).then((ids) => !!ids && !ids.includes('bunker-sk'))`, 20000));
      await p2.pause(1500);
    } else {
      await h2.closeModal();
    }
  }
  for (const [label, gapMs, idb] of [['at once', 0, null], ['after 2 s', 2000, null], ['slow sealed store', 0, 'slow:2000']]) {
    clave.setMode('answer');
    await h2.load('/');
    const before = clave.rows.size;
    const t0 = Date.now();
    const uri1 = await h2.openClave();
    t.ok(`${label}: the Clave row is ready`, !!uri1);
    await h2.tapClave();
    if (gapMs) await p2.pause(gapMs);
    clave.approve(uri1);
    const signedIn = await backAfterReload(idb);
    t.ok(`${label}: signed in from Clave's approval, with no second one`, signedIn);
    const keys = clave.clientsSince(t0);
    t.ok(`${label}: only the approved client key reached Clave`,
      !!uri1 && keys.length === 1 && keys[0] === pkOf(uri1), JSON.stringify(keys));
    t.equal(`${label}: one row for this pairing`, clave.rows.size, before + 1);
    await signOutB(signedIn);
  }

  // The ack that lands as the page dies. The session's client key is a sealed
  // write, so it waits on an IndexedDB open; the pairing record used to be
  // dropped AT the ack, synchronously, so a reload inside that write lost both:
  // no session key to restore, and no pairing to resume. The record now stays
  // until the session key is sealed. IndexedDB is slowed on the first page
  // only, so the reload lands inside the write; the reloaded page is fast.
  {
    clave.setMode('answer');
    await setIdb('slow:2000');
    await h2.load('/');
    const before = clave.rows.size;
    const uri1 = await h2.openClave();
    t.ok('ack then reload: the Clave row is ready', !!uri1);
    await p2.pause(4000); // the pairing's own key is sealed (one slowed open)
    await h2.tapClave();
    clave.approve(uri1);
    // `bmb:bunker` is written in the same task as the ack's sign-in, before
    // its key's sealed write can open the store.
    t.ok('ack then reload: the ack reached the page', await p2.until(`!!localStorage.getItem('bmb:bunker')`, 15000));
    const keptUri = await p2.js(`(() => { try { return JSON.parse(localStorage.getItem('bmb:nc_pending')).uri; } catch { return null; } })()`);
    t.ok('ack then reload: the pairing is kept while the session key is being sealed', !!uri1 && keptUri === uri1);
    await setIdb(null);
    await p2.send('Page.navigate', { url: `${APP}/` });
    await p2.until('document.readyState === "complete"', 30000);
    // The session's key never reached disk, so the load signs out; the pairing
    // must still be waiting, under the key Clave approved.
    const signInJs = `[...document.querySelectorAll('header button, header a')].find((x) => /^Sign in/i.test((x.innerText || '').trim()))`;
    t.ok('ack then reload: the load signs out (the session key never reached disk)', await p2.until(`!!${signInJs}`, 15000));
    const waiting = await p2.js(`(() => { try { return JSON.parse(localStorage.getItem('bmb:nc_pending')).uri; } catch { return null; } })()`);
    t.ok('ack then reload: the pairing Clave approved is still waiting', !!uri1 && waiting === uri1,
      waiting ? `waiting ${pkOf(waiting).slice(0, 8)}…, Clave approved ${uri1 ? pkOf(uri1).slice(0, 8) : '?'}…` : 'nothing waiting');
    // Reopen the sheet ONCE: a resumed pairing takes the relay's stored ack and
    // signs in before the row can be read, so no anchor is waited for here.
    const t1 = Date.now();
    await p2.js(`(() => { const b = ${signInJs}; b && b.click(); return 1; })()`);
    await wait(300);
    await p2.js(`(() => { const b = [...document.querySelectorAll('[role="menuitem"], button')].find((x) => /Sign in with Nostr/i.test((x.innerText || '').trim())); b && b.click(); return 1; })()`);
    const signedIn = await p2.until(signedInJs, 20000);
    t.ok('ack then reload: signed in from the approval Clave already gave', signedIn);
    // Non-empty, or a new key that never hears back would pass it vacuously.
    const keys = clave.clientsSince(t1);
    t.ok('ack then reload: the session speaks to Clave under the approved key',
      !!uri1 && keys.length > 0 && keys.every((k) => k === pkOf(uri1)), JSON.stringify(keys));
    t.equal('ack then reload: one row for this pairing', clave.rows.size, before + 1);
    t.ok('ack then reload: the pairing is dropped once the session key is sealed',
      await p2.until(`localStorage.getItem('bmb:nc_pending') === null`, 15000));
    await signOutB(signedIn);
  }

  // A pairing record whose URI is not its sealed key's. The URI is written to
  // localStorage at once and the key is sealed after; a page that dies between
  // them (the app closed while the user is in Clave) leaves the NEW URI beside
  // the OLD key. Resumed as one, the sheet hands Clave that URI and listens on
  // the other key: every approval is lost, for the record's whole 10 min TTL.
  // Built here directly: a parked pairing seals key K, then the record is
  // pointed at a URI of another key.
  {
    clave.setMode('answer');
    await h2.load('/');
    const uriK = await h2.openClave();
    t.ok('mismatch: the Clave row is ready', !!uriK);
    await h2.closeModal(); // parks the pairing; its key stays sealed
    await wait(800);
    const otherPk = getPublicKey(generateSecretKey());
    const uriX = uriK ? uriK.replace(/^nostrconnect:\/\/[0-9a-f]{64}/i, `nostrconnect://${otherPk}`) : null;
    await p2.js(`(() => { localStorage.setItem('bmb:nc_pending', JSON.stringify({ uri: ${JSON.stringify(uriX)}, ts: Date.now() })); return 1; })()`);
    await h2.load('/');
    const before = clave.rows.size;
    const t0 = Date.now();
    const uri2 = await h2.openClave();
    t.ok('mismatch: the sheet does not offer the URI of a key it does not hold', !!uri2 && pkOf(uri2) !== otherPk,
      uri2 ? `offers ${pkOf(uri2).slice(0, 8)}…, the record named ${otherPk.slice(0, 8)}…` : 'no Clave row');
    if (uri2) {
      await h2.tapClave();
      clave.approve(uri2);
    }
    const signedIn = await p2.until(signedInJs, 20000);
    t.ok('mismatch: signed in from that approval', signedIn);
    t.ok('mismatch: only the approved client key reached Clave',
      !!uri2 && clave.clientsSince(t0).every((k) => k === pkOf(uri2)), JSON.stringify(clave.clientsSince(t0)));
    t.equal('mismatch: one new row', clave.rows.size, before + 1);
    await signOutB(signedIn);
  }
}

// ---------------------------------------------------------------------------
/** Reload session A, wait for the restore to give its verdict, and read it. */
async function restoreVerdict(ms) {
  const t0 = Date.now() + p1.ahead();
  await h1.load('/listen');
  let banner = '';
  const seen = await h1.watch(async () => {
    if (await h1.dotUp()) {
      await h1.openAccountMenu();
      banner = (await h1.menuText()) ?? '';
      return true;
    }
    return false;
  }, ms);
  return { secs: Math.round((Date.now() + p1.ahead() - t0) / 1000), banner: banner.replace(/\s+/g, ' ').trim(), seen };
}

if (SLOW) {
  section('9a. Clave asleep, a second app with the key answers "no permission" (Amber)');
  {
    const bad = imposter();
    await bad.opened;
    clave.setMode('deaf');
    const t0 = Date.now();
    const v = await restoreVerdict(130_000);
    console.log(`  · after ${v.secs} s: ${v.banner.slice(0, 240) || '(no dot)'}`);
    console.log(`  · notices on the way: ${JSON.stringify(v.seen)}`);
    t.ok('it does not call a "not yet" a refusal, nor say pair again',
      !/refused|pair it again/i.test(v.banner), v.banner.slice(0, 200));
    // An `unreachable` keeps the revive going, which a refusal stopped. Watch
    // what that costs for three more minutes: how often it asks, and whether
    // each round brings the approval text back.
    const t1 = Date.now();
    const menus = new Set();
    let refusedLater = false;
    while (Date.now() - t1 < 180_000) {
      await h1.openAccountMenu();
      const m = ((await h1.menuText()) ?? '').replace(/\s+/g, ' ').trim();
      if (/refused|pair it again/i.test(m)) refusedLater = true;
      const line = (m.match(/Waiting for you to approve[^.]*|Signer disconnected[^.]*|No answer[^.]*|Reconnecting[^.]*|Checking the link[^.]*/i) ?? ['(none)'])[0].slice(0, 80);
      menus.add(line);
      await wait(5_000);
    }
    const connects = (at) => clave.methodsSince(at).filter((x) => x === 'connect').length;
    const lastMinute = connects(Date.now() - 60_000);
    console.log(`  · connects: ${connects(t0)} since the restore began, ${connects(t1)} in the 3 min after the verdict, ${lastMinute} in its last minute`);
    console.log(`  · menu lines: ${JSON.stringify([...menus])}`);
    t.equal('...nor later, while the revive keeps asking', refusedLater, false);
    // ONE more round, then quiet. The health flag's transition arms the
    // ladder's first rung; that rung's restore is SLOW (the whole 90 s
    // budget), and a slow failure ends the ladder (BUNKER_SLOW_ATTEMPT_MS). A
    // third round would be a reconnect storm at a signer that is asleep.
    t.equal('the revive stops after one slow round (no connect in the last minute)', lastMinute, 0);
    // Must still work: Clave wakes, the user comes back to the page (Amber is
    // still answering "no permission"), and the link returns with no press.
    // Under the old rule the refusal had stopped this revive for good.
    clave.setMode('answer');
    await h1.returnToTab();
    let back = false;
    for (let i = 0; i < 40 && !back; i += 1) {
      await wait(500);
      await h1.openAccountMenu();
      // No notice at all — "Checking the link" or "Reconnecting" is not back yet.
      back = !new RegExp(NOTICE_RE, 'i').test((await h1.menuText()) ?? '');
    }
    t.ok('Clave wakes, one return to the page: the link is back with no press', back);
    bad.close();
  }
  await h1.load('/listen');
  await p1.until('!!window.nostr', 30000);

  section('9b. Clave answers 6 s late on every request, a second app at once (tuned: 1 s past the grace)');
  {
    const bad = imposter();
    await bad.opened;
    clave.setAnswerDelay(6_000);
    const v = await restoreVerdict(130_000);
    clave.setAnswerDelay(0);
    bad.close();
    console.log(`  · after ${v.secs} s: ${v.banner.slice(0, 240) || '(no dot)'}`);
    console.log(`  · notices on the way: ${JSON.stringify(v.seen)}`);
    t.ok('it does not call a "not yet" a refusal, nor say pair again',
      !/refused|pair it again/i.test(v.banner), v.banner.slice(0, 200));
  }
}

// ---------------------------------------------------------------------------
section('7d. Nothing opened: the escape button hands over the bare nostrconnect:// URI');
{
  // Clave's App Store build (1.0, build 102) answers every clave:// URL with
  // `.ignore` ("Reserved namespace — no handlers yet"); only TestFlight builds
  // since 106 route clave://connect. Every build routes nostrconnect://. So the
  // escape under "Still nothing?" must dispatch the pairing URI itself.
  await h2.load('/');
  const uri1 = await h2.openClave();
  t.ok('escape: the Clave row is ready', !!uri1);
  await h2.tapClave();
  const escapeJs = `[...document.querySelectorAll('[role="dialog"] button')].find((x) => /Open the Clave app directly/i.test(x.innerText || ''))`;
  t.ok('escape: the button shows once nothing came back', (await p2.skipUntil(`!!${escapeJs}`, 15000, { rate: 10 })) !== null);
  await p2.js(`(() => { window.__e2eAppLinks = []; const b = ${escapeJs}; b && b.click(); return 1; })()`);
  const sent = await p2.js(`(window.__e2eAppLinks || []).slice(-1)[0] ?? null`);
  t.ok('escape: it dispatches the pairing URI itself, the scheme every Clave build routes',
    !!uri1 && sent === uri1, sent ? `${sent.slice(0, 48)}…` : 'nothing dispatched');
  t.ok('escape: the modal closes', await h2.closeModal());
}

section('Page health');
t.equal('no page exceptions (A)', p1.exceptions, []);
t.equal('no page exceptions (B)', p2.exceptions, []);

clave.close();
console.log(`\n${t.count - t.fails}/${t.count} passed`);
await exit(t.fails ? 1 : 0);
