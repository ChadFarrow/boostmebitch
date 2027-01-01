// Pins the mapping from a Split Kit live block to a payable value block.
//
// Usage:
//   npm run check:liveblock
//
// Run it after ANY edit to lib/v4v/live-block.ts.
//
// Why this earns a check script: during a live show this function decides who
// gets paid, from a payload we don't control, arriving over a socket, with no
// confirmation step and no screen naming the recipient until the boost modal is
// opened. Every failure here is silent and sends money somewhere. A dropped
// recipient underpays an artist; a type mis-inferred as `node` fires a keysend
// at an email-shaped string; a split read from the wrong field redistributes
// the whole show.
//
// Vectors are real payload shapes read off thesplitkit's own client
// (src/lib/functions/addFeed.js, sendBoost.js, src/routes/(main)/live). If one
// fails, fix the code — never edit the vector to match.
//
// `--experimental-strip-types` lets this .mjs import the real .ts module. That
// is the whole point: a reimplemented copy stays green while the shipping
// mapping drifts, which is the exact failure being guarded. live-block.ts is
// importable by plain Node because its only import is `import type` — keep it
// that way.

import { EventEmitter } from 'node:events';
import { registerHooks } from 'node:module';
import { mock } from 'node:test';
import { LIVE_DROP_HOLD_MS, connectLiveValue, dropHolds, noPayee, openMs, parseLiveBlock, surelyAlive } from '../lib/v4v/live-block.ts';

let failures = 0;

