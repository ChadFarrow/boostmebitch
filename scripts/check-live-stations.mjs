// Pins lib/live-stations.ts: the 24-hour stations of `/live`'s 📻 24/7 tab that are not
// plain feed rows (Chad, 2026-12-22): his own list, the hidden test stations, the "no
// doubles" rule and the order of the tab.
//
// npm run check:livestations
import * as lib from '../lib/live-stations.ts';
import { boostGate, isFeedlessStation, liveShowToEpisode, liveShowToPodcast, showLine } from '../lib/util.ts';
import { assertSafeFetchUrl } from '../lib/safe-fetch.ts';
import { readFile } from 'node:fs/promises';

let failures = 0;
const ok = (m) => console.log('  ok    ' + m);
const fail = (m) => { console.error('  ✗ ' + m); failures++; };
const is = (name, got, want) => {
  const [a, b] = [JSON.stringify(got), JSON.stringify(want)];
  if (a === b) ok(name); else fail(`${name}\n          got  ${a}\n          want ${b}`);
};
const { START_STATIONS, MAX_OWN_STATIONS, streamKey, feedStationKey, hiddenAtStart, orderStations, stationsFromRows, readStationInput, feedStations, stationNameOf } = lib;
const withStations = (rows, own, feeds, decisions = new Map()) => lib.withStations(rows, own, feeds, decisions);

console.log('\nThe same address, in two spellings');
const BTS = 'https://scream.behindthesch3m3s.com/radio/8000/.mp3';
for (const [name, a, b, same] of [
  ['behind op3.dev with no scheme (Behind the Sch3m3s, on the wire)', BTS, 'https://op3.dev/e/scream.behindthesch3m3s.com/radio/8000/.mp3', true],
  ['behind op3.dev with a scheme and a guid', BTS, 'https://op3.dev/e,pg=e0ac9365-689c-5043-8804-15b9dfcc545a/https://scream.behindthesch3m3s.com/radio/8000/.mp3', true],
  ['http and https', 'http://listen.voidzero.stream/radio', 'https://listen.voidzero.stream/radio', true],
  ['a capital host and a slash at the end', 'https://Listen.Voidzero.stream/radio/', 'https://listen.voidzero.stream/radio', true],
  ['two mounts of one host', 'https://listen.voidzero.stream/radio', 'https://listen.voidzero.stream/oo', false],
  ['a query that picks the stream', 'https://x.example/live?mp=/a', 'https://x.example/live?mp=/b', false],
  ['two ports', 'https://x.example:8444/stream', 'https://x.example/stream', false],
]) is(name, streamKey(a) === streamKey(b), same);
is('no address, junk and a script address have no key', [undefined, '', 'nope', 'javascript:alert(1)'].map(streamKey), ['', '', '', '']);

const row = (feedId, title, enclosureUrl, extra = {}) => ({
  guid: `g-${feedId}-${title}`, title, enclosureUrl, liveStatus: 'live', feedId, feedTitle: `Feed ${feedId}`,
  verified: true, alwaysOn: true, ...extra,
});

console.log('\nHidden at the start');
for (const [name, s, hidden] of [
  ['Hello Fred DEMO - LIVE', row(8161277, 'Hello Fred DEMO - LIVE', 'https://godcasterlive.com/player_1012_live'), true],
  ['Demo Stream Live! - LIVE', row(8161277, 'Demo Stream Live! - LIVE', 'https://demo.fractionalpd.com/stream.aac'), true],
  ['FPD Demo Station Hello Fred', row(7226671, 'FPD Demo Station Hello Fred - LIVE', 'https://demo.fractionalpd.com/live'), true],
  ['the word in the FEED title alone', row(1, 'Radio One', 'https://x.example/1', { feedTitle: 'Hello Fred DEMO' }), true],
  ['Beta - Upliftd Christmas, the test copy', row(7226671, 'Beta - Upliftd Christmas KHCB - LIVE', 'https://khcb.streamguys1.com/upliftd-christmas'), true],
  ['Upliftd Christmas of KHCB On Demand, the real one', row(7096238, 'Upliftd Christmas - LIVE', 'https://khcb.streamguys1.com/upliftd-christmas'), false],
  ['DeMu Radio', row(1, 'DeMu Radio', 'https://x.example/1'), false],
  ['Demolition Radio', row(1, 'Demolition Radio', 'https://x.example/1'), false],
  ['democracy, demos and "Démodé"', row(1, 'Democracy now, demos, Démodé', 'https://x.example/1'), false],
  ['the word in the ADDRESS alone', row(1, 'Radio One', 'https://demo.example/live'), false],
]) is(name, hiddenAtStart(s) !== null, hidden);
is('each has a reason in words', [
  hiddenAtStart(row(1, 'x demo', 'https://x.example')), hiddenAtStart(row(7226671, 'Beta', 'https://khcb.streamguys1.com/upliftd-christmas')),
], ['The title says "demo"', 'A test copy of Upliftd Christmas (KHCB On Demand)']);
is('a new guid each day keeps the key', feedStationKey(row(5, 'Day 1', 'https://x.example/live')), feedStationKey(row(5, 'Day 2', 'http://x.example/live/')));
is('a SHOW ON AIR with "demo" in its title is never hidden', withStations([row(1, 'Demo night', 'https://x.example', { alwaysOn: undefined })], [], new Map()).length, 1);

