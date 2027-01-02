'use client';
import { useWalletChange } from '@/lib/use-wallet-change';
import { PAY_ARM_MS, usePayArm } from '@/lib/use-pay-arm';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ModalShell } from '../modal-shell';
import type { Episode, Podcast, Boostagram, StoredBoost, ValueBlock, ValueRecipient, ValueTimeSplit } from '@/lib/types';
import { useApp } from '@/lib/store';
import { sendBoost, pickRail, paidAny, payerOf, payStampInvoice, SLOW_LEG_MS, type BoostResult, type Rail } from '@/lib/v4v/boost';
import { publishBoostNote, publishBoostNoteViaSite, resolvePublishRelays, recordLastRail, publishLiveChat, isLiveStreamId, noteNpubs, mintSummaryReceipt, receiptRefUrls, checkSignerLink, SignStoppedError, STAMP_FAILURE_TEXT, cancelBunkerApprovalWait, type QuotedZapReceipt, type SignerCheck, type SiteNoteState } from '@/lib/nostr';
import { boostWrites, storage } from '@/lib/storage';
import { useSharePicker } from './use-share-picker';
import { useWalletFirst } from './use-wallet-first';
import { boostagramFeedUrl, boostCelebrates, boostedFeedGuid, boostClosesItself, boostFeedId, boostItemId, boostOutcome, boostPageUrl, boostShares, getErrorMessage, railAfterWalletChange, hasValueRecipients, itemFeedGuid, payableLeg, payableValue, payeeLine, payeeWeight, playlistBoostContext, playsAsTracks, redirectLegs, retryableLegs, storedBoostLegs, randomId, unreachableWalletRelay, type PayableLeg, windowsKey } from '@/lib/util';
import { BRAND, noteBrandFor, resolveSenderName, type Brand } from '@/lib/brand';
import { COMMUNITY_FEED_ORIGIN, COMMUNITY_FEED_PREFIX } from '@/lib/curated-playlists';
import { fireConfetti, fmtSats, playBoostSound, primeBoostSound } from '@/lib/format';
import { BoltIcon } from '../icons';
import { BoostModalBalance, WalletRelayNotice, useWalletBalance } from '../wallet-balance';
import { RailPicker, availableRails } from '../rail-picker';
import { AmountInput, MIN_BOOST_SATS, readAmountDefault } from './amount-input';
import { MessageInput, BOOSTAGRAM_MAX } from '../message-input';
import { GifPicker } from './gif-picker';
import { gifCost, withGif } from '@/lib/giphy';
import { gifWireUrl, type GifPick } from '@/lib/gifs/pick';
import type { MentionNpub } from '@/lib/nostr/mention-tags';
import type { Nip73Refs } from '@/lib/nostr';
import { SenderName } from './sender-name';
import { boostDraftKey, clearBoostDraft, readBoostDraft, saveBoostDraft, type BoostDraft } from './draft';
import { useReplyAddress } from './use-reply-address';
import { SplitsPreview, LightningStatus } from './splits-preview';
import { OutcomeLine, PaysAgain } from './outcome-line';
import { KeysendNotice } from './keysend-notice';
import { UnconfirmedLegs } from './unconfirmed-legs';
import { useUnconfirmedLegs, type LegKey } from './use-unconfirmed-legs';
import { DroppedPayees } from './dropped-payees';
import { splitTargetLabel, useLiveTarget } from '../live-now-playing';
import { BoostTargetHeader, targetNoun, type BoostTargetInfo } from './boost-target';
import { noteTrackArtist, useTrackArtist } from './track-artist';
import { useActiveSplit } from './use-active-split';
import type { LiveTarget } from '@/lib/v4v/live-value';
import { fetchRemoteItemParent, isNotPlayed } from '@/lib/live-played';
import { PublishStatus, signerCheckMessage, type PublishState } from './publish-status';
import { ShareNostrPicker } from './share-nostr-picker';
import { activeNostr } from '@/lib/nostr/signer';
import type { Event } from 'nostr-tools';

/**
 * Boostagram fields for a live show whose payment target has been redirected.
 *
 * Returns {} when there is no live redirect, so an ordinary boost's wire bytes
 * are unchanged. The `event*` ids are The Split Kit's own correlation channel,
 * echoed back so the host's tooling can tie the payment to the block that
 * earned it.
 *
 * The remote guids are only included when the block actually names a feed. Two
 * reasons, and both are about not putting a lie on the wire: an invented bucket
 * key must never ship as `remote_feed_guid` (see LiveTarget.bucketKey), and
 * because this object is SPREAD OVER the episode branch, emitting the keys as
 * `undefined` would not "fall through" — it would overwrite the episode's real
 * `remote_item_guid` with nothing.
 */
function liveBoostFields(t: LiveTarget | null, episodeGuid?: string) {
  if (!episodeGuid || t?.guid !== episodeGuid || !t.split?.value?.recipients?.length) return {};
  const remote = t.split.remoteItem;
  const feedGuid = boostedFeedGuid(t.split);
  return {
    ...(feedGuid ? { remote_feed_guid: feedGuid } : {}),
    ...(remote?.itemGuid ? { remote_item_guid: remote.itemGuid } : {}),
    ...(t.event ?? {}),
  };
}

/**
 * The live block the boost note may name as the track it paid, from the SAME
 * snapshot `liveBoostFields` put on the boostagram — so the note and the
 * boostagram cannot name two different songs. Null for the show's own block and
 * for a host segment: a block the played-tracks list would not keep
 * (`isNotPlayed`) is not a track.
 */
function liveNoteSplit(
  t: LiveTarget | null,
  episodeGuid: string | undefined,
  showFeedGuid: string | undefined,
): ValueTimeSplit | null {
  if (!episodeGuid || t?.guid !== episodeGuid || !t.split?.value?.recipients?.length) return null;
  if (isNotPlayed({ ...t, showFeedGuid }, t.split)) return null;
  return t.split;
}

/**
 * The longest the note waits for the artist. The sats have already moved when
 * it publishes, and a missing artist costs only the "by <artist>" words.
 */
const NOTE_ARTIST_WAIT_MS = 2000;
// How long the user's signer may stay silent on a boost note's signature before
// the panel offers STOP WAITING (<PublishStatus>). An offer, never a timer that
// stops by itself: Amber and a bunker answer only after the user approves on
// their phone, and an automatic stop would drop that approval.
const NOTE_SIGNER_WAIT_MS = 10_000;

/** A stable empty list, so a show with no block does not re-run the leg memo every render. */
const NO_RECIPIENTS: ValueRecipient[] = [];
/** What an open window shows while nobody is named: no rows, and SEND off. */
const NOBODY: ValueBlock = { type: 'lightning', method: 'keysend', recipients: NO_RECIPIENTS };

/**
 * One pressed boost, as it was SENT — what `retryFailed` pays again and what
 * `finishBoost` logs and posts. Snapshotted in `go()` because the modal stays
 * editable after a send: re-reading the amount, the message or the share
 * choice from the render would retry, log or announce a different boost from
 * the one whose legs went out.
 */
interface SentBoost {
  /** The base boostagram: the whole amount, the uuid the log and note use. */
  boostagram: Boostagram;
  sats: number;
  msg: string;
  senderName: string;
  /** The NOTE's brand and sender name — see `noteBrand` in the component. */
  noteBrand: Brand;
  noteSenderName: string;
  shareNostr: boolean;
  shareAs: 'self' | 'site';
  mentions: MentionNpub[];
  maySignAsSelf: boolean;
  liveStreamId: string | null;
  hostRefs: Nip73Refs;
  /** `boost_link` of each BoostBox record: the page of `episode`, at the second of the press. */
  boostLink: string | undefined;
  noteSplit: ValueTimeSplit | null;
  noteArtist: Promise<string | undefined>;
  /**
   * The artist of a playlist ROW — a track from another feed, which the row
   * itself does not name (`/api/playlist` maps no author). Looked up while the
   * wallet pays, like `noteArtist`, and raced against the same cap; display
   * only (`PublishArgs.itemArtist`).
   */
  itemArtist: Promise<string | undefined>;
  /** The trimmed block and boostagram each leg group went out with — the two
   *  boostagrams differ by `uuid` only; both carry the typed `value_msat_total`. */
  primaryValue: ValueBlock;
  primaryBoostagram: Boostagram;
  hostValue: ValueBlock | null;
  hostBoostagram: Boostagram | null;
  /** The legs those blocks came from, with each payee's sats. `hostLeg` is null
   *  when the show has no share to send. */
  primaryLeg: PayableLeg;
  hostLeg: PayableLeg | null;
  /** The wallet of the last press (`payerOf`): every payment of that press is its own. */
  payer: string | null;
  /** Every leg's latest result, updated in place by a retry. */
  collected: BoostResult[];
  hostCollected: BoostResult[];
  /** Whether the StoredBoost and the note already exist. */
  logged: boolean;
  /** Whether the confetti and the sound fired — `boostCelebrates`. */
  celebrated: boolean;
  /**
   * Whether the user's signer can answer — `checkSignerLink`, started at the
   * tap so it runs WHILE the wallet pays, and awaited before the first thing
   * the user's key signs. Null when nothing will be signed by it. A payment
   * retry that is the first to pay starts a fresh one; RETRY NOTE starts its
   * own.
   */
  signerCheck: Promise<SignerCheck> | null;
  /**
   * A site-signed note's progress: its template, the paid stamp and the signed
   * event (lib/site-stamp.ts). One per boost, kept here so RETRY NOTE posts
   * the SAME note and never pays a second stamp.
   */
  siteNote: SiteNoteState<Event>;
  /**
   * The typed boostagram this boost carries, and the item and account it was
   * kept under (./draft.ts). Every press that sends — SEND, RETRY, a one-leg
   * RETRY — clears it, and `settleDraft` puts it back only while no leg is
   * `ok` or `?`. On the boost, not in the component, because HIDE unmounts the
   * sheet while the legs still go out.
   */
  draft: { key: string; npub: string | null; value: BoostDraft };
}

/** One rule for every send path: a leg that is `ok` or `?` (the wallet may have
 *  paid it) means the text went out, so no copy stays to send twice; while
 *  every leg failed with a definite answer, the text is offered again. */
function settleDraft(sent: SentBoost) {
  const out = [...sent.collected, ...sent.hostCollected].some((r) => r && (r.ok || r.indeterminate));
  if (out) clearBoostDraft(sent.draft.key);
  else saveBoostDraft(sent.draft.key, sent.draft.npub, sent.draft.value);
}

interface Props {
  podcast: Podcast;
  episode?: Episode;       // omit for show-level boosts
  positionSec?: number;    // only meaningful when episode is present
  /** Another pay window is on top: SEND stays off, and its tap guard starts when that one closes. */
  covered?: boolean;
  onClose: () => void;
}

/**
 * What the modal renders from once Send is pressed: the props and the live
 * target `go()` built the legs from. See `sentView` in <BoostModal>.
 */
interface SentView {
  episode?: Episode;
  podcast: Podcast;
  positionSec: number;
  liveTarget: LiveTarget | null;
  /** The typed amount and the legs that went out, for the line at the top: the
   *  amount field can be read again while a retry runs, these cannot change. */
  sats: number;
  primaryLeg: PayableLeg;
  hostLeg: PayableLeg | null;
}

