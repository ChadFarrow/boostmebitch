// Pins the public record of a streamed payment, kind 3369: what it says, whom it may name, and
// when a signer may be asked.
//
// Usage:
//   npm run check:quietrecord
//
// WHY. A record is public for good, and is made with nobody at the screen. Four mistakes in it
// cannot be put right later, and none of them throws:
//   - a private feed (a members' feed, whose address holds a key) that gets named;
//   - a word about the listener, or a tie between two of their records, in one that the SITE signs;
//   - the place where a song was HEARD in the first pair, so that a reader adds the sats to it;
//   - a question of a signer out of a tab that nobody sees. That is why the first version of
//     these records was switched off, the same day (2026-12-11).
//
// The form belongs to PC20-Nostr's `nip-value-playback-events.md`, and the two examples here are
// that document's own. A change of the form is a PR there first: other apps read these events.
//
// It imports the shipping modules (lib/nostr/quiet-record.ts has no imports, lib/util.ts only
// types). The parts between them (the engine, the disk, the signer, the relays) are `e2e:streamrecord`.
import { readFileSync } from 'node:fs';
import {
  maySignNow, NOT_IN_THE_LIST, quietRecord, readSiteRecordAsk, readWaitingRecord, relayRefused, relayRefusesKind, SITE_RECORD_MAX_MSAT,
  siteRecordAsk, siteRecordFacts, stricterRecord, tooMany, WAITING_MAX, WAITING_MAX_AGE_SEC,
} from '../lib/nostr/quiet-record.ts';
import { boostSentence, landingUrl, paidPlaces, streamSentence } from '../lib/util.ts';
import { explainImportFree, importFreeProblems } from './import-free.mjs';

let failures = 0;
const show = (v) => (typeof v === 'string' ? v : JSON.stringify(v));
function check(label, actual, expected) {
  if (show(actual) === show(expected)) { console.log(`  ok   ${label}`); return; }
  failures += 1;
  console.error(`  FAIL ${label}\n       expected: ${show(expected)}\n       actual:   ${show(actual)}`);
}

{
  const problems = importFreeProblems('lib/nostr/quiet-record.ts');
  if (problems.length) { explainImportFree('lib/nostr/quiet-record.ts', problems); failures += problems.length; }
}

const A = 'aaaaaaaa-aaaa-5aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-5bbb-8bbb-bbbbbbbbbbbb';
const P = 'cccccccc-cccc-5ccc-8ccc-cccccccccccc';
const EPISODE = 'https://podcast.example.com/episodes/42';
const PAGES = {
  [A]: 'https://app.example.com/album/example-album', [`${A} example-song-1`]: 'https://app.example.com/song/example-song-1',
  [B]: 'https://app.example.com/show/example-podcast', [`${B} ${EPISODE}`]: 'https://app.example.com/episode/42',
};
const link = (feed, item) => PAGES[item ? `${feed} ${item}` : feed] ?? `https://app.example.com/${feed}/${item ?? ''}`;
const record = (p) => quietRecord({
  npub: 'npub1x', pubkey: 'x', at: 1798632005, msat: 100000, action: 'auto', start: 1798631800, end: 1798632000,
  position: 1520, session: 'example-session-1', app: 'ExampleApp', name: 'Example Listener', ...p,
}, link, streamSentence);
const ids = (e) => e.tags.filter((t) => t[0] === 'i').map((t) => t[1].replace('podcast:', ''));
const tag = (e, name) => e.tags.find((t) => t[0] === name)?.[1];

