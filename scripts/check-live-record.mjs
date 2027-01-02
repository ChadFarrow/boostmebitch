// `npm run check:liverecord`: pins `createLiveFeedRecords` (lib/live-feed-record.ts), the
// server's memory of what the live check needs from Podcast Index about a show, and
// `piRefusedForMs` (lib/pi-error.ts), how long a refusal lasts.
//
// THE RULES. One record is asked for once an hour, and once by two requests that come
// together. A refusal is never "no such show", and after one the live check asks nothing for
// the time that Podcast Index names. A show that moved is asked about again after a failed
// read, and then not with every poll. And NOBODY IS PAID FROM THIS MEMORY: a record has five
// fields, none of them a payee, and only the two live routes that read the feed's RSS after
// it may use it.
//
// Real: the memory, the cache (`createBoundedCache`), the error class, `mapLimit`. Made up:
// Podcast Index's answers and the clock. The wiring (routes and page) is `e2e:liverecord`.

import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { LIVE_ON_AIR_MS, LIVE_RECORD_CACHE, LIVE_RECHECK_MS, LIVE_RECORD_MS, createLiveFeedRecords } from '../lib/live-feed-record.ts';
import { createBoundedCache } from '../lib/bounded-cache.ts';
import { PiHttpError, piRefusedForMs } from '../lib/pi-error.ts';
import { PI_FANOUT, mapLimit } from '../lib/util.ts';
import { importFreeProblems } from './import-free.mjs';

let failures = 0;
const check = (cond, m, detail = '') => {
  if (cond) console.log('  ok    ' + m);
  else { failures++; console.error('  ✗ ' + m + (detail ? `\n      ${detail}` : '')); }
};
const equal = (m, got, want) => check(JSON.stringify(got) === JSON.stringify(want), m, `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);

const MIN = 60_000;
// What Podcast Index says about a show, payee and all.
const show = (id, over = {}) => ({
  id, url: `https://host.example/${id}.xml`, podcastGuid: `guid-${id}`, title: `Show ${id}`,
  image: `https://host.example/${id}.jpg`, artwork: undefined, medium: 'podcast', v4vHint: true,
  funding: [{ url: 'https://pay.example' }],
  value: { type: 'lightning', method: 'keysend', recipients: [{ name: 'Old', type: 'node', address: '02old', split: 100 }] },
  ...over,
});
/** A memory with its own clock and a Podcast Index that `answer` plays. */
function world(answer = show) {
  const w = { now: 1_800_000_000_000, asked: [], answer };
  w.memory = createLiveFeedRecords({
    ask: async (id) => { w.asked.push(id); await null; return w.answer(id); },
    cache: createBoundedCache(LIVE_RECORD_CACHE),
    refusedForMs: (e) => piRefusedForMs(e, w.now),
    now: () => w.now,
  });
  w.many = (ids) => w.memory.many(ids, (list, one) => mapLimit(list, PI_FANOUT, one));
  return w;
}
const refuse = (after = '90') => () => { throw new PiHttpError(429, 'slow down', after); };
const down = () => { throw new Error('timed out'); };
const fails = (p) => p.then(() => null, (e) => e);

console.log('\nOne call for an hour');
{
  const w = world();
  const first = await w.memory.get(7);
  w.now += LIVE_RECORD_MS - 1;
  equal('a second look inside the hour asks nobody', [(await w.memory.get(7)).url, w.asked], [first.url, [7]]);
  w.now += 2;
  await w.memory.get(7);
  equal('after the hour it asks again', w.asked, [7, 7]);
  equal('the hour is an hour', LIVE_RECORD_MS, 60 * MIN);
}
{
  const w = world();
  const three = await Promise.all([w.memory.get(7), w.memory.get(7), w.many([7, 8])]);
  equal('three requests at the same moment make one call for a show', [w.asked, three[2].records.get(7).title], [[7, 8], 'Show 7']);
}

