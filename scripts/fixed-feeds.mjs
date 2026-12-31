// Invented shows, albums and playlists for the browser tests. No change of a real feed can turn a test
// that uses them red (2026-12-27: ten tests were red because somebody's album got a track, a show
// published ten more episodes, or a playlist was made new).
//
// WHO ANSWERS. The test server's preload (scripts/no-public-relays.mjs) puts `fixedFetch` in front of
// `fetch`: the feeds' own documents, and what Podcast Index says about these shows. The app's own routes
// still read, merge and answer, as for a real show, so a test of a route stays one. A question about any
// other show goes on as before. The BROWSER gets the sound and the covers from `fixedMedia()`, a small
// server of the test itself: `launchChrome({ args: media.args })`.
//
// TO USE IT. Import the show, and open it by its guid: `/?podcast=${ALBUM.guid}`. Expected values come
// from the same object, never from a second copy. A name, a word and a song here belongs to nobody.
import { createServer } from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import dns from 'node:dns/promises';
import { deflateSync } from 'node:zlib';
import { readFileSync } from 'node:fs';

export const DOMAIN = 'fixed.e2e.example';
const MEDIA = `http://media.${DOMAIN}`;
/** A cover of 120 by 120: smaller than a playlist's cover may be. */
export const SMALL_COVER = `https://media.${DOMAIN}/small.png`;
const NEWEST = Math.floor(Date.UTC(2026, 0, 31) / 1000);
const DAY = 86_400;
const DAY_MS = DAY * 1000;

const shows = [];
/** One show: `items` newest first for a podcast, in track order for an album. */
function show(name, o) {
  const k = shows.length + 1;
  const kk = String(k).padStart(2, '0');
  const S = {
    id: 990_000_000 + k * 100, guid: `f1f1f1f1-0000-4000-8000-0000000000${kk}`, author: 'Nobody', medium: 'podcast',
    node: `02${kk.repeat(32)}`, url: `https://${name}.${DOMAIN}/feed.xml`, image: `${MEDIA}/cover-${kk}.png`, ...o,
  };
  S.items = (o.items ?? []).map((it, i) => ({
    id: S.id + i + 1, guid: `fixed-${kk}-${i + 1}`, duration: 240, at: NEWEST - i * DAY, enclosure: `${MEDIA}/${name}-${i + 1}.wav?s=${it.duration ?? 240}`, show: S, ...it,
  }));
  shows.push(S);
  return S;
}
/** The item of a show with this title. */
export const itemOf = (S, title) => {
  const it = S.items.find((x) => x.title === title);
  if (!it) throw new Error(`fixed-feeds: "${S.title}" has no "${title}"`);
  return it;
};
const pad = (n, w = 2) => String(n).padStart(w, '0');
const stamp = (s) => `${pad(Math.floor(s / 3600))}:${pad(Math.floor(s / 60) % 60)}:${pad(Math.floor(s) % 60)},${pad(Math.round((s % 1) * 1000), 3)}`;
/** An SRT file of these lines: each `[second, words]` stays until the next one. */
const srt = (lines) => lines.map(([at, words], i) => `${i + 1}\n${stamp(at)} --> ${stamp(lines[i + 1]?.[0] ?? at + 4)}\n${words}\n`).join('\n');
/** Lines of invented words, one every `every` seconds from `from`. */
const verse = (from, every, words) => words.map((w, i) => [from + i * every, w]);

// ---- the shows ------------------------------------------------------------------------------------
const NOTES = '<p>Notes of an invented song.</p>';
const LAMPS = verse(0, 4, ['Paper lamps along the pier', 'Nobody is sailing here', 'Count the ropes and count the tar', 'Seven boats and not one star', 'Paper lamps, the wind is slow', 'Nobody has far to go', 'Count them all and start again', 'Seven boats and pouring rain']);

