// `npm run check:twocopies`: one album, two copies, and which one a list shows
// (lib/self-hosted-first.ts, with the hand-kept list in lib/self-hosted-artists.ts).
//
// Chad, 2026-12-21: "if we find two copies of something we show the self hosted one over
// Wavlake". StableKraft has the same rule and the same list (its PR #380); most vectors
// here are its vectors, with Podcast Index's fields in place of its database rows.
//
// What a break costs: the lists send a listener to a feed that a stranger published under
// the artist's name (the boosts go there), or an album is in no list at all.
//
// The REAL modules, so both must stay import-free.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  COPY_FACTS_KEEP_MS, COPY_FACTS_MAX, copyCandidates, copyFacts, isWavlakeUrl, keepCopyFacts, oneRowPerAlbum,
  parseCopyFacts, supersededCopies,
} from '../lib/self-hosted-first.ts';
import { SELF_HOSTED_ARTISTS } from '../lib/self-hosted-artists.ts';
import { importFreeProblems, explainImportFree } from './import-free.mjs';

let failures = 0;
const check = (msg, cond, got) => {
  if (cond) return console.log(`  ok   ${msg}`);
  failures++;
  console.log(`  FAIL ${msg}${got === undefined ? '' : `\n       got: ${JSON.stringify(got)}`}`);
};
const equal = (msg, got, want) => check(msg, JSON.stringify(got) === JSON.stringify(want), got);

for (const file of ['lib/self-hosted-first.ts', 'lib/self-hosted-artists.ts']) {
  const problems = importFreeProblems(file);
  check(problems.length ? explainImportFree(file, problems) : `${file} is import-free`, !problems.length);
}

// ── Fixtures ─────────────────────────────────────────────────────────────────
const NOW = 1_790_000_000_000;
const block = (...rows) => rows.map(([address, split, type = 'lnaddress']) => ({ address, split, type }));
const OWN = block(['artist@example.com', 100]);
const songs = (...titles) => titles.map((title) => ({ title, audioUrl: `https://audio.example.com/${encodeURIComponent(title)}.mp3`, value: null }));

/** One album: the row Podcast Index gives, and what its feed says. Ids grow with time, as PI's do. */
const album = (id, title, { author = 'Longy', url, medium = 'music', channel = OWN, songs: list = songs('One', 'Two'), timeSplits = false, gone = false } = {}) => ({
  row: { id, title, author, medium, url: url ?? `https://headstarts.uk/msp/longy/${id}.xml` },
  feed: { channel, songs: list, timeSplits, gone },
});
const wavlake = (id, title, over = {}) => album(id, title, { url: `https://wavlake.com/feed/music/${id}`, channel: block(['artist@wavlake.com', 100]), ...over });

const ask = (albums, { unread = [] } = {}) => {
  const rows = albums.map((a) => a.row);
  const facts = new Map(albums.filter((a) => !unread.includes(a.row.id)).map((a) => [a.row.url, copyFacts(a.feed, NOW)]));
  return supersededCopies(rows, facts, SELF_HOSTED_ARTISTS);
};
const pairs = (albums, o) => Object.fromEntries(ask(albums, o));
const listed = (albums, o) => oneRowPerAlbum(albums.map((a) => a.row), ask(albums, o)).map((r) => r.id);
const W = 100; // the Wavlake copy, the older one
const S = 200; // the self-hosted copy

