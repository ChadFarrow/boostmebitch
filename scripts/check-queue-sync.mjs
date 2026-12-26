// "Sync my queue" (alpha only): the join of one Up Next between two devices.
//
// Usage:
//   npm run check:queuesync
//
// WHAT IT GUARDS. The list is one replaceable event that every device of a person writes, and
// losing an episode out of somebody's queue is the worst thing this can do. It is also silent:
// nothing on a relay says what the list held before. So this runs whole DEVICES against one
// pretend relay (`device`, `sync`): two at once, an old copy, one that was offline, a list from
// the future, a full queue, a closed one, a bad payload. The spec's own vectors run against the
// same file in `check:queuevectors`; what is only this app's is here: how a change on screen
// becomes a line of the log, and how a list becomes the rows again.
// The wiring (relays, the signer, the store) is `npm run e2e:queuesync`.
import { readFileSync } from 'node:fs';
import { addedTo, entriesOf, firstLog, gather, isOwnQueue, joinRows, keepNotes, logChange, mayPublish, newest, notesToOpen, noteText, opensQuietly, pairKey, plan, readLog, removalsInDoubt, relayWord, settle, wholeLog } from '../lib/queue-sync.ts';
import { explainImportFree, importFreeProblems } from './import-free.mjs';

let failures = 0;
const eq = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failures += 1;
  console.log(`  ${ok ? 'ok   ' : 'FAIL '} ${label}${ok ? '' : `: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`);
};

const ME = 'a1'.repeat(32);
let clock = 1_800_000_000;
let ids = 0;
const newId = () => `c${++ids}`;
/** 'a' is episode a of show f; 'a@g' of show g; '-a' stays on this device. */
const pair = (s) => { if (s.startsWith('-')) return null; const [itemGuid, feedGuid = 'f'] = s.split('@'); return { feedGuid, itemGuid }; };
const name = (p) => (p.feedGuid === 'f' ? p.itemGuid : `${p.itemGuid}@${p.feedGuid}`);

/** One relay, which keeps the newest event as a relay does. */
const relay = () => ({ event: null, plaintext: null });
const store = (r, event, plaintext) => { if (!r.event || newest([r.event, event]) === event) { r.event = event; r.plaintext = plaintext; } };

/** A device: the rows it shows, its log, its mark, and the press of the switch that waits. */
const device = (...rows) => ({ rows, log: [], mark: null, turn: null, staleSince: null });
const on = (d) => { d.log = firstLog(d.rows.map(pair), { now: clock, newId }); d.turn = 'on'; return d; };
const change = (d, rows, moved) => {
  d.log = logChange(d.log, d.rows.map(pair), rows.map(pair), { now: clock, newId, moved: moved ? pair(moved) : null });
  d.rows = rows;
};
/** One cycle: read, plan, show, and (unless `hold`) publish. `hold` returns what it would send. */
function sync(d, r, { read = { event: r.event, plaintext: r.plaintext }, hold = false } = {}) {
  const p = plan({ now: clock, pubkey: ME, read, mark: d.mark, staleSince: d.staleSince, log: d.log, turn: d.turn });
  if (p.status === 'stale') { d.staleSince ??= clock; if (p.resend) store(r, p.resend, d.markText); return p.status; }
  d.staleSince = null;
  d.log = p.log;
  if (p.queue) d.rows = joinRows(d.rows.map((x) => ({ row: x, pair: pair(x) })), p.queue, name);
  if (read?.event && (!d.mark || newest([d.mark, read.event]) === read.event)) { d.mark = read.event; d.markText = read.plaintext; }
  if (p.status === 'idle') d.turn = null;
  if (!p.publish) return p.status;
  const { changes, plaintext, ...t } = p.publish;
  const event = { ...t, pubkey: ME, content: plaintext, id: (++ids).toString(16).padStart(8, '0').padEnd(64, '7') };
  const send = () => {
    if (!mayPublish({ read: read?.event ?? null, latest: r.event })) return 'again';
    store(r, event, plaintext);
    ({ log: d.log, mark: d.mark } = settle({ log: d.log, mark: d.mark, event, changes, okAt: clock }));
    d.markText = plaintext; d.turn = null;
    return 'publish';
  };
  return hold ? send : send();
}
const list = (r) => entriesOf(r.plaintext)?.map(name);
/** Everybody looks until nothing is left to say. */
const settleAll = (r, ...ds) => { for (let i = 0; i < 6; i++) { clock += 40; for (const d of ds) sync(d, r); } };

console.log('\n1. The first join');
{
  const r = relay(); const phone = on(device('a', 'b')); const mac = on(device('b', 'c'));
  sync(phone, r); clock += 5; sync(mac, r); clock += 5; sync(phone, r);
  eq('the second device puts its own under the first, with no doubles', list(r), ['a', 'b', 'c']);
  eq('...and both show that', [phone.rows, mac.rows], [['a', 'b', 'c'], ['a', 'b', 'c']]);
  settleAll(r, phone, mac);
  eq('then nothing waits any more', [phone.log.length, mac.log.length], [0, 0]);
  eq('how many it added', addedTo([pair('a'), pair('b')], entriesOf(r.plaintext)), 1);
}
{
  const r = relay(); const phone = on(device()); sync(phone, r);
  eq('an empty queue is sent too: another app looks for the event', [r.event?.kind, r.plaintext], [32334, '']);
  eq('its address is this app\'s own queue', r.event?.tags[0], ['d', 'boostmebitch']);
  const mac = on(device('a')); clock += 5; sync(mac, r); clock += 5; sync(phone, r);
  eq('...and what the other device has comes', phone.rows, ['a']);
}
{
  const r = relay(); const phone = on(device(...Array.from({ length: 50 }, (_, i) => `p${i}`))); const mac = on(device(...Array.from({ length: 40 }, (_, i) => `m${i}`)));
  sync(phone, r); clock += 5; sync(mac, r); clock += 5; sync(phone, r);
  eq('50 and 40 are 90: nothing is cut', [list(r).length, phone.rows.length, mac.rows.length], [90, 90, 90]);
}

console.log('\n2. The same change does not come back');
{
  const r = relay(); const phone = on(device('a', 'b', 'c')); sync(phone, r); const mac = on(device()); clock += 5; sync(mac, r); settleAll(r, phone, mac);
  change(phone, ['b', 'c']); sync(phone, r); clock += 5; sync(mac, r);
  eq('an episode that ended here goes there', mac.rows, ['b', 'c']);
  change(mac, ['b', 'c', 'd']); sync(mac, r); settleAll(r, phone, mac);
  eq('...and stays away after the other device wrote', [phone.rows, mac.rows], [['b', 'c', 'd'], ['b', 'c', 'd']]);
  change(mac, ['b', 'd', 'c'], 'd'); sync(mac, r); clock += 5; sync(phone, r);
  eq('a move', phone.rows, ['b', 'd', 'c']);
}

console.log('\n3. Both at the same moment');
{
  const r = relay(); const phone = on(device('a', 'b', 'c')); sync(phone, r); const mac = on(device()); clock += 5; sync(mac, r); settleAll(r, phone, mac);
  change(phone, ['a', 'b', 'c', 'x']); change(mac, ['b', 'c', 'y']);
  const one = sync(phone, r, { hold: true }); const two = sync(mac, r, { hold: true });
  one(); eq('the slower one sees the newer list and starts again', two(), 'again');
  sync(mac, r); settleAll(r, phone, mac);
  eq('nothing is lost and nothing comes back', [list(r), phone.rows, mac.rows], [['b', 'c', 'x', 'y'], ['b', 'c', 'x', 'y'], ['b', 'c', 'x', 'y']]);
}
{
  // The same, but neither saw the other: the later event stands on the relay.
  const r = relay(); const phone = on(device('a', 'b')); sync(phone, r); const mac = on(device()); clock += 5; sync(mac, r); settleAll(r, phone, mac);
  change(phone, ['a', 'b', 'x']); change(mac, ['b']);
  const was = { event: r.event, plaintext: r.plaintext };
  sync(phone, r); const lost = { event: r.event, plaintext: r.plaintext };
  r.event = was.event; r.plaintext = was.plaintext; clock += 1; sync(mac, r);
  eq('the add is not in the event that stands', [list(lost), list(r)], [['a', 'b', 'x'], ['b']]);
  phone.mark = r.event; settleAll(r, phone, mac);
  eq('...so the phone sends it again, and the delete stays', [list(r), mac.rows], [['b', 'x'], ['b', 'x']]);
}

console.log('\n4. Offline, and old copies');
{
  const r = relay(); const phone = on(device('a', 'b', 'c')); sync(phone, r); const mac = on(device()); clock += 5; sync(mac, r); settleAll(r, phone, mac);
  change(phone, ['b', 'c']); change(phone, ['b', 'c', 'x']); clock += 7200; // no network
  change(mac, ['a', 'b']); sync(mac, r); clock += 60; sync(phone, r); settleAll(r, phone, mac);
  eq('a day of both devices is joined', [phone.rows, mac.rows], [['b', 'x'], ['b', 'x']]);
  const before = [...phone.rows];
  eq('no relay answers: nothing moves', [sync(phone, r, { read: null }), phone.rows], ['untrusted', before]);
  eq('"nothing there" where we know there is a list: nothing moves', [sync(phone, r, { read: { event: null, plaintext: null } }), phone.rows], ['stale', before]);
  eq('a payload that is no list: nothing moves', [sync(phone, r, { read: { event: { ...r.event, id: '0'.repeat(64), created_at: clock }, plaintext: '{"v":1}' } }), phone.rows], ['unopened', before]);
  change(phone, [...phone.rows, 'z']); phone.staleSince = null;
  const future = { ...r.event, id: '0'.repeat(64), created_at: clock + 86400 };
  eq('a list from tomorrow is shown, and nothing is sent over it', [sync(phone, r, { read: { event: future, plaintext: r.plaintext } }), phone.rows.includes('z'), phone.log.length > 0], ['ahead', true, true]);
}

console.log('\n5. Removed from Nostr');
{
  const r = relay(); const phone = on(device('a', 'b')); sync(phone, r); const mac = on(device()); clock += 5; sync(mac, r); settleAll(r, phone, mac);
  phone.turn = 'off'; phone.rows = ['a', 'b'];
  const p = plan({ now: clock, pubkey: ME, read: { event: r.event, plaintext: r.plaintext }, mark: phone.mark, log: phone.log, turn: 'off' });
  eq('the closed list holds nothing and says so', [p.publish.plaintext, p.publish.tags.at(-1)], ['', ['deleted', '1']]);
  store(r, { ...p.publish, id: 'f'.repeat(64), pubkey: ME, content: '' }, '');
  eq('the other device stops and keeps its queue', [sync(mac, r), mac.rows], ['closed', ['a', 'b']]);
  on(mac); sync(mac, r);
  eq('its switch opens the list again', [list(r), r.event.tags.some((t) => t[0] === 'deleted')], [['a', 'b'], false]);
}

console.log('\n6. A change on screen, as lines of the log');
const lines = (log) => log.map((c) => `${c.op} ${name(c.item)}${c.after ? ` < ${c.after.map(name).join(' ')}` : ''}`);
const step = (log, a, b, moved) => logChange(log, a.map(pair), b.map(pair), { now: clock, newId, moved: moved ? pair(moved) : null });
eq('added at the end', lines(step([], ['a'], ['a', 'b'])), ['add b']);
eq('ended, or skipped past two', lines(step([], ['a', 'b', 'c'], ['c'])), ['remove a', 'remove b']);
eq('CLEAR names each row that was seen', lines(step([], ['a', 'b'], [])), ['remove a', 'remove b']);
eq('moved up: under what stands above it, nearest first', lines(step([], ['a', 'b', 'c', 'd', 'e'], ['a', 'b', 'c', 'e', 'd'], 'e')), ['move e < c b a']);
eq('moved to the top', lines(step([], ['a', 'b'], ['b', 'a'], 'b')), ['move b < ']);
eq('three presses are one move', lines(step(step([], ['a', 'b', 'c'], ['a', 'c', 'b'], 'c'), ['a', 'c', 'b'], ['c', 'a', 'b'], 'c')), ['move c < ']);
eq('added and deleted before it was sent: the delete is enough', lines(step(step([], [], ['a']), ['a'], [])), ['remove a']);
eq('deleted and added again: both, so it goes to the end', lines(step(step([], ['a', 'b'], ['b']), ['b'], ['b', 'a'])), ['remove a', 'add a']);
eq('a row that stays on this device is in no line', lines(step([], ['a', '-p'], ['-p', 'b', 'a'], 'a')), ['add b', 'move a < b']);
{
  const sent = step([], [], ['a']).map((c) => ({ ...c, sent: [{ id: 'x', created_at: 1, okAt: 1 }] }));
  eq('what a relay has stays in the log until it is final', lines(step(sent, ['a'], [])), ['add a', 'remove a']);
}
eq('two shows with one episode guid are two rows', lines(step([], ['1'], ['1', '1@g'])), ['add 1@g']);

console.log('\n7. The rows on screen');
const rows = (have, want) => joinRows(have.map((x) => ({ row: x, pair: pair(x) })), want.map((x) => ({ ...pair(x), via: null })), (e) => `new ${name(e)}`);
eq('the list decides the order, and an unknown entry gets a row', rows(['a', 'b'], ['b', 'x', 'a']), ['b', 'new x', 'a']);
eq('a row that is on this device only stays under its neighbour', rows(['a', '-p', '-q', 'b'], ['b', 'a']), ['b', 'a', '-p', '-q']);
eq('...under the next one above when that went', rows(['a', 'b', '-p'], ['a', 'c']), ['a', '-p', 'new c']);
eq('...and on top when it stood there', rows(['-p', 'a'], ['a']), ['-p', 'a']);
eq('an empty list leaves only those', rows(['a', '-p'], []), ['-p']);
{ const a = { n: 1 }; eq('a row that is there keeps its object', joinRows([{ row: a, pair: pair('a') }], [{ feedGuid: 'F', itemGuid: 'a', via: null }], () => null)[0] === a, true); }

console.log('\n8. A log from disk');
eq('junk is no log', [readLog(null), readLog({}), readLog([null, 1, { id: 'x' }, { id: 'x', op: 'add', at: 1, item: { feedGuid: '', itemGuid: 'a' } }, { id: 'x', op: 'drop', at: 1, item: pair('a') }])], [[], [], []]);
eq('a good one comes back whole', readLog(JSON.parse(JSON.stringify(step([], ['a', 'b'], ['b', 'a'], 'b')))).length, 1);
{ const log = firstLog([pair('a')], { now: clock, newId });
  const all = wholeLog(log, ['b', '-p', 'a'].map(pair), { now: clock, newId });
  eq('a device that never synced: a row the log lost is an add again, before the others', all.map((c) => [c.op, c.item.itemGuid]), [['add', 'b'], ['add', 'a']]);
  eq('...and one that it names is not doubled', wholeLog(all, ['b', 'a'].map(pair), { now: clock, newId }).length, 2); }

console.log('\n9. By source');
{
  const me = 'a'.repeat(64); const e = (o) => ({ kind: 32334, pubkey: me, tags: [['d', 'boostmebitch']], ...o });
  eq('its own queue goes by kind, author and d', [e({}), e({ kind: 10334 }), e({ pubkey: 'b' }), e({ tags: [['d', 'onlyboosts-radio']] }), e({ tags: [] })].map((x) => isOwnQueue(x, me)), [true, false, false, false, false]);
}
{
  const words = (...whys) => whys.reduce((w, why) => relayWord(w, why), undefined);
  eq('a no of a relay is a no, whatever its words', ['blocked: kind 32334 is not taken here', 'restricted: x', 'auth-required: x', 'kinds not supported', ''].map((w) => words(w)), ['no', 'no', 'no', 'no', 'no']);
  eq('"not now" is a no the second time in a row', [words('error: x'), words('error: x', 'rate-limited: x'), words('error: x', null, 'error: x')], ['once', 'no', 'once']);
  eq('no answer, and "I have it", say nothing', [words('publish timed out'), words('relay connection closed'), words('connection timed out'), words('replaced: have newer event'), words('blocked: x', 'publish timed out'), words(null, 'duplicate: x')], [undefined, undefined, undefined, undefined, 'no', 'yes']);
  eq('a yes brings it back', words('blocked: x', null), 'yes');
  const q = { pubkey: 'a'.repeat(64), d: 'boostmebitch' };
  const e = (id, created_at) => ({ id, created_at, kind: 32334, pubkey: q.pubkey, tags: [['d', q.d]] });
  const say = (relay, events, refuses = false) => ({ relay, events, done: true, refuses });
  eq('one that refuses is never behind, and what it holds counts', [gather({ ...q, answers: [say('a', [e('1', 2)]), say('no', [], true)] }).resendTo, gather({ ...q, answers: [say('a', [e('1', 2)]), say('no', [e('2', 3)], true)] })], [[], { event: e('2', 3), trusted: true, resendTo: ['a'] }]);
  eq('its "none" proves no empty queue', [gather({ ...q, answers: [say('no', [], true)] }).trusted, gather({ ...q, answers: [say('a', []), say('no', [], true)] }).trusted], [false, true]);
}
{
  const pubkey = 'a'.repeat(64); const x = { feedGuid: 'f', itemGuid: 'x' };
  const tag = ['i', 'podcast:item:guid:x', '', 'podcast:guid:f'];
  const P = { id: 'b'.repeat(64), sig: '', content: 'x', kind: 32334, pubkey, created_at: 1000, tags: [['d', 'boostmebitch']] };
  const log = [{ id: '1', op: 'remove', item: x, at: 900, sent: [{ id: P.id, created_at: 1000, okAt: 1000 }] }];
  const r = plan({ now: 1005, pubkey, mark: P, log, read: { event: P, plaintext: JSON.stringify([tag]) } });
  eq('a removal that is in the event just read does not remove again what came back in it', [r.status, r.queue.length, r.log.length], ['idle', 1, 1]);
}
{
  // Each note costs one request to the signer. Which ones are worth it, and what a start is.
  const pubkey = 'a'.repeat(64); const now = 2_000_000; const DAY = 86_400;
  const n = (c, o = {}) => ({ id: c.repeat(64), sig: '', content: 'x', kind: 8334, pubkey, created_at: now - 60, tags: [], ...o });
  const open = (events, taken = [], log = [], text = JSON.stringify(taken.map((c) => ['taken', c.repeat(16), '1000000']))) => notesToOpen({ events, text, log, pubkey, now }).map((e) => e.id[0]).join('');
  eq('a note is opened when the list did not take it, the oldest first', open([n('1'), n('2', { created_at: now - 90 }), n('3')], ['3']), '21');
  eq('not one of another person or kind, an old one, or one from the future', open([n('1', { pubkey: 'b' }), n('2', { kind: 1 }), n('3', { created_at: now - 30 * DAY }), n('4', { tags: [['expiration', String(now)]] }), n('5', { created_at: now + 601 })]), '');
  eq('a list that did not open says nothing about its notes', open([n('1')], [], [], null), '');
  const gone = (at) => [{ id: 'x', op: 'remove', item: { feedGuid: 'f', itemGuid: 'x' }, at }];
  eq('a taken one only for a deletion from before its press', [open([n('1')], ['1'], gone(now - 100)), open([n('1')], ['1'], gone(now - 50))], ['1', '']);
  // The signer is asked for each note one time, however many there are: 500, none of them for this queue.
  const many = Array.from({ length: 500 }, (_, i) => n('0', { id: String(i).padStart(64, '0'), created_at: now - 5000 + i }));
  const todo = (said, events = many) => notesToOpen({ events, text: '[]', log: [], pubkey, now, said });
  let said = {}; const asked = [];
  for (let i = 0; i < 100; i++) {
    const some = todo(said).slice(0, 20);
    if (!some.length) break;
    for (const e of some) { asked.push(e.id); said = keepNotes({ ...said, [e.id]: { at: e.created_at, text: '', openedAt: now } }, now); }
  }
  eq('500 notes for another queue: the newest 300 are opened, each one time, and then none', [asked.length, new Set(asked).size, asked.includes(many[199].id), todo(said).length], [300, 300, false, 0]);
  const older = many.map((e) => ({ ...e, id: `f${e.id.slice(1)}`, created_at: e.created_at - 9000 }));
  eq('...nor one that is too old to be remembered beside them', todo(said, older).length, 0);
  const some = todo({});
  eq('with nobody at the screen 60 in an hour, and what did not open waits 5 minutes', [
    opensQuietly(some, {}, now).length,
    opensQuietly(some, Object.fromEntries(many.slice(0, 50).map((e) => [e.id, { at: e.created_at, text: '', openedAt: now - 10 }])), now).length,
    opensQuietly(some, {}, now, 55).length,
    ...[299, 300].map((s) => opensQuietly([n('1')], { [n('1').id]: { at: now, text: null, openedAt: now - s, fails: 1 } }, now).length),
  ], [60, 10, 5, 0, 1]);
  const failed = (fails, s = 400) => ({ [n('1').id]: { at: now - 60, text: null, openedAt: now - s, fails } });
  const ids = (events, s) => notesToOpen({ events, text: '[]', log: [], pubkey, now, said: s }).map((e) => e.id[0]).join('');
  eq('one that did not open comes after the newer ones, however often, and a press asks for it again',
    [1, 3, 9].map((k) => ids([n('1'), n('2', { created_at: now - 9 })], failed(k))), ['21', '21', '21']);
  eq('...with nobody at the screen after three times once a day', [failed(2), failed(3), failed(3, DAY)].map((s) => opensQuietly([n('1')], s, now).length), [1, 0, 1]);
  const add = JSON.stringify([['action', 'add'], ['a', `32334:${pubkey}:boostmebitch`], ['i', 'podcast:item:guid:x', '', 'podcast:guid:917393e3-1b1e-5cef-ace4-edaa54e1f810']]);
  eq('only the text of an add note for this queue stays on the device', [add, add.replace('boostmebitch', 'other'), 'twelve words of a wallet', '["not","tags"]', add + ' '.repeat(4000)].map((x) => noteText(x, pubkey) === x), [true, false, false, false, false]);
  const P = { ...n('9'), kind: 32334 }; const T = JSON.stringify([['i', 'podcast:item:guid:x', '', 'podcast:guid:f'], ['taken', '1'.repeat(16), String(now - 60)]]);
  const doubt = (o = {}) => { const r = removalsInDoubt({ log: gone(now - 100), text: T, event: P, notes: [], gone: new Set(), now, ...o }); return [r.changes.size, r.tags.length]; };
  const read = (plaintext) => [{ event: n('1'), plaintext, openedAt: null }];
  eq('a deletion waits while a note that was taken after it is not read', [doubt(), doubt({ notes: read(null) })], [[1, 1], [1, 1]]);
  eq('...and no longer when it is read, when no relay has it, when the deletion is later, or in this list already',
    [doubt({ notes: read('[]') }), doubt({ gone: new Set(['1'.repeat(16)]) }), doubt({ log: gone(now - 50) }), doubt({ log: [{ ...gone(now - 100)[0], sent: [{ id: P.id, created_at: P.created_at, okAt: now }] }] })], [[0, 0], [0, 0], [0, 0], [0, 0]]);
  eq('one for an episode that is not on the list needs no wait', doubt({ text: JSON.stringify([['taken', '1'.repeat(16), String(now - 60)]]) }), [0, 0]);
  const rows = ['a', 'b'].map(pair); const o = { now, newId, moved: rows[0] };
  const line = logChange([], rows, rows, o);
  eq('a start of the first row is one line that is no change', line.map((c) => [c.op, c.after, c.still]), [['move', [], true]]);
  eq('...and a second start does not make two', logChange(line, rows, rows, o).length, 1);
  const moved = logChange([], ['b', 'a'].map(pair), rows, o);
  eq('...and one after a move that waits is still that move', logChange(moved, rows, rows, o).map((c) => [c.op, c.after, c.still]), [['move', [], undefined]]);
  eq('a start from the middle is a change', logChange([], ['b', 'a'].map(pair), rows, o).map((c) => [c.op, c.after, c.still]), [['move', [], undefined]]);
}
const src = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const run = src('lib/queue-sync-run.ts');
const event = src('lib/nostr/queue-list.ts');
const fn = (text, name) => text.slice(text.indexOf(`function ${name}(`)).split('\n}\n')[0];
eq('outside alpha nothing starts', /if \(!IS_ALPHA\) return;/.test(fn(run, 'startQueueSync')), true);
eq('...and no change is logged', /if \(!IS_ALPHA/.test(fn(src('lib/queue-log.ts'), 'noteQueueChange')), true);
eq('outside alpha no switch reads as on', /if \(!IS_ALPHA\) return 'off';/.test(event), true);
eq('it starts, stops and changes no sound', /setPlaying|togglePlay|\.play\(|isPlaying: true|current:|requestSeek/.test(run), false);
eq('...and never touches the payment code', /v4v/.test(run + event), false);
eq('never on a relay of coinos.io', /NEVER = .*coinos/.test(event) && /filter\(\(r\) => !NEVER\.test/.test(event) && !/wss:\/\/[^'"]*coinos/.test(event), true);
eq('the boost relay is named by this list only, and no other list of ours', ['favorites', 'mutes', 'settings-backup', 'wallet-backup', 'now-playing', 'follows', 'profile', 'playlists'].filter((f) => /BOOST_NOTE_RELAY|onlyboosts\.social/.test(src(`lib/nostr/${f}.ts`))), []);
eq('two pairs match in any letter case of the show', pairKey({ feedGuid: 'AB', itemGuid: 'A' }), 'ab\nA');
const problems = importFreeProblems('lib/queue-sync.ts');
if (problems.length) { failures += 1; console.error(explainImportFree('lib/queue-sync.ts', problems)); } else console.log('  ok    lib/queue-sync.ts imports nothing');

if (failures) { console.error(`\n${failures} queue sync check(s) FAILED.`); process.exit(1); }
console.log('\nAll queue sync checks passed.');
