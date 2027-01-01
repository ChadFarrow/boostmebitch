// ⚡ zap on a card that is itself a zap receipt (kind:9735) pays the person who SENT that
// zap, never the Lightning server that signed the receipt. In a real browser.
//
// Usage:
//   npm run build && npm run e2e:server -- start -p 4032 -H 127.0.0.1
//   APP_URL=http://127.0.0.1:4032 npm run e2e:zappayee
// `SHOTS=<dir>` saves each card and the dialog, phone and desktop, for the review gate.
//
// WHY. Until 2026-12-24 the card took the receipt's own `pubkey` for its author. That is the
// recipient's Lightning server: the card showed its name and picture, FOLLOW and MUTE meant
// it, an answer notified it, and ⚡ zap paid it. The sender stands in the kind:9734 inside
// the `description` tag. `check:zapreceipt` pins the rule; this looks at the card and at
// where the money goes. A receipt is on a card when a feed's <podcast:socialInteract> names
// one as the first note of an episode's thread.
//
// What it pins, on a phone and on a desktop side by side, signed in:
//   1. A normal receipt: the card names the sender (name, link, FOLLOW, MUTE); ⚡ zap asks
//      the SENDER's address for the one invoice, and the kind:9734 names the sender (`p`)
//      and the receipt (`e`). The server's address gets no request at all.
//   2. An answer, a quote and a comment on the episode notify the sender (`p`).
//   3. A sender with no address, an anonymous zap, a false description, and one key on both
//      halves: no ⚡ zap. Where nobody signed for it: "Unknown sender", no FOLLOW, no MUTE.
//   4. A thread that an older version saved in the browser, with the server's name and
//      address on the receipt: the first paint does not name the server.
//   5. The control: ⚡ zap on a normal note still pays its author.
//   6. The address comes from the relays, read at the press (`readAuthor`): the profile that the card
//      shows is this device's. When no relay answers, it is what a relay gave this device in the last
//      7 days; with nothing kept, or with no address on the newest profile, the dialog says so and
//      has no Send.
//
// NOTHING LEAVES THE MACHINE, AND NO SATS MOVE. The relay and the LNURL server run in this
// process on 127.0.0.1: the browser's requests for `https://<name>.ln.e2e.invalid` are handed
// to that server. The wallet is a stub that records the invoice; no node could pay it.

