// Pins `keepNewestVersions` (lib/nostr/live-versions.ts) — which version of a
// replaceable kind:30311 broadcast the "Live on Nostr" row believes, when the
// read index and the relays each hold a different one.
//
// THE REPORT, 2026-12-05: two "New Music Nudge Unit" cards on `/live`, both
// LIVE, "started 9:18 AM" and "started 9:27 AM", one host. The host had
// restarted the stream: Stream Road published broadcast `b932be87` as `live`
// and, two minutes later, as `ended`, then started `cb73deec`. The card for
// the ended one stayed for up to `LIVE_FRESH_SECS` (2 h), and a tap on it
// played nothing.
//
// WHY. `<NostrLiveStreams>` reads the index and the relays together and unions
// them by address. But each source arrived ALREADY SHAPED — `shapeLiveStreams`
// drops every `ended` version — so the union never saw the relays' `ended`
// version of `b932be87`. The index serves the newest `live`-or-`planned`
// version per address (`live_heads` never holds an `ended` head), so its
// 14:21:43 `live` copy was the only version in the merge, and it won.
// `shapeFirst()` below is that wiring.
//
// The fixture is the real events, as the index and the relays served them that
// morning (scripts/fixtures/live-versions-nmnu.json). Freshness is NOT replayed:
// it reads the clock, and these events are hours old by the time this runs. The
// question pinned is the one that is not about time — which version wins.
import { readFileSync } from 'node:fs';
import { keepNewestVersions, streamAddrOf } from '../lib/nostr/live-versions.ts';
import { importFreeProblems, explainImportFree } from './import-free.mjs';

let failures = 0;
const fail = (m, detail = '') => { console.error('  ✗ ' + m + (detail ? `\n      ${detail}` : '')); failures++; };
const ok = (m) => console.log('  ok    ' + m);
const check = (cond, m, detail) => (cond ? ok(m) : fail(m, detail));

const FIX = JSON.parse(readFileSync(new URL('./fixtures/live-versions-nmnu.json', import.meta.url), 'utf8'));
const statusOf = (e) => e.tags.find((t) => t[0] === 'status')?.[1] ?? '';
const dOf = (e) => e.tags.find((t) => t[0] === 'd')?.[1] ?? '';
const SERVABLE = new Set(['live', 'planned']);

/** The broadcasts a merged map puts on screen: newest version servable. (The
 *  status half of `shapeLiveStreams`, without its clock-dependent freshness.) */
const onScreen = (map) => [...map.values()].filter((e) => SERVABLE.has(statusOf(e))).map((e) => dOf(e).slice(0, 8)).sort();

/** What shipped: each source shaped (non-servable versions dropped) BEFORE the union. */
function shapeFirst(...sources) {
  const map = new Map();
  for (const src of sources) keepNewestVersions(map, src.filter((e) => SERVABLE.has(statusOf(e))));
  return map;
}
/** The fix: every version from every source goes into the union; status is read after. */
function unionFirst(...sources) {
  const map = new Map();
  for (const src of sources) keepNewestVersions(map, src);
  return map;
}

const { indexLive, relays } = FIX;
const ENDED = 'b932be87';
const CURRENT = 'cb73deec';

console.log('\nThe fixture is what it claims to be');
check(indexLive.some((e) => dOf(e).startsWith(ENDED) && statusOf(e) === 'live'),
  `the index served ${ENDED} as live`);
check(relays.some((e) => dOf(e).startsWith(ENDED) && statusOf(e) === 'ended'),
  `the relays held ${ENDED} as ended`);
{
  const idx = indexLive.find((e) => dOf(e).startsWith(ENDED));
  const rel = relays.find((e) => dOf(e).startsWith(ENDED));
  check(rel.created_at > idx.created_at, `the ended version is the NEWER one (${rel.created_at} > ${idx.created_at})`);
  check(streamAddrOf(rel) === streamAddrOf(idx), 'both versions share one NIP-33 address');
}

console.log('\nThe shipped wiring shows the ended broadcast (the vector catches it)');
{
  const shown = onScreen(shapeFirst(indexLive, relays));
  check(shown.includes(ENDED), `shapeFirst() keeps ${ENDED} on screen`, JSON.stringify(shown));
  check(shown.length === 2, 'shapeFirst() shows the one show twice', JSON.stringify(shown));
}

console.log('\nThe fix: the newest version wins whatever its status, in either order');
for (const [label, sources] of [['index, then relays', [indexLive, relays]], ['relays, then index', [relays, indexLive]]]) {
  const map = unionFirst(...sources);
  const shown = onScreen(map);
  check(JSON.stringify(shown) === JSON.stringify([CURRENT]), `${label}: only ${CURRENT} is on screen`, JSON.stringify(shown));
  const kept = [...map.values()].find((e) => dOf(e).startsWith(ENDED));
  check(kept && statusOf(kept) === 'ended', `${label}: ${ENDED} resolves to its ended version`);
  const cur = [...map.values()].find((e) => dOf(e).startsWith(CURRENT));
  const newest = Math.max(...[...indexLive, ...relays].filter((e) => dOf(e).startsWith(CURRENT)).map((e) => e.created_at));
  check(cur && cur.created_at === newest, `${label}: ${CURRENT} resolves to its newest version`);
}

console.log('\nThe row repolls every 60 s: a later index pass cannot bring the ended one back');
{
  const map = new Map();
  keepNewestVersions(map, indexLive);
  keepNewestVersions(map, relays);
  keepNewestVersions(map, indexLive); // the next poll's index answer lands after the relays' answer
  check(!onScreen(map).includes(ENDED), `${ENDED} stays off after the index answers again`, JSON.stringify(onScreen(map)));
}

console.log('\nThe merge rules every other copy already followed');
{
  const base = { pubkey: 'a'.repeat(64), created_at: 100 };
  const first = { ...base, id: '1', tags: [['d', 'x'], ['status', 'live']] };
  const tie = { ...base, id: '2', tags: [['d', 'x'], ['status', 'ended']] };
  const map = keepNewestVersions(new Map(), [first, tie]);
  check(map.get(`${base.pubkey}:x`).id === '1', 'a tie keeps the version already held');
  const older = { ...base, id: '3', created_at: 50, tags: [['d', 'x'], ['status', 'ended']] };
  keepNewestVersions(map, [older]);
  check(map.get(`${base.pubkey}:x`).id === '1', 'an older version never replaces a newer one');
  const noD = { ...base, id: 'e1', tags: [['status', 'live']] };
  check(streamAddrOf(noD) === `${base.pubkey}:e1`, 'no d tag: the event id stands in for it');
  const lateD = { ...base, id: 'e2', tags: [['title', 't'], ['d', 'late'], ['status', 'live']] };
  check(streamAddrOf(lateD) === `${base.pubkey}:late`, 'a d tag behind other tags is still the address');
  check(streamAddrOf({ ...base, id: 'e3', tags: [['d', '']] }) === `${base.pubkey}:`, 'd: "" is a real address, not absent');
}

console.log('\nlive-versions.ts stays loadable under plain Node');
{
  const problems = importFreeProblems('lib/nostr/live-versions.ts');
  if (problems.length) { explainImportFree('lib/nostr/live-versions.ts', problems); failures += problems.length; }
  else ok('lib/nostr/live-versions.ts has no imports that plain Node cannot resolve');
}

if (failures) {
  console.error(`\n${failures} live-version check(s) FAILED.`);
  process.exit(1);
}
console.log('\nAll live-version checks passed.');
