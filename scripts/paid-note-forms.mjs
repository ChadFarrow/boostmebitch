// Every form of a payment on a kind:1 that this app reads, and the notes that must get no
// sats stamp. One list for `check:paidstamp`, `e2e:paidnotes` and `e2e:paidstamp`.
//
// WHERE THE FORMS COME FROM. The tag lists are those of 5,831 real notes of the live read
// index (2025-02 to 2026-12, read on 2026-12-24). None of those notes names a kind:9735 in
// an `e` tag, with any marker, and no note with an `amount` tag or a boost `t` tag carries
// an `e` tag at all. Fifteen carry an `e` tag marked `mention`; each one names a kind:1 and
// has its address in the text too. So "a quote is a `q` tag or an address in the text"
// takes the stamp off no real note. The ids, keys and amounts here are made for the run.
//
// HOPP writes its amount in the text and nowhere else (its ADR 0021; `CommentWriter.boost`,
// read 2026-12-27). The forms are those of its writer, and of 36 real notes of 2026-11-16 to
// 2026-12-27: 21 boosts, two with no message, and 15 comments, clips and answers.

import './no-public-relays.mjs';
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools/pure';
import * as nip19 from 'nostr-tools/nip19';
import { fakeBolt11 } from './fake-bolt11.mjs';

const START = Math.floor(Date.now() / 1000) - 7200;

/** Keys, and the two writers: a kind:1, and a kind:9735 as a Lightning server signs it. */
export function people() {
  const key = () => { const sk = generateSecretKey(); return { sk, pk: getPublicKey(sk) }; };
  let n = 0;
  const sign = (who, kind, content, tags) => finalizeEvent({ kind, content, tags, created_at: START + (n += 5) }, who.sk);
  const server = key();
  return {
    artist: key(), friend: key(), stranger: key(), site: key(),
    note: (who, content, tags = []) => sign(who, 1, content, tags),
    /**
     * `amount` says where the figure stands: `tag`, `bolt11` (Fountain writes no `amount`
     * tag), `request` (only in the zap request) or `none`. `of` is the note that was zapped.
     */
    zapReceipt(to, from, sats, { amount = 'tag', of = null, by = server } = {}) {
      const msat = String(sats * 1000);
      const target = of ? [['e', of.id]] : [];
      const request = sign(from, 9734, '', [['p', to.pk], ...target, ['relays', 'wss://relay.example'], ...(amount === 'none' ? [] : [['amount', msat]])]);
      const hex = (c) => c.repeat(64);
      return sign(by, 9735, '', [
        ['p', to.pk], ['P', from.pk], ...target,
        ...(amount === 'tag' ? [['amount', msat]] : []),
        ...(amount === 'bolt11' ? [['bolt11', fakeBolt11({ amountMsat: sats * 1000, fields: [{ tag: 's', hex: hex('2') }, { tag: 'p', hex: hex('3') }, { tag: 'd', text: 'e2e' }] })]] : []),
        ['description', JSON.stringify(request)],
      ]);
    },
  };
}

const nevent = (e) => `nostr:${nip19.neventEncode({ id: e.id, author: e.pubkey, kind: e.kind })}`;
export const SHOW_GUID = 'c0de5000-0000-4000-8000-0000000c4b32';
const SHOW = [['i', `podcast:guid:${SHOW_GUID}`], ['k', 'podcast:guid']];
const BOOST_T = [['t', 'boostagram'], ['t', 'value4value']];
const amountTag = (sats) => ['amount', String(sats * 1000)];
const q = (e) => ['q', e.id, '', e.pubkey];
const HOPP = [['i', 'podcast:item:guid:e2e-hopp'], ['k', 'podcast:item:guid'], ...SHOW, ['client', 'Hopp']];
/** The last block of a Hopp note about a show that has no note of its own to quote. */
const HOPP_PAGE = '🎧 E2E Stamp Show – Folge 7: Über Geld\nhttps://show.example/7';

/**
 * `forms` in the order they were signed; the first one is the boost that the replies
 * answer. `under` marks a reply. `receipt` is the kind:9735 a form names, and `quotes` says
 * whether it really quotes it. `naive` is the stamp the reader gave before 2026-12-24, where
 * that differs from `expect`. `events` is every note and receipt; `who` made them.
 */
