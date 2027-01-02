// THE OUTAGE: Primal, Damus, nos.lol and Fountain are all down, and the app's own relay is up
// (`OWN_RELAY`, lib/beta.ts; docs/nostr.md, "The app's own relay"). The real app in a real browser,
// through each thing that a person does: all of it on alpha, and on the main site what that one has.
//
//   npm run e2e -- only outage
//   ONLY=boost,first runs those sections; SHOTS=<dir> also writes the pictures.
//   SETTINGS_SITE= (empty) for a build whose settings have no note of their own; default `alpha`.
//   BIG=silent: the big relays open a socket and never answer. Without it they refuse the connection.
//   OWN=gone: the app's own relay is down too, which is what a build without it has. Then each
//   section but `play` MUST fail: this is how the script shows that it tests something.
//   OWN_RELAY_URL=ws://127.0.0.1:4071 (or :4072): the real relay, with its rules (docs/testing.md).
//
//   play     a guest searches, opens a show and plays it.
//   boost    a boost is paid and its note counts as posted; the home, the show and the episode page
//            of somebody else show it, also after a reload. What other apps sent comes from the
//            read index alone, and so do the names and pictures.
//   answer   a reply and a like from one person reach the other.
//   lists    favorites and settings: one device saves, the other one shows it.
//   first    the first favorite of a new person stays on the device with no error, and goes out by
//            itself when the big relays are back.
//   marks    bookmarks and the queue of one person, on two devices.
//   place    the place in an episode, on two devices.
//   playlist one browser publishes a playlist, another one plays it.
//   clip     one browser sends a clip again, another one sees that it is up to date.
//   signin   a person signs in with a browser extension, and gets their name, picture and favorites.
//
// NOT HERE: the video of a clip and its upload (e2e:clipnostr), records of streamed sats, and each
// rule of what goes where when a relay is behind or late (e2e:ownrelay, e2e:ownlists, e2e:ownposts).
//
// NOTHING LEAVES THE MACHINE: each public address of the page becomes a socket to 127.0.0.1, every
// /api/* is answered here, the keys are throwaway and the wallet pays nobody.
import { register } from 'node:module';
import { createHash, randomUUID } from 'node:crypto';
import { WebSocketServer } from 'ws';
import { finalizeEvent, nip19, nip44 } from 'nostr-tools';
import { PICK_WEBLN, checker, exit, launchChrome } from './cdp.mjs';
import { createRelay } from './local-relay.mjs';
import { AU, TRIGGER, closeHost, item, openDevice, own, payee, person, runWorlds, show, worldTime } from './two-devices.mjs';
import { goSettings } from './settings-nav.mjs';

register('./e2e-resolve-hook.mjs', import.meta.url);
const { summaryReceiptTemplate } = await import('../lib/nostr/zap-request.ts');
const { BRAND } = await import('../lib/brand.ts');

const print = (l) => console.log(l);
const BIG = process.env.BIG ?? 'gone';
const DEAD = 'ws://127.0.0.1:9/';
/** The name of the settings note of this build (`SETTINGS_SITE`, lib/beta.ts), or '' for none. */
const SETTINGS = process.env.SETTINGS_SITE ?? 'alpha';
/** A save reads first, and each read of relays that say nothing takes its full 8 s. */
const LONG = BIG === 'silent' ? 60_000 : 25_000;
const REAL = process.env.OWN_RELAY_URL;
const SITE = nip19.decode(BRAND.siteNpub).data;
/** The one key that a local copy of the real relay takes receipts from. */
const siteSk = new Uint8Array(createHash('sha256').update('boostmebitch own-relay test site key').digest());
const CLIENT = ['client', BRAND.wireName];

/** Opens each socket and never says a word. */
const mute = new WebSocketServer({ port: 0, host: '127.0.0.1' });
await new Promise((r) => mute.on('listening', r));
const SILENT = `ws://127.0.0.1:${mute.address().port}`;

const browser = await launchChrome({ name: 'outage', args: ['--disable-gpu'], autoplay: true, clock: true });
const DIALOG = `[...document.querySelectorAll('[role="dialog"]:not([data-fullscreen-player])')].at(-1)`;
const labelled = (label) => `[...document.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === ${JSON.stringify(label)} && b.getClientRects().length)`;
const HEART = `document.querySelector('[role="menu"] button[aria-label^="Favorite "], [role="menu"] button[aria-label^="Unfavorite "]')`;
const worded = (re) => `[...document.querySelectorAll('button')].find((b) => ${re}.test(b.textContent.trim()) && b.getClientRects().length)`;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const tag = (e, n) => e?.tags.find((x) => x[0] === n)?.[1];

