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
// THE ACCOUNTS IN `ACCOUNTS` ARE READ MORE CLOSELY, BY THEIR EXACT KEYS (`announcedBoost`),
// because they write the facts in a fixed text and not, or not always, in tags. There
// a pair needs the show, the episode, the app, the time and the amount to agree, AND one
// fact that says who paid: see `sameBoost`. A text that does not fit its form is not
// read at all, and in doubt both cards stay.
//
// Which card stays (Chad, 2026-12-25): the listener's own note, else the note of the show
// it was sent to or of the website that signed for a visitor with no account, else one
// bot's: the order of `ACCOUNTS`. The figures read out of a text are for this decision
// only. They never become an amount on a card, in a sum or in a payment.
//
// Measured on the relays 2026-10-02 (the `sender` tag) and 2026-12-25 (the texts, 62
// days). `scripts/check-boost-echo.mjs` replays the real pairs.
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
 * The same for a pair with a note of a show's own bot in it (`slow`). Those bots collect
 * boosts about every ten minutes: YATA's notes stood 126 to 582 s after the listener's own,
 * so 600 s would lose the next slow one. Its pairs need more facts than a `sender` tag does.
 */
export const SHOW_BOT_WINDOW_SEC = 1200;

/**
 * And when such a bot was away it posts what it missed: three notes of 2026-12-19 stood 19
 * and 45 hours after the listener's. So far apart a pair needs EVERY fact, stated on
 * both sides: the payer's key, the episode, the exact amount and the message. And the
 * message must be one that nobody types twice by chance, which "Test" is not.
 */
export const LATE_WINDOW_SEC = 3 * 86400;
const LATE_MESSAGE_MIN = 40;

/** The bot of the show "You Are The Algorithm", feed cb8c973f-ed99-4658-b0d8-51524529a31d. */
export const YATA_BOT = 'f6233f6479197f161e1491859993f82e09a4cc381d773c74888e123a5c78bc5c';
export const BOOSTR_BOT = 'adab4ccd313996520304a5b1ec6c4076bc271bc6a3236702321c5811009d0649';

interface Account {
  /** Its fixed text, read. Null when the note does not fit it. */
  read: (note: EchoNote) => AnnouncedBoost | null;
  /** It collects boosts every ten minutes or so: `SHOW_BOT_WINDOW_SEC`. */
  slow?: true;
  /** A website that signs what a visitor typed. It takes a bot's card only by `saysNoMore`. */
  site?: true;
  /** The person whose own node the bot runs on. It posts only what that node SENT: `nodeSays`. */
  owner?: string;
}

/**
 * The accounts that post boosts of OTHER people, best card first: the shows' own, then the
 * bots. The text of an account that is not here is never read.
 *
 * TO ADD ONE: docs/nostr.md, "One boost, one card". Take the key from the site's own
 * `/.well-known/nostr.json`, or from notes that agree with the listeners' own, and never
 * from a profile name.
 */
export const ACCOUNTS: ReadonlyMap<string, Account> = new Map<string, Account>([
  // Shows.
  [YATA_BOT, { read: (n) => showBotBoost(n, 'YATA', '#YATA'), slow: true }],
  // The show "Local Bitcoiners", localbitcoiners.com: the same form as YATA's.
  ['c330881e28768381dd8bdfd274341dca0c5882c29b8642ea4bc82f7563264592', { read: (n) => showBotBoost(n, 'Local Bitcoiners', '#LocalBitcoiners'), slow: true }],
  // Websites, for a visitor with no account. Our own two: the keys, hosts and names of
  // `lib/brand.ts`, which this file cannot import (`check:echo` compares them).
  ['3820f4ff8587747530c7feafe47c1e592e3ce0fd2929b4f907e40714bd26f408', { read: (n) => ourSiteBoost(n, 'www.boostmebitch.com', 'BoostMeBitch'), site: true }],
  ['0f49681278b9476945ab7860f2c700974f878ce9b8155ad893463336811739e8', { read: (n) => ourSiteBoost(n, 'www.boostmebuddy.com', 'BoostMeBuddy'), site: true }],
  // "boostbot" of onlyboosts.social.
  ['3a87a19c801d57111b0905569225d2b20b39d154fc93bef5a8f2860c409b84d9', { read: onlyBoostsBoost, site: true }],
  // Bots.
  [BOOSTR_BOT, { read: cardBoost }],
  // BoostAfterBoost, the bot of the show "Bowl After Bowl".
  ['48b9a2a96255f6b253f2fedffbeeaac1bdce5051daa546b198f800cb5535e80e', { read: lineBoost }],
  // MSP_bot, of musicsideproject.com.
  ['ffff6a7af32ea2239cb71548f476eec0dd9ae56673abda536bef5c241276fc3e', { read: cardBoost }],
  // candr_boost_bot, of the show "Chad and Reeds Podcast".
  ['978bbd44d918cc998c21f63150171046ae1173bbea1b7d1c6500d82b1063ed36', { read: lineBoost }],
  // V4V_music_app, of v4vmusic.com.
  ['f051ceb67c01d65e6d6168f9bb4d76222c4450e85757c93931ad2bc316cbc1cb', { read: v4vMusicBoost }],
  // chadf_boostbot: the boosts that ChadF sends, from his own node.
  ['f3bd42a91af5f3f1c40ca45ad2269464ab79996b32da78e8ed2ab91111b08e65', { read: cardBoost, owner: 'f7922a0adb3fa4dda5eecaa62f6f7ee6159f7f55e08036686c68e08382c34788' }],
]);
const RANK = new Map([...ACCOUNTS.keys()].map((key, i) => [key, i]));
const rankOf = (note: EchoNote): number => RANK.get(note.pubkey) ?? RANK.size;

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

