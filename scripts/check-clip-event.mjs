// A listener clip on Nostr (kind 35333): what the app writes and what it makes of its
// own events (lib/nostr/clip-event.ts, import-free; PC20-Nostr pc20-clips.md).
//
//   npm run check:clipevent
//
// WHY. The event is public and signed by the maker's own key, and a delete of one is a
// request only. So a wrong tag stays on relays, and "not saved" said about a clip that IS
// saved hides a public event from its maker.
//
// WHAT IT PINS:
//   1. The exact tags of a save: two one-element `i` tags, both `k` tags, decimal seconds, one
//      `r`, an empty content, and NO amount, zap, boost or owner tag.
//   2. A tombstone carries both `k` tags (a reader's query asks for them) and no episode,
//      times or link; the kind 5 names the address and the kind.
//   3. `classifyClipEvent`: the spec's test data (pc20-clips.md, "Test data").
//   4. `clipEventIsCurrent`: a new title, time or LINK reads as changed; a new alt, client
//      or time of signing does not.
//   5. `ownClipEvents` + `clipNostrState`: newest wins in any order, a tombstone or the
//      maker's own kind 5 deletes, another key's does not, a later save brings it back, and
//      an incomplete read that found nothing is `unknown`, never `none`.
//   6. The switch needs both `NEXT_PUBLIC_CLIPS` and `NEXT_PUBLIC_CLIP_EVENTS`, exactly `on`.
//   7. `relayRefusal`: a relay's words are cut and stay on one line.
import { spawnSync } from 'node:child_process';
import {
  CLIP_EVENT_KIND, buildClipDelete, buildClipTemplate, buildClipTombstone, classifyClipEvent, clipAddress,
  clipEventIsCurrent, clipNostrState, clipSeconds, ownClipEvents, relayRefusal,
} from '../lib/nostr/clip-event.ts';
import { deletedByKind5, newerThan } from '../lib/nostr/playlist-event.ts';
import { importFreeProblems, explainImportFree } from './import-free.mjs';

let failed = 0;
const check = (name, cond) => { if (cond) console.log('  ok   ' + name); else { console.error('  ✗ ' + name); failed++; } };
const same = (name, got, want) => {
  const a = JSON.stringify(got); const b = JSON.stringify(want);
  check(a === b ? name : `${name}\n      got  ${a}\n      want ${b}`, a === b);
};

for (const f of ['lib/nostr/clip-event.ts', 'lib/clips-flag.ts']) {
  const p = importFreeProblems(f);
  if (p.length) { explainImportFree(f, p); failed++; } else console.log(`  ok   ${f} import-free`);
}

const ME = 'a'.repeat(64);
const OTHER = 'b'.repeat(64);
const client = ['client', 'BoostMeBitch'];
const draft = (o = {}) => ({
  id: 'a1b2c3d4e5', title: 'Why the feed\nis the source', feedGuid: 'C90E609A-df1e-596a-bd5e-57bcc8aad6cc',
  itemGuid: 'https://Example.com/Ep?x=1 ', startSec: 754.5, endSec: 812, url: 'https://alpha.example/clip/a1b2c3d4e5',
  publishedAt: 1766250000, alt: 'Podcast clip: x', ...o,
});

// 1
const ev = buildClipTemplate(draft(), 1766257200, client);
same('a save: the exact event', ev, {
  kind: 35333, created_at: 1766257200,
  tags: [
    ['d', 'a1b2c3d4e5'], ['title', 'Why the feed is the source'],
    ['i', 'podcast:item:guid:https://Example.com/Ep?x=1 '], ['i', 'podcast:guid:c90e609a-df1e-596a-bd5e-57bcc8aad6cc'],
    ['k', 'podcast:item:guid'], ['k', 'podcast:guid'], ['start', '754.5'], ['end', '812'],
    ['r', 'https://alpha.example/clip/a1b2c3d4e5'], ['published_at', '1766250000'], client, ['alt', 'Podcast clip: x'],
  ],
  content: '',
});
check('no payment mark and no name tag', !ev.tags.some((t) => ['amount', 'zap', 't', 'p', 'e', 'q'].includes(t[0])));
check('no published_at when the date is unknown', !buildClipTemplate(draft({ publishedAt: null }), 1, client).tags.some((t) => t[0] === 'published_at'));
same('seconds: two decimals, no exponent, no float dust', [0, 60, 61.1 + 0.2, 10_000_000].map(clipSeconds), ['0', '60', '61.3', '10000000']);

// 2
const tomb = buildClipTombstone('a1b2c3d4e5', 1766260800, client);
check('the tombstone keeps both k tags', tomb.tags.filter((t) => t[0] === 'k').map((t) => t[1]).join() === 'podcast:item:guid,podcast:guid');
check('...and names no episode, time or link', !tomb.tags.some((t) => ['i', 'start', 'end', 'r', 'published_at'].includes(t[0])));
const del = buildClipDelete(ME, 'a1b2c3d4e5', 1766260800, client);
same('the kind 5', [del.kind, del.tags[0], del.tags[1]], [5, ['a', `35333:${ME}:a1b2c3d4e5`], ['k', '35333']]);

