// End-to-end for THE PAUSED VALUE-PLAYBACK RECEIPTS: a streaming settle in a
// browser that opted in before the pause signs and publishes no kind:3369 and
// no kind:33369, and still pays exactly as before. No payment leaves this
// machine.
//
// Usage:
//   npm run build && npx next start -p 3433          # in another terminal
//   APP_URL=http://127.0.0.1:3433 npm run e2e:receiptspaused
//
//   The positive control, against a build that OFFERS the receipts:
//   NEXT_PUBLIC_STREAM_RECEIPTS=1 npm run build && npx next start -p 3433
//   RECEIPTS=1 APP_URL=http://127.0.0.1:3433 npm run e2e:receiptspaused
//
//   add --headed to watch, --keep to leave the browser open. `rm -rf .next`
//   between the two builds: the variable is inlined at build time.
//
// THE REPORT. Chad, 2026-12-11: Sidecar (a NIP-07 extension) asked him to sign
// a kind:3369 from a background tab of www — "I thought those were experimental
// ones that I decided to hide for now". The pause (#829, 2026-12-06) had landed
// in ui-batch only, so production still published for every browser that had
// stored `bmb:stream_receipts` = '1' before it. STREAM_RECEIPTS_OFFERED
// (lib/storage.ts) is the one switch; docs/value-playback.md says why.
//
// WHY THE POSITIVE CONTROL. "Nothing was signed" also passes when the run never
// reaches the publish path: signed out, `bmb:share_nostr` off, a signer that
// cannot sign unattended, a settle that paid nothing. So the same run against a
// build with the variable MUST sign both kinds, and its payments must look the
// same as the paused run's (same payees, same `action`, the settle's own total).
//
// What it pins, per run (the paused default first, RECEIPTS=1 in brackets):
//   1. Signed in with an extension (NIP-07), posting boosts as myself, both
//      receipt switches stored as '1', streaming on at 100 sats a minute,
//      WebLN connected.
//   2. ~25 s of the episode's opening (the show's own value block, before the
//      first song window at 33 s), then the player's Pause, which pays nobody,
//      and Play — the settle edge (Chad, 2026-12-22). The stand-in wallet is paid by keysend, every leg's boostagram says
//      action `stream`, and `value_msat_total` is the settle's own sats.
//   3. No kind:3369 is signed or reaches the relay [one, for the settle's
//      msat and action, is signed and stored].
//   4. The wallet's streaming settings: on `main` the receipts switch still
//      shows and reads OFF [ON] (ui-batch hides it, #829, and this check then
//      reports it absent). Streaming is switched OFF there: a pause keeps the
//      listen open, and only its release queues the kind:33369.
//   5. After the summary flush (~30 s) has had its time, still no kind:3369
//      and no kind:33369 is signed or stored [a kind:33369 is], and nothing
//      more was paid.
//   6. The stored opt-ins are kept: both keys still read '1'.
//
// NOTHING LEAVES THE MACHINE. Chrome resolves no host but this one
// (`--host-resolver-rules`), the app publishes to a relay on a free local port
// (`bmb:relays`), the key is generated per run, and the wallet is a WebLN
// stand-in that records each keysend and moves nothing. The enclosure is
// answered with silent audio. The SERVER still reads Podcast Index and the
// feed for Two For Tunestr's "Open Range" (every payee in its block is a node);
// back-to-back runs can draw a Podcast Index 429.

