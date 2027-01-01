// Drives the player's BOOST while playback moves to the next track, in a real
// browser, against a stub wallet. Issue #551: "the boost screen disappeared when
// the track changed so I couldn't see if everything went through" — a musicL
// playlist, the player's BOOST pressed with a few seconds of the track left.
//
// WHAT IT PINS. `<Player>` used to render `<BoostModal>` from the store's live
// `current`, gated on that item's `hasValue`. A playlist row's payee is not read
// until it plays (`valueNotRead`), so the moment the next track started the gate
// went false and the modal unmounted — mid-send included — and when the new
// track's block arrived the modal came BACK, fresh, for the new track. The modal
// now stays on the item it was opened for until the listener closes it. Sections
// 1 and 2 move on with ⏭, before Send and mid-send; section 3 lets the track END
// (`stepOnEnd`, the reported path) under a failed leg, so the Retry must survive.
// Against the code before the fix, 31 of 84 checks fail, every one on the screen.
//
// WHAT IT ALSO PROVES ABOUT THE MONEY, and this half passes on the old code too:
// the send that was in flight finishes against the ORIGINAL track — one keysend
// to that track's payee, a boostagram naming that track, and a `StoredBoost`
// naming it. `go()` pays from the values it captured at the press, so unmounting
// the modal never stopped or redirected a leg; what the listener lost was the
// screen that would have said so.
//
// AND THE BROWSER'S BACK BUTTON MID-SEND. An open modal is a history entry
// (components/use-modal-history.ts) and back closes one — but not while legs are
// out: section 2 presses it during the held send and the modal, the page and the
// history all stay where they were.
//
// AND A LIVE SHOW, whose payee is the song on air and moves under an open modal
// BY DESIGN. Section 4 pins both halves: before Send the modal still follows the
// on-air song (the fix changes no live payee), and from the press it keeps the
// song the leg paid, so the result stays beside that song's payee. One item of
// Homegrown Hits is made live in the browser, as `e2e:livecatchup` does, its
// audio is a local tone (`ffmpeg`), and `/api/live-value` is stubbed so the test
// decides which song is on air; `bmbLive().poll()` makes the watcher read it now.
//
// AND WHAT THE SHEET SAYS BEFORE THE PRESS (2026-12-15). Section 5 replays a
// live boost of 999 sats during a song at 91%: the sheet's header must name the
// song, its cover and artist, "<song> by <artist> gets 91% 909 sat" and the show's 9% and
// 90 sats, follow the air until Send and hold the paid song after it, and never
// call a host segment a song; the legs must be the sats it named. The cover is a
// real image read through `/api/art`; the artist is a stubbed `/api/remote-item`.
// 5b (2026-12-31) gives the show its push channel, a socket.io stand-in on localhost:
// one block with the show's three payees beside the song's four and no share of its own.
// The header must say 99% and 1% and name who shares the song, claim no share when the
// show is not in the block, and the seven legs must be what they were.
//
// AND A LIVE SHOW THAT ENDS (2026-12-31). Section 6 lets the next item start under the open
// window of a live one. Before Send the window is still the show's, and pays the show's own
// block; after Send it stays with the song that it paid, and with the answer of the wallet.
// A show with no block of its own names nobody between two songs: the window stays, says so,
// and keeps SEND off until the next song is there.
//
// NOTHING HERE LEAVES THE MACHINE FOR MONEY OR FOR NOSTR. The wallet is a stub on
// `local-relay.mjs`, every payee is a `type="node"` keysend through it, the note is
// off (`bmb:share_nostr` = '0') and both signing routes are blocked — the script
// fails if either is asked. The playlist, its audio and the Homegrown Hits feed are
// read from the real network, because a real musicL playlist is the medium the
// report came from; each track's value block is stubbed on the wire, one payee per
// track, and the live show's blocks are stubbed the same way.
//
//   SITE_NOSTR_SK= npm run build && SITE_NOSTR_SK= npm run start
//   npm run e2e:boosttrack            (APP_URL=http://127.0.0.1:3102 for another port)

