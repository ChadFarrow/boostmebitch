// The settings of a site on every device: a phone (390 px) and a computer (1280 px)
// of one person, with one throwaway key behind a NIP-46 signer on this machine
// (docs/nostr.md, "The settings of a site").
//
// Usage:
//   (as alpha is built, so that every switch is on the screen)
//   export NEXT_PUBLIC_ALPHA=1 NEXT_PUBLIC_COMMUNITY_PLAYLISTS=on NEXT_PUBLIC_NOSTR_PLAYLISTS=on
//   npm run build && npm run e2e:server -- start -p 4010 -H 127.0.0.1
//   APP_URL=http://127.0.0.1:4010 npm run e2e:sitesettings
//   ONLY=change,both runs those sections; SHOTS=<dir> also writes the pictures.
//   SITE=www for a build with no stage flag (the main site, and Boost Me Buddy), SITE=beta for one
//   with NEXT_PUBLIC_BETA=1. There `place` and `queue` have no switch, so their sections are alpha's.
//   `firstkey`, `firstext`, `firstremote` and `firstamber` are the first day of a site: devices that never heard of this.
//
// It counts what each device asks of the signer; `day` is a normal day.
// NOT HERE: a real signer app, a real relay, and what a phone does to a page it froze.
import { createRelay } from './local-relay.mjs';
import { checker, exit, launchChrome } from './cdp.mjs';
import { AU, SHOTS, TRIGGER, closeHost, item, makeSigner, openDevice, own, person, runWorlds, show, worldTime } from './two-devices.mjs';
import { finalizeEvent, nip44 } from 'nostr-tools';
import { goSettings, openFineTune, postCell } from './settings-nav.mjs';

const print = (l) => console.log(l);
const browser = await launchChrome({ name: 'sitesettings', args: ['--disable-gpu'], autoplay: true, clock: true });
const SHOW = show(1, 'podcast', 'E2E Settings Show');
const EP = item(SHOW, 1);
const EPS = Array.from({ length: 10 }, (_, i) => item(SHOW, i + 1));
const LIST = 32334; // the queue of "Sync my queue", a switch of its own
const SITE = process.env.SITE ?? 'alpha';
const D = `boostmebitch:settings:${SITE}`; const SHARED = 'boostmebitch:settings';
const dOf = (e) => e.tags.find((x) => x[0] === 'd')?.[1];
const CARD = `document.querySelector('[data-site-settings]')`;
const MEET = `document.querySelector('[data-site-meeting]')`;

/** An extension and Amber, as a page sees them, answered by this run (`device`'s binding). Amber's
 *  answer comes on the clipboard, and the next tap in the page reads it. */
const SIGNERS = `(() => {
  const kind = localStorage.getItem('e2e:signer');
  if (localStorage.getItem('e2e:oldnews')) { localStorage.removeItem('e2e:oldnews'); localStorage.setItem('bmb:whats_new', '2026-12-12-new-tabs'); }
  // The timer of the "What's new" card (1.5 s) ends in the same step as the last look of the question (each 0.4 s).
  if (localStorage.getItem('e2e:sametime')) {
    localStorage.removeItem('e2e:sametime');
    const held = new Map(); const { setTimeout: st, clearTimeout: ct, setInterval: si } = window;
    window.setTimeout = (f, ms, ...a) => { const id = st(ms === 1500 ? () => {} : f, ms, ...a); if (ms === 1500) held.set(id, f); return id; };
    window.clearTimeout = (id) => { held.delete(id); ct(id); };
    window.setInterval = (f, ms, ...a) => { let looks = 0; return si(ms !== 400 ? f : () => { f(); if (++looks === 3) { window.__sametime = held.size; for (const g of held.values()) g(); held.clear(); } }, ms, ...a); };
  }
  const open = new Map(); let n = 0;
  const ask = (type, text) => new Promise((yes) => { const rid = String(++n); open.set(rid, yes); window.e2eSigner(JSON.stringify({ rid, type, text })); });
  window.__e2eAnswer = (rid, out) => { const yes = open.get(rid); open.delete(rid); yes?.(out); };
  if (kind === 'nip07') window.nostr = {
    getPublicKey: () => ask('get_public_key', ''), signEvent: async (e) => JSON.parse(await ask('sign_event', JSON.stringify(e))),
    nip44: { encrypt: (_, x) => ask('nip44_encrypt', x), decrypt: (_, x) => ask('nip44_decrypt', x) },
  };
  if (kind !== 'amber') return;
  let clip = '';
  Object.defineProperty(navigator, 'clipboard', { value: { readText: async () => clip, writeText: async (v) => { clip = v; } } });
  const real = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () {
    if (!this.href.startsWith('intent:')) return real.call(this);
    const data = this.href.slice('intent:'.length, this.href.lastIndexOf('#Intent;')); const cut = data.lastIndexOf('?');
    ask(new URLSearchParams(data.slice(cut + 1)).get('type') ?? '', decodeURIComponent(data.slice(0, cut))).then((v) => { clip = v; document.dispatchEvent(new Event('pointerdown')); });
  };
})();`;

