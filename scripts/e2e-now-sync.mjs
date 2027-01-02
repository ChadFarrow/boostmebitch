// "Keep my place on my other devices": two devices of one person, a phone (390 px)
// and a computer (1280 px), with one throwaway key behind a NIP-46 signer on this machine
// (docs/nostr.md, "Now playing on another device").
//
// Usage:
//   npm run build && npm run e2e:server -- start -p 4010 -H 127.0.0.1
//   APP_URL=http://127.0.0.1:4010 npm run e2e:nowsync
//   ONLY=pause,back runs those sections, so parts can run beside each other; SHOTS=<dir> also
//   writes the pictures. Any build will do, every site has it.
//   APP_URL_2=<another build> puts the computer on that one: the main site beside Boost Me Buddy or
//   alpha, or this version beside an older one. ONLY=back,pause,offline,older,keep is right for that.
//
// `sats` has a stand-in wallet that pays nobody.
// It counts what each device asks of the signer: a page that finds nothing new asks nothing.
//
// THE OTHER DEVICE'S ITEM IS ASKED ABOUT, in a pop-up, and nothing moves before the answer: each
// section looks at the player, the disk, the notes and the sound while the pop-up waits. `card` is
// its layout, the ways out and what a screen reader gets, `waits` when it may open, `webkit` the
// sound of the tap in Playwright's WebKit (left out, with a line that says so, on a machine that
// has none). Where the SOUND starts is `e2e:soundplace`.
//
// NOT HERE: what an iPhone does to the page after a pause on its lock screen.
import { createRelay } from './local-relay.mjs';
import { MINI_BAR, PICK_WEBLN, SEEN_WHATS_NEW, checker, exit, launchChrome, wait } from './cdp.mjs';
import { APP, AU, BAR, HOST, SEC, SHOTS, TRIGGER, closeHost, item, makeSigner, now, openDevice, own, payee, person, runWorlds, show, till } from './two-devices.mjs';
import { localAppUrl } from './local-target.mjs';
import { launchWebKit, webkitHere } from './webkit.mjs';
import { finalizeEvent, nip44 } from 'nostr-tools';

const print = (l) => console.log(l);
const APP_2 = localAppUrl(APP, 'APP_URL_2');
const browser = await launchChrome({ name: 'nowsync', args: ['--disable-gpu'], autoplay: true });

// --- the shows -------------------------------------------------------------------------------
const SHOW = show(1, 'podcast', 'E2E Sync Show');
const ALBUM = show(2, 'music', 'E2E Sync Album');
const LIVE = show(4, 'podcast', 'E2E Live Show');
const LOST = show(3, 'podcast', 'E2E Lost Show');
/** The sections run at the same time on these feeds: a title is changed for all of them, or for none. */
const LONG = { ...item(SHOW, 3), title: 'Sync item 3: a long title that goes on and on, with a guest, a second guest and everything that they said about it' };
const FEEDS = [{ show: SHOW, rows: [...[0, 1, 2].map((k) => item(SHOW, k)), LONG] }, { show: ALBUM, rows: [10, 11, 12].map((k) => item(ALBUM, k)) },
  { show: LIVE, rows: [{ ...item(LIVE, 20), liveStatus: 'live', duration: 0 }] }];

