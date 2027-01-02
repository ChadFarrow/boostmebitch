// WHERE THE SOUND STARTS, which is not what the bar says (docs/ui.md, "A jump is done when the
// element says `seeked`"). Chad, iPhone, 2027-01-01: PICK UP moved the bar to 27:25, and the
// episode played from the beginning.
//
// Usage:
//   NEXT_PUBLIC_ALPHA=1 npm run build && npm run e2e:server -- start -p 4010 -H 127.0.0.1
//   APP_URL=http://127.0.0.1:4010 npm run e2e:soundplace          (ONLY=same,plain for a part)
//
// NO COMPUTER BROWSER LOSES A JUMP, so the page gets an <audio> that does what the iPhone did in
// its log of 2026-11-20 (scripts/e2e-resume.mjs, 2b): a jump it cannot take is never finished.
// `currentTime` reads the target, `seeking` stays true, `seeked` and `playing` never come, and
// the sound runs on from where it was. `window.__real` is the clock under that lie, and
// `window.__heard` every second that was not muted: the checks read those two, never the bar
// alone. That the iPhone loses the jump of a PAUSED element after its page was away is a model of
// Chad's report, not a measurement.
import { createRelay } from './local-relay.mjs';
import { MINI_BAR, PICK_WEBLN, checker, exit, launchChrome, wait } from './cdp.mjs';
import { AU, BAR, HOST, SEC, closeHost, item, now, openDevice, own, payee, person, runWorlds, show, till } from './two-devices.mjs';
import { createServer } from 'node:http';
import { finalizeEvent, nip44 } from 'nostr-tools';

const browser = await launchChrome({ name: 'soundplace', args: ['--disable-gpu'], autoplay: true });
const D = 'boostmebitch:now-playing';
const SHOW = show(1, 'podcast', 'E2E Sync Show');
const ROWS = [0, 1, 2].map((k) => item(SHOW, k));
// A host that does not know ranges: a request for a part gets the whole file.
const plain = createServer(async (req, res) => {
  const r = await fetch(`${HOST}/a.wav`);
  res.writeHead(200, { 'content-type': 'audio/wav', 'content-length': r.headers.get('content-length') });
  res.end(Buffer.from(await r.arrayBuffer()));
});
await new Promise((r) => plain.listen(0, '127.0.0.1', r));
const NO_RANGE = { ...item(SHOW, 3), enclosureUrl: `http://127.0.0.1:${plain.address().port}/a.wav` };
/** Videos: their <video> loses each jump with `cold 99 video`. */
const VIDEOS = [4, 5].map((k) => ({ ...item(SHOW, k), enclosureType: 'video/mp4' }));
const CARD = `[...document.querySelectorAll('[data-other-device]')].find((c) => c.checkVisibility({ visibilityProperty: true }))`;

/** THE PHONE'S OWN LOG (#1171, 2027-01-01, a downloaded episode, `cold`), line by line:
 *    loadedmetadata rs=1 paused=1 · seek.start ev=play from=0 to=3499 · canplay rs=4 ct=3499 · no `seeked`
 *    seek.start ev=again from=3499 to=3499 · seeked ct=0 · no `playing`, and the clock stays at 0
 *  So: a source that loaded while it was PAUSED never finishes its first jump, and it gives no
 *  sound. A second jump to the same place ends the open one at 0, with `seeking` and `seeked`
 *  (WebKit's `seekTask`: "ignored seek"). A source that loads while the element plays takes its
 *  jump (16 of 16 in our iPhone logs). `cold 1` = also the first such jump is lost.
 *  `e2e:lose`: `paused` = each jump of a paused element is lost; `early` = also the first one of
 *  an element that plays; `n` = also the first n of an element that plays. */