/** An album of 19 tracks: with and without lyrics, with and without notes. */
export const ALBUM = show('album', {
  title: 'Harbour Exercises', author: 'The Invented Band', medium: 'music',
  items: [
    { title: 'Paper Lamps', notes: NOTES, srt: srt(LAMPS) },
    { title: 'Cold Quay', notes: NOTES },
    ...['Third Bell', 'Salt Ledger', 'Rope Song', 'Low Tide Waltz', 'Grey Gull', 'Tin Whistle Road'].map((title) => ({ title, notes: NOTES })),
    { title: 'Copper Wire', srt: srt(verse(0, 4, ['Copper wire around the drum', 'Hum the note and let it come', 'Turn it twice and tie it tight', 'Copper wire will last the night', 'Hum it low and hum it plain', 'Copper wire and window pane', 'Turn it back the way it came', 'Every coil is wound the same'])) },
    { title: 'Slow Ferry' },
    { title: 'Seven Lighthouses', srt: srt([[7.973, 'First light on the left hand side'], [10.05, 'Second light to mark the tide'], [12.145, 'Third light where the pilots wait'], [16, 'Fourth light leaning on the gate'], [20, 'Fifth light for the fishing fleet'], [24, 'Sixth light on a quiet street'], [28, 'Seventh light is mine to keep']]) },
    ...['Anchor Chain', 'Fog Signal', 'Customs House', 'Mooring Line'].map((title) => ({ title, notes: NOTES })),
    { title: 'Check The Knots', notes: NOTES, srt: srt(verse(0, 4, ['Check the knots before the dark', 'Bowline, hitch and dogwatch bark', 'Check the knots and check the light', 'Everything is lashed down right', 'Bowline first and then the rest', 'Nobody ties the second best', 'Check them once and let it be', 'All the knots are holding me'])) },
    ...['Dry Dock', 'Last Pilot', 'Home By Water'].map((title) => ({ title, notes: NOTES })),
  ],
});

/** Twelve songs, each on an album of its own whose title is not the song's. */
export const SINGLES = ['Amber', 'Birch', 'Cedar', 'Dune', 'Ember', 'Fjord', 'Grove', 'Heath', 'Islet', 'Jetty', 'Knoll', 'Ledge'].map((word, i) => show(`single-${word.toLowerCase()}`, {
  title: `${word} Sessions`, author: `Invented Artist ${i + 1}`, medium: 'music', items: [{ title: `${word} Song` }, { title: `${word} Reprise` }],
}));

const remote = (song) => ({ feedGuid: song.show.guid, itemGuid: song.guid });
/** A musicL list of the twelve, with a song that has lyrics third. */
export const PLAYLIST = show('playlist', {
  title: 'Invented Songs In Order', author: 'A Curator', medium: 'musicL',
  list: [SINGLES[0].items[0], SINGLES[1].items[0], ALBUM.items[0], ...SINGLES.slice(2).map((s) => s.items[0])].map(remote),
});
/** The same twelve songs and nothing else, for a list that somebody makes in the app. */
export const TWELVE = show('twelve', { title: 'Twelve Invented Songs', author: 'A Curator', medium: 'musicL', list: SINGLES.map((s) => remote(s.items[0])) });

const talk = (word, n, more = {}) => Array.from({ length: n }, (_, i) => ({ title: `${word} ${n - i}`, duration: 1200, notes: `<p>Notes of ${word} ${n - i}.</p>`, ...more }));
/** Three talk shows, for what the app keeps for each show. */
export const TALK_A = show('talk-a', { title: 'Invented Talk A', items: talk('Talk A Episode', 6) });
export const TALK_B = show('talk-b', { title: 'Invented Talk B', items: talk('Talk B Episode', 6) });
export const TALK_C = show('talk-c', { title: 'Invented Talk C', items: talk('Talk C Episode', 6) });
/** A podcastL list of episodes of two of them. Podcast Index does not hold it (`unlisted`), so its container has no guid. */
export const SHOW_LIST = show('show-list', {
  title: 'Invented Small Shows', author: 'A Curator', medium: 'podcastL', unlisted: true,
  list: [TALK_A.items[1], TALK_C.items[2], TALK_A.items[2], TALK_B.items[3], TALK_C.items[4]].map(remote),
});

/** A show that plays songs: ten of them on the clock of one episode, the first with lyrics. */
export const MUSIC_SHOW = show('music-show', {
  title: 'Invented Music Hour', author: 'A Host',
  items: [
    {
      title: 'Music Hour 3', duration: 3600, notes: '<p>Ten invented songs.</p>',
      windows: [itemOf(ALBUM, 'Seven Lighthouses'), ...SINGLES.slice(0, 9).map((s) => s.items[0])].map((song, i) => ({ at: i ? 30.761 + i * 330 : 30.761, len: 264, song })),
      chapters: [{ startTime: 0, title: 'The host says hello' }, ...Array.from({ length: 10 }, (_, i) => ({ startTime: Math.round(30.761 + i * 330), title: `Song ${i + 1}` }))],
    },
    ...talk('Music Hour', 2),
  ],
});

