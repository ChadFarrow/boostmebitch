// The payment record carries the person's choice about posting (`Boostagram.nostr`), and a boost
// with "Don't post" sends nothing to Nostr by itself (docs/money-boosts.md, "The person's choice
// about posting"). Read from the boostagram that the wallet gets, from the BoostBox record of a
// Lightning-address leg, and from every way out of the page.
//
// Usage:
//   npm run build && npm run e2e:server -- start -p 4060      # in another terminal
//   APP_URL=http://127.0.0.1:4060 npm run e2e:nostrchoice
//   ALPHA=1 for a build with NEXT_PUBLIC_ALPHA=1, where the settings of the site sync too
//   ONLY=1,3 runs those sections; SIDE=1 runs them one after the other
//
// Chad, 2026-12-27: "don't post means that none of this should go to Nostr ever. So if someone
// picks don't post, this still goes to the recipients of the payment."
//
// WHAT COUNTS AS "TO NOSTR": an event that the page asks a signer for, an EVENT on any socket,
// and a POST to /api/nostr/*, where the site signs. A read (REQ) is none.
//
// NO MONEY: the wallet is a WebLN stand-in that hands each payment to this script and pays
// nothing. Every `/api/*` is answered here, the audio is silence from this machine, and the
// one relay is `local-relay.mjs`.
import { createServer } from 'node:http';
import { finalizeEvent, generateSecretKey, getPublicKey, nip19, nip44 } from 'nostr-tools';
import { MINI_BAR, PICK_WEBLN, SEEN_WHATS_NEW, checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { createRelay } from './local-relay.mjs';
import { localAppUrl } from './local-target.mjs';

const APP = localAppUrl('http://127.0.0.1:4060');
await requireApp(`${APP}/privacy`, `Nothing is serving ${APP}.`);
const ONLY = (process.env.ONLY ?? '').split(',').filter(Boolean);
const SIDE = Number(process.env.SIDE ?? 5);
const ALPHA = process.env.ALPHA === '1';
const sections = [];
const section = (n, name, run) => { if (!ONLY.length || ONLY.includes(String(n))) sections.push({ n, name, run }); };

const relay = createRelay({ port: 0, log: null });
const RELAY = `ws://127.0.0.1:${await relay.ready}`;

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

// --- a show with two nodes and one Lightning address, and an episode with two songs -------------
const node = (n) => `02${String(n).padStart(64, '0')}`;
const nodePayee = (name, n, split) => ({ name, type: 'node', address: node(n), split });
const block = (...recipients) => ({ type: 'lightning', method: 'keysend', recipients });
const guid = (k) => `bada5500-0000-4000-8000-0000000002${String(k).padStart(2, '0')}`;
const HOSTS = block(nodePayee('Ann', 11, 50), nodePayee('Ben', 12, 40), { name: 'Cat', type: 'lnaddress', address: 'cat@pay.example.invalid', split: 10 });
const SHOW = { id: 900960, podcastGuid: 'bada5500-0000-4000-8000-000000000002', title: 'E2E Choice Show', author: 'e2e', medium: 'podcast', url: 'https://feeds.example.invalid/c1.xml', value: HOSTS };
const song = (k) => ({ startTime: k * 600, duration: 600, remotePercentage: 90, title: `Song ${k}`, feedTitle: 'Album', remoteItem: { feedGuid: 'bada5500-0000-4000-8000-000000000301', itemGuid: guid(70 + k) }, value: block(nodePayee(`Artist ${k}`, 30 + k, 100)) });
const SONGS = [song(0), song(1)];
const item = (k, extra = {}) => ({
  id: 99700 + k, guid: guid(k), podcastGuid: SHOW.podcastGuid, feedId: SHOW.id, title: `Choice item ${k}`, episode: k + 1,
  duration: 1800, enclosureUrl: `${HOST}/long.wav?k=${k}`, enclosureType: 'audio/wav', value: HOSTS, ...extra,
});
const EPISODES = [item(0), item(1, { valueTimeSplits: SONGS.map((s) => ({ ...s, value: undefined })) })];

const AU = `document.querySelector('${MINI_BAR} audio')`;
const DIALOG = `[...document.querySelectorAll('[role="dialog"]:not([data-fullscreen-player])')].at(-1)`;
const inDialog = (re) => `[...(${DIALOG}?.querySelectorAll('button') ?? [])].find((b) => ${re}.test(b.textContent.trim()))`;
const pick = (label) => `[...(${DIALOG}?.querySelectorAll('button[aria-pressed]') ?? [])].find((b) => b.textContent.trim() === ${JSON.stringify(label)})`;
const button = (re) => `[...document.querySelectorAll('${MINI_BAR} button')].find((b) => ${re}.test(b.getAttribute('aria-label') ?? ''))`;

const chrome = await launchChrome({
  name: 'nostrchoice', autoplay: true,
  args: ['--disable-gpu', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'],
});
const pageErrors = [];

const CHOICE = {
  mine: { 'bmb:share_nostr': '1', 'bmb:share_nostr_as': 'self' },
  anonymous: { 'bmb:share_nostr': '1', 'bmb:share_nostr_as': 'site' },
  off: { 'bmb:share_nostr': '0', 'bmb:share_nostr_as': 'self' },
};
/** Longer than the wait before a send: 1.5 s for the shared settings, and 6 s for those of a site (alpha). */
const QUIET_MS = ALPHA ? 9000 : 5000;

async function listener(t, n) {
  // A person of their own, so what one section leaves on the relay reaches no other.
  const sk = generateSecretKey(); const pk = getPublicKey(sk); const npub = nip19.npubEncode(pk);
  const self = nip44.v2.utils.getConversationKey(sk, pk);
  const SIGNED_IN = {
    'bmb:npub': npub, 'bmb:signer': 'nip07', 'bmb:relays': JSON.stringify([RELAY]), [`bmb:sender_name:${npub}`]: 'Old Name',
    // The signer answers by itself, so the settings of a site go out with no press (alpha).
    [`bmb:site_signer:${npub}`]: 'extension', [`bmb:fav_privacy:${npub}`]: 'public',
  };
  const space = await chrome.openSpace();
  /** What each payee is told: the TLV of a keysend, the BoostBox record of a Lightning address. */
  const records = [];
  /** Everything that goes to Nostr. */
  const out = [];
  const { send, js, until, tap, on } = await space.openTab();
  on(async (m) => {
    if (m.method === 'Runtime.exceptionThrown') { pageErrors.push(`section ${n}: ${(m.params.exceptionDetails?.exception?.description ?? '').slice(0, 200)}`); return; }
    if (m.method === 'Network.webSocketFrameSent') {
      const text = m.params.response?.payloadData ?? '';
      if (text.startsWith('["EVENT"')) out.push(`EVENT ${JSON.parse(text)[1]?.kind}`);
      return;
    }
    if (m.method === 'Runtime.bindingCalled' && m.params.name === '__leg') { records.push(JSON.parse(m.params.payload)); return; }
    if (m.method === 'Runtime.bindingCalled' && m.params.name === '__signer') {
      const { rid, fn, args } = JSON.parse(m.params.payload);
      let answer = null, err = null;
      if (fn === 'signEvent') out.push(`sign ${args[0]?.kind}`);
      if (fn === 'encrypt') out.push('encrypt');
      try {
        answer = fn === 'getPublicKey' ? pk : fn === 'signEvent' ? finalizeEvent(args[0], sk)
          : fn === 'encrypt' ? nip44.v2.encrypt(args[1], self) : nip44.v2.decrypt(args[1], self);
      } catch (e) { err = String(e?.message ?? e); }
      await js(`window.__signed?.(${JSON.stringify(rid)}, ${JSON.stringify(answer)}, ${JSON.stringify(err)})`);
      return;
    }
    if (m.method !== 'Fetch.requestPaused') return;
    const { requestId, request } = m.params;
    const u = new URL(request.url);
    const reply = (code, body) => send('Fetch.fulfillRequest', {
      requestId, responseCode: code, responseHeaders: [{ name: 'content-type', value: 'application/json' }], body: Buffer.from(JSON.stringify(body)).toString('base64'),
    }).catch(() => {});
    // The read index lies under the same path, and answers questions only.
    if (u.pathname.startsWith('/api/nostr/') && !u.pathname.startsWith('/api/nostr/index')) {
      if (request.method !== 'GET') out.push(`POST ${u.pathname}`);
      return reply(503, { error: 'e2e' });
    }
    if (u.pathname === '/api/lightning/boostbox') {
      const b = JSON.parse(request.postData);
      records.push({ to: b.recipient_name, box: true, b });
      return reply(200, { id: 'e2e', url: 'https://box.example.invalid/boost/e2e', desc: 'rss::payment::boost https://box.example.invalid/boost/e2e' });
    }
    if (u.pathname === '/api/lnurl') {
      const target = new URL(JSON.parse(request.postData).url);
      const msat = Number(target.searchParams.get('amount'));
      return reply(200, { status: 200, text: JSON.stringify(msat
        ? { pr: `lnbc${msat / 100}n1${'q'.repeat(80)}`, routes: [] }
        : { tag: 'payRequest', callback: `https://${target.host}/pay`, minSendable: 1000, maxSendable: 100000000000, commentAllowed: 255, metadata: '[["text/plain","e2e"]]' }) });
    }
    if (u.pathname === '/api/keysend') return reply(404, { error: 'e2e: no keysend at this address' });
    const asked = [...u.searchParams.values()];
    const ep = EPISODES.find((e) => asked.includes(e.guid) || asked.includes(String(e.id)));
    return reply(200, {
      '/api/by-guid': { podcast: SHOW }, '/api/feed': { podcast: SHOW, episodes: EPISODES }, '/api/audio-probe': { status: 206 },
      '/api/value-splits': { splits: ep?.valueTimeSplits ? SONGS : [] },
      '/api/item-value': { read: true, value: ep?.value ?? null, valueTimeSplits: ep?.valueTimeSplits },
      '/api/live-shows': { items: [], unverifiedFeeds: 0, truncated: false },
    }[u.pathname] ?? {});
  });
  const NAMES = Object.fromEntries([...HOSTS.recipients, ...SONGS.flatMap((s) => s.value.recipients)].map((r) => [r.address, r.name]));
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
    ${PICK_WEBLN}
    const waiting = new Map(); let n = 0; const names = ${JSON.stringify(NAMES)};
    window.__signed = (rid, answer, err) => { const p = waiting.get(rid); waiting.delete(rid); err ? p?.reject(new Error(err)) : p?.resolve(answer); };
    const call = (fn, ...args) => new Promise((resolve, reject) => { const rid = 'r' + (++n); waiting.set(rid, { resolve, reject }); window.__signer(JSON.stringify({ rid, fn, args })); });
    window.nostr = { getPublicKey: () => call('getPublicKey'), signEvent: (e) => call('signEvent', e), nip44: { encrypt: (p, x) => call('encrypt', p, x), decrypt: (p, x) => call('decrypt', p, x) } };
    window.webln = {
      enabled: true, enable: async () => {}, isEnabled: async () => true, getInfo: async () => ({ node: { alias: 'e2e', pubkey: '${node(1)}' }, methods: ['keysend', 'getBalance', 'sendPayment'] }),
      getBalance: async () => ({ balance: 1000000, currency: 'sats' }),
      sendPayment: async () => ({ preimage: '00'.repeat(32) }),
      keysend: async (a) => {
        const to = names[a.destination] ?? a.destination; const refused = window.__refuse === to;
        window.__leg(JSON.stringify({ to, refused, b: JSON.parse(a.customRecords?.['7629169'] ?? 'null') }));
        await new Promise((r) => setTimeout(r, window.__payMs ?? 100));
        // A refusal that proves that nothing was sent (explainPaymentError), so RETRY is offered.
        if (refused) throw new Error('e2e: WebLN provider not found');
        return { preimage: '00'.repeat(32) };
      },
    };
  })();` });
  await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/*', requestStage: 'Request' }] });
  await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
  await send('Network.setBypassServiceWorker', { bypass: true });
  for (const name of ['__leg', '__signer']) await send('Runtime.addBinding', { name });
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });

  const get = (k) => js(`localStorage.getItem(${JSON.stringify(k)})`);
  const showUrl = `${APP}/?podcast=${SHOW.podcastGuid}`;
  const songsUrl = `${showUrl}&episode=${encodeURIComponent(EPISODES[1].guid)}`;
  async function load(url = showUrl) {
    await send('Page.navigate', { url });
    await until(url === showUrl ? `!!document.querySelector('button[aria-label^="Boost this episode"]')` : `!!document.querySelector('button[aria-label="More actions"]')`, 20000);
    await until(`!localStorage.getItem('bmb:npub') || !!document.querySelector('button[aria-label^="Account"], button[aria-haspopup="menu"]')`, 10000);
    // The first look at the settings of the site is over, and what it sends is out.
    if (ALPHA && (await get('bmb:npub'))) t.ok('the settings of this site sync', await until(`(() => { const r = JSON.parse(localStorage.getItem('bmb:site_settings:${npub}') ?? '{}'); return r.joined && !r.wait.length; })()`, 20000));
    await wait(1500);
  }
  /** The app opens on this storage. The wallet of the last boost was another one, so this boost
   *  changes that preference: a setting that syncs. */
  async function open(stored, url) {
    await send('Page.navigate', { url: `${APP}/llms.txt` });
    await until('document.readyState === "complete"');
    await js(`(() => { localStorage.clear(); sessionStorage.clear(); ${SEEN_WHATS_NEW} ${PICK_WEBLN}
      for (const [k, v] of Object.entries(${JSON.stringify({ 'bmb:rail_pref': 'nwc', ...stored })})) localStorage.setItem(k, v); return 1; })()`);
    await load(url);
  }
  const type = async (field, text) => {
    await js(`(() => { const f = ${field}; f.focus(); f.select(); return 1; })()`);
    await send('Input.insertText', { text });
  };
  const FROM = `(() => { const l = [...(${DIALOG}?.querySelectorAll('label') ?? [])].find((x) => /^from/i.test(x.textContent.trim())); return l && document.getElementById(l.htmlFor); })()`;
  const SEND = inDialog(/^(send [\d,]+ sats?|boost \d+ tracks?)$/i);
  async function openBoost({ all = false } = {}) {
    if (all) {
      const ALL = `[...document.querySelectorAll('[role="menuitem"]')].find((b) => /boost all \\d+ track/i.test(b.textContent))`;
      await tap(`document.querySelector('button[aria-label="More actions"]')`);
      await until(`!!(${ALL})`, 10000);
      await tap(ALL);
    } else await tap(`document.querySelector('button[aria-label^="Boost this episode"]')`);
    return until(`!!(${SEND})`, 15000);
  }
  /** Fill the window and press SEND. */
  async function sendIt({ from } = {}) {
    await type(`${DIALOG}.querySelector('input[inputmode="numeric"]')`, '100');
    await type(`${DIALOG}.querySelector('textarea')`, 'Great show');
    if (from) await type(FROM, from);
    t.ok('SEND is ready', await until(`!!(${SEND}) && !(${SEND}).disabled`, 15000), await js(`(${DIALOG}?.innerText ?? 'no dialog').replace(/\\s+/g, ' ')`));
    await wait(400);
    await tap(SEND);
  }
  const legs = async (mark, count) => { for (let i = 0; i < 80 && records.length - mark < count; i++) await wait(250); return records.slice(mark); };
  /** A whole boost: what each payee was told, and what went to Nostr until nothing more can come. */
  async function boost({ all = false, choose, count = 3, from } = {}) {
    t.ok(all ? 'BOOST ALL opens' : 'the boost window opens', await openBoost({ all }));
    if (choose) { await tap(pick(choose)); await wait(200); }
    const mark = records.length; const outMark = out.length;
    await sendIt({ from });
    const got = await legs(mark, count);
    await wait(QUIET_MS);
    const went = out.slice(outMark);
    await closeAll();
    return { got, went };
  }
  const closeAll = async () => {
    for (let i = 0; i < 3 && (await js(`!!document.querySelector('[role="dialog"]')`)); i++) {
      for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
      await wait(500);
    }
  };
  const row = (k) => tap(`[...document.querySelectorAll('ul > li')].find((x) => [...x.querySelectorAll('*')].some((n) => n.textContent.trim() === 'Choice item ${k}'))?.querySelector('button[data-row-play], button[aria-label^="Play "], button[aria-label^="Resume "]')`);
  const plays = () => until(`(() => { const a = ${AU}; return !!a && !a.paused && a.currentTime > 0.2; })()`, 15000, 50);
  const pause = async () => { await tap(button('/^Pause$/')); await until(`${AU}?.paused === true`, 5000, 50); await wait(1300); };
  /** Some seconds of item 0 at 10 sats a second, a pause, and the press on play that sends them. */
  async function stream() {
    const mark = records.length; const outMark = out.length;
    await row(0);
    t.ok('the item plays', await plays());
    await wait(3200);
    await pause();
    await tap(button('/^Play$/'));
    await plays();
    const got = await legs(mark, 3);
    await pause();
    await wait(2000);
    return { got, went: out.slice(outMark) };
  }
  /** The wallet's Streaming screen. */
  async function openStreaming() {
    await js('scrollTo(0, 0)');
    await tap(`document.querySelector('button[aria-label="Manage Lightning wallet"], button[aria-label="Connect Lightning wallet"]')`);
    const ROW = `${DIALOG}?.querySelector('[data-wallet-row="streaming"]')`;
    await until(`!!(${ROW})`, 8000);
    await tap(ROW);
    t.ok('the wallet has a Streaming screen', await until(`!!document.querySelector('[data-stream-name]')`, 8000));
  }
  return { t, npub, pk, sk, self, SIGNED_IN, records, out, js, until, tap, get, open, load, openStreaming, songsUrl, openBoost, sendIt, legs, boost, closeAll, stream, close: () => space.close() };
}

/** What the records say about posting, once each: `true`, `false` or `absent`. */
const says = (got) => [...new Set(got.map(({ b }) => (b && 'nostr' in b ? b.nostr : 'absent')))];
const payees = (got) => got.map((r) => r.to).sort();
const only = (got, key) => [...new Set(got.map(({ b }) => b?.[key] ?? 'absent'))];
const THREE = ['Ann', 'Ben', 'Cat'];

// -----------------------------------------------------------------------------------------------
/** A copy of the settings on Nostr that names the old wallet: a page load reads it. */
function plantSettings(L) {
  const copy = finalizeEvent({
    kind: 30078, created_at: Math.floor(Date.now() / 1000) - 3600, tags: [['d', 'boostmebitch:settings']],
    content: nip44.v2.encrypt(JSON.stringify({ railPref: 'nwc', favPrivacy: 'public' }), L.self),
  }, L.sk);
  relay.events.set(copy.id, copy);
}

section(1, 'The boost window, signed in: the three choices, and what goes to Nostr', async (t, L) => {
  plantSettings(L);
  await L.open({ ...L.SIGNED_IN, ...CHOICE.off });
  const off = await L.boost({ from: 'New Name' });
  t.equal("Don't post: each payee is told, on both rails", [payees(off.got), says(off.got)], [THREE, [false]]);
  t.equal('…one of them by the BoostBox record', off.got.filter((r) => r.box).map((r) => r.to), ['Cat']);
  t.equal('…and gets the name, the message and the key as ever', [only(off.got, 'sender_name'), only(off.got, 'message'), only(off.got, 'sender_id')], [['New Name'], ['Great show'], [L.pk]]);
  t.equal("Don't post: nothing goes to Nostr", off.went, []);
  const kept = async () => [await L.get('bmb:rail_pref'), await L.get(`bmb:sender_name:${L.npub}`)];
  t.equal('…and this device still knows the wallet and the name', await kept(), ['webln', 'New Name']);
  const loaded = L.out.length;
  await L.load();
  await wait(3000);
  t.equal('…after a reload too, which sends nothing either', [await kept(), L.out.slice(loaded)], [['webln', 'New Name'], []]);

  const mine = await L.boost({ choose: 'My feed' });
  t.equal('My feed: each record says true', [payees(mine.got), says(mine.got), only(mine.got, 'sender_id')], [THREE, [true], [L.pk]]);
  t.ok('…the note goes out, so this test hears one', mine.went.includes('EVENT 1'), mine.went.join(', '));
  t.ok('…and so does the wallet, a setting that syncs', mine.went.includes('EVENT 30078'), mine.went.join(', '));

  const anon = await L.boost({ choose: 'Anonymous' });
  t.equal('Anonymous: true as well, and no key', [payees(anon.got), says(anon.got), only(anon.got, 'sender_id')], [THREE, [true], ['absent']]);
  t.ok('…the site is asked to sign, and the person\'s signer is not', anon.went.some((x) => x.startsWith('POST /api/nostr/')) && !anon.went.includes('sign 1'), anon.went.join(', '));
});

section(2, 'The choice at the press counts: the picker changes while it pays, and a failed split is sent again', async (t, L) => {
  const RETRY = inDialog(/^retry\b/i);
  await L.open({ ...L.SIGNED_IN, ...CHOICE.off });
  for (const [at, later, want] of [["Don't post", 'My feed', false], ['My feed', "Don't post", true]]) {
    await L.js(`window.__payMs = 1500; window.__refuse = 'Ben'`);
    t.ok('the boost window opens', await L.openBoost());
    await L.tap(pick(at));
    const mark = L.records.length; const outMark = L.out.length;
    await L.sendIt();
    await L.legs(mark, 1);
    await L.tap(pick(later));
    t.equal(`${at} at the press, then ${later} while it pays`, await L.js(`${pick(later)}?.getAttribute('aria-pressed')`), 'true');
    const first = await L.legs(mark, 3);
    t.equal('…each record has the choice of the press', [payees(first), says(first)], [THREE, [want]]);
    t.ok('…RETRY is offered for the refused split', await L.until(`!!(${RETRY}) && !(${RETRY}).disabled`, 20000), await L.js(`(${DIALOG}?.innerText ?? '').replace(/\\s+/g, ' ')`));
    await L.js(`window.__refuse = ''`);
    await L.tap(RETRY);
    const again = await L.legs(mark + 3, 1);
    t.equal('…and the split that is sent again has it too, in the same boost', [payees(again), says(again), only(again, 'uuid')], [['Ben'], [want], only(first.filter((r) => !r.box), 'uuid')]);
    await wait(QUIET_MS);
    const went = L.out.slice(outMark);
    if (want) t.ok('…its note is posted', went.includes('EVENT 1'), went.join(', '));
    else t.equal('…and nothing goes to Nostr', went, []);
    await L.closeAll();
  }
});

section(3, 'BOOST ALL: each song and each share of the show', async (t, L) => {
  const EVERYONE = ['Ann', 'Ann', 'Artist 0', 'Artist 1', 'Ben', 'Ben', 'Cat', 'Cat'];
  await L.open({ ...L.SIGNED_IN, ...CHOICE.off }, L.songsUrl);
  const off = await L.boost({ all: true, count: 8, from: 'New Name' });
  t.equal("Don't post: every record says false", [payees(off.got), says(off.got)], [EVERYONE, [false]]);
  t.equal('…and nothing goes to Nostr', off.went, []);
  t.equal('…and this device still knows the wallet and the name', [await L.get('bmb:rail_pref'), await L.get(`bmb:sender_name:${L.npub}`)], ['webln', 'New Name']);
  const mine = await L.boost({ all: true, choose: 'My feed', count: 8 });
  t.equal('My feed: every record says true', [payees(mine.got), says(mine.got)], [EVERYONE, [true]]);
  t.ok('…and the summary note goes out', mine.went.includes('EVENT 1'), mine.went.join(', '));
  const anon = await L.boost({ all: true, choose: 'Anonymous', count: 8 });
  t.equal('Anonymous: true, and no key', [payees(anon.got), says(anon.got), only(anon.got, 'sender_id')], [EVERYONE, [true], ['absent']]);
});

section(4, 'Signed out: the box', async (t, L) => {
  const BOX = `${DIALOG}?.querySelector('input[type="checkbox"].accent-nostr')`;
  await L.open({ ...CHOICE.off, 'bmb:relays': JSON.stringify([RELAY]) });
  const off = await L.boost();
  t.equal('empty: false', [payees(off.got), says(off.got), only(off.got, 'sender_id')], [THREE, [false], ['absent']]);
  t.equal('…and nothing goes to Nostr', off.went, []);
  t.ok('the window opens again', await L.openBoost());
  await L.tap(BOX);
  t.equal('the box is ticked', await L.js(`${BOX}?.checked`), true);
  await L.closeAll();
  const on = await L.boost();
  t.equal('ticked: true', [payees(on.got), says(on.got)], [THREE, [true]]);
  t.ok('…and the site is asked to sign the note', on.went.some((x) => x.startsWith('POST /api/nostr/')), on.went.join(', '));
});

section(5, 'Streamed sats: false with "Don\'t post", and no word about it else', async (t, L) => {
  const ON = { 'bmb:stream_on': '1', 'bmb:stream_rate': '600', 'bmb:rail_pref': 'webln', 'bmb:stream_receipts': '1' };
  for (const [name, choice, want] of [["Don't post", CHOICE.off, [false]], ['My feed', CHOICE.mine, ['absent']], ['Anonymous', CHOICE.anonymous, ['absent']]]) {
    await L.open({ ...L.SIGNED_IN, ...ON, ...choice });
    const { got, went } = await L.stream();
    t.equal(`${name}: what a streamed payment says`, [payees(got), says(got), [...new Set(got.map((r) => r.b?.action))]], [THREE, want, ['stream']]);
    if (choice === CHOICE.off) t.equal('…and nothing goes to Nostr', went, []);
  }
});

/** "Nostr settings", from the account menu. */
async function nostrSettings(L) {
  await L.tap(`document.querySelector('button[aria-label^="Account"], header button[aria-haspopup="menu"]')`);
  await L.until(`!!document.querySelector('[data-menu-row="posting"]')`, 5000);
  await L.tap(`document.querySelector('[data-menu-row="posting"]')`);
}

section(6, 'What a "Don\'t post" boost kept here: "Nostr settings" says so, and a press there sends it', async (t, L) => {
  plantSettings(L);
  await L.open({ ...L.SIGNED_IN, ...CHOICE.off });
  t.equal('the boost sends nothing', (await L.boost({ from: 'New Name' })).went, []);
  const mark = L.out.length;
  await nostrSettings(L);
  const [WHERE, TEXT, NONE] = ALPHA ? ['[data-site-status]', '2 changes wait.', 'No change waits.'] : ['[data-nostr-sync="settings"]', 'A change made here is not on Nostr yet', 'On: your last wallet'];
  const text = `(document.querySelector('${WHERE}')?.innerText ?? '')`;
  t.ok('the screen says that something waits', await L.until(`${text}.includes(${JSON.stringify(TEXT)})`, 10000), await L.js(text));
  await wait(QUIET_MS);
  t.equal('…and to look at it sends nothing', L.out.slice(mark), []);
  if (ALPHA) await L.tap(`[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'SYNC NOW')`);
  else for (const on of ['false', 'true']) {
    await L.tap(`document.querySelector('${WHERE}')`);
    await L.until(`document.querySelector('${WHERE}').getAttribute('aria-checked') === '${on}'`, 5000);
  }
  t.ok(ALPHA ? 'SYNC NOW sends it' : 'the switch, off and on, sends it', await L.until(`${text}.includes(${JSON.stringify(NONE)}) && !${text}.includes(${JSON.stringify(TEXT)})`, 20000), await L.js(text));
  const d = `boostmebitch:settings${ALPHA ? ':alpha' : ''}`;
  const note = [...relay.events.values()].filter((e) => e.pubkey === L.pk && e.tags.some((x) => x[0] === 'd' && x[1] === d)).sort((a, b) => b.created_at - a.created_at)[0];
  const says = JSON.parse(note?.content ? nip44.v2.decrypt(note.content, L.self) : '{}');
  t.equal('…and the copy on Nostr has it', ALPHA ? [says.set?.rail?.[0], says.set?.from?.[0]] : says.railPref, ALPHA ? ['webln', 'New Name'] : 'webln');
});

// --- streamed sats: a choice of their own, alpha only (Chad, 2026-12-27: "yes add that") ---------
const STREAMS = { 'bmb:stream_on': '1', 'bmb:stream_rate': '600', 'bmb:rail_pref': 'webln' };
const OWN = '[data-stream-nostr]';
/** What the control shows: the pressed button, or 'none', and the line that says what applies. */
const shown = (L) => L.js(`(() => { const c = document.querySelector('${OWN}'); if (!c) return null; const on = [...c.querySelectorAll('button[aria-pressed="true"]')].map((b) => b.textContent.trim()); return [on.join() || 'none', c.querySelector('[role="status"]').innerText.trim()]; })()`);
const own = (label) => `[...document.querySelectorAll('${OWN} button')].find((b) => b.textContent.trim() === ${JSON.stringify(label)})`;
const SAYS = {
  open: 'You have not chosen: each payment says nothing about Nostr, so it can go there.',
  follows: 'You have not chosen. Your boosts are on “Don’t post”, so each payment says to keep it off Nostr.',
  yes: 'Each payment says that it can go to Nostr.',
  no: 'Each payment says to keep it off Nostr.',
};
const [YES, NO] = ['Can go to Nostr', 'Keep off Nostr'];
const boosts = (label) => `[...document.querySelectorAll('[data-menu-screen="posting"] button[aria-pressed]')].find((b) => b.textContent.trim() === ${JSON.stringify(label)})`;

if (ALPHA) section(7, 'Streamed sats have a choice of their own: never chosen, each choice, a reload, the wallet, the reset', async (t, L) => {
  const said = async (name, want) => { const { got, went } = await L.stream(); t.equal(`${name}: what a streamed payment says`, [payees(got), says(got)], [THREE, [want]]); return went; };
  const reopen = async () => { await L.load(); await nostrSettings(L); await L.until(`!!document.querySelector('${OWN}')`, 5000); };
  await L.open({ ...L.SIGNED_IN, ...STREAMS, ...CHOICE.mine });
  await nostrSettings(L);
  t.ok('"Nostr settings" has the control', await L.until(`!!document.querySelector('${OWN}')`, 5000));
  t.equal('never chosen: no button is pressed, and the line says what applies', await shown(L), ['none', SAYS.open]);
  await L.tap(boosts("Don't post"));
  await wait(200);
  t.equal('…it follows the boost choice on the same screen', await shown(L), ['none', SAYS.follows]);
  await L.tap(boosts('My feed'));
  t.equal('nothing is stored before a press', await L.get('bmb:stream_nostr'), null);
  const mark = L.out.length;
  await L.tap(own(NO));
  await wait(200);
  t.equal('"Keep off Nostr" is pressed, and the line says it', await shown(L), [NO, SAYS.no]);
  await wait(QUIET_MS);
  t.equal('the choice goes to the other devices as the boost choice does: one encrypted note, nothing public', [...new Set(L.out.slice(mark).filter((x) => /^EVENT/.test(x)))], ['EVENT 30078']);
  await reopen();
  t.equal('a reload keeps it', await shown(L), [NO, SAYS.no]);
  await L.load();
  t.equal('…and the app sends nothing for a streamed payment', await said('kept off, boosts on "My feed"', false), []);
  t.equal('a boost keeps its own choice', says((await L.boost({ from: 'Ann' })).got), [true]);
  await reopen();
  await L.tap(own(YES));
  await L.tap(boosts("Don't post"));
  await wait(200);
  t.equal('"Can go to Nostr" stands, also with boosts on "Don\'t post"', await shown(L), [YES, SAYS.yes]);
  await L.load();
  await said('can go, boosts on "Don\'t post"', true);
  await L.load();
  await L.openStreaming();
  t.equal('the wallet\'s Streaming screen shows the same choice', await shown(L), [YES, SAYS.yes]);
  await L.tap(own(NO));
  await wait(200);
  t.equal('…and sets the same one', [await shown(L), await L.get('bmb:stream_nostr')], [[NO, SAYS.no], '0']);
  await reopen();
  t.equal('…which "Nostr settings" shows', await shown(L), [NO, SAYS.no]);
  await L.tap(`document.querySelector('[data-nostr-reset]')`);
  await wait(300);
  t.equal('RESET TO DEFAULTS takes the choice away', [await shown(L), await L.get('bmb:stream_nostr')], [['none', SAYS.open], null]);
});

if (!ALPHA) section(8, 'Not on alpha: no control, and a choice that stands in the browser changes nothing', async (t, L) => {
  for (const [name, stored, choice, want] of [['kept off, boosts on "My feed"', '0', CHOICE.mine, 'absent'], ['can go, boosts on "Don\'t post"', '1', CHOICE.off, false]]) {
    await L.open({ ...L.SIGNED_IN, ...STREAMS, ...choice, 'bmb:stream_nostr': stored });
    await nostrSettings(L);
    await wait(300);
    const inSettings = await shown(L);
    await L.load();
    await L.openStreaming();
    t.equal('no control on either screen', [inSettings, await shown(L), await L.js(`!!document.querySelector('[data-stream-name]')`)], [null, null, true]);
    await L.load();
    t.equal(`stored "${name}": the payment says what it did before`, says((await L.stream()).got), [want]);
  }
});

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
console.log(fails ? `\n${fails} nostr-choice check(s) FAILED.` : '\nAll nostr-choice checks passed.');
host.closeAllConnections();
host.close();
await exit(fails ? 1 : 0);
