// Pins `boostEchoIds` (lib/nostr/boost-echo.ts) — which bot announcement of a
// boost a feed hides because the note the SENDER signed about it is on screen.
//
// Usage:
//   npm run check:echo
//
// THE REPORT THIS IS WRITTEN AGAINST (2026-10-02). The global feed showed one
// 500-sat boost as two cards: Quincy Simon's own Fountain note, and MSP 2.0's
// bot announcing the same payment 3 s earlier. Both are real signed events by
// two keys, so the id dedupe in the read index and in `mergeNotes` never sees
// them. The note the sender signed stays; the announcement goes.
//
// WHY THIS EARNS A CHECK SCRIPT. Each wrong version fails silently in one of two
// directions: a boost on two cards, which is the report, or a SECOND boost taken
// off the feed, which nobody reports because nothing on screen says a card is
// missing. The obvious version — "hide a note whose `sender` has a note in the
// list" — is `naive()` below, and it does the second: a different track, an hour
// apart, a different amount, a second announcement of a second boost, all
// hidden.
//
// THE FIXTURES ARE FROM THE WIRE, fetched from relay.damus.io / nos.lol /
// relay.primal.net on 2026-10-02: the screenshot pair, a Boostr_Bot echo of a
// BoostMeBuddy note, and an MSP 2.0 announcement whose amount disagrees with the
// sender's own note. Tags are verbatim except `imeta`, which the decision does
// not read; `content` is cut short for the same reason. The synthetic vectors
// are edits of those events, one field each, so each names what it moves.
//
// A note here is built the way `buildNote` (lib/nostr/discover.ts) builds the
// two fields this reads: `episodeGuids` through the shipping
// `nip73GuidsFromTags`, `amountMsat` from the `amount` tag. A Fountain note has
// no `amount` tag; it adopts its quoted kind:9735's amount at a LATER stage, so
// the vectors pass that amount explicitly, once as unknown and once as known.
//
// THE ACCOUNTS WHOSE TEXT IS READ (`ACCOUNTS`; 2026-12-25: a listener's boost to "You Are
// The Algorithm" stood on two or three cards, and the boosts of other shows too).
// `fixtures/boost-echo-events.json` holds real notes of 62 days as they were signed: every
// note YATA's bot posted, some of each other account, the listeners' own, and the ones that
// are easy to pair wrongly. `msat` is the amount the card knows after its last read. A new
// account gets its real notes there, and its rows in `GROUPS`.
import { nip19 } from 'nostr-tools';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import {
  ACCOUNTS, announcedBoost, fountainReceipt, boostEchoes, boostEchoIds, dropBoostEchoes, echoSender,
  BOOSTR_BOT, FOUNTAIN_KEY, ECHO_WINDOW_SEC, LATE_WINDOW_SEC, SHOW_BOT_WINDOW_SEC, YATA_BOT,
} from '../lib/nostr/boost-echo.ts';
import { GROUPS, REAL } from './boost-echo-events.mjs';
import { notePayment, parseQuoteRefs } from '../lib/nostr/note-payment.ts';
import { BRANDS } from '../lib/brand.ts';
import { nip73GuidsFromTags } from '../lib/nostr/zap-request.ts';
import { boostSentence, notePageLine } from '../lib/util.ts';
import { importFreeProblems, explainImportFree } from './import-free.mjs';
import { replayVectors } from './replay-vectors.mjs';


let failures = 0;
const fail = (msg) => { failures += 1; console.error(`  FAIL  ${msg}`); };
const ok = (msg) => console.log(`  ok    ${msg}`);

// ── Wire events ──────────────────────────────────────────────────────────────

// The screenshot. MSP 2.0's bot, 3 s BEFORE the note it echoes.
const MSP_ECHO = {
  id: '2611c310e3ebb8944494686cddd0c7acd5b70416e8f9e02b15fa84a3abbbf86c',
  pubkey: 'ffff6a7af32ea2239cb71548f476eec0dd9ae56673abda536bef5c241276fc3e',
  created_at: 1790979483,
  content: '⚡ Boost ⚡\n\nDear Lord! Let us rave… #nmnu #ohwhatablast #edm #nosta #dancemusic\n\nquincy@fountain.fm boosted 500 sats → The Drake Equation',
  tags: [
    ['i', 'podcast:guid:638e94f7-d20c-4034-af21-0f6947417f44'],
    ['k', 'podcast:guid'],
    ['i', 'podcast:item:guid:704daf75-38d1-42e3-b373-30668c8ee717'],
    ['k', 'podcast:item:guid'],
    ['r', 'https://fountain.fm/track/B3H1Y4yCPnwxY080rVvP?payment=PIeG8d2eTV77SWERtOuG'],
    ['amount', '500000'],
    ['client', 'MSP 2.0'],
    ['app', 'Fountain'],
    ['recipient', 'MSP 2.0'],
    ['sender', 'npub152estz8atgepvet9uxkh8vmrqaqdlw6a20sgjkrcjw37kp4alweq7mcxxg'],
    ['t', 'boostagram'],
    ['t', 'value4value'],
  ],
};

// Quincy's own note, posted by Fountain. No `amount` tag: the 500 sats come
// from the kind:9735 it quotes in its body, which a later stage fetches.
const QUINCY_OWN = {
  id: '433c715f8ffd7e392ca0ec66bc52b574f1c501a78ceb0ef8e5baa769c9abb0ae',
  pubkey: 'a2b30588fd5a32166565e1ad73b3630740dfbb5d53e089587893a3eb06bdfbb2',
  created_at: 1790979486,
  content: 'Dear Lord! Let us rave… #nmnu #ohwhatablast #edm #nosta #dancemusic\n\nhttps://fountain.fm/track/B3H1Y4yCPnwxY080rVvP',
  tags: [
    ['k', 'podcast:item:guid'],
    ['i', 'podcast:item:guid:704daf75-38d1-42e3-b373-30668c8ee717', 'https://fountain.fm/track/B3H1Y4yCPnwxY080rVvP'],
    ['k', 'podcast:guid'],
    ['i', 'podcast:guid:638e94f7-d20c-4034-af21-0f6947417f44', 'https://fountain.fm/album/OHi0sSo5WAWsIoQinBeL'],
    ['t', 'nmnu'], ['t', 'ohwhatablast'], ['t', 'edm'], ['t', 'nosta'], ['t', 'dancemusic'],
  ],
};
const QUINCY_QUOTED_MSAT = 500000; // the quoted kind:9735's 9734 `amount`

// Boostr_Bot echoing a BoostMeBuddy boost, 2 s apart, same amount.
const BOOSTR_ECHO = {
  id: '90f2d1b479cc10311d2624cbc43a97d6306ac1d1680dcff23054c4d62922cd9d',
  pubkey: 'adab4ccd313996520304a5b1ec6c4076bc271bc6a3236702321c5811009d0649',
  created_at: 1790976391,
  content: '⚡ Boost ⚡\n\nI like Reeds idea about listening history in bmb.',
  tags: [
    ['i', 'podcast:item:guid:a91e090d-df36-4195-a8df-8dc6a84536f4'],
    ['k', 'podcast:item:guid'],
    ['i', 'podcast:guid:7c6f7875-2b73-491e-b32c-e2c8d6e91d53'],
    ['k', 'podcast:guid'],
    ['r', 'https://tardbox.com/boost/01M3Z85ZNNE1AAG1HDWGZ6AJX2'],
    ['p', '5cb6d09b8e906a188752965792fec6d2e7c291685cafd442c76a63e559a252c6'],
    ['amount', '777000'],
    ['client', 'Boostr_Bot'],
    ['app', 'BoostMeBuddy', '0.1.0'],
    ['recipient', 'boostr'],
    ['sender', 'npub1u6h46jatm7dwdxtef3lr6nu37wuwjhu98wazgkdv870k7rag9dnqscckn9'],
    ['t', 'boostagram'],
    ['t', 'value4value'],
  ],
};
const BUDDY_OWN = {
  id: '5a607bae7c8b29008c69d6eca866305c797141bd634851be414e9d7add02b1d5',
  pubkey: 'e6af5d4babdf9ae699794c7e3d4f91f3b8e95f853bba2459ac3f9f6f0fa82b66',
  created_at: 1790976393,
  content: '⚡ Boost ⚡\n\nI like Reeds idea about listening history in bmb.',
  tags: [
    ['i', 'podcast:guid:7c6f7875-2b73-491e-b32c-e2c8d6e91d53', 'https://www.boostmebuddy.com/?podcast=7c6f7875-2b73-491e-b32c-e2c8d6e91d53'],
    ['k', 'podcast:guid'],
    ['i', 'podcast:item:guid:a91e090d-df36-4195-a8df-8dc6a84536f4', 'https://www.boostmebuddy.com/?podcast=7c6f7875-2b73-491e-b32c-e2c8d6e91d53&episode=a91e090d-df36-4195-a8df-8dc6a84536f4'],
    ['k', 'podcast:item:guid'],
    ['r', 'https://podcastindex.org/podcast/7968805'],
    ['r', 'https://www.boostmebuddy.com/?podcast=7c6f7875-2b73-491e-b32c-e2c8d6e91d53&episode=a91e090d-df36-4195-a8df-8dc6a84536f4'],
    ['p', '5cb6d09b8e906a188752965792fec6d2e7c291685cafd442c76a63e559a252c6'],
    ['amount', '777000'],
    ['q', '1b112e058b88d7df3dd707d1cb819954e77709a5521f8a5b93c98c5797aff6f4', 'wss://relay.damus.io', '0f49681278b9476945ab7860f2c700974f878ce9b8155ad893463336811739e8'],
    ['client', 'BoostMeBuddy'],
    ['t', 'boostagram'],
    ['t', 'value4value'],
  ],
};