import { createRelay } from './local-relay.mjs';
import { SEEN_WHATS_NEW, checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { finalizeEvent, generateSecretKey, getPublicKey, nip04, nip19, nip44 } from 'nostr-tools';
import { goSettings } from './settings-nav.mjs';

const APP = process.env.APP_URL ?? 'http://127.0.0.1:3000';
const OFFERED = process.env.RECEIPTS === '1';
const SHOW = 'fafd2bfc-98ac-5010-9fcb-7403abfd420a'; // Two For Tunestr
const ITEM = 'f7cb78c5-c90b-4ace-a6a3-4b6ef01f9d9b'; // Open Range — first song window 33–353 s
const EPISODE_URL = `${APP}/?podcast=${SHOW}&episode=${encodeURIComponent(ITEM)}`;
const RECEIPT = 3369;
const SUMMARY = 33369;
// Longer than one tick, shorter than the first song window (33 s).
const PLAY_MS = 25000;

await requireApp(`${APP}/privacy`,
  `Nothing is serving ${APP}. Start it with \`npm run build && npx next start -p <port>\` and pass APP_URL.`);

const t = checker();
const section = (s) => console.log(`\n${s}`);
console.log(`Build under test: ${OFFERED ? 'OFFERS the receipts (RECEIPTS=1, the positive control)' : 'receipts PAUSED (the default)'}`);

// ---- the relay and the key -----------------------------------------------------
const sk = generateSecretKey();
const pk = getPublicKey(sk);
const npub = nip19.npubEncode(pk);
const stored = []; // every event the app published to the relay
const relay = createRelay({ port: 0, log: null, onEvent: (e) => stored.push(e) });
const RELAY = `ws://127.0.0.1:${await relay.ready}`;

// A silent WAV, 8 kHz 8-bit mono, long enough to sit before the song window.
function silentWav(seconds) {
  const rate = 8000;
  const n = rate * seconds;
  const b = Buffer.alloc(44 + n, 128);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n, 4); b.write('WAVE', 8);
  b.write('fmt ', 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate, 28); b.writeUInt16LE(1, 32); b.writeUInt16LE(8, 34);
  b.write('data', 36); b.writeUInt32LE(n, 40);
  return b;
}
const AUDIO = silentWav(400);
const MAX_CHUNK = 1024 * 1024;

// ---- the browser -----------------------------------------------------------------
const { page } = await launchChrome({
  name: 'receipts-paused',
  autoplay: true,
  args: ['--disable-gpu', `--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1, EXCLUDE ${new URL(APP).hostname}`],
});
const { send, js, until } = page;
const exceptions = [];
page.on((m) => {
  if (m.method === 'Runtime.exceptionThrown') {
    exceptions.push((m.params.exceptionDetails?.exception?.description ?? 'exception').slice(0, 300));
  }
  if (process.env.DEBUG && m.method === 'Runtime.consoleAPICalled') {
    console.log('  [console]', m.params.type, (m.params.args ?? []).map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 300));
  }
});
await send('Page.enable');
await send('Runtime.enable');
await send('Network.enable');
await send('Network.setCacheDisabled', { cacheDisabled: true });
await send('Network.setBypassServiceWorker', { bypass: true });

// The enclosure, answered here in ranges. `/api/nostr/*` (the site's signing
// routes) is refused and counted: this run must not need the server's key.
const nostrAsked = [];
await send('Fetch.enable', { patterns: [
  { resourceType: 'Media', requestStage: 'Request' },
  { urlPattern: '*/api/nostr/*', requestStage: 'Request' },
] });
page.on(async (m) => {
  if (m.method !== 'Fetch.requestPaused') return;
  const { requestId, request, resourceType } = m.params;
  try {
    if (resourceType === 'Media') {
      const range = Object.entries(request.headers).find(([k]) => k.toLowerCase() === 'range')?.[1];
      const mm = range && /bytes=(\d+)-(\d*)/.exec(range);
      const start = mm ? Number(mm[1]) : 0;
      const end = Math.min(mm && mm[2] ? Number(mm[2]) : start + MAX_CHUNK - 1, AUDIO.length - 1);
      const part = AUDIO.subarray(start, end + 1);
      await send('Fetch.fulfillRequest', {
        requestId, responseCode: mm ? 206 : 200,
        responseHeaders: [
          { name: 'content-type', value: 'audio/wav' },
          { name: 'accept-ranges', value: 'bytes' },
          { name: 'content-length', value: String(part.length) },
          ...(mm ? [{ name: 'content-range', value: `bytes ${start}-${end}/${AUDIO.length}` }] : []),
        ],
        body: part.toString('base64'),
      }).catch(() => {});
      return;
    }
    nostrAsked.push(new URL(request.url).pathname);
    await send('Fetch.fulfillRequest', {
      requestId, responseCode: 403,
      responseHeaders: [{ name: 'content-type', value: 'application/json' }],
      body: Buffer.from(JSON.stringify({ error: 'e2e: no site signing' })).toString('base64'),
    }).catch(() => {});
  } catch {
    await send('Fetch.continueRequest', { requestId }).catch(() => {});
  }
});

