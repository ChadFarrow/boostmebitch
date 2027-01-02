'use client';
import { useWalletChange } from '@/lib/use-wallet-change';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ModalShell } from './modal-shell';
import type { Episode, Podcast, Boostagram, ValueRecipient, ValueTimeSplit, StoredBoost } from '@/lib/types';
import { useApp } from '@/lib/store';
import { sendBoost, pickRail, paidAny, payerOf, payStampInvoice, type BoostResult, type Rail } from '@/lib/v4v/boost';
import { publishBoostNote, publishBoostNoteViaSite, resolvePublishRelays, recordLastRail, noteNpubs, mintSummaryReceipt, receiptRefUrls, checkSignerLink, STAMP_FAILURE_TEXT, type QuotedZapReceipt, type SignerCheck, type SiteNoteState } from '@/lib/nostr';
import type { Event } from 'nostr-tools';
import { boostWrites, storage } from '@/lib/storage';
import { activeNostr } from '@/lib/nostr/signer';
import { useSharePicker } from './boost-modal/use-share-picker';
import { useWalletFirst } from './boost-modal/use-wallet-first';
import { newestWindows, useAsPlaying } from '@/lib/late-fix';
import { loadValueSplits } from '@/lib/podcast-meta';
import { boostAllLines, boostagramFeedUrl, boostCelebrates, boostedFeedGuid, boostFeedId, boostItemId, boostOutcome, boostOutcomeSats, boostPageUrl, getErrorMessage, railAfterWalletChange, hasValueRecipients, payableValue, playlistBoostContext, redirectLegs, storedBoostLegs, randomId, targetWord, windowsKey } from '@/lib/util';
import { BRAND, noteBrandFor, resolveSenderName } from '@/lib/brand';
import { COMMUNITY_FEED_ORIGIN, COMMUNITY_FEED_PREFIX } from '@/lib/curated-playlists';
import { fireConfetti, fmtSats, playBoostSound, primeBoostSound } from '@/lib/format';
import { BoltIcon } from './icons';
import { AmountInput, MIN_BOOST_SATS, readAmountDefault } from './boost-modal/amount-input';
import { MessageInput, BOOSTAGRAM_MAX } from './message-input';
import { GifPicker } from './boost-modal/gif-picker';
import { gifCost, withGif } from '@/lib/giphy';
import { gifWireUrl, type GifPick } from '@/lib/gifs/pick';
import type { MentionNpub } from '@/lib/nostr/mention-tags';
import type { Nip73Refs } from '@/lib/nostr';
import { SenderName } from './boost-modal/sender-name';
import { PublishStatus, signerCheckMessage, type PublishState } from './boost-modal/publish-status';
import { ShareNostrPicker } from './boost-modal/share-nostr-picker';
import { PodcastCover } from './podcast-cover';
import { RailPicker, availableRails } from './rail-picker';
import { DroppedPayees } from './boost-modal/dropped-payees';
import { LightningStatus } from './boost-modal/splits-preview';
import { OutcomeLine, PaysAgain } from './boost-modal/outcome-line';
import { KeysendNotice } from './boost-modal/keysend-notice';
import { BoostModalBalance, WalletRelayNotice, useWalletBalance } from './wallet-balance';
import { LegStatusGlyph } from './leg-status-glyph';
import { usePayArm, PAY_ARM_MS } from '@/lib/use-pay-arm';

interface Props {
  podcast: Podcast;
  episode: Episode;
  onClose: () => void;
}

interface TrackProgress {
  index: number;
  /**
   * Every leg of this track, the artist's and the show's. A track is ✓ only
   * when all of them paid: it was ✓ when ANY did, so a track that paid 5 of its
   * 100 sats read as boosted, and the show's failed share was dropped with no
   * word. A leg that never started (`unsentLegs`) is here too.
   */
  results: BoostResult[];
}

/** The legs of a send that THREW, for the screen only. `sendBoost` throws before
 *  its first leg, so nothing went to these people. Never logged, never paid again. */
const unsentLegs = (recipients: ValueRecipient[], splits: number[], error: string): BoostResult[] =>
  recipients.map((recipient, i) => ({ recipient, sats: splits[i], ok: false, error }));

const paidInFull = (p: TrackProgress) => p.results.length > 0 && p.results.every((r) => r.ok);

