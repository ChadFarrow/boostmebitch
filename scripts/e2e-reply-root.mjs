// A comment, a reply, and a reply to the reply, pressed in a real browser: which note
// does each signed event name as the start of its thread (NIP-10)?
//
// Usage:
//   npm run build && npm run e2e:server -- start -p 4031 -H 127.0.0.1
//   APP_URL=http://127.0.0.1:4031 npm run e2e:replyroot
// `ONLY=thread|old|episode` runs one part (1, 2 and 5 are the thread); runs side by side are safe.
// `SHOTS=<dir>` saves the thread of each part, phone and desktop, for the review gate.
//
// WHY. Every reply used to name its parent alone (`['e', parent, relay, 'reply']`). This
// app threads by the parent, so its own pages looked right, and Hopp and other clients
// put a reply to a reply outside its thread. `check:replytags` pins the tags; this drives
// what the check cannot see: that the CARD hands the root down to the composer, and that
// the page still draws the thread, from the relay and not only from the optimistic copy.
//
// What it pins:
//   1. The three events, read with scripts/nip10.mjs (written from the spec, not from our
//      code): the comment is no reply, the reply names the comment as `root` and nothing
//      else, the reply to the reply names the comment as `root` and the reply as `reply`.
//      The `p` and `i`/`k` tags and the text are what they were.
//   2. The page nests them 1 > 2 > 3, at once and again after a reload that reads the
//      local relay (the page's feed cache is emptied first).
//   3. A thread of OLD notes (a lone `reply` on each, what this app wrote before) looks as
//      it did on /npub/<npub>, and a reply to the deepest one finds the root on the screen.
//      An answer to a stranger's note that names a FALSE root (a zap receipt) names the
//      root on the screen. Neither note is drawn as a boost (`e2e:paidstamp` has every form).
//   4. An episode's own thread (`podcast:socialInteract`) of old replies: the count and the
//      nesting are what they were, a reply there finds the root, and a comment from the
//      thread's own box names it once.
//      Then a thread whose first note is an old reply itself, so nobody knows its root: an
//      answer to a stranger's comment there names no root, and never the one the stranger
//      wrote. A box with no card at all is `e2e:mentions` 4b.
//   5. The author deletes the reply (kind:5): it leaves the page with the reply under it.
//
// NOTHING LEAVES THE MACHINE. Every /api answer is written here, every relay socket of the
// page goes to a relay in this process, Chrome resolves no host but this one, and the
// signer is a key made for the run.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { finalizeEvent, generateSecretKey, getPublicKey, nip19, verifyEvent } from 'nostr-tools';
import { SEEN_WHATS_NEW, checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { localAppUrl } from './local-target.mjs';
import { createRelay } from './local-relay.mjs';
import { readNip10 } from './nip10.mjs';

const APP = localAppUrl('http://127.0.0.1:4031');
await requireApp(`${APP}/privacy`, `Nothing is serving ${APP}. Start it as the header says.`);
const t = checker();
const part = (name) => !process.env.ONLY || process.env.ONLY === name;

// ---- people and notes -----------------------------------------------------------
const key = () => { const sk = generateSecretKey(); const pk = getPublicKey(sk); return { sk, pk, npub: nip19.npubEncode(pk) }; };
const viewer = key();
const artist = key();
const friend = key();
const relay = createRelay({ port: 0, log: null });
const LIVE = `ws://127.0.0.1:${await relay.ready}`;
const now = Math.floor(Date.now() / 1000);
const put = (who, ago, content, tags = [], kind = 1) => {
  const e = finalizeEvent({ kind, created_at: now - ago, tags, content }, who.sk);
  relay.events.set(e.id, e);
  return e;
};
put(artist, 900, JSON.stringify({ name: 'artist' }), [], 0);
put(friend, 900, JSON.stringify({ name: 'friend' }), [], 0);
put(viewer, 900, JSON.stringify({ name: 'viewer' }), [], 0);
// The shape this app wrote until 2026-12-24.
const oldReply = (who, ago, content, parent) => put(who, ago, content, [['e', parent.id, 'wss://relay.damus.io', 'reply'], ['p', parent.pubkey]]);
const oldRoot = put(artist, 800, 'old boost note', [['t', 'boostagram'], ['amount', '100000']]);
const old1 = oldReply(friend, 700, 'old reply one', oldRoot);
const old2 = oldReply(artist, 600, 'old reply two', old1);
// Section 3, last part: a stranger's note stands under `old1` and names a zap receipt as
// its root. `quoter` really quotes that receipt: its stamp is the sign that it was read.
const receipt = put(friend, 590, '', [['p', artist.pk], ['amount', '5000000']], 9735);
const trap = put(friend, 580, 'a reply with a false root', [['e', receipt.id, '', 'root'], ['e', old1.id, '', 'reply'], ['p', friend.pk]]);
const quoter = put(artist, 570, 'a real quote of that zap', [['q', receipt.id, '', receipt.pubkey], ['i', 'podcast:guid:c0de5000-0000-4000-8000-0000000c4b31'], ['k', 'podcast:guid']]);
const anchor = put(artist, 500, 'the episode thread opens here');
const under = oldReply(friend, 400, 'an old comment under it', anchor);
const deep = oldReply(artist, 300, 'an old answer to that', under);
// Section 4, last part: the thread opens on `anchor2`, a lone `reply` to a note that is not on
// the page, and a stranger's comment under it names the same zap receipt as its root.
const anchor2 = oldReply(artist, 290, 'this thread opens on a reply', oldRoot);
const trap2 = put(friend, 280, 'a comment with a false root', [['e', receipt.id, '', 'root'], ['e', anchor2.id, '', 'reply'], ['p', artist.pk]]);
const below2 = put(artist, 270, 'an answer under it', [['e', receipt.id, '', 'root'], ['e', trap2.id, '', 'reply'], ['p', friend.pk]]);

// ---- the show ---------------------------------------------------------------------
const GUID = 'c0de5000-0000-4000-8000-0000000c4b31';
const SHOW = {
  id: 900831, podcastGuid: GUID, title: 'E2E Thread Show', author: 'e2e', medium: 'podcast',
  image: 'https://img.e2e.invalid/a.png', artwork: 'https://img.e2e.invalid/a.png', url: 'https://feeds.e2e.invalid/thread.xml',
};
const ep = (n, title, extra) => ({
  id: 8960 + n, guid: `e2e-reply-root-${n}`, podcastGuid: GUID, feedId: SHOW.id, title,
  description: 'e2e', image: SHOW.image, enclosureUrl: 'https://img.e2e.invalid/a.mp3', enclosureType: 'audio/mpeg',
  duration: 600, datePublished: now - 86400 * n, ...extra,
});
// No value block: that is what gives the episode its comment box.
const EPISODES = [
  ep(1, 'Comment here'),
  ep(2, 'A thread', { socialInteract: [{ protocol: 'nostr', uri: `nostr:${nip19.noteEncode(anchor.id)}` }] }),
  ep(3, 'A thread on a reply', { socialInteract: [{ protocol: 'nostr', uri: `nostr:${nip19.noteEncode(anchor2.id)}` }] }),
];
const api = (u) => {
  if (u.pathname === '/api/by-guid') return { podcast: SHOW };
  if (u.pathname === '/api/feed') return { podcast: SHOW, episodes: EPISODES };
  if (u.pathname === '/api/episode-by-guid') return { episode: EPISODES.find((e) => e.guid === u.searchParams.get('episodeguid')) ?? EPISODES[0] };
  if (u.pathname === '/api/value-splits') return { splits: [] };
  if (u.pathname === '/api/live-shows') return { items: [], unverifiedFeeds: 0, truncated: false };
  return null;
};

// ---- the browser --------------------------------------------------------------------
const { page } = await launchChrome({
  name: 'reply-root',
  args: ['--disable-gpu', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'],
});
const { send, js, until } = page;
const errors = [];
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
page.on(async (m) => {
  if (m.method === 'Runtime.exceptionThrown') errors.push((m.params.exceptionDetails?.exception?.description ?? 'exception').slice(0, 300));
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
const PHONE = { width: 390, height: 844, deviceScaleFactor: 2, mobile: true };
await send('Emulation.setDeviceMetricsOverride', PHONE);

await send('Runtime.addBinding', { name: 'bmbSigner' });
page.on(async (m) => {
  if (m.method !== 'Runtime.bindingCalled' || m.params.name !== 'bmbSigner') return;
  const { rid, fn, arg } = JSON.parse(m.params.payload);
  const out = fn === 'getPublicKey' ? viewer.pk : finalizeEvent(arg, viewer.sk);
  await js(`window.__bmbResolve(${JSON.stringify(rid)}, ${JSON.stringify(out)})`).catch(() => {});
});
await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
  ${SEEN_WHATS_NEW}
  const waiting = new Map(); let n = 0;
  window.__bmbResolve = (rid, out) => { waiting.get(rid)?.(out); waiting.delete(rid); };
  const call = (fn, arg) => new Promise((resolve) => { const rid = 'r' + (++n); waiting.set(rid, resolve); window.bmbSigner(JSON.stringify({ rid, fn, arg })); });
  window.nostr = { getPublicKey: () => call('getPublicKey'), signEvent: (e) => call('signEvent', e) };
  // Every relay the page asks for is the one in this process.
  const Real = window.WebSocket;
  function Redirected(url, p) { return p === undefined ? new Real(${JSON.stringify(LIVE)}) : new Real(${JSON.stringify(LIVE)}, p); }
  Redirected.prototype = Real.prototype;
  Object.assign(Redirected, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 });
  window.WebSocket = Redirected;
})();` });

const go = async (path) => {
  await send('Page.navigate', { url: `${APP}${path}` });
  await until('document.readyState === "complete"', 20000);
};
await go('/privacy');
await js(`(() => { localStorage.clear(); for (const [k, v] of Object.entries(${JSON.stringify({
  'bmb:relays': JSON.stringify([LIVE]), 'bmb:npub': viewer.npub, 'bmb:signer': 'nip07', [`bmb:fav_privacy:${viewer.npub}`]: 'off',
})})) localStorage.setItem(k, v); return 1; })()`);

// ---- what a reader does ---------------------------------------------------------------
const card = (id) => `document.querySelector('article[data-note-id="${id}"]')`;
/** The ids of the cards a card is nested under, outermost first, itself last. */
const pathOf = (id) => js(`(() => {
  const out = []; let el = ${card(id)};
  while (el) {
    out.unshift(el.dataset.noteId);
    const box = el.parentElement.parentElement.closest('div[class*="border-l-2"]');
    el = box ? box.parentElement.querySelector(':scope > article[data-note-id]') : null;
  }
  return out;
})()`);
const type = (box, text) => js(`(() => {
  const el = ${box}; el.focus();
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, ${JSON.stringify(text)});
  el.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
/** Runs `press` and returns the one new kind:1 the relay took. */
const published = async (press) => {
  const had = new Set(relay.events.keys());
  await press();
  for (let i = 0; i < 60; i++) {
    const e = [...relay.events.values()].find((x) => x.kind === 1 && !had.has(x.id));
    if (e) return e;
    await wait(150);
  }
  return null;
};
const replyTo = async (parent, text) => {
  await until(`!!${card(parent.id)}?.querySelector('button[aria-label="Reply"]')`, 15000);
  await js(`${card(parent.id)}.querySelector('button[aria-label="Reply"]').click()`);
  const box = `${card(parent.id)}.querySelector('textarea')`;
  await until(`!!${box}`, 8000);
  await type(box, text);
  const post = `[...${card(parent.id)}.querySelectorAll('button')].find((b) => b.textContent.trim() === 'send reply')`;
  await until(`!!${post} && !${post}.disabled`, 8000);
  return published(() => js(`${post}.click()`));
};
/** Waits for an element, and ends the run when it never comes: what follows has nothing to press. */
const need = async (label, expr) => {
  if (t.ok(label, await until(`!!(${expr})`, 15000), 'not on the page after 15 s')) return;
  console.log(await js('document.body.innerText.slice(0, 1500)'));
  await exit(1);
};
/** The thread with `id` in view, at both widths, and the sideways overflow at each. */
const shoot = async (name, id) => {
  if (!process.env.SHOTS) return;
  mkdirSync(process.env.SHOTS, { recursive: true });
  for (const [size, metrics] of [['phone', PHONE], ['desktop', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false }]]) {
    await send('Emulation.setDeviceMetricsOverride', metrics);
    await wait(400);
    await js(`${card(id)}.scrollIntoView({ block: 'center' })`);
    await wait(300);
    const { result: { data } } = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(process.env.SHOTS, `${name}-${size}.png`), Buffer.from(data, 'base64'));
    console.log(`       ${name}-${size}.png: scrollWidth ${await js('document.documentElement.scrollWidth')}, clientWidth ${await js('document.documentElement.clientWidth')}`);
  }
  await send('Emulation.setDeviceMetricsOverride', PHONE);
};
const eTags = (e) => e.tags.filter((x) => x[0] === 'e');
const others = (e) => e.tags.filter((x) => ['p', 'i', 'k'].includes(x[0]));
const dropFeedCache = () => js(`Object.keys(localStorage).filter((k) => /^bmb:(feed|social)/.test(k)).map((k) => (localStorage.removeItem(k), k))`);
const show = (label, e) => console.log(`       ${label}: ${JSON.stringify(eTags(e).map((x) => [x[1].slice(0, 8), x[3]]))}`);

