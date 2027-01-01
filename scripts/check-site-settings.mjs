// The settings of one site on every device (alpha only): which change wins, what the first
// meeting asks, and what a note may do. `lib/nostr/site-settings.ts` holds the rules, and this
// runs that file. docs/nostr.md, "The settings of a site".
//
// Usage:
//   npm run check:sitesettings
//
// WHAT IT GUARDS, each silent and with no history to get it back from:
//   - one time for all settings: a theme from the phone undoes an amount from the computer;
//   - a clock that runs ahead wins for ever, or two devices answer each other without end;
//   - a device with other settings is overwritten, or overwrites, without a question;
//   - a value that no control could write reaches the disk, or a newer version's field is lost;
//   - streaming goes on by a press on another device.
// The wiring (reads, signer, controls) is `npm run e2e:sitesettings`.
import { readFileSync } from 'node:fs';
import {
  CLOCK_AHEAD_MS, SHOW_CAP, TEXT_CAP, UNKNOWN_CAP,
  begin, changeAt, changed, fieldFinder, fieldsOf, freshRecord, join, meet, noteText, readDoc, readNote, readRecord, sentRecord, unsettled, valueOf, freed, joinRecord,
} from '../lib/nostr/site-settings.ts';
import { PLAYBACK_RATES } from '../lib/util.ts';
import { DEFAULT_STREAM_AMOUNT_PER_TRACK, DEFAULT_STREAM_RATE_PER_MIN, STREAM_AMOUNT_MAX_SATS, STREAM_AMOUNT_MIN_SATS, STREAM_RATE_MAX_PER_MIN } from '../lib/v4v/stream-ledger.ts';
import { explainImportFree, importFreeProblems } from './import-free.mjs';

let failures = 0;
// By content: the order in which a join lists the names says nothing.
const flat = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, flat(v[k])])) : Array.isArray(v) ? v.map(flat) : v);
const eq = (label, got, want) => {
  const [g, w] = [got, want].map((x) => JSON.stringify(flat(x)));
  if (g !== w) failures += 1;
  console.log(`  ${g === w ? 'ok   ' : 'FAIL '} ${label}${g === w ? '' : `: got ${g}, want ${w}`}`);
};

const src = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const boostMin = Number(/MIN_BOOST_SATS = (\d+)/.exec(src('components/boost-modal/amount-input.tsx'))?.[1]);
const L = {
  rates: PLAYBACK_RATES, rateMax: STREAM_RATE_MAX_PER_MIN, rateDflt: DEFAULT_STREAM_RATE_PER_MIN,
  amountMin: STREAM_AMOUNT_MIN_SATS, amountMax: STREAM_AMOUNT_MAX_SATS, amountDflt: DEFAULT_STREAM_AMOUNT_PER_TRACK, boostMin,
};
const find = fieldFinder(L);
const NOW = 1_790_000_000_000;
const AHEAD = NOW + 86_400_000;

console.log('\n1. The later change of each setting wins');
eq('each setting by its own time', join({ theme: ['light', NOW - 9], zap: [500, NOW - 90] }, { theme: ['dark', NOW - 50], zap: [900, NOW - 5] }, [], NOW),
  { doc: { theme: ['light', NOW - 9], zap: [900, NOW - 5] }, wait: ['theme'] });
eq('an old copy changes nothing, and what it lacks goes out again', join({ zap: [900, NOW - 5] }, { zap: [500, NOW - 90] }, [], NOW), { doc: { zap: [900, NOW - 5] }, wait: ['zap'] });
eq('the same on both sides: nothing to send', join({ zap: [900, NOW - 5] }, { zap: [900, NOW - 5] }, ['zap'], NOW), { doc: { zap: [900, NOW - 5] }, wait: [] });
eq('the same value with another time is no news', join({ zap: [900, NOW - 5] }, { zap: [900, NOW - 50] }, [], NOW).wait, []);
eq('"none" is a choice too', join({ zap: [900, NOW - 50] }, { zap: [null, NOW - 5] }, [], NOW).doc, { zap: [null, NOW - 5] });
eq('a setting that only the note has comes in', join({}, { zap: [900, NOW - 5] }, [], NOW), { doc: { zap: [900, NOW - 5] }, wait: [] });

