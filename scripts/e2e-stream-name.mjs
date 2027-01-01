// The name on a streamed payment is the streaming section's own choice (docs/streaming.md,
// "Whose name a streamed payment carries"). Every check reads the boostagram that the wallet
// was asked to send.
//
// Usage:
//   npm run build && npm run e2e:server -- start -p 4010      # in another terminal
//   APP_URL=http://127.0.0.1:4010 npm run e2e:streamname
//   ONLY=1,3 runs those sections; SIDE=1 runs them one after the other (default: 6 at a time,
//   in ONE browser, each with its own storage and wallet); SHOTS=<dir> saves pictures
//   RECEIPTS=1 for a build with NEXT_PUBLIC_STREAM_RECEIPTS=1, BRAND=boostmebuddy for a Buddy build
//   ALPHA=1 with ONLY=17,18,19 for an alpha build: only there the button "None" is on the screen
//   (`-- --shots-only` takes the pictures and checks nothing, also of a build without the choice)
//
// Chad, 2026-12-23: "in bmb this setting is also applied to your streaming sats which is nice
// but I think that setting should be set in the streaming section and not rely on the setting
// in the Boostagram section".
//
// NO MONEY: the wallet is a WebLN stand-in that hands each keysend to this script and pays
// nothing. Every `/api/*` is answered here, the audio is silence from this machine, and the
// one relay is `local-relay.mjs`, so no payment, note or feed read leaves the machine.
import { createServer } from 'node:http';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { finalizeEvent, generateSecretKey, getPublicKey, nip19, nip44 } from 'nostr-tools';
import { MINI_BAR, PICK_WEBLN, SEEN_WHATS_NEW, checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { createRelay } from './local-relay.mjs';
import { localAppUrl } from './local-target.mjs';
import { POSTS, goSettings, leaveSettings, openFineTune, postCell } from './settings-nav.mjs';

const APP = localAppUrl('http://127.0.0.1:4010');
await requireApp(`${APP}/privacy`, `Nothing is serving ${APP}.`);
const ONLY = (process.env.ONLY ?? '').split(',').filter(Boolean);
const SIDE = Number(process.env.SIDE ?? 6);
const SHOTS = process.env.SHOTS ?? '';
const SHOTS_ONLY = process.argv.includes('--shots-only');
const ALPHA = process.env.ALPHA === '1';
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const sections = [];
const section = (n, name, run) => { if (!ONLY.length || ONLY.includes(String(n))) sections.push({ n, name, run }); };

// --- a listener with a key, and their relay ---------------------------------------------------
const sk = generateSecretKey();
const pk = getPublicKey(sk);
const npub = nip19.npubEncode(pk);
const self = nip44.v2.utils.getConversationKey(sk, pk);
const relay = createRelay({ port: 0, log: null });
const RELAY = `ws://127.0.0.1:${await relay.ready}`;
const ANON = { boostmebitch: 'boostmebitch.com user', boostmebuddy: 'boostmebuddy.com user' }[process.env.BRAND ?? 'boostmebitch'];

// --- the audio host: 30 minutes of 8 kHz silence -----------------------------------------------
const AUDIO = Buffer.alloc(44 + 8000 * 1800, 128);
AUDIO.write('RIFF', 0); AUDIO.writeUInt32LE(AUDIO.length - 8, 4); AUDIO.write('WAVEfmt ', 8);
AUDIO.writeUInt32LE(16, 16); AUDIO.writeUInt16LE(1, 20); AUDIO.writeUInt16LE(1, 22);
AUDIO.writeUInt32LE(8000, 24); AUDIO.writeUInt32LE(8000, 28); AUDIO.writeUInt16LE(1, 32); AUDIO.writeUInt16LE(8, 34);
AUDIO.write('data', 36); AUDIO.writeUInt32LE(AUDIO.length - 44, 40);
const host = createServer((req, res) => {
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'range', 'access-control-expose-headers': 'content-range, content-length, accept-ranges' };
  if (req.method === 'OPTIONS') { res.writeHead(204, cors); res.end(); return; }
  const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? '');
  const from = m ? Number(m[1]) : 0;
  const to = m && m[2] ? Math.min(Number(m[2]), AUDIO.length - 1) : AUDIO.length - 1;
  res.writeHead(m ? 206 : 200, {
    ...cors, 'content-type': 'audio/wav', 'accept-ranges': 'bytes', 'content-length': to - from + 1,
    ...(m ? { 'content-range': `bytes ${from}-${to}/${AUDIO.length}` } : {}),
  });
  res.end(AUDIO.subarray(from, to + 1));
});
await new Promise((r) => host.listen(0, '127.0.0.1', r));
const HOST = `http://127.0.0.1:${host.address().port}`;

// --- the show, and an album song in its second episode ------------------------------------------
const node = (n) => `02${String(n).padStart(64, '0')}`;
const pays = (name, n) => ({ type: 'lightning', method: 'keysend', recipients: [{ name, type: 'node', address: node(n), split: 100 }] });
const guid = (k) => `bada5500-0000-4000-8000-0000000001${String(k).padStart(2, '0')}`;
const SHOW = { id: 900950, podcastGuid: 'bada5500-0000-4000-8000-000000000001', title: 'E2E Name Show', author: 'e2e', medium: 'podcast', url: 'https://feeds.example.invalid/n1.xml', value: pays('Show', 90) };
// The first minute of the item, from a feed that says it is music.
const SONG_END = 60;
const SONG = { startTime: 0, duration: SONG_END, feedMedium: 'music', remotePercentage: 100, title: 'Song', feedTitle: 'Album', remoteItem: { feedGuid: 'bada5500-0000-4000-8000-000000000201', itemGuid: guid(71) }, value: pays('Artist', 31) };
const item = (k, extra = {}) => ({
  id: 99600 + k, guid: guid(k), podcastGuid: SHOW.podcastGuid, feedId: SHOW.id, title: `Name item ${k}`, episode: k + 1,
  duration: 1800, enclosureUrl: `${HOST}/long.wav?k=${k}`, enclosureType: 'audio/wav', value: pays(`Host ${k}`, k + 1), ...extra,
});
// As the feed says it: the window names the song, and `/api/value-splits` finds the receiver.
const EPISODES = [item(0), item(1, { valueTimeSplits: [{ ...SONG, value: undefined, feedMedium: undefined }] })];

const AU = `document.querySelector('${MINI_BAR} audio')`;
const DIALOG = `[...document.querySelectorAll('[role="dialog"]:not([data-fullscreen-player])')].at(-1)`;
const button = (re) => `[...document.querySelectorAll('${MINI_BAR} button')].find((b) => ${re}.test(b.getAttribute('aria-label') ?? ''))`;
// In the show's dialog, or on Settings › Wallet and payments.
const CHOICE = `(${DIALOG} ?? document.querySelector('[data-settings-group="wallet"]'))?.querySelector('[data-stream-name]')`;
const pick = (label, inside = CHOICE) => `[...(${inside}?.querySelectorAll('button[aria-pressed]') ?? [])].find((b) => b.textContent.trim() === ${JSON.stringify(label)})`;