import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { finalizeEvent, generateSecretKey, getPublicKey, nip44 } from 'nostr-tools';
import { WebSocketServer } from 'ws';
import { MINI_BAR, checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { createRelay } from './local-relay.mjs';

const APP = process.env.APP_URL ?? 'http://127.0.0.1:3000';
const PLAYLIST = 'https://raw.githubusercontent.com/ChadFarrow/chadf-musicl-playlists/refs/heads/main/docs/HGH-music-playlist.xml';
const BOOST_ROW = 'button[aria-label^="Boost this track"]';
const PLAYER_BOOST = '[aria-label="Send a boost"]';
const BOOSTAGRAM_TLV = 7629169;
/** Homegrown Hits, whose one rewritten item plays as the live show. */
const HGH = 'ac746d09-7c3b-5bcd-b28a-f12d6456ca8f';
const LIVE_GUID = 'e2e-live-boost';

await requireApp(APP, `Nothing is serving ${APP}. Start it with \`SITE_NOSTR_SK= npm run build && SITE_NOSTR_SK= npm run start\`.`);
const t = checker();
/** `ONLY=6` runs section 0 and that one; 5 needs 4 before it. */
const ONLY = (process.env.ONLY ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const section = (s) => { const on = !ONLY.length || ONLY.includes(s.split('.')[0]); if (on) console.log(`\n${s}`); return on; };

// --- A stub NIP-47 wallet on a local relay ---------------------------------------------
const relay = createRelay({ port: 0, log: null });
const relayPort = await relay.ready;
const walletSk = generateSecretKey();
const walletPub = getPublicKey(walletSk);
const clientSk = generateSecretKey();
const clientPub = getPublicKey(clientSk);
const conversation = nip44.getConversationKey(walletSk, clientPub);
const METHODS = ['get_info', 'get_balance', 'pay_keysend', 'pay_invoice'];
// `hold` parks a payment request unanswered, which is what a send in flight is.
// `refuseNext` answers the next one with a refusal the app reads as "nothing was
// sent" (`explainPaymentError`'s no-wallet arm): the cheapest way to a leg the
// Retry button offers. Which refusal it is does not matter here.
const wallet = { sats: 50000, pays: [], hold: false, held: [], refuseNext: false };

const walletWs = new WebSocket(`ws://127.0.0.1:${relayPort}`);
const signAndSend = (tmpl) => walletWs.send(JSON.stringify(['EVENT', finalizeEvent({ created_at: Math.floor(Date.now() / 1000), ...tmpl }, walletSk)]));
const reply = (e, method, result, error = { code: 'NOT_IMPLEMENTED', message: `${method} is not stubbed` }) => signAndSend({
  kind: 23195,
  tags: [['p', clientPub], ['e', e.id]],
  content: nip44.encrypt(JSON.stringify(result
    ? { result_type: method, result }
    : { result_type: method, result: null, error }), conversation),
});
const payResult = () => ({ preimage: 'ab'.repeat(32) });
walletWs.onmessage = (m) => {
  const msg = JSON.parse(m.data);
  if (msg[0] !== 'EVENT' || msg[1] !== 'wallet') return;
  const e = msg[2];
  const { method, params } = JSON.parse(nip44.decrypt(e.content, conversation));
  if (method === 'get_info') return reply(e, method, { methods: METHODS, alias: 'stub', pubkey: walletPub, network: 'mainnet', block_height: 1, block_hash: '00', color: '#000000' });
  if (method === 'get_balance') return reply(e, method, { balance: wallet.sats * 1000 });
  if (method === 'pay_keysend' || method === 'pay_invoice') {
    wallet.pays.push({ method, params });
    if (wallet.refuseNext) {
      wallet.refuseNext = false;
      return reply(e, method, null, { code: 'OTHER', message: 'no payment provider available' });
    }
    if (wallet.hold) { wallet.held.push(() => reply(e, method, payResult())); return; }
    return reply(e, method, payResult());
  }
  reply(e, method, null);
};
await new Promise((resolve, reject) => { walletWs.onopen = resolve; walletWs.onerror = reject; });
walletWs.send(JSON.stringify(['REQ', 'wallet', { kinds: [23194], '#p': [walletPub] }]));
signAndSend({ kind: 13194, tags: [['encryption', 'nip44_v2']], content: METHODS.join(' ') });
const releaseWallet = () => { wallet.hold = false; for (const f of wallet.held.splice(0)) f(); };

const URI = `nostr+walletconnect://${walletPub}?relay=ws://127.0.0.1:${relayPort}&secret=${Buffer.from(clientSk).toString('hex')}`;

/** What one keysend carried: its payee and the boostagram in TLV 7629169. */
const decodePay = (p) => {
  const rec = (p.params?.tlv_records ?? []).find((r) => r.type === BOOSTAGRAM_TLV);
  let boostagram = null;
  try { boostagram = rec ? JSON.parse(Buffer.from(rec.value, 'hex').toString('utf8')) : null; } catch { /* left null */ }
  return { pubkey: p.params?.pubkey, sats: (p.params?.amount ?? 0) / 1000, boostagram };
};

// --- One payee per track, on the wire ------------------------------------------------
// The Nth item guid the page asks about is paid by "E2E payee N" at node 02NN…NN, so
// every leg says which track's block it was computed from.
const valueGuids = [];
const payeeFor = (n) => ({ name: `E2E payee ${n}`, address: `02${String(n).padStart(2, '0').repeat(32)}` });
const valueFor = (guid) => {
  if (!valueGuids.includes(guid)) valueGuids.push(guid);
  const n = valueGuids.indexOf(guid) + 1;
  return {
    read: true,
    value: { type: 'lightning', method: 'keysend', recipients: [{ ...payeeFor(n), type: 'node', split: 100 }] },
    valueTimeSplits: [],
  };
};

// --- The browser ----------------------------------------------------------------------
const { page } = await launchChrome({ name: 'boost-track-change', autoplay: true, args: ['--disable-gpu'] });
const { send, js, on } = page;
const signingAsked = [];
// While set, an item-value read waits unanswered — the moment a musicL track has
// started and its payee is not read yet, held open long enough to look at.
const valueHold = { on: false, held: [] };
const answerValue = (requestId, url) => send('Fetch.fulfillRequest', {
  requestId,
  responseCode: 200,
  responseHeaders: [{ name: 'content-type', value: 'application/json' }],
  body: Buffer.from(JSON.stringify(valueFor(new URL(url).searchParams.get('itemGuid')))).toString('base64'),
});
const releaseValues = async () => {
  valueHold.on = false;
  for (const { requestId, url } of valueHold.held.splice(0)) await answerValue(requestId, url);
};
// --- The live show of section 4 -------------------------------------------------------
// Its audio: a local tone, streamed, so the live item really plays.
const toneDir = mkdtempSync(join(tmpdir(), 'bmb-boosttrack-'));
execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=60',
  '-ac', '2', '-ar', '44100', '-b:a', '128k', '-write_xing', '0', '-id3v2_version', '0', join(toneDir, 'tone.mp3')]);
const tone = readFileSync(join(toneDir, 'tone.mp3'));
rmSync(toneDir, { recursive: true, force: true });
const streams = new Set();
const streamServer = http.createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'audio/mpeg', 'cache-control': 'no-store', 'access-control-allow-origin': '*' });
  let pos = 0;
  const produce = (n) => {
    while (n > 0) {
      const take = Math.min(n, tone.length - pos);
      res.write(tone.subarray(pos, pos + take));
      pos = (pos + take) % tone.length;
      n -= take;
    }
  };
  produce(54000);
  const timer = setInterval(() => produce(1600), 100);
  streams.add(res);
  req.on('close', () => { clearInterval(timer); streams.delete(res); });
});
await new Promise((r) => streamServer.listen(0, '127.0.0.1', r));
const STREAM = `http://127.0.0.1:${streamServer.address().port}/live.mp3`;
// The show's own block, and the song on air, which the test moves.
const SHOW_BLOCK = { type: 'lightning', method: 'keysend', recipients: [{ name: 'E2E show', address: payeeFor(90).address, type: 'node', split: 100 }] };
const songPayee = (n) => payeeFor(40 + n);
const song = (n) => ({
  startTime: 0,
  duration: 0,
  remotePercentage: 100,
  title: `E2E song ${n}`,
  remoteItem: { feedGuid: `e2e-feed-song-${n}`, itemGuid: `e2e-item-song-${n}` },
  value: { type: 'lightning', method: 'keysend', recipients: [{ name: `E2E song ${n} payee`, address: songPayee(n).address, type: 'node', split: 100 }] },
});
// `bare`: the show has no block of its own. `gap`: no song is on the air.
const onAir = { n: 1, polls: 0, split: null, bare: false, gap: false };
// Section 5: the 2026-12-15 report. A live show played a song as its intro; its
// block sent 91% of a 999-sat boost to the song (909 sats) and 9% to the show
// (90), as the block said, while the listener believed they boosted the show.
const REPORT_SONG = {
  startTime: 0,
  duration: 0,
  remotePercentage: 91,
  title: 'E2E report song',
  feedMedium: 'music',
  image: 'https://behindthesch3m3s.com/wp-content/uploads/2024/01/75fb429c915ce139.jpeg',
  remoteItem: { feedGuid: 'e2e-feed-report', itemGuid: 'e2e-item-report' },
  value: { type: 'lightning', method: 'keysend', recipients: [{ name: 'E2E report payee', address: payeeFor(47).address, type: 'node', split: 100 }] },
};
// A host segment on air: payees, but no item and no type, so not a song.
const PROMO = {
  startTime: 0,
  duration: 0,
  remotePercentage: 100,
  title: 'E2E promo',
  value: { type: 'lightning', method: 'keysend', recipients: [{ name: 'E2E promo payee', address: payeeFor(48).address, type: 'node', split: 100 }] },
};

