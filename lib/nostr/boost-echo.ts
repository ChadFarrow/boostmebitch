// A bot's announcement of a boost, shown beside the note the sender signed.
//
// Some accounts re-announce boosts they see — MSP 2.0's bot announces every
// boost its artists receive, Boostr_Bot every boost its podcasts receive — and
// each announcement is a NEW signed kind:1 by the bot. The sender's own app
// (Fountain, this one) usually posts its own note about the same payment
// seconds apart. Both carry the same NIP-73 tags, so every feed here showed the
// one boost as two cards. Deduping on the event id cannot see it: they are two
// events, by two keys, and both are genuine. Nothing here drops either from the
// read index; this decides which ONE a feed renders.
//
// THE NOTE THE SENDER SIGNED STAYS. It holds their words as they wrote them,
// their replies, and it is the one a zap or repost should reach.
//
// What ties the two together is the bot's `sender` tag, which names the payer as
// an npub. The bot quotes nothing, and the sender's note quotes a kind:9735 that
// carries no payment id the bot also carries. So for a bot in general a note
// without a `sender` tag is never an echo, however alike the text: a guess on
// text alone would hide a second boost.
//
// TWO BOTS ARE READ MORE CLOSELY, BY THEIR EXACT KEYS (`announcedBoost`), because
// they write the facts in a fixed text and not, or not always, in tags: the bot
// of the show "You Are The Algorithm" (YATA) and Boostr_Bot. There a pair needs
// the show, the episode, the app, the time and the amount to agree, AND one fact
// that says who paid: see `sameBoost`. A text that does not fit its form is not
// read at all, and in doubt both cards stay.
//
// Which card stays: the listener's own note, else the show bot's, else
// Boostr_Bot's. The figures read out of a text are for this decision only. They
// never become an amount on a card, in a sum or in a payment.
//
// Measured on the relays 2026-10-02 (the `sender` tag) and 2026-12-25 (the two
// texts, 62 days). `scripts/check-boost-echo.mjs` replays the real pairs.
//
// Bare npm imports only — `scripts/check-boost-echo.mjs` loads this file under
// `node --experimental-strip-types`, which cannot resolve a relative import.
import { nip19, nip57 } from 'nostr-tools';

/**
 * How far apart in `created_at` an announcement and the sender's note may be.
 * Measured partners sat 2–80 s apart; the slack is for a bot that polls. A
 * wider window is safe only because of the other three tests below.
 */
export const ECHO_WINDOW_SEC = 600;

/**
 * The same for a pair with the YATA bot's note in it. That bot collects boosts
 * about every ten minutes: its notes stood 126 to 582 s after the listener's own,
 * so 600 s would lose the next slow one. Its pairs need more facts than a
 * `sender` tag does.
 */
export const SHOW_BOT_WINDOW_SEC = 1200;

/**
 * And when it was away it posts what it missed: three notes of 2026-12-19 stood 19
 * and 45 hours after the listener's. So far apart a pair needs EVERY fact, stated on
 * both sides: the payer's key, the episode, the exact amount and the message. And the
 * message must be one that nobody types twice by chance, which "Test" is not.
 */
export const LATE_WINDOW_SEC = 3 * 86400;
const LATE_MESSAGE_MIN = 40;

/** The bot of the show "You Are The Algorithm", feed cb8c973f-ed99-4658-b0d8-51524529a31d. */
export const YATA_BOT = 'f6233f6479197f161e1491859993f82e09a4cc381d773c74888e123a5c78bc5c';
export const BOOSTR_BOT = 'adab4ccd313996520304a5b1ec6c4076bc271bc6a3236702321c5811009d0649';

/** The payment behind a Fountain note, stated by Fountain's server: see `fountainReceipt`. */
export interface FountainReceipt {
  at: number;
  msat: number;
  /** The `i` tags of the payment request: the show, and the episode when there is one. */
  about: string[];
}