// The extension: every signEvent is recorded by kind, then signed with the run's key.
const signed = []; // { kind, at }
const convo = nip44.v2.utils.getConversationKey(sk, pk);
await send('Runtime.addBinding', { name: 'bmbSigner' });
page.on(async (m) => {
  if (m.method !== 'Runtime.bindingCalled' || m.params.name !== 'bmbSigner') return;
  const { rid, fn, args } = JSON.parse(m.params.payload);
  let out, err = null;
  try {
    if (fn === 'getPublicKey') out = pk;
    else if (fn === 'signEvent') { signed.push({ kind: args[0]?.kind, at: Date.now() }); out = finalizeEvent(args[0], sk); }
    else if (fn === 'nip44.encrypt') out = nip44.v2.encrypt(args[1], convo);
    else if (fn === 'nip44.decrypt') out = nip44.v2.decrypt(args[1], convo);
    else if (fn === 'nip04.encrypt') out = await nip04.encrypt(sk, args[0], args[1]);
    else if (fn === 'nip04.decrypt') out = await nip04.decrypt(sk, args[0], args[1]);
    else err = `no such method ${fn}`;
  } catch (e) { err = String(e?.message ?? e); }
  await js(`window.__bmbResolve(${JSON.stringify(rid)}, ${JSON.stringify({ out, err })})`);
});
await send('Page.addScriptToEvaluateOnNewDocument', { source: `
  (() => {
    const waiting = new Map(); let n = 0;
    window.__bmbResolve = (rid, r) => { const p = waiting.get(rid); waiting.delete(rid); r.err ? p.reject(new Error(r.err)) : p.resolve(r.out); };
    const call = (fn, ...args) => new Promise((resolve, reject) => {
      const rid = 'r' + (++n); waiting.set(rid, { resolve, reject });
      window.bmbSigner(JSON.stringify({ rid, fn, args }));
    });
    window.nostr = {
      getPublicKey: () => call('getPublicKey'),
      signEvent: (e) => call('signEvent', e),
      nip44: { encrypt: (p, t) => call('nip44.encrypt', p, t), decrypt: (p, c) => call('nip44.decrypt', p, c) },
      nip04: { encrypt: (p, t) => call('nip04.encrypt', p, t), decrypt: (p, c) => call('nip04.decrypt', p, c) },
    };
  })();
  // The wallet: records every keysend and its TLV 7629169, pays nothing.
  window.__legs = [];
  window.webln = {
    enable: async () => {},
    isEnabled: async () => true,
    getInfo: async () => ({ node: { alias: 'e2e' }, methods: ['getInfo', 'getBalance', 'keysend'] }),
    getBalance: async () => ({ balance: 1000000 }),
    keysend: async (a) => {
      window.__legs.push({ destination: a.destination, amount: Number(a.amount), tlv: (a.customRecords || {})['7629169'] ?? null });
      await new Promise((r) => setTimeout(r, 40));
      return { preimage: '00'.repeat(32) };
    },
    sendPayment: async () => { throw new Error('e2e: keysend only'); },
    makeInvoice: async () => { throw new Error('e2e: keysend only'); },
  };
` });

/** A TLV 7629169 value as the stand-in received it: hex or JSON text. */
const boostagram = (tlv) => {
  if (!tlv) return null;
  try { return JSON.parse(/^[0-9a-f]+$/i.test(tlv) && tlv.length % 2 === 0 ? Buffer.from(tlv, 'hex').toString('utf8') : tlv); }
  catch { return null; }
};
const tagOf = (e, name) => e.tags.find((x) => x[0] === name)?.[1];