/**
 * Who was not paid, or null when everyone was — read by the line at the top and
 * by the rule that closes the window, so the two cannot disagree. Off the legs as
 * SENT: a hole is a leg that never started (`sendBoost` throws only before its
 * first leg, and the show's share can throw alone).
 */
function sentOutcome(
  { sats, primaryLeg, hostLeg }: Pick<SentView, 'sats' | 'primaryLeg' | 'hostLeg'>,
  results: (BoostResult | undefined)[],
  hostResults: (BoostResult | undefined)[],
) {
  const settled = (leg: PayableLeg | null, rs: (BoostResult | undefined)[]): BoostResult[] =>
    leg ? leg.recipients.map((recipient, i) => rs[i] ?? { recipient, sats: leg.splits[i], ok: false }) : [];
  return boostOutcome([...settled(primaryLeg, results), ...settled(hostLeg, hostResults)], sats);
}

export function BoostModal(props: Props) {
  // From the press of Send until the modal closes, it renders the boost AS SENT
  // — the props and the live target `go()` paid from — never what they become
  // (#551). The payee rows, the splits and the per-leg results are three views
  // of one payment, and `results` is paired with the rows BY INDEX: rows re-read
  // from a moved target put each ✓/✗ beside a payee that leg never paid. On a
  // live show that is any song change during a send, because `useLiveTarget` is
  // subscribed; from <Player> it was any change of the playing item.
  //
  // It changes no payee. The legs and `retryFailed` already read only
  // `sentRef`, and before the press everything still follows the props and the
  // on-air block exactly as before. A send that throws before its first leg
  // (`sendBoost` throws only then) lets go, so a second press follows again.
  const [sentView, setSentView] = useState<SentView | null>(null);
  const episode = sentView ? sentView.episode : props.episode;
  const podcast = sentView ? sentView.podcast : props.podcast;
  const positionSec = sentView ? sentView.positionSec : (props.positionSec ?? 0);
  const { onClose, covered = false } = props;

  // The exact set the published note will `p`-tag, from the one function that
  // decides it. MEMOIZED, and that is load-bearing rather than tidiness: this
  // is a prop on <MessageInput>, whose warm effect keys on it, and this
  // component re-renders on every keystroke in the boostagram box. An inline
  // `?? []` is a fresh array identity each render — `parseFeedNpubs` returns
  // `undefined` rather than `[]` when a feed declares no npubs, which is the
  // common case — so the effect re-ran per keystroke and fired a follow-wide
  // kind:0 fan-out that `fetchProfilesFor` does not coalesce.
  const feedNpubs = useMemo(() => noteNpubs(podcast, episode), [podcast, episode]);

  const identity = useApp((s) => s.identity);
  const bumpBoosts = useApp((s) => s.bumpBoosts);
  // Blank (0) unless the user saved a default with SET AS DEFAULT. Blank is
  // the owner's choice for a boost nobody has set (dd98f78), so a default is
  // opt-in and this surface's own — never boost-all's per-track number.
  const [sats, setSats] = useState(() => readAmountDefault('boost') ?? 0);
  // A boostagram typed and not sent comes back when the sheet opens again for
  // the same item, signed in as the same account (./draft.ts; HIG check,
  // finding 3). Read once, at mount, from the PROPS: the item the sheet was
  // opened for.
  //
  // After the press the key follows `sentView`, never the props: on a live
  // show the props move with every song while the legs settle (#551), and a
  // clear on the NEW item's key left the paid text under the old one, where
  // the next open showed it ready to send twice. Before the press `podcast`
  // and `episode` ARE the props.
  const draftKey = boostDraftKey(podcast.id, episode?.id);
  const draftNpub = identity?.npub ?? null;
  const [initialDraft] = useState(() => readBoostDraft(draftKey, draftNpub));
  const [msg, setMsg] = useState(initialDraft?.msg ?? '');
  // People the sender @mentioned. Kept beside `msg` rather than inside it: the
  // text carries a readable "@alice" and this carries the identity, because the
  // same string becomes the boostagram TLV message and the LNURL comment, where
  // a 63-character npub would be truncated mid-bech32 with nothing reporting it.
  const [mentions, setMentions] = useState<MentionNpub[]>(initialDraft?.mentions ?? []);
  // The picked GIF, from either source (`BRAND.gifSource`). Kept beside `msg`,
  // not inside it: the URL is appended at send time (`withGif`), so the box
  // shows only the user's words and the GIF can be removed without editing them.
  const [gifPick, setGifPick] = useState<GifPick | null>(initialDraft?.gifPick ?? null);
  const gifUrl = gifPick ? gifWireUrl(gifPick) : null;
  // The GIF URL spends the same keysend budget the words do — see
  // BOOSTAGRAM_MAX for why that budget is 250 and not more.
  const msgMax = BOOSTAGRAM_MAX - gifCost(gifUrl);
  // Measured the way `withGif` sends it — trimmed — and only while a GIF is
  // picked: without one the box's own `maxLength` is the whole rule, as before,
  // so a mention pick that runs past it does not hold a GIF-less boost.
  const msgOver = gifUrl ? msg.trim().length - msgMax : 0;
  const msgTooLong = msgOver > 0;
  const [name, setName] = useState('');
  const setWalletOpen = useApp((s) => s.setWalletOpen);
  const [rail, setRail] = useState<Rail | null>(null);
  // No wallet: the wallet modal opens on top, once (see the hook).
  useWalletFirst();
  // ONE balance read for the whole modal, feeding both the balance on the
  // "Amount to send" line and the relay notice under the picker — see
  // <BoostModalBalance>.
  const wallet = useWalletBalance(rail);

  // Sparse while a send is in flight — legs settle biggest-share-first, not in
  // array order, so a hole is "this recipient hasn't been paid yet". The
  // `undefined` in the type is load-bearing: this repo doesn't enable
  // `noUncheckedIndexedAccess`, so a bare BoostResult[] would type-check while
  // lying about the holes.
  const [results, setResults] = useState<(BoostResult | undefined)[]>([]);
  // The show's own leg, only when a valueTimeSplit redirect left it a share.
  // A separate array rather than a concatenation because the two legs are two
  // different value blocks with two different weight denominators — merging
  // them would make <SplitsPreview> print each recipient's percentage against
  // the wrong total.
  const [hostResults, setHostResults] = useState<(BoostResult | undefined)[]>([]);
  const [running, setRunningState] = useState(false);
  // The same flag for code that runs outside a render — the wallet checks below,
  // started by a timer or by the app coming back to the front, must not write a
  // leg while a send or a retry is writing the same legs.
  const runningRef = useRef(false);
  const setRunning = (b: boolean) => {
    runningRef.current = b;
    setRunningState(b);
  };
  // CANCEL while a send runs: stop the legs NOT YET STARTED. A ref, because
  // `sendBoost` asks it between legs, long after the render that set it. A leg
  // already with the wallet cannot be called back, so it runs on and is judged
  // like any other. HIDE is the other control: it closes the panel and lets
  // every leg go out (the boost finishes behind it — confetti, sound, log, note).
  const stopRef = useRef(false);
  const [stopping, setStopping] = useState(false);
  const shouldStop = () => stopRef.current;
  const cancelSend = () => {
    stopRef.current = true;
    setStopping(true);
  };
  // Inline error surface. This replaced two alert()s — the only ones in the
  // codebase, both on the payment path. A blocking native dialog over a modal
  // that is mid-teardown can't be styled, isn't read in context by a screen
  // reader, and on iOS Safari can be suppressed outright; meanwhile this modal
  // already owns three structured status surfaces. `hostErr` is separate
  // because the host leg is non-fatal and its message has to sit beside a
  // partly-successful send rather than replacing it.
  const [sendErr, setSendErr] = useState<string | null>(null);
  const [hostErr, setHostErr] = useState<string | null>(null);
  const [paymentDone, setPaymentDone] = useState(false);

  // The draft follows the box until the press. `go()` clears it there and puts
  // it back only when no leg went out (./draft.ts); this effect stops saving
  // once `sentView` is set, and clears again on a paid leg (a RETRY or a
  // resend). `results` is sparse while legs settle, so each entry is checked
  // for presence.
  const paidSome = results.some((r) => !!r?.ok && r.sats > 0) || hostResults.some((r) => !!r?.ok && r.sats > 0);
  // ONE copy of the text at a time. When the key moves while the sheet is open
  // (a live show's props change with the song before the press), the copy
  // under the old key goes: else a later open of that item would offer text
  // the person has since sent.
  const lastDraftKey = useRef(draftKey);
  useEffect(() => {
    if (lastDraftKey.current !== draftKey) {
      clearBoostDraft(lastDraftKey.current);
      lastDraftKey.current = draftKey;
    }
    if (paidSome) {
      clearBoostDraft(draftKey);
      return;
    }
    if (sentView) return;
    saveBoostDraft(draftKey, draftNpub, { msg, mentions, gifPick });
  }, [draftKey, draftNpub, msg, mentions, gifPick, sentView, paidSome]);
  // The boost as sent — see SentBoost. A ref, not state: nothing renders from
  // it, and the retry mutates its results in place between awaits.
  const sentRef = useRef<SentBoost | null>(null);
  // Whether THIS modal is still mounted. A boost's work outlives its modal —
  // the note keeps posting after × — and the parent's `onClose` is shared
  // state (`setBoostFor(null)`), so a deferred close from a modal the user
  // already closed would shut the NEXT one, mid-payment. Reset on mount, so a
  // StrictMode remount in dev does not leave it set.
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const closeIfOpen = () => { if (mountedRef.current) onClose(); };

  // The `?` legs: ask the wallet about each by its payment hash, and RETRY only
  // what it says failed, under that same hash. → ./use-unconfirmed-legs
  const legChecks = useUnconfirmedLegs({
    legs: () => {
      const sent = sentRef.current;
      if (!sent) return [];
      return [
        ...Array.from(sent.collected, (result, i) => ({ key: `p:${i}` as LegKey, result })),
        ...Array.from(sent.hostCollected, (result, i) => ({ key: `h:${i}` as LegKey, result })),
      ].filter((l): l is { key: LegKey; result: BoostResult } => !!l.result);
    },
    busy: () => runningRef.current,
    write: writeCheckedLeg,
  });

  // A leg the wallet answered for after the boost finished: a `paid` check, or
  // a resend. Written into the boost as sent, like a "Retry N failed" leg; a leg
  // that is now paid logs the boost (or updates the log) and posts the note if
  // nothing had posted it yet. The panel stays open: the user is looking at it.
  function writeCheckedLeg(key: LegKey, next: BoostResult, how: 'check' | 'resend') {
    const sent = sentRef.current;
    if (!sent) return;
    const host = key.startsWith('h:');
    const i = Number(key.slice(2));
    if (host) {
      sent.hostCollected = sent.hostCollected.map((old, k) => (k === i ? next : old));
      setHostResults(sent.hostCollected);
    } else {
      sent.collected = sent.collected.map((old, k) => (k === i ? next : old));
      setResults(sent.collected);
    }
    // A check can turn the last `?` into a definite failure (the text is
    // offered again) and a resend can pay (it goes).
    settleDraft(sent);
    if (!next.ok) return;
    // The note may still be to come, and the check `go()` started may be minutes
    // old — as in `retryFailed`.
    if (!sent.logged && sent.maySignAsSelf) sent.signerCheck = checkSignerLink();
    void finishBoost(sent, { celebrate: how === 'resend' || !sent.celebrated, rail: 'nwc', stayOpen: true });
  }

  // Share picker + the `anonymous` flag derived from it. Shared with
  // <BoostAllModal> via the hook rather than restated here — see
  // ./use-share-picker for why one definition of `anonymous` matters.
  const {
    shareNostr,
    setShareNostr: handleShareNostrChange,
    shareAs,
    setShareAs: handleShareAsChange,
    anonymous,
  } = useSharePicker(identity);
  const [pubState, setPubState] = useState<PublishState>({ kind: 'idle' });

  // Portal to <body> so the overlay escapes the layout's `relative z-0` content
  // wrapper — otherwise, when this modal is opened from the episode list / detail
  // view (inside that wrapper), the mini-player (body-level, z-30) paints over
  // its footer. Opening from the player already worked because the player shares
  // the body-level context; portaling makes every entry point behave the same.

  // Keep rail in sync if a wallet connects/disconnects while the modal is open.
  // This covers WebLN as well as NWC and Spark — it used to watch only the
  // first two, so enabling a WebLN extension mid-modal never re-rendered
  // <RailPicker> and the rail the user had just enabled stayed unofferable.
  useWalletChange(() => setRail((cur) => railAfterWalletChange(cur, availableRails(), pickRail())));

  const relays = useMemo(() => resolvePublishRelays(identity), [identity]);

  // `anonymous` comes from useSharePicker above. The NAME stays here because it
  // needs this modal's own "From" input state; DEFAULT_SENDER_NAME substitutes
  // rather than omits, so an anonymous boost presents consistently instead of
  // rendering blank in one aggregator and "Unknown" in the next. Same
  // substitution when a named user just leaves "From" empty. Computed at
  // component scope (not inside go()) because <SenderName> renders off it.
  const senderName = resolveSenderName(name, anonymous);

  // The NOTE's words, which are not always the boostagram's. A song played from
  // a playlist BMB hosts on the production Buddy origin is shared in Buddy's
  // words on either deploy — links, picture, `client` tag, default sender name,
  // and Buddy's key when the site signs (`noteBrandFor`, lib/brand.ts); a test
  // store's playlist (beta) keeps this deploy's. The boostagram above and below
  // never changes: its `app_name` and `sender_name` name the deploy that paid.
  const ctx = useMemo(
    () => playlistBoostContext(podcast, episode, COMMUNITY_FEED_PREFIX),
    [podcast, episode],
  );
  const noteBrand = noteBrandFor(ctx.hosted, COMMUNITY_FEED_ORIGIN);

  // Where a recipient can boost this user back, resolved from their profile's
  // lightning address. Empty until it resolves, and never gated on — see the
  // hook. The anonymity check is applied at the wire site below, beside
  // `sender_id`, rather than in here: keeping every identity decision on
  // adjacent lines is what stops the fourth one being forgotten.
  const replyFields = useReplyAddress(identity);

  useEffect(() => {
    // pickRail() honors the stored rail pref when that rail is still
    // connected/enabled, else falls back to NWC > Spark > WebLN priority.
    setRail(pickRail());
    setName((current) => {
      if (current) return current;                              // preserve typing
      const stored = storage.senderName.get(identity?.npub);
      if (stored) return stored;                                // saved override
      return identity?.profile?.display_name
          || identity?.profile?.name
          || '';
    });
  // npub is a dep so switching accounts re-resolves the "From" name against
  // the new identity's own per-npub value. The `if (cur) return cur` guard
  // above still wins for a switch that happens with the modal already open —
  // it exists to protect in-progress typing — but the field is visible and
  // editable, and the case that mattered (opening the modal fresh under a new
  // identity and finding the previous one's real name) is what this fixes.
  }, [identity?.npub, identity?.profile?.display_name, identity?.profile?.name]);

  const isShowBoost = !episode;

  // A live show's on-air block, read from the watcher HERE — never trusted to
  // arrive through `episode.value`. `live-value.ts` swaps the block into the
  // store's `current.episode`, and only <Player> hands this modal that object:
  // <EpisodeDetailView> and the list rows hand it their own copy of the
  // episode, which still carries the show's block. So the modal named the
  // track ("● LIVE paying Cringe · 7 recipients") while the rows under it, and
  // the legs, were the show's three. Subscribed, not snapshotted, so the rows
  // follow the target the same way the "● LIVE" row above them does; `go()`
  // pays and labels from this same rendered value. Until Send: from the press
  // on, the rows show the block the legs went to (`sentView`).
  const liveNow = useLiveTarget(episode?.guid);
  const liveTarget = sentView ? sentView.liveTarget : liveNow;
  const liveSplit = liveTarget && hasValueRecipients(liveTarget.split?.value)
    ? liveTarget.split!
    : null;

  // The SHOW's block — `payableValue`, not `episode?.value ?? podcast.value`.
  // A playlist row's parent is not the container, so the container's block must
  // never stand in for it; see lib/util.ts. Every surface that opens this modal
  // gates on the same call, so it opens with somebody named. It can lose them while
  // it is open: a live show with no block of its own, between two songs.
  //
  // On air it is the block the watcher KEPT (`LiveTarget.hostValue`), never
  // `episode.value`: from <Player> that field already holds the track's block,
  // so the show's share would be paid to the artist. Same source, and the same
  // podcast fallback, the streaming engine's HOST bucket uses. It can be null
  // there — a show with no block of its own — and then `splitTrackAndHost`
  // gives the track the whole boost, since nobody is left to take the rest.
  const hostValue = liveSplit
    ? liveTarget!.hostValue ?? payableValue({ ...episode!, value: undefined }, podcast) ?? null
    : payableValue(episode, podcast) ?? null;
  const hostRecipients = hostValue?.recipients ?? NO_RECIPIENTS;

  // A <podcast:valueTimeSplit> covering the position this modal opened at
  // redirects the boost to the track playing, exactly as a live show's block
  // does. Frozen at open and gated on the episode actually playing — see
  // useActiveSplit. Null on every other path, so an ordinary boost's wire bytes
  // and UI are unchanged. Ignored while a live block is on air: a live item has
  // no timeline, and the detail view passes a real position for one.
  const active = useActiveSplit(episode, positionSec, running || paymentDone);
  const redirect = !liveSplit && active.state === 'ready' ? active.split : null;

  // The track this boost pays, from either source. A live block redirects
  // EXACTLY as a window does: `remotePercentage` of the boost to the block,
  // the rest to the show's own block — the value block's own terms, and the
  // same division the streaming engine's `allocationAt` makes for the same
  // block, so a boost and a stream cannot pay one live track two ways. It used
  // to hand the block the whole boost, whatever percentage it declared.
  const trackSplit = redirect ?? liveSplit;

  // The block the primary preview and the primary leg use: the artist's when
  // redirected or on air, the show's otherwise.
  const primaryValue = trackSplit?.value ?? hostValue ?? NOBODY;

  // Both legs, resolved once: the sats, the payees each one reaches, and who it
  // does not. `redirectLegs` (lib/util.ts) is `splitTrackAndHost` composed with
  // `payableLeg`. It lives there rather than here for two reasons — it is the
  // same composition <BoostAllModal> runs, and two copies of it is how the same
  // feed comes to be paid two different ways depending on which button was
  // pressed; and `lib/util.ts` loads under --experimental-strip-types, so
  // `check:vts` pins the shipping composition instead of a copy.
  //
  // `payableLeg`, never a bare `splitSats`, on BOTH legs. A redirect makes the
  // track leg floor(sats × remotePercentage / 100), and `remotePercentage` is
  // authored by the host's FEED — so the 100-sat minimum on what the user TYPES
  // says nothing about whether this leg reaches every payee. A 2% window turns a
  // gated 100-sat boost into 2 sats over a four-payee artist block; `splitSats`
  // honestly leaves two of them at 0 and `payOne` short-circuits `sats <= 0` to
  // ok:true WITHOUT contacting anyone — a ✓ and a StoredBoost for a payment
  // nobody received, on the LARGER of the two legs.
  //
  // Unredirected it still applies, and it is NOT a no-op there: a block that
  // lists a `split="0"` recipient has a payee no amount ever reaches, and the
  // 0-sat leg it would be paid reports as ✓ the same way.
  const { primaryLeg, hostLeg } = useMemo(() => {
    if (!trackSplit) {
      return { primaryLeg: payableLeg(sats, primaryValue.recipients), hostLeg: null };
    }
    const { track, host } = redirectLegs({
      totalSats: sats,
      remotePercentage: trackSplit.remotePercentage,
      trackRecipients: primaryValue.recipients,
      hostRecipients,
    });
    return { primaryLeg: track, hostLeg: host };
  }, [trackSplit, sats, primaryValue.recipients, hostRecipients]);

  const primarySats = primaryLeg.sats;
  const hostSats = hostLeg?.sats ?? 0;
  // `payable`, never `hostSats > 0`. They differ on a block whose every payee
  // is listed at zero weight, where there are sats and nobody to receive them.
  const showsHostLeg = !!hostLeg?.payable;

  // ONE object drives the preview and the send — re-deriving the trimmed set at
  // send time would let the rows the user approved differ from the legs that go
  // out. `recipients` is EMPTY when the leg is unpayable, so a caller that
  // forgets the `payable` gate sends nothing rather than a group of false ✓.
  const value = useMemo(
    () => ({ ...primaryValue, recipients: primaryLeg.recipients }),
    [primaryValue, primaryLeg.recipients],
  );
  const splits = primaryLeg.splits;
  // Nothing to pay on either leg. The button has to say so: `sats` is at or
  // above the minimum, so every other gate reads as ready.
  const nothingPayable = !primaryLeg.payable && !showsHostLeg;

  // MAY this boost publish something signed by the USER's key outside the
  // note — today, a live stream's kind:1311 chat line? Two separate questions,
  // and testing only the first is the privacy inversion `streamingMayPublish()`
  // exists to name. "Anonymous" (shareAs === 'site') must not. Neither may
  // "Don't post": that writes `shareNostr = false` and leaves `shareAs` alone,
  // so a gate written as `!anonymous` would publish a signed, timestamped record
  // naming the user who had just chosen to publish less.
  const maySignAsSelf = !!identity && shareNostr && shareAs === 'self';


  // A window covers this second but we don't yet know whose block it points at.
  // Blocking the button is the point: the window is known synchronously and the
  // target is not, so a tap landing here would pay the show while the modal was
  // a moment away from promising the artist.
  const resolvingSplit = !liveSplit && active.state === 'loading';
  // Nobody is named. Not while the payee is being read: that has its own words.
  const nobody = !primaryValue.recipients.length && !resolvingSplit;
  // SEND is disarmed for PAY_ARM_MS after the sheet first paints. With a
  // saved default and a wallet, SEND is live the moment the sheet opens, and on
  // a phone it can sit exactly where the BOOST that opened it was (a track
  // row's, the fullscreen player's): the next tap of the same finger paid
  // (Chad, iPhone, 2026-12-16). Checked twice — `disabled` on the button and
  // `allows(event)` in `go()` — see lib/use-pay-arm.ts. The time counts from
  // when the payee is KNOWN, and again when it changes: a late correction can
  // do that under a finger that is on its way to SEND (`useActiveSplit`).
  const payee = useMemo(() => windowsKey(trackSplit ? [trackSplit] : []), [trackSplit]);
  const sendArm = usePayArm(PAY_ARM_MS, !resolvingSplit && !nobody && !covered, payee);
  // The heading scrolls away with the sheet, so another payee is said beside SEND too. Not for
  // a live show, whose songs change by themselves.
  const payeeName = trackSplit ? splitTargetLabel(trackSplit) : podcast.title;
  const firstPayee = useRef<string | null>(null);
  if (!resolvingSplit && firstPayee.current === null) firstPayee.current = payeeName;
  const songsChanged = !episode?.liveStatus && !liveTarget && !running && !paymentDone && !resolvingSplit && firstPayee.current !== payeeName;

  // WHO this boost pays, for the header — display only, from the same
  // `trackSplit`, `primaryLeg` and `hostLeg` the legs go out with (./boost-target).
  // A block is NAMED as a track only on evidence: a remote item guid, or a live
  // block typed `music`; and on air, only one the boost note itself would name
  // (`liveNoteSplit`, which drops host segments and the show's own block).
  const trackArtist = useTrackArtist(trackSplit, liveTarget);
  // What the header SAYS about the shares. A live block can hold the show's payees beside the
  // song's (`boostShares`), and then its one leg pays both: the show's sats are read off that leg.
  const mixes = !!liveSplit && (liveTarget!.signal === 'live-value' || liveTarget!.signal === 'value');
  const shares = trackSplit
    ? boostShares({ remotePercentage: trackSplit.remotePercentage, block: primaryValue.recipients, host: hostRecipients, mixes })
    : null;
  const sharers = primaryValue.recipients.filter((r) => payeeWeight(r) > 0 && !shares?.hostInside.includes(r)).length;
  const insideSats = primaryLeg.recipients.reduce((n, r, i) => (shares?.hostInside.includes(r) ? n + primaryLeg.splits[i] : n), 0);
  const blockType = liveSplit ? liveTarget?.blockType : undefined;
  const named = !!trackSplit
    && (!!trackSplit.remoteItem?.itemGuid || blockType === 'music')
    && (!liveSplit || !!liveNoteSplit(liveTarget, episode?.guid, podcast.podcastGuid));
  const target: BoostTargetInfo | null = trackSplit && shares && shares.trackPct !== 0 && (shares.trackPct !== null || sharers > 0)
    ? {
        split: trackSplit,
        label: splitTargetLabel(trackSplit),
        noun: targetNoun(trackSplit, named, blockType),
        live: !!liveSplit,
        artist: trackArtist,
        artistPending: !trackArtist && !!trackSplit.remoteItem?.feedGuid && !!trackSplit.remoteItem?.itemGuid,
        trackPct: shares.trackPct,
        payees: payeeLine(primaryValue.recipients, shares.hostInside),
        sharers,
        trackSats: sats > 0 && primaryLeg.payable ? primarySats - insideSats : null,
        hostSats: sats > 0 && (showsHostLeg || insideSats > 0) ? hostSats + insideSats : null,
        follows: !!liveSplit && !sentView,
      }
    : null;

  // Legs the Retry button may pay again. Read off the rendered results, which
  // mirror `sentRef.current` after every settle; `retryableLegs` is the one
  // rule, and `retryFailed` asks it again against the ref before it pays.
  const retryCount = paymentDone
    ? retryableLegs(results).length + retryableLegs(hostResults).length
    : 0;

  // The line at the top once the payments are done: who was not paid. Read off
  // the results, so a retry or the wallet's late answer changes it.
  const outcome = useMemo(
    () => (paymentDone && sentView ? sentOutcome(sentView, results, hostResults) : null),
    [paymentDone, sentView, results, hostResults],
  );

  // Persist the boost to the local sent-boost log. Every field comes from the
  // SNAPSHOT, not the render: a retry can run after the user has edited the
  // amount or the message, and the log must describe the boost that was sent.
  function logStoredBoost(sent: SentBoost, legs: StoredBoost['legs']) {
    const stored: StoredBoost = {
      uuid: sent.boostagram.uuid!,
      ts: Date.now(),
      podcastTitle: podcast.title,
      podcastId: podcast.id,
      podcastGuid: podcast.podcastGuid,
      podcastImage: episode?.image ?? podcast.image,
      episodeTitle: episode?.title,
      episodeGuid: episode?.guid,
      sats: sent.sats,
      message: sent.msg || undefined,
      senderName: sent.senderName,
      legs,
    };
    storage.boosts.add(identity?.npub, stored);
    bumpBoosts();
  }

  // Publish the kind:1 "I boosted" note when opted in, patching the stored boost
  // with the note id. Signed by the user's own key when they're signed in AND
  // picked "Post to my Nostr feed"; otherwise by the site's Nostr identity
  // server-side (publishBoostNoteViaSite) — the signed-out path and the
  // signed-in "Post via boostmebitch.com" choice. The share choice and the
  // mentions are the SNAPSHOT's, for the reason logStoredBoost gives.
  //
  // Returns whether the note went out as asked (or was never wanted), so
  // `finishBoost` can keep the modal open over a failure — or over a note a
  // one-time key posted in the site's place: the modal closing 1.5 s after the
  // payment is how a lost note used to go unseen.
  async function maybePublishNote(
    sent: SentBoost,
    results: BoostResult[],
    // The track the boost paid, with the legs that paid it — see
    // PublishArgs.track. The note names it only if one of those legs settled.
    track?: { split: ValueTimeSplit; results: BoostResult[] },
    // A playlist row's artist, already raced against its cap — carried by
    // RETRY NOTE so a retry names the same artist without asking again.
    itemArtist?: string,
    // A summary receipt an earlier attempt at THIS note already published.
    // RETRY NOTE quotes it rather than minting a second: two receipts for one
    // boost would count its sats twice wherever receipts are summed.
    minted: QuotedZapReceipt | null = null,
    // The rail the boost paid on; a site-signed note's stamp goes out on
    // it too. RETRY NOTE passes the same one.
    rail?: Rail,
  ): Promise<boolean> {
    if (!sent.shareNostr) return true;
    const { boostagram, mentions } = sent;
    const self = !!identity && sent.shareAs === 'self';
    setPubState({ kind: 'publishing' });
    // The one receipt the note quotes — see PublishArgs.summaryReceipt. Both
    // paths carry it: a self-signed note's request was signed by the user, a
    // site-published note's by the site, so neither names anyone it shouldn't.
    let summaryReceipt = minted;
    // Reads `summaryReceipt` when PRESSED, not now, so a receipt minted below
    // is the one a retry quotes. A fresh signer check each press: the one this
    // attempt used is the one that failed. Once per failure — a second tap
    // landing before the re-render would sign and publish the note twice.
    let pressed = false;
    const retry = () => {
      if (pressed) return;
      pressed = true;
      if (self) sent.signerCheck = checkSignerLink();
      void maybePublishNote(sent, results, track, itemArtist, summaryReceipt, rail);
    };

    // ASK BEFORE SIGNING. On a link that cannot answer, both signatures below
    // would each wait out the bunker's 30 s bound and a ping before failing,
    // and the failure would say only "timed out". A check that says no skips
    // them and names the reason; RETRY NOTE checks again.
    if (self) {
      const check = await (sent.signerCheck ??= checkSignerLink());
      if (check.kind !== 'ok') {
        setPubState({ kind: 'error', message: signerCheckMessage(check), retry: check.kind === 'ended' ? undefined : retry });
        return false;
      }
    }

    // The sats that actually settled — both groups, ok legs only. Never the
    // typed amount: the note's `amount` tag carries intent (invariant 7), and
    // the receipt is the record that tells the truth when a leg failed.
    // Asked NOW, not at the tap: after a retry the receipt is signed now, by
    // whatever signer is present now. Never throws; null quotes nothing.
    // Written as the note's own signer rule, in the words `check:zapreceipt`
    // scans for.
    const { shareAs } = sent;
    // The user's two signatures (the receipt's kind:9734, then the note) can
    // each be walked away from: STOP WAITING appears after NOTE_SIGNER_WAIT_MS
    // of silence and stops the wait. Nothing is posted, a late signature is
    // dropped (`signAndPublish`'s `signal`), and RETRY NOTE posts it later.
    const stopper = new AbortController();
    // STOP WAITING ENDS THE BUNKER'S RE-ISSUES TOO. The abort alone only drops
    // the answer here: `withApprovalWait` (lib/nostr/bunker.ts) kept sending the
    // same request to a signer that answers "not yet" for up to 90 s, a fresh
    // prompt each time, after the user had pressed stop. The approval notice's
    // own Stop waiting already cancels it; this button now does the same.
    const stopWaiting = () => {
      stopper.abort();
      cancelBunkerApprovalWait();
    };
    let slow: ReturnType<typeof setTimeout> | undefined;
    const awaitingSigner = () => {
      clearTimeout(slow);
      slow = setTimeout(() => setPubState({ kind: 'publishing', stop: stopWaiting }), NOTE_SIGNER_WAIT_MS);
    };
    const signerAnswered = () => {
      clearTimeout(slow);
      setPubState({ kind: 'publishing' });
    };
    if (self && !summaryReceipt) awaitingSigner();
    summaryReceipt ??= await mintSummaryReceipt({
      paidSats: results.filter((r) => r?.ok).reduce((sum, r) => sum + r.sats, 0),
      refs: sent.hostRefs,
      relays,
      as: identity && shareAs === 'self' && activeNostr() ? 'self' : 'site',
      // The note's deploy mints the receipt the note quotes.
      brand: sent.noteBrand,
      signal: stopper.signal,
      onSigned: signerAnswered,
    });
    clearTimeout(slow);
    // The site signs only with a paid stamp (lib/site-stamp.ts), paid on
    // the rail the boost used. `sent.siteNote` carries the template, the paid
    // stamp and the signed event, so RETRY NOTE never pays a second stamp. Any
    // failure posts the same note from a one-time key and says why.
    //
    // The note's brand and sender name ride beside the boostagram, never in
    // it: the boostagram is what the legs carried. A note in Buddy's words asks
    // the Buddy deploy for its stamp and its signature (publishBoostNoteViaSite).
    const noteWords = { brand: sent.noteBrand, senderName: sent.noteSenderName };
    const publishViaSite = async () => {
      const r = await publishBoostNoteViaSite(
        { podcast, episode, boostagram, results, mentions, summaryReceipt: summaryReceipt ?? undefined, track, itemArtist, ...noteWords },
        {
          // No rail means nothing to pay with: the ladder signs one-time.
          payStamp: (bolt11, sats) => (rail ? payStampInvoice(rail, bolt11, sats, sent.payer) : Promise.reject(new Error('no wallet'))),
          state: sent.siteNote,
          onStamp: (sats) => setPubState({ kind: 'publishing', step: 'stamp', sats }),
        },
      );
      return {
        note: r.note,
        notice: r.signer === 'one-time' && r.why
          ? `Posted from a one-time key, not ${sent.noteBrand.displayName}: ${STAMP_FAILURE_TEXT[r.why]}.`
          : undefined,
      };
    };
    try {
      // Stopped while the receipt waited: ask for nothing more. The note's own
      // signature would otherwise go out with a signal already fired — a prompt
      // on the signer for a note that is then dropped.
      if (stopper.signal.aborted) throw new SignStoppedError();
      const receipt = summaryReceipt ?? undefined;
      if (self) awaitingSigner();
      // Mentions are passed on BOTH paths on purpose. noteMentionTags decides
      // what each may do with them — the body always, the `p` tags only when
      // the user's own key signs — and that decision belongs there, not in a
      // caller that would have to remember it at every site.
      const { note, notice } = self
        ? {
            note: await publishBoostNote(
              { podcast, episode, boostagram, results, author: identity, mentions, summaryReceipt: receipt, track, itemArtist, ...noteWords },
              { signal: stopper.signal, onSigned: signerAnswered },
            ),
            notice: undefined,
          }
        : await publishViaSite();
      setPubState({ kind: 'done', note, notice });
      storage.boosts.update(identity?.npub, boostagram.uuid!, { noteId: note.id });
      bumpBoosts();
      // A note from a one-time key keeps the modal open, so the reason the
      // site's name is not on it stays on screen.
      return !notice;
    } catch (e) {
      setPubState({ kind: 'error', message: getErrorMessage(e, 'publish failed'), retry });
      return false;
    } finally {
      clearTimeout(slow);
    }
  }

  // ── The show's share of a redirected boost ──────────────────────────────
  // Started by `go()` once every track leg has started (`onAllStarted`).
  async function sendHostShare(sent: SentBoost, rail: Rail): Promise<void> {
    // A separate send because it's a different value block: a valueTimeSplit
    // redirects `remotePercentage` of the show's value to the track and leaves
    // the rest with the show, so the two can't be merged into one block without
    // rescaling both sets of weights and breaking splitSats' one-sat floor.
    // Its legs start one at a time, after the last track leg has started.
    //
    // Non-fatal, and it must stay that way: the artist's legs have already gone
    // out by the time this runs, so throwing here would report a boost that
    // partly succeeded as a total failure and talk the user into paying twice.
    if (sent.hostValue && sent.hostBoostagram) {
      try {
        sent.hostCollected = await sendBoost({
          value: sent.hostValue,
          totalSats: hostLeg!.sats,
          boostagram: sent.hostBoostagram,
          feedGuid: sent.hostRefs.podcastGuid,
          boostLink: sent.boostLink,
          rail,
          payer: sent.payer,
          onProgress: (res, index) =>
            setHostResults((prev) => {
              const next = prev.slice();
              next[index] = res;
              return next;
            }),
          moveOnAfterMs: SLOW_LEG_MS,
          // A CANCEL during the track legs reaches here too: every show leg
          // comes back `stopped`, before the capability probe.
          shouldStop,
        });
        setHostResults(sent.hostCollected);
      } catch (e) {
        // Non-fatal, per the note above — but NOT silent. CLAUDE.md: "A guard
        // that silently withholds must say so." With the artist's leg already
        // paid and this one thrown, hostResults stays all holes, <LightningStatus>
        // simply counts fewer settled legs, and nothing on screen said the
        // show's share never went out. The modal already gets this right for the
        // adjacent case (<DroppedPayees>); this is the same sentence for the
        // thrown one.
        setHostErr(getErrorMessage(e, "the show's share could not be sent"));
      }
    }
  }

  async function go(press?: { timeStamp?: number }) {
    // A tap made before SEND armed — a double tap, or the second tap of the
    // finger that opened the sheet — pays nothing, even if it is dispatched
    // after the button re-enabled (lib/use-pay-arm.ts).
    if (!sendArm.allows(press)) return;
    if (!rail) return;
    // Unlock the success sound NOW, inside the tap — the actual play() fires
    // after the async payment, past the gesture's activation window on mobile.
    // The muted unlock claims an audio session too, so it takes the same live
    // isPlaying reading as the ping (see primeBoostSound).
    primeBoostSound({ appIsPlaying: useApp.getState().isPlaying });
    // Clear last attempt's errors — a stale message beside a fresh send reads
    // as this send having failed.
    setSendErr(null);
    setHostErr(null);
    stopRef.current = false;
    setStopping(false);
    // Saved even for an anonymous boost — it's the user's own device-local
    // "From" default, and withholding it from the wire is what anonymity means
    // here, not forgetting what they typed.
    if (name) boostWrites(!shareNostr, () => storage.senderName.set(identity?.npub, name));

    // The words and the GIF as ONE string: the boostagram's `message`, the LNURL
    // comment, the note body, the live chat line and the local log all read it.
    const boostMsg = withGif(msg, gifUrl);

    // The live target is the RENDERED one (`useLiveTarget` above), not a fresh
    // snapshot: the legs pay `value`, which was built from it, so the
    // boostagram's remote guids and the note's track line must name the same
    // block the rows on screen — and the legs — are paying.
    // The track the note may name: the frozen window on a recorded episode,
    // the on-air block on a live one. Its artist is looked up now, while the
    // wallet pays, and only when there will be a note to put it in.
    const noteSplit = redirect ?? liveNoteSplit(liveTarget, episode?.guid, podcast.podcastGuid);
    const noteArtist = shareNostr && noteSplit
      ? noteTrackArtist(noteSplit, liveTarget).catch(() => undefined)
      : Promise.resolve(undefined);
    // A playlist row names a feed the playlist is not: the sentence says who
    // made the track, which only that feed's record knows. Music rows only —
    // a `podcastL` row's author is a host, and the sentence never prints one.
    const ownFeed = itemFeedGuid(podcast, episode);
    const itemArtist = shareNostr && ownFeed && episode?.guid && playsAsTracks(podcast)
      ? fetchRemoteItemParent(ownFeed, episode.guid).then((p) => p?.artist).catch(() => undefined)
      : Promise.resolve(undefined);

    const boostagram: Boostagram = {
      app_name: BRAND.wireName,
      app_version: '0.1.0',
      podcast: podcast.title,
      feedID: boostFeedId(podcast, episode),
      url: boostagramFeedUrl(podcast, COMMUNITY_FEED_PREFIX),
      ts: episode ? Math.floor(positionSec) : 0,
      value_msat_total: sats * 1000,
      message: boostMsg || undefined,
      sender_name: senderName,
      sender_id: anonymous ? undefined : identity?.pubkey,
      // Same gate, and it is not optional: a lightning address resolves to the
      // person who owns it just as surely as a pubkey does, so an "anonymous"
      // boost that carried a reply address would break the promise on screen
      // by a third route. Spread rather than assigned so an unresolved lookup
      // adds no keys at all.
      ...(anonymous ? {} : replyFields),
      action: 'boost',
      uuid: randomId(),
      remote_feed_guid: podcast.podcastGuid,
      ...(episode && {
        episode: episode.title,
        itemID: boostItemId(episode),
        episode_guid: episode.guid,
        remote_item_guid: episode.guid,
      }),
      // A live show redirects payment to whoever is on stage. The primary
      // fields stay the SHOW — the broadcast the listener chose — while the
      // remote guids name the track, so the artist sees real context and the
      // host can correlate. Same shape as a valueTimeSplit leg.
      ...liveBoostFields(liveTarget, episode?.guid),
      // The pre-recorded equivalent, and the same shape for the same reason:
      // primary fields describe the episode the listener is playing, remote_*
      // names the track that earned the payment. Spread last so it wins over
      // the episode branch's `remote_item_guid` — a boost inside a split window
      // is a payment for the TRACK, and the artist's aggregator reads these two
      // fields to say which one. Both legs carry them, so the host's Helipad
      // can tie their 3% back to the song that triggered it.
      // A `<podcast:medium>musicL` PLAYLIST is the third shape of the same
      // thing, and it needs no window or socket to reach it: the item simply
      // lives in a different feed from the container. `remote_feed_guid` above
      // took `podcast.podcastGuid`, which on a playlist names the curated list
      // rather than the album that earned the payment — so the artist's
      // aggregator is handed a feed their track is not in, and the host cannot
      // correlate. The episode's own guid is the album's; on every ordinary
      // feed the two are equal, so this spread changes nothing there.
      ...(episode?.podcastGuid && episode.podcastGuid !== podcast.podcastGuid
        ? { remote_feed_guid: episode.podcastGuid, remote_item_guid: episode.guid }
        : {}),
      ...(boostedFeedGuid(redirect) ? { remote_feed_guid: boostedFeedGuid(redirect) } : {}),
      ...(redirect?.remoteItem?.itemGuid ? { remote_item_guid: redirect.remoteItem.itemGuid } : {}),
      // The choice at this press. RETRY sends this same record, whatever the picker says by then.
      nostr: shareNostr,
    };

    // A Nostr live stream pays like every other boost: sendBoost below, by
    // keysend (TLV 7629169) or LNURL (BoostBox descriptor). It was a NIP-57 zap
    // to the host whenever the host's address supported one; payments do not
    // zap any more (docs/money-boosts.md, "The zap rail").
    const liveStreamId = isLiveStreamId(episode?.guid) ? episode!.guid! : null;

    // The show and item the summary receipt names, as NIP-73 `k`/`i` pairs —
    // see lib/nostr/zap-request.ts. A live stream's `episode.guid` is a Nostr
    // stream id, not an item guid, so it names only the show there. The URL
    // hints are this site's restorable deep links.
    const showGuid = episode?.podcastGuid ?? podcast.podcastGuid;
    const itemGuid = liveStreamId ? undefined : episode?.guid;

    // Everything a RETRY needs to finish this boost exactly as pressed: the
    // blocks and boostagrams the legs went out with, and every choice the
    // finish reads. Taken once, here — a retry must never re-derive a leg from
    // the render, where an edited amount would re-split it.
    const sent: SentBoost = {
      boostagram,
      sats,
      msg: boostMsg,
      senderName,
      noteBrand,
      noteSenderName: resolveSenderName(name, anonymous, noteBrand),
      shareNostr,
      shareAs,
      mentions,
      maySignAsSelf,
      liveStreamId,
      // The URL hints in the NOTE's brand: the receipt is signed by that
      // brand's deploy, so a Buddy receipt must not carry this origin's links.
      hostRefs: {
        podcastGuid: showGuid,
        episodeGuid: itemGuid,
        ...receiptRefUrls(noteBrand, showGuid, itemGuid),
      },
      boostLink: boostPageUrl(BRAND.origin, podcast, episode, boostagram.ts ?? 0),
      noteSplit,
      noteArtist,
      itemArtist,
      primaryValue: value,
      primaryLeg,
      hostLeg: showsHostLeg ? hostLeg : null,
      // The base object, typed total included: bLIP-10 defines
      // `value_msat_total` as the amount the listener entered, the same on
      // every leg of every split — so a redirect's track and show legs both
      // carry `sats`, never their own share. → docs/money-boosts.md
      primaryBoostagram: boostagram,
      // The trimmed block the preview rendered, NOT hostValue — sending the
      // full one would re-split inside sendBoost and could pay a recipient
      // zero, which reports as a ✓. Same object, so the rows the user
      // approved are exactly the legs that go out.
      hostValue: showsHostLeg ? { ...hostValue!, recipients: hostLeg!.recipients } : null,
      // Its own uuid — it's a distinct payment and a recipient aggregator
      // dedupes on that field — but the same remote_* guids as the track
      // leg, which is what lets the host see which song earned their share,
      // and the same typed `value_msat_total`.
      hostBoostagram: showsHostLeg
        ? { ...boostagram, uuid: randomId() }
        : null,
      payer: payerOf(rail),
      collected: [],
      hostCollected: [],
      logged: false,
      celebrated: false,
      // Started NOW, before the first leg, so a dead link's 10 s probe and its
      // reconnect run while the sats move rather than after them. No payment
      // rail touches the signer. One answer reaches the wallet: a session proven
      // dead ends here, and its wallet goes with it (`checkSignerLink`).
      signerCheck: maySignAsSelf ? checkSignerLink() : null,
      siteNote: {},
      draft: { key: draftKey, npub: draftNpub, value: { msg, mentions, gifPick } },
    };
    sentRef.current = sent;
    // The typed draft goes AT THE PRESS, here in the send path, not in a render
    // effect: HIDE unmounts the sheet while the legs are
    // still going out, and this function runs on after it. A draft left behind
    // came back beside an armed SEND on the next open, so one tap paid every
    // recipient again and posted a second note. `settleDraft` puts it back
    // only if nothing went out (./draft.ts).
    clearBoostDraft(sent.draft.key);
    // Before the first await, from the same render the legs were built from.
    setSentView({ episode, podcast, positionSec, liveTarget, sats, primaryLeg, hostLeg: showsHostLeg ? hostLeg : null });

    setRunning(true);
    // Pre-sized so an out-of-order leg can be written at its own index without
    // leaving a length gap — sendBoost pays biggest share first, so the first
    // leg to settle is rarely recipients[0].
    setResults(new Array(primaryLeg.recipients.length));
    setHostResults(showsHostLeg ? new Array(hostLeg!.recipients.length) : []);

    // `payable`, not `primarySats > 0`. A redirect with remotePercentage="0"
    // leaves this leg 0 sats, and `payableSplit`'s no-one-can-be-paid arm hands
    // back EVERY artist with an all-zero split — so sending it would put a ✓ and
    // a StoredBoost leg against each of them for a payment nobody attempted,
    // while the show's leg below takes the whole 100. The feed authors that
    // percentage; the user never sees it.
    // The show's share starts once every track leg has STARTED — not once they
    // have all settled — so a slow track leg does not hold it either.
    let hostRun: Promise<void> | null = null;
    const startHost = () => {
      if (!hostRun) hostRun = sendHostShare(sent, rail);
    };
    if (primaryLeg.payable) {
      try {
        sent.collected = await sendBoost({
          value: sent.primaryValue,
          // The artist's share when a valueTimeSplit is in force, the whole
          // boost otherwise. `primaryValue` is the track's block in the first
          // case, so this pairing is the one thing that must stay together.
          totalSats: primaryLeg.sats,
          boostagram: sent.primaryBoostagram,
          // The show the listener played, for an LNURL leg's BoostBox record —
          // `showGuid` below, never the track the boostagram's remote_* names.
          feedGuid: sent.hostRefs.podcastGuid,
          boostLink: sent.boostLink,
          rail,
          payer: sent.payer,
          // By index, never appended: legs settle biggest-share-first, so append
          // order is not recipient order and every ✓/✗ would land on the wrong
          // row. `.slice()` preserves the holes and hands React a fresh ref.
          onProgress: (res, index) =>
            setResults((prev) => {
              const next = prev.slice();
              next[index] = res;
              return next;
            }),
          // A leg with no answer after SLOW_LEG_MS waits in the background while
          // the next one starts (NWC only — `sendBoost` ignores it elsewhere).
          // Chad, 2026-11-18: one leg the wallet answered late held the rest.
          moveOnAfterMs: SLOW_LEG_MS,
          onAllStarted: startHost,
          shouldStop,
        });
        setResults(sent.collected);
      } catch (e) {
        setSendErr(getErrorMessage(e, 'boost failed'));
        // `sendBoost` throws before its first leg, so the show's share has not
        // started either — unless a leg threw after every leg had started.
        if (!hostRun) {
          setRunning(false);
          // Nothing was sent, so there is nothing to hold: the next press
          // follows the props and the on-air block again (#551).
          setSentView(null);
          settleDraft(sent);
          return;
        }
      }
    }
    startHost();
    await hostRun;
    settleDraft(sent);

    setPaymentDone(true);
    setRunning(false);
    const finished = finishBoost(sent, { celebrate: paidAny(sent.collected) || paidAny(sent.hostCollected), rail });
    legChecks.checkAll();
    await finished;
  }

  /** True, with a line on screen, when the account that made this boost is not here any more. A
   *  signed-out boost has none, so a sign-in to connect a wallet does not stop its RETRY. The line gives
   *  no advice to boost again: a new boost pays everyone a second time. */
  function madeByAnother(sent: SentBoost): boolean {
    if (!sent.draft.npub || sent.draft.npub === draftNpub) return false;
    setSendErr('Only the account that made this boost can send the rest.');
    return true;
  }

  // Pay again ONLY the legs `retryableLegs` proves sent nothing — never the
  // whole boost. A second press of BOOST after a partial failure pays every
  // recipient that already received their share a second time; this is the
  // way to finish the boost without that.
  //
  // Each leg is re-sent ALONE, for the amount it was allocated, under the SAME
  // boostagram (and uuid) it first went out with. Alone, because `sendBoost`
  // re-splits whatever block it is handed: a block of the failed legs only
  // would share the boost among them. The same uuid, because this is the same
  // boost — the first attempt never reached the recipient, and an aggregator
  // dedupes on that field. Sequential, biggest share first, like every leg.
  //
  // The rail is the CURRENT one: a relay that cannot be reached is exactly the
  // case where picking another wallet is the fix, and a leg that sent nothing
  // is safe to pay from any of them. Of the same ACCOUNT, that is.
  async function retryFailed() {
    const sent = sentRef.current;
    if (!sent || !rail || running) return;
    const primaryIdx = retryableLegs(sent.collected);
    const hostIdx = sent.hostValue ? retryableLegs(sent.hostCollected) : [];
    if (primaryIdx.length === 0 && hostIdx.length === 0) return;
    if (madeByAnother(sent)) return;
    sent.payer = payerOf(rail);
    primeBoostSound({ appIsPlaying: useApp.getState().isPlaying });
    // A retry sends the same text: the draft goes at this press too, as in
    // `go()`, because HIDE shows again and unmounts the sheet mid-retry.
    clearBoostDraft(sent.draft.key);
    setSendErr(null);
    // Nothing paid the first time, so the note is still to come — and the check
    // `go()` started may be minutes old. A fresh one, for the same reason as
    // there: it runs while these legs pay.
    if (!sent.logged && sent.maySignAsSelf) sent.signerCheck = checkSignerLink();
    stopRef.current = false;
    setStopping(false);
    setRunning(true);
    const retried: BoostResult[] = [];
    // Stop at the first leg whose wallet relay still cannot be reached. Every
    // leg after it would fail the same way, and each one is a separate
    // `sendBoost` — a capability probe and a payment, each a fresh dial against
    // the Cloudflare upgrade limit (see lib/v4v/nwc.ts). The legs not reached
    // keep their old result, so they are still offered next time.
    const relayDown = (r: BoostResult) => !r.ok && unreachableWalletRelay(r.error) !== null;
    const resend = async (prev: BoostResult, block: SentBoost['primaryValue'], boostagram: Boostagram) => {
      const [r] = await sendBoost({
        value: { ...block, recipients: [prev.recipient] },
        totalSats: prev.sats,
        boostagram,
        feedGuid: sent.hostRefs.podcastGuid,
        boostLink: sent.boostLink,
        rail,
        payer: sent.payer,
      });
      retried.push(r);
      return r;
    };
    try {
      // CANCEL is asked before each leg here too; a leg it skips keeps its old
      // result, so it is still offered next time.
      for (const i of primaryIdx) {
        if (stopRef.current) break;
        const r = await resend(sent.collected[i], sent.primaryValue, sent.primaryBoostagram);
        sent.collected = sent.collected.map((old, k) => (k === i ? r : old));
        setResults(sent.collected);
        if (relayDown(r)) break;
      }
      for (const i of retried.some(relayDown) ? [] : hostIdx) {
        if (stopRef.current) break;
        const r = await resend(sent.hostCollected[i], sent.hostValue!, sent.hostBoostagram!);
        sent.hostCollected = sent.hostCollected.map((old, k) => (k === i ? r : old));
        setHostResults(sent.hostCollected);
        if (relayDown(r)) break;
      }
    } catch (e) {
      // `sendBoost` throws only BEFORE its first leg (the engine failed to load,
      // or no wallet is connected), so the leg it was asked for sent nothing
      // and keeps its old result, still retryable.
      setSendErr(getErrorMessage(e, 'retry failed'));
    }
    settleDraft(sent);
    setRunning(false);
    const finished = finishBoost(sent, { celebrate: paidAny(retried), rail });
    // A retried leg the wallet did not answer is a `?` like any other.
    legChecks.checkAll();
    await finished;
  }

  // What happens once legs have settled — after the first send, and again
  // after each retry. The first time anything is paid it logs the boost and
  // posts the note; after that a retry only updates the logged legs. The
  // note is NOT republished: a kind:1 cannot be edited, and a second note
  // would announce one boost twice. Its amount is the boost's intent
  // (invariant 7), so it stays true; only its summary receipt, minted from
  // the legs that had settled at the time, undercounts.
  async function finishBoost(sent: SentBoost, opts: { celebrate: boolean; rail: Rail; stayOpen?: boolean }) {
    const { collected, hostCollected } = sent;
    const anyPaid = paidAny(collected) || paidAny(hostCollected);
    // Only a boost that paid EVERYONE closes by itself. It used to close over a
    // leg that failed for good (no route, a wallet with no keysend), because
    // only a retryable or a `?` leg held it: the ✗ and its reason were on screen
    // for 1.5 s, and a sender who had paid 20 of 420 sats never knew (Chad,
    // 2026-12-18).
    //
    // A `?` leg keeps it open for one more reason: the wallet's answer about
    // that payment appears here, with RETRY when the wallet says it failed.
    // `stayOpen` is a check or a resend — the user is looking at it.
    const closes = boostClosesItself(anyPaid, sentOutcome(sent, collected, hostCollected), opts.stayOpen);
    const paidSats = [...collected, ...hostCollected].reduce((sum, r) => sum + (r?.ok ? r.sats : 0), 0);

    // Celebrate ONCE, after every leg of every block has settled — not inside
    // the first sendBoost. A redirected boost sends the track's block and then
    // the show's, so firing on the track's completion popped the confetti and
    // played the ping while the show's legs were still going out and the button
    // still read "sending…". A success chime mid-payment is worse than a late
    // one: it says "done" over money that is still moving, which is the same
    // wrong claim a ✗ on an unanswered wallet makes, pointed the other way.
    //
    // And only when most of the sats arrived (`boostCelebrates`): confetti over
    // 20 of 420 sats makes that same claim. A retry that pays and leaves it past
    // half celebrates too; the wallet's late answer only if nothing has yet.
    if (opts.celebrate && boostCelebrates(paidSats, sent.sats)) {
      sent.celebrated = true;
      fireConfetti();
      playBoostSound({ appIsPlaying: useApp.getState().isPlaying });
    }

    // Auto-close after a boost that paid everyone (brief delay so the confetti
    // + "sent" state register). Any other boost leaves the modal open, with the
    // line at the top, the reasons, and RETRY where there is one.
    //
    // A boost with a NOTE still to post closes only once the note is out — see
    // the end of this function. It used to close here and let the note publish
    // behind it, so a note that failed (a Clave link that had gone deaf, signing
    // into nothing for 40 s) failed with the modal gone: no message, and no
    // RETRY NOTE to press. The chat line still publishes in the background.
    const noteToPost = anyPaid && !sent.logged && sent.shareNostr;
    if (closes && !noteToPost) setTimeout(closeIfOpen, 1500);

    if (!anyPaid) return;
    if (sent.logged) {
      storage.boosts.update(identity?.npub, sent.boostagram.uuid!, {
        legs: [...storedBoostLegs(collected), ...storedBoostLegs(hostCollected)],
      });
      bumpBoosts();
      return;
    }
    sent.logged = true;

    // A live-stream boost posts into the stream's chat (kind:1311) so other
    // viewers see it. Non-fatal so a relay hiccup can't fail the boost.
    //
    // Gated on `maySignAsSelf` (`shareNostr && shareAs === 'self'`) — NOT
    // merely on being signed in, which is what this said before. A kind:1311
    // is signed by the user's key and carries their prose, so an Anonymous or
    // "Don't post" boost that reached here published a signed, timestamped
    // attribution on LIVE_STREAM_RELAYS: the old live-stream zap gate had
    // relocated the leak rather than closed it. Same inversion
    // `streamingMayPublish()` names — a user who chose to publish LESS must
    // not end up publishing under their own key by a different door.
    //
    // After the signer check, like the note: a kind:1311 into a deaf link waits
    // out the same 40 s and then fails, and its failure is the one nothing
    // reports. Not awaited here — the log below must not wait on the signer.
    if (sent.maySignAsSelf && sent.liveStreamId) {
      const chatMsg = `⚡ Boosted ${sent.sats.toLocaleString()} sats${sent.msg ? `: ${sent.msg}` : ''}`;
      const liveStreamId = sent.liveStreamId;
      (sent.signerCheck ??= checkSignerLink())
        .then((check) => (check.kind === 'ok' ? publishLiveChat(liveStreamId, chatMsg) : undefined))
        .catch(() => { /* non-fatal */ });
    }

    // Remember the rail that actually paid as the user's preference (local +
    // synced to Nostr) so it's preselected here and on their other devices. "Don't post" keeps
    // that here too: a synced setting is an event.
    recordLastRail(opts.rail, identity, !sent.shareNostr);

    // Persist the boost locally so the user's "view" surface (the global feed)
    // can render it. Logged regardless of rail; maybePublishNote patches in
    // `noteId` for dedupe against the relay-discovered version. Publish is gated
    // on at least one successful leg — failed-only boosts shouldn't pollute the
    // network.
      // Each group ordered biggest-share-first WITHIN itself, track group
      // first — not one merged sort. The two blocks have different weight
      // denominators, so a merged sort would compare a host payee's raw weight
      // against an artist's and could list a 3-sat leg above the 97-sat one.
      // This also keeps the history card in the same order as the modal that
      // sent it, which is the whole reason storedBoostLegs sorts at all.
    logStoredBoost(sent, [
      ...storedBoostLegs(collected),
      ...storedBoostLegs(hostCollected),
    ]);
    // `boostagram.value_msat_total` is the full amount the user chose, so the
    // note reads "Boosted 100 sats" rather than naming one leg's share —
    // invariant 7, note amount is intent, not actual.
    //
    // The site-signed summary receipt for the sats that actually settled —
    // both groups, ok legs only — is the one thing the note quotes. For EVERY
    // boost that posts ("Don't post" is the only thing that skips it): the
    // user signs its request when their key publishes the note, the site
    // does when the note is site-published, so an Anonymous boost's receipt
    // names the site and not the user. Minted inside `maybePublishNote`, after
    // the signer check, so RETRY NOTE can mint it when the first attempt never
    // reached the signer. No leg is a zap, so there is no provider receipt to
    // wait for.
    const allLegs = [...collected, ...hostCollected];
    // `collected` is the TRACK's legs whenever there is a track to name: a
    // redirect sends the primary leg to the window's block, and a live show
    // sends it to the on-air block (the show's share, if any, is
    // `hostCollected`). `boostNoteTrack` names nothing
    // unless one of them settled.
    // Both lookups started when the boost was sent, so they share ONE cap
    // rather than waiting it out one after the other.
    const capped = (p: Promise<string | undefined>) => Promise.race([
      p,
      new Promise<undefined>((r) => setTimeout(() => r(undefined), NOTE_ARTIST_WAIT_MS)),
    ]);
    const [artist, itemArtist] = await Promise.all([
      sent.noteSplit ? capped(sent.noteArtist) : undefined,
      capped(sent.itemArtist),
    ]);
    const track = sent.noteSplit
      ? { split: artist ? { ...sent.noteSplit, artist } : sent.noteSplit, results: collected }
      : undefined;
    const posted = await maybePublishNote(sent, allLegs, track, itemArtist, null, opts.rail);
    // The close held back above. A note that failed keeps the modal open, with
    // its reason and RETRY NOTE on screen.
    if (noteToPost && posted && closes) setTimeout(closeIfOpen, 1500);
  }

  return (
    // NOT dismissable while `running`, nor while a RETRY pays
    // (`legChecks.resending`): Escape or a stray backdrop click in the middle of
    // a multi-leg send would take the per-leg results off screen while sats are
    // still moving, and a close during a RETRY drops its result, so a leg that
    // paid stays `?` in the log. The legs settle sequentially, so there is no
    // single moment it's safe to lose sight of. The Cancel and × controls stay
    // in charge either way.
    //
    // scrollbar-gutter reserves the scrollbar's width even while it's not
    // shown, so content growing (a wrapped desc line, status rows appearing)
    // can't jitter the content width when the scrollbar pops in.
    <ModalShell
      onClose={onClose}
      label={target ? `Boost ${target.label}` : episode?.title ?? podcast.title}
      className="w-full max-w-xl [scrollbar-gutter:stable]"
      dismissable={!running && !legChecks.resending}
      closeButton
    >

        {/* WHO this boost pays comes first. When it pays a track the show is
            playing, the heading is the track (./boost-target): the sheet used
            to head itself with the episode and name the track in a small row
            under the form, and a listener paid a song while sure they had
            boosted the show (2026-12-15). */}
        <div className="p-5 border-b border-bone/15">
          {target ? (
            <BoostTargetHeader target={target} episodeTitle={episode?.title} showTitle={podcast.title} />
          ) : (
            <>
              <div className="stamp text-bolt border-bolt/60 mb-2">
                {isShowBoost ? '⚡ BOOST SHOW' : '⚡ BOOST'}
              </div>
              <h3 className="font-display text-2xl leading-tight break-words">
                {episode?.title ?? podcast.title}
              </h3>
              {episode && (
                <p className="text-xs text-muted mt-1 break-words">{podcast.title} · @ {Math.floor(positionSec)}s</p>
              )}
              {/* Here and not under the form: they say who this boost pays. */}
              {resolvingSplit && (
                <p className="text-xs text-muted mt-2" role="status">
                  ♪ Checking who this boost pays…
                </p>
              )}
              {/* An unresolvable remote item is ordinary, not an error: Podcast
                  Index hasn't crawled every album feed. Say that the show is
                  being paid rather than leaving the user to assume the artist was. */}
              {!liveSplit && active.state === 'unresolved' && (
                <p className="text-xs text-muted mt-2">
                  ♪ Couldn&rsquo;t look up the track playing here, so this boost pays {podcast.title}.
                </p>
              )}
            </>
          )}
        </div>

        <OutcomeLine outcome={outcome} />

        <div className="p-5 space-y-4">

          {/* A CONTROL, not an instruction, and the instruction was WRONG.
              It read "connect one with ⚡ Connect wallet (top right)", which
              names a control in <AppHeader> — and <AppHeader> renders on `/`,
              /live, /favorites, /playlists and /listen ONLY. On /stream/<naddr>,
              /npub/<npub> and /live/<npub> there is nothing in the top right,
              and those are exactly the routes somebody arrives on from a shared
              link and presses BOOST. The message pointed at empty space.

              Opening the wallet from here also stacks correctly: `lockScroll`
              is refcounted app-wide, <WalletModalHost> lives in the layout, and
              this modal already re-picks its rail through `useWalletChange`, so
              connecting a wallet updates the picker underneath without losing
              the amount or the message the user has typed. */}
          {/* RENDERED IN BOTH STATES, and the `!rail` gate it used to carry was
              the bug. Once the Wallet tab left the dock this became a route
              to the wallet from <FullscreenPlayer> — which is `fixed
              h-[100dvh] z-50` and covers <AppHeader> on every route; its
              `overlay` <AuthControl> (#413) is the other — and from
              /stream/<naddr>, /npub/<npub> and /live/<npub>, which render no
              header at all. Gated on `!rail`, somebody who HAS a wallet and
              wants to change or top up the one about to pay had nowhere to go
              from the screen they were listening on. Only the wording moves. */}
          <button
            type="button"
            onClick={() => setWalletOpen(true)}
            className={`btn-mini w-full justify-center ${
              rail
                ? 'border-bone/25 text-muted [@media(hover:hover)]:hover:border-bone/50 [@media(hover:hover)]:hover:text-bone'
                : 'border-nostr/60 text-nostr [@media(hover:hover)]:hover:border-nostr'
            }`}
          >
            {rail ? '⚡ WALLET' : '⚡ NO WALLET — CONNECT ONE'}
          </button>
          {/* Above the amount deliberately: which wallet pays is the decision
              the balance on the "Amount to send" line reports on, so it has
              to be answerable before the user reads that number. */}
          <RailPicker rail={rail} onChange={setRail} />
          {/* Not while legs are moving: the per-leg results are the answer
              then. After a failed send it stays, because a Retry is the next
              decision and the relay state is what it depends on. */}
          {!running && <WalletRelayNotice wallet={wallet} />}
          {/* Locked while a send is in flight: `value`, `splits` and both legs
              are derived from `sats` at render time, while go() pays from the
              closure it captured at the tap — so an edit mid-send repaints the
              rows with figures that differ from the sats going out. After the
              send too: a boost with an unpaid leg stays open, and its rows and
              their ✓ and ✗ are the amount that was sent. */}
          {/* The balance sits on the field's label line, at the right, in ONE
              place that never moves (Chad, 2026-12-16: "Could we move the
              balance somewhere else so it doesn't need to be moved? The amount
              is important to see so you know how much you have when sending a
              boost"; "what if we move the balance next to 'amount to send'").
              It used to share the footer with CANCEL and SEND and had to move
              aside for them; the footer is buttons only now. Not in the
              header: the header scrolls away with the sheet. */}
          <AmountInput
            sats={sats}
            onChange={setSats}
            disabled={running || paymentDone}
            defaultKind="boost"
            aside={!paymentDone && rail ? <BoostModalBalance amountSats={sats} wallet={wallet} /> : null}
          />
          {/* Until the press; then each leg's own result is the answer. */}
          {!running && !paymentDone && !resolvingSplit && (
            <KeysendNotice rail={rail} legs={hostLeg ? [primaryLeg, hostLeg] : [primaryLeg]} totalSats={sats} />
          )}
          <MessageInput
            value={msg}
            onChange={setMsg}
            mentions={mentions}
            onMentionsChange={setMentions}
            feedNpubs={feedNpubs}
            // Same condition maybePublishNote signs by: anything else and the
            // site signs, so a sender-chosen `p` tag would be dropped.
            willNotify={!!identity && shareAs === 'self'}
            maxLength={msgMax}
          />
          {/* `maxLength` stops new typing, never trims text already in the box —
              so a message typed BEFORE a GIF can still be over, and the send
              button waits on it. Said here, beside the box. */}
          {msgTooLong && (
            <p className="text-[11px] text-nostr/80 -mt-2" role="status">
              The message is {msgOver} character{msgOver === 1 ? '' : 's'} too long with the GIF. Shorten it or remove the GIF.
            </p>
          )}
          <GifPicker
            pick={gifPick}
            onChange={setGifPick}
            disabled={running || paymentDone}
          />
          <SenderName value={name} onChange={setName} anonymous={anonymous} />
          <ShareNostrPicker
            signedIn={!!identity}
            share={shareNostr}
            shareAs={shareAs}
            onShareChange={handleShareNostrChange}
            onShareAsChange={handleShareAsChange}
            noteNoun="A public note"
            brand={noteBrand}
          />
          {/* Gated on the trimmed list, not on `payable`: an unpayable leg has
              no rows, and an empty card reads as a load that never finished.
              <DroppedPayees> below says what happened instead.
              `listed` is the FEED's list — the percentages are the authored
              shares, so their denominator must be the authored weight total
              even when the rows are trimmed. */}
          {/* No rows while the payee is being checked: they would name the show,
              which is not the answer yet. */}
          {!resolvingSplit && primaryLeg.recipients.length > 0 && (
            <SplitsPreview
              recipients={value.recipients}
              splits={splits}
              results={results}
              listed={primaryValue.recipients}
              title={trackSplit ? splitTargetLabel(trackSplit) : 'Recipients'}
            />
          )}
          {/* The same component as the show's share below. It earned a sentence
              the moment a redirect made this a DERIVED amount: the 100-sat
              minimum gates what the user typed, not what
              floor(sats × remotePercentage / 100) leaves for the artists. */}
          {!resolvingSplit && (
            <DroppedPayees
              leg={primaryLeg}
              amount={sats}
              label={trackSplit ? splitTargetLabel(trackSplit) : podcast.title}
              className={primaryLeg.recipients.length > 0
                ? 'text-[11px] text-muted -mt-2'
                : 'text-[11px] text-muted'}
            />
          )}
          {showsHostLeg && (
            <>
              <SplitsPreview
                recipients={hostLeg!.recipients}
                splits={hostLeg!.splits}
                results={hostResults}
                listed={hostRecipients}
                title={podcast.title}
              />
              {/* Say who the show's share was too small to reach. Without this
                  the recipient is simply absent from a list the user is reading
                  to check where their money went, and a silent omission on a
                  payment screen is indistinguishable from a bug. */}
              <DroppedPayees leg={hostLeg!} amount={sats} label={podcast.title} />
              {/* The thrown-host-leg case. The artist's legs above may show ✓
                  while this one never went out at all, so it has to say so
                  rather than just be missing from the count. */}
              {hostErr && (
                <p className="text-[11px] text-nostr/80 -mt-2" role="status">
                  {podcast.title}&rsquo;s share didn&rsquo;t send: {hostErr}. The track&rsquo;s
                  legs above are unaffected.
                </p>
              )}
            </>
          )}
          {/* Whole-send failure. role="alert" because it means nothing was paid
              and the user is about to decide whether to try again. */}
          {sendErr && (
            <p className="text-xs text-nostr/80" role="alert">{sendErr}</p>
          )}
          <LightningStatus
            results={[...results, ...hostResults]}
            totalRecipients={value.recipients.length + (hostLeg?.recipients.length ?? 0)}
            unconfirmed={
              <UnconfirmedLegs
                // `Array.from`, never `.map`: while legs settle these arrays have
                // HOLES, which `.map` keeps and the spread turns into `undefined`.
                legs={[
                  ...Array.from(results, (result, i) => ({ key: `p:${i}` as LegKey, result })),
                  ...Array.from(hostResults, (result, i) => ({ key: `h:${i}` as LegKey, result })),
                ].filter((l): l is { key: LegKey; result: BoostResult } => !!l.result && !l.result.ok && !!l.result.indeterminate)}
                views={legChecks.views}
                retryErrors={legChecks.retryErrors}
                busy={running}
                onCheck={legChecks.check}
                onRetry={(key) => {
                  if (sentRef.current && madeByAnother(sentRef.current)) return;
                  // Inside the tap, like BOOST: the chime after a resend that
                  // pays plays past the gesture's activation window on iOS.
                  primeBoostSound({ appIsPlaying: useApp.getState().isPlaying });
                  // The same text goes out again: no copy may wait for a
                  // second press while this leg is in flight.
                  const s = sentRef.current;
                  if (s) clearBoostDraft(s.draft.key);
                  legChecks.resend(key);
                }}
              />
            }
          />
          {/* With no RETRY the next thing a person does is boost again, and that
              is a whole new boost. */}
          {retryCount === 0 && <PaysAgain outcome={outcome} />}
          {/* The page stops in the background, and a wallet's answer that comes
              while it is stopped is lost (a kind:23195 is not kept by relays).
              The legs are asked about again on return, but say it first. */}
          {(running || legChecks.resending) && (
            <p className="text-[11px] text-muted" role="status" data-keep-open>
              Keep the app open until the boost is done.
            </p>
          )}
          {running && (
            <p className="text-[11px] text-muted leading-snug" role="status">
              {stopping
                ? 'Cancelled. No more payments will start. A payment your wallet already has cannot be stopped — waiting for its answer.'
                : 'HIDE closes this window and the boost keeps sending — you hear the sound when most of the sats are paid. CANCEL stops the payments not yet sent.'}
            </p>
          )}
          <PublishStatus state={pubState} />
        </div>

        {/* BUTTONS ONLY: CANCEL and SEND, and HIDE while the legs go out. The
            balance and the "min N sats" chip used to sit here too and kept
            pushing the row onto two lines on a phone (Chad, iPhone, beta,
            2026-12-16: "The cancel, your sat balance, and the boost button
            are all on different lines now"). The balance is on the "Amount to
            send" line now, and the minimum is the field's own hint, in colour
            while the amount is under it.

            `flex-wrap` and `ml-auto` on the right group, `whitespace-nowrap`
            on every button but SEND (its amount wraps when it fills the line
            alone: at 200% text "SEND 100,000" was cut to "SEND 100"): the press turns one CANCEL into HIDE + CANCEL, and
            a row that could neither wrap nor shrink pushed ⚡ SENDING off the
            sheet (Chad, iPhone, 2026-12-15). Below `sm:` the buttons are
            `btn-compact` and the gaps `gap-2`, so HIDE + CANCEL + SENDING…
            fit one line from 360 px (and CANCEL + SEND 100,000 SATS, with
            `px-2`); at 320 SENDING drops to a second line,
            still at the right. Pinned by `npm run e2e:boostfooter`, every
            footer state at 320–430 px. */}
        <div className="flex flex-wrap items-center gap-2 sm:gap-3 p-5 border-t border-bone/15 sticky bottom-0 bg-ink">
          {/* Always there, so a screen reader hears it when it fills. */}
          <p role="status" data-songs-changed className={songsChanged ? 'basis-full text-xs text-bone' : 'sr-only'}>
            {songsChanged && `The podcaster changed the songs. This boost now pays ${payeeName}.`}
          </p>
          <p role="status" data-nobody className={nobody ? 'basis-full text-xs text-bone' : 'sr-only'}>
            {nobody && `${podcast.title} names nobody to pay now.`}
          </p>
          {/* While the legs go out, two controls with two meanings. "Cancel"
              alone used to close the panel and let every leg go out behind it
              — the word promised a stop the button never made (Chad,
              2026-11-20, a node that had stopped answering). HIDE is that old
              behaviour, named; CANCEL now stops what has not started. Neither
              can call back a leg the wallet already has, and the line under
              them says so. */}
          {running ? (
            <div className="flex items-center gap-2 sm:gap-3">
              <button onClick={onClose} className="btn-ghost btn-compact whitespace-nowrap">Hide</button>
              <button onClick={cancelSend} disabled={stopping} className="btn-ghost btn-compact whitespace-nowrap disabled:opacity-40">
                {stopping ? 'Cancelling…' : 'Cancel'}
              </button>
            </div>
          ) : (
            <button onClick={onClose} className="btn-ghost btn-compact max-sm:px-2 whitespace-nowrap">{paymentDone ? 'Close' : 'Cancel'}</button>
          )}
          <div className="ml-auto flex items-center gap-2 sm:gap-3">
            {!paymentDone && (
              <button
                onClick={go}
                // `resolvingSplit` is a money gate, not a spinner: a window is
                // known to cover this second but its target isn't resolved yet,
                // so a tap landing here would pay the show a moment before the
                // modal promised the artist.
                // `nothingPayable` is its own gate: the amount clears the
                // minimum and a rail is connected, so every other condition
                // here reads as ready while there is nobody the block can pay.
                // `!sendArm.armed` is the tap guard: for PAY_ARM_MS after the
                // sheet first paints, a tap here is the same finger that opened
                // it, not a decision to pay (lib/use-pay-arm.ts).
                disabled={!sendArm.armed || running || !rail || sats < MIN_BOOST_SATS || resolvingSplit || nothingPayable || msgTooLong}
                className="btn-bolt btn-compact max-sm:px-2 flex-wrap justify-center disabled:opacity-40"
              >
                <BoltIcon />
                {running ? 'sending…' : `Send ${fmtSats(sats)}`}
              </button>
            )}
            {paymentDone && retryCount > 0 && (
              <button
                onClick={retryFailed}
                disabled={running || !rail}
                className="btn-bolt btn-compact flex-wrap justify-center disabled:opacity-40"
              >
                <BoltIcon />
                {running ? 'retrying…' : `Retry ${retryCount} unsent`}
              </button>
            )}
          </div>
        </div>
    </ModalShell>
  );
}