console.log('\nNobody is paid from it');
{
  const w = world();
  const fresh = await w.memory.get(7);
  const kept = await w.memory.get(7);
  equal('a record holds five fields, and no payee', [Object.keys(fresh).sort(), Object.keys(kept).sort()], Array(2).fill(['id', 'image', 'podcastGuid', 'title', 'url']));
  check(!/02old|pay\.example|lightning/.test(JSON.stringify([fresh, kept])), 'not one word of the value block is in it');
  const art = world((id) => show(id, { image: undefined, artwork: 'https://host.example/art.jpg' }));
  equal('the picture falls back to the artwork, as the rows did', (await art.memory.get(1)).image, 'https://host.example/art.jpg');
}
{
  // By source: who may use the memory. A route that names a payee from anything but the RSS it
  // reads right then does not belong here.
  const used = execFileSync('git', ['grep', '-lE', 'getLiveFeedRecord|live-feed-record', '--', 'app', 'lib', 'components'], { encoding: 'utf8' }).trim().split('\n').sort();
  equal('only the two live routes use it', used, ['app/api/live-shows/route.ts', 'app/api/live-status/route.ts', 'lib/pi.ts']);
  const body = readFileSync('lib/pi.ts', 'utf8').match(/export async function getPodcast\(feedId[\s\S]*?\n}\n/)?.[0] ?? '';
  check(/pi<any>\(`\/podcasts\/byfeedid/.test(body) && !/iveRecords|cache/i.test(body), '`getPodcast`, which the payment routes call, asks Podcast Index each time');
  for (const f of ['feed', 'item-value', 'value-splits', 'live-value']) {
    check(/getPodcast\(/.test(readFileSync(`app/api/${f}/route.ts`, 'utf8')), `/api/${f} still calls it`);
  }
  // The feed at the remembered address names the payee of a show on air.
  const payeeMaxS = readFileSync('components/live-page.tsx', 'utf8').match(/^const PAYEE_MAX_S = (\d+) \* 60;/m)?.[1];
  equal('the address of a show on air is no older than a row may name a payee', LIVE_ON_AIR_MS, Number(payeeMaxS) * MIN);
}

console.log('\nA refusal is not "no such show"');
{
  const w = world(refuse('90'));
  const e = await fails(w.memory.get(7));
  equal('a show never seen: the refusal itself', [e?.status, w.asked], [429, [7]]);
  w.now += 89_000;
  equal('...and nothing is asked for the time it named', [(await fails(w.memory.get(8)))?.status, w.asked], [429, [7]]);
  let listed = 0;
  equal('...the list of live shows neither', [(await fails(w.memory.ask(async () => { listed++; })))?.status, listed], [429, 0]);
  w.answer = show;
  w.now += 1_001;
  equal('then it asks again, and the show is there', [(await w.memory.get(7)).title, w.asked], ['Show 7', [7, 7]]);
}
{
  const w = world();
  await fails(w.memory.ask(async () => refuse('60')()));
  equal('a refusal of the list stops the shows too', [(await fails(w.memory.get(7)))?.status, w.asked], [429, []]);
}
{
  const w = world();
  await w.memory.get(7);
  w.now += LIVE_RECORD_MS + 5 * MIN;
  w.answer = refuse();
  equal('a show that is known is served from an old record', [(await w.memory.get(7)).title, w.asked.length], ['Show 7', 2]);
  const r = await w.many([7, 8, 9]);
  equal('...beside shows that nobody could ask about, which are named', [[...r.records.keys()], r.missing, r.failure?.status], [[7], [8, 9], 429]);
  equal('...with no more calls', w.asked.length, 2);
  w.now += 24 * 60 * MIN;
  equal('a record a day old is gone', (await fails(w.memory.get(7)))?.status, 429);
}
{
  const w = world(down);
  const r = await w.many(Array.from({ length: 20 }, (_, i) => i + 1));
  check(w.asked.length <= PI_FANOUT && r.missing.length === 20 && r.records.size === 0, 'Podcast Index is down: one round of calls, not one wait for each show', `${w.asked.length} calls`);
  w.answer = show;
  equal('...and the next request asks again at once', (await w.many([1])).records.get(1)?.title, 'Show 1');
}
{
  // One show that Podcast Index cannot answer for does not silence the next request.
  const w = world((id) => (id === 3 ? down() : show(id)));
  await w.many([1, 2, 3]);
  const r = await w.many([1, 2, 4]);
  equal('a fault of one show is not a refusal', [[...r.records.keys()].sort(), r.missing], [[1, 2, 4], []]);
}

console.log('\nNo such show');
{
  const w = world(() => null);
  const r = await w.many([7]);
  equal('a real "not found" is no failure and no missing show', [r.records.size, r.missing, r.failure === undefined], [0, [], true]);
  await w.memory.get(7);
  equal('...and is not asked again at once', w.asked, [7]);
  w.answer = show;
  w.now += LIVE_RECHECK_MS + 1;
  equal('...but soon', (await w.memory.get(7))?.title, 'Show 7');
}

console.log('\nA show that moved');
{
  const w = world();
  await w.memory.get(7);
  w.now += 20 * MIN;
  w.answer = (id) => show(id, { url: 'https://new.example/7.xml' });
  equal('a normal look still has the old address', (await w.memory.get(7)).url, 'https://host.example/7.xml');
  equal('after a failed read the new address is asked for', (await w.memory.get(7, LIVE_RECHECK_MS)).url, 'https://new.example/7.xml');
  equal('...and kept for everybody', [(await w.memory.get(7)).url, w.asked.length], ['https://new.example/7.xml', 2]);
  for (let i = 0; i < 4; i++) { w.now += MIN; await w.memory.get(7, LIVE_RECHECK_MS); }
  equal('a host that stays down is not asked about with every poll', w.asked.length, 2);
  w.now += MIN + 1;
  await w.memory.get(7, LIVE_RECHECK_MS);
  equal('...only each 5 minutes', [w.asked.length, LIVE_RECHECK_MS], [3, 5 * MIN]);
}
{
  const w = world();
  await w.many([7, 8]);
  w.now += LIVE_ON_AIR_MS + 1;
  await w.memory.many([7, 8], (list, one) => mapLimit(list, PI_FANOUT, one), (id) => (id === 8 ? LIVE_ON_AIR_MS : LIVE_RECORD_MS));
  equal('a caller may want a younger record for some', w.asked, [7, 8, 8]);
  w.now += LIVE_ON_AIR_MS + 1;
  w.answer = down;
  for (let i = 0; i < 4; i++) { equal(`Podcast Index is down, minute ${i}: the old record serves`, (await w.memory.get(8, LIVE_ON_AIR_MS)).title, 'Show 8'); w.now += MIN; }
  equal('...and that show is not asked about with every poll', w.asked.length, 4);
  w.now += MIN;
  w.answer = show;
  await w.memory.get(8, LIVE_ON_AIR_MS);
  equal('...only each 5 minutes', w.asked.length, 5);
}

console.log('\nHow long a refusal lasts');
{
  const at = Date.parse('2027-01-01T12:00:00Z');
  const ms = (after) => piRefusedForMs(new PiHttpError(429, '', after), at);
  equal('seconds', [ms('90'), ms(' 5 ')], [90_000, 5_000]);
  equal('a date', ms('Fri, 01 Jan 2027 12:02:00 GMT'), 120_000);
  equal('nothing, nonsense, zero and the past: two minutes', [ms(undefined), ms(null), ms('soon'), ms('0'), ms('-3'), ms('Fri, 01 Jan 2027 11:00:00 GMT')], Array(6).fill(120_000));
  equal('never longer than 15 minutes', [ms('999999'), ms('Sat, 02 Jan 2027 12:00:00 GMT')], [900_000, 900_000]);
  equal('only a 429 is one', [new PiHttpError(500, '', '60'), new PiHttpError(408, '', '60'), new Error('x')].map((e) => piRefusedForMs(e, at)), [null, null, null]);
}

console.log('\nThe memory has a ceiling');
{
  const cache = createBoundedCache(LIVE_RECORD_CACHE);
  const long = 'x'.repeat(2_000);
  for (let i = 0; i < 6_000; i++) cache.set(String(i), { id: i, url: long, title: long, image: long, podcastGuid: 'g' }, 1);
  check(cache.size <= LIVE_RECORD_CACHE.maxEntries && cache.bytes <= LIVE_RECORD_CACHE.maxBytes && cache.bytes > 0, 'in shows and in size', `${cache.size} records, ${cache.bytes}`);
}

for (const f of ['lib/live-feed-record.ts', 'lib/pi-error.ts']) {
  const problems = importFreeProblems(f);
  check(!problems.length, `${f} has no imports`, problems.join('; '));
}

if (failures) { console.error(`\n${failures} failed`); process.exit(1); }
console.log('\nall passed');