// ---------------------------------------------------------------------------
section('1. Signed in with an extension, both receipt switches stored ON, streaming and WebLN on');
await send('Page.navigate', { url: `${APP}/privacy` });
await until('document.readyState === "complete"');
await js(`(() => { localStorage.clear();
  ${SEEN_WHATS_NEW} // the card is a dialog too, and step 1 waits for none
  localStorage.setItem('bmb:relays', ${JSON.stringify(JSON.stringify([RELAY]))});
  localStorage.setItem('bmb:npub', ${JSON.stringify(npub)});
  localStorage.setItem('bmb:signer', 'nip07');
  localStorage.setItem('bmb:rail_pref', 'webln');
  localStorage.setItem('bmb:share_nostr', '1');
  localStorage.setItem('bmb:stream_on', '1');
  localStorage.setItem('bmb:stream_rate', '100');
  localStorage.setItem('bmb:stream_receipts', '1');
  localStorage.setItem('bmb:stream_summaries', '1');
  return 1; })()`);
await send('Page.navigate', { url: EPISODE_URL });
await until('document.readyState === "complete"');
t.ok('the episode page opens', await until(`!!document.querySelector('button[aria-label="Boost this episode"]')`, 60000));
t.ok('the extension signer is in place', await until(`!!window.nostr && typeof window.nostr.signEvent === 'function'`, 20000));
const CONNECT = `document.querySelector('button[aria-label="Connect Lightning wallet"]')`;
const WEBLN_ROW = `[...document.querySelectorAll('[role="dialog"] button')].find((b) => /WebLN/.test(b.textContent) && /tap to enable/i.test(b.textContent))`;
t.ok('signed in: the header offers "Connect Lightning wallet"', await until(`!!(${CONNECT})`, 30000));
await js(`(${CONNECT}).click()`);
t.ok('the wallet modal offers WebLN', await until(`!!(${WEBLN_ROW})`, 20000));
await js(`(${WEBLN_ROW}).click()`);
t.ok('WebLN connects and the wallet modal closes', await until(`!document.querySelector('[role="dialog"]')`, 20000));

// ---------------------------------------------------------------------------
section(`2. ~${PLAY_MS / 1000} s of the show's opening, then Pause and Play: the press pays`);
const PLAY = `[...document.querySelectorAll('button')].find((b) => /^▶ (PLAY|RESUME)/.test(b.textContent.trim()))`;
t.ok('the episode has a PLAY button', await until(`!!(${PLAY})`, 20000));
const signMark = signed.length;
await js(`(${PLAY}).click()`);
t.ok('the audio plays', await until(`(() => { const a = document.querySelector('audio'); return !!a && !a.paused && a.currentTime > 0.5; })()`, 30000));
await wait(PLAY_MS);
const at = await js(`Math.round(document.querySelector('audio')?.currentTime ?? -1)`);
t.ok('still before the first song window (33 s)', at > 10 && at < 33, `at ${at} s`);
const PAUSE = `[...document.querySelectorAll('button[aria-label="Pause"]')].find((b) => b.offsetParent !== null)`;
t.ok('the player\'s Pause control is there', await until(`!!(${PAUSE})`, 10000));
await js(`(${PAUSE}).click()`);
await wait(2500);
t.equal('the pause pays nobody', await js('window.__legs.length'), 0);
await js(`([...document.querySelectorAll('button[aria-label="Play"]')].find((b) => b.offsetParent !== null)).click()`);
const legsEnd = Date.now() + 30000;
let legs = [];
while (Date.now() < legsEnd) {
  legs = await js('window.__legs');
  if (legs.length) { await wait(2000); legs = await js('window.__legs'); break; }
  await wait(250);
}
const parsed = legs.map((l) => ({ ...l, b: boostagram(l.tlv) }));
const paidSats = parsed.reduce((n, l) => n + l.amount, 0);
// Before the first song window, or its boundary would be a second settle.
await js(`(${PAUSE}).click()`);
t.ok('the stand-in wallet was paid by keysend', parsed.length > 0 && paidSats > 0, `${parsed.length} legs, ${paidSats} sats`);
t.equal('every leg\'s boostagram says action stream (the show\'s own block)', [...new Set(parsed.map((l) => l.b?.action))], ['stream']);
t.ok('every leg\'s value_msat_total is the settle\'s own sats',
  parsed.every((l) => l.b?.value_msat_total === paidSats * 1000),
  JSON.stringify(parsed.map((l) => l.b?.value_msat_total)));