console.log('\nHis list with the rows of the feeds');
const value = { type: 'lightning', method: 'keysend', recipients: [{ type: 'node', address: '02ab', split: 100 }] };
const RADIO = 'https://listen.voidzero.stream/radio';
const BAB = 'https://stream.bowlafterbowl.com/listen/bowlafterbowl/stream.mp3';
const radio = { id: 'r', name: 'Voidzero', url: RADIO, pinned: true };
const bab = { id: 'b', name: 'BAB 24/7', url: BAB, feed: { id: 946122, url: 'https://feed.example/bab.xml', guid: 'bab-guid', title: 'Bowl After Bowl', image: 'https://feed.example/saved.jpg' } };
const reads = new Map([[946122, { title: 'Bowl After Bowl', image: 'https://feed.example/today.jpg', value, read: true }]]);
const short = (rows) => rows.map((r) => `${r.alwaysOn ? 'station' : r.liveStatus}:${r.title}`);
{
  const [r, b] = withStations([], [radio, bab], reads);
  is('an entry with no feed plays, and names nobody to pay', [r.enclosureUrl, r.liveStatus, r.alwaysOn, r.value, r.feedId, 'podcastGuid' in r && r.podcastGuid !== undefined], [RADIO, 'live', true, null, 0, false]);
  is('an entry with a show pays what the show\'s feed says', [b.value, b.feedId, b.podcastGuid, b.feedImage], [value, 946122, 'bab-guid', 'https://feed.example/today.jpg']);
  is('an entry has no guid and no start (the watcher would call it ended)', ['guid' in b, 'liveStartTime' in b], [false, false]);
  const [u] = withStations([], [bab], new Map());
  is('a feed nobody could read: the saved picture, nobody to pay, and marked as not read', [u.value, u.feedImage, u.valueUnread], [null, 'https://feed.example/saved.jpg', true]);
  const none = withStations([], [bab], new Map([[946122, { value: null, read: true }]]))[0];
  is('a feed that was read and names nobody is no failed read, and neither is an entry with no show', [none.valueUnread, r.valueUnread, b.valueUnread], [undefined, undefined, undefined]);
  is('the player says which of the two it is', [u, none, b].map((x) => boostGate(liveShowToEpisode(x), liveShowToPodcast(x)).reason), ['unread', 'none', 'ok']);
}
is('Homegrown Hits on air on BAB\'s stream: both cards', short(withStations([row(6611624, 'HGH 164', BAB, { alwaysOn: undefined })], [bab], reads)), ['live:HGH 164', 'station:BAB 24/7']);
is('...and the station still pays Bowl After Bowl', withStations([row(6611624, 'HGH 164', BAB, { alwaysOn: undefined, value: { recipients: [{ address: 'hgh' }] } })], [bab], reads)[1].value, value);
is('Bowl After Bowl itself on air: the Live tab only', short(withStations([row(946122, 'LIVE! 473', BAB, { alwaysOn: undefined })], [bab], reads)), ['live:LIVE! 473']);
is('its next show only SCHEDULED: the station stays', short(withStations([row(946122, 'LIVE! 473', BAB, { alwaysOn: undefined, liveStatus: 'pending' })], [bab], reads)), ['pending:LIVE! 473', 'station:BAB 24/7']);
is('the show on air on ANOTHER stream: both', withStations([row(946122, 'Video', 'https://x.example/v', { alwaysOn: undefined })], [bab], reads).length, 2);
{
  const twin = withStations([row(946122, 'BAB around the clock', `https://op3.dev/e/${BAB}`)], [{ ...bab, pinned: true }], reads);
  is('the feed lists the same station: one card, the feed\'s, in the entry\'s place', [short(twin), twin[0].guid, twin[0].ownRank, twin[0].pinned], [['station:BAB around the clock'], 'g-946122-BAB around the clock', 0, true]);
}
{
  const st0 = row(946122, 'BAB around the clock', BAB);
  is('that station with no value block of its own pays the show', withStations([st0], [bab], reads)[0].value, value);
  const own = { recipients: [{ address: 'item' }] };
  is('...and with one, its own', withStations([{ ...st0, value: own }], [bab], reads)[0].value, own);
  is('...and with none and a feed that did not answer: not read', [st0, { ...st0, value: own }].map((r) => withStations([r], [bab], new Map())[0].valueUnread), [true, undefined]);
  const both = withStations([row(946122, 'LIVE! 473', BAB, { alwaysOn: undefined }), st0], [{ ...bab, pinned: true }], reads);
  is('the show on air AND its station on one stream: the station takes the place', both.map((r) => [r.title, r.ownRank, r.pinned]), [['LIVE! 473', undefined, undefined], ['BAB around the clock', 0, true]]);
}
is('an entry with no show never swallows a feed\'s station on the same stream', withStations([row(7, 'Other', RADIO)], [radio], reads).length, 2);
is('a hidden station is not in the answer', short(withStations([row(8161277, 'Hello Fred DEMO - LIVE', 'https://x.example'), row(2, 'Keep', 'https://y.example')], [], reads)), ['station:Keep']);

