// `npm run e2e:follows`: a follow or an unfollow goes into the follow list the relays hold NOW
// (docs/nostr.md, "Follows").
//
//   ~/…/local-only.sh --read npm run e2e:server -- dev -p 4041 -H 127.0.0.1
//   APP_URL=http://127.0.0.1:4041 npm run e2e:follows          # `-- --only=a,c` runs those
//
// WHY. kind:3 is one replaceable event that every Nostr app writes, with no history. The app
// used to publish the list of the PAGE LOAD with one person more or less: whoever made the
// list shorter in another app meanwhile got everybody back at the next press on Follow.
// Every case asks the relays afterwards who is in the list.
//
// Each case has its own browser space, account and relays, so they run side by side. The
// feed's own relays are one more relay here, with the note that carries the button.
// Throwaway keys. Nothing leaves this machine.

import { mkdirSync, writeFileSync } from 'node:fs';
import { createRelay } from './local-relay.mjs';
import { SEEN_WHATS_NEW, checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { localAppUrl } from './local-target.mjs';
import { finalizeEvent, generateSecretKey, getPublicKey, nip19, nip44 } from 'nostr-tools';

const APP = localAppUrl('http://127.0.0.1:3000');
await requireApp(APP, `Nothing is serving ${APP}. Start it with \`npm run e2e:server -- dev -p <port>\`.`);
const ONLY = process.argv.find((a) => a.startsWith('--only='))?.slice(7).split(',');
const AT_ONCE = 5;

const T0 = Math.floor(Date.now() / 1000) - 3600;
const key = () => { const sk = generateSecretKey(); const pk = getPublicKey(sk); return { sk, pk, npub: nip19.npubEncode(pk) }; };
const people = (n, from = 1) => Array.from({ length: n }, (_, i) => (from + i).toString(16).padStart(64, '0'));
const until2 = async (fn, ms = 15000) => { for (const end = Date.now() + ms; Date.now() < end; await wait(100)) if (await fn()) return true; return false; };

// ---- the note with the button --------------------------------------------------------------
const S = key(); // the person to follow
const feed = createRelay({ port: 0, log: null });
const SHOW = { id: 900792, podcastGuid: 'c0de4000-0000-4000-8000-0000000c4b91', title: 'E2E Follow Show', author: 'e2e', medium: 'podcast', url: 'https://feeds.example.invalid/f.xml' };
const note = finalizeEvent({ kind: 1, created_at: T0, tags: [['t', 'boostagram'], ['amount', '21000'], ['i', `podcast:guid:${SHOW.podcastGuid}`]], content: 'e2e boost note' }, S.sk);
feed.events.set(note.id, note);

const browser = await launchChrome({ name: 'follows', args: ['--disable-gpu'], outsideRelay: `ws://127.0.0.1:${await feed.ready}` });
await fetch(`${APP}/npub/${S.npub}`).then((r) => r.text()); // compiled once, before the cases need it

/** A NIP-46 signer on `relay`. */
async function remoteSigner(relayUrl, who, onSign) {
  const [bunker, client] = [key(), key()];
  const rpc = nip44.v2.utils.getConversationKey(bunker.sk, client.pk);
  const ws = new WebSocket(relayUrl);
  await new Promise((r) => ws.addEventListener('open', r));
  ws.send(JSON.stringify(['REQ', 'bunker', { kinds: [24133], '#p': [bunker.pk] }]));
  ws.addEventListener('message', (m) => {
    const msg = JSON.parse(m.data);
    if (msg[0] !== 'EVENT') return;
    let req;
    try { req = JSON.parse(nip44.v2.decrypt(msg[2].content, rpc)); } catch { return; }
    const reply = { id: req.id };
    if (req.method === 'connect') reply.result = 'ack';
    else if (req.method === 'get_public_key') reply.result = who.pk;
    else if (req.method === 'ping') reply.result = 'pong';
    else if (req.method === 'sign_event') { const tpl = JSON.parse(req.params[0]); onSign(tpl); reply.result = 'x'; }
    else reply.error = `unsupported: ${req.method}`;
    if (req.method === 'sign_event') {
      const signed = JSON.stringify(finalizeEvent(JSON.parse(req.params[0]), who.sk));
      // The answer has the same 65,535 byte limit as the request, and the event is longer than the template.
      try { reply.result = signed; nip44.v2.encrypt(JSON.stringify(reply), rpc); } catch { reply.result = undefined; reply.error = 'the answer is too long'; }
    }
    ws.send(JSON.stringify(['EVENT', finalizeEvent({
      kind: 24133, created_at: Math.floor(Date.now() / 1000), tags: [['p', client.pk]], content: nip44.v2.encrypt(JSON.stringify(reply), rpc),
    }, bunker.sk)]));
  });
  return `localStorage.setItem('bmb:signer', 'bunker');
    localStorage.setItem('bmb:bunker', ${JSON.stringify(JSON.stringify({ uri: `bunker://${bunker.pk}?relay=${relayUrl}`, clientSk: Buffer.from(client.sk).toString('hex') }))});`;
}

/** One case's world: an account, two relays it writes to, and a page of its own. */
async function world() {
  const me = key();
  const signer = { deny: false, held: null, signs: 0 };
  const makeRelay = async () => {
    const r = { delay: 0, reads: 0, published: [] };
    r.relay = createRelay({
      port: 0, log: null,
      reqDelay: (filters) => { if (!filters.some((f) => f.kinds?.includes(3))) return 0; r.reads += 1; return r.delay; },
      onEvent: (e) => { if (e.kind === 3) r.published.push(e); },
    });
    r.url = `ws://127.0.0.1:${await r.relay.ready}`;
    return r;
  };
  const [one, two] = [await makeRelay(), await makeRelay()];
  const page = await (await browser.openSpace()).openTab();
  const { send, until } = page;
  const js = page.jsOrThrow;
  await send('Page.enable'); await send('Runtime.enable');
  await send('Runtime.addBinding', { name: 'bmbSigner' });
  page.on(async (m) => {
    if (m.method !== 'Runtime.bindingCalled' || m.params.name !== 'bmbSigner') return;
    const { rid, fn, args } = JSON.parse(m.params.payload);
    let out = null; let err = null;
    if (fn === 'getPublicKey') out = me.pk;
    else {
      if (args[0].kind === 3) signer.signs += 1;
      if (signer.deny) err = 'user denied';
      else { out = finalizeEvent(args[0], me.sk); if (signer.held && args[0].kind === 3) await new Promise((go) => signer.held.push(go)); }
    }
    await page.js(`window.__done?.(${JSON.stringify(rid)}, ${JSON.stringify({ out, err })})`);
  });
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `${SEEN_WHATS_NEW};
    (() => { if (localStorage.getItem('bmb:signer') !== 'nip07') return;
      const waiting = new Map(); let n = 0;
      window.__done = (rid, r) => { const p = waiting.get(rid); waiting.delete(rid); if (p) r.err ? p.reject(new Error(r.err)) : p.resolve(r.out); };
      const call = (fn, ...args) => new Promise((resolve, reject) => { const rid = 'r' + (++n); waiting.set(rid, { resolve, reject }); window.bmbSigner(JSON.stringify({ rid, fn, args })); });
      window.nostr = { getPublicKey: () => call('getPublicKey'), signEvent: (e) => call('signEvent', e) };
    })();` });

  // On a note, or in the show notes (`notes-follows.ts`).
  const BTN = `document.querySelector('article[data-note-id] button.npub-follow-btn, a[data-npub] + button.npub-follow-btn')`;
  const w = {
    me, one, two, js, signer, path: `/npub/${S.npub}`,
    /** An episode whose show notes name the person: the script answers for Podcast Index. */
    async showNotes() {
      const show = SHOW;
      const episode = { id: 8911, guid: 'c0de4000-0000-4000-8000-0000000c4b92', podcastGuid: show.podcastGuid, feedId: show.id, title: 'Follow episode',
        enclosureUrl: 'https://a.example.invalid/a.mp3', duration: 120, datePublished: T0,
        contentEncoded: `<p>With <a href="https://njump.me/${S.npub}" data-npub="${S.npub}">the guest</a></p>` };
      const answers = { '/api/by-guid': { podcast: show }, '/api/feed': { podcast: show, episodes: [episode] }, '/api/episode-by-guid': { episode },
        '/api/live-shows': { items: [], unverifiedFeeds: 0, truncated: false } };
      page.on((m) => {
        if (m.method !== 'Fetch.requestPaused') return;
        const body = JSON.stringify(answers[new URL(m.params.request.url).pathname] ?? {});
        void send('Fetch.fulfillRequest', { requestId: m.params.requestId, responseCode: 200, responseHeaders: [{ name: 'content-type', value: 'application/json' }], body: Buffer.from(body).toString('base64') });
      });
      await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/*', requestStage: 'Request' }] });
      // React 19 writes the notes' HTML again at each re-render of the page, which removes the
      // buttons that `notes-follows.ts` put into it (found here 2026-12-25, not fixed). The press
      // is what this case tests, so the same HTML is not written twice.
      await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
        const html = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML'); const last = new WeakMap();
        Object.defineProperty(Element.prototype, 'innerHTML', { ...html, set(v) {
          if (this.classList.contains('show-notes') && last.get(this) === v) return;
          last.set(this, v); html.set.call(this, v);
        } });
      })();` });
      w.path = `/?podcast=${show.podcastGuid}&episode=${episode.guid}`;
    },
    /** `pks`' list as another app publishes it, on each relay of `rs`. */
    put(rs, at, pks, content = '') {
      const e = finalizeEvent({ kind: 3, created_at: at, tags: [...pks.map((p) => ['p', p]), ['x-other', 'kept']], content }, me.sk);
      for (const r of [rs].flat()) {
        for (const [id, old] of r.relay.events) if (old.kind === 3) r.relay.events.delete(id);
        r.relay.events.set(e.id, e);
      }
      return e;
    },
    on: (r) => [...r.relay.events.values()].find((e) => e.kind === 3 && e.pubkey === me.pk),
    published: () => [...one.published, ...two.published],
    /** Sign in and open the page. `extra` runs in it before the app does. */
    async open(relays, extra = '') {
      await send('Page.navigate', { url: `${APP}/manifest.json` });
      await until('document.readyState === "complete"');
      await js(`(() => { localStorage.clear(); ${SEEN_WHATS_NEW}
        localStorage.setItem('bmb:relays', ${JSON.stringify(JSON.stringify(relays.map((r) => r.url)))});
        localStorage.setItem('bmb:npub', '${me.npub}'); localStorage.setItem('bmb:signer', 'nip07'); ${extra} return 1; })()`);
      return w.load();
    },
    async load(path = w.path) {
      w.path = path;
      await send('Page.navigate', { url: `${APP}${path}` });
      const ready = await until(`(() => { const b = ${BTN}; return !!b && !b.disabled && /follow/i.test(b.textContent); })()`, 45000);
      // Every step after this one waits for that button.
      if (!ready) throw new Error(`no follow button on ${path}: ${await js('document.body.innerText.slice(0, 300)')}`);
      return true;
    },
    label: () => js(`${BTN}?.textContent.trim() ?? null`),
    /** The button's text, once it is no longer busy. */
    async settled(ms = 40000) {
      await wait(200);
      if (!await until2(async () => (await w.label()) !== null, 3000)) throw new Error(`the button is gone: ${await js('document.body.innerText.slice(0, 300)')}`);
      await until2(async () => (await w.label()) !== '…', ms);
      return w.label();
    },
    press: () => js(`(() => { const b = ${BTN}; if (!b || b.disabled) return false; b.click(); return true; })()`),
    /** Press these one after the other: each is the page's code for one element. */
    async tap(...finds) {
      for (const find of finds) if (!await until(`(() => { const el = ${find}; if (!el) return false; el.click(); return true; })()`, 8000)) throw new Error(`nothing to press: ${find}`);
    },
    title: () => js(`${BTN}?.title ?? null`),
    /** Does the button's card show the line of its show, a link right under the button? */
    namesShow: () => until2(() => js(`!!${BTN}?.closest('article')?.textContent.includes('${SHOW.title}')`)),
    /** On a phone: its height, and how far up and down from its middle a press still hits it. */
    async reach() {
      await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
      await js(`${BTN}.scrollIntoView({ block: 'center' }); 1`); await wait(300);
      const got = await js(`(() => { const b = ${BTN}, r = b.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2; const far = (s) => { let n = 0; while (n < 60 && document.elementFromPoint(x, y + s * (n + 1)) === b) n++; return n; }; const small = [...(b.closest('article')?.querySelectorAll('a, button') ?? [])].filter((e) => e !== b && !e.closest('p')).map((e) => { const q = e.getBoundingClientRect(), at = Math.min(q.right - 1, Math.max(q.left + 1, x)); let n = 0; for (let k = q.top + .5; k < q.bottom; k++) if (e.contains(document.elementFromPoint(at, k))) n++; return [e.textContent.trim().slice(0, 20), n]; }).filter(([, n]) => n < 24); return { high: Math.round(r.height), target: far(-1) + far(1) + 1, small }; })()`);
      await send('Emulation.clearDeviceMetricsOverride');
      return got;
    },
    /** The line under the button, or null. */
    said: () => js(`${BTN}?.nextElementSibling?.matches('span.basis-full') ? ${BTN}.nextElementSibling.textContent : null`),
    /** SHOTS_DIR=<dir>: the button and what is around it, at both widths. */
    async shot(name) {
      if (!process.env.SHOTS_DIR) return;
      mkdirSync(process.env.SHOTS_DIR, { recursive: true });
      for (const [as, size] of [['phone', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true }], ['desktop', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false }]]) {
        await send('Emulation.setDeviceMetricsOverride', size);
        await js(`${BTN}.scrollIntoView({ block: 'center' })`);
        await wait(600);
        console.log(`       ${name}-${as}: ${await js(`(() => { const d = document.documentElement; const b = ${BTN}.getBoundingClientRect(); return 'scrollWidth ' + d.scrollWidth + ' of ' + d.clientWidth + ', button ' + Math.round(b.width) + 'x' + Math.round(b.height); })()`)}`);
        writeFileSync(`${process.env.SHOTS_DIR}/${name}-${as}.png`, Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'));
      }
      await send('Emulation.clearDeviceMetricsOverride');
    },
    /** The follow set this device keeps. */
    kept: () => js(`localStorage.getItem('bmb:follows:${me.npub}')`),
  };
  return w;
}
// The end of each key is enough to compare, and a failure stays readable.
const sorted = (...a) => a.flat().map((pk) => pk.slice(-6)).sort();
const names = (e) => (e ? sorted(e.tags.filter((x) => x[0] === 'p').map((x) => x[1])) : null);
const FOLLOW = '+ Follow';
const FOLLOWING = '✓ Following';
const RETRY = '↻ retry';
const SIGN_OUT = [`[...document.querySelectorAll('button[aria-haspopup="menu"]')].find((b) => /^Account:/.test(b.getAttribute('aria-label') || ''))`,
  `[...document.querySelectorAll('[role="menu"] button')].find((b) => /^sign out$/i.test(b.textContent.trim()))`];
