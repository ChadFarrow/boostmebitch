// WHAT PLAYS IS FIRST in Up Next, and one press puts a row next (#1064).
//
// Usage:
//   npm run build && npm run e2e:server -- start -p 4010 -H 127.0.0.1
//   APP_URL=http://127.0.0.1:4010 npm run e2e:queueorder        (SHOTS=<dir> also writes pictures)
//
// Any build: it is not alpha-only. At 390 and at 1280 px, on the harness of e2e:queuesync, with
// "Sync my queue" off. That the order goes to the other device is `e2e:queuesync`, `top`.
//
// `order` pins the queue, `sound` that no move of a row touches what plays: the element's own
// events are counted, and a restart gives `emptied` or `loadstart`.
import { createRelay } from './local-relay.mjs';
import { checker, exit, launchChrome, wait } from './cdp.mjs';
import { AU, SHOTS, closeHost, item, openDevice, person, show } from './two-devices.mjs';

const SHOW = show(1, 'podcast', 'E2E Queue Show');
const ROWS = [...Array(12).keys()].map((k) => item(SHOW, k));
const rows = (...ks) => ks.map((k) => ({ episode: ROWS[k], podcast: SHOW }));
const relay = createRelay({ port: 0, log: null });
const RELAY = `ws://127.0.0.1:${await relay.ready}`;
const browser = await launchChrome({ name: 'queueorder', args: ['--disable-gpu'], autoplay: true });

