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
  PODROLL_RECS_FRESH_MS, PODROLL_MAX_PER_SHOW, PODROLL_MAX_SOURCES, isFeedGuid, cleanPodroll, staleSources,
  mergePodrolls, recommendationRefs, sortRecommendations, parsePodrollCache,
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

// ── What an answer may write ────────────────────────────────────────────────
{
  const old = { v: 1, sources: { [G(1)]: { at: NOW - 2 * DAY, items: [{ feedGuid: G(9) }] }, [G(5)]: { at: NOW, items: [] } } };
  const next = mergePodrolls(old, { [G(1)]: null, [G(2)]: [{ feedGuid: G(8) }], [G(3)]: [] }, [G(1), G(2), G(3)], NOW);
  equal('an unread show (null) keeps its old entry, a read one gets its own, an empty podroll is recorded',
    next.sources,
    { [G(1)]: { at: NOW - 2 * DAY, items: [{ feedGuid: G(9) }] }, [G(2)]: { at: NOW, items: [{ feedGuid: G(8) }] }, [G(3)]: { at: NOW, items: [] } });
  check('a show no longer saved is dropped', !(G(5) in next.sources));
  const fresh = mergePodrolls(null, { [G(1)]: null }, [G(1)], NOW);
  equal('an unread show with no old entry writes nothing for it', fresh.sources, {});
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
  equal('bad entries go, good ones are cleaned', got, { v: 1, sources: { [G(1)]: { at: NOW, items: [{ feedGuid: G(9) }] } } });
}

console.log(failures ? `\n  ${failures} FAILED\n` : '\n  all podroll-recs checks passed\n');
process.exit(failures ? 1 : 0);
