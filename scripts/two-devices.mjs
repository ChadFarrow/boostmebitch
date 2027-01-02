// Two devices of one person, for the scripts that test what goes from one to the other
// (e2e:nowsync, e2e:queuesync): browser contexts with a storage of their own, a NIP-46 signer
// for each on this machine, and an audio host. Every /api/* is answered here, so no show and
// no payee is real, and nothing leaves the machine.
import { createServer } from 'node:http';
import { mkdirSync, writeFileSync } from 'node:fs';
import { MINI_BAR, SEEN_WHATS_NEW, requireApp, wait } from './cdp.mjs';
import { localAppUrl } from './local-target.mjs';
import { newClock } from './page-clock.mjs';
import { finalizeEvent, generateSecretKey, getPublicKey, nip19, nip44 } from 'nostr-tools';
import { goSettings, leaveSettings } from './settings-nav.mjs';

export const APP = localAppUrl('http://127.0.0.1:4010');
await requireApp(`${APP}/privacy`, `Nothing is serving ${APP}.`);
export const ONLY = (process.env.ONLY ?? '').split(',').filter(Boolean);
export const SHOTS = process.env.SHOTS;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const hex = (b) => Buffer.from(b).toString('hex');
export const now = () => Math.floor(Date.now() / 1000);
export const till = async (f, ms = 12000) => { for (const end = Date.now() + ms; Date.now() < end; await wait(100)) if (await f()) return true; return !!(await f()); };
const REAL = { clock: undefined, tabs: null, now, wait, till, hold: wait };

/**
 * One time for the devices of one world (`openDevice`'s `time`), in a browser of
 * `launchChrome({ clock: true })`. `wait` and `till` move every device on together, evenly at 10
 * times the speed, so two devices never disagree about which change is the later one. Two waits
 * side by side share one move. `now` and `ms` date what the script sends; `hold` is how long a
 * signer waits with its answer. Not for a script that measures what a song plays: a song keeps
 * the real time.
 */
export function worldTime() {
  const clock = newClock(); const tabs = new Set();
  const ms = () => Date.now() + clock.at;
  let waits = 0; let moving = false; let failed = null;
  // A device that its section closed is no longer in `tabs`: its broken skip ends nothing.
  const move = async () => {
    moving = true;
    try { while (waits) await Promise.all([wait(5), ...[...tabs].map((t) => t.skip(100, { rate: 10 }).catch((e) => { if (tabs.has(t)) throw e; }))]); } catch (e) { failed = e; }
    moving = false;
  };
  const time = {
    clock, tabs, ms, now: () => Math.floor(ms() / 1000),
    async wait(n) {
      const end = ms() + n; waits += 1;
      if (!moving) move();
      try { while (ms() < end) { if (failed) throw failed; await wait(5); } } finally { waits -= 1; }
    },
    // `n` of the page's time, and never less than 3 s of ours: a busy machine is not a late app.
    async till(f, n = 12000) {
      for (const end = ms() + n, real = Date.now() + 3000; ms() < end || Date.now() < real; await time.wait(100)) if (await f()) return true;
      return !!(await f());
    },
    hold: (n) => [...tabs][0].hold(n),
  };
  return time;
}

// --- the audio host: 30 minutes of silence ---------------------------------------------------
export const SEC = 1800; const RATE = 8000;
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
export const HOST = `http://127.0.0.1:${host.address().port}`;

export const closeHost = () => { host.closeAllConnections(); host.close(); };

export const show = (n, medium, title) => ({ id: 900940 + n, podcastGuid: `bada5400-0000-4000-8000-00000000000${n}`, title, author: 'e2e', medium, url: `https://feeds.example.invalid/n${n}.xml` });
/** The payee of item `k`: a node that no wallet here can reach. */
export const payee = (k) => `02${String(k).padStart(64, '0')}`;
export const item = (s, k) => ({
  id: 99600 + k, guid: `sync-item-${k}`, podcastGuid: s.podcastGuid, feedId: s.id, title: `Sync item ${k}`, episode: k + 1,
  duration: SEC, enclosureUrl: `${HOST}/a.wav?k=${k}`, enclosureType: 'audio/wav',
  value: { type: 'lightning', method: 'keysend', recipients: [{ name: `Host ${k}`, type: 'node', address: payee(k), split: 100 }] },
});