console.log('\n2. Any order, any number of times: every device ends the same');
{
  const docs = [
    { theme: ['light', NOW - 9], zap: [500, NOW - 90], speed: [1.5, NOW - 7] },
    { theme: ['dark', NOW - 9], boost: [null, NOW - 3], 'speed:abc': [2, NOW - 1] },
    { zap: [700, AHEAD], theme: ['light', NOW - 90], queueSync: [true, NOW - 4] },
    { zap: [800, AHEAD + 5], boost: [400, NOW - 3], speed: [2, NOW - 8] },
  ];
  const j = (...list) => list.reduce((a, b) => join(a, b, [], NOW).doc, {});
  const all = j(...docs);
  const orders = [[3, 2, 1, 0], [1, 3, 0, 2], [2, 0, 3, 1], [0, 0, 1, 1, 2, 3, 2, 3]];
  eq('four devices in five orders', orders.map((o) => JSON.stringify(flat(j(...o.map((i) => docs[i])))) === JSON.stringify(flat(all))), orders.map(() => true));
}
{
  // Two devices send at the same moment: one event replaces the other on the relay.
  const dev = () => ({ ...freshRecord(), joined: true, doc: { theme: ['dark', NOW - 900] } });
  let a = changed(dev(), 'theme', 'light', NOW); let b = changed(dev(), 'zap', 500, NOW + 1);
  let note = a.doc; a = sentRecord(a, a.doc, { id: 'a', created_at: 1 }, NOW);
  note = b.doc; b = sentRecord(b, b.doc, { id: 'b', created_at: 1 }, NOW); // over A's
  let sends = 2;
  for (let i = 0; i < 6; i += 1) {
    for (const who of ['a', 'b']) {
      const r = who === 'a' ? a : b;
      const x = { ...r, ...join(r.doc, note, r.wait, NOW + 50) };
      if (x.wait.length) { note = x.doc; sends += 1; }
      const y = x.wait.length ? sentRecord(x, x.doc, { id: `${i}`, created_at: i }, NOW) : x;
      if (who === 'a') a = y; else b = y;
    }
  }
  eq('two sends at the same moment: both changes are on both devices', [a.doc, b.doc], [{ theme: ['light', NOW], zap: [500, NOW + 1] }, { theme: ['light', NOW], zap: [500, NOW + 1] }]);
  eq('...after one send more, and then it is quiet', sends, 3);
}

console.log('\n3. Clocks');
eq('a time a day ahead loses from a real one', join({ zap: [500, NOW - 90] }, { zap: [900, AHEAD] }, ['zap'], NOW).doc, { zap: [500, NOW - 90] });
eq('...but with no change of a person here, nothing is sent for it', join({ zap: [500, NOW - 90] }, { zap: [900, AHEAD] }, [], NOW).wait, []);
eq('...and with one, that goes out', join({ zap: [500, NOW] }, { zap: [900, AHEAD] }, ['zap'], NOW).wait, ['zap']);
eq('some minutes ahead is a normal clock', join({ zap: [500, NOW] }, { zap: [900, NOW + CLOCK_AHEAD_MS] }, [], NOW).doc.zap[0], 900);
eq('a clock behind still comes after what it replaces', changeAt(NOW, [1, NOW + 300]), NOW + 301);
eq('...but not after a time from a wrong clock', changeAt(NOW, [1, AHEAD]), NOW);

