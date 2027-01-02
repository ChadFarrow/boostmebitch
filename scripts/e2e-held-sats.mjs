// While something is paused, no streamed sats get sent; they go out once, to the right
// receivers, when the listener presses play (docs/streaming.md, "Nothing is sent while the
// player is paused").
//
// Usage:
//   npm run build && npm run e2e:server -- start -p 4010      # in another terminal
//   APP_URL=http://127.0.0.1:4010 npm run e2e:heldsats
//   ONLY=1,3 runs those sections; AUDIO_PORT=4014 moves the audio host; SHOTS=<folder> also
//   writes pictures of the line about a share that did not arrive
//   ALPHA=1 with ONLY=22,23,24 for an alpha build: only there is the list of what did not arrive
//   SIDE=1 runs them one after the other (default: 4 at a time, in ONE browser, each with
//   its own storage, wallet and answers)
//
// Chad, 2026-12-22. bob asked: "Should an agent change it so that nothing is sent while the
// player is paused?" Chad: "Yes".
//
// NO MONEY: the wallet is a WebLN stand-in. It hands each keysend to this script (amount,
// receiver, boostagram) and pays nothing. It can refuse, lose its answer or be slow, for all
// or for the helper only (`e2e:wallet` in localStorage). Every `/api/*` is answered here and the audio is silence
// from a host on this machine, so no payment, note or feed read leaves it.
//
// `Page.crash` ends a page with no `pagehide`, as a phone does with a closed app.
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { MINI_BAR, PICK_WEBLN, SEEN_WHATS_NEW, checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { localAppUrl } from './local-target.mjs';
import { goSettings, leaveSettings } from './settings-nav.mjs';

const APP = localAppUrl('http://127.0.0.1:4010');
await requireApp(`${APP}/privacy`, `Nothing is serving ${APP}.`);
const ONLY = (process.env.ONLY ?? '').split(',').filter(Boolean);
const SIDE = Number(process.env.SIDE ?? 4);
const SHOTS = process.env.SHOTS ?? '';
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const sections = [];
const section = (n, name, run) => { if (!ONLY.length || ONLY.includes(String(n))) sections.push({ n, name, run }); };
const alphaSection = process.env.ALPHA === '1' ? section : () => {};

// --- the audio host: 8 kHz silence ----------------------------------------------------------
const wav = (seconds, rate = 8000, bits = 8) => {
  const n = (rate * seconds * bits) / 8;
  const b = Buffer.alloc(44 + n, bits === 8 ? 128 : 0);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n, 4); b.write('WAVE', 8);
  b.write('fmt ', 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE((rate * bits) / 8, 28); b.writeUInt16LE(bits / 8, 32); b.writeUInt16LE(bits, 34);
  b.write('data', 36); b.writeUInt32LE(n, 40);
  return b;
};
const LONG = wav(1800);
const SHORT_SEC = 10;
const SHORT = wav(SHORT_SEC);
// 48 KB/s, because Chrome reads blocks of 32 KB and a paced 8 KB/s never starts.
const LIVE_BYTES = 48_000;
const LIVE = wav(600, LIVE_BYTES / 2, 16);
const host = createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'range', 'access-control-expose-headers': 'content-range, content-length, accept-ranges' };
  if (req.method === 'OPTIONS') { res.writeHead(204, cors); res.end(); return; }
  if (u.pathname === '/live.wav') {
    res.writeHead(200, { ...cors, 'content-type': 'audio/wav' });
    let at = 0;
    const t0 = Date.now();
    const pump = () => {
      const next = Math.min(LIVE.length, Math.floor(((Date.now() - t0) / 1000 + 5) * LIVE_BYTES));
      if (next > at) { res.write(LIVE.subarray(at, next)); at = next; }
    };
    const timer = setInterval(pump, 200);
    pump();
    res.on('close', () => clearInterval(timer));
    return;
  }
  const whole = u.pathname === '/short.wav' ? SHORT : LONG;
  const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? '');
  const from = m ? Number(m[1]) : 0;
  const to = m && m[2] ? Math.min(Number(m[2]), whole.length - 1) : whole.length - 1;
  res.writeHead(m ? 206 : 200, {
    ...cors, 'content-type': 'audio/wav', 'accept-ranges': 'bytes', 'content-length': to - from + 1,
    ...(m ? { 'content-range': `bytes ${from}-${to}/${whole.length}` } : {}),
  });
  res.end(whole.subarray(from, to + 1));
});
await new Promise((r) => host.listen(Number(process.env.AUDIO_PORT ?? 4014), '127.0.0.1', r));
const HOST = `http://127.0.0.1:${host.address().port}`;

// --- the show, its episodes, its songs, and who each of them pays ----------------------------
const node = (n) => `02${String(n).padStart(64, '0')}`;
/** 9 parts to `<who>`, 1 part to `<who> helper`. */
const pays = (who, n) => ({
  type: 'lightning', method: 'keysend',
  recipients: [
    { name: who, type: 'node', address: node(n * 10 + 1), split: 90 },
    { name: `${who} helper`, type: 'node', address: node(n * 10 + 2), split: 10 },
  ],
});
const guid = (k) => `bada5400-0000-4000-8000-0000000001${String(k).padStart(2, '0')}`;
const SHOW = { id: 900940, podcastGuid: 'bada5400-0000-4000-8000-000000000001', title: 'E2E Held Show', author: 'e2e', medium: 'podcast', url: 'https://feeds.example.invalid/h1.xml', value: pays('Show', 90) };
const song = (n) => ({
  startTime: 0, duration: 0, remotePercentage: 100, title: `Song ${n}`, feedTitle: `Album ${n}`,
  remoteItem: { feedGuid: `bada5400-0000-4000-8000-00000000020${n}`, itemGuid: guid(70 + n) }, value: pays(`Artist ${n}`, 30 + n),
});
const songBucket = (n) => `t:${song(n).remoteItem.feedGuid}:${song(n).remoteItem.itemGuid}`;
const WINDOWS = [{ ...song(1), startTime: 0, duration: 60 }, { ...song(2), startTime: 60, duration: 1200 }];
const item = (k, file, extra = {}) => ({
  id: 99500 + k, guid: guid(k), podcastGuid: SHOW.podcastGuid, feedId: SHOW.id, title: `Held item ${k}`, episode: k + 1,
  duration: 1800, enclosureUrl: `${HOST}/${file}?k=${k}`, enclosureType: 'audio/wav', value: pays(`Host ${k}`, k + 1), ...extra,
});
const EPISODES = [
  item(0, 'long.wav'), item(1, 'long.wav'), item(2, 'short.wav', { duration: SHORT_SEC }),
  item(3, 'live.wav', { liveStatus: 'live', duration: 0 }),
  item(4, 'long.wav', { valueTimeSplits: WINDOWS.map(({ value: _, ...w }) => w) }),
];

/** Another show, for which streaming is off (`bmb:stream_on:<guid>` in `fresh`). */
const OFF_SHOW = { ...SHOW, id: 900941, podcastGuid: 'bada5400-0000-4000-8000-000000000002', title: 'E2E Free Show', url: 'https://feeds.example.invalid/h2.xml', value: pays('Free', 80) };
/** An item of the held show that names nobody: it plays, and the engine opens nothing for it. */
const NOBODY = item(5, 'long.wav', { value: { type: 'lightning', method: 'keysend', recipients: [] } });
const OFF_EPISODES = [{ ...item(9, 'long.wav'), podcastGuid: OFF_SHOW.podcastGuid, feedId: OFF_SHOW.id }];

const AU = `document.querySelector('${MINI_BAR} audio')`;
/** The streaming line of the fullscreen player. */
const METER = `([...document.querySelectorAll('[data-fullscreen-player] *')].map((e) => e.textContent).filter((x) => /^≋ streaming/.test(x)).sort((a, b) => b.length - a.length)[0] ?? '')`;
/** The line of the meter about sats that did not arrive, or null. */
const SHORT_LINE = `(document.querySelector('[data-fullscreen-player] [data-stream-short]')?.textContent ?? null)`;
const BAR = `(document.querySelector('${MINI_BAR}')?.innerText ?? '')`;
const button = (re) => `[...document.querySelectorAll('${MINI_BAR} button')].find((b) => ${re}.test(b.getAttribute('aria-label') ?? ''))`;

/**
 * Four songs whose band gets 97 sats of 100 and whose host gets 3. Two bands have a node that is gone (the two
 * texts that Alby Hub has for it), and two have a Lightning address that does not answer for a while.
 */
const band = (k, name, to) => item(k, 'long.wav', { value: { type: 'lightning', method: 'keysend', recipients: [
  { name, split: 97, ...to }, { name: 'Case host', type: 'node', address: node(991), split: 3 },
] } });
const GONE = { [node(810)]: 'received payment failed event: RouteNotFound', [node(820)]: 'PaymentSendingFailed: Failed to send the given payment.' };
const CASES = [
  band(10, 'Band A', { type: 'node', address: node(810) }), band(11, 'Band B', { type: 'node', address: node(820) }),
  band(12, 'Singer C', { type: 'lnaddress', address: 'singer-c@pay.example.invalid' }), band(13, 'Singer D', { type: 'lnaddress', address: 'singer-d@pay.example.invalid' }),
];