export const person = () => { const sk = generateSecretKey(); const pk = getPublicKey(sk); return { sk, pk, npub: nip19.npubEncode(pk) }; };
export const own = (p) => nip44.v2.utils.getConversationKey(p.sk, p.pk);
export const BAR = `(document.querySelector('${MINI_BAR}')?.innerText ?? '')`;
export const AU = `document.querySelector('${MINI_BAR} audio')`;
export const TRIGGER = `document.querySelector('header button[aria-haspopup="menu"][aria-label^="Account:"]')`;

/** A NIP-46 signer for one device. `mode`: ok, no, silent, dead (no ping either), pending, deaf (dead
 *  until the app connects again, as the link of a phone that slept). `wake`:
 *  awaited before the answer to `connect`, as a phone that must wake up. `refuse`: that answer is no. */
export async function makeSigner(RELAY, p, time = REAL) {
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
    if (q.method === 'connect') s.connects = (s.connects ?? 0) + 1;
    if (s.mode === 'deaf' && q.method === 'connect') s.mode = 'ok';
    if (work) s.calls.push(q.method);
    if (s.mode === 'dead' || s.mode === 'deaf' || (work && s.mode === 'silent')) return;
    const a = { id: q.id };
    if (work && s.mode === 'no') a.error = 'user rejected';
    else if (work && s.mode === 'pending') a.error = 'permission denied';
    else if (q.method === 'sign_event') { const e = finalizeEvent(JSON.parse(q.params[0]), p.sk); s.kinds.push(e.kind); a.result = JSON.stringify(e); }
    else if (q.method === 'connect') { await s.wake?.(); if (s.refuse) a.error = s.refuse; else a.result = 'ack'; }
    else if (q.method === 'get_public_key') a.result = p.pk;
    else if (q.method === 'ping') a.result = 'pong';
    else if (q.method === 'nip44_encrypt') a.result = nip44.v2.encrypt(q.params[1], own(p));
    else if (q.method === 'nip44_decrypt') try { a.result = nip44.v2.decrypt(q.params[1], own(p)); } catch { a.error = 'invalid MAC'; }
    else a.error = `unsupported: ${q.method}`;
    if (work && s.delay) await time.hold(s.delay);
    ws.send(JSON.stringify(['EVENT', finalizeEvent({ kind: 24133, created_at: time.now(), tags: [['p', client]], content: nip44.v2.encrypt(JSON.stringify(a), rpc) }, sk)]));
  });
  return s;
}

/**
 * One device. `answer(path, query, d, request)` answers an /api/ request: a value, null for a 404, a
 * number for that status, undefined for `{}` (a 503 under /api/nostr and /api/lightning). `source` runs first on each page. `time`: the
 * `worldTime()` that this device shares with the others of its world. `app`: the site that it opens.
 */
