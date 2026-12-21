// What this app signs and posts to Nostr, and that the person asked for it
// (docs/nostr.md, "What this app signs, and who asked", holds the table this run proves).
//
// A fake signer LOGS each call (method, kind, `d`) and can REFUSE one kind. The run then
// asks, for each flow: was the signer asked, how many times, for what, and what reached the
// relay. Chad, 2026-12-20: "I just have my signer set to allow all, so I don't really know
// what pop-ups I'm getting for signing stuff because everything's automatic."
//
// Server (env on the command line, never in .env.local; a throwaway Postgres on this machine
// with `npm run community:schema`; no Podcast Index key is needed, the songs are made up):
//   COMMUNITY_DB_URL=postgres://postgres@127.0.0.1:4041/postgres NEXT_PUBLIC_COMMUNITY_PLAYLISTS=on \
//   NEXT_PUBLIC_NOSTR_PLAYLISTS=on NEXT_PUBLIC_NOSTR_PLAYLIST_POINTERS=on NEXT_PUBLIC_CLIPS=on \
//   ~/Vibe/vibe-kit/test-net/local-only.sh --read npm run e2e:server -- dev -p 4040
//   APP_URL=http://localhost:4040 npm run e2e:nostrconsent              # every part
//   APP_URL=http://localhost:4040 npm run e2e:nostrconsent -- --only=maker,refuse
//
// PARTS (each stands alone; --log prints the signer log of each flow)
//   loads    opening each page signs nothing that goes to a relay
//   maker    "Also send to Nostr" in the playlist form: off for a new user, remembered, the
//            same value as the switch on "Nostr settings"; off sends nothing
//   edit     an entry that is on Nostr already is named, and is updated or removed only by a press
//   delete   DELETE removes the entry, also with the box off; a playlist never sent signs
//            nothing, also when a relay does not answer
//   refuse   a refused signature: our save stays (or, for the save's own signature, nothing is
//            saved), nothing else is signed in its place, and it is asked once
//   boost    a refused boost note is not posted with the site's key, and is asked once
//   lists    a mute this device holds and no relay does, refused: asked once, and once more on
//            the next load; the muted key stays in the encrypted half
//   syncmutes     the switch "Mute list": off = no read, no request to the signer, no event, and
//                 MUTE still works here; on again = one event with every name of both; a second
//                 account and a second device keep their own switch
//   syncsettings  the switch "App settings": the same, REMOVE FROM NOSTR, and a new device's
//                 favorites load with it off
//   settingsmerge  "App settings" on again: nothing goes out while no relay answers the read or the
//                 signer will not open the copy; a later choice of another device wins, also from
//                 a slow relay, a later copy about another setting does not; a sign-out stops it; the first
//                 change after the switch came on (or RESET) reads the copy first; a refused favorites
//                 switch that is put back is no choice
//   settingswait  a choice whose send is refused waits on disk, survives a reload and another
//                 account, and goes out; so does a change while a relay does not answer
//   clavesettings, ambersettings  a wallet change with a remote signer (NIP-46) and with Amber:
//                 the copy on Nostr is read before the send, how many requests that costs, and
//                 what a "no" or a slow approval does
//   reading       "Open my private lists by themselves": its default per signer, off = no decrypt,
//                 one value with "Keys & private lists"; RESET TO DEFAULTS sends nothing
//   bunker   the same playlist save through a remote signer (NIP-46): one request per signature
//   local    the key this app keeps on the device signs with no popup: our box is the only yes
//   away     signed out, and the browser's own key: no box, no switch, nothing on a relay
//   shotsettings  with SHOTS=<dir> only: the App settings row on, off, removed, waiting, remote signer
//   shots    with SHOTS=<dir> only: phone (390, mobile) and desktop (1280) pictures of each new
//            state, dark and light, for the review gate (review-screens.mjs shoots signed out only),
//            and <dir>/notes.md with scrollWidth against clientWidth and each control's size
//
// NOTHING reaches a public relay, and nothing is paid: every socket of the page goes to a
// relay on this machine, the keys are throwaway, and the wallet is a WebLN stand-in.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRelay } from './local-relay.mjs';
import { SEEN_WHATS_NEW, checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { localAppUrl } from './local-target.mjs';
import { finalizeEvent, generateSecretKey, getPublicKey, nip04, nip19, nip44 } from 'nostr-tools';

const APP = localAppUrl('http://localhost:4040');
const ONLY = (process.argv.find((a) => a.startsWith('--only=')) ?? '').slice(7).split(',').filter(Boolean);
const LOG = process.argv.includes('--log');
await requireApp(`${APP}/privacy`, `Nothing is serving ${APP}. Start the dev server (see the top of this file).`);
const t = checker();
const PLAYLIST = 32333;
const hex = (b) => Buffer.from(b).toString('hex');

// ---- the relay -------------------------------------------------------------------------
// `silent`: the relay takes a REQ of kind 32333 and never answers it.
// `silentSettings`: the same for kind 30078. `settingsDelay`: it answers that one so much later.
const state = { silent: false, silentSettings: false, settingsDelay: 0 };
const arrived = []; // every event the relay took, in order
const reads = []; // what each REQ asked the relay for: '10000', '30078 boostmebitch:settings' …
const settingsReadAt = []; // when each REQ for the app settings came in, ms
const relay = createRelay({
  port: 0, log: null, onEvent: (e) => { if (e.kind !== 24133) arrived.push(e); },
  reqDelay: (filters) => {
    reads.push(...filters.flatMap((f) => (f.kinds ?? []).map((k) => [k, ...(f['#d'] ?? [])].join(' '))));
    if (filters.some((f) => f['#d']?.includes('boostmebitch:settings'))) settingsReadAt.push(Date.now());
    const asks = (kind) => filters.some((f) => f.kinds?.includes(kind));
    return (state.silent && asks(PLAYLIST)) || (state.silentSettings && asks(30078)) ? Infinity : asks(30078) ? state.settingsDelay : 0;
  },
});
// A second one, for a page with `e2e:slowrelay` set: nos.lol is this one there, and it takes
// `slow.delay` ms to answer a read of kind 30078.
const slow = { delay: 0, arrived: [] };
const slowRelay = createRelay({
  port: 0, log: null, onEvent: (e) => { if (e.kind !== 24133) slow.arrived.push(e); },
  reqDelay: (filters) => (filters.some((f) => f.kinds?.includes(30078)) ? slow.delay : 0),
});
const RELAY = `ws://127.0.0.1:${await relay.ready}`;
const SLOW_RELAY = `ws://127.0.0.1:${await slowRelay.ready}`;
const tagOf = (e, n) => e?.tags.find((x) => x[0] === n)?.[1];
const onRelay = (kind, pk) => [...relay.events.values()].filter((e) => e.kind === kind && e.pubkey === pk);

// ---- the signer ------------------------------------------------------------------------
let user = null; // { sk, pk, npub }
const newUser = () => { const sk = generateSecretKey(); const pk = getPublicKey(sk); user = { sk, pk, npub: nip19.npubEncode(pk) }; return user; };
const calls = []; // 'sign:32333', 'nip44.encrypt', 'getPublicKey' …
let refuse = () => false; // (template) => refuse this signature
// Amber, on a page with `e2e:amber` set: the app's `intent:` link goes to this run, the answer
// lands on the clipboard `amber.ms` later, and the person's next tap in the page reads it.
// `junk`: a decrypt gets no answer, and the tap finds this text on the clipboard.
const amber = { ms: 0, junk: null };
const asked = () => calls.filter((c) => c.startsWith('sign:') || /encrypt|decrypt/.test(c));
const signs = () => calls.filter((c) => c.startsWith('sign:')).map((c) => Number(c.slice(5)));
const note = (label) => { if (LOG) console.log(`  [signer] ${label}: ${calls.join(' ') || 'nothing'}`); };

const { page } = await launchChrome({ name: `nostrconsent-${process.env.CLAUDE_CODE_SESSION_ID || 'local'}`, args: ['--disable-gpu'] });
const { send, js } = page;
await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
const freshIp = () => send('Network.setExtraHTTPHeaders', { headers: { 'x-real-ip': `10.80.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}` } });
await send('Runtime.addBinding', { name: 'bmbSigner' });
const siteSigned = []; // requests to the site-key routes
page.on(async (m) => {
  if (LOG && m.method === 'Runtime.exceptionThrown') {
    console.log(`  [page error] ${(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text).split('\n')[0]}`);
  }
  if (m.method === 'Network.requestWillBeSent' && /\/api\/nostr\/(site-sign|site-stamp|zap-receipt-sign)/.test(m.params.request.url)) {
    siteSigned.push(new URL(m.params.request.url).pathname);
    return;
  }
  if (m.method !== 'Runtime.bindingCalled' || m.params.name !== 'bmbSigner') return;
  const { rid, fn, args } = JSON.parse(m.params.payload);
  if (fn === 'amber') {
    const [type, payload] = args;
    calls.push(type === 'sign_event' ? `sign:${JSON.parse(payload).kind}` : type);
    if (amber.ms) await wait(amber.ms);
    if (amber.junk && type === 'nip44_decrypt') { await js(`window.__amberBack?.(${JSON.stringify(amber.junk)})`); return; }
    const self = nip44.v2.utils.getConversationKey(user.sk, user.pk);
    const answer = type === 'sign_event' ? JSON.stringify(finalizeEvent(JSON.parse(payload), user.sk))
      : type === 'nip44_encrypt' ? nip44.v2.encrypt(payload, self) : nip44.v2.decrypt(payload, self);
    await js(`window.__amberBack?.(${JSON.stringify(answer)})`);
    return;
  }
  calls.push(fn === 'signEvent' ? `sign:${args[0].kind}` : fn);
  let out, err = null;
  try {
    if (fn === 'getPublicKey') out = user.pk;
    else if (fn === 'signEvent') {
      if (refuse(args[0])) throw new Error('User rejected the request');
      out = finalizeEvent(args[0], user.sk);
    } else if (fn.startsWith('nip44')) {
      const key = nip44.v2.utils.getConversationKey(user.sk, args[0]);
      out = fn.endsWith('encrypt') ? nip44.v2.encrypt(args[1], key) : nip44.v2.decrypt(args[1], key);
    } else out = fn.endsWith('encrypt') ? await nip04.encrypt(user.sk, args[0], args[1]) : await nip04.decrypt(user.sk, args[0], args[1]);
  } catch (e) { err = String(e?.message ?? e); }
  await js(`window.__bmbResolve?.(${JSON.stringify(rid)}, ${JSON.stringify({ out, err })})`);
});
// Sockets to the local relay only; a NIP-07 signer unless the page was booted without one; a
// wallet that moves nothing.
await send('Page.addScriptToEvaluateOnNewDocument', { source: `
  (() => {
    const Real = window.WebSocket;
    function Local(url, protocols) {
      const u = String(url);
      const target = /^wss?:\\/\\/(localhost|127\\.0\\.0\\.1)(:\\d+)?\\/_next\\//.test(u) ? u
        : /nos\\.lol/.test(u) && localStorage.getItem('e2e:slowrelay') ? ${JSON.stringify(SLOW_RELAY)} : ${JSON.stringify(RELAY)};
      return protocols === undefined ? new Real(target) : new Real(target, protocols);
    }
    Local.prototype = Real.prototype;
    Object.assign(Local, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 });
    window.WebSocket = Local;
    ${SEEN_WHATS_NEW}
    window.__paid = 0;
    if (localStorage.getItem('e2e:webln')) window.webln = {
      enable: async () => {}, isEnabled: async () => true,
      getInfo: async () => ({ node: { alias: 'e2e' }, methods: ['getInfo', 'getBalance', 'keysend'] }),
      getBalance: async () => ({ balance: 1000000 }),
      keysend: async () => { window.__paid += 1; return { preimage: '00'.repeat(32) }; },
      sendPayment: async () => { throw new Error('e2e: keysend only'); },
      makeInvoice: async () => { throw new Error('e2e: keysend only'); },
    };
    if (localStorage.getItem('e2e:amber')) {
      let clip = '';
      Object.defineProperty(navigator, 'clipboard', { value: { readText: async () => clip, writeText: async (v) => { clip = v; } } });
      window.__amberBack = (answer) => { clip = answer; document.dispatchEvent(new Event('pointerdown')); };
      const real = HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click = function () {
        if (!this.href.startsWith('intent:')) return real.call(this);
        const [data, extras] = this.href.slice(7).split('#Intent;');
        const type = decodeURIComponent(/S\.type=([^;]*)/.exec(extras)?.[1] ?? '');
        window.bmbSigner(JSON.stringify({ rid: '', fn: 'amber', args: [type, decodeURIComponent(data)] }));
      };
    }
    if (localStorage.getItem('e2e:noext')) return;
    const waiting = new Map(); let n = 0;
    window.__bmbResolve = (rid, r) => { const p = waiting.get(rid); if (!p) return; waiting.delete(rid); r.err ? p.reject(new Error(r.err)) : p.resolve(r.out); };
    const call = (fn, ...args) => new Promise((resolve, reject) => {
      const rid = 'r' + (++n) + '-' + Math.random(); waiting.set(rid, { resolve, reject });
      window.bmbSigner(JSON.stringify({ rid, fn, args }));
    });
    window.nostr = {
      getPublicKey: () => call('getPublicKey'), signEvent: (e) => call('signEvent', e),
      nip44: { encrypt: (p, x) => call('nip44.encrypt', p, x), decrypt: (p, x) => call('nip44.decrypt', p, x) },
      nip04: { encrypt: (p, x) => call('nip04.encrypt', p, x), decrypt: (p, x) => call('nip04.decrypt', p, x) },
    };
  })();
` });

// ---- the page ---------------------------------------------------------------------------
const waitFor = async (expr, ms = 30000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await js(`!!(${expr})`)) return true; await wait(150); }
  return false;
};
const go = async (path) => { await send('Page.navigate', { url: `${APP}${path}` }); await wait(300); await waitFor(`document.readyState === 'complete'`); };
const SONGS = Array.from({ length: 12 }, (_, i) => ({ feedGuid: `e2e-feed-${i}`, itemGuid: `e2e-song-${i}` }));
const LABELS = Object.fromEntries(SONGS.map((s, i) => [s.itemGuid, { title: `Song ${i + 1}` }]));
const draftOf = (title) => ({
  draft: { title, description: 'Made by e2e:nostrconsent', ownerName: 'E2E', artUrl: '', songs: SONGS },
  editingId: null, expectedUpdatedAt: null, labels: LABELS, createdAt: Date.now(),
});
const draftJs = (title, slot = user?.npub ?? 'guest') => `localStorage.setItem('bmb:playlist_draft:${slot}', ${JSON.stringify(JSON.stringify(draftOf(title)))});`;
/** A browser with no history: cleared storage, then `signer` signed in. */
async function boot({ signer = 'nip07', extra = '' } = {}) {
  await freshIp();
  await send('Page.navigate', { url: `${APP}/manifest.json` });
  await waitFor(`document.readyState === 'complete'`);
  await js(`(async () => { localStorage.clear(); sessionStorage.clear();
    await new Promise((r) => { const q = indexedDB.deleteDatabase('bmb-keys'); q.onsuccess = q.onerror = q.onblocked = () => r(); });
    localStorage.setItem('bmb:relays', ${JSON.stringify(JSON.stringify([RELAY]))});
    ${signer ? `localStorage.setItem('bmb:npub', ${JSON.stringify(user.npub)}); localStorage.setItem('bmb:signer', ${JSON.stringify(signer)});` : ''}
    ${extra}
    return 1; })()`);
  forget(); siteSigned.length = 0; refuse = () => false; state.silent = false; state.silentSettings = false; state.settingsDelay = 0; slow.delay = 0; slow.arrived.length = 0;
}
const forget = () => { calls.length = 0; arrived.length = 0; reads.length = 0; };
const PUBLISH = `document.querySelector('[data-publish]')`;
const BOX = `document.querySelector('[data-testid=nostr-send] input[type=checkbox]')`;
const DONE = `document.getElementById('published-heading')`;
const MIRROR = `document.querySelector('[data-testid=nostr-copy]')?.dataset.state`;
const ENTRY = `document.querySelector('[data-testid=nostr-entry]')?.dataset.state`;
const click = (expr) => js(`(() => { const el = ${expr}; if (!el) return false; el.click(); return true; })()`);
const buttonWith = (re, root = 'document') => `[...(${root}?.querySelectorAll('button') ?? [])].find((b) => ${re}.test(b.textContent.trim()))`;
const DIALOG = `[...document.querySelectorAll('[role=dialog][aria-modal=true]:not([data-fullscreen-player])')].at(-1)`;
// In the open "Your favorites" window: pick another mode, and Switch.
const switchFavorites = async (label, also) => {
  const MODE = `document.querySelector('button[aria-haspopup="menu"][aria-label^="Favorites are"]')`;
  await waitFor(MODE, 8000); await click(MODE);
  const ITEM = `[...document.querySelectorAll('[role="menuitemradio"]')].find((x) => x.textContent.trim() === ${JSON.stringify(label)})`;
  await waitFor(ITEM, 5000); await click(ITEM);
  const OK = buttonWith('/^Switch$/', DIALOG);
  await waitFor(OK, 5000); forget(); if (also) await click(also);
  await click(OK);
  await quiet(5000);
};
const setTitle = (v) => js(`(() => { const el = document.getElementById('pl-title');
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(v)});
  el.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
const quiet = async (ms = 2500) => { await wait(ms); };

/** A new playlist in the form, as a reload shows it. */
async function openNew(title) {
  await js(`(() => { ${draftJs(title)} return 1; })()`);
  await go('/playlists/make');
  return waitFor(`document.getElementById('pl-title')?.value === ${JSON.stringify(title)} && ${PUBLISH}`);
}
async function openEdit(id) {
  await go(`/playlists/make?id=${id}`);
  return waitFor(`document.getElementById('pl-title')?.value && ${PUBLISH}?.textContent.trim() === 'SAVE'`);
}
/** PUBLISH or SAVE, and the published screen. Returns the signed kinds of this press alone. */
async function press(settle = 2500) {
  calls.length = 0; arrived.length = 0;
  await click(PUBLISH);
  const ok = await waitFor(DONE, 30000);
  await quiet(settle);
  return { ok, kinds: signs(), sent: arrived.map((e) => e.kind) };
}
const ownId = async (title) => {
  const r = await fetch(`${APP}/api/community-playlists?owner=${user.pk}`, { headers: { 'x-real-ip': `10.81.1.${Math.floor(Math.random() * 250)}` } }).then((x) => x.json()).catch(() => null);
  return r?.playlists?.find((p) => p.title === title)?.id ?? null;
};
const rows = async () => {
  const r = await fetch(`${APP}/api/community-playlists?owner=${user.pk}`, { headers: { 'x-real-ip': `10.81.2.${Math.floor(Math.random() * 250)}` } }).then((x) => x.json()).catch(() => null);
  return r?.playlists?.length ?? -1;
};
const TRIGGER = `document.querySelector('header button[aria-haspopup="menu"][aria-label^="Account:"]')`;
const POSTING = `document.querySelector('[data-menu-screen=posting]')`;
const SWITCH = `${POSTING}?.querySelector('[data-nostr-send="playlists"]')`;
async function openPosting() {
  await waitFor(TRIGGER, 20000);
  if (!(await js(`!!${POSTING}`))) {
    if (!(await js(`!!document.querySelector('[data-menu-screen=main]')`))) await click(TRIGGER);
    await waitFor(`document.querySelector('[data-menu-row="posting"]')`, 5000);
    await click(`document.querySelector('[data-menu-row="posting"]')`);
  }
  return waitFor(POSTING, 5000);
}
const closeMenu = () => js(`(() => { document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); return 1; })()`);
const pointers = (pk = user.pk) => onRelay(PLAYLIST, pk);

// ---- pictures (the `shots` part) ---------------------------------------------------------------
const SHOTS = process.env.SHOTS ?? '';
const shotNotes = [];
const PHONE = { width: 390, height: 844, deviceScaleFactor: 3, mobile: true };
const DESKTOP = { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false };
/** Both widths of the screen as it is now, `target` scrolled to the middle, its controls measured. */
async function shoot(name, what, target) {
  const sec = [`## ${name}`, '', `- URL: ${await js('location.pathname + location.search')}`, `- What changed: ${what}`];
  for (const [key, metrics] of [['phone', PHONE], ['desktop', DESKTOP]]) {
    await send('Emulation.setDeviceMetricsOverride', metrics);
    await wait(600);
    if (target) await js(`(() => { document.querySelector(${JSON.stringify(target)})?.scrollIntoView({ block: 'center' }); return 1; })()`);
    await wait(400);
    const m = await js(`(() => {
      const el = ${JSON.stringify(target ?? '')} && document.querySelector(${JSON.stringify(target ?? '')});
      const box = (e) => { const r = e.getBoundingClientRect(); return Math.round(r.width) + ' x ' + Math.round(r.height); };
      const ctl = el ? [...el.querySelectorAll('button, a, label, input, [role=menuitemcheckbox]')].filter((e) => e.getClientRects().length).map((e) => (e.textContent.trim().slice(0, 30) || e.getAttribute('aria-label') || e.tagName) + ': ' + box(e)) : [];
      return { sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth, ctl };
    })()`);
    const shot = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(SHOTS, `${name}-${key}.png`), Buffer.from(shot.result.data, 'base64'));
    sec.push(`- ${key}: scrollWidth ${m.sw}, clientWidth ${m.cw}${m.sw > m.cw ? ' (OVERFLOW)' : ''}${m.ctl.length ? `; controls: ${m.ctl.join('; ')}` : ''}`);
  }
  await send('Emulation.setDeviceMetricsOverride', PHONE);
  shotNotes.push(sec.join('\n'), '');
}