is('BOOST is not drawn for a station with no feed, and only for that', [
  { liveStatus: 'live', feedId: 0 }, { liveStatus: 'live' }, { liveStatus: 'live', feedId: 946122 },
  { liveStatus: 'live', guid: 'naddr' }, { feedId: 0 }, null,
].map(isFeedlessStation), [true, true, false, false, false, false]);
is('the line under its name says what it is, not the name again', [showLine({ liveStatus: 'live', feedId: 0 }, { title: 'V' }), showLine({ liveStatus: 'live', feedId: 5 }, { title: 'V' })], ['24-hour station', 'V']);

console.log('\nWhat /admin saved');
{
  const own = (id, body) => ({ id, kind: 'own', body });
  const names = (rows) => stationsFromRows(rows).own.map((s) => s.name);
  const START = START_STATIONS.map((s) => s.name);
  const added = { name: 'Added', url: 'https://a.example/s' };
  is('nothing saved: the start entries', stationsFromRows([]).own, [...START_STATIONS]);
  is('an added one comes after them, in the order of the rows', names([own('x', added), own('y', { ...added, name: 'Second' })]), [...START, 'Added', 'Second']);
  is('a changed start entry keeps its place', names([own('voidzero-v4v-music', { name: 'New name', url: RADIO })])[1], 'New name');
  is('a removed start entry is out', names([own('oo-stream', { removed: true })]), START.filter((n) => n !== '#OO Stream'));
  is('a row nobody can read changes nothing', names([own('oo-stream', { name: 5 }), own('z', null), own('w', { name: 'x', url: 'javascript:alert(1)' }), { id: 'q', kind: 'other', body: added }]), START);
  is('an entry whose show is damaged is left out: without its show it would pay nobody, unsaid', names([own('x', { ...added, feed: { id: 'no' } })]), START);
  is('the show of an entry comes back whole', stationsFromRows([own('x', { ...added, feed: bab.feed })]).own.at(-1).feed, bab.feed);
  is(`never more than ${MAX_OWN_STATIONS}`, names(Array.from({ length: 40 }, (_, i) => own(`n${i}`, { ...added, name: `n${i}` }))).length, MAX_OWN_STATIONS);

  const demo = row(8161277, 'Hello Fred DEMO - LIVE', 'https://x.example');
  const keep = row(2, 'Keep', 'https://y.example');
  const choose = (r, hidden) => stationsFromRows([{ id: feedStationKey(r), kind: 'feed', body: { hidden, title: r.title } }]).decisions;
  is('he shows a demo again', short(withStations([demo, keep], [], reads, choose(demo, false))), ['station:Hello Fred DEMO - LIVE', 'station:Keep']);
  is('he hides another one, and the demo stays hidden', short(withStations([demo, keep], [], reads, choose(keep, true))), []);
  is('a hidden station whose show goes ON AIR on that stream is on the Live tab', short(withStations([{ ...keep, alwaysOn: undefined }], [], reads, choose(keep, true))), ['live:Keep']);
  is('/admin lists each station once, hidden ones with the reason, and no show on air', feedStations([demo, keep, { ...keep, guid: 'again' }, { ...keep, feedId: 9, alwaysOn: undefined }]).map((s) => [s.title, s.reason]), [['Hello Fred DEMO - LIVE', 'The title says "demo"'], ['Keep', null]]);
}