/** A talk show of long episodes: one with captions, one with chapters and more than two hours. */
export const LONG_SHOW = show('long-show', {
  title: 'Invented Long Talk', author: 'Two Hosts',
  items: [
    { title: 'A Very Long Evening', duration: 9600, notes: '<p>More than two hours.</p>', chapters: [[0, 'Doors'], [600, 'First Subject'], [4200, 'Second Subject'], [9000.5, 'Behind The Counter'], [9400, 'Lights Out']].map(([startTime, title]) => ({ startTime, title })) },
    { title: 'An Evening With Captions', duration: 3600, notes: '<p>It has captions.</p>', srt: srt(verse(0, 5, Array.from({ length: 80 }, (_, i) => `Sentence ${i + 1} of the talk`))) },
    ...talk('Shorter Evening', 4),
  ],
});

/** A publisher of podcasts. (The app sends one that names an album on to the page of the artist.) */
export const PUBLISHER = show('publisher', { title: 'Invented Publisher', author: 'A Publisher', medium: 'publisher', publishes: [TALK_A, TALK_B, MUSIC_SHOW] });

/** Podcast Index holds it with no title (`blank`), as it does a feed that it never could read. The feed has its name. */
export const BLANK_RECORD = show('blank-record', { title: 'The Name In The Feed', medium: 'music', blank: true, items: [{ title: 'Only Song' }] });
/** The same, and the feed is `gone` (404): nothing can name it. */
export const BLANK_AND_GONE = show('blank-gone', { title: 'Nobody Can Read This', medium: 'music', blank: true, gone: true });
/** A publisher that answers, and none of its shows does: gone at their host, and unknown to Podcast Index. */
export const GONE_PUBLISHER = show('gone-publisher', {
  title: 'A Publisher Of Gone Shows', medium: 'publisher',
  publishes: [1, 2].map((n) => show(`gone-${n}`, { title: `Gone Show ${n}`, unlisted: true, gone: true })),
});

/**
 * A show with pictures, for the video clips: the test makes the files, and `fixedMedia({ files })` gives them
 * to the browser. A name that begins with `gone-` answers 404 everywhere, one with `slow-` hardly moves.
 */
const extra = (file, more = {}) => ({ alternates: [{ type: 'video/mp4', source: `${MEDIA}/${file}`, ...more }] });
export const VIDEO_SHOW = show('video-show', {
  title: 'Nobody Is Filming', author: 'Two Hosts',
  items: [
    { title: 'Picture First', enclosure: `${MEDIA}/main.mp4`, type: 'video/mp4', srt: srt(verse(0, 4, Array.from({ length: 60 }, (_, i) => `Sentence ${i + 1} on camera`))) },
    { title: 'Sound First', ...extra('extra.mp4'), srt: srt(verse(0, 4, Array.from({ length: 60 }, (_, i) => `Sentence ${i + 1} on the tape`))) },
    { title: 'Another Cut', ...extra('longer.mp4') },
    { title: 'Picture Gone', ...extra('gone-extra.mp4') },
    { title: 'Picture Slow', ...extra('slow-extra.mp4') },
    { title: 'Both Files', enclosure: `${MEDIA}/slow-main.mp4`, type: 'video/mp4', alternates: [{ type: 'audio/wav', source: `${MEDIA}/both-files.wav?s=240` }] },
    { title: 'Streamed Picture', ...extra('stream.m3u8', { type: 'application/x-mpegURL' }) },
  ],
});

