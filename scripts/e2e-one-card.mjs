// One boost, one card: the listener's own note, else the show's, else one bot's, in a real browser and with the real events of scripts/boost-echo-events.mjs.
//
// Usage:
//   npm run build && npm run e2e:server -- start -p 4031 -H 127.0.0.1
//   APP_URL=http://127.0.0.1:4031 npm run e2e:onecard
// `SHOTS=<dir>` saves each page, phone and desktop, for the review gate.
//
// WHY. A listener's boost to one show stood on two or three cards (Chad, 2026-12-25).
// `check:echo` pins which note stays; this looks at what a person sees.
//
// What it pins, on a phone (signed in) and on a desktop (signed out), side by side:
//   1. Home, two show pages, three episode pages and three listeners' pages: each hidden note is not
//      there, and each card that stays is there once.
//   2. A boost that only the bot announced keeps its card, also beside a stranger's copy, with "⚡ boost" and no "comment".
//   3. The host's answer under a hidden card stands under the card that stays. On the phone
//      an answer to it names the thread it is really in (NIP-10), read with scripts/nip10.mjs.
//   4. The listener is muted: the show bot's card is back.
//   5. A boost from Hopp, whose sats stand in the text only: one card, with the sats and no "comment",
//      and its sats are in the sum of the listener's page. A copy by a stranger hides nothing.
//
// NOTHING LEAVES THE MACHINE. Every /api answer is written here, every relay socket of the
// page goes to a relay in this process, Chrome resolves no host but this one, and the
// signer is a key made for the run.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { finalizeEvent, generateSecretKey, getPublicKey, nip19 } from 'nostr-tools';
import { SEEN_WHATS_NEW, checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { localAppUrl } from './local-target.mjs';
import { createRelay } from './local-relay.mjs';
import { readNip10 } from './nip10.mjs';
import { GROUPS, REAL } from './boost-echo-events.mjs';

const APP = localAppUrl('http://127.0.0.1:4031');
await requireApp(`${APP}/privacy`, `Nothing is serving ${APP}. Start it as the header says.`);

const relay = createRelay({ port: 0, log: null });
const LIVE = `ws://127.0.0.1:${await relay.ready}`;
for (const e of REAL) relay.events.set(e.id, { ...e, msat: undefined });
const sk = generateSecretKey();
const viewer = { pk: getPublicKey(sk), npub: nip19.npubEncode(getPublicKey(sk)) };

// A stranger copies the words, the time and the amount of a boost that only the bot
// announced. The bot's card must stay (`check:echo` has every form of this).
const BERLY = REAL.find((e) => e.id.startsWith('0380e737'));
const COPY = finalizeEvent({ kind: 1, created_at: BERLY.created_at, content: `${/💬 (.+)/.exec(BERLY.content)[1]}\n\na copy`,
  tags: [...BERLY.tags.filter((x) => 'ik'.includes(x[0])), ['client', 'youarethealgo.com'], ['amount', '3333000']] }, generateSecretKey());
relay.events.set(COPY.id, COPY);

// A stranger copies the listener's note of a boost from Hopp too. It gets a card of its own and takes nobody's.
const HOPP = REAL.find((e) => e.id.startsWith('cad387e4'));
const HOPP_COPY = finalizeEvent({ kind: 1, created_at: HOPP.created_at + 1, content: HOPP.content, tags: HOPP.tags }, generateSecretKey());
relay.events.set(HOPP_COPY.id, HOPP_COPY);

const YATA = 'cb8c973f-ed99-4658-b0d8-51524529a31d';
const byId = (id) => REAL.find((e) => e.id.startsWith(id));
const top = [...REAL, COPY, HOPP_COPY].filter((e) => e.kind === 1 && !e.tags.some((x) => x[0] === 'e'));
const hiddenIds = new Set(Object.values(GROUPS).flat().map((id) => byId(id).id));
const has = (e, value) => e.tags.some((x) => x[0] === 'i' && x[1] === value);
const EPISODE = '226550b9-6457-4a4e-9ec8-e3de21460beb'; // #6, boosted twice by one listener
const LISTENER = byId('4ea59135').pubkey;
// The second show: here many boosts have notes of bots only, or of a website for a visitor with no account, which takes the bots' places.
const REEDS = '7c6f7875-2b73-491e-b32c-e2c8d6e91d53';
const REEDS_EPISODE = 'fa6bff58-a21d-46d2-b8a2-1e949901eab0';
const TWO = byId('6d4acb31'); // Boostr_Bot's note, which stands for another bot's
const REEDS_LISTENER = byId('fec1ae10').pubkey;
const HOPP_EPISODE = '7602d465-59a2-4107-b521-4ced54281ff7';
const PAGES = [
  ['home', '/', top.filter((e) => e.tags.some((x) => x[0] === 'i'))],
  ['show', `/?podcast=${YATA}`, top.filter((e) => has(e, `podcast:guid:${YATA}`))],
  ['episode', `/?podcast=${YATA}&episode=${EPISODE}`, top.filter((e) => has(e, `podcast:item:guid:${EPISODE}`))],
  ['listener', `/npub/${nip19.npubEncode(LISTENER)}`, top.filter((e) => e.pubkey === LISTENER)],
  ['show2', `/?podcast=${REEDS}`, top.filter((e) => has(e, `podcast:guid:${REEDS}`))],
  ['episode2', `/?podcast=${REEDS}&episode=${REEDS_EPISODE}`, top.filter((e) => has(e, `podcast:item:guid:${REEDS_EPISODE}`))],
  ['listener2', `/npub/${nip19.npubEncode(REEDS_LISTENER)}`, top.filter((e) => e.pubkey === REEDS_LISTENER)],
  ['episode3', `/?podcast=${REEDS}&episode=${HOPP_EPISODE}`, top.filter((e) => has(e, `podcast:item:guid:${HOPP_EPISODE}`))],
  ['listener3', `/npub/${nip19.npubEncode(HOPP.pubkey)}`, top.filter((e) => e.pubkey === HOPP.pubkey)],
];
const OWN = byId('4ea59135'); // the card that stays
const BOT = byId('89aed7d9'); // the show bot's, hidden
const ANSWER = byId('9c9fb270'); // the host's answer under it
const BOT_ONLY = '0380e737';
const SITE = byId('04e3f78a'); // our own site's note for a visitor, which took two bots' places
const OWN_BANNER = byId('fec1ae10'); // a listener's own note of the same show, with the site's banner

const now = Math.floor(Date.now() / 1000);
const IMG = 'https://img.e2e.invalid/a.png';
const SHOW = { id: 900833, podcastGuid: YATA, title: 'YATA - You Are The Algorithm', author: 'e2e', medium: 'podcast', image: IMG, artwork: IMG, url: 'https://feeds.e2e.invalid/yata.xml' };
const SHOW2 = { ...SHOW, id: 900834, podcastGuid: REEDS, title: 'Chad and Reeds Podcast', url: 'https://feeds.e2e.invalid/reeds.xml' };
const episode = (show, id, guid, title) => ({ id, guid, podcastGuid: show.podcastGuid, feedId: show.id, title, description: 'e2e', image: IMG,
  enclosureUrl: 'https://img.e2e.invalid/a.mp3', enclosureType: 'audio/mpeg', duration: 600, datePublished: now - 86400 });
const FEEDS = [[SHOW, episode(SHOW, 8980, EPISODE, '#6 Proof of Humanness')], [SHOW2, episode(SHOW2, 8981, REEDS_EPISODE, '016. vibing it into the site'), episode(SHOW2, 8982, HOPP_EPISODE, '019. Step Zero')]];
const api = (u) => {
  const q = (name) => u.searchParams.get(name);
  const ours = FEEDS.find(([show]) => [q('guid'), q('podcastguid'), q('url')].some((v) => v === show.podcastGuid || v === show.url) || q('id') === String(show.id));
  if (u.pathname === '/api/by-guid') return ours ? { podcast: ours[0] } : null;
  if (u.pathname === '/api/feed') return ours ? { podcast: ours[0], episodes: ours.slice(1) } : null;
  if (u.pathname === '/api/episode-by-guid') {
    const episode = ours?.slice(1).find((x) => x.guid === q('episodeguid'));
    return episode ? { episode } : null;
  }
  if (u.pathname === '/api/value-splits') return { splits: [] };
  if (u.pathname === '/api/live-shows') return { items: [], unverifiedFeeds: 0, truncated: false };
  return null;
};

const browser = await launchChrome({
  name: 'one-card', outsideRelay: LIVE,
  args: ['--disable-gpu', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'],
});
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const SIZES = {
  phone: { width: 390, height: 844, deviceScaleFactor: 2, mobile: true },
  desktop: { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false },
};

async function run(size, signedIn) {
  const lines = [];
  const t = checker((l) => lines.push(l));
  const page = await (await browser.openSpace()).openTab();
  const { send, js, until } = page;
  const errors = [];
  page.on(async (m) => {
    if (m.method === 'Runtime.exceptionThrown') errors.push((m.params.exceptionDetails?.exception?.description ?? 'exception').slice(0, 300));
    if (m.method === 'Runtime.bindingCalled' && m.params.name === 'bmbSigner') {
      const { rid, event } = JSON.parse(m.params.payload);
      await js(`window.__signed(${JSON.stringify(rid)}, ${JSON.stringify(finalizeEvent(event, sk))})`).catch(() => {});
    }
    if (m.method !== 'Fetch.requestPaused') return;
    const { requestId, request } = m.params;
    const u = new URL(request.url);
    const art = u.pathname === '/api/art' || !u.pathname.startsWith('/api/');
    const body = art ? null : api(u);
    await send('Fetch.fulfillRequest', {
      requestId, responseCode: art || body ? 200 : 404,
      responseHeaders: [{ name: 'content-type', value: art ? 'image/png' : 'application/json' }, { name: 'access-control-allow-origin', value: '*' }],
      body: art ? PNG : Buffer.from(JSON.stringify(body ?? { error: 'e2e: not here' })).toString('base64'),
    }).catch(() => {});
  });
  await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
  await send('Network.setBypassServiceWorker', { bypass: true });
  await send('Runtime.addBinding', { name: 'bmbSigner' });
  await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/*' }, { urlPattern: 'https://*', resourceType: 'Image' }] });
  await send('Emulation.setDeviceMetricsOverride', SIZES[size]);
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `${SEEN_WHATS_NEW}
    (() => { const waiting = new Map(); let n = 0;
      window.__signed = (rid, e) => { waiting.get(rid)?.(e); waiting.delete(rid); };
      window.nostr = { getPublicKey: async () => ${JSON.stringify(viewer.pk)},
        signEvent: (event) => new Promise((done) => { const rid = 'r' + (++n); waiting.set(rid, done); window.bmbSigner(JSON.stringify({ rid, event })); }) }; })();` });
  const go = async (path) => { await send('Page.navigate', { url: `${APP}${path}` }); await until('document.readyState === "complete"', 20000); };

  await go('/privacy');
  await js(`(() => { localStorage.clear(); for (const [k, v] of Object.entries(${JSON.stringify({
    'bmb:relays': JSON.stringify([LIVE]),
    ...(signedIn ? { 'bmb:npub': viewer.npub, 'bmb:signer': 'nip07', [`bmb:fav_privacy:${viewer.npub}`]: 'off' } : {}),
  })})) localStorage.setItem(k, v); return 1; })()`);

  const card = (id) => `document.querySelector('article[data-note-id="${id}"]')`;
  const counts = () => js(`(() => { const c = {}; for (const a of document.querySelectorAll('article[data-note-id]')) c[a.dataset.noteId] = (c[a.dataset.noteId] ?? 0) + 1; return c; })()`);
  const stamps = (id) => js(`[...(${card(id)}?.querySelectorAll('.stamp') ?? [])].map((s) => s.textContent.trim().toLowerCase())`);
  const names = (list) => list.map((id) => id.slice(0, 8)).sort();
  const shoot = async (name, id) => {
    const [w, c] = await js('[document.documentElement.scrollWidth, document.documentElement.clientWidth]');
    t.ok(`${name}: the page does not scroll sideways`, w <= c, `scrollWidth ${w}, clientWidth ${c}`);
    if (!process.env.SHOTS) return;
    mkdirSync(process.env.SHOTS, { recursive: true });
    await js(`${card(id)}?.scrollIntoView({ block: 'center' })`);
    await wait(400);
    const { result: { data } } = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(process.env.SHOTS, `${name}-${size}.png`), Buffer.from(data, 'base64'));
  };

  for (const [name, path, notes] of PAGES) {
    lines.push(`\n--- ${name} (${size}, signed ${signedIn ? 'in' : 'out'}) ---`);
    await go(path);
    if (name.startsWith('episode')) {
      const tab = `[...document.querySelectorAll('button')].find((b) => /^comments$/i.test(b.textContent.trim()))`;
      await until(`!!${tab}`, 15000);
      await js(`${tab}.click()`);
    }
    const stay = notes.filter((e) => !hiddenIds.has(e.id)).map((e) => e.id);
    const gone = notes.filter((e) => hiddenIds.has(e.id)).map((e) => e.id);
    // The last read brings the figures of the quoted receipts; a card may change until then.
    await until(`${JSON.stringify(stay)}.every((id) => document.querySelector('article[data-note-id="' + id + '"]')) && ${JSON.stringify(gone)}.every((id) => !document.querySelector('article[data-note-id="' + id + '"]'))`, 12000);
    const c = await counts();
    t.equal(`${name}: none of the ${gone.length} repeated notes is on the page`, names(gone.filter((id) => c[id])), []);
    t.equal(`${name}: each of the ${stay.length} other notes is there once`, names(stay.filter((id) => c[id] !== 1)), []);
    if (stay.includes(byId(BOT_ONLY).id)) {
      t.equal(`${name}: a boost only the bot announced keeps its card and the amount of its own tag`, await stamps(byId(BOT_ONLY).id), ['⚡ 3,333 sats']);
    }
    if (stay.includes(HOPP.id)) t.equal(`${name}: a boost from Hopp has the sats of its text, and it is no comment`, await stamps(HOPP.id), ['⚡ 100 sats']);
    if (name === 'listener3') {
      const sum = notes.reduce((n, e) => n + Number(e.tags.find((x) => x[0] === 'amount')?.[1] ?? 0) / 1000, 100);
      t.ok(`listener3: the sum of the page has them too (${sum.toLocaleString()} sats)`, await js(`document.body.innerText.toLowerCase().includes(${JSON.stringify(`${notes.length} here, ${sum.toLocaleString()} sats`)})`));
    }
    if (name === 'show2') {
      // The banner of a visitor's note holds any picture and any text, and no bot confirms it.
      const banners = (id) => js(`${card(id)}.querySelectorAll('img[src*="/api/og/boost.png"]').length`);
      t.equal('show2: the visitor’s card that took the bots’ place draws no banner, a listener’s own card does', [await banners(SITE.id), await banners(OWN_BANNER.id)], [0, 1]);
    }
    // A listener's page reads their own notes only, so no bot's note and no answer to one.
    if (gone.includes(BOT.id)) {
      await until(`!!${card(ANSWER.id)}`, 8000);
      t.equal(`${name}: the host’s answer stands under the listener’s card`, await js(`(() => {
        const box = ${card(ANSWER.id)}?.parentElement.parentElement.closest('div[class*="border-l-2"]');
        return box?.parentElement.querySelector(':scope > article[data-note-id]')?.dataset.noteId ?? null; })()`), OWN.id);
    }
    await shoot(name, (name.endsWith('3') ? [HOPP] : [OWN, TWO]).find((e) => stay.includes(e.id))?.id ?? stay[0]);
  }

  if (signedIn) {
    lines.push('\n--- An answer to the moved answer ---');
    await go(`/?podcast=${YATA}`);
    await until(`!!${card(ANSWER.id)}?.querySelector('button[aria-label="Reply"]')`, 15000);
    await js(`${card(ANSWER.id)}.querySelector('button[aria-label="Reply"]').click()`);
    const box = `${card(ANSWER.id)}.querySelector('textarea')`;
    await until(`!!${box}`, 8000);
    await js(`(() => { const el = ${box}; el.focus();
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, 'thank you');
      el.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
    const post = `[...${card(ANSWER.id)}.querySelectorAll('button')].find((b) => b.textContent.trim() === 'send reply')`;
    await until(`!!${post} && !${post}.disabled`, 8000);
    await js(`${post}.click()`);
    let sent = null;
    for (let i = 0; i < 60 && !sent; i++) { sent = [...relay.events.values()].find((e) => e.kind === 1 && e.pubkey === viewer.pk); if (!sent) await wait(150); }
    t.equal('it names the hidden note as the root of the thread, not the card it stands under', sent && readNip10(sent),
      { scheme: 'marked', root: BOT.id, replyTo: ANSWER.id, problems: [] });
    t.ok('it is on the page at once', sent && await until(`!!${card(sent.id)}`, 8000));
  } else {
    lines.push('\n--- The listener is muted ---');
    await go('/privacy');
    await js(`localStorage.setItem('bmb:muted:guest', JSON.stringify({ publicPubkeys: [${JSON.stringify(LISTENER)}], publicOtherTags: [], privatePubkeys: [], privateOtherTags: [], updatedAt: 0 }))`);
    await go(`/?podcast=${YATA}`);
    await until(`!!${card(BOT.id)} && !${card(OWN.id)}`, 15000);
    const c = await counts();
    t.equal('the listener’s card is gone and the show bot’s is there', [c[OWN.id] ?? 0, c[BOT.id] ?? 0], [0, 1]);
    t.equal('it has the boost stamp with no amount, and it is no comment', await stamps(BOT.id), ['⚡ boost']);
    await shoot('muted', BOT.id);
  }
  t.equal(`no page error (${size})`, errors, []);
  console.log(lines.join('\n'));
  return [t.count, t.fails];
}

const both = await Promise.all([run('phone', true), run('desktop', false)]);
const [count, fails] = [0, 1].map((i) => both[0][i] + both[1][i]);
console.log(`\n${count - fails}/${count} passed`);
await exit(fails ? 1 : 0);
