/**
 * The relays that get boost notes beside the person's own: this one and `OWNER_RELAY`.
 * This one is also a relay of the Up Next queue, for kinds 32334 and 8334 only (Chad,
 * 2026-12-25; queue-list.ts), and it gets the quiet records of streamed sats, kind 3369 (Chad,
 * 2027-01-01; `sendRecord`, quiet-record-run.ts). Nothing else of ours goes to either.
 *
 * `relay.onlyboosts.social` is Reed's: a central store of podcast boosts that
 * feeds onlyboosts.social, so a note sent there shows on that site at once
 * instead of when its collector finds it on another relay (Chad, 2026-12-19). It gets
 * the note before every other relay (`sendBoostNote`). The boost reads ask it too, beside
 * the default relays (`askBoostRelay`, discover.ts).
 *
 * NEVER put it in `DEFAULT_RELAYS`. Its write policy (github.com/ReedBTC/onlyboosts,
 * relay/policy/policy.py) refuses ordinary notes, reposts, clips, playlists (32333)
 * and every zap receipt but the OnlyBoosts bot's, so each of those would carry a
 * relay that always says no. A REPLY to a podcast note it would take, and keep as a
 * boost: the inherited `i` tag and the `e` tag are all that it asks for (measured with
 * its `decide()`, 2026-12-19). `DEFAULT_RELAYS` also drives the reads, the NIP-05
 * file and the site's kind:10002.
 *
 * IMPORT-FREE on purpose (`scripts/import-free.mjs`): `check:boostrelay` loads it.
 */
export const BOOST_NOTE_RELAY = 'wss://relay.onlyboosts.social';

/**
 * Chad's own relay. He wants a copy of every boost note of his apps there (2026-12-19).
 *
 * It takes a note only from a key on its whitelist: his own and the site keys he
 * added. It refuses the note of any other listener, which is normal here too.
 * It is his personal relay, so it is no default and no zap receipt goes there:
 * `/api/nostr/zap-receipt-sign` signs for anybody who asks.
 */
export const OWNER_RELAY = 'wss://chadf.nostr1.com';

const BESIDE = [BOOST_NOTE_RELAY, OWNER_RELAY] as const;

/**
 * The relays a boost note goes to BESIDE `relays`.
 *
 * `exact`: somebody named the list, so it is the whole list. That is a test on its
 * local relay (117 test notes reached public relays in 2026-11), or a person's
 * `bmb:relays` override for a note under their OWN key. The site path never reads
 * that override: such a note goes to `DEFAULT_RELAYS`, and here too.
 *
 * Beside, never in, the list: `resolvePublishRelays` caps at 20, and one more
 * relay pushed into a full list would drop one of the person's own. A relay
 * that the person already lists is left out, so the note is not sent there twice.
 */
export function boostRelaysBeside(relays: readonly string[], exact: boolean): string[] {
  if (exact) return [];
  const listed = new Set(relays.map(bare));
  return BESIDE.filter((url) => !listed.has(url));
}

/** One spelling per relay, as nostr-tools' `normalizeURL` sees it: no case, `:443`, `#…` or last slash. */
export const bare = (url: string) => {
  try {
    const u = new URL(url.trim());
    // Not `/\/+$/`: a stranger's event names relays too, and that takes seconds on a long row of slashes.
    const path = u.pathname; // a getter, which can copy it each time
    let end = path.length;
    while (path[end - 1] === '/') end--;
    return `${u.protocol}//${u.host}${path.slice(0, end)}${u.search}`;
  } catch {
    return url;
  }
};

/**
 * The longest that the other relays wait for `BOOST_NOTE_RELAY`'s answer. It is the most
 * that relay can add to a boost, and a relay that is down adds all of it, so keep it short.
 * Measured 2026-12-22: an open socket answers in about 40 ms, a new one in about 170 ms.
 */
export const BOOST_FIRST_WAIT_MS = 500;

/** What `sendBoostNote` needs from the relay pool. */
export interface BoostSendIo {
  /** Open the socket and send nothing. It must not throw or reject. */
  open: (url: string) => void;
  /** Send the note: one promise per address, in that order (`SimplePool.publish`). */
  publish: (urls: string[]) => Promise<unknown>[];
  /** A relay BESIDE the list did not take the note. Nothing counts it. */
  besideFailed: (url: string, why: unknown) => void;
}

/**
 * Send a signed boost note to `BOOST_NOTE_RELAY` first, and to every other relay after it
 * (Chad, 2026-12-21: "can we send it to that relay first and then the others are sent after").
 *
 * AFTER is: it took the note, it refused it, it could not be reached, or `waitMs` went by.
 * So it can delay the others and can never stop them. Their sockets open meanwhile, so a
 * slow or dead one of theirs costs no more time than it did.
 *
 * Returns one promise per relay of `relays`, in that order, as `SimplePool.publish` does:
 * those are the ones the screen counts. The two relays beside the list are not in it. When
 * the person lists `BOOST_NOTE_RELAY` it is first too, gets one copy, and counts. One copy
 * also when they list it in two spellings: nostr-tools keeps ONE waiting publish per event
 * id and relay, so a second send would leave the first with no answer, for good.
 */
export function sendBoostNote(
  relays: readonly string[],
  exact: boolean,
  io: BoostSendIo,
  waitMs: number = BOOST_FIRST_WAIT_MS,
): Promise<unknown>[] {
  if (exact) return io.publish([...relays]);
  const isFirst = (url: string) => bare(url) === BOOST_NOTE_RELAY;
  const listed = relays.find(isFirst);
  const rest = relays.filter((url) => !isFirst(url));
  const besideLater = boostRelaysBeside(relays, exact).filter((url) => url !== BOOST_NOTE_RELAY);

  const first = io.publish([listed ?? BOOST_NOTE_RELAY])[0];
  for (const url of [...rest, ...besideLater]) io.open(url);
  const later = new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, waitMs);
    const answered = () => { clearTimeout(timer); resolve(); };
    first.then(answered, answered);
  }).then(() => io.publish([...rest, ...besideLater]));

  if (!listed) first.catch((e) => io.besideFailed(BOOST_NOTE_RELAY, e));
  besideLater.forEach((url, i) => {
    later.then((sent) => sent[rest.length + i]).catch((e) => io.besideFailed(url, e));
  });
  const others = rest.map((_, i) => later.then((sent) => sent[i]));
  return relays.map((url) => (isFirst(url) ? first : others[rest.indexOf(url)]));
}