t.ok('every leg names the episode (episode_guid)', parsed.every((l) => l.b?.episode_guid === ITEM),
  JSON.stringify(parsed[0]?.b ?? null).slice(0, 300));
console.log(`  payments: ${JSON.stringify({ legs: parsed.length, sats: paidSats, payees: parsed.map((l) => [l.destination.slice(0, 10), l.amount]) })}`);

// ---------------------------------------------------------------------------
section(`3. The settle's receipt: ${OFFERED ? 'signed and published (positive control)' : 'nothing signed, nothing published'}`);
// The receipt goes out right after the settle, unawaited. Give it time to land.
const receiptEnd = Date.now() + 10000;
while (Date.now() < receiptEnd) {
  if (OFFERED && stored.some((e) => e.kind === RECEIPT)) break;
  await wait(250);
}
if (!OFFERED) await wait(3000);
const kindsAfterSettle = signed.slice(signMark).map((s) => s.kind);
const receipts = () => stored.filter((e) => e.kind === RECEIPT && e.pubkey === pk);
if (OFFERED) {
  t.ok('a kind:3369 was signed', kindsAfterSettle.includes(RECEIPT), JSON.stringify(kindsAfterSettle));
  t.equal('one kind:3369 reached the relay', receipts().length, 1);
  const r = receipts()[0];
  if (r) {
    t.equal('...for the settle\'s msat', Number(tagOf(r, 'amount')), paidSats * 1000);
    t.equal('...with the boostagram\'s action', tagOf(r, 'action'), 'stream');
  }
} else {
  t.ok('no kind:3369 was signed', !kindsAfterSettle.includes(RECEIPT), JSON.stringify(kindsAfterSettle));
  t.equal('no kind:3369 reached the relay', receipts().length, 0);
}

// ---------------------------------------------------------------------------
section('4. The wallet\'s streaming settings, then streaming OFF (it releases the listen)');
const MANAGE = `document.querySelector('button[aria-label="Manage Lightning wallet"]')`;
const RECEIPTS_SWITCH = `(() => {
  const label = [...document.querySelectorAll('[data-settings-group="wallet"] span, [data-settings-group="wallet"] label')].find((x) => /^(publish receipts to nostr|public record of my streaming payments)$/i.test(x.textContent.trim()));
  return label ? label.parentElement?.querySelector('[role="switch"]') ?? null : null;
})()`;
// The receipts switches use the same StreamSwitch (and aria-label); the
// streaming switch is the first one that is not inside the receipts block.
const STREAM_SWITCH = `(() => {
  const label = [...document.querySelectorAll('[data-settings-group="wallet"] span, [data-settings-group="wallet"] label')].find((x) => /^(publish receipts to nostr|public record of my streaming payments)$/i.test(x.textContent.trim()));
  const block = label?.closest('.border-t') ?? null;
  return [...document.querySelectorAll('[data-settings-group="wallet"] [role="switch"]')].find((s) => !block || !block.contains(s)) ?? null;
})()`;
let streamingOff = false;
if (t.ok('the header offers "Manage Lightning wallet"', await until(`!!(${MANAGE})`, 10000))) {
  await goSettings(js, 'wallet');
  await wait(800);
  const sw = await js(`(() => { const s = ${RECEIPTS_SWITCH}; return s ? s.getAttribute('aria-checked') : 'absent'; })()`);
  if (sw === 'absent') t.pass('the receipts switch is not drawn (the ui-batch hide, #829)');
  else t.equal(`the receipts switch still shows and reads ${OFFERED ? 'ON' : 'OFF'}`, sw, OFFERED ? 'true' : 'false');
  if (OFFERED) {
    // The two disclosures (docs/streaming.md, "Its words name both disclosures"). A plainer rewrite
    // dropped the second one once (#827): a failure here means the words lost a fact.
    const words = await js(`document.querySelector('[data-settings-group="wallet"]').textContent.replace(/\\s+/g, ' ')`);
    t.ok('the receipts say that together they are a public list of what you listen to', words.includes('a public list of what you listen to'));
    t.ok('the totals say that one lookup lists everyone who streamed to a show', words.includes('One lookup also lists everyone who streamed to that show'));
  }
  t.equal('the streaming switch reads ON', await js(`${STREAM_SWITCH}?.getAttribute('aria-checked') ?? null`), 'true');
  await js(`${STREAM_SWITCH}.click()`);
  streamingOff = await until(`${STREAM_SWITCH}?.getAttribute('aria-checked') === 'false'`, 5000);
  t.ok('streaming is switched OFF', streamingOff);
}