// --- the pages --------------------------------------------------------------------------------
const chrome = await launchChrome({
  name: 'heldsats', autoplay: true,
  args: ['--disable-gpu', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'],
});
const pageErrors = [];

/** One listener: a storage, a wallet, the answers of the server, and the checks of one section. */
async function listener(t) {
  const space = await chrome.openSpace();
  /** The song that the live show's feed names now, and how late the songs of item 4 answer. */
  let onAir = 1;
  let splitsLate = 0;
  let more = [];
  /** Every payment that a page asked its wallet for, on any tab: a keysend, or an invoice. */
  const legs = [];
  /** Do the Lightning addresses answer, and what does the feed say about who is paid (by guid)? */
  let addressesUp = false;
  const payeesNow = new Map();

  async function prepare(tab, name) {
    const { send, on } = tab;
    on(async (m) => {
      if (m.method === 'Runtime.bindingCalled' && m.params.name === '__leg') { legs.push({ tab: name, at: Date.now(), ...JSON.parse(m.params.payload) }); return; }
      if (m.method === 'Runtime.exceptionThrown') { pageErrors.push((m.params.exceptionDetails?.exception?.description ?? '').slice(0, 300)); return; }
      if (m.method !== 'Fetch.requestPaused') return;
      const { requestId, request } = m.params;
      const u = new URL(request.url);
      const json = (o, code = 200) => send('Fetch.fulfillRequest', {
        requestId, responseCode: code, responseHeaders: [{ name: 'content-type', value: 'application/json' }], body: Buffer.from(JSON.stringify(o)).toString('base64'),
      });
      try {
        const asked = [...u.searchParams.values()];
        const ep = [...EPISODES, NOBODY, ...OFF_EPISODES, ...CASES].find((e) => asked.includes(e.guid) || asked.includes(String(e.id)));
        const off = [OFF_SHOW.podcastGuid, String(OFF_SHOW.id)].some((id) => asked.includes(id)) || OFF_EPISODES.includes(ep);
        const feed = off ? { podcast: OFF_SHOW, episodes: OFF_EPISODES } : { podcast: SHOW, episodes: [...EPISODES, ...more] };
        if (u.pathname === '/api/value-splits' && splitsLate) await wait(splitsLate);
        const answers = {
          '/api/by-guid': { podcast: feed.podcast },
          '/api/feed': feed,
          '/api/audio-probe': { status: 206 },
          '/api/value-splits': { splits: ep?.valueTimeSplits ? WINDOWS : [] },
          '/api/item-value': { read: true, value: payeesNow.get(ep?.guid) ?? ep?.value ?? null, valueTimeSplits: ep?.valueTimeSplits },
          '/api/live-value': { split: song(onAir), signal: 'remote-item', value: EPISODES[3].value, liveStatus: 'live' },
          '/api/live-shows': { items: [], unverifiedFeeds: 0, truncated: false },
          '/api/live-status': { ok: true, items: [{ guid: EPISODES[3].guid, status: 'live' }] },
        };
        if (/^\/api\/(nostr|lightning)\//.test(u.pathname)) { await json({ error: 'e2e' }, 503); return; }
        if (u.pathname === '/api/lnurl') {
          const at = new URL(JSON.parse(request.postData).url);
          const who = at.pathname.split('/').at(-1);
          const sats = Number(at.searchParams.get('amount')) / 1000;
          const says = at.pathname.startsWith('/.well-known/') ? { tag: 'payRequest', callback: `https://${at.host}/pay/${who}`, minSendable: 1000, maxSendable: 1e9 } : { pr: `lnbc${sats * 10}n1${who}`, routes: [] };
          await json(addressesUp ? { status: 200, text: JSON.stringify(says) } : { error: 'e2e: no answer' }, addressesUp ? 200 : 502);
          return;
        }
        await json(answers[u.pathname] ?? {});
      } catch { /* the page went away under a paused request */ }
    });
    // The wallet. `gone` = no wallet in the page yet (a wallet that is still coming back); `none` = none at all.
    await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
      ${SEEN_WHATS_NEW}
      ${PICK_WEBLN}
      const listed = () => Object.keys(localStorage).filter((k) => k.startsWith('bmb:stream_missed')).length;
      const mode = () => { try { return localStorage.getItem('e2e:wallet') ?? 'ok'; } catch { return 'ok'; } };
      const webln = {
        enabled: true, enable: async () => {}, getInfo: async () => ({ node: { alias: 'e2e', pubkey: '${node(1)}' }, methods: ['keysend', 'getBalance'] }),
        getBalance: async () => ({ balance: 1000000, currency: 'sats' }),
        sendPayment: async (pr) => {
          const [, tenths, who] = /^lnbc(\\d+)n1(.*)$/.exec(pr);
          window.__leg(JSON.stringify({ to: who, sats: tenths / 10, b: null, listed: listed() }));
          return { preimage: '00'.repeat(32) };
        },
        keysend: async (a) => {
          const m = mode();
          window.__leg(JSON.stringify({ to: a.destination, sats: Number(a.amount), b: JSON.parse(a.customRecords?.['7629169'] ?? 'null'), m, listed: listed() }));
          const gone = ${JSON.stringify(GONE)}[a.destination];
          if (gone) throw new Error(gone);
          if (m === 'slow') await new Promise((r) => setTimeout(r, 2500));
          if (m === 'refuse') throw new Error('insufficient balance');
          if (m === 'lost') throw new Error('Payment timed out');
          const helper = a.destination.endsWith('2');
          if (helper && m === 'refuse-helper') throw new Error('no route found');
          if (helper && m === 'lose-helper') throw new Error('Payment timed out');
          if (helper && m === 'odd-helper') throw new Error('PAYMENT_FAILED');
          return { preimage: '00'.repeat(32) };
        },
      };
      window.__webln = webln;
      if (mode() === 'gone') setTimeout(() => { window.webln = webln; }, 9000); else if (mode() !== 'none') window.webln = webln;
    })();` });
    await domains(tab);
    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
    return tab;
  }
  async function domains({ send }) {
    await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/*', requestStage: 'Request' }] });
    await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
    await send('Runtime.addBinding', { name: '__leg' }); await send('Inspector.enable');
  }
  const one = await prepare(await space.openTab(), 'one');
  let crashed = false;
  one.on((m) => { if (m.method === 'Inspector.targetCrashed') crashed = true; });

  // --- what a page says and does -----------------------------------------------------------------
  const nowK = (tab = one) => tab.js(`Number((/Held item (\\d+)/.exec(${BAR}) ?? [])[1] ?? -1)`);
  const plays = (tab = one) => tab.until(`(() => { const a = ${AU}; return !!a && !a.paused && a.currentTime > 0.2; })()`, 15000, 50);
  const press = async (tab = one) => { await tab.tap(button('/^Play$/')); return plays(tab); };
  const pause = async (tab = one) => {
    await tab.tap(button('/^Pause$/'));
    await tab.until(`${AU}?.paused === true`, 5000, 50);
    await wait(1300); // the engine's next tick puts the balance on hold
  };
  const tapRow = (k, tab = one) => tab.tap(`(() => { const li = [...document.querySelectorAll('ul > li')].find((x) => [...x.querySelectorAll('*')].some((n) => n.textContent.trim() === 'Held item ${k}'));
    return li?.querySelector('button[data-row-play], button[aria-label^="Play "], button[aria-label^="Resume "]') ?? li; })()`);
  const tapLive = () => one.tap(`[...document.querySelectorAll('button')].find((x) => /play/i.test(x.getAttribute('aria-label') ?? x.textContent) && /Held item 3/.test(x.closest('li, section, div.card, article')?.textContent ?? ''))`);
  /** Every unsent balance on the disk: one record per item and page (an older build has one key). */
  const records = (tab = one) => tab.js(`Object.keys(localStorage).filter((k) => k.startsWith('bmb:stream_pending')).map((k) => ({ k, ...JSON.parse(localStorage.getItem(k)) }))`);
  /** Whole sats on the disk that wait for item `k`, in one bucket ('' = the item's own block,
   *  which is rounded down; a song is rounded up). */
  const owed = async (k, bucket = '', tab = one) => (bucket ? Math.ceil : Math.floor)((await records(tab)).filter((r) => r.key.endsWith(guid(k))).reduce((n, r) => n + (r.buckets[bucket] ?? 0), 0) / 1000 + (bucket ? -1e-6 : 1e-6));
  const editRecords = (fn, tab = one) => tab.js(`Object.keys(localStorage).filter((k) => k.startsWith('bmb:stream_pending')).forEach((k) => { const r = JSON.parse(localStorage.getItem(k)); (${fn})(r); localStorage.setItem(k, JSON.stringify(r)); })`);
  const wallet = (mode, tab = one) => tab.js(`localStorage.setItem('e2e:wallet', '${mode}')`);

  async function fresh({ rate = 600, seed = {}, extra = [] } = {}) {
    onAir = 1; splitsLate = 0; more = extra;
    // Emptied on a text file: any page of the app runs the player, which writes as it goes.
    await one.send('Page.navigate', { url: `${APP}/llms.txt` });
    await one.until('document.readyState === "complete"');
    await one.js(`(() => { localStorage.clear(); sessionStorage.clear();
      for (const [k, v] of Object.entries(${JSON.stringify({ 'bmb:stream_on': '1', [`bmb:stream_on:${OFF_SHOW.podcastGuid}`]: '0', 'bmb:stream_rate': String(rate), 'bmb:rail_pref': 'webln', ...seed })})) localStorage.setItem(k, v); return 1; })()`);
    await openShow();
  }
  async function openShow(tab = one) {
    await tab.send('Page.navigate', { url: `${APP}/?podcast=${SHOW.podcastGuid}` });
    await tab.until(`location.pathname === '/' && document.body.textContent.includes('Held item 1')`, 20000);
    await wait(800);
  }
  /** The phone ends the page (no event reaches it), or the listener closes it (`closed`: it
   *  gets its `pagehide`), and the listener opens the app again. */
  async function reopen({ edit = null, closed = false } = {}) {
    if (!closed) {
      // Chrome says when the page is gone. After a fixed second, on a busy machine, the next
      // command went to the page that was going, and no answer ever came: the section hung.
      crashed = false;
      void one.send('Page.crash').catch(() => {});
      for (let i = 0; i < 300 && !crashed; i++) await wait(50);
      if (!crashed) throw new Error('the page did not end after Page.crash');
    }
    await one.send('Page.navigate', { url: `${APP}/llms.txt` });
    await domains(one);
    await one.until('document.readyState === "complete"');
    await one.js('sessionStorage.clear()');
    if (edit) await editRecords(edit);
    await one.send('Page.navigate', { url: `${APP}/` });
    await one.until(`location.pathname === '/' && !!document.querySelector('${MINI_BAR}')`, 30000, 50);
    await wait(1500); // the payee is read, and the engine opens the item
  }
  /** Item `k` plays for ~4 s from its start: 20 to 40 sats wait. */
  async function hear(k) {
    await tapRow(k);
    t.ok(`item ${k} plays`, await plays());
    await wait(4300);
  }
  const hearAndPause = async (k) => { await hear(k); await pause(); };
  /** What a listener does with a phone that must not start a payment. */
  const comeToFront = (tab = one) => tab.js(`(() => { for (const s of ['hidden', 'visible']) { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => s }); Object.defineProperty(document, 'hidden', { configurable: true, get: () => s === 'hidden' });
    document.dispatchEvent(new Event('visibilitychange')); } window.dispatchEvent(new Event('focus')); window.dispatchEvent(new Event('pageshow')); return 1; })()`);

  // --- what the wallet was asked for ---------------------------------------------------------------
  const names = new Map([...EPISODES.map((e) => e.value), SHOW.value, ...[1, 2, 3].map((n) => song(n).value)].flatMap((v) => v.recipients.map((r) => [r.address, r.name])));
  /** The keysends since `mark`, one entry per payment: total sats, each receiver, and the item named. */
  function payments(mark) {
    const by = new Map();
    for (const l of legs.slice(mark)) {
      const p = by.get(l.b?.uuid) ?? { sats: 0, to: {}, item: EPISODES.findIndex((e) => e.guid === l.b?.episode_guid), said: l.b?.value_msat_total / 1000, remote: l.b?.remote_item_guid, action: l.b?.action };
      p.sats += l.sats;
      const who = names.get(l.to) ?? l.to;
      p.to[who] = (p.to[who] ?? 0) + l.sats;
      by.set(l.b?.uuid, p);
    }
    return [...by.values()];
  }
  const settle = () => wait(2600);
  /** `sats` went out once: 9 parts to `who`, 1 to the helper, named as item `k`. */
  function paidOnce(name, got, { sats, who, k, remote = guid(k) }) {
    const p = got.find((x) => x.to[who]);
    t.equal(`${name}: ${who} is paid once`, got.filter((x) => x.to[who]).length, 1);
    if (!p) return;
    t.equal(`${name}: the amount that waited`, [p.sats, p.said], [sats, sats]);
    t.ok(`${name}: split 90/10, in whole sats`, Math.abs(p.to[`${who} helper`] - sats / 10) < 1, JSON.stringify(p.to));
    t.equal(`${name}: the payment names its own item`, [p.item, p.remote], [k, remote]);
  }

  return {
    one, legs, nowK, plays, press, pause, tapRow, tapLive, records, owed, editRecords, wallet, fresh, openShow, reopen, hear, hearAndPause, comeToFront, payments, settle, paidOnce,
    secondTab: async () => prepare(await space.openTab(), 'two'),
    setAddresses: (up) => { addressesUp = up; }, setPayees: (k, recipients) => { payeesNow.set(guid(k), { type: 'lightning', method: 'keysend', recipients }); },
    setOnAir: (n) => { onAir = n; }, setSplitsLate: (ms) => { splitsLate = ms; },
    close: () => space.close(),
  };
}

// ---------------------------------------------------------------------------------------------
section(1, 'A pause in the middle of listening sends nothing; the press sends it once', async (t, { one, legs, press, pause, owed, fresh, hearAndPause, payments, settle, paidOnce }) => {
  await fresh();
  const mark = legs.length;
  await hearAndPause(0);
  await wait(2500);
  t.equal('paused: no payment', payments(mark), []);
  const waits = await owed(0);
  t.ok('…and at least 20 sats wait on the disk', waits >= 20, `${waits}`);
  // The press sends them at once, so a countdown to the next payout would be a wrong time.
  await one.js(`(document.querySelector('${MINI_BAR}').click(), 1)`);
  await one.until(`/sats accrued/.test(${METER})`, 5000);
  t.ok('…and the player says that they are due', new RegExp(`· ${waits} sats accrued · due$`).test(await one.js(METER)), await one.js(METER));
  for (const type of ['keyDown', 'keyUp']) await one.send('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await wait(600);
  await press();
  await settle();
  paidOnce('the press', payments(mark), { sats: waits, who: 'Host 0', k: 0 });
  await pause();
  const again = legs.length;
  const second = await owed(0);
  await wait(1500);
  t.equal('the next pause: nothing again', payments(again), []);
  await press();
  await settle();
  paidOnce('the next press: only what was heard since', payments(again), { sats: second, who: 'Host 0', k: 0 });
});

section(2, 'After a cold start, paused: not by the timer, not when the page comes to the front', async (t, { one, legs, nowK, press, owed, fresh, reopen, hear, comeToFront, payments, settle, paidOnce }) => {
  await fresh();
  await hear(0);
  const mark = legs.length;
  // Closed while it played, and ten minutes were heard: the payout clock is due.
  await reopen({ closed: true, edit: '(r) => { r.billedMs = 600000; }' });
  const waits = await owed(0);
  t.equal('the item is in the player, paused', [await nowK(), await one.js(`${AU}?.paused ?? null`)], [0, true]);
  await wait(2500);
  await comeToFront();
  await wait(2000);
  t.equal('no payment before a press', payments(mark), []);
  t.ok('…the sats wait', waits >= 20 && (await owed(0)) === waits, `${waits} -> ${await owed(0)}`);
  await press();
  await settle();
  paidOnce('the press', payments(mark), { sats: waits, who: 'Host 0', k: 0 });
});

section(3, 'A show with songs, after a cold start: the songs load late, and each artist gets their own', async (t, { one, legs, press, records, owed, fresh, reopen, hear, payments, paidOnce, setSplitsLate }) => {
  await fresh();
  await hear(4);
  // Counted from the moment the songs are read: what is heard before that is the show's.
  t.ok('song 1 has its first sats', await one.until(`Object.keys(localStorage).some((k) => k.startsWith('bmb:stream_pending') && /"t:/.test(localStorage.getItem(k)))`, 15000));
  await wait(3300); // three ticks more
  const mark = legs.length;
  setSplitsLate(2500);
  await reopen({ closed: true });
  const waits = await owed(4, songBucket(1));
  t.ok('song 1 has sats that wait', waits >= 20, JSON.stringify(await records()));
  await wait(4500); // the songs answer, and the player's place is now in song 1
  t.equal('the song list arrives while paused: no payment', payments(mark), []);
  // The app is closed again and pressed before the songs answer.
  await reopen();
  await press();
  await wait(5000);
  const got = payments(mark);
  // When the song list lands after the sound, that is a song change, which pays the second
  // just heard too (10 sats at this rate, the floor). So: what waited, once, and first.
  const artist = got.filter((p) => p.to['Artist 1']);
  console.log(`         (to artist 1: ${artist.map((p) => p.sats).join(' + ')} sats; ${waits} waited)`);
  paidOnce('the press', artist.slice(0, 1), { sats: waits, who: 'Artist 1', k: 4, remote: song(1).remoteItem.itemGuid });
  t.ok('…and no more than the seconds heard since', artist.slice(1).every((p) => p.sats !== waits) && artist.slice(1).reduce((n, p) => n + p.sats, 0) <= 60, `${artist.map((p) => p.sats)}`);
  t.equal('…and none of it went to the show', got.filter((p) => p.sats >= waits && p.to['Host 4']).length, 0);
});