// ── The eight cases of the task ──────────────────────────────────────────────
equal('both copies: the self-hosted one is shown', listed([wavlake(W, 'Tape Up'), album(S, 'Tape Up')]), [S]);
equal('...in either order', listed([album(S, 'Tape Up'), wavlake(W, 'Tape Up')]), [S]);
equal('only one copy: nothing is hidden', [listed([wavlake(W, 'Potential')]), listed([album(S, 'Healing Hands')]), listed([wavlake(W, 'Potential'), album(S, 'Healing Hands')])], [[W], [S], [W, S]]);
equal('fewer songs in the new copy: the Wavlake copy is shown', listed([wavlake(W, 'Tape Up', { songs: songs('One', 'Two', 'Three') }), album(S, 'Tape Up')]), [W]);
for (const channel of [null, [], block(['', 100]), block(['artist@example.com', 0])]) {
  equal(`no value block that pays (${JSON.stringify(channel)}): the Wavlake copy is shown`, listed([wavlake(W, 'Tape Up'), album(S, 'Tape Up', { channel })]), [W]);
}
equal('an artist who is not on the list: both are shown', listed([wavlake(W, 'Anabranch', { author: 'Under the Mulga Groove' }), album(S, 'Anabranch', { author: 'Under the Mulga Groove', url: 'https://feeds.fountain.fm/x' })]), [W, S]);
for (const url of [
  'https://feeds.example.net/tape-up.xml', 'http://headstarts.uk/msp/longy/tape-up.xml',
  'https://headstarts.uk.example.net/msp/longy/tape-up.xml', 'https://headstarts.uk/msp/someone-else/tape-up.xml',
  'https://headstarts.uk/msp/longy/../someone-else/tape-up.xml', 'https://headstarts.uk/msp/longy/..%2Fsomeone-else/tape-up.xml',
  'https://headstarts.uk@example.net/msp/longy/tape-up.xml', 'not a url',
]) {
  for (const list of [songs('One', 'Two'), songs('1', '2', '3', '4'), songs('One')]) {
    const both = [wavlake(W, 'Tape Up'), album(S, 'Tape Up', { url, songs: list })];
    if (listed(both).length !== 2 || copyCandidates(both.map((a) => a.row), SELF_HOSTED_ARTISTS).length) check(`the right artist name on a wrong host hides nothing: ${url}`, false, listed(both));
  }
}
check('the right artist name on a wrong host hides nothing, in either direction, and costs no read', true);
equal('one title by two artists is two albums', listed([wavlake(W, 'Singles', { author: 'Horseheads' }), album(S, 'Singles')]), [W, S]);
for (const [w, s] of [['Trust in Life (Single)', 'Trust in Life'], ["Who's your boss", 'Who’s Your Boss?'], ["You've Got Yourself (Live)", "You've Got Yourself EP Live"]]) {
  equal(`"${w}" and "${s}" are one album`, listed([wavlake(W, w), album(S, s)]), [S]);
}

// ── The loose title ──────────────────────────────────────────────────────────
equal('the single of an album is a release of its own (other number of songs)', listed([wavlake(W, 'iMerica (Single)', { songs: songs('iMerica') }), album(S, 'iMerica', { songs: songs('iMerica', 'Two', 'Three') })]), [W, S]);
equal('a loose title with other songs is another release', listed([wavlake(W, 'Live (Single)', { songs: songs('A', 'B') }), album(S, 'Live', { songs: songs('C', 'D') })]), [W, S]);
equal('half of the song titles in common is enough', listed([wavlake(W, "Who's your boss", { songs: songs("Who's your boss", 'She got fever (Camden)') }), album(S, "Who's Your Boss?", { songs: songs("Who's Your Boss?", "She's Got Fever") })]), [S]);
{
  const live = (a, b) => listed([wavlake(W, a, { songs: songs('Sala', 'Black Hills') }), album(S, b, { songs: songs('Sala (Live)', 'Black Hills (Live)') })]);
  equal('"(Live)" on the songs of a live album does not matter', live("You've Got Yourself (Live)", "You've Got Yourself EP Live"), [S]);
  equal('a studio and a live recording are two releases', live("You've Got Yourself (Single)", "You've Got Yourself"), [W, S]);
}
equal('a title that is only punctuation or "EP" matches no other', [listed([wavlake(W, '???'), album(S, '!!!')]), listed([wavlake(W, 'EP'), album(S, 'Single')])], [[W, S], [W, S]]);
equal('case and outer spaces do not matter', listed([wavlake(W, ' tape UP ', { author: 'LONGY ' }), album(S, 'Tape Up')]), [S]);

// ── Songs ────────────────────────────────────────────────────────────────────
equal('a song without audio does not count', listed([wavlake(W, 'Tape Up'), album(S, 'Tape Up', { songs: [...songs('One'), { title: 'Two', audioUrl: '', value: null }] })]), [W]);
equal('one song listed twice counts once', listed([wavlake(W, 'Tape Up'), album(S, 'Tape Up', { songs: [...songs('One'), ...songs('One')] })]), [W]);
equal('no songs in the new copy (its host answers a web page): the Wavlake copy is shown', listed([wavlake(W, 'Tape Up'), album(S, 'Tape Up', { songs: [], channel: null })]), [W]);
equal('no songs in either: both are shown', listed([wavlake(W, 'Tape Up', { songs: [] }), album(S, 'Tape Up', { songs: [] })]), [W, S]);
equal('an empty Wavlake copy gives way', listed([wavlake(W, 'Katherines Wheel', { songs: [] }), album(S, 'Katherines Wheel')]), [S]);
equal('a feed that was not read decides nothing, on either side', [listed([wavlake(W, 'Tape Up'), album(S, 'Tape Up')], { unread: [W] }), listed([wavlake(W, 'Tape Up'), album(S, 'Tape Up')], { unread: [S] })], [[W, S], [W, S]]);