export function BoostAllModal({ podcast, episode, onClose }: Props) {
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
  const setWalletOpen = useApp((s) => s.setWalletOpen);
  // PER TRACK, so it reads its OWN default ('boostAll'), never the single
  // boost's: this number is multiplied by the track count at send time.
  const [sats, setSats] = useState(() => readAmountDefault('boostAll') ?? 100);
  const [msg, setMsg] = useState('');
  // Identity beside the prose, not inside it — see <BoostModal> for why the
  // npub must never enter `msg`.
  const [mentions, setMentions] = useState<MentionNpub[]>([]);
  // The picked GIF, beside `msg` for the reason <BoostModal> gives.
  const [gifPick, setGifPick] = useState<GifPick | null>(null);
  const gifUrl = gifPick ? gifWireUrl(gifPick) : null;
  const msgMax = BOOSTAGRAM_MAX - gifCost(gifUrl);
  const msgOver = gifUrl ? msg.trim().length - msgMax : 0;
  const msgTooLong = msgOver > 0;
  const [name, setName] = useState('');
  const [rail, setRail] = useState<Rail | null>(null);
  // No wallet: the wallet modal opens on top, once (see the hook).
  useWalletFirst();
  // ONE balance read for the whole modal, feeding both this footer's balance and
  // the relay notice under the picker — see <BoostModalBalance>.
  const wallet = useWalletBalance(rail);

  const [splits, setSplits] = useState<ValueTimeSplit[]>([]);
  const [totalSplits, setTotalSplits] = useState(0);
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading');
  // The tap guard of the single sheet (lib/use-pay-arm.ts): BOOST N TRACKS is
  // off for 0.7 s after it first shows, so a tap that opened the sheet cannot
  // also pay. This sheet opens payable with no saved default at all (100 sats
  // per track), and it pays every track. Counted from the BUTTON's first frame,
  // not the sheet's: it renders only once the splits are read, which can take
  // longer than the guard, and a button that appeared already armed would take
  // a tap that was aimed at the sheet's place a moment before.
  // The list is being read again after a correction: the form stays, and nothing can be sent.
  const [rereading, setRereading] = useState(false);
  const sendArm = usePayArm(PAY_ARM_MS, loadState === 'ready' && !rereading && splits.length > 0, windowsKey(splits));

  const [running, setRunning] = useState(false);
  const [done, setDone] = useState(false);
  const [progress, setProgress] = useState<TrackProgress[]>([]);
  // A late correction that came while the sheet was open: said beside the button.
  const firstSongs = useRef<string | null>(null);
  const songsLine = loadState !== 'ready' || running || done ? ''
    : rereading ? 'The podcaster changed the songs. Loading tracks…'
      : splits.length > 0 && firstSongs.current !== null && firstSongs.current !== windowsKey(splits)
        ? `The podcaster changed the songs. This boost now pays ${splits.length} track${splits.length === 1 ? '' : 's'}.` : '';

  // Share picker + the `anonymous` flag derived from it, shared with
  // <BoostModal>. It used to be a second copy of the same state, handlers and
  // expression — see ./boost-modal/use-share-picker for why a single definition
  // of `anonymous` is the point, and note that this modal in particular leaked
  // the sender name a second time through its hand-built summary
  // `contentOverride` after the single-boost path had already been fixed.
  const {
    shareNostr,
    setShareNostr: handleShareNostrChange,
    shareAs,
    setShareAs: handleShareAsChange,
    anonymous,
  } = useSharePicker(identity);
  const [pubState, setPubState] = useState<PublishState>({ kind: 'idle' });
  const relays = useMemo(() => resolvePublishRelays(identity), [identity]);

  // The NAME needs this modal's own "From" state, so it stays here.
  // DEFAULT_SENDER_NAME substitutes rather than omits (same as when "From" is
  // just left empty) so it presents consistently instead of rendering blank in
  // one aggregator and "Unknown" in the next. Applies to every leg — per-track,
  // host share, summary. Component scope because <SenderName> renders off it.
  const senderName = resolveSenderName(name, anonymous);

  // The NOTE's words — Buddy's for an episode played from a playlist BMB hosts on
  // the production Buddy origin, on either deploy (`noteBrandFor`, lib/brand.ts).
  // The sentence's `from` stays what the listener had open (the shared format's
  // rule 3), and the note adds a Heard-on line for a playlist. The boostagrams
  // never change: `app_name` and `sender_name` name the deploy that paid.
  const ctx = useMemo(
    () => playlistBoostContext(podcast, episode, COMMUNITY_FEED_PREFIX),
    [podcast, episode],
  );
  const noteBrand = noteBrandFor(ctx.hosted, COMMUNITY_FEED_ORIGIN);

  // Portal to <body> so the overlay escapes the layout's `relative z-0` content
  // wrapper (app/layout.tsx). Inside that wrapper a `fixed` modal's z-index only
  // competes WITHIN the wrapper's stacking context, so the mini-player (a
  // body-level sibling at z-30) painted on top of it — burying the Cancel /
  // BOOST footer. <ModalShell> owns the portal now.

  // Set on unmount so the in-flight loop bails before firing more sends or
  // calling setState on an unmounted component. The current track's send
  // can't be aborted (Lightning is fire-and-forget), but its storage.boosts
  // log still records — money moved, the user should see it later.
  //
  // Reset on mount so React 18 StrictMode's mount→unmount→mount cycle in dev
  // doesn't leave cancelled=true permanently from the intermediate cleanup.
  const cancelled = useRef(false);
  useEffect(() => {
    cancelled.current = false;
    return () => { cancelled.current = true; };
  }, []);

  // Sync rail if a wallet connects/disconnects while the modal is open. Covers
  // WebLN too — see the same note in boost-modal/index.tsx; both modals were
  // missing that third subscription while rendering a picker that reads it.
  useWalletChange(() => setRail((cur) => railAfterWalletChange(cur, availableRails(), pickRail())));

  useEffect(() => {
    // pickRail() honors the stored rail pref when that rail is still
    // connected/enabled, else falls back to NWC > Spark > WebLN priority.
    setRail(pickRail());
    setName((cur) => {
      if (cur) return cur;
      const stored = storage.senderName.get(identity?.npub);
      if (stored) return stored;
      return identity?.profile?.display_name || identity?.profile?.name || '';
    });
  // npub is a dep so switching accounts re-resolves the "From" name against
  // the new identity's own per-npub value. The `if (cur) return cur` guard
  // above still wins for a switch that happens with the modal already open —
  // it exists to protect in-progress typing — but the field is visible and
  // editable, and the case that mattered (opening the modal fresh under a new
  // identity and finding the previous one's real name) is what this fixes.
  }, [identity?.npub, identity?.profile?.display_name, identity?.profile?.name]);

  // Fetch resolved value splits for this episode. Its windows can have been corrected since
  // the page read them, an hour ago perhaps, so the feed is asked for them first
  // (docs/feeds.md, "A late correction"). `late` is a correction that the player finds while
  // this sheet is open: the list loads again, but never under a payment.
  const late = windowsKey(useAsPlaying(episode).valueTimeSplits);
  const startedRef = useRef(false);
  startedRef.current = running || done;
  const itemRef = useRef({ episode, podcast });
  itemRef.current = { episode, podcast };
  const loadedFor = useRef<number | null>(null);
  useEffect(() => {
    if (startedRef.current) return;
    // `cancelled`, like the two sibling readers of this endpoint: closing the
    // modal mid-flight, or switching episodes with it open, otherwise writes a
    // stale answer into whatever is mounted now.
    let cancelled = false;
    const item = itemRef.current;
    // The form of the same episode stays on the screen, so a person who types keeps the field
    // and the keyboard.
    const again = loadedFor.current === item.episode.id;
    if (!again) { setLoadState('loading'); firstSongs.current = null; }
    setRereading(again);
    newestWindows(item.episode, item.podcast)
      .then((valueTimeSplits) => loadValueSplits({ feedId: item.episode.feedId, id: item.episode.id, valueTimeSplits }))
      .then((list) => {
        if (cancelled) return;
        // `null` is a request that failed, not an episode with no songs.
        if (!list) throw new Error('no list');
        const all: ValueTimeSplit[] = list;
        const resolved = all.filter((s) => hasValueRecipients(s.value));
        firstSongs.current ??= windowsKey(resolved);
        setSplits(resolved);
        setTotalSplits(all.length);
        loadedFor.current = item.episode.id;
        setLoadState('ready');
        setRereading(false);
      })
      .catch(() => { if (!cancelled) setLoadState('error'); });
    return () => { cancelled = true; };
  }, [episode.feedId, episode.id, late]);

  // One lookup per row rather than a `find` inside the map: `progress` grows
  // by one entry per settled leg during a boost-all, and the list re-renders on
  // each, so the scan was O(tracks²) at exactly the moment the UI is busiest.
  const progressByIndex = useMemo(() => new Map(progress.map((p) => [p.index, p])), [progress]);

  const total = sats * splits.length;

  // The line at the top, over every leg of every track — <BoostModal>'s.
  const allResults = useMemo(() => progress.flatMap((p) => p.results), [progress]);
  const outcome = useMemo(() => (done ? boostOutcome(allResults, total) : null), [done, allResults, total]);

  // The host show's value block: the episode's own, else the feed's — but
  // never a CONTAINER's when the container is not this item's parent feed.
  // See `payableValue` in lib/util.ts. At component scope rather than inside
  // go(), because the per-track allocation below needs it at RENDER time.
  const hostValue = useMemo(() => payableValue(episode, podcast), [episode, podcast]);

  // BOTH legs of every track, resolved once for the rows AND the loop. ONE
  // object feeds what the screen claims and what goes out — the same rule
  // <BoostModal> follows — because a row that says "4 recipients" while the leg
  // pays three is the silent omission `payableLeg` exists to stop. The HOST half
  // is carried here too, not recomputed inside go(): the row renders
  // `host.sats` from this memo, so a second independent computation down there
  // is free to disagree with it the moment either side gains a rule.
  //
  // `redirectLegs` is `splitTrackAndHost` composed with `payableLeg`, and it
  // lives in lib/util.ts because <BoostModal> runs the same composition — two
  // copies is how the same feed comes to be paid two different ways depending
  // on which button was pressed — and because that file loads under
  // --experimental-strip-types, so `check:vts` pins the shipping composition
  // rather than a copy. Spec: `remotePercentage` is the share going to the
  // remote (track) recipients, (100 − remotePercentage) to the host show,
  // default 100.
  const trackLegs = useMemo(() => splits.map((split) => redirectLegs({
    totalSats: sats,
    remotePercentage: split.remotePercentage,
    trackRecipients: split.value?.recipients ?? [],
    hostRecipients: hostValue?.recipients ?? [],
  })), [splits, sats, hostValue]);

  async function go(press?: { timeStamp?: number }) {
    // A tap inside the guard's window, even one the browser queued past the
    // button's re-enable, pays nothing (lib/use-pay-arm.ts).
    if (!sendArm.allows(press)) return;
    if (!rail || !splits.length) return;
    // One press, one wallet: every track, each show's share and the note's stamp (`payerOf`).
    const payer = payerOf(rail);
    // Unlock the success sound NOW, inside the tap — the actual play() fires
    // after the async per-track payments, past the gesture window on mobile.
    // The muted unlock claims an audio session too, so it takes the same live
    // isPlaying reading as the ping (see primeBoostSound).
    primeBoostSound({ appIsPlaying: useApp.getState().isPlaying });
    // Saved even for an anonymous boost — it's the user's device-local "From"
    // default; anonymity is about what leaves the device, not forgetting it.
    if (name) boostWrites(!shareNostr, () => storage.senderName.set(identity?.npub, name));
    // Words and GIF as one string, read by every boostagram, the log and the
    // summary note below.
    const boostMsg = withGif(msg, gifUrl);

    // Can the user's signer answer? Started NOW so it runs while the album's
    // legs pay, and awaited before the summary note signs — see
    // `checkSignerLink`. Null when the user's key will sign nothing.
    const selfSigned = !!identity && shareNostr && shareAs === 'self';
    const signerCheck: Promise<SignerCheck> | null = selfSigned ? checkSignerLink() : null;

    setRunning(true);
    setProgress([]);

    // Local success tracker — `progress` state has stale-closure issues
    // across awaits, and we need the final list immediately for the
    // post-loop Nostr publish.
    const successfulIdx: number[] = [];
    // Sats that actually settled, both legs of every track, ok legs only —
    // what the summary receipt attests. Never `sats × tracks`, which is intent.
    let paidSats = 0;
    // The show and item the summary receipt names. Value-block legs are never
    // zaps (see payOne), so this is the only NIP-73 pair a boost-all signs.
    // Its URL hints are in the NOTE's brand — the deploy that signs the receipt.
    const hostRefs: Nip73Refs = {
      podcastGuid: podcast.podcastGuid,
      episodeGuid: episode.guid,
      ...receiptRefUrls(noteBrand, podcast.podcastGuid, episode.guid),
    };
    // The page of the whole item, with no second: BOOST ALL is of no moment (`ts: 0`).
    const boostLink = boostPageUrl(BRAND.origin, podcast, episode, 0);

    for (let i = 0; i < splits.length; i++) {
      if (cancelled.current) return;
      const split = splits[i];
      // Read from the memo the rows rendered, never recomputed here — BOTH
      // halves: the allocation the user looked at and the legs that go out are
      // one object. See the memo for why the composition lives in lib/util.ts.
      const { track, host } = trackLegs[i];
      // Boostagram shape for valueTimeSplits: HOST episode in primary fields
      // (the album/playlist the listener is playing), TRACK in remote_*. The
      // recipient artist sees `podcast`/`episode` describing the listener's
      // context and `remote_*` identifying which track triggered the boost.
      const trackBoostagram: Boostagram = {
        app_name: BRAND.wireName,
        app_version: '0.1.0',
        podcast: podcast.title,
        feedID: boostFeedId(podcast, episode),
        url: boostagramFeedUrl(podcast, COMMUNITY_FEED_PREFIX),
        episode: episode.title,
        itemID: boostItemId(episode),
        episode_guid: episode.guid,
        remote_feed_guid: boostedFeedGuid(split),
        remote_item_guid: split.remoteItem?.itemGuid,
        ts: 0,
        // The per-track amount the listener typed (bLIP-10), not the
        // artist's share — the show leg below carries the same number.
        value_msat_total: sats * 1000,
        message: boostMsg || undefined,
        sender_name: senderName,
        sender_id: anonymous ? undefined : identity?.pubkey,
        action: 'boost',
        uuid: randomId(),
        nostr: shareNostr,
      };
      const legs: BoostResult[] = [];
      const settle = () => setProgress((prev) => [...prev, { index: i, results: legs }]);
      try {
        // `payable`, not `trackSats > 0`. A window with remotePercentage="0"
        // makes this leg 0 sats, and payableSplit's no-one-can-be-paid arm
        // hands back EVERY artist with an all-zero split — sending that group
        // puts a ✓ and a StoredBoost leg against each of them for a payment
        // nobody attempted, while the show takes the whole amount.
        if (track.payable) {
          const results = await sendBoost({
            // Trimmed to the payees this share can actually reach, exactly like
            // the host leg below. Handing over `split.value!` whole would
            // re-split inside sendBoost across payees it cannot pay, and a
            // 0-sat leg reports as ✓. Same object the row rendered.
            value: { ...split.value!, recipients: track.recipients },
            totalSats: track.sats,
            boostagram: trackBoostagram,
            // The episode's own feed, for an LNURL leg's BoostBox record — the
            // one that holds `episode_guid`, never the track in remote_*.
            feedGuid: episode.podcastGuid ?? podcast.podcastGuid,
            boostLink,
            rail,
            payer,
          });
          legs.push(...results);
          paidSats += results.filter((r) => r?.ok).reduce((sum, r) => sum + r.sats, 0);
          if (paidAny(results)) {
            const stored: StoredBoost = {
              uuid: trackBoostagram.uuid!,
              ts: Date.now(),
              podcastTitle: podcast.title,
              podcastId: podcast.id,
              podcastGuid: podcast.podcastGuid,
              podcastImage: split.image ?? episode.image ?? podcast.image,
              episodeTitle: episode.title,
              episodeGuid: episode.guid,
              sats: track.sats,
              message: boostMsg || undefined,
              senderName,
              legs: storedBoostLegs(results),
            };
            storage.boosts.add(identity?.npub, stored);
            bumpBoosts();
            successfulIdx.push(i);
          }
        }
      } catch (e) {
        if (cancelled.current) return;
        // The show's share of this track is not tried after this, as before.
        const why = getErrorMessage(e, 'boost failed');
        if (!legs.length) legs.push(...unsentLegs(track.recipients, track.splits, why));
        legs.push(...unsentLegs(host.recipients, host.splits, why));
        settle();
        continue;
      }

      // Per-track host leg. Each one carries the same remote_* tags as its
      // sibling track leg so the host can see which track triggered it in
      // their boostagram log. `host.payable` covers every skip this used to
      // list separately — remotePct === 100 (no host share), a share that
      // rounded to 0, and a block with nobody who can receive it — and it is
      // the SAME object the row rendered, so the two cannot disagree.
      if (host.payable && hasValueRecipients(hostValue) && !cancelled.current) {
        const hostBoostagram: Boostagram = {
          app_name: BRAND.wireName,
          app_version: '0.1.0',
          podcast: podcast.title,
          feedID: boostFeedId(podcast, episode),
          url: boostagramFeedUrl(podcast, COMMUNITY_FEED_PREFIX),
          episode: episode.title,
          itemID: boostItemId(episode),
          episode_guid: episode.guid,
          remote_feed_guid: boostedFeedGuid(split),
          remote_item_guid: split.remoteItem?.itemGuid,
          ts: 0,
          value_msat_total: sats * 1000,
          message: boostMsg || undefined,
          sender_name: senderName,
          sender_id: anonymous ? undefined : identity?.pubkey,
          action: 'boost',
          uuid: randomId(),
          nostr: shareNostr,
        };
        const before = legs.length;
        try {
          const hostResults = await sendBoost({
            // The trimmed set from the memo, NOT a second payableSplit call. A
            // per-track host share is arbitrarily small — 3 sats across four
            // payees leaves one at zero, and payOne reports a zero-sat leg as
            // ok:true, so the boost log recorded a payment nobody received. The
            // row above renders `host.sats`; computing the payees again here
            // would let what the screen claims drift from what goes out.
            // hostValue is non-null, guaranteed by hasValueRecipients above.
            value: { ...hostValue!, recipients: host.recipients },
            totalSats: host.sats,
            boostagram: hostBoostagram,
            feedGuid: episode.podcastGuid ?? podcast.podcastGuid,
            boostLink,
            rail,
            payer,
          });
          legs.push(...hostResults);
          paidSats += hostResults.filter((r) => r?.ok).reduce((sum, r) => sum + r.sats, 0);
          if (paidAny(hostResults)) {
            const stored: StoredBoost = {
              uuid: hostBoostagram.uuid!,
              ts: Date.now(),
              podcastTitle: podcast.title,
              podcastId: podcast.id,
              podcastGuid: podcast.podcastGuid,
              podcastImage: episode.image ?? podcast.image,
              episodeTitle: episode.title,
              episodeGuid: episode.guid,
              sats: host.sats,
              message: boostMsg || undefined,
              senderName,
              legs: storedBoostLegs(hostResults),
            };
            storage.boosts.add(identity?.npub, stored);
            bumpBoosts();
          }
        } catch (e) {
          // Non-fatal — the track leg may have already paid — but not silent.
          const why = getErrorMessage(e, "the show's share could not be sent");
          if (legs.length === before) legs.push(...unsentLegs(host.recipients, host.splits, why));
        }
      }

      if (cancelled.current) return;
      settle();
    }

    setRunning(false);
    setDone(true);

    // <BoostModal>'s rule: most of the sats arrived.
    if (boostCelebrates(paidSats, sats * splits.length)) {
      fireConfetti();
      playBoostSound({ appIsPlaying: useApp.getState().isPlaying });
    }
    if (successfulIdx.length > 0 && rail) recordLastRail(rail, identity, !shareNostr);

    // Single summary note covering all successful tracks. Gated on the
    // share-on-Nostr toggle and at least one paid leg — matches BoostModal's
    // "don't pollute the network with failed-only boosts" rule.
    if (cancelled.current) return;
    if (!shareNostr || successfulIdx.length === 0) return;

    const totalSats = successfulIdx.length * sats;
    const trackList = successfulIdx
      .map((i) => splits[i].title)
      .filter((t): t is string => !!t);

    const summaryBoostagram: Boostagram = {
      app_name: BRAND.wireName,
      app_version: '0.1.0',
      podcast: podcast.title,
      feedID: boostFeedId(podcast, episode),
      url: boostagramFeedUrl(podcast, COMMUNITY_FEED_PREFIX),
      episode: episode.title,
      itemID: boostItemId(episode),
      episode_guid: episode.guid,
      ts: 0,
      value_msat_total: totalSats * 1000,
      message: boostMsg || undefined,
      sender_name: senderName,
      sender_id: anonymous ? undefined : identity?.pubkey,
      action: 'boost',
      uuid: randomId(),
      nostr: shareNostr,
    };

    // In the NOTE's words: its brand's default sender name (see `ctx` above).
    // `senderName` stays on the wire.
    const noteSenderName = resolveSenderName(name, anonymous, noteBrand);
    const lines: string[] = ['⚡ Boost ⚡', ''];
    if (boostMsg.trim()) lines.push(boostMsg.trim(), '');
    // Mirrors formatContent's attribution line, off the same anonymity rule the
    // boostagrams' `senderName` follows (in the note's brand) — so an anonymous
    // summary note reads as the default name rather than attributing itself
    // back to the user.
    // The reconcilable half, and the reason this line changed. This note is the
    // ONLY artifact carrying the album total; every wire record carries ONE
    // track's amount (`value_msat_total` is the per-track `sats` on both of its
    // groups, bLIP-10), and nothing in a boostagram says it is 1 of N. So a
    // reader holding both saw `totalSats` here and one track's amount there and
    // read the difference as sats that never left — reported as a boost that
    // "only sent 10%" of a ten-track album.
    //
    // It names the ARTIST's share, never `sats`. A feed taking a host share
    // pays each artist floor(sats × remotePercentage / 100), and THAT is what
    // their legs' `value_msat` adds up to: `(1000 each)` against 900 sats
    // received leaves the reader in front of the same 10% gap this line exists to
    // close. The show's half is named too, so the two account for the whole.
    //
    // Omitted when the paid tracks divide differently from one another — a
    // per-track `remotePercentage` makes that ordinary, and one number cannot
    // describe them. Singular tracks skip it: "100 sats to 1 track (100 each)" reads
    // as a fault.
    const paidLegs = successfulIdx.map((i) => trackLegs[i]);
    const uniform = paidLegs.length > 1 && paidLegs.every(
      (l) => l.track.sats === paidLegs[0].track.sats && l.host.sats === paidLegs[0].host.sats,
    ) ? paidLegs[0] : null;
    const each = !uniform
      ? ''
      : uniform.host.sats > 0
        ? ` (${uniform.track.sats} to the artist + ${uniform.host.sats} to the show, each)`
        : ` (${uniform.track.sats} each)`;
    // The same order as every other note's sentence (`boostSentence`): the
    // sats, WHAT they went to, then where it was found — and every name cleaned
    // to one line, since the site signs this note for a signed-out user. In
    // the NOTE's words: its brand's default sender name and its app
    // (`noteAppName` in boost-notes.ts makes the same choice for the tag).
    lines.push(...boostAllLines({
      sender: noteSenderName,
      sats: totalSats,
      count: successfulIdx.length,
      showTitle: podcast.title,
      each,
      tracks: trackList,
      via: noteBrand.id === BRAND.id ? summaryBoostagram.app_name : noteBrand.wireName,
    }));
    const contentOverride = lines.join('\n');

    // A summary receipt an attempt has already published. RETRY NOTE quotes it
    // rather than minting a second: two receipts for one boost would count its
    // sats twice wherever receipts are summed.
    let summaryReceipt: QuotedZapReceipt | null = null;
    // A site-signed summary's progress (lib/site-stamp.ts): the template, the
    // paid stamp and the signed event, so RETRY NOTE never pays a second stamp.
    // The stamp goes out on the rail the boosts paid on.
    const siteNote: SiteNoteState<Event> = {};
    const stampRail = rail;
    // The note step as a function, so RETRY NOTE can run it again with a fresh
    // signer check — the check this attempt used is the one that failed.
    const postSummary = async (check: Promise<SignerCheck> | null): Promise<void> => {
      setPubState({ kind: 'publishing' });
      // Once per failure — a second tap landing before the re-render would sign
      // and publish the note twice.
      let pressed = false;
      const retry = () => {
        if (pressed) return;
        pressed = true;
        void postSummary(selfSigned ? checkSignerLink() : null);
      };
      // ASK BEFORE SIGNING — see <BoostModal>'s `maybePublishNote`: on a link
      // that cannot answer, both signatures below would each wait out 40 s and
      // fail with "timed out".
      if (check) {
        const c = await check;
        if (cancelled.current) return;
        if (c.kind !== 'ok') {
          setPubState({ kind: 'error', message: signerCheckMessage(c), retry: c.kind === 'ended' ? undefined : retry });
          return;
        }
      }
      // `results: []` on purpose: the summary's `amount` comes from
      // `value_msat_total`. The ONE receipt it quotes is the site-signed summary
      // for `paidSats` — the album's settled total, so what Fountain renders is
      // the figure the note states, not one track's leg. Per-leg receipts are
      // never waited for or quoted (a 4-second wait here once dropped the note
      // when × was pressed during it). Null quotes nothing; nothing throws.
      // Every posting boost, self or site — see <BoostModal> for the rule.
      summaryReceipt ??= await mintSummaryReceipt({
        paidSats, refs: hostRefs, relays,
        as: identity && shareAs === 'self' && activeNostr() ? 'self' : 'site',
        brand: noteBrand,
      });
      try {
        // User's own key only when signed in AND they picked "Post to my Nostr
        // feed"; otherwise the site's Nostr identity (signed out, or the
        // signed-in "Post via boostmebitch.com" choice).
        let notice: string | undefined;
        let note;
        if (identity && shareAs === 'self') {
          note = await publishBoostNote({
            podcast, episode, boostagram: summaryBoostagram, results: [], author: identity, contentOverride,
            mentions, summaryReceipt: summaryReceipt ?? undefined,
            brand: noteBrand, senderName: noteSenderName,
          });
        } else {
          // A note in Buddy's words asks the Buddy deploy for its stamp and
          // its signature (publishBoostNoteViaSite).
          const r = await publishBoostNoteViaSite({
            podcast, episode, boostagram: summaryBoostagram, results: [], contentOverride,
            mentions, summaryReceipt: summaryReceipt ?? undefined,
            brand: noteBrand, senderName: noteSenderName,
          }, {
            // No rail means nothing to pay with: the ladder signs one-time.
            payStamp: (bolt11, sats) => (stampRail ? payStampInvoice(stampRail, bolt11, sats, payer) : Promise.reject(new Error('no wallet'))),
            state: siteNote,
            onStamp: (sats) => { if (!cancelled.current) setPubState({ kind: 'publishing', step: 'stamp', sats }); },
          });
          note = r.note;
          if (r.signer === 'one-time' && r.why) {
            notice = `Posted from a one-time key, not ${noteBrand.displayName}: ${STAMP_FAILURE_TEXT[r.why]}.`;
          }
        }
        if (cancelled.current) return;
        setPubState({ kind: 'done', note, notice });
      } catch (e) {
        if (cancelled.current) return;
        setPubState({ kind: 'error', message: getErrorMessage(e, 'publish failed'), retry });
      }
    };
    await postSummary(signerCheck);
  }

  return (
    // Not dismissable while `running` — same reason as <BoostModal>: this one
    // walks a whole album's tracks sequentially, so losing the per-track rows
    // mid-run hides the most sats of any modal here.
    //
    // Same stable scrollbar gutter as BoostModal: per-track progress rows
    // appear dynamically and would otherwise jitter the width.
    <ModalShell
      onClose={onClose}
      label={`Boost all tracks — ${podcast.title}`}
      className="w-full max-w-xl [scrollbar-gutter:stable]"
      dismissable={!running}
      closeButton
    >

        <div className="p-5 border-b border-bone/15">
          <div className="stamp text-bolt border-bolt/60 mb-2">⚡ BOOST ALL TRACKS</div>
          <h3 className="font-display text-2xl leading-tight break-words">{episode.title}</h3>
          <p className="text-xs text-muted mt-1 break-words">{podcast.title}</p>
        </div>

        <OutcomeLine outcome={outcome} />

        <div className="p-5 space-y-4">

          {/* The same control as <BoostModal>'s, for the same reason: the
              instruction it replaces pointed at "⚡ Connect wallet (top right)",
              a control in <AppHeader>, which the fullscreen player covers and
              several routes do not render. `useWalletFirst` has already opened
              the wallet once; this is the way back after a dismissal. */}
          {!rail && (
            <button
              type="button"
              onClick={() => setWalletOpen(true)}
              className="btn-mini w-full justify-center border-nostr/60 text-nostr hover:border-nostr hover:text-nostr"
            >
              ⚡ NO WALLET — CONNECT ONE
            </button>
          )}

          <RailPicker rail={rail} onChange={setRail} />
          {/* Before the tap only: once a send has run, its own per-leg result
              is the answer, and this would repeat it. */}
          {!done && !running && <WalletRelayNotice wallet={wallet} />}

          {/* "per track", not the single modal's "Amount to send". This is the
              one surface that MULTIPLIES the typed number by the track count,
              and the only other disclosure — the `n × sats = total` footer line
              — is gated behind `loadState === 'ready' && splits.length > 0`, so
              it says nothing while the tracks resolve. Reported as a boost that
              "only sent 10%": the album note carries `n × sats` while each
              track's boostagram carries one track's share, and nothing on
              screen connected the two numbers. */}
          <AmountInput
            sats={sats}
            onChange={setSats}
            label="Amount per track (sats)"
            // Locked while the loop runs: every row's figures are derived from
            // `sats` at render time, while go() pays from the closure it
            // captured at the tap. An edit mid-run repainted all N rows with
            // numbers that differ from the sats going out — and the ✓ glyphs
            // land beside those rows as each track settles. Those glyphs and
            // the line at the top stay after the send, so the lock does too.
            disabled={running || done}
            defaultKind="boostAll"
          />
          {!running && !done && (
            <KeysendNotice rail={rail} legs={trackLegs.flatMap(({ track, host }) => [track, host])} totalSats={total} />
          )}

          {loadState === 'loading' && (
            <p className="text-muted text-sm">Loading tracks…</p>
          )}
          {loadState === 'error' && (
            <p className="text-nostr/80 text-sm">Could not load track data. Try again later.</p>
          )}
          {loadState === 'ready' && splits.length === 0 && (
            <p className="text-muted text-sm">
              {totalSplits > 0
                ? `${totalSplits} track${totalSplits === 1 ? '' : 's'} listed in the RSS feed, but Podcast Index couldn't resolve any of their value blocks.`
                : 'No resolvable value blocks found for this episode.'}
            </p>
          )}
          {loadState === 'ready' && splits.length > 0 && (
            <div>
              <p className="text-[11px] uppercase tracking-widest text-muted mb-2">
                Tracks ({splits.length}
                {totalSplits > splits.length && ` of ${totalSplits} — ${totalSplits - splits.length} unresolved`})
              </p>
              <ul className="space-y-2">
                {splits.map((split, i) => {
                  const result = progressByIndex.get(i);
                  const short = result ? boostOutcome(result.results, sats) : null;
                  return (
                    <li key={i} className="card p-3 flex items-center gap-3">
                      <PodcastCover
                        image={split.image}
                        title={split.title ?? `Track ${i + 1}`}
                        seed={split.remoteItem?.itemGuid ?? String(i)}
                        className="w-10 h-10 flex-shrink-0 text-xs border border-bone/20"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="text-sm font-medium truncate">
                          {split.title ?? `Track ${i + 1}`}
                        </div>
                        <div className="text-xs text-muted">
                          {trackLegs[i].track.listed} recipient
                          {trackLegs[i].track.listed !== 1 ? 's' : ''}
                          {split.duration ? ` · ${Math.round(split.duration / 60)}m` : ''}
                        </div>
                        {/* The count above is what the FEED lists. Say when this
                            track's share cannot reach all of them, rather than
                            leaving a payee silently absent from a number
                            somebody is reading to check where their money went.
                            The SAME component <BoostModal> uses: three
                            hand-written copies of this sentence had drifted into
                            three wordings for one fact. A count and a reason —
                            naming each artist across N tracks would be a wall of
                            text. */}
                        <DroppedPayees
                          leg={trackLegs[i].track}
                          amount={sats}
                          label={split.title ?? `track ${i + 1}`}
                          className="text-[11px] text-muted"
                        />
                        {/* How this track's amount divides. <BoostModal> shows
                            the same fact as two <SplitsPreview> cards; this
                            modal showed it nowhere, so a listener could not
                            learn that a show taking 10% of a track boost would
                            take 10% of theirs until a boost bot read out a
                            number they did not expect. That is what the "it
                            only sent 10%" report turned out to be, and the sats
                            were never missing.
                            Gated on the host leg's `payable`, never on
                            `remotePercentage`: splitTrackAndHost returns 0 when
                            the show has no block to pay, and a row promising a
                            share that will not be sent is the same silent
                            omission pointed the other way. The show is NAMED,
                            because the listener is reading this to decide
                            whether the division is what they want.
                            The track half names the MEDIUM's word, not "artist":
                            the row above may say "4 recipients", so naming one
                            artist put three recipient counts on one row. */}
                        {trackLegs[i].host.payable && (
                          <div className="text-[11px] text-muted truncate">
                            {trackLegs[i].track.sats.toLocaleString()} → {targetWord('item', podcast).toLowerCase()}
                            {' '}· {trackLegs[i].host.sats.toLocaleString()} → {podcast.title}
                          </div>
                        )}
                        {/* The show's own dropped payees. Its share is the
                            arbitrarily small one, so it is the leg most likely
                            to have some — and it was the half with no sentence
                            on this screen at all. Gated on `payable` like the
                            line above: a 100%-to-track window leaves the show
                            nothing BY DESIGN, and saying so on every row of an
                            ordinary album is noise, not disclosure. */}
                        {trackLegs[i].host.payable && (
                          <DroppedPayees
                            leg={trackLegs[i].host}
                            amount={sats}
                            label={podcast.title}
                            className="text-[11px] text-muted"
                          />
                        )}
                        {short && (
                          <div className="text-[11px] text-bone" data-track-outcome>{boostOutcomeSats(short)}</div>
                        )}
                      </div>
                      {result && (
                        <LegStatusGlyph ok={paidInFull(result)} indeterminate={!!short?.unconfirmed.length} className="text-sm" />
                      )}
                      {running && !result && i >= (progress.length) && (
                        <span className="text-muted text-xs animate-pulse">…</span>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          {loadState === 'ready' && splits.length > 0 && (
            <>
              {/* The mention run is appended by withMentions AFTER
                  contentOverride, which is the one place this path and the
                  single-boost path converge — a mention added inside
                  formatContent would be silently missing from every summary. */}
              <MessageInput
                value={msg}
                onChange={setMsg}
                mentions={mentions}
                onMentionsChange={setMentions}
                feedNpubs={feedNpubs}
                willNotify={!!identity && shareAs === 'self'}
                maxLength={msgMax}
              />
              {msgTooLong && (
                <p className="text-[11px] text-nostr/80 -mt-2" role="status">
                  The message is {msgOver} character{msgOver === 1 ? '' : 's'} too long with the GIF. Shorten it or remove the GIF.
                </p>
              )}
              <GifPicker pick={gifPick} onChange={setGifPick} disabled={running || done} />
              <SenderName value={name} onChange={setName} anonymous={anonymous} />
              <ShareNostrPicker
                signedIn={!!identity}
                share={shareNostr}
                shareAs={shareAs}
                onShareChange={handleShareNostrChange}
                onShareAsChange={handleShareAsChange}
                noteNoun="One summary note"
                brand={noteBrand}
              />
            </>
          )}

          {done && (
            <div className="text-sm text-muted">
              {progress.filter(paidInFull).length} of {splits.length} tracks paid in full.
            </div>
          )}
          {/* Why, for each leg that did not pay: the same words as <BoostModal>.
              They were nowhere on this sheet. No RETRY here. */}
          {outcome && <LightningStatus results={allResults} totalRecipients={allResults.length} />}
          <PaysAgain outcome={outcome} />

          <PublishStatus state={pubState} />

        </div>

        <div className="p-5 border-t border-bone/15 sticky bottom-0 bg-ink">
          {/* Beside the button that it shuts, and always there, so a screen reader hears it when
              it fills: <BoostModal>'s line. */}
          <p role="status" data-songs-changed className={songsLine ? 'mb-3 text-xs text-bone' : 'sr-only'}>{songsLine}</p>
          <div className="flex justify-between items-center gap-3">
            <button onClick={onClose} className="btn-ghost">{done ? 'Close' : 'Cancel'}</button>
            {/* `flex-wrap`, unlike the single modal's otherwise identical footer:
                this one carries a fourth item, the `n × sats = total` line, and
                the balance chip is `whitespace-nowrap` so nothing here can shrink.
                At 390px the four would overflow a modal that cannot scroll
                sideways, putting the BOOST button off-screen. */}
            <div className="flex flex-wrap justify-end items-center gap-3">
              {!done && loadState === 'ready' && splits.length > 0 && (
                <>
                  {total > 0 && (
                    <span className="text-bolt text-sm font-mono">
                      {splits.length} × {sats.toLocaleString()} = <span className="whitespace-nowrap">{fmtSats(total)}</span>
                    </span>
                  )}
                  {/* `total`, never `sats`. The single modal's chip tests the
                      number the user typed because that IS its spend; here the
                      spend is that number times the track count, so a chip on
                      `sats` would clear a boost the wallet goes on to refuse
                      part-way through — after some artists are already paid. */}
                  {rail && <BoostModalBalance amountSats={total} wallet={wallet} />}
                  {sats < MIN_BOOST_SATS && (
                    <span className="text-[11px] text-muted">min {MIN_BOOST_SATS} sats</span>
                  )}
                  <button
                    onClick={go}
                    disabled={!sendArm.armed || rereading || running || !rail || sats < MIN_BOOST_SATS || splits.length === 0 || msgTooLong}
                    className="btn-bolt disabled:opacity-40"
                  >
                    <BoltIcon />
                    {running
                      ? `${progress.length}/${splits.length}…`
                      : `Boost ${splits.length} tracks`}
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
    </ModalShell>
  );
}
