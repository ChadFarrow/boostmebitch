// BoostBox client — stores Podcasting 2.0 boost metadata over HTTP and returns
// a pre-formatted BOLT11 description for the LUD-21 comment field on an LNURL
// invoice.
//
// **`desc` is the SERVER'S composition and INCLUDES the message we POSTed** —
// `rss::payment::<action> <url> <message>`, truncated against Lightning's
// 639-char limit. That is its documented contract, not a quirk, so do not
// append the message to it here or anywhere else: this app did, and recipients
// read the prose twice. `buildLnurlComment` (`lib/util.ts`) takes the descriptor
// back out with `descriptorOnly` and refits the prose against the recipient's
// `commentAllowed`, which BoostBox cannot see — it budgets against 639 while an
// LNURL allowance is routinely 255 and sometimes 32.
//
// Used only on the LNURL leg of the boost flow: keysend carries the same
// metadata inline as TLV 7629169, so BoostBox is unnecessary there. Failure
// is non-fatal — callers fall back to the user's plain-text message.
//
// @see https://github.com/noblepayne/boostbox — the service and its spec;
//      `src/boostbox/boostbox.clj:371-391` is where `desc` is built
// @see https://github.com/ChadFarrow/boostbox — the fork deployed at tardbox.com
//      (33 commits ahead, 0 behind; that function is byte-identical)

import { nip19 } from 'nostr-tools';
import type { Boostagram, ValueRecipient } from '@/lib/types';
import { httpUrl } from '@/lib/util';
import { readCappedJson } from '@/lib/capped-body';

/**
 * How long a leg will wait for BoostBox before paying without a `desc`.
 *
 * This call sits on the money path in the worst way: it is awaited BEFORE the
 * invoice fetch and the payment, and legs are paid serially, so an unbounded
 * hang here doesn't cost one leg — it stalls the entire boost with the user
 * watching a SENDING… button. Both hops were previously timeout-free, alone
 * among the repo's outbound fetches (`/api/keysend` uses 3.5s, `/api/chapters`
 * and `/api/transcript` 8s).
 *
 * Deliberately above the route's own upstream budget so the proxy answers
 * first and we get a real 5xx rather than a client-side abort — the same
 * relationship keysend-lookup.ts has with app/api/keysend. Losing the desc is
 * already non-fatal: the leg falls back to the plain user message.
 */
const BOOSTBOX_TIMEOUT_MS = 6000;
/** Matches the ceiling `app/api/lightning/boostbox/route.ts` puts on the real
 *  upstream, which is what sits on the far side of this fetch. */
const MAX_BOOSTBOX_BYTES = 64 * 1024;

interface BoostBoxResponse {
  id: string;
  url: string;
  desc: string;
}

interface BoostBoxPayload {
  action: 'boost' | 'stream';
  split: number;
  value_msat: number;
  value_msat_total: number;
  timestamp: string;
  message?: string;
  app_name?: string;
  app_version?: string;
  sender_name?: string;
  sender_id?: string;
  sender_npub?: string;
  recipient_name?: string;
  recipient_address?: string;
  feed_guid?: string;
  feed_title?: string;
  item_guid?: string;
  item_title?: string;
  remote_feed_guid?: string;
  remote_item_guid?: string;
  group?: string;
  /** The show's RSS feed (bLIP-10), as in the keysend boostagram. */
  url?: string;
  /** This app's own page of what was boosted (bLIP-10), never a feed: `boostPageUrl`. */
  boost_link?: string;
  /** `Boostagram.nostr`. BoostBox's schema is open, so it stores a field that it does not know. */
  nostr?: boolean;
}

function buildPayload(
  boostagram: Boostagram,
  recipient: ValueRecipient,
  splitWeight: number,
  legMsat: number,
  feedGuid: string | undefined,
  boostLink: string | undefined,
): BoostBoxPayload {
  // 'auto' MUST be downgraded to 'stream' here, and this mapping is
  // load-bearing rather than an incidental fallthrough: BoostBox validates
  // `action` against a strict malli enum,
  // [:enum "boost" "stream"], so posting "auto" is rejected outright — and a
  // rejected POST is silent, costing the leg its whole `desc` descriptor and
  // falling back to the bare user message. The action also lands verbatim in
  // the BOLT11 description BoostBox builds ("rss::payment::<action> <url>"),
  // so widening this needs the enum widened on the BoostBox side FIRST.
  //
  // A streaming settlement carries EITHER word now — `streamAction` sends
  // 'auto' for a leg paying a song and 'stream' for one paying the show — so
  // this covers the music legs only. It is not removable: the talk-show legs
  // that already pass the enum are not the ones it exists for.
  const action: 'boost' | 'stream' =
    boostagram.action === 'boost' ? 'boost' : 'stream';
  return {
    action,
    split: splitWeight || 1,
    value_msat: legMsat,
    value_msat_total: boostagram.value_msat_total ?? legMsat,
    timestamp: new Date().toISOString(),
    message: boostagram.message,
    app_name: boostagram.app_name,
    app_version: boostagram.app_version,
    sender_name: boostagram.sender_name,
    sender_id: boostagram.sender_id,
    sender_npub: boostagram.sender_id ? nip19.npubEncode(boostagram.sender_id) : undefined,
    recipient_name: recipient.name,
    recipient_address: recipient.address,
    // The feed the listener PLAYED, which is the feed that holds `item_guid` —
    // never `remote_feed_guid`. Inside a valueTimeSplit or a live redirect that
    // field names the TRACK's feed, so this record named the song's feed under
    // the show's `feed_title` and paired it with the show's `item_guid`, and a
    // reader looking for that item in that feed found nothing (the C&R bot's
    // note lost its episode tag). An argument, not a boostagram field: the
    // boostagram IS the keysend TLV, whose bytes ride in the onion
    // (BOOSTAGRAM_MAX). Absent, never guessed, when the feed has no guid.
    feed_guid: feedGuid,
    feed_title: boostagram.podcast,
    item_guid: boostagram.episode_guid ?? boostagram.remote_item_guid,
    item_title: boostagram.episode,
    remote_feed_guid: boostagram.remote_feed_guid,
    remote_item_guid: boostagram.remote_item_guid,
    group: boostagram.uuid,
    // Until 2027-01-02 the feed address stood in `boost_link`, and `url` was missing. So BoostBox's
    // reader takes `boost_link` for the FEED when there is no `url`, and remembers it for the show:
    // never send the page alone. An argument for the same reason as `feed_guid`: the boostagram is
    // the keysend TLV.
    url: boostagram.url,
    boost_link: boostagram.url ? boostLink : undefined,
    nostr: boostagram.nostr,
  };
}