// Section 5b: the show's push channel (`<podcast:liveValue>`, socket.io), on localhost. What it
// sends is the shape of Homegrown Hits 165 (2026-12-31): no `settings.split`, and the show's own
// three payees (50/49/1) at 1% beside the song's four at 99%.
const MIXED_SHOW = { type: 'lightning', method: 'keysend', recipients: [['E2E host', 50, 61], ['E2E co-host', 49, 62], ['E2E helper', 1, 63]]
  .map(([name, split, n]) => ({ name, address: payeeFor(n).address, type: 'node', split })) };
const MIXED = [['E2E host', 0.5, 61], ['E2E co-host', 0.49, 62], ['E2E helper', 0.01, 63], ['longy', 77.22, 71], ['nmnu', 19.8, 72], ['MSP 2.0', 0.99, 73], ['Podcastindex.org', 0.99, 74]]
  .map(([name, split, n]) => ({ name, address: payeeFor(n).address, type: 'node', split, customKey: '', customValue: '' }));
const mixedBlock = (title, destinations) => ({
  title, type: 'music', image: REPORT_SONG.image, blockGuid: `e2e-block-${title}`, eventGuid: 'e2e',
  feedGuid: 'e2e-feed-mixed', itemGuid: `e2e-item-${title}`, settings: {},
  value: { type: 'lightning', method: 'keysend', destinations },
});
const channel = { on: false, block: mixedBlock('E2E mixed song', MIXED), sockets: new Map() };
const channelServer = new WebSocketServer({ host: '127.0.0.1', port: 0 });
channelServer.on('connection', (ws) => {
  ws.send(`0${JSON.stringify({ sid: 'e2e', upgrades: [], pingInterval: 600000, pingTimeout: 600000, maxPayload: 1000000 })}`);
  ws.on('message', (m) => {
    const text = String(m);
    if (!text.startsWith('40')) return;
    const ns = text.slice(2).split(',')[0];
    channel.sockets.set(ws, ns);
    ws.send(`40${ns},{"sid":"e2e"}`);
    pushBlock(channel.block);
  });
  ws.on('close', () => channel.sockets.delete(ws));
});
await new Promise((r) => channelServer.on('listening', r));
/** Put a block on the channel: every listener gets it. */
function pushBlock(block) {
  channel.block = block;
  for (const [ws, ns] of channel.sockets) ws.send(`42${ns},${JSON.stringify(['remoteValue', block])}`);
}

await send('Fetch.enable', {
  patterns: [
    { urlPattern: '*/api/item-value*', requestStage: 'Request' },
    { urlPattern: '*/api/nostr/site-sign*', requestStage: 'Request' },
    { urlPattern: '*/api/nostr/zap-receipt-sign*', requestStage: 'Request' },
    { urlPattern: '*/api/feed?*', requestStage: 'Response' },
    { urlPattern: '*/api/live-status?*', requestStage: 'Request' },
    { urlPattern: '*/api/live-value?*', requestStage: 'Request' },
    { urlPattern: '*/api/remote-item?*', requestStage: 'Request' },
  ],
});
const fulfillJson = (requestId, data, code = 200, headers = [{ name: 'content-type', value: 'application/json' }]) =>
  send('Fetch.fulfillRequest', { requestId, responseCode: code, responseHeaders: headers, body: Buffer.from(JSON.stringify(data)).toString('base64') });
on(async (m) => {
  if (m.method !== 'Fetch.requestPaused') return;
  const { requestId, request, responseStatusCode, responseHeaders } = m.params;
  try {
    if (request.url.includes('/api/live-status')) {
      await fulfillJson(requestId, { ok: true, items: [{ guid: LIVE_GUID, status: 'live' }] });
      return;
    }
    if (request.url.includes('/api/live-value')) {
      onAir.polls += 1;
      await fulfillJson(requestId, channel.on
        ? { split: null, signal: 'none', value: MIXED_SHOW, liveStatus: 'live' }
        : { split: onAir.gap ? null : onAir.split ?? song(onAir.n), signal: onAir.gap ? 'none' : 'remote-item', value: onAir.bare ? null : SHOW_BLOCK, liveStatus: 'live' });
      return;
    }
    if (request.url.includes('/api/remote-item')) {
      // Who made the song on air, for the sheet's header (display only).
      const item = new URL(request.url).searchParams.get('itemGuid');
      await fulfillJson(requestId, item === REPORT_SONG.remoteItem.itemGuid ? { artist: 'E2E artist' } : {});
      return;
    }
    if (request.url.includes('/api/feed')) {
      // One item of the show becomes a live broadcast on the local tone, paying
      // the stub show block. `liveValue` is dropped so no Split Kit socket opens.
      const r = await send('Fetch.getResponseBody', { requestId });
      const data = JSON.parse(r.result.base64Encoded ? Buffer.from(r.result.body, 'base64').toString('utf8') : r.result.body);
      // Only the show of section 4; every other feed passes through as it came.
      const isShow = data.podcast?.podcastGuid === HGH || data.episodes?.some((e) => e.podcastGuid === HGH);
      if (isShow && Array.isArray(data.episodes) && data.episodes.length) {
        const now = Math.floor(Date.now() / 1000);
        const base = data.episodes.find((e) => !e.liveStatus) ?? data.episodes[0];
        const live = { ...base, id: -990002, guid: LIVE_GUID, title: 'E2E live boost broadcast', liveStatus: 'live',
          liveStartTime: now - 600, liveEndTime: now + 3600, enclosureUrl: STREAM, enclosureType: 'audio/mpeg',
          value: channel.on ? MIXED_SHOW : onAir.bare ? null : SHOW_BLOCK, valueTimeSplits: [] };
        delete live.liveValue;
        if (channel.on) live.liveValue = { uri: `http://127.0.0.1:${channelServer.address().port}/event?event_id=e2e`, protocol: 'socket.io' };
        data.episodes = [live, ...data.episodes.filter((e) => !e.liveStatus)];
        if (onAir.music && data.podcast) data.podcast.medium = 'music';
        if (onAir.bare && data.podcast) data.podcast.value = null;
      }
      await fulfillJson(requestId, data, responseStatusCode,
        (responseHeaders ?? []).filter((h) => !/^content-(length|encoding)$/i.test(h.name)));
      return;
    }
    if (!request.url.includes('/api/item-value')) {
      signingAsked.push(request.url);
      await send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });
      return;
    }
    if (valueHold.on) { valueHold.held.push({ requestId, url: request.url }); return; }
    await answerValue(requestId, request.url);
  } catch (e) {
    console.log(`  (interception of ${request.url} failed: ${e.message})`);
    await send('Fetch.continueRequest', { requestId }).catch(() => {});
  }
});
await send('Page.enable');
// The "What's new" card is a dialog too, and a seeded wallet makes this a
// returning visitor, so it would open over the page: mark the newest entry seen.
const WHATS_NEW_ID = /id: '([^']+)'/.exec(readFileSync(new URL('../lib/whats-new.ts', import.meta.url), 'utf8'))?.[1] ?? '';
await send('Page.addScriptToEvaluateOnNewDocument', {
  source: `try { if (location.protocol === 'http:' && !localStorage.getItem('e2e-seeded')) {
    localStorage.setItem('e2e-seeded', '1');
    localStorage.setItem('bmb:nwc_uri', ${JSON.stringify(URI)});
    localStorage.setItem('bmb:share_nostr', '0');
    localStorage.setItem('bmb:whats_new', ${JSON.stringify(WHATS_NEW_ID)});
  } } catch {}`,
});