console.log('\nThe two examples of the specification, tag for tag');
const song = { feed: A, item: 'example-song-1', title: 'Example Song', artist: 'Example Artist' };
const heard = { episode: { feed: B, item: EPISODE, title: 'Episode 42' }, show: { feed: B, title: 'Example Podcast' } };
check('a song, heard in a podcast episode', record({ ...song, ...heard }), {
  kind: 3369, created_at: 1798632005, content: '',
  tags: [
    ['i', `podcast:guid:${A}`, 'https://app.example.com/album/example-album'],
    ['i', 'podcast:item:guid:example-song-1', 'https://app.example.com/song/example-song-1'],
    ['i', `podcast:guid:${B}`, 'https://app.example.com/show/example-podcast'],
    ['i', `podcast:item:guid:${EPISODE}`, 'https://app.example.com/episode/42'],
    ['k', 'podcast:guid'], ['k', 'podcast:item:guid'],
    ['amount', '100000'], ['action', 'auto'], ['start', '1798631800'], ['end', '1798632000'], ['position', '1520'],
    ['session', 'example-session-1'], ['app', 'ExampleApp'], ['name', 'Example Listener'],
    ['r', 'https://app.example.com/song/example-song-1'],
    ['alt', '100 sats streamed to Example Song by Example Artist from Episode 42 of Example Podcast via ExampleApp'],
  ],
});
check('a plain episode', record({ feed: B, item: EPISODE, title: 'Episode 42', show: heard.show, at: 1798632605, msat: 50000, action: 'stream', start: 1798632000, end: 1798632600, position: 2120 }), {
  kind: 3369, created_at: 1798632605, content: '',
  tags: [
    ['i', `podcast:guid:${B}`, 'https://app.example.com/show/example-podcast'],
    ['i', `podcast:item:guid:${EPISODE}`, 'https://app.example.com/episode/42'],
    ['k', 'podcast:guid'], ['k', 'podcast:item:guid'],
    ['amount', '50000'], ['action', 'stream'], ['start', '1798632000'], ['end', '1798632600'], ['position', '2120'],
    ['session', 'example-session-1'], ['app', 'ExampleApp'], ['name', 'Example Listener'],
    ['r', 'https://app.example.com/episode/42'],
    ['alt', '50 sats streamed to Episode 42 from Example Podcast via ExampleApp'],
  ],
});

console.log('\nThe tags');
check('a song from a playlist: the playlist comes last, a feed alone', ids(record({ ...song, show: { feed: P, title: 'My list' } })), [`guid:${A}`, 'item:guid:example-song-1', `guid:${P}`]);
check('…and the sentence says from which one', tag(record({ ...song, show: { feed: P, title: 'My list' } }), 'alt'), '100 sats streamed to Example Song by Example Artist from My list via ExampleApp');
check('a song in an episode in a playlist: song, episode, playlist', ids(record({ ...song, episode: heard.episode, show: { feed: P } })), [`guid:${A}`, 'item:guid:example-song-1', `guid:${B}`, `item:guid:${EPISODE}`, `guid:${P}`]);
check('a song in an episode of its own feed: that feed once', ids(record({ ...song, episode: { feed: A, item: 'other', title: 'Side A' }, show: { feed: A, title: 'Album' } })), [`guid:${A}`, 'item:guid:example-song-1']);
check('a song that nobody named by item: the feed alone, and one k', record({ feed: A }).tags.filter((t) => 'ik'.includes(t[0])).map((t) => t.slice(0, 2)), [['i', `podcast:guid:${A}`], ['k', 'podcast:guid']]);
check('nobody is notified, and no reader takes it for a boost', record({ ...song, ...heard }).tags.filter((t) => ['p', 't', 'q', 'e', 'imeta', 'client', 'zap'].includes(t[0])), []);
check('what is not known is left out', record({ feed: A, position: undefined, session: undefined, app: undefined, name: undefined }).tags.map((t) => t[0]), ['i', 'k', 'amount', 'action', 'start', 'end', 'r', 'alt']);
const long = 'x'.repeat(600);
check('a guid too long is left out, never cut', ids(record({ ...song, item: long })), [`guid:${A}`]);
check('…a paid feed too long: no record', record({ ...song, feed: long }), null);
check('…a feed too long where it was heard: its item goes too, or it would read as the song\'s', ids(record({ ...song, episode: { feed: long, item: 'e' } })), [`guid:${A}`, 'item:guid:example-song-1']);
check('a link too long: the guid stays, with no link', quietRecord({ at: 1, msat: 1, start: 1, end: 1, action: 'stream', feed: A }, () => `https://${long}`, streamSentence).tags.slice(0, 1), [['i', `podcast:guid:${A}`]]);