console.log('\n4. A note is input');
eq('its text comes back', readNote(noteText({ zap: [900, NOW] }, 'alpha', 'App')), { zap: [900, NOW] });
// "None" on streamed sats. A tab from before 2026-12-29 knows 'name' and 'anonymous' only, drops
// any other value and would go on with the name. So the note says Anonymous, and a mark beside it.
{
  const none = noteText({ streamName: ['none', NOW], zap: [900, NOW] }, 'alpha', 'App');
  const set = JSON.parse(none).set;
  eq('"None" in the note: an older version reads Anonymous', set.streamName, ['anonymous', NOW]);
  eq('...and this one reads None, with no mark left over', readNote(none), { streamName: ['none', NOW], zap: [900, NOW] });
  const from = (o) => readNote(JSON.stringify({ v: 1, site: 'alpha', app: 'App', set: { ...set, ...o } }));
  eq('...also after an older version sent it on unread', from({ zap: [21, NOW + 5] }).streamName, ['none', NOW]);
  eq('an older version chose My name later: the old mark says nothing', from({ streamName: ['name', NOW + 5] }), { streamName: ['name', NOW + 5], zap: [900, NOW] });
  eq('...or Anonymous later', from({ streamName: ['anonymous', NOW + 5] }).streamName, ['anonymous', NOW + 5]);
  eq('a mark that is not true says nothing', from({ streamNone: [1, NOW] }).streamName, ['anonymous', NOW]);
  eq('a record that an older tab wrote from that note is None too', readRecord(JSON.stringify({ ...freshRecord(), joined: true, doc: { streamName: ['anonymous', NOW], streamNone: [true, NOW] } })).doc, { streamName: ['none', NOW] });
  eq('a mark alone is no choice', readNote(JSON.stringify({ v: 1, set: { streamNone: [true, NOW] } })), {});
}
eq('a field from a newer version is carried on', readNote(noteText({ zap: [900, NOW], glow: [{ a: 1 }, NOW] }, 'alpha', 'App')), { zap: [900, NOW], glow: [{ a: 1 }, NOW] });
eq('...and through a change here', changed({ ...freshRecord(), joined: true, doc: readDoc({ glow: [[1], 5] }) }, 'theme', 'light', NOW).doc, { glow: [[1], 5], theme: ['light', NOW] });
eq('...and is not applied', valueOf({ glow: [1, 5] }, 'glow', find), undefined);
for (const [name, bad] of [['no JSON', '{'], ['null', 'null'], ['a list', '[]'], ['a newer format', '{"v":2,"set":{}}'], ['no settings', '{"v":1}'], ['a list of settings', '{"v":1,"set":[]}']]) {
  eq(`${name} is "cannot read", not "no settings"`, readNote(bad), null);
}
eq('a bad entry goes, the others stay', readDoc({ zap: [900, NOW], a: 5, b: [1], c: [1, 'x'], d: [1, -1], e: [1, null], f: ['x'.repeat(999), 5], 'g h': [1, 1], '?': [1, 1] }), { zap: [900, NOW] });
const evil = readDoc(JSON.parse(`{"__proto__":["x",5],"constructor":["y",5],"toString":["z",5],"zap":[900,${NOW}]}`));
eq('a name from the prototype is only a name', [Object.getPrototypeOf(evil), find('constructor'), find('toString'), find('__proto__'), ({}).x === undefined], [null, null, null, null, true]);
{
  const big = {}; for (let i = 0; i < 400; i += 1) { big[`speed:show${i}`] = [1.5, i]; big[`order:show${i}`] = ['oldest', i]; big[`new-thing-${i}`] = ['x'.repeat(50), i]; }
  const d = readDoc({ ...big, theme: ['light', 1] });
  const n = (p) => Object.keys(d).filter((k) => k.startsWith(p)).length;
  eq('the newest shows stay, and a list of them pushes out no setting', [n('speed:') <= SHOW_CAP, n('order:') <= SHOW_CAP, n('new-') <= UNKNOWN_CAP, !!d['speed:show399'], !!d['speed:show0'], d.theme], [true, true, true, true, false, ['light', 1]]);
  eq('the text stays small enough for a signer', noteText(d, 'alpha', 'App').length < TEXT_CAP + 1000, true);
  eq('...and a cut list is no change', join(d, d, [], NOW).wait, []);
}

