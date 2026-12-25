// Which video an episode has, and whether it starts with the picture.
// `npm run check:mainvideo`
//
// Chad, 2026-12-24, about HeyCitizen's "It's Christmastime Again! (video)": "does this
// have a video with it?" It did: the MAIN enclosure is `video/mp4` and the feed has no
// <podcast:alternateEnclosure>, and the app looked for a video in the alternates only.
// So no Video button, and only the sound. His rule, the same day: "If that's video first
// should we show video first?" Yes. An audio episode with an extra video still starts
// with the sound.
//
// Pinned here:
//   1. `isVideoFile`: the type wins, then the file name. `lib/downloads/download-rules.ts`
//      is import-free and holds the same rule as `isVideoEnclosure`; the two must agree.
//   2. `episodeVideo`: the alternate as before, else the main file. Never an HLS stream or
//      a live item: they have their own path in <Player>.
//   3. `mainFileIsVideo`: starts with the picture.
//   4. `episodeSound`: the file such an item plays and downloads as SOUND, its audio
//      alternate when it has one (Homegrown Hits 164, Chad, 2026-12-24: "I'm not getting any
//      audio playback on this"), and `episodeIsGone`. With the feed parser that reads them.
//   5. `SlowPicture` (lib/slow-video.ts): when a video is too slow for the connection.
//   6. By source: the store asks ONE function for the start value at every place that sets
//      `current`, and nobody outside lib/util.ts asks `pickVideoAlternate`.
import { readFileSync, readdirSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { checker } from './cdp.mjs';
import * as util from '../lib/util.ts';
import { SLOW_STOPS, SLOW_WAIT_MS, SlowPicture } from '../lib/slow-video.ts';
import { findBlocks, findTags, readAttr } from '../lib/feed-xml.ts';
import { isVideoEnclosure } from '../lib/downloads/download-rules.ts';

const t = checker();
const { episodeIsGone, episodeSound, episodeVideo, isVideoFile, mainFileIsVideo, soundAlternates } = util;
for (const [name, fn] of Object.entries({ episodeIsGone, episodeSound, episodeVideo, isVideoFile, mainFileIsVideo, soundAlternates })) {
  if (typeof fn !== 'function') { t.fail(`lib/util.ts exports ${name}`); }
}
if (t.fails) { console.log(`\n${t.fails} main-video check(s) FAILED.`); process.exit(1); }

const MP4 = 'https://feed.bowlafterbowl.com/demu/videos/heycitizen/its-christmastime-again/video.mp4';
const MP3 = 'https://media.example/a.mp3';

console.log('\n1. Is this file a video?');
const FILES = [
  // [url, type, video?, why]
  [MP4, 'video/mp4', true, 'the feed of the report'],
  ['https://media.example/play/12345', 'video/mp4', true, 'the type decides with no file name'],
  ['https://media.example/play/12345', 'VIDEO/MP4; codecs="avc1"', true, 'capitals and a parameter'],
  [MP4, undefined, true, 'no type: the file name'],
  [MP4, '', true, 'an empty type: the file name'],
  [MP4, 'application/octet-stream', true, 'an unhelpful type: the file name'],
  [`${MP4}?token=1`, undefined, true, 'a query after the file name'],
  ['https://media.example/a.WEBM#t=3', undefined, true, 'capitals and a fragment'],
  [MP4, 'audio/mp4', false, 'an audio type wins over the file name'],
  [MP3, 'audio/mpeg', false, 'an ordinary episode'],
  [MP3, undefined, false, 'an ordinary episode with no type'],
  ['https://media.example/a.m4a', undefined, false, 'm4a is sound'],
  ['https://media.example/a.mp3?next=b.mp4', undefined, false, 'a video name inside the query'],
  ['https://media.example/mp4/a', undefined, false, 'mp4 as a folder'],
  ['', undefined, false, 'no URL'],
  [undefined, undefined, false, 'no URL at all'],
];
for (const [url, type, want, why] of FILES) {
  t.equal(`${why}: ${want ? 'video' : 'not a video'}`, isVideoFile(url, type), want);
  t.equal('  …and lib/downloads agrees', isVideoEnclosure(url, type), want);
}

console.log('\n   a page of YouTube is no video file, whatever its type says');
const YT = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';
for (const url of [YT, 'https://youtube.com/watch?v=a', 'https://m.youtube.com/watch?v=a', 'https://music.youtube.com/watch?v=a', 'https://youtu.be/a',
  'https://www.youtube-nocookie.com/embed/a', 'http://YouTube.com/a.mp4', 'https://youtu.be./a']) t.equal(url, isVideoFile(url, 'video/mp4'), false);
for (const url of ['https://notyoutube.com/a.mp4', 'https://youtube.com.media.example/a.mp4', 'https://media.example/youtube.com/a.mp4', 'https://media.example/a.mp4?from=youtu.be'])
  t.equal(`${url}: a video still`, isVideoFile(url, 'video/mp4'), true);

console.log('\n2. The video of an episode');
const alt = { type: 'video/mp4', source: 'https://media.example/extra.mp4', height: 720 };
const ep = (o) => ({ enclosureUrl: MP3, enclosureType: 'audio/mpeg', ...o });
t.equal('an audio episode has none', episodeVideo(ep({})), undefined);
t.equal('an extra video is the video, as before', episodeVideo(ep({ alternateEnclosures: [alt] })), alt);
t.equal('a main file that is a video is the video', episodeVideo(ep({ enclosureUrl: MP4, enclosureType: 'video/mp4' }))?.source, MP4);
t.equal('…also with an empty list of extras', episodeVideo(ep({ enclosureUrl: MP4, enclosureType: 'video/mp4', alternateEnclosures: [] }))?.source, MP4);
t.equal('…and with only an extra AUDIO file', episodeVideo(ep({ enclosureUrl: MP4, enclosureType: 'video/mp4', alternateEnclosures: [{ type: 'audio/mpeg', source: MP3 }] }))?.source, MP4);
t.equal('an extra video goes before the main one', episodeVideo(ep({ enclosureUrl: MP4, enclosureType: 'video/mp4', alternateEnclosures: [alt] })), alt);
const HLS = 'https://media.example/live.m3u8';
const yt = (o) => ({ type: 'video/mp4', source: YT, ...o });
t.equal('only a YouTube page: no video', episodeVideo(ep({ alternateEnclosures: [yt()] })), undefined);
t.equal('…also when its type says HLS', episodeVideo(ep({ alternateEnclosures: [yt({ type: 'application/x-mpegURL' })] })), undefined);
t.equal('a YouTube page marked default beside a real file: the file', episodeVideo(ep({ alternateEnclosures: [yt({ default: true, height: 2160 }), alt] })), alt);
t.equal('a main file that is a YouTube page is no video', [mainFileIsVideo(ep({ enclosureUrl: YT, enclosureType: 'video/mp4' })), episodeVideo(ep({ enclosureUrl: YT, enclosureType: 'video/mp4' }))], [false, undefined]);
t.equal('…and with a real extra video, that one', episodeVideo(ep({ enclosureUrl: YT, enclosureType: 'video/mp4', alternateEnclosures: [alt] })), alt);
t.equal('…and with an audio file beside it, that is its sound', episodeSound(ep({ enclosureUrl: YT, enclosureType: 'video/mp4', alternateEnclosures: [{ type: 'audio/mpeg', source: MP3 }] }), undefined, () => true).source, MP3);
t.equal('an HLS stream keeps its own path', episodeVideo(ep({ enclosureUrl: HLS, enclosureType: 'video/mp4' })), undefined);
t.equal('an HLS stream with an HLS type too', episodeVideo(ep({ enclosureUrl: HLS, enclosureType: 'application/x-mpegURL' })), undefined);
for (const liveStatus of ['live', 'pending']) {
  t.equal(`a ${liveStatus} item is not one`, episodeVideo(ep({ enclosureUrl: MP4, enclosureType: 'video/mp4', liveStatus })), undefined);
}
t.equal('a live item keeps its extra video', episodeVideo(ep({ liveStatus: 'live', alternateEnclosures: [alt] })), alt);

const hls = { type: 'application/x-mpegURL', source: 'https://media.example/extra.m3u8' };
t.equal('an HLS extra goes behind a main file that is a video', episodeVideo(ep({ enclosureUrl: MP4, enclosureType: 'video/mp4', alternateEnclosures: [hls] }))?.source, MP4);
t.equal('…and is the video of an audio episode, as before', episodeVideo(ep({ alternateEnclosures: [hls] })), hls);

console.log('\n3. Does it start with the picture?');
t.equal('the main file is a video: yes', mainFileIsVideo(ep({ enclosureUrl: MP4, enclosureType: 'video/mp4' })), true);
t.equal('an extra video over an audio file: no', mainFileIsVideo(ep({ alternateEnclosures: [alt] })), false);
t.equal('an audio episode: no', mainFileIsVideo(ep({})), false);
t.equal('an HLS stream: no', mainFileIsVideo(ep({ enclosureUrl: HLS, enclosureType: 'video/mp4' })), false);
t.equal('a live item: no', mainFileIsVideo(ep({ enclosureUrl: MP4, liveStatus: 'live' })), false);

console.log('\n4. The sound of an episode');
const plays = (type) => /^audio\/(mpeg|mp4|ogg|flac)/.test(type);
const main = { enclosureUrl: MP4, enclosureType: 'video/mp4', enclosureLength: 7_500_000_000 };
const mp3 = { type: 'audio/mpeg', source: MP3, length: 235_000_000 };
const of = (alts, gone, o = main) => episodeSound(ep({ ...o, alternateEnclosures: alts }), new Set(gone ?? []), plays).source;
const file = (name, o = {}) => ({ type: 'audio/mpeg', source: `https://media.example/${name}`, ...o });
t.equal('a video with an MP3 beside it: the MP3', of([mp3]), MP3);
t.equal('…with its size, for the download', episodeSound(ep({ ...main, alternateEnclosures: [mp3] }), undefined, plays).length, 235_000_000);
t.equal('a video alone: its own sound', of(undefined), MP4);
t.equal('…and with only an extra video', of([alt]), MP4);
t.equal('an audio episode keeps its own file, whatever is beside it', of([file('b.mp3', { default: true }), alt], [], { enclosureUrl: MP3, enclosureType: 'audio/mpeg' }), MP3);
t.equal('a live item keeps its own', of([mp3], [], { ...main, liveStatus: 'live' }), MP4);
t.equal('an HLS stream keeps its own', of([mp3], [], { enclosureUrl: HLS }), HLS);
for (const [why, a] of [
  ['an unknown type', { source: MP3 }],
  ['a type that is no sound', { type: 'application/octet-stream', source: MP3 }],
  ['an HLS manifest with an audio type', { type: 'audio/mpegurl', source: 'https://media.example/list' }],
  ['…or by its name', { type: 'audio/mpeg', source: 'https://media.example/a.m3u8?x=1' }],
  ['a type this browser cannot play', { type: 'audio/x-ms-wma', source: 'https://media.example/a.wma' }],
  ['an ipfs source', { type: 'audio/mpeg', source: 'ipfs://QmFile' }],
  ['a javascript: source', { type: 'audio/mpeg', source: 'javascript:alert(1)//https://x' }],
  ['other content by its rel', { type: 'audio/mpeg', source: 'https://media.example/scenes.mp3', rel: 'Behind the Scenes', default: true }],
]) {
  t.equal(`never ${why}`, of([a]), MP4);
  t.equal('  …and the MP3 after it is taken', of([a, file('after.mp3')]), 'https://media.example/after.mp3');
}
t.equal('rel="default" is the same programme', of([{ ...mp3, rel: 'default' }]), MP3);
const several = [file('low.mp3', { bitrate: 16_000 }), file('std.mp3', { bitrate: 128_000 }), file('flac', { type: 'audio/flac', bitrate: 1_411_000 })];
t.equal('of several: the best one that is not lossless', of(several), 'https://media.example/std.mp3');
t.equal('…but the publisher\'s default first', of([...several.slice(1), { ...several[0], default: true }]), 'https://media.example/low.mp3');
t.equal('…a lossless one when it is all there is', of([several[2]]), 'https://media.example/flac');
t.equal('…and the first listed when no bitrate is stated', of([file('one.mp3'), file('two.mp3')]), 'https://media.example/one.mp3');
t.equal('an https file goes before an http one, also before its default', of([{ ...mp3, source: 'http://media.example/a.mp3', default: true }, mp3]), MP3);
t.equal('a dead one gives way to the next', of(several, ['https://media.example/std.mp3']), 'https://media.example/low.mp3');
t.equal('…and all dead: the video\'s own sound', of([mp3], [MP3]), MP4);
const both = ep({ ...main, alternateEnclosures: [mp3] });
t.equal('a dead video with a live MP3 is not gone', episodeIsGone(new Set([MP4]), both), false);
t.equal('…a dead MP3 with a live video is not either', episodeIsGone(new Set([MP3]), both), false);
t.equal('…both dead: gone', episodeIsGone(new Set([MP4, MP3]), both), true);
t.equal('an audio episode is gone with its file', episodeIsGone(new Set([MP3]), ep({})), true);

// The parser is not exported (lib/pi.ts holds the credentials), so its source is run here.
const pi = readFileSync('lib/pi.ts', 'utf8');
const fn = /^function parseAlternateEnclosures[\s\S]*?^}/m.exec(pi)?.[0] ?? '';
const parse = new Function('findBlocks', 'findTags', 'readAttr', `${stripTypeScriptTypes(fn)}; return parseAlternateEnclosures;`)(findBlocks, findTags, readAttr);
const block = (attrs, ...src) => `<podcast:alternateEnclosure ${attrs}>${src.map((s) => `<podcast:source ${s} />`).join('')}</podcast:alternateEnclosure>`;
t.equal('the feed of the report: the MP3', of(parse(block('type="audio/mpeg" length="235000000" title="Audio"', `uri="${MP3}"`))), MP3);
t.equal('a torrent listed first is not the file', parse(block('type="audio/mpeg"', 'uri="https://x.example/a.torrent" contentType="application/x-bittorrent"', `uri="${MP3}"`))[0].source, MP3);
t.equal('…and a block of torrents only is no file', parse(block('type="audio/mpeg"', 'uri="https://x.example/a.torrent"')), undefined);
t.equal('a feed cannot make the list long', parse(block('type="audio/mpeg"', `uri="${MP3}"`).repeat(300)).length, 20);
t.equal('a length below 0 is no length', parse(block('type="audio/mpeg" length="-5"', `uri="${MP3}"`))[0].length, undefined);
t.equal('rel is read', parse(block('type="audio/mpeg" rel="Behind the Scenes"', `uri="${MP3}"`))[0].rel, 'Behind the Scenes');

