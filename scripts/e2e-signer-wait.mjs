// `npm run e2e:signerwait`: a press that signs waits for a remote signer that is on its way
// (`lateSigner`, lib/nostr/publish.ts; docs/signers.md, "A press waits for a signer that is on
// its way"). The real app in a real browser, every relay there, and a signer that answers late.
//
// WHY. The app is on the screen long before a remote signer (Clave, Amber as a bunker, Bunker46)
// has answered. A press in that time said "No Nostr signer available" at once, and a press some
// seconds later worked. Measured 2026-12-31: a signer that needs 3 s, LIKE can be pressed after 0.6 s.
//
//   late      LIKE, with a signer that needs 3 s from the page load.
//   comment, reply, repost, follow, zap, favorite, nostrlist, sitelist, clip
//             each press while the signer is away goes through when it comes: one signature.
//   hearts    two hearts in the wait are both in the list.
//   twice     two presses on LIKE are one like, and one reply cannot be sent twice.
//   cancel    CANCEL ends a reply that waits.
//   early     a comment sent while an episode's thread still loads does not replace the older replies.
//   nextepisode
//             the player goes on while a comment waits: it goes out on its own thread, and the next box is left alone.
//   signout   a press that waits ends with a sign-out, and the next account's signer gets nothing of it.
//   gap       the first try to reach the signer failed, and the next one is planned.
//   never     a signer that does not come: the press says so after about 10 s, and signs nothing later.
//   refused   a signer that said no, and
//   none      an account with no signer at all: both say so at once.
//
//   npm run e2e -- only signerwait
//   ONLY=late,twice runs those sections. SHOTS=<dir> writes the pictures of the waiting states.
//
// Every /api/* is answered here, the keys are throwaway, and the wallet pays nobody.
// NOT HERE: a real phone and a real signer app.
import { randomUUID } from 'node:crypto';
import { finalizeEvent, nip19 } from 'nostr-tools';
import { MINI_BAR, PICK_WEBLN, checker, exit, launchChrome, wait } from './cdp.mjs';
import { createRelay } from './local-relay.mjs';
import { TRIGGER, closeHost, item, now, openDevice, person, runWorlds, show, till } from './two-devices.mjs';

const browser = await launchChrome({ name: 'signer-wait', args: ['--disable-gpu'] });
const labelled = (label) => `[...document.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === ${JSON.stringify(label)} && b.getClientRects().length)`;
const worded = (re, root = 'document') => `[...(${root}?.querySelectorAll('button, [role="menuitem"]') ?? [])].find((b) => ${re}.test(b.textContent.trim()) && b.getClientRects().length)`;
const LIKE = `[...document.querySelectorAll('button')].find((b) => /^((Unl|L)ike episode|Waiting for your signer)/.test(b.getAttribute('aria-label') ?? '') && b.getClientRects().length)`;
const HEART = `document.querySelector('[role="menu"] button[aria-label^="Favorite "], [role="menu"] button[aria-label^="Unfavorite "]')`;
const DIALOG = `[...document.querySelectorAll('[role="dialog"]:not([data-fullscreen-player])')].at(-1)`;
const PAY = 'pay.example.test';
const GONE = /No Nostr signer available/;