if (part('thread')) {
// ---- 1 -----------------------------------------------------------------------------
const EP1 = `/?podcast=${GUID}&episode=${EPISODES[0].guid}`;
const COMMENT_BOX = `document.querySelector('textarea[placeholder^="comment on this episode"]')`;
const openComments = async () => {
  await go(EP1);
  await until(`!!${COMMENT_BOX} || [...document.querySelectorAll('button')].some((b) => /comment/i.test(b.textContent))`, 20000);
  if (!(await js(`!!${COMMENT_BOX}`))) await js(`[...document.querySelectorAll('button')].find((b) => /comment/i.test(b.textContent)).click()`);
  return until(`!!${COMMENT_BOX}`, 15000);
};
console.log('--- 1. A comment, a reply, a reply to the reply ---');
t.ok('the episode page has the comment box', await openComments());
await type(COMMENT_BOX, 'one: the comment');
const POST = `[...document.querySelectorAll('button')].find((b) => b.textContent.includes('post comment'))`;
await until(`!!${POST} && !${POST}.disabled`, 8000);
const one = await published(() => js(`${POST}.click()`));
const two = one && await replyTo(one, 'two: a reply');
const three = two && await replyTo(two, 'three: a reply to the reply');
if (!t.ok('three notes were signed and sent', one && two && three)) await exit(1);
t.ok('...by the viewer, with good signatures', [one, two, three].every((e) => e.pubkey === viewer.pk && verifyEvent({ ...e })));
show('one', one); show('two', two); show('three', three);
t.equal('the comment is no reply', readNip10(one), { scheme: 'none', root: null, replyTo: null, problems: [] });
t.equal('the reply: the comment is the root, and there is no second `e` tag', [readNip10(two), eTags(two).length],
  [{ scheme: 'marked', root: one.id, replyTo: one.id, problems: [] }, 1]);
t.equal('the reply to the reply: root the comment, reply the reply', readNip10(three), { scheme: 'marked', root: one.id, replyTo: two.id, problems: [] });
const podcast = one.tags.filter((x) => ['i', 'k'].includes(x[0]));
t.equal('the `p` tag names the author of the parent only, and `i`/`k` are the comment\'s', [others(two), others(three)],
  [[['p', viewer.pk], ...podcast], [['p', viewer.pk], ...podcast]]);
t.equal('the text is what was typed', [two.content, three.content], ['two: a reply', 'three: a reply to the reply']);

// ---- 2 -----------------------------------------------------------------------------
console.log('--- 2. The thread on the page ---');
const nested = async () => (await until(`!!${card(three.id)}`, 20000)) && pathOf(three.id);
t.equal('nested 1 > 2 > 3 at once', await nested(), [one.id, two.id, three.id]);
await dropFeedCache();
await openComments();
t.equal('...and after a reload, read from the relay', await nested(), [one.id, two.id, three.id]);
await shoot('thread', two.id);
t.equal('each note shows once', await js(`${JSON.stringify([one.id, two.id, three.id])}.map((id) => document.querySelectorAll('article[data-note-id="' + id + '"]').length)`), [1, 1, 1]);

// ---- 5 -----------------------------------------------------------------------------
console.log('--- 5. The reply is deleted ---');
put(viewer, 0, '', [['e', two.id], ['k', '1']], 5);
await dropFeedCache();
await openComments();
await need('the comment is on the page', card(one.id));
t.ok('it leaves the page, with the reply under it', await until(`!${card(two.id)} && !${card(three.id)}`, 20000));
t.ok('the comment stays', await js(`!!${card(one.id)}`));

}