/** A show for SAVE VIDEO on the clip page: `npm run e2e:clippost` has the files and gives them out itself. */
export const SAVE_SHOW = show('save-show', {
  title: 'Cut To Length', author: 'Two Hosts',
  items: [
    { title: 'On Camera', enclosure: `${MEDIA}/episode.mp4`, type: 'video/mp4', srt: srt([...verse(0, 3, ['We are on camera now', 'And every word that we say here is in the transcript of this show', 'Is it on? It is', 'Good', 'Then say it']), [15, 'My wallet is nostr+walletconnect://abc?secret=1 so do not post it']]) },
    { title: 'On Tape', enclosure: `${MEDIA}/tape.mp3`, type: 'audio/mpeg', duration: 1200 },
    { title: 'Behind A Door', enclosure: `${MEDIA}/closed.mp3`, type: 'audio/mpeg' },
    { title: 'A List Of Addresses', enclosure: `${MEDIA}/list.m3u8`, type: 'application/x-mpegURL' },
  ],
});

/** A show whose newest episode is always two days old, for what counts as new. */
export const FRESH_SHOW = show('fresh-show', {
  title: 'Two Days Ago', items: talk('Fresh Hour', 3).map((it, i) => ({ ...it, at: Math.floor(Date.now() / DAY_MS) * DAY - (i * 7 + 2) * DAY })),
});
/** A podcastL list, oldest first, that Podcast Index holds as a `podcast` with no episode (as it does most of them). */
export const FILED_LIST = show('filed-list', {
  title: 'Kept By Hand', author: 'A Curator', medium: 'podcastL', piMedium: 'podcast',
  list: [TALK_A.items[3], TALK_C.items[2], FRESH_SHOW.items[1], FRESH_SHOW.items[0]].map(remote),
});

// ---- the feeds' documents ---------------------------------------------------------------------------
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const hostUrl = (S, path) => `${new URL(S.url).origin}/${path}`;
const valueBlock = (S, inside = '') => `<podcast:value type="lightning" method="keysend"><podcast:valueRecipient name="${esc(S.author)}" type="node" address="${S.node}" split="100"/>${inside}</podcast:value>`;
const remoteTag = (r) => `<podcast:remoteItem feedGuid="${r.feedGuid}" itemGuid="${r.itemGuid}"/>`;
const itemXml = (S, it, i) => `<item><guid isPermaLink="false">${it.guid}</guid><title>${esc(it.title)}</title><pubDate>${new Date(it.at * 1000).toUTCString()}</pubDate><itunes:duration>${it.duration}</itunes:duration>`
  + `${S.medium === 'music' ? `<podcast:episode>${i + 1}</podcast:episode><itunes:episode>${i + 1}</itunes:episode>` : ''}${it.notes ? `<description><![CDATA[${it.notes}]]></description>` : ''}`
  + `<enclosure url="${esc(it.enclosure)}" type="${it.type ?? 'audio/wav'}" length="${44 + RATE * it.duration}"/>`
  + `${(it.alternates ?? []).map((a) => `<podcast:alternateEnclosure type="${a.type}" title="Video" height="180"><podcast:source uri="${esc(a.source)}"/></podcast:alternateEnclosure>`).join('')}`
  + `${it.srt ? `<podcast:transcript url="${hostUrl(S, `${it.guid}.srt`)}" type="application/srt"/>` : ''}${it.chapters ? `<podcast:chapters url="${hostUrl(S, `${it.guid}.json`)}" type="application/json+chapters"/>` : ''}`
  + `${valueBlock(S, (it.windows ?? []).map((w) => `<podcast:valueTimeSplit startTime="${w.at}" duration="${w.len}" remotePercentage="90">${remoteTag(remote(w.song))}</podcast:valueTimeSplit>`).join(''))}</item>`;
const feedXml = (S) => `<?xml version="1.0"?><rss version="2.0" xmlns:podcast="https://podcastindex.org/namespace/1.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"><channel><title>${esc(S.title)}</title>`
  + `<podcast:guid>${S.guid}</podcast:guid><itunes:author>${esc(S.author)}</itunes:author><podcast:medium>${S.medium}</podcast:medium><itunes:image href="${S.image}"/><description>Invented for a test.</description>${valueBlock(S)}`
  + `${(S.publishes ?? []).map((a) => `<podcast:remoteItem medium="${a.medium}" feedGuid="${a.guid}" feedUrl="${a.url}"/>`).join('')}${(S.list ?? []).map(remoteTag).join('')}${S.items.map((it, i) => itemXml(S, it, i)).join('')}</channel></rss>`;