export function paidForms() {
  const who = people();
  const { artist, friend, stranger, site, note, zapReceipt } = who;
  const forms = [];
  const events = [];
  const paid = (sats) => ({ boost: true, sats });
  const NONE = { boost: false, sats: null };
  const add = (label, n, expect, more = {}) => {
    forms.push({ label, note: n, expect, quotes: false, under: false, ...more });
    events.push(n, ...(more.receipt ? [more.receipt] : []));
    return n;
  };

  // ── honest forms: the stamp is what it was ──
  const own = zapReceipt(site, friend, 210, { by: site });
  const start = add('this app, new form: `amount`, `t`, and its receipt in a `q` tag and the text',
    note(friend, `⚡ Boost ⚡\n\nfriend boosted 210 sats via BoostMeBitch\n\n${nevent(own)}`, [...SHOW, amountTag(210), q(own), ['client', 'BoostMeBitch'], ...BOOST_T]),
    paid(210), { receipt: own, quotes: true });
  add('this app, old form: `amount` and `t`, no quote',
    note(friend, '⚡ Boost ⚡ boosted 123 sats', [...SHOW, amountTag(123), ['client', 'BoostMeBuddy'], ...BOOST_T]), paid(123));
  const less = zapReceipt(site, friend, 90, { by: site });
  add('its own `amount` comes before the figure of the quoted receipt',
    note(friend, `boosted 100 sats, one part failed ${nevent(less)}`, [...SHOW, amountTag(100), q(less), ['client', 'BoostMeBitch'], ...BOOST_T]),
    paid(100), { receipt: less, quotes: true });
  const only = zapReceipt(artist, friend, 1000, { by: friend });
  add('OnlyBoosts: `amount`, `t`, `q` and the text',
    note(friend, `boosted 1000 sats ${nevent(only)}`, [...SHOW, amountTag(1000), q(only), ['client', 'onlyboosts.social'], ...BOOST_T]),
    paid(1000), { receipt: only, quotes: true });
  add('OnlyBoosts Radio: `amount` and `t`, no quote',
    note(friend, 'boosted 50 sats', [...SHOW, amountTag(50), ['client', 'OnlyBoosts Radio'], ...BOOST_T]), paid(50));
  const fountain = zapReceipt(artist, friend, 333, { amount: 'bolt11' });
  add('Fountain: no `amount`, no `t`; the receipt stands in the text only, its figure in the invoice',
    note(friend, `Great show\n\nhttps://fountain.fm/episode/x\n\n${nevent(fountain)}`, SHOW), paid(333), { receipt: fountain, quotes: true });
  add('Fountain, a comment with no payment', note(friend, 'Just a comment', SHOW), NONE);
  const helipad = zapReceipt(artist, friend, 77);
  add('Helipad, posted by a bot: `amount`, `t`, `app`, `q` and the text',
    note(artist, `⚡ boosted 77 sats via Helipad ${nevent(helipad)}`, [['client', 'candr-boost'], ...SHOW, amountTag(77), ['t', 'boost'], ...BOOST_T, ['app', 'Helipad'], q(helipad)]),
    paid(77), { receipt: helipad, quotes: true });
  const bot = zapReceipt(artist, friend, 222, { by: artist });
  add('the BoostBot: `amount`, `t`, `sender`, `q` and the text',
    note(artist, `⚡ Boost ⚡ boosted 222 sats ${nevent(bot)}`, [...SHOW, amountTag(222), q(bot), ['client', 'BoostBot'], ...BOOST_T, ['sender', friend.pk]]),
    paid(222), { receipt: bot, quotes: true });
  const oldBot = zapReceipt(artist, friend, 444, { by: artist });
  add('the BoostBot, old form: `t` and the text, no `amount`',
    note(artist, `⚡ 444 sats 📱 ${nevent(oldBot)}`, [...SHOW, ...BOOST_T]), paid(444), { receipt: oldBot, quotes: true });
  add('StableKraft: `amount` and no `t`', note(friend, '⚡ 21 sats', [amountTag(21), ...SHOW, ['client', 'StableKraft']]), paid(21));
  add('a `t` tag alone: a boost with no figure', note(friend, 'boosted', [...SHOW, ...BOOST_T]), paid(null));
  const tagged = zapReceipt(artist, friend, 60);
  add('a quote in a `q` tag alone', note(friend, 'look at this boost', [...SHOW, q(tagged)]), paid(60), { receipt: tagged, quotes: true });
  const byNote = zapReceipt(artist, friend, 61, { amount: 'request' });
  add('a quote as nostr:note1, the figure in the zap request only',
    note(friend, `this one nostr:${nip19.noteEncode(byNote.id)}`, SHOW), paid(61), { receipt: byNote, quotes: true });
  const blank = zapReceipt(artist, friend, 1, { amount: 'none' });
  add('a quoted receipt that states no amount', note(friend, `and this ${nevent(blank)}`, SHOW), paid(null), { receipt: blank, quotes: true });
  add('Hopp: a message, the sats, the episode and its page',
    note(friend, `Danke für die Folge!\n\nGrüße\n\n⚡ 210 sats\n\n${HOPP_PAGE}`, HOPP), paid(210));
  const post = note(artist, 'the show tells of its new episode', SHOW);
  add('Hopp: a show with a note of its own, which it quotes',
    note(friend, `Danke\n\n⚡ 1000 sats\n\n${nevent(post)}`, [...HOPP, q(post), ['p', artist.pk]]), paid(1000));
  add('Hopp: no message', note(friend, `⚡ 20 sats\n\n${nevent(post)}`, [...HOPP, q(post), ['p', artist.pk]]), paid(20));
  add('Hopp: an episode with no page', note(friend, 'Danke\n\n⚡ 1 sats\n\n🎧 E2E Stamp Show', HOPP), paid(1));
  add('Hopp: a show with no name', note(friend, 'Danke\n\n⚡ 21 sats', HOPP), paid(21));
  add('Hopp: a message that names other sats: the last line is the app’s own',
    note(friend, `Last time I sent\n\n⚡ 5000 sats\n\n⚡ 22 sats\n\n${HOPP_PAGE}`, HOPP), paid(22));
  add('Hopp: a comment with no payment', note(friend, `Danke für die Folge!\n\n${HOPP_PAGE}`, HOPP), NONE);

  const opens = add('a zap receipt that opens a thread, by its own `amount` tag', zapReceipt(artist, friend, 500), paid(500));

  add('a zap receipt that opens a thread, its figure in the invoice only', zapReceipt(artist, friend, 501, { amount: 'bolt11' }), paid(501), { naive: NONE });
  add('a zap receipt that opens a thread and states no amount', zapReceipt(artist, friend, 1, { amount: 'none' }), paid(null), { naive: NONE });

  // ── an answer, or a false tag: never a stamp ──
  add('an answer to a boost', note(stranger, 'nice', [['e', start.id, '', 'root'], ['p', friend.pk]]), NONE, { under: true });
  const thread = [['e', start.id, '', 'reply'], ['p', friend.pk]];
  const false1 = zapReceipt(stranger, friend, 5000);
  add('an answer with a receipt in its `root` tag',
    note(stranger, 'an answer', [['e', false1.id, '', 'root'], ...thread]), NONE, { receipt: false1, under: true, naive: paid(5000) });
  const false2 = zapReceipt(stranger, friend, 5001);
  add('an answer with a receipt in an old tag with no marker',
    note(stranger, 'an old answer', [['e', false2.id], ['e', start.id]]), NONE, { receipt: false2, under: true, naive: paid(5001) });
  const false3 = zapReceipt(stranger, friend, 5002);
  add('a note with a receipt in a `mention` tag, and nothing in the text',
    note(stranger, 'a new note', [['e', false3.id, '', 'mention'], ...SHOW]), NONE, { receipt: false3, naive: paid(5002) });
  const below = add('an answer to a zap receipt',
    note(stranger, 'under the zap', [['e', opens.id, '', 'root'], ['p', artist.pk]]), NONE, { receipt: opens, under: true, naive: paid(500) });
  add('an answer to that answer',
    note(friend, 'deeper under the zap', [['e', opens.id, '', 'root'], ['e', below.id, '', 'reply']]), NONE, { receipt: opens, under: true, naive: paid(500) });

  // ── Hopp's form, but for one thing: a comment that only speaks of sats is no boost ──
  // `naive`: any `⚡ N sats` in a note of Hopp.
  const speaks = (what, text, tags = HOPP, more = {}) => add(`Hopp: ${what}`, note(stranger, text, tags), NONE, { naive: paid(100), ...more });
  speaks('the sats in a sentence', `Yesterday I sent ⚡ 100 sats to this show\n\n${HOPP_PAGE}`);
  speaks('the sats at the end of a sentence', `I sent ⚡ 100 sats\n\n${HOPP_PAGE}`);
  speaks('the sats on a line of the message', `Danke\n⚡ 100 sats\n\n${HOPP_PAGE}`);
  speaks('words after the sats', `⚡ 100 sats\n\nis what I will send\n\n${HOPP_PAGE}`);
  speaks('words after the sats, on their line', `⚡ 100 sats for you\n\n${HOPP_PAGE}`);
  speaks('words after the page', `⚡ 100 sats\n\n${HOPP_PAGE}\n\nmore words`);
  speaks('words behind the page', `⚡ 100 sats\n\n${HOPP_PAGE} more words`);
  speaks('a note at the end that the note does not quote', `⚡ 100 sats\n\n${nevent(start)}`);
  speaks('a link of a clip at the end', '⚡ 100 sats\n\nhttps://open.example/open?t=60&d=34');
  speaks('an answer with that line', `⚡ 100 sats\n\n${HOPP_PAGE}`, [['e', start.id, '', 'root'], ['p', friend.pk], ...HOPP], { under: true });
  speaks('no episode', `⚡ 100 sats\n\n${HOPP_PAGE}`, [...SHOW, ['client', 'Hopp']]);
  speaks('the text of Hopp in a note of another app', `⚡ 100 sats\n\n${HOPP_PAGE}`, [...HOPP.slice(0, -1), ['client', 'Amethyst']]);
  speaks('the text of Hopp in a note that names no app', `⚡ 100 sats\n\n${HOPP_PAGE}`, HOPP.slice(0, -1));
  for (const figure of ['0', '0100', '1,000', '1.5', '-5', '1234567890']) {
    speaks(`"⚡ ${figure} sats" is no figure of Hopp`, `⚡ ${figure} sats\n\n${HOPP_PAGE}`, HOPP, { naive: undefined });
  }

  const real = zapReceipt(artist, friend, 62);
  add('an answer that really quotes a receipt', note(friend, `I sent this: ${nevent(real)}`, [['e', start.id, '', 'root'], q(real)]),
    paid(62), { receipt: real, under: true, quotes: true });

  return { forms, events, who };
}