import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import * as nip19 from 'nostr-tools/nip19';
import { finalizeEvent, verifyEvent } from 'nostr-tools/pure';
import { PICK_WEBLN, SEEN_WHATS_NEW, checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { localAppUrl } from './local-target.mjs';
import { createRelay } from './local-relay.mjs';
import { zapSenderForms } from './zap-sender-forms.mjs';

const APP = localAppUrl('http://127.0.0.1:4032');
await requireApp(`${APP}/privacy`, `Nothing is serving ${APP}. Start it as the header says.`);
const t = checker();

// ---- the notes ------------------------------------------------------------------------
const DOMAIN = 'ln.e2e.invalid';
/** The keys that the relay says nothing about, as when no relay answers. */
const silent = new Set();
const relay = createRelay({ port: 0, log: null, reqDelay: (filters) => (filters.some((f) => f.authors?.some((pk) => silent.has(pk))) ? Infinity : 0) });
const LIVE = `ws://127.0.0.1:${await relay.ready}`;
const { forms, server, sender, artist, viewer, sign, person, people } = zapSenderForms(DOMAIN);
const put = (...list) => { for (const e of list) relay.events.set(e.id, e); return list[0]; };
put(...people.map((p) => p.profile));
const cards = ['normal', 'poor', 'anon', 'false', 'self'].map((id) => forms.find((f) => f.id === id));
put(...cards.map((f) => f.receipt));
const control = { id: 'note', receipt: put(sign(artist, 1, 'the episode post', [])), person: artist, zap: true };
const saved = { ...forms.find((f) => f.id === 'normal'), id: 'saved', receipt: put(sign(server, 9735, '', [...cards[0].receipt.tags])) };
/** The authors of section 6, for each window its own. The device and the relay have different versions
 *  of a profile: `card` on the device, and on the relay one with the address `now`, or with none. */
const authors = Object.fromEntries(['phone', 'desktop'].map((size) => [size, Object.fromEntries(['two', 'quiet', 'none'].map((id) => {
  const who = person(`${id}-${size}`, `Author ${id} ${size}`);
  const now = id === 'none' ? undefined : `now@now-${id}-${size}.${DOMAIN}`;
  put(sign(who, 0, JSON.stringify({ name: id, display_name: who.name, lud16: now }), []));
  return [id, { id: `${id}-${size}`, receipt: put(sign(who, 1, `a post of ${who.name}`, [])), person: who, card: { name: id, display_name: who.name, lud16: who.lud16 }, now: now?.split('@')[1] }];
}))]));
const threads = [...cards, control, saved, ...Object.values(authors).flatMap(Object.values)];

// ---- the LNURL server -----------------------------------------------------------------
/** Every request, as `{ host, path, query }`. `host` is the domain of the Lightning address. */
const asked = [];
const lnurl = createServer((req, res) => {
  const [, host, ...rest] = new URL(req.url, 'http://x').pathname.split('/');
  const query = new URL(req.url, 'http://x').searchParams;
  const path = `/${rest.join('/')}`;
  asked.push({ host, path, query });
  const body = path.startsWith('/.well-known/lnurlp/')
    ? { tag: 'payRequest', callback: `https://${host}/invoice`, minSendable: 1000, maxSendable: 1e9, commentAllowed: 200, metadata: '[["text/plain","e2e"]]', allowsNostr: true, nostrPubkey: server.pk }
    : { pr: `lnbc${Number(query.get('amount')) / 100}n1pe2e${host.split('.')[0]}`, routes: [] };
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify(body));
});
await new Promise((ready) => lnurl.listen(0, '127.0.0.1', ready));
const LNURL = `http://127.0.0.1:${lnurl.address().port}`;

// ---- the show -------------------------------------------------------------------------
const now = Math.floor(Date.now() / 1000);
const IMG = 'https://img.e2e.invalid/a.png';
const GUID = 'c0de5000-0000-4000-8000-0000000c4b33';
const SHOW = { id: 900833, podcastGuid: GUID, title: 'E2E Payee Show', author: 'e2e', medium: 'podcast', image: IMG, artwork: IMG, url: 'https://feeds.e2e.invalid/payee.xml' };
const uriOf = (e) => `nostr:${nip19.noteEncode(e.id)}`;
const EPISODES = threads.map((f, n) => ({
  id: 8980 + n, guid: `e2e-zap-payee-${f.id}`, podcastGuid: GUID, feedId: SHOW.id, title: `Thread ${f.id}`, description: 'e2e', image: IMG,
  enclosureUrl: 'https://img.e2e.invalid/a.mp3', enclosureType: 'audio/mpeg', duration: 600, datePublished: now - 86400 * (n + 1),
  socialInteract: [{ protocol: 'nostr', uri: uriOf(f.receipt) }],
}));
const api = (u) => {
  if (u.pathname === '/api/by-guid') return { podcast: SHOW };
  if (u.pathname === '/api/feed') return { podcast: SHOW, episodes: EPISODES };
  if (u.pathname === '/api/episode-by-guid') return { episode: EPISODES.find((e) => e.guid === u.searchParams.get('episodeguid')) ?? EPISODES[0] };
  if (u.pathname === '/api/value-splits') return { splits: [] };
  if (u.pathname === '/api/live-shows') return { items: [], unverifiedFeeds: 0, truncated: false };
  return null;
};