section(4, 'A live show, paused: it comes back into the player, and the next song sends nothing', async (t, { one, legs, nowK, plays, press, pause, tapLive, records, owed, fresh, reopen, payments, settle, paidOnce, setOnAir }) => {
  await fresh();
  await tapLive();
  t.ok('the live show plays', await plays());
  await one.until(`Object.keys(localStorage).some((k) => k.startsWith('bmb:stream_pending') && /"t:/.test(localStorage.getItem(k)))`, 15000);
  await wait(3000);
  await pause();
  const mark = legs.length;
  const waits = await owed(3, songBucket(1));
  t.ok('song 1 has at least 10 sats that wait', waits >= 10, JSON.stringify(await records()));
  setOnAir(2);
  await wait(21500);
  t.equal('song 2 comes on air while paused: no payment', payments(mark), []);
  await reopen();
  await one.until(`/Held item 3/.test(${BAR})`, 10000);
  t.equal('after a cold start the paused show is in the player', [await nowK(), await one.js(`${AU}?.paused ?? null`)], [3, true]);
  setOnAir(3);
  await wait(21500);
  t.equal('song 3 comes on air: no payment', payments(mark), []);
  await press();
  await settle();
  const got = payments(mark);
  paidOnce('the press', got, { sats: waits, who: 'Artist 1', k: 3, remote: song(1).remoteItem.itemGuid });
  t.equal('…and nobody else got them', got.filter((p) => !p.to['Artist 1'] && p.sats >= waits).length, 0);
});