const until = async (fn, ms = 15000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await js(`(${fn})()`);
    if (v) return v;
    await wait(200);
  }
  return null;
};
const untilNode = async (fn, ms = 15000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return true;
    await wait(100);
  }
  return false;
};
/** What the boost modal shows, or null when none is on screen. */
const modal = () => js(`(() => {
  const d = document.querySelectorAll('[role="dialog"]');
  if (!d.length) return null;
  return {
    count: d.length,
    title: d[0].querySelector('h3')?.textContent ?? null,
    amount: d[0].querySelector('input[inputmode="numeric"]')?.value ?? null,
    text: d[0].innerText,
  };
})()`);
const nowPlaying = () => js(`document.querySelector(${JSON.stringify(MINI_BAR)})?.innerText ?? ''`);
const setAmount = (n) => js(`(() => {
  const i = document.querySelector('[role="dialog"] input[inputmode="numeric"]');
  if (!i) return false;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, '${n}');
  i.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
})()`);
// Waits for the button to be ENABLED first: SEND is disarmed for PAY_ARM_MS
// after the sheet first paints (lib/use-pay-arm.ts), and a press made in that
// window is the tap guard working, not the press this script means to make.
const pressDialogButton = async (re) => {
  const find = `[...(document.querySelector('[role="dialog"]')?.querySelectorAll('button') ?? [])].find((x) => ${re}.test(x.innerText) && !x.disabled)`;
  if (!(await until(`() => !!(${find})`, 5000))) return false;
  return js(`(() => {
    const b = ${find};
    if (!b) return false;
    b.click();
    return true;
  })()`);
};
/** The listener's ⏭ on the mini-bar. The modal is open over it; a click still lands. */
const pressNext = () => js(`(() => {
  const b = document.querySelector('${MINI_BAR} button[aria-label="Next track"]');
  if (!b || b.disabled) return false;
  b.click();
  return true;
})()`);
const openPlayerBoost = async () => {
  const opened = await until(`() => { const b = document.querySelector('${PLAYER_BOOST}'); return b && !b.disabled ? (b.click(), true) : null; }`, 30000);
  return opened && (await until(`() => !!document.querySelector('[role="dialog"] h3')`, 15000));
};
/** Wait for the mini-bar to stop naming `title`: the player moved to the next item. */
const movedOff = (title) => until(`() => { const m = document.querySelector('${MINI_BAR}'); return m && !m.innerText.includes(${JSON.stringify(title)}) ? true : null; }`, 15000);
const storedBoosts = () => js(`JSON.parse(localStorage.getItem('bmb:boosts:guest') || '[]')`);
/** The tab's place in its history, and the browser's own back button. */
const historyIndex = async () => (await send('Page.getNavigationHistory')).result.currentIndex;
const browserBack = async () => {
  const h = (await send('Page.getNavigationHistory')).result;
  await send('Page.navigateToHistoryEntry', { entryId: h.entries[h.currentIndex - 1].id });
};

section('0. A musicL playlist, a track playing, its payee read on play');
await send('Page.navigate', { url: `${APP}/?playlist=${encodeURIComponent(PLAYLIST)}` });
const rows = await until(`() => document.querySelectorAll('${BOOST_ROW}').length`, 60000);
t.ok('the playlist rows render', rows >= 4, `saw ${rows}`);
if (!(rows >= 4)) {
  // Every section below plays these rows, so going on only ends in a
  // TypeError far from the cause (seen in the Linux sandbox, 2026-12-10).
  console.log('\nstopped: the playlist never rendered. Its feed and tracks are read from the real network through');
  console.log('Podcast Index, so the server needs PODCAST_INDEX_KEY and the machine needs the internet.');
  await exit(1);
}
await js(`(() => {
  const li = [...document.querySelectorAll('ul.divide-y > li')].filter((r) => r.querySelector('button.btn-bolt-soft'))[0];
  li.querySelector('button').click();
})()`);
t.ok('the player\'s BOOST is live once the track\'s payee is read',
  !!(await until(`() => { const b = document.querySelector('${PLAYER_BOOST}'); return b && !b.disabled; }`, 30000)));
t.ok('the playing track has a ⏭ to the next track', !!(await until(`() => { const b = document.querySelector('${MINI_BAR} button[aria-label="Next track"]'); return b && !b.disabled; }`, 15000)));

if (section('1. The next track starts while the modal is open, before Send')) {
  t.ok('the modal opens from the player', await openPlayerBoost());
  const first = await modal();
  const titleA = first?.title;
  t.ok('it names the playing track', !!titleA && (await nowPlaying()).includes(titleA), `${titleA} / ${await nowPlaying()}`);
  await setAmount(100);
  t.ok('it lists that track\'s payee', !!(await until(`() => document.querySelector('[role="dialog"]')?.innerText.includes('E2E payee 1')`, 8000)));

  // The next track's payee is not read yet: a playlist row carries none.
  valueHold.on = true;
  t.ok('⏭ is pressed', await pressNext());
  t.ok('the player moves to the next track', !!(await movedOff(titleA)));
  await wait(1000);
  let m = await modal();
  t.ok('the modal is still on screen while the new track\'s payee is unread', !!m);
  t.equal('it still names the track it was opened for', m?.title ?? null, titleA);
  t.ok('with that track\'s payee', !!m?.text.includes('E2E payee 1'), m?.text.slice(0, 200));
  t.equal('and the amount the listener typed', m?.amount ?? null, '100');

  await releaseValues();
  await wait(2000);
  m = await modal();
  t.equal('once the new track\'s payee lands there is still ONE modal', m?.count ?? 0, 1);
  t.equal('and it did not move to the new track', m?.title ?? null, titleA);
  t.equal('nor to the new track\'s payee', !!m?.text.includes('E2E payee 2'), false);

  const before = wallet.pays.length;
  const sent = await pressDialogButton('/send 100 sat/i');
  t.ok('Send is pressed in that modal', sent);
  if (sent) {
    t.ok('one leg reaches the wallet', await untilNode(() => wallet.pays.length > before, 15000));
    const legs = wallet.pays.slice(before).map(decodePay);
    t.equal('exactly one keysend', legs.length, 1);
    t.equal('to the track the modal was opened for', legs[0]?.pubkey, payeeFor(1).address);
    t.equal('whose boostagram names that track', legs[0]?.boostagram?.episode, titleA);
    t.equal('by its item guid', legs[0]?.boostagram?.episode_guid, valueGuids[0]);
    t.ok('the modal shows the leg settled', !!(await until(`() => document.querySelector('[role="dialog"]')?.innerText.toLowerCase().includes('lightning: 1/1 sent')`, 10000)));
  }
  t.ok('a paid boost still closes itself', !!(await until(`() => !document.querySelector('[role="dialog"]')`, 8000)));
  await wait(2000);
  t.equal('and no modal comes back for the new track', await modal(), null);
}