/**
 * POST the boost metadata to the local BoostBox proxy and return the
 * `desc` + `url` pair on success. Returns null on any failure so callers
 * can degrade gracefully.
 */
/**
 * The BoostBox record id, read off the landing URL `storeBoostMetadata` returns.
 *
 * ONE derivation. `payLnurl` and the zap arm of `payOne` each took the last
 * path segment themselves, so a BoostBox that ever appends a query string or a
 * trailing slash would break the `<BoostCard>` 📦 link in two places at once
 * and no type would say so. The id is what the card links by; the URL is what
 * the wire carries.
 */
export function boostboxIdFromUrl(url: string | null | undefined): string | undefined {
  return url?.split('/').pop() || undefined;
}

export async function storeBoostMetadata(args: {
  boostagram: Boostagram;
  recipient: ValueRecipient;
  splitWeight: number;
  legMsat: number;
  /** The `<podcast:guid>` of the feed the listener played — see buildPayload. */
  feedGuid: string | undefined;
  /** This app's page of what was boosted (`boostPageUrl`), or undefined: no good page. */
  boostLink: string | undefined;
}): Promise<{ desc: string; url: string } | null> {
  try {
    const res = await fetch('/api/lightning/boostbox', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(
        buildPayload(args.boostagram, args.recipient, args.splitWeight, args.legMsat, args.feedGuid, args.boostLink),
      ),
      signal: AbortSignal.timeout(BOOSTBOX_TIMEOUT_MS),
    });
    if (!res.ok) return noDesc(args.recipient.address, `proxy returned ${res.status}`);
    // `readCappedJson`, not `res.json()`. Our own `/api/lightning/boostbox`
    // proxy caps the upstream at the same 64 KB, so today this bound is
    // inherited — the rule is that a drain site states its own, because
    // inheriting one means the next reader has to go and confirm what the proxy
    // does before they can trust this line.
    const data = (await readCappedJson(res, MAX_BOOSTBOX_BYTES)) as Partial<BoostBoxResponse>;
    if (!data?.desc || !data?.url) return noDesc(args.recipient.address, 'no desc in response');
    // The url is rendered as an `href` by <BoostCard> AND persisted into
    // `StoredBoost.legs`, so an unchecked value outlives the request that
    // produced it — it sits in the user's own boost history until that entry
    // is evicted. This is a third-party service, so its answer gets the same
    // scheme allowlist every other external url in this app goes through;
    // React would render a `javascript:` href without complaint.
    //
    // A rejected url is not a failure: `desc` is the part that carries the
    // metadata onto the invoice, and the link is decoration on top of it.
    const url = httpUrl(data.url);
    if (!url) return { desc: data.desc, url: '' };
    return { desc: data.desc, url };
  } catch (e) {
    return noDesc(args.recipient.address, e instanceof Error ? e.message : String(e));
  }
}

/**
 * Non-fatal, but never silent again.
 *
 * On an LNURL leg the descriptor is the ONLY machine-readable metadata the
 * recipient gets — there is no TLV boostagram on that rail — so losing it is
 * the difference between a boost and an anonymous 1-sat payment. Every failure
 * path here returned a bare `null`, so a rate limit, a dead upstream and a
 * malformed response all looked identical to a leg that simply never asked:
 * the payment succeeded, `<BoostCard>` still rendered fine from the sender's own
 * history, and nothing anywhere said the recipient had got nothing.
 */
function noDesc(address: string, reason: string): null {
  console.warn(
    `[boostbox] ${address} — metadata NOT stored, so this LNURL leg carries no ` +
      `rss::payment descriptor: ${reason}`,
  );
  return null;
}
