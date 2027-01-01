// Where the Lightning address of a live show's payee comes from: the newest kind:0 on the relays.
// `resolveStreamV4V` (lib/nostr/live-streams.ts) is the read; WHO is a payee is `check:livepayees`.
// `readOnePayee` is the same read for one person: the author of a zapped note, and the signed-in person.
//
// Usage: npm run e2e:payeeread
//
// Needs no dev server and no browser, and NOTHING LEAVES THIS MACHINE: own-relay-net.mjs. The read
// index is a stand-in here, and nothing is paid.

// FIRST, before anything that imports nostr-tools. Moving it down disarms it.
import { FOUR, MORE, disk, emptyRelays, hold, later, net, network, relayGuard, unhandled } from './own-relay-net.mjs';
import { checker, exit, wait } from './cdp.mjs';
import { createRelay } from './local-relay.mjs';

const { finalizeEvent, generateSecretKey, getPublicKey } = await import('nostr-tools');

/** What the read index answers, by its path. */
const index = new Map();
globalThis.fetch = async (url) => {
  const u = new URL(String(url), 'http://localhost');
  const body = u.pathname === '/api/nostr/index' ? index.get(u.searchParams.get('path').split('/').slice(0, 3).join('/')) : null;
  return new Response(JSON.stringify(body ?? { error: 'not here' }), { status: body ? 200 : 404 });
};

const { keptPayee, readOnePayee, readPayees, resolveStreamV4V, resolveStreamV4VRetrying } = await import('../lib/nostr/live-streams.ts');
const { readAuthor } = await import('../components/lists/maker-read.ts');
const { fetchProfilesFor } = await import('../lib/nostr/discover.ts');
const { storage } = await import('../lib/storage.ts');
const idx = await import('../lib/nostr/index-client.ts');

const t = checker();
const nowSec = () => Math.floor(Date.now() / 1000);
const DAY = 86_400;
const person = () => { const sk = generateSecretKey(); return { sk, pk: getPublicKey(sk) }; };
/** A kind:0 of `p`, `age` seconds old. `address` null: a profile without one. */
const profile = (p, address, age) => finalizeEvent({
  kind: 0, created_at: nowSec() - age, tags: [], content: JSON.stringify({ name: 'Host', ...(address ? { lud16: `${address}@example.com` } : {}) }),
}, p.sk);
const show = (...people) => ({ payees: people.map((p) => ({ pubkey: p.pk, weight: 50 })) });
const pay = (...people) => resolveStreamV4V(show(...people));
/** The addresses, or why there is none. `?`: to be asked again. */
const said = (r) => (r.value ? r.value.recipients.map((x) => x.address.split('@')[0]).join('+') + (r.trustworthy ? '' : '?') : r.trustworthy ? 'no address' : 'not read');
const fresh = async (modes = {}) => { disk.clear(); index.clear(); emptyRelays(); await network(modes); };
const onRelays = (...events) => { for (const e of events) for (const r of FOUR) hold(r, e); };