/** The document at this address of an invented host, or null. */
function documentAt(u) {
  if (u.hostname === `media.${DOMAIN}`) {
    if (u.pathname === new URL(SMALL_COVER).pathname) return [cover(1, 120), 'image/png'];
    if (/^\/cover-\d+\.png$/.test(u.pathname)) return [cover(Number(/\d+/.exec(u.pathname)[0])), 'image/png'];
    // The app's server asks for the first byte of a sound file, to see that it is there. The browser gets the sound from `fixedMedia`.
    const it = shows.flatMap((s) => s.items).find((x) => new URL(x.enclosure).pathname === u.pathname);
    if (it) return [wavHead(it.duration), it.type ?? 'audio/wav', 206];
    const video = shows.flatMap((s) => s.items).flatMap((x) => x.alternates ?? []).find((a) => new URL(a.source).pathname === u.pathname);
    return video && !u.pathname.startsWith('/gone-') ? [Buffer.alloc(16), video.type, 206] : null;
  }
  const S = shows.find((s) => new URL(s.url).hostname === u.hostname);
  if (!S || S.gone) return null;
  if (u.pathname === '/feed.xml') return [feedXml(S), 'application/rss+xml'];
  const it = S.items.find((x) => u.pathname === `/${x.guid}.srt` || u.pathname === `/${x.guid}.json`);
  if (u.pathname.endsWith('.srt') && it?.srt) return [it.srt, 'application/srt'];
  if (u.pathname.endsWith('.json') && it?.chapters) return [JSON.stringify({ version: '1.2.0', chapters: it.chapters }), 'application/json'];
  return null;
}

// ---- what Podcast Index says about them ---------------------------------------------------------------
const piValue = (S) => ({ model: { type: 'lightning', method: 'keysend', suggested: '0.00000005000' }, destinations: [{ name: S.author, address: S.node, type: 'node', split: 100 }] });
const piFeed = (S) => ({
  id: S.id, podcastGuid: S.guid, title: S.blank ? '' : S.title, author: S.author, medium: S.piMedium ?? S.medium.toLowerCase(), url: S.url, originalUrl: S.url, image: S.image, artwork: S.image, description: 'Invented for a test.',
  dead: 0, lastHttpStatus: 200, episodeCount: S.items.length, newestItemPubdate: S.items[0]?.at ?? NEWEST, value: piValue(S),
});
const piEpisode = (it, S = it.show) => ({
  id: it.id, guid: it.guid, title: it.title, feedId: S.id, feedTitle: S.title, feedUrl: S.url, podcastGuid: S.guid, feedImage: S.image, image: '', duration: it.duration, datePublished: it.at,
  description: it.notes ?? '', enclosureUrl: it.enclosure, enclosureType: it.type ?? 'audio/wav', enclosureLength: 44 + RATE * it.duration, value: piValue(S),
  ...(S.medium === 'music' ? { episode: S.items.indexOf(it) + 1 } : {}),
  ...(it.srt ? { transcripts: [{ url: hostUrl(S, `${it.guid}.srt`), type: 'application/srt' }], transcriptUrl: hostUrl(S, `${it.guid}.srt`) } : {}),
  ...(it.chapters ? { chaptersUrl: hostUrl(S, `${it.guid}.json`) } : {}),
});
const listed = () => shows.filter((s) => !s.unlisted);
const byGuid = (g) => listed().find((s) => s.guid === String(g).toLowerCase());
const byId = (id) => listed().find((s) => String(s.id) === String(id));