function check(label, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failures += 1;
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${label}`);
  if (!ok) console.log(`       expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

/** The shape The Split Kit pushes on `remoteValue`. */
const BLOCK = {
  title: 'Ring That Bell',
  image: 'https://example.com/art.jpg',
  feedGuid: '73ea9a80-240e-5430-b9ee-142b25f80093',
  itemGuid: 'https://example.com/track/9',
  blockGuid: 'ed6adf33-8887-4d7d-8272-7568065c4a0b',
  eventGuid: '0dfce62a-2a4c-4a48-a559-cb93d2390b20',
  eventAPI: 'https://curiohoster.com/api/sk/event/lookup',
  settings: { split: 90 },
  value: {
    type: 'lightning',
    method: 'keysend',
    destinations: [
      { name: 'Artist Node', type: 'node', address: '03ae9f91a0cb8ff43840e3c322c4c61f019d8c1c3cea15a25cfc425ac605e61a4a', split: 60 },
      { name: 'Artist LN', type: 'node', address: 'artist@fountain.fm', split: 35 },
      { name: 'Split Kit', type: 'node', address: '035ad2c954e264004986da2d9499e1732e5175e1dcef2453c921c6cdcc3536e9d8', split: 5, fee: true },
    ],
  },
};

console.log('parseLiveBlock — a Split Kit block becomes a payable target');
{
  const b = parseLiveBlock(BLOCK);
  check('the track title survives', b.title, 'Ring That Bell');
  check('the remote item names the TRACK\'s feed', b.feedGuid, BLOCK.feedGuid);
  check('…and its item guid', b.itemGuid, BLOCK.itemGuid);
  check('settings.split is the remote percentage', b.remotePercentage, 90);
  check('every recipient is carried', b.value.recipients.length, 3);
  check('splits are carried verbatim, never rescaled',
    b.value.recipients.map((r) => r.split), [60, 35, 5]);
  check('the fee flag survives', b.value.recipients.map((r) => !!r.fee), [false, false, true]);
}

console.log('\nrecipient type — the one that misroutes money');
{
  const b = parseLiveBlock(BLOCK);
  // Split Kit stores type:'node' for lnaddress destinations and re-infers from
  // the '@' in its own sender. Trusting the stored type keysends at an email.
  check('an address containing @ is an lnaddress despite type="node"',
    b.value.recipients[1].type, 'lnaddress');
  check('a bare pubkey stays a node', b.value.recipients[0].type, 'node');
}
{
  const b = parseLiveBlock({
    value: { destinations: [{ type: 'lnaddress', address: 'someone@getalby.com', split: 100 }] },
  });
  check('an explicit lnaddress type is honored', b.value.recipients[0].type, 'lnaddress');
}

console.log('\ncustom records — shared-node sub-account routing');
{
  const b = parseLiveBlock({
    value: { destinations: [
      { type: 'node', address: '03aa', split: 100, customKey: 696969, customValue: 'sub-acct' },
    ] },
  });
  check('customKey is stringified, not dropped for being a number',
    b.value.recipients[0].customKey, '696969');
  check('customValue rides along', b.value.recipients[0].customValue, 'sub-acct');
}

console.log('\nrefusals — anything that would pay nobody must be null');
{
  check('no payload', parseLiveBlock(null), null);
  check('empty object (Split Kit\'s "back to default")', parseLiveBlock({}), null);
  check('a block with no destinations', parseLiveBlock({ value: { destinations: [] } }), null);
  check('destinations that is not an array', parseLiveBlock({ value: { destinations: 'x' } }), null);
  const blank = parseLiveBlock({ value: { destinations: [{ address: '   ', split: 100 }] } });
  check('a blank address is not a recipient', blank, null);
}
{
  // A partially-bad list must keep the good entries rather than failing whole:
  // dropping the batch would pay the artist nothing.
  const b = parseLiveBlock({
    value: { destinations: [
      { address: '', split: 50 },
      { type: 'node', address: '03bb', split: 50 },
    ] },
  });
  check('one junk destination does not discard the rest', b.value.recipients.length, 1);
  check('…and it is the good one', b.value.recipients[0].address, '03bb');
}

console.log('\ndefaults');
{
  const b = parseLiveBlock({ value: { destinations: [{ type: 'node', address: '03cc', split: 100 }] } });
  check('missing model type defaults to lightning', b.value.type, 'lightning');
  check('missing method defaults to keysend', b.value.method, 'keysend');
  check('a block with no settings has no remote percentage', b.remotePercentage, undefined);
  check('a missing split reads as 0, never NaN',
    parseLiveBlock({ value: { destinations: [{ address: '03dd' }] } }).value.recipients[0].split, 0);
}

// --- Captured live, Homegrown Hits ep.145, 2026-08-06 ----------------------
// The vectors above were read off Split Kit's SOURCE. These were read off its
// WIRE, during a broadcast, and every one of them differs from what the source
// suggested — which is the whole argument for keeping them.
console.log('\nreal payloads — Homegrown Hits ep.145');
{
  // Splits arrive as fractional STRINGS, not the integers the source implied.
  // splitSats is ratio math over the weight total (101 here), so this works —
  // but only because nothing rounds or parseInt's on the way through.
  const track = parseLiveBlock({
    title: "I'm Coming Home Today",
    type: 'music',
    feedGuid: 'fc815bcf-3639-5395-ba7d-fa217ec93d32',
    itemGuid: 'b6e5fe83-267b-472e-b86e-1190e1fbea93',
    blockGuid: '4287cc09-36d9-4c95-a1d5-37e1d4a9a793',
    eventGuid: '1873a383-d918-44e1-b6ff-c3598189dab6',
    eventAPI: 'https://curiohoster.com/api/sk/event/lookup',
    value: {
      type: 'lightning',
      method: 'keysend',
      destinations: [
        { type: 'node', name: 'DuhLaurien', address: '0368fed1', split: '0.49' },
        { type: 'node', name: 'BoostAfterBoost', address: '03ecb3ee', split: '0.01' },
        // Present-but-empty routing fields, exactly as sent.
        { type: 'node', name: 'MaryKateUltra', address: '0325ab94', split: '0.5', customKey: '', customValue: '' },
        { type: 'node', name: 'Podcastindex.org', address: '03ae9f91', split: '1', fee: true },
        // The NAME is an email; the ADDRESS is a pubkey. Inferring lnaddress
        // from the name would fire an LNURL lookup at a node.
        { type: 'node', name: 'lavish@fountain.fm', address: '03b6f613', split: '96.03', customKey: '906608', customValue: '01o8Zpqqre1SWyIYPOCCPb' },
      ],
    },
  });
  check('fractional string splits survive as numbers',
    track.value.recipients.map((r) => r.split), [0.49, 0.01, 0.5, 1, 96.03]);
  check('an empty customKey is dropped, not stored as ""',
    track.value.recipients[2].customKey, undefined);
  check('…and so is an empty customValue', track.value.recipients[2].customValue, undefined);
  check('a real routing pair still rides along', track.value.recipients[4].customKey, '906608');
  check('an @ in the NAME does not make it an lnaddress',
    track.value.recipients[4].type, 'node');
  check('the fee flag is read from the wire', track.value.recipients[3].fee, true);
  check('eventAPI is carried for correlation', track.eventAPI, 'https://curiohoster.com/api/sk/event/lookup');
  // No `settings` key at all on this show's blocks, so the redirect share is
  // undefined and allocationAt falls back to 100% — correct here, because the
  // hosts are already inside the track's own destinations.
  check('a block with no settings has no remote percentage', track.remotePercentage, undefined);
}
{
  // The interstitial between songs: a `chapter` block naming NO feed. This is
  // the case that forced LiveTarget.bucketKey — without it the fabricated key
  // would have shipped as remote_feed_guid on every settle.
  const chapter = parseLiveBlock({
    title: 'HGH 145 ⚡︎ 07-23-26',
    type: 'chapter',
    eventGuid: '1873a383-d918-44e1-b6ff-c3598189dab6',
    blockGuid: '2a4bd70a-fa18-4b74-81a1-032729a7623d',
    value: { destinations: [{ type: 'node', name: 'DuhLaurien', address: '0368fed1', split: '49' }] },
  });
  check('a chapter block is a payable target like any other', chapter.value.recipients.length, 1);
  check('…and names no feed, so there is no remote item to put on the wire',
    chapter.feedGuid, undefined);
  check('…but it still has a stable blockGuid to key a bucket on',
    chapter.blockGuid, '2a4bd70a-fa18-4b74-81a1-032729a7623d');
}

console.log('noPayee — why a message names nobody to pay: silence is no answer, and ends nothing');
// Per track, the show's own block earns an amount at its end, a block that names nobody ends what
// played before it, and silence does neither: it paid a song at the drop, and again at its end.
check('an empty object: back to the show\'s own block', [noPayee({}), parseLiveBlock({})], ['default', null]);
check('a block with nobody to pay', [noPayee({ title: 'Photo', type: 'chapter' }), parseLiveBlock({ title: 'Photo', type: 'chapter' })], ['nobody', null]);
for (const [name, data] of [['nothing', undefined], ['null', null], ['a list', []], ['text', '']]) check(`${name} is silence`, noPayee(data), 'silent');

console.log('dropHolds — a channel that drops is back in seconds, and the feed can still name an old song');
// With that song the talk that plays ended and was paid, and was paid again once the channel was back.
check('the feed names another block 5 seconds after the drop: what plays goes on', dropHolds(1_000, 6_000, 'track:old', ''), true);
check('…also 59 seconds after it, and in a song', dropHolds(1_000, 60_000, 'track:old', 'track:now'), true);
check('the block that plays is the one that the feed names: it is taken', dropHolds(1_000, 6_000, 'track:now', 'track:now'), false);
check('a minute later the feed is all there is', dropHolds(1_000, 1_000 + LIVE_DROP_HOLD_MS, 'track:old', ''), false);
check('a channel that never said a word holds nothing', dropHolds(0, Date.now(), 'track:old', ''), false);

console.log('surelyAlive — PLAY and a return to the app connect again, unless the channel was heard just now');
// `heard, left the screen, now`. A phone can take the connection of a page that is away, and say nothing.
check('heard 4 s ago, and the page never left', surelyAlive(100_000, 0, 104_000), true);
check('heard 12 s ago: two of its words can be late', surelyAlive(100_000, 0, 112_000), true);
check('heard longer ago: nobody knows', surelyAlive(100_000, 0, 112_001), false);
check('heard 2 s ago, and then the page left: nobody knows', surelyAlive(100_000, 101_000, 102_000), false);
check('the page is away with its sound on, and heard it there', surelyAlive(100_000, 40_000, 104_000), true);
check('never heard', surelyAlive(0, 0, 104_000), false);

console.log('connectLiveValue — when it connects again, and how long a try may take');
{
  // A stand-in for socket.io-client, and for the clock. `e2e:livechannel` drives the real library.
  const src = 'export const io = (uri, o) => globalThis.__io(uri, o);';
  registerHooks({ resolve: (name, ctx, next) => (name === 'socket.io-client' ? { url: `data:text/javascript,${encodeURIComponent(src)}`, shortCircuit: true } : next(name, ctx)) });
  let s;
  globalThis.__io = (uri, o) => {
    s = Object.assign(new EventEmitter(), { connected: false, made: 1, io: new EventEmitter() });
    let [open, gap] = [o.timeout, o.reconnectionDelayMax];
    s.io.timeout = (v) => { open = v; };
    s.io.reconnectionDelayMax = (v) => { gap = v; };
    s.times = () => [open / 1000, gap / 1000];
    s.disconnect = () => { if (s.connected) { s.connected = false; s.emit('disconnect', 'io client disconnect'); } return s; };
    s.connect = () => { s.made += 1; return s; };
    s.up = () => { s.connected = true; s.emit('connect'); };
    return s;
  };
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  const { debug } = console;
  console.debug = () => {};
  const pass = (sec) => mock.timers.tick(sec * 1000);
  const hear = () => { s.io.emit('packet'); s.emit('remoteValue', BLOCK); };
  const log = [];
  const named = [];
  const channel = connectLiveValue('https://show.example.invalid/e', (b, why) => named.push(b?.title ?? why), (e) => log.push(Object.values(e).join(' ')));
  await new Promise((r) => { setImmediate(() => setImmediate(r)); });
  check('a try may take 5 s, then 10 s, then 20 s: a slow link gets there too', [0, 3, 4, 7, 8, 40].map(openMs), [5000, 5000, 10_000, 10_000, 20_000, 20_000]);
  const first = s.times();
  const row = [1, 4, 8, 12, 13].map((n) => { s.emit('connect_error', new Error('timeout')); s.io.emit('reconnect_attempt', n); return s.times(); });
  check('the library gets the times of each try', [first, ...row], [[5, 5], [5, 5], [10, 5], [20, 5], [20, 5], [20, 30]]);
  pass(3);
  s.up();
  check('open again: the next loss begins with the short times', s.times(), [5, 5]);
  hear();
  check('the log: one failure of a row, how many tries it took, and the first block', log, ['fail timeout', 'open start 6 3000', 'block 0 true']);
  check('who is paid: silence at each failure, then the block', named, [...Array(5).fill('silent'), BLOCK.title]);

  pass(6); hear(); pass(1);
  channel.wake('play', 0);
  pass(4); hear(); pass(9);
  check('PLAY on a channel that speaks: no new connection, also 12 s later', s.made, 1);
  hear();
  const left = Date.now();
  pass(60);
  channel.wake('back', left); channel.wake('play', left);
  check('away for a minute and nothing heard: one new connection for the return and PLAY', [s.made, s.connected], [2, false]);
  pass(4);
  channel.wake('play', left);
  check('...and PLAY again while it is on its way: none', s.made, 2);
  s.up(); hear();
  const leftAgain = Date.now();
  pass(1);
  channel.wake('back', leftAgain);
  check('away for a second, right after it connected', s.made, 3);
  s.up(); hear(); pass(1);
  channel.wake('back', Date.now() - 500);
  const early = s.made;
  pass(3); const still = s.made; pass(1);
  check('a return that is too early for a new one: looked at again when its 5 s are over', [early, still, s.made], [3, 3, 4]);
  s.up(); pass(6);
  const gone = Date.now();
  pass(60); hear(); // what came while the page slept
  channel.wake('back', gone);
  pass(0.5); hear(); // and the last of it
  const fooled = s.made;
  pass(12);
  check('the page wakes with old words of a dead channel: it is found out 12 s later', [fooled, s.made], [4, 5]);
  s.emit('connect_error', new Error('refused')); pass(0.3);
  for (let i = 0; i < 12; i++) { channel.wake('back', gone); pass(0.1); s.emit('connect_error', new Error('refused')); }
  check('a server that refuses, and 12 returns in 1.2 s: one try in a second', s.made, 6);
  s.up();
  pass(20);
  channel.wake('play', 0);
  channel.wake('play', 0);
  channel.close();
  pass(60);
  channel.wake('play', 0);
  check('closed: nothing more, also not what was to come later', s.made, 7);
  mock.timers.reset();
  console.debug = debug;
}

if (failures) {
  console.error(`\n${failures} live-block check(s) FAILED.`);
  process.exit(1);
}
console.log('\nAll live-block checks passed.');