if (part('old')) {
// ---- 3 -----------------------------------------------------------------------------
console.log('--- 3. Old notes, with a lone `reply` ---');
await go(`/npub/${artist.npub}`);
await need('the old thread shows', card(old2.id));
t.equal('the old thread is nested as it was', await pathOf(old2.id), [oldRoot.id, old1.id, old2.id]);
await shoot('old-notes', old1.id);
const fresh = await replyTo(old2, 'an answer to an old reply');
if (t.ok('the answer was sent', fresh)) {
  show('answer', fresh);
  t.equal('it names the root of the thread, three notes up', readNip10(fresh), { scheme: 'marked', root: oldRoot.id, replyTo: old2.id, problems: [] });
  await dropFeedCache();
  await go(`/npub/${artist.npub}`);
  await need('the answer is on the page after a reload', card(fresh.id));
  t.equal('...and stands under the old reply after a reload', await pathOf(fresh.id), [oldRoot.id, old1.id, old2.id, fresh.id]);
}
await need("the stranger's note shows", card(trap.id));
const safe = await replyTo(trap, 'an answer to the false root');
if (t.ok('the answer to it was sent', safe)) {
  show('answer', safe);
  t.equal('it names the root on the screen, not the one in the note', readNip10(safe), { scheme: 'marked', root: oldRoot.id, replyTo: trap.id, problems: [] });
  await dropFeedCache();
  await go(`/npub/${artist.npub}`);
  await need('it is on the page after a reload', card(safe.id));
  await need('the receipt was read (the note that quotes it shows its amount)', `/5,?000 SATS/i.test(${card(quoter.id)}?.innerText)`);
  t.ok("the stranger's note shows no sats", !(await js(`/SATS|⚡\\s*boost/i.test(${card(trap.id)}.innerText)`)));
  t.ok('the answer shows no sats', !(await js(`/SATS|⚡\\s*boost/i.test(${card(safe.id)}.innerText)`)));
}

}

