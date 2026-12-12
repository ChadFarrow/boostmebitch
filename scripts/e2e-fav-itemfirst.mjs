// End-to-end: the app reads a favorites list written ITEM FIRST, and keeps it.
//
// Usage:
//   npm run dev                       # in another terminal
//   npm run e2e:favitemfirst          # BMB_APP=http://localhost:3155 for another port
//   SHOTS=/some/dir npm run e2e:favitemfirst   # also save a screenshot of the library
//
// WHAT IT PINS. The 2026-11-29 review proposes the NIP-73 item layout
// ['i','podcast:item:guid:X','','podcast:guid:F'] (finding 2). `check:favsync`
// pins the reader as a pure function; this drives the real app over the real
// hydrator, store and library, which is where a reader that parses correctly
// can still render nothing:
//   1. A fresh device signs in to an account whose list holds an item-first
//      episode and a feed favorite. The library shows the EPISODE (under its
//      own feed's art and title) and the feed, and the load publishes nothing:
//      an item-first list is a fixed point of this app's read and write.
//   2. Unfavoriting the feed republishes the list WITH the item-first tag byte
//      for byte — this app writes feed-first, and must never rewrite another
//      writer's layout.
//   3. That list was written by a device whose clock is 60 s AHEAD. The
//      republish is dated after it (`nextCreatedAt`, review finding 1), so the
//      relay keeps it. Before, it was dated "now" and the relay kept the old
//      list: the unfavorite was lost.
//
// NOTHING LEAVES THIS MACHINE that writes: a throwaway key per run, and a
// local relay (`createRelay`) as the account's ONLY relay (`bmb:relays`). Feed
// metadata still comes from Podcast Index through the dev server (reads). The
// two feeds are real (Birdfeeder and Finding Lavender, both in the
// check:favsync fixtures) so the library can resolve their titles.

import { createRelay } from './local-relay.mjs';
import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { finalizeEvent, generateSecretKey, getPublicKey, nip19, nip44, nip04 } from 'nostr-tools';

const APP = process.env.BMB_APP ?? 'http://localhost:3000';
await requireApp(APP, `Nothing is serving ${APP}. Start it with \`npm run dev\` in another terminal.`);

// Birdfeeder (album) and one of its tracks, and a second album to unfavorite.
const F = 'fce40d63-ef30-5c85-af07-d99b3c759807';
const X = '1d3a3360-a5cd-4021-8e32-a87b24687425'; // "Grey's Birthday (Happy Little Trees Records)"
const G = '5d5be024-321d-5342-838e-988d1653296b'; // "Finding Lavender"
const ITEM_FIRST = ['i', `podcast:item:guid:${X}`, '', `podcast:guid:${F}`];

const sk = generateSecretKey();
const pk = getPublicKey(sk);
const npub = nip19.npubEncode(pk);
const convo = nip44.v2.utils.getConversationKey(sk, pk);

const published = [];
const relay = createRelay({ port: 0, log: null, onEvent: (e) => { if (e.kind === 10333) published.push(e); } });
const PORT = await relay.ready;

// Written by "another device" whose clock runs 60 s fast. Seeded straight into
// the relay's store, so it is on the relay before the app ever connects.
const SEED = finalizeEvent({
  kind: 10333,
  created_at: Math.floor(Date.now() / 1000) + 60,
  tags: [
    ['alt', 'PC 2.0 Favorites'],
    ['medium', 'music'],
    ['i', `podcast:guid:${G}`],
    ITEM_FIRST,
    ['k', 'podcast:guid'],
    ['k', 'podcast:item:guid'],
  ],
  content: '',
}, sk);
relay.events.set(SEED.id, SEED);

const { page } = await launchChrome({ name: 'fav-itemfirst', args: ['--disable-gpu'] });
const { send } = page;
const js = page.jsOrThrow;
const t = checker();
const pageErrors = [];
page.on((m) => {
  if (m.method === 'Runtime.exceptionThrown') {
    pageErrors.push((m.params.exceptionDetails?.exception?.description ?? '').slice(0, 200));
  }
});

