// THE ROWS OF UP NEXT leave the title its width, and each control can be hit.
//
// Reported by a UI check, 2026-12-26: at 320 px four buttons and the length left a title 38 px,
// and at 390 px "#217 - Lee Cronin - AI Will N…" was cut. On a phone the length is under the
// show's name and the arrows are behind the row's ⋯; from sm: the row is as before.
//
// Usage:
//   npm run build && npm run e2e:server -- start -p 4010 -H 127.0.0.1
//   APP_URL=http://127.0.0.1:4010 npm run e2e:queuerows     (ONLY=390 one width, SHOTS=<dir> pictures)
import { createRelay } from './local-relay.mjs';
import { checker, exit, launchChrome, wait } from './cdp.mjs';
import { ONLY, SHOTS, closeHost, item, openDevice, person, show } from './two-devices.mjs';

const SHOW = show(1, 'podcast', 'Mere Mortals Podcast Conversations');
const TITLES = [
  '#217 - Lee Cronin - AI Will Not Kill Us', 'Episode 212: A New Way to Think About Money, Part One',
  'Donaudampfschifffahrtsgesellschaftskapitänsmütze', 'Short', 'The last one of the list',
];
const ROWS = TITLES.map((title, k) => ({ ...item(SHOW, k), title, duration: [4530, 36061, 59, 1800, undefined][k] }));
const pair = (k) => ({ episode: ROWS[k], podcast: SHOW });
const LOST = { episode: { ...ROWS[1], guid: 'sync-item-9', id: 99609, title: 'An episode that did not load here', enclosureUrl: '', unresolved: 'could-not-ask' }, podcast: SHOW };
const relay = createRelay({ port: 0, log: null });
const RELAY = `ws://127.0.0.1:${await relay.ready}`;
const browser = await launchChrome({ name: 'queuerows', args: ['--disable-gpu'] });