async function world(section) {
  const time = worldTime(); // the two devices share one time, and every wait below is of it
  const { wait, till, now } = time;
  const lines = [];
  const t = checker((l) => lines.push(l));
  const console = { log: (l) => lines.push(l) };
  let arrived = []; let reads = 0; let relayDown = false; let refuseAll = false;
  const relay = createRelay({
    port: 0, log: null,
    onEvent: (e) => { if (e.kind !== 24133) arrived.push(e); },
    refuse: (e) => ((relayDown || refuseAll) && e.kind !== 24133 ? 'error: e2e' : null),
    reqDelay: (fs) => { if (fs.some((f) => f['#d']?.includes(D))) reads += 1; return relayDown && !fs.some((f) => f.kinds?.includes(24133)) ? Infinity : 0; },
  });
  const RELAY = `ws://127.0.0.1:${await relay.ready}`;
  const held = (p, d = D) => [...relay.events.values()].find((e) => e.kind === 30078 && dOf(e) === d && e.pubkey === p.pk);
  const open = (p, e) => { try { return JSON.parse(nip44.v2.decrypt(e.content, own(p))); } catch { return null; } };
  const set = (p) => open(p, held(p))?.set ?? {};
  const val = (p, name) => set(p)[name]?.[0];
  const notes = () => arrived.filter((e) => dOf(e) === D);
  /** What some other device of `p` sent: `{ name: value }`, or a whole text. */
  const plant = (p, values, { d = D, at = now() - 60, ms = time.ms() - 60_000 } = {}) => {
    const body = d === SHARED ? values : typeof values === 'string' ? values : { v: 1, site: SITE, app: 'e2e', set: Object.fromEntries(Object.entries(values).map(([k, v]) => [k, [v, ms]])) };
    const e = finalizeEvent({ kind: 30078, created_at: at, tags: [['d', d]], content: nip44.v2.encrypt(typeof body === 'string' ? body : JSON.stringify(body), own(p)) }, p.sk);
    for (const [id, o] of relay.events) if (dOf(o) === d && o.pubkey === p.pk) relay.events.delete(id);
    relay.events.set(e.id, e);
    return e;
  };

  async function device(name, width) {
    const answer = (path) => ({
      '/api/by-guid': { podcast: SHOW }, '/api/feed': { podcast: SHOW, episodes: EPS }, '/api/episode-by-guid': null, '/api/audio-probe': { status: 206 },
      '/api/value-splits': { splits: [] }, '/api/item-value': { read: true, value: null }, '/api/live-shows': { items: [], unverifiedFeeds: 0, truncated: false },
    }[path]);
    const d = await openDevice(browser, { name, width, time, signerRelay: RELAY, answer });
    const { js, tap, until } = d;
    const row = (id) => `document.querySelector('[data-menu-row="${id}"]')`;
    const press = async (el) => { await js(`${el}?.scrollIntoView({ block: 'center' }); 1`); await tap(el); };
    const button = (label) => `[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === ${JSON.stringify(label)})`;
    const shut = d.close;
    const escape = async () => { for (const type of ['rawKeyDown', 'keyUp']) await d.send('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }); await wait(200); };
    await d.send('Runtime.addBinding', { name: 'e2eSigner' });
    await d.send('Page.addScriptToEvaluateOnNewDocument', { source: SIGNERS });
    d.on(async (m) => {
      if (m.method !== 'Runtime.bindingCalled' || m.params.name !== 'e2eSigner') return;
      const { rid, type, text } = JSON.parse(m.params.payload); const { s, p } = d;
      // "Which account?" opens no box for a site that the extension knows: answered at once, not counted.
      if (type === 'get_public_key') { await js(`window.__e2eAnswer?.(${JSON.stringify(rid)}, '${p.pk}'); 1`).catch(() => {}); return; }
      s.calls.push(type);
      if (s.delay) await time.hold(s.delay);
      let out;
      if (type === 'sign_event') { const e = finalizeEvent(JSON.parse(text), p.sk); s.kinds.push(e.kind); out = JSON.stringify(e); } else out = type === 'nip44_encrypt' ? nip44.v2.encrypt(text, own(p)) : nip44.v2.decrypt(text, own(p));
      await js(`window.__e2eAnswer?.(${JSON.stringify(rid)}, ${JSON.stringify(out)}); 1`).catch(() => {});
    });
    return Object.assign(d, {
      press, button, row, shut, escape,
      /** `self`: this signer was seen to answer by itself. */
      async start(p, { self = true, on = true, extra = {}, path = '/', ...o } = {}) {
        await d.setup(p, { ...o, extra: { [`bmb:nostr_sync:settings:${p.npub}`]: on ? '1' : '0', ...(self ? { [`bmb:site_signer:${p.npub}`]: 'bunker' } : {}), ...extra } });
        await d.open(path);
        await until(`!!${TRIGGER}`, 20000);
      },
      /** A device that was there before this site synced: no switch, no mark of a signer. `whatsNew`:
       *  the "What's new" card was not read yet. */
      async first(p, kind, extra = {}, { whatsNew = false, sameTime = false } = {}) {
        await d.setup(p, { kind, extra });
        await js(`(async () => {
          localStorage.removeItem('bmb:nostr_sync:settings:${p.npub}'); localStorage.setItem('e2e:signer', '${kind}');
          ${whatsNew ? `localStorage.setItem('e2e:oldnews', '1');` : ''}
          ${sameTime ? `localStorage.setItem('e2e:sametime', '1');` : ''}
          ${kind === 'bunker' ? '' : `localStorage.removeItem('bmb:bunker');`}
          if ('${kind}' !== 'local') return 1;
          const wrap = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
          const iv = crypto.getRandomValues(new Uint8Array(12));
          const nsec = { iv, ct: await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, wrap, new TextEncoder().encode('${Buffer.from(p.sk).toString('hex')}')) };
          await new Promise((res, rej) => { const q = indexedDB.open('bmb-keys', 1);
            q.onupgradeneeded = () => q.result.createObjectStore('keys'); q.onerror = () => rej(q.error);
            q.onsuccess = () => { const tx = q.result.transaction('keys', 'readwrite'); tx.objectStore('keys').put(wrap, 'wrap'); tx.objectStore('keys').put(nsec, 'nsec');
              tx.oncomplete = () => { q.result.close(); res(); }; tx.onerror = () => rej(tx.error); }; });
          return 1; })()`);
        await d.open(); await until(`!!${TRIGGER}`, 20000);
      },
      ls: (k) => js(`localStorage.getItem(${JSON.stringify(k)})`),
      rec: async (p = d.p) => JSON.parse((await d.ls(`bmb:site_settings:${p.npub}`)) ?? 'null'),
      joined: (p = d.p) => till(async () => (await d.rec(p))?.joined === true, 20000),
      quiet: (p = d.p) => till(async () => { const r = await d.rec(p); return r?.joined && !r.wait.length; }, 20000),
      /** Back to the page before the settings. */
      close: () => d.leave(),
      /** A press on a row of Settings › General: theme, spam, new-badge. */
      async flip(id) { await goSettings(js, 'general'); await press(row(id)); await wait(150); await d.close(); },
      theme: () => js(`document.documentElement.dataset.theme ?? 'dark'`),
      card: () => js(`${CARD}?.innerText ?? ''`),
      state: () => js(`${CARD}?.getAttribute('data-site-settings') ?? null`),
      // A tap in its first moment answers nothing, as on every sheet that pays.
      meeting: async (ms = 12000) => { const ok = await until(`!!${MEET}`, ms); if (ok) await until(`!!${MEET}?.querySelector('button[aria-disabled="false"]')`, 3000); return ok; },
      asks: () => js(`!!${MEET}`),
      said: async () => `${name}: ${JSON.stringify({ rec: await d.rec(), calls: d.s.calls, card: await d.card(), relay: set(d.p) })}`,
    });
  }
  const phone = await device('phone', 390);
  const mac = await device('mac', 1280);
  /** The first day with a signer of its own: what two devices ask, and when. */
  async function firstDay(kind, what, slow) {
    const me = person(); arrived = [];
    await phone.first(me, kind, { 'bmb:theme': 'light', 'bmb:zap_default': '500', 'bmb:stream_on': '1' });
    await wait(9000); await phone.flip('spam'); await wait(9000); await phone.open(); await wait(6000);
    t.equal(`${what}: two loads and a changed setting, and it is asked nothing`, [phone.s.calls, notes().length, await phone.asks()], [[], 0, false]);
    phone.s.delay = slow; await phone.settings(); await till(phone.state, 30000); // `next dev` draws the card late
    t.equal('...the screen has a button for it', [await phone.state(), await phone.js(`!!${phone.button('SYNC NOW')}`)], ['press', true]);
    await phone.press(phone.button('SYNC NOW'));
    t.ok('...the press sends the settings', await till(() => val(me, 'zap') === 500 && val(me, 'hideSpam') === false, 150_000), await phone.said());
    const first = phone.s.calls.length;
    await mac.first(me, kind, { 'bmb:zap_default': '300', 'bmb:stream_on': '1' });
    await wait(9000);
    t.equal('...the second device asks neither the person nor the signer', [mac.s.calls, await mac.asks(), await mac.ls('bmb:zap_default')], [[], false, '300']);
    mac.s.delay = slow; await mac.settings(); await till(mac.state, 30000); await mac.press(mac.button('SYNC NOW')); await mac.close();
    t.ok('...its press brings the question', await mac.meeting(150_000), await mac.said());
    t.equal('...and nothing about money changed yet', [await mac.ls('bmb:zap_default'), await mac.ls('bmb:stream_rate')], ['300', null]);
    const second = mac.s.calls.length;
    await mac.press(mac.button("Use the other device's settings"));
    t.ok('...the answer does', await till(async () => (await mac.ls('bmb:zap_default')) === '500'), await mac.said());
    await wait(9000);
    console.log(`   ${what}: ${first} requests for the first SYNC NOW, ${second} for the one of the second device, ${mac.s.calls.length - second} for its answer`);
    t.ok('...at most 8, and 7 on the second device before the answer', first <= 8 && second <= 7, `${phone.s.calls} | ${mac.s.calls}`);
  }
  /** Both joined, nothing waiting. */
  async function pair(values = { theme: 'dark' }, p = person()) {
    plant(p, values);
    await phone.start(p); await mac.start(p);
    await phone.quiet(); await mac.quiet();
    await wait(300);
    arrived = []; reads = 0; phone.s.calls.length = 0; mac.s.calls.length = 0;
    return p;
  }
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  const sections = {
    async change() {
      console.log('\nchange: something on the phone, seen on the computer');
      const me = await pair();
      const shared = plant(me, { railPref: 'spark', favPrivacy: 'private' }, { d: SHARED });
      await phone.flip('theme'); await phone.flip('spam');
      t.equal('nothing goes out at once', notes().length, 0);
      t.ok('one note for both changes', await till(() => notes().length === 1, 15000) && val(me, 'theme') === 'light' && val(me, 'hideSpam') === false, await phone.said());
      t.equal('...with two requests', phone.s.calls, ['nip44_encrypt', 'sign_event']);
      const e = held(me);
      t.equal('the open part names the note and nothing else', [e.kind, e.tags], [30078, [['d', D]]]);
      await mac.front();
      t.ok('the computer shows it without a reload', await till(async () => (await mac.theme()) === 'light'), await mac.said());
      t.equal('...and keeps it', [await mac.ls('bmb:theme'), await mac.ls('bmb:spam_fold')], ['light', '1']);
      t.equal('...for one request', mac.s.calls, ['nip44_decrypt']);
      await wait(8000);
      t.equal('then it is quiet: no answer from the computer', [notes().length, phone.s.calls.length, mac.s.calls.length], [1, 2, 1]);
      await mac.settings();
      await openFineTune(mac.js); await mac.press(postCell('boosts', 'Anonymous')); await mac.press(postCell('playlists', 'My feed'));
      t.ok('the choices of "Nostr settings" too', await till(() => val(me, 'postAs') === 'site' && val(me, 'sendPlaylists') === true, 15000), await mac.said());
      await phone.settings(); await phone.front(); await openFineTune(phone.js);
      t.ok('a screen that is open shows them', await till(() => phone.js(`!!${postCell('playlists', 'My feed')}?.querySelector(':checked') && !!${postCell('boosts', 'Anonymous')}?.querySelector(':checked')`), 15000), await phone.said());
      t.equal('the shared note was never touched', held(me, SHARED)?.id, shared.id);
      t.equal('only the note of this site went out', [...new Set(arrived.map(dOf))], [D]);
    },
    async both() {
      console.log('\nboth: two devices at the same moment');
      const me = await pair();
      await Promise.all([(async () => { await phone.flip('theme'); await phone.flip('spam'); })(), (async () => { await mac.flip('new-badge'); await mac.flip('theme'); await mac.flip('theme'); })()]);
      const later = Math.max(...await Promise.all([phone, mac].map(async (d) => (await d.rec()).doc.theme[1])));
      const winner = (await phone.rec()).doc.theme[1] === later ? 'light' : 'dark';
      const want = { theme: winner, hideSpam: false, newCount: false };
      const has = (doc) => same(Object.fromEntries(Object.keys(want).map((k) => [k, doc?.[k]?.[0]])), want);
      t.ok('the note ends with every change, and the later one of the same setting', await till(async () => has(set(me)), 30000), `${JSON.stringify(want)} ${await phone.said()} ${await mac.said()}`);
      await wait(7000); await phone.open(); await mac.open(); await phone.quiet(); await mac.quiet(); await wait(2500);
      t.ok('both devices too', has((await phone.rec()).doc) && has((await mac.rec()).doc), `${await phone.said()} ${await mac.said()}`);
      t.equal('...on the screen', [await phone.theme(), await mac.theme()], [winner, winner]);
      t.ok('with four sends at the most', notes().length <= 4, String(notes().length));
    },
    async there() {
      console.log('\nthere: the first meeting, "use the other device"');
      const me = person(); plant(me, { theme: 'light', zap: 900, speed: 1.5, glow: { a: 1 } });
      await phone.start(me, { extra: { 'bmb:zap_default': '500', 'bmb:boost_default': '300' } });
      t.ok('it asks', await phone.meeting(), await phone.said());
      await wait(400); await phone.shot('meeting');
      const text = await phone.js(`${MEET}.innerText.replace(/\\s+/g, ' ')`);
      t.ok('and names what differs', /Theme Other device light This device dark/.test(text) && /Zap amount Other device 900 sats This device 500 sats/.test(text) && /Speed Other device 1.5× This device 1×/.test(text) && !/Boost amount/.test(text), text);
      t.equal('nothing changed yet', [await phone.theme(), await phone.ls('bmb:zap_default'), notes().length], ['dark', '500', 0]);
      const fit = await phone.js(`[document.documentElement.scrollWidth <= document.documentElement.clientWidth, ...[...${MEET}.querySelectorAll('button')].map((b) => b.getBoundingClientRect().height >= 44)]`);
      t.equal('it fits, with buttons for a thumb', fit, [true, true, true]);
      await phone.press(phone.button("Use the other device's settings"));
      t.ok('the settings are here', await till(async () => (await phone.theme()) === 'light') && (await phone.ls('bmb:zap_default')) === '900' && (await phone.ls('bmb:playback_rate')) === '1.5', await phone.said());
      t.ok('what only this device had goes out, and an unknown field is carried on', await till(() => val(me, 'boost') === 300, 15000) && same(val(me, 'glow'), { a: 1 }) && val(me, 'zap') === 900, await phone.said());
      await phone.open(); await wait(5000);
      t.equal('it does not ask again', await phone.asks(), false);
    },
    async here() {
      console.log('\nhere: the first meeting, "keep this device"');
      const me = person(); plant(me, { theme: 'light', zap: 900 });
      await mac.start(me, { extra: { 'bmb:zap_default': '500' } });
      t.ok('it asks', await mac.meeting(), await mac.said());
      await wait(400); await mac.shot('meeting');
      await mac.press(mac.button("Keep this device's settings"));
      t.ok('its settings go out', await till(() => val(me, 'zap') === 500 && val(me, 'theme') === 'dark', 15000), await mac.said());
      t.equal('nothing changed here', [await mac.theme(), await mac.ls('bmb:zap_default')], ['dark', '500']);
    },
    async closed() {
      console.log('\nclosed: the window is closed, and a device that never changed anything');
      const me = person(); plant(me, { theme: 'light', zap: 900 });
      await phone.start(me, { extra: { 'bmb:zap_default': '500' } });
      await phone.meeting(); await wait(300);
      await phone.escape();
      t.ok('it closes', await till(async () => !(await phone.asks())));
      await phone.front(); await wait(2500);
      t.equal('back in the app: it does not ask again now, and nor is the signer asked', [await phone.asks(), phone.s.calls.length], [false, 0]);
      await phone.flip('spam'); await wait(8000);
      t.equal('nothing changed and nothing went out', [await phone.theme(), await phone.ls('bmb:zap_default'), notes().length], ['dark', '500', 0]);
      await phone.settings();
      t.equal('"Nostr settings" says so', await phone.state(), 'asks');
      await phone.shot('head-asks');
      await phone.press(phone.button('CHOOSE'));
      t.ok('CHOOSE opens it', await phone.meeting(), await phone.said());
      await phone.open();
      t.ok('and so does the next load', await phone.meeting(), await phone.said());
      await mac.start(me);
      t.ok('a device where nothing was changed takes them with no question', await till(async () => (await mac.theme()) === 'light', 15000) && !(await mac.asks()), await mac.said());
      t.equal('...and sends nothing', notes().length, 0);
    },
    async asks() {
      console.log('\nasks: a signer that asks each time');
      const me = person(); plant(me, { theme: 'light', hideSpam: true, place: true });
      await phone.start(me, { self: false }); phone.s.delay = 5300;
      await phone.flip('spam'); await wait(9000);
      t.equal('no request by itself', [phone.s.calls.length, notes().length, await phone.theme()], [0, 0, 'dark']);
      await phone.settings();
      t.equal('the screen has a button', [await phone.state(), await phone.js(`!!${phone.button('SYNC NOW')}`)], ['press', true]);
      await phone.shot('head-press');
      await phone.press(phone.button('SYNC NOW'));
      await phone.close();
      t.ok('one press brings the question', await phone.meeting(75_000), await phone.said());
      await phone.press(phone.button("Use the other device's settings"));
      t.ok('the settings are here', await till(async () => (await phone.theme()) === 'light'), await phone.said());
      const calls = phone.s.calls.length;
      await phone.flip('new-badge'); await phone.flip('spam'); await phone.flip('spam'); await wait(9000);
      t.equal('a change waits, with no request', phone.s.calls.length - calls, 0);
      await phone.settings();
      t.ok('...and is counted', /[12] changes? waits?\./.test(await phone.card()), await phone.card());
      const place = await phone.js(`document.querySelector('[data-now-sync]')?.innerText ?? ''`);
      t.ok('"Keep my place" is off here, and says why', /Your other devices have it on/.test(place) && (await phone.ls(`bmb:now_sync:${me.npub}`)) === null, place);
      phone.s.delay = 0; phone.s.calls.length = 0;
      await phone.press(phone.button('SYNC NOW'));
      t.ok('the next press sends them all', await till(() => val(me, 'newCount') === false, 15000), await phone.said());
      t.equal('...with two requests', phone.s.calls, ['nip44_encrypt', 'sign_event']);
      t.ok('nothing waits', await till(async () => /No change waits/.test(await phone.card())), await phone.card());
    },
    async press() {
      console.log('\npress: the first SYNC NOW finds a signer that answers by itself');
      const me = person(); plant(me, { place: true });
      await mac.start(me, { self: false }); await mac.settings();
      t.equal('before it: no request', mac.s.calls.length, 0);
      await mac.press(mac.button('SYNC NOW'));
      t.ok('from then on it goes by itself', await till(async () => (await mac.state()) === 'self', 15000) && await mac.quiet(), await mac.said());
      t.ok('...and "Keep my place" came on with it', await till(async () => (await mac.ls(`bmb:now_sync:${me.npub}`)) === 'bunker'), await mac.said());
      await wait(400); await mac.shot('head-self');
      await mac.close(); mac.s.calls.length = 0;
      await mac.flip('theme');
      t.ok('a change goes out with no press', await till(() => val(me, 'theme') === 'light', 15000), await mac.said());
    },
    async no() {
      console.log('\nno: a signer that says no, and one that is silent');
      const me = await pair();
      phone.s.mode = 'no'; mac.s.mode = 'silent';
      await phone.flip('theme'); await mac.flip('spam');
      t.ok('it says so', await till(async () => (await phone.ls(`bmb:site_signer:${me.npub}`)) === 'bunker:1', 25000), await phone.said());
      await phone.flip('spam');
      t.ok('two in a row stop it', await till(async () => (await phone.ls(`bmb:site_signer:${me.npub}`)) === 'stopped', 25000), await phone.said());
      const calls = phone.s.calls.length;
      await phone.flip('new-badge'); await wait(8000);
      t.equal('no request after that', phone.s.calls.length, calls);
      await phone.settings();
      t.ok('the changes wait, and the screen says so', /3 changes wait/.test(await phone.card()) && (await phone.state()) === 'stopped', await phone.card());
      await phone.shot('head-stopped');
      t.ok('the silent one counts too', await till(async () => (await mac.ls(`bmb:site_signer:${me.npub}`)) === 'bunker:1', 30000), await mac.said());
      t.equal('nothing went out', notes().length, 0);
      phone.s.mode = 'ok';
      await phone.press(phone.button('SYNC NOW'));
      t.ok('SYNC NOW sends all three when it says yes again', await till(() => val(me, 'theme') === 'light' && val(me, 'hideSpam') === false && val(me, 'newCount') === false, 20000), await phone.said());
    },
    async off() {
      console.log('\noff: the switch off on the phone, and REMOVE FROM NOSTR');
      const me = await pair();
      const shared = plant(me, { favPrivacy: 'private' }, { d: SHARED });
      await phone.settings(); await phone.press(`document.querySelector('[data-nostr-sync="settings"]')`);
      t.equal('the screen says that nothing syncs', await phone.state(), 'off');
      await phone.shot('head-off');
      await phone.close(); reads = 0; phone.s.calls.length = 0;
      await phone.flip('theme'); await wait(8000); await phone.open(); await wait(4000);
      t.equal('no read, no request, no note', [reads, phone.s.calls.length, notes().length], [0, 0, 0]);
      await phone.settings(); await phone.press(phone.row('copies')); await phone.press(phone.button('REMOVE FROM NOSTR'));
      t.ok('it empties the note of this site', await till(() => held(me)?.content === '', 15000), await phone.said());
      t.ok('...and says that the favorites choice stays', /stays on Nostr/.test(await phone.js(`document.querySelector('[data-settings-remove]')?.innerText ?? ''`)));
      t.equal('the shared note stays', held(me, SHARED)?.id, shared.id);
      await mac.open(); await wait(6000);
      t.ok('the computer does not fill it again by itself', held(me)?.content === '', `${await mac.said()} ${await phone.said()} ${JSON.stringify(arrived.map((e) => [dOf(e), e.created_at, open(me, e)]))}`);
      await mac.start(me, { extra: { 'bmb:zap_default': '700' } }); await mac.joined(); await wait(8000);
      t.ok('nor does a device that is new here', held(me)?.content === '' && (await mac.ls('bmb:zap_default')) === '700', await mac.said());
      await phone.press(`document.querySelector('[data-nostr-sync="settings"]')`);
      t.ok('on again: a new copy, with the change that waited', await till(() => val(me, 'theme') === 'light', 15000), await phone.said());
    },
    async accounts() {
      console.log('\naccounts: another account on the same phone, and a sign-out');
      const me = await pair({ theme: 'light', zap: 900 }); const you = person();
      const s = await makeSigner(RELAY, you, time);
      const become = async (p, session) => { await phone.js(`localStorage.setItem('bmb:npub', ${JSON.stringify(p.npub)}); localStorage.setItem('bmb:bunker', ${JSON.stringify(session)}); localStorage.setItem('bmb:nostr_sync:settings:${p.npub}', '1'); localStorage.setItem('bmb:nostr_sync:mutes:${p.npub}', '0'); localStorage.setItem('bmb:site_signer:${p.npub}', 'bunker'); 1`); await phone.open(); await phone.until(`!!${TRIGGER}`, 20000); };
      const mine = phone.s.session; const old = phone.s;
      // My change, seconds before the other person signs in.
      await phone.flip('spam'); phone.p = you; phone.s = s;
      await become(you, s.session); await phone.joined(you); await wait(8000);
      t.equal('nothing of the first account is in the second one\'s note', [arrived.filter((e) => e.pubkey === you.pk && dOf(e) === D).length, (await phone.rec(you)).doc], [0, {}]);
      await phone.flip('new-badge');
      t.ok('its own change goes out, alone', await till(() => val(you, 'newCount') === false, 15000) && same(Object.keys(set(you)), ['newCount']), await phone.said());
      t.equal('the first note did not change', [val(me, 'newCount'), val(me, 'theme')], [undefined, 'light']);
      // Signed out: changes count for nobody.
      await phone.js(`for (const k of ['bmb:npub', 'bmb:bunker', 'bmb:signer']) localStorage.removeItem(k); localStorage.setItem('bmb:theme', 'dark'); 1`);
      arrived = []; await phone.open(); await wait(7000);
      t.equal('signed out: nothing is sent', notes().length, 0);
      await phone.js(`localStorage.setItem('bmb:signer', 'bunker'); 1`);
      phone.p = me; phone.s = old; await become(me, mine);
      t.ok('the first account gets its own settings back', await till(async () => (await phone.theme()) === 'light' && (await phone.ls('bmb:zap_default')) === '900', 15000), await phone.said());
      t.ok('...and its waiting change goes out now', await till(() => val(me, 'hideSpam') === false, 20000) && val(me, 'newCount') === undefined, await phone.said());
    },
    async shared() {
      console.log('\nshared: the favorites choice stays in the shared note, with the wallet that stands there');
      const me = person();
      plant(me, { railPref: 'spark', favPrivacy: 'public' }, { d: SHARED });
      plant(me, { theme: 'light', rail: 'webln' });
      await mac.start(me, { extra: { [`bmb:fav_privacy:${me.npub}`]: 'private', [`bmb:settings_waiting:${me.npub}`]: JSON.stringify({ favPrivacy: { at: now(), was: 'public' }, railPref: { at: now(), was: null } }) } });
      await mac.quiet();
      t.equal('the wallet comes from the note of this site', await mac.ls('bmb:rail_pref'), 'webln');
      const sw = `document.querySelector('[data-nostr-sync="settings"]')`;
      await mac.settings(); await mac.press(sw); await wait(300); await mac.press(sw);
      const now2 = () => open(me, held(me, SHARED));
      t.ok('a favorites choice goes to the shared note', await till(() => now2()?.favPrivacy === 'private', 20000), JSON.stringify(now2()));
      t.equal('...which keeps the wallet of the other sites', now2()?.railPref, 'spark');
      t.equal('...and the note of this site has no favorites choice', Object.keys(set(me)).filter((k) => /fav(?!View)/.test(k)), []);
      t.equal('the wallet here is still this site\'s', await mac.ls('bmb:rail_pref'), 'webln');
    },
    async stream() {
      console.log('\nstream: the amounts sync, on or off does not');
      const me = await pair({ streamRate: 50, streamOn: true });
      t.equal('the amount is here, and streaming is still off', [await phone.ls('bmb:stream_rate'), await phone.ls('bmb:stream_on')], ['50', null]);
      await phone.start(me, { extra: { 'bmb:stream_on': '1', 'bmb:stream_rate': '50', 'bmb:now_playing': JSON.stringify({ episode: EP, podcast: SHOW }), [`bmb:site_settings:${me.npub}`]: JSON.stringify(await phone.rec()) } });
      await phone.quiet(); await wait(2500);
      plant(me, { streamRate: 200, rail: 'spark', theme: 'light' }, { ms: time.ms(), at: now() + 1 });
      await phone.front();
      t.ok('with an item in the engine the theme comes', await till(async () => (await phone.theme()) === 'light', 15000), await phone.said());
      t.equal('...and the amount and the wallet wait', [await phone.ls('bmb:stream_rate'), await phone.ls('bmb:rail_pref')], ['50', null]);
      await phone.open(); await till(async () => (await phone.ls('bmb:stream_rate')) === '200');
      t.equal('the next load has it', [await phone.ls('bmb:stream_rate'), await phone.ls('bmb:rail_pref'), await phone.ls('bmb:stream_on')], ['200', 'spark', '1']);
    },
    async money() {
      console.log('\nmoney: a device that streams meets a note with another amount');
      const me = person(); plant(me, { streamRate: 500, streamUnit: 'track' });
      await mac.start(me, { extra: { 'bmb:stream_on': '1' } });
      t.ok('it asks, also at the default amount', await mac.meeting(), await mac.said());
      t.ok('...and names both', /Streaming, each minute Other device 500 sats This device 10 sats/.test(await mac.js(`${MEET}?.innerText.replace(/\\s+/g, ' ') ?? ''`)));
      await mac.escape(); await mac.open(); await mac.meeting();
      t.equal('closed: it pays what it paid', [await mac.ls('bmb:stream_rate'), await mac.ls('bmb:stream_mode')], [null, null]);
      await mac.press(mac.button("Keep this device's settings"));
      t.ok('kept: its amount goes to the note', await till(() => val(me, 'streamRate') === 10 && val(me, 'streamUnit') === 'rate', 15000), await mac.said());
    },
    async later() {
      console.log('\nlater: a device that streams looked before there was a note with an amount');
      const amount = () => mac.js(`${MEET}?.innerText.replace(/\\s+/g, ' ') ?? ''`);
      const pays = async () => [await mac.ls('bmb:stream_rate'), await mac.ls('bmb:stream_on')];
      const come = async (who, rate, more = {}) => { plant(who, { streamRate: rate, ...more }, { ms: time.ms(), at: now() + 1 }); await mac.front(); };
      let me = person();
      await mac.start(me, { extra: { 'bmb:stream_on': '1', 'bmb:stream_rate': '10' } }); await mac.joined(); await mac.quiet();
      t.equal('it streams at the default, and had nothing to say', [notes().length, (await mac.rec()).doc], [0, {}]);
      await come(me, 500, { theme: 'light' });
      t.ok('an amount from another device: it asks', await mac.meeting() && /This device streams sats/.test(await amount()) && /Other device 500 sats This device 10 sats/.test(await amount()), await mac.said());
      t.equal('...pays what it paid, and the theme came', [await pays(), await mac.theme()], [['10', '1'], 'light']);
      await mac.escape(); await mac.open(); await mac.meeting();
      t.equal('closed: the same at the next load', await pays(), ['10', '1']);
      await mac.press(mac.button("Use the other device's amount"));
      t.ok('the answer: now it pays the other one', await till(async () => (await pays())[0] === '500'), await mac.said());
      await come(me, 200); await till(async () => (await pays())[0] === '200', 15000);
      t.equal('a later change of an agreed amount comes in', [await pays(), await mac.asks()], [['200', '1'], false]);
      me = person();
      await mac.start(me); await mac.joined(); await mac.flip('spam'); await till(() => notes().some((e) => e.pubkey === me.pk), 15000); await wait(5600);
      await mac.js(`localStorage.setItem('bmb:stream_on', '1'); localStorage.setItem('bmb:stream_rate', '10'); 1`); await mac.open();
      await come(me, 500);
      t.ok('streaming went on after the first look: it asks too', await mac.meeting(), await mac.said());
      await mac.press(mac.button("Keep this device's amount"));
      t.ok('...and "keep" sends its own amount', await till(() => val(me, 'streamRate') === 10, 15000), await mac.said());
      t.equal('...which it still pays', await pays(), ['10', '1']);
      me = person(); plant(me, { theme: 'light' });
      await mac.start(me, { extra: { 'bmb:site_owner': person().npub, 'bmb:stream_on': '1', 'bmb:stream_rate': '50' } }); await mac.joined(); await wait(7000);
      t.equal('the amount of the last account here is not sent as this one\'s', [val(me, 'streamRate') ?? null, notes().filter((e) => e.pubkey === me.pk).length], [null, 0]);
      await come(me, 500);
      t.ok('...and one of this account\'s own is asked about', await mac.meeting() && (await pays())[0] === '50', await mac.said());
      me = person();
      await mac.start(me, { extra: { 'bmb:stream_on': '1', 'bmb:stream_rate': '10', 'bmb:now_playing': JSON.stringify({ episode: EP, podcast: SHOW }) } }); await mac.joined(); await wait(5600); // it looks at most each 5 s
      await come(me, 500); await mac.meeting();
      t.ok('an item is open: the window says when the other amount starts', /An item is open here/.test(await amount()), await mac.said());
      await mac.escape(); await mac.open(); await mac.meeting();
      t.ok('...also at the start of the app, where the item comes after the window', await till(async () => /An item is open here/.test(await amount())), await amount());
      await mac.press(mac.button("Use the other device's amount")); await wait(500);
      const waits = `document.querySelector('[data-waits-here]')?.innerText ?? ''`;
      await mac.settings();
      t.equal('...it still pays the old one, and "Nostr settings" says so', [await pays(), /starts when you load the app again/.test(await mac.js(waits))], [['10', '1'], true]);
      await mac.open(); await till(async () => (await pays())[0] === '500'); await mac.settings();
      t.equal('...and the next load pays the new one', [await pays(), await mac.js(waits)], [['500', '1'], '']);
    },
    async waits() {
      console.log('\nwaits: the name and the wallet with an item open, a test that is stopped, and what stays here');
      const waits = () => mac.js(`document.querySelector('[data-waits-here]')?.innerText ?? ''`);
      const open1 = { 'bmb:stream_on': '1', 'bmb:stream_rate': '10', 'bmb:now_playing': JSON.stringify({ episode: EP, podcast: SHOW }) };
      const has = async () => [await mac.ls('bmb:stream_name'), await mac.ls('bmb:rail_pref')];
      const come = async (who, values) => { plant(who, values, { ms: time.ms(), at: now() + 1 }); await wait(5600); await mac.front(); }; // it looks at most each 5 s
      let me = person(); plant(me, { streamName: 'name', rail: 'spark' });
      await mac.start(me, { extra: { ...open1, 'bmb:stream_name': 'anonymous', 'bmb:rail_pref': 'nwc' } }); await mac.meeting();
      t.ok('the window says what starts later', await till(async () => /the other device.s name on streamed sats and wallet for boosts start when you load the app again/.test(await mac.js(`${MEET}?.innerText ?? ''`))), await mac.said());
      await mac.press(mac.button("Use the other device's settings")); await wait(500); await mac.settings();
      t.equal('...nothing changed yet, and "Nostr settings" says it', [await has(), await waits()], [['anonymous', 'nwc'], 'The new name on streamed sats and wallet for boosts start when you load the app again. Until then this device uses the old ones.']);
      await mac.open(); await till(async () => (await has())[1] === 'spark'); await mac.settings();
      t.equal('...the next load has both', [await has(), await waits()], [['name', 'spark'], '']);
      await mac.close(); await come(me, { streamName: 'anonymous', rail: 'webln' });
      t.ok('"Anonymous" comes at once, and the wallet waits', await till(async () => same(await has(), ['anonymous', 'spark']), 15000), await mac.said());

      me = person(); await mac.start(me, { extra: { 'bmb:rail_pref': 'nwc' } }); await mac.joined();
      await mac.js(`document.body.insertAdjacentHTML('beforeend', '<div role="dialog" aria-modal="true" id="e2e-open"></div>'); 1`);
      await come(me, { rail: 'webln', theme: 'light' });
      t.ok('while another window is open the theme comes', await till(async () => (await mac.theme()) === 'light', 15000), await mac.said());
      t.equal('the wallet waits while another window is open', await mac.ls('bmb:rail_pref'), 'nwc');
      await mac.js(`document.querySelector('#e2e-open').remove(); 1`); await wait(5600); await mac.front();
      t.ok('...and comes after it', await till(async () => (await mac.ls('bmb:rail_pref')) === 'webln', 15000), await mac.said());

      me = person(); plant(me, { place: true });
      await mac.start(me, { self: false, extra: { [`bmb:site_signer:${me.npub}`]: 'asks:bunker' } }); await mac.settings(); await mac.press(mac.button('SYNC NOW')); await mac.joined();
      const row = `document.querySelector('[data-now-sync]')`;
      mac.s.delay = 2500; await mac.press(row); await till(() => mac.js(`${row}?.getAttribute('data-now-sync') === 'testing'`), 3000); await mac.press(row); await wait(3500); mac.s.delay = 0;
      t.equal('a signer test that is stopped does not turn "Keep my place" off elsewhere', [(await mac.rec()).doc.place?.[0], (await mac.rec()).wait, val(me, 'place')], [true, [], true]);

      me = person(); const long = 'x'.repeat(120);
      await mac.start(me); await mac.joined(); await mac.js(`localStorage.setItem('bmb:sender_name:${me.npub}', '${long}'); 1`); await mac.open();
      await come(me, { from: 'Bob', theme: 'light' }); await till(async () => (await mac.theme()) === 'light', 15000);
      t.equal('a name that the note cannot hold stays', await mac.ls(`bmb:sender_name:${me.npub}`), long);

      me = person(); plant(me, { zap: 900 });
      await mac.start(me, { extra: { 'bmb:zap_default': '500' } }); await mac.meeting(); await mac.escape();
      await come(me, { zap: 500 });
      t.ok('a newer note ends the difference: nothing to choose', await till(async () => (await mac.rec())?.joined, 15000), await mac.said()); await mac.settings();
      t.equal('...and the box says so', await mac.state(), 'self');

      me = person(); await mac.start(me, { on: false }); await mac.settings(); await mac.press(`document.querySelector('[data-nostr-reset]')`);
      t.ok('RESET TO DEFAULTS turns "My settings" on, and reads at once', await mac.joined(), await mac.said());

      me = person(); await mac.start(me, { extra: { 'bmb:now_playing': open1['bmb:now_playing'] } }); await mac.joined();
      const rate = () => mac.js(`${AU}?.playbackRate`); const control = (l) => mac.press(`[...document.querySelectorAll('button[aria-label="${l}"]')].find((b) => b.offsetParent)`);
      await control('Play'); t.ok('it plays', await till(() => mac.js(`${AU}?.paused === false`), 10000));
      await come(me, { speed: 1.5 }); await till(async () => (await mac.ls('bmb:playback_rate')) === '1.5', 15000);
      const under = await rate(); await control('Pause'); await wait(500); await control('Play'); await wait(500);
      t.equal('a speed starts at the pause, and not under a playing item', [under, await rate()], [1, 1.5]);
    },
    async answer() {
      console.log('\nanswer: a signer that asks each time, and "keep this device"');
      const me = person(); plant(me, { theme: 'light', zap: 900 });
      await phone.start(me, { self: false, extra: { 'bmb:zap_default': '500', [`bmb:site_signer:${me.npub}`]: 'asks:bunker' } });
      await phone.settings(); await phone.press(phone.button('SYNC NOW')); await phone.meeting();
      await phone.press(phone.button("Keep this device's settings"));
      t.ok('the answer goes out with that press', await till(() => val(me, 'zap') === 500 && val(me, 'theme') === 'dark', 15000), await phone.said());
      await phone.close(); refuseAll = true; await phone.flip('theme'); await phone.settings(); await phone.press(phone.button('SYNC NOW'));
      t.ok('no relay takes it: the screen names the relays and not the signer', await till(async () => /Your relays did not take the settings/.test(await phone.card())) && !/signer did not/.test(await phone.card()), await phone.card());
      t.ok('...and the change waits', /1 change waits/.test(await phone.card()), await phone.card());
      const n = phone.s.calls.length; await phone.js(`${phone.button('SYNC NOW')}.focus(); 1`);
      for (const type of ['keyDown', 'keyUp']) await phone.send('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: type === 'keyDown' ? '\r' : undefined });
      t.ok('from the keyboard: the focus stays on the button', await till(() => phone.s.calls.length >= n + 2) && await till(async () => /did not take/.test(await phone.card())) && (await phone.js(`document.activeElement?.textContent.trim()`)) === 'SYNC NOW', await phone.js(`document.activeElement?.outerHTML.slice(0, 200)`));
      refuseAll = false;
    },
    async signin() {
      console.log('\nsignin: out and in again on the same page');
      const me = person(); plant(me, { theme: 'light', postAs: 'site', streamRate: 500 });
      // The browser has an extension too, never tested: nothing may ask it, so only the disk has the settings.
      await phone.send('Page.addScriptToEvaluateOnNewDocument', { source: `window.nostr = { getPublicKey: async () => ${JSON.stringify(me.pk)}, signEvent: () => new Promise(() => {}), nip44: { encrypt: () => new Promise(() => {}), decrypt: () => new Promise(() => {}) } };` });
      await phone.start(me); await phone.quiet(); await wait(300);
      const find = async (el, ms = 10000) => { const ok = await until2(el, ms); if (ok) await phone.tap(el); return ok; };
      const until2 = (el, ms) => phone.until(`!!${el}`, ms);
      await phone.tap(TRIGGER);
      await find(`[...document.querySelectorAll('button')].find((b) => /^sign out$/i.test(b.textContent.trim()))`);
      await till(async () => !(await phone.ls('bmb:npub')));
      await phone.js(`localStorage.setItem('bmb:theme', 'dark'); localStorage.setItem('bmb:share_nostr_as', 'self'); localStorage.setItem('bmb:stream_on', '1'); localStorage.setItem('bmb:stream_rate', '10'); delete document.documentElement.dataset.theme; 1`);
      await find(`[...document.querySelectorAll('button[aria-haspopup="menu"]')].find((b) => /^Sign in/.test(b.textContent.trim()) || /sign in/i.test(b.getAttribute('aria-label') ?? ''))`);
      await find(`[...document.querySelectorAll('[role="menuitem"]')].find((b) => b.textContent.includes('Sign in with Nostr'))`);
      await find(`[...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent.includes('Browser Extension') && !b.disabled)`);
      t.ok('signed in', await till(async () => (await phone.ls('bmb:npub')) === me.npub, 15000), await phone.js(`document.querySelector('[role="dialog"]')?.innerText ?? ''`));
      t.ok('its own settings are back, with no reload', await till(async () => (await phone.theme()) === 'light' && (await phone.ls('bmb:share_nostr_as')) === 'site', 4000), await phone.said());
      t.equal('but the device streams by another amount now: it asks before its own comes back', [await phone.meeting(), await phone.ls('bmb:stream_rate')], [true, '10']);
    },
    async bad() {
      console.log('\nbad: a note with values that no control writes, a silent relay, a newer format');
      const me = person();
      plant(me, { theme: 'blue', speed: 99, zap: 5, from: 'x'.repeat(200), streamRate: 1e9, hideSpam: false, 'speed:-x': 2, volume: 0.1, streamOn: true });
      await phone.start(me); await phone.quiet();
      t.equal('only the good one is taken', [await phone.theme(), await phone.ls('bmb:playback_rate'), await phone.ls('bmb:zap_default'), await phone.ls(`bmb:sender_name:${me.npub}`), await phone.ls('bmb:stream_rate'), await phone.ls('bmb:volume'), await phone.ls('bmb:stream_on'), await phone.ls('bmb:spam_fold')], ['dark', null, null, null, null, null, null, '1']);
      relayDown = true; arrived = [];
      const you = person(); plant(you, { theme: 'light' });
      await mac.start(you, { extra: { 'bmb:zap_default': '500' } }); await mac.flip('spam'); await wait(9000);
      t.equal('a silent relay is not "no settings"', [(await mac.rec())?.joined ?? false, notes().length, await mac.theme()], [false, 0, 'dark']);
      await mac.settings(); t.ok('...and the screen says so', /Not all of your relays answered/.test(await mac.card()), await mac.card());
      relayDown = false;
      const she = person(); plant(she, '{"v":2,"settings":{}}');
      await phone.start(she); await phone.flip('theme'); await wait(9000);
      t.equal('a newer format is left alone', [notes().filter((e) => e.pubkey === she.pk).length, (await phone.rec())?.joined ?? false], [0, false]);
    },
    async day() {
      console.log('\nday: six changes in four sittings, and each device comes to the front ten times');
      const me = await pair();
      const sit = async (d, ...rows) => { const n = notes().length; for (const r of rows) await d.flip(r); await till(() => notes().length > n, 15000); await wait(5600); };
      await sit(phone, 'theme', 'spam'); await sit(mac, 'new-badge'); await sit(phone, 'theme', 'new-badge'); await sit(mac, 'spam');
      const before = [phone.s.calls.length, mac.s.calls.length];
      for (let i = 0; i < 10; i += 1) for (const d of [phone, mac]) { await d.open(); await wait(1200); }
      await phone.quiet(); await mac.quiet();
      const after = phone.s.kinds.length * 2 + mac.s.kinds.length * 2;
      t.equal('four sittings, four notes', notes().length, 4);
      console.log(`   to the signer: ${before[0]} from the phone and ${before[1]} from the computer in the sittings; ${after} of all were for the four notes. In the 20 looks: ${phone.s.calls.length} and ${mac.s.calls.length}`);
      t.ok('the looks: at most one decrypt on each device', phone.s.calls.length <= 1 && mac.s.calls.length <= 1, `${phone.s.calls} ${mac.s.calls}`);
      t.ok('all in all at most 12 requests', before[0] + before[1] + phone.s.calls.length + mac.s.calls.length <= 12, String(before));
      t.equal('both the same', [await phone.theme(), val(me, 'theme')], [await mac.theme(), await mac.theme()]);
    },
    async queue() {
      console.log('\nqueue: "Sync my queue" beside the settings: whose switch it is, and a day with both');
      const me = person(); plant(me, { theme: 'dark' });
      const Q = `document.querySelector('[data-queue-sync]')`;
      const rows = (...ks) => ({ [`bmb:listen_queue:${me.npub}`]: JSON.stringify(ks.map((k) => ({ episode: EPS[k - 1], podcast: SHOW }))) });
      const lists = () => arrived.filter((e) => e.kind === LIST);
      const queue = (d) => d.js(`JSON.parse(localStorage.getItem('bmb:listen_queue:${me.npub}') ?? '[]').map((i) => Number(i.episode.guid.split('-').at(-1)))`);
      const sw = (d) => d.ls(`bmb:queue_sync:${me.npub}`);
      const turnOn = async (d) => { await d.settings(); await d.press(Q); const ok = await till(async () => (await sw(d)) === 'bunker', 25000); await d.close(); return ok; };
      await phone.start(me, { self: false, extra: rows(1, 2, 3, 4, 5, 6, 7) });
      t.ok('the switch comes on by a press on the phone', await turnOn(phone), await phone.said());
      t.equal('...and the test for the queue is no yes for the settings', [await phone.ls(`bmb:site_signer:${me.npub}`), await phone.state(), await phone.settings() && await phone.state()], [null, null, 'press']);
      await phone.start(me, { extra: { ...rows(1, 2, 3, 4, 5, 6, 7), [`bmb:queue_sync:${me.npub}`]: 'bunker' } }); await mac.start(me, { extra: rows(8) });
      await phone.quiet(); await mac.quiet();
      await phone.flip('theme');
      t.ok('a setting of the phone reaches the computer', await till(() => val(me, 'theme') === 'light', 15000) && (await mac.front(), await till(async () => (await mac.theme()) === 'light')), await mac.said());
      t.equal('...the switch of the queue does not, and nothing goes on the list from there', [await sw(mac), await queue(mac), Object.keys(set(me)).filter((n) => /queue/i.test(n))], [null, [8], []]);
      await mac.settings();
      t.ok('its row says so', /Each device needs this switch on/.test(await mac.js(`${Q}?.innerText ?? ''`)), await mac.js(`${Q}?.innerText ?? ''`));
      await mac.close();
      t.ok('it comes on there by a press there', await turnOn(mac), await mac.said());
      t.ok('...and the queue is one', await till(async () => same(await queue(mac), [1, 2, 3, 4, 5, 6, 7, 8]), 20000) && (await phone.front(), await till(async () => same(await queue(phone), [1, 2, 3, 4, 5, 6, 7, 8]), 20000)), `${await queue(phone)} ${await queue(mac)}`);

      // The settings of `day`, and the queue of `day` in e2e:queuesync.
      await phone.open('/listen'); await phone.quiet(); await mac.quiet(); await wait(6000); await mac.hide(true);
      arrived = []; phone.s.calls.length = 0; mac.s.calls.length = 0; phone.s.kinds.length = 0; mac.s.kinds.length = 0;
      let calls = { phone: [], mac: [] };
      const take = (d) => { calls[d.name].push(...d.s.calls); d.s.calls.length = 0; };
      const go = async (d, path) => { take(d); await d.open(path); await d.until(`!!${TRIGGER}`, 20000); };
      const label = (l) => `[...document.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === ${JSON.stringify(l)})`;
      const pressLabel = async (d, l) => { if (!(await d.until(`!!${label(l)}`, 15000))) throw new Error(`no button "${l}"`); await d.press(label(l)); };
      const step = async (f) => { const n = lists().length; await f(); await till(() => lists().length > n, 15000); await wait(300); };
      const look = async () => { await wait(5200); await mac.hide(false); await wait(4000); await mac.hide(true); };
      const sit = async (d, ...ids) => { const n = notes().length; for (const r of ids) await d.flip(r); await till(() => notes().length > n, 15000); await wait(500); };
      await sit(phone, 'theme', 'spam');
      for (const k of [1, 2]) await step(() => pressLabel(phone, `Remove Sync item ${k} from the queue`));
      await look();
      for (const k of [3, 4, 5]) await step(() => pressLabel(phone, `Remove Sync item ${k} from the queue`));
      await sit(phone, 'new-badge');
      for (const k of [9, 10]) await step(async () => { await go(phone, `/?podcast=${SHOW.podcastGuid}`); await pressLabel(phone, `More actions for Sync item ${k}`); await pressLabel(phone, `Add Sync item ${k} to the queue`); await wait(3500); });
      await look();
      await step(async () => { await pressLabel(phone, 'More actions for Sync item 1'); await pressLabel(phone, 'Add Sync item 1 to the queue'); });
      await go(phone, '/listen');
      await step(() => pressLabel(phone, 'Move Sync item 8 up')); await step(() => pressLabel(phone, 'Remove Sync item 7 from the queue'));
      await sit(phone, 'theme');
      await look(); await mac.hide(false); await sit(mac, 'spam', 'new-badge');
      await phone.front(); await wait(6000); await phone.quiet(); await mac.quiet(); take(phone); take(mac);
      const n = { phone: calls.phone.length, mac: calls.mac.length };
      console.log(`   ${lists().length} lists of the queue and ${notes().length} notes of the settings. To the signer: ${n.phone} from the phone and ${n.mac} from the computer, together ${n.phone + n.mac}`);
      t.equal('ten changes of the queue and four sittings of the settings', [lists().length, notes().length], [10, 4]);
      t.equal('both devices hold the same', [await queue(phone), await phone.theme(), await phone.ls('bmb:spam_fold')], [await queue(mac), await mac.theme(), await mac.ls('bmb:spam_fold')]);
      // Two for each of the 14, and a decrypt for each look that finds something new of either.
      t.ok('at most 38 requests in all', n.phone + n.mac <= 38, JSON.stringify(calls));
    },
    // --- the first day of a site: nobody pressed anything, and the switch was never touched ------
    async firstkey() {
      console.log('\nfirstkey: two devices with the key that this app keeps, which asks nobody');
      let me = person();
      const shared = plant(me, { railPref: 'nwc', favPrivacy: 'public' }, { d: SHARED });
      await phone.first(me, 'local', { 'bmb:theme': 'light', 'bmb:zap_default': '500', 'bmb:rail_pref': 'nwc' });
      t.ok('the first device sends its settings by itself', await till(() => val(me, 'theme') === 'light', 20000) && val(me, 'zap') === 500 && val(me, 'rail') === 'nwc', await phone.said());
      t.equal('...one note, no question, and the shared note is as it was', [notes().length, await phone.asks(), held(me, SHARED)?.id], [1, false, shared.id]);
      await mac.first(me, 'local');
      t.ok('a device where nothing was ever changed takes them with no question', await till(async () => (await mac.theme()) === 'light', 20000) && (await mac.ls('bmb:zap_default')) === '500' && !(await mac.asks()), await mac.said());
      await mac.settings(); await till(mac.card, 20000);
      const card = await mac.card();
      t.ok('"Nostr settings" says what it is, and a listener reads no name of a stage', SITE === 'www' ? /The same on every device where you sign in/.test(card) && !/WWW|ALPHA|BETA/.test(card) : card.includes(`use ${SITE.toUpperCase()}`), card);
      t.equal('the switch is on', await mac.js(`document.querySelector('[data-nostr-sync="settings"]')?.getAttribute('aria-checked')`), 'true');
      await mac.js(`${CARD}?.scrollIntoView({ block: 'center' }); 1`); await wait(300); await mac.shot('first-head');

      me = person(); arrived = [];
      await mac.first(me, 'local', { 'bmb:theme': 'light', 'bmb:zap_default': '900', 'bmb:stream_on': '1', 'bmb:stream_rate': '500' });
      t.ok('a device that streams 500 sats a minute sends that amount, and never that it is on', await till(() => val(me, 'streamRate') === 500, 20000) && !Object.keys(set(me)).some((n) => /on$/i.test(n)), await mac.said());
      const mine = { 'bmb:zap_default': '300', 'bmb:stream_on': '1' };
      const money = async () => [await phone.ls('bmb:zap_default'), await phone.ls('bmb:stream_rate'), await phone.ls('bmb:stream_mode'), await phone.ls('bmb:stream_on'), await phone.theme()];
      const before = ['300', null, null, '1', 'dark'];
      await phone.first(me, 'local', mine, { whatsNew: true });
      t.ok('the other one has settings of its own: the "What\'s new" card comes, or the question', await till(() => phone.js(`document.querySelectorAll('[role="dialog"][aria-modal="true"]:not([data-fullscreen-player])').length > 0`), 20000));
      const news = () => phone.js(`!${MEET} && /Your settings on every device/.test(document.querySelector('[role="dialog"][aria-modal="true"]:not([data-fullscreen-player])')?.textContent ?? '')`);
      await wait(2500);
      console.log(`   first on the screen: ${(await news()) ? 'the card' : 'the question'}`);
      t.equal('...one window at a time', await phone.js(`document.querySelectorAll('[role="dialog"][aria-modal="true"]:not([data-fullscreen-player])').length`), 1);
      if (await news()) { await wait(400); await phone.shot('first-news'); await phone.escape(); }
      t.ok('the question opens by itself', await phone.meeting(20000), await phone.said());
      await wait(400); await phone.shot('first-meeting');
      const text = await phone.js(`${MEET}?.innerText.replace(/\\s+/g, ' ') ?? ''`);
      console.log(`   it says: ${text}`);
      t.ok('...with both amounts in it', /Zap amount Other device 900 sats This device 300 sats/.test(text) && /Streaming, each minute Other device 500 sats This device 10 sats/.test(text), text);
      t.ok('...and no name of a stage on the main site', SITE !== 'www' || (/Your settings now sync\./.test(text) && !/WWW/.test(text)), text);
      t.equal('before an answer nothing about money changed', await money(), before);
      await phone.escape(); await wait(3000);
      t.equal('closed with no answer: the same', await money(), before);
      const sent = notes().length;
      await phone.open(); t.ok('the next load asks again', await phone.meeting(20000), await phone.said());
      t.equal('...with the same money, and nothing was sent', [await money(), notes().length], [before, sent]);
      await phone.press(phone.button("Keep this device's settings"));
      t.ok('"Keep": its own amounts go to the note', await till(() => val(me, 'streamRate') === 10 && val(me, 'zap') === 300, 15000), await phone.said());
      t.equal('...and here nothing changed', await money(), before);
      await goSettings(phone.js, 'wallet');
      const amounts = `document.querySelector('[data-stream-syncs]')?.innerText ?? ''`;
      await till(() => phone.js(amounts), 10000);
      t.ok('beside the amounts: what another device does, and no choice that this site does not have', /The amounts, which of the two are on/.test(await phone.js(amounts)) && /“None”/.test(await phone.js(amounts)) === (SITE === 'alpha'), await phone.js(amounts));
      await phone.js(`document.querySelector('[data-stream-syncs]')?.scrollIntoView({ block: 'center' }); 1`); await wait(300); await phone.shot('first-amounts'); await phone.close();
      await mac.front();
      t.ok('the other one, which agreed on no amount but its own, follows that answer', await till(async () => (await mac.ls('bmb:stream_rate')) === '10', 15000), await mac.said());
    },
    async firstboth() {
      console.log('\nfirstboth: the question and the "What\'s new" card in the same moment');
      const me = person(); plant(me, { zap: 900 });
      const open = () => phone.js(`[...document.querySelectorAll('[role="dialog"][aria-modal="true"]:not([data-fullscreen-player])')].map((d) => d.querySelector('[data-site-meeting]') ? 'question' : 'card')`);
      await phone.first(me, 'local', { 'bmb:zap_default': '300' }, { whatsNew: true, sameTime: true });
      await till(async () => (await open()).length > 0, 20000); await wait(600);
      t.ok('both timers ended in one step', await phone.js('window.__sametime > 0'));
      t.equal('one window is open: the question', await open(), ['question']);
      await wait(1500); t.equal('...and the card waits for it', await open(), ['question']);
      await phone.escape();
      t.ok('closed: then the card comes, alone', await till(async () => (await open()).join() === 'card', 5000), (await open()).join());
    },
    // `slow`: a person presses for each request.
    async firstext() {
      console.log('\nfirstext: an extension on both devices');
      await firstDay('nip07', 'an extension that answers by itself', 0);
      await firstDay('nip07', 'an extension that asks each time', 5300);
    },
    async firstremote() {
      console.log('\nfirstremote: a remote signer on both devices');
      await firstDay('bunker', 'a remote signer that answers by itself', 0);
      await firstDay('bunker', 'a remote signer that asks each time', 11000);
    },
    async firstamber() {
      console.log('\nfirstamber: Amber on both devices');
      await firstDay('amber', 'Amber', 3000);
    },
  };
  const from = Date.now();
  const late = new Promise((_, no) => { setTimeout(() => no(new Error(`${section} took more than 170 s`)), 170_000).unref(); });
  try { await Promise.race([sections[section](), late]); } catch (e) { t.ok(`${section} ran to its end`, false, e.stack?.slice(0, 600)); }
  t.equal('no error in a page', [...phone.errors, ...mac.errors], []);
  for (const d of [phone, mac]) t.ok(`${d.name}: nothing but kind 30078 was signed`, !d.s || d.s.kinds.every((k) => k === 30078 || (section === 'queue' && k === LIST)), d.s?.kinds.join());
  relay.kill();
  await Promise.all([phone.shut(), mac.shut()].map((p) => p?.catch?.(() => {})));
  print(`${lines.join('\n')}\n   ${Math.round((Date.now() - from) / 1000)} s`);
  return t.fails;
}

const ALL = ['asks', 'change', 'stream', 'day', 'no', 'accounts', 'closed', 'off', 'both', 'bad', 'there', 'here', 'press', 'shared', 'money', 'later', 'waits', 'answer', 'signin', 'queue', 'firstkey', 'firstboth', 'firstext', 'firstremote', 'firstamber'];
const fails = await runWorlds(SHOTS ? ['there', 'here', 'closed', 'asks', 'press', 'no', 'off'] : ALL, world);
print(fails ? `\n${fails} site settings check(s) FAILED.` : '\nAll site settings checks passed.');
closeHost();
await exit(fails ? 1 : 0);