// ---- the Community list, when a test asks for it (`BMB_FIXED_CURATED=1` on its server) ------------------
// The addresses are the app's own list, so the route, the page and the files read what they always read. What
// each one ANSWERS is invented here, by its place in the list and never by its name: no real playlist is asked,
// and one that its owner deletes, or that is taken off the list, turns no test red.
export const CURATED = (() => {
  const src = readFileSync(new URL('../lib/curated-playlists.ts', import.meta.url), 'utf8');
  const list = [...src.split('export const COMMUNITY_PLAYLIST_URLS')[1].split('];')[0].matchAll(/'(https:\/\/[^']+)'/g)].map((m) => m[1]);
  const hosts = Map.groupBy([...new Set(list)], (u) => new URL(u).host);
  const bySize = [...hosts.values()].sort((a, b) => b.length - a.length);
  const [big, broken] = bySize;
  const lone = bySize.find((urls) => urls.length === 1) ?? [];
  const kind = (url) => (url === big[0] ? 'deleted' : url === big[1] ? 'down' : broken.includes(url) ? 'hostgone' : lone.includes(url) ? 'lonegone' : 'alive');
  return [...hosts.values()].flat().map((url, i) => ({ url, kind: kind(url), title: `Invented list ${i + 1}`, id: 991_000_000 + i }));
})();
const CURATED_STATUS = { deleted: 404, down: 500, hostgone: 404, lonegone: 404, alive: 200 };
const CHADF_LIST = 'https://raw.githubusercontent.com/ChadFarrow/chadf-musicl-playlists/';
/** The guid under which Podcast Index still holds a deleted one: a link and a favorite can name it. */
export const curatedGuid = (c) => `f2f2f2f2-0000-4000-8000-${String(c.id).padStart(12, '0')}`;
const curatedOn = () => process.env.BMB_FIXED_CURATED === '1';
const curatedDocument = (url) => {
  if (!curatedOn()) return null;
  if (url.startsWith(CHADF_LIST)) return ['<?xml version="1.0"?><rss version="2.0"><channel><title>Nobody</title></channel></rss>', 'application/rss+xml', 200];
  const c = CURATED.find((x) => x.url === url);
  if (!c) return null;
  const status = CURATED_STATUS[c.kind];
  return [status === 200 ? feedXml({ url, title: c.title, author: 'Nobody', medium: 'musicL', guid: curatedGuid(c), node: `02${'77'.repeat(32)}`, image: `${MEDIA}/cover-77.png`, items: [], list: [] }) : '', 'application/rss+xml', status];
};
/** Podcast Index keeps a record of a deleted feed: one with no title (feed 8138322), one that still has its name. */
const curatedRecord = (is) => {
  const c = curatedOn() && CURATED.find(is);
  if (!c) return null;
  if (c.kind !== 'deleted' && c.kind !== 'lonegone') return { feed: [], status: 'false' };
  return { feed: { id: c.id, podcastGuid: curatedGuid(c), title: c.kind === 'deleted' ? '' : c.title, author: '', medium: 'podcast', url: c.url, originalUrl: c.url, image: '', artwork: '', description: '', dead: 0, episodeCount: 0 } };
};

/** Podcast Index's answer when the question is about these shows only; `{ rest }` when about others too; else null. */
function piAnswer(path, q, body) {
  if (path === '/podcasts/byguid') { const S = byGuid(q('guid')); return S ? { feed: piFeed(S) } : curatedRecord((c) => curatedGuid(c) === q('guid')); }
  if (path === '/podcasts/byfeedid') { const S = byId(q('id')); return S ? { feed: piFeed(S) } : curatedRecord((c) => String(c.id) === q('id')); }
  if (path === '/podcasts/byfeedurl') {
    const S = shows.find((s) => s.url === q('url'));
    if (!S) return curatedRecord((c) => c.url === q('url'));
    return S.unlisted ? { feed: [], status: 'false' } : { feed: piFeed(S) };
  }
  if (path === '/podcasts/batch/byguid') {
    const guids = JSON.parse(body || '[]');
    const mine = guids.filter(byGuid);
    if (!mine.length) return null;
    return { feeds: mine.map((g) => piFeed(byGuid(g))), rest: guids.filter((g) => !byGuid(g)) };
  }
  if (path === '/episodes/byfeedid') {
    if (curatedRecord((c) => String(c.id) === q('id'))) return { items: [] };
    const all = (q('id') ?? '').split(',').map(byId);
    if (!all.length || !all.every(Boolean)) return null;
    const items = all.flatMap((S) => S.items.map((it) => piEpisode(it))).filter((e) => e.datePublished >= Number(q('since') ?? 0));
    return { items: items.sort((a, b) => b.datePublished - a.datePublished).slice(0, Number(q('max') ?? 1000)) };
  }
  if (path === '/episodes/byguid') {
    const S = byGuid(q('podcastguid') ?? '') ?? byId(q('feedid') ?? '');
    const it = S?.items.find((x) => x.guid === q('guid'));
    return S && (it ? { episode: piEpisode(it) } : { episode: [], status: 'false' });
  }
  if (/^\/search\/(music\/)?by(term|title)$/.test(path)) {
    const words = (q('q') ?? '').toLowerCase();
    const hits = listed().filter((s) => /invented|harbour|sessions/.test(words) && `${s.title} ${s.author}`.toLowerCase().includes(words) && (!path.includes('/music/') || s.medium === 'music'));
    return hits.length ? { feeds: hits.map(piFeed), count: hits.length } : null;
  }
  return null;
}