section(5, 'The app closes again before the press', async (t, { legs, press, pause, owed, fresh, reopen, hear, payments, settle, paidOnce }) => {
  await fresh();
  await hear(0);
  const mark = legs.length;
  await reopen({ closed: true });
  const waits = await owed(0);
  await wait(1500);
  await reopen();
  await wait(1500);
  t.equal('two cold starts: no payment', payments(mark), []);
  t.equal('…and the balance is whole', await owed(0), waits);
  await press();
  await settle();
  paidOnce('the press', payments(mark), { sats: waits, who: 'Host 0', k: 0 });
  await pause();
  const after = legs.length;
  await reopen();
  await wait(1500);
  t.equal('…and one more cold start sends nothing', payments(after), []);
});

section(6, 'The user plays something else: the first item\'s sats go to the first item\'s receivers', async (t, { one, legs, plays, press, pause, tapRow, owed, fresh, openShow, reopen, hearAndPause, payments, settle, paidOnce }) => {
  for (const cold of [false, true]) {
    const name = cold ? 'after a cold start' : 'in the same visit';
    await fresh();
    await hearAndPause(0);
    const mark = legs.length;
    const waits = await owed(0);
    if (cold) { await reopen(); await openShow(); }
    t.equal(`${name}: nothing before the press`, payments(mark), []);
    await tapRow(1);
    t.ok(`${name}: item 1 plays`, (await one.until(`/Held item 1/.test(${BAR})`, 8000)) && (await plays()));
    await settle();
    paidOnce(name, payments(mark), { sats: waits, who: 'Host 0', k: 0 });
    t.equal(`${name}: item 0 has nothing left`, await owed(0) >= 10, false);
    await pause();
    await press();
    await settle();
    t.equal(`${name}: the next press does not send them again`, payments(mark).filter((p) => p.to['Host 0']).length, 1);
  }
});

section(7, 'A balance of more than a day ago is dropped, as before; a younger one is not', async (t, { legs, press, owed, fresh, reopen, hearAndPause, payments, settle, paidOnce }) => {
  const HOUR = 3_600_000;
  for (const [age, kept] of [[25, false], [23, true]]) {
    await fresh();
    await hearAndPause(0);
    const mark = legs.length;
    const waits = await owed(0);
    await reopen({ edit: `(r) => { for (const f of ['lastTickMs', 'lastSettleMs', 'savedMs']) if (r[f]) r[f] -= ${age * HOUR}; }` });
    await press();
    await settle();
    if (kept) paidOnce(`${age} hours`, payments(mark), { sats: waits, who: 'Host 0', k: 0 });
    else t.equal(`${age} hours: not sent`, payments(mark), []);
  }
});

section(8, 'Two tabs: the same sats go out once', async (t, { one, legs, nowK, press, pause, owed, fresh, openShow, hearAndPause, payments, settle, paidOnce, secondTab }) => {
  await fresh();
  await hearAndPause(0);
  const mark = legs.length;
  const waits = await owed(0);
  const two = await secondTab();
  await openShow(two);
  await two.until(`!!document.querySelector('${MINI_BAR}')`, 10000);
  await wait(1500);
  t.equal('the second tab has the item, paused, and sends nothing', [await nowK(two), payments(mark)], [0, []]);
  await press(two);
  await settle();
  paidOnce('the press in tab two', payments(mark), { sats: waits, who: 'Host 0', k: 0 });
  await pause(two);
  const mid = legs.length;
  // Tab one still remembers its own figure. What waits now is tab two's.
  const second = await owed(0);
  await press(one);
  await settle();
  paidOnce('then the press in tab one: only what tab two left', payments(mid), { sats: second, who: 'Host 0', k: 0 });
  // Tab one PLAYS on. Its unsent sats are its own: a press in tab two leaves them alone.
  const own = legs.length;
  await press(two);
  await settle();
  t.equal('a press in tab two sends none of what tab one still collects', payments(own), []);
  await pause(two);
  const twoOwes = await owed(0);
  await pause(one);
  await press(one);
  await settle();
  const total = payments(own).reduce((n, p) => n + p.sats, 0);
  const left = await owed(0);
  t.ok('…and in the end both tabs\' sats went out once', total > twoOwes && left < 10 + 60, `${total} sent, ${twoOwes} waited in tab two, ${left} left`);
  await two.close();
});

section(9, 'A payment whose answer never came is not sent again; a refused one waits for the next press on its item', async (t, { legs, plays, press, pause, tapRow, owed, wallet, fresh, reopen, hearAndPause, payments, settle, paidOnce }) => {
  for (const [mode, back] of [['lost', false], ['refuse', true]]) {
    await fresh();
    await hearAndPause(0);
    const mark = legs.length;
    const waits = await owed(0);
    await wallet(mode);
    await press();
    // The engine looks once a second, so the question comes 1 to 3 s after the press.
    for (let n = 0; n < 60 && legs.length === mark; n++) await wait(100);
    await wait(300);
    await pause();
    t.equal(`${mode}: the press asked the wallet once`, payments(mark).map((p) => p.sats), [waits]);
    const still = await owed(0);
    t.ok(back ? `${mode}: the sats wait again` : `${mode}: they are not owed again`, back ? still >= waits : still < waits, `${waits} asked, ${still} wait`);
    await wallet('ok');
    const next = legs.length;
    await reopen();
    await wait(1500);
    t.equal(`${mode}: no payment while paused`, payments(next), []);
    await press();
    await settle();
    if (still >= 10) paidOnce(`${mode}: the next press sends what waits`, payments(next), { sats: still, who: 'Host 0', k: 0 });
    else t.equal(`${mode}: ${still} sats wait, under the floor: the next press sends nothing`, payments(next), []);
  }
  // The same for a balance of ANOTHER item, whose receivers only its own record names.
  await fresh();
  await hearAndPause(0);
  const mark = legs.length;
  const waits = await owed(0);
  await wallet('refuse');
  await tapRow(1);
  await plays();
  await settle();
  t.equal('refused, another item plays: asked once', payments(mark).filter((p) => p.to['Host 0']).length, 1);
  t.equal('…and they wait under their own item', await owed(0), waits);
  await wallet('ok');
  const next = legs.length;
  await wait(12000); // the engine writes and looks every 10 s
  t.equal('…with no second try while item 1 plays on', payments(next).filter((p) => p.to['Host 0']).length, 0);
  // A wallet that cannot pay would build up a debt from item to item, and a wallet that is
  // topped up in the evening would pay a day of listening at one press.
  await pause();
  await press();
  await settle();
  t.equal('…nor at the next press on item 1', payments(next).filter((p) => p.to['Host 0']).length, 0);
  const own = legs.length;
  await pause();
  await tapRow(0);
  await plays();
  await settle();
  paidOnce('item 0 plays again', payments(own), { sats: waits, who: 'Host 0', k: 0 });
});