const IPHONE = `
  window.__heard = []; window.__lost = []; window.__bar = [];
  {
    const P = HTMLMediaElement.prototype;
    const ct = Object.getOwnPropertyDescriptor(P, 'currentTime'); const sk = Object.getOwnPropertyDescriptor(P, 'seeking');
    const mode = () => localStorage.getItem('e2e:lose') ?? '';
    const lie = new WeakMap(); let early = false; let left = null;
    const cold = new WeakSet(); const stuck = new WeakMap(); // stuck: { t, open }
    // THE FALSE END (#1172, 20:55:06): 170 ms after \`playing\`, \`pause\` and \`ended\` in the middle of
    // the file. WebKit then states the place as the length, and ▶ begins at 0. \`end 1\` = the first
    // source only, \`endat 1700\` = each source stops at 1700, as a file with a wrong length does.
    window.__left = () => { left = undefined; }; // the next \`n\` counts from the start
    const over = new WeakMap(); const proto = (k) => Object.getOwnPropertyDescriptor(P, k);
    for (const k of ['ended', 'duration']) { const was = proto(k); Object.defineProperty(P, k, { ...was, get() { return over.has(this) ? (k === 'ended' ? true : over.get(this)) : was.get.call(this); } }); }
    const gen = new WeakMap(); window.addEventListener('emptied', (e) => gen.set(e.target, (gen.get(e.target) ?? 0) + 1), true);
    // \`g\`: the source that this end was meant for. Chrome can say \`playing\` twice for one.
    const finish = (el, g = gen.get(el)) => { if (over.has(el) || el.paused || g !== gen.get(el)) return; over.set(el, ct.get.call(el)); window.__ends = (window.__ends ?? 0) + 1; el.pause(); setTimeout(() => el.dispatchEvent(new Event('ended')), 10); };
    const play = P.play; P.play = function () { if (over.has(this)) { over.delete(this); ct.set.call(this, 0); } return play.call(this); };
    window.addEventListener('emptied', (e) => over.delete(e.target), true);
    window.addEventListener('playing', (e) => { const el = e.target; if (!/^end \\d/.test(mode()) || !(el instanceof HTMLAudioElement) || ct.get.call(el) < 30) return;
      left ??= Number(/\\d+/.exec(mode())[0]); if (left > 0) { left -= 1; const g = gen.get(el); setTimeout(() => finish(el, g), 170); } }, true);
    // SOUND THAT STARTS MUTED IS DEAD on an iPhone (#1175, #1176, \`npm run ios:start\`): \`playing\`, then
    // \`pause\` and \`ended\` at the place where it stands. Muted while it runs is fine.
    window.__dead = 0;
    window.addEventListener('playing', (e) => { const el = e.target; if (/iPhone/.test(navigator.userAgent) && el instanceof HTMLAudioElement && el.muted && e.isTrusted) { window.__dead += 1; const g = gen.get(el); setTimeout(() => finish(el, g), 5); } }, true);
    window.addEventListener('timeupdate', (e) => { const to = /^endat (\\d+)/.exec(mode()); if (to && ct.get.call(e.target) >= Number(to[1])) finish(e.target); }, true);
    const say = (el, ...types) => setTimeout(() => { for (const x of types) el.dispatchEvent(new Event(x)); }, 10);
    Object.defineProperty(P, 'currentTime', { ...ct, get() { return stuck.get(this)?.t ?? lie.get(this) ?? ct.get.call(this); }, set(v) {
      if (/^end/.test(mode())) { ct.set.call(this, v); return; }
      if (/^else/.test(mode()) && this.src.startsWith('blob:')) { // the browser's own seeked, canplay and playing, at 30 s
        left ??= Number(/\\d+/.exec(mode())[0]);
        if (left > 0) { left -= 1; window.__lost.push('else:' + Math.round(v)); ct.set.call(this, 30); return; }
      }
      if (this instanceof (/video/.test(mode()) ? HTMLVideoElement : HTMLAudioElement) && /cold/.test(mode())) {
        left ??= Number(/\\d+/.exec(mode())?.[0] ?? 0);
        const s = stuck.get(this);
        if (s && Math.abs(v - s.t) < 1) { window.__lost.push('dropped:' + Math.round(v)); stuck.set(this, { t: 0, open: false }); say(this, 'seeking', 'timeupdate', 'seeked'); return; }
        if (s || cold.has(this) || left > 0) { if (!s && !cold.has(this)) left -= 1; window.__lost.push('cold:' + Math.round(v)); stuck.set(this, { t: v, open: true }); say(this, 'seeking'); return; }
        ct.set.call(this, v); return;
      }
      if (this instanceof HTMLAudioElement && mode() && Math.abs(v - ct.get.call(this)) > 1) {
        left ??= Number(/\\d+/.exec(mode())?.[0] ?? 0);
        const why = this.paused ? 'paused' : /early/.test(mode()) && !early ? 'early' : left > 0 ? 'playing' : '';
        if (why === 'early') early = true;
        if (why === 'playing') left -= 1;
        if (why) { window.__lost.push(why + ':' + Math.round(v)); lie.set(this, v); this.dispatchEvent(new Event('seeking')); return; }
      }
      lie.delete(this); ct.set.call(this, v);
    } });
    Object.defineProperty(P, 'seeking', { ...sk, get() { const s = stuck.get(this); return s ? s.open : lie.has(this) || sk.get.call(this); } });
    for (const type of ['seeked', 'playing']) window.addEventListener(type, (e) => { if (lie.has(e.target) || (stuck.has(e.target) && e.isTrusted)) e.stopImmediatePropagation(); else if (type === 'playing') cold.delete(e.target); }, true);
    window.addEventListener('loadedmetadata', (e) => { if (e.target.paused) cold.add(e.target); else cold.delete(e.target); }, true);
    window.addEventListener('emptied', (e) => { lie.delete(e.target); cold.delete(e.target); stuck.delete(e.target); }, true);
    window.__real = (el) => (stuck.has(el) ? 0 : ct.get.call(el));
    let last = -1;
    setInterval(() => {
      const a = ${AU}; if (!a) return;
      const bar = (${BAR}.match(/\\b\\d+(?::\\d\\d){1,2}\\b/)?.[0] ?? '-1') + (/buffering/i.test(${BAR}) ? ' loads' : '') + (a.paused ? ' paused' : '');
      if (window.__bar.at(-1) !== bar) window.__bar.push(bar);
      if (stuck.has(a)) return;
      const t = ct.get.call(a); const runs = !a.paused && a.readyState >= 3 && t !== last; last = t;
      if (runs && !a.muted) window.__heard.push([t, a.currentSrc.slice(-3)]);
    }, 40);
  }`;