// ── Who is paid ──────────────────────────────────────────────────────────────
{
  const paid = songs('One', 'Two').map((s) => ({ ...s, value: OWN }));
  equal('a value block on every song counts', listed([wavlake(W, 'Tape Up'), album(S, 'Tape Up', { channel: null, songs: paid })]), [S]);
  equal('one song without it does not', listed([wavlake(W, 'Tape Up'), album(S, 'Tape Up', { channel: null, songs: [paid[0], songs('Two')[0]] })]), [W]);
  const CLOSED = '030a58b8653d32b99200a2334cfe913e51dc7d155aa0116c176657a4f1722677a3';
  const OPEN = '03394631bc4732c86241e8f5748f2c9bf901f1a287384212d65c73ebd5c0820e2a';
  const observers = (channel) => listed([
    wavlake(W, 'Simpletons and Charlatans', { author: 'Anxious Observers' }),
    album(S, 'Simpletons and Charlatans', { author: 'Anxious Observers', url: 'https://hoverstone.com/PC2/simpletons and charlatans.xml', channel }),
  ]);
  equal('a copy that pays only a closed node is not usable', observers(block([CLOSED, 5, 'node'], [CLOSED, 95, 'node'])), [W]);
  equal('one open node is enough', observers(block([CLOSED, 5, 'node'], [OPEN, 95, 'node'])), [S]);

  const haleen = (channel, over = {}) => listed([
    wavlake(W, 'Healing', { author: 'Haleen' }),
    album(S, 'Healing', { author: 'Haleen', url: 'https://feeds.fountain.fm/LMMk', channel, ...over }),
  ]);
  const real = block(['haleen@fountain.fm', 90], ['boostbot@fountain.fm', 10]);
  equal('a shared host (Fountain): the artist and the fee are paid', haleen(real), [S]);
  const both = [W, S];
  equal('...someone else has the main share', haleen(block(['someone@fountain.fm', 90], ['haleen@fountain.fm', 10])), both);
  equal('...someone else has any share', haleen(block(['haleen@fountain.fm', 90], ['someone@fountain.fm', 10])), both);
  equal('...someone else stands there with a share of 0', haleen(block(['haleen@fountain.fm', 100], ['someone@fountain.fm', 0])), both);
  equal('...the artist has half or less', [haleen(block(['haleen@fountain.fm', 10], ['boostbot@fountain.fm', 90])), haleen(block(['haleen@fountain.fm', 50], ['boostbot@fountain.fm', 50]))], [both, both]);
  equal('...the artist is not paid', haleen(block(['boostbot@fountain.fm', 100])), both);
  equal('...nobody is paid: nobody confirmed it, so both are shown', haleen(null), both);
  equal('...one song pays someone else', haleen(real, { songs: [{ ...songs('One')[0], value: block(['someone@fountain.fm', 100]) }, songs('Two')[0]] }), both);
  equal('...a time split pays another feed', haleen(real, { timeSplits: true }), both);
  equal('...only a Lightning Address is compared as one', haleen(block(['haleen@fountain.fm', 100, 'node'])), both);
  equal('on the artist\'s own host a time split does not matter', listed([wavlake(W, 'Tape Up'), album(S, 'Tape Up', { timeSplits: true })]), [S]);
}