console.log('\n5. The limits of each value are those of the screen');
const good = {
  theme: ['light', 'dark'], speed: PLAYBACK_RATES, boost: [null, boostMin, 5000], boostAll: [boostMin], zap: [boostMin], from: ['Ann?'], rail: ['nwc', 'spark', 'webln'],
  streamRate: [1, STREAM_RATE_MAX_PER_MIN], streamAmount: [STREAM_AMOUNT_MIN_SATS, STREAM_AMOUNT_MAX_SATS], streamUnit: ['rate', 'track'],
  postBoosts: [true, false], postAs: ['self', 'site'], streamName: ['name', 'anonymous', 'none'], sendPlaylists: [true], hideSpam: [true], newCount: [false],
  favView: ['recent/all/all', 'az/feeds/~music', 'recent/items/podcast'], place: [true, false],
};
const bad = {
  theme: ['blue', 1, null], speed: [0, 1.51, 99, '1', NaN], boost: [boostMin - 1, 1.5, -5, '500', 1e300], boostAll: [0], zap: [true], from: ['', 'x'.repeat(101), 5, 'a\nb'], rail: ['cash', null],
  streamRate: [0, STREAM_RATE_MAX_PER_MIN + 1, 1.5, '10'], streamAmount: [STREAM_AMOUNT_MIN_SATS - 1, STREAM_AMOUNT_MAX_SATS + 1], streamUnit: ['hour', 'both', 'none', null],
  postBoosts: [1, 'true'], postAs: ['other'], streamName: ['', 'site'], sendPlaylists: [null], hideSpam: [0], newCount: [2],
  favView: ['recent', 'new/all/all', 'az/all/<b>', 'az/all/'], place: ['on'],
};
const fields = fieldsOf(L);
eq('every setting has its vectors', [Object.keys(good), Object.keys(bad)], [Object.keys(fields), Object.keys(fields)]);
for (const name of Object.keys(fields)) {
  eq(name, [good[name].every((v) => fields[name].ok(v)), bad[name].some((v) => fields[name].ok(v)), fields[name].dflt === null || fields[name].ok(fields[name].dflt)], [true, false, true]);
}
eq('a show\'s own speed and order', [find('speed:abc').ok(1.5), find('speed:abc').ok(7), find('speed:abc').ok(null), find('order:abc').ok('oldest'), find('order:abc').ok('x'), find('speed:-5'), find('speed:'), find('volume:abc')], [true, false, true, true, false, null, null, null]);