/** A NIP-46 signer that holds `user`'s key. `deny.sign`, `deny.open`: it says no to that. */
async function startBunker() {
  const bunkerSk = generateSecretKey(); const bunkerPk = getPublicKey(bunkerSk);
  const clientSk = generateSecretKey(); const clientPk = getPublicKey(clientSk);
  const rpc = nip44.v2.utils.getConversationKey(bunkerSk, clientPk);
  const deny = { sign: false, open: false, hold: null }; // `hold`: a promise; an open is answered after it
  const ws = new WebSocket(RELAY);
  await new Promise((res) => ws.addEventListener('open', res));
  ws.send(JSON.stringify(['REQ', 'bunker', { kinds: [24133], '#p': [bunkerPk] }]));
  ws.addEventListener('message', (m) => {
    const msg = JSON.parse(m.data);
    if (msg[0] !== 'EVENT') return;
    let q; try { q = JSON.parse(nip44.v2.decrypt(msg[2].content, rpc)); } catch { return; }
    const self = nip44.v2.utils.getConversationKey(user.sk, user.pk);
    const tpl = q.method === 'sign_event' ? JSON.parse(q.params[0]) : null;
    if (q.method !== 'ping') calls.push(tpl ? `sign:${tpl.kind}` : q.method);
    const a = { id: q.id };
    if (tpl) { if (deny.sign) a.error = 'user rejected'; else a.result = JSON.stringify(finalizeEvent(tpl, user.sk)); }
    else if (q.method === 'connect') a.result = 'ack';
    else if (q.method === 'get_public_key') a.result = user.pk;
    else if (q.method === 'ping') a.result = 'pong';
    else if (q.method === 'nip44_encrypt') a.result = nip44.v2.encrypt(q.params[1], self);
    else if (q.method === 'nip44_decrypt' && deny.open) a.error = 'user rejected';
    else if (q.method === 'nip44_decrypt') a.result = nip44.v2.decrypt(q.params[1], self);
    else a.error = `unsupported: ${q.method}`;
    const reply = () => ws.send(JSON.stringify(['EVENT', finalizeEvent({ kind: 24133, created_at: Math.floor(Date.now() / 1000), tags: [['p', clientPk]], content: nip44.v2.encrypt(JSON.stringify(a), rpc) }, bunkerSk)]));
    if (deny.hold && q.method === 'nip44_decrypt') deny.hold.then(reply); else reply();
  });
  const setup = `localStorage.setItem('e2e:noext', '1');
    localStorage.setItem('bmb:bunker', ${JSON.stringify(JSON.stringify({ uri: `bunker://${bunkerPk}?relay=${RELAY}`, clientSk: hex(clientSk) }))});`;
  return { deny, setup, close: () => ws.close() };
}
/** "Nostr settings" is open: the NWC row, and the WebLN stand-in as the new wallet. */
async function newWallet() {
  const WEBLN = `[...(${DIALOG}?.querySelectorAll('button') ?? [])].find((b) => /webln/i.test(b.textContent))`;
  await click(`document.querySelector('[data-menu-row="nwc-backup"]')`);
  await waitFor(WEBLN, 10000); await wait(1000); await click(WEBLN);
  return waitFor(`localStorage.getItem('bmb:rail_pref') === 'webln'`, 8000);
}
// The synced app settings of `user`, as another device of the same person sees them.
const SETTINGS_TAG = 'boostmebitch:settings';
const settingsKey = () => nip44.v2.utils.getConversationKey(user.sk, user.pk);
/** What another device sent, `at` seconds from now. Returns the event. */
function otherDevice(settings, at, on = relay) {
  const e = finalizeEvent({ kind: 30078, created_at: Math.floor(Date.now() / 1000) + at, tags: [['d', SETTINGS_TAG]], content: nip44.v2.encrypt(JSON.stringify(settings), settingsKey()) }, user.sk);
  for (const [id, x] of on.events) if (x.kind === 30078 && x.pubkey === user.pk && tagOf(x, 'd') === SETTINGS_TAG) on.events.delete(id);
  on.events.set(e.id, e);
  return e;
}
const sentSettings = () => arrived.filter((e) => tagOf(e, 'd') === SETTINGS_TAG).map((e) => JSON.parse(nip44.v2.decrypt(e.content, settingsKey())));
const here = (what) => js(`localStorage.getItem('bmb:${what}:${user.npub}')`);
const anySent = async (tries = 60) => { for (let i = 0; i < tries && !sentSettings().length; i++) await wait(250); await quiet(2000); };