async function run(width) {
  const lines = []; const t = checker((l) => lines.push(l)); const say = (l) => lines.push(l);
  const answer = (path, q) => {
    const of = q.includes(SHOW.podcastGuid) || q.includes(String(SHOW.id));
    if (path === '/api/by-guid') return of ? { podcast: SHOW } : null;
    if (path === '/api/feed') return of ? { podcast: SHOW, episodes: ROWS } : null;
    return { '/api/episode-by-guid': null, '/api/audio-probe': { status: 206 }, '/api/value-splits': { splits: [] }, '/api/item-value': { read: true, value: null }, '/api/live-shows': { items: [], unverifiedFeeds: 0, truncated: false } }[path];
  };
  const d = await openDevice(browser, { name: String(width), width, signerRelay: RELAY, answer, source: `
    window.__ev = []; for (const n of ['play', 'pause', 'emptied', 'loadstart', 'seeking']) document.addEventListener(n, (e) => { if (e.target instanceof HTMLMediaElement) window.__ev.push(n); }, true);` });
  const { js, until, tap, open } = d;
  const press = async (el) => { await js(`${el}?.scrollIntoView({ block: 'center' }); 1`); await tap(el); await wait(150); };
  const b = (label) => `[...document.querySelectorAll('button')].find((x) => x.getAttribute('aria-label') === ${JSON.stringify(label)})`;
  /** The arrows: on the row at 1280, behind the row's ⋯ on a phone, whose menu stays open. */
  const arrows = async (k, act) => {
    if (width >= 640) return act();
    await press(b(`More actions for Sync item ${k}`)); await until(`!!document.querySelector('[role=menu]')`, 5000);
    const got = await act(); await js(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); 1`); await wait(150); return got;
  };
  const shown = (label) => `[...document.querySelectorAll('button')].find((x) => x.getAttribute('aria-label') === ${JSON.stringify(label)} && x.getBoundingClientRect().width)`;
  const move = (k, way) => arrows(k, async () => { await tap(shown(`Move Sync item ${k} ${way}`)); await wait(150); });
  const off = (k, way) => arrows(k, () => js(`${shown(`Move Sync item ${k} ${way}`)}.disabled`));
  const row = (k) => press(`(${b(`Play Sync item ${k}`)} ?? ${b(`Resume Sync item ${k}`)} ?? ${b(`Pause Sync item ${k}`)})`);
  const next = (k) => press(`(${b(`Play next: Sync item ${k}`)} ?? ${b(`Move to top: Sync item ${k}`)})`);
  /** The rows on screen, and the same from disk: they may never differ. */
  const queue = async () => {
    const [seen, disk] = await js(`[[...document.querySelectorAll('ul > li')].filter((li) => li.querySelector('[data-queue-next]')).map((li) => Number(/Sync item (\\d+)/.exec(li.innerText)[1])), JSON.parse(localStorage.getItem('bmb:listen_queue:${d.p.npub}') ?? '[]').map((i) => Number(i.episode.guid.split('-').at(-1)))]`);
    return JSON.stringify(seen) === JSON.stringify(disk) ? seen : { seen, disk };
  };
  /** The words of the button, and the rows where it is off. */
  const words = () => js(`(() => { const all = [...document.querySelectorAll('[data-queue-next]')]; return [[...new Set(all.map((x) => x.getAttribute('aria-label').split(':')[0]))].join('|'), all.flatMap((x, i) => (x.disabled ? [i] : []))]; })()`);
  const plays = (k) => until(`(() => { const a = ${AU}; return !!a && !a.paused && a.currentTime > 0.2 && new RegExp('[?&]k=${k}(\\\\D|$)').test(a.currentSrc); })()`, 15000);
  const listen = async () => { await open('/listen'); await until(`!!document.querySelector('[data-queue-next]')`, 20000); await wait(400); };
  const setup = async (ks, extra = {}) => { const p = person(); await d.setup(p, { extra: { [`bmb:listen_queue:${p.npub}`]: JSON.stringify(rows(...ks)), ...extra } }); await listen(); };

  say(`\n${width} px`);
  await setup([1, 2, 3, 4, 5]);
  t.equal('a queue from before: its order stays, and the head waits in the player', [await queue(), await words()], [[1, 2, 3, 4, 5], ['Play next', [0, 1]]]);
  t.equal('nothing plays by itself', await js(`window.__ev.filter((e) => e === 'play').length`), 0);
  await row(4);
  t.ok('a press on the row in the middle plays it', await plays(4), await js(`${AU}?.currentSrc`));
  t.equal('...and puts it on top, the rest in its order', await queue(), [4, 1, 2, 3, 5]);
  await d.shot('queue-order-playing');
  t.equal('no arrow goes above what plays', [await off(4, 'down'), await off(1, 'up'), await off(1, 'down'), await off(2, 'up')], [true, true, false, false]);
  if (width < 640) {
    const place = (k) => arrows(k, () => js(`document.querySelector('[role=menu] [role=status]')?.textContent`));
    t.equal('...and the menu says why, on the two rows with a grey arrow only', [await place(4), await place(1), await place(2)],
      ['Place 1 of 5. What plays now stays first.', 'Place 2 of 5. What plays now stays first.', 'Place 3 of 5']);
  }

  // --- the button, while it plays: the sound goes on ------------------------------------------
  await js('window.__ev.length = 0; 1'); const from = await js(`${AU}.currentTime`);
  await next(5);
  t.equal('PLAY NEXT puts the last one directly under it', await queue(), [4, 5, 1, 2, 3]);
  await move(2, 'down'); await move(1, 'up'); await next(3); await press(b('Remove Sync item 2 from the queue'));
  t.equal('arrows, the button and a delete, one after the other', await queue(), [4, 3, 1, 5]);
  await wait(1200);
  t.equal('none of it touched the sound', [await js('window.__ev'), await js(`!${AU}.paused && ${AU}.currentTime > ${from} + 0.8`)], [[], true]);
  t.equal('the button is off on what plays, and on the one that is next already', await words(), ['Play next', [0, 1]]);

  // --- paused, and playing again ----------------------------------------------------------------
  await row(4); await until(`${AU}.paused`, 5000);
  await next(5);
  t.equal('paused, it still goes under the item in the player', await queue(), [4, 5, 3, 1]);
  await move(5, 'up');
  t.equal('paused, the arrows may put a row above it', await queue(), [5, 4, 3, 1]);
  t.equal('...and PLAY NEXT is off on it alone: no other row is next when it starts', await words(), ['Play next', [1]]);
  await next(5);
  t.equal('...the row above it: the item in the player goes on top, and this one is next', await queue(), [4, 5, 3, 1]);
  await move(5, 'up'); await row(4); await plays(4);
  t.equal('it plays again: on top again', await queue(), [4, 5, 3, 1]);

  // --- the end, and ⏭ -----------------------------------------------------------------------------
  await js(`(() => { const a = ${AU}; a.currentTime = a.duration - 1; return 1; })()`);
  t.ok('it ends: the next one starts', await plays(5));
  t.equal('...and is the first', await queue(), [5, 3, 1]);
  await row(1); await plays(1);
  t.equal('a jump leaves the one that played in the queue, under it', await queue(), [1, 5, 3]);
  await press(`[...document.querySelectorAll('[data-mini-player] button')].find((x) => /^Next/i.test(x.getAttribute('aria-label') ?? ''))`);
  t.ok('⏭ plays the next', await plays(5) || (width < 500 && await js(`!document.querySelector('[data-mini-player] button[aria-label^="Next"]')`)));

  // --- something else plays ----------------------------------------------------------------------
  await setup([1, 2, 3, 4]); await open(`/?podcast=${SHOW.podcastGuid}`);
  const other = `(${b('Play Sync item 9')} ?? [...document.querySelectorAll('main button, main [role="button"]')].find((x) => /Sync item 9/.test(x.innerText)))`;
  await until(`!!${other}`, 20000); await press(other);
  if (!(await plays(9))) { await press(`[...document.querySelectorAll('main button')].find((x) => /^(▶ )?PLAY/i.test(x.innerText))`); }
  t.ok('an episode that is not in the queue plays', await plays(9), await js(`${AU}?.currentSrc ?? location.href`));
  const tab = `[...document.querySelectorAll('nav a, a')].find((x) => x.getAttribute('href') === '/listen')`;
  await tap(tab); await until(`!!document.querySelector('[data-queue-next]')`, 10000);
  t.equal('...it adds nothing, and the button says MOVE TO TOP', [await queue(), await words()], [[1, 2, 3, 4], ['Move to top', [0]]]);
  await d.shot('queue-order-other');
  await next(3);
  t.equal('...and does that', await queue(), [3, 1, 2, 4]);
  t.ok('the other one plays on', await plays(9));
  await js('history.back(); 1'); await until(`!!${b('More actions for Sync item 9')}`, 15000);
  await press(b('More actions for Sync item 9')); await until(`!!${b('Add Sync item 9 to the queue')}`, 5000); await press(b('Add Sync item 9 to the queue'));
  await tap(tab); await until(`!!document.querySelector('[data-queue-next]')`, 10000);
  t.equal('added while it plays: it is the first', [await queue(), await words()], [[9, 3, 1, 2, 4], ['Play next', [0, 1]]]);

  // --- a queue from before, with the item in the middle that was in the player ---------------------
  await setup([1, 2, 3, 4, 5], { 'bmb:now_playing': JSON.stringify(rows(3)[0]) });
  t.equal('it waits in the middle: nothing moved', [await queue(), await words()], [[1, 2, 3, 4, 5], ['Play next', [2]]]);
  await next(5);
  t.equal('PLAY NEXT puts it on top and the row under it', [await queue(), await words()], [[3, 5, 1, 2, 4], ['Play next', [0, 1]]]);
  await next(1);
  await d.shot('queue-order-middle');
  await press(`document.querySelector('[data-mini-player] button[aria-label^="Play"]')`);
  t.ok('▶ in the player starts it', await plays(3));
  t.equal('...and what was put next is next', await queue(), [3, 1, 5, 2, 4]);
  await listen();
  t.equal('a reload keeps the order', await queue(), [3, 1, 5, 2, 4]);

  t.equal('no row and no page is wider than the screen', await js('document.documentElement.scrollWidth <= document.documentElement.clientWidth'), true);
  t.equal('each control is 24 px or more', await js(`[...document.querySelectorAll('ul > li')].filter((li) => li.querySelector('[data-queue-next]')).flatMap((li) => [...li.querySelectorAll('button')]).filter((x) => { const r = x.getBoundingClientRect(); return r.width && (r.width < 24 || r.height < 24); }).length`), 0);
  t.equal('no error in a page', d.errors.filter((e) => !/error #418.*args\[\]=HTML/s.test(e)), []);
  t.equal('nothing was signed', d.s.calls.filter((c) => c !== 'nip44_decrypt'), []);
  await d.close(); console.log(lines.join('\n'));
  return t.fails;
}

const safe = (w) => run(w).catch((e) => { console.error(`  FAIL  ${w} px ran to its end: ${e.stack}`); return 1; });
const fails = SHOTS ? [await safe(390), await safe(1280)] : await Promise.all([390, 1280].map(safe));
relay.kill(); closeHost();
const n = fails.reduce((a, x) => a + x, 0);
console.log(n ? `\n${n} queue order check(s) FAILED.` : '\nAll queue order checks passed.');
await exit(n ? 1 : 0);