console.log('\n6. The first meeting');
const dfl = Object.fromEntries(Object.entries(fields).map(([k, f]) => [k, f.dflt]));
const note = { theme: ['dark', NOW - 50], zap: [900, NOW - 50], speed: [1.5, NOW - 50] };
eq('a device where nothing was changed asks nothing', meet(dfl, note, find).ask, false);
eq('...but one that streams is asked about another amount, also at its default', meet({ ...dfl, streamRate: 10 }, { streamRate: [500, 1] }, find, ['streamRate']), { ask: true, differs: [{ name: 'streamRate', label: 'Streaming, each minute', there: '500 sats', here: '10 sats' }] });
eq('...and not about the same one', meet({ ...dfl, streamRate: 10 }, { streamRate: [10, 1] }, find, ['streamRate']).ask, false);
{
  const rate = (v) => ({ ...dfl, streamRate: v }); const there = { streamRate: [500, NOW] }; const f = ['streamRate'];
  const names = (...a) => unsettled(...a, find).map((d) => d.name);
  eq('after the meeting too: a streaming device that agreed on no amount is asked', unsettled(there, rate(10), [], f, find), [{ name: 'streamRate', label: 'Streaming, each minute', there: '500 sats', here: '10 sats' }]);
  eq('...not one that agreed, one that does not stream, the same amount, or another setting', [names(there, rate(10), f, f), names(there, rate(10), [], []), names(there, rate(500), [], f), names(note, dfl, [], f)], [[], [], [], []]);
}
{
  // Per minute and per track, both off (2026-12-29): the main switch under another name, so it
  // stays on its device. A value of another device over it would start payments here.
  const off = { ...dfl, streamUnit: 'none' }; const f = ['streamRate', 'streamAmount', 'streamUnit'];
  const track = { streamUnit: ['track', NOW - 50] };
  eq('both amounts off is not sent', begin({ ...off, zap: 500 }, null, true, NOW, find).doc.streamUnit, undefined);
  eq('...and does not take the place of what the other devices say, with either answer', [true, false].map((keep) => begin(off, track, keep, NOW, find).doc.streamUnit), [track.streamUnit, track.streamUnit]);
  eq('...and asks no question that no answer could settle', [meet(off, track, find, f), unsettled(track, off, [], f, find)], [{ ask: false, differs: [] }, []]);
  eq('a device that streams per minute is asked before another one makes it pay per track', unsettled(track, dfl, [], f, find), [{ name: 'streamUnit', label: 'Streaming pays', there: 'per track', here: 'per minute' }]);
  // "Both at once" was a choice for some days from 29 December 2026. A note or a disk can
  // still say it, and an older build can say it again. It is per minute, with its own time, so it
  // is no change here, asks nothing of a device that streams per minute, and is not sent again.
  const both = { streamUnit: ['both', NOW - 50] }; const minute = { streamUnit: ['rate', NOW - 50] };
  eq('"both" of an older version is per minute, from a note and from the disk', [readNote(JSON.stringify({ v: 1, set: both })), readRecord(JSON.stringify({ ...freshRecord(), joined: true, doc: both })).doc], [minute, minute]);
  eq('...and is no change and no question', (() => {
    const theirs = readNote(JSON.stringify({ v: 1, set: both }));
    return [join(minute, theirs, [], NOW), unsettled(theirs, dfl, [], f, find), meet(dfl, theirs, find, f).ask];
  })(), [{ ...join(minute, minute, [], NOW) }, [], false]);
  eq('a word that a version does not know is not taken, and is carried on', (() => {
    const theirs = { streamUnit: ['hour', NOW - 50] };
    return [valueOf(theirs, 'streamUnit', find), begin(dfl, theirs, true, NOW, find).doc.streamUnit, join({}, theirs, [], NOW).doc.streamUnit];
  })(), [undefined, ['hour', NOW - 50], ['hour', NOW - 50]]);
}
eq('...takes the note, and sends nothing', begin(dfl, note, false, NOW, find), { doc: note, wait: [] });
const phone = { ...dfl, theme: 'light', zap: 500, boost: 300 };
eq('another value on both sides: ask, in words', meet(phone, note, find), {
  ask: true,
  differs: [
    { name: 'theme', label: 'Theme', there: 'dark', here: 'light' },
    { name: 'speed', label: 'Speed', there: '1.5×', here: '1×' },
    { name: 'zap', label: 'Zap amount', there: '900 sats', here: '500 sats' },
  ],
});
eq('the same values: no question', meet({ ...dfl, zap: 900, speed: 1.5 }, note, find), { ask: false, differs: [] });
eq('"use the other device": its values stand, and what only this device has is sent', begin(phone, note, false, NOW, find), { doc: { ...note, boost: [300, NOW] }, wait: ['boost'] });
eq('"keep this device": its values go out, also a default that differs', begin(phone, note, true, NOW, find), { doc: { theme: ['light', NOW], zap: [500, NOW], speed: [1, NOW], boost: [300, NOW] }, wait: ['theme', 'speed', 'boost', 'zap'] });
eq('a value there from a wrong clock does not win from the answer', begin(phone, { zap: [900, AHEAD] }, true, NOW, find).doc.zap, [500, NOW]);
eq('a value there that this version cannot use stays', [meet(phone, { theme: ['blue', 5] }, find).ask, begin(phone, { theme: ['blue', 5] }, true, NOW, find).doc.theme], [false, ['blue', 5]]);
eq('no note yet, nothing changed: nothing to send', begin(dfl, null, false, NOW, find), { doc: {}, wait: [] });
{
  const first = begin(phone, null, false, NOW, find);
  eq('no note yet: all that this device holds, a default too', [first.doc.theme, first.doc.speed, first.doc.boostAll, first.wait.length], [['light', NOW], [1, NOW], undefined, Object.values(phone).filter((v) => v !== null).length]);
}