// --- one section: its own relay, and two devices with a storage of their own ------------------
const D = 'boostmebitch:now-playing';
const isNote = (e) => e.kind === 30078 && e.tags.some((x) => x[0] === 'd' && x[1] === D);
const read = (p, e) => JSON.parse(nip44.v2.decrypt(e.content, own(p)));
const ROW = `document.querySelector('[data-now-sync]')`;
/** The card, while it is on the screen. */
const CARD = `[...document.querySelectorAll('[data-other-device]')].find((c) => c.checkVisibility({ visibilityProperty: true }))`;
/** What an answer may change, and a card that waits may not. */
const KEPT = `JSON.stringify([${BAR}, ...['now_playing', 'heard', 'resume', 'play_list'].map((k) => localStorage.getItem('bmb:' + k)?.replace(k === 'resume' ? /"at":\\d+/g : /^$/, '')), window.__played])`; // a saved place gets a new date each time the app goes to the back
/** Two devices beside other sections in one browser. Lines are printed at its end, together. */
async function world(section) {
  const lines = [];
  const t = checker((l) => lines.push(l));
  const console = { log: (l) => lines.push(l) };
  let arrived = []; let reads = 0; let relayDown = false; let relaySlow = 0; let lost = 0;
  const relay = createRelay({
    port: 0, log: null,
    onEvent: (e) => { if (isNote(e)) arrived.push(e); },
    refuse: (e) => ((e.kind === 24133 ? lost-- > 0 : relayDown) ? 'error: e2e' : null),
    reqDelay: (fs) => { if (fs.some((f) => f['#d']?.includes(D))) reads += 1; return relayDown && !fs.some((f) => f.kinds?.includes(24133)) ? Infinity : fs.some((f) => f['#d']?.includes(D)) ? relaySlow : 0; },
  });
  const RELAY = `ws://127.0.0.1:${await relay.ready}`;
  /** What some other device of `p` sent. */
  const plant = (p, k, sec, at, x = {}) => {
    const s = k >= 10 ? ALBUM : SHOW;
    const e = finalizeEvent({ kind: 30078, created_at: at, tags: [['d', D]], content: nip44.v2.encrypt(JSON.stringify({ v: 1, feed: s.podcastGuid, item: `sync-item-${k}`, t: sec, d: SEC, at, app: 'e2e', ...x }), own(p)) }, p.sk);
    for (const [id, o] of relay.events) if (isNote(o) && o.pubkey === p.pk) relay.events.delete(id);
    relay.events.set(e.id, e);
    return e;
  };

  /** The answers of this script, and the wallet, the player and the switch of its sections. */
  function answer(path, q, d) {
    const of = FEEDS.find((f) => q.includes(f.show.podcastGuid) || q.includes(String(f.show.id)));
    if (/^\/api\/(by-guid|feed)$/.test(path)) d.feedAsked.push(path);
    const answers = {
      '/api/by-guid': of ? { podcast: of.show } : null, '/api/feed': of ? { podcast: of.show, episodes: of.rows } : null,
      '/api/audio-probe': { status: 206 }, '/api/value-splits': { splits: [] }, '/api/item-value': { read: true, value: FEEDS.flatMap((f) => f.rows).find((e) => q.includes(e.guid) || q.includes(String(e.id)))?.value ?? null },
      '/api/live-shows': { items: [], unverifiedFeeds: 0, truncated: false },
    };
    return answers[path];
  }
  async function device(name, width, app) {
    const d = await openDevice(browser, { name, width, app, signerRelay: RELAY, answer, source: `
      window.__played = 0; window.__bars = []; window.__ws = [];
      // Every socket of the page, so that a section can end them as a locked phone does.
      window.WebSocket = new Proxy(window.WebSocket, { construct(W, a) { const w = new W(...a); window.__ws.push(w); return w; } });
      // A wallet that pays nobody, on a page whose section asks for one.
      if (localStorage.getItem('e2e:wallet')) {
        ${PICK_WEBLN}
        window.webln = { enabled: true, enable: async () => {}, getInfo: async () => ({ node: { alias: 'e2e', pubkey: '${payee(99)}' }, methods: ['keysend', 'getBalance'] }), getBalance: async () => ({ balance: 1000000, currency: 'sats' }),
          sendPayment: async () => { throw new Error('e2e'); }, keysend: async (a) => { window.__leg(JSON.stringify({ to: a.destination, sats: Number(a.amount) })); return { preimage: '00'.repeat(32) }; } };
      }
      { const { play } = HTMLMediaElement.prototype; HTMLMediaElement.prototype.play = function () { window.__played += 1; return play.call(this); }; }
      setInterval(() => { const m = /Sync item \\d+/.exec(${BAR})?.[0]; if (m && window.__bars.at(-1) !== m) window.__bars.push(m); }, 20);` });
    const { send, js, until, tap, setup } = d;
    Object.assign(d, { feedAsked: [], legs: [] });
    d.on((m) => { if (m.method === 'Runtime.bindingCalled' && m.params.name === '__leg') d.legs.push(JSON.parse(m.params.payload)); });
    await send('Runtime.addBinding', { name: '__leg' });
    Object.assign(d, {
      setup: (p, { on: syncOn = true, kind = 'bunker', extra = {} } = {}) =>
        setup(p, { kind, extra: { ...(syncOn ? { [`bmb:now_sync:${p.npub}`]: kind } : {}), ...extra } }),
      k: () => js(`Number((/Sync item (\\d+)/.exec(${BAR}) ?? [])[1] ?? -1)`),
      /** The place the bar says, in seconds. */
      place: async () => ((await js(BAR)).match(/\b\d+(?::\d\d){1,2}\b/)?.[0] ?? '-1').split(':').reduce((a, n) => a * 60 + Number(n), 0),
      playing: () => js(`${AU} ? !${AU}.paused : false`),
      heard: () => js(`JSON.parse(localStorage.getItem('bmb:heard') ?? 'null')`),
      state: () => js(`localStorage.getItem('bmb:now_sync:${d.p.npub}')`),
      press: (re) => tap(`[...document.querySelectorAll('${MINI_BAR} button')].find((b) => ${re}.test(b.getAttribute('aria-label') ?? ''))`),
      async play(k, sec) {
        const s = k >= 10 ? ALBUM : SHOW;
        await d.open(`/?podcast=${s.podcastGuid}`);
        await until(`document.body.textContent.includes('Sync item ${k}')`, 20000); await wait(500);
        await tap(`(() => { const li = [...document.querySelectorAll('ul > li')].find((x) => [...x.querySelectorAll('*')].some((n) => n.textContent.trim() === 'Sync item ${k}'));
          return li?.querySelector('button[data-row-play], button[aria-label^="Play "], button[aria-label^="Resume "]') ?? li; })()`);
        await until(`(() => { const a = ${AU}; return !!a && !a.paused && a.currentTime > 0.3; })()`, 15000);
        if (sec) await d.seek(sec);
      },
      async seek(sec) {
        await js(`(() => { const i = document.querySelector('${MINI_BAR} input[type="range"]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${sec}); i.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
        await until(`Math.abs(${AU}.currentTime - ${sec}) < 4`, 8000);
      },
      /** Real listening, long enough to count. */
      listen: (ms = 7000) => wait(ms),
      pause: () => d.press('/^Pause$/'),
      /** Which item the card asks about, or -1. */
      asks: () => js(`Number((/Sync item (\\d+)/.exec(${CARD}?.textContent ?? '') ?? [])[1] ?? -1)`),
      cardText: () => js(`${CARD}?.innerText ?? ''`),
      /** The card comes for item `k`, at `place` when it is given, and nothing has moved. */
      async asked(k, place) {
        const ok = await till(async () => (await d.asks()) === k && (!place || (await d.cardText()).includes(place)), 15000);
        return ok || (console.log(`      card: ${await d.cardText()} | ${await d.log()}`), false);
      },
      armed: () => until(`${CARD}?.dataset.armed === 'true'`, 5000),
      async pickUp() { await d.armed(); await tap(`${CARD}.querySelector('[data-pick-up]')`); },
      async keep() { await d.armed(); await tap(`${CARD}.querySelector('[data-keep-mine]')`); },
      /** Play on the lock screen: the pop-up lies over the bar, and this does not ask it. */
      lockPlay: () => js(`[...document.querySelectorAll('${MINI_BAR} button')].find((b) => b.getAttribute('aria-label') === 'Play').click(); 1`),
      kept: () => js(KEPT),
      /** It plays item `k` from `sec` on. */
      goesOn: (k, sec) => until(`new RegExp('Sync item ${k}\\\\b').test(${BAR}) && !${AU}.paused && ${AU}.currentTime > ${sec - 3} && ${AU}.currentTime < ${sec + 20}`, 12000),
      row: () => js(`${ROW}?.getAttribute('data-now-sync') ?? null`),
      rowText: () => js(`${ROW}?.textContent ?? ''`),
      async pressRow() { await js(`${ROW}.scrollIntoView({ block: 'center' })`); await tap(ROW); },
      log: () => js(`(JSON.stringify({ heard: localStorage.getItem('bmb:heard'), sync: localStorage.getItem('bmb:now_sync:${d.p?.npub}'), bar: ${BAR}.slice(0, 120) }))`),
    });
    return d;
  }
  const phone = await device('phone', 390);
  const mac = await device('mac', 1280, APP_2);
  const near = (a, b, by = 3) => Math.abs(a - b) <= by;

  const sections = {
    async pause() {
      console.log('\npause: you pause on the phone, and open the site on the computer');
      const me = person(); await phone.setup(me); await mac.setup(me);
      arrived = []; await phone.play(1, 700);
      t.ok('while it plays a note goes out too, with no pause', await till(() => arrived.length > 0, 25000), await phone.log());
      t.equal('...with two requests: encrypt, sign', phone.s.calls, ['nip44_encrypt', 'sign_event']);
      await phone.seek(900); await phone.listen(3000); arrived = [];
      await phone.pause();
      t.ok('the pause sends a note', await till(() => arrived.length > 0), await phone.log());
      await wait(500);
      const e = arrived.at(-1); const v = read(me, e);
      t.equal('it names the item, by its two guids', [v.feed, v.item], [SHOW.podcastGuid, 'sync-item-1']);
      t.equal('it holds these fields and no others', Object.keys(v).sort(), ['app', 'at', 'd', 'feed', 'item', 't', 'v']);
      t.ok('nothing in the open names it', !/sync-item|bada5400/.test(JSON.stringify({ ...e, content: '' })) && e.tags.length === 1, JSON.stringify(e.tags));
      t.equal('its date is the time of the listening', e.created_at, v.at);
      const held = v.t; const before = arrived.length;
      const clock = `${Math.floor(held / 60)}:${String(held % 60).padStart(2, '0')}`;
      await mac.open();
      t.ok('the computer asks about the same episode, and says the place', await mac.asked(1, `at ${clock}`));
      await wait(1500);
      t.equal('nothing moves before the answer: no item, no listening, no place, no sound',
        [await mac.k(), await mac.js(`JSON.stringify(['now_playing', 'heard', 'resume'].map((k) => localStorage.getItem('bmb:' + k)))`), await mac.js('window.__played')], [-1, '[null,null,null]', 0]);
      t.equal('...and no note goes out', arrived.length, before);
      t.equal('one request to the signer: open the note', mac.s.calls, ['nip44_decrypt']);
      await mac.shot('card-empty-player');
      await mac.open();
      t.ok('a reload with no answer: it asks again', await mac.asked(1));
      t.equal('...and the signer nothing', mac.s.calls, []);
      await mac.pickUp();
      t.ok('PICK UP: it plays from there', await mac.goesOn(1, held), await mac.log());
      await mac.pause();
      t.equal('...with the file of the feed, and the card is gone', [await mac.js(`${AU}.currentSrc.startsWith('${HOST}')`), await mac.asks()], [true, -1]);
      await wait(2500);
      t.equal('picking up alone wrote no note', arrived.length, before);
      await mac.open(); await till(async () => (await mac.k()) === 1); await wait(3500);
      t.equal('a reload on the same device: the same item from the first moment, no card, no request', [await mac.js('window.__bars.join()'), await mac.asks(), mac.s.calls.length], ['Sync item 1', -1, 0]);
      await phone.open(); await wait(3500);
      t.equal('the phone, opened again: no card about its own listening', [await phone.k(), await phone.asks()], [1, -1]);
    },
    async keep() {
      console.log('\nkeep: the person keeps what is here');
      const me = person(); await phone.setup(me); await mac.setup(me);
      await phone.play(1, 700); await phone.listen(); await phone.pause(); await wait(2500);
      plant(me, 2, 640, now() + 5); await phone.front();
      t.ok('it asks', await phone.asked(2, 'at 10:40'));
      const was = await phone.kept(); arrived = [];
      await wait(1500);
      t.equal('the card waits: the same item, place, records and silence', await phone.kept(), was);
      await phone.keep(); await wait(1500);
      t.equal('NO THANKS: the card goes, and all is as it was', [await phone.asks(), await phone.kept()], [-1, was]);
      await phone.front(); await wait(3500);
      t.equal('to the front again: this note is not asked about, and the signer is not asked', [await phone.asks(), phone.s.calls.length], [-1, 0]);
      await phone.open(); await till(async () => (await phone.k()) === 1); await wait(3500);
      t.equal('...nor after a reload', [await phone.k(), await phone.asks(), phone.s.calls.length], [1, -1, 0]);
      t.equal('...and nothing went out', arrived.length, 0);
      plant(me, 2, 700, now() + 10); await phone.front();
      t.ok('a newer listening of the other device asks again', await phone.asked(2, 'at 11:40'));
      await phone.lockPlay(); await phone.until(`!${AU}.paused`, 9000);
      t.ok('Play on the lock screen is an answer: the pop-up goes', await till(async () => (await phone.asks()) === -1, 3000));
      t.equal('...and this device plays its own item', await phone.k(), 1);
      await phone.pause(); await wait(1500); await phone.open(); await wait(4000);
      t.equal('...and the same note is not asked about again', await phone.asks(), -1);
      // Another item, picked here.
      plant(me, 2, 800, now() + 20); await mac.setup(me); await mac.open(); await mac.asked(2);
      await mac.pickUp(); await mac.goesOn(2, 800); await mac.pause(); await wait(1500);
      plant(me, 1, 300, now() + 30); await mac.front();
      t.ok('the computer asks', await mac.asked(1, 'at 5:00'));
      const own = await mac.kept(); await mac.armed();
      for (const type of ['mousePressed', 'mouseReleased']) await mac.send('Input.dispatchMouseEvent', { type, x: 12, y: 400, button: 'left', clickCount: 1 });
      t.ok('a press beside it is CANCEL', await till(async () => (await mac.asks()) === -1, 3000));
      t.equal('...and all is as it was', await mac.kept(), own);
      await mac.front(); await wait(3500);
      t.equal('...and it is remembered', await mac.asks(), -1);
      plant(me, 1, 360, now() + 40); await mac.front(); await mac.asked(1, 'at 6:00'); await mac.armed();
      for (const type of ['keyDown', 'keyUp']) await mac.send('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
      t.ok('Esc is CANCEL', await till(async () => (await mac.asks()) === -1, 3000));
      await mac.front(); await wait(3500);
      t.equal('...and it is remembered', await mac.asks(), -1);
      await mac.play(0); await wait(1000);
      t.equal('another item, started here: no pop-up, and it plays', [await mac.asks(), await mac.k(), await mac.playing()], [-1, 0, true]);
    },
    async back() {
      console.log('\nback: you go on at the computer, and bring the phone to the front');
      const me = person(); await phone.setup(me); await mac.setup(me);
      await phone.play(1, 900); await phone.listen(); await phone.pause(); await till(() => arrived.some((e) => e.pubkey === me.pk));
      await mac.open(); await mac.asked(1); await mac.pickUp(); await mac.goesOn(1, 907);
      await mac.seek(300); await mac.listen(); arrived = []; await mac.pause(); await till(() => arrived.length > 0);
      const own = await phone.kept();
      await phone.front();
      t.ok('the later listening is asked about, also at an EARLIER place of the same item', await phone.asked(1, 'at 5:'));
      t.equal('the phone stays silent, at its own place', await phone.kept(), own);
      await phone.pickUp();
      t.ok('PICK UP: it plays from the earlier place', await phone.goesOn(1, 307), String(await phone.js(`${AU}.currentTime`)));
      await phone.pause(); await wait(2500);
      // Another item, from the computer.
      await mac.play(2, 500); await mac.listen(); arrived = []; await mac.pause(); await till(() => arrived.length > 0);
      await phone.front();
      t.ok('another item: the phone asks', await phone.asked(2, 'at 8:2'));
      await phone.shot('card-phone');
      await phone.pickUp();
      t.ok('PICK UP: it plays there', await phone.goesOn(2, 507), await phone.log());
      await phone.pause();
      t.ok('...and keeps its own place in the old one', near(await phone.js(`Object.entries(JSON.parse(localStorage.getItem('bmb:resume'))).find(([k]) => k.endsWith('sync-item-1'))?.[1].t ?? -1`), 310, 20));
      // The full-screen player is the player, not a window over it.
      await wait(1500); await phone.js(`document.querySelector('${MINI_BAR}').click(); 1`);
      t.ok('the full-screen player opens', await phone.until(`document.querySelector('[data-fullscreen-player]')?.getAttribute('role') === 'dialog'`, 5000));
      await mac.play(1, 800); await mac.listen(); arrived = []; await mac.pause(); await till(() => arrived.length > 0);
      await phone.front();
      t.ok('with the full-screen player open: it opens over it', await phone.asked(1, 'at 13:2'));
      await phone.pickUp();
      t.ok('...and PICK UP works', await phone.goesOn(1, 807), await phone.log());
      t.equal('...and that player stays open, with the item', await phone.js(`(() => { const p = document.querySelector('[data-fullscreen-player][role="dialog"]'); return !!p && /Sync item 1/.test(p.textContent); })()`), true);
      await phone.pause(); await wait(2500);
      // A move of the playhead after the app came to the front is the person's own.
      plant(me, 1, 400, now() + 15); phone.s.delay = 2500; await phone.front(); await wait(900);
      await phone.seek(1200); await wait(4500); phone.s.delay = 0;
      t.equal('a move of the playhead during the read: no card, and the place stays', [near(await phone.place(), 1200, 3), await phone.asks()], [true, -1]);
      await phone.front();
      t.ok('...and the next return asks', await phone.asked(1, 'at 6:40'));
      await phone.pickUp(); await phone.goesOn(1, 400); await phone.pause(); await wait(2500);
      await phone.front(); await wait(3000);
      t.equal('to the front again with nothing new: no request, no card', [phone.s.calls, await phone.asks()], [[], -1]);
    },
    async unlock() {
      console.log('\nunlock: the phone was locked, and the computer played meanwhile (Chad, 2027-01-02)');
      const me = person(); await phone.setup(me);
      await phone.play(1, 700); await phone.listen(); await phone.pause(); await wait(2500);
      // The lock ends the sockets. The app builds the link to the signer again at the unlock, and a
      // request in that moment has no way back.
      const lock = async () => { await phone.hide(true); await phone.js('window.__ws.forEach((w) => w.close()); 1'); await wait(5200); phone.s.calls.length = 0; };
      phone.s.wake = () => wait(650); // as his phone's log says: signer.reconnect, 651 to 674 ms
      const logged = (x) => phone.js(`(localStorage.getItem('bmb:plog:device') ?? '').split('${x}').length - 1`);
      // The ping cannot go out, so it fails at once, and the look must meet the app's own rebuild at
      // its connect. That one runs at most one time in 30 s, and the relay answers after the ping.
      await wait(20000); await lock(); lost = 1; relaySlow = 200; plant(me, 2, 640, now()); await phone.hide(false);
      t.ok('the link is known to be dead at once, and the new one takes 0.65 s: it asks', await phone.asked(2, 'at 10:40'));
      t.equal('...at the first try, for one request and no strike', [await logged('sync.again'), phone.s.calls, await phone.state()], [0, ['nip44_decrypt'], 'bunker']);
      t.equal('...and the app itself built that link', await logged('via=wake'), 1, await phone.js(`localStorage.getItem('bmb:plog:device')`));
      await phone.keep(); relaySlow = 0;
      await lock(); plant(me, 2, 670, now()); await phone.hide(false);
      t.ok('only its sockets are gone: it asks', await phone.asked(2, 'at 11:10'));
      await phone.keep();
      await lock(); phone.s.mode = 'deaf'; plant(me, 2, 700, now()); await phone.hide(false);
      t.ok('the link looks open and is dead: it asks when the link is built again', await till(async () => (await phone.cardText()).includes('at 11:40'), 30000), await phone.log());
      t.equal('...and no strike', await phone.state(), 'bunker');
      await phone.keep();
      await lock(); relayDown = true; plant(me, 2, 800, now()); await phone.hide(false); await wait(9000); relayDown = false;
      t.ok('the first answer of the relay is dead: it asks after the next one', await till(async () => (await phone.cardText()).includes('at 13:20'), 30000), await phone.log());
    },
    async refused() {
      console.log('\nrefused: after an unlock the signer is there and gives no answer, or a no');
      const me = person(); await phone.setup(me);
      await phone.play(1, 700); await phone.listen(); await phone.pause(); await wait(2500);
      // A signer that waits for its person gets one request for a return, and no second try.
      phone.s.mode = 'silent'; plant(me, 2, 1000, now()); await phone.front(); await wait(32000);
      t.equal('the signer is there and gives no answer: one request, and one strike', [phone.s.calls.length, await phone.state()], [1, 'bunker:1']);
      phone.s.refuse = 'Client not paired'; phone.s.connects = 0;
      await phone.hide(true); await wait(5200); phone.s.calls.length = 0; lost = 1; plant(me, 2, 1100, now() + 3); await phone.hide(false); await wait(25000);
      t.equal('a signer that says no to the new link: one connect, no second try', [phone.s.connects, phone.s.calls, await phone.state()], [1, [], 'bunker:1']);
    },
    async playing() {
      console.log('\nplaying: the phone plays while the computer writes');
      const me = person(); await phone.setup(me); await mac.setup(me);
      await phone.play(1, 700); await phone.listen(3000);
      plant(me, 2, 50, now() + 60);
      await phone.front(); await wait(4000);
      t.equal('nothing moves on the phone, and nothing asks', [await phone.k(), await phone.playing(), near(await phone.place(), 715, 15), await phone.asks()], [1, true, true, -1]);
      await phone.play(0); // and a press right after the start wins over a slow relay
      await phone.setup(me); plant(me, 2, 50, now()); phone.s.delay = 2500;
      await phone.play(0, 400); await wait(4000);
      t.equal('what the person starts meanwhile stays, with no card', [await phone.k(), await phone.playing(), await phone.asks()], [0, true, -1]);
    },
    async no() {
      console.log('\nno: the signer says no, then does not answer, then is out of reach');
      const me = person(); await phone.setup(me);
      phone.s.mode = 'no';
      await phone.play(1, 700); await phone.listen(); await phone.pause();
      await till(async () => (await phone.state()) !== 'bunker', 20000); // the app holds an error 5 s
      t.equal('one no: one request, and one strike', [phone.s.calls.length, await phone.state()], [1, 'bunker:1']);
      t.ok('no window asks for an approval', !(await phone.js(`/approv/i.test(document.body.innerText)`)));
      phone.s.mode = 'silent';
      await phone.front();
      t.ok('two in a row: it stops', await till(async () => (await phone.state()) === 'stopped', 30000), String(await phone.state()));
      phone.s.mode = 'ok'; await phone.front(); await wait(3000);
      t.equal('...and asks nothing more', phone.s.calls, []);
      await phone.settings();
      t.ok('the row says why', /no longer answers by itself/.test(await phone.rowText()), await phone.rowText());
      await phone.shot('switch-stopped');
      const you = person(); await mac.setup(you); mac.s.mode = 'pending';
      await mac.play(1, 700); await mac.listen(); await mac.pause(); await wait(14000);
      t.equal('a signer that waits for its person gets ONE request, not one every few seconds', mac.s.calls.length, 1);
      t.equal('the player goes on as before', [await mac.k(), await mac.playing()], [1, false]);
    },
    async dead() {
      console.log('\ndead: the signer is out of reach');
      const me = person(); await phone.setup(me);
      await phone.play(1, 700); await phone.listen(); phone.s.mode = 'dead'; await phone.pause(); await wait(24000);
      t.equal('a signer that is not there is no strike', await phone.state(), 'bunker');
      phone.s.mode = 'ok'; arrived = []; await phone.front();
      t.ok('and the place goes out when it is back', await till(() => arrived.length > 0, 40000), await phone.log());
    },
    async older() {
      console.log('\nolder: a device that listened with no network comes back after the other one listened');
      // Each device once in each part, since with APP_URL_2 they are two sites, or two versions.
      for (const [late, newer] of [[mac, phone], [phone, mac]]) {
        const me = person(); await phone.setup(me); await mac.setup(me);
        await late.play(1, 300); relayDown = true; await late.listen(); await late.pause(); await wait(1500); relayDown = false;
        arrived = []; await newer.play(2, 500); await newer.listen(); await newer.pause();
        t.ok(`${newer.name}: its later place goes out`, await till(() => arrived.some((e) => read(me, e).item === 'sync-item-2'), 20000), await newer.log());
        await wait(1500); arrived = []; await late.front();
        t.ok(`${late.name}, back on the network: it asks about the later place`, await late.asked(2, 'at 8:2'));
        await wait(1500);
        t.equal('...and sends its older one to nobody', arrived.length, 0);
        t.equal('...so the relay holds the later place', [...relay.events.values()].filter((e) => isNote(e) && e.pubkey === me.pk).map((e) => read(me, e).item), ['sync-item-2']);
        await late.keep();
      }
    },
    async gone() {
      console.log('\ngone: the signer is out of reach before the page loads');
      const me = person(); await phone.setup(me); phone.s.mode = 'dead';
      await phone.play(1, 700);
      for (let n = 0; n < 2; n++) { if (n) { await phone.press('/^Play$/'); await phone.until(`!${AU}.paused`, 9000); } await phone.listen(); await phone.pause(); await wait(8000); }
      await wait(16000);
      t.equal('two pauses, and no strike', await phone.state(), 'bunker');
    },
    async offline() {
      console.log('\noffline: no relay answers, then they do');
      const me = person(); await phone.setup(me); await mac.setup(me);
      await phone.play(1, 700); relayDown = true; await phone.listen(); arrived = []; await phone.pause(); await wait(9000);
      t.equal('nothing went out, and no strike', [arrived.length, await phone.state()], [0, 'bunker']);
      await mac.open(); await wait(9000);
      t.equal('no answer is not "nothing there": the computer asks the signer nothing', mac.s.calls, []);
      relayDown = false; await phone.front();
      t.ok('back in front, the place goes out', await till(() => arrived.length > 0, 20000), await phone.log());
      t.ok('...with the time of the listening, not of the send', now() - arrived.at(-1).created_at > 9, String(now() - arrived.at(-1).created_at));
      // The phone listened offline, but the computer listened after that.
      relayDown = true; await phone.press('/^Play$/'); await phone.until(`!${AU}.paused`, 9000); await phone.listen(); await phone.pause(); await wait(1500);
      relayDown = false; plant(me, 2, 640, now()); arrived = [];
      await phone.front();
      t.ok('the newer listening is asked about', await phone.asked(2, 'at 10:40'));
      t.equal('...and the older place is not sent over it', arrived.length, 0);
      await phone.keep(); await phone.press('/^Play$/'); await phone.until(`!${AU}.paused`, 9000); await phone.listen(); await phone.pause();
      t.ok('kept, and listened to here: now this device is the newest, and says so', await till(() => arrived.length > 0 && read(me, arrived.at(-1)).item === 'sync-item-1', 20000), await phone.log());
    },
    async off() {
      console.log('\noff: the switch is off on one device');
      const me = person(); await phone.setup(me, { on: false }); await mac.setup(me);
      plant(me, 2, 640, now()); reads = 0; arrived = [];
      await phone.play(1, 700); await phone.listen(); await phone.pause(); await phone.front(); await wait(3000);
      t.equal('off: no read, no request, no note', [reads, phone.s.calls.length, arrived.length, await phone.k()], [0, 0, 0, 1]);
      await phone.settings();
      t.equal('the row is there, off', [await phone.row(), await phone.js(`${ROW}.getAttribute('aria-checked')`)], ['off', 'false']);
      await phone.js(`${ROW}.scrollIntoView({ block: 'center' })`); await phone.shot('switch-off');
      phone.s.mode = 'no'; await phone.pressRow();
      t.ok('a signer that says no: it stays off', await till(async () => (await phone.row()) === 'no'), String(await phone.row()));
      phone.s.mode = 'ok'; phone.s.delay = 6000; await phone.pressRow(); await wait(600);
      t.equal('it says that it tests', await phone.row(), 'testing');
      phone.s.delay = 0; await phone.pressRow(); await wait(500);
      t.equal('a press stops the test', [await phone.row(), await phone.state()], ['off', null]);
      await wait(6500); phone.s.calls.length = 0; arrived = []; await phone.pressRow();
      t.ok('a signer that answers by itself: on', await till(async () => (await phone.row()) === 'on'), await phone.rowText());
      t.equal('the test is three requests, two times', phone.s.calls.slice(0, 6), ['nip44_encrypt', 'nip44_decrypt', 'sign_event', 'nip44_encrypt', 'nip44_decrypt', 'sign_event']);
      await phone.shot('switch-on');
      t.ok('and the listening from before goes out', await till(() => arrived.length === 1), await phone.log());
      await phone.pressRow(); await till(async () => (await phone.row()) === 'off');
      await phone.tap(`document.querySelector('[data-menu-row="copies"]')`);
      await phone.until(`!!document.querySelector('[data-now-remove] button')`, 5000);
      await phone.js(`document.querySelector('[data-now-remove] button').scrollIntoView({ block: 'center' })`);
      await phone.tap(`document.querySelector('[data-now-remove] button')`);
      t.ok('REMOVE FROM NOSTR leaves an empty note', await till(() => arrived.at(-1)?.content === ''), JSON.stringify(arrived.map((e) => e.content.length)));
      t.ok('...and says so', await till(() => phone.js(`!!document.querySelector('[data-now-remove="removed"]')`)));
    },
    async slow() {
      console.log('\nslow: a signer that a person answers each time');
      const me = person(); await mac.setup(me, { on: false }); mac.s.delay = 6000;
      await mac.open(); await mac.settings(); await mac.pressRow();
      t.ok('the switch goes back off, and says why', await till(async () => (await mac.row()) === 'asks', 45000), await mac.rowText());
      t.equal('nothing is stored', await mac.state(), null);
      await mac.js(`${ROW}.scrollIntoView({ block: 'center' })`); await mac.shot('switch-asks');
      await mac.setup(me, { kind: 'amber' }); await mac.open(); await mac.settings();
      t.equal('Amber gets no switch', [await mac.row(), await mac.js(`${ROW}.getAttribute('role')`)], ['cannot', null]);
      await mac.js(`${ROW}.scrollIntoView({ block: 'center' })`); await mac.shot('switch-amber');
    },
    async accounts() {
      console.log('\naccounts: sign out, and another person on the same device');
      const me = person(); await mac.setup(me);
      plant(me, 2, 640, now());
      // By script: the pop-up lies over the header.
      const signOut = async () => {
        await mac.js(`${TRIGGER}.click(); 1`);
        await mac.until(`!!document.querySelector('[data-menu-row="signout"]')`, 8000);
        await mac.js(`document.querySelector('[data-menu-row="signout"]').click(); 1`);
      };
      const disk = () => mac.js(`JSON.stringify(['now_playing', 'heard', 'now_copy:${me.npub}'].map((k) => localStorage.getItem('bmb:' + k)))`);
      await mac.open(); await mac.asked(2); await signOut();
      t.ok('signed out while the card waits: it goes', await till(async () => (await mac.asks()) === -1), await mac.cardText());
      await wait(1000);
      t.equal('...and leaves nothing on the disk', await disk(), '[null,null,null]');
      await mac.setup(me); await mac.open(); await mac.asked(2); await mac.pickUp(); await mac.goesOn(2, 640); await mac.pause(); await wait(1500);
      await signOut();
      t.ok('signed out after PICK UP: the item leaves the player', await till(async () => (await mac.k()) === -1), await mac.log());
      t.equal('...and the disk', await disk(), '[null,null,null]');
      const you = person(); arrived = [];
      await mac.setup(you, { extra: { 'bmb:heard': JSON.stringify({ feed: SHOW.podcastGuid, item: 'sync-item-2', t: 640, d: SEC, at: now(), by: me.npub }) } });
      await mac.open(); await wait(4000);
      t.equal('what the first person heard is never sent for the second', arrived.length, 0);
    },
    async song() {
      console.log('\nsong: a song');
      const me = person(); await mac.setup(me); plant(me, 11, 95, now());
      await mac.open();
      t.ok('the song is asked about, from its start', await mac.asked(11, 'Played on another device'));
      await mac.pickUp();
      t.ok('...and plays from 0:00', await mac.goesOn(11, 0), await mac.log());
      await mac.pause();
      t.equal('...with no list', await mac.js(`localStorage.getItem('bmb:play_list')`), null);
      await mac.setup(me); await mac.play(11); await wait(1500); await mac.pause(); await wait(2500);
      const list = await mac.js(`localStorage.getItem('bmb:play_list')`);
      plant(me, 11, 40, now() + 5); await mac.front(); await wait(3500);
      t.equal('the same song here: nothing to choose, no card', await mac.asks(), -1);
      t.ok('...and this device keeps its own list for it', !!list && list === (await mac.js(`localStorage.getItem('bmb:play_list')`)), String(list).slice(0, 80));
    },
    async misfits() {
      console.log('\nmisfits: notes that this device does not follow');
      const gone = [['an item the feed does not have', { item: 'gone' }], ['a feed Podcast Index does not know', { feed: LOST.podcastGuid }]];
      const others = [['a finished episode', { end: true }], ['a note this app cannot read', { v: 9 }], ['the same episode, 9 s further on', { item: 'sync-item-1', t: 716 }]];
      // Two people, one on each device, beside each other.
      await Promise.all([[phone, person(), gone], [mac, person(), others]].map(async ([d, me, list]) => {
        for (const [name, x] of list) {
          await d.setup(me); await d.play(1, 700); await d.listen(); await d.pause(); await wait(2500);
          plant(me, 2, 640, now() + 5, x); await d.front(); await wait(3500);
          t.equal(`${name}: this device keeps its own item`, [await d.k(), near(await d.place(), 707, 8), await d.asks()], [1, true, -1]);
        }
        plant(me, 2, 640, now() + 86400); await d.front(); await wait(3000);
        t.equal('a note from a day ahead is not opened', [d.s.calls.length, await d.k(), await d.asks()], [0, 1, -1]);
      }));
    },
    async live() {
      console.log('\nlive: a live show waits, paused, with its full-screen player open');
      const me = person(); await phone.setup(me);
      await phone.open(`/?podcast=${LIVE.podcastGuid}`); await phone.until(`document.body.textContent.includes('Sync item 20')`, 20000); await wait(500);
      await phone.tap(`[...document.querySelectorAll('button')].find((x) => /play/i.test(x.getAttribute('aria-label') ?? x.textContent) && /Sync item 20/.test(x.closest('li, section, div.card, article')?.textContent ?? ''))`);
      t.ok('it plays', await phone.until(`!!${AU} && !${AU}.paused`, 15000)); await phone.listen(3000);
      await phone.pause(); await wait(2000);
      const open = () => phone.js(`document.querySelector('[data-fullscreen-player]')?.getAttribute('role') === 'dialog'`);
      await phone.js(`document.querySelector('${MINI_BAR}').click(); 1`);
      t.ok('the full-screen player is open', await till(open, 5000));
      // A box as the chat's: this show has no chat room that a test may join.
      await phone.js(`{ const x = document.createElement('textarea'); x.id = 'e2e-draft'; x.value = 'a message that is not sent'; document.querySelector('[data-fullscreen-player]').append(x); } 1`);
      plant(me, 2, 640, now() + 5); await phone.front(); await wait(4500);
      t.equal('a message that is not sent: it waits', await phone.asks(), -1);
      await phone.js(`document.querySelector('#e2e-draft').value = ''; 1`);
      t.ok('...and then it asks, over that player', await phone.asked(2, 'at 10:40'));
      t.equal('...and the show is still there', await phone.k(), 20);
      await phone.pickUp();
      t.ok('PICK UP: the episode plays', await phone.goesOn(2, 640), await phone.log());
    },
    async sats() {
      console.log('\nsats: streaming sats that wait on this device, and a take-over');
      const me = person();
      await phone.setup(me, { extra: { 'bmb:stream_on': '1', 'bmb:stream_rate': '600', 'bmb:rail_pref': 'webln', 'e2e:wallet': '1' } });
      const owed = async (k) => Math.floor((await phone.js(`Object.keys(localStorage).filter((x) => x.startsWith('bmb:stream_pending')).map((x) => JSON.parse(localStorage.getItem(x)))`))
        .filter((x) => x.key.endsWith(`sync-item-${k}`)).reduce((n, x) => n + Object.values(x.buckets).reduce((a, b) => a + b, 0), 0) / 1000);
      await phone.play(1); await phone.listen(6500); await phone.pause(); await wait(2500);
      const waits = await owed(1);
      t.ok('sats for item 1 wait on this device', waits > 20 && phone.legs.length === 0, `${waits} ${JSON.stringify(phone.legs)}`);
      plant(me, 2, 640, now() + 5); await phone.front();
      t.ok('another item is asked about', await phone.asked(2, 'at 10:40'));
      await wait(2500);
      t.equal('the card sends nothing, owes nothing and drops nothing', [phone.legs.length, await owed(1), await owed(2)], [0, waits, 0]);
      await phone.pickUp(); await phone.goesOn(2, 640); await phone.pause(); await wait(2500);
      t.equal('PICK UP of item 2 sends nothing of item 1, and drops nothing', [phone.legs.filter((l) => l.to === payee(1)).length, await owed(1)], [0, waits]);
      phone.legs.length = 0;
      plant(me, 1, 600, now() + 25); await phone.front();
      t.ok('item 1 is asked about', await phone.asked(1, 'at 10:00'));
      await phone.pickUp(); await phone.goesOn(1, 600); await wait(2000);
      t.equal('PICK UP is a press on ▶: what waited for item 1 goes out, once, to its own payee', phone.legs, [{ to: payee(1), sats: waits }]);
    },
    async held() {
      console.log('\nheld: this device holds the item and never played it');
      const me = person(); await mac.setup(me); await mac.play(1); await mac.pause();
      const bar = await mac.js(`localStorage.getItem('bmb:now_playing')`);
      const you = person(); await mac.setup(you, { extra: { 'bmb:now_playing': bar } }); plant(you, 1, 640, now());
      // Where each move of the playhead comes from: the press itself, or the element after its play.
      await mac.open(); await mac.js(`(() => { window.__moves = []; const p = HTMLMediaElement.prototype; const ct = Object.getOwnPropertyDescriptor(p, 'currentTime'); Object.defineProperty(p, 'currentTime', { ...ct, set(v) { window.__moves.push([window.event?.type ?? '', Math.round(v)]); ct.set.call(this, v); } }); return 1; })()`);
      t.ok('it asks, with the item in the bar at 0:00', await mac.asked(1, 'at 10:40') && (await mac.k()) === 1 && (await mac.js(`${AU}.currentTime`)) === 0);
      await mac.pickUp();
      t.ok('PICK UP: it plays at the place', await mac.goesOn(1, 640), await mac.log());
      const moves = await mac.js('window.__moves');
      t.ok('...and the element is moved after its play, never in the press: an iPhone loses that one', moves.length > 0 && moves.every(([from]) => ['play', 'playing', 'canplay', 'loadedmetadata'].includes(from)), JSON.stringify(moves));
      await mac.pause();
    },
    async card() {
      console.log('\ncard: where it stands, and what a screen reader gets');
      const me = person(); await phone.setup(me); await mac.setup(me);
      const DIALOG = `${CARD}?.closest('[role="dialog"]')`;
      const look = (d) => d.js(`(() => {
        const c = ${DIALOG}; const r = c.getBoundingClientRect(); const near = (a, b) => Math.abs(a - b) <= 2;
        const b = [...c.querySelectorAll('button')]; const box = b.map((x) => x.getBoundingClientRect());
        const seen = (x) => { const e = document.elementFromPoint(x.left + x.width / 2, x.top + x.height / 2); return !!e?.closest('[data-other-device] button'); };
        return { middle: near((r.left + r.right) / 2, innerWidth / 2) && near((r.top + r.bottom) / 2, innerHeight / 2), inside: r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight,
          two: b.map((x) => x.textContent), tall: box.every((x) => x.height >= 43.9), buttonsSeen: box.every((x) => seen(x) && x.top >= r.top && x.bottom <= r.bottom),
          barCovered: !document.elementFromPoint(innerWidth / 2, innerHeight - 90)?.closest('${MINI_BAR}'),
          noSideways: document.documentElement.scrollWidth <= document.documentElement.clientWidth && c.scrollWidth <= c.clientWidth }; })()`);
      const good = { middle: true, inside: true, two: ['Pick back up', 'Cancel'], tall: true, buttonsSeen: true, barCovered: true, noSideways: true };
      const key = async (d, k, text) => { for (const type of ['keyDown', 'keyUp']) await d.send('Input.dispatchKeyEvent', { type, key: k, code: k === ' ' ? 'Space' : k, windowsVirtualKeyCode: { Enter: 13, Tab: 9, Escape: 27, ' ': 32 }[k], ...(type === 'keyDown' && text ? { text } : {}) }); };
      const enterOn = async (d, button) => { await d.armed(); await d.js(`${CARD}.querySelector('[data-${button}]').focus(); 1`); await key(d, 'Enter', '\r'); };
      const size = (d, width, height, mobile) => d.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
      for (const d of [phone, mac]) { await d.play(1, 700); await d.listen(); await d.pause(); await wait(2500); }
      plant(me, 3, 1645, now() + 30);
      for (const d of [phone, mac]) {
        await d.js(`document.querySelector('header a, header button').focus(); window.__focus = document.activeElement; 1`);
        await d.front(); t.ok(`${d.name}: it asks, and names the place`, await d.asked(3, 'Left off at 27:25 on another device'));
        const was = await d.kept();
        t.equal(`${d.name}: a screen reader hears a dialog with a name`, await d.js(`(() => { const c = ${DIALOG}; return [c.getAttribute('aria-modal'), document.getElementById(c.getAttribute('aria-labelledby')).textContent.replace(/: a long.*?about it,/, ',')]; })()`),
          ['true', 'Pick back up? Sync item 3, E2E Sync Show. Left off at 27:25 on another device.']);
        t.equal(`${d.name}: the focus is in it, on no button`, await d.js(`document.activeElement === ${DIALOG}`), true);
        await key(d, 'Enter', '\r'); await key(d, ' ', ' '); await wait(900);
        t.equal(`${d.name}: an Enter and a Space meant for the page answer nothing`, [await d.asks(), await d.kept()], [3, was]);
        t.equal(`${d.name}: in the middle, over the player bar, both buttons in sight`, await look(d), good);
        // Chad, 2027-01-01: the first one blended in, the second one was "a bit large and in your face".
        t.equal(`${d.name}: small, dark, with a yellow line, and both buttons in one row`, await d.js(`(() => { const c = ${DIALOG}; const r = c.getBoundingClientRect(); const s = getComputedStyle(c); const [a, b] = [...c.querySelectorAll('button')].map((x) => x.getBoundingClientRect());
          const dark = (v) => (v.match(/[0-9.]+/g) ?? []).slice(0, 3).every((n) => n < 40); return [r.height <= 270, r.width <= 400, dark(s.backgroundColor), s.borderTopWidth, s.borderTopColor === getComputedStyle(c.querySelector('[data-pick-up]')).backgroundColor, a.top === b.top]; })()`), [true, true, true, '2px', true, true]);
        await d.shot('card');
        const theme = (light) => d.js(`document.documentElement.toggleAttribute('data-theme', ${light}); ${light} && document.documentElement.setAttribute('data-theme', 'light'); 1`);
        if (SHOTS) { await theme(true); await wait(300); await d.shot('card-light'); await theme(false); await wait(300); }
        await d.js(`document.documentElement.style.fontSize = '200%'; 1`); await wait(400);
        t.equal(`${d.name}: the same at 200% text, and the place is in sight`, [await look(d), await d.js(`(() => { const box = ${CARD}.firstElementChild.getBoundingClientRect(); const p = [...${CARD}.querySelectorAll('p')].at(-1).getBoundingClientRect(); return p.bottom <= box.bottom + 1; })()`)], [good, true]); await d.shot('card-200');
        if (d === phone) { // a small phone: the art gives its room to the words
          await size(d, 375, 667, true); await wait(400);
          t.equal('375 x 667 at 200% text: the place is in sight, and the art is gone', [await look(d), await d.js(`(() => { const x = ${CARD}.firstElementChild; const art = x.firstElementChild.getBoundingClientRect(); return [x.scrollHeight <= x.clientHeight, Math.round(art.width), Math.round(art.height)]; })()`)], [good, [true, 0, 0]]); await d.shot('card-200-375x667');
          await size(d, 390, 844, true);
        }
        await d.js(`document.documentElement.style.fontSize = ''; 1`);
        if (d === phone) for (const [w, h] of [[375, 667], [320, 568], [667, 375]]) {
          await size(d, w, h, true); await wait(400);
          t.equal(`${w} x ${h}, with a long title: the same, with no scroll`, [await look(d), await d.js(`(() => { const x = ${CARD}.firstElementChild; return x.scrollHeight <= x.clientHeight; })()`)], [good, true]); await d.shot(`card-${w}x${h}`);
        }
        if (d === phone) await size(d, 390, 844, true);
        // Over the full-screen player, in the middle of the whole screen.
        await d.armed(); await enterOn(d, 'keep-mine'); await till(async () => (await d.asks()) === -1, 3000); await wait(600); // its step back in the history
        if (d === mac) await size(d, 1920, 1080, false);
        await d.js(`document.querySelector('${MINI_BAR}').click(); 1`); await d.until(`document.querySelector('[data-fullscreen-player]')?.getAttribute('role') === 'dialog'`, 5000);
        plant(me, 3, 1645, now() + (d === phone ? 60 : 90)); await d.front();
        t.ok(`${d.name}: it asks with the full-screen player open`, await d.asked(3, 'Left off at 27:25') && await d.js(`document.querySelector('[data-fullscreen-player]')?.getAttribute('role') === 'dialog'`)); await d.armed();
        t.equal(`${d.name}: ...in the middle of the whole screen`, await look(d), good); await d.shot('card-full-player');
        for (const type of ['keyDown', 'keyUp']) await d.send('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
        t.ok(`${d.name}: ...and Esc closes the pop-up and not the player`, await till(() => d.js(`!(${CARD}) && document.querySelector('[data-fullscreen-player]')?.getAttribute('role') === 'dialog'`), 3000)); await wait(500);
        await d.js(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); 1`); await d.until(`document.querySelector('[data-fullscreen-player]')?.getAttribute('role') !== 'dialog'`, 5000);
        if (d === mac) await size(d, 1280, 800, false);
        await d.js('window.__focus.focus(); 1');
        plant(me, 3, 1645, now() + (d === phone ? 75 : 105)); await d.front(); await d.asked(3); await d.armed();
        for (let n = 0; n < 3; n++) { await key(d, 'Tab'); t.ok(`${d.name}: Tab ${n + 1} stays in it`, await d.js(`!!document.activeElement.closest('[data-other-device] button')`)); }
        await enterOn(d, 'keep-mine');
        t.ok(`${d.name}: Enter on CANCEL, and the focus is back where it was`, await till(() => d.js(`!(${CARD}) && document.activeElement === window.__focus`), 3000), await d.js('document.activeElement.outerHTML.slice(0, 90)'));
        const you = person(); await d.setup(you); plant(you, 2, 730, now()); await d.open(); await d.js(`document.querySelector('header a, header button').focus(); window.__focus = document.activeElement; 1`); await d.asked(2);
        await enterOn(d, 'pick-up');
        t.ok(`${d.name}: Enter on PICK BACK UP with an empty player: it plays, and the focus is back where it was`, await till(() => d.js(`!${AU}.paused && document.activeElement === window.__focus`), 8000), await d.js('document.activeElement.outerHTML.slice(0, 90)'));
        await d.pause();
      }
      await phone.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
      const last = person(); await phone.setup(last); plant(last, 2, 760, now() + 5); await phone.open(); await phone.asked(2);
      t.ok('with reduced motion it does not move', await phone.js(`parseFloat(getComputedStyle(${DIALOG}).animationDuration) < 0.001 || getComputedStyle(${DIALOG}).animationName === 'none'`));
      await phone.keep();
      if (SHOTS) { await phone.settings(); await wait(600); await phone.js(`${ROW}.scrollIntoView({ block: 'center' }); 1`); await wait(300); await phone.shot('settings-row'); }
    },
    async waits() {
      console.log('\nwaits: it comes by itself, so it takes no tap that was meant for the page');
      const me = person(); await mac.setup(me);
      await mac.play(1, 700); await mac.listen(); await mac.pause(); await wait(2500);
      const menu = () => mac.js(`${TRIGGER}.click(); 1`);
      // While somebody taps or scrolls.
      plant(me, 2, 640, now() + 5); await mac.front();
      let seen = false;
      for (const end = Date.now() + 5000; Date.now() < end; await wait(250)) { await mac.js(`window.dispatchEvent(new PointerEvent('pointerdown')); 1`); seen ||= (await mac.asks()) !== -1; }
      t.equal('not while the person is busy with the page', seen, false);
      // A tap in the moment that it opens, by the page itself: this script would be too late.
      await mac.js(`window.__early = null; { const i = setInterval(() => { const c = ${CARD}; if (!c) return; clearInterval(i); window.__early = c.dataset.armed; c.querySelector('[data-pick-up]').click(); }, 10); } 1`);
      t.ok('...and after it', await mac.asked(2));
      t.equal('a tap in its first moment answers nothing', [await mac.js('window.__early'), await mac.asks(), await mac.playing()], ['false', 2, false]);
      await mac.keep();
      plant(me, 2, 700, now() + 20); await menu(); await mac.until(`!!document.querySelector('[role="menu"]')`, 5000);
      await mac.front(); await wait(4500);
      t.equal('not over an open menu', await mac.asks(), -1);
      await menu();
      t.ok('...and after it', await mac.asked(2, 'at 11:40')); await mac.keep();
      // ▶ before it opened is no answer.
      plant(me, 2, 800, now() + 30); await menu(); await mac.front(); await wait(4500);
      await mac.lockPlay(); await mac.until(`!${AU}.paused`, 9000); await wait(1000);
      if (await mac.js(`!!document.querySelector('[role="menu"]')`)) await menu();
      await wait(2000);
      t.equal('▶ while it still waits: it does not open', await mac.asks(), -1);
      t.equal('...and that was no CANCEL', await mac.js(`!!JSON.parse(localStorage.getItem('bmb:now_copy:${me.npub}'))?.kept`), false);
      // On the settings pages it waits.
      const you = person(); await phone.setup(you); await phone.open(); await wait(1500); await phone.settings(); plant(you, 2, 640, now() + 5); await phone.front(); await wait(4500);
      t.equal('not on a settings page', await phone.asks(), -1);
      await phone.leave();
      t.ok('...and after it', await phone.asked(2));
    },
    async webkit() {
      if (!webkitHere()) { console.log('\nwebkit: LEFT OUT, this machine has no Playwright WebKit'); return; }
      console.log('\nwebkit: the sound of the tap, in Playwright\'s WebKit at 390 px');
      const me = person(); const s = await makeSigner(RELAY, me); plant(me, 2, 640, now());
      const { browser: kit, page } = await launchWebKit();
      try {
        const js = (x) => page.evaluate(x).catch(() => null);
        const go = (x, ms = 15000) => till(() => js(`!!(${x})`), ms);
        // Each `play()`: in a press that still counts, and in the task of that press?
        await page.addInitScript(`${SEEN_WHATS_NEW}
          window.__plays = []; let press = false;
          document.addEventListener('click', () => { press = true; const c = new MessageChannel(); c.port1.onmessage = () => { press = false; }; c.port2.postMessage(0); }, true);
          { const { play } = HTMLMediaElement.prototype; HTMLMediaElement.prototype.play = function () { const p = play.call(this); const row = { press, active: navigator.userActivation?.isActive ?? null, src: !!this.currentSrc || !!this.src, said: 'waits' }; window.__plays.push(row); p.then(() => { row.said = 'plays'; }, (e) => { row.said = e.name; }); return p; }; }`);
        await page.route('**/api/**', (r) => {
          const u = new URL(r.request().url()); const a = answer(u.pathname, [...u.searchParams.values()], { feedAsked: [] });
          return r.fulfill({ status: a === null ? 404 : a === undefined && /^\/api\/(nostr|lightning)\//.test(u.pathname) ? 503 : 200, contentType: 'application/json', body: JSON.stringify(a ?? {}) });
        });
        await page.goto(`${APP}/llms.txt`);
        await js(`(() => { for (const [k, v] of Object.entries(${JSON.stringify({ 'bmb:relays': JSON.stringify([RELAY]), 'bmb:npub': me.npub, 'bmb:signer': 'bunker', 'bmb:bunker': s.session, [`bmb:nostr_sync:settings:${me.npub}`]: '0', [`bmb:nostr_sync:mutes:${me.npub}`]: '0', [`bmb:now_sync:${me.npub}`]: 'bunker' })})) localStorage.setItem(k, v); return 1; })()`);
        await page.goto(`${APP}/`);
        t.ok('it asks', await go(`/Sync item 2/.test(${CARD}?.textContent ?? '') && ${CARD}.dataset.armed === 'true'`, 25000));
        await wait(1000);
        t.equal('nothing asked for sound yet', await js('window.__plays.length'), 0);
        if (SHOTS) await page.screenshot({ path: `${SHOTS}/card-webkit-390.png` });
        const box = await js(`(() => { const r = ${CARD}.querySelector('[data-pick-up]').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
        await page.touchscreen.tap(...box);
        t.ok('a tap on PICK UP: it plays, and the clock moves from the place', await go(`${AU} && !${AU}.paused && ${AU}.currentTime > 640.5 && ${AU}.currentTime < 660`), JSON.stringify([await js('window.__plays'), await js(`${AU}?.currentTime ?? null`)]));
        const first = (await js('window.__plays'))?.[0];
        t.equal('the first play() is in the task of the tap, with its file', [first?.press, first?.active, first?.src], [true, true, true]);
        t.ok('nothing of it was refused', (await js('window.__plays')).every((p) => p.said !== 'NotAllowedError'), JSON.stringify(await js('window.__plays')));
      } finally { await kit.close(); }
    },
  };
  const from = Date.now();
  const late = new Promise((_, no) => { setTimeout(() => no(new Error(`${section} took more than 150 s`)), 150_000).unref(); });
  try { await Promise.race([sections[section](), late]); } catch (e) { t.ok(`${section} ran to its end`, false, e.stack?.slice(0, 600)); }
  t.equal('no error in a page', [...phone.errors, ...mac.errors], []);
  for (const d of [phone, mac]) t.ok(`${d.name}: only this note was signed`, !d.s || d.s.kinds.every((k) => k === 30078), d.s?.kinds.join());
  relay.kill();
  // A page left open plays on, and after some sections the browser stands still.
  await Promise.all([phone.close(), mac.close()]);
  print(`${lines.join('\n')}\n   ${Math.round((Date.now() - from) / 1000)} s`);
  return t.fails;
}

const ALL = ['misfits', 'offline', 'no', 'back', 'live', 'sats', 'older', 'dead', 'gone', 'slow', 'off', 'song', 'playing', 'pause', 'accounts', 'keep', 'held', 'card', 'waits', 'unlock', 'refused', 'webkit'];
const fails = await runWorlds(ALL, world);
print(fails ? `\n${fails} now-playing check(s) FAILED.` : '\nAll now-playing checks passed.');
closeHost();
await exit(fails ? 1 : 0);