/** The read index's answer (`/pi/podcasts`, `/pi/episodes` of NOSTR_INDEX_URL): each record by its key, and what it is still asked. */
function indexAnswer(path, body) {
  const out = {};
  const { guids = [], refs = [] } = JSON.parse(body || '{}');
  const keep = (k, v) => { if (v) out[k] = v; return !v; };
  const rest = path === '/pi/podcasts'
    ? { guids: guids.filter((g) => keep(g, byGuid(g) && piFeed(byGuid(g)))) }
    : { refs: refs.filter((r) => { const it = byGuid(r.feedGuid)?.items.find((x) => x.guid === r.itemGuid); return keep(`${r.feedGuid}:${r.itemGuid}`, it && piEpisode(it)); }) };
  return { mine: out, rest, more: Object.values(rest)[0].length > 0 };
}

/** `fetch` that knows these shows and asks `realFetch` about every other one. */
export function fixedFetch(realFetch) {
  const answer = (v, type = 'application/json', status = 200) => new Response(typeof v === 'string' || Buffer.isBuffer(v) ? v : JSON.stringify(v), { status, headers: { 'content-type': type } });
  return async function fetch(input, init) {
    const url = String(input?.url ?? input);
    let u;
    try { u = new URL(url); } catch { return realFetch(input, init); }
    if (u.hostname.endsWith(`.${DOMAIN}`)) {
      const doc = documentAt(u);
      return doc ? answer(...doc) : answer('', 'text/plain', 404);
    }
    const listedDoc = curatedDocument(url);
    if (listedDoc) return answer(...listedDoc);
    if (init?.method === 'POST' && /^\/pi\/(podcasts|episodes)$/.test(u.pathname) && typeof init.body === 'string') {
      const { mine, rest, more } = indexAnswer(u.pathname, init.body);
      if (!more) return answer(mine);
      const res = await realFetch(input, { ...init, body: JSON.stringify(rest) });
      return res.ok && Object.keys(mine).length ? answer({ ...(await res.json()), ...mine }) : res;
    }
    if (u.origin !== 'https://api.podcastindex.org') return realFetch(input, init);
    const a = piAnswer(u.pathname.replace('/api/1.0', ''), (n) => u.searchParams.get(n), typeof init?.body === 'string' ? init.body : '');
    if (!a) return realFetch(input, init);
    const { rest, ...mine } = a;
    if (!rest?.length) return answer({ status: 'true', ...mine });
    const res = await realFetch(input, { ...init, body: JSON.stringify(rest) });
    if (!res.ok) return res;
    const theirs = await res.json();
    return answer({ ...theirs, feeds: [...mine.feeds, ...(theirs.feeds ?? [])] });
  };
}

/** The invented hosts have an address, so that the server's guard against private ones lets them pass. */
export function fixedDns() {
  const lookup = dns.lookup;
  const at = { address: '93.184.216.34', family: 4 };
  const known = new Set(curatedOn() ? [new URL(CHADF_LIST).host, ...CURATED.map((c) => new URL(c.url).host)] : []);
  dns.lookup = async (host, o) => (String(host).endsWith(`.${DOMAIN}`) || known.has(String(host)) ? (o?.all ? [at] : at) : lookup(host, o));
  syncBuiltinESMExports();
}