/** The fields of a `DiscoveredNote` the decision reads. */
export interface EchoNote {
  receipt?: FountainReceipt | null;
  id: string;
  pubkey: string;
  createdAt: number;
  amountMsat: number | null;
  episodeGuids: string[];
  rawEvent: { tags: string[][]; content: string };
}

const HEX_PUBKEY = /^[0-9a-f]{64}$/;

/**
 * The payer a note names in its `sender` tag, as hex — or null when it names
 * nobody, names something that is not a pubkey, or names its own author (a
 * note naming itself is the sender's own note, not an echo of it).
 */
export function echoSender(note: EchoNote): string | null {
  const hex = pubkeyOf(note.rawEvent?.tags?.find((t) => t[0] === 'sender')?.[1]);
  return hex !== note.pubkey ? hex : null;
}

/** A pubkey written as hex, npub or nprofile, as hex; anything else is null. */
function pubkeyOf(value: string | undefined): string | null {
  if (typeof value !== 'string') return null;
  if (HEX_PUBKEY.test(value)) return value;
  try {
    const decoded = nip19.decode(value);
    if (decoded.type === 'npub') return decoded.data;
    if (decoded.type === 'nprofile') return decoded.data.pubkey;
  } catch { /* not a pubkey */ }
  return null;
}

/** What a bot's fixed text says about the boost it announces. For pairing only. */
export interface AnnouncedBoost {
  /** The figures the text states: what arrived and, when a part failed, what was sent. */
  sats: number[];
  app: string;
  /** The payer: a pubkey, or the plain name the app sent. */
  sender: string | null;
  name: string | null;
  message: string | null;
  episodeNumber: number | null;
}

const YATA_HEADLINE = '⚡ New boost on YATA!';
const YATA_PAID = /^💰 ([\d,]+) sats 📱 via (.+?)(?: \(([\d,]+) sats intended; \d+ legs? failed\))?$/;
const YATA_NO_MESSAGE = '*no comment with boost*';
const BOOSTR_HEADLINE = '⚡ Boost ⚡\n\n';
const BOOSTR_PAID = /^(?:(.+) b|B)oosted ([\d,]+) sats(?: → .*)?$/;

const satsOf = (figure: string): number => Number(figure.replace(/,/g, ''));
const numberOf = (m: RegExpMatchArray | null | undefined): number | null => (m ? Number(m[1]) : null);

/**
 * The boost a note announces, for the two bots above and for nobody else: the
 * same words under another key are that person's own note. Null for a text that
 * does not fit the form.
 */
export function announcedBoost(note: EchoNote): AnnouncedBoost | null {
  if (note.pubkey === YATA_BOT) return yataBoost(note.rawEvent?.content ?? '');
  if (note.pubkey === BOOSTR_BOT) return boostrBoost(note);
  return null;
}

/**
 * The YATA bot's form, one fact a line. Read from both ends, because the message
 * is the listener's own text and may hold any line at all:
 *
 *   <picture url>                      not always
 *   ⚡ New boost on YATA!
 *   💰 378 sats 📱 via <app> (420 sats intended; 1 leg failed)
 *   👤 nostr:npub1… or a plain name    not always
 *   💬 <message, any number of lines>  not always
 *   🎙️ #6 <title>                      not always
 *   🔗 <link>                          not always
 *   (an empty line)
 *   #YATA
 */