console.log('\n7. What a device keeps');
const rec = { joined: true, doc: { zap: [900, NOW], theme: ['light', NOW] }, wait: ['zap'], copy: { id: 'x', created_at: 5 }, synced: NOW, settled: ['zap'] };
eq('it comes back from the disk', readRecord(JSON.stringify(rec)), rec);
for (const [name, raw] of [['nothing', null], ['junk', '{'], ['a number', '5']]) eq(`${name}: a device that never met the note`, readRecord(raw), freshRecord());
eq('a wait for a setting that is not there goes', readRecord(JSON.stringify({ ...rec, wait: ['zap', 'gone', 5] })).wait, ['zap']);
eq('an agreement on a setting that is not there goes', readRecord(JSON.stringify({ ...rec, settled: ['zap', 'gone', 5] })).settled, ['zap']);
eq('a change during a send still waits', sentRecord(changed(rec, 'zap', 700, NOW + 5), rec.doc, rec.copy, NOW).wait, ['zap']);
eq('...and the others do not', sentRecord(rec, rec.doc, rec.copy, NOW).wait, []);

console.log('\n7b. What a "Don\'t post" boost writes by itself stays on the device');
{
  const mine = { ...freshRecord(), joined: true, doc: { rail: ['nwc', NOW - 900], theme: ['dark', NOW - 900] } };
  const kept = changed(mine, 'rail', 'spark', NOW, true);
  eq('the wallet is the new one here, and nothing waits to go out', [kept.doc.rail, kept.wait], [['spark', NOW], []]);
  eq('...after a reload too', readRecord(JSON.stringify(kept)), kept);
  const theirs = { rail: ['nwc', NOW - 900], theme: ['light', NOW - 5] };
  const met = join(kept.doc, theirs, kept.wait, NOW, kept.held);
  eq('another device changes something else: its value comes in, and this device still sends nothing', [met.doc, met.wait], [{ rail: ['spark', NOW], theme: ['light', NOW - 5] }, []]);
  eq('...where the same change with no hold goes out', join(kept.doc, theirs, [], NOW).wait, ['rail']);
  const beaten = joinRecord(kept, { rail: ['webln', NOW + 5], theme: ['dark', NOW - 900] }, NOW + 9);
  eq('another device changes the wallet later: that one wins, and nothing is held', [beaten.doc.rail, beaten.wait, beaten.held], [['webln', NOW + 5], [], []]);
  eq('...an older one leaves it held', joinRecord(kept, theirs, NOW).held, ['rail']);
  eq('a press on SYNC NOW, or the switch turned on, is the person\'s own: it goes out', [freed(kept).wait, freed(kept).held, freed(mine)], [['rail'], [], mine]);
  const next = changed(kept, 'theme', 'light', NOW + 5);
  eq('a change that a person makes goes out alone', next.wait, ['theme']);
  const sent = sentRecord(next, next.doc, { id: 'x', created_at: 1 }, NOW + 9);
  eq('...with the wallet in the same note, and then nothing is held', [sent.wait, sent.held ?? []], [[], []]);
  const again = changed(kept, 'rail', 'spark', NOW + 5);
  eq('a boost that posts pays from that wallet: now it goes out as ever', [again.wait, again.held ?? []], [['rail'], []]);
  eq('a change that waited before still waits', changed(changed(mine, 'rail', 'webln', NOW - 9), 'rail', 'spark', NOW, true).wait, ['rail']);
}

