// What this app signs and posts to Nostr, and that the person asked for it
// (docs/nostr.md, "What this app signs, and who asked", holds the table this run proves).
//
// A fake signer LOGS each call (method, kind, `d`) and can REFUSE one kind. The run then
// asks, for each flow: was the signer asked, how many times, for what, and what reached the
// relay. Chad, 2026-12-20: "I just have my signer set to allow all, so I don't really know
// what pop-ups I'm getting for signing stuff because everything's automatic."
//
// Server (env on the command line, never in .env.local; a throwaway Postgres on this machine
// with `COMMUNITY_DB_URL=… npm run community:schema`; no Podcast Index key is needed, the songs are made up):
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
//   settingsaccount  another account signs in, with no load of the page, while a change of the
//                 first one waits: its own change goes out, with its own date
//   clavesettings, ambersettings  a wallet change with a remote signer (NIP-46) and with Amber:
//                 the copy on Nostr is read before the send, how many requests that costs, and
//                 what a "no" or a slow approval does
//   reading       "Open my private lists by themselves": its default per signer, off = no decrypt,
//                 one value with "Keys & private lists"; RESET TO DEFAULTS sends nothing
//   bunker   the same playlist save through a remote signer (NIP-46): one request per signature
//   sparkbackup   the switch "Spark wallet backup": off only after the words were shown, and it sends
//                 nothing; REMOVE BACKUP only for the wallet whose words were shown; on again reads
//                 first; the sign-in repair stays quiet; an account and a device have their own switch
//   googlesignup  the box "Post a starter Nostr profile": ticked at first; not ticked, the sign-up
//                 and the loads after it send nothing. Both need a production build with
//                 NEXT_PUBLIC_GOOGLE_CLIENT_ID=e2e, and stand-ins for Google and the Spark SDK
//   local    the key this app keeps on the device signs with no popup: our box is the only yes
//   away     signed out, and the browser's own key: no box, no switch, nothing on a relay
//   shotsettings  with SHOTS=<dir> only: the App settings row on, off, removed, waiting, remote signer
//   shots    with SHOTS=<dir> only: phone (390, mobile) and desktop (1280) pictures of each new
//            state, dark and light, for the review gate (review-screens.mjs shoots signed out only),
//            and <dir>/notes.md with scrollWidth against clientWidth and each control's size
//   shotspark     with SHOTS=<dir> only: each state of the wallet backup switch, no words in a picture
//
// NOTHING reaches a public relay, and nothing is paid: every socket of the page goes to a
// relay on this machine, the keys are throwaway, and the wallet is a WebLN stand-in.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRelay } from './local-relay.mjs';
import { SEEN_WHATS_NEW, checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { SPARK_STAND_IN } from './spark-stand-in.mjs';
import { localAppUrl } from './local-target.mjs';
import { finalizeEvent, generateSecretKey, getPublicKey, nip04, nip19, nip44 } from 'nostr-tools';
import { generateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';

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
// `refuse`: an answer for an event that the relay does not take.
const state = { silent: false, silentSettings: false, settingsDelay: 0, refuse: null };
const arrived = []; // every event the relay took, in order
const reads = []; // what each REQ asked the relay for: '10000', '30078 boostmebitch:settings' …
const settingsReadAt = []; // when each REQ for the app settings came in, ms
const relay = createRelay({
  port: 0, log: null, onEvent: (e) => { if (e.kind !== 24133) arrived.push(e); }, refuse: (e) => state.refuse?.(e),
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
      const ws = protocols === undefined ? new Real(target) : new Real(target, protocols);
      // \`e2e:slowbackup\`: a wallet backup is that many ms on its way, and each one is counted as it leaves.
      const late = Number(localStorage.getItem('e2e:slowbackup'));
      if (late) {
        const out = ws.send.bind(ws);
        ws.send = (m) => {
          if (!String(m).startsWith('["EVENT"') || !m.includes('boostmebitch:wallet:spark')) return out(m);
          (window.__backupsSent ??= new Set()).add(JSON.parse(m)[1].id);
          setTimeout(out, late, m);
        };
      }
      return ws;
    }
    Local.prototype = Real.prototype;
    Object.assign(Local, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 });
    window.WebSocket = Local;
    ${SEEN_WHATS_NEW}
    window.__paid = 0;
    if (localStorage.getItem('e2e:spark')) { ${SPARK_STAND_IN} }
    // Google: one account, and a Drive that is this browser's own storage.
    if (localStorage.getItem('e2e:google')) {
      window.google = { accounts: { oauth2: { initTokenClient: (c) => ({ requestAccessToken: () => setTimeout(() => c.callback({ access_token: 'e2e' }), 50) }) } } };
      const outside = window.fetch;
      const files = () => JSON.parse(localStorage.getItem('e2e:drive') ?? '[]');
      const say = (v) => new Response(typeof v === 'string' ? v : JSON.stringify(v), { status: 200 });
      window.fetch = async (input, init) => {
        const u = new URL(typeof input === 'string' ? input : input.url ?? String(input), location.href);
        if (u.hostname !== 'www.googleapis.com') return outside(input, init);
        if (u.pathname.endsWith('/userinfo')) return say({ sub: 'e2e-google-account' });
        if (u.pathname.startsWith('/upload/')) {
          const all = files(); all.push(String(init.body).split('\\r\\n\\r\\n')[2].split('\\r\\n')[0]);
          localStorage.setItem('e2e:drive', JSON.stringify(all));
          return say({ id: String(all.length - 1) });
        }
        const id = /files\\/(\\d+)$/.exec(u.pathname)?.[1];
        return id ? say(files()[id]) : say({ files: files().map((_, i) => ({ id: String(i), name: 'e2e' })) });
      };
    }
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
        const data = this.href.slice('intent:'.length, this.href.lastIndexOf('#Intent;'));
        const cut = data.lastIndexOf('?');
        const type = new URLSearchParams(data.slice(cut + 1)).get('type') ?? '';
        window.bmbSigner(JSON.stringify({ rid: '', fn: 'amber', args: [type, decodeURIComponent(data.slice(0, cut))] }));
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
  forget(); siteSigned.length = 0; refuse = () => false; state.silent = false; state.silentSettings = false; state.settingsDelay = 0; state.refuse = null; slow.delay = 0; slow.arrived.length = 0;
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
/** Text against what is painted behind it (WCAG 1.4.3), in both themes. The theme is put back. */
const contrastOf = (el) => js(`(async () => {
  const rgba = (c) => { const n = c.match(/[\\d.]+/g).map(Number); return [n[0], n[1], n[2], n[3] ?? 1]; };
  const over = (top, under) => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3]));
  const light = (c) => { const [r, g, b] = c.map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const root = document.documentElement; const was = root.dataset.theme; const out = [];
  for (const theme of ['dark', 'light']) {
    if (theme === 'light') root.dataset.theme = 'light'; else delete root.dataset.theme;
    await new Promise((r) => setTimeout(r, 400));
    const el = ${el}; if (!el) return null;
    const layers = [];
    for (let x = el; x; x = x.parentElement) { const c = rgba(getComputedStyle(x).backgroundColor); layers.push(c); if (c[3] === 1) break; }
    const back = layers.reverse().reduce((under, top) => over(top, under), [0, 0, 0]);
    const [a, b] = [light(over(rgba(getComputedStyle(el).color), back)), light(back)].sort((p, q) => q - p);
    out.push(Math.round(((a + 0.05) / (b + 0.05)) * 100) / 100);
  }
  if (was) root.dataset.theme = was; else delete root.dataset.theme;
  return out;
})()`);
const closeMenu = () => js(`(() => { document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); return 1; })()`);
const pointers = (pk = user.pk) => onRelay(PLAYLIST, pk);

// The Spark wallet backup of `user`. Every seed is made here and holds nothing; no check prints one.
const SPARK_TAG = 'boostmebitch:wallet:spark';
const walletKey = () => nip44.v2.utils.getConversationKey(user.sk, user.pk);
const newSeed = () => generateMnemonic(wordlist);
const sparkBackup = (pk = user.pk) => onRelay(30078, pk).filter((e) => tagOf(e, 'd') === SPARK_TAG).sort((a, b) => b.created_at - a.created_at)[0] ?? null;
const holds = (e, seed) => !!e?.content && nip44.v2.decrypt(e.content, walletKey()) === seed;
const dropBackup = () => { const e = sparkBackup(); if (e) relay.events.delete(e.id); };
function putBackup(seed, at = -3600) {
  dropBackup();
  const e = finalizeEvent({ kind: 30078, created_at: Math.floor(Date.now() / 1000) + at, tags: [['d', SPARK_TAG]], content: seed && nip44.v2.encrypt(seed, walletKey()) }, user.sk);
  relay.events.set(e.id, e);
  return e;
}
const sentBackups = () => arrived.filter((e) => tagOf(e, 'd') === SPARK_TAG);
const SPARK = {
  row: `document.querySelector('[data-nostr-sync="spark"]')`,
  part: (name) => `document.querySelector('[data-spark-${name}]')`,
  on: () => js(`document.querySelector('[data-nostr-sync="spark"]')?.getAttribute('aria-checked')`),
  said: () => js(`document.querySelector('[data-spark-said]')?.textContent ?? ''`),
  /** The words on the screen are `seed`, in its order. */
  shows: (seed) => js(`[...(document.querySelectorAll('[data-spark-words] li') ?? [])].map((x) => x.textContent.replace(/^\\d+\\. /, '')).join(' ') === ${JSON.stringify(seed)}`),
  opened: (ms = 20000) => waitFor(`window.__sparkOpened > 0`, ms),
};
const sparkSaid = (re, ms = 20000) => waitFor(`${re}.test(document.querySelector('[data-spark-said]')?.textContent ?? '')`, ms);
/** The switch is on and a wallet is open: the warning, the words, and off. */
async function sparkOff() {
  await click(SPARK.row); await wait(300);
  await click(SPARK.part('show')); await wait(300);
  await click(SPARK.part('off')); await wait(300);
  return (await SPARK.on()) === 'false';
}

// ---- pictures (the `shots` part) ---------------------------------------------------------------
const SHOTS = process.env.SHOTS ?? '';
const shotNotes = [];
const PHONE = { width: 390, height: 844, deviceScaleFactor: 3, mobile: true };
const DESKTOP = { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false };
/** Both widths of the screen as it is now, `target` scrolled to the middle, its controls measured. */
async function shoot(name, what, target) {
  mkdirSync(SHOTS, { recursive: true });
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
      otherDevice({ railPref: 'nwc', favPrivacy: 'off' }, 1);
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
      otherDevice({ railPref: 'nwc', favPrivacy: 'private' }, 1);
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
    const SEND = buttonWith('/^send [\\d,]+ sats?$/i', DIALOG);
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

  // One page, two accounts: the first one signs out while its change waits, the next one signs in.
  async settingsaccount() {
    const now = () => Math.floor(Date.now() / 1000);
    // With a wallet connected the header has one button for it, and no menu.
    const SIGNIN = `[...document.querySelectorAll('header button')].find((b) => b.textContent.trim() === '◆Sign in')`;
    const signOut = async () => {
      if (await js(`!!${DIALOG}`)) { await click(`${DIALOG}?.querySelector('[aria-label="Close"]')`); await wait(400); }
      await openPosting(); await click(`document.querySelector('[data-menu-back]')`);
      await waitFor(`document.querySelector('[data-menu-row="signout"]')`, 5000); await click(`document.querySelector('[data-menu-row="signout"]')`); await wait(600);
      const asks = await js(`!!${buttonWith('/^Sign out anyway$/', DIALOG)}`);
      if (asks) await click(buttonWith('/^Sign out anyway$/', DIALOG));
      return { asks, out: await waitFor(`!localStorage.getItem('bmb:npub')`, 5000) };
    };
    const signIn = async (who) => {
      user = who;
      await waitFor(SIGNIN, 8000); await click(SIGNIN);
      await waitFor(buttonWith('/^Browser Extension/', DIALOG), 8000); await click(buttonWith('/^Browser Extension/', DIALOG));
      return waitFor(`localStorage.getItem('bmb:npub') === ${JSON.stringify(who.npub)}`, 10000);
    };
    // Two accounts of this browser. The second one has a favorites choice that still waits.
    const start = async () => {
      const B = newUser(); const A = newUser();
      await boot({ extra: `localStorage.setItem('e2e:webln', '1'); localStorage.setItem('bmb:fav_privacy:${A.npub}', 'public'); localStorage.setItem('bmb:fav_privacy:${B.npub}', 'private');
        localStorage.setItem('bmb:settings_waiting:${B.npub}', ${JSON.stringify(JSON.stringify({ favPrivacy: { at: now() - 600, was: 'public' } }))});` });
      return { A, B };
    };

    // The timer of the first one's next read runs out while the second one reads: a relay without
    // an answer is given up after 8 s, and the third read comes 8 s later.
    const one = await start();
    await go('/listen'); await openPosting(); await quiet(2500);
    state.silentSettings = true; forget(); settingsReadAt.length = 0;
    t.ok('the first account takes another wallet, and the relay does not answer', await newWallet());
    // One read asks more than one relay at the same moment.
    const readsAt = () => settingsReadAt.filter((at, i) => !i || at - settingsReadAt[i - 1] > 1500);
    for (let i = 0; i < 100 && readsAt().length < 2; i++) await wait(250);
    await wait(Math.max(0, readsAt()[1] + 8800 - Date.now()));
    const timerBy = readsAt()[1] + 16_600; const left = await signOut();
    t.equal('it signs out while the change waits for its third read', [readsAt().length, left], [2, { asks: true, out: true }]);
    state.silentSettings = false; forget(); settingsReadAt.length = 0;
    state.settingsDelay = Math.max(0, timerBy - Date.now());
    t.ok('the second account signs in, on the same page', await signIn(one.B));
    await wait(Math.max(0, timerBy - Date.now())); const inTime = settingsReadAt[0] < timerBy - 1500;
    await wait(1500); state.settingsDelay = 0; await anySent();
    t.equal('the timer of the first one runs out while the second one reads: the change of the second one goes out', [inTime, sentSettings().map((s) => s.favPrivacy), await here('settings_waiting')], [true, ['private'], null]);
    t.ok('...and the wallet of the first one still waits for its next sign-in', !!(await js(`localStorage.getItem('bmb:settings_waiting:${one.A.npub}')`)));

    // A copy of the first one from a device whose clock is an hour ahead.
    const two = await start();
    otherDevice({ railPref: 'nwc', favPrivacy: 'public' }, 3600);
    await go('/listen'); await openPosting(); await quiet(2500); forget();
    t.ok('the first account takes another wallet, over a copy with a date in the future', await newWallet());
    await anySent();
    t.ok('...its own copy goes out with a later date than that one', arrived.length === 1 && arrived[0].created_at > now() + 3000);
    t.equal('it signs out', await signOut(), { asks: false, out: true }); forget();
    t.ok('the second account signs in, on the same page', await signIn(two.B));
    await anySent();
    const dates = arrived.filter((e) => e.pubkey === two.B.pk && tagOf(e, 'd') === SETTINGS_TAG).map((e) => Math.abs(e.created_at - now()) < 60);
    t.equal('...its change goes out with the date of now', dates, [true]);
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
    await click(SPARK.row);
    await click(`document.querySelector('[data-nostr-sync="mutes"]')`);
    await click(`document.querySelector('[data-nostr-sync="settings"]')`);
    await click(SWITCH);
    await click(buttonWith("/^Don't post$/", POSTING)); await quiet(2500); forget();
    await click(`document.querySelector('[data-nostr-reset]')`); await quiet(4000);
    t.equal('RESET TO DEFAULTS: every switch, in order', await js(`[...${POSTING}.querySelectorAll('[role=menuitemcheckbox]')].map((b) => b.dataset.menuRow + ':' + b.getAttribute('aria-checked')).join(' ')`),
      `send-playlists:false ${await js(`!!document.querySelector('[data-nostr-send=clipvideos]')`) ? 'send-clipvideos:false ' : ''}sync-mutes:true sync-settings:true spark-backup:true list-unlock:true`);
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

  // ---- the switch "Spark wallet backup" ------------------------------------------------------------
  async sparkbackup() {
    const seed = newSeed(); const other = newSeed();
    const A = newUser();
    await boot({ extra: `localStorage.setItem('e2e:spark', '1');` });
    const first = putBackup(seed);
    const ready = async (path = '/listen') => { forget(); await go(path); const up = await SPARK.opened(); await openPosting(); await quiet(2500); return up; };
    t.ok('a backup on Nostr opens the wallet at a load', await ready());
    t.equal('the switch is there, on, with its default', [await SPARK.on(), await js(`${SPARK.row}?.querySelector('[data-row-note]')?.textContent`)], ['true', 'Default: on']);
    t.equal('...and the load sent nothing', arrived.length, 0);
    t.equal('...the status line of the switch is there before it has something to say', await js(`(() => { const p = document.querySelector('[data-spark-said]'); return [p?.getAttribute('role'), p?.textContent, p?.offsetHeight]; })()`), ['status', '', 0]);

    // Off, step by step.
    forget(); await click(SPARK.row); await wait(400);
    t.equal('a press on the switch: a warning, and it is still on', [await SPARK.on(), await js(`/only your 12 words bring it back/.test(document.querySelector('[data-spark-warning]')?.textContent)`), await js(`localStorage.getItem('bmb:nostr_sync:spark:${A.npub}')`)], ['true', true, null]);
    t.equal('...no word is on the screen, and there is no way to turn it off yet', [await js(`!!${SPARK.part('words')}`), await js(`!!${SPARK.part('off')}`)], [false, false]);
    await click(buttonWith('/^KEEP IT ON$/')); await wait(300);
    t.equal('KEEP IT ON: nothing changed', [await SPARK.on(), await js(`!!${SPARK.part('show')}`)], ['true', false]);
    await click(SPARK.row); await wait(300); await click(SPARK.part('show')); await wait(300);
    t.ok('SHOW 12 WORDS shows the words of this wallet, in order', await SPARK.shows(seed));
    t.equal('...and each of them is marked as exact text', await js(`(() => { const li = [...document.querySelectorAll('[data-spark-words] li')]; return [li.length, li.some((x) => x.translate)]; })()`), [12, false]);
    t.equal('...and it is still on', await SPARK.on(), 'true');
    await js(`${SPARK.part('off')}.focus(), 1`); await click(SPARK.part('off')); await wait(500);
    t.equal('TURN IT OFF: off, and the words left the screen', [await SPARK.on(), await js(`!!${SPARK.part('words')}`)], ['false', false]);
    t.ok('...the focus is on the switch, not on the page', await js(`document.activeElement === ${SPARK.row}`));
    await quiet();
    note('Spark wallet backup off');
    t.equal('...the signer was asked for nothing, nothing was sent, and the backup is as it was', [asked(), arrived.length, sparkBackup()?.id === first.id], [[], 0, true]);
    t.ok('...the words are in no storage of this browser', await js(`(() => { const all = JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }); return !all.includes(${JSON.stringify(seed)}); })()`));

    // A reload: the choice stays, and the backup still opens the wallet.
    t.ok('off, and a reload: the backup that is still on Nostr opens the wallet', await ready());
    t.equal('...the choice stays, and nothing was sent', [await SPARK.on(), arrived.length], ['false', 0]);

    // Another account, and another device of the first one.
    const B = newUser(); putBackup(newSeed());
    await js(`(() => { localStorage.setItem('bmb:npub', ${JSON.stringify(B.npub)}); return 1; })()`);
    await ready();
    t.equal('another account on this device has its own switch: on', await SPARK.on(), 'true');
    user = A; await js(`(() => { localStorage.setItem('bmb:npub', ${JSON.stringify(A.npub)}); return 1; })()`);
    await ready();
    t.equal('...and the first one is off as before', await SPARK.on(), 'false');

    // Remove.
    t.equal('REMOVE BACKUP FROM NOSTR waits for the words, also after a reload', await js(`${SPARK.part('remove')}?.disabled`), true);
    await click(SPARK.part('remove')); await wait(300);
    t.ok('...a press on it does nothing', !(await js(`!!${SPARK.part('remove-yes')}`)));
    await click(SPARK.part('show')); await wait(300);
    t.ok('SHOW 12 WORDS again', await SPARK.shows(seed));
    forget(); await click(SPARK.part('remove')); await wait(300);
    t.ok('now it asks once more, and says that only the words are left', await js(`!!${SPARK.part('remove-yes')} && /only your 12 words open this wallet again/.test(document.querySelector('[data-spark-backup]')?.textContent)`));
    await click(buttonWith('/^KEEP THE BACKUP$/')); await quiet(1500);
    t.equal('KEEP THE BACKUP: nothing asked, nothing sent', [asked(), arrived.length], [[], 0]);

    const foreign = putBackup(other, -30);
    await click(SPARK.part('remove')); await wait(300); await click(SPARK.part('remove-yes'));
    t.ok('the backup there is of ANOTHER wallet: it is opened, and it stays', await sparkSaid('/Not removed: the backup on Nostr is of another wallet/') && sparkBackup()?.id === foreign.id && signs().length === 0);
    const mine = putBackup(seed, -20);
    state.silentSettings = true; forget();
    await click(SPARK.part('remove')); await wait(300); await click(SPARK.part('remove-yes'));
    t.ok('a relay does not answer: nothing is asked, and the backup stays', await sparkSaid('/Not removed: a relay did not answer/') && asked().length === 0 && sparkBackup()?.id === mine.id);
    state.silentSettings = false; refuse = (e) => e.kind === 30078; forget();
    await click(SPARK.part('remove')); await wait(300); await click(SPARK.part('remove-yes'));
    t.ok('the signer says no: the backup stays, and the page says so', await sparkSaid('/Not removed: your signer/') && sparkBackup()?.id === mine.id && arrived.length === 0);
    refuse = () => false; forget();
    await click(SPARK.part('remove')); await wait(300); await click(SPARK.part('remove-yes'));
    t.ok('YES, REMOVE IT', await sparkSaid('/^Removed: the backup on Nostr is empty now/'));
    note('REMOVE BACKUP FROM NOSTR');
    t.equal('...it was opened and compared first, then one signature: one empty event, newer than the backup', [asked(), arrived.map((e) => [e.kind, tagOf(e, 'd'), e.content]), sparkBackup()?.created_at > mine.created_at], [['nip44.decrypt', 'sign:30078'], [[30078, SPARK_TAG, '']], true]);
    await closeMenu(); await click(`document.querySelector('header [aria-label*="allet"]')`);
    t.ok('the wallet window says that there is no backup', await waitFor(`!!document.querySelector('[data-spark-unbacked="off"]')`, 8000));

    // On again, in the same visit: the wallet is still open.
    await go('/listen'); await openPosting(); await quiet(3000);
    t.equal('a reload after the removal: no wallet comes back, and nothing is sent', [await js(`window.__sparkOpened ?? 0`), arrived.filter((e) => tagOf(e, 'd') === SPARK_TAG).length], [0, 1]);
    t.ok('...with no wallet open there are no words and no REMOVE', !(await js(`!!${SPARK.part('show')} || !!${SPARK.part('remove')}`)));

    // A second device of the same person: the wallet opened from the backup, then removed elsewhere.
    await boot({ extra: `localStorage.setItem('e2e:spark', '1');` });
    putBackup(seed, -10); await ready();
    t.equal('a second device has its own switch: on', await SPARK.on(), 'true');
    t.ok('...off again', await sparkOff());
    dropBackup(); const empty = putBackup('', -5);
    forget(); state.silentSettings = true; await click(SPARK.row);
    t.ok('on again, and the relay does not answer: nothing is sent, and BACK UP NOW is there', await sparkSaid('/Not sent: a relay did not answer/') && asked().length === 0);
    state.silentSettings = false; forget();
    await js(`(() => { localStorage.removeItem('bmb:spark:backup:${A.npub}'); return 1; })()`);
    t.ok('...off', await sparkOff()); forget(); state.silentSettings = true; await click(SPARK.row); await wait(600);
    t.ok('on again: the screen says at once that it works', await js(`/^Backing up/.test(document.querySelector('[data-spark-said]')?.textContent ?? '')`));
    await sparkSaid('/Not sent: a relay did not answer/'); state.silentSettings = false; forget(); await click(SPARK.part('send'));
    t.ok('...and a new backup goes out', await sparkSaid('/^Backed up/'));
    note('Spark wallet backup on again');
    t.equal('...one event with the words of this wallet, newer than the empty one', [asked(), sentBackups().length, holds(sparkBackup(), seed), sparkBackup().created_at > empty.created_at], [['nip44.encrypt', 'sign:30078'], 1, true, true]);
    await sparkOff(); forget(); await click(SPARK.row);
    t.ok('off and on over the backup this device sent: nothing asked, nothing sent', await sparkSaid('/The backup on Nostr is of this wallet/') && arrived.length === 0 && asked().length === 0);
    const theirs = putBackup(other, 5);
    await sparkOff(); forget(); await click(SPARK.row);
    t.ok('on again over the backup of ANOTHER wallet: it stays', await sparkSaid('/Not sent: the backup on Nostr is of another wallet/') && sparkBackup()?.id === theirs.id && signs().length === 0);

    // On, and no backup of this wallet is there: the screens say so, as they do while it is off.
    t.ok('...it says to write the words down, and SHOW 12 WORDS is there', await js(`/Write down your 12 words/.test(document.querySelector('[data-spark-said]')?.textContent) && !!${SPARK.part('show')}`));
    const WALLET = `document.querySelector('header [aria-label*="allet"]')`;
    const SETTINGS_ROW = `${DIALOG}?.querySelector('[data-wallet-row="settings"]')`;
    const DISCONNECT = buttonWith('/^Disconnect$/', DIALOG);
    const CLOSE = `${DIALOG}?.querySelector('[aria-label="Close"]')`;
    const cardSays = async (which) => {
      await closeMenu(); await click(WALLET); await waitFor(SETTINGS_ROW, 8000);
      const card = await waitFor(`!!document.querySelector('[data-spark-unbacked="${which}"]')`, 6000);
      const row = await js(`/check the backup/.test(${SETTINGS_ROW}?.textContent)`);
      await click(SETTINGS_ROW); await waitFor(DISCONNECT, 8000); await click(DISCONNECT); await wait(600);
      const asks = await js(`/Disconnect this wallet\\?/.test(document.body.textContent)`);
      const open = await js(`localStorage.getItem('bmb:spark:opted_out:${A.npub}') !== '1'`);
      if (asks) { ratios = await contrastOf(DISCONNECT); await click(buttonWith('/^Cancel$/')); await wait(400); }
      return [card, row, asks, open];
    };
    let ratios = null;
    t.equal('on, with the backup of ANOTHER wallet there: the card, the settings row and Disconnect warn', await cardSays('on'), [true, true, true, true]);
    t.ok('...the magenta button of that question has a contrast of 4.5 or more, dark and light', ratios?.length === 2 && ratios.every((r) => r >= 4.5), JSON.stringify(ratios));
    await click(`${DIALOG}?.querySelector('[data-wallet-back]')`); await wait(300);
    await click(buttonWith('/^Switch wallet →$/', DIALOG)); await wait(600);
    const asksSwitch = await js(`/Switch wallet\\?/.test(${DIALOG}?.textContent ?? '')`);
    await click(buttonWith('/^Cancel$/')); await wait(400);
    t.ok('...and "Switch wallet" asks too', asksSwitch && await js(`!!${SETTINGS_ROW}`));
    await click(SETTINGS_ROW); await wait(400);
    await click(`${DIALOG}?.querySelector('[data-spark-show]')`); await wait(300);
    const shown = await js(`!!${DIALOG}?.querySelector('[data-spark-words]')`);
    await click(`${DIALOG}?.querySelector('[data-wallet-back]')`); await wait(300); await click(SETTINGS_ROW); await wait(400);
    t.equal('the words in Wallet settings are gone after a visit to the first screen', [shown, await js(`!!${DIALOG}?.querySelector('[data-spark-words]')`)], [true, false]);
    await click(CLOSE); await wait(500); await openPosting();

    await sparkOff(); forget(); await click(`document.querySelector('[data-nostr-reset]')`); await quiet(4000);
    t.equal('RESET TO DEFAULTS turns it on, and asks and sends nothing', [await SPARK.on(), asked(), arrived.length], ['true', [], 0]);
    t.equal('...and the wallet window still warns', await cardSays('on'), [true, true, true, true]);
    await click(CLOSE); await wait(500); await openPosting();

    // The signer takes its time, and this wallet is closed meanwhile: its words are not sent any more.
    const gone = putBackup('', 10);
    await js(`(() => { localStorage.removeItem('bmb:spark:backup:${A.npub}'); return 1; })()`);
    await sparkOff();
    await js(`(() => { const n = window.nostr.nip44; const was = n.encrypt; n.encrypt = async (...a) => { await new Promise((go) => { window.__letGo = go; }); return was(...a); }; return 1; })()`);
    forget(); await click(SPARK.row);
    t.ok('on again, and the signer holds the request', await waitFor('!!window.__letGo', 15000));
    await closeMenu(); await click(WALLET);
    await waitFor(SETTINGS_ROW, 8000); await click(SETTINGS_ROW);
    await waitFor(DISCONNECT, 8000); await click(DISCONNECT); await wait(600);
    if (await js(`/Disconnect this wallet\\?/.test(${DIALOG}?.textContent ?? '')`)) await click(DISCONNECT);
    const closed = await waitFor(`localStorage.getItem('bmb:spark:opted_out:${A.npub}') === '1'`, 8000);
    await js('window.__letGo(), 1'); await quiet(4000);
    t.equal('...the wallet is disconnected, then the signer answers: nothing is sent', [closed, signs(), sparkBackup()?.id === gone.id], [true, [], true]);

    // Off, and the ways to a wallet that send a backup when it is on.
    newUser(); await boot({ extra: `localStorage.setItem('e2e:spark', '1');` });
    await go('/listen'); await openPosting(); await quiet(3000);
    forget(); await click(SPARK.row); await wait(400);
    t.equal('no wallet is open: off at once, no words are at risk', await SPARK.on(), 'false');
    await closeMenu();
    const pasted = newSeed();
    await click(`document.querySelector('[data-menu-row="nwc-backup"]')`);
    await openPosting(); await click(`document.querySelector('[data-menu-row="nwc-backup"]')`);
    const SPARKROW = `[...(${DIALOG}?.querySelectorAll('button') ?? [])].find((b) => /spark/i.test(b.textContent))`;
    await waitFor(SPARKROW, 10000); await wait(600); await click(SPARKROW);
    const SEEDBOX = `${DIALOG}?.querySelector('textarea[aria-label="Seed phrase"]')`;
    await waitFor(SEEDBOX, 8000);
    t.ok('the form says that its backup is off', await js(`/Its backup is off in Nostr settings/.test(${DIALOG}.textContent)`));
    await js(`(() => { const el = ${SEEDBOX};
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, ${JSON.stringify(pasted)});
      el.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
    await click(buttonWith('/^Connect$/', DIALOG));
    t.ok('a pasted seed opens with the backup off', await SPARK.opened());
    t.ok('...the window says that it has no backup', await waitFor(`!!document.querySelector('[data-spark-unbacked="off"]')`, 10000));
    await quiet(4000);
    t.equal('...and no backup was sent', [sentBackups().length, sparkBackup()], [0, null]);

    // A retired backup, restored while the switch is off: "on again" takes the tag off.
    const R = newUser(); await boot({ extra: `localStorage.setItem('e2e:spark', '1');` });
    const back = finalizeEvent({ kind: 30078, created_at: Math.floor(Date.now() / 1000) - 60, tags: [['d', SPARK_TAG], ['status', 'retired']], content: nip44.v2.encrypt(newSeed(), walletKey()) }, R.sk);
    relay.events.set(back.id, back);
    await go('/listen'); await openPosting(); await quiet(2500); await click(SPARK.row); await wait(300); await closeMenu();
    await click(WALLET); await waitFor(SPARKROW, 10000); await wait(600); await click(SPARKROW); await waitFor(SEEDBOX, 8000);
    await click(buttonWith('/^Restore from Nostr$/', DIALOG)); await SPARK.opened(); await wait(1500);
    if (await js(`!!${DIALOG}`)) { await click(CLOSE); await wait(500); }
    await openPosting(); forget(); await click(SPARK.row); await quiet(5000);
    t.equal('a retired backup, restored while the switch is off: on again takes the tag off, with the same content', [await SPARK.on(), sparkBackup()?.id !== back.id, sparkBackup()?.content === back.content, tagOf(sparkBackup(), 'status') ?? null], ['true', true, true, null]);

    // The switch comes on while a wallet opens. That flow read nothing first, so it sends nothing.
    const flip = async (npub) => { await js(`(() => { localStorage.setItem('bmb:nostr_sync:spark:${npub}', '1'); return 1; })()`); };
    const form = async () => {
      const u = newUser(); await boot({ extra: `localStorage.setItem('e2e:spark', '1'); localStorage.setItem('bmb:spark:opted_out:${u.npub}', '1');` });
      const there = putBackup(newSeed()); await go('/listen'); await openPosting(); await quiet(2500); await click(SPARK.row); await wait(300);
      const off = await SPARK.on(); await closeMenu(); await click(WALLET); await waitFor(SPARKROW, 10000); await wait(600); await click(SPARKROW); await waitFor(SEEDBOX, 8000); forget();
      return { u, there, off };
    };
    const p = await form();
    await js(`(() => { window.__sparkHold = true; const el = ${SEEDBOX};
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, ${JSON.stringify(newSeed())});
      el.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
    await wait(200); await click(buttonWith('/^Connect$/', DIALOG));
    const held = await waitFor('!!window.__sparkGo', 20000);
    await click(CLOSE); await wait(500); await openPosting(); await click(SPARK.row); await wait(600);
    const on = await SPARK.on(); await js('window.__sparkGo(), 1'); await SPARK.opened(); await quiet(5000);
    t.equal('Paste, and the switch comes on before the wallet is open: the backup of another wallet stays', [p.off, held, on, sentBackups().length, sparkBackup()?.id === p.there.id], ['false', true, 'true', 0, true]);
    t.ok('...and the switch offers BACK UP NOW', await waitFor(`!!${SPARK.part('send')}`, 8000));
    const c = await form();
    await click(buttonWith('/^Create new$/', DIALOG));
    const BOXED = `${DIALOG}?.querySelector('input[type=checkbox]')`; await waitFor(BOXED, 10000); await click(BOXED); await wait(300);
    await flip(c.u.npub); await click(buttonWith('/^Open this wallet$/', DIALOG));
    const made = await SPARK.opened(); await quiet(5000);
    t.equal('Create, and another tab turns the switch on: the backup of another wallet stays', [c.off, made, sentBackups().length, sparkBackup()?.id === c.there.id], ['false', true, 0, true]);

    // Paste with the switch on: the first send waits for the signer, is refused, and goes out later.
    newUser(); await boot({ extra: `localStorage.setItem('e2e:spark', '1');` });
    await go('/listen'); await waitFor(TRIGGER, 20000); await quiet(2500); await click(WALLET); await waitFor(SPARKROW, 10000); await wait(600); await click(SPARKROW); await waitFor(SEEDBOX, 8000);
    const late = newSeed(); refuse = (e) => e.kind === 30078; forget();
    await js(`(() => { const n = window.nostr.nip44; const was = n.encrypt; n.encrypt = async (...a) => { await new Promise((go) => { window.__letGo = go; }); return was(...a); };
      const el = ${SEEDBOX}; Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, ${JSON.stringify(late)});
      el.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
    await wait(200); await click(buttonWith('/^Connect$/', DIALOG)); await waitFor('!!window.__letGo', 20000); await wait(500);
    t.equal('Paste with the switch on, while the signer waits: the card says that it backs up, and warns of nothing yet', await js(`(() => { const x = ${DIALOG}?.querySelector('[data-card-part=main]')?.textContent ?? ''; return [/Backing up this wallet to Nostr/.test(x), /no backup/.test(x)]; })()`), [true, false]);
    await js('window.__letGo(), delete window.__letGo, 1');
    t.ok('...the signer says no: the card says that there is no backup, once', await waitFor(`((${DIALOG}?.querySelector('[data-card-part=main]')?.textContent ?? '').match(/no backup/g) ?? []).length === 1`, 10000));
    refuse = () => false; await click(buttonWith('/^Back up again$/', DIALOG)); await waitFor('!!window.__letGo', 8000); await js('window.__letGo(), 1');
    t.ok('...Back up again: saved, with these words', await waitFor(`/Backed up to Nostr/.test(${DIALOG}?.textContent ?? '')`, 15000) && sentBackups().length === 1 && holds(sparkBackup(), late));

    // The signer answers late: by then this wallet is closed, and another one is open from its backup.
    const lateOver = async (press) => {
      const u = newUser(); await boot({ extra: `localStorage.setItem('e2e:spark', '1');` });
      await go('/listen'); await waitFor(TRIGGER, 20000); await quiet(2500); await click(WALLET); await waitFor(SPARKROW, 10000); await wait(600); await click(SPARKROW); await waitFor(SEEDBOX, 8000); forget();
      await js(`(() => { const n = window.nostr.nip44; const was = n.encrypt; n.encrypt = async (...a) => { await new Promise((go) => { window.__letGo = go; }); return was(...a); }; return 1; })()`);
      await press(); const held = await waitFor('!!window.__letGo', 20000); await wait(500);
      const theirs = putBackup(newSeed());
      if (await js(`!!${SETTINGS_ROW}`)) {
        await click(SETTINGS_ROW); await waitFor(DISCONNECT, 8000); await click(DISCONNECT); await wait(600);
        if (await js(`/Disconnect this wallet\\?/.test(${DIALOG}?.textContent ?? '')`)) await click(DISCONNECT);
        await waitFor(`localStorage.getItem('bmb:spark:opted_out:${u.npub}') === '1'`, 8000); await wait(800);
      } else { await click(CLOSE); await wait(500); }
      const RESTORE = buttonWith('/^Restore from Nostr$/', DIALOG);
      if (!(await js(`!!${DIALOG}`))) { await click(WALLET); await wait(800); }
      if (!(await js(`!!${RESTORE}`))) { await waitFor(SPARKROW, 8000); await click(SPARKROW); await waitFor(RESTORE, 8000); }
      const before = await js('window.__sparkOpened ?? 0'); await click(RESTORE);
      const restored = await waitFor(`(window.__sparkOpened ?? 0) > ${before}`, 15000); await wait(800);
      await js('window.__letGo(), 1'); await quiet(5000);
      return [held, restored, sentBackups().length, sparkBackup()?.id === theirs.id, await js(`(window.__sparkOpened ?? 0) - ${before}`), await js(`(localStorage.getItem('bmb:spark:backup:${u.npub}') ?? '').startsWith('${theirs.id}')`)];
    };
    t.equal('Paste, Disconnect, Restore of another wallet, and then the signer answers the Paste: that backup stays', await lateOver(async () => {
      await js(`(() => { const el = ${SEEDBOX}; Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, ${JSON.stringify(newSeed())});
        el.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
      await wait(200); await click(buttonWith('/^Connect$/', DIALOG));
    }), [true, true, 0, true, 1, true]);
    t.equal('Create, Restore of another wallet, and then the signer answers the Create: that backup and that wallet stay', await lateOver(async () => {
      await click(buttonWith('/^Create new$/', DIALOG)); await waitFor(BOXED, 10000); await click(BOXED); await wait(300);
      t.equal('the words on the Create screen are marked as exact text too', await js(`(() => { const c = [...(${DIALOG}?.querySelectorAll('code') ?? [])].filter((x) => x.textContent.trim().split(/\\s+/).length === 12); return [c.length, c.some((x) => x.translate)]; })()`), [1, false]);
      await click(buttonWith('/^Back up to Nostr$/', DIALOG));
    }), [true, true, 0, true, 1, true]);
    t.equal('nothing was paid', await js('window.__paid ?? 0'), 0);
  },

  // ---- "Continue with Google": the box of the starter profile ---------------------------------------
  async googlesignup() {
    const extra = `localStorage.setItem('e2e:noext', '1'); localStorage.setItem('e2e:spark', '1'); localStorage.setItem('e2e:google', '1');`;
    const NOTE = `document.querySelector('[data-starter-profile-note]')`;
    const TICK = `document.querySelector('[data-starter-profile]')`;
    const pinIn = async () => {
      const PIN = `${DIALOG}?.querySelector('input[aria-label="PIN"]')`;
      await waitFor(PIN, 15000);
      await js(`(() => { const el = ${PIN};
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, '24682468');
        el.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
      await wait(300);
    };
    /** From the header to the last screen, with nothing pressed on it. */
    const toCreate = async (more = '') => {
      user = null; await boot({ signer: null, extra: extra + more }); await go('/listen');
      const SIGNIN = `[...document.querySelectorAll('button[aria-haspopup="menu"]')].find((b) => b.textContent.trim().startsWith('Sign in'))`;
      const ITEM = `[...document.querySelectorAll('[role=menuitem]')].find((b) => /Google/.test(b.textContent))`;
      await waitFor(SIGNIN, 45000); await wait(2500); await click(SIGNIN);
      await waitFor(ITEM, 8000); await click(ITEM); await wait(1500);
      const TAP = buttonWith('/Google/', DIALOG);
      if (!(await js(`!!${DIALOG}?.querySelector('input[aria-label="PIN"]')`)) && await js(`!!${TAP}`)) await click(TAP);
      await pinIn(); await click(buttonWith('/^Continue$/', DIALOG));
      return waitFor(NOTE, 8000);
    };
    const create = async () => {
      await pinIn(); forget(); await click(buttonWith('/^Create account$/', DIALOG));
      const ok = await waitFor(`localStorage.getItem('bmb:signer') === 'local' && localStorage.getItem('bmb:npub')`, 40000);
      const npub = await js(`localStorage.getItem('bmb:npub')`);
      user = { npub, pk: nip19.decode(npub).data, sk: null };
      return ok;
    };
    /** The same, and the wallet opens only when the first load of the account is at work, as a real one does. */
    const createSlowWallet = async () => {
      await js('(window.__sparkHold = true, 1)');
      const ok = await create();
      for (const end = Date.now() + 15000; Date.now() < end && !reads.includes('10002');) await wait(50);
      const held = reads.includes('10002') && await waitFor('!!window.__sparkGo', 20000);
      await js('(window.__sparkHold = false, window.__sparkGo?.(), 1)');
      return ok && held;
    };
    // One line per event: a profile goes to more than one relay, and each of them is this one.
    const kinds = () => [...new Map(arrived.map((e) => [e.id, e])).values()].map((e) => [String(e.kind), tagOf(e, 'd')].filter(Boolean).join(' ')).sort();

    /** The record of this device names the backup that the relay holds: a Disconnect marks only that one. */
    const recordFits = async () => (await js(`localStorage.getItem('bmb:spark:backup:${user.npub}') ?? ''`)).startsWith(sparkBackup()?.id ?? 'none');

    // The backup of the sign-up is 3 s on its way, so the first load of the account always looks for one before it is there.
    t.ok('Continue with Google, up to the last screen', await toCreate(`localStorage.setItem('e2e:slowbackup', '3000');`));
    t.equal('the box is there, ticked, and both answers are written under it', [await js(`${TICK}?.checked`), await js(`/^Post a starter Nostr profile/.test(${TICK}?.closest('label')?.textContent) && /On: .*Off: nothing goes out/.test(${NOTE}.textContent)`)], [true, true]);
    t.ok('...the label is a target of 24 px or more', await js(`${TICK}.closest('label').getBoundingClientRect().height >= 24`));
    /** A picture in each theme; the sign-up goes on where it is. */
    const both = async (name, what, target = '[data-starter-profile-note]') => {
      await shoot(name, what, target);
      await js(`(() => { document.documentElement.dataset.theme = 'light'; return 1; })()`);
      await shoot(`${name}-light`, what, target);
      await js(`(() => { delete document.documentElement.dataset.theme; return 1; })()`);
    };
    if (SHOTS) await both('google-create', 'The box "Post a starter Nostr profile", ticked at first, with both answers');
    t.ok('Create account, ticked', await createSlowWallet());
    await SPARK.opened(); await quiet(6000);
    t.equal('...the profile and the encrypted wallet backup go out', kinds(), ['0', `30078 ${SPARK_TAG}`]);
    t.equal('...the backup was sent once, and this device knows it as its own', [await js('window.__backupsSent?.size'), await recordFits()], [1, true]);
    await js(`(() => { localStorage.removeItem('e2e:slowbackup'); return 1; })()`);
    await openPosting();
    t.equal('...and the switch of the wallet backup is on', await SPARK.on(), 'true');

    // This wallet is made from the key. The sign-in puts a missing backup back, and only then.
    await click(SPARK.row); await wait(400);
    t.ok('the warning says that this app can open it again from the key', await js(`/Your Nostr key makes this wallet/.test(document.querySelector('[data-spark-warning]')?.textContent)`));
    await click(SPARK.part('show')); await wait(300); await click(SPARK.part('off')); await wait(300);
    dropBackup();
    const reload = async () => { forget(); await go('/listen'); await SPARK.opened(); await quiet(9000); };
    await reload();
    t.equal('off, and the backup is gone from the relay: a load opens the wallet and puts nothing back', [await js('window.__sparkOpened > 0'), sentBackups().length], [true, 0]);
    await openPosting();
    forget(); await click(SPARK.row);
    t.ok('on again: a new backup', await sparkSaid('/^Backed up/') && sentBackups().length === 1);
    await click(SPARK.row); await wait(300); await click(SPARK.part('show')); await wait(300); await click(SPARK.part('off')); await wait(300);
    await click(SPARK.part('show')); await wait(300); await click(SPARK.part('remove')); await wait(300); await click(SPARK.part('remove-yes'));
    t.ok('off and REMOVE', await sparkSaid('/Your Nostr key still opens this wallet/') && sparkBackup()?.content === '');
    await js(`(() => { localStorage.removeItem('bmb:nostr_sync:spark:${user.npub}'); return 1; })()`);
    await reload();
    t.equal('removed, and a device whose switch is on: a load opens the wallet and puts nothing back', [await js('window.__sparkOpened > 0'), sentBackups().length, sparkBackup()?.content], [true, 0, '']);
    await openPosting();
    t.ok('...its row offers BACK UP NOW', await js(`!!${SPARK.part('send')}`));
    dropBackup(); await reload();
    t.equal('no backup and no removal: a load puts it back, as before', sentBackups().length, 1);

    // The relay does not take the backup of the sign-up: the same sign-in puts it there.
    await toCreate(); let refused = null;
    state.refuse = (e) => (tagOf(e, 'd') === SPARK_TAG && (refused ??= e.id) === e.id ? 'blocked: e2e' : null);
    await createSlowWallet(); await SPARK.opened(); await quiet(6000);
    t.equal('the relay refused the backup of the sign-up: a second one goes out and stays', [!!refused, kinds(), await recordFits()], [true, ['0', `30078 ${SPARK_TAG}`], true]);

    // This browser does not keep the choice: nothing is made, and the page says so.
    await toCreate(); await click(TICK); await wait(300);
    await js(`(() => { const was = Storage.prototype.setItem; Storage.prototype.setItem = function (k, v) { if (String(k).startsWith('bmb:nostr_sync:spark:')) throw new DOMException('full', 'QuotaExceededError'); return was.call(this, k, v); }; return 1; })()`);
    await pinIn(); forget(); await click(buttonWith('/^Create account$/', DIALOG));
    t.ok('the browser cannot keep the choice: it stops and says so', await waitFor(`/could not keep your choice/.test(${DIALOG}?.textContent ?? '')`, 15000));
    t.equal('...no account, and nothing went out', [await js(`localStorage.getItem('bmb:npub')`), arrived.length], [null, 0]);

    t.ok('Continue with Google again, a new account', await toCreate());
    await click(TICK); await wait(300);
    t.equal('the box off', await js(`${TICK}?.checked`), false);
    if (SHOTS) await both('google-create-off', 'The same box, not ticked');
    t.ok('Create account, not ticked', await create());
    await SPARK.opened(); await quiet(9000);
    t.equal('...nothing at all goes to Nostr', kinds(), []);
    t.ok('...the wallet is open, and the account has no made-up name here', await js(`window.__sparkOpened > 0 && !localStorage.getItem('bmb:profile:${user.npub}')`));
    await openPosting();
    t.equal('...the switch of the wallet backup is off', await SPARK.on(), 'false');
    await reload();
    t.equal('...and a reload sends nothing either', kinds(), []);
    t.ok('...with the wallet open again from the key', await js('window.__sparkOpened > 0'));

    // Disconnect, and the way back: there is no backup, and the key makes this wallet.
    const SET = `${DIALOG}?.querySelector('[data-wallet-row="settings"]')`;
    await closeMenu(); await click(`document.querySelector('header [aria-label*="allet"]')`); await waitFor(SET, 8000); await click(SET);
    await waitFor(buttonWith('/^Disconnect$/', DIALOG), 8000); await click(buttonWith('/^Disconnect$/', DIALOG));
    await waitFor(`localStorage.getItem('bmb:spark:opted_out:${user.npub}') === '1'`, 8000); await wait(800);
    if (!(await js(`!!${DIALOG}`))) { await click(`document.querySelector('header [aria-label*="allet"]')`); await wait(800); }
    const PICK = `[...(${DIALOG}?.querySelectorAll('button') ?? [])].find((b) => /spark/i.test(b.textContent))`;
    const RESTORE = buttonWith('/^Restore from Nostr$/', DIALOG);
    if (!(await js(`!!${RESTORE}`))) { await waitFor(PICK, 8000); await click(PICK); await waitFor(RESTORE, 8000); }
    t.ok('disconnected: the form says what Restore opens', await waitFor(`!!${DIALOG}?.querySelector('[data-spark-restore-note]')`, 3000));
    if (SHOTS) await both('google-restore-form', 'The form of an account made here: what Restore opens when Nostr has no backup', '[data-spark-restore-note]');
    await js(`(() => { localStorage.setItem('bmb:spark:backup:${user.npub}', '${'a'.repeat(64)}:${'b'.repeat(64)}'); return 1; })()`);
    const before = await js(`(() => { window.__regions = [...(${DIALOG}?.querySelectorAll('[role=status]') ?? [])]; return window.__sparkOpened ?? 0; })()`); await click(RESTORE);
    t.ok('Restore with no backup on Nostr opens the wallet of the key', await waitFor(`window.__sparkOpened > ${before}`, 15000));
    t.ok('...the window says which wallet it is', await waitFor(`!!${DIALOG}?.querySelector('[data-spark-key-note]')`, 5000));
    t.ok('...in a status region that was there before', await js(`window.__regions.includes(${DIALOG}.querySelector('[data-spark-key-note]').closest('[role=status]'))`));
    if (SHOTS) await both('google-restored', 'After Restore with no backup: the window says that this is the wallet of the key', '[data-spark-key-note]');
    await quiet(3000);
    t.equal('...and nothing goes to Nostr', kinds(), []);
    t.equal('...and an old record of a backup is gone', await js(`localStorage.getItem('bmb:spark:backup:${user.npub}')`), null);
    await click(`${DIALOG}?.querySelector('[aria-label="Close"]')`); await wait(500);
    await openPosting(); forget(); await click(SPARK.row);
    t.ok('the person turns the backup on: it goes out, and no profile does', await sparkSaid('/^Backed up/') && JSON.stringify(kinds()) === JSON.stringify([`30078 ${SPARK_TAG}`]));
    await closeMenu(); await click(`document.querySelector('header [aria-label*="allet"]')`); await waitFor(SET, 8000);
    t.ok('...and the window does not say "No backup was found" any more', !(await js(`!!${DIALOG}?.querySelector('[data-spark-key-note]')`)));

    // The backup is of another wallet now. A load opens the key's wallet first, and then that one,
    // with no disconnect between: what was shown or pressed for the first one counts for nothing.
    const second = newSeed(); const SEEDBOX = `${DIALOG}?.querySelector('textarea[aria-label="Seed phrase"]')`;
    await click(SET); await waitFor(buttonWith('/^Disconnect$/', DIALOG), 8000); await click(buttonWith('/^Disconnect$/', DIALOG));
    await waitFor(`localStorage.getItem('bmb:spark:opted_out:${user.npub}') === '1'`, 8000); await wait(800);
    if (!(await js(`!!${DIALOG}`))) { await click(`document.querySelector('header [aria-label*="allet"]')`); await wait(800); }
    if (!(await js(`!!${SEEDBOX}`))) { await waitFor(PICK, 8000); await click(PICK); await waitFor(SEEDBOX, 8000); }
    await quiet(3000); forget();
    await js(`(() => { const el = ${SEEDBOX}; Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, ${JSON.stringify(second)});
      el.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
    await wait(200); await click(buttonWith('/^Connect$/', DIALOG));
    if (await waitFor(buttonWith('/^Overwrite backup$/'), 15000)) await click(buttonWith('/^Overwrite backup$/'));
    await quiet(5000);
    const theirs = sparkBackup();
    t.equal('another wallet is pasted over it, after the question: its backup goes out', sentBackups().length, 1);
    const has = (...names) => Promise.all(names.map((x) => js(`!!${SPARK.part(x)}`)));
    /** A load that stops between the two wallets, `press` on the screen, and then the second wallet. */
    const swap = async (value, press) => {
      await js(`(() => { localStorage.setItem('e2e:hold2', '1'); localStorage.setItem('bmb:nostr_sync:spark:${user.npub}', '${value}'); return 1; })()`);
      forget(); await go('/listen'); const held = await waitFor('!!window.__sparkGo', 40000); await openPosting(); await wait(500);
      const was = await press(); await js('window.__sparkGo(), 1');
      const both = await waitFor('window.__sparkOpened === 2', 15000); await wait(700);
      return [held, both, was];
    };
    t.equal('SHOW 12 WORDS is open for the key\'s wallet when the other one opens', await swap('1', async () => {
      await click(SPARK.part('show')); await wait(300); return [...(await has('words')), await SPARK.shows(second)];
    }), [true, true, [true, false]]);
    t.equal('...the list closes, and no old result is there', [...(await has('words')), await SPARK.said()], [false, '']);
    await click(SPARK.row); await wait(300);
    t.equal('...a press on the switch: the warning, and no way to turn it off', [await SPARK.on(), await js(`/does not make this wallet/.test(document.querySelector('[data-spark-warning]')?.textContent)`), ...(await has('words', 'off'))], ['true', true, false, false]);
    await click(SPARK.part('show')); await wait(300);
    t.equal('...after a new SHOW: the words of the open wallet, and the way off', [await SPARK.shows(second), ...(await has('off'))], [true, true]);
    t.equal('the warning is open too when the other wallet opens', await swap('1', async () => {
      await click(SPARK.row); await wait(300); await click(SPARK.part('show')); await wait(300); return has('words', 'off');
    }), [true, true, [true, true]]);
    t.equal('...all of it closes, and the switch is still on', [await SPARK.on(), await js(`document.querySelector('[data-spark-warning]')?.textContent`), ...(await has('words', 'off'))], ['true', '', false, false]);
    t.equal('off, and the question of REMOVE is open when the other wallet opens', await swap('0', async () => {
      await click(SPARK.part('show')); await wait(300); await click(SPARK.part('remove')); await wait(300); return has('words', 'remove-yes');
    }), [true, true, [true, true]]);
    t.equal('...the question closes, and REMOVE waits for the words of the open wallet', [...(await has('words', 'remove-yes')), await js(`${SPARK.part('remove')}?.disabled`)], [false, false, true]);
    await quiet(2000);
    t.equal('...nothing was sent, and the backup is as it was', [sentBackups().length, sparkBackup()?.id === theirs.id], [0, true]);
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

  async shotspark() {
    const PANEL = '[data-spark-backup]'; const ROW = '[data-nostr-sync="spark"]';
    // A picture never shows words, also not of a wallet made here: dots of the same length.
    const dots = () => js(`(() => { for (const li of document.querySelectorAll('[data-spark-words] li')) li.lastChild.textContent = '•'.repeat(li.lastChild.textContent.length); return 1; })()`);
    for (const theme of ['dark', 'light']) {
      const sfx = theme === 'light' ? '-light' : '';
      const look = theme === 'light' ? `localStorage.setItem('bmb:theme', 'light');` : '';
      newUser(); await boot({ extra: `${look} localStorage.setItem('e2e:spark', '1');` });
      putBackup(newSeed()); await go('/listen'); await SPARK.opened(); await waitFor(TRIGGER, 20000); await click(TRIGGER);
      await waitFor(`document.querySelector('[data-menu-row="posting"]')`, 5000); await quiet(2500);
      await shoot(`menu-row${sfx}`, 'The row "Nostr settings" of the account menu also says "wallet backup on"', '[data-menu-row="posting"]');
      await openPosting(); await wait(400);
      await shoot(`settings-top${sfx}`, 'The first line: the choices are for this account on this device', '[data-menu-screen=posting] p');
      await shoot(`settings-reset${sfx}`, 'The text under RESET: the backups on Nostr stay as they are', '[data-nostr-reset]');
      await shoot(`spark-on${sfx}`, 'The row "Spark wallet backup" is a switch now, on at first', ROW);
      await click(SPARK.row); await wait(400);
      await shoot(`spark-warning${sfx}`, 'A press on the switch: a warning, SHOW 12 WORDS and KEEP IT ON. The switch is still on', PANEL);
      await click(SPARK.part('show')); await wait(300); await dots();
      await shoot(`spark-words${sfx}`, 'SHOW 12 WORDS pressed (dots in place of the words, for this picture only): now the switch can go off', PANEL);
      await click(SPARK.part('off')); await wait(400);
      await shoot(`spark-off${sfx}`, 'Off: REMOVE BACKUP FROM NOSTR waits until the words were shown', PANEL);
      await click(SPARK.part('show')); await wait(300); await click(SPARK.part('show')); await wait(300);
      await click(SPARK.part('remove')); await wait(400);
      await shoot(`spark-remove${sfx}`, 'REMOVE BACKUP FROM NOSTR asks once more', PANEL);
      await click(SPARK.part('remove-yes')); await sparkSaid('/^Removed/');
      await shoot(`spark-removed${sfx}`, 'The backup is removed: what opens the wallet now', PANEL);
      await click(`document.querySelector('[data-menu-row="nwc-backup"]')`);
      await waitFor(`!!document.querySelector('[data-spark-unbacked="off"]')`, 10000); await wait(800);
      await shoot(`spark-wallet${sfx}`, 'The wallet window says that this wallet has no backup', '[data-spark-unbacked]');
      await click(`[...(${DIALOG}?.querySelectorAll('[data-wallet-row]') ?? [])].find((b) => /Wallet settings/.test(b.textContent))`); await wait(600);
      await shoot(`spark-wallet-settings${sfx}`, 'The same switch in Wallet settings', '[role=dialog] [data-spark-backup]');
      // On, and the backup on Nostr is of another wallet.
      newUser(); await boot({ extra: `${look} localStorage.setItem('e2e:spark', '1');` });
      putBackup(newSeed()); await go('/listen'); await SPARK.opened(); await openPosting(); await quiet(2500);
      await sparkOff(); putBackup(newSeed(), 5); await click(SPARK.row); await sparkSaid('/of another wallet/');
      await shoot(`spark-other${sfx}`, 'On again over the backup of another wallet: nothing is sent, and SHOW 12 WORDS is there', PANEL);
      await click(`document.querySelector('[data-menu-row="nwc-backup"]')`);
      await waitFor(`!!document.querySelector('[data-spark-unbacked="on"]')`, 10000); await wait(800);
      await shoot(`spark-wallet-on${sfx}`, 'The switch is on, and no backup of this wallet is known: the card warns', '[data-spark-unbacked]');
      await click(`${DIALOG}?.querySelector('[data-wallet-row="settings"]')`); await waitFor(buttonWith('/^Disconnect$/', DIALOG), 8000);
      await click(buttonWith('/^Disconnect$/', DIALOG)); await wait(600);
      await shoot(`spark-disconnect${sfx}`, 'Disconnect of a wallet with no known backup asks first', null);
      await click(buttonWith('/^Cancel$/')); await wait(400); await click(`${DIALOG}?.querySelector('[data-wallet-back]')`); await wait(400);
      await click(buttonWith('/^Switch wallet →$/', DIALOG)); await wait(600);
      await shoot(`spark-switch${sfx}`, '"Switch wallet" with a wallet with no known backup asks first', null);
      newUser(); await boot({ extra: `${look} localStorage.setItem('e2e:spark', '1');` });
      await go('/listen'); await openPosting(); await quiet(2500); await click(SPARK.row); await wait(400);
      await shoot(`spark-no-wallet${sfx}`, 'Off with no Spark wallet open on this device', ROW);
      newUser(); await boot({ extra: `${look} localStorage.setItem('e2e:spark', '1');` });
      putBackup(newSeed()); await go('/listen'); await SPARK.opened(); await openPosting(); await quiet(2500);
      await click(`document.querySelector('[data-menu-row="nwc-backup"]')`); await wait(800);
      await click(`${DIALOG}?.querySelector('[data-wallet-row="settings"]')`); await waitFor(buttonWith('/^Disconnect$/', DIALOG), 8000); await wait(400);
      await shoot(`spark-wallet-settings-on${sfx}`, 'Wallet settings with a known backup: the switch is on, and nothing is open under it', '[role=dialog] [data-nostr-sync="spark"]');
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