/** A wallet change through a signer that a page load asks nothing: 'bunker' or 'amber'. */
async function settingsThrough(signer) {
  const ROW = `document.querySelector('[data-nostr-sync="settings"]')`;
  const ASK = { open: 'nip44_decrypt', send: ['nip44_encrypt', 'sign:30078'] };
  newUser();
  const remote = signer === 'bunker' ? await startBunker() : null;
  await boot({ signer, extra: `localStorage.setItem('e2e:webln', '1'); localStorage.setItem('bmb:rail_pref', 'nwc'); localStorage.setItem('bmb:fav_privacy:${user.npub}', 'public');
    ${remote?.setup ?? `localStorage.setItem('e2e:noext', '1'); localStorage.setItem('e2e:amber', '1');`}` });
  // The page as after a restart, with the wallet of before. A load asks this signer nothing.
  const ready = async (extra = '') => {
    await js(`(() => { localStorage.setItem('bmb:rail_pref', 'nwc'); localStorage.removeItem('bmb:webln_picked'); ${extra} return 1; })()`);
    forget(); await go('/listen'); await openPosting();
    await waitFor(`!!window.nostr || localStorage.getItem('bmb:signer') === 'amber'`, 20000); await quiet(2500);
    if (asked().length || arrived.length) t.ok(`${signer}: a page load asks nothing`, false, asked().join(' '));
    forget();
  };

  otherDevice({ railPref: 'nwc', favPrivacy: 'off' }, -60);
  await ready();
  t.ok(`${signer}: a newer copy from another device, then another wallet here`, await newWallet() && (await here('fav_privacy')) === 'public');
  await anySent();
  note(`${signer}, wallet change over a copy of another device`);
  t.equal(`${signer}: ...one event: that copy with the new wallet in it, and this device takes its choice`, [await here('fav_privacy'), sentSettings()], ['off', [{ railPref: 'webln', favPrivacy: 'off' }]]);
  t.equal(`${signer}: ...three requests: open the copy, encrypt, sign`, asked(), [ASK.open, ...ASK.send]);

  const known = otherDevice({ railPref: 'nwc', favPrivacy: 'off' }, 1);
  await ready(`localStorage.setItem('bmb:settings_copy:${user.npub}', ${JSON.stringify(JSON.stringify({ id: known.id, created_at: known.created_at, railPref: 'nwc', favPrivacy: 'off' }))});`);
  await newWallet(); await anySent();
  note(`${signer}, wallet change over a copy this device knows`);
  t.equal(`${signer}: a copy this device knows is not opened again: two requests, as before`, [asked(), sentSettings()], [ASK.send, [{ railPref: 'webln', favPrivacy: 'off' }]]);

  // First time with this signer: nothing says which of the two is older.
  otherDevice({ railPref: 'nwc', favPrivacy: 'public' }, 2);
  await ready(`localStorage.removeItem('bmb:settings_copy:${user.npub}');`);
  if (signer === 'amber') amber.ms = 12000;
  await newWallet(); await anySent(signer === 'amber' ? 180 : 60);
  amber.ms = 0;
  t.equal(`${signer}: ${signer === 'amber' ? 'each approval takes 12 s; ' : ''}the first copy this device opens, and a stricter choice here: each keeps its own`, [await here('fav_privacy'), sentSettings()], ['off', [{ railPref: 'webln', favPrivacy: 'public' }]]);

  if (remote) {
    otherDevice({ railPref: 'nwc', favPrivacy: 'private' }, 1);
    await ready(); remote.deny.open = true;
    await newWallet(); await quiet(8000);
    note(`${signer}, the copy is not opened`);
    t.equal(`${signer}: it will not open the copy: asked once, nothing is sent, and the wallet waits`, [asked(), sentSettings(), Object.keys(JSON.parse(await here('settings_waiting') ?? '{}'))], [[ASK.open], [], ['railPref']]);
    await go('/listen'); await openPosting();
    t.ok(`${signer}: ...the app works on, and the row says so`, await js(`/not on Nostr yet/.test(${ROW}.textContent)`));
    remote.deny.open = false;
    await waitFor(`!!window.nostr`, 20000); await quiet(1500); forget();
    await click(ROW); await quiet(1000); await click(ROW); await anySent();
    t.equal(`${signer}: ...off and on, and it says yes: sent, with the other device's choice`, [await here('fav_privacy'), sentSettings(), await here('settings_waiting')], ['private', [{ railPref: 'webln', favPrivacy: 'private' }], null]);

    // A second change while the signer holds the first one's "open". With `quietRead`, its own read
    // gets no answer, so it waits for the next read when the first one ends.
    for (const quietRead of [false, true]) {
      otherDevice({ railPref: 'nwc', favPrivacy: 'off' }, quietRead ? 20 : 10);
      await ready(`localStorage.setItem('bmb:fav_privacy:${user.npub}', 'public'); localStorage.removeItem('bmb:settings_waiting:${user.npub}');`);
      let answer; remote.deny.hold = new Promise((res) => { answer = res; });
      await newWallet();
      for (let i = 0; i < 60 && !asked().includes(ASK.open); i++) await wait(250);
      const held = asked().join();
      state.silentSettings = quietRead; settingsReadAt.length = 0;
      await js(`(() => { ${DIALOG}?.querySelector('button[aria-label^="Close"]')?.click(); return 1; })()`); await wait(600);
      await openPosting(); await click(`document.querySelector('[data-menu-row="favorites"]')`);
      await switchFavorites('Not on Nostr', `document.querySelectorAll('input[name="fav-withdraw"]')[1]`);
      for (let i = 0; i < 40 && !settingsReadAt.length; i++) await wait(250);
      // A silent read ends after 8 s, and the next one starts 2 s later: the answer comes between.
      if (quietRead) await wait(Math.max(0, settingsReadAt[0] + 8900 - Date.now()));
      state.silentSettings = false; answer(); remote.deny.hold = null;
      await anySent();
      t.equal(`${signer}: a second change while the first waits for the signer${quietRead ? ', and a relay is silent then' : ''}: one event with both`,
        [held, sentSettings(), await here('settings_waiting')], [ASK.open, [{ railPref: 'webln', favPrivacy: 'off' }], null]);
    }
    remote.close();
  } else {
    // Amber's answer comes over the clipboard, which may hold something else.
    for (const [what, junk] of [['digits', '1000'], ['a signed event', JSON.stringify(finalizeEvent({ kind: 1, created_at: 1, tags: [], content: '' }, user.sk))]]) {
      otherDevice({ railPref: 'nwc', favPrivacy: 'private' }, what === 'digits' ? 10 : 20);
      await ready(`localStorage.removeItem('bmb:settings_copy:${user.npub}'); localStorage.removeItem('bmb:settings_waiting:${user.npub}');`);
      amber.junk = junk;
      await newWallet(); await quiet(6000);
      t.equal(`amber: ${what} on the clipboard are not the settings: nothing is sent, the copy is not known, the wallet waits`,
        [asked(), sentSettings(), await here('settings_copy'), Object.keys(JSON.parse(await here('settings_waiting') ?? '{}'))], [[ASK.open], [], null, ['railPref']]);
      amber.junk = null;
    }
  }
}