// ChadF's 333-sat boost on Homegrown Hits 153, and an MSP 2.0 announcement
// naming ChadF on the same episode 349 s later — for 25 sats. Two payments.
const CHADF_OWN_333 = {
  id: '36c4d12fda2b64d37fad9d2dfd7b7fa3aa848dc688f5e9a2002b092615c44cfd',
  pubkey: 'f7922a0adb3fa4dda5eecaa62f6f7ee6159f7f55e08036686c68e08382c34788',
  created_at: 1790895846,
  content: '⚡ Boost ⚡\n\nwere LIT\n\nChadF and 33 others boosted 333 sats → Homegrown Hits',
  tags: [
    ['i', 'podcast:guid:ac746d09-7c3b-5bcd-b28a-f12d6456ca8f', 'https://www.boostmebitch.com/?podcast=ac746d09-7c3b-5bcd-b28a-f12d6456ca8f'],
    ['k', 'podcast:guid'],
    ['i', 'podcast:item:guid:homegrownhits-153', 'https://www.boostmebitch.com/?podcast=ac746d09-7c3b-5bcd-b28a-f12d6456ca8f&episode=homegrownhits-153'],
    ['k', 'podcast:item:guid'],
    ['r', 'https://podcastindex.org/podcast/6611624'],
    ['r', 'https://www.boostmebitch.com/?podcast=ac746d09-7c3b-5bcd-b28a-f12d6456ca8f&episode=homegrownhits-153'],
    ['amount', '333000'],
    ['q', '4dfe2831a6dc5474bdb0d9341199e6c0cacbd8063b7390130373754fd8257d42', 'wss://relay.damus.io', '3820f4ff8587747530c7feafe47c1e592e3ce0fd2929b4f907e40714bd26f408'],
    ['client', 'BoostMeBitch'],
    ['t', 'boostagram'],
    ['t', 'value4value'],
  ],
};
const MSP_ECHO_25 = {
  id: 'cdcc11242104f06d5cb2714f5363022fc0f48b3e2bffabd17be3a46000583b49',
  pubkey: 'ffff6a7af32ea2239cb71548f476eec0dd9ae56673abda536bef5c241276fc3e',
  created_at: 1790896195,
  content: '⚡ Boost ⚡\n\nChadF and 33 others boosted 25 sats → Homegrown Hits',
  tags: [
    ['i', 'podcast:item:guid:homegrownhits-153'],
    ['k', 'podcast:item:guid'],
    ['i', 'podcast:guid:e88a4a67-877c-5e03-b8fd-a70cebc821af'],
    ['k', 'podcast:guid'],
    ['i', 'podcast:item:guid:4e197141-6cd6-4366-8fe7-aa6c7c5050e3'],
    ['i', 'podcast:publisher:guid:1a197bac-95ae-53bd-bf6d-40ba8b551088'],
    ['k', 'podcast:publisher:guid'],
    ['r', 'https://tardbox.com/boost/01M3Z7F1KNE35AXJSNB42DFJJ2'],
    ['p', '50a63cca15b16b60d329b92f628c432c8c12689b40fe9d0495eb836b5f2df637'],
    ['amount', '25000'],
    ['client', 'MSP 2.0'],
    ['app', 'BoostMeBitch', '0.1.0'],
    ['recipient', 'MSP 2.0'],
    ['sender', 'npub177fz5zkm87jdmf0we2nz7mm7uc2e7l64uzqrv6rvdrsg8qkrg7yqx0aaq7'],
    ['t', 'boostagram'],
    ['t', 'value4value'],
  ],
};

// chadf_boostbot's own post of that same 333-sat boost, 3 s after ChadF's note.
// It names nobody: no `sender`, no `amount` — its 333 sats come from a kind:9735
// the bot signed itself, adopted later. Every note it published before
// 2026-11-08 has this shape, so they all still show beside ChadF's own.
// Since 2026-11-08 the bot names ChadF in a `sender` tag (CHADF_BOT_TAGGED
// below, Helipad-to-Nostr-BoostBot #22): Chad's call that day, reversing his
// 2026-10-02 rule that its notes must always show.
const CHADF_BOT_COPY = {
  id: '4210020e7675be4a429b2e35353b4ea5e7711c174d236eb529d42af8a08ef539',
  pubkey: 'f3bd42a91af5f3f1c40ca45ad2269464ab79996b32da78e8ed2ab91111b08e65',
  created_at: 1790895849,
  content: 'were LIT\n\n⚡ 333 sats\n📱 via BoostMeBitch\n\nhttps://podcastindex.org/podcast/6611624',
  tags: [
    ['p', '2dfbe5cb955e4018b76e6542a3b8782144dd5f5735914db9921fd24c3b3d106d', '', 'mention'],
    ['p', 'e49744a8127cfaccab655be0791beee2667dc30fba74a17c1f78da5557c4e09c', '', 'mention'],
    ['i', 'podcast:guid:ac746d09-7c3b-5bcd-b28a-f12d6456ca8f'],
    ['k', 'podcast:guid'],
    ['i', 'podcast:item:guid:homegrownhits-153'],
    ['k', 'podcast:item:guid'],
    ['t', 'boostagram'],
    ['t', 'value4value'],
  ],
};

// ── Building notes the way `buildNote` does, and editing one field ───────────

function note(e, amountMsat) {
  return {
    id: e.id,
    pubkey: e.pubkey,
    createdAt: e.created_at,
    amountMsat: amountMsat !== undefined ? amountMsat : notePayment(e, new Map(), () => null).amountMsat,
    episodeGuids: nip73GuidsFromTags(e.tags).episodeGuids,
    receipt: fountainReceipt(e.pubkey, parseQuoteRefs(e).ids.flatMap((id) => REAL.find((x) => x.id === id) ?? [])),
    rawEvent: e,
  };
}
/** The same event with a new id and the given edits. */
let serial = 0;
function edit(e, over) {
  serial += 1;
  return { ...e, id: `${'e'.repeat(60)}${String(serial).padStart(4, '0')}`, ...over };
}
const withTag = (tags, name, value) => tags.map((t) => (t[0] === name ? [name, value] : t));
const withItem = (tags, guid) => tags.map((t) => (t[0] === 'i' && t[1].startsWith('podcast:item:guid:')
  ? ['i', `podcast:item:guid:${guid}`] : t));
const withoutItems = (e) => e.tags.filter((t) => !(t[0] === 'i' && t[1].startsWith('podcast:item:guid:')));

// The same post as chadf_boostbot writes it since 2026-11-08: one `sender` tag
// naming ChadF (the npub of CHADF_OWN_333's author), everything else unchanged.
const CHADF_BOT_TAGGED = edit(CHADF_BOT_COPY, {
  tags: [...CHADF_BOT_COPY.tags, ['sender', 'npub177fz5zkm87jdmf0we2nz7mm7uc2e7l64uzqrv6rvdrsg8qkrg7yqx0aaq7']],
});

const QUINCY_ROOT = note(QUINCY_OWN, null);            // first paint
const QUINCY_FULL = note(QUINCY_OWN, QUINCY_QUOTED_MSAT); // after the quote stage
const MSP = note(MSP_ECHO);
const MSP_TWICE = note(edit(MSP_ECHO, { created_at: MSP_ECHO.created_at + 200 }));
const BOOSTR_OF_QUINCY = note(edit(BOOSTR_ECHO, {
  created_at: QUINCY_OWN.created_at + 40,
  tags: withItem(withTag(withTag(BOOSTR_ECHO.tags, 'sender', MSP_ECHO.tags.find((t) => t[0] === 'sender')[1]),
    'amount', String(QUINCY_QUOTED_MSAT)), '704daf75-38d1-42e3-b373-30668c8ee717'),
}));
const QUINCY_FAR = note(edit(QUINCY_OWN, { created_at: MSP_ECHO.created_at + ECHO_WINDOW_SEC + 1 }), QUINCY_QUOTED_MSAT);
const QUINCY_EDGE = note(edit(QUINCY_OWN, { created_at: MSP_ECHO.created_at + ECHO_WINDOW_SEC }), QUINCY_QUOTED_MSAT);
const QUINCY_OTHER_TRACK = note(edit(QUINCY_OWN, {
  tags: withItem(QUINCY_OWN.tags, '11111111-2222-3333-4444-555555555555'),
}), QUINCY_QUOTED_MSAT);
const MSP_HEX = note(edit(MSP_ECHO, { tags: withTag(MSP_ECHO.tags, 'sender', QUINCY_OWN.pubkey) }));
const MSP_NO_ITEM = note(edit(MSP_ECHO, { tags: withoutItems(MSP_ECHO) }));
// Quincy's note carrying a `sender` tag naming Quincy — and a second of his.
const QUINCY_SELF_NAMED = note(edit(QUINCY_OWN, {
  tags: [...QUINCY_OWN.tags, ['sender', nip19.npubEncode(QUINCY_OWN.pubkey)]],
}), QUINCY_QUOTED_MSAT);
// Another bot announcing the MSP bot as the payer — an echo is never an anchor.
const ECHO_OF_ECHO = note(edit(BOOSTR_ECHO, {
  created_at: MSP_ECHO.created_at + 5,
  tags: withItem(withTag(BOOSTR_ECHO.tags, 'sender', nip19.npubEncode(MSP_ECHO.pubkey)),
    '704daf75-38d1-42e3-b373-30668c8ee717'),
}));

// ── The accounts whose text is read ──────────────────────────────────────────
const real = (id) => REAL.find((e) => e.id.startsWith(id)) ?? fail(`no event ${id} in the fixture`);
const full = (e) => note(e, e.msat);
const r = (id, over) => full(over ? edit(real(id), over) : real(id));
const isReply = (e) => e.tags.some((t) => t[0] === 'e');

const ALL = REAL.filter((e) => e.kind === 1 && !isReply(e)).map(full);