async function world(section) {
  // Real time, but for the silent relays, whose waits are long. Chrome holds each new socket of a tab
  // back by up to 5 s when many of its sockets failed (`openOwnFirst`, pool.ts), and it does so in
  // its own time: with a faster clock in the page, that is a relay that never opens. The place in an
  // episode needs real listening too.
  const time = section === 'place' || REAL || BIG === 'gone' ? undefined : worldTime();
  const { wait, till, now } = time ?? await import('./two-devices.mjs').then((m) => ({ now: m.now, till: m.till, wait: (ms) => new Promise((r) => setTimeout(r, ms)) }));
  const lines = [];
  const t = checker((l) => lines.push(l));
  const console = { log: (l) => lines.push(l) };

  // Items of this world alone: the real relay keeps what an earlier run sent.
  const run = randomUUID().slice(0, 8);
  const SHOW = show(1, 'podcast', 'Outage Show');
  const EPS = Array.from({ length: 10 }, (_, k) => k).map((k) => ({ ...item(SHOW, k), guid: `outage-${run}-${k}`, title: `Outage item ${k}`, datePublished: now() - 86_400 * (k + 1) }));
  const CLIP = { id: randomUUID(), createdAt: '2026-12-01T12:00:00Z', updatedAt: '2026-12-01T12:00:00Z', feedGuid: SHOW.podcastGuid, itemGuid: EPS[0].guid, enclosureUrl: 'https://example.com/a.mp3', durationSec: 1800, startSec: 10, endSec: 40, title: 'A good part', visibility: 'public', ownerName: 'Tester', snapshot: { showTitle: SHOW.title, episodeTitle: EPS[0].title, artUrl: null } };
  const refs = (k) => [['i', `podcast:guid:${SHOW.podcastGuid}`], ['i', `podcast:item:guid:${EPS[k].guid}`], ['k', 'podcast:guid'], ['k', 'podcast:item:guid']];

  // ---- the relays: the signers' own, the app's own, and the big ones for when they are back ----
  const signers = createRelay({ port: 0, log: null });
  const mine = createRelay({
    port: 0, log: null,
    // The rule that the order of a boost is for. The other rules: OWN_RELAY_URL.
    refuse: (e) => {
      if (e.kind !== 1 || !e.tags.some((x) => x[0] === 't' && x[1] === 'boostagram')) return null;
      const quoted = e.tags.filter((x) => x[0] === 'q').map((x) => mine.events.get(x[1]));
      return quoted.some((r) => r?.kind === 9735 && tag(r, 'P') === e.pubkey) ? null : 'blocked: a boost note needs its own receipt';
    },
  });
  const back = createRelay({ port: 0, log: null });
  const [SIGNERS, MINE, BACK] = await Promise.all([signers, mine, back].map(async (r) => `ws://127.0.0.1:${await r.ready}`));
  const OWN_AT = REAL ?? MINE;
  /** One question or one event, as any client of that relay: the same words for the real one. */
  const talk = (url, first, take) => new Promise((resolve, no) => {
    const ws = new WebSocket(url); const got = [];
    const late = setTimeout(() => no(new Error(`${url} did not answer ${JSON.stringify(first).slice(0, 80)}`)), 8000);
    ws.onopen = () => ws.send(JSON.stringify(first));
    ws.onmessage = (m) => { const msg = JSON.parse(m.data); if (msg[0] === 'EVENT') got.push(msg[2]); const v = take(msg, got); if (v !== undefined) { clearTimeout(late); ws.close(); resolve(v); } };
    ws.onerror = () => { clearTimeout(late); no(new Error(`no ${url}`)); };
  });
  const ask = (url, filter) => talk(url, ['REQ', 'a', filter], (m, got) => (m[0] === 'EOSE' ? got : undefined));
  const there = (filter) => ask(OWN_AT, filter);
  const put = async (e) => { const [ok, why] = await talk(OWN_AT, ['EVENT', e], (m) => (m[0] === 'OK' ? [m[2], m[3]] : undefined)); if (!ok) throw new Error(`the own relay refused kind ${e.kind}: ${why}`); return e; };
  const sign = (p, kind, tags, content = '', at = now() - 100) => finalizeEvent({ kind, created_at: at, tags, content }, p.sk);
  const sealed = (p, v) => nip44.v2.encrypt(JSON.stringify(v), own(p));

  // ---- the read index: what other apps sent, and the names ----
  const index = { on: true, notes: [], profiles: new Map() };
  const named = (p, name) => { index.profiles.set(p.pk, sign(p, 0, [], JSON.stringify({ name, picture: `https://example.com/${name}.png` }))); return p; };
  const nobody = { notes: [], replies: [], quoted: [], profiles: [], indexedThrough: 0 };
  function answer(path, q, d, request) {
    const of = q.some((v) => v.includes(SHOW.podcastGuid) || v === String(SHOW.id));
    if (path === '/api/nostr/index') {
      const [what, keys] = [new URL(request.url).searchParams.get('path'), new URL(request.url).searchParams.get('pubkeys')];
      if (!index.on) return 503;
      if (what === '/profiles') return { profiles: (keys ?? '').split(',').map((k) => index.profiles.get(k)).filter(Boolean) };
      if (what.startsWith('/feed/live')) return { streams: [], profiles: [] };
      if (/^\/feed\/(global|podcast|episode)/.test(what)) return { ...nobody, notes: index.notes, profiles: index.notes.map((e) => index.profiles.get(e.pubkey)).filter(Boolean) };
      return nobody;
    }
    if (path === '/api/nostr/zap-receipt-sign') return { event: finalizeEvent(summaryReceiptTemplate(JSON.parse(request.postData).request, SITE, now()), siteSk) };
    if (path === '/api/clips') return { clips: q.length && d.p ? [{ ...CLIP, ownerPubkey: d.p.pk }] : [], items: [], more: false };
    if (path === `/api/clips/${CLIP.id}`) return { clip: { ...CLIP, ownerPubkey: d.p?.pk ?? '' } };
    if (path === '/api/by-guid/batch') return { podcasts: Object.fromEntries((q[0] ?? '').split(',').map((g) => [g, g === SHOW.podcastGuid ? SHOW : null])) };
    if (path === '/api/episode-by-guid/batch') return { episodes: Object.fromEntries(JSON.parse(request.postData).refs.map((r) => [`${r.feedGuid}:${r.itemGuid}`, EPS.find((e) => e.guid === r.itemGuid) ?? null])) };
    const ep = EPS.find((e) => q.includes(e.guid) || q.includes(String(e.id)));
    return {
      '/api/search': { feeds: [SHOW], type: 'all', total: 1 },
      '/api/by-guid': of ? { podcast: SHOW } : null, '/api/feed': of ? { podcast: SHOW, episodes: EPS } : null,
      '/api/episode-by-guid': ep ? { episode: ep } : null, '/api/audio-probe': { status: 206 }, '/api/value-splits': { splits: [] },
      '/api/item-value': { read: true, value: ep?.value ?? null }, '/api/live-shows': { items: [], unverifiedFeeds: 0, truncated: false }, 
      // This site keeps none itself, so PUBLISH is for Nostr.
      '/api/community-playlists': { playlists: [], configured: false },
    }[path];
  }

  async function device(name, width) {
    const d = await openDevice(browser, { name, width, ...(time ? { time } : {}), signerRelay: SIGNERS, answer, source: `
      { const Real = window.WebSocket; window.__asked = [];
        const at = (u) => { if (!/^wss:/i.test(u)) return u; window.__asked.push(u);
          if (/^wss:\\/\\/relay\\.boostmebitch\\.com(:443)?\\/?$/i.test(u)) return ${JSON.stringify(process.env.OWN === 'gone' ? DEAD : OWN_AT)};
          return { up: '${BACK}', silent: '${SILENT}' }[localStorage.getItem('e2e:big')] ?? '${DEAD}'; };
        window.__open = new Set();
        window.WebSocket = class extends Real { constructor(u, p) { super(at(String(u)), p); window.__open.add(this); } }; }
      ${PICK_WEBLN}
      window.webln = { enabled: true, enable: async () => {}, getInfo: async () => ({ node: { alias: 'e2e', pubkey: '${payee(99)}' }, methods: ['keysend', 'getBalance'] }), getBalance: async () => ({ balance: 1000000, currency: 'sats' }),
        sendPayment: async () => { throw new Error('e2e: pays nobody'); }, keysend: async (a) => { window.__leg(JSON.stringify({ to: a.destination, sats: Number(a.amount) })); return { preimage: '00'.repeat(32) }; } };
      if (localStorage.getItem('e2e:extension')) { window.__said = {}; let n = 0; const ask = (op, ...a) => new Promise((r) => { n += 1; window.__said[n] = r; window.__ask(JSON.stringify({ id: n, op, a })); });
        window.nostr = { getPublicKey: () => ask('pk'), signEvent: (e) => ask('sign', e), nip44: { encrypt: (p, t) => ask('enc', p, t), decrypt: (p, t) => ask('dec', p, t) } }; }` });
    const { js, until, tap, setup, open } = d;
    Object.assign(d, { legs: [], who: null });
    for (const n of ['__leg', '__ask']) await d.send('Runtime.addBinding', { name: n });
    d.on(async (m) => {
      if (m.method !== 'Runtime.bindingCalled') return;
      if (m.params.name === '__leg') d.legs.push(JSON.parse(m.params.payload));
      if (m.params.name !== '__ask') return;
      const { id, op, a } = JSON.parse(m.params.payload); const { who } = d;
      const v = { pk: () => who.pk, sign: () => finalizeEvent(a[0], who.sk), enc: () => nip44.v2.encrypt(a[1], own(who)), dec: () => nip44.v2.decrypt(a[1], own(who)) }[op]();
      await js(`window.__said[${id}](${JSON.stringify(v)}); 1`);
    });
    // Chrome holds back the socket of a remote signer too. A press does not look for it first: the app
    // waits for a signer that is on its way (e2e:signerwait), and this test must stay green with that alone.
    const press = async (el) => { const ok = await until(`!!${el} && !${el}.disabled`, 15000); await js(`${el}?.scrollIntoView({ block: 'center' }); 1`); await wait(100); await tap(el); return ok; };
    const start = { 'bmb:relays': undefined, 'e2e:big': BIG, 'bmb:share_nostr': '1', 'bmb:share_nostr_as': 'self' };
    return Object.assign(d, {
      press,
      /** `p` is signed in here, with what the app stored on an earlier day in `extra`. */
      as: (p, extra = {}) => setup(p, { extra: { ...start, [`bmb:fav_privacy:${p.npub}`]: 'public', ...extra } }),
      /** The same with a browser extension, which is there at once: "My clips" asks the signer on its own. */
      async extension(p, extra = {}) { d.who = p; await setup(p, { kind: 'nip07', extra: { ...start, 'e2e:extension': '1', [`bmb:fav_privacy:${p.npub}`]: 'public', ...extra } }); },
      /** Nobody is signed in. */
      async guest(extra = {}) { await d.as(person(), extra); d.p = null; await js(`['bmb:npub', 'bmb:signer', 'bmb:bunker'].forEach((k) => localStorage.removeItem(k)); 1`); },
      /** A relay that comes back has closed the sockets that it did not answer on. */
      big: (how) => js(`localStorage.setItem('e2e:big', '${how}'); window.__open.forEach((s) => { if (s.url.startsWith('${SILENT}')) s.close(); }); 1`),
      show: async () => { await open(`/?podcast=${SHOW.podcastGuid}`); return until(`!!${labelled(`Boost this episode: ${EPS[0].title}`)} || document.body.innerText.includes('${EPS[3].title}')`, 20000); },
      episode: async (k) => { await open(`/?podcast=${SHOW.podcastGuid}&episode=${encodeURIComponent(EPS[k].guid)}`); return until(`document.body.innerText.includes('${EPS[k].title}')`, 20000); },
      type: async (field, text) => { await js(`(() => { const f = ${field}; f.focus(); f.select?.(); return 1; })()`); await d.send('Input.insertText', { text }); },
      note: (id) => `document.querySelector('[data-note-id="${id}"]')`,
      /** The notes under a long list load when they come near the screen (`<DeferredOnScroll>`). */
      sees: (id, ms = 25000) => until(`(scrollBy(0, 900), !!document.querySelector('[data-note-id="${id}"]'))`, ms),
      text: (el = 'document.body') => js(`(${el}?.innerText ?? '').replace(/\\s+/g, ' ')`),
      /** On an episode page LIKE can stand under MORE. */
      likes: async (LIKE) => { if (!(await until(`!!${LIKE}`, 1500))) { await press(labelled('More actions')); await until(`!!${LIKE}`, 5000); } },
      /** The heart of a show or an episode, in its ⋯: 'on', 'off' or null. The menu stays open. */
      async heart(title) {
        if (!(await js(`!!${HEART}`))) await press(labelled(title === SHOW.title ? 'More for this show' : `More actions for ${title}`));
        if (!(await until(`!!${HEART}`, 5000))) return null;
        return (await js(`${HEART}.getAttribute('aria-label')`)).startsWith('U') ? 'on' : 'off';
      },
      /** A press on it, which closes the menu, and then a look. */
      async favorite(title) { if ((await d.heart(title)) === 'off') await press(HEART); await until(`!document.querySelector('[role="menu"]')`, 5000); return till(async () => (await d.heart(title)) === 'on', 8000); },
      /** The page says that something is wrong. */
      alarm: () => js(`[...document.querySelectorAll('[role="alert"], [data-favorites-sync-notice]')].map((e) => e.innerText.trim()).filter(Boolean)`),
      said: async () => `${name}: ${(await d.text()).slice(0, 700)}`,
    });
  }
  const phone = await device('phone', 390);
  const mac = await device('mac', 1280);

  const sections = {
    async play() {
      console.log('\nplay: a guest searches, opens the show and plays it');
      await phone.guest(); await phone.open('/');
      const INPUT = `document.querySelector('input.input[enterkeyhint="search"]')`;
      if (!(await phone.until(`!!${INPUT}`, 5000))) await phone.press(`document.querySelector('[aria-label="Search"], [data-tab="search"]')`);
      await phone.until(`!!${INPUT}`, 10000); await phone.type(INPUT, 'Outage');
      const hit = `[...document.querySelectorAll('a, button')].find((x) => x.textContent.includes('${SHOW.title}') && x.getClientRects().length)`;
      t.ok('the search finds the show', await phone.until(`!!${hit}`, 15000), await phone.said());
      await phone.press(hit);
      t.ok('the show opens', await phone.until(`document.body.innerText.includes('${EPS[1].title}')`, 15000), await phone.said());
      await phone.press(`[...document.querySelectorAll('ul > li')].find((x) => x.innerText.includes('${EPS[1].title}'))?.querySelector('button[data-row-play], button[aria-label^="Play "]')`);
      t.ok('it plays', await phone.until(`(() => { const a = ${AU}; return !!a && !a.paused && a.currentTime > 0.2; })()`, 15000), await phone.said());
    },

    async boost() {
      console.log('\nboost: paid, posted, and seen by somebody else');
      const me = named(person(), 'Boosty'); const other = named(person(), 'Fountainer');
      index.notes = [sign(other, 1, [...refs(0), ['t', 'boostagram'], ['client', 'Fountain'], ['amount', '5000000']], 'A boost from another app', now() - 600)];
      const [foreign] = index.notes;
      await phone.as(me); await phone.show();
      await phone.press(labelled(`Boost this episode: ${EPS[0].title}`));
      const SEND = `[...(${DIALOG}?.querySelectorAll('button') ?? [])].find((b) => /^send [\\d,]+ sats?$/i.test(b.textContent.trim()))`;
      t.ok('the boost window opens', await phone.until(`!!${SEND}`, 15000), await phone.said());
      await phone.type(`${DIALOG}.querySelector('input[inputmode="numeric"]')`, '100');
      await phone.type(`${DIALOG}.querySelector('textarea')`, 'Great show'); await wait(500);
      await phone.press(SEND);
      t.ok('the wallet pays', await till(() => phone.legs.length === 1, 10000) && phone.legs[0].sats === 100, JSON.stringify(phone.legs));
      const notes = () => there({ kinds: [1], authors: [me.pk] }).catch(() => []);
      t.ok('the note is on the own relay', await till(async () => (await notes()).length === 1, 25000), await phone.said());
      const [e] = await notes(); const id = e?.id ?? 'none';
      t.equal('...with its receipt', (await there({ kinds: [9735], ids: [tag(e, 'q') ?? '0'.repeat(64)] }).catch(() => [])).length, 1);
      const said = await phone.text(`(${DIALOG} ?? {})`);
      t.ok('the window says no failure', !!said.trim() && !/RETRY NOTE|not posted|could not/i.test(said), said);
      await phone.shot('boost-sent');
      await phone.open('/');
      t.ok('after a reload my home shows it, as a note', await phone.sees(id), await phone.said());
      await phone.shot('home');

      await mac.guest(); await mac.open('/');
      t.ok('the home of somebody else shows it', await mac.sees(id), await mac.said());
      t.ok('...with the name, which the read index has', await mac.until(`${mac.note(id)}?.innerText.includes('Boosty')`, 30000), await mac.text(mac.note(id)));
      t.ok('...and the boost of another app, from the read index', await mac.sees(foreign.id), await mac.said());
      await mac.show();
      t.ok('so does the page of the show', await mac.sees(id), await mac.said());
      t.ok('...with the boost of another app too', await mac.sees(foreign.id), await mac.said());
      await mac.episode(0);
      t.ok('...and the page of the episode', await mac.sees(id) && await mac.sees(foreign.id), await mac.said());
      index.on = false; await mac.guest(); await mac.open('/');
      t.ok('with no read index either: ours shows', await mac.sees(id), await mac.said());
      t.ok('...and nothing of another app does', !(await mac.sees(foreign.id, 1500)));
    },

    async answer() {
      console.log('\nanswer: a reply and a like, from one person to the other');
      const me = named(person(), 'Asker'); const you = named(person(), 'Answerer');
      const post = await put(sign(me, 1, [...refs(0), CLIENT], 'What did you think of it?'));
      await mac.as(you); await mac.open('/');
      t.ok('the comment is on the home of the other', await mac.sees(post.id), await mac.said());
      await mac.press(`${mac.note(post.id)}.querySelector('button[aria-label="Reply"]')`);
      await mac.until(`!!${mac.note(post.id)}?.querySelector('textarea')`, 8000);
      await mac.type(`${mac.note(post.id)}.querySelector('textarea')`, 'I liked it a lot'); await wait(300);
      await mac.press(worded('/^send reply$/i'));
      const replies = () => there({ kinds: [1], authors: [you.pk] }).catch(() => []);
      t.ok('the reply is on the own relay', await till(async () => (await replies()).length === 1, 25000), await mac.text(mac.note(post.id)));
      t.equal('...and no failure on the page', await mac.alarm(), []);
      await mac.episode(0);
      const LIKE = `[...document.querySelectorAll('button')].find((b) => /^(Unl|L)ike episode/.test(b.getAttribute('aria-label') ?? '') && b.getClientRects().length)`;
      await mac.likes(LIKE); await mac.press(LIKE);
      t.ok('the like stays', await mac.until(`${LIKE}?.getAttribute('aria-pressed') === 'true' && ${LIKE}.getAttribute('aria-busy') !== 'true'`, 20000), await mac.js(`${LIKE}?.parentElement.innerText`));
      t.equal('...and is on the own relay', (await there({ kinds: [17], authors: [you.pk] }).catch(() => [])).length, 1);
      const reply = (await replies())[0]?.id ?? 'none';
      await phone.as(me); await phone.open('/');
      t.ok('the first one sees the reply, with the name', await phone.sees(reply) && await phone.until(`${phone.note(reply)}?.innerText.includes('Answerer')`, 15000), await phone.said());
      await phone.episode(0); await phone.likes(LIKE);
      t.ok('...and the like', await phone.until(`/^Like episode, 1[+]? like/.test(${LIKE}?.getAttribute('aria-label') ?? '')`, 20000), await phone.js(`${LIKE}?.getAttribute('aria-label')`));
    },

    async lists() {
      console.log('\nlists: favorites and settings, on two devices');
      const me = person();
      const fav = (k) => ['i', `podcast:item:guid:${EPS[k].guid}`, '', `podcast:guid:${SHOW.podcastGuid}`];
      await put(sign(me, 10333, [['i', `podcast:guid:${SHOW.podcastGuid}`], fav(1), ['k', 'podcast:guid'], ['k', 'podcast:item:guid']]));
      if (SETTINGS) await put(sign(me, 30078, [['d', `boostmebitch:settings:${SETTINGS}`]], sealed(me, { v: 1, site: SETTINGS, app: 'e2e', set: { theme: ['dark', Date.now() - 86_400_000] } })));
      const extra = { [`bmb:nostr_sync:settings:${me.npub}`]: '1', [`bmb:site_signer:${me.npub}`]: 'bunker' };
      await phone.as(me, extra); await phone.show();
      t.ok('the list from before is there', await till(async () => (await phone.heart(EPS[1].title)) === 'on', 25000), await phone.said());
      await phone.show(); await phone.favorite(EPS[2].title);
      const list = async () => (await there({ kinds: [10333], authors: [me.pk] }).catch(() => []))[0]?.tags.filter((x) => x[0] === 'i').map((x) => x.slice(1));
      t.ok('the new favorite is on the own relay, with the old one', await till(async () => (await list())?.length === 3, 25000), `${JSON.stringify(await list())} ${await phone.said()}`);
      t.equal('...and the page says nothing', await phone.alarm(), []);
      const theme = async () => { const e = (await there({ kinds: [30078], authors: [me.pk], '#d': [`boostmebitch:settings:${SETTINGS}`] }).catch(() => []))[0]; try { return JSON.parse(nip44.v2.decrypt(e.content, own(me))).set.theme[0]; } catch { return null; } };
      if (SETTINGS) { await goSettings(phone.js, 'general'); await phone.press(`document.querySelector('[data-menu-row="theme"]')`); }
      if (SETTINGS) t.ok('a changed setting is there too', await till(async () => (await theme()) === 'light', LONG), await theme());
      await mac.as(me, extra); await mac.show();
      t.ok('the second device shows both favorites', await till(async () => (await mac.heart(EPS[1].title)) === 'on', 25000) && await mac.show() && await till(async () => (await mac.heart(EPS[2].title)) === 'on', 25000), await mac.said());
      if (SETTINGS) t.ok('...and the setting', await mac.until(`document.documentElement.dataset.theme === 'light'`, LONG));
      await phone.shot('favorites');
    },

    async first() {
      console.log('\nfirst: the first favorite of a new person');
      const me = person(); const on = async () => (await phone.heart(EPS[1].title)) === 'on';
      await phone.as(me); await phone.show();
      t.ok('it stays on the page', await phone.favorite(EPS[1].title), await phone.said());
      await wait(20000);
      t.ok('...20 s later too', await on(), await phone.said());
      t.equal('nothing went out: this relay alone cannot say that there was no list', (await there({ kinds: [10333], authors: [me.pk] }).catch(() => [])).length, 0);
      const words = await phone.text(); await phone.shot('first-waits');
      t.ok('no word of a loss', !/(lost|gone|failed|error)/i.test(words), words.slice(0, 900));
      await phone.big('up');
      const out = async (url) => (await ask(url, { kinds: [10333], authors: [me.pk] })).length;
      // No page load starts a list (#600): the notice asks, and one press does.
      const SAVE = worded('/^save as new list$/i');
      t.ok('the big relays are back: the page asks for the word to save it', await phone.until(`!!${SAVE}`, 90000), await phone.said());
      await phone.press(SAVE);
      t.ok('...and one press sends it to them', await till(async () => (await out(BACK)) === 1, 30000), await phone.said());
      t.ok('...and to the own relay', await till(async () => (await out(OWN_AT)) === 1, 15000));
      t.ok('...and is still on the page', await on());
    },

    async marks() {
      console.log('\nmarks: bookmarks and the queue, on two devices');
      const me = person(); const at = Date.now() - 600_000;
      const mark = (k) => ({ id: `mark-${run}-${k}`, at: at + k, t: 200 + k, feedGuid: SHOW.podcastGuid, itemGuid: EPS[k].guid, enclosureUrl: EPS[k].enclosureUrl, episodeTitle: EPS[k].title, showTitle: SHOW.title, durationSec: 1800 });
      const held = JSON.stringify({ marks: [mark(2), mark(1)], gone: [] });
      const entry = (k) => ['i', `podcast:item:guid:${EPS[k].guid}`, '', `podcast:guid:${SHOW.podcastGuid}`];
      await put(sign(me, 32334, [['d', 'boostmebitch'], ['alt', 'PC 2.0 Up Next queue (private)']], sealed(me, [entry(1)])));
      const on = { [`bmb:bookmark_sync:${me.npub}`]: 'bunker', [`bmb:queue_sync:${me.npub}`]: 'bunker' };
      // The first device has two bookmarks and sends them for the first time while the big relays are up.
      await phone.as(me, { ...on, 'e2e:big': 'up', [`bmb:clip_bookmarks:${me.npub}`]: held }); await phone.open('/podcasts/clips');
      const marks = async () => { const e = (await there({ kinds: [30078], authors: [me.pk], '#d': ['boostmebitch:bookmarks'] }).catch(() => []))[0]; try { return JSON.parse(nip44.v2.decrypt(e.content, own(me))).marks.map((m) => m[0]).sort(); } catch { return null; } };
      t.ok('both bookmarks are saved on a good day', await till(async () => same(await marks(), [mark(1).id, mark(2).id]), 30000), JSON.stringify(await marks()));
      await phone.big(BIG); await phone.open('/podcasts/clips');
      await phone.press(`document.querySelector('[data-clip-bookmark="${mark(1).id}"] [data-clip-bookmark-remove]')`);
      t.ok('the outage: one is removed, and the own relay knows', await till(async () => same(await marks(), [mark(2).id]), 30000), JSON.stringify(await marks()));
      await phone.show();
      await phone.press(labelled(`More actions for ${EPS[2].title}`)); await phone.press(labelled(`Add ${EPS[2].title} to the queue`));
      const queue = async () => { const e = (await there({ kinds: [32334], authors: [me.pk] }).catch(() => []))[0]; try { return JSON.parse(nip44.v2.decrypt(e.content, own(me))).filter((x) => x[0] === 'i').map((x) => Number(x[1].at(-1))); } catch { return null; } };
      t.ok('an item goes into the queue, under the one from before', await till(async () => same(await queue(), [1, 2]), 30000), JSON.stringify(await queue()));
      await mac.as(me, on); await mac.open('/podcasts/clips');
      const ids = () => mac.js(`[...document.querySelectorAll('[data-clip-bookmark]')].map((e) => e.getAttribute('data-clip-bookmark')).sort()`);
      t.ok('the second device shows the bookmark that is left', await till(async () => same(await ids(), [mark(2).id]), 30000), JSON.stringify(await ids()));
      await mac.open('/listen');
      const rows = () => mac.js(`[...document.querySelectorAll('ul > li')].filter((li) => li.querySelector('button[aria-label$=" from the queue"]')).map((li) => Number((/Outage item (\\d+)/.exec(li.innerText) ?? [])[1] ?? -1))`);
      t.ok('...and the queue', await till(async () => same(await rows(), [1, 2]), 30000), JSON.stringify(await rows()));
    },

    async place() {
      console.log('\nplace: the place in an episode, on two devices');
      const me = person(); const D = 'boostmebitch:now-playing';
      await put(sign(me, 30078, [['d', D]], sealed(me, { v: 1, feed: SHOW.podcastGuid, item: EPS[3].guid, t: 60, d: 1800, at: now() - 5000, app: 'e2e' }), now() - 5000));
      const on = { [`bmb:now_sync:${me.npub}`]: 'bunker' };
      await phone.as(me, on); await phone.show();
      await phone.press(`[...document.querySelectorAll('ul > li')].find((x) => x.innerText.includes('${EPS[1].title}'))?.querySelector('button[data-row-play], button[aria-label^="Play "]')`);
      await phone.until(`(() => { const a = ${AU}; return !!a && !a.paused && a.currentTime > 0.3; })()`, 15000);
      await phone.js(`(() => { ${AU}.currentTime = 700; return 1; })()`); await wait(8000);
      await phone.press(`[...document.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === 'Pause' && b.getClientRects().length)`);
      const place = async () => { const e = (await there({ kinds: [30078], authors: [me.pk], '#d': [D] }).catch(() => []))[0]; try { const v = JSON.parse(nip44.v2.decrypt(e.content, own(me))); return [v.item === EPS[1].guid, v.t >= 700 && v.t < 730]; } catch { return null; } };
      t.ok('the place is on the own relay', await till(async () => same(await place(), [true, true]), 25000), JSON.stringify(await place()));
      await mac.as(me, on); await mac.open('/');
      t.ok('the second device offers it', await mac.until(`document.body.innerText.includes('${EPS[1].title}') && /11:4\\d/.test(document.body.innerText)`, 25000), await mac.said());
    },

    async playlist() {
      console.log('\nplaylist: published in one browser, played in another');
      const me = person(); const title = `Outage mix ${run}`;
      const draft = { draft: { title, description: '', ownerName: 'Maker', artUrl: '', songs: EPS.map((_, k) => ({ feedGuid: SHOW.podcastGuid, itemGuid: EPS[k].guid })) }, editingId: null, expectedUpdatedAt: null, labels: Object.fromEntries(EPS.map((_, k) => [EPS[k].guid, { title: EPS[k].title }])), createdAt: Date.now() };
      await phone.as(me, { [`bmb:playlist_draft:${me.npub}`]: JSON.stringify(draft) }); await phone.open('/playlists/make');
      t.ok('the form is ready', await phone.until(`!!document.querySelector('[data-publish]:not(:disabled)')`, 25000), await phone.said());
      await phone.press(`document.querySelector('[data-publish]')`);
      t.ok('PUBLISH says that it is out', await phone.until(`!!document.querySelector('[data-testid=nostr-published]')`, 30000), await phone.said());
      const e = (await there({ kinds: [32333], authors: [me.pk] }).catch(() => []))[0];
      t.equal('it is on the own relay', [tag(e, 'title'), e?.tags.filter((x) => x[0] === 'i').length], [title, 10]);
      await mac.guest(); await mac.open(`/?playlist=${nip19.naddrEncode({ kind: 32333, pubkey: me.pk, identifier: tag(e, 'd') ?? '' })}`);
      t.ok('the other browser shows its songs', await mac.until(`document.querySelectorAll('li button[data-row-play]').length === 10 && document.body.innerText.includes('${title}')`, 30000), await mac.said());
    },

    async clip() {
      console.log('\nclip: sent again in one browser, up to date in another');
      const me = person();
      // An older version of it: it has no link, so the page says "changed since".
      await put(sign(me, 35333, [['d', CLIP.id], ['title', CLIP.title], ...refs(0), ['start', '10'], ['end', '40'], CLIENT]));
      const line = `document.querySelector('[data-my-clip="${CLIP.id}"] [data-clip-nostr]')`;
      const state = (d) => d.js(`${line}?.dataset.clipNostr ?? null`);
      await phone.extension(me); await phone.open('/podcasts/clips');
      t.ok('my clip is on Nostr, with an older version', await till(async () => (await state(phone)) === 'changed', 30000), `${await state(phone)} ${await phone.said()}`);
      await phone.press(`${line}.querySelector('[data-clip-nostr-send]')`);
      t.ok('SEND AGAIN: it is saved', await till(async () => (await state(phone)) === 'saved', 30000), await phone.text(line));
      await mac.extension(me); await mac.open('/podcasts/clips');
      t.ok('the second browser says so too', await till(async () => (await state(mac)) === 'saved', 30000), `${await state(mac)} ${await mac.said()}`);
    },

    async signin() {
      console.log('\nsignin: with a browser extension');
      const me = named(person(), 'Comeback'); phone.who = me;
      await put(sign(me, 10333, [['i', `podcast:guid:${SHOW.podcastGuid}`], ['k', 'podcast:guid']]));
      await phone.guest({ 'e2e:extension': '1', [`bmb:fav_privacy:${me.npub}`]: 'public' }); await phone.open('/');
      await phone.press(`[...document.querySelectorAll('button[aria-haspopup="menu"]')].find((b) => /sign in/i.test((b.textContent || '') + (b.getAttribute('aria-label') ?? '')))`);
      await phone.press(`[...document.querySelectorAll('[role="menuitem"]')].find((b) => b.textContent.includes('Sign in with Nostr'))`);
      await phone.press(`[...document.querySelectorAll('button')].find((b) => b.textContent.includes('Browser Extension'))`);
      t.ok('the person is signed in', await phone.until(`localStorage.getItem('bmb:npub') === '${me.npub}'`, 20000), await phone.said());
      t.ok('...with the name of the read index', await phone.until(`/Comeback/.test(${TRIGGER}?.getAttribute('aria-label') ?? '')`, 20000), await phone.js(`${TRIGGER}?.getAttribute('aria-label')`));
      await phone.show();
      t.ok('...and the favorites', await till(async () => (await phone.heart(SHOW.title)) === 'on', 25000), await phone.js(`[...document.querySelectorAll('button[aria-label*="avorite"], button[aria-label^="More"]')].map((b) => b.getAttribute('aria-label')).slice(0, 6)`));
      t.equal('...and nothing on the page is wrong', await phone.alarm(), []);
    },
  };

  const from = Date.now();
  const late = new Promise((_, no) => { setTimeout(() => no(new Error(`${section} took more than 150 s`)), 150_000).unref(); });
  try { await Promise.race([sections[section](), late]); } catch (e) { t.ok(`${section} ran to its end`, false, e.stack?.slice(0, 600)); }
  t.equal('no error in a page', [...phone.errors, ...mac.errors], []);
  const asked = new Set([...await phone.js('window.__asked').catch(() => []) ?? [], ...await mac.js('window.__asked').catch(() => []) ?? []]);
  t.ok('the pages asked for the big relays, which this script kept from them', section === 'play' || [...asked].some((u) => /damus|primal|nos\.lol|fountain/.test(u)), [...asked].join());
  for (const r of [signers, mine, back]) r.kill();
  await Promise.all([phone.close(), mac.close()].map((p) => p?.catch?.(() => {})));
  print(`${lines.join('\n')}\n   ${Math.round((Date.now() - from) / 1000)} s`);
  return t.fails;
}

const ALL = ['boost', 'first', 'marks', 'lists', 'answer', 'place', 'playlist', 'clip', 'signin', 'play'];
const fails = await runWorlds(ALL, world);
print(fails ? `\n${fails} outage check(s) FAILED.` : '\nAll outage checks passed.');
closeHost(); for (const c of mute.clients) c.terminate(); mute.close();
await exit(fails ? 1 : 0);
