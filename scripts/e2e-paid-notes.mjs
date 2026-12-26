// End-to-end for who gets a sats stamp, and for an episode thread that opens on a reply:
// the SHIPPING readers of lib/nostr/discover.ts, with every note form they know.
//
// Usage:
//   npm run e2e:paidnotes
//
// Needs no dev server and no browser. NOTHING LEAVES THIS MACHINE: the relays are in this
// process, and the fence (no-public-relays.mjs) ends the run on any other address.
// `check:paidstamp` pins the rule by itself; `e2e:paidstamp` looks at the cards. This one
// holds the wiring between them: both paths that build a note (the read index's bundle and
// the relay read), the explorer's list of quoted receipts, and the thread of an episode.

// FIRST, before anything that imports nostr-tools. Moving it down disarms it.
import './no-public-relays.mjs';
import { register } from 'node:module';
register('./e2e-resolve-hook.mjs', import.meta.url);

import { createRelay } from './local-relay.mjs';
import { checker, exit } from './cdp.mjs';

const relay = createRelay({ port: 0, log: null });
const LIVE = `ws://127.0.0.1:${await relay.ready}`;
// The profile read asks purplepag.es too: every public address is the relay in this
// process. Before nostr-tools loads, which keeps the socket class it finds.
const Fenced = globalThis.WebSocket;
globalThis.WebSocket = class Mapped extends Fenced {
  constructor(url, protocols) { super(new URL(url).hostname === '127.0.0.1' ? url : LIVE, protocols); }
};
const { nip19 } = await import('nostr-tools');
const { paidForms, people } = await import('./paid-note-forms.mjs');
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => store.get(k) ?? null,
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
  clear: () => store.clear(),
  key: (i) => [...store.keys()][i] ?? null,
  get length() { return store.size; },
};
globalThis.window = globalThis;

const { assembleFromBundle, fetchSocialInteractThread, quotedEventIds } = await import('../lib/nostr/discover.ts');

const t = checker();
const put = (...events) => { for (const e of events) relay.events.set(e.id, e); };

/** The note `id` anywhere in a tree. */
const find = (notes, id) => {
  for (const n of notes) {
    const hit = n.id === id ? n : find(n.replies, id);
    if (hit) return hit;
  }
  return null;
};
const stamp = (n) => (n ? { boost: n.isBoost, sats: n.amountMsat === null ? null : n.amountMsat / 1000 } : 'not in the tree');

const { forms, events } = paidForms();
put(...events);

console.log('\n--- 1. Each form, from a bundle of the read index ---');
const roots = forms.filter((f) => !f.under).map((f) => f.note);
const bundle = assembleFromBundle({
  notes: roots,
  replies: forms.filter((f) => f.under).map((f) => f.note),
  // The index serves what every `q` AND every `e` tag names, so a false one is in hand.
  quoted: events.filter((e) => e.kind === 9735),
  profiles: [],
}, [LIVE]);
for (const f of forms) t.equal(f.label, stamp(find(bundle, f.note.id)), f.expect);

console.log('\n--- 2. The same forms, read from a relay as one thread ---');
const uri = (e) => `nostr:${nip19.noteEncode(e.id)}`;
const read = async (e) => fetchSocialInteractThread(uri(e), { relays: [LIVE] });
const threads = (await Promise.all(roots.map(read))).flat();
for (const f of forms) t.equal(f.label, stamp(find(threads, f.note.id)), f.expect);

console.log('\n--- 3. The explorer: which receipts a list of notes accounts for ---');
{
  const all = forms.map((f) => find(bundle, f.note.id)).filter(Boolean);
  const honest = forms.filter((f) => f.receipt && f.quotes).map((f) => f.receipt.id);
  const quoted = quotedEventIds(all);
  t.ok(`every quoted receipt is taken out of the zaps list (${honest.length})`, honest.every((id) => quoted.has(id)));
  const named = forms.filter((f) => f.receipt && !f.quotes).map((f) => f.receipt.id).filter((id) => !honest.includes(id));
  t.ok(`a receipt that only a thread tag names stays in it (${named.length})`, named.length > 0 && named.every((id) => !quoted.has(id)));
}

console.log('\n--- 4. An episode thread that opens on a reply ---');
{
  const { artist, friend, stranger, note, zapReceipt } = people();
  const post = note(artist, 'the post above the thread');
  const chain = (anchor) => {
    const one = note(friend, 'a comment', [['e', anchor.id, '', 'root'], ['p', anchor.pubkey]]);
    const two = note(artist, 'an answer', [['e', anchor.id, '', 'root'], ['e', one.id, '', 'reply']]);
    return [one, two];
  };
  const cases = [
    ['a first note that starts its thread (the control)', note(artist, 'the episode post')],
    ['a first note that is a reply, one `root` tag', note(artist, 'the episode reply', [['e', post.id, '', 'root'], ['p', artist.pk]])],
    ['a first note that is a reply, a lone `reply` tag', note(artist, 'an old episode reply', [['e', post.id, '', 'reply']])],
    ['a first note that is a reply, one unmarked tag', note(artist, 'a very old episode reply', [['e', post.id]])],
    ['a first note that is a zap receipt of a note', zapReceipt(artist, stranger, 21, { of: post })],
  ];
  await Promise.all(cases.map(async ([label, anchor]) => {
    const [one, two] = chain(anchor);
    put(post, anchor, one, two);
    const painted = [];
    const notes = await fetchSocialInteractThread(uri(anchor), { relays: [LIVE], onRoot: (n) => painted.push(n.id) });
    t.equal(`${label}: first paint`, painted, [anchor.id]);
    t.equal(`${label}: the note, its comment and the answer`,
      notes.map((n) => [n.id, n.replies.map((r) => [r.id, r.replies.map((x) => x.id)])]),
      [[anchor.id, [[one.id, [two.id]]]]]);
    t.equal(`${label}: no comment has a stamp`, [one, two].map((e) => stamp(find(notes, e.id))), [{ boost: false, sats: null }, { boost: false, sats: null }]);
  }));
  t.equal('an id that no relay holds is still an empty thread', await fetchSocialInteractThread(`nostr:${nip19.noteEncode('0'.repeat(64))}`, { relays: [LIVE] }), []);
}

console.log(`\n${t.count - t.fails}/${t.count} passed`);
await exit(t.fails ? 1 : 0);