// 3
const spec = (edit = (t) => t, kind = CLIP_EVENT_KIND) => ({ kind, tags: edit(ev.tags.map((t) => [...t])) });
const set = (name, v) => (tags) => tags.map((t) => (t[0] === name ? [name, v] : t));
const form = (e) => classifyClipEvent(e).form;
const c1 = classifyClipEvent(spec());
check('the save reads back as a clip of 57.5 s', c1.form === 'clip' && c1.endSec - c1.startSec === 57.5);
same('the i tags in the other order are the same clip', classifyClipEvent(spec((t) => [...t].reverse())), c1);
check('the tombstone is deleted', form(tomb) === 'deleted');
check('a "deleted" with no podcast k tag is another app\'s', form({ kind: CLIP_EVENT_KIND, tags: [['d', 'x'], ['deleted', '1']] }) === 'refused');
for (const [n, e] of [
  ['end = start', spec(set('end', '754.5'))], ['start 12:34', spec(set('start', '12:34'))], ['start -1', spec(set('start', '-1'))],
  ['start 1e3', spec(set('start', '1e3'))], ['no title', spec(set('title', ' '))], ['no d', spec((t) => t.filter((x) => x[0] !== 'd'))],
  ['no item GUID', spec((t) => t.filter((x) => !x[1]?.startsWith('podcast:item:guid:')))],
  ['a second item GUID', spec((t) => [...t, ['i', 'podcast:item:guid:other']])],
  ['a d and a title alone', { kind: CLIP_EVENT_KIND, tags: [['d', 'x'], ['title', 'y']] }], ['another kind', spec(undefined, 1)],
]) check(`refused: ${n}`, form(e) === 'refused');

// 4
const cur = (o) => clipEventIsCurrent(ev, draft(o));
check('current: the same clip', cur());
check('current: a new alt and date do not count', cur({ alt: 'other', publishedAt: 5 }));
check('changed: title', !cur({ title: 'Other' }));
check('changed: start', !cur({ startSec: 754 }));
check('changed: the link moved', !cur({ url: 'https://www.boostmebuddy.com/clip/a1b2c3d4e5' }));

// 5
const deps = { newerThan, deletedByKind5 };
const sign = (t, id, pubkey = ME) => ({ ...t, id, pubkey });
const v1 = sign(ev, 'f1');
const v2 = sign(buildClipTemplate(draft({ title: 'Two' }), 1766257300, client), 'f2');
const tb = sign(tomb, 'f3');
const k5 = sign(del, 'f4');
const D = 'a1b2c3d4e5';
const state = (events, k5s, complete = true, o = {}) => clipNostrState(ownClipEvents(events, k5s, ME, deps).get(D), complete, draft(o));
check('saved', state([v1], []) === 'saved');
check('the newest version wins, also when the old one comes last', state([v2, v1], [], true, { title: 'Two' }) === 'saved' && state([v2, v1], []) === 'changed');
check('a tombstone: not saved', state([tb, v1], []) === 'none');
check('the kind 5 alone: not saved', state([v1], [k5]) === 'none');
check('another key\'s kind 5 deletes nothing', state([v1], [{ ...k5, pubkey: OTHER }]) === 'saved');
check('another key\'s event is not ours', state([{ ...v1, pubkey: OTHER }], []) === 'none');
const again = sign(buildClipTemplate(draft(), 1766260801, client), 'f5');
check('a save after the delete is saved again', state([tb, again], [k5]) === 'saved');
check('only a kind 5 left: its time is the base of the next version', ownClipEvents([], [k5], ME, deps).get(D)?.at === 1766260800);
check('nothing found on a whole read: none', state([], []) === 'none');
check('nothing found, a relay did not answer: unknown', state([], [], false) === 'unknown');
check('found beats a relay that did not answer', state([v1], [], false) === 'saved');
const junk = { ...v1, id: 'f6', created_at: v1.created_at + 1, tags: [['d', D], ['title', 'x']] };
check('a version the reader refuses still reads as there, changed', state([v1, junk], []) === 'changed');
check('address', clipAddress(ME, D) === `35333:${ME}:${D}`);

// 6
const flag = (env) => spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', '--input-type=module', '-e',
  `import { CLIP_EVENTS_ON } from '${new URL('../lib/clips-flag.ts', import.meta.url).href}'; console.log(CLIP_EVENTS_ON);`],
{ env: { PATH: process.env.PATH, ...env }, encoding: 'utf8' }).stdout.trim();
same('the switch', [
  flag({}), flag({ NEXT_PUBLIC_CLIP_EVENTS: 'on' }), flag({ NEXT_PUBLIC_CLIPS: 'on' }),
  flag({ NEXT_PUBLIC_CLIPS: 'on', NEXT_PUBLIC_CLIP_EVENTS: '1' }), flag({ NEXT_PUBLIC_CLIPS: 'on', NEXT_PUBLIC_CLIP_EVENTS: 'on' }),
], ['false', 'false', 'false', 'false', 'true']);

// 7
same('a relay that refuses, in its own words', relayRefusal('wss://relay.example/', 'blocked: kinds not supported'), 'relay.example: kinds not supported');
same('...that did not answer', relayRefusal('wss://relay.example', 'publish timed out'), 'relay.example: no answer');
same('...that was not there', relayRefusal('wss://relay.example', 'connection failed'), 'relay.example: could not connect');
check('...and a long answer is cut, on one line', relayRefusal('wss://r.example', `error: ${'x\n'.repeat(500)}`).length < 130 && !relayRefusal('wss://r.example', 'a\nb').includes('\n'));

console.log(failed ? `\n${failed} failed` : '\nclip events: all good');
process.exit(failed ? 1 : 0);