/** Each read of the index that brings profiles with it. */
const INDEX_READS = {
  'the list of live shows': async (p, e) => {
    const live = finalizeEvent({ kind: 30311, created_at: nowSec(), content: '', tags: [['d', 'x'], ['title', 'A show'], ['status', 'live'], ['starts', String(nowSec() - 60)], ['streaming', 'https://example.com/x.m3u8']] }, p.sk);
    index.set('/feed/live', { streams: [live], profiles: [e] });
    return (await idx.indexedLiveStreams())?.length;
  },
  'the zaps of a person': async (p, e) => {
    const request = finalizeEvent({ kind: 9734, created_at: nowSec() - 60, content: '', tags: [['p', p.pk], ['amount', '21000'], ['relays', FOUR[0]]] }, p.sk);
    const receipt = finalizeEvent({ kind: 9735, created_at: nowSec() - 60, content: '', tags: [['p', p.pk], ['bolt11', 'lnbc210n1e2e'], ['description', JSON.stringify(request)]] }, person().sk);
    index.set('/zaps/received', { receipts: [receipt], profiles: [e] });
    return (await idx.indexedZapsReceivedBy(p.pk))?.length;
  },
  'the search by name': async (p, e) => {
    index.set('/profiles/search', { profiles: [e], query: 'host' });
    return (await idx.indexSearchProfiles('host'))?.matches.length;
  },
  'a feed of boosts': async (p, e) => {
    const note = finalizeEvent({ kind: 1, created_at: nowSec() - 60, content: 'Great', tags: [['i', 'podcast:guid:00000001-0000-4000-8000-000000000000'], ['k', 'podcast:guid'], ['t', 'boostagram']] }, p.sk);
    index.set('/feed/global', { notes: [note], replies: [], quoted: [], profiles: [e], indexedThrough: nowSec() });
    return (await idx.indexedGlobalNotes())?.length;
  },
};

console.log('\n--- The relays and the read index hold two versions of a profile ---');
for (const [name, read] of Object.entries(INDEX_READS)) {
  await fresh();
  const host = person();
  onRelays(profile(host, 'second', 60));
  t.ok(`${name}: the read brought something`, (await read(host, profile(host, 'first', 30 * DAY))) > 0);
  t.equal('...and the payee is as the relays say', said(await pay(host)), 'second');
}

console.log('\n--- This device read a profile before, and the relays have a newer one ---');
{
  await fresh();
  const host = person();
  onRelays(profile(host, 'first', 30 * DAY));
  await fetchProfilesFor([host.pk]);
  onRelays(profile(host, 'second', 60));
  t.equal('the payee is as the relays say now', said(await pay(host)), 'second');
}

console.log('\n--- The relays do not agree ---');
{
  await fresh();
  const host = person();
  for (const at of FOUR) hold(at, profile(host, 'first', 30 * DAY));
  hold(FOUR[3], profile(host, 'second', 60));
  net.get(FOUR[3]).mode = 'soon';
  t.equal('the newest counts, also when its relay answers later', said(await pay(host)), 'second');
  await network({});
  onRelays(profile(host, 'first', 30 * DAY));
  t.equal('every relay is behind what this device read before: that stays', said(await pay(host)), 'second');
  later(5 * DAY * 1000);
  await pay(host);
  later(5 * DAY * 1000);
  t.equal('...as long as this device reads now and then', said(await pay(host)), 'second');

  await fresh();
  const other = person();
  const HINT = 'wss://relay.ditto.pub';
  onRelays(profile(other, 'first', 30 * DAY));
  hold(HINT, profile(other, 'second', 60));
  const named = () => resolveStreamV4V({ payees: [{ pubkey: other.pk, weight: 1, relay: `${HINT}/` }] });
  t.equal('the relay that the show names for its payee is asked too', said(await named()), 'second');
  await fresh();
  hold(HINT, profile(other, 'first', 60));
  t.equal('...and it can be the only one that has the profile', said(await named()), 'first');
  await network({ others: 'gone', but: HINT });
  t.equal('...but while the others are silent it is asked again', said(await named()), 'first?');
  const third = person();
  const thirds = () => resolveStreamV4V({ payees: [{ pubkey: third.pk, weight: 1, relay: HINT }] });
  t.equal('that relay alone cannot say that somebody has no address', said(await thirds()), 'not read');
  hold(HINT, profile(third, 'first', 60));
  t.equal('...a profile that it alone gives counts now', said(await thirds()), 'first?');
  await network({ others: 'gone' });
  t.equal('...and is not kept', said(await thirds()), 'not read');

  await network({});
  onRelays(profile(third, 'first', 60));
  net.get('wss://nos.lol').asked = 0;
  await resolveStreamV4V({ payees: [{ pubkey: third.pk, weight: 1, relay: 'wss://NOS.LOL:443/' }] });
  t.equal('another spelling of a relay is no second question', net.get('wss://nos.lol').asked, 1);
}

