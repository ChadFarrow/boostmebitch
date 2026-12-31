'use client';
import { memo, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import {
  isPodcastComment,
  LocalNoteSink,
  mutedWordHit,
  noteFromEvent,
  notePerson,
  NotesOfShow,
  resolvePublishRelays,
  shortNpub,
  SpamReplies,
  spamReplyIdsIn,
  type DiscoveredNote,
} from '@/lib/nostr';
import { publishQuoteRepost, publishReply, publishRepost } from '@/lib/nostr/interactions';
import { MessageInput } from './message-input';
import type { MentionNpub } from '@/lib/nostr/mention-tags';
import { announcedBoost } from '@/lib/nostr/boost-echo';
import { threadRootId } from '@/lib/nostr/thread-tags';
import { offersZap } from '@/lib/nostr/zap-request';
import { ZapDialog } from './zap-dialog';
import { clipNoteText, clipOfNote, noteFiles } from '@/lib/nostr/clip-event';
import { CLIP_EVENTS_ON } from '@/lib/clips-flag';
import { clipRangeLabel } from '@/lib/community/clip-rules';
import { ClipNoteCard } from './clips/clip-note-card';
import { useApp } from '@/lib/store';
import { loadEpisodeFromFeed } from '@/lib/podcast-meta';
import type { Episode, Podcast } from '@/lib/types';
import { episodeLinkInNote, landingLinksInNote, getErrorMessage, noteNamesClient, withoutSiteDomainLine } from '@/lib/util';
import { BRANDS } from '@/lib/brand';
import { extractImages, fmtSats, removeUrl, renderNostrText, timeAgo } from '@/lib/format';
import { isShowRoute } from '@/lib/tabs';
import { Avatar } from './avatar';
import { PodcastCover } from './podcast-cover';
import { FollowButton } from './follow-button';
import { BlockButton } from './block-button';
import { NoteEpisodeCard, NoteEpisodeControls } from './note-episode-card';

type ActionState = 'idle' | 'busy' | 'done' | 'error';

/**
 * The `client` tag values this app publishes under, both brands.
 *
 * Derived from the table rather than written out: one repo builds two deploys,
 * and a reader signed into either can see the other's notes on the same global
 * feed. Hard-coding a name here would leave the other brand's boosts rendering
 * as the untouched wall of magenta this exists to remove — and would put the
 * other brand's word in a file `check:brand` reads.
 */
const OUR_CLIENTS = new Set(Object.values(BRANDS).map((b) => b.wireName));
const OUR_ORIGINS = new Set(Object.values(BRANDS).map((b) => b.origin));
/**
 * Our hosts, the way a boost note's body names our site (`withoutSiteDomainLine`):
 * the builder writes the origin's host (`www.…`), and the bare domain is here
 * too so the card does not depend on which of the two it chose.
 */
const OUR_DOMAINS = Object.values(BRANDS).flatMap((b) => [new URL(b.origin).host, b.domain]);

/**
 * Is this URL one of our own boost banners?
 *
 * Host AND exact pathname, never `includes('/api/og/boost.png')`: the argument
 * is a URL out of a stranger's note, and a substring test says yes to
 * `https://evil.example/api/og/boost.png` — which would let any author delete
 * their own picture from our render by naming it. Harmless today and exactly
 * the shape that stops being harmless later.
 *
 * The path is safe to match on because it can never move: every boost note ever
 * published writes it into a signed kind:1, so it is a permanent public
 * contract (see docs/nostr.md).
 */
function isBoostBanner(raw: string): boolean {
  try {
    const u = new URL(raw);
    return OUR_ORIGINS.has(u.origin) && u.pathname === '/api/og/boost.png';
  } catch {
    return false;
  }
}

/**
 * Single Nostr note card with an action bar (reply / repost / quote / zap).
 * `podcast` is the show this note references — if provided, a small
 * "→ podcast title" line renders under the author header. The per-podcast
 * feed leaves it out since every card on that surface is about the same show.
 *
 * `episode` is the item the note's `podcast:item:guid:` tag names, resolved by
 * the feed surface. It renders to the right of the show on that same line and
 * opens the episode page, so a boost can be followed to the thing that was
 * boosted rather than only to its show. Requires `podcast` — the episode is
 * fetched out of the show's own feed, and the show has to be selected first
 * either way (see the click handler).
 *
 * `repostedIds` is the set of note ids the signed-in viewer has previously
 * reposted (kind:6 events) — used to seed the repost button into its "done"
 * state across reloads. The same set is threaded down through nested replies.
 *
 * `threadAbove` is the id of the note that started the thread this card is
 * nested in, from the card it is nested under: null when that card does not know
 * it. A top-level card leaves it out, and that is not the same (`threadRootId`).
 */
function NoteCardImpl({
  note,
  podcast,
  episode,
  repostedIds,
  depth = 0,
  threadAbove,
}: {
  note: DiscoveredNote;
  podcast?: Podcast | null;
  episode?: Episode | null;
  repostedIds?: Set<string>;
  depth?: number;
  threadAbove?: string | null;
}) {
  const identity = useApp((s) => s.identity);
  // Everything on this card that means a PERSON reads this, never `note.pubkey` or
  // `rawEvent.pubkey`: a zap receipt is signed by a Lightning server, and ⚡ zap paid that
  // server until 2026-12-24. Null: a receipt that names nobody.
  const person = useMemo(() => notePerson(note), [note]);
  const personKey = person?.pubkey ?? note.pubkey;
  const zappable = offersZap(note.rawEvent, person);
  // BOOLEANS, not the Set. This card is `memo`'d and a feed renders hundreds of
  // them, but selecting `mutedPubkeys` itself handed every card a new reference
  // on every hydrate and every mute toggle — so the memo was defeated by the one
  // value that changes least often and matters to the fewest cards. The store
  // subscription bypasses `memo` by design (CLAUDE.md: store-driven values stay
  // read via `useApp` selectors INSIDE the component), which is exactly why the
  // selector has to narrow.
  //
  // `<FavHeart>` is the reference for this: it selects booleans at all five
  // variants for the same reason.
  const authorMuted = useApp((s) => s.mutedPubkeys.has(personKey));
  // The viewer's NIP-51 `word` mutes. The ARRAY is selected, not a per-note
  // answer: `setMutes` keeps its reference until the words change, so this is
  // one re-render per real change, and the text scan runs in the memo below
  // rather than on every store update.
  const mutedWords = useApp((s) => s.mutedWords);
  const wordMuted = useMemo(() => mutedWordHit(note.content, mutedWords), [note.content, mutedWords]);
  const isMuted = authorMuted || wordMuted;
  // The replies need per-reply answers, so this narrows to a stable STRING —
  // which of this note's replies are muted — rather than to the whole Set. A
  // mute of somebody who is not in this thread leaves it byte-identical, so
  // Zustand's `===` comparison stops the re-render at the selector.
  const mutedReplyKey = useApp((s) =>
    (note.replies ?? [])
      .filter((r) => s.mutedPubkeys.has(r.pubkey))
      .map((r) => r.pubkey)
      .sort()
      .join(','),
  );
  // The feed's spam fold set (`SpamReplies`, docs/nostr.md "Spam replies").
  // Outside a feed that provides one, a TOP-LEVEL card counts over its own
  // thread and hands the answer down to its replies through the same context.
  const feedSpam = useContext(SpamReplies);
  const ofShow = useContext(NotesOfShow);
  const ownSpam = useMemo(
    () => (feedSpam || depth > 0 ? null : spamReplyIdsIn([note])),
    [feedSpam, depth, note],
  );
  const spamIds = feedSpam ?? ownSpam;
  const [showSpam, setShowSpam] = useState(false);
  // The "Hide likely spam" switch of Settings, ON by default (Chad,
  // 2026-11-29: the fold box sat under every other post during the airdrop
  // wave). On: a marked reply and its fold box are not rendered at all. Off:
  // the fold below. Read HERE, through a selector, so every surface that
  // renders a card follows it — the card is memoized and takes no prop for it.
  const hideSpam = useApp((s) => s.hideSpam);
  const selectPodcast = useApp((s) => s.selectPodcast);
  const openEpisode = useApp((s) => s.openEpisode);
  const syncSelectedPodcast = useApp((s) => s.syncSelectedPodcast);
  const name = person
    ? person.profile?.display_name?.trim() || person.profile?.name?.trim() || shortNpub(person.npub)
    : 'Unknown sender';
  // Memoised: this card is `memo`'d, but `mutedPubkeys` changes identity on
  // every hydrate and there is one of these per note in a feed.
  // A muted author or a muted word takes a reply out altogether, as before; a
  // reply the spam rule marks goes to `spamReplies`, which renders behind the
  // fold only while the viewer has turned "Hide likely spam" off (`hideSpam`).
  const { visibleReplies, spamReplies } = useMemo(() => {
    const muted = mutedReplyKey ? new Set(mutedReplyKey.split(',')) : null;
    const kept = (note.replies ?? []).filter((r) =>
      !(muted?.has(r.pubkey)) && !mutedWordHit(r.content, mutedWords));
    if (!spamIds?.size) return { visibleReplies: kept, spamReplies: [] as DiscoveredNote[] };
    return {
      visibleReplies: kept.filter((r) => !spamIds.has(r.id)),
      spamReplies: kept.filter((r) => spamIds.has(r.id)),
    };
  }, [note.replies, mutedReplyKey, mutedWords, spamIds]);
  const sats =
    note.amountMsat && note.amountMsat > 0
      ? Math.round(note.amountMsat / 1000)
      : null;
  // No `stripNostrUris` here any more, and its absence is the point.
  //
  // It used to run over every body, which meant a boost note's trailing
  // `nostr:npub…` run — the mentions buildBoostNoteTemplate writes — was
  // deleted before anything saw it. Every other client rendered "@alice" and
  // this one rendered nothing, so a sender who @mentioned somebody saw no trace
  // of it in our own feed and had every reason to think the feature was broken.
  //
  // Person refs now become @name via renderNostrText below. It still drops
  // nevent/note/naddr, which is what the strip was really for: those name a
  // thing we cannot describe, and a raw bech32 blob is worse than silence.
  const { body: rawBody, images: contentImages } = extractImages(note.content);
  /**
   * Does this note link the episode it is tagged with, and did both halves
   * resolve? Then <NoteEpisodeCard> unfurls it below, and the URL comes OUT of
   * the body — the card restates the destination, so leaving the raw link under
   * it prints the same fact twice, once as a wall of magenta.
   *
   * `rawEvent.tags` rather than the parsed `podcastGuid`/`episodeGuids`: the
   * answer needs the third slot of each `i` tag (NIP-73's URL hint), which the
   * parsed shape does not keep. Guarded because a note restored from a
   * localStorage cache written before `rawEvent` existed has none.
   *
   * **The gate is the SHOW, not the item.** It used to be both, and that quietly
   * turned a presentation decision into a Podcast Index availability decision:
   * PI answers "not found" for a `<podcast:liveItem>` and for anything it has
   * not crawled, and `episodeRefOf` never even asks when a note tags more than
   * one item guid — so a note pointing at a Fountain episode kept three lines of
   * magenta URL while the note above it, on a feed PI happened to hold, unfurled
   * correctly. Same feature, same link, opposite result, decided by data neither
   * the reader nor the author can see. `<NoteEpisodeCard>` now names the show
   * when that is all we resolved; it never invents an episode.
   */
  const episodeLink = episodeLinkInNote(note.rawEvent?.tags ?? [], rawBody);
  /**
   * A boost note THIS APP wrote, and therefore the one note on the feed whose
   * body text we are restating rather than quoting.
   *
   * `formatContent` prints a listen link and an in-app deep link; on a phone
   * those wrap to four magenta lines under a card already naming the show, the
   * episode and the sats. Measured across 148 of these on the live relays on
   * 2026-08-30: every one carried three body URLs, and the third — the boost
   * banner — was already being pulled out by `extractImages` and drawn.
   *
   * **The `client` tag is not a trust claim and nothing here treats it as one.**
   * Anyone can publish a kind:1 wearing it. All it buys is (a) hiding text that
   * note printed itself and (b) drawing the card from `useNoteMeta`'s Podcast
   * Index lookup of the note's own `i` tags — which is the same data the
   * one-line label already showed for exactly these notes. **No href is passed**,
   * so this path never puts an author-chosen URL under a show's artwork, which
   * is the thing `isPodcastAppUrl`'s host allowlist exists to prevent.
   */
  const ourNote = note.isBoost && !!note.client && OUR_CLIENTS.has(note.client);
  /**
   * Does the card unfurl, and does it carry an outbound link?
   *
   * Two questions, and they used to be one variable. A third-party note answers
   * both with the same URL. Ours answers the first with "yes, because we wrote
   * the note" and the second with "nothing" — a footnote reading
   * `boostmebitch.com ↗` on boostmebitch.com points at the page you are on.
   *
   * `rawEvent.tags` rather than the parsed `podcastGuid`/`episodeGuids`: the
   * answer needs the third slot of each `i` tag (NIP-73's URL hint), which the
   * parsed shape does not keep. Guarded because a note restored from a
   * localStorage cache written before `rawEvent` existed has none.
   *
   * **The gate is the SHOW, not the item.** It used to be both, and that quietly
   * turned a presentation decision into a Podcast Index availability decision:
   * PI answers "not found" for a `<podcast:liveItem>` and for anything it has
   * not crawled, and `episodeRefOf` never even asks when a note tags more than
   * one item guid — so a note pointing at a Fountain episode kept three lines of
   * magenta URL while the note above it, on a feed PI happened to hold, unfurled
   * correctly. Same feature, same link, opposite result, decided by data neither
   * the reader nor the author can see. `<NoteEpisodeCard>` now names the show
   * when that is all we resolved; it never invents an episode.
   */
  const unfurl = !!podcast && (!!episodeLink || ourNote);
  const cardHref = podcast ? episodeLink : null;
  // The card restates the destination, so leaving the raw link under it prints
  // the same fact twice, once as a wall of magenta. For our own notes that is
  // both landing links, which the note names in its own `r` tags — or, since
  // 2026-11-22, the one line naming this site by its host.
  const withoutLinks = (ourNote ? landingLinksInNote(note.rawEvent?.tags ?? [], rawBody) : [])
    .reduce((text, url) => removeUrl(text, url), cardHref ? removeUrl(rawBody, cardHref) : rawBody);
  // The stretch this note names in a `clip` tag (this app's clip notes, Hopp's). The card shows
  // its title, its times and its page, so those lines come out of the text. A boost is never a clip.
  // ONLY A CLIP OF THE SHOW ON SCREEN (`NotesOfShow`). In a list of no show, that is the show
  // this card names ("→ show", or its episode card); a reply there names none, so it has no ▶.
  const clipTag = CLIP_EVENTS_ON && !note.isBoost ? clipOfNote(note.rawEvent) : null;
  const shownShow = ofShow === undefined ? (depth ? null : podcast?.podcastGuid) : ofShow;
  const clip = clipTag && shownShow?.toLowerCase() === clipTag.feedGuid ? clipTag : null;
  const clipText = clip ? clipNoteText(withoutLinks, clipRangeLabel(clip.startSec, clip.endSec), noteFiles(note.rawEvent?.tags)) : null;
  const contentBody = clipText ? clipText.rest : ourNote ? withoutSiteDomainLine(withoutLinks, OUR_DOMAINS) : withoutLinks;
  /**
   * The boost banner goes when the card is showing, and ONLY then.
   *
   * It exists so a client with no card of its own draws a picture — which is
   * every other client, and the reason the route's URL is a permanent contract.
   * Here it states the artwork, the show, the episode and the sats a second
   * time, directly above a card carrying all four and a favorite heart. On a
   * note whose show did not resolve there is no card, so the banner stays: it
   * is then the only thing on screen naming what was boosted.
   *
   * It goes also from a website's note that stands in for a bot's (`noBanner`,
   * `dropBoostEchoes`): anybody can have an address with another picture signed.
   */
  const images = unfurl || note.noBanner ? contentImages.filter((u) => !isBoostBanner(u)) : contentImages;

  // A STRING, so a nested card's memo holds. Handed to the replies below: a
  // reply this app wrote before 2026-12-24 names its parent only, and the tree
  // on the screen is what knows its root. `rawEvent` is missing on a note from a
  // cache older than the field.
  const threadRoot = note.rawEvent ? threadRootId(note.rawEvent, threadAbove) : null;
  // An answer that came here off a hidden bot card keeps the root it has (`dropBoostEchoes`).
  const aboveOf = (r: DiscoveredNote) => (r.movedFrom === undefined ? threadRoot : r.movedFrom);

  const [composerMode, setComposerMode] = useState<'reply' | 'quote' | null>(null);
  const [composerDraft, setComposerDraft] = useState('');
  // Identity lives HERE, not in the text. What the user sees is `@name`;
  // what the event carries is a `p` tag and a `nostr:npub…` ref, and the two
  // are joined by `inlineMentions` at publish time. Keeping the npub out of
  // the textarea is what lets someone edit the sentence around a mention
  // without breaking it.
  const [composerMentions, setComposerMentions] = useState<MentionNpub[]>([]);
  const [composerState, setComposerState] = useState<ActionState>('idle');
  /** CANCEL ends a send that the signer has not answered. */
  const composerStop = useRef<AbortController | null>(null);
  const [composerErr, setComposerErr] = useState<string | null>(null);
  // The feed this card sits in, if any. Without it a reply published here
  // showed up only after a manual refresh. See LocalNoteSink.
  const addLocal = useContext(LocalNoteSink);

  const alreadyReposted = repostedIds?.has(note.id) ?? false;
  const [repostState, setRepostState] = useState<ActionState>(
    alreadyReposted ? 'done' : 'idle',
  );
  const [repostErr, setRepostErr] = useState<string | null>(null);

  // Promote idle → done if the persisted set arrives after mount (login race
  // or async useViewerReposts resolution). Don't downgrade — once the user has
  // pressed repost in this session we always show 'done'.
  useEffect(() => {
    if (alreadyReposted && repostState === 'idle') setRepostState('done');
  }, [alreadyReposted, repostState]);

  const [zapOpen, setZapOpen] = useState(false);
  const router = useRouter();
  // The house pattern (tab-bar.tsx), not `window.location.pathname`: the
  // hook is SSR-safe and re-renders on a client navigation.
  const pathname = usePathname() ?? '/';

  function openShow(p: Podcast) {
    selectPodcast(p);
    // `selectedPodcast` is read by <HomePage>, and <HomePage> renders at `/`
    // and on the two detail routes (`isShowRoute`, lib/tabs.ts: a show page
    // under Music or Podcasts carries this card too, and opens the show in
    // place there, as `/` does). This card also renders on /npub/<npub>, where setting the store
    // changes nothing you can see — the tap scrolled to the top and did
    // otherwise NOTHING, with no error to notice. The selection is already in
    // the (in-memory) store and survives a client-side navigation, so go to the
    // view that reads it.
    if (!isShowRoute(pathname)) {
      // Record where we're leaving from, AFTER selectPodcast (which clears it),
      // so the show page's back control offers a return here instead of "back
      // to results" — a results list a visitor who arrived on /npub/<npub> has
      // never seen. The label can't be derived from the path, so it's named.
      useApp.getState().setShowOrigin({ path: pathname, label: 'boosts' });
      router.push('/');
    }
    window.scrollTo({ top: 0 });
  }

  /**
   * Open the boosted episode. Deliberately the same three steps
   * <FavoriteEpisodesList> takes, for the same reasons spelled out there: the
   * show goes up FIRST (it's what's on screen while the feed loads, it's where
   * we stay if the guid isn't in the feed, and `selectPodcast` clears
   * `selectedEpisode` so opening the episode before it would undo itself), the
   * real Episode comes out of `/api/feed` rather than the PI record this line
   * was labelled from (only the feed route carries the value block, show notes
   * and transcripts an episode page needs), and a second tap during the fetch
   * wins over a slow response.
   *
   * `episode` here is PI's indexed record — good enough to print a title and to
   * name a guid, not good enough to hand to the player or the boost modal.
   */
  async function openBoostedEpisode(p: Podcast, guid: string) {
    openShow(p);
    const loaded = await loadEpisodeFromFeed(p.id, guid);
    if (!loaded) return;
    const selected = useApp.getState().selectedPodcast;
    if (!selected || selected.id !== p.id) return;
    syncSelectedPodcast(loaded.podcast);
    if (loaded.episode) openEpisode(loaded.episode);
  }

  /**
   * Queue this note's episode, resolved the same way `openBoostedEpisode`
   * resolves it.
   *
   * **The `/api/feed` round trip is the point, not an overhead to optimise
   * away.** The episode this card was labelled from is PI's indexed record,
   * and only the feed route carries the value block. Queueing the PI record
   * would put an item in Up Next that plays and pays nobody — a boost button
   * with nothing to boost, and a streaming settle with no recipients, neither
   * of which says anything on screen.
   *
   * It is cheap in practice: `loadFeed` coalesces a request already in flight,
   * so queueing from a feed of notes about one show pays once.
   */
  async function queueBoostedEpisode(p: Podcast, guid: string): Promise<boolean> {
    const loaded = await loadEpisodeFromFeed(p.id, guid);
    if (!loaded?.episode) return false;
    return useApp.getState().enqueueEpisode(loaded.episode, loaded.podcast);
  }

  function openComposer(mode: 'reply' | 'quote') {
    // Its words are with the signer: a box that opens again with SEND on would send them twice.
    if (composerState === 'busy') return;
    setComposerMode((curr) => (curr === mode ? null : mode));
    setComposerErr(null);
    setComposerState('idle');
  }

  function closeComposer() {
    composerStop.current?.abort();
    setComposerMode(null);
    setComposerDraft('');
    setComposerMentions([]);
    setComposerErr(null);
    setComposerState('idle');
  }

  async function onSendComposer() {
    if (!identity || !composerMode) return;
    if (composerMode === 'reply' && !composerDraft.trim()) return;
    setComposerState('busy');
    setComposerErr(null);
    const { signal } = (composerStop.current = new AbortController());
    try {
      const relays = resolvePublishRelays(identity);
      if (composerMode === 'reply') {
        const { event } = await publishReply({
          parent: note.rawEvent,
          content: composerDraft.trim(),
          relays,
          mentions: composerMentions,
          threadAbove,
          signal,
        });
        addLocal?.(noteFromEvent(event, relays, identity.profile ?? null), note.id);
      } else {
        // A quote is a top-level note of its own (it inherits the NIP-73
        // tags), so it joins the list rather than this card's thread.
        const { event } = await publishQuoteRepost({
          parent: note.rawEvent,
          comment: composerDraft,
          relays,
          mentions: composerMentions,
          signal,
        });
        addLocal?.(noteFromEvent(event, relays, identity.profile ?? null));
      }
      if (signal.aborted) return; // the box was closed, and may hold other words by now
      setComposerState('done');
      closeComposer();
    } catch (e) {
      if (signal.aborted) return;
      setComposerErr(getErrorMessage(e, `${composerMode} failed`));
      setComposerState('error');
    }
  }

  async function onRepost() {
    if (!identity || repostState === 'busy' || repostState === 'done') return;
    setRepostState('busy');
    setRepostErr(null);
    try {
      await publishRepost({
        parent: note.rawEvent,
        relays: resolvePublishRelays(identity),
      });
      setRepostState('done');
    } catch (e) {
      setRepostErr(getErrorMessage(e, 'repost failed'));
      setRepostState('error');
    }
  }

  // Filter applied AFTER all hooks have run so the hook count stays
  // consistent across mute toggles. Returning null here is safe because every
  // hook above is already executed; the parent (feed surface or another
  // NoteCard's reply list) also filters so we usually don't even reach this.
  if (isMuted) return null;

  // Hoisted out of the JSX so the guid narrowing survives into the click
  // handler's closure — TS drops property narrowing on a parameter inside a
  // callback, and an episode with no guid can't be looked up in the feed.
  const episodeGuid = episode?.guid;

  const blockControl = (
    <BlockButton pubkey={person?.pubkey} name={name} className="text-muted hover:text-stop">
      ⊖ mute
    </BlockButton>
  );

  return (
    <div>
    <article data-note-id={note.id} className="card p-3 flex gap-3">
      <Avatar
        pubkey={personKey}
        picture={person?.profile?.picture}
        name={person ? person.profile?.display_name || person.profile?.name : name}
        className="w-9 h-9 rounded-full border border-bone/20 flex-shrink-0 text-sm"
      />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-x-2 gap-y-3 flex-wrap text-xs">
          {person ? (
            <>
              <a
                href={`https://njump.me/${encodeURIComponent(person.npub)}`}
                target="_blank"
                rel="noopener noreferrer"
                // `py-0.5`: a 24px target (WCAG 2.5.8), it was 20 (UI review, 2026-12-08).
                className="font-display text-sm text-bone hover:text-bolt truncate py-0.5"
                title={person.npub}
              >
                {name}
              </a>
              <FollowButton pubkey={person.pubkey} />
            </>
          ) : (
            <span className="font-display text-sm text-bone py-0.5" data-unknown-sender>{name}</span>
          )}
          <span className="text-muted">· {timeAgo(note.createdAt)}</span>
          {note.isBoost && sats !== null && (
            <span className="stamp text-bolt border-bolt/60">⚡ {fmtSats(sats)}</span>
          )}
          {/* `announcedBoost`: a show bot that states the boost in its text only. Its
              figure is another note's payment, so it is never drawn as a stamp. */}
          {sats === null && (note.isBoost || announcedBoost(note)) && (
            <span className="stamp text-bolt border-bolt/60">⚡ boost</span>
          )}
          {/* The same note without a payment. Not simply `!note.isBoost`: a
              Fountain boost reads as unpaid until its quoted receipt lands —
              see isPodcastComment. */}
          {isPodcastComment(note) && (
            <span className="stamp text-nostr border-nostr/60">💬 comment</span>
          )}
          {/* Left out when the body already ends a line "via <client>" — the
              shared boost-note sentence does (noteNamesClient). */}
          {note.client && !noteNamesClient(note.content, note.client) && (
            <span className="text-muted min-w-0 break-words">via {note.client}</span>
          )}
        </div>

        {/* Suppressed when the card unfurls below: it names the same show and
            the same episode, with the same two click targets, in 11px grey. Two
            statements of one fact read as two different things at a glance. */}
        {podcast && !unfurl && (
          <div className="flex items-start gap-2 mt-1 text-[11px] text-muted">
            {/* Both URLs, via <PodcastCover> — a bare <img src={podcast.image}>
                is the shape this component exists to replace. PI mirrors RSS
                `<image><url>` as `image` and `<itunes:image>` as `artwork`, and
                they routinely disagree: Homegrown Hits' `image` is a 404 on a
                domain that still resolves, so this slot rendered an empty
                square in the one feed surface that shows a boost note. */}
            <PodcastCover
              image={podcast.image}
              artwork={podcast.artwork}
              title={podcast.title}
              seed={podcast.podcastGuid ?? String(podcast.id)}
              className="mt-1 w-4 h-4 object-cover border border-bone/20 flex-shrink-0"
              lowPriority
            />
            {/* EACH NAME CUTS ITSELF, never the line: a browser replaces a whole
                <button> with "…" when `truncate` sits on its parent, so with two
                ordinary names the episode was gone (`e2e:harddata`). On a phone the
                second name has a line of its own; from sm: they share one. */}
            <span data-boost-names className="min-w-0 flex-1 flex flex-col items-start sm:flex-row sm:items-center sm:gap-x-1.5">
              <span className="flex min-w-0 max-w-full items-center gap-1.5">
                <span aria-hidden className="text-nostr flex-shrink-0">→</span>
                <button
                  type="button"
                  onClick={() => openShow(podcast)}
                  className="min-h-6 min-w-0 truncate text-bone [@media(hover:hover)]:hover:text-bolt [@media(hover:hover)]:hover:underline underline-offset-2"
                  title={podcast.title}
                >
                  {podcast.title}
                </button>
                {(episodeGuid && episode?.title) || podcast.author ? <span aria-hidden className="hidden sm:inline flex-shrink-0">·</span> : null}
              </span>
              {/* The episode replaces the show author rather than joining it:
                  three parts on one truncating line means the episode — the
                  more specific of the two, and the only one that's a link —
                  is the part that gets cut off. */}
              {episodeGuid && episode?.title ? (
                <button
                  type="button"
                  onClick={() => openBoostedEpisode(podcast, episodeGuid)}
                  className="min-h-6 min-w-0 max-w-full truncate text-muted [@media(hover:hover)]:hover:text-bolt [@media(hover:hover)]:hover:underline underline-offset-2"
                  title={episode.title}
                >
                  {episode.title}
                </button>
              ) : podcast.author ? (
                <span className="min-w-0 max-w-full truncate leading-6 text-muted">{podcast.author}</span>
              ) : null}
            </span>
          </div>
        )}

        {clip && clipText && <ClipNoteCard noteId={note.id} clip={clip} title={clipText.title} link={clipText.link} podcast={podcast ?? null} />}

        {contentBody && (
          <p className="text-sm text-bone whitespace-pre-wrap break-words mt-1.5">
            {renderNostrText(contentBody, note.mentioned ?? {}, 'text-nostr')}
          </p>
        )}

        {images.length > 0 && (
          <div className="mt-2 flex flex-col gap-2">
            {images.map((src, i) => (
              <a
                key={src}
                href={src}
                target="_blank"
                rel="noopener noreferrer"
                className="block"
                // The image inside is `alt=""` (decoration: the note's text says
                // what it is), so without a name a screen reader read only the
                // address (WCAG 2.4.4, UI review, 2026-12-08).
                aria-label={images.length > 1 ? `Open picture ${i + 1} of ${images.length} in a new tab` : 'Open picture in a new tab'}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={src}
                  alt=""
                  loading="lazy"
                  // A URL in a note is a promise nobody keeps: the host dies,
                  // the file moves, an ad blocker refuses it — and a note is
                  // immutable, so it names that address forever. Hide the
                  // element rather than leave a broken-image icon standing in
                  // the middle of the card. Hiding is terminal by construction
                  // (no second src to try, so no re-error), which is the loop
                  // `<RowThumb>`'s fallback has to work to avoid.
                  onError={(e) => {
                    e.currentTarget.style.display = 'none';
                  }}
                  // A boost note's image is ARTWORK, not a photo the author
                  // chose to show: every boost carries one (lib/nostr/
                  // boost-notes.ts names a 4:1 banner, and other boost clients
                  // do the same), so left at the 320px cap a hand-written note
                  // gets, a scrolling feed becomes a stack of squares with the
                  // sats, the show and the message pushed apart.
                  //
                  // **Cap the HEIGHT and let the width follow — never `w-full`.**
                  // Our banner is 4:1, so a height cap alone already spends the
                  // whole column. `w-full` looks equivalent and is not: it
                  // stretches the box to the column for EVERY shape, and a
                  // square (every boost note published before the banner, and
                  // every other client's cover-art boost) then sits in the
                  // middle of two wide black bars. object-contain is what keeps
                  // it from being cropped instead — the bars are the honest
                  // outcome of a box that was the wrong shape to begin with.
                  className={`rounded-lg border border-bone/15 max-w-full w-auto object-contain ${
                    note.isBoost ? 'max-h-56' : 'max-h-80'
                  }`}
                />
              </a>
            ))}
          </div>
        )}

        {/* After the images rather than before: both are attachments to the
            author's sentence, and the card is the one that carries controls, so
            it belongs next to the action bar it reads as an extension of. */}
        {unfurl && podcast && (
          <NoteEpisodeCard
            podcast={podcast}
            episode={episode}
            href={cardHref}
            onOpenShow={() => openShow(podcast)}
            // Built only when there is a guid to look up — the card falls back
            // to the show when there isn't, rather than offering an OPEN that
            // resolves to nothing.
            onOpenEpisode={
              episodeGuid ? () => openBoostedEpisode(podcast, episodeGuid) : undefined
            }
            // Same shape and the same reason as `onOpenEpisode`: built only
            // when there is a guid to look up, and it goes through
            // `loadEpisodeFromFeed` rather than handing over the PI record
            // above, which carries no value block.
            onQueue={
              episodeGuid ? () => queueBoostedEpisode(podcast, episodeGuid) : undefined
            }
          />
        )}

        {/* The note names an episode and draws no card: a bot's announcement,
            or a note with no app link. The ceiling on cards is about artwork
            (docs/nostr.md), and the label above already names this episode, so
            the two controls go under it with no second picture. `episodeGuid`
            is the same test the card's own row passes: the heart needs an item
            guid, and `podcast` supplies the parent. */}
        {!unfurl && podcast && episode && episodeGuid ? (
          <NoteEpisodeControls
            item={episode}
            podcast={podcast}
            onQueue={() => queueBoostedEpisode(podcast, episodeGuid)}
            className="mt-2"
          />
        ) : null}

        {/* Every action here is at least 24px tall (WCAG 2.5.8): at 11px they
            were 17px, so "view on nostr →" and each signed-in action fell under
            the floor (UI review, 2026-12-08, finding 11). The row was already
            8px clear of the card above it; it grows 7px. */}
        <div className="flex items-center gap-3 mt-2 text-[11px] flex-wrap [&>a]:inline-flex [&>a]:items-center [&>a]:min-h-6 [&>button]:inline-flex [&>button]:items-center [&>button]:min-h-6">
          {identity ? (
            <>
              <button
                onClick={() => openComposer('reply')}
                className="text-muted hover:text-nostr"
                aria-label="Reply"
                title="Reply"
              >
                💬 reply
              </button>
              <button
                onClick={onRepost}
                disabled={repostState === 'busy' || repostState === 'done'}
                className={
                  repostState === 'done'
                    ? 'text-nostr disabled:opacity-100'
                    : 'text-muted hover:text-nostr disabled:opacity-60'
                }
                aria-label="Repost"
                title={repostState === 'done' ? 'Already reposted' : 'Repost'}
              >
                {repostState === 'done' ? '🔁 reposted' : repostState === 'busy' ? '🔁 …' : '🔁 repost'}
              </button>
              <button
                onClick={() => openComposer('quote')}
                className="text-muted hover:text-nostr"
                aria-label="Quote"
                title="Quote repost"
              >
                ↗ quote
              </button>
              {blockControl}
              {zappable && (
                <button
                  onClick={() => setZapOpen(true)}
                  className="text-muted hover:text-bolt"
                  aria-label="Zap"
                  title="Zap (NIP-57)"
                >
                  ⚡ zap
                </button>
              )}
            </>
          ) : (
            <>
              <span className="text-muted">sign in to reply / repost / quote{zappable && ' / zap'}</span>
              {/* With no account too: the block is kept on this device. */}
              {blockControl}
            </>
          )}
          <span className="flex-1" />
          <a
            href={`https://njump.me/${encodeURIComponent(note.nevent)}`}
            target="_blank"
            rel="noopener noreferrer"
            className="text-muted hover:text-nostr"
          >
            view on nostr →
          </a>
        </div>

        {repostErr && <p className="text-[11px] text-red-400 mt-1">{repostErr}</p>}

        {composerMode && identity && (
          <div className="mt-2 border-t border-bone/15 pt-2">
            <div className="text-[11px] uppercase tracking-widest text-muted mb-1">
              {composerMode === 'reply' ? 'replying' : 'quoting'} ↩ {name}
            </div>
            {/* The same picker the boost modals use, which is why it moved out
                of `boost-modal/`. A reply is a kind:1 like any other, so it
                passes its OWN maxLength — 250 is the boostagram's Lightning
                budget and has nothing to say about a Nostr reply. */}
            <MessageInput
              value={composerDraft}
              onChange={setComposerDraft}
              mentions={composerMentions}
              onMentionsChange={setComposerMentions}
              label={composerMode === 'reply' ? 'reply' : 'comment'}
              placeholder={
                composerMode === 'reply'
                  ? 'reply on Nostr…'
                  : 'add a comment (optional) — the original note is auto-attached'
              }
              maxLength={2000}
              textareaRows={3}
            />
            <div className="flex items-center gap-2 mt-2">
              <button
                onClick={onSendComposer}
                disabled={
                  composerState === 'busy' ||
                  (composerMode === 'reply' && !composerDraft.trim())
                }
                className="btn text-xs disabled:opacity-50"
              >
                {composerState === 'busy'
                  ? 'sending…'
                  : composerMode === 'reply'
                    ? 'send reply'
                    : 'send quote'}
              </button>
              <button onClick={closeComposer} className="btn-ghost text-xs">
                cancel
              </button>
              {composerErr && <span className="text-[11px] text-red-400">{composerErr}</span>}
            </div>
          </div>
        )}

        {zapOpen && identity && person && (
          <ZapDialog
            recipient={{
              pubkey: person.pubkey,
              npub: person.npub,
              name: person.profile?.display_name || person.profile?.name,
              lud16: person.profile?.lud16,
              lud06: person.profile?.lud06,
            }}
            eventId={note.id}
            identity={identity}
            onClose={() => setZapOpen(false)}
          />
        )}
      </div>
    </article>
    {/* With the switch on, a thread whose replies are ALL marked renders no
        wrapper: an empty bordered box would be the fold box by another name. */}
    {(visibleReplies.length > 0 || (!hideSpam && spamReplies.length > 0)) && (
      <SpamReplies.Provider value={spamIds}>
      <div className={`mt-3 border-l-2 border-nostr/30 space-y-3 ${depth < 2 ? 'ml-4 pl-2 sm:ml-6 sm:pl-3' : 'ml-2 pl-2'}`}>
        {visibleReplies.map((r) => (
          <NoteCard key={r.id} note={r} repostedIds={repostedIds} depth={depth + 1} threadAbove={aboveOf(r)} />
        ))}
        {!hideSpam && spamReplies.length > 0 && (
          <div data-spam-fold={spamReplies.length} className="space-y-3">
            <button
              type="button"
              onClick={() => setShowSpam((v) => !v)}
              aria-expanded={showSpam}
              className="btn-mini min-h-6 hover:text-bone hover:border-bone/60"
            >
              {spamReplies.length} {spamReplies.length === 1 ? 'reply' : 'replies'} hidden as likely spam · {showSpam ? 'hide' : 'show'}
            </button>
            {showSpam && spamReplies.map((r) => (
              <div key={r.id} data-spam-reply className="opacity-60">
                <NoteCard note={r} repostedIds={repostedIds} depth={depth + 1} threadAbove={aboveOf(r)} />
              </div>
            ))}
          </div>
        )}
      </div>
      </SpamReplies.Provider>
    )}
    </div>
  );
}

/**
 * Memoized: feed surfaces re-render wholesale when podcast metadata resolves
 * or `boostsTick` bumps, but note object identities are stable across those
 * renders, so memo skips repainting untouched cards. Store-driven values
 * (identity, mutes) are read via `useApp` selectors inside the component and
 * bypass memo correctly. Caveat: `repostedIds` must keep being REPLACED, not
 * mutated in place (see useViewerReposts), or memoized cards won't update.
 */
export const NoteCard = memo(NoteCardImpl);