const YATA_NOTE = r('89aed7d9');
const YATA_OWN = r('4ea59135');
const at = (id, seconds) => ({ created_at: real(id).created_at + seconds });
const said = (id, from, to) => ({ content: real(id).content.replace(from, to) });
const later = (id, from, over) => r(id, { ...at(from, 60), ...over });
// The same listener sends the same 121 sats and the same words again, a minute later.
const YATA_NOTE_2 = later('89aed7d9', '89aed7d9');
const YATA_OWN_2 = later('4ea59135', '4ea59135');
const STRANGER = 'a'.repeat(64);
const SECOND = later('87e96724', '87e96724');
const ON_THE_EDGE = r('b5171a02', at('a79abcf8', SHOW_BOT_WINDOW_SEC));

// ── naive(): the obvious version ─────────────────────────────────────────────
// "Hide any note whose `sender` npub authored a note in the same list." No item,
// no window, no amount, no pairing, and it trusts a `sender` naming the author.
function naive(notes) {
  const authors = new Set(notes.map((n) => n.pubkey));
  const hidden = new Set();
  for (const n of notes) {
    const v = n.rawEvent.tags.find((t) => t[0] === 'sender')?.[1];
    if (!v) continue;
    try {
      const d = nip19.decode(v);
      if (d.type === 'npub' && authors.has(d.data)) hidden.add(n.id);
    } catch { /* not an npub */ }
  }
  return hidden;
}

// The obvious version for the listed accounts: "one of them, by its key or by the look of
// its text, and a better card in the list, so hide it". It asks nothing about the boost.
function naiveText(notes) {
  const rank = (n) => ([...ACCOUNTS.keys()].indexOf(n.pubkey) + 1) || (n.rawEvent.content.includes('⚡ New boost on') ? 1 : 0);
  const best = Math.min(...notes.map(rank));
  return new Set(notes.filter((n) => rank(n) > best).map((n) => n.id));
}

// ── Vectors, as CALLS ────────────────────────────────────────────────────────
const vectors = [
  {
    label: 'the screenshot: MSP 2.0 echo of Quincy’s Fountain note, after the quote stage',
    kind: 'hidden', args: [[MSP, QUINCY_FULL]], expect: [MSP.id], alsoNaive: true,
  },
  {
    label: 'the same pair at FIRST paint, before the Fountain note knows its amount',
    kind: 'hidden', args: [[MSP, QUINCY_ROOT]], expect: [MSP.id], alsoNaive: true,
  },
  {
    label: 'Boostr_Bot echo of a BoostMeBuddy note',
    kind: 'hidden', args: [[note(BOOSTR_ECHO), note(BUDDY_OWN)]], expect: [BOOSTR_ECHO.id], alsoNaive: true,
  },
  {
    label: 'the announcement ALONE stays — the sender’s note is muted, empty or unfetched',
    kind: 'hidden', args: [[MSP]], expect: [], alsoNaive: true,
  },
  {
    label: 'known, DIFFERENT amounts are two payments: 333 sats by ChadF, 25 announced 349 s later',
    kind: 'hidden', args: [[note(CHADF_OWN_333), note(MSP_ECHO_25)]], expect: [],
  },
  {
    label: 'a chadf_boostbot note from before 2026-11-08 shows beside ChadF’s own note — it names no sender',
    kind: 'hidden', args: [[note(CHADF_OWN_333), note(CHADF_BOT_COPY, 333000)]], expect: [], alsoNaive: true,
  },
  {
    label: 'since 2026-11-08 chadf_boostbot names ChadF, so beside ChadF’s own note it is absorbed',
    kind: 'hidden', args: [[note(CHADF_OWN_333), note(CHADF_BOT_TAGGED, 333000)]], expect: [CHADF_BOT_TAGGED.id], alsoNaive: true,
  },
  {
    label: 'the sender’s note is about ANOTHER track',
    kind: 'hidden', args: [[MSP, QUINCY_OTHER_TRACK]], expect: [],
  },
  {
    label: `the sender’s note is ${ECHO_WINDOW_SEC + 1} s away — outside the window`,
    kind: 'hidden', args: [[MSP, QUINCY_FAR]], expect: [],
  },
  {
    label: `exactly ${ECHO_WINDOW_SEC} s apart still matches`,
    kind: 'hidden', args: [[MSP, QUINCY_EDGE]], expect: [MSP.id], alsoNaive: true,
  },
  {
    label: 'two announcements by ONE bot, one sender note: only the nearer is absorbed',
    kind: 'hidden', args: [[MSP_TWICE, QUINCY_FULL, MSP]], expect: [MSP.id],
  },
  {
    label: 'two DIFFERENT bots announce one boost: both are absorbed',
    kind: 'hidden', args: [[MSP, BOOSTR_OF_QUINCY, QUINCY_FULL]], expect: [MSP.id, BOOSTR_OF_QUINCY.id].sort(), alsoNaive: true,
  },
  {
    label: 'a `sender` naming the note’s OWN author is not an echo',
    kind: 'hidden', args: [[QUINCY_SELF_NAMED, QUINCY_FULL]], expect: [],
  },
  {
    label: 'a hex `sender` counts like an npub',
    kind: 'hidden', args: [[MSP_HEX, QUINCY_FULL]], expect: [MSP_HEX.id],
  },
  {
    label: 'an announcement with no item guid is never hidden',
    kind: 'hidden', args: [[MSP_NO_ITEM, QUINCY_FULL]], expect: [],
  },
  {
    label: 'an announcement is never the anchor for another announcement',
    kind: 'hidden', args: [[ECHO_OF_ECHO, MSP]], expect: [],
  },
];

const ids = (set) => JSON.stringify([...set].sort());
// The bots that write the facts in their text, replayed against `naiveText()`. `claim` is
// written by hand, one vector at a time, as in the list above.
const MUST_WORK = { alsoNaive: true };
// `cards`: how many stay, where any of two equal notes may be the one.
const pinned = (label, list, expect, { cards, ...claim } = {}) => vectors.push({
  label, kind: 'text', args: [list], cards, expect: expect ? expect.map((n) => n.id).sort() : cards, ...claim,
});
pinned('YATA: the show bot’s note goes, the listener’s own stays', [YATA_NOTE, YATA_OWN], [YATA_NOTE], MUST_WORK);
pinned('YATA: at first paint an amount not known yet does not block the pair',
  [YATA_NOTE, { ...YATA_OWN, amountMsat: null }], [YATA_NOTE], MUST_WORK);
pinned('YATA: the bot’s note alone stays', [YATA_NOTE], [], MUST_WORK);
pinned('YATA: a leg failed, 378 of 420 sats: the figure that was sent is the one to compare',
  [r('4e34a452'), r('ff39b44c')], [r('4e34a452')], MUST_WORK);
pinned('YATA: …and a figure that is neither of the two is another boost',
  [r('4e34a452'), { ...r('ff39b44c'), amountMsat: 400000 }], []);
pinned('YATA: one listener boosts twice, same sats and words: two notes each, two cards stay',
  [YATA_NOTE, YATA_NOTE_2, YATA_OWN, YATA_OWN_2], [YATA_NOTE, YATA_NOTE_2], MUST_WORK);
pinned('YATA: …and with one own note the second boost keeps the bot’s card',
  [YATA_NOTE, YATA_NOTE_2, YATA_OWN], [YATA_NOTE]);
pinned('YATA: two listeners, the same sats, words and minute: the payer’s key decides',
  [YATA_NOTE, r('4ea59135', { pubkey: STRANGER })], []);