// ---- the sound and the covers, for the browser -----------------------------------------------------------
const RATE = 8000; // one byte a sample: an hour is 29 MB, and none of it is kept
const wavHead = (seconds) => {
  const n = RATE * seconds;
  const b = Buffer.alloc(44);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n, 4); b.write('WAVE', 8); b.write('fmt ', 12); b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(RATE, 24); b.writeUInt32LE(RATE, 28); b.writeUInt16LE(1, 32); b.writeUInt16LE(8, 34);
  b.write('data', 36); b.writeUInt32LE(n, 40);
  return b;
};
const crc = (buf) => { let c = -1; for (const x of buf) { c ^= x; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0); } return (c ^ -1) >>> 0; };
const chunk = (type, data) => {
  const b = Buffer.alloc(12 + data.length);
  b.writeUInt32BE(data.length, 0); b.write(type, 4); data.copy(b, 8); b.writeUInt32BE(crc(b.subarray(4, 8 + data.length)), 8 + data.length);
  return b;
};
/** A cover of one colour. */
function cover(k, side = 300) {
  const head = Buffer.alloc(13);
  head.writeUInt32BE(side, 0); head.writeUInt32BE(side, 4); head[8] = 8; head[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(side * 3, Buffer.from([(k * 53) % 256, (k * 97) % 256, (k * 151) % 256]))]);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head), chunk('IDAT', deflateSync(Buffer.concat(Array(side).fill(row)))), chunk('IEND', Buffer.alloc(0))]);
}

/**
 * The host of the sound: silence of `?s=` seconds, with ranges, as fast as it is read. `args` go to
 * `launchChrome`, so that the browser finds the invented hosts here; `asked` holds each request's path.
 * `files` are the videos, by name. After its first 64 KB a `slow-` one gives 200 bytes a second.
 */
export async function fixedMedia({ files = {} } = {}) {
  const asked = [];
  const server = createServer((req, res) => {
    const u = new URL(req.url, MEDIA);
    asked.push(u.pathname);
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-expose-headers': '*' };
    if (req.method === 'OPTIONS') { res.writeHead(204, cors); res.end(); return; }
    if (u.pathname.endsWith('.png')) { const doc = documentAt(u); res.writeHead(doc ? 200 : 404, { ...cors, 'content-type': 'image/png' }); res.end(doc?.[0]); return; }
    const file = files[u.pathname.slice(1)];
    if (file) {
      const r = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? '');
      const a = r ? Number(r[1]) : 0;
      const b = Math.min(r?.[2] ? Number(r[2]) : file.length - 1, file.length - 1);
      res.writeHead(r ? 206 : 200, { ...cors, 'content-type': 'video/mp4', 'accept-ranges': 'bytes', 'cache-control': 'no-store', 'content-length': b - a + 1, ...(r ? { 'content-range': `bytes ${a}-${b}/${file.length}` } : {}) });
      if (!u.pathname.startsWith('/slow-')) { res.end(file.subarray(a, b + 1)); return; }
      let at = a;
      const drip = (n) => { res.write(file.subarray(at, Math.min(at + n, b + 1))); at += n; if (at > b) { clearInterval(timer); res.end(); } };
      const timer = setInterval(() => drip(100), 500);
      res.on('close', () => clearInterval(timer));
      if (a < 65_536) drip(65_536 - a);
      return;
    }
    if (!u.pathname.endsWith('.wav')) { res.writeHead(404, cors); res.end(); return; }
    const seconds = Number(u.searchParams.get('s') ?? 240);
    const size = 44 + RATE * seconds;
    const range = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? '');
    const from = range ? Number(range[1]) : 0;
    const to = Math.min(range?.[2] ? Number(range[2]) : size - 1, size - 1);
    if (from >= size) { res.writeHead(416, { ...cors, 'content-range': `bytes */${size}` }); res.end(); return; }
    res.writeHead(range ? 206 : 200, { ...cors, 'content-type': 'audio/wav', 'accept-ranges': 'bytes', 'content-length': to - from + 1, ...(range ? { 'content-range': `bytes ${from}-${to}/${size}` } : {}) });
    if (req.method === 'HEAD') { res.end(); return; }
    let at = from;
    const more = () => {
      while (at <= to) {
        const part = Buffer.alloc(Math.min(65_536, to + 1 - at), 0x80);
        if (at < 44) wavHead(seconds).copy(part, 0, at, 44);
        at += part.length;
        if (!res.write(part)) { res.once('drain', more); return; }
      }
      res.end();
    };
    more();
  });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  server.unref();
  return {
    // One whole flag, and Chrome keeps the last copy of a flag: never give it beside another
    // `--host-resolver-rules` (`MAP * ~NOTFOUND`), or one of the two rules is lost.
    asked, args: [`--host-resolver-rules=MAP *.${DOMAIN} 127.0.0.1:${server.address().port}`],
    close: () => { server.closeAllConnections(); server.close(); },
  };
}