async function world(section) {
  const lines = [];
  const t = checker((l) => lines.push(l));
  const run = randomUUID().slice(0, 8);
  const SHOW = show(1, 'podcast', 'Waiting Show');
  const EPS = Array.from({ length: 10 }, (_, k) => k).map((k) => ({ ...item(SHOW, k), guid: `wait-${run}-${k}`, title: `Waiting item ${k}`, datePublished: now() - 86_400 * (k + 1) }));
  delete EPS[1].value; // an episode with a payee offers BOOST, and no comment box
  const refs = [['i', `podcast:guid:${SHOW.podcastGuid}`], ['i', `podcast:item:guid:${EPS[0].guid}`], ['k', 'podcast:guid'], ['k', 'podcast:item:guid']];

  const signers = createRelay({ port: 0, log: null });
  let slowReplies = 0; // ms that the relay needs for the answers under a note
  const relay = createRelay({ port: 0, log: null, reqDelay: (filters) => (filters.some((f) => f['#e']) ? slowReplies : 0) });
  const [SIGNERS, RELAY] = await Promise.all([signers, relay].map(async (r) => `ws://127.0.0.1:${await r.ready}`));
  const put = (p, kind, tags, content = '') => { const e = finalizeEvent({ kind, created_at: now() - 100, tags, content }, p.sk); relay.events.set(e.id, e); return e; };
  const out = (p, kind) => [...relay.events.values()].filter((e) => e.pubkey === p.pk && e.kind === kind);

  const me = person(); const author = person(); const payServer = person();
  const names = [put(author, 0, [], JSON.stringify({ name: 'Author', lud16: `author@${PAY}` }))];
  const post = put(author, 1, refs, 'What did you think of it?');
  const [root] = ['The first thread', 'The next thread'].map((words, k) => { // EPS[3] and, after it in the player, EPS[4]
    const e = put(author, 1, [], words); EPS[3 + k].socialInteract = [{ protocol: 'nostr', uri: `nostr:${nip19.noteEncode(e.id)}` }]; return e; });
  const saved = []; // the requests that save a playlist or a clip on the site
  const invoices = [];
  let storeOn = true;
  function answer(path, q, d, request) {
    const of = q.some((v) => v.includes(SHOW.podcastGuid) || v === String(SHOW.id));
    if (path === '/api/nostr/index') {
      const what = new URL(request.url).searchParams.get('path');
      if (what === '/profiles') return { profiles: names };
      if (what.startsWith('/feed/live')) return { streams: [], profiles: [] };
      return { notes: /^\/feed\/(global|podcast|episode)/.test(what) ? [post] : [], replies: [], quoted: [], profiles: names, indexedThrough: 0 };
    }
    if (path === '/api/lnurl') {
      const url = new URL(JSON.parse(request.postData).url);
      if (url.pathname !== '/cb') return { status: 200, text: JSON.stringify({ tag: 'payRequest', callback: `https://${PAY}/cb`, minSendable: 1000, maxSendable: 1e9, commentAllowed: 200, metadata: '[]', allowsNostr: true, nostrPubkey: payServer.pk }) };
      invoices.push(JSON.parse(url.searchParams.get('nostr')));
      return { status: 200, text: JSON.stringify({ pr: `lnbc${Number(url.searchParams.get('amount')) / 100}n1pe2ewait`, routes: [] }) };
    }
    if (request.method === 'POST' && /^\/api\/(community-playlists|clips)$/.test(path)) {
      const token = JSON.parse(Buffer.from((request.headers.Authorization ?? '').replace(/^Nostr /, ''), 'base64').toString() || 'null');
      saved.push({ path, by: token?.pubkey, kind: token?.kind });
      const { draft } = JSON.parse(request.postData);
      return path === '/api/clips'
        ? { id: randomUUID(), url: '/clip/x', clip: { ...draft, id: randomUUID(), createdAt: '2026-12-01T12:00:00Z', updatedAt: '2026-12-01T12:00:00Z', durationSec: 1800, ownerPubkey: me.pk } }
        : { id: randomUUID(), feedUrl: 'https://feeds.example.invalid/p.xml' };
    }
    if (path === '/api/by-guid/batch') return { podcasts: Object.fromEntries((q[0] ?? '').split(',').map((g) => [g, g === SHOW.podcastGuid ? SHOW : null])) };
    if (path === '/api/episode-by-guid/batch') return { episodes: Object.fromEntries(JSON.parse(request.postData).refs.map((r) => [`${r.feedGuid}:${r.itemGuid}`, EPS.find((e) => e.guid === r.itemGuid) ?? null])) };
    const ep = EPS.find((e) => q.includes(e.guid) || q.includes(String(e.id)));
    return {
      '/api/search': { feeds: [SHOW], type: 'all', total: 1 },
      '/api/by-guid': of ? { podcast: SHOW } : null, '/api/feed': of ? { podcast: SHOW, episodes: EPS } : null,
      '/api/episode-by-guid': ep ? { episode: ep } : null, '/api/audio-probe': { status: 206 }, '/api/value-splits': { splits: [] },
      '/api/item-value': { read: true, value: ep?.value ?? null }, '/api/live-shows': { items: [], unverifiedFeeds: 0, truncated: false },
      '/api/clips': { clips: [], items: [], more: false },
      '/api/community-playlists': { playlists: [], configured: storeOn },
    }[path];
  }

  const d = await openDevice(browser, { name: 'phone', width: 390, signerRelay: SIGNERS, relays: [RELAY], answer, source: `
    { const Real = window.WebSocket; window.__dead = localStorage.getItem('e2e:dead') === '1';
      const inside = localStorage.getItem('e2e:inside') === '1'; // an episode's thread and the address of a zap are read from the public relays: here that is the local one
      window.WebSocket = class extends Real { constructor(u, p) { super(window.__dead && String(u).startsWith('${SIGNERS}') ? 'ws://127.0.0.1:9/' : inside && /^wss:/.test(u) ? '${RELAY}' : u, p); } }; }
    ${PICK_WEBLN}
    window.__paid = [];
    window.webln = { enabled: true, enable: async () => {}, getInfo: async () => ({ node: { alias: 'e2e' }, methods: ['getBalance'] }), getBalance: async () => ({ balance: 1000000, currency: 'sats' }),
      sendPayment: async (pr) => { window.__paid.push(pr); return { preimage: '00'.repeat(32) }; } };
    if (localStorage.getItem('e2e:extension')) { window.__extension = []; window.nostr = { getPublicKey: async () => localStorage.getItem('e2e:extension'), signEvent: async (e) => { window.__extension.push(e.kind); throw new Error('e2e: signs nothing'); } }; }` });
  const { js, until, tap } = d;

  /** `come`: the signer is there from then on. Until then it does not answer `connect`. */
  let come; let isThere = false;
  async function signedIn({ kind = 'bunker', extra = {}, wake } = {}) {
    await d.setup(me, { kind, extra: { [`bmb:fav_privacy:${me.npub}`]: 'public', 'bmb:share_nostr': '1', 'bmb:share_nostr_as': 'self', ...extra } });
    isThere = false;
    const gate = new Promise((r) => { come = () => { isThere = true; r(); }; });
    d.s.wake = wake ?? (() => gate);
  }
  const text = (el = 'document.body') => js(`(${el}?.innerText ?? '').replace(/\\s+/g, ' ')`);
  const alarm = () => js(`[...document.querySelectorAll('[role="alert"], .text-red-400')].map((e) => e.innerText.trim()).filter(Boolean)`);
  async function press(el, ms = 20000) {
    const ok = await until(`!!${el} && !${el}.disabled`, ms);
    if (!ok) t.ok('the button of the next step is there', false, `${el.slice(0, 200)} ${(await text()).slice(-400)}`);
    await js(`${el}?.scrollIntoView({ block: 'center' }); 1`); await wait(100); await tap(el);
    return ok;
  }
  const type = async (field, words) => { await js(`(() => { const f = ${field}; f?.focus(); return 1; })()`); await d.send('Input.insertText', { text: words }); await wait(150); };
  const episode = async (k = 0) => { await d.open(`/?podcast=${SHOW.podcastGuid}&episode=${encodeURIComponent(EPS[k].guid)}`); return until(`!!${LIKE} || !!${labelled('More actions')}`, 25000); };
  /** On an episode page LIKE can stand under MORE. */
  const likeTile = async () => { await episode(); if (!(await until(`!!${LIKE}`, 1500))) await press(labelled('More actions')); return until(`!!${LIKE} && !${LIKE}.disabled`, 20000); };
  const CARD = `document.querySelector('[data-note-id="${post.id}"]')`;
  const card = async () => { await d.open('/'); return until(`(${CARD} ? 0 : scrollBy(0, 900), !!${CARD})`, 25000); };

  const PLAYER_SEL = '[data-fullscreen-player]'; const PLAYER = `document.querySelector('${PLAYER_SEL}')`;
  const BOX = `[...document.querySelectorAll('textarea[aria-label="Comment on this episode"]')].find((x) => x.getClientRects().length)`;
  /** EPS[3] in the full player, with EPS[4] after it in Up Next, and a comment sent on its thread. */
  async function thread(words) {
    await signedIn({ extra: { 'e2e:inside': '1', [`bmb:listen_queue:${me.npub}`]: JSON.stringify([3, 4].map((k) => ({ podcast: SHOW, episode: EPS[k] }))) } }); await episode(3); await press(worded('/^▶ (PLAY|RESUME)/'));
    await until(`document.querySelector('audio')?.currentTime > 0.5`, 15000);
    await press(`document.querySelector('${MINI_BAR} button[aria-label^="Open fullscreen player"]')`);
    const there = await until(`document.body.innerText.includes('The first thread') && !!${labelled('Comment')}`, 15000);
    t.ok('the thread is there', there, (await text()).slice(-500));
    if (!there) throw new Error('no thread to comment on');
    await press(labelled('Comment')); await until(`!!${BOX}`, 5000); await type(BOX, words); await press(worded('/^post comment$/i', PLAYER));
  }

  /** The press went out while the signer was away; it comes 1.5 s later, and one signature follows. */
  async function comes(what, kind, done) {
    await wait(1500);
    t.equal(`${what}: while the signer is away nothing says that it failed`, [isThere, await alarm()], [false, []]);
    await d.shot(section);
    come();
    t.ok('...and when it comes the press goes through', await till(done, 15000), `${JSON.stringify(await alarm())} ${(await text()).slice(0, 500)}`);
    await wait(700);
    t.equal('...with one signature', d.s.kinds.filter((k) => k === kind).length, 1);
  }

  const sections = {
    async late() {
      let there = 0;
      await signedIn({ wake: async () => { await wait(3000); there = Date.now(); isThere = true; } });
      t.ok('LIKE can be pressed', await likeTile());
      const at = Date.now();
      t.ok('...before the signer is there', !isThere);
      await tap(LIKE);
      t.ok('the like goes out', await till(() => out(me, 17).length === 1, 15000), await js(`${LIKE}?.parentElement.innerText`));
      t.ok('...after the signer came', there > at, `${there - at} ms`);
      t.ok('...and the tile shows it', await until(`${LIKE}?.getAttribute('aria-pressed') === 'true'`, 8000));
      t.equal('...with one signature and no failure', [d.s.kinds, await alarm()], [[17], []]);
    },
    async comment() {
      await signedIn(); await episode(1);
      const box = `[...document.querySelectorAll('textarea')].find((x) => /comment on this episode/.test(x.placeholder))`;
      await until(`(${box} ? 0 : scrollBy(0, 700), !!${box})`, 20000);
      await type(box, 'I liked it a lot'); await press(worded('/post comment/i'));
      await comes('a comment', 1, () => out(me, 1).length === 1);
    },
    async reply() {
      await signedIn(); t.ok('the note is there', await card(), await text());
      await press(`${CARD}.querySelector('button[aria-label="Reply"]')`); await until(`!!${CARD}.querySelector('textarea')`, 8000);
      await type(`${CARD}.querySelector('textarea')`, 'So did I'); await press(worded('/^send reply$/i', CARD));
      await comes('a reply', 1, () => out(me, 1).length === 1);
    },
    async repost() {
      await signedIn(); await card(); await press(`${CARD}.querySelector('button[aria-label="Repost"]')`);
      await comes('a repost', 6, () => out(me, 6).length === 1);
    },
    async follow() {
      put(me, 3, [['p', payServer.pk]]);
      await signedIn(); await card(); await press(`${CARD}.querySelector('.npub-follow-btn')`);
      await comes('a follow', 3, () => out(me, 3).some((e) => e.tags.length === 2 && e.tags.some((x) => x[1] === author.pk)));
    },
    async zap() {
      await signedIn({ extra: { 'e2e:inside': '1' } }); await card(); await press(`${CARD}.querySelector('button[aria-label="Zap"]')`);
      await wait(900); await press(worded('/^Send \\d+ sats$/', DIALOG));
      await comes('a zap', 9734, () => js(`window.__paid.length === 1`));
      t.equal('...one invoice, signed by the person, and one payment', [invoices.map((e) => e.pubkey), await js('window.__paid.length')], [[me.pk], 1]);
    },
    async favorite() {
      put(me, 10333, [['i', 'podcast:guid:bada5400-0000-4000-8000-000000000009'], ['k', 'podcast:guid']]);
      await signedIn(); await d.open(`/?podcast=${SHOW.podcastGuid}`);
      await press(labelled(`More for this show`)); await until(`!!${HEART}`, 5000); await press(HEART);
      await comes('a favorite', 10333, () => out(me, 10333).some((e) => e.tags.some((x) => x[1] === `podcast:guid:${SHOW.podcastGuid}`)));
    },
    /** The list is read before the wait: the second heart must not go out over the first one. */
    async hearts() {
      put(me, 10333, [['i', 'podcast:guid:bada5400-0000-4000-8000-000000000009'], ['k', 'podcast:guid']]);
      await signedIn(); await d.open(`/?podcast=${SHOW.podcastGuid}`);
      for (const [menu, gap] of [['More for this show', 2500], [`More actions for ${EPS[0].title}`, 1500]]) { // the first save waits by then
        await press(labelled(menu)); await until(`!!${HEART}`, 5000); await press(HEART); await wait(gap);
      }
      come();
      const list = () => out(me, 10333).sort((a, b) => b.created_at - a.created_at)[0].tags.filter((x) => x[0] === 'i').map((x) => x.slice(1).join(' '));
      const want = ['podcast:guid:bada5400-0000-4000-8000-000000000009', `podcast:guid:${SHOW.podcastGuid}`, `podcast:guid:${SHOW.podcastGuid} podcast:item:guid:${EPS[0].guid}`]; // an episode names its show first
      t.ok('two hearts in the wait: the newest list has both, and the old one', await till(() => list().length === 3 && want.every((g) => list().includes(g)), 20000), JSON.stringify(list()));
      await wait(2500);
      t.ok('...and it stays so', want.every((g) => list().includes(g)), JSON.stringify(list()));
      t.ok('...with one signature a press at most', d.s.kinds.filter((k) => k === 10333).length <= 2, JSON.stringify(d.s.kinds));
    },
    async list(on) {
      storeOn = on;
      const draft = { draft: { title: `Waiting mix ${run}`, description: '', ownerName: 'Maker', artUrl: '', songs: EPS.map((e) => ({ feedGuid: SHOW.podcastGuid, itemGuid: e.guid })) }, editingId: null, expectedUpdatedAt: null, labels: Object.fromEntries(EPS.map((e) => [e.guid, { title: e.title }])), createdAt: Date.now() };
      await signedIn({ extra: { [`bmb:playlist_draft:${me.npub}`]: JSON.stringify(draft) } }); await d.open('/playlists/make');
      await wait(800); t.ok('the playlist is complete', await js(`!!document.querySelector('[data-publish]') && !document.querySelector('[data-testid="why-blocked"]')`), (await text()).slice(-600));
      await press(`document.querySelector('[data-publish]')`);
    },
    async nostrlist() { await sections.list(false); await comes('a playlist on Nostr', 32333, () => out(me, 32333).length === 1); },
    async sitelist() {
      await sections.list(true); await comes('a playlist on this site', 27235, () => saved.length === 1);
      t.equal('...signed by the person', saved, [{ path: '/api/community-playlists', by: me.pk, kind: 27235 }]);
    },
    async clip() {
      await signedIn(); await episode(); await press(worded('/^▶ (PLAY|RESUME)/'));
      await until(`document.querySelector('audio')?.currentTime > 0.5`, 15000);
      await press(`document.querySelector('${MINI_BAR} button[aria-label^="Open fullscreen player"]')`); await wait(800);
      await press(labelled('More actions for this episode')); await press(`document.querySelector('[data-clip-tile]')`);
      await until(`!!document.querySelector('[data-clip-title]')`, 8000); await type(`document.querySelector('[data-clip-title]')`, 'A good part');
      await press(`document.querySelector('[data-clip-save]')`);
      await comes('a clip', 27235, () => saved.length === 1);
      t.equal('...signed by the person', saved, [{ path: '/api/clips', by: me.pk, kind: 27235 }]);
    },
    async twice() {
      await signedIn(); await likeTile(); await tap(LIKE); await tap(LIKE);
      await comes('two presses on LIKE', 17, () => out(me, 17).length === 1);
      await signedIn(); await card();
      const REPLY = `${CARD}.querySelector('button[aria-label="Reply"]')`;
      await press(REPLY); await until(`!!${CARD}.querySelector('textarea')`, 8000);
      await type(`${CARD}.querySelector('textarea')`, 'Only once'); await press(worded('/^send reply$/i', CARD));
      // REPLY closed the box and opened it again, with the words still in it and SEND on.
      for (let i = 0; i < 2; i += 1) { await wait(300); await tap(REPLY); }
      await wait(300);
      const again = await js(`(() => { const b = ${worded('/^send reply$/i', CARD)}; const on = !!b && !b.disabled; if (on) b.click(); return on; })()`);
      t.equal('a reply that waits cannot be sent a second time', again, false);
      await comes('that reply', 1, () => out(me, 1).length === 1);
    },
    async cancel() {
      await signedIn(); await card();
      await press(`${CARD}.querySelector('button[aria-label="Reply"]')`); await until(`!!${CARD}.querySelector('textarea')`, 8000);
      await type(`${CARD}.querySelector('textarea')`, 'No, wait'); await press(worded('/^send reply$/i', CARD)); await wait(800);
      await press(worded('/^cancel$/i', CARD)); await wait(300); come(); await wait(4000);
      t.equal('CANCEL ends a reply that waits: nothing is signed', [d.s.kinds, out(me, 1).length], [[], 0]);
    },
    /** An episode's own thread. The list on screen at the press is not the list when the signer comes. */
    async early() {
      put(payServer, 1, [['e', root.id, '', 'root'], ['p', author.pk]], 'I was here before you');
      slowReplies = 2500;
      await thread('Me too');
      const old = () => js(`document.body.innerText.includes('I was here before you')`);
      t.equal('the press came before the older replies', await old(), false);
      t.ok('the older reply comes in the wait', await until(`document.body.innerText.includes('I was here before you')`, 8000));
      await comes('a comment on a thread that still loads', 1, () => out(me, 1).length === 1);
      t.equal('...and both are on screen', [await until(`document.body.innerText.includes('Me too')`, 5000), await old()], [true, true]);
      t.equal('...and kept', await js(`['I was here before you', 'Me too'].map((w) => Object.keys(localStorage).some((k) => k.startsWith('bmb:social:') && localStorage.getItem(k).includes(w)))`), [true, true]);
    },
    /** The player goes on to the next episode, whose thread has the same box. */
    async nextepisode() {
      await thread('For the first one');
      await press(`[...document.querySelectorAll('${PLAYER_SEL} button')].find((b) => /^Next /.test(b.getAttribute('aria-label') ?? '') && b.getClientRects().length)`);
      t.ok('the next thread is there', await until(`document.body.innerText.includes('The next thread')`, 15000), (await text()).slice(-500));
      await press(labelled('Comment')); await until(`!!${BOX}`, 5000); await press(worded('/^cancel$/i', PLAYER));
      await press(labelled('Comment')); await until(`!!${BOX}`, 5000); await type(BOX, 'For the next one');
      await comes('a comment, and CANCEL in the box of the next episode', 1, () => out(me, 1).length === 1);
      t.equal('...it is on the thread that it was written for', out(me, 1).map((e) => [e.content, e.tags.find((x) => x[0] === 'e')?.[1]]), [['For the first one', root.id]]);
      t.equal('...the next thread does not show it, and keeps the new words', [await js(`document.body.innerText.includes('For the first one')`), await js(`${BOX}?.value`)], [false, 'For the next one']);
    },
    async signout() {
      const next = person();
      await signedIn({ extra: { 'e2e:extension': next.pk } }); await likeTile(); await tap(LIKE); await wait(500);
      const from = Date.now();
      await press(TRIGGER); await press(worded('/^sign out$/i', `document.querySelector('[role="menu"]')`));
      t.ok('the sign-out goes at once', await until(`localStorage.getItem('bmb:npub') === null`, 4000), await text(DIALOG));
      await press(`[...document.querySelectorAll('button[aria-haspopup="menu"]')].find((b) => /sign in/i.test((b.textContent || '') + (b.getAttribute('aria-label') ?? '')))`);
      await press(worded('/Sign in with Nostr/')); await press(worded('/Browser Extension/'));
      t.ok('another account signs in, while the press would still wait', await until(`localStorage.getItem('bmb:npub') === '${next.npub}'`, 8000) && Date.now() - from < 9000, `${Date.now() - from} ms`);
      come(); await wait(4000);
      t.equal('neither signer is asked for the like', [d.s.kinds, await js(`window.__extension.filter((k) => k === 17)`), [...relay.events.values()].filter((e) => e.kind === 17).length], [[], [], 0]);
    },
    async gap() {
      await signedIn({ extra: { 'e2e:dead': '1' } }); come(); await likeTile();
      t.equal('the signer could not be reached at first', await js('window.__dead'), true);
      await tap(LIKE); await wait(300); await js('window.__dead = false; 1');
      t.ok('a press between two tries waits for the next one', await till(() => out(me, 17).length === 1, 15000), `${JSON.stringify(await alarm())}`);
      t.equal('...with one signature', d.s.kinds, [17]);
    },
    async never() {
      await signedIn(); await likeTile(); const at = Date.now(); await tap(LIKE);
      t.ok('the tile says WAITING', await until(`/WAITING/.test(${LIKE}?.textContent)`, 8000), await text(LIKE));
      t.ok('the notice at the top says that a press waits, not that it fails', await until(`/Reconnecting to your signer[\\s\\S]*waits a few seconds for it/.test(document.body.innerText)`, 8000), (await text()).slice(0, 300));
      await d.shot('waiting');
      t.ok('a signer that does not come: the press says so', await till(async () => (await alarm()).some((l) => GONE.test(l)), 15000), JSON.stringify(await alarm()));
      const took = Date.now() - at;
      t.ok('...after about 10 s', took > 9000 && took < 13000, `${took} ms`);
      come(); await wait(3000);
      t.equal('...and signs nothing by itself when the signer comes later', d.s.kinds, []);
      await tap(LIKE);
      t.ok('RETRY then works', await till(() => out(me, 17).length === 1, 10000), await text(LIKE));
    },
    async refused() {
      await signedIn({ wake: async () => {} }); d.s.refuse = 'Client not paired - send connect with valid bunker secret first';
      await likeTile(); await wait(2500); const at = Date.now(); await tap(LIKE);
      t.ok('a signer that said no: the press says so at once', await till(async () => (await alarm()).some((l) => GONE.test(l)), 15000) && Date.now() - at < 2000, `${Date.now() - at} ms ${JSON.stringify(await alarm())}`);
    },
    async none() {
      await signedIn({ kind: 'nip07' }); await likeTile(); const at = Date.now(); await tap(LIKE);
      t.ok('no signer at all: the press says so at once', await till(async () => (await alarm()).some((l) => GONE.test(l)), 15000) && Date.now() - at < 2000, `${Date.now() - at} ms ${JSON.stringify(await alarm())}`);
    },
  };

  const from = Date.now();
  lines.push(`\n${section}`);
  const late = new Promise((_, no) => { setTimeout(() => no(new Error(`${section} took more than 120 s`)), 120_000).unref(); });
  try { await Promise.race([sections[section](), late]); } catch (e) { t.ok(`${section} ran to its end`, false, e.stack?.slice(0, 600)); }
  t.equal('no error in the page', d.errors, []);
  for (const r of [signers, relay]) r.kill();
  await d.close()?.catch?.(() => {});
  console.log(`${lines.join('\n')}\n   ${Math.round((Date.now() - from) / 1000)} s`);
  return t.fails;
}

const fails = await runWorlds(['never', 'late', 'comment', 'reply', 'repost', 'follow', 'zap', 'favorite', 'hearts', 'nostrlist', 'sitelist', 'clip', 'twice', 'cancel', 'early', 'nextepisode', 'signout', 'gap', 'refused', 'none'], world);
console.log(fails ? `\n${fails} signer-wait check(s) FAILED.` : '\nAll signer-wait checks passed.');
closeHost();
await exit(fails ? 1 : 0);