await send('Page.enable'); await send('Runtime.enable');
await send('Runtime.addBinding', { name: 'bmbSigner' });
page.on(async (m) => {
  if (m.method !== 'Runtime.bindingCalled' || m.params.name !== 'bmbSigner') return;
  const { rid, fn, args } = JSON.parse(m.params.payload);
  let out, err = null;
  try {
    if (fn === 'getPublicKey') out = pk;
    else if (fn === 'signEvent') out = finalizeEvent(args[0], sk);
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
    // No sound from this run, whatever the page does.
    const mute = () => document.querySelectorAll('audio,video').forEach((m) => { m.muted = true; });
    new MutationObserver(mute).observe(document, { childList: true, subtree: true });
  })();
` });

await send('Page.navigate', { url: APP }); await wait(2500);
await js(`(() => { localStorage.clear();
  localStorage.setItem('bmb:relays', ${JSON.stringify(JSON.stringify([`ws://127.0.0.1:${PORT}`]))});
  localStorage.setItem('bmb:npub', ${JSON.stringify(npub)});
  localStorage.setItem('bmb:signer', 'nip07');
  return 1; })()`);

console.log(`\n  throwaway npub ${npub.slice(0, 20)}…  relay ws://127.0.0.1:${PORT}\n`);
console.log('--- 1. A fresh device reads an item-first list ---');
await send('Page.navigate', { url: `${APP}/favorites` });
await wait(18000);

// Each filled heart with the text of its row. The hearts are labelled by KIND
// ("Unfavorite episode"), so the row's own text says which favorite it is.
const ROW = `(b) => (b.closest('li') ?? b.parentElement?.parentElement ?? b).innerText.replace(/\\s+/g, ' ').trim()`;
const rows = () => js(`JSON.stringify([...document.querySelectorAll('[aria-label^="Unfavorite"]')].map((b) => ({ label: b.getAttribute('aria-label'), text: (${ROW})(b) })))`).then(JSON.parse);
const hearts = await rows();
const episodeRow = hearts.find((r) => r.label === 'Unfavorite episode');
// A feed heart names what it saves: "Unfavorite album" on an album.
const podcastRow = hearts.find((r) => /^Unfavorite (podcast|album)$/.test(r.label));
t.ok('the episode written item first is in the library, with a heart',
  /Grey.s Birthday/.test(episodeRow?.text ?? ''), JSON.stringify(hearts));
t.ok('...under its own feed (Birdfeeder), not the album beside it',
  /Birdfeeder/.test(episodeRow?.text ?? '') && !/Finding Lavender/.test(episodeRow?.text ?? ''), JSON.stringify(episodeRow));
t.ok('the feed favorite beside it is too', /Finding Lavender/.test(podcastRow?.text ?? ''), JSON.stringify(hearts));
t.equal('loading the list published nothing (it is a fixed point)', published.length, 0);

if (process.env.SHOTS) {
  const { writeFileSync } = await import('node:fs');
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 1500, deviceScaleFactor: 1, mobile: false });
  await wait(1500);
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  await send('Emulation.clearDeviceMetricsOverride');
  writeFileSync(`${process.env.SHOTS}/fav-itemfirst-library.png`, Buffer.from(shot.result.data, 'base64'));
}

console.log('\n--- 2 + 3. Unfavorite the feed: the item-first tag is kept, and the write is newer ---');
const clicked = await js(`(() => { const b = [...document.querySelectorAll('[aria-label="Unfavorite podcast"], [aria-label="Unfavorite album"]')].find((x) => /Finding Lavender/.test((${ROW})(x))); if (b) b.click(); return !!b; })()`);
t.ok('the feed has an Unfavorite heart to press', clicked);
await wait(15000);

const last = published[published.length - 1];
t.ok('a new list reached the relay', !!last, `published ${published.length}`);
t.equal('the feed is gone from it', last?.tags.some((x) => x[0] === 'i' && x[1] === `podcast:guid:${G}`), false);
t.ok('the item-first tag is carried byte for byte',
  last?.tags.some((x) => JSON.stringify(x) === JSON.stringify(ITEM_FIRST)), JSON.stringify(last?.tags));
t.equal('it is dated one second after the fast-clock list', (last?.created_at ?? 0) - SEED.created_at, 1);
t.ok('the relay now holds the new list, not the old one',
  last && relay.events.has(last.id) && !relay.events.has(SEED.id));
t.ok('the episode is still in the library',
  (await rows()).some((r) => r.label === 'Unfavorite episode' && /Grey.s Birthday/.test(r.text)));
t.equal('no uncaught page errors', pageErrors, []);

relay.close?.();
console.log(t.fails ? `\n${t.fails} FAILED` : '\nall checks passed — nothing left this machine');
await exit(t.fails ? 1 : 0);