/** What an account's fixed text says about the boost it announces. For pairing only. */
export interface AnnouncedBoost {
  /** The figures the text states: what arrived and, when a part failed, what was sent. */
  sats: number[];
  app: string;
  /** The payer: a pubkey, or the plain name the app sent. */
  sender: string | null;
  name: string | null;
  message: string | null;
  episodeNumber: number | null;
  /** Of a website's note: the titles its text names, and the people (hex). */
  titles?: string[];
  people?: string[];
}

/** No text of these accounts is near it (the longest of 62 days has 1,162 characters), and a pattern reads a huge one slowly. */
const TEXT_MAX = 5000;
const satsOf = (figure: string): number => Number(figure.replace(/,/g, ''));
const numberOf = (m: RegExpMatchArray | null | undefined): number | null => (m ? Number(m[1]) : null);
const tagOf = (note: EchoNote, name: string): string | undefined => note.rawEvent?.tags?.find((t) => t[0] === name)?.[1];
/** What a bot writes for a boost with no message. */
const NO_MESSAGE = /^(?:\*no comment with boost\*|no message)$/i;
const messageOf = (text: string | undefined): string | null => {
  const message = text?.trim();
  return message && squash(message) && !NO_MESSAGE.test(message) ? message : null;
};

/**
 * The boost a note announces, for the accounts of `ACCOUNTS` and for nobody else: the
 * same words under another key are that person's own note. Null for a text that
 * does not fit the form.
 */
export function announcedBoost(note: EchoNote): AnnouncedBoost | null {
  if ((note.rawEvent?.content.length ?? 0) > TEXT_MAX) return null;
  return ACCOUNTS.get(note.pubkey)?.read(note) ?? null;
}

const SHOW_PAID = /^💰 ([\d,]+) sats 📱 via (.+?)(?: \(([\d,]+) sats intended; \d+ legs? failed\))?$/;

/**
 * The form of a show's own bot, one fact a line. Read from both ends, because the
 * message is the listener's own text and may hold any line at all:
 *
 *   <picture url>                      not always
 *   ⚡ New boost on <show>!
 *   💰 378 sats 📱 via <app> (420 sats intended; 1 leg failed)
 *   👤 nostr:npub1… or a plain name    not always
 *   💬 <message, any number of lines>  not always
 *   📅, 🛒 or 📄 <link>                not always
 *   🎙️ #6 <title>                      not always
 *   🎵 <song>                          not always
 *   🔗 <link>                          not always
 *   (an empty line)
 *   #<show>
 */