console.log('\nThe address check');
{
  const read = (b) => readStationInput({ name: 'N', url: 'https://a.example/s', ...b }, assertSafeFetchUrl);
  is('a name from the show keeps the limits of a typed one', [stationNameOf('Show'), read({ name: stationNameOf(`\u202e${'x'.repeat(300)}`) }).error, stationNameOf('x'.repeat(300)).length], ['Show 24/7', undefined, 100]);
  is('a good one', read({ url: '  https://a.example:8444/s?x=1 ', image: '', pinned: 'yes', feedId: null }), { name: 'N', url: 'https://a.example:8444/s?x=1', pinned: false });
  is('http, a public IP address, and a picture', [read({ url: 'http://a.example/s' }), read({ url: 'http://93.184.216.34/s' }), read({ image: 'https://p.example/i.png' })].map((r) => r.error), [undefined, undefined, undefined]);
  is('a show and no name', read({ name: '', feedId: 5 }), { url: 'https://a.example/s', pinned: false, feedId: 5 });
  const bad = (part, list) => { for (const b of list) { const e = read(b).error ?? 'taken'; if (e.includes(part)) ok(`${JSON.stringify(b).slice(0, 70)}: ${e}`); else fail(`${JSON.stringify(b).slice(0, 70)}: ${e}`); } };
  bad('must start with', [{ url: 'javascript:alert(1)' }, { url: 'file:///etc/passwd' }, { url: 'data:audio/wav,x' }, { image: 'javascript:alert(1)' }]);
  bad('is not a web address', [{ url: 'a.example/s' }, { url: 'https://' }]);
  bad('private network', ['http://localhost/s', 'http://127.0.0.1/s', 'http://2130706433/s', 'http://192.168.0.243:8000/s', 'http://10.0.0.1/', 'http://169.254.169.254/', 'http://[::1]/s', 'http://nas.local/s', 'http://localhost./s', 'http://umbrel/s'].map((url) => ({ url })));
  bad('private network', [{ image: 'http://192.168.0.1/i.png' }]);
  bad('user name or a password', [{ url: 'https://u:p@a.example/s' }]);
  bad('longer than', [{ url: `https://a.example/${'x'.repeat(500)}` }, { name: 'x'.repeat(101) }, { image: `https://a.example/${'x'.repeat(500)}` }]);
  bad('Give the stream address', [{ url: '' }, { url: 5 }]);
  bad('Give a name', [{ name: '' }, { name: { a: 1 } }]);
  bad('not plain text', [{ name: 'a\u202eb' }, { name: 'a\nb' }]);
  bad('not valid', [{ feedId: '5' }, { feedId: -1 }, { feedId: 1.5 }]);
}