export async function openDevice(browser, { name, width, signerRelay, relays = [signerRelay], answer, source = '', time = REAL, app = APP }) {
  const space = await browser.openSpace({ clock: time.clock });
  const page = await space.openTab();
  const { send, js, until, on, tap } = page;
  const d = { name, send, js, until, tap, on, errors: [], close: () => { time.tabs?.delete(page); return space.close(); } };
  on(async (m) => {
    if (m.method === 'Runtime.exceptionThrown') { d.errors.push(`${d.at}: ` + (m.params.exceptionDetails?.exception?.description ?? '').slice(0, 300)); return; }
    if (m.method !== 'Fetch.requestPaused') return;
    const { requestId, request } = m.params;
    const u = new URL(request.url);
    const a = answer(u.pathname, [...u.searchParams.values()], d, request);
    const code = typeof a === 'number' ? a : a === null ? 404 : a === undefined && /^\/api\/(nostr|lightning)\//.test(u.pathname) ? 503 : 200;
    const body = a === null || typeof a === 'number' ? { error: 'e2e' } : a ?? {};
    await send('Fetch.fulfillRequest', { requestId, responseCode: code, responseHeaders: [{ name: 'content-type', value: 'application/json' }], body: Buffer.from(JSON.stringify(body)).toString('base64') }).catch(() => {});
  });
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `${SEEN_WHATS_NEW}\n${source}` });
  await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/*', requestStage: 'Request' }] });
  await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
  await send('Emulation.setDeviceMetricsOverride', { width, height: width < 500 ? 844 : 800, deviceScaleFactor: 1, mobile: width < 500 });
  if (time.tabs) { // the first page of a tab has no clock yet
    await send('Page.navigate', { url: `${app}/llms.txt` });
    await until(`location.pathname === '/llms.txt' && document.readyState === 'complete'`);
    time.tabs.add(page);
  }
  return Object.assign(d, {
    /** A device that `p` is signed in on, with nothing else in its storage but `extra`. */
    async setup(p, { kind = 'bunker', extra = {} } = {}) {
      d.p = p; d.s = await makeSigner(signerRelay, p, time); d.errors.length = 0;
      await send('Page.navigate', { url: `${app}/llms.txt` });
      await until(`location.pathname === '/llms.txt' && document.readyState === 'complete'`);
      const set = {
        'bmb:relays': JSON.stringify(relays), 'bmb:npub': p.npub, 'bmb:signer': kind, 'bmb:bunker': d.s.session,
        [`bmb:nostr_sync:settings:${p.npub}`]: '0', [`bmb:nostr_sync:mutes:${p.npub}`]: '0', ...extra,
      };
      await js(`(async () => { localStorage.clear(); sessionStorage.clear();
        await new Promise((r) => { const q = indexedDB.deleteDatabase('bmb-keys'); q.onsuccess = q.onerror = q.onblocked = () => r(); });
        for (const [k, v] of Object.entries(${JSON.stringify(set)})) localStorage.setItem(k, v); return 1; })()`);
      return d;
    },
    async open(path = '/') { d.at = path; if (d.s) d.s.calls.length = 0; await send('Page.navigate', { url: `${app}${path}` }); await until(`document.readyState === 'complete' && location.pathname !== '/llms.txt'`, 20000); },
    hide: (hidden) => js(`(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => '${hidden ? 'hidden' : 'visible'}' }); Object.defineProperty(document, 'hidden', { configurable: true, get: () => ${hidden} }); document.dispatchEvent(new Event('visibilitychange')); return 1; })()`),
    /** The app was behind another one, and comes back. */
    async front() { await d.hide(true); await time.wait(5200); d.s.calls.length = 0; await d.hide(false); },
    async shot(file) { if (!SHOTS) return; await send('Page.bringToFront'); writeFileSync(`${SHOTS}/${file}-${width}.png`, Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).result?.data ?? '', 'base64')); },
    /** Settings › Nostr, from the account menu, as a step inside the app. */
    settings: () => goSettings(js, 'nostr'),
    /** The page that was there before the settings. */
    leave: () => leaveSettings(js),
  });
}

/** Three sections at a time: more pages than that make a small machine slow. With pictures one
 *  at a time, because a page that is not in front gives none and holds the others up. */
export async function runWorlds(all, world) {
  const waiting = ONLY.length ? [...ONLY] : [...all];
  let fails = 0;
  await Promise.all((SHOTS ? [0] : [0, 1, 2]).map(async () => { while (waiting.length) { const n = await world(waiting.shift()); fails += n; } }));
  return fails;
}