if (section('2. The next track starts while the leg is still going out')) {
  const playing = await nowPlaying();
  t.ok('the modal opens on the track now playing', await openPlayerBoost());
  const titleB = (await modal())?.title;
  t.ok('it names the playing track', !!titleB && playing.includes(titleB), `${titleB} / ${playing}`);
  await setAmount(100);
  t.ok('it lists that track\'s payee', !!(await until(`() => document.querySelector('[role="dialog"]')?.innerText.includes('E2E payee 2')`, 8000)));

  wallet.hold = true;
  const before = wallet.pays.length;
  t.ok('Send is pressed', await pressDialogButton('/send 100 sat/i'));
  t.ok('the leg reaches the wallet, which does not answer yet', await untilNode(() => wallet.held.length === 1, 15000));
  t.ok('the modal says it is sending', !!(await until(`() => document.querySelector('[role="dialog"]')?.innerText.toLowerCase().includes('sending')`, 5000)));

  // The browser's back button mid-send changes NOTHING. An open modal is a
  // history entry (components/use-modal-history.ts), and back closes one — but
  // not this one: `dismissable={false}` while legs are out, so its entry is
  // pushed again and the page under it does not move either.
  const urlMidSend = await js('location.href');
  const indexMidSend = await historyIndex();
  await browserBack();
  await wait(1000);
  let m = await modal();
  t.ok('a back press mid-send leaves the modal on screen', !!m);
  t.ok('…still sending', !!m?.text.toLowerCase().includes('sending'));
  t.equal('…on the same page, its entry pushed again', [await js('location.href'), await historyIndex()], [urlMidSend, indexMidSend]);

  valueHold.on = true;
  t.ok('⏭ is pressed mid-send', await pressNext());
  t.ok('the player moves to the next track', !!(await movedOff(titleB)));
  await wait(1000);
  m = await modal();
  t.ok('the modal is still on screen mid-send', !!m);
  t.equal('it still names the track being paid', m?.title ?? null, titleB);
  t.ok('with the payee being paid', !!m?.text.includes('E2E payee 2'), m?.text.slice(0, 200));
  t.ok('and still says it is sending', !!m?.text.toLowerCase().includes('sending'));

  releaseWallet();
  t.ok('the modal shows the leg settled', !!(await until(`() => document.querySelector('[role="dialog"]')?.innerText.toLowerCase().includes('lightning: 1/1 sent')`, 10000)));

  // The money half. These pass on the old code too: the send never depended on the
  // modal staying mounted.
  const legs = wallet.pays.slice(before).map(decodePay);
  t.equal('exactly one keysend', legs.length, 1);
  t.equal('to the track that was playing at the press', legs[0]?.pubkey, payeeFor(2).address);
  t.equal('for the amount pressed', legs[0]?.sats, 100);
  t.equal('whose boostagram names that track', legs[0]?.boostagram?.episode, titleB);
  t.equal('by its item guid', legs[0]?.boostagram?.episode_guid, valueGuids[1]);
  const stored = (await storedBoosts())[0];
  t.equal('the boost log names that track', stored?.episodeTitle, titleB);
  t.equal('by its item guid', stored?.episodeGuid, valueGuids[1]);
  t.equal('with the one leg settled', (stored?.legs ?? []).map((l) => l.ok), [true]);

  await releaseValues();
  t.ok('a paid boost still closes itself', !!(await until(`() => !document.querySelector('[role="dialog"]')`, 8000)));
  await wait(2000);
  t.equal('and no modal comes back for the new track', await modal(), null);
  t.equal('…and its close stepped back off its entry', await historyIndex(), indexMidSend - 1);
}

if (section('3. The track ENDS on its own while a failed leg waits for Retry')) {
  // The reported path: a list that plays as tracks steps on when a track ends
  // (`stepOnEnd`), not on the listener's ⏭. And the case where seeing the result
  // matters most — a leg that did not go through, and the Retry that finishes it.
  const playing = await nowPlaying();
  t.ok('the modal opens on the track now playing', await openPlayerBoost());
  const titleC = (await modal())?.title;
  t.ok('it names the playing track', !!titleC && playing.includes(titleC), `${titleC} / ${playing}`);
  await setAmount(100);
  t.ok('it lists that track\'s payee', !!(await until(`() => document.querySelector('[role="dialog"]')?.innerText.includes('E2E payee 3')`, 8000)));

  wallet.refuseNext = true;
  const before = wallet.pays.length;
  t.ok('Send is pressed', await pressDialogButton('/send 100 sat/i'));
  t.ok('the leg fails and offers a retry', !!(await until(`() => [...document.querySelectorAll('[role="dialog"] button')].some((b) => /retry 1 unsent/i.test(b.innerText) && !b.disabled)`, 15000)));
  t.equal('nothing was logged as a boost yet', (await storedBoosts()).filter((b) => b.episodeTitle === titleC).length, 0);

  valueHold.on = true;
  const ended = await js(`(async () => {
    const a = [...document.querySelectorAll('audio, video')].find((x) => x.currentSrc);
    if (!a) return 'no media element';
    for (let i = 0; i < 100 && !Number.isFinite(a.duration); i++) await new Promise((r) => setTimeout(r, 200));
    if (!Number.isFinite(a.duration)) return 'the track never reported a duration';
    a.currentTime = Math.max(0, a.duration - 0.5);
    if (a.paused) await a.play().catch(() => {});
    return true;
  })()`);
  t.equal('the track is sought to its last half second', ended, true);
  t.ok('the track ends and the list steps on by itself', !!(await movedOff(titleC)));
  await wait(1000);
  let m = await modal();
  t.ok('the modal is still on screen', !!m);
  t.equal('it still names the track it was opened for', m?.title ?? null, titleC);
  t.ok('and still offers the retry', !!(await until(`() => [...document.querySelectorAll('[role="dialog"] button')].some((b) => /retry 1 unsent/i.test(b.innerText) && !b.disabled)`, 3000)));

  await releaseValues();
  await wait(2000);
  m = await modal();
  t.equal('once the next track\'s payee lands it still names the same track', m?.title ?? null, titleC);
  t.ok('Retry is pressed', await pressDialogButton('/retry 1 unsent/i'));
  t.ok('the retry reaches the wallet', await untilNode(() => wallet.pays.length >= before + 2, 15000));
  const legs = wallet.pays.slice(before).map(decodePay);
  t.equal('two keysends: the refused one and the retry', legs.length, 2);
  t.equal('both to the track the modal was opened for', legs.map((l) => l.pubkey), [payeeFor(3).address, payeeFor(3).address]);
  t.equal('the retry\'s boostagram names that track', legs[1]?.boostagram?.episode, titleC);
  t.equal('under the same uuid', legs[1]?.boostagram?.uuid, legs[0]?.boostagram?.uuid);
  // The log is written when the leg has settled, a moment after the wallet saw it.
  await untilNode(async () => (await storedBoosts())[0]?.episodeTitle === titleC, 5000);
  const stored = (await storedBoosts())[0];
  t.equal('the boost log, written by the retry, names that track', stored?.episodeTitle, titleC);
  t.equal('by its item guid', stored?.episodeGuid, valueGuids[2]);
  t.ok('a paid boost still closes itself', !!(await until(`() => !document.querySelector('[role="dialog"]')`, 8000)));
  await wait(2000);
  t.equal('and no modal comes back for the new track', await modal(), null);
}