// ---- the browser ----------------------------------------------------------------------
const browser = await launchChrome({
  name: 'zap-payee', outsideRelay: LIVE,
  args: ['--disable-gpu', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'],
});
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const SIZES = {
  phone: { width: 390, height: 844, deviceScaleFactor: 3, mobile: true },
  desktop: { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false },
};
const SATS = { phone: 100, desktop: 500 }; // tells the two windows apart at the LNURL server

/** One window with storage of its own; its lines are printed when it is done. */
async function run(size) {
  const lines = [];
  const mine = checker((l) => lines.push(l));
  const page = await (await browser.openSpace()).openTab();
  const { send, js, until } = page;
  const errors = [];
  page.on(async (m) => {
    if (m.method === 'Runtime.exceptionThrown') errors.push((m.params.exceptionDetails?.exception?.description ?? 'exception').slice(0, 300));
    if (m.method === 'Runtime.bindingCalled' && m.params.name === 'bmbSigner') {
      const { rid, event } = JSON.parse(m.params.payload);
      await js(`window.__signed(${JSON.stringify(rid)}, ${JSON.stringify(finalizeEvent(event, viewer.sk))})`).catch(() => {});
    }
    if (m.method !== 'Fetch.requestPaused') return;
    const { requestId, request } = m.params;
    const u = new URL(request.url);
    const art = u.host === 'img.e2e.invalid' || u.pathname === '/api/art';
    const body = art ? null
      : u.host.endsWith(DOMAIN) ? await (await fetch(`${LNURL}/${u.host}${u.pathname}${u.search}`)).json()
        : api(u);
    await send('Fetch.fulfillRequest', {
      requestId, responseCode: art || body ? 200 : 404,
      responseHeaders: [{ name: 'content-type', value: art ? 'image/png' : 'application/json' }, { name: 'access-control-allow-origin', value: '*' }],
      body: art ? PNG : Buffer.from(JSON.stringify(body ?? { error: 'e2e: not here' })).toString('base64'),
    }).catch(() => {});
  });
  await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
  await send('Runtime.addBinding', { name: 'bmbSigner' });
  await send('Network.setBypassServiceWorker', { bypass: true });
  await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/*' }, { urlPattern: 'https://*.e2e.invalid/*' }] });
  await send('Emulation.setDeviceMetricsOverride', SIZES[size]);
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `${SEEN_WHATS_NEW}
    ${PICK_WEBLN}
    (() => {
      const waiting = new Map();
      window.__signed = (rid, event) => { waiting.get(rid)?.(event); waiting.delete(rid); };
      window.nostr = {
        getPublicKey: async () => ${JSON.stringify(viewer.pk)},
        signEvent: (event) => new Promise((done) => { const rid = String(Math.random()); waiting.set(rid, done); window.bmbSigner(JSON.stringify({ rid, event })); }),
      };
      window.__invoices = [];
      window.webln = { enable: async () => {}, getInfo: async () => ({ node: { alias: 'e2e' } }), getBalance: async () => ({ balance: 0 }),
        sendPayment: async (pr) => { window.__invoices.push(pr); if (window.__walletWaits) await new Promise((r) => { window.__walletPays = r; }); return { preimage: 'ab'.repeat(32) }; } };
      // Every name that a card shows, from its first paint on.
      window.__names = [];
      new MutationObserver(() => {
        for (const a of document.querySelectorAll('article[data-note-id="${saved.receipt.id}"]')) {
          const says = a.innerText.replace(/\\s+/g, ' ');
          if (window.__names.at(-1) !== says) window.__names.push(says);
        }
      }).observe(document, { childList: true, subtree: true, characterData: true });
    })();` });
  const go = async (path) => { await send('Page.navigate', { url: `${APP}${path}` }); await until('document.readyState === "complete"', 20000); };

  const card = (f) => `document.querySelector('article[data-note-id="${f.receipt.id}"]')`;
  const shoot = async (name) => {
    const [w, c] = await js('[document.documentElement.scrollWidth, document.documentElement.clientWidth]');
    mine.ok(`${name}: the page does not scroll sideways`, w <= c, `scrollWidth ${w}, clientWidth ${c}`);
    if (!process.env.SHOTS) return;
    mkdirSync(process.env.SHOTS, { recursive: true });
    await wait(300);
    const { result: { data } } = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(process.env.SHOTS, `${name}-${size}.png`), Buffer.from(data, 'base64'));
  };
  const openThread = async (f) => {
    await go(`/?podcast=${GUID}&episode=e2e-zap-payee-${f.id}`);
    await until(`!!document.querySelector('button[aria-label="More actions"]')`, 15000);
    await js(`document.querySelector('button[aria-label="More actions"]').click()`);
    await until(`!!document.querySelector('button[aria-label="Open episode discussion"]')`, 8000);
    await js(`document.querySelector('button[aria-label="Open episode discussion"]').click()`);
    // Settled: the profile of the person on the card is in, and the replies were read.
    await until(`!!${card(f)} && !/loading replies/i.test(document.body.innerText)`, 15000);
    if (f.person) await until(`${card(f)}.innerText.includes(${JSON.stringify(f.person.name)})`, 5000);
    await js(`${card(f)}?.scrollIntoView({ block: 'center' })`);
  };
  /** What a card says about a person: the name in its first line, and whom each control means. */
  const read = (f) => js(`(() => { const a = ${card(f)}; if (!a) return 'no card';
    const link = a.querySelector('a[href*="njump.me/npub"]');
    return {
      name: (link ?? a.querySelector('[data-unknown-sender]'))?.textContent.trim() ?? null,
      npub: link ? link.href.split('/').at(-1) : null,
      follow: [...a.querySelectorAll('button')].some((b) => /follow/i.test(b.textContent)),
      mute: a.querySelector('[data-block]')?.dataset.block ?? null,
      zap: !!a.querySelector('button[aria-label=Zap]'),
    }; })()`);

  const DIALOG = `[...document.querySelectorAll('[role=dialog]')].find((d) => (document.getElementById(d.getAttribute('aria-labelledby'))?.textContent ?? d.getAttribute('aria-label') ?? '').includes('Zap '))`;
  /** Press ⚡ zap on the card and Send in the dialog; what reached the LNURL server and the wallet. */
  const zap = async (f, shot, ms = 5000) => {
    const before = await js('window.__invoices.length');
    const from = asked.length;
    await js(`${card(f)}.querySelector('button[aria-label=Zap]')?.click()`);
    if (!(await until(`!!(${DIALOG})`, 5000))) return null;
    const title = await js(`${DIALOG}.querySelector('h3')?.textContent`);
    // The amounts are there when the address is.
    await until(`!!${DIALOG}?.querySelector('.btn-bolt, .text-red-400')`, ms);
    await js(`[...(${DIALOG}?.querySelectorAll('button') ?? [])].find((b) => b.textContent.trim() === '${SATS[size]}')?.click()`);
    const button = `[...${DIALOG}.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Send ${SATS[size]} sats')`;
    await until(`!!${button} && !${button}.disabled`, ms);
    if (shot) await shoot(shot);
    await js(`${button}?.click()`);
    await until(`window.__invoices.length > ${before} || !!${DIALOG}?.querySelector('.text-red-400')`, 8000);
    // Closed by itself after the success, so that the next step meets no dialog.
    await until(`!(${DIALOG})`, 6000);
    const mineOf = asked.slice(from).filter((a) => a.path === '/invoice' && a.query.get('amount') === String(SATS[size] * 1000));
    const last = mineOf.at(-1);
    return { title, count: mineOf.length, host: last?.host ?? null, request: JSON.parse(last?.query.get('nostr') ?? 'null'), paid: (await js('window.__invoices')).slice(before) };
  };
  const tag = (e, name) => (e?.tags ?? []).filter((x) => x[0] === name).map((x) => x[1]);

  await go('/privacy');
  await js(`(() => { localStorage.clear(); for (const [k, v] of Object.entries(${JSON.stringify({
    'bmb:relays': JSON.stringify([LIVE]), 'bmb:npub': viewer.npub, 'bmb:signer': 'nip07', [`bmb:fav_privacy:${viewer.npub}`]: 'off', 'bmb:webln_picked': 'balance',
  })})) localStorage.setItem(k, v); return 1; })()`);

  const [normal] = cards;
  lines.push(`\n--- 1. A normal receipt (${size}) ---`);
  await openThread(normal);
  mine.equal('the card names the sender, and FOLLOW and MUTE mean them', await read(normal),
    { name: sender.name, npub: sender.npub, follow: true, mute: sender.pk, zap: true });
  await shoot('receipt');
  lines.push(`  (sizes, CSS px: ${await js(`[...${card(normal)}.querySelectorAll('a, button')].map((x) => { const r = x.getBoundingClientRect(); return x.textContent.trim() + ' ' + Math.round(r.width) + 'x' + Math.round(r.height); }).join(', ')`)})`);
  const paid = await zap(normal, 'dialog');
  lines.push(`  (the invoice request went to ${paid?.host}; its kind:9734 says p=${tag(paid?.request, 'p')} e=${tag(paid?.request, 'e')})`);
  mine.equal('the dialog names the sender', paid?.title, `⚡ Zap ${sender.name}`);
  mine.equal('ONE invoice request, to the sender\'s Lightning address', [paid?.count, paid?.host], [1, sender.host]);
  mine.ok('its zap request is a kind:9734 that the viewer signed', paid?.request?.kind === 9734 && paid.request.pubkey === viewer.pk && verifyEvent(paid.request));
  mine.equal('...it names the sender, once', tag(paid?.request, 'p'), [sender.pk]);
  mine.equal('...and the receipt on the card, once', tag(paid?.request, 'e'), [normal.receipt.id]);
  mine.equal('the wallet got the sender\'s invoice, once', paid?.paid, [`lnbc${SATS[size] * 10}n1pe2esender`]);

  lines.push(`\n--- 2. An answer, a quote and a comment (${size}) ---`);
  const publish = async (open, field, words, button) => {
    await js(`${open}?.click()`);
    if (!(await until(`!!${field}`, 5000))) return null;
    await js(`(() => { const f = ${field}; f.focus();
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(f, ${JSON.stringify(words)});
      f.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    const press = `[...document.querySelectorAll('button')].find((b) => ${button}.test(b.textContent.trim()) && !b.disabled)`;
    await until(`!!${press}`, 3000);
    await js(`${press}?.click()`);
    const mineOf = () => [...relay.events.values()].find((e) => e.pubkey === viewer.pk && e.kind === 1 && e.content.startsWith(words));
    for (let i = 0; i < 50 && !mineOf(); i++) await wait(100);
    await until(`!${press}`, 3000);
    return mineOf() ?? null;
  };
  const inCard = `${card(normal)}?.querySelector('textarea')`;
  const answer = await publish(`${card(normal)}.querySelector('button[aria-label=Reply]')`, inCard, `an answer (${size})`, '/^send reply$/i');
  mine.equal('an answer notifies the sender', tag(answer, 'p'), [sender.pk]);
  mine.equal('...and stands under the receipt', tag(answer, 'e'), [normal.receipt.id]);
  const quote = await publish(`${card(normal)}.querySelector('button[aria-label=Quote]')`, inCard, `a quote (${size})`, '/^send quote$/i');
  mine.equal('a quote notifies the sender', tag(quote, 'p'), [sender.pk]);
  mine.equal('...and its address still names the event and the key that signed it', quote?.tags.find((x) => x[0] === 'q')?.filter((_, i) => i !== 2), ['q', normal.receipt.id, server.pk]);
  const comment = await publish(`document.querySelector('button[title="Comment on this episode"]')`, `document.querySelector('textarea[aria-label="Comment on this episode"]')`, `a comment (${size})`, '/^(send|post|comment)/i');
  mine.equal('a comment on the episode notifies the sender', tag(comment, 'p'), [sender.pk]);

  lines.push(`\n--- 3. No ⚡ zap (${size}) ---`);
  for (const f of cards.slice(1)) {
    await openThread(f);
    mine.equal(f.label, await read(f), f.person
      ? { name: f.person.name, npub: f.person.npub, follow: true, mute: f.person.pk, zap: false }
      : { name: 'Unknown sender', npub: null, follow: false, mute: null, zap: false });
    mine.ok('...the other actions are there', await js(`['Reply', 'Repost', 'Quote'].every((n) => !!${card(f)}?.querySelector('button[aria-label=' + n + ']'))`));
    await shoot(f.id);
    if (await js(`!!${card(f)}?.querySelector('button[aria-label=Zap]')`)) {
      const wrong = await zap(f);
      mine.equal('...and nobody was asked for an invoice', wrong?.host ?? null, null);
    }
  }

  lines.push(`\n--- 4. A thread from the storage of an older version (${size}) ---`);
  await openThread(saved);
  mine.ok('(an older copy is put into the storage)', await js(`(() => {
    const k = ${JSON.stringify(`bmb:social:${uriOf(saved.receipt)}`)};
    const list = JSON.parse(localStorage.getItem(k) ?? '[]');
    if (list[0]?.id !== ${JSON.stringify(saved.receipt.id)}) return false;
    localStorage.setItem(k, JSON.stringify([{ ...list[0], pubkey: ${JSON.stringify(server.pk)}, npub: ${JSON.stringify(server.npub)}, author: ${server.profile.content} }]));
    return true; })()`));
  await openThread(saved);
  const names = await js('window.__names');
  mine.ok('no paint names the server', names.length > 0 && !names.some((n) => n.includes(server.name)), JSON.stringify(names));
  mine.ok('no paint offers ⚡ zap before the sender\'s name is there', !names.some((n) => /⚡ zap/i.test(n) && !n.includes(sender.name)), JSON.stringify(names));
  mine.equal('it ends on the sender', (await read(saved)).name, sender.name);

  lines.push(`\n--- 5. The control: a normal note (${size}) ---`);
  await openThread(control);
  mine.equal('the card names its author', await read(control), { name: artist.name, npub: artist.npub, follow: true, mute: artist.pk, zap: true });
  const plain = await zap(control);
  mine.equal('⚡ zap asks the author\'s address', plain?.host, artist.host);
  mine.equal('...for the author and the note', [tag(plain?.request, 'p'), tag(plain?.request, 'e')], [[artist.pk], [control.receipt.id]]);

  // A feed changes by itself: the note with the open window can leave it while the wallet pays.
  await openThread(control);
  await js('window.__walletWaits = true');
  await js(`${card(control)}.querySelector('button[aria-label=Zap]').click()`);
  const sendZap = `[...(${DIALOG}?.querySelectorAll('button') ?? [])].find((b) => /^Send [\\d,]+ sats$/.test(b.textContent.trim()) && !b.disabled)`;
  await until(`!!${sendZap}`, 8000);
  const sentBefore = await js('window.__invoices.length');
  await js(`${sendZap}?.click()`);
  await until('!!window.__walletPays', 8000);
  await js(`document.querySelector('header a[href="/"]').click()`);
  await until(`!${card(control)}`, 5000);
  mine.equal('the note leaves the page while the wallet pays: the window stays', await js(`[!!${card(control)}, !!(${DIALOG})]`), [false, true]);
  await js('window.__walletWaits = false; window.__walletPays?.()');
  mine.ok('...and says that it was paid', await until(`/zapped/i.test(${DIALOG}?.innerText ?? '')`, 5000), await js(`${DIALOG}?.innerText ?? 'no window'`));
  mine.ok('...then closes itself', await until(`!(${DIALOG})`, 8000));
  mine.equal('...with one invoice', await js('window.__invoices.length') - sentBefore, 1);

  lines.push(`\n--- 6. The address comes from the relays (${size}) ---`);
  const { two, quiet, none } = authors[size];
  /** Open the thread of `f` on a device that has its profile `card`. */
  const openWithCard = async (f) => {
    await js(`localStorage.setItem('bmb:profile4:${f.person.pk}', JSON.stringify({ t: Date.now(), v: ${JSON.stringify(f.card)} }))`);
    await openThread(f);
  };
  /** Press ⚡ zap where there is nobody to pay: what the dialog says, and if it has a Send. */
  const refused = async (f, shot) => {
    const before = asked.length;
    await js(`${card(f)}.querySelector('button[aria-label=Zap]')?.click()`);
    await until(`!!(window.__region = ${DIALOG}?.querySelector('[role="status"]'))`, 3000);
    await until(`!!(${DIALOG})?.querySelector('.text-red-400, .btn-bolt')`, 9000);
    if (shot) await shoot(shot);
    const said = await js(`${DIALOG}?.querySelector('.text-red-400')?.textContent ?? null`);
    const pay = await js(`!!${DIALOG}?.querySelector('.btn-bolt')`);
    mine.equal('(a screen reader hears it: it stands in the region that said "Reading")', await js(`window.__region?.isConnected ? window.__region.textContent : null`), said);
    await js(`${DIALOG}?.querySelector('button[aria-label="Close"]')?.click()`);
    await until(`!(${DIALOG})`, 3000);
    return { said, pay, asked: asked.slice(before).filter((a) => a.host.endsWith(`-${size}.${DOMAIN}`)).map((a) => a.host) };
  };

  await openWithCard(two);
  mine.equal('(the card shows the profile of this device)', (await read(two)).name, two.person.name);
  const now = await zap(two);
  mine.equal('⚡ zap asks the address of the newest profile on the relays', [now?.count, now?.host], [1, two.now]);
  mine.equal('...and the dialog has the name of the card', now?.title, `⚡ Zap ${two.person.name}`);
  mine.equal('...for the same person and the same note', [tag(now?.request, 'p'), tag(now?.request, 'e')], [[two.person.pk], [two.receipt.id]]);

  await openWithCard(none);
  mine.equal('the newest profile names no address: the dialog says so, and has no Send', await refused(none, 'noaddress'),
    { said: "This author has no Lightning address on their Nostr profile, so they can't receive zaps.", pay: false, asked: [] });

  for (const f of [two, quiet]) silent.add(f.person.pk);
  await openWithCard(quiet);
  mine.equal('no relay answers, and none ever gave this device an address: no Send', await refused(quiet, 'noanswer'),
    { said: "Could not read this author's Nostr profile: the relays did not answer. Close this and try again.", pay: false, asked: [] });
  await openWithCard(two);
  await js(`${card(two)}.querySelector('button[aria-label=Zap]')?.click()`);
  await until(`!!(${DIALOG})`, 5000);
  mine.equal('while it asks, the dialog says so and has no Send', await js(`[!!${DIALOG}?.querySelector('[data-zap-payee-pending]'), !!${DIALOG}?.querySelector('.btn-bolt')]`), [true, false]);
  await shoot('reading');
  await js(`${DIALOG}?.querySelector('button[aria-label="Close"]')?.click()`);
  await until(`!(${DIALOG})`, 3000);
  const kept = await zap(two, undefined, 9000);
  mine.equal('no relay answers: the address that a relay gave this device before', kept?.host, two.now);
  for (const f of [two, quiet]) silent.delete(f.person.pk);
  await openWithCard(quiet);
  mine.equal('the relays answer again: ⚡ zap works', (await zap(quiet))?.host, quiet.now);

  lines.push(`\n--- 7. Signed out (${size}) ---`);
  await go('/privacy');
  await js(`(() => { for (const k of ['bmb:npub', 'bmb:signer']) localStorage.removeItem(k); return 1; })()`);
  for (const [f, words, mute] of [[normal, 'sign in to reply / repost / quote / zap', sender.pk], [cards.find((f) => f.id === 'anon'), 'sign in to reply / repost / quote', null]]) {
    await openThread(f);
    const line = await js(`[...${card(f)}.querySelectorAll('span')].map((x) => x.textContent.trim()).find((x) => x.startsWith('sign in to')) ?? null`);
    mine.equal(`${f.label}: what an account is for, and whom MUTE means`, [line, (await read(f)).mute], [words, mute]);
    await shoot(`signedout-${f.id}`);
  }

  mine.equal(`no page error (${size})`, errors, []);
  console.log(lines.join('\n'));
  return [mine.count, mine.fails];
}

const both = await Promise.all(Object.keys(SIZES).map(run));
const [count, fails] = [0, 1].map((i) => both[0][i] + both[1][i]);
console.log('');
t.equal('the server\'s own address got no request at all', asked.filter((a) => a.host === server.host).map((a) => a.path), []);
const right = Object.values(authors).flatMap(({ two, quiet }) => [two.now, quiet.now]);
t.equal('no address but the sender\'s and the authors\' was asked, and of these the newest', [...new Set(asked.map((a) => a.host))].sort(), [artist.host, sender.host, ...right].sort());
console.log(`\n${count + t.count - fails - t.fails}/${count + t.count} passed`);
lnurl.close();
await exit(fails + t.fails ? 1 : 0);