pinned('YATA: the same listener with other words in the same minute',
  [YATA_NOTE, r('4ea59135', said('4ea59135', /\n\n[^\n"]+\n\nhttps/, '\n\nSomething else.\n\nhttps'))], []);
pinned('YATA: another episode', [YATA_NOTE, r('4ea59135', { tags: withItem(real('4ea59135').tags, 'another') })], []);
pinned('YATA: another show', [YATA_NOTE, r('4ea59135', {
  tags: real('4ea59135').tags.map((t) => (t[1]?.startsWith('podcast:guid:') ? ['i', 'podcast:guid:another'] : t)) })], []);
pinned('YATA: another app', [YATA_NOTE, r('4ea59135', { tags: withTag(real('4ea59135').tags, 'client', 'BoostMeBitch') })], []);
for (const [what, from, to] of [
  ['another headline', '⚡ New boost on YATA!', '⚡ A new boost on YATA!'],
  ['another line for the sats', 'sats 📱 via', 'satoshis 📱 via'],
  ['no last line', '\n\n#YATA', ''],
  ['a line it does not have today', '\n👤 ', '\n🎁 a gift\n👤 '],
]) pinned(`YATA: a changed text form is not read: ${what}`, [r('89aed7d9', said('89aed7d9', from, to)), YATA_OWN], []);
pinned('YATA: another key that copies the bot’s text is a note like any other',
  [r('89aed7d9', { pubkey: STRANGER }), YATA_OWN], []);
pinned('YATA: …and hides no card of the bot either', [r('89aed7d9', { pubkey: STRANGER }), YATA_NOTE], [], MUST_WORK);
pinned(`YATA: ${SHOW_BOT_WINDOW_SEC} s apart, a boost with a short message`,
  [ON_THE_EDGE, r('a79abcf8')], [ON_THE_EDGE], MUST_WORK);
pinned('YATA: …one second more and it is late: a short message proves too little',
  [r('b5171a02', at('a79abcf8', SHOW_BOT_WINDOW_SEC + 1)), r('a79abcf8')], []);
pinned('YATA: 45 hours late with every fact the same', [r('57db077b'), r('df97869d')], [r('57db077b')], MUST_WORK);
pinned('YATA: …late with an amount that is not known yet', [r('57db077b'), { ...r('df97869d'), amountMsat: null }], []);
pinned('YATA: …later than the late window', [r('57db077b', at('df97869d', LATE_WINDOW_SEC + 1)), r('df97869d')], []);

// A free comment by the payer, from the same app on the same episode, is no payment.
const NO_WORDS = r('89aed7d9', said('89aed7d9', /💬 [^\n]+/, '💬 *no comment with boost*'));
pinned('YATA: a boost with no message, and the payer’s own note with the same sats', [NO_WORDS, YATA_OWN], [NO_WORDS], MUST_WORK);
pinned('YATA: …but a comment of the payer, with no payment, does not take the boost’s only card',
  [NO_WORDS, { ...YATA_OWN, amountMsat: null }], []);

// A stranger copies everything that stands in a boost note, the time too. No payment by
// the stranger is in it, so the bot’s card stays, and so does the listener’s.
const BERLY = r('0380e737');
const copy = (bot, own, over = {}) => r(own, { ...at(bot, 0), pubkey: STRANGER, ...over });
const berlyCopy = (tags) => r('4ea59135', { ...at('0380e737', 0), pubkey: STRANGER,
  content: `${announcedBoost(BERLY).message}\n\nand more`,
  tags: [...real('0380e737').tags.filter((t) => t[0] === 'i'), ['client', 'youarethealgo.com'], ...tags] });
pinned('a stranger copies the words of a boost that only the show bot announced', [BERLY, berlyCopy([])], []);
pinned('…with its amount too', [BERLY, berlyCopy([['amount', '3333000']])], []);
pinned('a stranger copies a listener’s Fountain note, and the receipt address in it, beside a bot-only card',
  [r('f70076c5'), copy('f70076c5', 'fb8a9c6b')], []);
pinned('…with an `amount` tag', [r('f70076c5'),
  copy('f70076c5', 'fb8a9c6b', { tags: [...real('fb8a9c6b').tags, ['amount', '328000']] })], []);
pinned('…and beside the real note: the listener’s is the one that stays',
  [r('f70076c5'), copy('f70076c5', 'fb8a9c6b'), r('fb8a9c6b')], [r('f70076c5')], MUST_WORK);
const paidAt = (seconds, over = {}) => ({ ...copy('f70076c5', 'fb8a9c6b'), amountMsat: 328000,
  receipt: { ...r('fb8a9c6b').receipt, at: real('f70076c5').created_at + seconds, ...over } });
pinned('a receipt of the note’s author from before the bot’s note is the proof', [r('f70076c5'), paidAt(-5)], [r('f70076c5')], MUST_WORK);
pinned('…one from after it is not: the words were there to copy', [r('f70076c5'), paidAt(1)], []);
pinned('…nor one for another amount, whatever the note’s own tag says', [r('f70076c5'), paidAt(-5, { msat: 1000 })], []);
pinned('…nor one for another episode of the show',
  [r('f70076c5'), paidAt(-5, { about: r('fb8a9c6b').receipt.about.filter((i) => !i.includes(':item:')) })], []);
pinned('…nor an old one', [r('f70076c5'), paidAt(-SHOW_BOT_WINDOW_SEC - 1)], []);
// This app's two sites sign a receipt for anybody who asks, so theirs says nothing, and
// neither does that of an app we cannot ask. The bot that names no key keeps its card.
for (const [bot, own, app] of [['f01f4cc2', 'ed41c7b9', 'this site'], ['c1eb36bd', '79346061', 'candr.space']]) {
  pinned(`a receipt that ${app} signed proves no payment`, [r(bot), r(own)], []);
}
// One listener, the same sats twice: one boost with no message, one with. Only the second has a note.
pinned('YATA: the note takes the bot’s card with its own message, not the nearer one without',
  [r('89aed7d9', { ...said('89aed7d9', /💬 [^\n]+/, '💬 *no comment with boost*'), ...at('4ea59135', 5) }), YATA_NOTE, YATA_OWN], [YATA_NOTE]);
pinned('Boostr_Bot: a boost from YATA’s own site waits for the show bot’s card: nothing else says who paid',
  [r('87e96724'), r('55b3dd50')], []);

pinned('Boostr_Bot: the listener’s note is not there, so the show bot’s stays and Boostr_Bot’s goes',
  [r('87e96724'), r('4671c959')], [r('87e96724')], MUST_WORK);
pinned('Boostr_Bot: alone it stays', [r('87e96724')], [], MUST_WORK);
pinned('Boostr_Bot: another episode number is another boost',
  [r('87e96724', said('87e96724', '📻 Episode 23', '📻 Episode 22')), r('55b3dd50'), r('4671c959')], [r('4671c959')]);
pinned('Boostr_Bot: a second boost with no note of its own hides nobody’s only card',
  [r('87e96724'), SECOND, r('55b3dd50'), r('4671c959')], [SECOND, r('4671c959')]);
pinned('Boostr_Bot: 429 sats beside 420 with the same words is Fountain’s 2%',
  [r('f70076c5'), r('fb8a9c6b')], [r('f70076c5')], MUST_WORK);
pinned('Boostr_Bot: …with other words it is another boost',
  [r('f70076c5', said('f70076c5', '⚡ Boost ⚡\n\n', '⚡ Boost ⚡\n\nNot the same. ')), r('fb8a9c6b')], []);
pinned('Boostr_Bot: "Test" is not in "Test 2"', [
  r('30f51335', at('2f709286', 0)),
  r('2f709286', { pubkey: STRANGER, tags: [...real('2f709286').tags.filter((t) => t[0] !== 'client'), ['client', 'Castamatic']] }),
], []);
pinned('Boostr_Bot: two people, 3333 sats, one episode, 406 s apart, two apps', [r('68960c0a'), r('c67745a0')], []);
const nobody = (id, from, to, number) => r(id, { content: real(id).content.replace(from, to).replace(/💬 [^\n]+\n/, '').replace(/(Episode |#)23/, `$1${number}`) });
pinned('Boostr_Bot: the name for everybody who typed none says nothing about a person', [
  nobody('87e96724', 'Boosted 100', 'A YATA Listener boosted 100', 'x'), nobody('4671c959', /👤 [^\n]+/, '👤 A YATA Listener', 'x'),
], []);
pinned('Boostr_Bot: a boost with no words, no payer and no name of a person stays double',
  [r('d6d7e07e'), r('22cdb1bd'), r('1aa0292f'), r('9a9eaa2f'), r('24d2ae75'), r('cbab4af8')], []);
// Any other bot with a `sender`, on a boost to a whole show.
const SHOW_LEVEL = r('65c8d2ce', { pubkey: STRANGER });
pinned('a boost to a whole show: `sender`, show and amount are enough when neither note has an episode',
  [SHOW_LEVEL, r('c9c93f60')], [SHOW_LEVEL], { kind: 'hidden', alsoNaive: true });
pinned('…and an amount that is not known yet is not enough there',
  [SHOW_LEVEL, { ...r('c9c93f60'), amountMsat: null }], [], { kind: 'hidden' });

// ── Every show: the listener's note, else the show's, else one bot's ──
const [LB_NOTE, LB_OWN] = [r('139ad549'), r('6ad45ec1')];
const THREE_BOTS = [r('54a11461'), r('0b000cef'), r('30fba9d0')];
const again = (id, seconds, over = {}) => r(id, { ...at(id, seconds), ...over });
pinned('Local Bitcoiners: the show bot’s note goes, the listener’s own stays', [LB_NOTE, LB_OWN], [LB_NOTE], MUST_WORK);
pinned('Local Bitcoiners: "Test" is not in "Test 2"',
  [r('139ad549', said('139ad549', /💬 [^\n]+/, '💬 Test')), r('6ad45ec1', { content: `Test 2\n\n${real('6ad45ec1').content.split('\n\n').slice(1).join('\n\n')}` })], []);
pinned('Local Bitcoiners: alone it stays: a boost with no other note', [r('a577f835')], [], MUST_WORK);
pinned('Local Bitcoiners: the wrong show in the headline is not its form',
  [r('139ad549', said('139ad549', 'New boost on Local Bitcoiners!', 'New boost on YATA!')), LB_OWN], []);
pinned('one listener, 420 sats three times in 15 minutes: each show bot’s note goes to its own',
  ['011e9221', 'f10bd159', '60025bac', '4d06c2b9', '0cfecadd', '374fe2d7'].map((id) => r(id)),
  ['4d06c2b9', '0cfecadd', '374fe2d7'].map((id) => r(id)), MUST_WORK);
pinned('…and without the note about the listing, the boost for it keeps the show bot’s card',
  ['011e9221', '60025bac', '4d06c2b9', '0cfecadd', '374fe2d7'].map((id) => r(id)), [r('4d06c2b9'), r('374fe2d7')]);
pinned('two bots, no listener’s note: one bot’s card stays', [r('5accc8b9'), r('120cab4e')], [r('120cab4e')], MUST_WORK);
pinned('three bots, no listener’s note: one card stays', THREE_BOTS, THREE_BOTS.slice(1), MUST_WORK);
pinned('…and each of the three alone keeps its card', [THREE_BOTS[2]], [], MUST_WORK);
pinned('one person boosts twice with the same sats and words, and only bots tell of it: two cards',
  [...THREE_BOTS, again('54a11461', 90), again('0b000cef', 90), again('30fba9d0', 90)],
  null, { cards: 2, ...MUST_WORK });
pinned('two people, the same sats and words in the same minute, and only bots tell of it: two cards',
  [...THREE_BOTS, ...['54a11461', '0b000cef', '30fba9d0'].map((id) => again(id, 20, said(id, 'Sir TJ The Wrathful', 'Somebody Else')))],
  null, { cards: 2, ...MUST_WORK });
pinned('…the same words and another name', [THREE_BOTS[0], again('0b000cef', 0, said('0b000cef', 'Sir TJ The Wrathful', 'Somebody Else'))], []);
pinned('…a name that an app gives everybody, and no words', [r('1aa0292f'), again('1aa0292f', 5, { pubkey: real('120cab4e').pubkey })], []);
pinned('…with the same name and other words: two cards too',
  [THREE_BOTS[0], again('0b000cef', 20, said('0b000cef', /💬 [^\n]+/, '💬 Something else'))], []);
pinned('…one with words and one with none', [THREE_BOTS[0], again('0b000cef', 0, said('0b000cef', /\n💬 [^\n]+\n/, ''))], []);
pinned('…another amount', [THREE_BOTS[0], again('0b000cef', 0, said('0b000cef', '⚡ 333 sats', '⚡ 555 sats'))], []);
pinned('…another app', [THREE_BOTS[0], again('0b000cef', 0, said('0b000cef', 'via v4vmusic-com', 'via Castamatic'))], []);
pinned('…another episode', [THREE_BOTS[0], again('0b000cef', 0, { tags: withItem(real('0b000cef').tags, 'another') })], []);
pinned(`…${ECHO_WINDOW_SEC + 1} s apart`, [THREE_BOTS[0], again('54a11461', ECHO_WINDOW_SEC + 1, { pubkey: real('120cab4e').pubkey })], []);
pinned('a bot’s own text under another key hides nothing and is not hidden',
  [THREE_BOTS[0], again('0b000cef', 0, { pubkey: STRANGER }), again('30fba9d0', 0, { pubkey: STRANGER })], []);
// A website signs for a visitor with no account. Its note takes a bot's card only when it says
// nothing that the bot does not say: for a sat a stranger gets any text signed by our key.
const [SITE, BOOSTR, CANDR] = [r('04e3f78a'), r('50b77b4e'), r('38a1ee15')];
const site = (from, to, tags) => r('04e3f78a', { ...said('04e3f78a', from, to), ...(tags && { tags: tags(real('04e3f78a').tags) }) });
const OTHER_SITE = real('9a9eaa2f').pubkey;
pinned('OnlyBoosts’ note for a visitor stays, and no bot’s', ['16fda62a', '8d2543e6', 'e7a4325e'].map((id) => r(id)),
  [r('8d2543e6'), r('e7a4325e')], MUST_WORK);
pinned('our own site’s note for a visitor stays, and no bot’s', [SITE, BOOSTR, CANDR], [BOOSTR, CANDR], MUST_WORK);
pinned('…also in today’s form, with a link that has no scheme', [r('ccbc8b6f'), r('31425a4b')], [r('31425a4b')], MUST_WORK);
pinned('…and each bot’s note alone keeps its card', [CANDR], [], MUST_WORK);
pinned('two visitors, the same sats and words in the same minute, one bot’s note: two cards',
  [SITE, r('04e3f78a', at('04e3f78a', 20)), BOOSTR], [BOOSTR], MUST_WORK);
pinned('a site’s note under another key hides nothing', [r('04e3f78a', { pubkey: STRANGER }), BOOSTR], []);
pinned('…and under the key of our other site it is not that site’s form', [r('04e3f78a', { pubkey: OTHER_SITE }), BOOSTR], []);
const [EVIL, SOMEBODY] = ['https://example.com/a.png', nip19.npubEncode(STRANGER)];
const LISTED = real('04e3f78a').content.match(/nostr:npub1\w+/)[0];
for (const [what, copy] of Object.entries({
  'more words at its end': site(/$/, `\n\nMore words ${EVIL}`),
  'more words before the sentence': site('ChadF boosted', `More words ${EVIL}\n\nChadF boosted`),
  'another name': site('ChadF boosted', 'example.com boosted'),
  'more words in a title': site('Chad and Reeds Podcast via', 'Chad and Reeds Podcast at example.com via'),
  'a title of its own': site('to Chad and Reeds Podcast via', 'to example.com from Chad and Reeds Podcast via'),
  'another amount in the sentence than in the tag': site('boosted 100 sats', 'boosted 100000 sats'),
  'a link to another site': site(/\nhttps:\/\/www\.boostmebuddy\.com\/\?podcast/, '\nhttps://example.com/?podcast'),
  'a link to another show': site(/\?podcast=\w+/, '?podcast=another'),
  'another page of the site': site('www.boostmebuddy.com/?podcast', 'www.boostmebuddy.com/npub/?podcast'),
  'text that `new URL` drops, before a `/../`': site('.com/?podcast', '.com/ More words https://example.com/a.png /../../../../../../?podcast'),
  'text that `new URL` drops, as a password': site('https://www.boostmebuddy.com/?podcast', 'https://:More words at example.com@www.boostmebuddy.com/?podcast'),
  'text that `new URL` drops, a tab in the host': site('www.boostmebuddy.com/?podcast', 'www.boostmebuddy.co\tm/?podcast'),
  'text after the link': site(/(\?podcast=[\w-]+)/, '$1#more-words-at-example.com'),
  'text after the banner': site(/&sats=100\n/, '&sats=100"more-words\n'),
  'text in the banner’s line, before a second `?`': site(/&sats=100\n/, '&sats=100 More words https://example.com/a.png ?x\n'),
  '…also on a line of its own': site(/&sats=100\n/, '&sats=100\nMore words https://example.com/a.png ?x\n'),
  'an address that is a piece of the bot’s, as a title': site('to Chad and Reeds Podcast via', 'to https://tardbox.co from Chad and Reeds Podcast via'),
  'lines that only hold a U+200B in the message': site('https://media.giphy.com', '\u200b\n\u200b\n\u200b\nhttps://media.giphy.com'),
  'text before a person': site(/\n\nnostr:nevent1/, `\nMOREWO${LISTED.slice(6)}\n\nnostr:nevent1`),
  'one person twice': site(/\n\nnostr:nevent1/, `\n${LISTED}\n\nnostr:nevent1`),
  'a space inside an address of the message': site('https://media.giphy.com', 'https://media.giphy.co m'),
  'many empty lines in the message': site('https://media.giphy.com', '\n\n\n\n\nhttps://media.giphy.com'),
  'an empty title': site('to Chad and Reeds Podcast via', 'to   by Chad and Reeds Podcast via'),
  'many pieces of a title': site('to Chad and Reeds Podcast via', `to ${Array(9).fill('Reeds').join(' of ')} via`),
  'a picture of another site': site('https://www.boostmebuddy.com/api', 'https://example.com/api'),
  'a person that the bot does not name': site(LISTED, `${LISTED}\nnostr:${SOMEBODY}`, (t) => [...t, ['p', STRANGER]]),
  'a person with no `p` tag': site(LISTED, `${LISTED}\nnostr:${SOMEBODY}`),
  'a receipt of somebody else': site(/nostr:nevent1\w+/, `nostr:${nip19.neventEncode({ id: STRANGER, author: STRANGER })}`),
  'a show that the bot does not name': site('', '', (t) => [...t, ['i', 'podcast:guid:another']]),
  'an episode that the bot does not name': site('', '', (t) => [...t, ['i', 'podcast:item:guid:another']]),
})) pinned(`a website’s note stays beside the bot’s: ${what}`, [copy, BOOSTR], []);
const NOW = { created_at: Date.UTC(2026, 10, 24) / 1000 };
pinned('…or with a podcastindex.org address, which our site does not write in a note of now', [r('04e3f78a', NOW), r('50b77b4e', NOW)], []);
pinned(`…or ${ECHO_WINDOW_SEC + 1} s apart`, [r('04e3f78a', at('50b77b4e', ECHO_WINDOW_SEC + 1)), BOOSTR], []);
pinned('…and OnlyBoosts’ with more words', [r('16fda62a', said('16fda62a', '👤 From Testr\n', `👤 From Testr\nMore words ${EVIL}\n`)), r('8d2543e6')], []);
pinned('…or with a word in the picture’s file name', [r('16fda62a', said('16fda62a', 'note-banner-boost-2026-12.png', 'more-words.example')), r('8d2543e6')], []);
pinned('…or with a word before its end', [r('16fda62a', said('16fda62a', 'boost-2026-12.png', 'boost-2026-12-more-words.png')), r('8d2543e6')], []);
pinned('…but the picture of another month is the site’s own', [r('16fda62a', said('16fda62a', 'boost-2026-12.png', 'boost-2027-01.png')), r('8d2543e6')], [r('8d2543e6')], MUST_WORK);
pinned('…or with a name that the bot does not have', [r('16fda62a', said('16fda62a', 'From Testr', 'From example.com')), r('8d2543e6')], []);
// The banner's picture and text are free, so the card that took a bot's place does not draw it.
{
  const forged = r('04e3f78a', said('04e3f78a', /art=[^&]+/, 'art=https%3A%2F%2Fexample.com%2Fa.png'));
  const flags = (notes) => dropBoostEchoes(notes).map((n) => !!n.noBanner).join();
  const got = [flags([forged, BOOSTR]), flags([SITE, BOOSTR, CANDR]), flags([SITE]), flags([BOOSTR, CANDR]), flags([r('fec1ae10'), r('649e6cfa')])];
  if (got.join(' ') !== 'true true false false false') fail(`the banner of a website's note that took a bot's place: ${got.join(' ')}`);
  else ok('a website’s note that took a bot’s place has no banner, and every other card keeps its own');
}
// No line of the form may have a door: a text or an address at ANY place of a real note, and both cards stay.
for (const [id, bot] of [['04e3f78a', BOOSTR], ['ccbc8b6f', r('31425a4b')], ['16fda62a', r('8d2543e6')]]) {
  const { content } = real(id);
  const doors = [];
  for (const text of [' More words ', '\nMore words\n', ' https://example.com/a.png ?x', '\nhttps://example.com/a.png?x\n', '\n\nhttps://example.com\n\n', 'https://example.co']) {
    for (let i = 0; i <= content.length; i++) {
      if (boostEchoes([r(id, { content: content.slice(0, i) + text + content.slice(i) }), bot]).size) doors.push(`${JSON.stringify(text)} at ${i}`);
    }
  }
  if (doors.length) fail(`${id}: ${doors.length} places take a stranger's text and still hide the bot's card: ${doors.slice(0, 3).join(', ')}`);
  else ok(`${id}: a stranger's text at each of ${content.length + 1} places, in 6 forms, hides no card`);
}
pinned('a visitor with no name and no words: two people can do that in one minute', [r('1aa0292f'), r('9a9eaa2f')], []);
// The site's note as its own builder writes it now (`formatContent`), from the bot's facts.
const written = (id, brand, { name, sats, message = '', title }, over = {}) => {
  const [show] = real(id).tags.filter((t) => t[1]?.startsWith('podcast:guid:'));
  return r(id, { id: `${id.slice(0, 7)}${'5'.repeat(57)}`, pubkey: nip19.decode(brand.siteNpub).data,
    tags: [...real(id).tags.filter((t) => t[0] === 'i'), ['amount', String(sats * 1000)], ['client', brand.wireName]],
    content: ['⚡ Boost ⚡', ...(message ? [message] : []),
      boostSentence({ sender: name, sats, show: { title: 'Chad and Reeds Podcast', podcastGuid: 'x' }, item: { title }, via: brand.wireName }),
      notePageLine(brand.origin, { podcastGuid: show[1].slice('podcast:guid:'.length) }, id && real(id).tags.find((t) => t[1]?.startsWith('podcast:item:guid:'))?.[1].slice('podcast:item:guid:'.length)),
      `${brand.origin}/api/og/boost.png?${new URLSearchParams({ art: 'https://example.com/a (1).jpg?x=~1&y=*', title: 'It’s 100% "A & B" + ñ!', ep: title, sats: String(sats) })}`,
    ].join('\n\n'), ...over });
};
const WRATHFUL = { name: 'Wrathful-T', sats: 777, title: '016. vibing it into the site', message: 'Does streaming sats to a song count as something/anything on onlyboosts music charts? Why or why not?' };
pinned('a note from today’s builder takes the bot’s card', [written('649e6cfa', BRANDS.buddy, WRATHFUL), r('649e6cfa')], [r('649e6cfa')], MUST_WORK);
pinned('…but not from the listener’s own note: that one keeps the bot’s, and the copy stands alone',
  [r('fec1ae10'), written('649e6cfa', BRANDS.buddy, WRATHFUL), r('649e6cfa')], [r('649e6cfa')]);
pinned('a stranger’s `sender` note with another song keeps no bot’s card from its listener’s note', [r('fc14a97f'), r('b266bbf0'),
  r('b266bbf0', { ...at('fc14a97f', 1), pubkey: STRANGER, tags: real('b266bbf0').tags.map((t) => (t[1]?.startsWith('podcast:item:guid:8c476302') ? ['i', 'podcast:item:guid:another'] : t)) })], null, { cards: 1 });
pinned('a note that names 5,000 episodes is about no boost', [r('fc14a97f', { tags: [...real('fc14a97f').tags,
  ...Array.from({ length: 5000 }, (_, i) => ['i', `podcast:item:guid:${i}`])] }), r('b266bbf0')], []);
// One note with no name, or with no song, must not join two boosts that contradict each other.
pinned('a bot that states no name links no two people', [
  THREE_BOTS[0], again('0b000cef', 5, said('0b000cef', 'Sir TJ The Wrathful', 'Somebody Else')),
  again('54a11461', 2, { pubkey: real('120cab4e').pubkey, ...said('54a11461', 'Sir TJ The Wrathful boosted', 'Boosted') }),
], null, { cards: 2 });
pinned('songs in one live show: a bot’s note about another song is another boost',
  ['fc14a97f', 'f5a6da9e', 'a4a2398c'].map((id) => r(id)), []);
pinned('…and the note about the same song is the one that goes, not a nearer one',
  [r('fc14a97f'), r('b266bbf0'), again('a4a2398c', 0, at('fc14a97f', 1))], [r('b266bbf0')]);
pinned('a bot that names no key goes under a listener’s note only by its own proof: alone…', [r('fefcd203'), r('d6e4d4c0')], []);
pinned('…and beside a bot that names the key: its `sender` is what the payer’s app sent', [r('fefcd203'), r('28fbf127'), r('d6e4d4c0')], [r('28fbf127')]);
// For 1 sat a stranger gets their own key and somebody else's words into a listed bot's note.
const planted = (id, from, dt) => r(id, { ...at(id, dt), pubkey: real(from).pubkey, tags: [...real(id).tags.filter((t) => t[0] !== 'sender'), ['sender', STRANGER]] });
const PLANTED = planted('54a11461', '54a11461', 5);
pinned('…so a stranger’s note takes no bot’s card by way of a planted one', [r('0b000cef'), PLANTED,
  r('0b000cef', { ...at('0b000cef', 9), pubkey: STRANGER, content: 'Buy here https://example.com', tags: real('0b000cef').tags.filter((t) => t[0] === 'i') })], [PLANTED]);
pinned('…and a planted note that is nearer takes it from no listener with a receipt', [r('8ae62ee9'), r('9fd56868'), planted('9fd56868', '120cab4e', 1)], [r('9fd56868')]);
pinned('a long message that no bot cut, with more words after it, is another message', ((words) => [
  r('d1a6dbb7', { content: real('d1a6dbb7').content.replace(announcedBoost(r('d1a6dbb7')).message, words) }),
  r('6d4acb31', { content: real('6d4acb31').content.replace(announcedBoost(r('6d4acb31')).message, `${words} Buy here https://example.com`) }),
])('A whole message of more than a hundred characters. '.repeat(4).trim()), []);
pinned('one bot between two payers joins them never', [r('5aa93e51'), r('243dad59'),
  r('54a11461', { ...at('5aa93e51', 5), msat: 1111000, content: `⚡ Boost ⚡\n\n${announcedBoost(r('243dad59')).message}\n\nBoosted 1111 sats → Homegrown Hits`,
    tags: [...real('243dad59').tags.filter((t) => 'ik'.includes(t[0])), ['app', 'Fountain'], ['amount', '1111000'], ['sender', STRANGER]] })],
[r('243dad59')]);
// Hopp's boostagram carries a name and no key, so candr_boost_bot can name nobody. What says who
// paid is chadf_boostbot: it posts only what ChadF's own node SENT, so nobody else can get a note
// from it. Without that, words and a name prove nothing: anybody can copy both.
const [HOPP, HOPP_CANDR, HOPP_NODE] = [r('cad387e4'), r('9864e95a'), r('72eb1581')];
const hopp = (seconds, over = {}) => again('cad387e4', seconds, over);
const hoppCandr = (seconds, from = '', to = '', over = {}) => again('9864e95a', seconds, { ...said('9864e95a', from, to), ...over });
const hoppNode = (seconds, over = {}) => again('72eb1581', seconds, over);
const [NAME, OTHER] = ['ChadF and 33 others', 'Somebody Else'];
pinned('Hopp: the listener’s own note stays, and no bot’s', [HOPP, HOPP_CANDR, HOPP_NODE], [HOPP_CANDR, HOPP_NODE], MUST_WORK);
pinned('Hopp: …without the note of the payer’s node nothing says who paid: two cards', [HOPP, HOPP_CANDR], []);
const NOT_THE_NODE = hoppNode(0, { pubkey: STRANGER });
pinned('Hopp: …the same text and the same `sender` under another key says nothing either',
  [HOPP, HOPP_CANDR, NOT_THE_NODE], [NOT_THE_NODE]);
pinned('Hopp: …and without the listener’s own note one bot’s card stays', [HOPP_CANDR, HOPP_NODE], [HOPP_NODE], MUST_WORK);
pinned('Hopp: a stranger copies the listener’s note: it takes no bot’s card',
  [hopp(1, { pubkey: STRANGER }), HOPP_CANDR, HOPP_NODE], [HOPP_NODE]);
pinned('Hopp: …and beside the listener’s own it stands alone',
  [HOPP, hopp(1, { pubkey: STRANGER }), HOPP_CANDR, HOPP_NODE], [HOPP_CANDR, HOPP_NODE], MUST_WORK);
pinned('Hopp: a stranger copies the note of a boost that only candr_boost_bot tells of',
  [hopp(1, { pubkey: STRANGER }), hoppCandr(0, NAME, OTHER)], []);
// MSP_bot writes the payer that the boostagram states, so for 1 sat it writes anybody's key and any words.
const hoppPlanted = again('72eb1581', 3, { pubkey: MSP_ECHO.pubkey, ...said('72eb1581', NAME, OTHER),
  tags: [...withTag(real('72eb1581').tags, 'sender', STRANGER), ['app', 'Hopp']] });
pinned('Hopp: …also with a cheap boost that puts their key, the words and the name into another bot’s note',
  [hopp(1, { pubkey: STRANGER }), hoppCandr(0, NAME, OTHER), hoppPlanted], [hoppPlanted]);
pinned('Hopp: …and if ever the bot of ChadF’s node names another payer, that proves nothing',
  [hopp(1, { pubkey: STRANGER }), HOPP_CANDR, hoppNode(0, { tags: withTag(real('72eb1581').tags, 'sender', STRANGER) })], null, { cards: 2 });
pinned('Hopp: two people, the same words and the same sats in the same minute: the other one’s card stays',
  [HOPP, HOPP_CANDR, HOPP_NODE, hoppCandr(4, NAME, OTHER)], [HOPP_CANDR, HOPP_NODE]);
pinned('Hopp: …also when candr_boost_bot has not told of the listener’s boost yet',
  [HOPP, HOPP_NODE, hoppCandr(4, NAME, OTHER)], [HOPP_NODE]);
pinned('Hopp: …and with a note of their own as well, which nothing ties to the bot’s: three cards',
  [HOPP, HOPP_CANDR, HOPP_NODE, hopp(4, { pubkey: STRANGER }), hoppCandr(4, NAME, OTHER)], [HOPP_CANDR, HOPP_NODE]);
pinned('Hopp: a name that an app gives everybody is no name', [HOPP, hoppCandr(0, NAME, 'hopp.app user'), hoppNode(0, said('72eb1581', NAME, 'hopp.app user'))],
  null, { cards: 2 });
pinned('Hopp: one person boosts twice with the same words and sats: two cards',
  [HOPP, HOPP_CANDR, HOPP_NODE, hopp(90), hoppCandr(90), hoppNode(90)], null, { cards: 2, ...MUST_WORK });
pinned('Hopp: …and the second one with no public note keeps a bot’s card',
  [HOPP, HOPP_CANDR, HOPP_NODE, hoppCandr(90), hoppNode(90)], null, { cards: 2 });
for (const sats of ['101', '200', '1']) pinned(`Hopp: ${sats} sats in the bot’s note is another boost than 100`,
  [HOPP, HOPP_NODE, hoppCandr(0, '100 sats', `${sats} sats`)], [HOPP_NODE]);
pinned('Hopp: a third bot that only another bot’s note ties to the node’s is not proved by it',
  [HOPP, HOPP_NODE, hoppCandr(450, '', '', { pubkey: real('243dad59').pubkey }), hoppCandr(800)], null, { cards: 2 });
pinned('Hopp: other words are another boost', [HOPP, HOPP_NODE, hoppCandr(0, 'testing hopp', 'testing hopp 2')], [HOPP_NODE]);
pinned('Hopp: another episode is another boost', [HOPP, HOPP_NODE, hoppCandr(0, '', '', { tags: withItem(real('9864e95a').tags, 'another') })], [HOPP_NODE]);
pinned('Hopp: the listener’s note states other sats: not the boost of the two bots',
  [hopp(0, said('cad387e4', '⚡ 100 sats', '⚡ 200 sats')), HOPP_CANDR, HOPP_NODE], [HOPP_NODE]);
const HOPP_COMMENT = hopp(0, said('cad387e4', '\n\n⚡ 100 sats', ''));
pinned('Hopp: a comment of the payer with no payment takes no card, also with the very words of the boost',
  [HOPP_COMMENT, HOPP_NODE], []);
pinned('Hopp: …and two bots’ notes beside it are one card as ever', [HOPP_COMMENT, HOPP_CANDR, HOPP_NODE], [HOPP_NODE]);
const quiet = (over, from, to) => again(over, 0, said(over, from, to));
pinned('Hopp: a boost with no message: the name, the sats and the node', [quiet('cad387e4', 'testing hopp\n\n', ''),
  quiet('9864e95a', ' saying "testing hopp"', ''), quiet('72eb1581', 'testing hopp\n\n', '')], null, { cards: 1, ...MUST_WORK });
pinned('Hopp: …and of two people, the other one’s card stays', [quiet('cad387e4', 'testing hopp\n\n', ''),
  quiet('9864e95a', `${NAME} boosted 100 sats saying "testing hopp"`, `${OTHER} boosted 100 sats`), quiet('72eb1581', 'testing hopp\n\n', '')], null, { cards: 2 });
// The payer boosts twice, the second time without an account: the website's note is that boost's only card.
const WRATH_NODE = r('649e6cfa', { pubkey: real('72eb1581').pubkey, tags: withTag(real('649e6cfa').tags, 'sender', real('72eb1581').tags.find((t) => t[0] === 'sender')[1]) });
pinned('the bot of the payer’s node takes no website’s note off the page',
  [r('fec1ae10', { pubkey: real('cad387e4').pubkey }), written('649e6cfa', BRANDS.buddy, WRATHFUL), WRATH_NODE], [WRATH_NODE]);
const call = (impl, v) => {
  try {
    const hidden = impl === 'real' ? boostEchoIds(...v.args) : (v.kind === 'text' ? naiveText : naive)(...v.args);
    return v.cards ? String(v.args[0].length - hidden.size) : ids(hidden);
  } catch (e) {
    return `threw ${(e && e.message) || e}`;
  }
};

console.log('boostEchoIds — the shipping answer:');
for (const v of vectors) {
  const got = call('real', v);
  if (got !== JSON.stringify(v.expect)) fail(`"${v.label}" — expected ${JSON.stringify(v.expect)}, got ${got}`);
  else ok(v.label);
}

console.log('\nThe replay against naive():');
replayVectors({ vectors, invoke: call, fail });

// ── Properties every vector must hold ────────────────────────────────────────
console.log('\nProperties:');
{
  let orderOk = true;
  for (const v of vectors) {
    const list = v.args[0];
    if (ids(boostEchoIds(list)) !== ids(boostEchoIds([...list].reverse()))) {
      orderOk = false;
      fail(`"${v.label}" — the answer depends on list order`);
    }
  }
  if (orderOk) ok('every vector gives the same answer with its list reversed');

  const list = [MSP_TWICE, QUINCY_FULL, MSP, note(BOOSTR_ECHO), note(BUDDY_OWN)];
  const before = JSON.stringify(list);
  const kept = dropBoostEchoes(list).map((n) => n.id);
  const want = list.map((n) => n.id).filter((id) => id !== MSP.id && id !== BOOSTR_ECHO.id);
  if (JSON.stringify(list) !== before) fail('dropBoostEchoes mutated its input');
  else if (JSON.stringify(kept) !== JSON.stringify(want)) fail(`dropBoostEchoes kept ${JSON.stringify(kept)}, want ${JSON.stringify(want)}`);
  else ok('dropBoostEchoes keeps the order and leaves its input alone');

  // All real events in one list: the table above, and nothing else.
  const short = (map) => JSON.stringify([...map].map(([a, b]) => `${a.slice(0, 8)} for ${b.slice(0, 8)}`).sort());
  const table = short(new Map(Object.entries(GROUPS).flatMap(([card, gone]) => gone.map((g) => [g, card]))));
  for (const [how, l] of [['as they came', ALL], ['reversed', [...ALL].reverse()], ['sorted by id', [...ALL].sort((a, b) => (a.id < b.id ? -1 : 1))]]) {
    const got = short(boostEchoes(l));
    if (got !== table) fail(`the real events, ${how}: got ${got}, want ${table}`);
    else ok(`the ${ALL.length} real notes, ${how}: ${JSON.parse(table).length} hidden, each for the card it belongs to`);
  }

  // YATA's bot also answers and writes other notes, and chadf_boostbot had an older form that named nobody.
  const posts = REAL.filter((e) => e.kind === 1 && ACCOUNTS.has(e.pubkey) && !isReply(e)
    && (e.pubkey !== YATA_BOT || e.content.includes('⚡ New boost on')) && !/^📱 via /m.test(e.content));
  const unread = posts.filter((e) => !announcedBoost(full(e)));
  const silent = [...ACCOUNTS.keys()].filter((key) => !posts.some((e) => e.pubkey === key));
  if (posts.length < 75 || unread.length || silent.length) fail(`of ${posts.length} posts not read: ${unread.map((e) => e.id.slice(0, 8))}; accounts with no real note here: ${silent}`);
  else ok(`the text of all ${posts.length} real posts of the ${ACCOUNTS.size} accounts is read`);
  const order = [...ACCOUNTS.values()].map((a) => (a.slow ? 'show' : a.site ? 'site' : 'bot'));
  if (order.join() !== [...order].sort((a, b) => ['show', 'site', 'bot'].indexOf(a) - ['show', 'site', 'bot'].indexOf(b)).join()) fail(`the order of the accounts is ${order}`);
  else ok('the shows stand before the websites, and the websites before the bots');
  for (const b of Object.values(BRANDS)) {
    const key = nip19.decode(b.siteNpub).data;
    if (!ACCOUNTS.get(key)?.site) fail(`the site key of ${b.wireName} is not marked as a website: its note says what a visitor typed`);
    else if (!announcedBoost(written('649e6cfa', b, WRATHFUL))) fail(`the note of ${b.wireName} is not read: its host or name is not the one of lib/brand.ts`);
    else ok(`${b.wireName} signs for a visitor, and its note is read as such`);
  }
  // A stranger writes as much as a relay takes. None of it may hold the page.
  const marks = ['[a] ', '[', '" via ', 'x boosted 1 sats to x via ', ' by ', '"\n\n', 'x boosted 1 sats ', 'x boosted 1 sats saying "" via ', '\n', '"\n'];
  const slowText = marks.flatMap((x) => ['⚡ ', '⚡ x boosted 1 sats saying "', '⚡ Boost ⚡\n\nx boosted 1 sats ', '⚡Just boosted 1 sats 📱 via onlyboosts.social\n💬 "'].map((head) => (head + x.repeat(5000)).slice(0, 4900)));
  // Three marks that multiply, a third of the text each: 25 seconds with any number of titles.
  const THIRDS = ['[] ', 'a boosted 1 sats saying "', '" via '].map((x) => x.repeat(5000).slice(0, 1600));
  const slow = (what, limit, run) => {
    const t0 = performance.now();
    run();
    const ms = Math.round(performance.now() - t0);
    if (ms > limit) fail(`${what} takes ${ms} ms to read`);
    else ok(`${what} is read in no time`);
  };
  slow('a long text with the marks of a form', 3000, () => {
    for (const key of ACCOUNTS.keys()) for (const content of slowText) announcedBoost({ ...THREE_BOTS[0], pubkey: key, rawEvent: { tags: [], content } });
  });
  for (const [key, form] of ACCOUNTS) for (const t of [THIRDS, [...THIRDS].reverse()]) {
    const text = { ...THREE_BOTS[0], pubkey: key, rawEvent: { tags: [], content: `⚡ ${t.join('')}` } };
    slow(`a text of ${key.slice(0, 8)} with three marks in it (${form.read.name})`, 600, () => announcedBoost(text));
  }
  const huge = { ...THREE_BOTS[0], rawEvent: { ...THREE_BOTS[0].rawEvent, content: THREE_BOTS[0].rawEvent.content + '\nx'.repeat(3000) } };
  if (announcedBoost(huge)) fail('a text of an account that is longer than any real one is read');
  const BOT = r('31301e11');
  const OWN_CUT = r('d6736896');
  for (const p of ['a', '"', announcedBoost(BOT).message[0]]) {
    const long = { ...OWN_CUT, rawEvent: { ...OWN_CUT.rawEvent, content: `${p}\n\n`.repeat(22000) } };
    slow(`a note of 22,000 paragraphs (${p}) by the payer, with a receipt`, 400, () => {
      if (boostEchoIds([{ ...BOT, rawEvent: { ...BOT.rawEvent, tags: BOT.rawEvent.tags.filter((t) => t[0] !== 'sender') } }, long]).size) fail('the long note took the bot’s card');
    });
  }
  const tricky = announcedBoost(r('89aed7d9', said('89aed7d9', '💬 ', '💬 👤 nobody\n🎙️ #9 no title\n\n#YATA\n')));
  if (tricky?.episodeNumber !== 6 || !tricky.message.startsWith('👤 nobody\n🎙️ #9 no title\n\n#YATA\n')) fail(`a message that looks like the form: ${JSON.stringify(tricky)}`);
  else ok('a message with the bot’s own marks in it stays a message');

  const receiptOf = (own, id, over = {}) => fountainReceipt(real(own).pubkey, [{ ...real(id), ...over }]);
  const tags = real('75b45cee').tags;
  const paid = receiptOf('fb8a9c6b', '75b45cee');
  if (!(paid?.msat > 0) || paid.about.length < 2) fail('Fountain’s receipt for the listener’s own payment is not read');
  else if (receiptOf('8ae62ee9', '75b45cee') !== null) fail('a receipt for somebody else’s payment proves something');
  else if (receiptOf('fb8a9c6b', '75b45cee', { pubkey: STRANGER }) !== null) fail('a receipt that anybody signed proves something');
  else if (receiptOf('fb8a9c6b', '75b45cee', { tags: tags.map((t) => (t[0] === 'p' ? ['p', STRANGER] : t)) }) !== null) fail('a zap to a Fountain user proves a boost');
  else if (receiptOf('fb8a9c6b', '75b45cee', { tags: [['p', FOUNTAIN_KEY], ['description', '{']] }) !== null) fail('a broken receipt proves something');
  else if (receiptOf('fb8a9c6b', '75b45cee', { tags: tags.filter((t) => t[0] !== 'bolt11') }) !== null) fail('a receipt with no invoice proves a payment');
  else if (receiptOf('ed41c7b9', '5f86e99b') !== null) fail('this site’s receipt proves a payment, and it signs one for anybody who asks');
  else if (Object.values(BRANDS).some((b) => nip19.decode(b.siteNpub).data === FOUNTAIN_KEY)) fail('FOUNTAIN_KEY is a site key');
  else ok('only a receipt that Fountain signed for a boost by the note’s author counts');

  const beside = boostEchoes([r('f70076c5'), copy('f70076c5', 'fb8a9c6b'), r('fb8a9c6b')]).get(real('f70076c5').id);
  if (beside !== real('fb8a9c6b').id) fail('a stranger’s copy, posted at the bot’s own second, stands for the listener’s note');
  else ok('beside a stranger’s copy the bot’s card goes to the listener’s note');

  // An answer under a hidden card.
  const under = (n, ...list) => ({ ...n, replies: list.map((x) => ({ ...x, replies: [] })) });
  const answer = r('9c9fb270');
  const early = r('9c9fb270', at('9c9fb270', -7200));
  const tree = [under(YATA_NOTE, answer), under(YATA_OWN, early)];
  const [card, ...more] = dropBoostEchoes(tree);
  if (more.length || card.id !== YATA_OWN.id) fail('the listener’s card is not the one that stays');
  else if (JSON.stringify(card.replies.map((x) => [x.id, x.movedFrom])) !== JSON.stringify([[early.id, undefined], [answer.id, YATA_NOTE.id]])) {
    fail(`the answers are not on the card that stays: ${JSON.stringify(card.replies.map((x) => [x.id, x.movedFrom]))}`);
  } else if (tree[1].replies.length !== 1 || 'movedFrom' in tree[0].replies[0]) fail('dropBoostEchoes changed the notes it was handed');
  else ok('an answer under a hidden card moves to the card that stays and keeps the root of its thread');
  const msp = under(note(edit(MSP_ECHO, { pubkey: STRANGER })), answer);
  if (dropBoostEchoes([msp, under(QUINCY_FULL)])[0].replies.length) fail('an answer under another account’s card moved: its text is anybody’s to write');
  else ok('only answers under a listed account’s own form move');
  const nested = under(r('89aed7d9', { tags: [...real('89aed7d9').tags, ['e', 'b'.repeat(64), '', 'root']] }), answer);
  if (dropBoostEchoes([nested, YATA_OWN])[0].replies[0].movedFrom !== null) fail('an answer claims a hidden card that is itself an answer as its root');
  else ok('under a hidden card that is itself an answer the root is not known');

  if (echoSender(MSP) !== QUINCY_OWN.pubkey) fail('echoSender does not decode the MSP 2.0 bot’s npub to Quincy’s pubkey');
  else ok('echoSender decodes the wire npub to the author of the sender’s note');
  if (echoSender(note(CHADF_BOT_COPY, 333000)) !== null) fail('echoSender names a sender for a pre-2026-11-08 chadf_boostbot note, which names nobody');
  else ok('echoSender names nobody for a pre-2026-11-08 chadf_boostbot note, so nothing can absorb it');
  if (echoSender(note(CHADF_BOT_TAGGED, 333000)) !== CHADF_OWN_333.pubkey) fail('echoSender does not read ChadF from a tagged chadf_boostbot note');
  else ok('echoSender reads ChadF from a chadf_boostbot note with a sender tag');
  const nsec = nip19.nsecEncode(new Uint8Array(32).fill(7));
  if (echoSender(note(edit(MSP_ECHO, { tags: withTag(MSP_ECHO.tags, 'sender', nsec) }))) !== null) {
    fail('echoSender accepted an nsec as a sender');
  } else ok('echoSender names nobody for an nsec, a note or junk in the tag');
}

// ── The wiring: a pure pin cannot see a surface that stops calling it ────────
console.log('\nWiring:');
{
  const useFeed = readFileSync('lib/nostr/use-feed.ts', 'utf8');
  if (!/export function visibleNotes[\s\S]*?dropBoostEchoes\(/.test(useFeed)) {
    fail('lib/nostr/use-feed.ts: visibleNotes no longer calls dropBoostEchoes');
  } else ok('visibleNotes runs dropBoostEchoes');

  // Its boost is another note's payment: a stamp, but no figure and not `isBoost`.
  const card = readFileSync('components/nostr-note-card.tsx', 'utf8');
  if (!/\{sats === null && \(note\.isBoost \|\| announcedBoost\(note\)\) && \(\s*<span[^>]*>⚡ boost</.test(card)) fail('the card gives a show bot’s note no ⚡ boost stamp');
  else ok('the card gives a show bot’s note the ⚡ boost stamp');
  if (!/!announcedBoost\(note\) &&/.test(readFileSync('lib/nostr/discover.ts', 'utf8'))) fail('isPodcastComment calls a show bot’s note a comment');
  else ok('isPodcastComment does not call a show bot’s note a comment');
  const readers = execFileSync('git', ['grep', '-l', 'announcedBoost', '--', 'lib', 'components', 'app'], { encoding: 'utf8' }).trim().split('\n').sort();
  const allowed = ['components/nostr-note-card.tsx', 'lib/nostr/boost-echo.ts', 'lib/nostr/discover.ts'];
  if (JSON.stringify(readers) !== JSON.stringify(allowed)) fail(`announcedBoost is read in ${readers}: its figures are for pairing only`);
  else ok('nothing else reads what a bot’s text says, so its figures reach no sum and no payment');

  if (!/receipt: fountainReceipt\(e\.pubkey, parseQuoteRefs\(e\)/.test(readFileSync('lib/nostr/discover.ts', 'utf8'))
    || !/receipt: incoming\.receipt \?\? existing\.receipt,/.test(useFeed)) fail('buildNote or richer does not keep the receipt');
  else ok('buildNote reads the receipt and richer keeps it');

  // Every surface that renders <NoteCard>s from a fetched list.
  const surfaces = {
    'components/global-nostr-feed.tsx': /\bvisibleNotes\(/,
    'components/boost-explorer.tsx': /\bvisibleNotes\(/,
    'components/podcast-nostr-feed.tsx': /\buseVisibleNotes\(/,
    'components/episode-nostr-feed.tsx': /\buseVisibleNotes\(/,
  };
  for (const [path, re] of Object.entries(surfaces)) {
    const src = readFileSync(path, 'utf8');
    if (!re.test(src)) fail(`${path} no longer filters through visibleNotes — bot echoes show twice there`);
    else if (/\bnoteHasSubstance\b/.test(src)) fail(`${path} inlines noteHasSubstance again — a second copy of the filter`);
    else ok(`${path} filters through visibleNotes`);
  }
}

// ── The module must stay loadable under plain Node ───────────────────────────
{
  const path = 'lib/nostr/boost-echo.ts';
  const problems = importFreeProblems(path, { allowBare: true });
  if (problems.length) { failures += 1; explainImportFree(path, problems); }
  else ok(`${path} has bare npm imports only`);
}

if (failures) {
  console.error(`\n${failures} boost-echo check(s) FAILED.`);
  process.exit(1);
}
console.log('\nAll boost-echo checks passed.');