// ── More than two copies, and which one is older ─────────────────────────────
equal('two Wavlake copies: each is compared, one album is shown', [
  listed([wavlake(101, 'Tape Up', { songs: songs('One') }), wavlake(102, 'Tape Up', { songs: songs('1', '2', '3') }), album(S, 'Tape Up')]),
  listed([wavlake(101, 'Tape Up', { songs: songs('One') }), wavlake(102, 'Tape Up', { songs: songs('1', '2', '3') }), album(S, 'Tape Up', { songs: songs('1', '2', '3') })]),
], [[102], [S]]);
equal('two self-hosted copies: the usable one with the most songs takes the place', pairs([wavlake(W, 'Tape Up'), album(201, 'Tape Up', { channel: null, songs: songs('1', '2', '3', '4') }), album(202, 'Tape Up'), album(203, 'Tape Up', { songs: songs('1', '2', '3') })]), { [W]: 203 });
equal('two copies on one host are not this rule', [listed([wavlake(101, 'Tape Up'), wavlake(102, 'Tape Up')]), listed([album(201, 'Tape Up'), album(202, 'Tape Up')])], [[101, 102], [201, 202]]);
equal('a Wavlake copy that came later hides no usable copy, however many songs it has', listed([wavlake(300, 'Tape Up', { songs: songs('1', '2', '3') }), album(S, 'Tape Up')]), [300, S]);
equal('...nor one that is not usable: anyone can publish it', listed([wavlake(300, 'Tape Up'), album(S, 'Tape Up', { channel: null })]), [300, S]);
{
  const three = { songs: songs('1', '2', '3'), gone: true };
  equal('a Wavlake copy whose feed is gone gives way to a copy with as many songs', listed([wavlake(W, 'Tape Up', { gone: true }), album(S, 'Tape Up')]), [S]);
  equal('...and with more songs it hides no copy that has songs', [listed([wavlake(W, 'Tape Up', three), album(S, 'Tape Up')]), listed([wavlake(W, 'Tape Up', three), album(S, 'Tape Up', { channel: null })])], [[W, S], [W, S]]);
  equal('...only one that has none', listed([wavlake(W, 'Tape Up', three), album(S, 'Tape Up', { songs: [] })]), [W]);
}
equal('a copy that Podcast Index does not hold (id below 0) has no age, so it hides no usable copy', listed([wavlake(-5, 'Tape Up', { songs: songs('1', '2', '3') }), album(S, 'Tape Up')]), [-5, S]);

// ── The hosts ────────────────────────────────────────────────────────────────
equal('each Wavlake address is Wavlake, a look-alike is not', [
  'https://wavlake.com/feed/x', 'https://www.wavlake.com/feed/x', 'https://feeds.wavlake.com/v1/album/naddr1x',
  'https://wavlake.com.example.net/x', 'https://notwavlake.com/x', 'https://example.net/wavlake.com/x', '', undefined,
].map(isWavlakeUrl), [true, true, true, false, false, false, false, false]);
equal('a row that is not music, or has no address, is left alone', [
  listed([wavlake(W, 'Tape Up', { medium: 'podcast' }), album(S, 'Tape Up')]),
  oneRowPerAlbum([{ id: W, title: 'Tape Up', author: 'Longy' }], new Map()).length,
], [[W, S], 1]);

// ── What a list costs ────────────────────────────────────────────────────────
{
  const rows = (...a) => a.map((x) => x.row);
  equal('a list with no pair of a listed artist asks for no feed', copyCandidates(rows(
    wavlake(1, 'Potential'), album(2, 'Healing Hands'), wavlake(3, 'Same', { author: 'Nobody' }), album(4, 'Same', { author: 'Nobody' }),
  ), SELF_HOSTED_ARTISTS), []);
  equal('a pair asks for its own two feeds only', copyCandidates(rows(wavlake(1, 'Potential'), wavlake(W, 'Tape Up (Single)'), album(S, 'Tape Up'), album(3, 'Healing Hands')), SELF_HOSTED_ARTISTS).map((r) => r.id).sort(), [W, S]);
}

// ── The list keeps its order, and no album leaves it ─────────────────────────
{
  const list = [album(1, 'Healing Hands'), wavlake(W, 'Tape Up'), wavlake(3, 'Potential'), album(S, 'Tape Up'), album(5, 'Substitute')];
  equal('the shown copy takes the better of the two places, so a cut after it cannot lose the album', listed(list), [1, S, 3, 5]);
  equal('a hidden copy leaves only a list that holds the shown one', oneRowPerAlbum([{ id: W }, { id: 9 }], new Map([[W, S]])).map((r) => r.id), [W, 9]);
  const rows = list.map((a) => a.row);
  check('nothing to hide: the very same list', oneRowPerAlbum(rows, new Map()) === rows);
}

// ── Longy's own catalog of 2026-12-21, from StableKraft's test ───────────────
{
  const fixture = JSON.parse(readFileSync(new URL('./fixtures/longy-catalog.json', import.meta.url), 'utf8'));
  const own = fixture.map((f, i) => album(i + 1, f.title, { author: f.artist, url: f.url, songs: songs(...f.songs) }));
  const hidden = ask(own);
  equal('nine copies are hidden, each on Wavlake, for one on headstarts.uk', [hidden.size, [...hidden].every(([w, s]) => isWavlakeUrl(own[w - 1].row.url) && own[s - 1].row.url.startsWith('https://headstarts.uk/'))], [9, true]);
  equal('26 albums are left', listed(own).length, 26);
}