function showBotBoost(note: EchoNote, show: string, lastLine: string): AnnouncedBoost | null {
  const lines = (note.rawEvent?.content ?? '').trimEnd().split('\n');
  if (/^https?:\/\/\S+$/.test(lines[0])) lines.shift();
  if (lines.shift() !== `⚡ New boost on ${show}!`) return null;
  const paid = lines.shift()?.match(SHOW_PAID);
  if (!paid || lines.pop() !== lastLine || lines.pop() !== '') return null;
  const last = (mark: string) => (lines.length && lines[lines.length - 1].startsWith(mark) ? lines.pop() : undefined);
  last('🔗 ');
  last('🎵 ');
  const title = last('🎙️ ');
  // A boost of an event, a listing or an article on the show's site: its link, not the listener's words.
  ['📅 ', '🛒 ', '📄 '].forEach(last);
  const who = lines[0]?.startsWith('👤 ') ? lines.shift()!.slice('👤 '.length).trim() : null;
  const text = lines.join('\n');
  if (text && !text.startsWith('💬 ')) return null;
  return {
    sats: [paid[1], paid[3]].filter(Boolean).map(satsOf),
    app: paid[2],
    ...payerOf(who),
    message: messageOf(text.slice('💬 '.length)),
    episodeNumber: numberOf(title?.match(/#(\d+)\b/)),
  };
}

/** A payer written as `nostr:npub1…` or as a plain name. */
function payerOf(who: string | null): { sender: string | null; name: string | null } {
  const sender = who?.startsWith('nostr:') ? pubkeyOf(who.slice('nostr:'.length)) : null;
  return { sender, name: sender ? null : who };
}

const CARD_HEADLINE = '⚡ Boost ⚡\n\n';
const CARD_PAID = /^(?:(.+) b|B)oosted ([\d,]+) sats(?: (?:→|to) .*)?$/;

/**
 * The form of Boostr_Bot, MSP_bot and chadf_boostbot: "⚡ Boost ⚡", the
 * message, then "<name> boosted N sats → <show>" (or "to <show> via <app>") and "📻
 * <episode>". The amount is in a tag. The LAST such line is the account's own; one before
 * it stands in the listener's message.
 */
function cardBoost(note: EchoNote): AnnouncedBoost | null {
  const content = note.rawEvent?.content ?? '';
  if (note.amountMsat === null || !content.startsWith(CARD_HEADLINE)) return null;
  const lines = content.slice(CARD_HEADLINE.length).split('\n');
  const at = lines.map((l) => CARD_PAID.test(l)).lastIndexOf(true);
  if (at < 0) return null;
  const app = tagOf(note, 'app') ?? lines[at].match(/^.* via (.+)$/)?.[1] ?? tagOf(note, 'client');
  if (!app) return null;
  return {
    sats: [note.amountMsat / 1000],
    app,
    sender: echoSender(note),
    name: lines[at].match(CARD_PAID)?.[1] ?? null,
    message: messageOf(lines.slice(0, at).join('\n')),
    episodeNumber: numberOf(lines[at + 1]?.match(/^📻 (?:Episode |#)(\d+)\b/)),
  };
}

/**
 * BoostAfterBoost and candr_boost_bot: `💥 [<show>] [<episode>] <name> boosted N sats saying "<message>" via <app>`.
 * Two titles at most, not any number: each `[] ` that may be given back multiplies the time a hostile text takes.
 */
const LINE = /^\S+ (?:\[[^\]]*\] ){0,2}(.+?) boosted \u200b?([\d,]+) sats(?: saying "([\s\S]*)")?(?: @[\d:]+)? via (.+)\n\n/;
function lineBoost(note: EchoNote): AnnouncedBoost | null {
  const m = note.rawEvent?.content?.match(LINE);
  return m ? { sats: [satsOf(m[2])], app: m[4], sender: echoSender(note), name: m[1], message: messageOf(m[3]), episodeNumber: null } : null;
}

/** V4V_music_app: `⚡ N sats from <name> via <app>`, a 🎵, 🎧 and 🎶 line, `💬 <message>`, `#V4V`. */
const V4V = /^⚡ ([\d,]+) sats from (.+) via (.+)\n(?:\n🎵 .*\n)?(?:\n🎧 .*\n)?(?:\n🎶 .*\n)?(?:\n💬 ([\s\S]*)\n)?\n#V4V\n/;
function v4vMusicBoost(note: EchoNote): AnnouncedBoost | null {
  const m = note.rawEvent?.content?.match(V4V);
  return m ? { sats: [satsOf(m[1])], app: m[3], sender: echoSender(note), name: m[2], message: messageOf(m[4]), episodeNumber: null } : null;
}

/**
 * The notes of the websites. Their servers sign what the browser of a visitor sends, so
 * every line must be one that the site's own builder writes, and what a line says goes into
 * the answer, for `saysNoMore`. Any other line, and the note is not read: both cards stay.
 *
 * Our own two sites (`formatContent`, ./boost-notes.ts), an empty line between the blocks:
 *
 *   ⚡ Boost ⚡
 *   <message, any text>                                       not always
 *   [<name> b|B]oosted N sats to <titles> via <app>
 *   <podcastindex.org link, before 2026-11-22> <link to the site>
 *   <banner of the site>                                      not always
 *   nostr:npub1… (a line each, all with a `p` tag)            not always
 *   nostr:nevent1… (the receipt of the `q` tag)               not always
 *
 * The line "🎧 Heard on <playlist>" is not read: no bot says it, so nothing confirms it.
 */
function ourSiteBoost(note: EchoNote, host: string, app: string): AnnouncedBoost | null {
  const blocks = (note.rawEvent?.content ?? '').split('\n\n');
  if (blocks.length < 3 || blocks.shift() !== '⚡ Boost ⚡' || tagOf(note, 'client') !== app) return null;
  if (blocks.at(-1)!.startsWith('nostr:nevent1') && !isOwnReceipt(note, blocks.pop()!)) return null;
  const people = blocks.at(-1)?.startsWith('nostr:npub1') ? blocks.pop()!.split('\n').map((l) => (l.startsWith('nostr:') ? pubkeyOf(l.slice('nostr:'.length)) : null)) : [];
  if (new Set(people).size !== people.length || people.some((key) => !key || !hasTag(note, 'p', key))) return null;
  // The picture and the text in it are whatever the browser sent, and no bot confirms them:
  // the card does not draw the banner once it took a bot's place (`dropBoostEchoes`).
  const banner = `https://${host}/api/og/boost.png?`;
  if (blocks.at(-1)?.startsWith(banner) && !/^[\w.*%=&+-]+$/.test(blocks.pop()!.slice(banner.length))) return null;
  const links = blocks.pop()?.split('\n') ?? [];
  if (links.length > 1 && (note.createdAt >= PI_LINK_UNTIL || !/^https:\/\/podcastindex\.org\/podcast\/\d+(?:\?episode=\d+)?$/.test(links.shift()!))) return null;
  if (links.length !== 1 || !isOwnLink(note, links[0], host)) return null;
  const m = blocks.pop()?.match(/^(?:(.+) b|B)oosted ([1-9]\d*) sats to (.+) via (\S+)$/);
  if (!m || m[4] !== app) return null;
  return siteSaid(note, m[2], app, m[1], blocks.join('\n\n'), m[3].split(/ (?:by|from|of) /), people as string[]);
}

/**
 * Is this line the address of the show or the episode that the note's own `i` tags name?
 * The card draws the line as it stands, so it is matched as it stands: `new URL` drops a
 * `/../`, a password and a tab, and any text can hide in those.
 */
const OWN_LINK = /^(?:https:\/\/)?([\w.-]+)(?:\/\?(?:podcast|album|playlist)=([\w.~%+!*'()-]+)(?:&episode=([\w.~%+!*'()-]+))?)?$/;
function isOwnLink(note: EchoNote, line: string, host: string): boolean {
  const m = line.match(OWN_LINK);
  const names = (raw: string | undefined, kind: string) => {
    if (raw === undefined) return true;
    try { return hasTag(note, 'i', kind + decodeURIComponent(raw.replace(/\+/g, ' '))); } catch { return false; }
  };
  return m?.[1] === host && names(m[2], 'podcast:guid:') && names(m[3], 'podcast:item:guid:');
}
/** Our builder wrote the podcastindex.org address until 2026-11-22, and a site signs a note of now only. */
const PI_LINK_UNTIL = Date.UTC(2026, 10, 23) / 1000;

/**
 * OnlyBoosts: <picture of the site, by its own name>, "⚡Just boosted 100 sats 📱 via onlyboosts.social",
 * "👤 From <name>", `💬 "<message>"`, an empty line, "🎙️ <show> • <episode>", <link to the
 * site's page of the episode>, nostr:nevent1….
 */
const ONLYBOOSTS = /^(?:https:\/\/onlyboosts\.social\/assets\/note-banner-boost-\d{4}-\d{2}\.png\n)?⚡Just boosted ([\d,]+) sats 📱 via onlyboosts\.social\n(?:👤 From (.+)\n)?(?:💬 "([\s\S]*)"\n)?\n🎙️ (.+)\n(?:https:\/\/onlyboosts\.social\/episode\/(\S+)\n)?(nostr:nevent1\w+)$/;
function onlyBoostsBoost(note: EchoNote): AnnouncedBoost | null {
  const m = note.rawEvent?.content?.match(ONLYBOOSTS);
  if (!m || (m[5] && !hasTag(note, 'i', `podcast:item:guid:${m[5]}`)) || !isOwnReceipt(note, m[6])) return null;
  return siteSaid(note, m[1], 'onlyboosts.social', m[2], m[3], m[4].split(' • '), []);
}

function siteSaid(note: EchoNote, figure: string, app: string, name: string | undefined, message: string | undefined, titles: string[], people: string[]): AnnouncedBoost | null {
  const sats = satsOf(figure);
  // The card shows the `amount` tag, and a person reads the sentence.
  if (note.amountMsat !== sats * 1000) return null;
  // Empty lines are words that `squash` does not see, and a hundred of them push the rest away.
  if (/[\s\u200b]{4}/.test(message ?? '')) return null;
  // A piece of an address in the bot's text is the address of somebody else.
  if (titles.some((t) => t.includes('://'))) return null;
  return { sats: [sats], app, sender: null, name: name ?? null, message: messageOf(message), episodeNumber: null, titles, people };
}

const hasTag = (note: EchoNote, name: string, value: string): boolean => (note.rawEvent?.tags ?? []).some((t) => t[0] === name && t[1] === value);

/** Does this `nostr:nevent1…` name the one event of the `q` tag, by the note's own author? */
function isOwnReceipt(note: EchoNote, address: string): boolean {
  try {
    const decoded = nip19.decode(address.slice('nostr:'.length));
    return decoded.type === 'nevent' && decoded.data.author === note.pubkey && hasTag(note, 'q', decoded.data.id);
  } catch { return false; }
}

const TITLES_MAX = 8;
/** `squash` drops the spaces, and a space inside an address makes it another address. */
const addressesOf = (message: string | null): string => (message?.match(/https?:\/\/\S+/gi) ?? []).join(' ');

/**
 * Does the website's note say nothing that the bot's note does not say too? For a sat a
 * stranger gets any text signed by our site (`/api/nostr/site-sign`), so without this a
 * copy of a real boost with an advertisement in it would take the place of the bot's card.
 * The bot had its facts from the payment. The same words, web addresses, name and amount;
 * and no show, episode, title or person that the bot does not name.
 */
function saysNoMore(bot: EchoNote, said: AnnouncedBoost, site: EchoNote, its: AnnouncedBoost): boolean {
  const text = squash(bot.rawEvent?.content ?? '');
  return squash(said.message ?? '') === squash(its.message ?? '')
    && addressesOf(said.message) === addressesOf(its.message)
    && (its.name === null || its.name === said.name)
    && its.sats.every((n) => said.sats.includes(n))
    && guidsOf(site).every((g) => guidsOf(bot).includes(g))
    && site.episodeGuids.every((g) => bot.episodeGuids.includes(g))
    && !!its.titles && its.titles.length <= TITLES_MAX && its.titles.every((t) => squash(t) && text.includes(squash(t)))
    && !!its.people?.every((key) => hasTag(bot, 'p', key));
}

/** A boost of a song in a show has four `i` tags; the most in 62 days of notes was five. */
const GUIDS_MAX = 20;
const guidsOf = (note: EchoNote): string[] => (note.rawEvent?.tags ?? [])
  .filter((t) => t[0] === 'i' && t[1]?.startsWith('podcast:guid:')).map((t) => t[1]);
const shareOne = (a: readonly string[], b: readonly string[]): boolean => a.some((x) => b.includes(x));
/**
 * Do two notes name the same episode? A boost for a song in a show names both, and an app
 * may leave one out. But with a different song beside the same show it is another boost.
 */
const sameEpisode = (a: readonly string[], b: readonly string[]): boolean => {
  const [few, many] = a.length < b.length ? [a, b] : [b, a];
  return few.length > 0 && few.every((x) => many.includes(x));
};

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
  const client = tagOf(note, 'client');
  if (client) return appKey(client);
  return (note.rawEvent?.tags ?? []).some((t) => t[0] === 'i' && t[2]?.startsWith('https://fountain.fm/')) ? 'fountain' : null;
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

/** The bots write a line break as a break, as a space or as nothing at all. */
const squash = (text: string): string => text.replace(/[\s\u200b]+/g, '');
/**
 * The start of a message that a bot cut, or null: candr_boost_bot cuts at 400 with a "…", and
 * Boostr_Bot and V4V_music_app at 500 with no mark (a space at the end is gone: 498). Any other
 * message is whole, so the same words with more after them are another message.
 */
function startOf(message: string): string | null {
  if (message.length >= 100 && message.endsWith('…')) return squash(message.slice(0, -1));
  return message.length >= 490 && message.length <= 500 ? squash(message) : null;
}

/** Does a listener's note hold `message` as whole paragraphs? "Test" is not in "Test 2". */
function holdsMessage(text: string, message: string): boolean {
  // OnlyBoosts writes its message on a line of its own, and like bullishBoosts in quotation marks.
  let whole = '';
  const starts: number[] = [];
  const ends = new Set<number>();
  // One string and positions in it: the text is a stranger's, and may have 20,000 paragraphs.
  for (const p of text.split(/\n\s*\n|^💬 /m).map(squash)) {
    starts.push(whole.length);
    whole += p;
    ends.add(whole.length);
  }
  const want = squash(message);
  const start = startOf(message);
  return starts.some((at) => ['', '"'].some((quote) => (start !== null && whole.startsWith(quote + start, at))
    || (whole.startsWith(quote + want + quote, at) && ends.has(at + want.length + 2 * quote.length))));
}

/** Names an app gives everybody who typed none ("boostmebitch.com user"): no fact about a person. */
const NO_NAME = /^(?:\S+\.\S+ user|a yata listener|anonymous)$/i;
/** The longest name of 62 days has 96 characters, and `NO_NAME` reads a huge one slowly. */
const NAME_MAX = 200;
/** A name as every bot writes it: one leaves out the "++" of "Thissong++". */
const nameKey = (name: string): string => name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '') || name;

/** The name of a person that an account states, or null. */
const personOf = (said: AnnouncedBoost | null): string | null => (said?.name && said.name.length <= NAME_MAX && !NO_NAME.test(said.name) ? nameKey(said.name) : null);
const otherName = (a: AnnouncedBoost | null, b: AnnouncedBoost | null): boolean => {
  const [x, y] = [personOf(a), personOf(b)];
  return x !== null && y !== null && x !== y;
};
/** Two accounts' texts of one message: equal, or one the cut start of the other. */
const sameWords = (a: string, b: string): boolean => {
  const [x, y, startX, startY] = [squash(a), squash(b), startOf(a), startOf(b)];
  return x === y || (startX !== null && y.startsWith(startX)) || (startY !== null && x.startsWith(startY));
};

/** The bots state some boosts with a fee on top or taken off: 420 sats are 429 at Boostr_Bot. */
const FEE_MAX = 1.03;
const nearly = (a: number, b: number): boolean => Math.max(a, b) <= Math.ceil(Math.min(a, b) * FEE_MAX);

/**
 * Is `other` about the boost that the listed account's note `bot` announces? `other` is a
 * listener's own note, or the note of an account that ranks higher (`theirs`).
 *
 * The show, the episode, the app and the time must agree, and the amount must not
 * disagree. None of these says WHO paid, and two people do send the same sats in
 * the same minute. So one more fact must: the payer's key, the message, or between
 * two accounts the payer's name. Anybody can copy a message, so with that alone a
 * listener's own note needs `paidBefore`. A message that is not in the other
 * note always means two boosts here (`senderMatches` reads no message).
 *
 * Boostr_Bot gets no payer and no message from YATA's own site. There the episode
 * number and the exact amount are enough, but only for the card of the show's own
 * bot: that one posts a card for every boost sent there, so a second boost has one too.
 *
 * The answer is false, or which fact was it: a match by words goes before one without.
 */
function sameBoost(bot: EchoNote, said: AnnouncedBoost, other: EchoNote, theirs: AnnouncedBoost | null): 'words' | 'facts' | false {
  const [mine, its] = [ACCOUNTS.get(bot.pubkey), ACCOUNTS.get(other.pubkey)];
  const gap = Math.abs(bot.createdAt - other.createdAt);
  const late = gap > (mine?.slow || its?.slow ? SHOW_BOT_WINDOW_SEC : ECHO_WINDOW_SEC);
  if (late && (gap > LATE_WINDOW_SEC || !mine?.slow || theirs || said.sender !== other.pubkey)) return false;
  if (!shareOne(guidsOf(bot), guidsOf(other))) return false;
  const app = appKey(said.app);
  if (app !== (theirs ? appKey(theirs.app) : ownApp(other))) return false;
  if (theirs && its?.site && !saysNoMore(bot, said, other, theirs)) return false;

  const sameNumber = app === 'yata' && said.episodeNumber !== null && said.episodeNumber === theirs?.episodeNumber;
  if (bot.episodeGuids.length
    ? !sameEpisode(bot.episodeGuids, other.episodeGuids)
    : other.episodeGuids.length > 0 && !sameNumber) return false;

  // Who paid comes before the message: a stranger's text is read only when it can count.
  const payer = theirs ? theirs.sender : other.pubkey;
  const byKey = said.sender !== null && payer !== null;
  if (byKey ? said.sender !== payer : !theirs && !paidBefore(bot, other, app)) return false;

  const sameMessage = said.message !== null
    && (theirs ? !!theirs.message && sameWords(said.message, theirs.message) : holdsMessage(other.rawEvent?.content ?? '', said.message));
  // A listener's own note may hold words that the bot does not. Two accounts were told the same.
  if (!sameMessage && (said.message !== null || (theirs?.message && app !== 'yata'))) return false;

  // The note's own `amount` tag is its writer's claim too.
  const msat = byKey ? other.amountMsat : other.receipt?.msat ?? null;
  const figures = theirs ? theirs.sats : msat === null ? [] : [msat / 1000];
  const exact = figures.some((n) => said.sats.includes(n));
  const close = sameMessage && figures.some((n) => said.sats.some((x) => nearly(x, n)));
  if (figures.length && !exact && !close) return false;

  if (late) {
    return exact && sameMessage && said.message!.length >= LATE_MESSAGE_MIN && bot.episodeGuids.length > 0 && 'words';
  }
  // An amount that is not known yet does not disagree, but a free comment has none at all.
  if (sameMessage) return 'words';
  return exact && (byKey || sameNumber || (!!personOf(said) && !!personOf(theirs))) && 'facts';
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
 * For the accounts in `ACCOUNTS`, a song's guid must not differ (`sameEpisode`),
 * `sameBoost` is a second way to match, and they also
 * match each other: then the one that stands higher in that list is the card.
 *
 * Every match joins two notes into one boost, the best match first: with a listener's own
 * note, then by words, then the nearest in time. ONE BOOST has at most one listener's note, at most one note from each
 * account, one payer, and no two notes that contradict each other (`contradict`); a match
 * that would break that joins nothing. And a note with words or a name but no key goes under a listener's
 * own note only by its own match with it, never by way of another account's: the `sender` a
 * bot writes is what the payer's app sent, so anybody can put their key there for 1 sat.
 * The one exception is the bot on the listener's own node (`nodeSays`).
 *
 * Somebody who boosts one track twice in ten minutes from an app that posts no note for the second gets
 * two announcements and one note; hiding both would lose a payment from the feed. Two
 * different bots announcing the one boost are both absorbed.
 *
 * Order-independent and pure: the same list in any order gives the same map.
 */
export function boostEchoes(notes: readonly EchoNote[]): Map<string, string> {
  const own: Announcement[] = [];
  const echoes: Announcement[] = [];
  for (const note of notes) {
    // Such a note names no boost, and each guid is compared with each of the other note.
    if ((note.rawEvent?.tags ?? []).filter((t) => t[0] === 'i').length > GUIDS_MAX) continue;
    // Hopp writes the sats of each boost in the text, so its note without them is a free comment.
    if (note.amountMsat === null && tagOf(note, 'client') === 'Hopp') continue;
    const a = { note, said: announcedBoost(note), sender: echoSender(note) };
    if (a.said || a.sender) echoes.push(a);
    else own.push(a);
  }

  const pairs: { echo: Announcement; to: Announcement; words: boolean; gap: number; mine: boolean }[] = [];
  const pair = (echo: Announcement, to: Announcement, by: 'words' | 'facts' | boolean | null) => {
    if (by) pairs.push({ echo, to, words: by === 'words', gap: Math.abs(echo.note.createdAt - to.note.createdAt), mine: !to.said && !to.sender });
  };
  for (const echo of echoes) {
    const { note, said, sender } = echo;
    for (const to of own) pair(echo, to, (said && sameBoost(note, said, to.note, null)) || (to.note.pubkey === sender && senderMatches(note, to.note)));
    if (!said) continue;
    for (const c of echoes) if (c.said && rankOf(c.note) < rankOf(note)) pair(echo, c, sameBoost(note, said, c.note, c.said));
  }
  // The listeners' own notes first, then by words, then the nearest, then by id, so the answer
  // never depends on list order.
  pairs.sort((a, b) => Number(b.mine) - Number(a.mine) || Number(b.words) - Number(a.words) || a.gap - b.gap
    || cmp(a.echo.note.id, b.echo.note.id) || cmp(a.to.note.id, b.to.note.id));

  // Each note starts as a boost of its own: its notes by author, a listener's under ''.
  const boosts = new Map<string, Boost>();
  for (const a of own) boosts.set(a.note.id, { by: new Map([['', a]]), payer: a.note.pubkey });
  for (const a of echoes) boosts.set(a.note.id, { by: new Map([[a.note.pubkey, a]]), payer: a.said?.sender ?? a.sender });
  // Boostr_Bot's empty card for a boost from YATA's own site holds nobody's words, and may follow.
  const unproved = (x: Announcement): boolean => !(x.said?.sender ?? x.sender) && !!(x.said?.message || personOf(x.said));
  for (const { echo, to, mine } of pairs) {
    const [a, b] = [boosts.get(echo.note.id)!, boosts.get(to.note.id)!];
    if (a === b) continue;
    if (a.payer && b.payer && a.payer !== b.payer) continue;
    const members = [...b.by.values()];
    // `mine` is a direct match, and those are all done before the first of the others.
    const [own, others] = a.by.has('') ? [a, members] : b.by.has('') ? [b, [...a.by.values()]] : [a, []];
    if (!mine && others.some((x) => unproved(x) && ![...own.by.values()].some((node) => nodeSays(node, x)))) continue;
    if ([...a.by].some(([author, x]) => b.by.has(author) || members.some((y) => contradict(x, y)))) continue;
    b.payer ??= a.payer;
    for (const [author, x] of a.by) { b.by.set(author, x); boosts.set(x.note.id, b); }
  }

  const kept = new Map<string, string>();
  for (const { by } of new Set(boosts.values())) {
    const card = by.get('') ?? [...by.values()].reduce((best, x) => (rankOf(x.note) < rankOf(best.note) ? x : best));
    for (const x of by.values()) if (x !== card) kept.set(x.note.id, card.note.id);
  }
  return kept;
}

/**
 * Does `node`, a note of the bot on the payer's own node, tell of the boost that `x` announces?
 *
 * Some apps put a name and no key into the boost (Hopp), so the bot of the show can name
 * nobody. The bot at the other end can: it posts what its owner's node PAID, and nobody else can
 * get a note from it. So it proves what a `sender` in another bot's note does not. It proves it
 * for its owner alone, and only the same boost: every fact of `sameBoost`, the exact sats and the
 * same name of a person. Somebody else who sends the same words and sats has another name.
 *
 * Not for a website's note: that one may be a second boost, sent without an account.
 */
function nodeSays(node: Announcement, x: Announcement): boolean {
  const owner = ACCOUNTS.get(node.note.pubkey)?.owner;
  if (!owner || node.sender !== owner || !node.said || !x.said || ACCOUNTS.get(x.note.pubkey)?.site) return false;
  return personOf(node.said) !== null && personOf(node.said) === personOf(x.said)
    && x.said.sats.some((n) => node.said!.sats.includes(n)) && !!sameBoost(node.note, node.said, x.note, x.said);
}

/**
 * Do two notes that a third one links tell of two boosts? Another song or episode, other words,
 * or another name, unless both name the same key. A listener's own note states no name here.
 * A `sender` note of an account that is not listed is anybody's to write, so it decides nothing.
 */
function contradict(a: Announcement, b: Announcement): boolean {
  if ([a, b].some((n) => n.sender && !ACCOUNTS.has(n.note.pubkey))) return false;
  const [x, y] = [a.note.episodeGuids, b.note.episodeGuids];
  if (x.length && y.length && !sameEpisode(x, y)) return true;
  if (a.said?.message && b.said?.message && !sameWords(a.said.message, b.said.message)) return true;
  const key = a.said?.sender ?? a.sender;
  return !(key && key === (b.said?.sender ?? b.sender)) && otherName(a.said, b.said);
}

interface Announcement { note: EchoNote; said: AnnouncedBoost | null; sender: string | null }
interface Boost { by: Map<string, Announcement>; payer: string | null }

/** The tests of `boostEchoes` for a note whose `sender` tag names `own`'s author. */
function senderMatches(echo: EchoNote, own: EchoNote): boolean {
  if (Math.abs(echo.createdAt - own.createdAt) > ECHO_WINDOW_SEC) return false;
  const known = echo.amountMsat !== null && own.amountMsat !== null;
  if (known && echo.amountMsat !== own.amountMsat) return false;
  if (echo.episodeGuids.length || own.episodeGuids.length) return (ACCOUNTS.has(echo.pubkey) ? sameEpisode : shareOne)(echo.episodeGuids, own.episodeGuids);
  return known && shareOne(guidsOf(echo), guidsOf(own));
}

/** The ids `boostEchoes` hides. */
export function boostEchoIds(notes: readonly EchoNote[]): Set<string> {
  return new Set(boostEchoes(notes).keys());
}

/**
 * `notes` without the announcements `boostEchoes` names, order kept. The answers
 * under a hidden card of an account in `ACCOUNTS` whose text is read move to the note that stays, oldest first:
 * they are about the same boost, and with the card gone nothing else on the page would
 * lead to them. For another bot they go with the card, as ever: anybody can write free
 * text with a listener's key in `sender`, and answers to that are not about the boost.
 *
 * Each moved answer carries `movedFrom`, the note that started its thread: the hidden
 * one, or null when that is itself an answer and the root is not known. The card needs
 * it, because an answer to a moved answer must name THAT root and not the card it is
 * drawn under (`threadRootId`, ./thread-tags.ts).
 *
 * A website's note that takes a bot's place carries `noBanner`: `<NoteCard>` does not draw
 * the site's banner on it. The banner's picture and text are in its address, which anybody
 * can have signed, and the bot's note cannot confirm a picture.
 */
export function dropBoostEchoes<T extends EchoNote & { replies?: T[]; movedFrom?: string | null; noBanner?: true }>(notes: readonly T[]): T[] {
  const kept = boostEchoes(notes);
  if (!kept.size) return [...notes];
  const moved = new Map<string, T[]>();
  for (const n of notes) {
    const to = kept.get(n.id);
    if (!to || !n.replies?.length || !announcedBoost(n)) continue;
    const movedFrom = n.rawEvent.tags.some((t) => t[0] === 'e') ? null : n.id;
    moved.set(to, [...(moved.get(to) ?? []), ...n.replies.map((r) => ({ ...r, movedFrom }))]);
  }
  const tookPlace = new Set(kept.values());
  return notes.filter((n) => !kept.has(n.id)).map((note) => {
    const n = tookPlace.has(note.id) && ACCOUNTS.get(note.pubkey)?.site ? { ...note, noBanner: true as const } : note;
    const more = moved.get(n.id);
    if (!more) return n;
    const replies = [...(n.replies ?? []), ...more].sort((a, b) => a.createdAt - b.createdAt || cmp(a.id, b.id));
    return { ...n, replies };
  });
}

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