section(10, 'A payment that is on its way is not stopped by a pause', async (t, { one, legs, press, pause, owed, wallet, fresh, hearAndPause, payments, settle, paidOnce }) => {
  await fresh();
  await hearAndPause(0);
  const mark = legs.length;
  const waits = await owed(0);
  await wallet('slow');
  await press();
  await one.until('true', 100);
  for (let i = 0; i < 100 && legs.length === mark; i++) await wait(50);
  await pause();
  await wait(6500); // two receivers, 2.5 s each
  paidOnce('paused under way', payments(mark), { sats: waits, who: 'Host 0', k: 0 });
  await wallet('ok');
  const next = legs.length;
  const second = await owed(0);
  await press();
  await settle();
  t.equal('…and the next press does not send it again', payments(next).map((p) => p.sats), second >= 10 ? [second] : []);
});

section(17, 'Two payments in line: a pause stops the one that is not on its way yet', async (t, { legs, press, pause, owed, editRecords, wallet, fresh, hearAndPause, payments, settle }) => {
  await fresh();
  await hearAndPause(4);
  // The second song earned 40 sats too, so the press has two artists to pay.
  await editRecords(`(r) => { r.buckets['${songBucket(2)}'] = 40000; }`);
  const mark = legs.length;
  const first = await owed(4, songBucket(1));
  await wallet('slow');
  await press();
  for (let i = 0; i < 100 && legs.length === mark; i++) await wait(50);
  await pause();
  await wait(7000);
  const got = payments(mark);
  t.equal('one artist was on their way: paid in full; the other one waits', got.map((p) => p.sats), [got[0]?.to['Artist 1'] ? first : 40]);
  const other = got[0]?.to['Artist 1'] ? 2 : 1;
  t.ok('…on the disk', (await owed(4, songBucket(other))) >= (other === 2 ? 40 : first), JSON.stringify([other, await owed(4, songBucket(other))]));
  await wallet('ok');
  const next = legs.length;
  await press();
  await settle();
  t.equal('the next press pays that one, once', payments(next).filter((p) => p.to[`Artist ${other}`]).length, 1);
});

section(11, 'The last item plays to its end: paid at the end, not at a press that may never come', async (t, { one, legs, plays, press, tapRow, fresh, reopen, payments, settle }) => {
  await fresh();
  const mark = legs.length;
  await tapRow(2);
  await plays();
  t.ok('it ends', await one.until(`${AU}.ended`, 20000));
  await settle();
  const got = payments(mark);
  t.equal('one payment, to the item\'s receivers', got.map((p) => Object.keys(p.to)), [['Host 2', 'Host 2 helper']]);
  // The engine counts whole ticks of 1 s: the part of a second before the first one and after the
  // last one stays with the listener, and a start costs up to two of them. So 3 s of the item at most.
  const heard = SHORT_SEC * 10;
  t.ok('…for what was heard, and no more', got[0]?.sats >= heard - 30 && got[0]?.sats <= heard, `${got[0]?.sats} of ${heard}`);
  const after = legs.length;
  await reopen();
  await press();
  await settle();
  t.equal('…and not again at the next press', payments(after).filter((p) => p.sats >= 40), []);
});

section(12, 'Streaming is turned off while paused: the sats for the time heard wait for the press too', async (t, { one, legs, plays, tapRow, owed, wallet, fresh, openShow, reopen, hear, hearAndPause, payments, settle, paidOnce }) => {
  await fresh();
  await hearAndPause(0);
  const mark = legs.length;
  const waits = await owed(0);
  await reopen();
  await one.js(`localStorage.setItem('bmb:stream_on', '0')`);
  await openShow();
  await wait(2500);
  t.equal('paused, streaming off: no payment', payments(mark), []);
  await tapRow(1);
  await plays();
  await settle();
  paidOnce('the press', payments(mark), { sats: waits, who: 'Host 0', k: 0 });
  t.equal('…and nothing for the item that plays', payments(mark).filter((p) => p.to['Host 1']).length, 0);
  // Turned off WHILE it plays, and the wallet refuses. The screen then says "nothing further
  // will be tried" (<StreamMeter>), so no later press may try.
  await fresh();
  await hear(0);
  await wallet('refuse');
  const off = legs.length;
  const DIALOG = `[...document.querySelectorAll('[role="dialog"]:not([data-fullscreen-player])')].at(-1)`;
  await one.tap(`document.querySelector('button[aria-label="More for this show"]')`);
  const TILE = `[...document.querySelectorAll('button[aria-haspopup="dialog"]')].find((b) => /STREAM/.test(b.textContent))`;
  await one.until(`!!${TILE}`, 8000);
  await one.tap(TILE);
  await one.until(`!!${DIALOG}?.querySelector('button[role="switch"]')`, 8000);
  await one.tap(`${DIALOG}.querySelector('button[role="switch"][aria-checked="true"]')`);
  await settle();
  t.equal('turned off while it plays, and refused: asked once', payments(off).filter((p) => p.to['Host 0']).length, 1);
  await wallet('ok');
  await one.js(`(${DIALOG}?.querySelector('button[aria-label^="Close"]')?.click(), 1)`);
  await wait(500);
  const later = legs.length;
  await one.tap(button('/^Pause$/'));
  await wait(1500);
  await tapRow(1);
  await plays();
  await settle();
  t.equal('…and no later press tries again, as the screen says', payments(later), []);
});

section(13, 'The wallet is not back yet at the press: the sats go when it is', async (t, { one, legs, press, owed, wallet, fresh, reopen, hearAndPause, payments, settle }) => {
  await fresh();
  await hearAndPause(0);
  const mark = legs.length;
  const waits = await owed(0);
  await wallet('gone');
  await reopen();
  await press();
  await wait(1500);
  t.equal('no wallet yet: no payment', payments(mark), []);
  await one.until('!!window.webln', 12000);
  await settle();
  const p = payments(mark);
  t.equal('the wallet is back: one payment, to the item\'s receivers', p.map((x) => Object.keys(x.to)), [['Host 0', 'Host 0 helper']]);
  t.ok('…with all that waited', p[0]?.sats >= waits, `${p[0]?.sats} of ${waits}`);
});

section(14, 'The app was killed while it played: its sats go out once, when nobody else can be playing them', async (t, { legs, plays, press, tapRow, records, owed, fresh, reopen, payments, settle, paidOnce }) => {
  await fresh();
  await tapRow(0);
  await plays();
  await wait(5000);
  // Any part of a sat counts: the first tick that hears sound writes what it has, and that can be
  // 0.07 sats. The next write is 10 s later, so whole sats here are a matter of luck.
  const first = (await records()).filter((r) => r.key.endsWith(guid(0)));
  t.ok('the first seconds heard are on the disk at once', first.length === 1 && first[0].open === true && first[0].buckets[''] > 0, JSON.stringify(first.map(({ buckets, open }) => ({ buckets, open }))));
  await wait(8000); // one more write of the running balance (every 10 s)
  const mark = legs.length;
  // Two minutes later: a page that plays writes at least once a minute.
  await reopen({ edit: `(r) => { for (const f of ['lastTickMs', 'savedMs']) if (r[f]) r[f] -= 120000; }` });
  const waits = await owed(0);
  t.ok('the running balance was on the disk', waits >= 50, `${waits}`);
  await wait(1500);
  t.equal('paused: no payment', payments(mark), []);
  await press();
  await settle();
  paidOnce('the press', payments(mark), { sats: waits, who: 'Host 0', k: 0 });
});

section(18, 'No debt builds up against a wallet that cannot pay', async (t, { one, legs, plays, press, pause, tapRow, wallet, fresh, hear, hearAndPause, payments, settle }) => {
  await fresh();
  await hear(0);
  await wallet('refuse');
  const mark = legs.length;
  await tapRow(1); // from one item to the next, with no pause between
  await plays();
  await settle();
  t.equal('refused as its item left the player: asked once', payments(mark).filter((p) => p.to['Host 0']).length, 1);
  await wallet('ok');
  const next = legs.length;
  await pause();
  await press();
  await settle();
  t.equal('…and no press on another item tries it again, as before', payments(next).filter((p) => p.to['Host 0']), []);
  // Refused while its item is IN the player, and only then paused: the sats are part of the
  // balance that the item goes on collecting, so the next press tries them once more, as the
  // pause did before. Refused again, they stay with their item.
  await fresh();
  await hearAndPause(0);
  await wallet('refuse');
  const asked = legs.length;
  const tries = (from) => payments(from).filter((p) => p.to['Host 0']).length;
  await press();
  for (let n = 0; n < 60 && legs.length === asked; n++) await wait(100);
  await wait(300);
  await pause();
  t.equal('refused at the press on its own item: asked once', tries(asked), 1);
  await tapRow(1);
  await plays();
  await settle();
  t.equal('…the next press, on another item, tries once more', tries(asked), 2);
  await wallet('ok');
  const later = legs.length;
  await pause();
  await press();
  await settle();
  t.equal('…and no press after that one does, also when the wallet can pay again', tries(later), 0);
  await fresh({ seed: { 'e2e:wallet': 'none' } });
  await hear(0);
  await wait(8000); // the 10 s that a press waits for a wallet are over
  await pause();
  const none = legs.length;
  await one.js('(window.webln = window.__webln, 1)');
  await tapRow(1);
  await plays();
  await settle();
  t.equal('heard with no wallet connected: a wallet that comes later does not pay it at the next press', payments(none).filter((p) => p.to['Host 0']), []);
});

