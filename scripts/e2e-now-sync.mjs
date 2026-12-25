// "Keep my place on my other devices" (alpha only): two devices of one person, a phone (390 px)
// and a computer (1280 px), with one throwaway key behind a NIP-46 signer on this machine
// (docs/nostr.md, "Now playing on another device").
//
// Usage:
//   NEXT_PUBLIC_ALPHA=1 npm run build && npm run e2e:server -- start -p 4010 -H 127.0.0.1
//   APP_URL=http://127.0.0.1:4010 npm run e2e:nowsync
//   ONLY=pause,back runs those sections, so parts can run beside each other; SHOTS=<dir> also
//   writes the pictures. ONLY=notalpha wants a build WITHOUT the flag.
//
// `sats` has a stand-in wallet that pays nobody.
// It counts what each device asks of the signer: a page that finds nothing new asks nothing.
//
// NOT HERE: what an iPhone does to the page after a pause on its lock screen.
import { createServer } from 'node:http';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRelay } from './local-relay.mjs';
import { MINI_BAR, PICK_WEBLN, SEEN_WHATS_NEW, checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { localAppUrl } from './local-target.mjs';
import { finalizeEvent, generateSecretKey, getPublicKey, nip19, nip44 } from 'nostr-tools';

const APP = localAppUrl('http://127.0.0.1:4010');
await requireApp(`${APP}/privacy`, `Nothing is serving ${APP}.`);
const ONLY = (process.env.ONLY ?? '').split(',').filter(Boolean);
const SHOTS = process.env.SHOTS;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const print = (l) => console.log(l);
const browser = await launchChrome({ name: 'nowsync', args: ['--disable-gpu'], autoplay: true });
const hex = (b) => Buffer.from(b).toString('hex');
const now = () => Math.floor(Date.now() / 1000);
const till = async (f, ms = 12000) => { for (const end = Date.now() + ms; Date.now() < end; await wait(100)) if (await f()) return true; return !!(await f()); };

// --- the audio host: 30 minutes of silence ---------------------------------------------------
const SEC = 1800; const RATE = 8000;
const wav = Buffer.alloc(44 + RATE * SEC, 128);
wav.write('RIFF', 0); wav.writeUInt32LE(36 + RATE * SEC, 4); wav.write('WAVEfmt ', 8);
wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(RATE, 24);
wav.writeUInt32LE(RATE, 28); wav.writeUInt16LE(1, 32); wav.writeUInt16LE(8, 34); wav.write('data', 36); wav.writeUInt32LE(RATE * SEC, 40);
const host = createServer((req, res) => {
  const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? '');
  const from = m ? Number(m[1]) : 0; const to = m?.[2] ? Math.min(Number(m[2]), wav.length - 1) : wav.length - 1;
  res.writeHead(m ? 206 : 200, { 'content-type': 'audio/wav', 'accept-ranges': 'bytes', 'access-control-allow-origin': '*', 'content-length': to - from + 1, ...(m ? { 'content-range': `bytes ${from}-${to}/${wav.length}` } : {}) });
  res.end(wav.subarray(from, to + 1));
});
await new Promise((r) => host.listen(0, '127.0.0.1', r));
const HOST = `http://127.0.0.1:${host.address().port}`;

// --- the shows -------------------------------------------------------------------------------
const show = (n, medium, title) => ({ id: 900940 + n, podcastGuid: `bada5400-0000-4000-8000-00000000000${n}`, title, author: 'e2e', medium, url: `https://feeds.example.invalid/n${n}.xml` });
const SHOW = show(1, 'podcast', 'E2E Sync Show');
const ALBUM = show(2, 'music', 'E2E Sync Album');
const LIVE = show(4, 'podcast', 'E2E Live Show');
const LOST = show(3, 'podcast', 'E2E Lost Show');
/** The payee of item `k`: a node that no wallet here can reach. */
const payee = (k) => `02${String(k).padStart(64, '0')}`;
const item = (s, k) => ({
  id: 99600 + k, guid: `sync-item-${k}`, podcastGuid: s.podcastGuid, feedId: s.id, title: `Sync item ${k}`, episode: k + 1,
  duration: SEC, enclosureUrl: `${HOST}/a.wav?k=${k}`, enclosureType: 'audio/wav',
  value: { type: 'lightning', method: 'keysend', recipients: [{ name: `Host ${k}`, type: 'node', address: payee(k), split: 100 }] },
});
const FEEDS = [{ show: SHOW, rows: [0, 1, 2].map((k) => item(SHOW, k)) }, { show: ALBUM, rows: [10, 11, 12].map((k) => item(ALBUM, k)) },
  { show: LIVE, rows: [{ ...item(LIVE, 20), liveStatus: 'live', duration: 0 }] }];

