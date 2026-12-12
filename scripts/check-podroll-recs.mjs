// `npm run check:podrollrecs` — the rules of Podcasts › Recommended
// (lib/podroll-recs.ts): which saved shows are asked about, when a show's podroll
// is read again, what a failed read may write (nothing), and how the list is built
// from the podrolls — one row per recommended feed, never a show already saved,
// A to Z. The REAL module, so it must stay import-free.
//
// The page (bob, for Chad, 2026-12-08): "every podroll remoteItem across the saved
// shows, deduped by feed GUID, A–Z by title", kept on the device only and read
// again about once a day.
import {
  PODROLL_RECS_FRESH_MS, PODROLL_MISS_RETRY_MS, PODROLL_MAX_PER_SHOW, PODROLL_MAX_SOURCES, RECOMMENDATIONS_MAX,
  isFeedGuid, cleanPodroll, staleSources, mergePodrolls, recommendationRefs, sortRecommendations, parsePodrollCache,
  looksLikeFeedHead, finalRecommendations,
} from '../lib/podroll-recs.ts';
import { importFreeProblems, explainImportFree } from './import-free.mjs';

let failures = 0;
const ok = (msg) => console.log(`  ok   ${msg}`);
const fail = (msg, got) => {
  failures++;
  console.log(`  FAIL ${msg}${got === undefined ? '' : `\n       got: ${JSON.stringify(got)}`}`);
};
const canon = (x) => JSON.stringify(x, (_k, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort()) : v));
const check = (msg, cond, got) => (cond ? ok(msg) : fail(msg, got));
const equal = (msg, got, want) => check(msg, canon(got) === canon(want), got);

const problems = importFreeProblems('lib/podroll-recs.ts');
if (problems.length) fail(explainImportFree('lib/podroll-recs.ts', problems));
else ok('lib/podroll-recs.ts is import-free');

const G = (n) => `00000000-0000-5000-8000-${String(n).padStart(12, '0')}`;
const NOW = 1_800_000_000_000;
const DAY = 24 * 3600 * 1000;

// ── A feed guid is a UUID, nothing else ─────────────────────────────────────
{
  check('a UUID is a feed guid', isFeedGuid(G(1)));
  check('upper case is a feed guid too', isFeedGuid(G(1).toUpperCase()));
  check('a word is not', !isFeedGuid('not-a-uuid'));
  check('a UUID with junk around it is not', !isFeedGuid(` ${G(1)}`) && !isFeedGuid(`${G(1)},x`));
  check('a non-string is not', !isFeedGuid(undefined) && !isFeedGuid(42) && !isFeedGuid(null));
}

// ── A podroll from a feed is publisher input: shape, dedupe, cap ────────────
{
  const raw = [
    { feedGuid: G(2), feedUrl: 'https://a.example/feed' },
    { feedGuid: G(2).toUpperCase() },
    { feedGuid: 'junk' },
    { feedGuid: G(3), feedUrl: 'javascript:alert(1)' },
    { nothing: true },
    'a string',
  ];
  equal('bad guids and shapes go, a repeat goes, guids are lower case, a non-http feedUrl goes',
    cleanPodroll(raw),
    [{ feedGuid: G(2), feedUrl: 'https://a.example/feed' }, { feedGuid: G(3) }]);
  const many = Array.from({ length: PODROLL_MAX_PER_SHOW + 20 }, (_, i) => ({ feedGuid: G(100 + i) }));
  equal(`one show gives at most ${PODROLL_MAX_PER_SHOW}`, cleanPodroll(many).length, PODROLL_MAX_PER_SHOW);
  equal('not an array is an empty podroll', cleanPodroll({ feedGuid: G(2) }), []);
}

// ── Which saved shows are read (again) ──────────────────────────────────────
{
  const cache = { v: 1, sources: { [G(1)]: { at: NOW - DAY / 2, items: [] }, [G(2)]: { at: NOW - DAY - 1, items: [] } } };
  equal('a fresh entry is not read; a stale one and a new show are', staleSources([G(1), G(2), G(3)], cache, NOW), [G(2), G(3)]);
  equal('no cache: every show', staleSources([G(1), G(2)], null, NOW), [G(1), G(2)]);
  equal('an entry from the future is stale (a moved clock)', staleSources([G(1)], { v: 1, sources: { [G(1)]: { at: NOW + DAY, items: [] } } }, NOW), [G(1)]);
  check('the day is the freshness', PODROLL_RECS_FRESH_MS === DAY);
  const lots = Array.from({ length: PODROLL_MAX_SOURCES + 5 }, (_, i) => G(i));
  equal(`at most ${PODROLL_MAX_SOURCES} shows are asked about`, staleSources(lots, null, NOW).length, PODROLL_MAX_SOURCES);
}