section(19, 'A link that plays another show is no press: the first show\'s sats wait for the listener', async (t, { one, legs, nowK, plays, press, pause, tapRow, owed, editRecords, fresh, hearAndPause, payments, settle, paidOnce }) => {
  await fresh();
  await hearAndPause(0);
  const waits = await owed(0);
  const mark = legs.length;
  // This browser lets a page start sound by itself, so the link plays.
  await one.send('Page.navigate', { url: `${APP}/?podcast=${OFF_SHOW.podcastGuid}&episode=${OFF_EPISODES[0].guid}&t=30` });
  await one.until('document.readyState === "complete"');
  t.ok('the link plays the other show', await plays() && await nowK() === 9, `${await nowK()}`);
  await wait(4000);
  t.equal('…and sends nothing', payments(mark), []);
  await pause();
  await press();
  await settle();
  paidOnce('the listener\'s own press', payments(mark), { sats: waits, who: 'Host 0', k: 0 });
  // The same page a day later, and the item that is pressed names nobody, so no new item
  // opens in the engine that would clean the old balance up.
  await fresh({ extra: [NOBODY] });
  await hearAndPause(0);
  const old = legs.length;
  await editRecords(`(r) => { for (const f of ['lastTickMs', 'savedMs']) r[f] -= 25 * 3600000; }`);
  await tapRow(5);
  t.ok('an item that names nobody plays', await plays() && await nowK() === 5, `${await nowK()}`);
  await settle();
  t.equal('…and the balance of more than a day ago is not sent', payments(old), []);
});