// --- one section: its own relay, and two devices with a storage of their own ------------------
const D = 'boostmebitch:now-playing';
const isNote = (e) => e.kind === 30078 && e.tags.some((x) => x[0] === 'd' && x[1] === D);
const person = () => { const sk = generateSecretKey(); const pk = getPublicKey(sk); return { sk, pk, npub: nip19.npubEncode(pk) }; };
const own = (p) => nip44.v2.utils.getConversationKey(p.sk, p.pk);
const read = (p, e) => JSON.parse(nip44.v2.decrypt(e.content, own(p)));
const BAR = `(document.querySelector('${MINI_BAR}')?.innerText ?? '')`;
const AU = `document.querySelector('${MINI_BAR} audio')`;
const TRIGGER = `document.querySelector('header button[aria-haspopup="menu"][aria-label^="Account:"]')`;
const ROW = `document.querySelector('[data-now-sync]')`;
/** Two devices beside other sections in one browser. Lines are printed at its end, together. */
async function world(section) {
  const lines = [];
  const t = checker((l) => lines.push(l));
  const console = { log: (l) => lines.push(l) };
  let arrived = []; let reads = 0; let relayDown = false;
  const relay = createRelay({
    port: 0, log: null,
    onEvent: (e) => { if (isNote(e)) arrived.push(e); },
    refuse: (e) => (relayDown && e.kind !== 24133 ? 'error: e2e' : null),
    reqDelay: (fs) => { if (fs.some((f) => f['#d']?.includes(D))) reads += 1; return relayDown && !fs.some((f) => f.kinds?.includes(24133)) ? Infinity : 0; },
  });
  const RELAY = `ws://127.0.0.1:${await relay.ready}`;
  /** What some other device of `p` sent. */
  const plant = (p, k, sec, at, x = {}) => {
    const s = k >= 10 ? ALBUM : SHOW;
    const e = finalizeEvent({ kind: 30078, created_at: at, tags: [['d', D]], content: nip44.v2.encrypt(JSON.stringify({ v: 1, feed: s.podcastGuid, item: `sync-item-${k}`, t: sec, d: SEC, at, app: 'e2e', ...x }), own(p)) }, p.sk);
    for (const [id, o] of relay.events) if (isNote(o) && o.pubkey === p.pk) relay.events.delete(id);
    relay.events.set(e.id, e);
    return e;
  };

  /** A NIP-46 signer for one device. `mode`: ok, no, silent, dead (no ping either), pending. */
  async function signer(p) {
    const sk = generateSecretKey(); const pk = getPublicKey(sk);
    const clientSk = generateSecretKey(); const client = getPublicKey(clientSk);
    const rpc = nip44.v2.utils.getConversationKey(sk, client);
    const s = { mode: 'ok', delay: 0, calls: [], kinds: [], session: JSON.stringify({ uri: `bunker://${pk}?relay=${RELAY}`, clientSk: hex(clientSk) }) };
    const ws = new WebSocket(RELAY);
    await new Promise((r) => ws.addEventListener('open', r));
    ws.send(JSON.stringify(['REQ', 'b', { kinds: [24133], '#p': [pk] }]));
    ws.addEventListener('message', async (m) => {
      const msg = JSON.parse(m.data);
      if (msg[0] !== 'EVENT') return;
      let q; try { q = JSON.parse(nip44.v2.decrypt(msg[2].content, rpc)); } catch { return; }
      const work = /^(sign_event|nip44_)/.test(q.method);
      if (work) s.calls.push(q.method);
      if (s.mode === 'dead' || (work && s.mode === 'silent')) return;
      const a = { id: q.id };
      if (work && s.mode === 'no') a.error = 'user rejected';
      else if (work && s.mode === 'pending') a.error = 'permission denied';
      else if (q.method === 'sign_event') { const e = finalizeEvent(JSON.parse(q.params[0]), p.sk); s.kinds.push(e.kind); a.result = JSON.stringify(e); }
      else if (q.method === 'connect') a.result = 'ack';
      else if (q.method === 'get_public_key') a.result = p.pk;
      else if (q.method === 'ping') a.result = 'pong';
      else if (q.method === 'nip44_encrypt') a.result = nip44.v2.encrypt(q.params[1], own(p));
      else if (q.method === 'nip44_decrypt') a.result = nip44.v2.decrypt(q.params[1], own(p));
      else a.error = `unsupported: ${q.method}`;
      if (work && s.delay) await wait(s.delay);
      ws.send(JSON.stringify(['EVENT', finalizeEvent({ kind: 24133, created_at: now(), tags: [['p', client]], content: nip44.v2.encrypt(JSON.stringify(a), rpc) }, sk)]));
    });
    return s;
  }

  async function device(name, width) {
    const space = await browser.openSpace();
    const page = await space.openTab();
    const { send, js, until, on, tap } = page;
    const d = { name, js, until, tap, errors: [], feedAsked: [], legs: [], close: () => space.close() };
    on(async (m) => {
      if (m.method === 'Runtime.exceptionThrown') { d.errors.push((m.params.exceptionDetails?.exception?.description ?? '').slice(0, 300)); return; }
      if (m.method === 'Runtime.bindingCalled' && m.params.name === '__leg') { d.legs.push(JSON.parse(m.params.payload)); return; }
      if (m.method !== 'Fetch.requestPaused') return;
      const { requestId, request } = m.params;
      const u = new URL(request.url); const q = [...u.searchParams.values()];
      const of = FEEDS.find((f) => q.includes(f.show.podcastGuid) || q.includes(String(f.show.id)));
      const answers = {
        '/api/by-guid': of ? { podcast: of.show } : null, '/api/feed': of ? { podcast: of.show, episodes: of.rows } : null,
        '/api/audio-probe': { status: 206 }, '/api/value-splits': { splits: [] }, '/api/item-value': { read: true, value: FEEDS.flatMap((f) => f.rows).find((e) => q.includes(e.guid) || q.includes(String(e.id)))?.value ?? null },
        '/api/live-shows': { items: [], unverifiedFeeds: 0, truncated: false },
      };
      if (/^\/api\/(by-guid|feed)$/.test(u.pathname)) d.feedAsked.push(u.pathname);
      const a = u.pathname in answers ? answers[u.pathname] : {};
      const code = /^\/api\/(nostr|lightning)\//.test(u.pathname) ? 503 : a === null ? 404 : 200;
      await send('Fetch.fulfillRequest', { requestId, responseCode: code, responseHeaders: [{ name: 'content-type', value: 'application/json' }], body: Buffer.from(JSON.stringify(a ?? { error: 'not found' })).toString('base64') }).catch(() => {});
    });
    await send('Page.addScriptToEvaluateOnNewDocument', { source: `${SEEN_WHATS_NEW}
      window.__played = 0; window.__bars = [];
      // A wallet that pays nobody, on a page whose section asks for one.
      if (localStorage.getItem('e2e:wallet')) {
        ${PICK_WEBLN}
        window.webln = { enabled: true, enable: async () => {}, getInfo: async () => ({ node: { alias: 'e2e', pubkey: '${payee(99)}' }, methods: ['keysend', 'getBalance'] }), getBalance: async () => ({ balance: 1000000, currency: 'sats' }),
          sendPayment: async () => { throw new Error('e2e'); }, keysend: async (a) => { window.__leg(JSON.stringify({ to: a.destination, sats: Number(a.amount) })); return { preimage: '00'.repeat(32) }; } };
      }
      { const { play } = HTMLMediaElement.prototype; HTMLMediaElement.prototype.play = function () { window.__played += 1; return play.call(this); }; }
      setInterval(() => { const m = /Sync item \\d+/.exec(${BAR})?.[0]; if (m && window.__bars.at(-1) !== m) window.__bars.push(m); }, 20);` });
    await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/*', requestStage: 'Request' }] });
    await send('Runtime.addBinding', { name: '__leg' }); await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
    await send('Emulation.setDeviceMetricsOverride', { width, height: width < 500 ? 844 : 800, deviceScaleFactor: 1, mobile: width < 500 });

    Object.assign(d, {
      /** A device that `p` is signed in on. */
      async setup(p, { on: syncOn = true, kind = 'bunker', extra = {} } = {}) {
        d.p = p; d.s = await signer(p); d.errors.length = 0;
        await send('Page.navigate', { url: `${APP}/llms.txt` });
        await until(`location.pathname === '/llms.txt' && document.readyState === 'complete'`);
        const set = {
          'bmb:relays': JSON.stringify([RELAY]), 'bmb:npub': p.npub, 'bmb:signer': kind, 'bmb:bunker': d.s.session,
          ...(syncOn ? { [`bmb:now_sync:${p.npub}`]: kind } : {}), [`bmb:nostr_sync:settings:${p.npub}`]: '0', [`bmb:nostr_sync:mutes:${p.npub}`]: '0', ...extra,
        };
        await js(`(async () => { localStorage.clear(); sessionStorage.clear();
          await new Promise((r) => { const q = indexedDB.deleteDatabase('bmb-keys'); q.onsuccess = q.onerror = q.onblocked = () => r(); });
          for (const [k, v] of Object.entries(${JSON.stringify(set)})) localStorage.setItem(k, v); return 1; })()`);
        return d;
      },
      async open(path = '/') { if (d.s) d.s.calls.length = 0; await send('Page.navigate', { url: `${APP}${path}` }); await until(`document.readyState === 'complete' && location.pathname !== '/llms.txt'`, 20000); },
      k: () => js(`Number((/Sync item (\\d+)/.exec(${BAR}) ?? [])[1] ?? -1)`),
      /** The place the bar says, in seconds. */
      place: async () => ((await js(BAR)).match(/\b\d+(?::\d\d){1,2}\b/)?.[0] ?? '-1').split(':').reduce((a, n) => a * 60 + Number(n), 0),
      playing: () => js(`${AU} ? !${AU}.paused : false`),
      heard: () => js(`JSON.parse(localStorage.getItem('bmb:heard') ?? 'null')`),
      state: () => js(`localStorage.getItem('bmb:now_sync:${d.p.npub}')`),
      press: (re) => tap(`[...document.querySelectorAll('${MINI_BAR} button')].find((b) => ${re}.test(b.getAttribute('aria-label') ?? ''))`),
      async play(k, sec) {
        const s = k >= 10 ? ALBUM : SHOW;
        await d.open(`/?podcast=${s.podcastGuid}`);
        await until(`document.body.textContent.includes('Sync item ${k}')`, 20000); await wait(500);
        await tap(`(() => { const li = [...document.querySelectorAll('ul > li')].find((x) => /Sync item ${k}(\\D|$)/.test(x.textContent));
          return li?.querySelector('button[data-row-play], button[aria-label^="Play "], button[aria-label^="Resume "]') ?? li; })()`);
        await until(`(() => { const a = ${AU}; return !!a && !a.paused && a.currentTime > 0.3; })()`, 15000);
        if (sec) await d.seek(sec);
      },
      async seek(sec) {
        await js(`(() => { const i = document.querySelector('${MINI_BAR} input[type="range"]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${sec}); i.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
        await until(`Math.abs(${AU}.currentTime - ${sec}) < 4`, 8000);
      },
      /** Real listening, long enough to count. */
      listen: (ms = 7000) => wait(ms),
      pause: () => d.press('/^Pause$/'),
      hide: (hidden) => js(`(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => '${hidden ? 'hidden' : 'visible'}' }); Object.defineProperty(document, 'hidden', { configurable: true, get: () => ${hidden} }); document.dispatchEvent(new Event('visibilitychange')); return 1; })()`),
      /** The app was behind another one, and comes back. */
      async front() { await d.hide(true); await wait(5200); d.s.calls.length = 0; await d.hide(false); },
      async shot(file) { if (!SHOTS) return; await send('Page.bringToFront'); writeFileSync(`${SHOTS}/${file}-${width}.png`, Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).result?.data ?? '', 'base64')); },
      async settings() {
        await tap(TRIGGER);
        await until(`!!document.querySelector('[data-menu-row="posting"]')`, 8000);
        await tap(`document.querySelector('[data-menu-row="posting"]')`);
        return until(`!!document.querySelector('[data-menu-screen="posting"]')`, 5000);
      },
      row: () => js(`${ROW}?.getAttribute('data-now-sync') ?? null`),
      rowText: () => js(`${ROW}?.textContent ?? ''`),
      async pressRow() { await js(`${ROW}.scrollIntoView({ block: 'center' })`); await tap(ROW); },
      log: () => js(`(JSON.stringify({ heard: localStorage.getItem('bmb:heard'), sync: localStorage.getItem('bmb:now_sync:${d.p?.npub}'), bar: ${BAR}.slice(0, 120) }))`),
    });
    return d;
  }
  const phone = await device('phone', 390);
  const mac = await device('mac', 1280);
  const near = (a, b, by = 3) => Math.abs(a - b) <= by;

  const sections = {
    async pause() {
      console.log('\npause: you pause on the phone, and open the site on the computer');
      const me = person(); await phone.setup(me); await mac.setup(me);
      arrived = []; await phone.play(1, 700);
      t.ok('while it plays a note goes out too, with no pause', await till(() => arrived.length > 0, 25000), await phone.log());
      t.equal('...with two requests: encrypt, sign', phone.s.calls, ['nip44_encrypt', 'sign_event']);
      await phone.seek(900); await phone.listen(3000); arrived = [];
      await phone.pause();
      t.ok('the pause sends a note', await till(() => arrived.length > 0), await phone.log());
      await wait(500);
      const e = arrived.at(-1); const v = read(me, e);
      t.equal('it names the item, by its two guids', [v.feed, v.item], [SHOW.podcastGuid, 'sync-item-1']);
      t.equal('it holds these fields and no others', Object.keys(v).sort(), ['app', 'at', 'd', 'feed', 'item', 't', 'v']);
      t.ok('nothing in the open names it', !/sync-item|bada5400/.test(JSON.stringify({ ...e, content: '' })) && e.tags.length === 1, JSON.stringify(e.tags));
      t.equal('its date is the time of the listening', e.created_at, v.at);
      const held = v.t;
      await mac.open();
      t.ok('the computer shows the same episode', await till(async () => (await mac.k()) === 1), await mac.log());
      t.ok('...at the same place', await till(async () => near(await mac.place(), held)), `${held} / ${await mac.place()}`);
      await wait(1500);
      t.equal('...paused, and nothing asked for sound', [await mac.playing(), await mac.js('window.__played')], [false, 0]);
      t.equal('one request to the signer: open the note', mac.s.calls, ['nip44_decrypt']);
      const before = arrived.length;
      await mac.shot('player-after');
      await mac.open(); await till(async () => (await mac.k()) === 1); await wait(3000);
      t.equal('a reload: the same item from the first moment, and no request', [await mac.js('window.__bars.join()'), mac.s.calls.length], ['Sync item 1', 0]);
      t.equal('opening and taking over wrote nothing', arrived.length, before);
      await mac.press('/^Play$/');
      t.ok('press play: it goes on from there', await mac.until(`!${AU}.paused && ${AU}.currentTime > ${held - 2} && ${AU}.currentTime < ${held + 20}`, 12000), await mac.log());
      t.ok('...with the file of the feed', await mac.js(`${AU}.currentSrc.startsWith('${HOST}')`));
    },
    async back() {
      console.log('\nback: you go on at the computer, and bring the phone to the front');
      const me = person(); await phone.setup(me); await mac.setup(me);
      await phone.play(1, 900); await phone.listen(); await phone.pause(); await till(() => arrived.some((e) => e.pubkey === me.pk));
      await mac.open(); await till(async () => (await mac.k()) === 1);
      await mac.press('/^Play$/'); await mac.until(`!${AU}.paused && ${AU}.currentTime > 890`, 12000);
      await mac.seek(300); await mac.listen(); arrived = []; await mac.pause(); await till(() => arrived.length > 0);
      await phone.front();
      t.ok('the later listening wins, also at an EARLIER place', await till(async () => near(await phone.place(), 307, 6)), `${await phone.place()} ${await phone.log()}`);
      t.equal('the phone stays silent', await phone.playing(), false);
      await phone.press('/^Play$/');
      t.ok('and plays from there', await phone.until(`!${AU}.paused && ${AU}.currentTime > 298 && ${AU}.currentTime < 325`, 12000), String(await phone.js(`${AU}.currentTime`)));
      await phone.pause(); await wait(2500);
      // Another item, from the computer.
      await mac.play(2, 500); await mac.listen(); arrived = []; await mac.pause(); await till(() => arrived.length > 0);
      await phone.front();
      t.ok('another item: the phone takes it, at its place', await till(async () => (await phone.k()) === 2 && near(await phone.place(), 507, 6)), await phone.log());
      t.ok('...and keeps its own place in the old one', near(await phone.js(`Object.entries(JSON.parse(localStorage.getItem('bmb:resume'))).find(([k]) => k.endsWith('sync-item-1'))?.[1].t ?? -1`), 310, 20));
      await phone.shot('player-after');
      // The full-screen player is the player, not a window over it.
      await phone.js(`document.querySelector('${MINI_BAR}').click(); 1`);
      t.ok('the full-screen player opens', await phone.until(`document.querySelector('[data-fullscreen-player]')?.getAttribute('role') === 'dialog'`, 5000));
      await mac.play(1, 800); await mac.listen(); arrived = []; await mac.pause(); await till(() => arrived.length > 0);
      await phone.front();
      t.ok('with the full-screen player open: the phone takes the item too', await till(async () => (await phone.k()) === 1 && near(await phone.place(), 807, 6)), await phone.log());
      // A move of the playhead after the app came to the front is the person's own.
      plant(me, 1, 400, now() + 5); phone.s.delay = 2500; await phone.front(); await wait(900);
      await phone.seek(1200); await wait(4500); phone.s.delay = 0;
      t.ok('a move of the playhead during the read stays', near(await phone.place(), 1200, 3), String(await phone.place()));
      await phone.front(); await till(async () => near(await phone.place(), 400, 3));
      await phone.front(); await wait(3000);
      t.equal('to the front again with nothing new: no request', phone.s.calls, []);
    },
    async playing() {
      console.log('\nplaying: the phone plays while the computer writes');
      const me = person(); await phone.setup(me); await mac.setup(me);
      await phone.play(1, 700); await phone.listen(3000);
      plant(me, 2, 50, now() + 60);
      await phone.front(); await wait(4000);
      t.equal('nothing moves on the phone', [await phone.k(), await phone.playing(), near(await phone.place(), 715, 15)], [1, true, true]);
      await phone.play(0); // and a press right after the start wins over a slow relay
      await phone.setup(me); plant(me, 2, 50, now()); phone.s.delay = 2500;
      await phone.play(0, 400); await wait(4000);
      t.equal('what the person starts meanwhile stays', [await phone.k(), await phone.playing()], [0, true]);
    },
    async no() {
      console.log('\nno: the signer says no, then does not answer, then is out of reach');
      const me = person(); await phone.setup(me);
      phone.s.mode = 'no';
      await phone.play(1, 700); await phone.listen(); await phone.pause();
      await till(async () => (await phone.state()) !== 'bunker', 20000); // the app holds an error 5 s
      t.equal('one no: one request, and one strike', [phone.s.calls.length, await phone.state()], [1, 'bunker:1']);
      t.ok('no window asks for an approval', !(await phone.js(`/approv/i.test(document.body.innerText)`)));
      phone.s.mode = 'silent';
      await phone.front();
      t.ok('two in a row: it stops', await till(async () => (await phone.state()) === 'stopped', 30000), String(await phone.state()));
      phone.s.mode = 'ok'; await phone.front(); await wait(3000);
      t.equal('...and asks nothing more', phone.s.calls, []);
      await phone.settings();
      t.ok('the row says why', /no longer answers by itself/.test(await phone.rowText()), await phone.rowText());
      await phone.shot('switch-stopped');
      const you = person(); await mac.setup(you); mac.s.mode = 'pending';
      await mac.play(1, 700); await mac.listen(); await mac.pause(); await wait(14000);
      t.equal('a signer that waits for its person gets ONE request, not one every few seconds', mac.s.calls.length, 1);
      t.equal('the player goes on as before', [await mac.k(), await mac.playing()], [1, false]);
    },
    async dead() {
      console.log('\ndead: the signer is out of reach');
      const me = person(); await phone.setup(me);
      await phone.play(1, 700); await phone.listen(); phone.s.mode = 'dead'; await phone.pause(); await wait(24000);
      t.equal('a signer that is not there is no strike', await phone.state(), 'bunker');
      phone.s.mode = 'ok'; arrived = []; await phone.front();
      t.ok('and the place goes out when it is back', await till(() => arrived.length > 0, 40000), await phone.log());
    },
    async gone() {
      console.log('\ngone: the signer is out of reach before the page loads');
      const me = person(); await phone.setup(me); phone.s.mode = 'dead';
      await phone.play(1, 700);
      for (let n = 0; n < 2; n++) { if (n) { await phone.press('/^Play$/'); await phone.until(`!${AU}.paused`, 9000); } await phone.listen(); await phone.pause(); await wait(8000); }
      await wait(16000);
      t.equal('two pauses, and no strike', await phone.state(), 'bunker');
    },
    async offline() {
      console.log('\noffline: no relay answers, then they do');
      const me = person(); await phone.setup(me); await mac.setup(me);
      await phone.play(1, 700); relayDown = true; await phone.listen(); arrived = []; await phone.pause(); await wait(9000);
      t.equal('nothing went out, and no strike', [arrived.length, await phone.state()], [0, 'bunker']);
      await mac.open(); await wait(9000);
      t.equal('no answer is not "nothing there": the computer asks the signer nothing', mac.s.calls, []);
      relayDown = false; await phone.front();
      t.ok('back in front, the place goes out', await till(() => arrived.length > 0, 20000), await phone.log());
      t.ok('...with the time of the listening, not of the send', now() - arrived.at(-1).created_at > 9, String(now() - arrived.at(-1).created_at));
      // The phone listened offline, but the computer listened after that.
      relayDown = true; await phone.press('/^Play$/'); await phone.until(`!${AU}.paused`, 9000); await phone.listen(); await phone.pause(); await wait(1500);
      relayDown = false; plant(me, 2, 640, now()); arrived = [];
      await phone.front();
      t.ok('the newer listening wins', await till(async () => (await phone.k()) === 2 && near(await phone.place(), 640), 20000), await phone.log());
      t.equal('...and the older place is not sent over it', arrived.length, 0);
    },
    async off() {
      console.log('\noff: the switch is off on one device');
      const me = person(); await phone.setup(me, { on: false }); await mac.setup(me);
      plant(me, 2, 640, now()); reads = 0; arrived = [];
      await phone.play(1, 700); await phone.listen(); await phone.pause(); await phone.front(); await wait(3000);
      t.equal('off: no read, no request, no note', [reads, phone.s.calls.length, arrived.length, await phone.k()], [0, 0, 0, 1]);
      await phone.settings();
      t.equal('the row is there, off', [await phone.row(), await phone.js(`${ROW}.getAttribute('aria-checked')`)], ['off', 'false']);
      await phone.js(`${ROW}.scrollIntoView({ block: 'center' })`); await phone.shot('switch-off');
      phone.s.mode = 'no'; await phone.pressRow();
      t.ok('a signer that says no: it stays off', await till(async () => (await phone.row()) === 'no'), String(await phone.row()));
      phone.s.mode = 'ok'; phone.s.delay = 6000; await phone.pressRow(); await wait(600);
      t.equal('it says that it tests', await phone.row(), 'testing');
      phone.s.delay = 0; await phone.pressRow(); await wait(500);
      t.equal('a press stops the test', [await phone.row(), await phone.state()], ['off', null]);
      await wait(6500); phone.s.calls.length = 0; arrived = []; await phone.pressRow();
      t.ok('a signer that answers by itself: on', await till(async () => (await phone.row()) === 'on'), await phone.rowText());
      t.equal('the test is three requests, two times', phone.s.calls.slice(0, 6), ['nip44_encrypt', 'nip44_decrypt', 'sign_event', 'nip44_encrypt', 'nip44_decrypt', 'sign_event']);
      await phone.shot('switch-on');
      t.ok('and the listening from before goes out', await till(() => arrived.length === 1), await phone.log());
      await phone.pressRow(); await till(async () => (await phone.row()) === 'off');
      await phone.tap(`document.querySelector('[data-now-remove] button')`);
      t.ok('REMOVE FROM NOSTR leaves an empty note', await till(() => arrived.at(-1)?.content === ''), JSON.stringify(arrived.map((e) => e.content.length)));
      t.ok('...and says so', await till(() => phone.js(`!!document.querySelector('[data-now-remove="removed"]')`)));
    },
    async slow() {
      console.log('\nslow: a signer that a person answers each time');
      const me = person(); await mac.setup(me, { on: false }); mac.s.delay = 6000;
      await mac.open(); await mac.settings(); await mac.pressRow();
      t.ok('the switch goes back off, and says why', await till(async () => (await mac.row()) === 'asks', 45000), await mac.rowText());
      t.equal('nothing is stored', await mac.state(), null);
      await mac.js(`${ROW}.scrollIntoView({ block: 'center' })`); await mac.shot('switch-asks');
      await mac.setup(me, { kind: 'amber' }); await mac.open(); await mac.settings();
      t.equal('Amber gets no switch', [await mac.row(), await mac.js(`${ROW}.getAttribute('role')`)], ['cannot', null]);
      await mac.js(`${ROW}.scrollIntoView({ block: 'center' })`); await mac.shot('switch-amber');
    },
    async accounts() {
      console.log('\naccounts: sign out, and another person on the same device');
      const me = person(); await mac.setup(me);
      plant(me, 2, 640, now());
      await mac.open(); await till(async () => (await mac.k()) === 2);
      await mac.tap(TRIGGER);
      await mac.until(`!!document.querySelector('[data-menu-row="signout"]')`, 8000);
      await mac.tap(`document.querySelector('[data-menu-row="signout"]')`);
      t.ok('signed out: the item leaves the player', await till(async () => (await mac.k()) === -1), await mac.log());
      t.equal('...and the disk', await mac.js(`JSON.stringify(['now_playing', 'heard', 'now_copy:${me.npub}'].map((k) => localStorage.getItem('bmb:' + k)))`), '[null,null,null]');
      const you = person(); arrived = [];
      await mac.setup(you, { extra: { 'bmb:heard': JSON.stringify({ feed: SHOW.podcastGuid, item: 'sync-item-2', t: 640, d: SEC, at: now(), by: me.npub }) } });
      await mac.open(); await wait(4000);
      t.equal('what the first person heard is never sent for the second', arrived.length, 0);
    },
    async song() {
      console.log('\nsong: a song');
      const me = person(); await mac.setup(me); plant(me, 11, 95, now());
      await mac.open();
      t.ok('the song is in the player', await till(async () => (await mac.k()) === 11), await mac.log());
      t.equal('...from 0:00, paused, with no list', [await mac.place(), await mac.playing(), await mac.js(`localStorage.getItem('bmb:play_list')`)], [0, false, null]);
      await mac.setup(me); await mac.play(11); await wait(1500); await mac.pause(); await wait(2500);
      const list = await mac.js(`localStorage.getItem('bmb:play_list')`);
      plant(me, 11, 40, now() + 5); await mac.front(); await wait(3000);
      t.ok('a device with its own list for that song keeps it', !!list && list === (await mac.js(`localStorage.getItem('bmb:play_list')`)), String(list).slice(0, 80));
    },
    async misfits() {
      console.log('\nmisfits: notes that this device does not follow');
      const gone = [['an item the feed does not have', { item: 'gone' }], ['a feed Podcast Index does not know', { feed: LOST.podcastGuid }]];
      const others = [['a finished episode', { end: true }], ['a note this app cannot read', { v: 9 }]];
      // Two people, one on each device, beside each other.
      await Promise.all([[phone, person(), gone], [mac, person(), others]].map(async ([d, me, list]) => {
        for (const [name, x] of list) {
          await d.setup(me); await d.play(1, 700); await d.listen(); await d.pause(); await wait(2500);
          plant(me, 2, 640, now() + 5, x); await d.front(); await wait(3500);
          t.equal(`${name}: this device keeps its own item`, [await d.k(), near(await d.place(), 707, 8)], [1, true]);
        }
        plant(me, 2, 640, now() + 86400); await d.front(); await wait(3000);
        t.equal('a note from a day ahead is not opened', [d.s.calls.length, await d.k()], [0, 1]);
      }));
    },
    async live() {
      console.log('\nlive: a live show waits, paused, with its full-screen player open');
      const me = person(); await phone.setup(me);
      await phone.open(`/?podcast=${LIVE.podcastGuid}`); await phone.until(`document.body.textContent.includes('Sync item 20')`, 20000); await wait(500);
      await phone.tap(`[...document.querySelectorAll('button')].find((x) => /play/i.test(x.getAttribute('aria-label') ?? x.textContent) && /Sync item 20/.test(x.closest('li, section, div.card, article')?.textContent ?? ''))`);
      t.ok('it plays', await phone.until(`!!${AU} && !${AU}.paused`, 15000)); await phone.listen(3000);
      await phone.pause(); await wait(2000);
      const open = () => phone.js(`document.querySelector('[data-fullscreen-player]')?.getAttribute('role') === 'dialog'`);
      await phone.js(`document.querySelector('${MINI_BAR}').click(); 1`);
      t.ok('the full-screen player is open', await till(open, 5000));
      plant(me, 2, 640, now() + 5); await phone.front(); await wait(4000);
      t.equal('its chat can hold a message: the show stays', [await phone.k(), phone.s.calls.length > 0], [20, true]);
      await phone.js(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); 1`); await till(async () => !(await open()), 5000);
      await phone.front();
      t.ok('closed: the next return takes the item over', await till(async () => (await phone.k()) === 2 && near(await phone.place(), 640), 9000), await phone.log());
    },
    async sats() {
      console.log('\nsats: streaming sats that wait on this device, and a take-over');
      const me = person();
      await phone.setup(me, { extra: { 'bmb:stream_on': '1', 'bmb:stream_rate': '600', 'bmb:rail_pref': 'webln', 'e2e:wallet': '1' } });
      const owed = async (k) => Math.floor((await phone.js(`Object.keys(localStorage).filter((x) => x.startsWith('bmb:stream_pending')).map((x) => JSON.parse(localStorage.getItem(x)))`))
        .filter((x) => x.key.endsWith(`sync-item-${k}`)).reduce((n, x) => n + Object.values(x.buckets).reduce((a, b) => a + b, 0), 0) / 1000);
      await phone.play(1); await phone.listen(6500); await phone.pause(); await wait(2500);
      const waits = await owed(1);
      t.ok('sats for item 1 wait on this device', waits > 20 && phone.legs.length === 0, `${waits} ${JSON.stringify(phone.legs)}`);
      plant(me, 1, 600, now() + 5); await phone.front();
      t.ok('the same item, another place', await till(async () => near(await phone.place(), 600)), await phone.log());
      await wait(2500);
      t.equal('...sends nothing and drops nothing', [phone.legs.length, await owed(1)], [0, waits]);
      plant(me, 2, 640, now() + 15); await phone.front();
      t.ok('another item', await till(async () => (await phone.k()) === 2), await phone.log());
      await wait(2500);
      t.equal('...sends nothing, owes nothing and drops nothing', [phone.legs.length, await owed(1), await owed(2)], [0, waits, 0]);
      await phone.play(1); await wait(2500);
      t.equal('the next press on item 1 sends what waited, once, to its own payee', phone.legs, [{ to: payee(1), sats: waits }]);
    },
    async notalpha() {
      console.log('\nnotalpha: a build without the flag');
      const me = person(); await phone.setup(me); plant(me, 2, 640, now()); reads = 0; arrived = [];
      await phone.play(1, 700); await phone.listen(); await phone.pause(); await phone.front(); await wait(3000);
      t.equal('no read, no request, no note, and no record on disk', [reads, phone.s.calls.length, arrived.length, await phone.k(), await phone.heard()], [0, 0, 0, 1, null]);
      await phone.settings();
      t.equal('no switch', await phone.row(), null);
    },
  };
  const from = Date.now();
  const late = new Promise((_, no) => { setTimeout(() => no(new Error(`${section} took more than 100 s`)), 100_000).unref(); });
  try { await Promise.race([sections[section](), late]); } catch (e) { t.ok(`${section} ran to its end`, false, e.stack?.slice(0, 600)); }
  t.equal('no error in a page', [...phone.errors, ...mac.errors], []);
  for (const d of [phone, mac]) t.ok(`${d.name}: only this note was signed`, !d.s || d.s.kinds.every((k) => k === 30078), d.s?.kinds.join());
  relay.kill();
  // A page left open plays on, and after some sections the browser stands still.
  await Promise.all([phone.close(), mac.close()]);
  print(`${lines.join('\n')}\n   ${Math.round((Date.now() - from) / 1000)} s`);
  return t.fails;
}

const ALL = ['misfits', 'offline', 'no', 'back', 'live', 'sats', 'dead', 'gone', 'slow', 'off', 'song', 'playing', 'pause', 'accounts'];
const waiting = ONLY.length ? ONLY : ALL;
let fails = 0;
// Three at a time: more pages than that make a small machine slow. With pictures one at a
// time, because a page that is not in front gives none and holds the others up.
await Promise.all((SHOTS ? [0] : [0, 1, 2]).map(async () => { while (waiting.length) fails += await world(waiting.shift()); }));
print(fails ? `\n${fails} now-playing check(s) FAILED.` : '\nAll now-playing checks passed.');
host.closeAllConnections(); host.close();
await exit(fails ? 1 : 0);