// ── A feed that could not be read is not asked again on every visit ─────────
{
  const H = 3600 * 1000;
  const cache = { v: 1, sources: {}, misses: { [G(1)]: NOW - H, [G(2)]: NOW - PODROLL_MISS_RETRY_MS - 1 } };
  equal('a recent miss waits, an old miss is asked again', staleSources([G(1), G(2)], cache, NOW), [G(2)]);
  equal('TRY AGAIN (force) asks a recent miss too', staleSources([G(1), G(2)], cache, NOW, true), [G(1), G(2)]);
  equal('a miss dated ahead of the clock does not hold a show back', staleSources([G(1)], { v: 1, sources: {}, misses: { [G(1)]: NOW + DAY } }, NOW), [G(1)]);
  check('a miss waits 6 hours', PODROLL_MISS_RETRY_MS === 6 * H);
}

// ── What an answer may write ────────────────────────────────────────────────
{
  const old = { v: 1, sources: { [G(1)]: { at: NOW - 2 * DAY, items: [{ feedGuid: G(9) }] }, [G(5)]: { at: NOW, items: [] } }, misses: { [G(2)]: NOW - DAY, [G(5)]: NOW } };
  const next = mergePodrolls(old, { [G(1)]: null, [G(2)]: [{ feedGuid: G(8) }], [G(3)]: [] }, [G(1), G(2), G(3)], NOW);
  equal('an unread show (null) keeps its old entry, a read one gets its own, an empty podroll is recorded',
    next.sources,
    { [G(1)]: { at: NOW - 2 * DAY, items: [{ feedGuid: G(9) }] }, [G(2)]: { at: NOW, items: [{ feedGuid: G(8) }] }, [G(3)]: { at: NOW, items: [] } });
  equal('an unread show gets a dated miss; a read clears its miss; a show no longer saved loses its miss', next.misses, { [G(1)]: NOW });
  check('a show no longer saved is dropped', !(G(5) in next.sources));
  const fresh = mergePodrolls(null, { [G(1)]: null }, [G(1)], NOW);
  equal('an unread show with no old entry writes no entry, only its miss', [fresh.sources, fresh.misses], [{}, { [G(1)]: NOW }]);
  const answers = { [G(4)]: [{ feedGuid: 'junk' }, { feedGuid: G(7) }] };
  equal('an answer is cleaned before it is kept', mergePodrolls(null, answers, [G(4)], NOW).sources[G(4)].items, [{ feedGuid: G(7) }]);
}

// ── The list: one row per feed, never a saved show, every source named ───────
{
  const cache = { v: 1, sources: {
    [G(1)]: { at: NOW, items: [{ feedGuid: G(10) }, { feedGuid: G(11), feedUrl: 'https://b.example/rss' }, { feedGuid: G(2) }, { feedGuid: G(1) }] },
    [G(2)]: { at: NOW, items: [{ feedGuid: G(10) }] },
    [G(3)]: { at: NOW, items: [{ feedGuid: G(12) }] },
  } };
  // G(3) is no longer a source (unsaved): its podroll does not count.
  const refs = recommendationRefs([G(1), G(2)], cache, new Set([G(1), G(2), G(11)]));
  equal('deduped by guid, saved shows and the show itself left out, each source kept',
    refs, [{ feedGuid: G(10), from: [G(1), G(2)] }]);
  const all = recommendationRefs([G(1)], cache, new Set());
  equal('a feedUrl hint travels with its row', all.find((r) => r.feedGuid === G(11)), { feedGuid: G(11), feedUrl: 'https://b.example/rss', from: [G(1)] });
  equal('a show recommending itself is not a row', all.some((r) => r.feedGuid === G(1)), false);
  const wide = { v: 1, sources: { [G(1)]: { at: NOW, items: Array.from({ length: 50 }, (_, i) => ({ feedGuid: G(1000 + i) })) } } };
  for (let k = 2; k <= 15; k++) wide.sources[G(k)] = { at: NOW, items: Array.from({ length: 50 }, (_, i) => ({ feedGuid: G(k * 1000 + i) })) };
  const srcs = Array.from({ length: 15 }, (_, i) => G(i + 1));
  equal(`at most ${RECOMMENDATIONS_MAX} rows are named`, recommendationRefs(srcs, wide, new Set()).length, RECOMMENDATIONS_MAX);
}