// SHOTS=<dir>: the review gate's screenshots of the live header (the reviewers
// open no browser, and a live block needs the stubs above). 390 × 844 at 3×
// with the iPhone's insets, and 1280 × 800; the size goes back after.
const shoot = async (name) => {
  if (!process.env.SHOTS) return;
  for (const [w, m] of [['phone', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true }],
    ['desktop', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false }]]) {
    await send('Emulation.setDeviceMetricsOverride', m);
    await send('Emulation.setSafeAreaInsetsOverride', { insets: w === 'phone' ? { top: 59, left: 0, bottom: 34, right: 0 } : {} }).catch(() => {});
    await wait(800);
    const s = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(process.env.SHOTS, `${name}-${w}.png`), Buffer.from((s.result ?? s).data, 'base64'));
  }
  await send('Emulation.clearDeviceMetricsOverride');
  await send('Emulation.setSafeAreaInsetsOverride', { insets: {} }).catch(() => {});
};

if (section('4. A live show: the modal follows the song on air until Send, then keeps the one it paid')) {
  /** Put song `n` on air and make the watcher read it now. */
  const putOnAir = async (n) => {
    onAir.n = n;
    const before = onAir.polls;
    await js(`window.bmbLive?.().poll()`);
    return untilNode(() => onAir.polls > before, 10000);
  };
  const dialogText = () => js(`document.querySelector('[role="dialog"]')?.innerText ?? null`);
  // A `t=` link plays only on a load with nothing in the player, and the page
  // puts the last-played track back from disk — so that copy goes, on the way
  // out too, after the page's own flush.
  await js(`(() => {
    addEventListener('pagehide', () => { try { localStorage.removeItem('bmb:now_playing'); } catch {} });
    localStorage.removeItem('bmb:now_playing');
  })()`);
  await send('Page.navigate', { url: `${APP}/?podcast=${HGH}&episode=${LIVE_GUID}&t=0` });
  const playingLive = await until(`() => { const a = document.querySelector('${MINI_BAR} audio'); return !!a && a.src === ${JSON.stringify(STREAM)} && !a.paused && a.readyState >= 3; }`, 30000);
  t.ok('the live item plays', !!playingLive);
  t.ok('the watcher reads the song on air', await putOnAir(1));
  t.ok('the modal opens from the player', await openPlayerBoost());
  await setAmount(100);
  t.ok('it names song 1 and its payee', !!(await until(`() => { const d = document.querySelector('[role="dialog"]')?.innerText ?? ''; return d.includes('E2E song 1') && d.includes('E2E song 1 payee'); }`, 15000)), (await dialogText())?.slice(-600));

  // Before Send the live target is FOLLOWED, as it always was: no live payee changes.
  t.ok('song 2 comes on air', await putOnAir(2));
  t.ok('before Send, the modal follows the song on air', !!(await until(`() => { const d = document.querySelector('[role="dialog"]')?.innerText ?? ''; return d.includes('E2E song 2 payee') && !d.includes('E2E song 1 payee'); }`, 10000)), (await dialogText())?.slice(-600));

  wallet.hold = true;
  const before = wallet.pays.length;
  t.ok('Send is pressed', await pressDialogButton('/send 100 sat/i'));
  t.ok('the leg reaches the wallet, which does not answer yet', await untilNode(() => wallet.held.length === 1, 15000));
  t.ok('song 3 comes on air mid-send', await putOnAir(3));
  await wait(1500);
  let text = (await dialogText()) ?? '';
  t.ok('the modal is still on screen', !!text);
  t.ok('it still names the song being paid', text.includes('E2E song 2'), text.slice(-600));
  t.ok('with that song\'s payee', text.includes('E2E song 2 payee'));
  t.equal('and not the song now on air', text.includes('E2E song 3'), false);

  releaseWallet();
  t.ok('the modal shows the leg settled', !!(await until(`() => document.querySelector('[role="dialog"]')?.innerText.toLowerCase().includes('lightning: 1/1 sent')`, 10000)));
  text = (await dialogText()) ?? '';
  t.ok('beside the payee it paid', text.includes('E2E song 2 payee') && !text.includes('E2E song 3'), text.slice(-600));
  const legs = wallet.pays.slice(before).map(decodePay);
  t.equal('exactly one keysend', legs.length, 1);
  t.equal('to the song on air at the press', legs[0]?.pubkey, songPayee(2).address);
  t.equal('whose boostagram names that song', legs[0]?.boostagram?.remote_item_guid, 'e2e-item-song-2');
  t.ok('a paid boost still closes itself', !!(await until(`() => !document.querySelector('[role="dialog"]')`, 8000)));
}