console.log('\n8. By source');
const run = src('lib/nostr/site-settings-run.ts'); const noteFile = src('lib/nostr/site-settings-note.ts');
const backup = src('lib/nostr/settings-backup.ts'); const beta = src('lib/beta.ts');
eq('on every site', /SYNCED_SITES: readonly string\[\] = \['alpha', 'beta', 'www'\];/.test(beta), true);
eq('SYNC NOW and the switch send what a "Don\'t post" boost kept, and the screen counts it', [
  /free\(npub\);\s*await inLine\(\(\) => look\(npub, !siteQuiet\(npub\)\)\);/.test(run), /if \(refill\) \{ free\(npub\); void inLine/.test(run),
  /r\.wait\.length \+ \(r\.held\?\.length \?\? 0\)/.test(src('components/nostr-auth/site-settings.tsx')), /if \(why === 'on' && !reads\) storage\.settingsWaiting\.free\(npub\);/.test(backup),
], [true, true, true, true]);
eq('without it nothing listens', /export function startSiteSettings\(\)[^{]*\{\n  if \(!SETTINGS_SITE\) return;/.test(run), true);
eq('no request without the site, the account and the switch', /siteOn = \(npub: string\) => !!SETTINGS_SITE && storage\.npub\.get\(\) === npub && storage\.nostrSync\.on\('settings', npub\);/.test(noteFile), true);
eq('the site\'s note has a name of its own', /SITE_SETTINGS_D_TAG = SETTINGS_SITE && `\$\{SETTINGS_D_TAG\}:\$\{SETTINGS_SITE\}`;/.test(backup), true);
eq('the rail of the shared note is not taken there', /settings\.railPref && !SETTINGS_SITE && take\('railPref'\)/.test(backup), true);
eq('streaming on or off, and the favorites choice, are no fields', [Object.keys(fields).filter((n) => /on$/i.test(n)), /setOn\(|setShowOn\(|favPrivacy/.test(run)], [[], false]);
eq('streaming on with the default there already is no choice of an amount', /quietly\(\(\) => \{ safeSet\(KEYS\.streamRate, String\(DEFAULT_STREAM_RATE_PER_MIN\)\); \}\);/.test(src('lib/storage.ts')), true);
const store = src('lib/storage.ts'); const nameWrites = [...store.matchAll(/(quietly\(\(\) => \{ )?safeSet\(KEYS\.streamName, (streamNameNow\(\)|kept)\)/g)];
eq('...nor is the name that stays when a boost choice changes', nameWrites.map((m) => !!m[1]), [true, true]);
eq('...nor a signer test that a person stops', /if \(state === 'on'\) placeChosen\(npub, false\);/.test(src('lib/use-nostr-sync.ts')), true);
eq('both amounts off here: nothing comes over it, nothing "waits" for it, and an answer does not send it', [
  /if \(staysHere\(name, here\)\) continue;/.test(run), /!staysHere\(n, here\) && !asks/.test(run), /if \(!staysHere\(name, v\)\) r = changed\(/.test(run)], [true, true, true]);
eq('"Anonymous" and "None" do not wait for the engine', /name in WAITS && !\(name === 'streamName' && \(v === 'anonymous' \|\| v === 'none'\)\)/.test(run), true);
eq('no :has in a selector: an older Firefox throws on it', /:has\(\[/.test(run + src('components/nostr-auth/site-settings.tsx')), false);
eq('no sound starts, and nothing is paid', /setPlaying|togglePlay|\.play\(|isPlaying: true|sendBoost|payInvoice|keysend/.test(run + noteFile), false);
eq('Amber is never asked by itself', /return kind !== 'amber' && /.test(noteFile), true);
const problems = importFreeProblems('lib/nostr/site-settings.ts');
if (problems.length) { failures += 1; console.error(explainImportFree('lib/nostr/site-settings.ts', problems)); } else console.log('  ok    lib/nostr/site-settings.ts imports nothing');

if (failures) { console.error(`\n${failures} site-settings check(s) FAILED.`); process.exit(1); }
console.log('\nAll site-settings checks passed.');
