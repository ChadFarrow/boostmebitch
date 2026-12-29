// "Sync my bookmarks" (alpha only): two devices of one person, a phone (390 px) and a computer
// (1280 px), with one throwaway key behind a NIP-46 signer on this machine (docs/nostr.md, "Clip
// bookmarks on your other devices"). The rules of the merge are `check:bookmarksync`; this drives
// the wiring: the reads, the signer, the switch, the accounts and the words on My clips.
//
// Usage:
//   NEXT_PUBLIC_ALPHA=1 NEXT_PUBLIC_CLIPS=on npm run build && npm run e2e:server -- start -p 4010 -H 127.0.0.1
//   APP_URL=http://127.0.0.1:4010 npm run e2e:bookmarksync
//   ONLY=join,both runs those sections; SHOTS=<dir> also writes the pictures.
//
// It counts what each device asks of the signer: a page that finds nothing new asks nothing.
// NOT HERE: the tap itself in all its states, and the clip maker (e2e:clipbookmarks).
import { createRelay } from './local-relay.mjs';
import { MINI_BAR, checker, exit, launchChrome } from './cdp.mjs';
import { TRIGGER, closeHost, HOST, item, openDevice, own, person, runWorlds, show, worldTime } from './two-devices.mjs';
import { finalizeEvent, nip44 } from 'nostr-tools';

const print = (l) => console.log(l);
const browser = await launchChrome({ name: 'bookmarksync', args: ['--disable-gpu'], autoplay: true, clock: true });

const SHOW = show(1, 'podcast', 'E2E Marked Show');
const PRIVATE = show(3, 'podcast', 'E2E Private Show'); // Podcast Index does not know it
const VIDEO = `${HOST}/v.mp4`;
const ROWS = [0, 1, 2, 3, 4, 5].map((k) => ({ ...item(SHOW, k), ...(k === 5 ? { alternateEnclosures: [{ source: VIDEO, type: 'video/mp4' }] } : {}) }));
const D = 'boostmebitch:bookmarks';
const isList = (e) => e.kind === 30078 && e.tags.some((x) => x[0] === 'd' && x[1] === D);
const DAY = 86_400_000;
const OFF = `document.querySelector('[data-bookmark-sync-off]')`;
const SWITCH = `document.querySelector('[data-bookmark-sync]')`;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