if (section('5. A live show: the sheet heads itself with the song on air, its share and its sats')) {
  const putOnAir = async (split) => {
    onAir.split = split;
    const before = onAir.polls;
    await js(`window.bmbLive?.().poll()`);
    return untilNode(() => onAir.polls > before, 10000);
  };
  /** The sheet's header: who it says this boost pays. */
  const header = () => js(`(() => {
    const d = document.querySelector('[role="dialog"]:not([data-fullscreen-player])'); if (!d) return null;
    const h = d.querySelector('[data-boost-target]');
    const field = d.querySelector('input[inputmode="numeric"]');
    return h && {
      target: h.dataset.boostTarget,
      stamp: h.querySelector('.stamp')?.innerText.trim(),
      h3: h.querySelector('h3')?.innerText.trim(),
      artist: h.querySelector('[data-boost-artist]')?.innerText.trim() ?? null,
      art: !!h.querySelector('img'),
      // A row's own words, without the line under it that names who shares it.
      shares: [...h.querySelectorAll('[data-boost-shares] li')].map((li) => li.innerText.replace(li.querySelector('[data-boost-payees]')?.innerText ?? '', '').replace(/\\s+/g, ' ').trim()),
      payees: [...h.querySelectorAll('[data-boost-payees]')].map((p) => p.innerText.replace(/\\s+/g, ' ').trim()),
      bar: h.querySelector('[data-boost-shares] [aria-hidden] > .bg-bolt')?.style.width ?? null,
      fits: d.scrollWidth <= d.clientWidth && [...h.querySelectorAll('[data-boost-shares] *')].every((x) => x.getBoundingClientRect().right <= d.getBoundingClientRect().right),
      text: h.innerText,
      aboveAmount: !!field && h.getBoundingClientRect().bottom <= field.getBoundingClientRect().top,
      label: document.getElementById(d.getAttribute('aria-labelledby') ?? '')?.textContent ?? null,
    };
  })()`);
  t.ok('the report\'s song comes on air', await putOnAir(REPORT_SONG));
  t.ok('the modal opens from the player', await openPlayerBoost());
  await setAmount(999);
  t.ok('the header names the song on air', !!(await until(`() => document.querySelector('[data-boost-target="song"] h3')?.innerText.trim() === 'E2E report song'`, 15000)), JSON.stringify(await header()));
  let h = await header();
  t.ok('the stamp says the boost goes to the song on air', /LIVE · BOOST THE SONG ON AIR/.test(h?.stamp ?? ''), h?.stamp);
  t.ok('with the song\'s cover', h?.art);
  t.ok('and who made it', !!(await until(`() => document.querySelector('[data-boost-artist]')?.innerText.trim() === 'by E2E artist'`, 10000)), JSON.stringify(await header()));
  t.ok('the header sits above the amount', h?.aboveAmount);
  t.equal('the dialog is named for the song', h?.label, 'Boost E2E report song');
  h = await header();
  t.equal('the song, by name, gets 91%, 909 of the 999 sats', h?.shares?.[0], 'E2E report song by E2E artist gets 91% 909 sats');
  t.ok('the show gets 9%, the other 90 sats', /gets 9% 90 sats$/.test(h?.shares?.[1] ?? ''), JSON.stringify(h?.shares));
  t.ok('it says the target follows the air until Send', /comes on air before you send/.test(h?.text ?? ''), h?.text);
  await shoot('live-song');

  t.ok('a host segment comes on air', await putOnAir(PROMO));
  t.ok('the header follows it', !!(await until(`() => document.querySelector('[data-boost-target] h3')?.innerText.trim() === 'E2E promo'`, 10000)));
  h = await header();
  t.equal('a segment is not called a song or a track', [h?.target, /SONG|TRACK/.test(h?.stamp ?? '')], ['block', false]);
  t.ok('it still names who it pays', /LIVE · BOOST WHAT IS ON AIR/.test(h?.stamp ?? '') && h?.shares?.[0] === 'E2E promo gets 100% 999 sats', JSON.stringify(h));
  await shoot('live-segment');

  t.ok('the song comes back on air', await putOnAir(REPORT_SONG));
  await until(`() => document.querySelector('[data-boost-target="song"] h3')?.innerText.trim() === 'E2E report song'`, 10000);
  wallet.hold = true;
  const before = wallet.pays.length;
  t.ok('Send is pressed', await pressDialogButton('/send 999 sat/i'));
  t.ok('the song\'s leg reaches the wallet', await untilNode(() => wallet.held.length === 1, 15000));
  t.ok('mid-send, the promo comes on air', await putOnAir(PROMO));
  await wait(1500);
  h = await header();
  t.equal('the header keeps the song being paid', [h?.target, h?.h3], ['song', 'E2E report song']);
  t.equal('and no longer says it follows the air', /comes on air before you send/.test(h?.text ?? ''), false);
  releaseWallet();
  t.ok('both legs settle', !!(await until(`() => document.querySelector('[role="dialog"]')?.innerText.toLowerCase().includes('lightning: 2/2 sent')`, 15000)));
  const legs = wallet.pays.slice(before).map(decodePay);
  t.equal('the legs are the sats the header named: 909 to the song, 90 to the show',
    legs.map((l) => [l.pubkey, l.sats]), [[payeeFor(47).address, 909], [payeeFor(90).address, 90]]);
  t.ok('a paid boost still closes itself', !!(await until(`() => !document.querySelector('[role="dialog"]:not([data-fullscreen-player])')`, 8000)));
  onAir.split = null;

  // The show's push channel, which sends a block with the show's payees in it and no share.
  console.log('\n  5b. The channel sends one block for the song and the show');
  channel.on = true;
  await js(`(() => {
    addEventListener('pagehide', () => { try { localStorage.removeItem('bmb:now_playing'); } catch {} });
    localStorage.removeItem('bmb:now_playing');
  })()`);
  await send('Page.navigate', { url: 'about:blank' });
  await send('Page.navigate', { url: `${APP}/?podcast=${HGH}&episode=${LIVE_GUID}&t=0` });
  t.ok('the live item plays', !!(await until(`() => { const a = document.querySelector('${MINI_BAR} audio'); return !!a && a.src === ${JSON.stringify(STREAM)} && !a.paused && a.readyState >= 3; }`, 30000)));
  t.ok('the app listens to the channel', await untilNode(() => channel.sockets.size > 0, 15000));
  const named = (title) => until(`() => document.querySelector('[data-boost-target] h3')?.innerText.trim() === ${JSON.stringify(title)}`, 10000);
  t.ok('the modal opens from the player', await openPlayerBoost());
  await setAmount(333);
  t.ok('the song of the channel is named', !!(await named('E2E mixed song')), JSON.stringify(await header()));
  const show = await js(`document.querySelector('[data-boost-target]')?.innerText.match(/On air in E2E live boost broadcast · (.+)/)?.[1] ?? null`);
  h = await header();
  t.equal('the song gets 99%, the show 1%, each with its own sats', h?.shares, ['E2E mixed song gets 99% 328 sats', `${show} gets 1% 5 sats`]);
  t.equal('one line names who shares the song', h?.payees, ['longy 77%, nmnu 20% and 2 more']);
  t.equal('the bar is the song\'s share', Math.round(parseFloat(h?.bar)), 99);
  t.ok('nothing runs out of the card', h?.fits);
  await shoot('live-mixed');

  pushBlock(mixedBlock('E2E other song', MIXED.slice(3)));
  await named('E2E other song');
  h = await header();
  t.equal('with nobody of the show in the block: who it goes to, and no share', [h?.shares, h?.payees, h?.bar], [['Shared by 4 payees 333 sats'], ['longy 78%, nmnu 20% and 2 more'], null]);
  t.ok('nothing runs out of the card there', h?.fits);
  await shoot('live-untold');

  pushBlock(mixedBlock('E2E alone song', MIXED.slice(3, 4)));
  await named('E2E alone song');
  h = await header();
  t.equal('with one payee there: its name, and no line', [h?.shares, h?.payees, h?.bar], [['Goes to longy 333 sats'], [], null]);

  pushBlock({ ...mixedBlock('E2E shared song', MIXED.slice(3)), settings: { split: 91 } });
  await named('E2E shared song');
  h = await header();
  t.equal('a block that names its share: 91% and 9%', h?.shares, ['E2E shared song gets 91% 303 sats', `${show} gets 9% 30 sats`]);
  await shoot('live-told');

  pushBlock(mixedBlock('E2E mixed song', MIXED));
  await named('E2E mixed song');
  const sentBefore = wallet.pays.length;
  t.ok('Send is pressed', await pressDialogButton('/send 333 sat/i'));
  t.ok('all seven legs settle', !!(await until(`() => document.querySelector('[role="dialog"]')?.innerText.toLowerCase().includes('lightning: 7/7 sent')`, 30000)));
  const paid = Object.fromEntries(wallet.pays.slice(sentBefore).map(decodePay).map((l) => [l.pubkey, l.sats]));
  t.equal('the legs are the block\'s seven, as they always were', MIXED.map((d) => paid[d.address]), [2, 2, 1, 256, 66, 3, 3]);
  t.ok('a paid boost still closes itself', !!(await until(`() => !document.querySelector('[role="dialog"]:not([data-fullscreen-player])')`, 8000)));
  channel.on = false;
}