const PARTS = {
  // ---- opening pages ---------------------------------------------------------------------
  async loads() {
    newUser(); await boot();
    for (const path of ['/', '/listen', '/playlists', '/playlists/make', '/favorites', '/podcasts/clips']) {
      calls.length = 0; arrived.length = 0;
      await go(path); await quiet(3500);
      note(path);
      // /podcasts/clips asks our own server for the maker's own clips with a signed login (27235).
      t.equal(`${path}: the signer is asked for`, asked(), path === '/podcasts/clips' ? ['sign:27235'] : []);
      t.equal(`${path}: no event reaches a relay`, arrived.map((e) => e.kind), []);
    }
  },

  // ---- the playlist form -----------------------------------------------------------------
  async maker() {
    newUser(); await boot();
    t.ok('the form opens', await openNew('Consent one'));
    t.equal('a new user: the box is there and OFF', await js(`${BOX}?.checked`), false);
    let r = await press();
    note('PUBLISH, box off');
    t.ok('PUBLISH with the box off stores the playlist', r.ok && (await rows()) === 1);
    t.equal('...and signs the login for our own server only', r.kinds, [27235]);
    t.equal('...and sends nothing to a relay', r.sent, []);
    t.ok('...and says nothing about Nostr', !(await js(MIRROR)));

    // Ticked once: it stays, for the next playlist and after a reload (Chad, 2026-12-20).
    await openNew('Consent two');
    await click(BOX);
    t.equal('ticked', await js(`${BOX}?.checked`), true);
    r = await press();
    note('PUBLISH, box on');
    t.equal('PUBLISH with the box on signs the login, then the Nostr entry', r.kinds, [27235, PLAYLIST]);
    t.equal('...and the screen says so', await js(MIRROR), 'point-sent');
    const two = await ownId('Consent two');
    t.equal('...one entry, at the playlist\'s own address', pointers().map((e) => tagOf(e, 'd')), [two]);
    await openNew('Consent three');
    t.equal('the next playlist, after a reload: the box is still ticked', await js(`${BOX}?.checked`), true);

    // One value, two places.
    await openPosting();
    t.equal('"Nostr settings" shows the same value', await js(`${SWITCH}?.getAttribute('aria-checked')`), 'true');
    await click(SWITCH);
    t.equal('the switch off', await js(`${SWITCH}?.getAttribute('aria-checked')`), 'false');
    t.equal('...unticks the open form at once', await js(`${BOX}?.checked`), false);
    await closeMenu();
    await openNew('Consent three');
    t.equal('...and stays off after a reload', await js(`${BOX}?.checked`), false);

    // A browser that does not keep the choice (a full or blocked store) says so beside the box.
    await js(`(() => { const real = Storage.prototype.setItem;
      Storage.prototype.setItem = function (k, v) { if (String(k).startsWith('bmb:nostr_send')) throw new DOMException('full', 'QuotaExceededError'); return real.call(this, k, v); };
      return 1; })()`);
    await click(BOX);
    t.ok('a choice this browser did not keep says "this visit only"', await waitFor(`/this visit only/.test(document.querySelector('[data-testid=nostr-send]')?.innerText ?? '')`, 5000));
    t.equal('...and holds for this visit', await js(`${BOX}?.checked`), true);
  },

  // ---- an edit of a playlist that is on Nostr already ---------------------------------------------
  async edit() {
    newUser(); await boot();
    await openNew('Consent two');
    await click(BOX);
    t.equal('set up: PUBLISH with the box on', (await press()).kinds, [27235, PLAYLIST]);
    const two = await ownId('Consent two');
    await openNew('Consent unticked');
    await click(BOX);
    t.equal('set up: the box is off again', await js(`${BOX}?.checked`), false);

    // An edit with the box off, of a playlist that is on Nostr already.
    await openEdit(two);
    t.ok('the form says that this playlist is on Nostr already', await waitFor(`${ENTRY} === 'on-nostr'`, 15000));
    await setTitle('Consent two, renamed');
    let r = await press();
    note('SAVE, box off, entry on Nostr');
    t.equal('SAVE with the box off signs the login only', r.kinds, [27235]);
    t.equal('...and says that the entry on Nostr was not changed', await js(MIRROR), 'point-kept');
    t.equal('...the entry still has its old title', tagOf(pointers()[0], 'title'), 'Consent two');
    calls.length = 0;
    await click(buttonWith('/^UPDATE IT$/'));
    t.ok('UPDATE IT sends the new one', await waitFor(`${MIRROR} === 'point-sent'`, 20000));
    t.equal('...one signature', signs(), [PLAYLIST]);
    t.equal('...the new title', tagOf(pointers()[0], 'title'), 'Consent two, renamed');

    // Taken off Nostr by a press; the playlist stays.
    await openEdit(two);
    await waitFor(`${ENTRY} === 'on-nostr'`, 15000);
    calls.length = 0;
    await click(buttonWith('/^REMOVE IT FROM NOSTR$/'));
    t.ok('REMOVE IT FROM NOSTR asks first', await waitFor(`/Remove it from Nostr\\?/.test(${DIALOG}?.textContent ?? '')`, 5000));
    t.equal('...nothing is signed yet', signs(), []);
    await click(buttonWith('/^REMOVE$/', DIALOG));
    t.ok('...then it is removed', await waitFor(`${MIRROR} === 'delete-sent'`, 20000));
    t.equal('...two signatures: the empty version and the delete', signs(), [PLAYLIST, 5]);
    t.ok('...the playlist itself stays', !!(await ownId('Consent two, renamed')));
    t.ok('...and the form no longer says it is on Nostr', !(await js(ENTRY)));
    t.equal('...the box is as it was', await js(`${BOX}?.checked`), false);

    // It can go back, after the delete.
    await click(BOX);
    r = await press();
    t.equal('SAVE with the box on puts it back', [r.kinds, await js(MIRROR)], [[27235, PLAYLIST], 'point-sent']);
    t.ok('...later than the delete', pointers()[0].created_at > onRelay(5, user.pk)[0].created_at);

    // The entry went away after the form read it (another app removed it): REMOVE still answers.
    await openEdit(two);
    await waitFor(`${ENTRY} === 'on-nostr'`, 15000);
    for (const [id, e] of relay.events) if (e.kind === PLAYLIST && e.pubkey === user.pk) relay.events.delete(id);
    calls.length = 0;
    await click(buttonWith('/^REMOVE IT FROM NOSTR$/'));
    await waitFor(`/Remove it from Nostr\\?/.test(${DIALOG}?.textContent ?? '')`, 5000);
    await click(buttonWith('/^REMOVE$/', DIALOG));
    t.ok('REMOVE of an entry that is gone says it was not on Nostr', await waitFor(`${MIRROR} === 'delete-none'`, 20000));
    t.equal('...and signs nothing', signs(), []);
  },

  // ---- DELETE --------------------------------------------------------------------------------------
  async delete() {
    newUser(); await boot();
    await openNew('Consent one');
    t.equal('set up: PUBLISH with the box off', (await press()).kinds, [27235]);
    await openNew('Consent two');
    await click(BOX);
    t.equal('set up: PUBLISH with the box on', (await press()).kinds, [27235, PLAYLIST]);
    const two = await ownId('Consent two');
    await openEdit(two);
    await click(BOX);
    t.equal('the box is off again', await js(`${BOX}?.checked`), false);
    await waitFor(`${ENTRY} === 'on-nostr'`, 15000);
    calls.length = 0;
    await click(buttonWith('/^DELETE$/'));
    await waitFor(`/Delete this playlist/.test(${DIALOG}?.textContent ?? '')`, 5000);
    t.ok('DELETE says before that the Nostr entry goes too', await js(`/Nostr/.test(${DIALOG}?.textContent ?? '')`));
    await click(buttonWith('/^DELETE$/', DIALOG));
    t.ok('DELETE removes the Nostr entry too, also with the box off', await waitFor(`${MIRROR} === 'delete-sent'`, 30000));
    note('DELETE of a playlist on Nostr');
    t.equal('...the login, the empty version, the delete', signs(), [27235, PLAYLIST, 5]);

    // Never on Nostr, box off: DELETE sends nothing, also when a relay does not answer.
    const one = await ownId('Consent one');
    await openEdit(one);
    await quiet(1500);
    state.silent = true;
    calls.length = 0; arrived.length = 0;
    await openEdit(one);
    await click(buttonWith('/^DELETE$/'));
    await waitFor(`/Delete this playlist/.test(${DIALOG}?.textContent ?? '')`, 5000);
    await click(buttonWith('/^DELETE$/', DIALOG));
    await waitFor(`/playlist deleted/.test(document.querySelector('h1')?.textContent ?? '')`, 20000);
    await waitFor(`${MIRROR} === 'delete-unknown'`, 30000);
    note('DELETE, never on Nostr, a silent relay');
    t.equal('DELETE of a playlist we never sent, on a silent relay: the login only', signs(), [27235]);
    t.equal('...nothing on a relay', arrived.map((e) => e.kind), []);
    t.equal('...and it says that it could not check', await js(MIRROR), 'delete-unknown');
    state.silent = false; state.silentSettings = false; state.settingsDelay = 0; slow.delay = 0; slow.arrived.length = 0;
  },

  // ---- refusals ----------------------------------------------------------------------------
  async refuse() {
    newUser(); await boot();
    await openNew('Refused login');
    if (!(await js(`${BOX}?.checked`))) await click(BOX);
    refuse = (e) => e.kind === 27235;
    calls.length = 0; arrived.length = 0;
    await click(PUBLISH);
    t.ok('the save\'s own signature refused: it says so', await waitFor(`/did not sign/.test(document.querySelector('[data-testid=refusals]')?.textContent ?? '')`, 15000));
    await quiet();
    note('PUBLISH, login refused');
    t.equal('...asked once, and nothing else', signs(), [27235]);
    t.equal('...nothing is stored', await rows(), 0);
    t.equal('...nothing on a relay', arrived.map((e) => e.kind), []);

    refuse = (e) => e.kind === PLAYLIST;
    const r = await press(6000);
    note('PUBLISH, the Nostr entry refused');
    t.ok('the Nostr entry refused: the playlist is saved all the same', r.ok && (await rows()) === 1);
    t.equal('...asked once, no loop', r.kinds, [27235, PLAYLIST]);
    t.equal('...the screen says that Nostr apps were not told', await js(MIRROR), 'point-failed');
    t.equal('...nothing on a relay, by any key', arrived.map((e) => e.kind), []);
    t.equal('...no site-key route was asked', siteSigned, []);
    refuse = () => false; calls.length = 0;
    await click(buttonWith('/^RETRY$/'));
    t.ok('RETRY asks again and sends it', await waitFor(`${MIRROR} === 'point-sent'`, 20000));
    t.equal('...one signature', signs(), [PLAYLIST]);
  },

  // ---- a boost note ----------------------------------------------------------------------------
  async boost() {
    newUser();
    const PAYEE = `02${getPublicKey(generateSecretKey())}`;
    const value = { type: 'lightning', method: 'keysend', suggested: '0.00000005000', recipients: [{ name: 'e2e payee', type: 'node', address: PAYEE, split: 100 }] };
    const podcast = { id: 4040, podcastGuid: 'e2e-show', title: 'E2E show', author: 'E2E', url: 'https://feeds.example/e2e.xml', medium: 'podcast', value };
    const episode = { id: 40401, guid: 'e2e-episode', podcastGuid: 'e2e-show', title: 'E2E episode', enclosureUrl: 'https://audio.example/e2e.mp3', enclosureType: 'audio/mpeg', feedId: 4040, datePublished: 1_700_000_000, duration: 600, value };
    const stub = (m) => {
      if (m.method !== 'Fetch.requestPaused') return;
      const u = new URL(m.params.request.url);
      const body = u.pathname === '/api/feed' ? { podcast, episodes: [episode] }
        : u.pathname === '/api/item-value' ? { read: true, value, valueTimeSplits: [] } : { podcast };
      void send('Fetch.fulfillRequest', { requestId: m.params.requestId, responseCode: 200, responseHeaders: [{ name: 'content-type', value: 'application/json' }], body: Buffer.from(JSON.stringify(body)).toString('base64') }).catch(() => {});
    };
    page.on(stub);
    await send('Fetch.enable', { patterns: ['*/api/feed?*', '*/api/item-value*', '*/api/by-guid?*'].map((urlPattern) => ({ urlPattern, requestStage: 'Request' })) });
    await boot({ extra: `localStorage.setItem('e2e:webln', '1'); localStorage.setItem('bmb:webln_picked', 'balance');` });
    await go('/?podcast=e2e-show&episode=e2e-episode');
    const BOOST = `document.querySelector('button[aria-label="Boost this episode"]')`;
    const FIELD = `${DIALOG}?.querySelector('input[inputmode="numeric"], input[type="number"]')`;
    const SEND = buttonWith('/^send \\d+ sats?$/i', DIALOG);
    t.ok('the episode opens', await waitFor(BOOST, 40000));
    const boostOnce = async () => {
      await click(BOOST);
      await waitFor(FIELD, 15000);
      await js(`(() => { const f = ${FIELD}; f.focus(); f.select(); return 1; })()`);
      await send('Input.insertText', { text: '100' });
      await wait(400);
      calls.length = 0; arrived.length = 0; siteSigned.length = 0;
      await waitFor(`${SEND} && !${SEND}.disabled`, 15000);
      await click(SEND);
    };
    refuse = (e) => e.kind === 1;
    await boostOnce();
    const RETRY = buttonWith('/retry note/i', DIALOG);
    t.ok('the boost note refused: RETRY NOTE shows', await waitFor(RETRY, 30000));
    await quiet(6000);
    note('SEND, the note refused (a first boost, so the wallet choice is saved too)');
    t.equal('...the note is asked once', signs().filter((k) => k === 1).length, 1);
    t.equal('...no note is on a relay, by any key', arrived.filter((e) => e.kind === 1).length, 0);
    t.ok('...the site key is not asked to post it', !siteSigned.some((p) => p.endsWith('/site-sign')));
    t.equal('...what went out by itself: the app settings, encrypted', arrived.map((e) => [e.kind, tagOf(e, 'd'), e.content.includes('rail')]), [[30078, 'boostmebitch:settings', false]]);
    refuse = () => false; calls.length = 0;
    await click(RETRY);
    t.ok('RETRY NOTE posts it, with your key', await waitFor(`true`) && await (async () => { for (let i = 0; i < 60; i++) { if (onRelay(1, user.pk).length === 1) return true; await wait(250); } return false; })());

    // The second boost with the same wallet, "Don't post": the signer is asked for nothing.
    await go('/?podcast=e2e-show&episode=e2e-episode');
    await waitFor(BOOST, 40000);
    await js(`(() => { localStorage.setItem('bmb:share_nostr', '0'); return 1; })()`);
    await go('/?podcast=e2e-show&episode=e2e-episode');
    await waitFor(BOOST, 40000);
    await boostOnce();
    await waitFor('window.__paid === 1', 15000);
    await quiet(5000);
    note('SEND, "Don\'t post"');
    t.equal('"Don\'t post": the signer is asked for nothing', asked(), []);
    t.equal('...and nothing goes to a relay', arrived.map((e) => e.kind), []);
    await send('Fetch.disable');
  },

  // ---- the two lists that send a press a moment later -----------------------------------------
  async lists() {
    newUser(); await boot({ extra: `localStorage.setItem('bmb:fav_privacy:${user.npub}', 'public');` });
    // A mute this device holds and no relay does: what a refused mute leaves behind.
    const MUTED = 'c'.repeat(64);
    const muted = { publicPubkeys: [], publicOtherTags: [], privatePubkeys: [MUTED], privateOtherTags: [], updatedAt: Math.floor(Date.now() / 1000) };
    await js(`(() => { localStorage.setItem('bmb:muted:${user.npub}', ${JSON.stringify(JSON.stringify(muted))}); return 1; })()`);
    refuse = (e) => e.kind === 10000;
    await go('/listen'); await quiet(7000);
    note('page load, a mute not sent yet, refused');
    t.equal('a mute not sent yet, refused on load: asked once, no loop', signs().filter((k) => k === 10000).length, 1);
    t.equal('...nothing on a relay', onRelay(10000, user.pk).length, 0);
    refuse = () => false; calls.length = 0;
    await go('/listen'); await quiet(7000);
    note('the next load');
    t.equal('the next load asks once more, and sends it', [signs().filter((k) => k === 10000).length, onRelay(10000, user.pk).length], [1, 1]);
    const list = onRelay(10000, user.pk)[0];
    t.ok('...the muted account is in the encrypted half, not in a public tag', !!list?.content && !JSON.stringify(list.tags).includes(MUTED));
    calls.length = 0;
    await go('/listen'); await quiet(7000);
    t.equal('a load with nothing to send signs nothing', signs(), []);
  },

  // ---- the switches of "Nostr settings" ---------------------------------------------------------
  async syncmutes() {
    const [THERE, SECRET, HERE] = ['a', 'b', 'c'].map(() => getPublicKey(generateSecretKey()));
    const A = newUser(); const B = newUser(); user = A;
    const seal = (who, tags) => nip44.v2.encrypt(JSON.stringify(tags), nip44.v2.utils.getConversationKey(who.sk, who.pk));
    const seeded = (who) => finalizeEvent({ kind: 10000, created_at: Math.floor(Date.now() / 1000) - 3600, tags: [['p', THERE], ['word', 'spoiler']], content: seal(who, [['p', SECRET]]) }, who.sk);
    for (const who of [A, B]) { const e = seeded(who); relay.events.set(e.id, e); }
    const named = (e, who = A) => (e ? [...e.tags, ...JSON.parse(e.content ? nip44.v2.decrypt(e.content, nip44.v2.utils.getConversationKey(who.sk, who.pk)) : '[]')].map((x) => x[1]).sort() : null);
    const newest = (who = A) => onRelay(10000, who.pk).sort((a, b) => b.created_at - a.created_at)[0];
    const MUTES = `document.querySelector('[data-nostr-sync="mutes"]')`;
    const isOn = () => js(`${MUTES}?.getAttribute('aria-checked') ?? null`);
    const held = () => js(`(() => { const m = JSON.parse(localStorage.getItem('bmb:muted:${A.npub}') ?? 'null'); return m && [...m.publicPubkeys, ...m.privatePubkeys].length; })()`);
    await boot({ extra: `localStorage.setItem('bmb:fav_privacy:${A.npub}', 'public');` });
    await go('/listen'); await quiet(5000);
    t.ok('on, the default: the list is read and opened', reads.includes('10000') && calls.includes('nip44.decrypt') && (await held()) === 2);
    await openPosting();
    t.equal('the row says ON, and its default', [await isOn(), await js(`${MUTES}?.querySelector('[data-row-note]')?.textContent`)], ['true', 'Default: on']);
    forget();
    await click(MUTES); await quiet(3000);
    t.equal('OFF: the press itself reads, asks and sends nothing', [await isOn(), reads.filter((k) => k === '10000').length, asked(), arrived.length], ['false', 0, [], 0]);
    await closeMenu();
    forget();
    await go(`/npub/${nip19.npubEncode(HERE)}`);
    const MUTE = `document.querySelector('[data-block="${HERE}"]')`;
    await waitFor(MUTE, 20000); await quiet(4000);
    t.equal('a reload with it off: no read of the list, no decrypt', [reads.filter((k) => k === '10000').length, asked()], [0, []]);
    await click(MUTE);
    await waitFor(DIALOG, 5000);
    t.ok('the question says the mute stays on this device', await js(`/kept on this device only/.test(${DIALOG}?.textContent ?? '') && !/updated too/.test(${DIALOG}?.textContent ?? '')`));
    await click(buttonWith('/^mute$/i', DIALOG));
    t.ok('MUTE works here at once', await waitFor(`document.querySelector('[data-blocked-notice]')`, 5000));
    await quiet(5000);
    note('MUTE with the switch off');
    t.equal('...and the signer is asked nothing, no event goes out', [asked(), arrived.map((e) => e.kind)], [[], []]);
    await go(`/npub/${nip19.npubEncode(HERE)}`);
    t.ok('...and it holds after a reload', await waitFor(`document.querySelector('[data-blocked-notice]')`, 20000));
    t.equal('the list on the relay is as it was', named(newest()), [THERE, SECRET, 'spoiler'].sort());
    // Another app mutes one more person meanwhile.
    const LATER = getPublicKey(generateSecretKey());
    const later = finalizeEvent({ kind: 10000, created_at: Math.floor(Date.now() / 1000) - 60, tags: [['p', THERE], ['word', 'spoiler'], ['p', LATER]], content: seal(A, [['p', SECRET]]) }, A.sk);
    relay.events.set(later.id, later);

    // The other account of this browser has its own switch.
    await js(`(() => { localStorage.setItem('bmb:npub', ${JSON.stringify(B.npub)}); return 1; })()`);
    user = B; forget();
    await go('/listen'); await quiet(5000);
    t.ok('account B on this device: still on, its list is read', reads.includes('10000') && calls.includes('nip44.decrypt'));
    await openPosting();
    t.equal('...and its row says ON', await isOn(), 'true');
    await closeMenu();
    await js(`(() => { localStorage.setItem('bmb:npub', ${JSON.stringify(A.npub)}); return 1; })()`);
    user = A; forget();
    await go('/listen'); await quiet(4000);
    await openPosting();
    t.equal('back to A: still OFF, nothing read', [await isOn(), reads.filter((k) => k === '10000').length, arrived.length], ['false', 0, 0]);

    forget();
    await click(MUTES);
    for (let i = 0; i < 80 && !arrived.length; i++) await wait(250);
    await quiet(4000);
    note('Mute list on again');
    t.equal('ON again: one event', [arrived.map((e) => e.kind), signs()], [[10000], [10000]]);
    t.equal('...it holds every name: there before, added by the other app, muted here', named(newest()), [THERE, SECRET, LATER, HERE, 'spoiler'].sort());
    t.ok('...and the read came first', reads.includes('10000') && calls.indexOf('nip44.decrypt') < calls.indexOf('sign:10000'));

    // A second device (a new profile): its own switch, at the default.
    await boot(); await go('/listen'); await quiet(5000);
    t.ok('a second device starts ON and gets the list', reads.includes('10000') && (await held()) === 4);
    t.equal('...and signs nothing for that', signs(), []);
  },

  async syncsettings() {
    newUser();
    const SETTINGS = '30078 boostmebitch:settings';
    const ROW = `document.querySelector('[data-nostr-sync="settings"]')`;
    const REMOVE = `document.querySelector('[data-settings-remove]')`;
    const isOn = () => js(`${ROW}?.getAttribute('aria-checked') ?? null`);
    const mine = () => onRelay(30078, user.pk).filter((e) => tagOf(e, 'd') === 'boostmebitch:settings').sort((a, b) => b.created_at - a.created_at);
    const opened = (e) => (e?.content ? JSON.parse(nip44.v2.decrypt(e.content, nip44.v2.utils.getConversationKey(user.sk, user.pk))) : null);
    const sentSettings = () => arrived.filter((e) => tagOf(e, 'd') === 'boostmebitch:settings').length;
    const favList = finalizeEvent({ kind: 10333, created_at: Math.floor(Date.now() / 1000) - 3600, tags: [['visibility', 'public'], ['i', 'podcast:guid:6d1c0f2a-3b4c-5d6e-8f70-000000000001']], content: '' }, user.sk);
    relay.events.set(favList.id, favList);
    const mode = async (label) => {
      await go('/favorites');
      await waitFor(`document.querySelector('[data-fav-settings-open]')`, 30000); await quiet(3000);
      await click(`document.querySelector('[data-fav-settings-open]')`);
      await switchFavorites(label);
    };
    const stored = () => js(`localStorage.getItem('bmb:fav_privacy:${user.npub}')`);

    // A new device with the switch off: the favorites come all the same.
    await boot({ extra: `localStorage.setItem('bmb:nostr_sync:settings:${user.npub}', '0');` });
    await go('/favorites');
    t.ok('a new device, switch off: the favorites load without the settings', await waitFor(`document.querySelectorAll('[aria-label^="Unfavorite"]').length === 1`, 20000));
    await quiet(3000);
    t.equal('...no read of the settings, and no signature', [reads.filter((k) => k === SETTINGS).length, signs()], [0, []]);
    await mode('Private');
    note('a favorites choice with the switch off');
    t.equal('OFF: a favorites choice sends the favorites list only', [await stored(), arrived.map((e) => e.kind)], ['private', [10333]]);
    await openPosting();
    t.equal('the row says OFF, and its default', [await isOn(), await js(`${ROW}?.querySelector('[data-row-note]')?.textContent`)], ['false', 'Default: on']);

    forget();
    await click(ROW);
    for (let i = 0; i < 60 && !arrived.length; i++) await wait(250);
    await quiet(3000);
    note('App settings on again');
    t.equal('ON again: one event', [sentSettings(), signs()], [1, [30078]]);
    t.equal('...with the choice made while it was off', opened(mine()[0]), { favPrivacy: 'private' });
    t.ok('...encrypted', !mine()[0]?.content.includes('private'));

    forget(); await go('/listen'); await quiet(5000);
    t.ok('a load with it on reads the settings and signs nothing', reads.includes(SETTINGS) && signs().length === 0);
    await openPosting();
    t.ok('on: no REMOVE FROM NOSTR', !(await js(`!!${REMOVE}`)));
    await click(ROW); await quiet(1500); forget();
    const GO = `${REMOVE}?.querySelector('button')`;
    refuse = () => true;
    await click(GO);
    t.ok('REMOVE FROM NOSTR, and the signer says no: the row says so', await waitFor(`${REMOVE}?.dataset.settingsRemove === 'failed'`, 20000));
    t.equal('...asked once, and the copy is as it was', [signs(), !!mine()[0]?.content], [[30078], true]);
    refuse = () => false; forget();
    await click(GO);
    t.ok('pressed again: removed', await waitFor(`${REMOVE}?.dataset.settingsRemove === 'removed'`, 20000));
    t.equal('...one event, empty, at the same address, and no other', [arrived.map((e) => [e.kind, tagOf(e, 'd'), e.content]), signs()], [[[30078, 'boostmebitch:settings', '']], [30078]]);
    t.equal('...this device keeps its own choice', await stored(), 'private');
    await go('/listen'); await openPosting(); forget();
    await click(GO);
    t.ok('nothing there any more: it says so', await waitFor(`${REMOVE}?.dataset.settingsRemove === 'none'`, 20000));
    t.equal('...and signs nothing', signs(), []);
    await click(ROW);
    for (let i = 0; i < 60 && !arrived.length; i++) await wait(250);
    await quiet(2500);
    t.equal('ON after a removal: one new copy', [sentSettings(), opened(mine()[0])], [1, { favPrivacy: 'private' }]);
    await click(ROW); await click(GO);
    await waitFor(`${REMOVE}?.dataset.settingsRemove === 'removed'`, 20000);
    state.silentSettings = true; forget(); await click(ROW); await quiet(9000);
    t.equal('the same while no relay answers the read: nothing is signed', [signs(), sentSettings()], [[], 0]);
    state.silentSettings = false;
    for (let i = 0; i < 60 && !arrived.length; i++) await wait(250);
    await quiet(2500);
    t.equal('...it answers the next read: one new copy', [sentSettings(), opened(mine()[0])], [1, { favPrivacy: 'private' }]);
  },

  async settingsmerge() {
    const ROW = `document.querySelector('[data-nostr-sync="settings"]')`;
    const now = () => Math.floor(Date.now() / 1000);
    const other = otherDevice; const sent = sentSettings;
    // Off, with a favorites choice made here `ago` seconds back, over the value `was`.
    const start = async (mine, was, ago, extra = '') => {
      newUser();
      await boot({ extra: `${extra}localStorage.setItem('bmb:nostr_sync:settings:${user.npub}', '0'); localStorage.setItem('bmb:fav_privacy:${user.npub}', '${mine}');
        localStorage.setItem('bmb:settings_waiting:${user.npub}', ${JSON.stringify(JSON.stringify({ favPrivacy: { at: now() - ago, was } }))});` });
      await go('/listen'); await openPosting(); forget();
    };

    await start('private', 'public', 600);
    other({ favPrivacy: 'public' }, -3600);
    state.silentSettings = true;
    await click(ROW); await quiet(9000);
    t.equal('on again while no relay answers the read: nothing is signed or sent', [signs(), arrived.length], [[], 0]);
    t.ok('...the change still waits, and the row says so', !!(await here('settings_waiting')) && await js(`/it waits for your signer and your relays/.test(${ROW}.textContent)`));
    state.silentSettings = false; forget();
    await go('/listen');
    for (let i = 0; i < 60 && !arrived.length; i++) await wait(250);
    await quiet(2500);
    t.equal('the next load, the relay answers: one event with the change', [sent(), signs()], [[{ favPrivacy: 'private' }], [30078]]);
    t.equal('...and nothing waits any more', await here('settings_waiting'), null);

    await start('public', 'private', 600);
    other({ favPrivacy: 'off' }, -60);
    await click(ROW); await quiet(6000);
    t.equal('another device changed the same choice LATER: that one wins, and nothing is sent', [await here('fav_privacy'), sent(), await here('settings_waiting')], ['off', [], null]);

    await start('private', 'public', 600);
    other({ railPref: 'nwc', favPrivacy: 'public' }, -60);
    await click(ROW);
    for (let i = 0; i < 60 && !arrived.length; i++) await wait(250);
    await quiet(2500);
    t.equal('a later copy about ANOTHER setting does not undo the choice made here', [await here('fav_privacy'), sent()], ['private', [{ railPref: 'nwc', favPrivacy: 'private' }]]);

    await start('private', 'public', 600);
    other({ favPrivacy: 'public' }, -3600);
    await js(`(() => { const n = window.nostr.nip44; n.decrypt = async () => { throw new Error('denied'); }; return 1; })()`);
    await click(ROW); await quiet(6000);
    t.equal('the signer will not open the copy: nothing is signed or sent, and the change is kept', [signs(), sent(), await here('fav_privacy'), !!(await here('settings_waiting'))], [[], [], 'private', true]);

    // Two relays: the fast one missed the last update of the other device.
    const TWO = `localStorage.setItem('e2e:slowrelay', '1'); localStorage.setItem('bmb:relays', ${JSON.stringify(JSON.stringify([RELAY, 'wss://nos.lol']))});`;
    await start('public', 'private', 600, TWO);
    slow.delay = 3000;
    other({ favPrivacy: 'private' }, -3600); other({ favPrivacy: 'off' }, -60, slowRelay);
    await click(ROW); await quiet(9000);
    t.equal('a slow relay holds a newer "Not on Nostr", a fast one an old copy: the newer one wins, nothing is sent',
      [await here('fav_privacy'), signs(), slow.arrived.length], ['off', [], 0]);
    await start('public', 'private', 600, TWO);
    slow.delay = Infinity;
    other({ favPrivacy: 'private' }, -3600); other({ favPrivacy: 'off' }, -60, slowRelay);
    await click(ROW); await quiet(12000);
    t.equal('...it does not answer at all: nothing is sent, and the change waits',
      [signs(), arrived.length + slow.arrived.length, !!(await here('settings_waiting'))], [[], 0, true]);
    slow.delay = 0;

    // Nothing waits, but this device read nothing while the switch was off: its view is old.
    const OLD = `localStorage.setItem('e2e:webln', '1');`;
    const nothingWaits = () => js(`(() => { localStorage.removeItem('bmb:settings_waiting:${user.npub}'); return 1; })()`);
    await start('public', 'private', 600, OLD); await nothingWaits();
    other({ favPrivacy: 'off' }, -60);
    await click(`document.querySelector('[data-nostr-reset]')`); await quiet(3000);
    t.equal('RESET turns it on: nothing is read, asked or sent', [await js(`${ROW}.getAttribute('aria-checked')`), reads.filter((k) => k === `30078 ${SETTINGS_TAG}`).length, asked(), arrived.length], ['true', 0, [], 0]);
    t.ok('...then another wallet', await newWallet());
    for (let i = 0; i < 60 && !arrived.length; i++) await wait(250);
    await quiet(2500);
    t.equal('...the copy is read first: the newer "Not on Nostr" stays, here and in the one event', [await here('fav_privacy'), sent()], ['off', [{ railPref: 'webln', favPrivacy: 'off' }]]);

    await start('public', 'private', 600, OLD); await nothingWaits();
    other({ favPrivacy: 'off' }, -60);
    await js(`(() => { const n = window.nostr.nip44; n.decrypt = async () => { throw new Error('denied'); }; return 1; })()`);
    await click(ROW); await quiet(4000);
    t.ok('on, and the signer will not open the copy; then another wallet', await newWallet());
    await quiet(6000);
    t.equal('...nothing is signed or sent, and the wallet waits', [signs(), sent(), Object.keys(JSON.parse(await here('settings_waiting') ?? '{}'))], [[], [], ['railPref']]);

    // A favorites switch that is refused is put back. That is not a choice of this device.
    const listed = async () => {
      await start('public', 'private', 600); await nothingWaits();
      const e = finalizeEvent({ kind: 10333, created_at: now() - 3600, tags: [['visibility', 'public'], ['i', 'podcast:guid:6d1c0f2a-3b4c-5d6e-8f70-000000000001']], content: '' }, user.sk);
      relay.events.set(e.id, e);
      other({ favPrivacy: 'off' }, -60);
      await go('/listen'); await openPosting(); await quiet(2500); forget();
    };
    const window_ = async () => { await click(`document.querySelector('[data-menu-row="favorites"]')`); };
    const alert_ = () => js(`${DIALOG}?.querySelector('[role=alert]')?.textContent ?? ''`);
    await listed();
    refuse = (e) => e.kind === 10333;
    await window_(); await switchFavorites('Private');
    t.ok('App settings off, a switch to Private is refused: it says nothing was changed', /^Nothing was changed/.test(await alert_()) && signs().includes(10333), await alert_());
    t.equal('...the old setting is back, and no change waits', [await here('fav_privacy'), await here('settings_waiting')], ['public', null]);
    refuse = () => false;
    await go('/listen'); await openPosting(); forget();
    await click(ROW); await quiet(6000);
    t.equal('...App settings on: the "Not on Nostr" of the other device stays, and nothing is sent', [await here('fav_privacy'), sent()], ['off', []]);

    await listed();
    await click(`document.querySelector('[data-nostr-reset]')`); await quiet(1500);
    refuse = (e) => e.kind === 10333;
    await window_(); await switchFavorites('Private');
    t.equal('the same after RESET: put back, nothing waits, no settings sent', [/^Nothing was changed/.test(await alert_()) && signs().includes(10333), await here('fav_privacy'), await here('settings_waiting'), sent()], [true, 'public', null, []]);
    refuse = () => false;
    await click(buttonWith('/^Switch$/', DIALOG));
    for (let i = 0; i < 80 && !sent().length; i++) await wait(250);
    await quiet(2500);
    t.equal('...Switch again and the list moves: that IS a choice, later than the other one', [await here('fav_privacy'), sent()], ['private', [{ favPrivacy: 'private' }]]);

    await listed();
    await js(`(() => { window.nostr.signEvent = () => new Promise((_, no) => setTimeout(() => no(new Error('denied')), 6000)); return 1; })()`);
    state.settingsDelay = 4000;
    await click(ROW); await window_(); await switchFavorites('Private');
    await waitFor(`/^Nothing was changed/.test(${DIALOG}?.querySelector('[role=alert]')?.textContent ?? '')`, 15000);
    t.equal('the copy is read while the switch is on its way, then the signer refuses: the newer "Not on Nostr" stands', [await here('fav_privacy'), await here('settings_waiting'), sent()], ['off', null, []]);
    state.settingsDelay = 0;

    // The account leaves while the read is on its way. The extension is still in the page.
    await start('private', 'public', 600);
    other({ favPrivacy: 'public' }, -3600);
    state.settingsDelay = 5000;
    await click(ROW); await wait(300);
    await click(`document.querySelector('[data-menu-back]')`);
    await waitFor(`document.querySelector('[data-menu-row="signout"]')`, 5000);
    await click(`document.querySelector('[data-menu-row="signout"]')`);
    t.ok('sign-out while the settings are read', await waitFor(`!localStorage.getItem('bmb:npub')`, 4000));
    await quiet(9000);
    t.equal('...the signer is asked nothing for the account that left, and nothing is sent', [asked(), arrived.length], [[], 0]);
    t.ok('...the change waits for its next sign-in', !!(await here('settings_waiting')));
    state.settingsDelay = 0;
  },

  // A change whose send does not succeed at once.
  async settingswait() {
    // A choice whose send is refused. It is on this device, and it must not be lost.
    const PLAIN = { railPref: 'nwc', favPrivacy: 'public' };
    const A = newUser();
    await boot({ extra: `localStorage.setItem('bmb:fav_privacy:${A.npub}', 'public');` });
    otherDevice(PLAIN, -3600);
    await go('/listen'); await openPosting(); await quiet(2500);
    refuse = (e) => e.kind === 30078;
    await click(`document.querySelector('[data-menu-row="favorites"]')`);
    await switchFavorites('Not on Nostr', `document.querySelectorAll('input[name="fav-withdraw"]')[1]`);
    note('Not on Nostr, the settings refused');
    t.equal('"Not on Nostr", and the signer says no to the settings: asked once, the choice is here and waits', [signs(), sentSettings(), await here('fav_privacy'), !!(await here('settings_waiting'))], [[30078], [], 'off', true]);
    newUser(); await js(`(() => { localStorage.setItem('bmb:npub', ${JSON.stringify(user.npub)}); return 1; })()`); forget();
    await go('/listen'); await quiet(5000);
    t.equal('...another account signs in here: nothing of the first one goes out, and nothing waits for the second', [sentSettings(), signs(), await here('settings_waiting'), await here('fav_privacy') === 'off'], [[], [], null, false]);
    user = A; await js(`(() => { localStorage.setItem('bmb:npub', ${JSON.stringify(A.npub)}); return 1; })()`); forget();
    await go('/listen'); await quiet(6000);
    t.equal('...the first one again, still refused: the choice stays over the older copy, asked once per load', [await here('fav_privacy'), signs(), sentSettings()], ['off', [30078], []]);
    refuse = () => false; forget();
    await go('/listen'); await anySent();
    t.equal('...a reload, and the signer says yes: it goes out, with the rest of the copy as it was', [await here('fav_privacy'), sentSettings(), await here('settings_waiting')], ['off', [{ ...PLAIN, favPrivacy: 'off' }], null]);
    forget(); await go('/listen'); await quiet(5000);
    t.equal('...the load after that asks for nothing', [calls.filter((c) => c === 'nip44.decrypt').length, signs()], [0, []]);
    await boot(); await go('/listen'); await quiet(5000);
    t.equal('...and a second device gets it', [await here('fav_privacy'), sentSettings()], ['off', []]);

    // The relay does not answer the read before a change.
    newUser();
    await boot({ extra: `localStorage.setItem('e2e:webln', '1'); localStorage.setItem('bmb:fav_privacy:${user.npub}', 'public');` });
    otherDevice({ railPref: 'nwc', favPrivacy: 'private' }, -60);
    await go('/listen'); await openPosting(); await quiet(2500);
    state.silentSettings = true; forget();
    t.ok('another wallet, and the relay does not answer the read', await newWallet());
    await quiet(5000);
    t.equal('...the signer is asked nothing, nothing is sent, and the wallet waits', [asked(), sentSettings(), !!(await here('settings_waiting'))], [[], [], true]);
    state.silentSettings = false;
    await anySent();
    t.equal('...it answers again: the app reads once more by itself, and sends the change in the copy', [asked(), sentSettings(), await here('settings_waiting')], [['nip44.encrypt', 'sign:30078'], [{ railPref: 'webln', favPrivacy: 'private' }], null]);
  },

  async reading() {
    newUser();
    const SECRET = getPublicKey(generateSecretKey());
    const self = nip44.v2.utils.getConversationKey(user.sk, user.pk);
    const e = finalizeEvent({ kind: 10000, created_at: Math.floor(Date.now() / 1000) - 3600, tags: [], content: nip44.v2.encrypt(JSON.stringify([['p', SECRET]]), self) }, user.sk);
    relay.events.set(e.id, e);
    const ROW = `document.querySelector('[data-list-unlock]')`;
    const noteOf = () => js(`${ROW}?.querySelector('[data-row-note]')?.textContent ?? null`);
    const key = `bmb:list_unlock:${user.npub}`;
    const choose = `localStorage.setItem('bmb:fav_privacy:${user.npub}', 'public');`;
    await boot({ extra: choose });
    await go('/listen'); await quiet(4000);
    t.ok('an extension, never chosen: the private half opens at the load', calls.includes('nip44.decrypt'));
    await openPosting();
    t.equal('the row: on, and the real default', [await js(`${ROW}?.getAttribute('aria-checked')`), await noteOf()], ['true', 'Default: on for a browser extension']);
    await click(ROW);
    t.equal('OFF is kept', await js(`localStorage.getItem('${key}')`), '0');
    await js(`(() => { localStorage.removeItem('bmb:muted:${user.npub}'); return 1; })()`);
    forget(); await go('/listen'); await quiet(5000);
    t.equal('OFF, after a reload: nothing is decrypted', asked(), []);
    await click(TRIGGER);
    const LOAD = `[...document.querySelectorAll('[role=menu] [role=status] button')].find((b) => /load/i.test(b.textContent))`;
    t.ok('...and the menu says the private half is closed, with "load"', await waitFor(LOAD, 8000));
    await click(LOAD); await quiet(2500);
    t.equal('"load" opens it, and turns the switch on again', [calls.includes('nip44.decrypt'), await js(`localStorage.getItem('${key}')`)], [true, '1']);
    await waitFor(`document.querySelector('[data-menu-row="keys"]')`, 5000);
    await click(`document.querySelector('[data-menu-row="keys"]')`);
    await waitFor(buttonWith('/ask me again instead/i'), 5000);
    await click(buttonWith('/ask me again instead/i'));
    await click(`document.querySelector('[data-menu-back]')`);
    await openPosting();
    t.equal('"ask me again instead" under Keys & private lists turns the same switch off', await js(`${ROW}?.getAttribute('aria-checked')`), 'false');

    // Everything off its default, then RESET.
    await click(`document.querySelector('[data-nostr-sync="mutes"]')`);
    await click(`document.querySelector('[data-nostr-sync="settings"]')`);
    await click(SWITCH);
    await click(buttonWith("/^Don't post$/", POSTING)); await quiet(2500); forget();
    await click(`document.querySelector('[data-nostr-reset]')`); await quiet(4000);
    t.equal('RESET TO DEFAULTS: every switch, in order', await js(`[...${POSTING}.querySelectorAll('[role=menuitemcheckbox]')].map((b) => b.dataset.menuRow + ':' + b.getAttribute('aria-checked')).join(' ')`),
      `send-playlists:false ${await js(`!!document.querySelector('[data-nostr-send=clips]')`) ? 'send-clips:false ' : ''}sync-mutes:true sync-settings:true list-unlock:true`);
    t.equal('...My feed again', await js(`[...${POSTING}.querySelectorAll('button[aria-pressed=true]')].map((b) => b.textContent.trim())`), ['My feed']);
    t.equal('...and the press reads, asks and sends nothing', [reads.filter((k) => /^(10000|30078)/.test(k)), asked(), arrived.length], [[], [], 0]);
    t.ok('...and says so', await js(`/Nothing was sent/.test(document.querySelector('[data-nostr-reset-said]')?.textContent ?? '')`));
    t.equal('...the favorites choice stays', await js(`localStorage.getItem('bmb:fav_privacy:${user.npub}')`), 'public');

    // Amber: no switch, and the truth.
    await boot({ signer: 'amber', extra: choose });
    await go('/listen'); await openPosting();
    t.equal('Amber: a line and no switch', [await js(`${ROW}?.dataset.listUnlock`), await js(`${ROW}?.tagName`), await noteOf()], ['amber', 'DIV', 'Default: off for Amber']);
  },

  // ---- a remote signer ---------------------------------------------------------------------------
  async bunker() {
    newUser();
    const remote = await startBunker();
    await boot({ signer: 'bunker', extra: remote.setup });
    await go('/playlists/make'); await quiet(5000);
    note('page load');
    t.equal('a page load asks the remote signer for no signature', asked(), []);
    await openPosting();
    t.equal('the reading switch is there, on by default for a remote signer', await js(`[document.querySelector('[data-list-unlock]')?.getAttribute('aria-checked'), document.querySelector('[data-list-unlock] [data-row-note]')?.textContent]`), ['true', 'Default: on for a remote signer']);
    await openNew('Remote one');
    await waitFor(`!!window.nostr`, 20000);
    let r = await press(3500);
    note('PUBLISH, box off');
    t.equal('PUBLISH with the box off: one request, the login', r.kinds, [27235]);
    t.ok('...the playlist is stored', r.ok);
    await openNew('Remote two');
    await waitFor(`!!window.nostr`, 20000);
    await click(BOX);
    r = await press(3500);
    note('PUBLISH, box on');
    t.equal('PUBLISH with the box on: one request per signature', r.kinds, [27235, PLAYLIST]);
    t.equal('...and the entry is on the relay', pointers().length, 1);
    await openNew('Remote three');
    await waitFor(`!!window.nostr`, 20000);
    remote.deny.sign = true; calls.length = 0; arrived.length = 0;
    await click(PUBLISH);
    await waitFor(`/did not sign/.test(document.querySelector('[data-testid=refusals]')?.textContent ?? '')`, 20000);
    await quiet(8000);
    note('PUBLISH, refused');
    t.equal('a refusal: asked once, no loop', signs(), [27235]);
    t.equal('...nothing is stored and nothing is sent', [await rows(), arrived.length], [2, 0]);
    // A setting that waits here, over a copy on Nostr: read and sent at the press only.
    remote.deny.sign = false;
    const ROW = `document.querySelector('[data-nostr-sync="settings"]')`;
    const self = nip44.v2.utils.getConversationKey(user.sk, user.pk);
    const at = Math.floor(Date.now() / 1000);
    const copy = finalizeEvent({ kind: 30078, created_at: at - 3600, tags: [['d', 'boostmebitch:settings']], content: nip44.v2.encrypt(JSON.stringify({ railPref: 'nwc', favPrivacy: 'public' }), self) }, user.sk);
    relay.events.set(copy.id, copy);
    await js(`(() => { localStorage.setItem('bmb:fav_privacy:${user.npub}', 'private');
      localStorage.setItem('bmb:settings_waiting:${user.npub}', ${JSON.stringify(JSON.stringify({ favPrivacy: { at: at - 600, was: 'public' } }))}); return 1; })()`);
    forget(); await go('/listen'); await waitFor(`!!window.nostr`, 20000); await quiet(5000);
    note('page load, a setting waits');
    t.equal('a setting waits: a load asks the remote signer nothing and sends nothing', [asked(), arrived.length], [[], 0]);
    await openPosting();
    t.ok('...and the row says what to do', await js(`/If your signer asks, approve it. If this line stays, turn this off and on/.test(${ROW}.textContent)`));
    await waitFor(`!!window.nostr`, 20000); await quiet(1500); forget(); // the session's own `connect`
    await click(ROW); await quiet(1000); await click(ROW);
    for (let n = 0; n < 60 && !arrived.length; n++) await wait(250);
    await quiet(2500);
    note('App settings off and on');
    t.equal('off and on: opened, then one event with both settings', [calls.slice(), arrived.map((e) => JSON.parse(nip44.v2.decrypt(e.content, self)))],
      [['nip44_decrypt', 'nip44_encrypt', 'sign:30078'], [{ railPref: 'nwc', favPrivacy: 'private' }]]);
    forget(); await click(ROW); await quiet(1000); await click(ROW); await quiet(5000);
    t.equal('off and on, nothing waits: the copy is the one this device sent, so nothing is asked or sent', [calls.slice(), arrived.length], [[], 0]);
    remote.close();
  },

  // ---- the app settings through a signer that is asked nothing at a page load --------------------
  clavesettings: () => settingsThrough('bunker'),
  ambersettings: () => settingsThrough('amber'),

  // ---- the key that the app keeps ----------------------------------------------------------------
  async local() {
    newUser(); await boot({ signer: null, extra: `localStorage.setItem('e2e:noext', '1');` });
    const ios = await send('Page.addScriptToEvaluateOnNewDocument', { source: `window.Capacitor = { getPlatform: () => 'ios', isNativePlatform: () => true };` });
    await go('/');
    const SIGNIN = `[...document.querySelectorAll('button[aria-haspopup="menu"]')].find((b) => b.textContent.trim().startsWith('Sign in'))`;
    await waitFor(SIGNIN, 45000); await wait(2500);
    await click(SIGNIN);
    await waitFor(`[...document.querySelectorAll('[role=menuitem]')].some((b) => b.textContent.includes('Sign in with Nostr'))`, 5000);
    await click(`[...document.querySelectorAll('[role=menuitem]')].find((b) => b.textContent.includes('Sign in with Nostr'))`);
    await waitFor(buttonWith('/Paste your nsec/', DIALOG), 8000);
    await click(buttonWith('/Paste your nsec/', DIALOG));
    await waitFor(`document.querySelector('input[aria-label="nsec"]')`, 8000);
    await js(`(() => { const el = document.querySelector('input[aria-label="nsec"]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(nip19.nsecEncode(user.sk))});
      el.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
    await click(buttonWith('/^Sign in$/', DIALOG));
    t.ok('signed in with a key this app keeps', await waitFor(`localStorage.getItem('bmb:signer') === 'local'`, 15000));
    await quiet(5000);
    t.equal('...the sign-in itself posts nothing', arrived.map((e) => e.kind), []);
    await openNew('Local one');
    await waitFor(`!!window.nostr`, 15000);
    t.equal('the box is OFF', await js(`${BOX}?.checked`), false);
    let r = await press(3000);
    t.equal('PUBLISH with the box off puts nothing on a relay (this key asks nobody)', [r.ok, r.sent], [true, []]);
    await openNew('Local two');
    await waitFor(`!!window.nostr`, 15000);
    await click(BOX);
    r = await press(3000);
    t.equal('PUBLISH with the box on sends the entry', [r.ok, r.sent], [true, [PLAYLIST]]);
    await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: ios.result.identifier });
  },

  // ---- where the switch can do nothing --------------------------------------------------------------
  async away() {
    user = null; await boot({ signer: null });
    await js(`(() => { ${draftJs('Guest one', 'guest')} return 1; })()`);
    await go('/playlists/make');
    await waitFor(PUBLISH, 20000); await wait(1500);
    t.ok('signed out: no box', !(await js(`!!${BOX}`)));
    if (await js(`!!${buttonWith("/DON'T HAVE NOSTR|DON’T HAVE NOSTR/", DIALOG)}`)) await click(buttonWith("/DON'T HAVE NOSTR|DON’T HAVE NOSTR/", DIALOG));
    await wait(1500);
    calls.length = 0; arrived.length = 0;
    await click(PUBLISH);
    t.ok('a playlist under this browser\'s own key is stored', await waitFor(DONE, 30000));
    await quiet();
    t.equal('...and nothing goes to a relay', arrived.map((e) => e.kind), []);
    t.equal('...and no signer is asked', asked(), []);
    await click(buttonWith('/^EDIT$/'));
    await waitFor(`${PUBLISH}?.textContent.trim() === 'SAVE'`, 10000);
    t.ok('its edit form has no box either', !(await js(`!!${BOX}`)));
    t.ok('...and says nothing about Nostr', !(await js(`!!document.querySelector('[data-testid=nostr-entry]')`)));
  },

  // ---- pictures for the review gate (SHOTS=<dir>) -------------------------------------------------
  async shotsettings() {
    mkdirSync(SHOTS, { recursive: true });
    const ROW = '[data-nostr-sync="settings"]';
    for (const theme of ['dark', 'light']) {
      const sfx = theme === 'light' ? '-light' : '';
      const look = theme === 'light' ? `localStorage.setItem('bmb:theme', 'light');` : '';
      const U = newUser(); await boot({ extra: look });
      otherDevice({ railPref: 'nwc', favPrivacy: 'private' }, -60);
      await go('/listen'); await openPosting(); await quiet(2500);
      await shoot(`settings-end${sfx}`, 'The last lines of "Nostr settings": while Mute list or App settings is off, the app does not read that one either', '[data-nostr-reset]');
      await shoot(`settings-on${sfx}`, 'App settings ON: what it does, and that one new copy goes out after a removal', ROW);
      await click(`document.querySelector('${ROW}')`); await wait(500);
      await shoot(`settings-off${sfx}`, 'App settings OFF, with REMOVE FROM NOSTR under it', ROW);
      await click(buttonWith('/^REMOVE FROM NOSTR$/i', POSTING));
      t.ok(`${theme}: removed`, await waitFor(`/Removed: the copy on Nostr is empty now/.test(${POSTING}.textContent)`, 15000));
      await shoot(`settings-removed${sfx}`, 'After REMOVE FROM NOSTR: what turning it on again does, here and on another device', ROW);
      await boot({ extra: `${look} localStorage.setItem('bmb:fav_privacy:${U.npub}', 'private'); localStorage.setItem('bmb:settings_waiting:${U.npub}', ${JSON.stringify(JSON.stringify({ favPrivacy: { at: Math.floor(Date.now() / 1000), was: 'public' } }))});` });
      refuse = (e) => e.kind === 30078;
      await go('/listen'); await openPosting(); await quiet(4000);
      t.ok(`${theme}: a change waits`, await js(`/not on Nostr yet/.test(document.querySelector('${ROW}').textContent)`));
      await shoot(`settings-waits${sfx}`, 'App settings ON while a change waits on this device: how it goes out', ROW);
      const remote = await startBunker();
      await boot({ signer: 'bunker', extra: look + remote.setup });
      await go('/listen'); await openPosting(); await quiet(3000);
      await shoot(`settings-remote${sfx}`, 'App settings ON with a remote signer: read only when a setting changes here', ROW);
      await js(`(() => { localStorage.setItem('bmb:settings_waiting:${U.npub}', ${JSON.stringify(JSON.stringify({ railPref: { at: Math.floor(Date.now() / 1000), was: null } }))}); return 1; })()`);
      await go('/listen'); await openPosting(); await quiet(3000);
      t.ok(`${theme}: a change waits, with a remote signer`, await js(`/If this line stays, turn this off and on/.test(document.querySelector('${ROW}').textContent)`));
      await shoot(`settings-remote-waits${sfx}`, 'App settings ON with a remote signer while a change waits: how it goes out', ROW);
      remote.close();
    }
  },
  async shots() {
    mkdirSync(SHOTS, { recursive: true });
    for (const theme of ['dark', 'light']) {
      const sfx = theme === 'light' ? '-light' : '';
      newUser(); await boot({ extra: theme === 'light' ? `localStorage.setItem('bmb:theme', 'light');` : '' });
      t.ok(`${theme}: the form opens`, await openNew(`Shots ${theme}`));
      await shoot(`form-box${sfx}`, 'New: the box "Also send to Nostr", OFF for a new account, above PUBLISH; "Publish as" now says RSS feed / Nostr only', '[data-testid=nostr-send]');
      await click(BOX);
      await shoot(`form-box-on${sfx}`, 'The box ticked: its line says what goes out, signed with your key', '[data-testid=nostr-send]');
      let r = await press();
      t.ok(`${theme}: published, Nostr apps told`, r.ok && (await js(MIRROR)) === 'point-sent');
      const id = await ownId(`Shots ${theme}`);
        await openEdit(id);
      await waitFor(`${ENTRY} === 'on-nostr'`, 15000);
      await shoot(`edit-entry-on${sfx}`, 'An edit of a playlist on Nostr, box ticked: "SAVE updates its entry there" and REMOVE IT FROM NOSTR', '[data-testid=nostr-entry]');
      await click(BOX);
      await shoot(`edit-entry-off${sfx}`, 'The same, box unticked: SAVE does not change its entry there', '[data-testid=nostr-entry]');
      await setTitle(`Shots ${theme}, renamed`);
      r = await press();
      t.ok(`${theme}: SAVE with the box off says the entry was kept`, (await js(MIRROR)) === 'point-kept');
      await shoot(`saved-kept${sfx}`, 'After SAVE with the box off: the entry on Nostr was not changed, with UPDATE IT and REMOVE IT FROM NOSTR', '[data-testid=nostr-copy]');
      await click(buttonWith('/^REMOVE IT FROM NOSTR$/'));
      await waitFor(`/Remove it from Nostr\\?/.test(${DIALOG}?.textContent ?? '')`, 5000);
      await shoot(`remove-dialog${sfx}`, 'REMOVE IT FROM NOSTR asks first; the playlist stays', '[role=dialog][aria-modal=true]');
      await click(buttonWith('/^CANCEL$/', DIALOG));
      await openEdit(id);
      await waitFor(`${ENTRY} === 'on-nostr'`, 15000);
      await click(buttonWith('/^DELETE$/'));
      await waitFor(`/Delete this playlist/.test(${DIALOG}?.textContent ?? '')`, 5000);
      await shoot(`delete-dialog${sfx}`, 'DELETE says before that a delete signed with your key goes to Nostr too', '[role=dialog][aria-modal=true]');
      await click(buttonWith('/^CANCEL$/', DIALOG));
      await openPosting();
      await js(`(() => { ${SWITCH}?.scrollIntoView({ block: 'center' }); return 1; })()`);
      await shoot(`posting${sfx}`, '"Nostr settings": the Playlists switch (same value as the box) under Public posts, the other groups with their defaults, and the last group on what goes out only at a press', '[data-menu-screen=posting]');
      await click(SWITCH);
      t.equal(`${theme}: the switch on`, await js(`${SWITCH}?.getAttribute('aria-checked')`), 'true');
      await js(`(() => { ${SWITCH}?.scrollIntoView({ block: 'center' }); return 1; })()`);
      await shoot(`posting-on${sfx}`, 'The Playlists switch ON: its value line is the longest text of the row', '[data-menu-screen=posting]');
      await closeMenu();
    }
  },
};

for (const [label, metrics] of [['phone 390', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true }]]) {
  await send('Emulation.setDeviceMetricsOverride', metrics);
  for (const [name, run] of Object.entries(PARTS)) {
    if (ONLY.length && !ONLY.includes(name)) continue;
    if (name.startsWith('shots') && !SHOTS) continue;
    const t0 = Date.now();
    console.log(`\n--- ${name} (${label}) ---`);
    await run();
    t.ok(`${name}: no sideways scroll`, await js(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`));
    console.log(`  (${Math.round((Date.now() - t0) / 1000)} s)`);
  }
}
if (SHOTS && shotNotes.length) writeFileSync(join(SHOTS, 'notes.md'), `# Screens (e2e:nostrconsent, part shots)\n\n${shotNotes.join('\n')}`);
relay.kill();
console.log(`\n${t.fails ? `${t.fails} of ${t.count} FAILED` : `all ${t.count} passed`}`);
await exit(t.fails ? 1 : 0);