async function world(section) {
  const lines = []; const t = checker((l) => lines.push(l)); const log = (l) => lines.push(l);
  const relay = createRelay({ port: 0, log: null });
  const RELAY = `ws://127.0.0.1:${await relay.ready}`;
  const rows = [...ROWS, NO_RANGE, ...VIDEOS];
  const d = await openDevice(browser, { name: 'phone', width: Number(process.env.WIDTH) || 390, signerRelay: RELAY, source: `${IPHONE}
      if (localStorage.getItem('e2e:wallet')) { ${PICK_WEBLN}
        window.webln = { enabled: true, enable: async () => {}, getInfo: async () => ({ node: { alias: 'e2e', pubkey: '${payee(99)}' }, methods: ['keysend', 'getBalance'] }), getBalance: async () => ({ balance: 1000000, currency: 'sats' }),
          sendPayment: async () => { throw new Error('e2e'); }, keysend: async () => { throw new Error('e2e'); } }; }`,
    answer: (path, q) => ({
      '/api/by-guid': { podcast: SHOW }, '/api/feed': { podcast: SHOW, episodes: rows }, '/api/audio-probe': { status: 206 }, '/api/value-splits': { splits: [] },
      '/api/item-value': { read: true, value: rows.find((e) => q.includes(e.guid))?.value ?? null }, '/api/live-shows': { items: [], unverifiedFeeds: 0, truncated: false },
    })[path] });
  const { js, until, tap } = d;
  const press = (re) => tap(`[...document.querySelectorAll('${MINI_BAR} button')].find((b) => ${re}.test(b.getAttribute('aria-label') ?? ''))`);
  const ROW = (k) => `[...document.querySelectorAll('ul > li')].find((x) => [...x.querySelectorAll('*')].some((n) => n.textContent.trim() === 'Sync item ${k}'))`;
  const lose = (mode) => js(`localStorage.setItem('e2e:lose', '${mode}'); window.__heard.length = 0; window.__lost.length = 0; window.__bar.length = 0; 1`);
  const me = person();
  const plant = (k, sec) => relay.events.set('n', { ...finalizeEvent({ kind: 30078, created_at: now() + 5, tags: [['d', D]], content: nip44.v2.encrypt(JSON.stringify({ v: 1, feed: SHOW.podcastGuid, item: `sync-item-${k}`, t: sec, d: SEC, at: now() + 5, app: 'e2e' }), own(me)) }, me.sk) });
  const setup = (extra = {}) => d.setup(me, { extra: { [`bmb:now_sync:${me.npub}`]: 'bunker', ...extra } });
  /** Item `k` was played here to `sec` and is paused. */
  async function here(k, sec, { download = false } = {}) {
    await d.open(`/?podcast=${SHOW.podcastGuid}`);
    await until(`!!${ROW(k)}`, 20000); await wait(500);
    if (download) {
      await js(`${ROW(k)}.querySelector('button[aria-label^="More actions for "]').click()`); await until(`!!document.querySelector('[role="menu"]')`, 5000);
      await js(`[...document.querySelectorAll('[role="menu"] button[aria-label^="Download "]')][0]?.click()`);
      t.ok('it is downloaded', await until(`/✓ downloaded/.test(${ROW(k)}?.textContent ?? '')`, 40000));
      await js(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    }
    await tap(`${ROW(k)}.querySelector('button[data-row-play], button[aria-label^="Play "], button[aria-label^="Resume "]')`);
    await until(`!!${AU} && !${AU}.paused && ${AU}.currentTime > 0.3`, 15000);
    await js(`(() => { const i = document.querySelector('${MINI_BAR} input[type="range"]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${sec}); i.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
    await until(`window.__real(${AU}) > ${sec}`, 8000); await wait(3000);
    await press('/^Pause$/'); await wait(2500);
  }
  const pickUp = async (k) => {
    t.ok('it asks', await until(`/Sync item ${k}/.test(${CARD}?.textContent ?? '')`, 20000), await js(BAR));
    await until(`!${CARD}.closest('[data-armed="false"]') && !${CARD}.matches('[data-armed="false"]')`, 5000);
    await tap(`${CARD}.querySelector('[data-pick-up]')`);
  };
  const place = async () => ((await js(BAR)).match(/\b\d+(?::\d\d){1,2}\b/)?.[0] ?? '-1').split(':').reduce((a, n) => a * 60 + Number(n), 0);
  /** The one question: what was heard, and does the bar say that. */
  async function sounds(what, sec, { local, lost = 1 } = {}) {
    // Paused is the end only when it stays so: an iPhone gives the old file up for a moment after ▶.
    const rests = async () => (await js(`${AU}.paused`)) && (await wait(400), await js(`${AU}.paused`));
    await till(async () => (await js(`window.__heard.some(([t]) => t > ${sec - 3})`)) || rests(), 20000); await wait(2500);
    const r = await js(`({ heard: window.__heard.map(([t]) => t), lost: window.__lost, real: window.__real(${AU}), paused: ${AU}.paused, muted: ${AU}.muted, blob: ${AU}.src.startsWith('blob:'), log: JSON.parse(localStorage.getItem('bmb:plog:device') ?? '[]').slice(-34) })`);
    const said = JSON.stringify({ first: r.heard[0], n: r.heard.length, real: r.real, bar: await place(), lost: r.lost, paused: r.paused, muted: r.muted });
    t.ok(`${what}: the stand-in lost a jump, so this measured something`, r.lost.length >= lost, said);
    t.ok(`${what}: nothing of another place is heard`, r.heard.length > 0 && r.heard.every((x) => x >= sec - 3 && x < sec + 25), said);
    t.ok(`${what}: it plays at the place, with sound`, !r.paused && !r.muted && r.real >= sec - 3 && r.real < sec + 25, said);
    t.ok(`${what}: the bar says where the sound is`, Math.abs((await place()) - (await js(`window.__real(${AU})`))) < 2.5, said);
    if (local !== undefined) t.equal(`${what}: the file on the phone`, r.blob, local);
    if ((t.fails && process.env.LOG) || process.env.LOG === '2') log(r.log.join('\n'));
  }
  const IOS = 'Mozilla/5.0 (iPhone; CPU iPhone OS 27_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Mobile/15E148 Safari/604.1';
  const phone = () => d.send('Emulation.setUserAgentOverride', { userAgent: IOS, platform: 'iPhone' });
  /** From the press on, the bar names the place, and that it loads while nothing is heard. */
  async function never0(what, sec, loads = false) {
    const bar = await js('window.__bar');
    const at = bar.map((x) => x.split(' ')[0].split(':').reduce((a, n) => a * 60 + Number(n), 0));
    t.ok(`${what}: the bar never leaves the place`, at.length > 0 && at.every((x) => x >= sec - 3 && x < sec + 25), JSON.stringify(bar));
    if (loads) t.ok(`${what}: and it says that it loads`, bar.some((x) => / loads/.test(x)), JSON.stringify(bar));
  }
  const openFull = () => tap(`document.querySelector('${MINI_BAR} [aria-label="Open fullscreen player"], ${MINI_BAR} button[aria-label*="ullscreen"]')`);
  const bar = (sec) => js(`(() => { const i = document.querySelector('${MINI_BAR} input[type="range"]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${sec}); i.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
  /** What this device holds of item `k`: its download, its place, the PLAYED mark, and the note for the others. */
  const kept = (k) => js(`(async () => { const mine = (key) => Object.entries(JSON.parse(localStorage.getItem(key) ?? '{}')).find(([x]) => x.endsWith('sync-item-${k}'))?.[1];
    const db = await new Promise((r, j) => { const q = indexedDB.open('BmbDownloadsDB'); q.onsuccess = () => r(q.result); q.onerror = () => j(q.error); });
    const names = [...db.objectStoreNames]; const all = (await Promise.all(names.map((n) => new Promise((r) => { const q = db.transaction(n).objectStore(n).getAll(); q.onsuccess = () => r(q.result); })))).flat(); db.close();
    return { t: mine('bmb:resume')?.t ?? null, played: !!mine('bmb:played'), download: all.some((x) => x?.title === 'Sync item ${k}'), heardEnd: !!JSON.parse(localStorage.getItem('bmb:heard') ?? '{}').end }; })()`);
  const reopen = async () => { await d.open('/'); await until(`!!${AU} && /Sync item/.test(${BAR})`, 15000); await wait(1500); };

  const sections = {
    async same() {
      log('\nsame: PICK UP of the item that played here before, with its page still open (Chad, 2027-01-01)');
      await setup(); await here(1, 283);
      plant(1, 1645); await lose('paused'); await d.front(); await pickUp(1);
      await sounds('from the network', 1645, { local: false, lost: 0 });
    },
    async download() {
      log('\ndownload: the same, and the sound is a file on the phone');
      await setup(); await here(1, 283, { download: true });
      plant(1, 1645); await lose('paused'); await d.front(); await pickUp(1);
      await sounds('page still open', 1645, { local: true, lost: 0 });
      await press('/^Pause$/'); await wait(2500); await lose('early');
      relay.events.clear(); plant(1, 900); await d.open('/'); await pickUp(1);
      await sounds('after a reload', 900, { local: false }); // a lost jump of a download: from the network this once
    },
    async reload() {
      log('\nreload: the item is in the bar and has not played since the app opened');
      await setup(); await here(1, 283); await lose('early');
      plant(1, 1645); await d.open('/'); await pickUp(1);
      await sounds('PICK UP', 1645);
    },
    async other() {
      log('\nother: PICK UP of another item, while this one stands in the bar');
      await setup(); await here(1, 283); await lose('early');
      plant(2, 1645); await d.front(); await pickUp(2);
      await sounds('another item', 1645);
    },
    async otherdownload() {
      log('\notherdownload: PICK UP of another item, which is a file on the phone');
      await setup(); await here(2, 60, { download: true }); await here(1, 283); await lose('early');
      plant(2, 1645); await d.front(); await pickUp(2);
      await sounds('another item', 1645, { local: false }); // as above
    },
    async plain() {
      log('\nplain: ▶ after a reload, with no other device');
      await setup(); await here(1, 1200); await lose('early'); await reopen(); await press('/^Play$/');
      await sounds('▶', 1203);
    },
    async scrub() {
      log('\nscrub: the bar is moved while the item is paused, then ▶');
      await setup(); await here(1, 283); await lose('paused');
      await js(`(() => { const i = document.querySelector('${MINI_BAR} input[type="range"]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, 1000); i.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
      await wait(1500); await press('/^Play$/');
      await sounds('▶', 1000);
    },
    async stubborn() {
      log('\nstubborn: two jumps in a row are lost');
      await setup(); await here(1, 283); await lose('paused 2');
      plant(1, 1645); await d.front(); await pickUp(1);
      await sounds('PICK UP', 1645, { lost: 2 });
    },
    async never() {
      log('\nnever: no jump works at all: silence, and the place stays');
      await setup({ 'bmb:stream_on': '1', 'bmb:stream_rate': '600', 'bmb:rail_pref': 'webln', 'e2e:wallet': '1' });
      await here(1, 283); await lose('paused 99');
      const owed = () => js(`Object.keys(localStorage).filter((x) => x.startsWith('bmb:stream_pending')).map((x) => JSON.parse(localStorage.getItem(x))).reduce((n, x) => n + Object.values(x.buckets).reduce((a, b) => a + b, 0), 0)`);
      const before = await owed();
      plant(1, 1645); await d.front(); await pickUp(1); await wait(5000);
      log(`      owed before ${before} msat, after 5 s ${await owed()} msat`);
      t.ok('it stops, and does not play on in silence', await until(`${AU}.paused`, 40000));
      await wait(1000);
      const r = await js(`({ heard: window.__heard.map(([t]) => t), lost: window.__lost.length, place: Object.entries(JSON.parse(localStorage.getItem('bmb:resume'))).find(([k]) => k.endsWith('sync-item-1'))?.[1].t })`);
      t.equal('nothing is heard', r.heard, []);
      t.equal('the bar and the saved place stay at the place', [await place(), r.place], [1645, 1645]);
      // A jump ahead counts at most the second it happened in (`accrue`), as any move of the bar.
      t.ok('no sat is counted for what nobody heard', (await owed()) - before <= 10_000, `${before} ${await owed()}`);
      t.ok('it says so', await until(`/27:25/.test(document.querySelector('${MINI_BAR}').textContent) && /press play/i.test(document.body.innerText)`, 3000), await js(BAR));
      await lose(''); await press('/^Play$/');
      await sounds('▶ again', 1645, { lost: 0 });
      t.equal('...and the line is gone', await js(`/Couldn't get to/.test(document.body.innerText)`), false);
    },
    async cold() {
      log('\ncold: PICK UP of a downloaded item that stands in the bar since the app opened (#1171)');
      await phone(); await setup(); await here(1, 283, { download: true });
      plant(1, 1645); await d.open('/'); await lose('cold'); await pickUp(1); await js('window.__bar.length = 0; 1');
      // The computer plays on, and its next note arrives in this moment.
      plant(1, 1700); await js(`window.dispatchEvent(new Event('focus')); 1`);
      await sounds('PICK UP', 1645, { local: true, lost: 0 }); await never0('PICK UP', 1645);
      t.ok('the computer that plays on asks nothing and moves nothing', (await js(`!${CARD}`)) && Math.abs((await place()) - 1650) < 15, `${await place()}`);
    },
    async coldplay() {
      log('\ncoldplay: ▶ on a downloaded item after the app opened, with no other device');
      await phone(); await setup(); await here(1, 1200, { download: true }); await reopen(); await lose('cold'); await press('/^Play$/'); await js('window.__bar.length = 0; 1');
      await sounds('▶', 1203, { local: true, lost: 0 }); await never0('▶', 1203);
    },
    async coldstream() {
      log('\ncoldstream: the same, from the network');
      await phone(); await setup(); await here(1, 1200); await reopen(); await lose('cold'); await press('/^Play$/'); await js('window.__bar.length = 0; 1');
      await sounds('▶', 1203, { local: false, lost: 0 }); await never0('▶', 1203);
    },
    async coldfall() {
      log('\ncoldfall: and the jump of the fresh file is lost too: the file loads again');
      await phone(); await setup(); await here(1, 283, { download: true });
      plant(1, 1645); await d.open('/'); await lose('cold 1'); await pickUp(1); await js('window.__bar.length = 0; 1');
      await sounds('PICK UP', 1645, { local: false }); await never0('PICK UP', 1645, true);
    },
    async coldnever() {
      log('\ncoldnever: and no jump works: it stops at the place');
      await phone(); await setup({ 'bmb:stream_on': '1', 'bmb:stream_rate': '600', 'bmb:rail_pref': 'webln', 'e2e:wallet': '1' }); await here(1, 283, { download: true });
      const owed = () => js(`Object.keys(localStorage).filter((x) => x.startsWith('bmb:stream_pending')).map((x) => JSON.parse(localStorage.getItem(x))).reduce((n, x) => n + Object.values(x.buckets).reduce((a, b) => a + b, 0), 0)`);
      const before = await owed();
      plant(1, 1645); await d.open('/'); await lose('cold 99'); await pickUp(1); await js('window.__bar.length = 0; 1');
      t.ok('the bar says that it loads', await until(`/buffering/i.test(${BAR})`, 3000)); await d.shot('loads-bar');
      await openFull(); t.ok('the full player too', await until(`[...document.querySelectorAll('h1')].some((h) => h.textContent === 'Sync item 1' && /buffering/.test(h.parentElement.textContent))`, 3000)); await d.shot('loads-full');
      t.ok('it stops', await until(`${AU}.paused && /Couldn't get to/.test(document.body.innerText)`, 20000)); await wait(1000); await d.shot('stopped-full');
      await js(`document.querySelector('[aria-label*="inimize"], [aria-label*="ollapse"], [aria-label*="lose fullscreen"]')?.click(); 1`); await wait(600); await d.shot('stopped-bar');
      t.equal('nothing is heard', await js('window.__heard'), []);
      const after = await owed();
      t.ok('and nothing is counted or sent for it', before > 0 && after === before, `${before} -> ${after} msat`);
      t.ok('it says so', /Couldn't get to 27:25/.test(await js('document.body.innerText')), await js(BAR));
      await never0('PICK UP', 1645);
      // The network goes away: the download must play, also when its jump was lost before.
      await lose(''); await d.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
      await press('/^Play$/'); await sounds('▶ again, with no network', 1645, { local: true, lost: 0 });
    },
    async coldzero() {
      log('\ncoldzero: PICK UP of an item that stands in the bar with no place of its own');
      await phone(); await setup(); await here(1, 1, { download: true });
      // On a page with no player: the player writes its place when its page closes.
      await d.send('Page.navigate', { url: `${await js('location.origin')}/manifest.webmanifest` }); await wait(1500);
      await js(`(() => { localStorage.removeItem('bmb:resume'); const k = 'bmb:now_playing'; localStorage.setItem(k, localStorage.getItem(k).replace(/"(positionSec|position|t)":[\\d.]+/g, '"$1":0')); return 1; })()`);
      plant(1, 1645); await d.open('/'); await lose('cold'); await pickUp(1); await js('window.__bar.length = 0; 1');
      await sounds('PICK UP', 1645, { local: true, lost: 0 }); await never0('PICK UP', 1645);
      t.equal('no jump is lost for it', await js('window.__lost'), []);
    },
    async misplaced() {
      log('\nmisplaced: the file on the phone answers the jump at another place: that is one lost jump, not three');
      await setup(); await here(1, 1200, { download: true }); await reopen(); await lose('else 1'); await press('/^Play$/'); await js('window.__bar.length = 0; 1');
      await sounds('▶', 1203, { local: false, lost: 1 });
      t.equal('it is told once', await js(`JSON.parse(localStorage.getItem('bmb:plog:device')).filter((x) => /seek.lost/.test(x)).length`), 1);
    },
    async videolost() {
      log('\nvideolost: a video whose jumps are all lost, then another video: it is heard');
      const VI = `document.querySelector('${MINI_BAR} video, video')`;
      const tapRow = (k) => tap(`${ROW(k)}.querySelector('button[data-row-play], button[aria-label^="Play "], button[aria-label^="Resume "]')`);
      const plays = (ms) => until(`!!${VI} && !${VI}.paused && ${VI}.readyState > 2 && window.__real(${VI}) > 0.3`, ms);
      await setup(); await d.open(`/?podcast=${SHOW.podcastGuid}`); await until(`!!${ROW(4)}`, 20000); await wait(500);
      await tapRow(4); t.ok('the video plays', await plays(15000), await js(BAR));
      await bar(300); await wait(3000); await press('/^Pause$/'); await wait(2500);
      await d.open(`/?podcast=${SHOW.podcastGuid}`); await until(`!!${ROW(5)} && /Sync item 4/.test(${BAR})`, 20000); await wait(1000);
      await lose('cold 99 video'); await press('/^Play$/');
      t.ok('it stops, and says so', await until(`/Couldn't get to 5:0/.test(document.body.innerText)`, 30000), `${await js(BAR)} ${await js('JSON.stringify(window.__lost)')}`);
      await lose(''); await tapRow(5);
      t.ok('the next video plays', await plays(15000), await js(BAR)); await wait(500);
      t.equal('...with sound', await js(`${VI}.muted`), false);
    },
    async falseend() {
      log('\nfalseend: a whole download says that it ended, 170 ms after its start in the middle (#1172)');
      await phone(); await setup({ 'bmb:dl_delete_played': '1', 'bmb:stream_on': '1', 'bmb:stream_rate': '600', 'bmb:rail_pref': 'webln', 'e2e:wallet': '1' });
      await here(1, 1645, { download: true }); await reopen(); const before = await kept(1); await lose('end 1'); await press('/^Play$/'); await js('window.__bar.length = 0; 1');
      await sounds('▶', 1648, { local: false, lost: 0 }); await never0('▶', 1648);
      t.equal('the stand-in ended it once', await js('window.__ends'), 1);
      const k = await kept(1);
      t.ok('the download is still there', k.download && before.download, JSON.stringify(k));
      t.ok('the place is kept, and it is not marked as played', k.t >= 1645 && !k.played && !k.heardEnd, JSON.stringify(k));
      t.equal('the same item plays on', /Sync item 1/.test(await js(BAR)), true);
      // It plays on past that place, and later the phone does it there once more: again nothing is lost.
      await js(`${AU}.playbackRate = 12; 1`); await until(`window.__real(${AU}) > 1690`, 15000); await js(`${AU}.playbackRate = 1; window.__left(); 1`);
      await bar(1645); t.ok('a second false end there, later', await until('window.__ends === 2', 8000)); await wait(3000);
      t.ok('it goes on, and stops with no line', (await js(`!${AU}.paused && !/Playback stopped/.test(document.body.innerText)`)) && Math.abs((await place()) - 1650) < 10, await js(BAR));
      // And it stays so when the app is closed in this moment.
      await d.open('/'); t.ok('after a reload the bar is at the place', Math.abs((await place()) - 1650) < 15, `${await place()}`);
    },
    async falseends() {
      log('\nfalseends: each source says so: it stops at the place, and loses nothing');
      await phone(); await setup({ 'bmb:dl_delete_played': '1' });
      await here(1, 1645, { download: true }); await reopen(); await lose('end 99'); await press('/^Play$/');
      t.ok('it says so', await until(`/Playback stopped at 27:/.test(document.body.innerText)`, 20000), await js(BAR));
      await wait(1000); const k = await kept(1);
      t.ok('it is paused at the place, and nothing is lost', (await js(`${AU}.paused`)) && k.t >= 1645 && k.download && !k.played && !k.heardEnd, JSON.stringify(k));
      await d.shot('false-end'); await lose(''); await press('/^Play$/'); await js('window.__bar.length = 0; 1'); await sounds('▶ again', 1648, { lost: 0 }); await never0('▶ again', 1648);
    },
    async wronglength() {
      log('\nwronglength: a file that stops before its stated length, after a minute of play: that is its end');
      await phone(); await setup({ 'bmb:dl_delete_played': '1' });
      await here(1, 1600, { download: true }); await reopen(); await lose('endat 1690'); await press('/^Play$/');
      await until(`!${AU}.paused && window.__real(${AU}) > 1600`, 10000); await js(`${AU}.playbackRate = 12; 1`);
      t.ok('it stops', await until(`window.__ends >= 2 && ${AU}.paused`, 30000), await js('String(window.__ends)'));
      await wait(1000); const k = await kept(1);
      t.ok('it is played to its end, and the download stays', k.played && !(k.t > 0) && k.download, JSON.stringify(k));
      await d.open('/downloads'); await until(`/Sync item 1/.test(document.body.innerText)`, 8000); await d.shot('downloads');
      t.ok('no line of an error', !/Playback stopped/.test(await js('document.body.innerText')));
    },
    async resumebutton() {
      log('\nresumebutton: RESUME in the full player, while it is paused at 0:00 and while it plays');
      for (const plays of [false, true]) {
        await phone(); await setup(); await here(1, 1200, { download: true }); await reopen(); await lose('cold');
        await bar(0); await openFull();
        const RES = `[...document.querySelectorAll('button')].find((b) => /resume 20:0/i.test(b.textContent))`;
        t.ok('the button is there', await until(`!!${RES}`, 8000));
        const PLAY = `[...document.querySelectorAll('[role="dialog"] button, button')].filter((b) => b.getAttribute('aria-label') === 'Play' && b.offsetParent && !b.closest('${MINI_BAR}'))[0]`;
        if (plays) { await tap(PLAY); await wait(2500); }
        await tap(RES); await wait(300); await js('window.__heard.length = 0; 1');
        if (!plays) await tap(PLAY);
        await sounds(plays ? 'RESUME while it plays' : 'RESUME, then ▶', 1203, { local: true, lost: 0 });
      }
    },
    async usermute() {
      log('\nusermute: the listener muted the player on an iPhone: ▶, then pause and ▶');
      const MUTE = `document.querySelector('${MINI_BAR} [data-mute]')`;
      const runs = async (what, sec) => {
        await until(`!${AU}.paused && window.__real(${AU}) > ${sec + 1.5}`, 12000);
        const r = await js(`({ dead: window.__dead, paused: ${AU}.paused, muted: ${AU}.muted, real: window.__real(${AU}), line: /Playback stopped/.test(document.body.innerText) })`);
        t.ok(what, !r.paused && r.muted && !r.dead && !r.line && r.real > sec + 1 && r.real < sec + 25, JSON.stringify(r));
      };
      await phone(); await setup(); await here(1, 1200, { download: true }); await reopen(); await lose('cold');
      await tap(MUTE); await press('/^Play$/'); await runs('▶ plays on, muted, at the place', 1203);
      await press('/^Pause$/'); await wait(800); const at = await js(`window.__real(${AU})`); await press('/^Play$/'); await runs('pause and ▶ too', at);
      await tap(MUTE); await wait(300); t.equal('its sound comes back with the button', await js(`${AU}.muted`), false);
    },
    async norange() {
      log('\nnorange: a host that gives the whole file only');
      await setup(); await here(3, 200); await lose(''); await reopen(); await press('/^Play$/');
      await until(`!${AU}.paused && !${AU}.muted && window.__heard.length > 20`, 30000); await wait(1500);
      const r = await js(`({ real: window.__real(${AU}), muted: ${AU}.muted, paused: ${AU}.paused, first: window.__heard[0]?.[0] })`);
      t.ok('it plays, with sound', !r.paused && !r.muted, JSON.stringify(r));
      t.ok('the bar says where the sound is', Math.abs((await place()) - (await js(`window.__real(${AU})`))) < 2.5, `${await place()} ${JSON.stringify(r)}`);
    },
  };
  const from = Date.now();
  const late = new Promise((_, no) => { setTimeout(() => no(new Error(`${section} took more than 150 s`)), 150_000).unref(); });
  try { await Promise.race([sections[section](), late]); } catch (e) { t.ok(`${section} ran to its end`, false, e.stack?.slice(0, 600)); }
  t.equal('no error in the page', d.errors, []);
  relay.kill(); await d.close();
  console.log(`${lines.join('\n')}\n   ${Math.round((Date.now() - from) / 1000)} s`);
  return t.fails;
}

const fails = await runWorlds(['same', 'download', 'reload', 'other', 'otherdownload', 'plain', 'scrub', 'stubborn', 'never', 'cold', 'coldplay', 'coldstream', 'coldfall', 'coldnever', 'coldzero', 'misplaced', 'videolost', 'falseend', 'falseends', 'usermute', 'wronglength', 'resumebutton', 'norange'], world);
console.log(fails ? `\n${fails} sound-place check(s) FAILED.` : '\nAll sound-place checks passed.');
closeHost(); plain.closeAllConnections(); plain.close();
await exit(fails ? 1 : 0);