if (section('6. A live show hands over to the next item while its boost window is open')) {
  const dialogText = async () => String((await js(`document.querySelector('[role="dialog"]:not([data-fullscreen-player])')?.innerText ?? 'no window'`))).replace(/\s+/g, ' ');
  const putOnAir = async (n) => { onAir.n = n; const before = onAir.polls; await js(`window.bmbLive?.().poll()`); return untilNode(() => onAir.polls > before, 10000); };
  /** From the show's own page, so that the player has its rows to go on with. */
  const playLive = async () => {
    await js(`(() => { addEventListener('pagehide', () => { try { localStorage.removeItem('bmb:now_playing'); localStorage.removeItem('bmb:live_last'); } catch {} }); })()`);
    await send('Page.navigate', { url: `${APP}/?podcast=${HGH}` });
    const ROW = `[...document.querySelectorAll('li button[data-row-play]')].find((b) => b.closest('li').innerText.includes('E2E live boost broadcast'))`;
    if (!(await until(`() => !!${ROW}`, 30000))) return false;
    await js(`${ROW}.click()`);
    await until(`() => { const a = document.querySelector('${MINI_BAR} audio'); return !!a && a.src === ${JSON.stringify(STREAM)} && !a.paused && a.readyState >= 3; }`, 30000);
    return putOnAir(1);
  };
  /** The broadcast ends: its stream does, and a feed of music goes on with the next track. */
  const handsOver = async () => {
    await js(`document.querySelector('${MINI_BAR} audio').dispatchEvent(new Event('ended'))`);
    return !!(await until(`() => document.querySelector(${JSON.stringify(MINI_BAR)})?.innerText.includes('E2E live boost broadcast') === false`, 15000));
  };

  onAir.music = true;
  t.ok('the live item plays', await playLive());
  t.ok('the modal opens from the player', await openPlayerBoost());
  await setAmount(100);
  await until(`() => document.querySelector('[role="dialog"]')?.innerText.includes('E2E song 1 payee')`, 15000);
  t.ok('the show ends before Send, and the next item plays', await handsOver(), await nowPlaying());
  await wait(1500);
  let text = await dialogText();
  t.ok('the window is still the live show\'s', text.includes('E2E live'), text.slice(0, 400));
  t.ok('...and names the show\'s own payee, no song', text.includes('E2E show') && !text.includes('E2E song 1 payee'), text.slice(0, 600));
  const first = wallet.pays.length;
  t.ok('Send is pressed', await pressDialogButton('/send 100 sat/i'));
  await untilNode(() => wallet.pays.length > first, 15000);
  t.equal('it pays the show', wallet.pays.slice(first).map(decodePay).map((l) => [l.pubkey, l.sats, l.boostagram?.episode_guid]), [[payeeFor(90).address, 100, LIVE_GUID]]);

  t.ok('the live item plays again', await playLive());
  t.ok('the modal opens from the player', await openPlayerBoost());
  await setAmount(100);
  await until(`() => document.querySelector('[role="dialog"]')?.innerText.includes('E2E song 1 payee')`, 15000);
  wallet.hold = true;
  const before = wallet.pays.length;
  t.ok('Send is pressed', await pressDialogButton('/send 100 sat/i'));
  t.ok('the leg reaches the wallet, which does not answer yet', await untilNode(() => wallet.held.length === 1, 15000));
  t.ok('the show ends, and the next item plays', await handsOver(), await nowPlaying());
  await wait(1500);
  text = await dialogText();
  t.ok('the window stays, with the song that is being paid', text.includes('E2E song 1 payee') && /sending/i.test(text), text.slice(0, 400));
  releaseWallet();
  t.ok('...and says that it went out', !!(await until(`() => document.querySelector('[role="dialog"]')?.innerText.toLowerCase().includes('lightning: 1/1 sent')`, 10000)), await dialogText());
  t.ok('...then closes itself', !!(await until(`() => !document.querySelector('[role="dialog"]:not([data-fullscreen-player])')`, 8000)));
  t.equal('one payment went out', wallet.pays.length - before, 1);

  const sendIsOn = () => js(`(() => { const b = [...document.querySelectorAll('[role="dialog"] button')].find((x) => /^send 100 sat/i.test(x.textContent.trim())); return b ? !b.disabled : 'no SEND'; })()`);
  onAir.bare = true;
  t.ok('a show with no block of its own plays', await playLive());
  t.ok('the modal opens from the player', await openPlayerBoost());
  await setAmount(100);
  await until(`() => document.querySelector('[role="dialog"]')?.innerText.includes('E2E song 1 payee')`, 15000);
  onAir.gap = true;
  await putOnAir(1);
  await wait(1500);
  text = await dialogText();
  t.ok('no song is on the air: the window stays, and says that nobody can be paid', text.includes('E2E live') && /names nobody to pay/i.test(text) && !text.includes('E2E song 1 payee'), text.slice(0, 600));
  t.equal('...with SEND off', await sendIsOn(), false);
  await shoot('live-nobody');
  onAir.gap = false;
  await putOnAir(2);
  t.ok('the next song: the window names it', !!(await until(`() => document.querySelector('[role="dialog"]')?.innerText.includes('E2E song 2 payee')`, 10000)), await dialogText());
  t.ok('...and says no more that nobody can be paid', !/names nobody to pay/i.test(await dialogText()), await dialogText());
  const third = wallet.pays.length;
  t.ok('Send is pressed', await pressDialogButton('/send 100 sat/i'));
  await untilNode(() => wallet.pays.length > third, 15000);
  t.equal('it pays that song', wallet.pays.slice(third).map(decodePay).map((l) => [l.pubkey, l.sats]), [[songPayee(2).address, 100]]);
  await until(`() => !document.querySelector('[role="dialog"]:not([data-fullscreen-player])')`, 10000);

  t.ok('the modal opens once more', await openPlayerBoost());
  await setAmount(100);
  t.ok('the show ends, and the next item plays', await handsOver(), await nowPlaying());
  await wait(1500);
  text = await dialogText();
  t.ok('the window stays with the show, which names nobody', text.includes('E2E live') && /names nobody to pay/i.test(text), text.slice(0, 600));
  t.equal('...with SEND off', await sendIsOn(), false);
  onAir.bare = false;
}

section('7. Nothing left the machine');
t.equal('no signing route was asked', signingAsked, []);
t.ok('every leg went to a stub payee', wallet.pays.every((p) => /^02(\d\d)\1{31}$/.test(decodePay(p).pubkey ?? '')), JSON.stringify(wallet.pays.map((p) => decodePay(p).pubkey)));

console.log(`\n${t.fails ? `${t.fails} of ${t.count} checks FAILED.` : `All ${t.count} checks passed.`}`);
try { walletWs.close(); relay.close(); channelServer.close(); for (const ws of channel.sockets.keys()) ws.terminate(); streamServer.close(); for (const r of streams) r.destroy(); } catch { /* already gone */ }
await exit(t.fails ? 1 : 0);