console.log('\nThe order of the tab');
const st = (title, o = {}) => ({ ...row(o.feedId ?? 1, title, `https://x.example/${title}`), ...o });
const order = (list, favs = []) => orderStations(list, (s) => favs.includes(s.title)).map((s) => s.title);
const list = [
  st('old', { liveStartTime: 100 }), st('none'), st('new', { liveStartTime: 900 }), st('mid-a', { liveStartTime: 500 }), st('mid-b', { liveStartTime: 500 }),
  st('own-2', { ownRank: 2 }), st('own-1', { ownRank: 1 }), st('own-pin', { ownRank: 3, pinned: true }),
];
is('pinned, his list in its order, then the newest start; no start is last', order(list), ['own-pin', 'own-1', 'own-2', 'new', 'mid-a', 'mid-b', 'old', 'none']);
is('favorites come after the pin and before his list, newest first', order(list, ['old', 'mid-a', 'own-2']), ['own-pin', 'mid-a', 'old', 'own-2', 'own-1', 'new', 'mid-b', 'none']);
is('a pinned favorite stays pinned', order(list, ['own-pin', 'new'])[0], 'own-pin');
{
  const before = JSON.stringify(list);
  orderStations(list, () => false);
  is('orderStations changes nothing in place', JSON.stringify(list), before);
}

console.log('\nThe entries the list starts with');
is('six, Voidzero pinned first', [START_STATIONS.length, START_STATIONS[0].url, START_STATIONS.filter((s) => s.pinned).length], [6, RADIO, 1]);
is('each has its own id and its own stream', [new Set(START_STATIONS.map((s) => s.id)).size, new Set(START_STATIONS.map((s) => streamKey(s.url))).size], [6, 6]);
is('every address is https', START_STATIONS.every((s) => [s.url, s.image, s.feed?.url, s.feed?.image].every((u) => !u || u.startsWith('https://'))), true);
is('the shows', START_STATIONS.flatMap((s) => (s.feed ? [s.feed.id] : [])), [150842, 946122, 7963427]);

console.log('\nThe wiring');
{
  const [route, page, card, nostr, episodes, leaf] = await Promise.all([
    'app/api/live-shows/route.ts', 'components/live-page.tsx', 'components/live-card.tsx',
    'components/nostr-live-streams.tsx', 'components/lists/episode-list.tsx', 'lib/live-stations.ts',
  ].map((f) => readFile(f, 'utf8')));
  const has = (name, src, re) => (re.test(src) ? ok(name) : fail(name));
  has('the route answers through withStations, also with no feed on air', route, /items: withStations\(\[\][\s\S]*items: withStations\(items/);
  has('a signed admin only, before any feed is read', route, /if \(forAdmin\) \{\s*const admin = await requireAdmin\(req, null\);\s*if \(!admin\.ok\) return admin\.response;\s*\}[\s\S]*getGlobalLiveItemsDetailed\(\)/);
  const post = await readFile('app/api/live-shows/admin/route.ts', 'utf8');
  has('a change is checked for the admin before the database is asked', post, /requireAdmin\(req, parsed\.body\);\s*if \(!admin\.ok\) return admin\.response;[\s\S]*await readStationsNow\(\)/);
  const ddl = /LIVE_STATIONS_SCHEMA = `([\s\S]*?)`;/.exec(await readFile('lib/live-stations-store.ts', 'utf8'))?.[1];
  const norm = (x) => x.replace(/\s+/g, ' ').trim();
  if (ddl && norm(await readFile('scripts/community-schema.sql', 'utf8')).includes(norm(ddl))) ok('LIVE_STATIONS_SCHEMA and scripts/community-schema.sql are the same text'); else fail('scripts/community-schema.sql does not carry LIVE_STATIONS_SCHEMA word for word');
  has('the route pays a station what the SHOW\'s feed says', route, /getShowValueFromRss\(/);
  has('no start date on a station card', page, /liveStartTime != null && !show\.alwaysOn/);
  has('no start date on a station\'s row on the show page', episodes, /liveItemIsAlwaysOn\(e\) \? null/);
  has('the RSS strip counts through LiveTabCount', page, /<LiveTabCount/);
  has('the Nostr strip counts through LiveTabCount', nostr, /<LiveTabCount/);
  has('the count has brackets, and words for a screen reader', card, /aria-hidden>\{` \(\$\{count\}\)`\}<[\s\S]*sr-only normal-case">, \{words\}/);
  const bad = [...leaf.matchAll(/^\s*import\s+(?!type\b)[^\n]*$/gm)];
  if (bad.length) fail('lib/live-stations.ts has a value import'); else ok('lib/live-stations.ts is a leaf');
}

console.log(failures ? `\n${failures} live-stations check(s) FAILED.\n` : '\nAll live-stations checks passed.\n');
process.exit(failures ? 1 : 0);