console.log('\n--- The profile is only on the relays of the person\'s own list ---');
{
  await fresh();
  const [host, guest, nobody] = [person(), person(), person()];
  const [MINE, SPARE] = ['wss://chadf.nostr1.com', 'wss://relay.ditto.pub'];
  const list = (p, ...relays) => finalizeEvent({ kind: 10002, created_at: nowSec() - 60, content: '', tags: relays.map((r) => ['r', r]) }, p.sk);
  onRelays(profile(host, 'host', 60), list(guest, 'wss://nos.lol', `${MINE}/`), list(nobody, MINE, SPARE));
  hold(MINE, profile(guest, 'first', 30 * DAY));
  t.equal('it is found there, and the split pays both', said(await pay(host, guest)), 'host+first');
  hold(MINE, profile(guest, 'second', 60));
  t.equal('...and the next read looks there again', said(await pay(host, guest)), 'host+second');
  t.equal('somebody who has none there either names no address', said(await pay(host, nobody)), 'host');
  await wait(200);
  t.equal('their relays are closed after the read', [MINE, SPARE].map((at) => net.get(at).relay.sockets()), [0, 0]);

  for (const mode of ['silent', 'gone']) {
    await fresh();
    onRelays(profile(host, 'host', 60), list(guest, MINE));
    hold(MINE, profile(guest, 'first', 60));
    net.get(MINE).mode = mode;
    t.equal(`that relay is ${mode}: nobody gets the share of that person`, said(await pay(host, guest)), 'not read');
  }

  await fresh();
  const many = Array.from({ length: 30 }, (_, i) => `wss://named${i}.e2e.invalid`);
  for (const at of many) net.set(at, { ...net.get(MORE[0]), opened: 0 });
  onRelays(list(nobody, ...many), list(guest, MINE));
  hold(MINE, profile(guest, 'first', 60));
  const reads = readPayees(show(nobody, guest).payees);
  t.equal('a list of 30 relays leaves room for the relay of the next person', said(await resolveStreamV4V(show(guest), reads)), 'first');
  t.equal('...and is not read to its end, so it says nothing', said(await resolveStreamV4V(show(nobody), reads)), 'not read');
  await network({});
  for (const at of many) net.delete(at);

  const from = performance.now();
  await resolveStreamV4V({ payees: [{ pubkey: host.pk, weight: 1, relay: `wss://a.e2e.invalid/${'/'.repeat(60_000)}x` }] });
  t.ok('a relay address of 60,000 letters is not asked, and holds nothing up', performance.now() - from < 700, `${Math.round(performance.now() - from)} ms`);
}

console.log('\n--- No relay answers ---');
{
  await fresh();
  const [host, guest] = [person(), person()];
  onRelays(profile(host, 'first', DAY));
  await pay(host);
  await network({ others: 'gone' });
  await INDEX_READS['the list of live shows'](host, profile(host, 'index', 60));
  t.equal('the payee is as the relays told this device, and it is asked again', said(await pay(host)), 'first?');
  t.equal('...and a split with somebody it does not know is closed', said(await pay(host, guest)), 'not read');
  const without = person();
  await network({});
  onRelays(profile(without, null, 60));
  t.equal('a split with somebody who names no address pays the others', said(await pay(host, without)), 'first');
  await network({ others: 'gone' });
  t.equal('...and is closed while no relay can say that this is still so', said(await pay(host, without)), 'not read');
  await INDEX_READS['the list of live shows'](guest, profile(guest, 'index', 60));
  t.ok('the index brings the name of that person', storage.profile.get(guest.pk)?.name === 'Host');
  t.equal('...and names no payee', said(await pay(guest)), 'not read');

  const late = resolveStreamV4VRetrying(show(host), { delayMs: 2_000 });
  await wait(500);
  await network({});
  onRelays(profile(host, 'second', 60));
  t.equal('the relays come back while a page asks: it takes their answer', said(await late), 'second');

  await network({ others: 'gone' });
  t.equal('a page that gets no answer at all takes what the device knows', said(await resolveStreamV4VRetrying(show(host), { delayMs: 50 })), 'second?');
  later(8 * DAY * 1000);
  t.equal('...for seven days', said(await pay(host)), 'not read');
}

