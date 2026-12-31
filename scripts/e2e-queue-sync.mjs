// "Sync my queue" (alpha only): Up Next on two devices of one person, a phone (390 px) and a
// computer (1280 px), with one throwaway key behind a NIP-46 signer on this machine
// (docs/nostr.md, "The queue on your other devices").
//
// Usage:
//   NEXT_PUBLIC_ALPHA=1 npm run build && npm run e2e:server -- start -p 4010 -H 127.0.0.1
//   APP_URL=http://127.0.0.1:4010 npm run e2e:queuesync
//   ONLY=first,change runs those sections, so parts can run beside each other; SHOTS=<dir>
//   also writes the pictures. ONLY=notalpha wants a build WITHOUT the flag.
//
// It counts what each device asks of the signer; `day` is a normal day.
// NOT HERE: a real signer app, a real relay, and what a phone does to a page it froze.
import { createRelay } from './local-relay.mjs';
import { MINI_BAR, checker, exit, launchChrome } from './cdp.mjs';
import { AU, SHOTS, closeHost, item, openDevice, own, person, runWorlds, show, worldTime } from './two-devices.mjs';
import { finalizeEvent, nip44 } from 'nostr-tools';

const print = (l) => console.log(l);
const browser = await launchChrome({ name: 'queuesync', args: ['--disable-gpu'], autoplay: true, clock: true });

const SHOW = show(1, 'podcast', 'E2E Queue Show');
const OTHER = show(2, 'podcast', 'E2E Other Show');
/** Podcast Index does not know this one: the address of its feed can be private. */
const PRIVATE = show(3, 'podcast', 'E2E Private Show');
const ROWS = new Map([...Array(80).keys()].map((k) => [k, item(k < 70 ? SHOW : OTHER, k)]));
const SECRET = item(PRIVATE, 90);
const LIST = 32334;
const D = ['d', 'boostmebitch'];
const row = (e, s = [SHOW, OTHER, PRIVATE].find((x) => x.id === e.feedId)) => ({ episode: e, podcast: s });
const rows = (...ks) => ks.map((k) => row(ROWS.get(k)));
const seq = (n, from = 0) => [...Array(n).keys()].map((k) => k + from);
const entry = (k) => ['i', `podcast:item:guid:sync-item-${k}`, '', `podcast:guid:${ROWS.get(k).podcastGuid}`];
const SWITCH = `document.querySelector('[data-queue-sync]')`;