const SAVING = `[...document.querySelectorAll('[role="dialog"]')].find((d) => d.textContent.includes('Still saving'))`;

const cases = {
  a: ['another app made the list shorter: Follow adds one to THAT list', async (t, w) => {
    w.put([w.one, w.two], T0, people(6));
    const card = w.path; await w.showNotes(); w.path = card; // only for the show's line, a link right under the button
    t.ok('the button is ready', await w.open([w.one, w.two]));
    t.ok('the card names its show', await w.namesShow());
    const size = await w.reach();
    t.ok('a phone: 28 px high, and 43 px or more for a finger', size.high >= 28 && size.target >= 43, JSON.stringify(size));
    t.equal('...and it takes no room from the links around it', size.small, []);
    const theirs = w.put([w.one, w.two], T0 + 500, people(2), '{"wss://relay.example":{"read":true}}');
    await w.press();
    t.equal('the button says so', await w.settled(), FOLLOWING);
    t.equal('the shorter list plus one, on both relays', [names(w.on(w.one)), names(w.on(w.two))], [sorted(people(2), S.pk), sorted(people(2), S.pk)]);
    t.equal('...with the other app\'s content and tags', [w.on(w.one).content, w.on(w.one).tags.some((x) => x[0] === 'x-other')], [theirs.content, true]);
    t.equal('one signature', w.signer.signs, 1);
    await w.press();
    t.equal('Unfollow works on from there', [await w.settled(), names(w.on(w.one))], [FOLLOW, sorted(people(2))]);
  }],
  b: ['another app made the list shorter: Unfollow takes one from THAT list', async (t, w) => {
    w.put([w.one, w.two], T0, [...people(6), S.pk]);
    await w.open([w.one, w.two]);
    t.equal('followed at the start', await w.label(), FOLLOWING);
    // Its clock is ahead of this one: the new list must still be the later one.
    const ahead = Math.floor(Date.now() / 1000) + 300;
    w.put([w.one, w.two], ahead, [...people(2), S.pk]);
    await w.press();
    t.equal('the button says so', await w.settled(), FOLLOW);
    t.equal('the shorter list without that person', names(w.on(w.one)), sorted(people(2)));
    t.ok('...and it is newer than the one it replaces', w.on(w.one).created_at > ahead);
  }],
  c: ['the relay with the newest list takes the question and says nothing', async (t, w) => {
    w.put(w.one, T0 + 500, people(3));
    await w.open([w.one]);
    const kept = await w.kept();
    // From here the page also has a relay with an OLDER list, and that one answers.
    await w.js(`localStorage.setItem('bmb:relays', ${JSON.stringify(JSON.stringify([w.one.url, w.two.url]))})`);
    w.put(w.two, T0, people(9));
    w.one.delay = Infinity;
    await w.press();
    t.equal('after its tries the button offers the retry', await w.settled(), RETRY);
    await w.shot('follow-retry');
    t.equal('nothing was published, and nobody was asked to sign', [w.published().length, w.signer.signs], [0, 0]);
    t.equal('the list on this device is as it was', await w.kept(), kept);
    // The relay is back, and another app followed that person meanwhile.
    w.one.delay = 0;
    w.put(w.one, T0 + 900, [...people(3), S.pk]);
    await w.press();
    t.equal('retry of a Follow never unfollows', await w.settled(), FOLLOWING);
    t.equal('...and publishes nothing, for the list has that person', w.published().length, 0);
    await w.press();
    t.equal('the next press unfollows', [await w.settled(), names(w.on(w.one))], [FOLLOW, sorted(people(3))]);
  }],
  d: ['one of two relays holds an older list', async (t, w) => {
    w.put(w.one, T0, people(9));
    w.put(w.two, T0 + 500, people(3));
    w.two.delay = 1200; // the older one is first, also at the load
    await w.open([w.one, w.two]);
    await w.press();
    t.equal('the button says so', await w.settled(), FOLLOWING);
    t.equal('the newer list plus one, on both', [names(w.on(w.one)), names(w.on(w.two))], [sorted(people(3), S.pk), sorted(people(3), S.pk)]);
  }],
  e: ['the same after a reload, and the relay with the newer list is silent', async (t, w) => {
    w.put(w.two, T0 + 500, people(3));
    await w.open([w.two]);
    w.put(w.one, T0, people(9));
    w.two.delay = Infinity;
    await w.js(`localStorage.setItem('bmb:relays', ${JSON.stringify(JSON.stringify([w.one.url, w.two.url]))})`);
    await w.load();
    await w.press();
    t.equal('the button offers the retry', await w.settled(), RETRY);
    t.equal('the older list went nowhere', w.published().length, 0);
    w.two.delay = 0;
    await w.press();
    t.equal('retry works once it answers', await w.settled(), FOLLOWING);
    t.equal('...on the newer list', names(w.on(w.two)), sorted(people(3), S.pk));
  }],
  f: ['a relay that never answers does not stop a follow for good', async (t, w) => {
    w.put(w.one, T0, people(3));
    w.two.delay = Infinity;
    await w.open([w.one, w.two]);
    await w.press();
    t.equal('it goes out after three tries', await w.settled(), FOLLOWING);
    t.equal('...to the relay that answered', names(w.on(w.one)), sorted(people(3), S.pk));
    t.equal('...and not to the silent one, which may hold a newer list', w.two.published.length, 0);
  }],
  g: ['the list says already what the press asks for', async (t, w) => {
    w.put([w.one, w.two], T0, people(3));
    await w.open([w.one, w.two]);
    w.put([w.one, w.two], T0 + 500, [...people(2), S.pk]);
    await w.press();
    t.equal('Follow: the button shows it', await w.settled(), FOLLOWING);
    w.put([w.one, w.two], T0 + 900, people(2));
    await w.press();
    t.equal('Unfollow: the button shows it', await w.settled(), FOLLOW);
    t.equal('nothing was signed or published', [w.signer.signs, w.published().length], [0, 0]);
  }],
  h: ['a list past a remote signer\'s limit, made shorter in another app', async (t, w) => {
    w.put(w.one, T0, people(900));
    const signs = [];
    await w.open([w.one], await remoteSigner(w.one.url, w.me, (tpl) => signs.push(tpl.kind)));
    t.ok('the remote signer is connected', await until2(() => w.js('!!window.nostr'), 20000));
    await w.press();
    t.equal('nobody can sign it, and the button stays a Follow button', await w.settled(), FOLLOW);
    t.ok('...with the reason and the count', /\(900 accounts\) is too large/.test(await w.said() ?? ''), await w.said());
    await w.shot('follow-too-large');
    w.put(w.one, T0 + 500, people(870));
    t.ok('the button can be pressed again', await w.press());
    await w.settled();
    t.ok('still too long: the count is the one of now', await until2(async () => /\(870 accounts\)/.test(await w.said() ?? ''), 5000), await w.said());
    t.equal('the signer was never asked', signs.filter((k) => k === 3).length, 0);
    w.put(w.one, T0 + 900, people(800));
    await w.press();
    t.equal('800 accounts: it works with no reload', await w.settled(), FOLLOWING);
    t.equal('...801 on the relay', names(w.on(w.one)), sorted(people(800), S.pk));
    t.equal('...and the line is gone', await w.said(), null);
  }],
  i: ['the signer says no, then a newer list arrives while it has the event', async (t, w) => {
    w.put(w.one, T0, people(6));
    await w.open([w.one]);
    w.put(w.one, T0 + 500, people(2));
    w.signer.deny = true;
    await w.press();
    t.equal('no: retry', [await w.settled(), w.published().length], [RETRY, 0]);
    t.equal('...and the words name a Follow', [await w.said(), await w.title()], Array(2).fill('Follow failed — tap to retry.'));
    w.signer.deny = false;
    w.signer.held = [];
    await w.press();
    t.ok('the signer has the event', await until2(() => w.signer.held.length > 0));
    // Another tab of the app read or published a newer list meanwhile.
    w.put(w.one, T0 + 900, people(4));
    await w.js(`localStorage.setItem('bmb:follows:${w.me.npub}', ${JSON.stringify(JSON.stringify({ at: T0 + 900, hexes: people(4) }))})`);
    for (const go of w.signer.held.splice(0)) go();
    w.signer.held = null;
    t.equal('the old one is not published', [await w.settled(), w.published().length], [RETRY, 0]);
    await w.press();
    t.equal('retry builds on the newer one', [await w.settled(), names(w.on(w.one))], [FOLLOWING, sorted(people(4), S.pk)]);
    w.signer.deny = true;
    await w.press();
    t.equal('no to an Unfollow: retry, and the words name an Unfollow', [await w.settled(), await w.said(), await w.title()], [RETRY, ...Array(2).fill('Unfollow failed — tap to retry.')]);
    await w.shot('unfollow-failed');
  }],
  j: ['no relay has a list', async (t, w) => {
    await w.open([w.one, w.two]);
    await w.press();
    t.equal('a new account starts its first list', [await w.settled(), names(w.on(w.one))], [FOLLOWING, sorted(S.pk)]);
    // This device saw a list before: then an empty answer is not the truth. Both saved forms.
    for (const saved of [JSON.stringify(people(5)), JSON.stringify({ at: T0, hexes: people(5) })]) {
      for (const r of [w.one, w.two]) { r.relay.events.clear(); r.published.length = 0; }
      await w.open([w.one, w.two], `localStorage.setItem('bmb:follows:${w.me.npub}', ${JSON.stringify(saved)});`);
      await w.press();
      t.equal(`a list was here before (${saved[0] === '[' ? 'old' : 'new'} form): retry, and nothing published`, [await w.settled(), w.published().length], [RETRY, 0]);
    }
    // Every relay answers with a list older than the one this device saw: the newer one is on a relay not asked.
    w.put([w.one, w.two], T0 - 500, people(9));
    await w.load();
    await w.press();
    t.equal('only an older list: retry, and nothing published', [await w.settled(), w.published().length], [RETRY, 0]);
  }],
  k: ['the button in the show notes of an episode', async (t, w) => {
    await w.showNotes();
    w.put(w.one, T0, people(6));
    t.ok('the button is ready', await w.open([w.one]));
    await w.shot('show-notes-idle');
    const { high } = await w.reach();
    t.equal('28 px high in the notes too', high, 28);
    w.put(w.one, T0 + 500, people(2));
    w.signer.deny = true;
    await w.press();
    t.equal('the signer says no: retry', await w.settled(), RETRY);
    await w.shot('show-notes-retry');
    w.signer.deny = false;
    w.put(w.one, T0 + 900, [...people(2), S.pk]); // another app followed that person
    await w.press();
    t.equal('retry of a Follow never unfollows', [await w.settled(), w.published().length], [FOLLOWING, 0]);
    await w.press();
    t.equal('the next press unfollows, from the list of now', [await w.settled(), names(w.on(w.one))], [FOLLOW, sorted(people(2))]);
  }],
  l: ['a sign-out while a press still reads the list', async (t, w) => {
    w.put(w.one, T0, [...people(4), S.pk]);
    await w.open([w.one]);
    w.one.delay = 2500;
    await w.press();
    await w.tap(...SIGN_OUT);
    t.ok('sign-out asks "Still saving"', await until2(() => w.js(`!!${SAVING}`), 2000));
    t.equal('...before anything was signed', w.signer.signs, 0);
    await w.tap(`[...${SAVING}.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Wait')`);
    t.ok('"Wait" signs out', await until2(async () => !await w.js(`localStorage.getItem('bmb:npub')`), 15000));
    t.equal('...after the Unfollow is on the relay', names(w.on(w.one)), sorted(people(4)));
  }],
};

// Side by side, a few at a time, the slow ones first (a silent relay costs a press 22 s). Each
// case prints its lines together.
let fails = 0; let count = 0;
const todo = Object.entries(cases).filter(([id]) => !ONLY || ONLY.includes(id)).sort(([a], [b]) => 'cef'.includes(b) - 'cef'.includes(a));
await Promise.all(Array.from({ length: AT_ONCE }, async () => {
  for (let next = todo.shift(); next; next = todo.shift()) {
    const [id, [title, run]] = next;
    const lines = [];
    const t = checker((l) => lines.push(l));
    const from = Date.now();
    try { await run(t, await world()); } catch (e) { t.ok('the case ran to its end', false, String(e?.stack ?? e)); }
    console.log(`\n${id}. ${title} (${Math.round((Date.now() - from) / 1000)} s)\n${lines.join('\n')}`);
    fails += t.fails; count += t.count;
  }
}));
console.log(`\n${count - fails} of ${count} passed`);
await exit(fails ? 1 : 0);