// ── The facts of a feed, and their saved copy ────────────────────────────────
{
  const facts = copyFacts(album(S, 'Tape Up').feed, NOW);
  equal('facts survive the store', parseCopyFacts(JSON.parse(JSON.stringify({ a: facts })), NOW), { a: facts });
  equal('a feed too large to compare has no facts', copyFacts({ channel: OWN, songs: songs(...Array.from({ length: 501 }, (_, i) => `s${i}`)), timeSplits: false }, NOW), null);
  equal('...nor one with very many different value blocks', copyFacts({ channel: OWN, songs: songs(...Array.from({ length: 60 }, (_, i) => `s${i}`)).map((s, i) => ({ ...s, value: block([`a${i}@x.com`, 100]) })), timeSplits: false }, NOW), null);
  equal('...nor one with a payee of any length', copyFacts({ channel: block([`${'a'.repeat(300)}@x.com`, 100]), songs: songs('One'), timeSplits: false }, NOW), null);
  equal('a stored value that is not whole is dropped, and the rest stays', Object.keys(parseCopyFacts({
    good: facts, old: { ...facts, at: NOW - COPY_FACTS_KEEP_MS }, future: { ...facts, at: NOW + 120_000 }, songs: { ...facts, songs: [1] },
    payable: { ...facts, payable: 'yes' }, blocks: { ...facts, blocks: [[{ address: 1 }]] }, none: null,
  }, NOW)), ['good']);
  equal('a store that holds nothing of ours', [parseCopyFacts(null, NOW), parseCopyFacts('x', NOW), parseCopyFacts([facts], NOW)], [{}, {}, {}]);
  const at = (ms) => ({ ...facts, at: ms });
  equal('two copies of the facts: the newer read of each feed wins', keepCopyFacts([{ a: at(NOW - 5), b: at(NOW) }, { a: at(NOW), b: at(NOW - 5) }], NOW), { a: at(NOW), b: at(NOW) });
  const many = Object.fromEntries(Array.from({ length: COPY_FACTS_MAX + 20 }, (_, i) => [`u${i}`, at(NOW - 1000 + i)]));
  const kept = keepCopyFacts([many], NOW);
  equal('the store has a ceiling, and the oldest leave first', [Object.keys(kept).length, 'u0' in kept, `u${COPY_FACTS_MAX + 19}` in kept], [COPY_FACTS_MAX, false, true]);
}

// ── The hand-kept list ───────────────────────────────────────────────────────
{
  equal('13 artists, as in StableKraft', SELF_HOSTED_ARTISTS.length, 13);
  // The one vector here that changes with the code. The list decides whose feed the lists
  // send a listener to, and the review gate sends a change of THIS file to the security
  // reviewer. So a changed name, place or payee must change this line, with its proof.
  const print = createHash('sha256').update(JSON.stringify(SELF_HOSTED_ARTISTS)).digest('hex').slice(0, 16);
  equal('no name, place or payee changed without its proof (and StableKraft\'s list with it)', print, '76393b32bcdc2001');
  const bad = SELF_HOSTED_ARTISTS.filter(({ from, pays }) => {
    const url = new URL(from);
    return url.protocol !== 'https:' || url.href !== from || !from.endsWith('/') || isWavlakeUrl(from)
      || (url.hostname === 'feeds.fountain.fm' && !pays?.length)
      || (url.hostname.endsWith('amazonaws.com') && url.pathname.length < 2)
      || (pays ?? []).some((p) => p !== p.trim().toLowerCase());
  });
  equal('each place is https and ends in a slash, none is Wavlake, and a shared host names who is paid', bad.map((a) => a.artist), []);
}

// ── One rule, and who asks it ────────────────────────────────────────────────
{
  const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
  for (const f of ['app/api/search/route.ts', 'app/api/publisher/route.ts', 'app/api/new-music/route.ts', 'app/api/most-favorited/route.ts']) {
    check(`${f} asks the rule`, /await oneCopyOfEach\(|\.then\(oneCopyOfEach\)/.test(read(f)));
  }
  equal('a direct link, a favorite, a playlist, a boost and a saved song never ask it', [
    'app/api/feed/route.ts', 'app/api/by-guid/route.ts', 'app/api/by-guid/batch/route.ts', 'app/api/episode-by-guid/route.ts', 'app/api/episode-by-guid/batch/route.ts',
    'app/api/playlist/route.ts', 'app/api/value-splits/route.ts', 'app/api/item-value/route.ts', 'app/api/remote-item/route.ts', 'app/api/opml/route.ts',
    'lib/pi.ts', 'lib/pi-batch.ts', 'lib/feed-resolve.ts', 'lib/podcast-meta.ts', 'lib/store.ts',
  ].filter((f) => /oneCopyOfEach|supersededCopies|oneRowPerAlbum/.test(read(f))), []);
}

console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