console.log('\n--- The newest profile names no address ---');
{
  await fresh();
  const host = person();
  onRelays(profile(host, 'first', 30 * DAY));
  await pay(host);
  onRelays(profile(host, null, 60));
  t.equal('no address', said(await pay(host)), 'no address');
  await network({ others: 'gone' });
  t.equal('...and none when no relay answers', said(await pay(host)), 'not read');
}

console.log('\n--- One person: the author of a note, the signed-in person ---');
{
  await fresh();
  const author = person();
  const zap = () => readAuthor(author.pk);
  const version = (age, fields) => finalizeEvent({ kind: 0, created_at: nowSec() - age, tags: [], content: JSON.stringify({ name: 'Author', ...fields }) }, author.sk);
  t.equal('no profile on any relay: a zap has nobody to pay', await zap(), { state: 'none' });
  onRelays(version(90, { lud16: '', lud06: ' LNURL1E2E ' }));
  t.equal('an empty lud16 beside a lud06: a zap takes the lud06', await zap(), { state: 'found', lud06: 'LNURL1E2E' });
  t.equal('...and a show does not pay it, as before', said(await pay(author)), 'no address');
  await network({ others: 'gone' });
  t.equal('...also from what this device kept', [await zap(), said(await pay(author))], [{ state: 'found', lud06: 'LNURL1E2E' }, 'not read']);
  await network({});
  onRelays(version(60, { lud16: ' first@example.com ', lud06: 'LNURL1E2E' }));
  t.equal('both: the lud16, with no spaces round it', await zap(), { state: 'found', lud16: 'first@example.com' });
  await network({ others: 'gone' });
  t.equal('no relay answers: the one that they gave this device', [await zap(), (await readOnePayee(author.pk)).answered, keptPayee(author.pk)?.address?.trim()],
    [{ state: 'found', lud16: 'first@example.com' }, false, 'first@example.com']);
  disk.clear();
  t.equal('...and with nothing kept, none', [await zap(), keptPayee(author.pk)], [{ state: 'unread' }, null]);
}