async function world(section) {
  const time = worldTime();
  const { wait, till, now, ms } = time;
  const lines = [];
  const t = checker((l) => lines.push(l));
  const console = { log: (l) => lines.push(l) };
  let arrived = []; let reads = 0; let relayDown = false; let indexDown = false;
  const relay = createRelay({
    port: 0, log: null,
    onEvent: (e) => { if (isList(e)) arrived.push(e); },
    refuse: (e) => (relayDown && e.kind !== 24133 ? 'error: e2e' : null),
    reqDelay: (fs) => { if (fs.some((f) => f['#d']?.includes(D))) reads += 1; return relayDown && !fs.some((f) => f.kinds?.includes(24133)) ? Infinity : 0; },
  });
  const RELAY = `ws://127.0.0.1:${await relay.ready}`;
  const held = (p) => [...relay.events.values()].find((e) => isList(e) && e.pubkey === p.pk);
  const text = (p) => { const e = held(p); return e?.content ? nip44.v2.decrypt(e.content, own(p)) : null; };
  const onRelay = (p) => { try { return JSON.parse(text(p)).marks.map((m) => m[0]).sort(); } catch { return null; } };
  /** What another device of `p` sent. */
  const plant = (p, v, at = now()) => {
    const old = held(p); if (old) relay.events.delete(old.id);
    const e = finalizeEvent({ kind: 30078, created_at: at, tags: [['d', D]], content: v === '' ? '' : nip44.v2.encrypt(JSON.stringify(v), own(p)) }, p.sk);
    relay.events.set(e.id, e);
  };
  const mark = (id, k, x = {}) => ({ id, at: ms() - 60_000 * (10 - k), t: 200 + k, feedGuid: SHOW.podcastGuid, itemGuid: `sync-item-${k}`, enclosureUrl: `${HOST}/a.wav?k=${k}`, episodeTitle: `Sync item ${k}`, showTitle: SHOW.title, durationSec: 1800, ...x });
  const store = (...marks) => JSON.stringify({ marks: marks.sort((a, b) => b.at - a.at), gone: [] });

  async function device(name, width) {
    const answer = (path, q) => {
      const of = q.some((v) => v.includes(SHOW.podcastGuid) || v === String(SHOW.id));
      if (indexDown && /by-guid/.test(path)) return 429;
      return {
        '/api/by-guid': of ? { podcast: SHOW } : null, '/api/feed': of ? { podcast: SHOW, episodes: ROWS } : null,
        '/api/episode-by-guid': (() => { const e = of && ROWS.find((r) => q.includes(r.guid)); if (!e) return null; return { episode: { ...e, alternateEnclosures: undefined } }; })(),
        '/api/audio-probe': { status: 206 }, '/api/value-splits': { splits: [] }, '/api/item-value': { read: true, value: null },
        '/api/live-shows': { items: [], unverifiedFeeds: 0, truncated: false }, '/api/clips': { clips: [], items: [] },
      }[path];
    };
    const d = await openDevice(browser, { name, width, time, signerRelay: RELAY, answer });
    const { js, until, tap, setup, open } = d;
    const press = async (el) => { await until(`!!${el}`, 8000); await js(`${el}?.scrollIntoView({ block: 'center' }); 1`); await tap(el); };
    const row = (id, what) => `document.querySelector('[data-clip-bookmark="${id}"] [data-clip-bookmark-${what}]')`;
    return Object.assign(d, {
      press,
      /** `marks`: on the device. `mine`: in the account's own list, with the switch on. */
      setup: (p, { marks = [], mine = null, kind = 'bunker', extra = {} } = {}) => setup(p, { kind, extra: {
        ...(marks.length ? { 'bmb:clip_bookmarks': store(...marks) } : {}),
        ...(mine ? { [`bmb:bookmark_sync:${p.npub}`]: kind, [`bmb:clip_bookmarks:${p.npub}`]: store(...mine) } : {}), ...extra } }),
      async clips() { await open('/podcasts/clips'); return until(`!!document.querySelector('[data-clip-bookmarks]')`, 20000); },
      /** The rows on My clips, by id. */
      ids: () => js(`[...document.querySelectorAll('[data-clip-bookmark]')].map((e) => e.getAttribute('data-clip-bookmark')).sort()`),
      where: () => js(`document.querySelector('[data-clip-bookmarks-where]')?.getAttribute('data-clip-bookmarks-where') ?? null`),
      none: () => js(`document.querySelector('[data-clip-bookmarks-empty]')?.textContent ?? ''`),
      words: () => js(`document.querySelector('[data-clip-bookmarks-where]')?.textContent ?? ''`),
      disk: (npub) => js(`(JSON.parse(localStorage.getItem('bmb:clip_bookmarks${npub ? `:${npub}` : ''}') ?? '{"marks":[]}').marks).map((b) => b.id).sort()`),
      sw: () => js(`localStorage.getItem('bmb:bookmark_sync:${d.p.npub}')`),
      row: () => js(`${SWITCH}?.getAttribute('data-bookmark-sync') ?? null`),
      rowText: () => js(`${SWITCH}?.textContent ?? ''`),
      flip: () => press(SWITCH),
      /** "Copies on Nostr", and REMOVE FROM NOSTR of the bookmarks. */
      async removeCopy() {
        const b = `document.querySelector('[data-bookmarks-remove] button')`;
        if (!(await js(`!!${b}`))) { await press(`document.querySelector('[data-menu-row="copies"]')`); await until(`!!${b}`, 5000); }
        await press(b);
      },
      async turnOn() { await d.settings(); await d.flip(); return till(async () => (await d.row()) === 'on', 25000); },
      remove: (id) => press(row(id, 'remove')),
      undo: (id) => press(`document.querySelector('[data-clip-bookmark-removed="${id}"] [data-clip-bookmark-undo]')`),
      make: (id) => press(row(id, 'make')),
      /** The real tap, in the full player. */
      async mark(k) {
        await open(`/?podcast=${SHOW.podcastGuid}`);
        await until(`document.body.textContent.includes('Sync item ${k}')`, 20000); await wait(500);
        await press(`(() => { const li = [...document.querySelectorAll('ul > li')].find((x) => [...x.querySelectorAll('*')].some((n) => n.textContent.trim() === 'Sync item ${k}'));
          return li?.querySelector('button[data-row-play], button[aria-label^="Play "], button[aria-label^="Resume "]') ?? li; })()`);
        await until(`(() => { const a = document.querySelector('${MINI_BAR} audio'); return !!a && !a.paused && a.currentTime > 0.3; })()`, 15000);
        await js(`document.querySelector('${MINI_BAR}').click()`);
        await until(`!!document.querySelector('[data-bookmark]')`, 10000);
        await tap(`document.querySelector('[data-bookmark]')`);
        return till(async () => /Bookmarked at/.test(await js(`document.querySelector('[data-bookmark-line]')?.innerText ?? ''`)), 5000);
      },
      said: async () => `${name}: ${JSON.stringify({ sw: await d.sw(), where: await d.where(), row: await d.row(), ids: await d.ids(), calls: d.s.calls, relay: onRelay(d.p), reads, arrived: arrived.length })}`,
    });
  }
  const phone = await device('phone', 390);
  const mac = await device('mac', 1280);
  const shows = (d, want, n = 25000) => till(async () => same(await d.ids(), want), n);
  const holds = (p, want, n = 25000) => till(() => same(onRelay(p), want), n);
  /** Both on, with these on both and nothing waiting. */
  async function pair(marks) {
    const p = person();
    await phone.setup(p, { mine: marks }); await mac.setup(p, { mine: marks });
    await phone.clips(); await holds(p, marks.map((b) => b.id).sort());
    await mac.clips(); await till(async () => (await mac.where()) === 'same' && (await phone.where()) === 'same', 25000);
    await wait(25000); arrived = [];
    return p;
  }

  const sections = {
    async join() {
      console.log('\njoin: the switch comes on, on the phone and then on the computer');
      const me = person();
      await phone.setup(me, { marks: [mark('a', 0), mark('b', 1)] }); await mac.setup(me, { marks: [mark('c', 2)] });
      await phone.clips(); await wait(8000);
      t.equal('off at first: no read, no request, no note', [reads, phone.s.calls.length, arrived.length], [0, 0, 0]);
      t.ok('My clips says that they are here only, and how to sync', /on this device only\. To have them on your other devices, turn on “Sync my bookmarks”/.test(await phone.words()), await phone.words());
      await phone.shot('clips-off');
      await phone.settings();
      t.equal('the switch is there, and off', await phone.row(), 'off');
      t.ok('it says what others can see', /others can see that you saved something, and when/.test(await phone.rowText()), await phone.rowText());
      await phone.js(`${SWITCH}.scrollIntoView({ block: 'center' }); 1`); await phone.shot('switch-off');
      await phone.flip();
      t.ok('it tests the signer, and comes on', await till(async () => (await phone.row()) === 'on', 25000), await phone.said());
      t.ok('the list goes out', await holds(me, ['a', 'b']), await phone.said());
      await phone.shot('switch-on');
      const e = held(me);
      t.equal('the open part names nothing', e.tags, [['d', D]]);
      t.equal('the private part has no address', /https?:/.test(text(me)), false);
      t.equal('the list of the device moved into that of the account', [await phone.disk(), await phone.disk(me.npub)], [[], ['a', 'b']]);
      await mac.clips();
      t.ok('on the computer too, from My clips', await mac.turnOn(), await mac.said());
      // Back to My clips opens it again, and each opening asks the signer once for the account's
      // own clips (kind 27235, the login proof): `clipsOpened` lets the check at the end know.
      await mac.leave(); mac.clipsOpened = 1;
      t.ok('...where its own row stays on the screen', (await mac.ids()).includes('c'), await mac.said());
      t.ok('the relay has them all', await holds(me, ['a', 'b', 'c']), await mac.said());
      await mac.clips();
      t.ok('the computer shows them all', await shows(mac, ['a', 'b', 'c']), await mac.said());
      t.ok('...with the title, from the note', await mac.js(`document.querySelector('[data-clip-bookmark="a"]').innerText.includes('Sync item 0')`));
      t.ok('...and says so', await till(async () => /the same on each device/.test(await mac.words())), await mac.words());
      await mac.shot('clips-synced');
      await phone.clips();
      t.ok('the phone shows them all', await shows(phone, ['a', 'b', 'c']), await phone.said());
      await till(async () => (await phone.where()) === 'same'); await phone.shot('clips-synced');
      await wait(30000); arrived = [];
      await phone.clips(); await wait(30000);
      t.equal('opening the app again asks nothing and writes nothing', [phone.s.calls, arrived.length], [[], 0]);
    },
    async both() {
      console.log('\nboth: one added on the phone while one is removed on the computer');
      const me = await pair([mark('a', 0), mark('b', 1), mark('c', 2)]);
      await mac.remove('a');
      t.ok('the tap in the full player', await phone.mark(3), await phone.said());
      const [added] = (await phone.disk(me.npub)).filter((id) => !['a', 'b', 'c'].includes(id));
      const want = [added, 'b', 'c'].sort();
      t.ok('the relay has both changes', await holds(me, want, 60000), await phone.said());
      t.ok('the computer has both', await till(async () => { await mac.front(); return same(await mac.ids(), want); }, 60000), await mac.said());
      await phone.clips();
      t.ok('the phone has both', await shows(phone, want), await phone.said());
      await wait(30000);
      t.ok('some taps, few notes', arrived.length <= 4, String(arrived.length));
      await mac.remove('b'); await holds(me, [added, 'c'].sort(), 40000); await phone.front();
      t.ok('a removal reaches the phone', await shows(phone, [added, 'c'].sort()), await phone.said());
      await mac.undo('b'); await holds(me, want, 40000); await phone.front();
      t.ok('...and so does its UNDO', await shows(phone, want), await phone.said());
    },
    async down() {
      console.log('\ndown: the relays do not answer');
      const me = await pair([mark('a', 0), mark('b', 1)]);
      relayDown = true; phone.s.calls.length = 0;
      await phone.remove('a'); await wait(40000);
      t.equal('nothing is written', [arrived.length, onRelay(me)], [0, ['a', 'b']]);
      t.equal('the signer is not asked', phone.s.calls, []);
      t.ok('My clips says why', /sync when your relays answer/.test(await phone.words()), await phone.words());
      relayDown = false;
      t.ok('it goes out by itself when they answer', await holds(me, ['b'], 90000), await phone.said());
      relayDown = true; await phone.setup(me, { mine: [] }); await phone.clips();
      t.ok('a new device never says "No bookmarks yet" before a read has answered', !/No bookmarks yet/.test(await phone.none()), await phone.none());
      t.ok('...and says why there are none', await till(async () => /Those of your other devices come when your relays answer/.test(await phone.none()), 40000), await phone.none());
      await phone.shot('clips-none-offline');
      relayDown = false;
      t.ok('...until they are there', await shows(phone, ['b'], 90000), await phone.said());
    },
    async index() {
      console.log('\nindex: Podcast Index does not answer');
      const me = person(); indexDown = true;
      await phone.setup(me, { mine: [mark('a', 0)] }); await phone.clips();
      t.ok('My clips names Podcast Index and not the relays', await till(async () => /Podcast Index did not answer/.test(await phone.words()), 40000), await phone.words());
      t.equal('nothing of it goes out', arrived.length, 0);
      indexDown = false;
      t.ok('it goes out when it answers', await holds(me, ['a'], 150000), await phone.said());
    },
    async stopped() {
      console.log('\nstopped: the switch stopped, and the person wants it off');
      const me = person(); const extra = { [`bmb:bookmark_sync:${me.npub}`]: 'stopped' };
      await phone.setup(me, { mine: [mark('a', 0)], extra }); await phone.clips();
      t.ok('My clips says so', await till(async () => /Syncing has stopped/.test(await phone.words())), await phone.words());
      await phone.settings(); await phone.js(`${SWITCH}.scrollIntoView({ block: 'center' }); 1`); await phone.shot('switch-stopped');
      await phone.press(OFF);
      t.ok('TURN SYNC OFF gives the bookmarks back to the device', await till(async () => (await phone.sw()) === null) && same(await phone.disk(), ['a']), await phone.said());
      await phone.leave();
      t.ok('...and My clips shows them, with no reload', await shows(phone, ['a'], 5000), await phone.said());
      await mac.setup(me, { mine: [mark('a', 0)], kind: 'amber', extra: { [`bmb:bookmark_sync:${me.npub}`]: 'bunker' } });
      await mac.clips(); await mac.settings(); await mac.press(OFF);
      t.ok('...also with Amber, after another signer', await till(async () => (await mac.sw()) === null) && same(await mac.disk(), ['a']), await mac.said());
      t.ok('...and the button goes', await till(async () => !(await mac.js(`!!${OFF}`))));
      await phone.setup(me, { mine: [mark('a', 0)], extra: { [`bmb:bookmark_sync:${me.npub}`]: 'extension' } });
      await phone.clips(); await phone.settings(); await phone.press(OFF);
      t.ok('...and with another signer than the one it came on with', await till(async () => (await phone.sw()) === null) && same(await phone.disk(), ['a']), await phone.said());
      t.equal('the focus goes to the switch', await phone.js(`document.activeElement === ${SWITCH}`), true);
      t.equal('nothing was sent and nobody was asked', [arrived.length, phone.s.calls.length], [0, 0]);
    },
    async leave() {
      console.log('\nleave: the app goes to the back right after a change');
      const me = await pair([mark('a', 0), mark('b', 1)]);
      await phone.remove('a');
      t.ok('My clips does not say "the same" yet', /goes to your other devices in a moment/.test(await phone.words()), await phone.words());
      await phone.hide(true);
      t.ok('the change goes out at once', await holds(me, ['b'], 5000), await phone.said());
    },
    async off() {
      console.log('\noff: the switch goes off, and the list is removed from Nostr');
      const me = await pair([mark('a', 0), mark('b', 1)]);
      await phone.settings(); await phone.flip();
      t.ok('off', await till(async () => (await phone.row()) === 'off'), await phone.said());
      t.equal('the bookmarks stay, as those of this device', [await phone.disk(), await phone.disk(me.npub), await phone.js(`localStorage.getItem('bmb:bookmark_copy:${me.npub}')`)], [['a', 'b'], [], null]);
      reads = 0; await phone.clips(); await phone.remove('a'); await wait(20000); await phone.front(); await wait(5000);
      t.equal('nothing is read and nothing is written', [reads, arrived.length, phone.s.calls.length], [0, 0, 0]);
      t.ok('My clips says that they are here only', /on this device only/.test(await phone.words()), await phone.words());
      await phone.settings();
      await phone.removeCopy();
      t.ok('REMOVE FROM NOSTR empties it', await till(() => held(me)?.content === '', 20000), await phone.said());
      await mac.front();
      t.ok('the computer stops, and keeps its bookmarks', await till(async () => (await mac.sw()) === null, 20000) && same(await mac.disk(), ['a', 'b']) && same(await mac.ids(), ['a', 'b']), await mac.said());
      await mac.settings();
      t.ok('...and its switch says why', /removed from Nostr on another device/.test(await mac.rowText()), await mac.rowText());
      await wait(20000); t.equal('...and sends no new list', held(me).content, '');
      t.ok('on again: a new list goes out', await mac.turnOn() && await holds(me, ['a', 'b']), await mac.said());
    },
    async accounts() {
      console.log('\naccounts: signed out, and another person on the same device');
      const me = await pair([mark('a', 0), mark('b', 1)]);
      await mac.js(`localStorage.setItem('bmb:clip_bookmarks', ${JSON.stringify(store(mark('z', 4)))}); 1`);
      await mac.clips();
      t.ok('signed in, the account shows its own', await shows(mac, ['a', 'b']), await mac.said());
      await mac.tap(TRIGGER);
      await mac.until(`!!document.querySelector('[data-menu-row="signout"]')`, 8000);
      await mac.tap(`document.querySelector('[data-menu-row="signout"]')`);
      t.ok('signed out: only those of the device', await shows(mac, ['z']), await mac.said());
      t.equal('...and the words name no switch', await mac.words(), 'Places to clip later. They are on this device only.');
      const you = person(); arrived = []; reads = 0;
      await mac.js(`localStorage.setItem('bmb:npub', '${you.npub}'); 1`);
      await mac.clips(); await wait(15000);
      t.equal('another account: the same, and no read and no note', [await mac.ids(), reads, arrived.length], [['z'], 0, 0]);
      t.equal('the first account keeps its list here', await mac.disk(me.npub), ['a', 'b']);
    },
    async unknown() {
      console.log('\nunknown: a show that Podcast Index does not know can be a private one');
      const me = person();
      await phone.setup(me, { marks: [mark('a', 0), mark('p', 1, { feedGuid: PRIVATE.podcastGuid, itemGuid: 'secret-item', episodeTitle: 'A secret', showTitle: PRIVATE.title, enclosureUrl: 'https://private.example.invalid/a.mp3?key=1' })] });
      await phone.open(); await phone.turnOn();
      t.ok('only the other one goes', await holds(me, ['a']), await phone.said());
      t.equal('nothing of it is in the note', /secret|private|0003/i.test(text(me)), false);
      await phone.clips();
      t.ok('it stays on the device', await shows(phone, ['a', 'p']), await phone.said());
      t.ok('...and My clips says so', await till(async () => /One stays on this device only: Podcast Index does not know its show/.test(await phone.words()), 20000), await phone.words());
      await phone.shot('clips-one-stays');
      await wait(20000); t.equal('...and nothing is sent again', arrived.length, 1);
    },
    async later() {
      console.log('\nlater: a list from a later version of the app');
      const me = person(); plant(me, { v: 2, things: [1] }); const was = held(me).id;
      await phone.setup(me, { mine: [mark('a', 0)] }); await phone.clips(); await wait(20000);
      await phone.remove('a'); await phone.undo('a'); await wait(20000);
      t.equal('nothing goes over it', [held(me).id, arrived.length], [was, 0]);
      t.ok('My clips says that they do not sync', /They do not sync: this version of the app cannot read the list on Nostr/.test(await phone.words()), await phone.words());
      relay.events.delete([...relay.events].find(([, e]) => e.id === was)[0]);
      await phone.clips(); await wait(20000);
      t.equal('...also when the relays that answer do not have it', arrived.length, 0);
      t.ok('...and My clips still says so', /cannot read the list on Nostr/.test(await phone.words()), await phone.words());
    },
    async signer() {
      console.log('\nsigner: one that says no, and one that is silent');
      const me = person();
      await phone.setup(me, { marks: [mark('a', 0)] }); phone.s.mode = 'no';
      await phone.open(); await phone.settings(); await phone.flip();
      t.ok('the switch stays off, and says why', await till(async () => (await phone.row()) === 'no', 30000) && /Still off/.test(await phone.rowText()), await phone.said());
      t.equal('...and the bookmarks did not move', [await phone.disk(), await phone.sw()], [['a'], null]);
      phone.s.mode = 'ok'; await phone.setup(me, { mine: [mark('a', 0)] });
      await phone.clips(); await holds(me, ['a']); await wait(25000); arrived = [];
      await wait(60000);
      t.equal('with no change nothing is sent again', arrived.length, 0);
      phone.s.mode = 'silent'; await phone.remove('a');
      t.ok('a silent signer: My clips says so', await till(async () => (await phone.where()) === null || (await phone.where()) === 'signer', 60000), await phone.said());
      const calls = phone.s.calls.length; await wait(60000);
      t.ok('...and it is not asked again and again', phone.s.calls.length - calls <= 1, phone.s.calls.join());
      phone.s.mode = 'ok';
      t.ok('it goes out when the signer answers', await holds(me, [], 400000), await phone.said());
    },
    async amber() {
      console.log('\namber: a signer that opens as its own app');
      const me = person(); await phone.setup(me, { marks: [mark('a', 0)], kind: 'amber' });
      await phone.clips(); await wait(8000);
      t.equal('no read, and the words name no switch that he cannot use', [reads, await phone.words()], [0, 'Places to clip later. They are on this device only.']);
      await phone.settings();
      t.ok('the row says why', (await phone.row()) === 'cannot' && /Not with Amber/.test(await phone.rowText()), await phone.rowText());
    },
    async clocks() {
      console.log('\nclocks: a bookmark from a clock that is a day ahead');
      const ahead = mark('a', 0, { at: ms() + DAY });
      const me = await pair([ahead, mark('b', 1)]);
      await phone.front(); await mac.front(); await wait(90000);
      t.equal('the devices do not send to each other without end', arrived.length, 0);
      await mac.remove('a'); await holds(me, ['b'], 40000); await phone.front();
      t.ok('its removal counts on both', await shows(phone, ['b']), await phone.said());
    },
    async maker() {
      console.log('\nmaker: MAKE A CLIP from one that came from the other device');
      const me = person();
      await phone.setup(me, { mine: [mark('a', 0), mark('v', 5, { video: { file: 'alternate', url: VIDEO, type: 'video/mp4' } })] });
      await phone.clips(); await holds(me, ['a', 'v']);
      await mac.setup(me, { mine: [] }); await mac.clips(); await shows(mac, ['a', 'v']);
      const TIMES = `['start', 'end'].map((b) => document.querySelector('[data-clip-value=' + b + ']')?.value)`;
      await mac.make('a');
      t.ok('it opens at the place', await till(async () => same(await mac.js(TIMES), ['2:20', '3:20']), 20000), JSON.stringify(await mac.js(TIMES)));
      await mac.clips(); await shows(mac, ['a', 'v']); await mac.make('v');
      t.ok('one of the picture opens too', await till(async () => same(await mac.js(TIMES), ['2:25', '3:25']), 20000), JSON.stringify(await mac.js(TIMES)));
      t.ok('...with the video file of the feed', await till(() => mac.js(`[...document.querySelectorAll('video, audio')].some((v) => v.src === '${VIDEO}')`), 15000), await mac.js(`JSON.stringify([...document.querySelectorAll('video, audio')].map((v) => v.src))`));
    },
  };
  const from = Date.now();
  const late = new Promise((_, no) => { setTimeout(() => no(new Error(`${section} took more than 240 s`)), 240_000).unref(); });
  try { await Promise.race([sections[section](), late]); } catch (e) { t.ok(`${section} ran to its end`, false, e.stack?.slice(0, 600)); }
  t.equal('no error in a page', [...phone.errors, ...mac.errors], []);
  for (const d of [phone, mac]) t.ok(`${d.name}: only this note was signed`, !d.s || (d.s.kinds.every((k) => k === 30078 || k === 27235) && d.s.kinds.filter((k) => k === 27235).length <= (d.clipsOpened ?? 0)), d.s?.kinds.join());
  relay.kill();
  await Promise.all([phone.close(), mac.close()]);
  print(`${lines.join('\n')}\n   ${Math.round((Date.now() - from) / 1000)} s`);
  return t.fails;
}

const ALL = ['join', 'both', 'down', 'index', 'stopped', 'leave', 'off', 'accounts', 'unknown', 'later', 'signer', 'amber', 'clocks', 'maker'];
const fails = await runWorlds(ALL, world);
print(fails ? `\n${fails} bookmark-sync check(s) FAILED.` : '\nAll bookmark-sync checks passed.');
closeHost();
await exit(fails ? 1 : 0);