function yataBoost(content: string): AnnouncedBoost | null {
  const lines = content.trimEnd().split('\n');
  if (/^https?:\/\/\S+$/.test(lines[0])) lines.shift();
  if (lines.shift() !== YATA_HEADLINE) return null;
  const paid = lines.shift()?.match(YATA_PAID);
  if (!paid || lines.pop() !== '#YATA' || lines.pop() !== '') return null;
  const last = (mark: string) => (lines.length && lines[lines.length - 1].startsWith(mark) ? lines.pop() : undefined);
  last('🔗 ');
  const title = last('🎙️ ');
  const who = lines[0]?.startsWith('👤 ') ? lines.shift()!.slice('👤 '.length).trim() : null;
  const text = lines.join('\n');
  if (text && !text.startsWith('💬 ')) return null;
  const message = text.slice('💬 '.length).trim();
  const sender = who?.startsWith('nostr:') ? pubkeyOf(who.slice('nostr:'.length)) : null;
  return {
    sats: [paid[1], paid[3]].filter(Boolean).map(satsOf),
    app: paid[2],
    sender,
    name: sender ? null : who,
    message: message && message !== YATA_NO_MESSAGE ? message : null,
    episodeNumber: numberOf(title?.match(/#(\d+)\b/)),
  };
}

/**
 * Boostr_Bot's form: "⚡ Boost ⚡", the message, then "<name> boosted N sats →
 * <show>" and "📻 <episode>". The amount and the app are in its tags. The LAST
 * such line is the bot's own; one before it stands in the listener's message.
 */
function boostrBoost(note: EchoNote): AnnouncedBoost | null {
  const content = note.rawEvent?.content ?? '';
  const app = note.rawEvent?.tags?.find((t) => t[0] === 'app')?.[1];
  if (!app || note.amountMsat === null || !content.startsWith(BOOSTR_HEADLINE)) return null;
  const lines = content.slice(BOOSTR_HEADLINE.length).split('\n');
  const at = lines.map((l) => BOOSTR_PAID.test(l)).lastIndexOf(true);
  if (at < 0) return null;
  return {
    sats: [note.amountMsat / 1000],
    app,
    sender: echoSender(note),
    name: lines[at].match(BOOSTR_PAID)?.[1] ?? null,
    message: lines.slice(0, at).join('\n').trim() || null,
    episodeNumber: numberOf(lines[at + 1]?.match(/^📻 (?:Episode |#)(\d+)\b/)),
  };
}

const guidsOf = (note: EchoNote): string[] => (note.rawEvent?.tags ?? [])
  .filter((t) => t[0] === 'i' && t[1]?.startsWith('podcast:guid:')).map((t) => t[1]);
const shareOne = (a: readonly string[], b: readonly string[]): boolean => a.some((x) => b.includes(x));

/** One app under the names it uses: "youarethealgo.com" is "YATA" to Boostr_Bot. */
const APP_NAMES: Record<string, string> = {
  youarethealgocom: 'yata', onlyboostssocial: 'onlyboosts', fountainfm: 'fountain',
};
function appKey(name: string): string {
  const key = name.toLowerCase().replace(/[^a-z0-9]/g, '');
  return APP_NAMES[key] ?? key;
}

/**
 * The app that wrote a listener's own note: its `client` tag, or the host its
 * `i` tags link. Fountain writes no `client`.
 */
function ownApp(note: EchoNote): string | null {
  const tags = note.rawEvent?.tags ?? [];
  const client = tags.find((t) => t[0] === 'client')?.[1];
  if (client) return appKey(client);
  return tags.some((t) => t[0] === 'i' && t[2]?.startsWith('https://fountain.fm/')) ? 'fountain' : null;
}

/** The key Fountain's server signs its kind:9735 receipts with. */
export const FOUNTAIN_KEY = 'b866ce76be5b826695980248322b8df4c381608ffa5a5b47c4f3abe0d8f767a5';

/**
 * Fountain's receipt among `quoted` (what a note quotes) for a payment by the note's
 * AUTHOR, or null.
 *
 * A match by words needs it. Everything else in a kind:1 is the writer's claim,
 * `created_at` too, so a stranger could copy a boost's message, take the bot's card off
 * every feed and get the answers under it. Fountain signs a paid invoice, with its own
 * clock, and names the payer, the show, the episode and the amount.
 *
 * NEVER add this app's own two site keys: `/api/nostr/zap-receipt-sign` signs for anybody
 * who asks, with no payment. Another app's key needs proof that its server does not.
 * The signature is checked where events are read.
 */
export function fountainReceipt(
  author: string,
  quoted: readonly { kind: number; pubkey: string; created_at: number; tags: string[][] }[],
): FountainReceipt | null {
  for (const q of quoted) {
    if (q.kind !== 9735 || q.pubkey !== FOUNTAIN_KEY) continue;
    // A zap to one of Fountain's users is no boost.
    if (q.tags.find((t) => t[0] === 'p')?.[1] !== FOUNTAIN_KEY) continue;
    try {
      const request = JSON.parse(q.tags.find((t) => t[0] === 'description')?.[1] ?? 'null');
      if (request?.pubkey !== author || !Array.isArray(request.tags)) continue;
      const values = (name: string) => request.tags.filter((t: unknown) => Array.isArray(t) && t[0] === name).map((t: unknown[]) => String(t[1]));
      // From the invoice, which Fountain made: the payer writes the request, its `amount` too.
      const msat = nip57.getSatoshisAmountFromBolt11(q.tags.find((t) => t[0] === 'bolt11')?.[1] ?? '') * 1000;
      if (msat > 0) return { at: q.created_at, msat, about: values('i') };
    } catch { /* not a zap request */ }
  }
  return null;
}

/** Did `other`'s author boost this on Fountain, by Fountain's own word, just before the bot's note? */
function paidBefore(bot: EchoNote, other: EchoNote, app: string): boolean {
  const r = other.receipt;
  return !!r && app === 'fountain' && r.at <= bot.createdAt && bot.createdAt - r.at <= SHOW_BOT_WINDOW_SEC
    && shareOne(guidsOf(bot), r.about)
    && (!bot.episodeGuids.length || bot.episodeGuids.some((g) => r.about.includes(`podcast:item:guid:${g}`)));
}

/** From this length on, a bot's message may be the START of the listener's: Boostr_Bot cuts at 500. */
const CUT_MESSAGE_MIN = 100;

/** Does `text` hold `message` as whole paragraphs? "Test" is not in "Test 2". */
function holdsMessage(text: string, message: string): boolean {
  const paragraphs = (s: string) => s.split(/\n\s*\n/).map((p) => p.replace(/\s+/g, ' ').trim()).filter(Boolean);
  // bullishBoosts puts the message in quotation marks.
  const all = paragraphs(text).map((p) => p.replace(/^"(.*)"$/, '$1'));
  const want = paragraphs(message);
  return want.length > 0 && all.some((_, from) => want.every((p, i) => {
    const have = all[from + i];
    const cut = i === want.length - 1 && message.length >= CUT_MESSAGE_MIN;
    return have === p || (cut && !!have?.startsWith(p));
  }));
}

/** Names an app gives everybody who typed none ("boostmebitch.com user"): no fact about a person. */
const NO_NAME = /^(?:\S+\.\S+ user|a yata listener|anonymous)$/i;

/** Boostr_Bot gets some Fountain boosts with 2% on top: 420 sats are 429 there. */
const FEE_MAX = 1.03;

/**
 * Is `other` about the boost that the bot's note `bot` announces? `other` is a
 * listener's own note or, for Boostr_Bot, the YATA bot's (`theirs`).
 *
 * The show, the episode, the app and the time must agree, and the amount must not
 * disagree. None of these says WHO paid, and two people do send the same sats in
 * the same minute. So one more fact must: the payer's key, the message, or between
 * two bots the payer's name. Anybody can copy a message, so with that alone a
 * listener's own note needs `paidBefore`. A bot's message that is not in the other
 * note always means two boosts here (`senderMatches` reads no message).
 *
 * Boostr_Bot gets no payer and no message from YATA's own site. There the episode
 * number and the exact amount are enough, but only for the card of the show's own
 * bot: that one posts a card for every boost sent there, so a second boost has one too.
 *
 * The answer is false, or which fact was it: a match by words goes before one without.
 */
function sameBoost(bot: EchoNote, said: AnnouncedBoost, other: EchoNote, theirs: AnnouncedBoost | null): 'words' | 'facts' | false {
  const gap = Math.abs(bot.createdAt - other.createdAt);
  const late = gap > (theirs || bot.pubkey === YATA_BOT ? SHOW_BOT_WINDOW_SEC : ECHO_WINDOW_SEC);
  if (late && (bot.pubkey !== YATA_BOT || gap > LATE_WINDOW_SEC)) return false;
  if (!shareOne(guidsOf(bot), guidsOf(other))) return false;
  const app = appKey(said.app);
  if (app !== (theirs ? appKey(theirs.app) : ownApp(other))) return false;

  const text = (theirs ? theirs.message : other.rawEvent?.content) ?? '';
  const sameNumber = app === 'yata' && said.episodeNumber !== null && said.episodeNumber === theirs?.episodeNumber;
  if (bot.episodeGuids.length
    ? !shareOne(bot.episodeGuids, other.episodeGuids)
    : other.episodeGuids.length > 0 && !sameNumber) return false;

  const sameMessage = said.message !== null && holdsMessage(text, said.message);
  if (said.message !== null && !sameMessage) return false;

  const payer = theirs ? theirs.sender : other.pubkey;
  const byKey = said.sender !== null && payer !== null;
  if (byKey ? said.sender !== payer : !theirs && !paidBefore(bot, other, app)) return false;

  // The note's own `amount` tag is its writer's claim too.
  const msat = byKey ? other.amountMsat : other.receipt?.msat ?? null;
  const figures = theirs ? theirs.sats : msat === null ? [] : [msat / 1000];
  const exact = figures.some((n) => said.sats.includes(n));
  const close = sameMessage && figures.some((n) => said.sats.some((s) => s >= n && s <= Math.ceil(n * FEE_MAX)));
  if (figures.length && !exact && !close) return false;

  if (late) {
    return byKey && exact && sameMessage && said.message!.length >= LATE_MESSAGE_MIN && bot.episodeGuids.length > 0 && 'words';
  }
  // An amount that is not known yet does not disagree, but a free comment has none at all.
  if (sameMessage) return 'words';
  const sameName = !!said.name && !NO_NAME.test(said.name) && theirs?.name === said.name;
  return exact && (byKey || sameName || sameNumber) && 'facts';
}

/**
 * The announcements a feed should NOT render, each with the note that stays for
 * the same boost. That note is always in the list and is never hidden itself.
 *
 * An announcement E with a `sender` tag and a note O are the same boost when ALL
 * of these hold:
 *  - E's `sender` names O's author, and O names no other sender itself;
 *  - they share a `podcast:item:guid`; or neither has one, and they share the show
 *    and one known amount (a boost to a whole show);
 *  - they are within `ECHO_WINDOW_SEC` of each other, in either order (MSP 2.0's
 *    bot posted 3 s BEFORE the sender's note it echoed);
 *  - their amounts do not DISAGREE. A Fountain note has no `amount` tag and
 *    adopts one from its quoted kind:9735 only after a later stage, so "not
 *    known yet" must not block the match; two known, different amounts are two
 *    boosts.
 *
 * For the two bots with a fixed text, `sameBoost` is a second way to match.
 *
 * And the pairing is ONE TO ONE per bot: one boost absorbs at most one
 * announcement from each bot, the one with its message, else the nearest in time. Somebody who boosts one
 * track twice in ten minutes from an app that posts no note for the second
 * gets two announcements and one note; hiding both would lose a payment from
 * the feed. Two different bots announcing the one boost are both absorbed.
 * The show bot's notes are placed first, so a Boostr_Bot note that matches one of
 * them counts against the boost that note belongs to, not against a new one.
 *
 * Order-independent and pure: the same list in any order gives the same map.
 */
export function boostEchoes(notes: readonly EchoNote[]): Map<string, string> {
  const own: EchoNote[] = [];
  const shows: Announcement[] = [];
  const others: Announcement[] = [];
  for (const note of notes) {
    const a = { note, said: announcedBoost(note), sender: echoSender(note) };
    if (!a.said && !a.sender) own.push(note);
    else (note.pubkey === YATA_BOT ? shows : others).push(a);
  }

  const kept = new Map<string, string>();
  const absorbed = new Set<string>();
  const place = (echoes: Announcement[], cards: Announcement[]) => {
    const pairs = echoes.flatMap(({ note, said, sender }) => [
      ...own.map((to) => ({ to, by: (said && sameBoost(note, said, to, null)) || (to.pubkey === sender && senderMatches(note, to)) })),
      ...cards.map((c) => ({ to: c.note, by: said && c.said && sameBoost(note, said, c.note, c.said) })),
    ].filter(({ by }) => by).map(({ to, by }) => ({ echo: note, to, words: by === 'words', gap: Math.abs(note.createdAt - to.createdAt) })));
    // By words first, then the nearest, then by id, so the answer never depends on list order.
    pairs.sort((a, b) => Number(b.words) - Number(a.words) || a.gap - b.gap || cmp(a.echo.id, b.echo.id) || cmp(a.to.id, b.to.id));
    for (const { echo, to } of pairs) {
      const root = kept.get(to.id) ?? to.id;
      const slot = `${root}|${echo.pubkey}`;
      if (kept.has(echo.id) || absorbed.has(slot)) continue;
      kept.set(echo.id, root);
      absorbed.add(slot);
    }
  };
  place(shows, []);
  place(others, shows);
  return kept;
}

interface Announcement { note: EchoNote; said: AnnouncedBoost | null; sender: string | null }

/** The tests of `boostEchoes` for a note whose `sender` tag names `own`'s author. */
function senderMatches(echo: EchoNote, own: EchoNote): boolean {
  if (Math.abs(echo.createdAt - own.createdAt) > ECHO_WINDOW_SEC) return false;
  const known = echo.amountMsat !== null && own.amountMsat !== null;
  if (known && echo.amountMsat !== own.amountMsat) return false;
  if (echo.episodeGuids.length || own.episodeGuids.length) return shareOne(echo.episodeGuids, own.episodeGuids);
  return known && shareOne(guidsOf(echo), guidsOf(own));
}

/** The ids `boostEchoes` hides. */
export function boostEchoIds(notes: readonly EchoNote[]): Set<string> {
  return new Set(boostEchoes(notes).keys());
}

/**
 * `notes` without the announcements `boostEchoes` names, order kept. The answers
 * under a hidden card of the two bots above move to the note that stays, oldest first:
 * they are about the same boost, and with the card gone nothing else on the page would
 * lead to them. For another bot they go with the card, as ever: anybody can write free
 * text with a listener's key in `sender`, and answers to that are not about the boost.
 *
 * Each moved answer carries `movedFrom`, the note that started its thread: the hidden
 * one, or null when that is itself an answer and the root is not known. The card needs
 * it, because an answer to a moved answer must name THAT root and not the card it is
 * drawn under (`threadRootId`, ./thread-tags.ts).
 */
export function dropBoostEchoes<T extends EchoNote & { replies?: T[]; movedFrom?: string | null }>(notes: readonly T[]): T[] {
  const kept = boostEchoes(notes);
  if (!kept.size) return [...notes];
  const moved = new Map<string, T[]>();
  for (const n of notes) {
    const to = kept.get(n.id);
    if (!to || !n.replies?.length || !announcedBoost(n)) continue;
    const movedFrom = n.rawEvent.tags.some((t) => t[0] === 'e') ? null : n.id;
    moved.set(to, [...(moved.get(to) ?? []), ...n.replies.map((r) => ({ ...r, movedFrom }))]);
  }
  return notes.filter((n) => !kept.has(n.id)).map((n) => {
    const more = moved.get(n.id);
    if (!more) return n;
    const replies = [...(n.replies ?? []), ...more].sort((a, b) => a.createdAt - b.createdAt || cmp(a.id, b.id));
    return { ...n, replies };
  });
}

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
