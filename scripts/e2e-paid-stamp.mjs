// The sats stamp on the cards, and an episode thread that opens on a reply, in a real
// browser: which note shows a payment, and which one must not.
//
// Usage:
//   npm run build && npm run e2e:server -- start -p 4031 -H 127.0.0.1
//   APP_URL=http://127.0.0.1:4031 npm run e2e:paidstamp
// `SHOTS=<dir>` saves each page, phone and desktop, for the review gate.
//
// WHY. Until 2026-12-24 a note that only ANSWERED a zap receipt, or named one in a thread
// tag, was drawn with the sats of that receipt; and an episode whose thread opens on a
// reply said "no comments yet" under a full thread. `check:paidstamp` pins the rule,
// `e2e:paidnotes` the readers; this looks at what a person sees.
//
// What it pins, on a phone (signed in) and on a desktop (signed out), side by side:
//   1. The show page: every form of scripts/paid-note-forms.mjs, with the stamp its card
//      must have, from the relays.
//   2. /npub/<npub>: a zap that a stranger's note names in a tag stays in "Zaps received",
//      and that note is not in the list of boosts.
//      Both pages once more with a false stamp in the saved copy of the feed, as a browser
//      may still hold one from before that day: the stamp goes with the first read.
//   3. An episode thread that opens on a zap receipt (its figure in the invoice only, as most
//      Lightning servers write it): the comment and the answer under it have no stamp.
//   4. An episode thread that opens on a reply: its comments, their number, and neither
//      "no comments yet" nor "isn't on relays yet".
//   5. The control: a thread whose first note no relay holds still says both.
//
// NOTHING LEAVES THE MACHINE. Every /api answer is written here, every relay socket of the
// page goes to a relay in this process, Chrome resolves no host but this one, nobody signs
// or publishes anything, and the keys are made for the run.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as nip19 from 'nostr-tools/nip19';
import { SEEN_WHATS_NEW, checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { localAppUrl } from './local-target.mjs';
import { createRelay } from './local-relay.mjs';
import { SHOW_GUID, paidForms } from './paid-note-forms.mjs';

const APP = localAppUrl('http://127.0.0.1:4031');
await requireApp(`${APP}/privacy`, `Nothing is serving ${APP}. Start it as the header says.`);
const t = checker();

// ---- the notes ------------------------------------------------------------------------
const relay = createRelay({ port: 0, log: null });
const LIVE = `ws://127.0.0.1:${await relay.ready}`;
const { forms, events, who } = paidForms();
const { artist, friend, stranger, note, zapReceipt } = who;
const put = (...list) => { for (const e of list) relay.events.set(e.id, e); return list[0]; };
put(...events);

// 2: a zap to the artist, and a stranger's note that names it in a tag and the artist in a `p`.
const zap = put(zapReceipt(artist, friend, 700));
const claims = put(note(stranger, 'a note that names your zap', [['e', zap.id, '', 'mention'], ['p', artist.pk],
  ['i', `podcast:guid:${SHOW_GUID}`], ['k', 'podcast:guid']]));
const boosted = put(note(friend, 'boosted 40 sats', [['p', artist.pk], ['amount', '40000'], ['t', 'boostagram'],
  ['i', `podcast:guid:${SHOW_GUID}`], ['k', 'podcast:guid']]));
// 3 and 4: two threads of three notes each.
const thread = (first) => {
  const one = put(note(stranger, 'the first comment', [['e', first.id, '', 'root'], ['p', first.pubkey]]));
  const two = put(note(friend, 'an answer to it', [['e', first.id, '', 'root'], ['e', one.id, '', 'reply'], ['p', stranger.pk]]));
  return { first, one, two };
};
const post = put(note(artist, 'the post above'));
const onZap = thread(put(zapReceipt(artist, friend, 900, { of: post, amount: 'bolt11' })));
const onReply = thread(put(note(artist, 'the episode thread, opened in a reply', [['e', post.id, '', 'root'], ['p', artist.pk]])));

// ---- the show -------------------------------------------------------------------------
const now = Math.floor(Date.now() / 1000);
const IMG = 'https://img.e2e.invalid/a.png';
const SHOW = { id: 900832, podcastGuid: SHOW_GUID, title: 'E2E Stamp Show', author: 'e2e', medium: 'podcast', image: IMG, artwork: IMG, url: 'https://feeds.e2e.invalid/stamp.xml' };
const EPISODES = [['A thread on a zap', onZap.first.id], ['A thread on a reply', onReply.first.id], ['A thread nobody holds', '0'.repeat(63) + '1']]
  .map(([title, id], n) => ({
    id: 8970 + n, guid: `e2e-paid-stamp-${n}`, podcastGuid: SHOW_GUID, feedId: SHOW.id, title, description: 'e2e', image: IMG,
    enclosureUrl: 'https://img.e2e.invalid/a.mp3', enclosureType: 'audio/mpeg', duration: 600, datePublished: now - 86400 * (n + 1),
    socialInteract: [{ protocol: 'nostr', uri: `nostr:${nip19.noteEncode(id)}` }],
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
  name: 'paid-stamp', outsideRelay: LIVE,
  args: ['--disable-gpu', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'],
});
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const SIZES = {
  phone: { width: 390, height: 844, deviceScaleFactor: 2, mobile: true },
  desktop: { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false },
};

/** One window with storage of its own; `lines` are printed when it is done. */
async function run(size, signedIn) {
  const lines = [];
  const mine = checker((l) => lines.push(l));
  const page = await (await browser.openSpace()).openTab();
  const { send, js, until } = page;
  const errors = [];
  let at = '';
  page.on(async (m) => {
    if (m.method === 'Runtime.exceptionThrown') errors.push(`${at}: ${(m.params.exceptionDetails?.exception?.description ?? 'exception').slice(0, 300)}`);
    if (m.method !== 'Fetch.requestPaused') return;
    const { requestId, request } = m.params;
    const u = new URL(request.url);
    const art = u.host === 'img.e2e.invalid' || u.pathname === '/api/art';
    const body = art ? null : api(u);
    await send('Fetch.fulfillRequest', {
      requestId, responseCode: art || body ? 200 : 404,
      responseHeaders: [{ name: 'content-type', value: art ? 'image/png' : 'application/json' }, { name: 'access-control-allow-origin', value: '*' }],
      body: art ? PNG : Buffer.from(JSON.stringify(body ?? { error: 'e2e: not here' })).toString('base64'),
    }).catch(() => {});
  });
  await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
  await send('Network.setBypassServiceWorker', { bypass: true });
  await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/*' }, { urlPattern: 'https://*.e2e.invalid/*' }] });
  await send('Emulation.setDeviceMetricsOverride', SIZES[size]);
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `${SEEN_WHATS_NEW}
    window.nostr = { getPublicKey: async () => ${JSON.stringify(friend.pk)}, signEvent: async () => { throw new Error('e2e: nothing is signed here'); } };` });
  const go = async (path) => { at = path; await send('Page.navigate', { url: `${APP}${path}` }); await until('document.readyState === "complete"', 20000); };

  const card = (id) => `document.querySelector('article[data-note-id="${id}"]')`;
  const shoot = async (name, id) => {
    const [w, c] = await js('[document.documentElement.scrollWidth, document.documentElement.clientWidth]');
    mine.ok(`${name}: the page does not scroll sideways`, w <= c, `scrollWidth ${w}, clientWidth ${c}`);
    if (!process.env.SHOTS) return;
    mkdirSync(process.env.SHOTS, { recursive: true });
    if (id) await js(`${card(id)}.scrollIntoView({ block: 'center' })`);
    await wait(300);
    const { result: { data } } = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(process.env.SHOTS, `${name}-${size}.png`), Buffer.from(data, 'base64'));
  };
  /** The payment stamp on a card, as the eye reads it. */
  const stampOf = (id) => js(`(() => { const a = ${card(id)}; if (!a) return 'no card';
    return [...a.querySelectorAll('.stamp')].map((s) => s.textContent.trim().toLowerCase()).find((s) => s.startsWith('⚡')) ?? null; })()`);
  const text = ({ boost, sats }) => (boost ? (sats === null ? '⚡ boost' : `⚡ ${sats.toLocaleString()} ${sats === 1 ? 'sat' : 'sats'}`) : null);
  const says = (words) => js(`document.body.innerText.toLowerCase().includes(${JSON.stringify(words)})`);

  /** Puts `e` into a saved feed as a boost of `sats`, the way the reader before 2026-12-24 saved it. */
  const poison = (key, e, sats) => js(`(() => {
    const k = ${JSON.stringify(`bmb:feed:${key}`)}, e = ${JSON.stringify(e)};
    const list = JSON.parse(localStorage.getItem(k) ?? '[]');
    if (!list.length || !list[0].rawEvent) return false;
    const old = list.find((n) => n.id === e.id) ?? { ...list[0], id: e.id, pubkey: e.pubkey, content: e.content, createdAt: e.created_at, replies: [], rawEvent: e };
    localStorage.setItem(k, JSON.stringify([...list.filter((n) => n.id !== e.id), { ...old, isBoost: true, amountMsat: ${sats * 1000}, quotesResolved: true }]));
    return true; })()`);

  await go('/privacy');
  await js(`(() => { localStorage.clear(); for (const [k, v] of Object.entries(${JSON.stringify({
    'bmb:relays': JSON.stringify([LIVE]),
    ...(signedIn ? { 'bmb:npub': nip19.npubEncode(friend.pk), 'bmb:signer': 'nip07', [`bmb:fav_privacy:${nip19.npubEncode(friend.pk)}`]: 'off' } : {}),
  })})) localStorage.setItem(k, v); return 1; })()`);
  // /privacy is only the place where the storage is set. On the phone it gives React's
  // hydration error #418, on the build before this test too; it is not a page under test.
  errors.length = 0;

  lines.push(`\n--- 1. The show page (${size}, signed ${signedIn ? 'in' : 'out'}) ---`);
  // A receipt is no kind:1, so the form that opens a thread, and what stands under it, is part 3.
  const shown = forms.filter((f) => f.note.kind === 1 && !forms.some((x) => x.note.id === f.receipt?.id));
  await go(`/?podcast=${SHOW_GUID}`);
  await until(`${JSON.stringify(shown.map((f) => f.note.id))}.every((id) => document.querySelector('article[data-note-id="' + id + '"]'))`, 20000);
  // The figure of a quoted receipt comes with the last read: the sign that all of it is in.
  const last = shown.at(-1);
  await until(`/⚡/.test(${card(last.note.id)}?.innerText ?? '')`, 15000);
  for (const f of shown) mine.equal(f.label, await stampOf(f.note.id), text(f.expect));
  await shoot('show', shown.find((f) => f.naive).note.id);
  const mention = shown.find((f) => f.naive && !f.under);
  mine.ok('(a false stamp is put into the saved copy)', await poison(`podcast:${SHOW_GUID}`, mention.note, 5002));
  await go(`/?podcast=${SHOW_GUID}`);
  await until(`!!${card(mention.note.id)} && !/⚡\\s*5,?002/.test(${card(mention.note.id)}.innerText)`, 8000);
  mine.equal('a false stamp from the saved copy goes away', await stampOf(mention.note.id), null);

  lines.push(`\n--- 2. The page of a person (${size}) ---`);
  await go(`/npub/${nip19.npubEncode(artist.pk)}`);
  await until(`!!${card(boosted.id)} && /700/.test(document.body.innerText)`, 20000);
  mine.equal('a real boost to them is there', await stampOf(boosted.id), '⚡ 40 sats');
  mine.equal('the note that only names a zap is not in the list of boosts', await stampOf(claims.id), 'no card');
  mine.ok('the zap itself is under "Zaps received"', await js(`/⚡?\\s*700\\s*sats/i.test(document.body.innerText)`));
  await shoot('npub');
  mine.ok('(the note is put into the saved list of boosts)', await poison(`npub:${artist.pk}:recv`, claims, 700));
  await go(`/npub/${nip19.npubEncode(artist.pk)}`);
  await until(`!!${card(boosted.id)} && !${card(claims.id)} && /700/.test(document.body.innerText)`, 8000);
  mine.equal('...and it leaves the list again', await stampOf(claims.id), 'no card');

  const openThread = async (n) => {
    await go(`/?podcast=${SHOW_GUID}&episode=${EPISODES[n].guid}`);
    await until(`!!document.querySelector('button[aria-label="More actions"]')`, 15000);
    await js(`document.querySelector('button[aria-label="More actions"]').click()`);
    await until(`!!document.querySelector('button[aria-label="Open episode discussion"]')`, 8000);
    await js(`document.querySelector('button[aria-label="Open episode discussion"]').click()`);
    // Settled: the first paint and "loading replies…" are over.
    await until(`/episode thread/i.test(document.body.innerText)`, 8000);
    await wait(400);
    await until(`!/loading replies/i.test(document.body.innerText) && !document.querySelector('.animate-pulse')`, 15000);
  };
  const whole = async (name, { first, one, two }) => {
    await until(`!!${card(two.id)}`, 6000);
    mine.equal(`${name}: the first note, the comment and the answer are there`, await js(`${JSON.stringify([first.id, one.id, two.id])}.map((id) => document.querySelectorAll('article[data-note-id="' + id + '"]').length)`), [1, 1, 1]);
    mine.ok(`${name}: it counts two comments`, await js(`/Episode thread\\s*\\(2\\)/i.test(document.body.innerText)`));
    mine.equal(`${name}: no comment has a stamp`, [await stampOf(one.id), await stampOf(two.id)], [null, null]);
    mine.ok(`${name}: it does not say "no comments yet"`, !(await says('no comments yet')));
    mine.ok(`${name}: it does not say "isn't on relays yet"`, !(await says('on relays yet')));
    mine.ok(`${name}: the reader can answer`, await js(signedIn ? `!!document.querySelector('button[title="Comment on this episode"]')` : `/sign in to comment/i.test(document.body.innerText)`));
  };
  lines.push(`\n--- 3 and 4. The threads (${size}, signed ${signedIn ? 'in' : 'out'}) ---`);
  await openThread(0);
  await whole('on a zap', onZap);
  mine.equal('on a zap: the zap keeps its stamp', await stampOf(onZap.first.id), '⚡ 900 sats');
  await shoot('thread-zap', (await stampOf(onZap.one.id)) === 'no card' ? null : onZap.one.id);
  await openThread(1);
  await whole('on a reply', onReply);
  await shoot('thread-reply', (await stampOf(onReply.one.id)) === 'no card' ? null : onReply.one.id);

  lines.push(`\n--- 5. A thread nobody holds (${size}) ---`);
  await openThread(2);
  mine.ok('it says "no comments yet"', await until(`document.body.innerText.toLowerCase().includes('no comments yet')`, 12000));
  if (signedIn) mine.ok('...and that its first note is not on the relays', await says('on relays yet'));

  mine.equal(`no page error (${size})`, errors, []);
  console.log(lines.join('\n'));
  return [mine.count, mine.fails];
}

const both = await Promise.all([run('phone', true), run('desktop', false)]);
const [count, fails] = [0, 1].map((i) => both[0][i] + both[1][i]);
t.equal('nothing was published', [...relay.events.values()].filter((e) => ![...events, zap, claims, boosted, post, ...Object.values(onZap), ...Object.values(onReply)].includes(e)).map((e) => e.kind), []);
console.log(`\n${count + t.count - fails - t.fails}/${count + t.count} passed`);
await exit(fails + t.fails ? 1 : 0);