console.log('\n--- A list of shows ---');
{
  await fresh();
  const people = Array.from({ length: 30 }, person);
  people.forEach((p, i) => onRelays(profile(p, `n${i}`, 60)));
  for (const n of net.values()) n.asked = 0;
  const reads = readPayees(people.map((p) => ({ pubkey: p.pk, weight: 1 })));
  const answers = await Promise.all(people.map((p) => resolveStreamV4V(show(p), reads)));
  t.equal('each show has its own payee', answers.map(said), people.map((_, i) => `n${i}`));
  t.equal('...with one question to each relay', FOUR.map((at) => net.get(at).asked), [1, 1, 1, 1]);
}
{
  // A relay sends the newest 100 of what was asked, and says that this was all.
  await fresh();
  const short = await Promise.all(FOUR.map(async () => { const relay = createRelay({ port: 0, log: null, capAt: 100 }); return { relay, url: `ws://127.0.0.1:${await relay.ready}` }; }));
  const full = FOUR.map((at) => net.get(at).url);
  FOUR.forEach((at, i) => { net.get(at).url = short[i].url; });
  const people = Array.from({ length: 130 }, person);
  people.forEach((p, i) => { const e = profile(p, `n${i}`, (i + 1) * 60); for (const { relay } of short) relay.events.set(e.id, e); });
  await network({});
  const reads = readPayees(people.map((p) => ({ pubkey: p.pk, weight: 1 })));
  const answers = await Promise.all(people.map((p) => resolveStreamV4V(show(p), reads)));
  t.equal('relays that cut a long answer: each of 130 payees is still found', answers.map(said).filter((x, i) => x !== `n${i}`), []);
  await network({});
  FOUR.forEach((at, i) => { net.get(at).url = full[i]; });
  for (const { relay } of short) await relay.close();
}
{
  await fresh();
  const [host, stranger] = [person(), person()];
  onRelays(profile(host, 'first', 60), profile(stranger, 'other', 60));
  const named = Array.from({ length: 30 }, (_, i) => `wss://named${i}.e2e.invalid`);
  await network({});
  for (const at of named) net.set(at, { ...net.get(MORE[0]), mode: 'silent', opened: 0 });
  const noisy = { payees: named.map((relay) => ({ pubkey: stranger.pk, weight: 1, relay })) };
  const reads = readPayees([...noisy.payees, ...show(host).payees]);
  const from = Date.now();
  const slow = resolveStreamV4V(noisy, reads).then((r) => [said(r).split('+')[0], Date.now() - from]);
  t.equal('a show beside one that names 30 silent relays', said(await resolveStreamV4V(show(host), reads)), 'first');
  t.ok('...opens in the time of the others', Date.now() - from < 2_500, `${Date.now() - from} ms`);
  const [name, ms] = await slow;
  t.ok('the other one ends too, all relays in one wait', name === 'other' && ms < 6_000, `${name} ${ms} ms`);
  t.equal('...and 20 of its relays were asked', named.filter((at) => net.get(at).opened).length, 20);
  t.equal('a payee whose relay was not asked is asked again', await Promise.all([0, 25].map(async (i) => said(await resolveStreamV4V({ payees: [noisy.payees[i]] }, reads)))), ['other', 'other?']);
  await network({});
  for (const at of named) net.delete(at);
}

{
  const { readShowPayees } = await import('../lib/nostr/live-streams.ts');
  await fresh();
  const [host, stranger] = [person(), person()];
  const home = 'wss://home.e2e.invalid';
  const named = Array.from({ length: 30 }, (_, i) => `wss://planned${i}.e2e.invalid`);
  await network({});
  for (const at of named) net.set(at, { ...net.get(MORE[0]), opened: 0 });
  const only = createRelay({ port: 0, log: null });
  net.set(home, { ...net.get(MORE[0]), relay: only, url: `ws://127.0.0.1:${await only.ready}`, opened: 0 });
  const planned = named.map((relay) => ({ status: 'planned', payees: [{ pubkey: stranger.pk, weight: 1, relay }] }));
  const onAir = { status: 'live', payees: [{ pubkey: host.pk, weight: 1, relay: home }] };
  hold(home, profile(host, 'home', 60));
  t.equal('a live show behind 30 planned ones that name a relay each: its own relay is asked', said(await resolveStreamV4V(onAir, readShowPayees([...planned, onAir]))), 'home');
  t.equal('...and 19 of theirs', named.filter((at) => net.get(at).opened).length, 19);

  await fresh();
  for (const at of [...named, home]) net.get(at).opened = 0;
  hold(home, profile(host, 'home', 60));
  const crowd = { status: 'live', payees: named.map((relay) => ({ pubkey: stranger.pk, weight: 1, relay })) };
  t.equal('a live show behind another live one with 30 people who name a relay each: its own relay is asked', said(await resolveStreamV4V(onAir, readShowPayees([crowd, onAir]))), 'home');
  t.equal('...and 19 of theirs', named.filter((at) => net.get(at).opened).length, 19);
  await network({});
  for (const at of [...named, home]) net.delete(at);
  await only.close();
}

t.equal('no unhandled rejection', unhandled, []);
t.equal('the fence refused nothing', relayGuard.refused, []);
console.log(`\n${t.count - t.fails}/${t.count} passed`);
await exit(t.fails ? 1 : 0);