console.log('\n5. A video that is too slow');
/** Plays a script of [seconds, state] and answers when the rule spoke: `<why> at <s>`, or null. */
const slow = (...script) => {
  const p = new SlowPicture();
  let now = 1_000_000, clock = 0;
  for (const [sec, state] of script) for (let i = 0; i < sec * 2; i++) {
    now += 500;
    if (state === 'plays') clock += 0.5;
    if (state === 'jump') clock += 60;
    const why = p.tick({ ms: 500, nowMs: now, clock, ready: state === 'plays' || state === 'paused' ? 4 : 1, seeking: state === 'jump' || state === 'lands' });
    if (why) return `${why} at ${(now - 1_000_000) / 1000}`;
  }
  return null;
};
const again = (n, ...s) => Array.from({ length: n }, () => s).flat();
t.equal('the limits', [SLOW_WAIT_MS, SLOW_STOPS], [8000, 3]);
t.equal('no first frame: 8 s', slow([20, 'waits']), 'wait at 8');
t.equal('a start in 7.2 s that then plays (7 Mbit/s)', slow([7, 'waits'], [300, 'plays']), null);
t.equal('one short stop', slow([2, 'waits'], [30, 'plays'], [2, 'waits'], [300, 'plays']), null);
t.equal('two in a minute', slow([20, 'plays'], [1, 'waits'], [20, 'plays'], [1, 'waits'], [120, 'plays']), null);
t.equal('three in a minute', slow([20, 'plays'], [1, 'waits'], [15, 'plays'], [1, 'waits'], [15, 'plays'], [1, 'waits']), 'stops at 52.5');
t.equal('one every 40 s, for ten minutes', slow([20, 'plays'], ...again(15, [1, 'waits'], [40, 'plays'])), null);
t.equal('one long stop: 8 s', slow([20, 'plays'], [30, 'waits']), 'wait at 28');
t.equal('a picture that plays without sound is not slow', slow([600, 'plays']), null);
t.equal('an element that is ready and stands still waits for no data', slow([60, 'paused']), null);
t.equal('jumps of the listener do not add up', slow([5, 'plays'], ...again(6, [0.5, 'jump'], [4, 'lands'], [3, 'plays'])), null);
t.equal('…but one that never lands does', slow([5, 'plays'], [0.5, 'jump'], [20, 'lands']), 'wait at 13');
t.equal('the jump to the saved place, before anything played, is part of the start', slow([5, 'waits'], [0.5, 'jump'], [20, 'lands']), 'wait at 8');