const chrome = await launchChrome({
  name: 'streamname', autoplay: true,
  args: ['--disable-gpu', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'],
});
const pageErrors = [];

/** The keys that a build before 2026-12-24 has for each of the three boost choices. */
const OLD = {
  mine: { 'bmb:share_nostr': '1', 'bmb:share_nostr_as': 'self' },
  anonymous: { 'bmb:share_nostr': '1', 'bmb:share_nostr_as': 'site' },
  off: { 'bmb:share_nostr': '0', 'bmb:share_nostr_as': 'self' },
};
const SIGNED_IN = { 'bmb:npub': npub, 'bmb:signer': 'nip07', 'bmb:relays': JSON.stringify([RELAY]), [`bmb:sender_name:${npub}`]: 'Chad Test' };

const MINE = 'Chad Test, key, stream';
const HIDDEN = `${ANON}, no key, stream`;
/** "None": the record has no `sender_name` at all, and says that it stays off Nostr. */
const NONE = 'no name, no key, stream, nostr false';

async function listener(t, n) {
  const opened = Date.now();
  const space = await chrome.openSpace();
  /** Every keysend that the page asked its wallet for. */
  const legs = [];
  /** The kinds that the page asked its signer for. */
  const signed = [];
  const tab = await space.openTab();
  const { send, js, until, tap, on } = tab;
  on(async (m) => {
    if (m.method === 'Runtime.exceptionThrown') { pageErrors.push(`section ${n}, ${Math.round((Date.now() - opened) / 1000)} s: ${(m.params.exceptionDetails?.exception?.description ?? '').slice(0, 200)}`); return; }
    if (m.method === 'Runtime.bindingCalled' && m.params.name === '__leg') { legs.push(JSON.parse(m.params.payload)); return; }
    if (m.method === 'Runtime.bindingCalled' && m.params.name === '__signer') {
      const { rid, fn, args } = JSON.parse(m.params.payload);
      let out = null, err = null;
      if (fn === 'signEvent') signed.push(args[0]?.kind);
      try {
        out = fn === 'getPublicKey' ? pk : fn === 'signEvent' ? finalizeEvent(args[0], sk)
          : fn === 'encrypt' ? nip44.v2.encrypt(args[1], self) : nip44.v2.decrypt(args[1], self);
      } catch (e) { err = String(e?.message ?? e); }
      await js(`window.__signed?.(${JSON.stringify(rid)}, ${JSON.stringify(out)}, ${JSON.stringify(err)})`);
      return;
    }
    if (m.method !== 'Fetch.requestPaused') return;
    const { requestId, request } = m.params;
    const u = new URL(request.url);
    const asked = [...u.searchParams.values()];
    const ep = EPISODES.find((e) => asked.includes(e.guid) || asked.includes(String(e.id)));
    const signs = /^\/api\/(nostr|lightning)\//.test(u.pathname);
    const answer = signs ? { error: 'e2e' } : {
      '/api/by-guid': { podcast: SHOW }, '/api/feed': { podcast: SHOW, episodes: EPISODES }, '/api/audio-probe': { status: 206 },
      '/api/value-splits': { splits: ep?.valueTimeSplits ? [SONG] : [] },
      '/api/item-value': { read: true, value: ep?.value ?? null, valueTimeSplits: ep?.valueTimeSplits },
      '/api/live-shows': { items: [], unverifiedFeeds: 0, truncated: false },
    }[u.pathname] ?? {};
    await send('Fetch.fulfillRequest', {
      requestId, responseCode: signs ? 503 : 200, responseHeaders: [{ name: 'content-type', value: 'application/json' }], body: Buffer.from(JSON.stringify(answer)).toString('base64'),
    }).catch(() => {});
  });
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
    ${PICK_WEBLN}
    const waiting = new Map(); let n = 0;
    window.__signed = (rid, out, err) => { const p = waiting.get(rid); waiting.delete(rid); err ? p?.reject(new Error(err)) : p?.resolve(out); };
    const call = (fn, ...args) => new Promise((resolve, reject) => { const rid = 'r' + (++n); waiting.set(rid, { resolve, reject }); window.__signer(JSON.stringify({ rid, fn, args })); });
    window.nostr = { getPublicKey: () => call('getPublicKey'), signEvent: (e) => call('signEvent', e), nip44: { encrypt: (p, x) => call('encrypt', p, x), decrypt: (p, x) => call('decrypt', p, x) } };
    window.webln = {
      enabled: true, enable: async () => {}, isEnabled: async () => true, getInfo: async () => ({ node: { alias: 'e2e', pubkey: '${node(1)}' }, methods: ['keysend', 'getBalance'] }),
      getBalance: async () => ({ balance: 1000000, currency: 'sats' }),
      sendPayment: async () => { throw new Error('e2e: no invoice is paid here'); },
      keysend: async (a) => {
        const refused = window.__refuse;
        window.__leg(JSON.stringify({ sats: Number(a.amount), refused: !!refused, b: JSON.parse(a.customRecords?.['7629169'] ?? 'null') }));
        if (refused) throw new Error('insufficient balance');
        return { preimage: '00'.repeat(32) };
      },
    };
  })();` });
  await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/*', requestStage: 'Request' }] });
  await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
  await send('Network.setBypassServiceWorker', { bypass: true });
  for (const name of ['__leg', '__signer']) await send('Runtime.addBinding', { name });
  const width = (w, h = 844) => send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: w < 700 ? 3 : 1, mobile: w < 700 });
  await width(390);

  const get = (k) => js(`localStorage.getItem(${JSON.stringify(k)})`);
  /** The app opens on this storage, as it was left by whatever build. */
  async function open(stored, { streaming = true } = {}) {
    await send('Page.navigate', { url: `${APP}/llms.txt` });
    await until('document.readyState === "complete"');
    const all = { ...(streaming ? { 'bmb:stream_on': '1', 'bmb:stream_rate': '600', 'bmb:rail_pref': 'webln' } : {}), ...stored };
    await js(`(() => { localStorage.clear(); sessionStorage.clear(); ${SEEN_WHATS_NEW}
      for (const [k, v] of Object.entries(${JSON.stringify(all)})) localStorage.setItem(k, v); return 1; })()`);
    await load();
  }
  async function load() {
    await send('Page.navigate', { url: `${APP}/?podcast=${SHOW.podcastGuid}` });
    await until(`location.pathname.endsWith('/view') && !!document.querySelector('button[data-row-play], button[aria-label^="Play "], button[aria-label^="Resume "]')`, 20000);
    await until(`!localStorage.getItem('bmb:npub') || !!document.querySelector('button[aria-label^="Account"], button[aria-haspopup="menu"]')`, 10000);
    await wait(900);
  }
  const row = (k) => tap(`[...document.querySelectorAll('ul > li')].find((x) => [...x.querySelectorAll('*')].some((n) => n.textContent.trim() === 'Name item ${k}'))?.querySelector('button[data-row-play], button[aria-label^="Play "], button[aria-label^="Resume "]')`);
  const plays = () => until(`(() => { const a = ${AU}; return !!a && !a.paused && a.currentTime > 0.2; })()`, 15000, 50);
  const owed = () => js(`Object.keys(localStorage).filter((k) => k.startsWith('bmb:stream_pending')).flatMap((k) => Object.values(JSON.parse(localStorage.getItem(k)).buckets)).reduce((a, b) => a + b, 0) / 1000`);
  const pause = async () => {
    await tap(button('/^Pause$/'));
    await until(`${AU}?.paused === true`, 5000, 50);
    await wait(1300); // the engine's next tick puts the balance on hold
  };
  /** The song plays its last `sec` seconds, to its end, and its fixed sum goes out. After a jump
   *  the ledger wants 10 counted seconds, and a busy machine counts 8 to 10 of 12. */
  async function songEnds(sec = 16) {
    const mark = legs.length;
    await js(`${AU}.currentTime = ${SONG_END} - ${sec}; true`);
    t.ok('…the song ends', await until(`${AU}.currentTime > ${SONG_END} + 1`, (sec + 15) * 1000, 100));
    for (let i = 0; i < 24 && legs.length === mark; i++) await wait(250);
    await wait(500);
    return { sats: legs.slice(mark).reduce((n, l) => n + l.sats, 0), who: sent(mark) };
  }
  /** Item `k` plays for `ms` at 10 sats a second, then a pause: over 20 sats wait. */
  async function hear(k = 0, ms = 3200) {
    if (!(await js(`/Name item ${k}(\\D|$)/.test(document.querySelector('${MINI_BAR}')?.innerText ?? '')`))) await row(k);
    else await tap(button('/^Play$/'));
    t.ok(`item ${k} plays`, await plays());
    await wait(ms);
    await pause();
  }
  /** What the wallet was asked for since `mark`: each payment's sender, once. */
  const sent = (mark) => {
    const by = new Map();
    for (const { b } of legs.slice(mark)) by.set(b?.uuid, [b?.sender_name ?? 'no name', b?.sender_id === undefined ? 'no key' : b.sender_id === pk ? 'key' : 'another key', b?.action,
      ...(b?.sender_name === undefined ? [`nostr ${b?.nostr}`] : [])]);
    return [...by.values()].map((p) => p.join(', '));
  };
  /** A press on play sends what waits. The answer is who it says it is from. */
  async function press() {
    const mark = legs.length;
    await tap(button('/^Play$/'));
    await plays();
    for (let i = 0; i < 24 && legs.length === mark; i++) await wait(250);
    await wait(500);
    const got = sent(mark);
    await pause();
    return got;
  }
  /** Both at once: listen, and read the payment of the next press. */
  const heardAndSent = async (k = 0) => { await hear(k); return press(); };
  /** After sats heard as Anonymous went out: what is under one sat stayed behind and hides one
   *  payment more at the most (`drain`), and then the name is back. */
  async function nameComesBack(hidden = HIDDEN) {
    const got = [await heardAndSent()];
    if (got[0].join() === hidden) got.push(await heardAndSent());
    t.equal('…and the name and the key are back by the second payment', got.at(-1), [MINE]);
  }

  /** Closes what is on top: a dialog, or the settings page. */
  const escape = async () => {
    if (await js(`location.pathname.startsWith('/settings') && !document.querySelector('[role="dialog"]')`)) { await leaveSettings(js); return; }
    for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await until(`!document.querySelector('[role="dialog"]') && !(history.state?.bmbModals ?? []).length`, 4000);
    await wait(200);
  };
  const FIELD = `(${DIALOG} ?? document.querySelector('[data-settings-group="wallet"]'))?.querySelector('input[aria-label^="Sats per"]')`;
  /** The per-show dialog: "≋ STREAM" in the show's menu. */
  async function openShowDialog() {
    await tap(`document.querySelector('button[aria-label="More for this show"]')`);
    const TILE = `[...document.querySelectorAll('button[aria-haspopup="dialog"]')].find((b) => /STREAM/.test(b.textContent))`;
    await until(`!!(${TILE})`, 8000);
    await tap(TILE);
    return until(`!!(${FIELD})`, 8000);
  }
  /** Settings › Wallet and payments: the global streaming settings. */
  async function openWallet() {
    return (await goSettings(js, 'wallet')) && until(`!!(${FIELD})`, 8000);
  }
  const chosen = () => js(`${CHOICE}?.getAttribute('data-stream-name') ?? null`);
  const says = () => js(`(${CHOICE}?.innerText ?? '').replace(/\\s+/g, ' ')`);
  /** The listener opens the show's dialog and presses one of the two. */
  async function choose(label) {
    await openShowDialog();
    await tap(pick(label));
    const now = await chosen();
    await escape();
    return now;
  }
  /** The boost choice, on Settings › Nostr (the same keys as the boost window). */
  const openNostrSettings = () => goSettings(js, 'nostr');
  async function setBoosts(label) {
    t.ok(`Nostr settings opens, for "${label}"`, await openNostrSettings());
    // On a site that offers more than boosts, the button on top sets all of it: boosts alone are a row.
    if (await openFineTune(js) && await js(`!!${POSTS}`)) await tap(postCell('boosts', label === "Don't post" ? 'None' : label));
    else await tap(pick(label, `document.querySelector('[data-menu-screen="posting"]')`));
    await wait(200);
    await leaveSettings(js);
  }
  async function shot(name) {
    if (!SHOTS) return;
    const r = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(SHOTS, `${name}.png`), Buffer.from((r.result ?? r).data, 'base64'));
  }
  return {
    t, space, legs, signed, send, js, until, tap, get, open, load, hear, songEnds, press, heardAndSent, nameComesBack, pause, plays, row, owed, sent, chosen, says, choose, setBoosts,
    openShowDialog, openWallet, openNostrSettings, escape, shot, width, close: () => space.close(),
  };
}

// -----------------------------------------------------------------------------------------------
section(1, 'Update from "My feed": the name and the key still go out, whatever the boost choice is later', async (t, L) => {
  await L.open({ ...SIGNED_IN, ...OLD.mine });
  t.equal('the update keeps the choice, on its own key', await L.get('bmb:stream_name'), 'name');
  t.equal('name and key', await L.heardAndSent(), [MINE]);
  await L.setBoosts('Anonymous');
  t.equal('the boost choice is Anonymous now', await L.get('bmb:share_nostr_as'), 'site');
  t.equal('…and a streamed payment still has the name and the key', await L.heardAndSent(), [MINE]);
  await L.load();
  t.equal('…after a reload too', await L.heardAndSent(), [MINE]);
});

section(2, 'Update from "Anonymous": streamed payments stay anonymous, whatever the boost choice is later', async (t, L) => {
  await L.open({ ...SIGNED_IN, ...OLD.anonymous });
  t.equal('the update keeps the choice, on its own key', await L.get('bmb:stream_name'), 'anonymous');
  t.equal('no name and no key', await L.heardAndSent(), [HIDDEN]);
  await L.setBoosts('My feed');
  t.equal('the boost choice is My feed now', await L.get('bmb:share_nostr_as'), 'self');
  t.equal('…and a streamed payment is still anonymous', await L.heardAndSent(), [HIDDEN]);
  await L.load();
  t.equal('…after a reload too', await L.heardAndSent(), [HIDDEN]);

  // A store too full for the new key. The boost choice must not reach the disk alone: at the
  // next load the old pair of keys is all that says Anonymous.
  await L.open({ ...SIGNED_IN, ...OLD.anonymous });
  const noRoom = () => L.js(`(() => { const set = Storage.prototype.setItem;
    window.__full = true;
    Storage.prototype.setItem = function (k, v) { if (window.__full && k === 'bmb:stream_name') throw new DOMException('full', 'QuotaExceededError'); return set.call(this, k, v); }; })()`);
  await L.js(`localStorage.removeItem('bmb:stream_name')`);
  await noRoom();
  await L.setBoosts('My feed');
  t.equal('full store: the choice is not on the disk, and the boost keys there did not move', [await L.get('bmb:stream_name'), await L.get('bmb:share_nostr'), await L.get('bmb:share_nostr_as')], [null, '1', 'site']);
  await L.openNostrSettings();
  t.equal('…the boost choice counts until the reload', await L.js(`${pick('My feed', `document.querySelector('[data-menu-screen="posting"]')`)}?.getAttribute('aria-pressed') ?? null`), 'true');
  await leaveSettings(L.js);
  await L.load();
  t.equal('…and after it a streamed payment is still anonymous', await L.heardAndSent(), [HIDDEN]);
  // …and only that choice is held back: here the boost keys do not say Anonymous.
  await L.open({ ...SIGNED_IN, ...OLD.mine });
  await noRoom();
  t.equal('full store, My feed on the disk: Anonymous for streaming is in memory only, and counts', [await L.choose('Anonymous'), await L.get('bmb:stream_name')], ['anonymous', 'name']);
  await L.setBoosts("Don't post");
  t.equal('…and "Don\'t post" for boosts reaches the disk', await L.get('bmb:share_nostr'), '0');
  await L.setBoosts('Anonymous');
  t.equal('…Anonymous for boosts too', [await L.get('bmb:share_nostr'), await L.get('bmb:share_nostr_as')], ['1', 'site']);
  // A "My name" that only this tab holds must not replace an Anonymous that another tab stored.
  await L.open({ ...SIGNED_IN, ...OLD.mine });
  await noRoom();
  await L.choose('My name');
  await L.js(`window.__full = false; localStorage.setItem('bmb:stream_name', 'anonymous')`);
  t.equal('room again, and Anonymous from another tab: the next payment here has no name, with no reload', await L.heardAndSent(), [HIDDEN]);
  await L.openShowDialog();
  t.equal('…and the screen says so, with no warning about a reload', [await L.chosen(), /survive a reload/.test(await L.says())], ['anonymous', false]);
  await L.escape();
  await L.setBoosts("Don't post");
  t.equal('…a boost choice here leaves it', [await L.get('bmb:share_nostr'), await L.get('bmb:stream_name')], ['0', 'anonymous']);
  await L.load();
  t.equal('…and after a reload the payment has no name', await L.heardAndSent(), [HIDDEN]);
  // With nothing on the disk, no other tab chose: the kept "My name" gets there once there is room.
  await L.open({ ...SIGNED_IN, ...OLD.mine });
  await L.js(`localStorage.removeItem('bmb:stream_name')`);
  await noRoom();
  await L.setBoosts("Don't post");
  await L.js(`window.__full = false`);
  await L.setBoosts('Anonymous');
  t.equal('room again: Anonymous for boosts does not hide a streamed name that was kept', [await L.get('bmb:share_nostr_as'), await L.get('bmb:stream_name')], ['site', 'name']);
});

section(3, 'Update from "Don\'t post": it sent the name, and keeps it. A stored text nobody wrote: anonymous', async (t, L) => {
  await L.open({ ...SIGNED_IN, ...OLD.off });
  t.equal("Don't post: name and key, as before", await L.heardAndSent(), [MINE]);
  await L.open({ ...SIGNED_IN, ...OLD.mine, 'bmb:stream_name': 'x' });
  t.equal('a choice that cannot be read: no name and no key', await L.heardAndSent(), [HIDDEN]);
});

section(4, 'The choice in the streaming section counts from the next payment, and never for a boost', async (t, L) => {
  await L.open({ ...SIGNED_IN, ...OLD.mine });
  await L.hear();
  t.equal('Anonymous pressed, with sats that wait', await L.choose('Anonymous'), 'anonymous');
  t.equal('the boost keys did not move', [await L.get('bmb:share_nostr'), await L.get('bmb:share_nostr_as')], ['1', 'self']);
  t.equal('the sats that waited go out without a name', await L.press(), [HIDDEN]);
  await L.hear();
  t.equal('My name pressed, with sats heard as Anonymous that wait', await L.choose('My name'), 'name');
  t.equal('those go out without a name', await L.press(), [HIDDEN]);
  await L.nameComesBack();
});

section(5, 'Sats that wait: an old build\'s record, and a payment that the wallet refused', async (t, L) => {
  await L.open({ ...SIGNED_IN, ...OLD.mine });
  await L.hear();
  await L.js(`Object.keys(localStorage).filter((k) => k.startsWith('bmb:stream_pending')).forEach((k) => { const r = JSON.parse(localStorage.getItem(k)); delete r.anonMsat; localStorage.setItem(k, JSON.stringify(r)); })`);
  t.equal('a record that does not say how it was heard: no name', await L.press(), [HIDDEN]);
  await L.nameComesBack();

  await L.choose('Anonymous');
  await L.hear();
  await L.js('window.__refuse = true');
  t.equal('heard as Anonymous, and refused by the wallet', await L.press(), [HIDDEN]);
  await L.js('window.__refuse = false');
  await L.choose('My name');
  const again = await L.press();
  t.ok('My name pressed before the retry: it still goes out without a name', again.length > 0 && again.every((p) => p === HIDDEN), JSON.stringify(again));
});

section(6, 'Another tab changes the choice while this one plays', async (t, L) => {
  await L.open({ ...SIGNED_IN, ...OLD.mine });
  await L.row(0);
  await L.plays();
  await wait(2200);
  await L.js(`localStorage.setItem('bmb:stream_name', 'anonymous')`);
  await wait(1300);
  await L.js(`localStorage.setItem('bmb:stream_name', 'name')`);
  await wait(1300);
  await L.pause();
  t.equal('a second of Anonymous in the middle: the whole payment has no name', await L.press(), [HIDDEN]);
  t.equal('…and the next one has it', await L.heardAndSent(), [MINE]);
  // The engine reads the disk, so an open screen must not go on saying the old choice.
  await L.openShowDialog();
  t.equal('the open dialog says My name', await L.chosen(), 'name');
  const other = await L.space.openTab();
  await other.send('Page.navigate', { url: `${APP}/llms.txt` });
  await other.until(`document.readyState === 'complete' && location.pathname === '/llms.txt'`);
  await other.js(`localStorage.setItem('bmb:stream_name', 'anonymous')`);
  t.ok('…and follows another tab', await L.until(`${CHOICE}?.getAttribute('data-stream-name') === 'anonymous'`, 3000), String(await L.chosen()));
});

section(7, 'An old settings backup, and "Reset to defaults": neither touches it', async (t, L) => {
  const backup = finalizeEvent({
    kind: 30078, created_at: Math.floor(Date.now() / 1000) - 3600, tags: [['d', 'boostmebitch:settings']],
    content: nip44.v2.encrypt(JSON.stringify({ railPref: 'webln', favPrivacy: 'private' }), self),
  }, sk);
  relay.events.set(backup.id, backup);
  await L.open({ ...SIGNED_IN, ...OLD.anonymous, 'bmb:rail_pref': 'nwc' });
  t.ok('the backup is restored here', await L.until(`localStorage.getItem('bmb:fav_privacy:${npub}') === 'private'`, 15000), String(await L.get(`bmb:fav_privacy:${npub}`)));
  t.equal('…and the choice stays', await L.get('bmb:stream_name'), 'anonymous');
  await L.openNostrSettings();
  const RESET = `[...(document.querySelector('[data-menu-screen="posting"]')?.querySelectorAll('button') ?? [])].find((b) => /reset/i.test(b.textContent))`;
  t.ok('Reset is there', await L.js(`!!(${RESET})`));
  await L.tap(RESET);
  await wait(400);
  // It may ask first.
  await L.tap(`[...(document.querySelector('[data-menu-screen="posting"]')?.querySelectorAll('button') ?? [])].find((b) => /^(yes|reset now|confirm)/i.test(b.textContent.trim()))`);
  t.ok('boosts are back on My feed', await L.until(`localStorage.getItem('bmb:share_nostr_as') === 'self'`, 3000), String(await L.get('bmb:share_nostr_as')));
  t.equal('…and streamed payments stay Anonymous', await L.get('bmb:stream_name'), 'anonymous');
  await L.escape();
  t.equal('a payment says so', await L.heardAndSent(), [HIDDEN]);
});

section(8, 'Signed out: never a key', async (t, L) => {
  await L.open({ 'bmb:sender_name:guest': 'Guest Test' });
  t.equal('the name from the boost window', await L.heardAndSent(), ['Guest Test, no key, stream']);
  t.equal('nobody made a choice, so none is stored', await L.get('bmb:stream_name'), null);
  await L.openShowDialog();
  t.ok('the words say that there is no key, and which name', (await L.says()).includes('signed out, so each payment shows no Nostr key, only the name from your boosts: “Guest Test”'), await L.says());
  await L.escape();
  await L.choose('Anonymous');
  t.equal('Anonymous: no name either', await L.heardAndSent(), [HIDDEN]);
  await L.open({ 'bmb:sender_name:guest': 'Guest Test', ...OLD.anonymous });
  t.equal('Anonymous from an old build, signed out: it stays', await L.heardAndSent(), [HIDDEN]);
  await L.open({});
  await L.openShowDialog();
  t.ok('no name typed yet: the words give the name that goes out', (await L.says()).includes(`signed out and typed no name in a boost, so each payment says “${ANON}” and shows no Nostr key.`), await L.says());
  await L.escape();
  t.equal('…and it is that one', await L.heardAndSent(), [HIDDEN]);
});

section(9, 'Per track: one second of the song as Anonymous hides its payment', async (t, L) => {
  await L.open({ ...SIGNED_IN, ...OLD.mine, 'bmb:stream_mode': 'track', 'bmb:stream_amount': '100', 'bmb:stream_name': 'anonymous' });
  await L.row(1);
  t.ok('the song plays', await L.plays());
  await wait(3000);
  await L.choose('My name');
  t.equal('100 sats at its end, without a name', await L.songEnds(), { sats: 100, who: [HIDDEN] });
});

section(15, 'Per track: Anonymous pressed for a moment, and a reload before the song ends', async (t, L) => {
  await L.open({ ...SIGNED_IN, ...OLD.mine, 'bmb:stream_mode': 'track', 'bmb:stream_amount': '100' });
  await L.row(1);
  t.ok('the song plays', await L.plays());
  await wait(1500);
  await L.choose('Anonymous');
  // The mirror to the disk runs every 10 s. An app that is killed before it must not forget who
  // the song was heard as: the mark goes to the disk at once.
  t.ok('…the mark is on the disk long before the 10 s mirror', await L.until(`Object.keys(localStorage).some((k) => k.startsWith('bmb:stream_pending') && JSON.parse(localStorage.getItem(k)).run?.anonymous === true)`, 4000));
  await wait(1000);
  await L.choose('My name');
  await L.load();
  await L.row(1);
  t.ok('…after a reload the song goes on', await L.plays());
  t.equal('100 sats at its end, without a name', await L.songEnds(), { sats: 100, who: [HIDDEN] });
});

section(10, 'The control: both places, both states, at 390 px', async (t, L) => {
  await L.open({ ...SIGNED_IN, ...OLD.mine });
  const measure = () => L.js(`(() => { const c = ${CHOICE}; if (!c) return null; const de = document.documentElement;
    const d = c.closest('[role="dialog"], main'); // the show's window, or the settings page
    return { page: de.scrollWidth - de.clientWidth, card: d.scrollWidth - d.clientWidth,
      small: [...c.querySelectorAll('button')].filter((b) => { const r = b.getBoundingClientRect(); return r.height < 44 || r.width < 44; }).map((b) => b.textContent) }; })()`);
  for (const [where, open] of [['the show\'s dialog', L.openShowDialog], ['Settings, Wallet and payments', L.openWallet]]) {
    t.ok(`${where} opens`, await open());
    await L.js(`${CHOICE}?.scrollIntoView({ block: 'center' })`);
    t.equal(`${where}: My name is pressed`, await L.js(`[...${CHOICE}.querySelectorAll('button')].map((b) => b.textContent + ':' + b.getAttribute('aria-pressed'))`), ['My name:true', 'Anonymous:false']);
    t.ok('…the words are about the payment, the name and the key', /Name on streamed payments/i.test(await L.says()) && (await L.says()).includes('Each payment shows your name and Nostr key. If part of it is for time on Anonymous, it shows neither.'), await L.says());
    t.equal('…no overflow, and each button is 44 px or more', await measure(), { page: 0, card: 0, small: [] });
    await L.tap(pick('Anonymous'));
    await wait(200);
    t.ok('Anonymous: the words name what the payment says', (await L.says()).includes(`Each payment says “${ANON}”: no name, no Nostr key.`), await L.says());
    t.equal('…no overflow either', await measure(), { page: 0, card: 0, small: [] });
    t.ok('…and they never speak of a post or a feed', !/\b(post|posted|posts|feed)\b/i.test(await L.says()), await L.says());
    await L.tap(pick('My name'));
    await L.escape();
  }
  // Streaming off: the choice shows, as the rate does.
  await L.js(`localStorage.setItem('bmb:stream_on', '0')`);
  await L.load();
  await L.openWallet();
  t.equal('streaming off: the choice shows, like the rate', await L.chosen(), 'name');
});

section(11, 'A first visit stores no choice, or "What\'s new" would greet it (`hasPastUse`)', async (t, L) => {
  await L.open({}, { streaming: false });
  await wait(3000);
  const kept = await L.js(`Object.keys(localStorage).filter((k) => /^bmb:(stream|share)/.test(k))`);
  t.equal('nothing about streaming or sharing is stored', kept, []);
});

section(12, 'A boost, while streamed payments are anonymous, still says who sent it', async (t, L) => {
  await L.open({ ...SIGNED_IN, ...OLD.mine });
  await L.choose('Anonymous');
  await L.setBoosts("Don't post");
  await L.tap(`document.querySelector('button[aria-label^="Boost this episode"]')`);
  const SEND = `[...(${DIALOG}?.querySelectorAll('button') ?? [])].find((b) => /^send [\\d,]+ sats?$/i.test(b.textContent.trim()))`;
  t.ok('the boost window opens', await L.until(`!!(${SEND})`, 15000));
  await L.js(`(() => { const f = ${DIALOG}.querySelector('input[inputmode="numeric"]'); f.focus(); f.select(); })()`);
  await L.send('Input.insertText', { text: '100' });
  t.ok('SEND 100 SATS is ready', await L.until(`/100/.test(${SEND}?.textContent ?? '') && !(${SEND}).disabled`, 15000), await L.js(`(${DIALOG}?.innerText ?? 'no dialog').replace(/\\s+/g, ' ')`));
  const mark = L.legs.length;
  await L.tap(SEND);
  for (let i = 0; i < 40 && L.legs.length === mark; i++) await wait(250);
  await wait(600);
  t.equal('a boost has the name and the key: the streaming choice does not reach it', [...new Set(L.sent(mark))], ['Chad Test, key, boost']);
});

section(16, 'The boost window: Anonymous says that streamed sats have their own choice', async (t, L) => {
  const LINE = `${DIALOG}?.querySelector('[data-streamed-sats-note]')`;
  const SEND = `[...(${DIALOG}?.querySelectorAll('button') ?? [])].find((b) => /^send\\b/i.test(b.textContent.trim()))`;
  const openBoost = async () => {
    await L.tap(`document.querySelector('button[aria-label^="Boost this episode"]')`);
    return L.until(`!!(${pick('Anonymous', DIALOG)})`, 15000);
  };
  const press = async (label) => { await L.tap(pick(label, DIALOG)); await wait(150); return L.js(`${LINE}?.innerText ?? null`); };
  const where = () => L.js(`(() => { const r = ${SEND}.getBoundingClientRect(); return [Math.round(r.top), Math.round(r.left)]; })()`);
  const SAYS = 'The name on streamed sats has its own choice, in Settings, Wallet and payments.';

  await L.open({ ...SIGNED_IN, ...OLD.mine });
  t.ok('the boost window opens', await openBoost());
  t.equal('My feed: no line', await press('My feed'), null);
  const before = await where();
  t.equal('Anonymous: the line is there', await press('Anonymous'), SAYS);
  t.equal('…and SEND did not move under the finger', await where(), before);
  await L.js(`${LINE}.scrollIntoView({ block: 'center' })`);
  t.equal('…it is whole at 390 px: no overflow, two lines at the most, and nothing over it', await L.js(`(() => { const d = ${DIALOG}, l = ${LINE}, r = l.getBoundingClientRect(), de = document.documentElement;
    const range = document.createRange(); range.selectNodeContents(l);
    return { page: de.scrollWidth - de.clientWidth, card: d.scrollWidth - d.clientWidth, line: l.scrollWidth - l.clientWidth,
      short: new Set([...range.getClientRects()].map((x) => Math.round(x.top))).size <= 2, seen: l.contains(document.elementFromPoint(r.left + 8, r.top + 8)) }; })()`), { page: 0, card: 0, line: 0, short: true, seen: true });
  await L.shot('phone-boost-anonymous');
  t.equal('the streaming choice did not move', await L.get('bmb:stream_name'), 'name');
  t.equal("Don't post: no line", await press("Don't post"), null);
  await L.escape();

  // The same picker in its two other places.
  const seen = (inside) => L.js(`(() => { const l = ${inside}?.querySelector('[data-streamed-sats-note]'); if (!l) return null; l.scrollIntoView({ block: 'center' }); const de = document.documentElement;
    return [l.innerText, de.scrollWidth - de.clientWidth + l.scrollWidth - l.clientWidth]; })()`);
  const SETTINGS = `document.querySelector('[data-menu-screen="posting"]')`;
  await L.openNostrSettings();
  await L.tap(pick('My feed', SETTINGS)); await wait(150);
  t.equal('Nostr settings, My feed: no line', await seen(SETTINGS), null);
  await L.tap(pick('Anonymous', SETTINGS)); await wait(150);
  t.equal('Nostr settings, Anonymous: the line is there, with no overflow', await seen(SETTINGS), [SAYS, 0]);
  await L.shot('phone-settings-anonymous');
  await L.escape();
  await L.send('Page.navigate', { url: `${APP}/?podcast=${SHOW.podcastGuid}&episode=${encodeURIComponent(EPISODES[1].guid)}` });
  await L.until(`!!document.querySelector('button[aria-label="More actions"]')`, 15000);
  await L.tap(`document.querySelector('button[aria-label="More actions"]')`);
  const ALL = `[...document.querySelectorAll('[role="menuitem"]')].find((b) => /boost all \\d+ track/i.test(b.textContent))`;
  await L.until(`!!(${ALL})`, 10000);
  await L.tap(ALL);
  t.ok('BOOST ALL opens', await L.until(`!!(${pick('Anonymous', DIALOG)})`, 20000));
  t.equal('BOOST ALL, Anonymous: the line is there, with no overflow', await seen(DIALOG), [SAYS, 0]);
  await L.shot('phone-boostall-anonymous');
  t.equal('BOOST ALL, My feed: no line', await press('My feed'), null);

  await L.open({ ...SIGNED_IN, ...OLD.anonymous, 'bmb:stream_on': '0' });
  await openBoost();
  t.equal('streaming off: no line', await press('Anonymous'), null);
  await L.escape();
  await L.js(`localStorage.setItem('bmb:stream_on:${SHOW.podcastGuid}', '1')`);
  await openBoost();
  t.equal('off, but on for one show: the line is there', await press('Anonymous'), SAYS);
  await L.escape();
  await L.js(`localStorage.removeItem('bmb:webln_picked')`);
  await openBoost();
  t.equal('no wallet, so nothing can stream: no line', await press('Anonymous'), null);
  await L.escape();
});

// Chad, 2026-12-29: "Named on streaming payments also needs a "none" option", and "Yes, lightning
// only like boosts". The button is on alpha only; a build that finds the choice stored obeys it.
const goNone = (L) => (ALPHA ? L.choose('None') : L.js(`(localStorage.setItem('bmb:stream_name', 'none'), 'none')`));

section(17, 'None: no name, no key, and "keep off Nostr", also for sats that waited', async (t, L) => {
  await L.open({ ...SIGNED_IN, ...OLD.mine });
  await L.hear();
  t.equal('None chosen, with sats that wait', await goNone(L), 'none');
  t.equal('the boost keys did not move', [await L.get('bmb:share_nostr'), await L.get('bmb:share_nostr_as')], ['1', 'self']);
  let mark = L.legs.length;
  t.equal('the sats that waited go out as None', await L.press(), [NONE]);
  const b = L.legs[mark].b;
  t.equal('…the record has neither field, and says false', ['sender_name' in b, 'sender_id' in b, b.nostr], [false, false, false]);
  t.equal('…and who is paid still sees what was played', [b.podcast, b.episode, b.action, b.value_msat_total > 0], [SHOW.title, 'Name item 0', 'stream', true]);
  await L.load();
  t.equal('after a reload too', await L.heardAndSent(), [NONE]);

  await L.hear();
  t.equal('My name pressed, with sats heard under None that wait', await L.choose('My name'), 'name');
  t.equal('…those go out as None', await L.press(), [NONE]);
  await L.nameComesBack(NONE);

  // What the last press left was heard under My name: a part of a sat, or one second more. The
  // next press sends it when it is over the floor, and then a part of a sat stays. Else all does.
  const named = await L.owed();
  await goNone(L);
  await L.hear();
  const marked = await L.js(`Object.keys(localStorage).filter((k) => k.startsWith('bmb:stream_pending')).flatMap((k) => Object.values(JSON.parse(localStorage.getItem(k)).noneMsat ?? {})).reduce((a, b) => a + b, 0) / 1000`);
  const waits = await L.owed(), unmarked = waits - marked;
  t.ok('the mark is on the disk with the sats', marked >= 10 && (unmarked < 1 || Math.abs(unmarked - named) < 0.01), `${marked} of ${waits} sats, ${named} from before`);
  await L.js('window.__refuse = true');
  t.equal('heard under None, and refused by the wallet', await L.press(), [NONE]);
  await L.js('window.__refuse = false');
  await L.choose('Anonymous');
  const again = await L.press();
  t.ok('Anonymous pressed before the retry: it still goes out as None', again.length > 0 && again.every((p) => p === NONE), JSON.stringify(again));
  // An older build drops the mark it does not know. What it must not do is send the name.
  await goNone(L);
  await L.hear();
  await L.choose('My name');
  await L.js(`Object.keys(localStorage).filter((k) => k.startsWith('bmb:stream_pending')).forEach((k) => { const r = JSON.parse(localStorage.getItem(k)); delete r.noneMsat; localStorage.setItem(k, JSON.stringify(r)); })`);
  t.equal('a record that lost the mark in an older build: Anonymous', await L.press(), [HIDDEN]);
  // (The settings of alpha sync by themselves, and sign their own notes.)
  t.equal('nothing was signed for a payment', L.signed.filter((k) => ![30078, 27235, 22242].includes(k)), []);
});

section(18, 'None per track, and None that only memory holds', async (t, L) => {
  await L.open({ ...SIGNED_IN, ...OLD.mine, 'bmb:stream_mode': 'track', 'bmb:stream_rate': '60', 'bmb:stream_amount': '100', 'bmb:stream_name': 'none' });
  await L.row(1);
  t.ok('the song plays', await L.plays());
  await wait(3000);
  await L.choose('My name');
  t.equal('three seconds of the song under None: its whole payment is None', await L.songEnds(), { sats: 100, who: [NONE] });

  // A store too full for the choice, and boost keys that say Anonymous: a boost choice of My feed
  // must not reach the disk alone, or the next load streams with the name.
  await L.open({ ...SIGNED_IN, ...OLD.anonymous, 'bmb:stream_name': 'none' });
  await L.js(`(() => { const set = Storage.prototype.setItem; localStorage.removeItem('bmb:stream_name');
    Storage.prototype.setItem = function (k, v) { if (k === 'bmb:stream_name') throw new DOMException('full', 'QuotaExceededError'); return set.call(this, k, v); }; })()`);
  if (ALPHA) t.equal('full store: None counts in memory', [await L.choose('None'), await L.get('bmb:stream_name')], ['none', null]);
  await L.setBoosts('My feed');
  t.equal('…and My feed for boosts waits in memory with it', [await L.get('bmb:share_nostr_as'), await L.heardAndSent()], ['site', [ALPHA ? NONE : HIDDEN]]);
  await L.load();
  // On alpha the part of a sat that stayed behind was heard under None, so the first one says None.
  const first = await L.heardAndSent();
  t.equal('…so after a reload there is no name either', [await L.get('bmb:stream_name'), first, await L.heardAndSent()], ['anonymous', [ALPHA ? NONE : HIDDEN], [HIDDEN]]);
  // Another tab stored None, and this one holds an Anonymous that found no room.
  await L.open({ ...SIGNED_IN, ...OLD.mine });
  await L.js(`(() => { const set = Storage.prototype.setItem; window.__full = true;
    Storage.prototype.setItem = function (k, v) { if (window.__full && k === 'bmb:stream_name') throw new DOMException('full', 'QuotaExceededError'); return set.call(this, k, v); }; })()`);
  await L.choose('Anonymous');
  await L.js(`window.__full = false; localStorage.setItem('bmb:stream_name', 'none')`);
  t.equal('None from another tab counts over an Anonymous in memory', await L.heardAndSent(), [NONE]);
});

section(19, 'The control with None, in both places', async (t, L) => {
  await L.open({ ...SIGNED_IN, ...OLD.mine, 'bmb:stream_name': 'none' });
  for (const [where, open] of [['the show\'s dialog', L.openShowDialog], ['Settings, Wallet and payments', L.openWallet]]) {
    for (const w of [390, 320]) {
      await L.width(w);
      t.ok(`${where} opens at ${w} px`, await open());
      await L.js(`${CHOICE}?.scrollIntoView({ block: 'center' })`);
      t.equal('None is pressed, also on a site that does not offer it', await L.js(`[...${CHOICE}.querySelectorAll('button')].map((b) => b.textContent + ':' + b.getAttribute('aria-pressed'))`), ['My name:false', 'Anonymous:false', 'None:true']);
      t.ok('…the words: no name, no key, off Nostr, and what a boost does', (await L.says()).includes('Each payment has no name and no Nostr key, and says to keep it off Nostr. A boost on “Don’t post” still shows your name to the people you pay.'), await L.says());
      t.equal('…no overflow, and each button is 44 px or more', await L.js(`(() => { const c = ${CHOICE}, de = document.documentElement, d = c.closest('[role="dialog"], main');
        return [de.scrollWidth - de.clientWidth, d.scrollWidth - d.clientWidth, [...c.querySelectorAll('button')].filter((b) => { const r = b.getBoundingClientRect(); return r.height < 44 || r.width < 44; }).length]; })()`), [0, 0, 0]);
      await L.shot(`none-${where.startsWith('the') ? 'show' : 'settings'}-${w}`);
      await L.escape();
    }
  }
  await L.width(390);
  await L.choose('My name');
  await L.openShowDialog();
  t.equal('My name pressed: None stays on the screen on alpha only', await L.js(`${CHOICE}.querySelectorAll('button').length`), ALPHA ? 3 : 2);
  t.ok('…and the words name what hides a part of a payment', (await L.says()).includes(`If part of it is for time on ${ALPHA ? 'Anonymous or None' : 'Anonymous'}, it shows neither.`), await L.says());
});

// The parked receipts (kind:3369), on a build with NEXT_PUBLIC_STREAM_RECEIPTS=1 only: a receipt
// is signed by the listener's key, so a payment without a name must not have one.
if (process.env.RECEIPTS === '1') section(13, 'A receipt is signed for a payment with a name, and for no other', async (t, L) => {
  const receipts = async (doing) => { const mark = L.signed.length; const got = await doing(); return [...got, `${L.signed.slice(mark).filter((k) => k === 3369).length} receipt`]; };
  const notice = async () => {
    await L.openWallet();
    const said = await L.js(`/Nothing is published while streamed payments are set to Anonymous/.test((${DIALOG} ?? document.querySelector('main'))?.innerText.replace(/\\s+/g, ' ') ?? '')`);
    await L.escape();
    return said;
  };
  await L.open({ ...SIGNED_IN, ...OLD.mine, 'bmb:stream_receipts': '1' });
  t.equal('My name: a name, and a receipt', await receipts(L.heardAndSent), [MINE, '1 receipt']);
  t.equal('…and the screen has nothing to say', await notice(), false);
  await L.choose('Anonymous');
  t.equal('Anonymous: neither', await receipts(L.heardAndSent), [HIDDEN, '0 receipt']);
  t.equal('…and the screen says so', await notice(), true);
  await L.hear();
  await L.choose('My name');
  t.equal('My name again, for sats heard as Anonymous: neither', await receipts(L.press), [HIDDEN, '0 receipt']);
  await L.nameComesBack();
  await L.setBoosts("Don't post");
  t.equal('"Don\'t post" for boosts: the name stays on the payment, and no receipt', await receipts(L.heardAndSent), [MINE, '0 receipt']);
  await L.setBoosts('Anonymous');
  t.equal('Anonymous for boosts: the same', await receipts(L.heardAndSent), [MINE, '0 receipt']);
  await L.setBoosts('My feed');
  await goNone(L);
  t.equal('None: no name, and no receipt', await receipts(L.heardAndSent), [NONE, '0 receipt']);
});

async function pictures(L) {
  for (const [w, h, name] of [[390, 844, 'phone'], [1280, 800, 'desktop']]) {
    await L.width(w, h);
    for (const [state, stored] of [['name', { ...OLD.mine, 'bmb:stream_name': 'name' }], ['anonymous', { ...OLD.mine, 'bmb:stream_name': 'anonymous' }]]) {
      await L.open({ ...SIGNED_IN, ...stored, 'bmb:stream_rate': '10' });
      await L.openWallet(); await wait(600);
      await L.shot(`${name}-wallet-${state}`);
      await L.escape(); await L.escape();
      await L.openShowDialog(); await wait(600);
      await L.shot(`${name}-show-${state}`);
      await L.escape();
      if (SHOTS_ONLY) break; // a build without the choice looks the same in both states
    }
  }
  if (SHOTS_ONLY) return;
  await L.width(390);
  await L.open({ ...SIGNED_IN, ...OLD.mine, 'bmb:theme': 'light', 'bmb:stream_rate': '10' });
  await L.openShowDialog(); await wait(600);
  await L.shot('phone-show-light');
  await L.escape();
  await L.open({ 'bmb:sender_name:guest': 'Guest Test', 'bmb:stream_rate': '10' });
  await L.openShowDialog(); await wait(600);
  await L.shot('phone-show-signedout');
  await L.escape();
  await L.open({ 'bmb:stream_rate': '10' });
  await L.openShowDialog(); await wait(600);
  await L.shot('phone-show-signedout-noname');
  await L.escape();
}
if (SHOTS_ONLY) { sections.length = 0; }
if (SHOTS) sections.push({ n: 14, name: 'Pictures', run: (_t, L) => pictures(L) });

// The long ones first, so that the last minute is not one section alone.
const LONG = [4, 15, 9];
sections.sort((a, b) => LONG.indexOf(b.n) - LONG.indexOf(a.n));
// -----------------------------------------------------------------------------------------------
const all = checker();
let fails = 0;
await Promise.all(Array.from({ length: Math.max(1, SIDE) }, async () => {
  for (let s = sections.shift(); s; s = sections.shift()) {
    const lines = [];
    const t = checker((l) => lines.push(l));
    const from = Date.now();
    try {
      const L = await listener(t, s.n);
      await s.run(t, L);
      await L.close();
    } catch (e) { t.fail('the section ran to its end', e.stack); }
    fails += t.fails;
    console.log(`\n${s.n}. ${s.name} (${Math.round((Date.now() - from) / 1000)} s)\n${lines.join('\n')}`);
  }
}));
all.equal('no exception in the page', pageErrors, []);
fails += all.fails;
console.log(fails ? `\n${fails} stream-name check(s) FAILED.` : '\nAll stream-name checks passed.');
host.closeAllConnections();
host.close();
await exit(fails ? 1 : 0);