// ---------------------------------------------------------------------------
section(`5. The running totals: ${OFFERED ? 'signed and published (positive control)' : 'nothing signed, nothing published'}`);
// Streaming OFF makes the item ineligible: releaseContext(true) queues the
// kind:33369 for the feeds this listen paid, and the flush runs ~30 s later.
const flushEnd = Date.now() + 50000;
while (streamingOff && Date.now() < flushEnd) {
  if (OFFERED && stored.some((e) => e.kind === SUMMARY)) break;
  await wait(500);
}
const kindsSigned = signed.slice(signMark).map((s) => s.kind);
console.log(`  kinds signed since PLAY: ${JSON.stringify(kindsSigned)}; kinds on the relay: ${JSON.stringify(stored.map((e) => e.kind))}`);
const summaries = stored.filter((e) => e.kind === SUMMARY && e.pubkey === pk);
if (OFFERED) {
  t.ok('a kind:33369 was signed', kindsSigned.includes(SUMMARY), JSON.stringify(kindsSigned));
  t.ok('a kind:33369 reached the relay', summaries.length >= 1, `${summaries.length}`);
} else {
  t.ok('no kind:3369 and no kind:33369 was signed', !kindsSigned.some((k) => k === RECEIPT || k === SUMMARY), JSON.stringify(kindsSigned));
  t.equal('no kind:3369 or kind:33369 reached the relay', receipts().length + summaries.length, 0);
}
t.equal('the site\'s signing routes were not asked', nostrAsked, []);
const legsAtEnd = await js('window.__legs.length');
t.equal('no payment after the settle (streaming OFF pays nothing more here)', legsAtEnd, parsed.length);

// ---------------------------------------------------------------------------
if (OFFERED) {
  await goSettings(js, 'nostr');
  const withheld = `/Nothing is published while boosts are set to Anonymous/.test(document.querySelector('[data-settings-group="nostr"]').textContent)`;
  const before = await js(withheld);
  await js(`[...document.querySelectorAll('[data-choice="boosts"] button')].find((b) => b.textContent.trim() === 'Anonymous').click()`);
  t.equal('Nostr: "Nothing is published" follows a press on Anonymous at once', [before, await until(withheld, 3000)], [false, true]);
}

section('6. The stored opt-ins are kept');
t.equal('bmb:stream_receipts and bmb:stream_summaries still read \'1\'',
  await js(`[localStorage.getItem('bmb:stream_receipts'), localStorage.getItem('bmb:stream_summaries')]`), ['1', '1']);

// ---------------------------------------------------------------------------
section('Page health');
t.equal('no page exceptions', exceptions, []);

relay.close();
console.log(`\n${t.count - t.fails}/${t.count} passed`);
await exit(t.fails ? 1 : 0);