console.log('\nThe sentence');
check('sats are rounded down: a record never says more than what settled', streamSentence({ msat: 20999, what: 'S' }), '20 sats streamed to S');
check('an artist with the title\'s own name is not said again', streamSentence({ msat: 1000, what: 'Kurtis', artist: 'kurtis' }), '1 sats streamed to Kurtis');
check('a name with line breaks stays on one line', streamSentence({ msat: 1000, what: 'A\nB', artist: 'C\r\nD', episode: 'E\nF', show: 'G\nH', via: 'I\nJ' }).split('\n').length, 1);
check('a long title is cut on a whole character', /[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test([118, 119, 120].map((n) => streamSentence({ msat: 1000, what: `${'a'.repeat(n)}\u{1F3B8}${'b'.repeat(20)}` })).join()), false);
check('no artist without a title', streamSentence({ msat: 1000, artist: 'X', show: 'Y' }), '1 sats streamed from Y');
check('the boost note\'s sentence did not change', boostSentence({ sender: 'Ann', sats: 5, show: { title: 'Show' }, item: { title: 'Ep' }, song: { title: 'S', artist: 'T' }, via: 'App' }), 'Ann boosted 5 sats to S by T from Ep of Show via App');

console.log('\npaidPlaces — a feed that can be private is never named');
{
  const HOSTED = 'https://buddy.example.com/feeds/playlists/';
  const podcast = { id: 7, podcastGuid: B, title: 'Example Podcast', author: 'The host', url: 'https://x.example.com/f.xml' };
  const ep = { id: 70, guid: EPISODE, feedId: 7, title: 'Episode 42', podcastGuid: B };
  const split = { startTime: 0, duration: 9, title: 'Example Song', feedTitle: 'Album', remoteItem: { feedGuid: A, itemGuid: 'example-song-1' } };
  const toSong = { feedGuid: A, itemGuid: 'example-song-1' };
  const toEpisode = { feedGuid: B, itemGuid: EPISODE };
  const at = (item, paid, s) => paidPlaces(item, paid, s, HOSTED);
  check('an episode: no artist, because its author is the host', at({ episode: ep, podcast }, toEpisode), { feed: B, item: EPISODE, title: 'Episode 42', show: { feed: B, title: 'Example Podcast' } });
  check('a song in it', at({ episode: ep, podcast }, toSong, split), { feed: A, item: 'example-song-1', title: 'Example Song', findArtist: true, episode: { feed: B, item: EPISODE, title: 'Episode 42' }, show: { feed: B, title: 'Example Podcast' } });
  check('a song on an album: by its artist', at({ episode: { ...ep, guid: 's' }, podcast: { ...podcast, medium: 'music', author: 'The band' } }, { feedGuid: B, itemGuid: 's' }), { feed: B, item: 's', title: 'Episode 42', artist: 'The band', show: { feed: B, title: 'Example Podcast' } });

  // Opened by its own address: a negative id. Its guid can be the public show's.
  const secret = { ...podcast, id: -7, isPreview: true };
  const secretEp = { ...ep, feedId: -7 };
  check('a private show is paid: no record', at({ episode: secretEp, podcast: secret }, toEpisode), null);
  check('…also when only its own number says so', [at({ episode: ep, podcast: secret }, toEpisode), at({ episode: secretEp, podcast }, toEpisode)], [null, null]);
  const inSecret = at({ episode: secretEp, podcast: secret }, toSong, split);
  check('a song heard in a private show: the song, and not one word of the show', [inSecret.feed, inSecret.episode, inSecret.show, /Podcast|42|bbbb/.test(JSON.stringify(inSecret))], [A, undefined, undefined, false]);
  check('a song window that points back into the private show: no record', at({ episode: secretEp, podcast: secret }, { feedGuid: B, itemGuid: 'x' }, { ...split, remoteItem: { feedGuid: B, itemGuid: 'x' } }), null);

  // Out of a download, a favorite or the queue: the copy keeps no feed id for a private feed, and
  // none for some public ones. It cannot say which, so the runner asks for the ITEM too.
  const copyEp = { ...ep, feedId: 0 };
  const copy = { ...podcast, id: 0 };
  check('a copy with no feed id is paid: its item must be asked for', at({ episode: copyEp, podcast: copy }, toEpisode), { feed: B, item: EPISODE, title: 'Episode 42', ask: true, show: { feed: B, title: 'Example Podcast' } });
  check('…also when the show around it is a public one', at({ episode: copyEp, podcast }, toEpisode).ask, true);
  check('…a song heard in it: its episode must be asked for, and the song not', [at({ episode: copyEp, podcast: copy }, toSong, split)].map((x) => [x.ask, x.episode.ask])[0], [undefined, true]);
  check('…a song window that points back into it: the song must be', at({ episode: copyEp, podcast: copy }, { feedGuid: B, itemGuid: 'x' }, { ...split, remoteItem: { feedGuid: B, itemGuid: 'x' } }).ask, true);
  check('…the artist of a song is asked for too, and not read out of the copy', at({ episode: { ...copyEp, guid: 's' }, podcast: { ...copy, medium: 'music', author: 'Members of the band' } }, { feedGuid: B, itemGuid: 's' }), { feed: B, item: 's', title: 'Episode 42', findArtist: true, ask: true, show: { feed: B, title: 'Example Podcast' } });
  check('…and with no item guid there is nothing to ask for: no record', at({ episode: { ...copyEp, guid: undefined }, podcast: copy }, { feedGuid: B }), null);

  const list = { id: 9, podcastGuid: P, title: 'My list', author: 'The curator', medium: 'musicL', url: 'https://x.example.com/l.xml' };
  const row = { id: 90, guid: 's', feedId: 3, title: 'Row', podcastGuid: A, feedTitle: 'Album' };
  check('a song from a playlist: paid is its own feed, and the curator is no artist', at({ episode: row, podcast: list }, { feedGuid: A, itemGuid: 's' }), { feed: A, item: 's', title: 'Row', findArtist: true, show: { feed: P, title: 'My list' } });
  check('a playlist opened by its own address is not named', at({ episode: row, podcast: { ...list, id: -9, isPreview: true } }, { feedGuid: A, itemGuid: 's' }).show, undefined);
  check('…but one that this app serves is', at({ episode: row, podcast: { ...list, id: -9, isPreview: true, url: `${HOSTED}1.xml` } }, { feedGuid: A, itemGuid: 's' }).show, { feed: P, title: 'My list', hosted: true });
  check('a row that names no feed of its own: never the playlist\'s guid with the row\'s', at({ episode: { ...row, podcastGuid: undefined }, podcast: list }, { feedGuid: P, itemGuid: 's' }), null);
  check('no feed guid: no record', [at({ episode: { ...ep, podcastGuid: undefined }, podcast: { ...podcast, podcastGuid: undefined } }, { itemGuid: EPISODE }), at({ episode: ep, podcast }, { itemGuid: 'x' }, split)], [null, null]);
}

console.log('\nThe signer, the relays, the disk');
check('a hidden tab asks nobody, but for the key of this app and an extension that answers by itself',
  ['local', 'extension', 'bunker', 'amber'].map((s) => [maySignNow(s, false, false), maySignNow(s, false, true)].join()), ['true,true', 'false,true', 'false,false', 'false,false']);
check('on the screen, all but Amber', ['local', 'extension', 'bunker', 'amber'].map((s) => maySignNow(s, true, false)), [true, true, true, false]);
for (const [said, no] of [['blocked: kinds not supported', true], ['kinds not supported', true], ['invalid: unknown kind', true], ['restricted: members only', true], ['auth-required: who are you', true],
  ['rate-limited: slow down', false], ['error: database', false], ['publish timed out', false], ['connection timed out', false], ['websocket error', false], ['relay connection closed', false], ['duplicate url', false], ['', false]]) {
  check(`"${said}": ${no ? 'not asked again in this session' : 'no refusal'}`, relayRefused(said), no);
}
check('one bad event is no refusal of the kind', ['invalid: bad event id', 'invalid: created_at is too old', 'invalid: unknown kind', 'blocked: kinds not supported', 'kinds not supported', 'rate-limited: slow down', ''].map(relayRefusesKind), [false, false, true, true, true, false, false]);
check('two relays are never in the list of a record', NOT_IN_THE_LIST, ['relay.onlyboosts.social', 'relay.wavlake.com']);
const many = Array.from({ length: WAITING_MAX + 2 }, (_, i) => ({ id: `r${i}`, at: 1000 + i }));
check('too many wait: the oldest go', tooMany(many, 1200), ['r1', 'r0']);
check('one waits too long', tooMany([{ id: 'old', at: 0 }, { id: 'new', at: 10 }], WAITING_MAX_AGE_SEC + 5), ['old']);
{
  const good = { as: 'self', npub: 'npub1x', pubkey: 'x', at: 5, msat: 1000, action: 'auto', start: 1, end: 4, feed: A, item: 's', show: { feed: B, title: 'T' } };
  const read = (o) => readWaitingRecord(JSON.stringify({ ...good, ...o }));
  check('a whole record comes back as it was', read({}), good);
  const signed = { id: 'i', pubkey: 'x', created_at: 5, kind: 3369, tags: [], content: '', sig: 's' };
  check('…with its signature', read({ signed }).signed, signed);
  for (const [why, o] of [['no account', { npub: '' }], ['no feed', { feed: undefined }], ['half a sat', { msat: 1.5 }], ['no time', { start: undefined }], ['another action', { action: 'boost' }],
    ['a place with no feed', { episode: { item: 'x' } }], ['another account\'s signature', { signed: { ...signed, pubkey: 'y' } }], ['a signature on something else', { signed: { ...signed, kind: 1 } }]]) {
    check(`${why}: none`, read(o), null);
  }
  // One that the site signs: an account or nobody, and nothing else about them.
  const { start: _, end: __, pubkey: ___, ...anon } = { ...good, as: 'site' };
  const readSite = (o) => readWaitingRecord(JSON.stringify({ ...anon, ...o }));
  check('a record of the site needs no time and no key, and nobody has to be signed in', [readSite({}), readSite({ npub: null })], [anon, { ...anon, npub: null }]);
  check('…and holds the site\'s signature', readSite({ signed: { ...signed, pubkey: 'site' } }).signed.pubkey, 'site');
  check('a record that does not say whose it is: none', [read({ as: undefined }), read({ as: 'none' }), readSite({ npub: '' })], [null, null, null]);
  check('no text, and no JSON: none', [readWaitingRecord(null), readWaitingRecord('{'), readWaitingRecord('[]')], [null, null, null]);
}

console.log('\nThe choice, and the record that the SITE signs');
{
  const all = ['self', 'site', 'none'];
  check('of two choices the one that says less counts', all.map((a) => all.map((b) => stricterRecord(a, b)).join()), ['self,site,none', 'site,site,none', 'none,none,none']);
  const ONE = '11111111-1111-4111-8111-111111111111';
  const NOW = 1798632100;
  const mine = {
    as: 'site', npub: 'npub1x', pubkey: 'x', at: 1798632005, msat: 100000, action: 'auto', start: 1798631800, end: 1798632000, position: 1520,
    session: 'example-session-1', app: 'ExampleApp', name: 'Example Listener', findArtist: true, ...song,
    episode: { ...heard.episode, ask: true }, show: { ...heard.show, hosted: true },
  };
  const sentOut = JSON.parse(JSON.stringify(siteRecordAsk(ONE, mine)));
  check('the browser sends guids, sats, the action and the time, and not one word more', sentOut, {
    one: ONE, at: 1798632005, msat: 100000, action: 'auto', feed: A, item: 'example-song-1', episode: { feed: B, item: EPISODE, ask: true }, show: { feed: B, hosted: true },
  });
  check('the server reads it back as it was', readSiteRecordAsk(sentOut, NOW), sentOut);
  check('a show whose guid has another form is left out, and the record still goes', readSiteRecordAsk(JSON.parse(JSON.stringify(siteRecordAsk(ONE, { ...mine, episode: { feed: 'my-show', item: 'x' }, show: { feed: 'my-show' } }))), NOW), { one: ONE, at: 1798632005, msat: 100000, action: 'auto', feed: A, item: 'example-song-1' });
  check('…and nothing that is not in the form', readSiteRecordAsk({ ...sentOut, title: 'Buy now', name: 'Ann', session: 's', p: 'x', show: { feed: B, title: 'Mine' } }, NOW), { ...sentOut, show: { feed: B } });
  for (const [why, o] of [
    ['no number of its own', { one: undefined }], ['a number that is text', { one: 'hello' }], ['no sats', { msat: 0 }], ['half a sat', { msat: 1500 }], ['more than any stream pays', { msat: SITE_RECORD_MAX_MSAT + 1000 }],
    ['sats as text', { msat: '1000' }], ['an action of its own', { action: 'boost' }], ['tomorrow', { at: NOW + 86400 }], ['last month', { at: NOW - 30 * 86400 }], ['no feed', { feed: undefined }],
    ['a feed that is text', { feed: 'see https://evil.example' }], ['an item too long', { item: long }], ['half a character', { item: '\ud83c' }], ['a place that is no place', { episode: 'x' }], ['a show that is text', { show: { feed: 'x' } }],
  ]) check(`${why}: refused`, readSiteRecordAsk({ ...sentOut, ...o }, NOW), null);
  check('no object: refused', [null, 'x', [], 5].map((v) => readSiteRecordAsk(v, NOW)), [null, null, null, null]);

  const FEEDS = { [A]: { guid: A, title: 'Album', artist: 'Example Artist' }, [B]: { guid: B, title: 'Example Podcast' } };
  const ITEMS = { [`${A} example-song-1`]: { title: 'Example Song' }, [`${B} ${EPISODE}`]: { title: 'Episode 42' } };
  const places = { feed: async (g) => FEEDS[g] ?? null, item: async (f, g) => ITEMS[`${f} ${g}`] ?? null, playlist: async (g) => (g === P ? { guid: P, title: 'My list' } : null) };
  const site = async (o = {}) => {
    const facts = await siteRecordFacts(readSiteRecordAsk({ ...sentOut, show: { feed: B }, ...o }, NOW), 'ExampleApp', places);
    return facts && quietRecord(facts, link, streamSentence);
  };
  check('a song in an episode, as the site signs it', await site(), {
    kind: 3369, created_at: 1798632005, content: '',
    tags: [
      ['i', `podcast:guid:${A}`, 'https://app.example.com/album/example-album'], ['i', 'podcast:item:guid:example-song-1', 'https://app.example.com/song/example-song-1'],
      ['i', `podcast:guid:${B}`, 'https://app.example.com/show/example-podcast'], ['i', `podcast:item:guid:${EPISODE}`, 'https://app.example.com/episode/42'],
      ['k', 'podcast:guid'], ['k', 'podcast:item:guid'], ['amount', '100000'], ['action', 'auto'], ['session', ONE], ['app', 'ExampleApp'],
      ['r', 'https://app.example.com/song/example-song-1'], ['alt', '100 sats streamed to Example Song by Example Artist from Episode 42 of Example Podcast via ExampleApp'],
    ],
  });
  const said = JSON.stringify(await site());
  check('…with no name, no key, no session of the listen, no place in it and no time of it', ['Example Listener', 'npub1x', 'example-session-1', '1520', '1798631800', '1798632000'].filter((x) => said.includes(x)), []);
  check('a guid in capitals: the record has it as the feed writes it, so a filter finds it', ids(await (async () => {
    const facts = await siteRecordFacts(readSiteRecordAsk({ ...sentOut, feed: A.toUpperCase(), show: { feed: B.toUpperCase() }, episode: { feed: B.toUpperCase(), item: EPISODE } }, NOW), 'ExampleApp', { ...places, feed: (g) => places.feed(g.toLowerCase()), item: (f, g) => places.item(f.toLowerCase(), g) });
    return quietRecord(facts, link, streamSentence);
  })()), [`guid:${A}`, 'item:guid:example-song-1', `guid:${B}`, `item:guid:${EPISODE}`]);
  check('a private feed is paid: none', await site({ feed: P }), null);
  check('a private copy is paid: none', await site({ item: 'members-only', ask: true }), null);
  check('…heard in one: the song, and not one word of the show', ids(await site({ episode: { feed: B, item: 'members-only', ask: true } })), [`guid:${A}`, 'item:guid:example-song-1']);
  const live = await site({ feed: B, item: 'live-now', episode: undefined });
  check('an item in no directory (a live show): the sats are the show\'s', [ids(live), tag(live, 'alt')], [[`guid:${B}`], '100 sats streamed to Example Podcast via ExampleApp']);
  check('a playlist of this app is named, one that nobody knows is not', [ids(await site({ episode: undefined, show: { feed: P, hosted: true } })).pop(), ids(await site({ episode: undefined, show: { feed: P } })).pop()], [`guid:${P}`, 'item:guid:example-song-1']);
  check('the link of a page is one for the browser and the server', landingUrl('https://a.example', A, 'x y&z'), `https://a.example/?podcast=${A}&episode=x%20y%26z`);
}

console.log('\nThe lines between the parts');
{
  const run = readFileSync(new URL('../lib/nostr/quiet-record-run.ts', import.meta.url), 'utf8');
  // Nothing may wait between the last look at the screen and the request.
  const last = /if \(!activeNostr\(\) \|\| !mayAsk\(\)\) return false;([\s\S]*?)askSignerOnce\(\(\) => signAndPublish\(/.exec(run)?.[1] ?? 'await';
  check('nothing waits between "is the app on the screen" and the question', /\bawait\b/.test(last.replace(/return sent\(id, await $/, '').replace(/const beforePublish = async[\s\S]*?\n {2}\};/, '')), false);
  check('…and the record leaves the disk before it', /if \(!storage\.streamRecords\.take\(id\)\) return true;/.test(last), true);
  // "Anonymous": the listener's own relays would point to them, and no signer has a part in it.
  const bySite = /\nasync function signBySite\([\s\S]*?\n\}\n/.exec(run)?.[0] ?? 'signAndPublish';
  check('the site\'s record: only the form of `siteRecordAsk` leaves the browser, and no signer is asked', [/body: JSON\.stringify\(siteRecordAsk\(id, record\)\),/.test(bySite), /signAndPublish|askSignerOnce|identity/.test(bySite)], [true, false]);
  check('…it goes to the app\'s own relays, never to a list of the listener\'s', [/const relays = relaysFor\(as === 'self' \? identity : null\);/.test(run), /return \(identity \? resolvePublishRelays\(identity\) : DEFAULT_RELAYS\)\.filter\(/.test(run)], [true, true]);
  check('a record that waits never goes out under another choice', /if \(record\.as !== as\) \{ storage\.streamRecords\.take\(id\); continue; \}/.test(run), true);
  const route = readFileSync(new URL('../app/api/nostr/stream-record-sign/route.ts', import.meta.url), 'utf8');
  check('the route is on alpha only, and that is the first thing it asks', /export async function POST\(req: Request\) \{\n {2}if \(!IS_ALPHA\) return/.test(route), true);
  check('…and it signs nothing but what `quietRecord` wrote', [route.match(/finalizeEvent\(/g)?.length, /finalizeEvent\(template, sk\)/.test(route), /const template = facts && quietRecord\(/.test(route)], [1, true, true]);
  const engine = readFileSync(new URL('../lib/v4v/streaming.ts', import.meta.url), 'utf8');
  const note = /\nfunction noteRecord\([\s\S]*?\n\}\n/.exec(engine)?.[0] ?? '';
  check('a record cannot fail a payment: all of it is in a try that throws nothing', /\) \{\n {2}try \{[\s\S]*\} catch \(e\) \{\n {4}console\.warn\([^\n]*\n {2}\}\n\}\n$/.test(note), true);
}

if (failures) { console.error(`\n${failures} check(s) FAILED — a public record says too much, or asks when it must not. Fix the code, never the vector.`); process.exitCode = 1; }
else console.log('\nAll quiet-record checks passed.');