async function run(width) {
  const lines = []; const t = checker((l) => lines.push(l)); lines.push(`\n${width} px`);
  const phone = width < 640;
  const d = await openDevice(browser, { name: String(width), width, signerRelay: RELAY, answer: (path) => ({ '/api/by-guid': { podcast: SHOW }, '/api/feed': { podcast: SHOW, episodes: ROWS }, '/api/episode-by-guid': null, '/api/live-shows': { items: [], unverifiedFeeds: 0, truncated: false } })[path] });
  const { js, until, tap, send } = d;
  const LI = `[...document.querySelectorAll('ul > li')].filter((li) => li.querySelector('[data-queue-next]'))`;
  const seen = (el) => `(() => { const r = ${el}?.getBoundingClientRect(); return !!r && r.width > 0; })()`;
  const b = (label) => `[...document.querySelectorAll('button')].find((x) => x.getAttribute('aria-label') === ${JSON.stringify(label)} && x.getBoundingClientRect().width)`;
  const order = () => js(`${LI}.map((li) => li.querySelector('[class*="line-clamp"]').textContent)`);
  const key = async (k) => { for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: k, code: k, windowsVirtualKeyCode: { Escape: 27, ArrowDown: 40, Enter: 13 }[k], ...(k === 'Enter' && type === 'keyDown' ? { text: '\r' } : {}) }); await wait(120); };
  const p = person();
  await d.setup(p, { extra: { [`bmb:listen_queue:${p.npub}`]: JSON.stringify([...ROWS.keys()].map(pair)) } });
  await d.open('/listen'); await until(`${LI}.length === 5`, 20000); await js('document.fonts.ready.then(() => 1)'); await wait(400);
  await d.shot('queue-rows');

  const row = await js(`${LI}.map((li) => { const e = li.querySelector('[class*="line-clamp"]'), r = e.getBoundingClientRect(); return { w: Math.round(r.width), cut: e.scrollHeight > e.clientHeight + 1, wide: e.scrollWidth > e.clientWidth }; })`);
  const least = width < 360 ? 100 : phone ? 150 : 250;
  t.ok(`each title has ${least} px or more`, row.every((r) => r.w >= least), JSON.stringify(row));
  if (width >= 390) t.equal('a title of 40 letters is whole', row[0].cut, false);
  t.ok('no title is wider than its place', row.every((r) => !r.wide), JSON.stringify(row));
  const size = await js(`${LI}.flatMap((li) => [...li.querySelectorAll(':scope > div button')]).map((x) => x.getBoundingClientRect()).filter((r) => r.width).map((r) => [Math.round(r.width), Math.round(r.height)])`);
  t.ok(phone ? 'three controls, each 32 x 44 or more' : 'four controls, each 36 x 36 or more', size.length === 5 * (phone ? 3 : 4) && size.every(([w, h]) => w >= (phone ? 32 : 36) && h >= (phone ? 44 : 36)), JSON.stringify(size.slice(0, 4)));
  const len = await js(`(() => { const li = ${LI}[0]; const at = [...li.querySelectorAll('span')].filter((s) => !s.children.length && s.textContent === '1:15:30' && s.getBoundingClientRect().width).map((s) => s.getBoundingClientRect()); const show = [...li.querySelectorAll('.truncate')][0].getBoundingClientRect(); return [at.length, at[0]?.top >= show.bottom - 2, at[0]?.left >= show.right]; })()`);
  t.equal(phone ? 'the length is once, under the show' : 'the length is once, at the right', len, phone ? [1, true, false] : [1, false, true]);
  t.equal('no "0" and no empty length for an episode without one', await js(`${LI}[4].innerText.match(/\\b0\\b|NaN|0:00/g)`), null);
  const more = b(`More actions for ${TITLES[3]}`);
  t.equal(phone ? 'the ⋯ is there, and no arrow' : 'the arrows are there, and no ⋯', [await js(seen(more)), await js(seen(b(`Move ${TITLES[3]} up`)))], [phone, !phone]);

  await js(`document.documentElement.style.fontSize = '200%'; ${LI}[1].scrollIntoView({ block: 'center' }); 1`); await wait(300);
  await d.shot('queue-rows-200');
  const big = await js(`[Math.min(...${LI}.map((li) => li.querySelector('[class*="line-clamp"]').getBoundingClientRect().width)), document.documentElement.scrollWidth <= document.documentElement.clientWidth]`);
  t.ok('text at 200%: each title has 90 px or more, and the page fits', big[0] >= 90 && big[1], JSON.stringify(big));
  await js(`document.documentElement.style.fontSize = ''; scrollTo(0, 0); document.documentElement.dataset.theme = 'light'; 1`); await wait(200);
  await d.shot('queue-rows-light'); await js(`delete document.documentElement.dataset.theme; 1`);

  if (phone) {
    await tap(more); await until(`!!document.querySelector('[role=menu]')`, 5000); await wait(150);
    await d.shot('queue-rows-menu');
    t.equal('the menu has a name, two moves and the place', await js(`(() => { const m = document.querySelector('[role=menu]'); return [m.getAttribute('aria-label'), [...m.querySelectorAll('button')].map((x) => x.getAttribute('aria-label')), m.querySelector('[role=status]').textContent]; })()`),
      [`Actions for ${TITLES[3]}`, [`Move ${TITLES[3]} up`, `Move ${TITLES[3]} down`], 'Place 4 of 5']);
    t.ok('...on the screen, its tiles 44 px or more', await js(`(() => { const m = document.querySelector('[role=menu]').getBoundingClientRect(); return m.left >= 0 && m.right <= innerWidth && m.bottom <= innerHeight && [...document.querySelectorAll('[role=menu] button')].every((x) => { const r = x.getBoundingClientRect(); return r.width >= 44 && r.height >= 44; }); })()`));
    await tap(b(`Move ${TITLES[3]} up`)); await wait(150); await tap(b(`Move ${TITLES[3]} up`)); await wait(150);
    t.equal('two presses move it two places, with the menu open', [await order(), await js(`document.querySelector('[role=menu] [role=status]')?.textContent`)], [[0, 3, 1, 2, 4].map((k) => TITLES[k]), 'Place 2 of 5']);
    await key('ArrowDown'); await key('Enter');
    t.equal('from the keyboard: an arrow and Enter', await order(), [0, 1, 3, 2, 4].map((k) => TITLES[k]));
    await key('Escape');
    t.equal('Escape closes it, and the focus is on the ⋯', [await js(`!!document.querySelector('[role=menu]')`), await js(`document.activeElement?.getAttribute('aria-label')`)], [false, `More actions for ${TITLES[3]}`]);
    await tap(b(`More actions for ${TITLES[4]}`)); await wait(200);
    t.equal('the last row: DOWN is off', await js(`[...document.querySelectorAll('[role=menu] button')].map((x) => x.disabled)`), [false, true]);
    await send('Emulation.setDeviceMetricsOverride', { width: 844, height: 390, deviceScaleFactor: 1, mobile: true });
    t.ok('turned sideways, the row has its arrows and the menu closes', await until(`!document.querySelector('[role=menu]') && ${seen(b(`Move ${TITLES[4]} up`))}`, 5000));
    await send('Emulation.setDeviceMetricsOverride', { width, height: 844, deviceScaleFactor: 1, mobile: true }); await wait(200);
  } else {
    await tap(b(`Move ${TITLES[3]} up`)); await wait(150);
    t.equal('an arrow moves the row', await order(), [0, 1, 3, 2, 4].map((k) => TITLES[k]));
  }
  await tap(b(`Remove ${TITLES[3]} from the queue`)); await wait(200);
  t.equal('✕ takes it off', (await order()).includes(TITLES[3]), false);

  await d.setup(p, { extra: { [`bmb:listen_queue:${p.npub}`]: JSON.stringify([pair(0), LOST]) } });
  await d.open('/listen'); await until(`!!document.querySelector('[data-queue-unloaded="could-not-ask"]')`, 20000); await wait(300);
  const lost = await js(`(() => { const x = document.querySelector('[data-queue-unloaded]'); if (!x) return null; const b = x.querySelector('button').getBoundingClientRect(); return [Math.round(x.querySelector('[class*="line-clamp"]').getBoundingClientRect().width), Math.round(b.height), b.right <= innerWidth]; })()`);
  t.ok(`a row that did not load: its title has ${least} px, RETRY ${phone ? 36 : 24} px`, !!lost && lost[0] >= least && lost[1] >= (phone ? 36 : 24) && lost[2], JSON.stringify(lost));
  await d.shot('queue-rows-lost');
  t.equal('no row and no page is wider than the screen', await js('document.documentElement.scrollWidth <= document.documentElement.clientWidth'), true);
  t.equal('no error in a page', d.errors.filter((e) => !/error #418.*args\[\]=HTML/s.test(e)), []);
  await d.close(); console.log(lines.join('\n'));
  return t.fails;
}

const safe = (w) => run(w).catch((e) => { console.error(`  FAIL  ${w} px ran to its end: ${e.stack}`); return 1; });
const widths = [320, 390, 414, 1280].filter((w) => !ONLY.length || ONLY.includes(String(w)));
const fails = []; if (SHOTS) for (const w of widths) fails.push(await safe(w)); else fails.push(...await Promise.all(widths.map(safe)));
relay.kill(); closeHost();
const n = fails.reduce((a, x) => a + x, 0);
console.log(n ? `\n${n} queue row check(s) FAILED.` : '\nAll queue row checks passed.');
await exit(n ? 1 : 0);