async function world(section) {
  const time = worldTime(); // the two devices share one time, and every wait below is of it
  const { wait, till, now } = time;
  const lines = [];
  const t = checker((l) => lines.push(l));
  const console = { log: (l) => lines.push(l) };
  let arrived = []; let reads = {}; let relayDown = false; let refuse = false; let noNotes = false;
  const relay = createRelay({
    port: 0, log: null,
    onEvent: (e) => { if (e.kind === LIST) arrived.push(e); },
    refuse: (e) => ((relayDown || refuse) && e.kind !== 24133 ? 'error: e2e' : null),
    reqDelay: (fs, path) => { if (fs.some((f) => f.kinds?.includes(LIST))) reads[path] = (reads[path] ?? 0) + 1; if (noNotes && fs.some((f) => f.kinds?.includes(8334))) return Infinity; return relayDown && !fs.some((f) => f.kinds?.includes(24133)) ? Infinity : 0; },
  });
  const RELAY = `ws://127.0.0.1:${await relay.ready}`;
  // Reed's relay, by name only: a second one on this machine. `reed.takes`: he allowed the kind.
  const reed = { takes: false, tried: [], why: 'blocked: not a boost' };
  const boosts = createRelay({ port: 0, log: null, refuse: (e) => { reed.tried.push(e.kind); return reed.takes ? null : reed.why; } });
  const REED = `ws://127.0.0.1:${await boosts.ready}`;
  const held = (p) => [...relay.events.values()].find((e) => e.kind === LIST && e.pubkey === p.pk && e.tags.some((x) => x[0] === 'd' && x[1] === D[1]));
  const tagsOf = (p, e = held(p)) => { try { return JSON.parse(nip44.v2.decrypt(e.content, own(p))); } catch { return []; } };
  /** The items of the list on the relay, by number. */
  const list = (p) => tagsOf(p).filter((x) => x[0] === 'i').map((x) => Number(x[1].split('-').at(-1)));
  const store = (e) => { for (const [id, o] of relay.events) if (o.kind === LIST && o.pubkey === e.pubkey && same(o.tags.find((x) => x[0] === 'd'), e.tags.find((x) => x[0] === 'd'))) relay.events.delete(id); relay.events.set(e.id, e); return e; };
  /** What another app of `p` sent, on top of what the relay holds. */
  const plant = (p, tags, at = now(), outer = [D, ['alt', 'PC 2.0 Up Next queue (private)'], ...(held(p) ? [['previous', held(p).id.slice(0, 8), ...(held(p).tags.find((x) => x[0] === 'previous')?.slice(1, 10) ?? [])]] : [])]) =>
    store(finalizeEvent({ kind: LIST, created_at: at, tags: outer, content: typeof tags === 'string' ? tags : nip44.v2.encrypt(JSON.stringify(tags), own(p)) }, p.sk));

  /** One press of "+ Queue" in another app of `p`: an add note, sent to the relay as an app does.
   *  `inner` and `content` for one that is wrong. */
  async function note(p, k, { position, at = now(), to = `32334:${p.pk}:boostmebitch`, inner, content } = {}) {
    const tags = inner ?? [['action', 'add'], ['a', to], entry(k), ...(position ? [['position', position]] : []), ['client', 'E2E Radio']];
    const e = finalizeEvent({ kind: 8334, created_at: at, tags: [['alt', 'PC 2.0 Up Next queue note (private)'], ['expiration', String(at + 2_592_000)]], content: content ?? nip44.v2.encrypt(JSON.stringify(tags), own(p)) }, p.sk);
    const ws = new WebSocket(RELAY);
    await new Promise((ok, no) => { ws.onopen = () => ws.send(JSON.stringify(['EVENT', e])); ws.onmessage = ok; ws.onerror = no; });
    ws.close();
    return e;
  }

  async function device(name, width) {
    const state = { feedDown: false, unknown: new Set(), asked: {} };
    const answer = (path, q) => {
      state.asked[path] = (state.asked[path] ?? 0) + 1;
      const all = [SHOW, OTHER];
      const of = all.find((s) => q.includes(s.podcastGuid) || q.includes(String(s.id)));
      if (path === '/api/by-guid') return of && !state.unknown.has(of.id) ? { podcast: of } : null;
      if (path === '/api/feed') return state.feedDown ? 503 : of ? { podcast: of, episodes: [...ROWS.values()].filter((e) => e.feedId === of.id) } : null;
      return {
        '/api/episode-by-guid': null, '/api/audio-probe': { status: 206 }, '/api/value-splits': { splits: [] }, '/api/item-value': { read: true, value: null },
        '/api/live-shows': { items: [], unverifiedFeeds: 0, truncated: false },
      }[path];
    };
    const d = await openDevice(browser, { name, width, time, signerRelay: RELAY, answer, source: `
      window.__played = 0; window.__off = sessionStorage.getItem('e2e:off') === '1'; window.__sockets = [];
      { const { play } = HTMLMediaElement.prototype; HTMLMediaElement.prototype.play = function () { window.__played += 1; return play.call(this); }; }
      // No network, as a phone in a tunnel: the sockets close and none opens.
      // 'e2e:names': the app uses its own list of relays, and each name is one on this machine.
      { const Real = window.WebSocket; const named = (u) => { const m = localStorage.getItem('e2e:names'); return !m || !/^wss:/.test(u) ? u : /relay\\.onlyboosts\\.social/.test(u) ? m : '${RELAY}'; };
        // The path says to the relay which device it is.
        const at = (u) => (u.startsWith('${RELAY}') ? '${RELAY}/${name}' : u);
        window.WebSocket = class extends Real { constructor(u, p) { super(window.__off ? 'ws://127.0.0.1:9/' : at(named(u)), p); window.__sockets.push(this); } };
        Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => !window.__off }); }` });
    const { js, until, tap, setup, open } = d;
    // The rows come after the page: with the switch off no bar says that they are there.
    const press = async (el) => { await until(`!!${el}`, 5000); await js(`${el}?.scrollIntoView({ block: 'center' }); 1`); await tap(el); };
    const button = (label) => `[...document.querySelectorAll('main button, button')].find((b) => b.getAttribute('aria-label') === ${JSON.stringify(label)})`;
    return Object.assign(d, {
      state,
      /** `queue`: what is on the device already. `on`: the switch was on before. */
      async setup(p, { queue = [], on = false, extra = {}, ...o } = {}) {
        state.feedDown = false; state.unknown.clear(); state.asked = {};
        return setup(p, { ...o, extra: { ...(queue.length ? { [`bmb:listen_queue:${p.npub}`]: JSON.stringify(queue) } : {}), ...(on ? { [`bmb:queue_sync:${p.npub}`]: o.kind ?? 'bunker' } : {}), ...extra } });
      },
      async listen() { await open('/listen'); return until(`!!document.querySelector('[data-queue-sync-bar]') || /Up Next/i.test(document.body.innerText)`, 20000); },
      /** Up Next on screen, by number. */
      queue: () => js(`[...document.querySelectorAll('main ul > li, ul > li')].filter((li) => li.querySelector('button[aria-label$=" from the queue"]')).map((li) => Number((/(?:Sync item|item-) ?(\\d+)/.exec(li.innerText) ?? [])[1] ?? -1))`),
      disk: (npub = d.p.npub) => js(`(JSON.parse(localStorage.getItem('bmb:listen_queue:${npub}') ?? '[]')).map((i) => Number(i.episode.guid.split('-').at(-1)))`),
      log: () => js(`(JSON.parse(localStorage.getItem('bmb:queue_log:${d.p.npub}') ?? '{"log":[]}').log.length)`),
      sw: () => js(`localStorage.getItem('bmb:queue_sync:${d.p.npub}')`),
      bar: () => js(`document.querySelector('[data-queue-sync-bar]')?.innerText ?? null`),
      press, button,
      /** On a phone the arrows are behind the row's ⋯, whose menu stays open. */
      async move(k, way) {
        const arrow = `[...document.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === 'Move Sync item ${k} ${way}' && b.getBoundingClientRect().width)`;
        if (await js(`!!${arrow}`)) return press(arrow);
        await press(button(`More actions for Sync item ${k}`)); await until(`!!${arrow}`, 5000); await tap(arrow);
        await js(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); 1`);
      },
      up: (k) => d.move(k, 'up'),
      down: (k) => d.move(k, 'down'),
      del: (k) => press(button(`Remove Sync item ${k} from the queue`)),
      async clear() { await press(button('Clear the queue')); await press(`(${button('Confirm clear on all devices: the queue')} ?? ${button('Confirm clearing the queue')})`); },
      /** Adds from the show's page, then Up Next again. */
      async add(...ks) {
        await open(`/?podcast=${ROWS.get(ks[0]).podcastGuid}`);
        for (const k of ks) {
          const [more, add] = [button(`More actions for Sync item ${k}`), button(`Add Sync item ${k} to the queue`)];
          await until(`!!${more}`, 20000); await press(more);
          if (!(await until(`!!${add}`, 5000))) throw new Error(`no ADD TO QUEUE for ${k}`);
          await press(add); await wait(150);
        }
        await d.listen();
      },
      net: (up) => js(`(() => { window.__off = ${!up}; sessionStorage.setItem('e2e:off', ${up} ? '0' : '1'); if (window.__off) for (const s of window.__sockets) try { s.close(); } catch {} window.dispatchEvent(new Event(${up} ? 'online' : 'offline')); return 1; })()`),
      row: () => js(`${SWITCH}?.getAttribute('data-queue-sync') ?? null`),
      rowText: () => js(`${SWITCH}?.textContent ?? ''`),
      flip: () => press(SWITCH),
      /** "Copies on Nostr", and REMOVE FROM NOSTR of the queue. */
      async removeCopy() {
        const b = `document.querySelector('[data-queue-remove] button')`;
        if (!(await js(`!!${b}`))) { await press(`document.querySelector('[data-menu-row="copies"]')`); await until(`!!${b}`, 5000); }
        await press(b);
      },
      async turnOn() {
        const opened = await d.settings(); await d.flip();
        const ok = await till(async () => ['on', 'press'].includes(await d.row()), 25000);
        if (!ok) t.ok(`${name}: the switch comes on`, false, `${opened} ${await d.row()} ${await d.rowText()} ${d.s.calls}`);
      },
      said: async () => `${d.name}: ${JSON.stringify({ sw: await d.sw(), bar: await d.bar(), queue: await d.queue(), log: await d.log(), calls: d.s.calls, held: held(d.p) ? list(d.p) : null })}`,
    });
  }
  const phone = await device('phone', 390);
  const mac = await device('mac', 1280);
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const shows = (d, want, ms = 15000) => till(async () => same(await d.queue(), want), ms);
  const holds = (p, want, ms = 15000) => till(() => !!held(p) && same(list(p), want), ms);
  /** Both devices on, with `ks` on both and nothing waiting. */
  async function pair(ks, p = person()) {
    plant(p, ks.map(entry), now() - 100);
    await phone.setup(p, { queue: rows(...ks), on: true }); await mac.setup(p, { queue: rows(...ks), on: true });
    await Promise.all([phone.listen(), mac.listen()]);
    await till(async () => /Up to date/.test(await phone.bar() ?? '') && /Up to date/.test(await mac.bar() ?? ''), 20000);
    arrived = [];
    return p;
  }

  const sections = {
    async first() {
      console.log('\nfirst: the switch comes on, on the phone and then on the computer');
      const me = person();
      await phone.setup(me, { queue: rows(1, 2, 3) }); await mac.setup(me, { queue: rows(4, 2, 5) });
      reads = {}; await phone.listen(); await wait(4000);
      t.equal('off at first: no read, no request, nothing on Up Next', [reads, phone.s.calls.length, arrived.length, await phone.bar()], [{}, 0, 0, null]);
      await phone.settings(); await phone.js(`${SWITCH}.scrollIntoView({ block: 'center' }); 1`); await wait(300); await phone.shot('switch-off');
      t.equal('the switch is there, and off', await phone.row(), 'off');
      await phone.flip();
      t.ok('it tests the signer, and comes on', await till(async () => (await phone.row()) === 'on', 20000), await phone.said());
      t.ok('the list goes out, in the order of the phone', await holds(me, [1, 2, 3]), await phone.said());
      await phone.shot('switch-on');
      const e = held(me);
      t.equal('the open part names nothing', [e.kind, e.tags], [LIST, [D, ['alt', 'PC 2.0 Up Next queue (private)']]]);
      t.equal('the private part holds pairs of guids only', tagsOf(me), [1, 2, 3].map(entry));
      const tested = phone.s.calls.length;
      t.equal('the test is six requests, the first list two', tested, 8);
      await mac.listen(); await mac.turnOn();
      t.ok('the computer adds its own under it, with no doubles', await holds(me, [1, 2, 3, 4, 5]), await mac.said());
      await mac.listen();
      t.ok('...and shows all of them', await shows(mac, [1, 2, 3, 4, 5]), await mac.said());
      await phone.listen();
      t.ok('the phone shows them too', await shows(phone, [1, 2, 3, 4, 5]), await phone.said());
      t.ok('with titles from the feed', await till(async () => /Sync item 5/.test(await phone.js('document.body.innerText')) && !(await phone.js(`!!document.querySelector('[data-queue-unloaded]')`))), await phone.said());
      await phone.shot('queue-after-join'); await mac.shot('queue-after-join');
      await wait(3000); const calls = phone.s.calls.length; const n = arrived.length;
      await phone.listen(); await wait(4000);
      t.equal('opening the app again asks nothing and writes nothing', [phone.s.calls.length, arrived.length - n], [0, 0]);
      t.ok('one request on the phone for the new list', calls <= 1, String(calls));
    },
    async joined() {
      console.log('\njoined: the app says how many a device brought');
      const me = person(); plant(me, [1, 2].map(entry), now() - 50);
      const theirs = store(finalizeEvent({ kind: LIST, created_at: now(), tags: [['d', 'onlyboosts-radio']], content: nip44.v2.encrypt(JSON.stringify([entry(50)]), own(me)) }, me.sk));
      await mac.setup(me, { queue: rows(2, 7, 8) }); await mac.listen(); await mac.turnOn();
      await holds(me, [1, 2, 7, 8]);
      await mac.leave();
      const said = () => mac.js(`document.querySelector('[data-queue-joined]')?.innerText ?? ''`);
      t.ok('two went under the queue that was there', await till(async () => /^2 episodes/.test(await said())), await said());
      await mac.shot('queue-joined');
      await mac.press(`document.querySelector('[data-queue-joined] button')`);
      t.equal('OK takes the line away', await said(), '');
      t.equal('the queue of another app stays as it is, and is not read into this one', [relay.events.has(theirs.id), list(me)], [true, [1, 2, 7, 8]]);
    },
    async change() {
      console.log('\nchange: add on the phone, move and delete on the computer');
      const me = await pair([1, 2, 3, 4]);
      await phone.add(70);
      t.ok('an add on the phone comes to the computer by itself', await shows(mac, [1, 2, 3, 4, 70], 20000), await mac.said());
      t.equal('...with two requests on the phone', phone.s.calls.filter((c) => c !== 'nip44_decrypt'), ['nip44_encrypt', 'sign_event']);
      await mac.up(4); await wait(300); await mac.up(4); await wait(300); await mac.del(1);
      t.ok('two moves and a delete, one after the other', await shows(mac, [4, 2, 3, 70], 3000), await mac.said());
      arrived = [];
      t.ok('...go to the phone', await shows(phone, [4, 2, 3, 70], 20000), await phone.said());
      t.equal('...as ONE list', arrived.length, 1);
      await mac.clear();
      t.ok('CLEAR on the computer clears the phone', await shows(phone, [], 20000), await phone.said());
      t.equal('an empty list is no closed list', [held(me).tags.some((x) => x[0] === 'deleted'), await phone.sw()], [false, 'bunker']);
    },
    async same() {
      console.log('\nsame: both change at the same moment');
      const me = await pair([1, 2, 3, 4]);
      await Promise.all([phone.del(2), mac.down(1)]); await wait(200);
      await Promise.all([phone.up(4), mac.del(3)]);
      const both = async () => { const a = await phone.queue(); return same(a, await mac.queue()) && same(a, list(me)) ? a : null; };
      t.ok('both show the same in the end', await till(async () => { const q = await both(); return !!q && !q.includes(2) && !q.includes(3); }, 50000), `${await phone.said()} ${await mac.said()}`);
      t.equal('nothing is lost: 1 and 4 are there', [...(await phone.queue())].sort(), [1, 4]);
      await wait(8000);
      t.ok('...and it stands', !!(await both()));
      t.ok('they do not go on writing', arrived.length <= 6, String(arrived.length));
    },
    async offline() {
      console.log('\noffline: the phone has no network, both change, and it is back');
      const me = await pair([1, 2, 3, 4, 5]);
      await phone.net(false);
      await phone.del(1); await phone.up(5); await wait(4500);
      t.ok('the change waits on the phone, and the phone says so', /wait on this device|No good answer/.test(await phone.bar() ?? ''), String(await phone.bar()));
      t.equal('nothing went out', arrived.length, 0);
      await mac.del(2); await mac.add(70); await holds(me, [1, 3, 4, 5, 70]);
      await phone.net(true); await phone.front();
      t.ok('back: first read, then send. Both changes hold', await shows(phone, [3, 5, 4, 70], 25000), await phone.said());
      t.ok('...on the computer too', await shows(mac, [3, 5, 4, 70], 15000), await mac.said());
      t.equal('no change is left', (await till(async () => (await phone.log()) === 0, 40000)), true);
    },
    async silent() {
      console.log('\nsilent: no relay answers');
      const me = person(); plant(me, [], now() - 100);
      await phone.setup(me, { queue: rows(1, 2, 3), on: true });
      relayDown = true; await phone.listen(); await wait(3000); await phone.del(2); await wait(12000);
      t.equal('the queue stays as the listener left it', await phone.queue(), [1, 3]);
      t.equal('nothing was signed', phone.s.kinds, []);
      t.ok('the app says why', /No good answer/.test(await phone.bar() ?? ''), String(await phone.bar()));
      await phone.shot('queue-no-relay');
      relayDown = false; refuse = true; await mac.setup(me, { queue: rows(6), extra: { [`bmb:queue_log:${me.npub}`]: JSON.stringify({ log: [], turn: 'on', staleSince: null }) }, on: true });
      relay.events.clear(); await mac.listen(); await wait(6000);
      t.equal('a relay that refuses the list: the queue stays', [await mac.queue(), /did not take/.test(await mac.bar() ?? '')], [[6], true]);
      refuse = false; await mac.front();
      t.ok('...and goes out when it takes it', await holds(me, [6], 20000), await mac.said());
    },
    async lost() {
      console.log('\nlost: the relay lost the list, or gives an old one');
      const me = await pair([1, 2, 3]);
      await mac.close();
      await phone.del(1); await holds(me, [2, 3]); await wait(1000);
      const mine = held(me);
      plant(me, [1, 2, 3, 4].map(entry), now() - 5000); await phone.front(); await wait(4000);
      t.equal('an older list changes nothing on screen', await phone.queue(), [2, 3]);
      relay.events.clear(); await phone.front(); await wait(3000);
      t.equal('"none" is not believed either', await phone.queue(), [2, 3]);
      t.ok('after a minute of it, the same signed list goes back', await till(() => held(me)?.id === mine.id, 85000), JSON.stringify(held(me)));
      t.equal('...with no request to the signer', phone.s.calls, []);
      await phone.settings(); await phone.flip(); await till(async () => (await phone.sw()) === null); plant(me, [1, 2].map(entry), now() - 5000);
      await phone.removeCopy();
      t.ok('REMOVE FROM NOSTR also goes over an old list, when the newest is lost', await till(() => held(me)?.tags.some((x) => x[0] === 'deleted'), 20000), JSON.stringify(held(me)?.tags));
    },
    async back() {
      console.log('\nback: what was played or deleted does not come back');
      const me = await pair([1, 2, 3, 4]);
      await phone.press(`(${phone.button('Play Sync item 1')} ?? ${phone.button('Resume Sync item 1')})`);
      await phone.until(`(() => { const a = ${AU}; return !!a && !a.paused && a.currentTime > 0.3; })()`, 15000);
      await mac.net(false);
      await phone.js(`(() => { const i = document.querySelector('${MINI_BAR} input[type="range"]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, 1799); i.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
      t.ok('the end of an episode takes it off the list', await holds(me, [2, 3, 4], 20000), await phone.said());
      t.ok('...and the next one plays', await phone.until(`!${AU}.paused && /k=2/.test(${AU}.currentSrc)`, 8000));
      await phone.del(4); await holds(me, [2, 3]);
      await mac.up(3); await wait(300); // a change of an old copy, that still holds 1 and 4
      await mac.net(true); await mac.front();
      t.ok('a device with an old copy changes: 1 and 4 stay away', await till(async () => same(await mac.queue(), list(me)) && same([...list(me)].sort(), [2, 3]), 25000), await mac.said());
      await wait(36000);
      t.equal('...also half a minute later', [[...(await phone.queue())].sort(), [...(await mac.queue())].sort()], [[2, 3], [2, 3]]);
    },
    async sound() {
      console.log('\nsound: the list never starts, stops or changes what plays');
      const me = await pair([1, 2, 3]);
      await phone.press(`(${phone.button('Play Sync item 1')} ?? ${phone.button('Resume Sync item 1')})`);
      await phone.until(`(() => { const a = ${AU}; return !!a && !a.paused && a.currentTime > 0.3; })()`, 15000);
      const played = await phone.js('window.__played');
      await mac.del(1);
      t.ok('the computer deletes what the phone plays', await shows(phone, [2, 3], 20000), await phone.said());
      await wait(1500);
      t.equal('it plays on, with no new start', [await phone.js(`!${AU}.paused && /k=1/.test(${AU}.currentSrc)`), await phone.js('window.__played')], [true, played]);
      t.equal('the computer made no sound', await mac.js('window.__played'), 0);
      await holds(me, [2, 3]);
    },
    async top() {
      console.log('\ntop: what plays is first, on each device (#1064)');
      const me = await pair([1, 2, 3, 4]);
      const play = async (d, k) => { await d.press(`(${d.button(`Play Sync item ${k}`)} ?? ${d.button(`Resume Sync item ${k}`)})`); return d.until(`(() => { const a = ${AU}; return !!a && !a.paused && a.currentTime > 0.2 && /k=${k}(\\D|$)/.test(a.currentSrc); })()`, 15000); };
      await play(phone, 3);
      t.equal('the phone plays item 3: it is on top there', await phone.queue(), [3, 1, 2, 4]);
      t.ok('...and the order comes to the computer', await shows(mac, [3, 1, 2, 4], 20000), await mac.said());
      t.equal('...as one list', arrived.length, 1);
      await mac.press(mac.button('Play next: Sync item 4'));
      t.ok('PLAY NEXT on the computer comes to the phone', await shows(phone, [3, 4, 1, 2], 20000) || same(await phone.queue(), [3, 1, 4, 2]), await phone.said());
      await holds(me, await phone.queue()); await wait(1000); arrived = []; const played = await phone.js('window.__played');
      await play(mac, 2);
      t.ok('the computer plays item 2: it is the first of the list', await till(() => list(me)[0] === 2, 20000), await mac.said());
      await wait(3000);
      t.equal('the phone still shows first what plays there, and says nothing of it', [(await phone.queue()).slice(0, 2), arrived.length], [[3, 2], 1]);
      t.equal('...and plays on with no new start', [await phone.js(`!${AU}.paused && /k=3/.test(${AU}.currentSrc)`), await phone.js('window.__played')], [true, played]);
      await wait(8000);
      t.equal('two devices that play do not answer each other', arrived.length, 1);
      // The list has 2 above 3, the phone shows 3 first: a press there counts from its screen.
      const rest = list(me).filter((k) => k !== 2 && k !== 3); const last = rest.at(-1);
      arrived = []; await phone.press(phone.button(`Play next: Sync item ${last}`));
      const want = [3, last, 2, ...rest.slice(0, -1)];
      t.equal('PLAY NEXT on the phone, over an order that only its screen has', await phone.queue(), want);
      t.ok('...goes out as it shows', await till(() => same(list(me), want), 20000), JSON.stringify(list(me)));
      await wait(3000);
      t.equal('...and stays on the phone', await phone.queue(), want);
      await mac.press(mac.button(`Play next: Sync item ${rest[0]}`));
      t.ok('the computer, which plays 2, does so too', await till(() => same(list(me), [2, rest[0], 3, last]), 20000), JSON.stringify(list(me)));
      t.ok('...and the phone shows 3 above it', await shows(phone, [3, 2, rest[0], last], 20000), JSON.stringify(await phone.queue()));
      const seen = await phone.queue(); await phone.up(seen[3]);
      const up = [seen[0], seen[1], seen[3], seen[2]];
      t.ok('an arrow does the same', await till(() => same(list(me), up), 20000), JSON.stringify([seen, list(me)]));
      await wait(3000);
      t.equal('...and stays', await phone.queue(), up);
      // The computer shows 2 above 3: a tap that starts another row leaves 2 directly under it.
      await play(mac, up[2]); const tapped = [up[2], 2, 3, up[3]];
      t.equal('a tap on the computer: what played is directly under it', await mac.queue(), tapped);
      t.ok('...and that goes out as it shows', await till(() => same(list(me), tapped), 20000), JSON.stringify(list(me)));
      await wait(3000);
      t.equal('...and stays', await mac.queue(), tapped);
    },
    async notes() {
      console.log('\nnotes: "+ Queue" in another app of the same person (kind 8334)');
      const me = await pair([1, 2, 3]);
      await phone.press(`(${phone.button('Play Sync item 1')} ?? ${phone.button('Resume Sync item 1')})`);
      await phone.until(`(() => { const a = ${AU}; return !!a && !a.paused && a.currentTime > 0.3; })()`, 15000);
      const played = await phone.js('window.__played'); await wait(5000); arrived = []; phone.s.calls.length = 0; mac.s.calls.length = 0;
      await note(me, 7);
      t.ok('it goes to the bottom, on both devices', await shows(phone, [1, 2, 3, 7], 20000) && await shows(mac, [1, 2, 3, 7], 20000), `${await phone.said()} ${await mac.said()}`);
      await wait(6000);
      const asked = [...phone.s.calls, ...mac.s.calls];
      // Each waits a random 1 to 5 s first. Now and then both take it at one moment: then the relay
      // keeps one list, and the other device reads that one. Never more than eight requests.
      console.log(`   requests: ${asked.length}, lists: ${arrived.length}`);
      t.ok('it is on the list one time, and the two devices asked their signers eight times at most', list(me).filter((k) => k === 7).length === 1 && arrived.length <= 2 && asked.length <= 8, `${arrived.length} ${asked}`);
      t.equal('the entry names the app, and nothing of it stands outside', [tagsOf(me).filter((x) => x[0] === 'i').at(-1), tagsOf(me).filter((x) => x[0] === 'taken').length, held(me).tags.some((x) => x[0] === 'taken' || x[0] === 'i')], [[...entry(7), 'E2E Radio'], 1, false]);
      t.ok('the row loads from its feed, and says where it comes from', await phone.until(`/Sync item 7[\\s\\S]*Added from E2E Radio/.test(document.body.innerText)`, 15000), await phone.js('document.body.innerText'));
      await phone.shot('queue-note'); await mac.shot('queue-note');
      await note(me, 8, { position: 'next' });
      t.ok('"next" goes right behind what plays', await shows(phone, [1, 8, 2, 3, 7], 20000) && await shows(mac, [1, 8, 2, 3, 7], 20000), `${await phone.said()} ${await mac.said()}`);
      await note(me, 3, { position: 'next' });
      t.ok('"next" for one that is there moves it', await shows(phone, [1, 3, 8, 2, 7], 20000), await phone.said());
      t.equal('no note touched the sound', [await phone.js(`!${AU}.paused && /k=1/.test(${AU}.currentSrc)`), await phone.js('window.__played')], [true, played]);
      await phone.del(8); await holds(me, [1, 3, 2, 7]); await wait(1000);
      // Nothing for this queue in any of them.
      arrived = []; phone.s.calls.length = 0; mac.s.calls.length = 0;
      await note(me, 9, { to: `32334:${me.pk}:onlyboosts-radio` });
      await note(me, 9, { inner: [['action', 'remove'], ['a', `32334:${me.pk}:boostmebitch`], entry(1)] });
      await note(me, 9, { content: 'no text of ours' });
      await note(me, 9, { at: now() - 31 * 86_400 });
      // The wallet backups are encrypted to the same key, and anybody can copy their ciphertext.
      await note(me, 9, { content: nip44.v2.encrypt('twelve words of a wallet', own(me)) });
      await wait(9000);
      t.equal('one for another queue, another word, a broken one, an old one: nothing changes', [await phone.queue(), arrived.length, await phone.sw(), await mac.sw()], [[1, 3, 2, 7], 0, 'bunker', 'bunker']);
      const disk = await phone.js(`localStorage.getItem('bmb:queue_notes:${me.npub}')`);
      t.equal('...and what is no add note for this queue does not stay on the device', [/twelve words|remove|onlyboosts/.test(disk), Object.values(JSON.parse(disk)).filter((n) => n.text === '').length >= 3], [false, true]);
      t.ok('...and only the three that could open were opened, one time each', [phone, mac].every((d) => d.s.calls.length <= 4 && d.s.calls.every((c) => c === 'nip44_decrypt')), `${phone.s.calls} / ${mac.s.calls}`);
      await phone.listen(); await wait(5000);
      t.equal('after a reload no note is opened again, and what was deleted stays away', [phone.s.calls, await phone.queue()], [[], [1, 3, 2, 7]]);
      await note(me, 8);
      t.ok('a new press for it brings it back', await shows(phone, [1, 3, 2, 7, 8], 20000), await phone.said());
    },
    async notes2() {
      console.log('\nnotes2: a note and a device with no network, a full queue, and a signer that asks each time');
      const me = await pair([1, 2, 3]);
      await phone.net(false); await phone.del(3); await wait(1500);
      await note(me, 3); // pressed after that deletion
      t.ok('the computer takes the note for one that is there', await till(() => tagsOf(me).some((x) => x[0] === 'taken'), 20000), await mac.said());
      noNotes = true; await phone.net(true); await phone.front();
      t.ok('back, and the relays do not give the note: the episode stays, on the list and on the screen', await shows(phone, [1, 2, 3], 25000) && same(list(me), [1, 2, 3]), await phone.said());
      await wait(6000); t.equal('...and the deletion waits', [await phone.log(), list(me)], [1, [1, 2, 3]]);
      t.ok('...and the app says why', await till(async () => /A deletion waits until what you added in another app is read/.test(await phone.bar() ?? ''), 8000), String(await phone.bar()));
      noNotes = false; await phone.front();
      t.ok('the note is there: the press is later than the deletion, and stands', await till(async () => (await phone.log()) === 0, 30000) && await shows(phone, [1, 2, 3], 5000), await phone.said());
      t.ok('...on the list too', await till(async () => (await phone.log()) === 0, 40000) && same(list(me), [1, 2, 3]), await phone.said());

      // The same, but the relays have lost the note: nothing says that the press was for this one.
      const him = await pair([1, 2, 3]);
      await phone.net(false); await phone.del(2); await wait(1500);
      const lost = await note(him, 2);
      t.ok('the computer takes another one', await till(() => tagsOf(him).some((x) => x[0] === 'taken'), 20000), await mac.said());
      for (const [k, e] of relay.events) if (e.id === lost.id) relay.events.delete(k);
      await phone.net(true); await phone.front();
      t.ok('no relay has the note any more: the deletion goes out', await holds(him, [1, 3], 30000) && await shows(phone, [1, 3], 5000), await phone.said());

      const you = await pair(seq(50));
      await note(you, 60);
      t.ok('a full queue: it waits, and the app says so', await phone.until(`/1 episode that you added in another app waits: your queue is full/.test(document.querySelector('[data-queue-no-room]')?.innerText ?? '')`, 20000), await phone.bar());
      t.equal('...and nothing is pushed off', [(await phone.queue()).length, list(you).length], [50, 50]);
      await phone.shot('queue-note-full'); await mac.shot('queue-note-full');
      await phone.del(5);
      t.ok('one deleted makes room', await till(async () => (await phone.queue()).at(-1) === 60 && (await phone.queue()).length === 50, 20000), await phone.said());
      t.equal('...and the line is gone', await phone.js(`!!document.querySelector('[data-queue-no-room]')`), false);

      const she = person(); plant(she, [1, 2].map(entry), now() - 100); await note(she, 4, { position: 'next' });
      await phone.setup(she, { queue: rows(1, 2), extra: { [`bmb:queue_sync:${she.npub}`]: 'press', [`bmb:queue_log:${she.npub}`]: JSON.stringify({ log: [], turn: null, staleSince: null }) } });
      await phone.listen(); await wait(4000);
      t.equal('a signer that asks: nothing by itself', [phone.s.calls, await phone.queue()], [[], [1, 2]]);
      await phone.press(`document.querySelector('[data-queue-sync-press]')`);
      t.ok('one press gets the note too', await shows(phone, [1, 4, 2], 20000) && await holds(she, [1, 4, 2]), await phone.said());
      t.equal('...with four requests', phone.s.calls, ['nip44_decrypt', 'nip44_decrypt', 'nip44_encrypt', 'sign_event']);
      // One that cannot open (another app used a wrong key), older than a good one.
      const line = (d, name) => d.js(`document.querySelector('[data-queue-${name}]')?.innerText ?? ''`);
      await phone.until(`!document.querySelector('[data-queue-sync-press]').disabled`, 10000);
      await note(she, 5, { at: now() - 30, content: nip44.v2.encrypt('x'.repeat(200), own(person())) }); await note(she, 6);
      await phone.press(`document.querySelector('[data-queue-sync-press]')`);
      t.ok('one that does not open: the app says so', await till(async () => /not read yet\. SYNC QUEUE tries again/.test(await line(phone, 'unread')), 20000), String(await phone.bar()));
      await phone.shot('queue-note-unread');
      await phone.press(`document.querySelector('[data-queue-sync-press]')`);
      t.ok('...and the next press gets the one behind it', await shows(phone, [1, 4, 2, 6], 20000) && await holds(she, [1, 4, 2, 6]), await phone.said());
      for (let i = 0; i < 2; i++) { await phone.until(`!document.querySelector('[data-queue-sync-press]').disabled`, 10000); phone.s.calls.length = 0; await phone.press(`document.querySelector('[data-queue-sync-press]')`); await till(() => phone.s.calls.length > 0, 10000); await wait(1500); }
      t.equal('however often: each press asks for it one time, and the app never says that all is done', [phone.s.calls, /not read yet/.test(await line(phone, 'unread')), /Done|Up to date/.test(await phone.bar() ?? '')], [['nip44_decrypt'], true, false]);
      // A full queue with this signer, pressed while the page still connects to it: after a deletion the line does not ask for one more.
      const full = person(); plant(full, seq(50).map(entry), now() - 100); await note(full, 60);
      await phone.setup(full, { queue: rows(...seq(50)), extra: { [`bmb:queue_sync:${full.npub}`]: 'press', [`bmb:queue_log:${full.npub}`]: JSON.stringify({ log: [], turn: null, staleSince: null }) } });
      await phone.listen(); await phone.press(`document.querySelector('[data-queue-sync-press]')`);
      t.ok('a full queue and a signer that asks: the app says so', await till(async () => /your queue is full/.test(await line(phone, 'no-room')), 20000), String(await phone.bar()));
      await phone.del(5);
      t.ok('one deleted: it says what the button does', await till(async () => /waits\. SYNC QUEUE gets/.test(await line(phone, 'no-room')), 5000), String(await phone.bar()));
      await phone.shot('queue-note-press');
      await phone.press(`document.querySelector('[data-queue-sync-press]')`);
      t.ok('...and the button gets it', await till(async () => (await phone.queue()).at(-1) === 60 && (await line(phone, 'no-room')) === '', 20000), String(await phone.bar()));
    },
    async notes3() {
      console.log('\nnotes3: a signer that answers by itself is gone when a note comes');
      const me = person(); plant(me, [1, 2].map(entry), now() - 100);
      await phone.setup(me, { queue: rows(1, 2), on: true }); await phone.listen();
      await phone.until(`/Up to date/.test(document.querySelector('[data-queue-sync-bar]')?.innerText ?? '')`, 20000);
      phone.s.mode = 'dead'; await note(me, 4);
      const line = `document.querySelector('[data-queue-unread]')?.innerText ?? ''`;
      t.ok('the app says that something is not read, and does not call it done', await till(async () => /not read yet\. The app tries again/.test(await phone.js(line)), 45000), await phone.said());
      const key = `bmb:queue_notes:${me.npub}`;
      t.equal('...and a signer that is not there says nothing about the note', await phone.js(`(Object.values(JSON.parse(localStorage.getItem('${key}') ?? '{}'))[0]?.fails ?? 0)`), 0);
      phone.s.mode = 'ok';
      // Five minutes later, by the clock of the record.
      await phone.js(`(() => { const v = JSON.parse(localStorage.getItem('${key}') ?? '{}'); for (const n of Object.values(v)) n.openedAt -= 400; localStorage.setItem('${key}', JSON.stringify(v)); return 1; })()`);
      await phone.listen();
      t.ok('the signer is back: the episode comes, and the line goes', await shows(phone, [1, 2, 4], 45000) && await till(async () => (await phone.js(line)) === '', 10000), await phone.said());
    },
    async no() {
      console.log('\nno: the signer says no, then does not answer');
      const me = await pair([1, 2, 3, 4]);
      phone.s.mode = 'no'; phone.s.calls.length = 0;
      await phone.del(1); await till(async () => (await phone.sw()) !== 'bunker', 25000);
      t.equal('one no: one request, one strike, and the change stays here', [phone.s.calls.length, await phone.sw(), await phone.queue(), await phone.log()], [1, 'bunker:1', [2, 3, 4], 1]);
      t.ok('no window asks for an approval', !(await phone.js(`/approv/i.test(document.body.innerText)`)));
      phone.s.mode = 'silent'; await wait(31000); await phone.front();
      t.ok('two in a row: it stops', await till(async () => (await phone.sw()) === 'stopped', 30000), await phone.said());
      phone.s.calls.length = 0; phone.s.mode = 'ok'; await phone.front(); await wait(3000);
      t.equal('...and asks nothing more', phone.s.calls, []);
      await phone.del(2); await phone.shot('queue-stopped');
      await mac.del(3); await holds(me, [1, 2, 4]);
      await phone.press(`document.querySelector('[data-queue-sync-press]')`);
      t.ok('SYNC QUEUE sends what waited, and nothing comes back', await shows(phone, [4], 20000) && await holds(me, [4]), await phone.said());
      await phone.settings(); phone.s.calls.length = 0;
      await phone.press(`document.querySelector('[data-queue-sync-off]')`);
      t.ok('TURN SYNC OFF is a way out that asks the signer nothing', await till(async () => (await phone.sw()) === null, 5000) && phone.s.calls.length === 0 && same(await phone.disk(), [4]), `${await phone.said()} disk ${JSON.stringify(await phone.disk())}`);
    },
    async asks() {
      console.log('\nasks: a signer that asks its person each time');
      const me = person(); plant(me, [1, 2].map(entry), now() - 100);
      await phone.setup(me, { queue: rows(3) }); phone.s.delay = 6000;
      await phone.listen(); await phone.settings(); await phone.flip();
      t.ok('the switch comes on, with a button', await till(async () => (await phone.row()) === 'press', 60000), await phone.said());
      await phone.shot('switch-button'); phone.s.delay = 0;
      await phone.listen(); await wait(4000);
      t.equal('nothing by itself: no request, and the queue as it was', [phone.s.calls.length, await phone.queue()], [0, [3]]);
      await phone.press(`document.querySelector('[data-queue-sync-press]')`);
      t.ok('one press reads and sends', await shows(phone, [1, 2, 3], 20000) && await holds(me, [1, 2, 3]), await phone.said());
      t.equal('...with three requests', phone.s.calls, ['nip44_decrypt', 'nip44_encrypt', 'sign_event']);
      phone.s.calls.length = 0; arrived = [];
      await phone.del(1); await wait(200); await phone.up(3); await wait(5000);
      t.ok('changes wait, and the app says how many', /^SYNC QUEUE\s+2 changes are not sent/.test((await phone.bar() ?? '').trim()) && phone.s.calls.length === 0, String(await phone.bar()));
      await phone.shot('queue-press');
      await phone.press(`document.querySelector('[data-queue-sync-press]')`);
      t.ok('one press sends them together', await holds(me, [3, 2]), await phone.said());
      t.equal('...in one list, with two requests', [arrived.length, phone.s.calls], [1, ['nip44_encrypt', 'sign_event']]);
    },
    async old() {
      console.log('\nold: a saved queue of 60 items, from before this version');
      const me = person(); const all = seq(60);
      await phone.setup(me, { queue: rows(...all) }); await phone.listen();
      t.ok('with the switch off all 60 are there', await shows(phone, all), String((await phone.queue()).length));
      await phone.up(59); await wait(300); await phone.down(59); await wait(300);
      t.equal('...and a change on disk keeps them', (await phone.disk()).length, 60);
      await phone.turnOn();
      t.ok('the switch sends all 60', await till(() => list(me).length === 60), await phone.said());
      await mac.setup(me); await mac.listen(); await mac.turnOn();
      // Not away while the app reads the feed: Chrome ends that read, and the page that goes asks for its rows one by one.
      await till(() => mac.js(`(JSON.parse(localStorage.getItem('bmb:listen_queue:${me.npub}') ?? '[]')).filter((i) => !i.episode.unresolved).length === 60`), 20000);
      await mac.listen();
      t.ok('the computer gets all 60', await shows(mac, all, 20000), String((await mac.queue()).length));
      t.ok('...and loads them', await till(async () => !(await mac.js(`!!document.querySelector('[data-queue-unloaded]')`)), 20000));
      t.ok('...with one question and one read for the show, not one for each row', mac.state.asked['/api/by-guid'] <= 3 && mac.state.asked['/api/feed'] <= 3 && !mac.state.asked['/api/episode-by-guid'], JSON.stringify(mac.state.asked));
      await mac.add(71);
      t.equal('only a new add is refused', [(await mac.disk()).length, (await mac.disk()).includes(71)], [60, false]);
      await mac.del(0); await phone.listen();
      t.ok('a delete goes on', await till(async () => (await phone.queue()).length === 59, 20000), await phone.said());
    },
    async off() {
      console.log('\noff: the switch goes off on one device');
      const me = await pair([1, 2, 3]);
      await phone.settings(); await phone.flip(); await till(async () => (await phone.sw()) === null);
      t.ok('both devices read the list while both are on', reads['/phone'] > 0 && reads['/mac'] > 0, JSON.stringify(reads));
      reads = {}; phone.s.calls.length = 0; await phone.listen();
      await phone.del(1); await wait(5000);
      // The computer is still on, and may read.
      t.equal('it reads nothing, asks nothing, sends nothing', [reads['/phone'] ?? 0, phone.s.calls.length, arrived.length, await phone.queue()], [0, 0, 0, [2, 3]]);
      await mac.del(2); await holds(me, [1, 3]);
      t.equal('the computer goes on, and the phone keeps its own', [await mac.queue(), await phone.queue()], [[1, 3], [2, 3]]);
      // Off is also what "remove" needs.
      await phone.settings();
      await phone.removeCopy();
      t.ok('REMOVE FROM NOSTR writes a closed list', await till(() => held(me)?.tags.some((x) => x[0] === 'deleted' && x[1] === '1') && held(me).content === '', 20000), JSON.stringify(held(me)?.tags));
      t.ok('the computer stops, and keeps its queue', await till(async () => (await mac.sw()) === null, 20000) && same(await mac.queue(), [1, 3]), await mac.said());
      t.ok('...and says why', /removed from Nostr on another device/.test(await mac.js('document.body.innerText')));
      await mac.shot('queue-closed');
      // A relay that missed the closed list and still holds an old one, and another press.
      const closed = held(me); relay.events.clear(); const old = plant(me, [entry(1)], now() - 5000); phone.s.calls.length = 0;
      await phone.listen(); await phone.settings(); await phone.removeCopy();
      t.ok('pressed again: an old list that a relay kept goes too, with no signer request', await till(() => held(me)?.id === closed.id, 20000) && phone.s.calls.length === 0, `${old?.id} ${held(me)?.id} ${phone.s.calls}`);
    },
    async accounts() {
      console.log('\naccounts: two people on one device, and a sign out');
      const me = await pair([1, 2]); const you = person();
      await phone.js(`localStorage.setItem('bmb:listen_queue:guest', ${JSON.stringify(JSON.stringify(rows(7)))}); 1`);
      await phone.net(false); await phone.del(1); await wait(300);
      // Another person signs in on this device, with a queue of their own.
      const kept = await phone.js(`JSON.stringify(Object.fromEntries(Object.entries(localStorage).filter(([k]) => k.includes('${me.npub}'))))`);
      await phone.setup(you, { queue: rows(5), on: true, extra: { ...JSON.parse(kept), [`bmb:queue_log:${you.npub}`]: JSON.stringify({ log: [], turn: 'on', staleSince: null }) } });
      await phone.listen();
      t.ok('the new person has their own queue only', await holds(you, [5]) && same(await phone.queue(), [5]), await phone.said());
      t.equal('nothing of the first went to the second, and nothing was signed for the first', [list(you), list(me), await phone.disk(me.npub)], [[5], [1, 2], [2]]);
      await phone.setup(me, { extra: JSON.parse(kept) }); await phone.listen();
      t.ok('the first is back: the delete that waited goes out', await holds(me, [2], 20000), await phone.said());
      // Sign out.
      await phone.tap(`document.querySelector('header button[aria-haspopup="menu"][aria-label^="Account:"]')`);
      await phone.until(`[...document.querySelectorAll('button')].some((b) => /^sign out/i.test(b.textContent.trim()))`, 8000);
      await phone.press(`[...document.querySelectorAll('button')].find((b) => /^sign out/i.test(b.textContent.trim()))`);
      await wait(800);
      await phone.press(`[...document.querySelectorAll('[role="dialog"] button')].find((b) => /^(yes, )?sign out/i.test(b.textContent.trim()))`);
      t.ok('sign out', await till(async () => (await phone.js(`localStorage.getItem('bmb:npub')`)) === null, 10000));
      const before = arrived.length; reads = {}; await phone.listen(); await wait(4000);
      t.equal('the next person sees nothing of it, and nothing is read or sent', [await phone.queue(), reads, arrived.length - before, await phone.bar()], [[], {}, 0, null]);
    },
    async guest() {
      console.log('\nguest: a queue from before the sign-in, with a browser extension as signer');
      await phone.send('Runtime.addBinding', { name: '__ask' });
      let who = null;
      phone.on(async (m) => {
        if (m.method !== 'Runtime.bindingCalled' || m.params.name !== '__ask') return;
        const { id, op, a } = JSON.parse(m.params.payload);
        const v = { pk: () => who.pk, sign: () => { const e = finalizeEvent(a[0], who.sk); phone.s.kinds.push(e.kind); return e; }, enc: () => nip44.v2.encrypt(a[1], own(who)), dec: () => nip44.v2.decrypt(a[1], own(who)) }[op]();
        await phone.js(`window.__said[${id}](${JSON.stringify(v)}); 1`);
      });
      await phone.send('Page.addScriptToEvaluateOnNewDocument', { source: `{ window.__said = {}; let n = 0; const ask = (op, ...a) => new Promise((r) => { n += 1; window.__said[n] = r; window.__ask(JSON.stringify({ id: n, op, a })); });
        window.nostr = { getPublicKey: () => ask('pk'), signEvent: (e) => ask('sign', e), nip44: { encrypt: (p, t) => ask('enc', p, t), decrypt: (p, t) => ask('dec', p, t) } }; }` });
      const signIn = async (p, extra) => {
        who = p; await phone.setup(p, { extra: { 'bmb:listen_queue:guest': JSON.stringify(rows(7, 1)), ...extra } });
        await phone.js(`['bmb:npub', 'bmb:signer', 'bmb:bunker'].forEach((k) => localStorage.removeItem(k)); 1`);
        await phone.listen(); await shows(phone, [7, 1]);
        for (const el of [`[...document.querySelectorAll('button[aria-haspopup="menu"]')].find((b) => /sign in/i.test((b.textContent || '') + (b.getAttribute('aria-label') ?? '')))`,
          `[...document.querySelectorAll('[role="menuitem"]')].find((b) => b.textContent.includes('Sign in with Nostr'))`, `[...document.querySelectorAll('button')].find((b) => b.textContent.includes('Browser Extension'))`]) {
          if (!(await phone.until(`!!${el}`, 8000))) throw new Error(`no ${el}`);
          await phone.press(el);
        }
        await phone.until(`localStorage.getItem('bmb:npub') === '${p.npub}'`, 10000);
      };
      const mine = (p, ...ks) => ({ [`bmb:listen_queue:${p.npub}`]: JSON.stringify(rows(...ks)) });
      const a = person(); await signIn(a, mine(a, 1, 2));
      t.ok('switch off, an account with a queue: it shows its own', await shows(phone, [1, 2]), await phone.said());
      t.equal('...and the guest keeps the other one', await phone.disk('guest'), [7, 1]);
      const b = person(); await signIn(b, {});
      t.ok('switch off, an account with none: it takes the one of the guest', await shows(phone, [7, 1]) && same(await phone.disk(), [7, 1]) && same(await phone.disk('guest'), []), await phone.said());
      t.equal('nothing was sent for either', arrived.length, 0);
      const c = person(); plant(c, [1, 2].map(entry), now() - 100); await signIn(c, { ...mine(c, 1, 2), [`bmb:queue_sync:${c.npub}`]: 'extension' });
      t.ok('switch on: the guest\'s goes under the queue of the account, with no doubles', await holds(c, [1, 2, 7], 25000) && await shows(phone, [1, 2, 7]), await phone.said());
    },
    async here() {
      console.log('\nhere: rows that stay on their device, and rows that do not load');
      const me = person(); await phone.setup(me, { queue: [...rows(1), row(SECRET), ...rows(2)] });
      await phone.listen(); await phone.turnOn();
      t.ok('a show that Podcast Index does not know is not sent', await holds(me, [1, 2]), await phone.said());
      await phone.listen();
      t.ok('it stays in its place, with "this device only"', await till(async () => /Sync item 90/.test(await phone.js(`document.querySelector('[data-queue-here]')?.closest('li')?.innerText ?? ''`))) && same(await phone.queue(), [1, 90, 2]), await phone.said());
      t.equal('only that row says it', await phone.js(`document.querySelectorAll('[data-queue-here]').length`), 1);
      t.ok('...and does not count as a change that waits', await till(async () => /Up to date/.test(await phone.bar() ?? '')), String(await phone.bar()));
      await phone.shot('queue-this-device-only');
      await mac.setup(me); mac.state.feedDown = true; await mac.listen(); await mac.turnOn(); await mac.listen();
      const lost = () => mac.js(`[...document.querySelectorAll('[data-queue-unloaded]')].map((x) => x.getAttribute('data-queue-unloaded')).join()`);
      t.ok('a feed that does not answer: the rows stay, and say "Could not load"', await till(async () => (await lost()) === 'could-not-ask,could-not-ask', 20000), `${await lost()} ${await mac.said()}`);
      await mac.shot('queue-could-not-load');
      mac.state.feedDown = false; await wait(500);
      await mac.press(`document.querySelector('[data-queue-unloaded] button')`);
      t.ok('RETRY loads them', await shows(mac, [1, 2], 20000) && await till(async () => (await lost()) === ''), await lost());
      plant(me, [entry(1), ['i', 'podcast:item:guid:gone-item-99', '', `podcast:guid:${SHOW.podcastGuid}`], entry(2), ['x', 'of a later version'], ['taken', '0123456789abcdef', String(now() - 50)]], now() + 1);
      await mac.front();
      t.ok('an item that is no longer in its feed keeps its row', await till(async () => (await lost()) === 'not-found', 20000), await lost());
      await mac.del(2);
      t.ok('a delete keeps it, and all that this version does not know', await till(() => held(me) && tagsOf(me).length === 4, 15000) && same(tagsOf(me).map((x) => x[0]), ['i', 'i', 'x', 'taken']), JSON.stringify(tagsOf(me)));
      await mac.press(`document.querySelector('[data-queue-unloaded]').closest('li').querySelector('button[aria-label$=" from the queue"]')`);
      t.ok('...and the row itself can be deleted', await holds(me, [1], 15000), await mac.said());
    },
    async odd() {
      console.log('\nodd: a list that does not open, and one from the future');
      const me = person(); plant(me, nip44.v2.encrypt('not a list', own(me)), now() - 50);
      await phone.setup(me, { queue: rows(1, 2), on: true }); await phone.listen();
      t.ok('it does not open: the queue stays, and the app says so', await till(async () => /could not be read/.test(await phone.bar() ?? ''), 20000) && same(await phone.queue(), [1, 2]), await phone.said());
      await phone.del(1); await wait(6000);
      t.equal('nothing is written over it', [arrived.length, phone.s.kinds], [0, []]);
      t.equal('...and its text, which can be a wallet backup, is not kept', await phone.js(`Object.values(localStorage).some((v) => v.includes('not a list'))`), false);
      const asked = phone.s.calls.length; await phone.front(); await wait(3000);
      t.ok('...and it is opened once, not at each look', phone.s.calls.length === 0 && asked === 1, `${asked} ${phone.s.calls}`);
      plant(me, [entry(3)], now() + 5000); await phone.front(); await shows(phone, [3, 2]); await phone.del(3);
      t.ok('a list from the future: the app says so', await till(async () => /in the future/.test(await phone.bar() ?? ''), 20000), await phone.said());
      t.equal('...and writes nothing', arrived.length, 0);
    },
    async tabs() {
      console.log('\ntabs: two tabs of one browser');
      const me = person(); await phone.setup(me, { queue: [...rows(1, 2)], on: true, extra: { [`bmb:queue_log:${me.npub}`]: JSON.stringify({ log: [1, 2].map((k) => ({ id: `s${k}`, op: 'add', item: { feedGuid: SHOW.podcastGuid, itemGuid: `sync-item-${k}` }, at: now() })), turn: 'on', staleSince: null }) } });
      await phone.listen(); await holds(me, [1, 2]);
      // The other tab put a row on disk that is on this device only.
      await phone.js(`localStorage.setItem('bmb:listen_queue:${me.npub}', ${JSON.stringify(JSON.stringify([...rows(1), row(SECRET), ...rows(2)]))}); 1`);
      await phone.js(`(() => { const k = 'bmb:queue_log:${me.npub}'; const v = JSON.parse(localStorage.getItem(k)); v.log.push({ id: 'other-tab', op: 'add', item: { feedGuid: '${PRIVATE.podcastGuid}', itemGuid: 'sync-item-90' }, at: ${now()} }); localStorage.setItem(k, JSON.stringify(v)); return 1; })()`);
      plant(me, [1, 2, 3].map(entry), now() + 1);
      await phone.front();
      t.ok('the cycle of this tab keeps it', await till(async () => same([...(await phone.disk())].sort((a, b) => a - b), [1, 2, 3, 90]), 20000), await phone.said());
    },
    async races() {
      console.log('\nraces: a change while the signer works, a row of another tab, a list that no read shows');
      const other = (k, item, sw) => phone.js(`(() => { const add = (key, f) => localStorage.setItem(key, JSON.stringify(f(JSON.parse(localStorage.getItem(key) ?? 'null'))));
        add('bmb:listen_queue:${phone.p.npub}', (q) => [...(q ?? []), ${JSON.stringify(row(item))}]);
        if (${sw}) add('bmb:queue_log:${phone.p.npub}', (v) => ({ ...v, log: [...v.log, { id: 'other-${k}', op: 'add', item: { feedGuid: '${row(item).podcast.podcastGuid}', itemGuid: '${item.guid}' }, at: ${now()} }] })); return 1; })()`);
      const alone = async () => {
        const p = person(); plant(p, [1, 2].map(entry), now() - 100);
        await phone.setup(p, { queue: rows(1, 2), on: true }); await phone.listen();
        await till(async () => /Up to date/.test(await phone.bar() ?? ''), 20000); arrived = [];
        return p;
      };
      let me = await alone();
      await phone.hide(true); await wait(5200);
      phone.s.delay = 4000; phone.s.calls.length = 0; plant(me, [1, 2, 3].map(entry), now()); await phone.hide(false);
      t.ok('the signer is asked to open the new list', await till(() => phone.s.calls.includes('nip44_decrypt'), 10000)); await other(90, SECRET, true); phone.s.delay = 0;
      t.ok('the new list is there', await till(async () => (await phone.queue()).includes(3), 15000), await phone.said());
      await phone.del(1); await holds(me, [2, 3], 20000); await wait(1000);
      t.equal('a row of an unknown show, added while the signer opened a list, never goes out', [list(me), JSON.stringify(arrived.map((e) => tagsOf(me, e))).includes(PRIVATE.podcastGuid)], [[2, 3], false]);
      t.ok('...and stays on screen', (await phone.queue()).includes(90), await phone.said());

      me = await alone();
      await phone.settings(); await phone.flip(); await till(async () => (await phone.sw()) === null);
      await other(5, ROWS.get(5), false); await phone.flip();
      t.ok('the switch comes on again: a row that another tab added goes along', await holds(me, [1, 2, 5], 25000) && same(await phone.disk(), [1, 2, 5]), await phone.said());

      me = await alone(); const old = held(me);
      // It comes in by the subscription only: the relay that brought it holds it no more.
      const newer = finalizeEvent({ kind: LIST, created_at: now() + 1, tags: [D, ['alt', 'PC 2.0 Up Next queue (private)'], ['previous', old.id.slice(0, 8)]], content: nip44.v2.encrypt(JSON.stringify([1, 2, 3].map(entry)), own(me)) }, me.sk);
      const ws = new WebSocket(RELAY); await new Promise((r) => { ws.onopen = r; });
      phone.s.calls.length = 0; ws.send(JSON.stringify(['EVENT', newer])); await till(() => relay.events.has(newer.id)); relay.events.delete(newer.id); relay.events.set(old.id, old); ws.close();
      await wait(1500); await phone.del(1);
      t.ok('a change goes on top of the newest list, also when no read shows it', await holds(me, [2, 3], 20000), await phone.said());
      await wait(6000);
      t.ok('...with few requests to the signer', phone.s.kinds.length <= 2 && phone.s.calls.length <= 5, String(phone.s.calls));
    },
    async reed() {
      console.log('\nreed: relay.onlyboosts.social refuses the queue, is gone, and takes it');
      const names = (to = REED) => ({ 'bmb:relays': '', 'e2e:names': to });
      let me = person(); await phone.setup(me, { queue: rows(1, 2, 3), extra: names('ws://127.0.0.1:9') });
      await phone.listen(); await phone.turnOn(); await phone.listen();
      t.ok('it is gone: a first list goes out all the same', await holds(me, [1, 2, 3]) && await till(async () => /Up to date/.test(await phone.bar() ?? '')), await phone.said());
      me = person(); await phone.setup(me, { queue: rows(1, 2, 3), extra: names() });
      await phone.listen(); await phone.turnOn(); await holds(me, [1, 2, 3]); await phone.listen();
      t.ok('it refuses: the app says up to date', await till(async () => /Up to date/.test(await phone.bar() ?? '')), await phone.said());
      await phone.del(1); await holds(me, [2, 3]); await phone.del(2); await holds(me, [3]);
      t.ok('...each change is closed after its 30 seconds', await till(async () => (await phone.log()) === 0, 45000), await phone.said());
      const n = reed.tried.length;
      t.equal('...it was offered each of the three lists once', n, 3);
      await phone.listen(); await phone.front(); await wait(3000);
      t.equal('...and a new visit sends it nothing again', reed.tried.length, n);
      reed.takes = true; await phone.add(5); await holds(me, [3, 5]);
      t.ok('it takes it now: it gets the next list', await till(() => [...boosts.events.values()].some((e) => e.id === held(me)?.id), 10000), String(reed.tried));
      relay.events.clear(); await mac.setup(me, { on: true, extra: names() }); await mac.listen();
      t.ok('...and a device that finds the list only there reads it', await shows(mac, [3, 5], 20000), await mac.said());
      t.equal('nothing but the queue went there', [...new Set(reed.tried)], [LIST]);
      // One of the person's own relays that says "error:" each time.
      Object.assign(reed, { takes: false, tried: [], why: 'error: no such kind' }); boosts.events.clear();
      me = person(); await phone.setup(me, { queue: rows(1, 2), extra: { 'bmb:relays': JSON.stringify([RELAY, REED]) } });
      await phone.listen(); await phone.turnOn(); await holds(me, [1, 2]); await phone.listen(); await phone.del(1); await holds(me, [2]);
      t.ok('a relay of the person refuses with "error:": the change is closed too', await till(async () => (await phone.log()) === 0, 50000), await phone.said());
      t.ok('...and it does not get the same list again and again', reed.tried.length >= 2 && reed.tried.length <= 4, String(reed.tried.length));
      await phone.listen(); await phone.front(); await wait(2000); const m = reed.tried.length; await phone.listen(); await phone.front(); await wait(2000);
      t.equal('...also not in a new visit', reed.tried.length, m);
    },
    async day() {
      console.log('\nday: 5 finished, 3 added, 2 changes by hand, and the other device looks 3 times');
      await pair(seq(12, 1));
      phone.s.calls.length = 0; mac.s.calls.length = 0;
      await mac.hide(true);
      const step = async (f) => { const n = arrived.length; await f(); await till(() => arrived.length > n, 15000); await wait(300); };
      for (const k of [1, 2]) await step(() => phone.del(k)); // a finish and a delete are one line of the log each
      await mac.hide(false); await till(() => mac.s.calls.length >= 1); await mac.hide(true);
      for (const k of [3, 4, 5]) await step(() => phone.del(k));
      const kept = phone.s.calls.length;
      for (const k of [70, 71]) await step(() => phone.add(k));
      await mac.hide(false); await wait(4000); await mac.hide(true);
      await step(() => phone.add(72));
      await step(() => phone.up(8)); await step(() => phone.del(7));
      await mac.hide(false); await wait(5000);
      const lists = arrived.length;
      t.equal('ten changes, ten lists', lists, 10);
      t.ok('both show the same', same(await phone.queue(), await mac.queue()), `${await phone.said()} ${await mac.said()}`);
      const all = phone.s.kinds.length * 2;
      console.log(`   the phone: ${all} requests (${kept} for the first five), the computer: ${mac.s.calls.length}. Together ${all + mac.s.calls.length}`);
      t.ok('not more than the plan says (23)', all + mac.s.calls.length <= 23, `${all} + ${mac.s.calls.length}`);
      t.equal('the computer only opened lists', mac.s.calls.every((c) => c === 'nip44_decrypt'), true);
    },
    async notalpha() {
      console.log('\nnotalpha: a build without the flag');
      const me = person(); plant(me, [5, 6].map(entry)); arrived = []; const all = seq(60);
      await phone.setup(me, { queue: rows(...all), on: true }); reads = {};
      await phone.listen(); await phone.front(); await phone.del(0); await wait(5000);
      t.equal('no read, no request, no list, no line and no log', [reads, phone.s.calls.length, arrived.length, await phone.bar(), await phone.js(`localStorage.getItem('bmb:queue_log:${me.npub}')`)], [{}, 0, 0, null, null]);
      t.equal('the old queue of 60 is whole, but for the row that was deleted', [(await phone.queue()).length, (await phone.disk()).length], [59, 59]);
      await phone.settings();
      t.equal('no switch', await phone.row(), null);
    },
  };
  const from = Date.now();
  const late = new Promise((_, no) => { setTimeout(() => no(new Error(`${section} took more than 170 s`)), 170_000).unref(); });
  try { await Promise.race([sections[section](), late]); } catch (e) { t.ok(`${section} ran to its end`, false, e.stack?.slice(0, 600)); }
  t.equal('no error in a page', [...phone.errors, ...mac.errors], []);
  for (const d of [phone, mac]) t.ok(`${d.name}: only this list was signed`, !d.s || d.s.kinds.every((k) => k === LIST), d.s?.kinds.join());
  relay.kill(); boosts.kill();
  await Promise.all([phone.close(), mac.close()].map((p) => p?.catch?.(() => {})));
  print(`${lines.join('\n')}\n   ${Math.round((Date.now() - from) / 1000)} s`);
  return t.fails;
}

// The long ones first: they wait for a minute that the format asks for.
const ALL = ['lost', 'back', 'no', 'old', 'day', 'same', 'offline', 'accounts', 'here', 'guest', 'asks', 'silent', 'first', 'off', 'change', 'odd', 'sound', 'joined', 'tabs', 'races', 'reed', 'top', 'notes', 'notes2', 'notes3'];
const fails = await runWorlds(SHOTS ? ['first', 'joined', 'silent', 'no', 'asks', 'off', 'here'] : ALL, world);
print(fails ? `\n${fails} queue sync check(s) FAILED.` : '\nAll queue sync checks passed.');
closeHost();
await exit(fails ? 1 : 0);