console.log('\n6. One rule, by source');
const store = readFileSync('lib/store.ts', 'utf8');
const literal = store.split('\n').filter((l) => /videoMode:\s*(true|false)/.test(l));
t.equal('the store never turns the picture on by itself', literal.filter((l) => /true/.test(l)), []);
t.equal('…and turns it off in four places: nothing in the player, too slow, no sound here, data saver', literal.length, 4);
// Each object that puts an ITEM in `current` (not a spread of the one there) is cut out at
// its own closing brace, and must hold a start value of its own.
const sites = [...store.matchAll(/^( +)current: \{ episode(?!: Episode).*$/gm)].map((m) => {
  const rest = store.slice(m.index);
  const end = rest.search(new RegExp(`\\n {0,${m[1].length - 1}}\\S`));
  return rest.slice(0, end);
});
t.equal('the places that start an item', sites.length, 11);
t.equal('…each asks startsWithPicture()', sites.filter((x) => !/videoMode: startsWithPicture\(/.test(x)), []);
const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? walk(`${d}/${e.name}`) : /\.tsx?$/.test(e.name) ? [`${d}/${e.name}`] : []);
const others = ['lib', 'components', 'app'].flatMap(walk)
  .filter((f) => f !== 'lib/util.ts' && /\bpickVideoAlternate\b/.test(readFileSync(f, 'utf8')));
t.equal('nobody outside lib/util.ts asks pickVideoAlternate', others, []);
// A download is one FILE, and its key, its size and its record must be of the same one.
const manager = readFileSync('lib/downloads/download-manager.ts', 'utf8');
t.ok('the download manager files a download under the key of its sound file', /return episode \? downloadKey\(episodeSound\(episode\)\.source\) : null;/.test(manager));
t.ok('…and records that file', /const file = episodeSound\(episode\);[\s\S]{0,80}enclosureUrl: file\.source,/.test(manager));
t.ok('…also when an album, a playlist or NEW EPISODES plans its rows', (manager.match(/url: episodeSound\(e\)\.source,/g) ?? []).length === 3 && !/url: e\.enclosureUrl/.test(manager));

console.log(t.fails ? `\n${t.fails} main-video check(s) FAILED.` : '\nAll main-video checks passed.');
process.exit(t.fails ? 1 : 0);