if (part('episode')) {
// ---- 4 -----------------------------------------------------------------------------
console.log('--- 4. An episode thread of old replies ---');
const DISCUSS = `document.querySelector('button[aria-label="Open episode discussion"]')`;
const openThread = async (episode, last) => {
  await go(`/?podcast=${GUID}&episode=${episode.guid}`);
  await need('the episode page has its actions menu', `document.querySelector('button[aria-label="More actions"]')`);
  await js(`document.querySelector('button[aria-label="More actions"]').click()`);
  await need('the menu has DISCUSS', DISCUSS);
  await js(`${DISCUSS}.click()`);
  await need('the thread shows', card(last.id));
};
await openThread(EPISODES[1], deep);
t.equal('nested as it was', await pathOf(deep.id), [anchor.id, under.id, deep.id]);
t.ok('it counts two comments', await js(`/Episode thread\\s*\\(2\\)/i.test(document.body.innerText)`));
await shoot('episode-thread', under.id);
const inThread = await replyTo(deep, 'an answer in the episode thread');
if (t.ok('the answer was sent', inThread)) {
  show('answer', inThread);
  t.equal('it names the root', readNip10(inThread), { scheme: 'marked', root: anchor.id, replyTo: deep.id, problems: [] });
}
const THREAD_BOX = `document.querySelector('textarea[aria-label="Comment on this episode"]')`;
await js(`document.querySelector('button[title="Comment on this episode"]').click()`);
await need("the thread's own comment box opens", THREAD_BOX);
await type(THREAD_BOX, 'a comment on the thread');
const POST_THREAD = `[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'post comment')`;
await until(`!!${POST_THREAD} && !${POST_THREAD}.disabled`, 8000);
const onThread = await published(() => js(`${POST_THREAD}.click()`));
if (t.ok('the comment was sent', onThread)) {
  t.equal('it names the note that starts the thread, once', [readNip10(onThread), eTags(onThread).length],
    [{ scheme: 'marked', root: anchor.id, replyTo: anchor.id, problems: [] }, 1]);
}
await openThread(EPISODES[2], below2);
t.equal('a thread that opens on a reply: nested', await pathOf(below2.id), [anchor2.id, trap2.id, below2.id]);
for (const [who, parent] of [['the first note', anchor2], ["the stranger's comment", trap2], ['the answer under it', below2]]) {
  const sent = await replyTo(parent, `an answer to ${who}`);
  if (!t.ok(`an answer to ${who} was sent`, sent)) continue;
  show('answer', sent);
  t.equal('...it names that note as `reply`, and no root', eTags(sent).map((x) => [x[1], x[3]]), [[parent.id, 'reply']]);
}
}

t.equal('no page error', errors, []);
console.log(`\n${t.count - t.fails}/${t.count} passed`);
await exit(t.fails ? 1 : 0);