section(20, 'A page that slept while another page sent its sats does not send them again', async (t, { one, legs, plays, press, pause, owed, records, editRecords, fresh, openShow, hearAndPause, payments, settle, paidOnce, secondTab }) => {
  // A computer that sleeps: no timer of the page runs, and then the clock is minutes later.
  // (Chrome's own `frozen` state is no use here: it pauses the sound too.)
  await one.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
    const [every, now] = [window.setInterval.bind(window), Date.now.bind(Date)];
    window.__asleep = false; window.__skew = 0;
    window.setInterval = (f, ms, ...a) => every((...x) => { if (!window.__asleep) f(...x); }, ms, ...a);
    Date.now = () => now() + window.__skew;
  })()` });
  await fresh();
  await hearAndPause(0);
  await press(); // the second look of this press is due 91 s from now
  const two = await secondTab();
  for (let n = 0; n < 80 && await owed(0) < 60; n++) await wait(250); // the engine writes every 10 s
  const place = () => one.js(`${AU}.currentTime`);
  const from = await place();
  await one.js('(window.__asleep = true, 1)');
  await openShow(two);
  const written = (await records(two))[0]?.savedMs;
  await wait(2500);
  t.equal('tab one sleeps: it writes nothing', (await records(two)).map((r) => r.savedMs), [written]);
  await editRecords(`(r) => { r.savedMs -= 120000; r.lastTickMs -= 120000; }`, two); // two minutes later
  const mark = legs.length;
  const waits = await owed(0, '', two);
  t.ok('its running balance is on the disk', waits >= 60, `${waits}`);
  await press(two);
  await settle();
  paidOnce('the press in tab two', payments(mark), { sats: waits, who: 'Host 0', k: 0 });
  await pause(two);
  const left = await owed(0, '', two);
  // Tab one wakes, two minutes later, with ▶ still on.
  const woke = legs.length;
  await one.js('(window.__skew = 120000, window.__asleep = false, 1)');
  t.ok('tab one wakes and still plays', await plays());
  await wait(3500);
  await pause();
  await press();
  await settle();
  const sent = payments(woke).reduce((n, p) => n + p.sats, 0);
  const heard = Math.ceil((await place()) - from) * 10;
  t.ok('…it sends the seconds heard since, never the ones that tab two sent', sent <= heard + left + 30, `${sent} sent, ${heard} heard since, ${left} left by tab two, ${waits} already sent`);
});

section(15, 'Another account\'s sats stay with that account', async (t, { legs, press, records, owed, fresh, reopen, hearAndPause, payments, settle }) => {
  await fresh();
  await hearAndPause(0);
  const mark = legs.length;
  const waits = await owed(0);
  await reopen({ edit: `(r) => { r.npub = 'npub1someoneelse'; }` });
  await press();
  await settle();
  t.equal('nobody is signed in: the other account\'s balance is not paid from this wallet', payments(mark), []);
  t.ok('…and it is still there for them', (await records()).some((r) => r.npub === 'npub1someoneelse' && Math.floor(r.buckets[''] / 1000) === waits), JSON.stringify(await records()));
});

section(16, 'A balance that an older version saved: it is kept, and sent only for its own item', async (t, { legs, plays, tapRow, fresh, payments, settle, paidOnce }) => {
  const legacy = (k) => ({ 'bmb:stream_pending': JSON.stringify({ key: `${SHOW.podcastGuid}::${guid(k)}`, buckets: { '': 25_000 }, lastTickMs: Date.now(), lastPositionSec: 3, lastSettleMs: Date.now(), posCarryMs: 0, billedMs: 100_000 }) });
  await fresh({ seed: legacy(0) });
  const mark = legs.length;
  await tapRow(0);
  await plays();
  await settle();
  paidOnce('its own item', payments(mark), { sats: 25, who: 'Host 0', k: 0 });
  await fresh({ seed: legacy(0) });
  const other = legs.length;
  await tapRow(1);
  await plays();
  await settle();
  t.equal('another item: not sent to that item\'s receivers', payments(other), []);
});

/** With SHOTS=<folder>: the page as a phone and as a desktop show it. */
async function shoot(one, name) {
  if (!SHOTS) return;
  for (const [size, metrics] of [['desktop', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false }], ['phone', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true }]]) {
    await one.send('Emulation.setDeviceMetricsOverride', metrics);
    await wait(700);
    await one.js(`(() => { const e = document.querySelector('[data-menu-row="missed"]'); if (e) { e.scrollIntoView({ block: 'start' }); window.scrollBy(0, -140); } return 1; })()`);
    await wait(300);
    const s = await one.send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(SHOTS, `${name}-${size}.png`), Buffer.from((s.result ?? s).data, 'base64'));
  }
}
/** What the meter says under the big player, opened for the look: waits until its line is `want` (null: no line). */
async function shortLine(one, want, look = async () => null) {
  await one.js(`(document.querySelector('${MINI_BAR}').click(), 1)`);
  await one.until(`!!${METER}`, 5000, 50);
  const ok = await one.until(`${SHORT_LINE} === ${JSON.stringify(want)}`, 3000, 50);
  const got = { ok, line: await one.js(SHORT_LINE), meter: await one.js(METER), seen: await look() };
  for (const type of ['keyDown', 'keyUp']) await one.send('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await one.until(`!${METER}`, 3000, 50);
  await wait(400);
  return got;
}

section(21, 'One receiver is not reached: what arrived is counted, and the meter says who got nothing', async (t, { one, legs, press, pause, tapRow, plays, owed, editRecords, wallet, fresh, hearAndPause, payments, settle }) => {
  /** What "Streamed so far" reads, oldest first. */
  const log = () => one.js(`Object.keys(localStorage).filter((k) => k.startsWith('bmb:streamed')).flatMap((k) => JSON.parse(localStorage.getItem(k))).reverse()`);
  /** 30 sats wait for item 0: 27 for the host, 3 for the helper. */
  const thirty = async () => { await hearAndPause(0); await editRecords(`(r) => { r.buckets[''] = 30000; }`); };
  const keys = () => one.js(`Object.keys(localStorage).map((k) => k.replace(/^(bmb:stream_pending:).*/, '$1')).filter((k) => k !== 'e2e:wallet').sort()`);

  // A whole payment first: it makes the log, and every key that a payment writes.
  await fresh();
  await thirty();
  await press();
  await settle();
  await pause();
  const none = await shortLine(one, null);
  t.equal('all arrived: 30 sats in the log, and no line', [(await log()).map((e) => e.sats), none.line, /^≋ streaming/.test(none.meter)], [[30], null, true]);
  const [had, [whole]] = [await keys(), await log()];

  await editRecords(`(r) => { r.buckets[''] = 30000; }`);
  await wallet('refuse-helper');
  let mark = legs.length;
  await press();
  await settle();
  const asked = payments(mark);
  t.equal('the wallet was asked for both shares', [asked.length, asked[0]?.to], [1, { 'Host 0': 27, 'Host 0 helper': 3 }]);
  const said = await shortLine(one, '3 sats did not reach Host 0 helper', async () => {
    await wait(900);
    await shoot(one, 'meter-short');
    return one.js(`(() => { const e = document.querySelector('[data-fullscreen-player] [data-stream-short]'); if (!e) return null; const r = e.getBoundingClientRect(); return { in: r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth, cut: e.scrollWidth > e.clientWidth, page: document.documentElement.scrollWidth - document.documentElement.clientWidth }; })()`);
  });
  t.ok('the meter says who got nothing, and how much', said.ok, said.line);
  t.ok('…on the screen of a phone, and nothing is cut off', said.seen?.in && !said.seen.cut && said.seen.page === 0, JSON.stringify(said.seen));
  t.ok('…and it is no stop: streaming goes on', /^≋ streaming 600 sats\/min/.test(said.meter) && !/⚠/.test(said.meter), said.meter);
  t.equal('the log counts the 27 that arrived', (await log()).map((e) => [e.sats, e.ok]), [[30, true], [27, true]]);
  t.equal('…in the same fields as a whole payment', Object.keys((await log())[1] ?? {}).sort(), Object.keys(whole).sort());
  t.equal('…and the disk has no new key', await keys(), had);

  await pause();
  await wallet('ok');
  mark = legs.length;
  const since = await owed(0);
  await press();
  await settle();
  t.equal('the next payment holds only what was heard since', payments(mark).map((p) => p.sats), since >= 10 ? [since] : []);
  { const now = await shortLine(one, null); t.ok('…and it arrived whole, so the line is gone', now.ok, now.line); }

  // A wallet that gave no answer: it may have paid, so nobody may say that it did not.
  await pause();
  await editRecords(`(r) => { r.buckets[''] = 30000; }`);
  await wallet('lose-helper');
  await press();
  await settle();
  { const now = await shortLine(one, '3 sats to Host 0 helper may or may not have arrived (no answer came)'); t.ok('no answer: the line says that nobody knows', now.ok, now.line); }
  t.equal('…and the log counts what surely arrived', (await log()).at(-1)?.sats, 27);

  // An item is paid when the next one plays already: the line goes along, for that one item.
  await fresh({ rate: 60 }); // 10 sats, the floor, take 10 seconds
  await thirty();
  await wallet('refuse-helper');
  await tapRow(1);
  t.ok('item 1 plays', await plays());
  await settle();
  { const now = await shortLine(one, '3 sats did not reach Host 0 helper'); t.ok('item 0 is paid while item 1 plays, and the line says it there', now.ok, now.line); }
  const sent = legs.length;
  await tapRow(0);
  { const now = await shortLine(one, null); t.ok('the item after that says no more of it', now.ok, now.line); }
  t.equal('…with no payment in between', legs.length, sent);
});

// --- the list of what did not arrive (alpha) ---------------------------------------------------
const MISSED_ROW = `document.querySelector('[data-menu-row="missed"]')`;
/** What the list says: the sum, a line for each receiver, the words under it, and its buttons. */
const MISSED = `(() => { const row = ${MISSED_ROW}; if (!row) return null; const all = row.parentElement; const text = (e) => e.textContent.replace(/\\s+/g, ' ').trim();
  return { lines: [...all.querySelectorAll('[data-missed-list] li')].map((li) => [...li.children].map(text).join(' | ')), said: text(all.querySelector('[data-missed-said]')), buttons: [...all.querySelectorAll('button')].map(text).filter((x) => /^(Try|Clear)/.test(x)) }; })()`;
const missedButton = (label) => `[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === '${label}')`;
const missedKeys = `Object.keys(localStorage).filter((k) => k.startsWith('bmb:stream_missed'))`;
/** The clock of these sections: 1 sat a second, so that what is heard on the way stays under the 10 sats that go out. */
const SLOW = { rate: 60, extra: CASES };
/** Item `k` is paid `sats`, by a press on play, and then it is paused again. */
async function hundred({ one, legs, tapRow, plays, pause, press, editRecords, settle }, k, sats = 100) {
  // The engine counts once a second, and on a busy machine it knows the payee late. Without a record on the disk
  // nothing would be paid, and a check that "nothing" came of it would be green.
  const waits = (held) => one.until(`Object.keys(localStorage).some((x) => { const r = x.startsWith('bmb:stream_pending') && JSON.parse(localStorage.getItem(x)); return r && r.key.endsWith('${guid(k)}') && (${!held} || !r.open); })`, 10000, 100);
  await tapRow(k);
  await plays();
  if (!await waits(false)) throw new Error(`item ${k} plays, and no second of it was counted`);
  await wait(500);
  await pause();
  if (!await waits(true)) throw new Error(`item ${k} is paused, and its balance is not on hold`);
  const mark = legs.length;
  await editRecords(`(r) => { if (r.key.endsWith('${guid(k)}')) r.buckets[''] = ${sats * 1000}; }`);
  await press();
  for (let i = 0; i < 50 && !legs.slice(mark).some((l) => l.b?.episode_guid === guid(k)); i++) await wait(100);
  if (!legs.slice(mark).some((l) => l.b?.episode_guid === guid(k))) throw new Error(`item ${k}: the wallet was not asked`);
  await settle();
  await pause();
}
const wordsOf = (L) => L.one.js(MISSED);
const openList = async (L) => { await goSettings(L.one.js, 'wallet'); await wait(500); };

alphaSection(22, 'What did not arrive stands on a list, and one press tries all of it one time', async (t, L) => {
  const { one, legs, press, pause, settle, fresh, setAddresses } = L;
  await fresh(SLOW);
  await openList(L);
  t.equal('nothing missed: no box', await wordsOf(L), null);
  await leaveSettings(one.js);
  for (const k of [10, 11, 12, 13]) await hundred(L, k);
  const hosts = legs.filter((l) => l.to === node(991));
  t.equal('the host got a share of each, and the bands none', [hosts.length, hosts.every((l) => l.sats === 3), legs.some((l) => /^singer/.test(l.to))], [4, true, false]);
  const last = await shortLine(one, '97 sats did not reach Singer D');
  t.ok('the meter says it of the last one', last.ok, last.line);
  await openList(L);
  const list = await wordsOf(L);
  t.equal('a line for each receiver: who, how many sats, which show, why', list?.lines.map((x) => x.replace(/ · (just now|\d+m ago)$/, '')).sort(), [
    'Band A97 sats | E2E Held Show · no route to this wallet', 'Band B97 sats | E2E Held Show · no route to this wallet',
    'Singer C97 sats | E2E Held Show · the address does not answer', 'Singer D97 sats | E2E Held Show · the address does not answer',
  ]);
  t.equal('…and one button for all of it', list?.buttons, ['Try all again once', 'Clear']);
  t.ok('the sum is on the row', /388 sats · 4 recipients/.test(await one.js(`${MISSED_ROW}.textContent`)), await one.js(`${MISSED_ROW}.textContent`));
  const small = await one.js(`[...document.querySelectorAll('button')].filter((b) => /^(Try all|Clear)/.test(b.textContent.trim())).map((b) => { const r = b.getBoundingClientRect(); return Math.min(r.width, r.height); })`);
  t.ok('the two buttons are large enough for a thumb, and the page is not too wide', small.every((n) => n >= 44) && await one.js('document.documentElement.scrollWidth - document.documentElement.clientWidth') === 0, JSON.stringify(small));
  await shoot(one, 'list');

  // Only the press sends: not the wait, not the addresses that answer again, not a press on play.
  setAddresses(true);
  let mark = legs.length;
  await press();
  await settle();
  await pause();
  t.equal('a press on play sends nothing of the list', legs.slice(mark).filter((l) => l.to !== node(991) && !GONE[l.to] && l.sats === 97).length, 0);
  t.equal('…and the list stays', (await wordsOf(L))?.lines.length, 4);

  // A press that cannot start is not the one try.
  await one.js(`(window.webln = undefined, 1)`);
  mark = legs.length;
  await one.tap(missedButton('Try all again once'));
  t.ok('no wallet: it says so', await one.until(`${MISSED}?.said === 'No wallet is connected, so nothing was sent. The list stays.'`, 3000, 100), JSON.stringify(await wordsOf(L)));
  await one.js(`(window.webln = window.__webln, Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false }), 1)`);
  await one.tap(missedButton('Try all again once'));
  t.ok('offline: it says so', await one.until(`${MISSED}?.said === 'You are offline, so nothing was sent. The list stays.'`, 3000, 100), JSON.stringify(await wordsOf(L)));
  t.equal('…nothing went out, and the list stays', [legs.length - mark, (await wordsOf(L))?.lines.length], [0, 4]);
  await one.js(`(delete navigator.onLine, 1)`);

  // The one try. Two presses in one moment are one.
  const logged = await one.js(`JSON.parse(localStorage.getItem('bmb:streamed:guest')).length`);
  mark = legs.length;
  await one.js(`(() => { const b = ${missedButton('Try all again once')}; b.click(); b.click(); return 1; })()`);
  t.ok('it says what came of it, one time', await one.until(`${MISSED}?.said === 'Sent 194 of 388 sats. 194 sats did not reach Band B and Band A: no route to this wallet.'`, 15000, 100), JSON.stringify(await wordsOf(L)));
  const tries = legs.slice(mark);
  t.equal('each share was tried one time, with its own sats, to its own receiver', tries.map((l) => [l.to, l.sats]).sort(), [[node(810), 97], [node(820), 97], ['singer-c', 97], ['singer-d', 97]].sort());
  t.equal('the list was off the disk at each of them', tries.map((l) => l.listed), [0, 0, 0, 0]);
  const a = tries.find((l) => l.to === node(810))?.b;
  t.equal('…and the payment names the item that it was for', [a?.episode_guid, a?.remote_item_guid, a?.podcast, a?.value_msat_total, a?.action], [guid(10), guid(10), SHOW.title, 97000, 'stream']);
  t.equal('the list is empty, and no button is left', [(await wordsOf(L))?.lines, (await wordsOf(L))?.buttons, await one.js(`${missedKeys}.length`)], [[], [], 0]);
  t.equal('what arrived counts as sent', (await one.js(`JSON.parse(localStorage.getItem('bmb:streamed:guest'))`)).slice(0, -logged).map((e) => [e.sats, e.ok]), [[97, true], [97, true]]);
  await shoot(one, 'list-after');
  await leaveSettings(one.js);
  await openList(L);
  t.equal('…and the next look at the page has no box', await wordsOf(L), null);
  mark = legs.length;
  await L.openShow();
  await wait(3000);
  t.equal('a start of the app sends nothing', legs.length, mark);
});

alphaSection(23, 'The list in two tabs is paid once, and a phone that ends the page sends nothing later', async (t, L) => {
  const { one, legs, fresh, reopen, secondTab, setAddresses } = L;
  await fresh(SLOW);
  await hundred(L, 12);
  await hundred(L, 12);
  const two = await secondTab();
  await L.openShow(two);
  await goSettings(two.js, 'wallet');
  await openList(L);
  const both = [await wordsOf(L), await two.js(MISSED)].map((x) => x?.lines.map((l) => l.replace(/ · [^·]*$/, '')));
  t.equal('two misses of one receiver are one line, in both tabs', both, Array(2).fill(['Singer C194 sats | E2E Held Show · the address does not answer']));
  t.ok('…that says how often', /2 times, last/.test((await wordsOf(L))?.lines[0]), (await wordsOf(L))?.lines[0]);
  let mark = legs.length;
  await reopen();
  await wait(3000);
  t.equal('the app starts again: nothing of the list goes out', legs.length, mark);
  setAddresses(true);
  await openList(L);
  mark = legs.length;
  await Promise.all([one, two].map((tab) => tab.js(`(${missedButton('Try all again once')}.click(), 1)`)));
  await wait(4000);
  t.equal('a press in each tab: one payment', legs.slice(mark).map((l) => [l.to, l.sats]), [['singer-c', 194]]);
  t.equal('both lists are empty', [(await wordsOf(L))?.lines ?? [], (await two.js(MISSED))?.lines ?? []], [[], []]);
});

alphaSection(24, 'Who is paid at the second try, what is not on the list, and Clear', async (t, L) => {
  const { one, legs, fresh, wallet, setAddresses, setPayees } = L;
  const host = CASES[0].value.recipients[1];
  await fresh(SLOW);
  setAddresses(true);
  await hundred(L, 10);
  await openList(L);
  setPayees(10, [{ name: 'Band A', type: 'node', address: node(811), split: 97 }, host]);
  await wallet('refuse');
  await one.tap(missedButton('Try all again once'));
  t.ok('an empty wallet: it says so', await one.until(`${MISSED}?.said === 'Nothing was sent. 97 sats stay on the list: not enough sats in your wallet.'`, 8000, 100), JSON.stringify(await wordsOf(L)));
  t.equal('…and the list and its button stay', [(await wordsOf(L))?.lines.length, (await wordsOf(L))?.buttons], [1, ['Try all again once', 'Clear']]);
  await shoot(one, 'list-empty-wallet');
  await wallet('ok');
  let mark = legs.length;
  await one.tap(missedButton('Try all again once'));
  t.ok('the feed has a new address for the same receiver: that one is paid', await one.until(`${MISSED}?.said === 'Sent all 97 sats.'`, 8000, 100), JSON.stringify(await wordsOf(L)));
  t.equal('…and no other', legs.slice(mark).map((l) => [l.to, l.sats]), [[node(811), 97]]);

  await leaveSettings(one.js);
  setPayees(10, CASES[0].value.recipients);
  await hundred(L, 10);
  await openList(L);
  setPayees(10, [{ name: 'Somebody else', type: 'node', address: node(812), split: 97 }, host]);
  mark = legs.length;
  await one.tap(missedButton('Try all again once'));
  await one.until(`/^Sent 0 of 97 sats/.test(${MISSED}?.said ?? '')`, 8000, 100);
  t.equal('somebody else in its place: the one who missed it is asked, and nobody else', legs.slice(mark).map((l) => l.to), [node(810)]);

  await leaveSettings(one.js);
  setPayees(10, CASES[0].value.recipients);
  await hundred(L, 10);
  await openList(L);
  const raw = await one.js(`localStorage.getItem('bmb:stream_missed:guest')`);
  mark = legs.length;
  await one.tap(missedButton('Clear'));
  await wait(500);
  t.equal('Clear: no list, no box, no payment', [await one.js(`${missedKeys}.length`), await wordsOf(L), legs.length - mark], [0, null, 0]);
  /** The page reads `text` from the disk. */
  const reads = async (text) => { await one.js(`(localStorage.setItem('bmb:stream_missed:guest', ${JSON.stringify(text)}), 1)`); await leaveSettings(one.js); await openList(L); return wordsOf(L); };
  const edited = (fn) => { const list = JSON.parse(raw); fn(list[0]); return JSON.stringify(list); };
  t.equal('the same list from the disk is there again', (await reads(raw))?.lines.length, 1);
  t.equal('an entry of 15 days ago is not', await reads(edited((m) => { m.balance.savedMs -= 15 * 86_400_000; })), null);
  t.equal('nor one with no whole amount, or with a second receiver', [await reads(edited((m) => { m.balance.buckets[''] = 1500; })), await reads(edited((m) => { m.balance.payees[''].value.recipients.push(host); }))], [null, null]);
  await one.js(`(localStorage.removeItem('bmb:stream_missed:guest'), localStorage.setItem('bmb:stream_missed:npub1somebodyelse', ${JSON.stringify(raw)}), 1)`);
  await leaveSettings(one.js);
  await openList(L);
  t.equal('the list of another account is not shown', await wordsOf(L), null);
  await one.js(`localStorage.removeItem('bmb:stream_missed:npub1somebodyelse')`);

  // No answer is not "did not arrive", and a payment that reached nobody goes back to the balance. One of both is
  // not given back, so the share that surely failed is on the list.
  await leaveSettings(one.js);
  await wallet('odd-helper');
  await hundred(L, 0, 30);
  const odd = await shortLine(one, '3 sats to Host 0 helper may or may not have arrived (no clear answer came)');
  t.ok('an error that nobody knows: the meter does not say "did not reach"', odd.ok, odd.line);
  await wallet('lose-helper');
  await hundred(L, 0, 30);
  await wallet('refuse');
  await hundred(L, 1);
  t.equal('that, no answer, or nobody reached: nothing on the list', await one.js(`${missedKeys}.length`), 0);
  await wallet('lost');
  await hundred(L, 10);
  t.equal('one surely failed and the other gave no answer: the first is on it', await one.js(`JSON.parse(localStorage.getItem('bmb:stream_missed:guest') ?? '[]').map((m) => m.balance.buckets[''])`), [97000]);
});

// ---------------------------------------------------------------------------------------------
const all = checker();
let fails = 0;
await Promise.all(Array.from({ length: Math.max(1, SIDE) }, async () => {
  for (let s = sections.shift(); s; s = sections.shift()) {
    const lines = [];
    const t = checker((l) => lines.push(l));
    const from = Date.now();
    try {
      const L = await listener(t);
      await s.run(t, L);
      await L.close();
    } catch (e) { t.fail('the section ran to its end', e.stack); }
    fails += t.fails;
    console.log(`\n${s.n}. ${s.name} (${Math.round((Date.now() - from) / 1000)} s)\n${lines.join('\n')}`);
  }
}));
all.equal('no exception in the page', pageErrors, []);
fails += all.fails;
console.log(fails ? `\n${fails} held-sats check(s) FAILED.` : '\nAll held-sats checks passed.');
host.closeAllConnections();
host.close();
await exit(fails ? 1 : 0);