// ── A 200 that is not a feed is not "no podroll" ─────────────────────────────
{
  check('an RSS head is a feed', looksLikeFeedHead('<?xml version="1.0"?>\n<rss version="2.0" xmlns:podcast="x"><channel><title>t</title>'));
  check('a head that starts at <channel> is a feed', looksLikeFeedHead('<CHANNEL><title>t</title>'));
  check('an HTML page is not', !looksLikeFeedHead('<!doctype html><html><head><title>Parked</title></head><body>for sale</body></html>'));
  check('an empty body is not', !looksLikeFeedHead(''));
  check('a word that starts like the tag is not', !looksLikeFeedHead('<rssfeed><channelx>'));
}

// ── After the names: saved under another guid, or one show twice ─────────────
{
  const refs = [
    { feedGuid: G(10), from: [G(1)] },
    { feedGuid: G(11), from: [G(2)] },
    { feedGuid: G(12), from: [G(1)] },
    { feedGuid: G(13), from: [G(1)] },
    { feedGuid: G(14), from: [G(3)] },
    { feedGuid: G(15), from: [G(1)] },
  ];
  const named = {
    [G(10)]: { id: 7, podcastGuid: G(10), title: 'Beta' },
    [G(11)]: { id: 7, podcastGuid: G(10), title: 'Beta' }, // the same show, reached by its feedUrl
    [G(12)]: { id: 8, podcastGuid: G(99), title: 'Saved Already' }, // resolved to a saved guid
    [G(13)]: { id: 42, podcastGuid: G(13), title: 'Saved By Id' },
    [G(14)]: null, // Podcast Index has no such show
    // G(15) absent: could not ask
  };
  const out = finalRecommendations(refs, named, new Set([G(99)]), new Set([42]));
  equal('one row per show, sources merged; a show saved under another guid or by id is not a row',
    out.rows.map((r) => [r.guid, r.podcast.title, r.from]), [[G(10), 'Beta', [G(1), G(2)]]]);
  equal('a missing show and an unasked show are counted apart', [out.missing, out.unknown], [1, 1]);
  const az = finalRecommendations(
    [{ feedGuid: G(20), from: [G(1)] }, { feedGuid: G(21), from: [G(1)] }],
    { [G(20)]: { id: 1, podcastGuid: G(20), title: 'zed' }, [G(21)]: { id: 2, podcastGuid: G(21), title: 'Alpha' } },
    new Set(), new Set(),
  );
  equal('the rows are A to Z', az.rows.map((r) => r.podcast.title), ['Alpha', 'zed']);
}

// ── A to Z ──────────────────────────────────────────────────────────────────
{
  const rows = [
    { guid: 'c', title: 'zebra' }, { guid: 'a', title: 'Apple' }, { guid: 'b', title: 'apple' },
    { guid: 'd', title: 'Éclair' }, { guid: 'e', title: 'The Daily' }, { guid: 'f', title: '' },
  ];
  equal('A to Z by title, case and accents ignored, ties by guid, an empty title last',
    sortRecommendations(rows).map((r) => r.guid), ['a', 'b', 'e', 'd', 'c', 'f']);
}

// ── What comes back from the disk is checked like an answer ─────────────────
{
  equal('junk is no cache', parsePodrollCache('nope'), null);
  equal('another version is no cache', parsePodrollCache({ v: 2, sources: {} }), null);
  const got = parsePodrollCache({ v: 1, sources: {
    [G(1)]: { at: NOW, items: [{ feedGuid: G(9) }, { feedGuid: 'junk' }] },
    'not-a-guid': { at: NOW, items: [] },
    [G(2)]: { at: 'yesterday', items: [] },
    [G(3)]: { at: NOW, items: 'none' },
  } });
  equal('bad entries go, good ones are cleaned', got, { v: 1, sources: { [G(1)]: { at: NOW, items: [{ feedGuid: G(9) }] } }, misses: {} });
  equal('misses are read back, bad ones dropped',
    parsePodrollCache({ v: 1, sources: {}, misses: { [G(1)]: NOW, 'junk': NOW, [G(2)]: 'soon' } }),
    { v: 1, sources: {}, misses: { [G(1)]: NOW } });
}

console.log(failures ? `\n  ${failures} FAILED\n` : '\n  all podroll-recs checks passed\n');
process.exit(failures ? 1 : 0);
