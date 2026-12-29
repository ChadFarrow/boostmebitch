'use client';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { ModalShell } from '@/components/modal-shell';
import { useModalHistory } from '@/components/use-modal-history';
import { useConfirm } from '@/components/confirm-dialog';
import { StartChoice } from '@/components/community/start-choice';
import { useApp } from '@/lib/store';
import { ChevronDownIcon, SkipBackIcon, SkipForwardIcon } from '@/components/icons';
import { centerInScrollBox, scrollBehavior } from '@/lib/format';
import { textHoldsSecret } from '@/lib/nostr/npub-input';
import { ensureGuestKey, guestSigner, loadGuestKey } from '@/lib/community/guest-key';
import { clipErrorLine, publishClip } from '@/lib/community/clip-client';
import {
  CLIP_DEFAULT_SEC, CLIP_NAME_MAX, CLIP_TITLE_MAX, clipProblemLine, clipTimeLabel, clipTimeProblems, parseClipTime,
  validateClipFields, cueEnd, type ClipDraft, type ClipProblem,
} from '@/lib/community/clip-rules';
import { clipTargetFor } from '@/lib/clips';
import { clipVideoOf } from '@/lib/util';
import { ClipPicture } from './clip-picture';
import { announceClipsChanged } from './episode-clips';
import type { TranscriptCue } from '@/lib/transcript';
import type { Episode, Podcast } from '@/lib/types';
import { CLIP_EVENTS_ON } from '@/lib/clips-flag';
import { useNostrSend } from '@/lib/use-nostr-send';
import type { StoredClip } from '@/lib/community/clip-rules';
import { ClipNostrLine, clipPostHint } from './clip-nostr-line';
import { SaveVideo, SaveVideoButton, type VideoHeld } from './save-video';
import { useClipNostr } from './use-clip-nostr';
import { useStepFocus } from './use-step-focus';
import { SearchClear, SEARCH_CLEAR_PAD } from '@/components/search-clear';

/** From here on the sheet has its two columns, and the transcript its own one. */
const LG_QUERY = '(min-width: 1024px)';
const subscribeLg = (cb: () => void) => {
  const mq = window.matchMedia(LG_QUERY);
  mq.addEventListener('change', cb);
  return () => mq.removeEventListener('change', cb);
};

/**
 * "Make a clip" (docs/ui.md, "Clips"; the spec's sketch in
 * docs/superpowers/specs/2026-12-12-clips-design.md). Chad's model is Podverse's mobile
 * clipper: it opens at the time playing, and ONE TAP SETS A TIME TO NOW ("you don't have
 * to type in the times which is really nice"), so the listener plays, taps NOW beside
 * START, plays on, taps NOW beside END. The time itself is a field (Chad, 2026-12-29: "I
 * can't edit the time for the clip"). A tap on a transcript line offers SET START / SET END.
 *
 * Below `lg:` a transcript gives the sheet TWO VIEWS (Chad, 2026-12-24: "the transcript box
 * is really small and it's hard to kinda scroll through"). It opens on the form, with a few
 * lines under it; a tap or a swipe on those opens the transcript over the rest. The title,
 * START, END and the player stay on the screen in both, and "‹ Back" is the way back.
 *
 * It drives the ONE media element `<Player>` owns (seek, skip, play/pause and the clip
 * preview through the store), never a second one: two elements would play over each other
 * and fight the lock screen.
 */
export function ClipSheet({
  episode: liveEpisode,
  podcast: livePodcast,
  duration: liveDuration,
  picture: livePicture,
  cues: liveCues,
  onSeek,
  onSkip,
  onClose,
}: {
  episode: Episode;
  podcast: Podcast;
  duration: number;
  /** The picture is on: the sheet shows it, and SAVE makes a VIDEO clip of the file it is from. */
  picture: boolean;
  cues: TranscriptCue[] | null;
  onSeek: (t: number) => void;
  onSkip: (deltaSec: number) => void;
  onClose: () => void;
}) {
  const positionSec = useApp((s) => s.positionSec);
  const isPlaying = useApp((s) => s.isPlaying);
  const togglePlay = useApp((s) => s.togglePlay);
  const playClip = useApp((s) => s.playClip);
  const play = useApp((s) => s.play);
  const identity = useApp((s) => s.identity);
  const setSignInOpen = useApp((s) => s.setSignInOpen);
  // The props follow the PLAYER, which can go on to the next episode while the sheet is open. The
  // clip stays on the episode that the sheet was opened for: SAVE put its times and its title on
  // the next one. Once the player has left, nothing of what it says about another episode is kept.
  const [kept, setKept] = useState({ episode: liveEpisode, podcast: livePodcast, duration: liveDuration, cues: liveCues, picture: livePicture, left: false });
  const { episode, podcast, duration, cues, picture } = kept;
  const target = useMemo(() => clipTargetFor(episode, podcast), [episode, podcast]);
  const live = useMemo(() => clipTargetFor(liveEpisode, livePodcast), [liveEpisode, livePodcast]);
  /** The player is on the clip's own episode. */
  const here = !!live && !!target && live.itemGuid === target.itemGuid && live.feedGuid === target.feedGuid;
  const next = !here ? { ...kept, left: true }
    : kept.left ? { ...kept, picture: livePicture }
    : { episode: liveEpisode, podcast: livePodcast, duration: liveDuration, cues: liveCues, picture: livePicture, left: false };
  if ((Object.keys(next) as (keyof typeof next)[]).some((k) => !Object.is(next[k], kept[k]))) setKept(next);
  /** None for a picture that is a stream (HLS): it has no file with fixed times. */
  const videoFile = picture ? clipVideoOf(episode) : undefined;
  // It went to the sound while the sheet is open (too slow, dead): the clip is a sound clip then.
  const [hadPicture, setHadPicture] = useState(picture);
  if (picture && !hadPicture) setHadPicture(true);
  const knownDuration = Number.isFinite(duration) && duration > 0 ? duration : null;

  /** The player's row and the line in its place take each other away, with the button that was
   *  pressed. So does the ❚❚ beside that line, which is there only while something plays. */
  const row = useStepFocus(here ? 'here' : isPlaying ? 'away-playing' : 'away');

  // Opens AT THE TIME PLAYING. Nothing moves: playback keeps going.
  const [initial] = useState(() => {
    const start = Math.floor(useApp.getState().positionSec);
    const end = knownDuration ? Math.min(start + CLIP_DEFAULT_SEC, Math.floor(knownDuration)) : start + CLIP_DEFAULT_SEC;
    return { start, end: end > start ? end : start + CLIP_DEFAULT_SEC };
  });
  const [startSet, setStart] = useState(initial.start);
  const [endSet, setEnd] = useState(initial.end);
  /** The words in a time field, from the first key until the field is left. While they are a good
   *  time they ARE that time, everywhere on the sheet: a phone can press SAVE with no blur first. */
  const [typed, setTyped] = useState<{ box: Box; text: string } | null>(null);
  const [timeError, setTimeError] = useState<{ box: Box; line: string } | null>(null);
  const [typing, setTyping] = useState(false);
  const typedSec = typed ? parseClipTime(typed.text) : null;
  const typedGood = typedSec !== null && !(knownDuration && typedSec > Math.floor(knownDuration));
  const start = typed?.box === 'start' && typedGood ? typedSec : startSet;
  const end = typed?.box === 'end' && typedGood ? typedSec : endSet;
  const [title, setTitle] = useState('');
  // A guest's credit: typed, optional, shown on the clip with no link (makerCredit).
  const [guestName, setGuestName] = useState('');
  // A Nostr maker's "hide my name" (Chad, 2026-12-17: "Yes hide my name"): the clip shows no
  // name, no profile and no owner key to others (publicClip); the owner can switch it back on
  // My clips. A guest has no switch: leaving the name empty already shows none.
  const [hideName, setHideName] = useState(false);
  // "Post to Nostr" (Chad, 2026-12-20 and 2026-12-27): off at first; once
  // checked it stays checked for every next clip of this account until it is unchecked. The
  // switch "Clips" on "Nostr settings" is the same value (`useNostrSend`, lib/nostr-send.ts).
  const npub = identity?.npub ?? null;
  const [toNostr, setToNostr, toNostrVisitOnly] = useNostrSend('clipvideos', npub);
  const nostr = useClipNostr();
  const [tried, setTried] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<{ id: string; url: string; clip: StoredClip; lostVideo: 'address' | 'stopped' | null } | null>(null);
  const [choice, setChoice] = useState(false);
  const [picked, setPicked] = useState<number | null>(null);
  const [linesOpen, setLinesOpen] = useState(false);
  const isLg = useSyncExternalStore(subscribeLg, () => window.matchMedia(LG_QUERY).matches, () => false);
  const [flash, setFlash] = useState<'start' | 'end' | null>(null);
  const [confirm, confirmElement] = useConfirm();
  const titleRef = useRef<HTMLInputElement>(null);

  const dirty = !saved && (start !== initial.start || end !== initial.end || title.trim() !== '' || guestName.trim() !== '');

  const problems: ClipProblem[] = useMemo(() => {
    const out = clipTimeProblems(start, end, knownDuration);
    const f = validateClipFields({ title, ownerName: identity ? '' : guestName }, textHoldsSecret);
    if (!f.ok) out.push(...f.problems);
    return out;
  }, [start, end, knownDuration, title, guestName, identity]);
  // The list under the times. Before the first SAVE it stays quiet about what a new sheet
  // always has (an end not yet past the start, and no title yet: a new sheet opens with no
  // title, so "Give the clip a title." would greet every listener); a louder problem, such
  // as a clip over 5 minutes, shows at once. After SAVE, every problem shows.
  // Half a time ("1:0" on the way to "1:02:03") is no problem yet.
  const shown = typed ? []
    : tried ? problems
    : problems.some((p) => p !== 'end' && p !== 'too-short' && p !== 'title-empty') ? problems.filter((p) => p !== 'title-empty')
    : [];
  const titleMissing = tried && problems.includes('title-empty');

  // The phone's transcript view. Its own history entry, so the phone's back button and the
  // iPhone's swipe from the left edge go back to the form, not out of the sheet.
  const linesView = !!cues?.length && !isLg && !saved && linesOpen;
  const closeLines = () => { setLinesOpen(false); setPicked(null); };
  useModalHistory(linesView, closeLines, true);

  // A preview started here holds the player at its end; closing the sheet lets go of it.
  useEffect(() => () => {
    if (useApp.getState().clip?.id === 'draft') useApp.getState().setClip(null);
  }, []);

  useEffect(() => {
    if (!flash) return;
    const t = setTimeout(() => setFlash(null), 600);
    return () => clearTimeout(t);
  }, [flash]);

  /** The "Clip saved" window makes a video, or has one that nobody saved yet: it ends with the window. */
  const [video, setVideo] = useState<VideoHeld>(null);
  const videoNow = useRef<VideoHeld>(null);
  const onVideo = useCallback((held: VideoHeld) => { videoNow.current = held; setVideo(held); }, []);
  /** A post that is prepared here ends with this sheet, and so does a video of SAVE VIDEO. */
  const mayLeave = async () => {
    // A question is a history entry of its own. Its step back must land before a caller goes to
    // another page, or it undoes that (components/use-modal-history.ts, rule 3).
    const steppedBack = () => new Promise<void>((done) => {
      const timer = setTimeout(done, 1000);
      window.addEventListener('popstate', () => { clearTimeout(timer); setTimeout(done, 50); }, { once: true });
    });
    if (nostr.step) {
      const stop = await confirm({
        title: 'Stop the post to Nostr?',
        body: 'The clip is saved, and its post is not out yet. You can post it later on My clips.',
        confirmLabel: 'Stop the post',
        cancelLabel: 'Keep it going',
        danger: true,
      });
      // The work goes on behind the question: when the post was at the signer by the time of a yes,
      // the sheet stays and shows what came of it.
      if (!stop || !nostr.stopToLeave()) return false;
      await steppedBack();
    }
    const held = videoNow.current;
    if (!held) return true;
    const leave = await confirm(held === 'making' ? {
      title: 'Stop the video?',
      body: 'The clip is saved. If you stop the video, you can make it again later on the page of the clip.',
      confirmLabel: 'Stop the video',
      cancelLabel: 'Keep it going',
      danger: true,
    } : {
      title: 'Leave without the video?',
      body: 'You did not save or share the video yet. The clip is saved, and you can make the video again later on its page.',
      confirmLabel: 'Leave without it',
      cancelLabel: 'Stay here',
      danger: true,
    });
    // Ready while the question was open: the window stays, with the video in it.
    if (!leave || (held === 'making' && videoNow.current === 'made')) return false;
    await steppedBack();
    return true;
  };

  const close = async () => {
    if (saving) return;
    if (!(await mayLeave())) return;
    if (dirty && !(await confirm({
      title: 'Discard this clip?',
      body: 'The start, the end and the title you set are not saved.',
      confirmLabel: 'Discard',
      cancelLabel: 'Keep editing',
      danger: true,
    }))) return;
    onClose();
  };

  // The signed-in maker's own profile name: the clip page shows the profile it reads from the
  // relays anyway, so this is only the fallback for a key whose kind:0 cannot be read.
  const myName = (identity?.profile?.display_name?.trim() || identity?.profile?.name?.trim() || '').slice(0, 80);

  const now = () => Math.floor(useApp.getState().positionSec);
  const put = (box: Box, t: number) => {
    const cap = box === 'end' && knownDuration ? Math.floor(knownDuration) + 1 : Infinity;
    setTyped(null);
    (box === 'start' ? setStart : setEnd)(Math.min(Math.max(0, t), cap));
    setFlash(box);
  };
  /** The typed time is set, or the old one stays and a line says why. False: it stayed. */
  const keepTyped = (): boolean => {
    if (!typed) return true;
    const { box, text } = typed;
    if (typedGood) { put(box, typedSec); return true; }
    setTyped(null);
    const stays = `${box.toUpperCase()} stays ${clipTimeLabel(box === 'start' ? startSet : endSet)}`;
    setTimeError({
      box,
      line: !text ? `No time typed. ${stays}.`
        : typedSec === null ? `“${text}” is not a time. ${stays}.`
        : `Past the end (${clipTimeLabel(knownDuration!)}). ${stays}.`,
    });
    return false;
  };
  /** SAVE was pressed over a time that cannot be read. The press takes the focus from the field
   *  first, so at the click the old time stands again, and it would be saved unseen. */
  const pressedOnBad = useRef(false);
  /** NOW, or a line of the transcript. What is typed in the OTHER box counts first, as when its
   *  field is left, and a reason about that box stays: only its own box is new. */
  const setAt = (box: Box, t: number) => {
    if (typed && typed.box !== box) keepTyped();
    setTimeError((e) => (e?.box === box ? null : e));
    put(box, t);
  };

  const preview = (from: number, to: number) => {
    playClip(episode, podcast, { id: 'draft', startSec: from, endSec: to, title: title || episode.title }, true);
  };

  const draft = (): ClipDraft | null => {
    if (!target) return null;
    return {
      ...target,
      durationSec: knownDuration,
      startSec: start,
      endSec: end,
      title: title.trim(),
      visibility: 'public',
      ownerName: identity ? myName : guestName.trim(),
      ...(identity && hideName ? { hideName: true } : {}),
      // Which file only: the server finds its address (docs/feeds.md, "Video clips").
      ...(videoFile ? { video: videoFile } : {}),
      snapshot: {
        episodeTitle: episode.title,
        showTitle: podcast.title ?? '',
        ...(episode.image ? { episodeArt: episode.image } : {}),
        ...(podcast.image || episode.feedImage ? { showArt: podcast.image || episode.feedImage } : {}),
        ...(episode.datePublished ? { pubDate: episode.datePublished } : {}),
      },
      // No transcript: the server keeps only what Podcast Index lists, and the clip page reads
      // the episode's own transcript (docs/feeds.md, "Clips").
    };
  };

  const send = async (useGuest: boolean) => {
    const d = draft();
    if (!d) return;
    setSaving(true);
    setError(null);
    try {
      const out = await publishClip(d, useGuest ? { signer: guestSigner } : undefined);
      setSaved({ id: out.id, url: `${location.origin}${out.url}`, clip: out.clip, lostVideo: out.clip.snapshot.video ? null : d.video ? 'address' : hadPicture && !picture ? 'stopped' : null });
      announceClipsChanged();
      // The clip is saved whatever Nostr answers: the saved view says what the relays did.
      if (CLIP_EVENTS_ON && !useGuest && toNostr && !out.clip.hideName) void nostr.send(out.id, { fresh: true });
    } catch (e) {
      setError(clipErrorLine(e));
    } finally {
      setSaving(false);
    }
  };

  const save = async () => {
    const bad = pressedOnBad.current;
    pressedOnBad.current = false;
    if (!keepTyped() || bad) return;
    setTried(true);
    // No title: the field takes the focus, so the keyboard is up where the words go.
    if (problems.includes('title-empty')) titleRef.current?.focus();
    // The phone's transcript view has no name field: back to the form that has it.
    if (problems.includes('name-secret')) closeLines();
    if (problems.length || saving) return;
    if (identity) return send(false);
    if (await loadGuestKey().catch(() => null)) return send(true);
    setChoice(true);
  };

  // Short enough for one line at 375 px: on a low screen the keyboard is right under it.
  const timeErrorLine = timeError && <p id="clip-time-error" className="text-xs text-bone" role="alert" data-clip-time-error>{timeError.line}</p>;

  if (!target) return null;
  // Two columns on desktop only when there is a transcript for the right one (PR #902
  // review: a transcript-less episode drew a 1024 px sheet with an empty half). The saved
  // view is one short card, so it keeps the narrow sheet too.
  const wide = !saved && !!cues?.length;
  const lg = (c: string) => (wide ? ` ${c}` : '');
  const length = end > start ? end - start : 0;
  const shade = knownDuration
    ? `linear-gradient(to right, transparent ${(start / knownDuration) * 100}%, rgb(var(--bolt) / 0.35) ${(start / knownDuration) * 100}%, rgb(var(--bolt) / 0.35) ${(Math.min(end, knownDuration) / knownDuration) * 100}%, transparent ${(Math.min(end, knownDuration) / knownDuration) * 100}%)`
    : undefined;

  return (
    <ModalShell
      onClose={() => { if (linesView) closeLines(); else void close(); }}
      label="Make a clip"
      // A tap beside the window, Back and Escape do nothing while a post is prepared, as in a payment,
      // and while a video would be lost: Close and Done ask. Asked by Back, "Stay here" got the same
      // question again, without end.
      dismissable={!saving && !nostr.step && !video}
      clearsPlayer={false}
      className={`w-full max-w-lg h-full sm:h-[min(52rem,100%)] max-h-full flex flex-col overflow-hidden${lg('lg:max-w-5xl lg:h-[min(42rem,100%)]')}`}
    >
      <div className="flex flex-col h-full min-h-0" data-clip-sheet>
        <header className="flex items-center justify-between gap-2 border-b border-bone/10 px-2 py-1">
          {linesView ? (
            <button key="back" type="button" className="btn-inline min-h-11 px-3" onClick={closeLines} data-clip-lines-back>‹ Back</button>
          ) : (
            <button key="cancel" type="button" className="btn-inline min-h-11 px-3" onClick={() => { void close(); }} disabled={saving} data-clip-cancel>
              {saved ? 'Close' : 'Cancel'}
            </button>
          )}
          <h2 className="font-display text-lg">{saved ? 'Clip saved' : linesView ? 'Transcript' : 'Make a clip'}</h2>
          {saved ? (
            <button type="button" className="btn-inline min-h-11 px-3 text-bolt" onClick={() => { void close(); }} data-clip-done>Done</button>
          ) : (
            <button type="button" className="btn-inline min-h-11 px-3 text-bolt font-bold" onPointerDown={() => { pressedOnBad.current = !!typed && !typedGood; }}
              onClick={() => { void save(); }} disabled={saving} aria-busy={saving} data-clip-save>
              {saving ? 'Saving…' : 'Save'}
            </button>
          )}
        </header>

        {saved ? (
          <SavedView url={saved.url} clip={saved.clip} mayLeave={mayLeave} onVideo={onVideo} postMakes={nostr.step?.at === 'start' || nostr.step?.at === 'make'} onLeave={onClose}>
            {saved.lostVideo && (
              <p className="text-sm" role="status" data-clip-lost-video>
                Saved as a sound clip: {saved.lostVideo === 'address' ? 'the address of the video was not found' : 'the video stopped'}. To try again, delete this clip and make it again.
              </p>
            )}
            {/* A clip made a moment ago is on no relay, so nothing is read first. */}
            {CLIP_EVENTS_ON && identity && saved.clip.ownerPubkey === identity.pubkey && !saved.clip.hideName && (
              // Its own box: the line is `basis-full`, which in this column is the height of the whole window.
              <div>
                <ClipNostrLine id={saved.id} title={saved.clip.title} clip={saved.clip} justSaved making={video === 'making'}
                  state={{ clip: nostr.read?.own.get(saved.id)?.event ? 'saved' : 'none', note: nostr.read?.notes.get(saved.id)?.length ? 'there' : 'none' }} nostr={nostr} />
              </div>
            )}
          </SavedView>
        ) : (
          // Phone: one column (form, transcript, player); with the transcript open, the form
          // keeps the title and START / END only, and the lines take the room.
          // Desktop (lg:, Chad 2026-12-12: "does it need to be that narrow?"): the form and the player on the left, the transcript
          // the full height on the right. The grid places them; the DOM order stays the phone's.
          <div className={`flex-1 min-h-0 flex flex-col${lg('lg:grid lg:grid-cols-[minmax(0,24rem)_minmax(0,1fr)] lg:grid-rows-[auto_auto_minmax(0,1fr)]')}`}>
            <div className={`px-4 flex flex-col ${linesView ? 'pt-2 gap-2' : 'pt-3 pb-1 gap-3'}${lg('lg:col-start-1 lg:row-start-1 lg:pb-2')}`}>
              {/* A small phone in a browser with its bars (375 x 553): without this line and the
                  hint under the times, the whole player fits. */}
              {!linesView && <p className="text-xs text-muted truncate max-lg:[@media(max-height:600px)]:hidden">{episode.title}{podcast.title ? ` · ${podcast.title}` : ''}</p>}
              {/* The picture, over the title where the screen is high, and small beside it on a
                  low one and in the transcript view: no control and no line leaves the screen. */}
              <div className={picture ? `flex ${linesView ? 'items-center gap-2' : 'flex-col gap-3 [@media(max-height:760px)]:flex-row [@media(max-height:760px)]:items-center [@media(max-width:350px)_and_(max-height:760px)]:gap-2'}` : 'contents'}>
              {picture && (
                <ClipPicture
                  place="sheet" on={here} image={episode.image} artwork={podcast.image || episode.feedImage} title={podcast.title || episode.title} seed={podcast.podcastGuid}
                  className={linesView ? 'h-14 shrink-0' : 'h-[16dvh] max-w-full self-center shrink-0 lg:h-36 [@media(max-height:760px)]:h-14 [@media(min-width:351px)_and_(max-width:380px)_and_(max-height:760px)]:!h-12 [@media(max-width:350px)_and_(max-height:760px)]:!h-9'}
                />
              )}
              <label className={`flex flex-col gap-1${picture ? ' min-w-0 flex-1' : ''}`}>
                <span className="sr-only">Clip title, required</span>
                {/* Required (Chad, 2026-12-16): the placeholder says so before SAVE; SAVE
                    with none names it under the times and puts the focus here. */}
                <input
                  ref={titleRef}
                  className="input text-base max-lg:min-h-11"
                  placeholder={picture ? 'Title (required)' : 'Clip title (required)'}
                  aria-required="true"
                  aria-invalid={titleMissing || undefined}
                  value={title}
                  maxLength={CLIP_TITLE_MAX + 20}
                  onChange={(e) => setTitle(e.target.value)}
                  enterKeyHint="done"
                  data-clip-title
                />
              </label>
              </div>
              {!linesView && (picture ? !videoFile : hadPicture) && (
                <p className="text-xs text-muted" role="status" data-clip-as-sound>
                  {picture ? 'This picture is a stream' : 'The video stopped'}, so the clip will play as sound.
                </p>
              )}
              {linesView ? null : identity ? (
                <div className="flex flex-col gap-1">
                  <p className={`text-xs text-muted break-words${hideName ? ' line-through' : ''}`} data-clip-by>
                    Clipped by <bdi className="text-bone">{myName || 'your Nostr profile'}</bdi>
                  </p>
                  <div className="flex flex-wrap gap-x-5">
                    <label className="flex items-center gap-2 text-xs text-muted cursor-pointer min-h-11 sm:min-h-6 self-start">
                      <input
                        type="checkbox"
                        className="accent-bolt"
                        checked={hideName}
                        onChange={(e) => setHideName(e.target.checked)}
                        data-clip-hide-name
                      />
                      Hide my name
                    </label>
                    {CLIP_EVENTS_ON && npub && (
                      <label className={`flex items-center gap-2 text-xs text-muted min-h-11 sm:min-h-6 self-start ${hideName ? 'opacity-50' : 'cursor-pointer'}`}>
                        <input
                          type="checkbox"
                          className="accent-bolt"
                          checked={toNostr && !hideName}
                          disabled={hideName}
                          onChange={(e) => setToNostr(e.target.checked)}
                          aria-describedby="clip-to-nostr-hint"
                          data-clip-to-nostr
                        />
                        Post to Nostr
                      </label>
                    )}
                  </div>
                  {/* Shown while the box is off too: it says what a yes is for. Two lines at 375 px,
                      where the whole form must fit with no scroll (`e2e:clipnostr` 8). */}
                  {CLIP_EVENTS_ON && npub && (
                    <p id="clip-to-nostr-hint" className="text-xs text-muted" data-clip-to-nostr-hint>
                      {hideName ? 'A clip with a hidden name is not sent to Nostr.' : clipPostHint(length, !!videoFile)}
                      {toNostrVisitOnly && <span className="text-bolt"> This choice holds for this visit only: this browser did not keep it.</span>}
                    </p>
                  )}
                </div>
              ) : (
                <label className="flex flex-col gap-1">
                  <span className="sr-only">Your name, optional</span>
                  <input
                    className="input min-h-11 text-base"
                    placeholder="Your name (optional)"
                    value={guestName}
                    maxLength={CLIP_NAME_MAX + 20}
                    onChange={(e) => setGuestName(e.target.value)}
                    autoComplete="nickname"
                    enterKeyHint="done"
                    data-clip-name
                  />
                  <span className="text-xs text-muted">Shows as “Clipped by …”.</span>
                </label>
              )}

              <div className="grid grid-cols-2 gap-2">
                {(['start', 'end'] as const).map((box) => (
                  <TimeBox
                    key={box}
                    box={box}
                    text={typed?.box === box ? typed.text : clipTimeLabel(box === 'start' ? start : end)}
                    flash={flash === box}
                    bad={timeError?.box === box}
                    onType={(text) => { pressedOnBad.current = false; setTimeError(null); setTyped({ box, text }); }}
                    onFocus={() => setTyping(true)}
                    onLeave={() => { setTyping(false); keepTyped(); }}
                    onEnter={keepTyped}
                    onUndo={typed ? () => setTyped(null) : undefined}
                    onNow={here ? () => setAt(box, now()) : undefined}
                    onPreview={() => preview(box === 'start' ? start : Math.max(start, end - 3), end)}
                    previewLabel={box === 'start' ? 'Play the clip' : 'Play the last 3 seconds'}
                  />
                ))}
              </div>
              {/* The transcript view has the length under the scrubber. On a low screen there is
                  one line: how to type while a time is typed, else the length. */}
              {!linesView && (
                <div className="flex flex-col gap-1">
                  <p className={`text-sm font-mono${typing || timeError ? ' max-lg:[@media(max-height:600px)]:hidden' : ''}`} data-clip-length>Length {clipTimeLabel(length)}</p>
                  {!timeError && (
                    <p className={`text-xs text-muted${typing ? '' : ' max-lg:[@media(max-height:600px)]:hidden'}`} data-clip-time-words>
                      {typing ? TYPE_HINT : here ? 'Type a time, or NOW for the time playing.' : 'Type a time.'}
                    </p>
                  )}
                  {timeErrorLine}
                </div>
              )}
              {linesView && timeErrorLine}
              <span id="clip-type-hint" className="hidden">{TYPE_HINT}</span>
              {shown.length > 0 && (
                <ul className="text-sm text-bone" role="alert" data-clip-problems>
                  {[...new Set(shown.map(clipProblemLine))].map((l) => <li key={l}>{l}</li>)}
                </ul>
              )}
              {error && <p className="text-sm text-bone" role="alert" data-clip-error>{error}</p>}
            </div>

            {cues?.length ? (
              <TranscriptPick
                cues={cues}
                positionSec={here ? positionSec : start}
                playing={here}
                start={start}
                end={end}
                picked={picked}
                view={isLg ? 'column' : linesView ? 'open' : 'peek'}
                onOpen={(i) => { setLinesOpen(true); setPicked(i); }}
                onPick={setPicked}
                onSetStart={(i) => { setAt('start', Math.floor(cues[i].startTime)); setPicked(null); }}
                onSetEnd={(i) => { setAt('end', Math.ceil(cueEnd(cues, i))); setPicked(null); }}
              />
            ) : (
              <div className="flex-1 min-h-0" />
            )}

            <footer className={`border-t border-bone/10 px-4 ${linesView ? 'pt-2 pb-2' : 'pt-3 pb-3'}${lg('lg:col-start-1 lg:row-start-2 lg:border-t-0 lg:pt-1')}`}>
              {/* Always in the page, or a screen reader can miss its words. */}
              <p role="status" className={here ? 'sr-only' : 'text-sm line-clamp-3 mb-3'} data-clip-left-line>
                {!here && <>The player went on. This clip stays on <bdi className="font-bold break-words">{episode.title}</bdi>.</>}
              </p>
              {here ? (<>
              {knownDuration && (
                <input
                  type="range"
                  className="seek w-full"
                  min={0}
                  max={knownDuration}
                  step={1}
                  value={Math.min(positionSec, knownDuration)}
                  onChange={(e) => onSeek(Number(e.target.value))}
                  aria-label="Position in the episode"
                  style={shade ? { backgroundImage: shade } : undefined}
                />
              )}
              <div className="flex justify-between text-xs font-mono text-muted">
                <span data-clip-now>{clipTimeLabel(positionSec)}</span>
                {linesView && <span className="text-bone" data-clip-length>Length {clipTimeLabel(length)}</span>}
                <span>{knownDuration ? clipTimeLabel(knownDuration) : ''}</span>
              </div>
              {/* One centred group in the player's own look (transport-controls.tsx): square
                  buttons, the skip icons for 10 and 30, the bone ▶. Spread edge to edge with
                  a round yellow ▶ it read as out of place (Chad, 2026-12-12). */}
              <div className={`flex items-center justify-center gap-2 ${linesView ? 'mt-1' : 'mt-2'}`}>
                <button type="button" className="btn-ghost !p-0 w-11 h-11" onClick={() => onSkip(-10)} aria-label="Back 10 seconds"><SkipBackIcon seconds={10} className="w-5 h-5" /></button>
                <button type="button" className="btn-ghost !p-0 w-11 h-11 normal-case" onClick={() => onSkip(-1)} aria-label="Back 1 second">−1</button>
                <button ref={(el) => { if (el) row.current = el; }} type="button" className="btn !p-0 w-14 h-14 text-2xl mx-2" onClick={togglePlay} aria-label={isPlaying ? 'Pause' : 'Play'} data-clip-toggle>
                  {isPlaying ? '❚❚' : '▶'}
                </button>
                <button type="button" className="btn-ghost !p-0 w-11 h-11 normal-case" onClick={() => onSkip(1)} aria-label="Forward 1 second">+1</button>
                <button type="button" className="btn-ghost !p-0 w-11 h-11" onClick={() => onSkip(30)} aria-label="Forward 30 seconds"><SkipForwardIcon seconds={30} className="w-5 h-5" /></button>
              </div>
              </>) : (
                <div className="flex flex-wrap items-center gap-2" data-clip-left>
                  <button ref={(el) => { if (el) row.current = el; }} type="button" className="btn min-h-11" onClick={() => play(episode, podcast, start)} data-clip-return>▶ PLAY THIS EPISODE</button>
                  {isPlaying && <button type="button" className="btn-ghost !p-0 w-11 h-11" onClick={togglePlay} aria-label="Pause what plays now" data-clip-hush>❚❚</button>}
                  {linesView && <span className="text-xs font-mono" data-clip-length>Length {clipTimeLabel(length)}</span>}
                </div>
              )}
            </footer>
          </div>
        )}
      </div>
      {choice && (
        <StartChoice
          when="publish"
          thing="clip"
          onClose={() => setChoice(false)}
          // Back to the form: what a signed-in save does (the name, Nostr) stands only there.
          onSignIn={() => { setChoice(false); closeLines(); setSignInOpen(true); }}
          onNoNostr={async () => {
            await ensureGuestKey();
            setChoice(false);
            void send(true);
            return true;
          }}
        />
      )}
      {confirmElement}
    </ModalShell>
  );
}

type Box = 'start' | 'end';

/** A phone's number keys have a point and no colon, so the point types the colon. */
const TYPE_HINT = '545 or 5:45. Press . for a colon.';

/** START or END: the time, which can be typed, NOW (sets it to the time playing) and ▶. No
 *  ±1s buttons in the box (Chad, 2026-12-12: they took too much room): fine-tune with the
 *  sheet's own −1 / +1 skip buttons and NOW, or type the time. */
function TimeBox({
  box, text, flash, bad, onType, onFocus, onLeave, onEnter, onUndo, onNow, onPreview, previewLabel,
}: {
  box: Box;
  text: string;
  flash: boolean;
  bad: boolean;
  onType: (text: string) => void;
  onFocus: () => void;
  onLeave: () => void;
  /** False: the time was not taken, and the field keeps the focus. */
  onEnter: () => boolean;
  /** Set while something is typed: Escape takes it back, and does not close the sheet. */
  onUndo?: () => void;
  /** Not set while the player is on another episode: its time is not this clip's. */
  onNow?: () => void;
  onPreview: () => void;
  previewLabel: string;
}) {
  // 1:02:03 always fits its field. The two buttons share the rest, up to 44 px each: 42 px at a
  // width of 390, 38 at 375, 24 at 320.
  const small = 'basis-6 grow-[1000] max-w-11 flex items-center justify-center rounded active:bg-bone/10';
  /** Between the focus and the end of the tap that gave it. */
  const tapped = useRef(false);
  return (
    <div className={`card flex items-stretch transition-colors ${flash ? 'border-bolt' : ''}`} data-clip-box={box}>
      {/* The label is inside the field's own box, so all of it takes the tap. */}
      <label className="relative basis-[4.5rem] shrink-0 grow">
        <span className="absolute left-[3px] top-1 text-[11px] leading-4 uppercase tracking-widest text-muted pointer-events-none">{box}</span>
        <input
          type="text"
          inputMode="decimal"
          autoComplete="off"
          enterKeyHint="done"
          maxLength={10}
          className={`block w-full h-12 pt-4 pl-[3px] bg-transparent font-mono text-base rounded-none underline decoration-dotted underline-offset-4 focus:no-underline focus-visible:-outline-offset-2 ${bad ? 'decoration-stop' : 'decoration-bone/70'}`}
          value={text}
          onChange={(e) => { tapped.current = false; onType(e.target.value.replace(/\s/g, '').replace(/[.,;]/g, ':')); }}
          onFocus={(e) => { onFocus(); tapped.current = true; e.currentTarget.select(); }}
          // A phone puts the caret where the finger was AFTER the focus, and typed digits then join the old
          // time. Only the tap that gave the focus: a second one still puts the caret.
          onClick={(e) => { if (tapped.current) e.currentTarget.select(); tapped.current = false; }}
          onBlur={onLeave}
          onKeyDown={(e) => {
            const field = e.currentTarget;
            if (e.key === 'Escape' && onUndo) {
              e.stopPropagation(); e.preventDefault(); onUndo();
              requestAnimationFrame(() => field.select());
            }
            if (e.key !== 'Enter') return;
            if (onEnter()) field.blur();
            else requestAnimationFrame(() => field.select());
          }}
          aria-invalid={bad || undefined}
          aria-describedby={bad ? 'clip-time-error clip-type-hint' : 'clip-type-hint'}
          data-clip-value={box}
        />
      </label>
      <button
        type="button"
        className={`${small} text-xs font-bold tracking-wide text-bolt disabled:opacity-40`}
        disabled={!onNow}
        onClick={onNow}
        aria-label={`Now: set the ${box} to the time playing`}
        data-clip-set={box}
      >
        NOW
      </button>
      <button type="button" className={`${small} text-bone/80 hover:text-bone`} onClick={onPreview} aria-label={previewLabel} data-clip-preview={box}>▶</button>
    </div>
  );
}

/** A finger that moved this far scrolls; less is a tap that shook. */
const SCROLL_SLOP = 8;

/**
 * The episode's lines, in one of three views: `column` (from `lg:`, beside the form), `open`
 * (the phone's transcript view) and `peek` (the few lines under the phone's form). The peek
 * does not scroll: a tap on a line or a swipe opens the lines, so no finger has to work in a
 * box two lines high (Chad, 2026-12-24). One component, so the search and the place in the
 * list stay while the phone goes back and forth.
 */
function TranscriptPick({
  cues, positionSec, playing, start, end, picked, view, onOpen, onPick, onSetStart, onSetEnd,
}: {
  cues: TranscriptCue[];
  positionSec: number;
  /** False while the player is on another episode: `positionSec` is the clip's START then, and no line plays. */
  playing: boolean;
  start: number;
  end: number;
  picked: number | null;
  view: 'column' | 'open' | 'peek';
  onOpen: (picked: number | null) => void;
  onPick: (i: number | null) => void;
  onSetStart: (i: number) => void;
  onSetEnd: (i: number) => void;
}) {
  const peek = view === 'peek';
  const box = useRef<HTMLOListElement | null>(null);
  const rowOf = (i: number) => box.current?.querySelector<HTMLElement>(`[data-clip-cue="${i}"]`)?.parentElement ?? null;
  const centre = (i: number, behavior: ScrollBehavior) => {
    const li = i >= 0 ? rowOf(i) : null;
    if (box.current && li) centerInScrollBox(box.current, li, behavior);
  };
  // Search (Chad, 2026-12-12): case-insensitive, on the cues already loaded, so it sends
  // nothing. A search shows only the matching lines; each keeps its index, so SET START /
  // SET END and the clip highlight work on it as on the full list. The peek has no search
  // field, so it shows every line; the words typed are there again in the open view.
  const [query, setQuery] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  const q = peek ? '' : query.trim().toLowerCase();
  const rows = useMemo(() => {
    const all = cues.map((c, i) => ({ c, i }));
    return q ? all.filter(({ c }) => c.text.toLowerCase().includes(q) || (c.speaker?.toLowerCase().includes(q) ?? false)) : all;
  }, [cues, q]);
  const startIdx = () => cues.findIndex((c, k) => cueEnd(cues, k) > start);
  // A new search on the phone shows its first result, not the offset of the full list.
  useLayoutEffect(() => {
    if (view === 'open' && q && box.current) box.current.scrollTop = 0;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query]);
  // Clearing the search brings back the line that was picked (else the clip's start).
  const searched = useRef(false);
  useEffect(() => {
    if (peek) return;
    if (q) { searched.current = true; return; }
    if (!searched.current) return;
    searched.current = false;
    centre(picked ?? startIdx(), 'auto');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);
  // Rolls with playback (Chad, 2026-12-12: "I'd like the transcript to roll along with it so
  // you can kind of see if you have that part included or not"): the line playing now is kept
  // in the middle. It holds still while a search is on, while a line's SET START / SET END is
  // open, while a finger is on the list, and for 4 s after a touch or the wheel. A finger that
  // SCROLLS the list stops the roll until its button is pressed: a person who looks for the
  // clip's end reads for longer than 4 s, and a jump to the line playing took the place away
  // from under the thumb (2026-12-24). Only `box` scrolls (centerInScrollBox), never the sheet
  // or the page.
  const nowIdx = useMemo(
    () => cues.findIndex((c, k) => positionSec >= c.startTime && positionSec < cueEnd(cues, k)),
    [cues, positionSec],
  );
  // Transcripts have pauses, and in one no line plays: the way back then goes to the line
  // before the pause. On `nowIdx` alone the button came and went under the thumb.
  const nearIdx = useMemo(
    () => (nowIdx >= 0 ? nowIdx : Math.max(0, cues.findLastIndex((c) => c.startTime <= positionSec))),
    [cues, nowIdx, positionSec],
  );
  const [follow, setFollow] = useState(true);
  const touchAt = useRef<{ x: number; y: number } | null>(null);
  /** The finger went up or down, not sideways and not just a shake. */
  const scrolls = (e: React.TouchEvent) => {
    const y = touchAt.current ? Math.abs(e.touches[0].clientY - touchAt.current.y) : 0;
    return !!touchAt.current && y > SCROLL_SLOP && y > Math.abs(e.touches[0].clientX - touchAt.current.x);
  };
  const touchFrom = (e: React.TouchEvent) => { touchAt.current = { x: e.touches[0].clientX, y: e.touches[0].clientY }; };
  const heldUntil = useRef(0);
  const hold = () => { heldUntil.current = Date.now() + 4000; };
  useEffect(() => {
    if (q || picked !== null || (!follow && !peek) || touchAt.current !== null || Date.now() < heldUntil.current) return;
    centre(nowIdx, scrollBehavior());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nowIdx]);
  // Opens with the clip's start in view. A change of view keeps the place: the line that was
  // tapped, else where the finger left the open list, else the line playing now. The results
  // of a search have a place of their own: they are another list.
  const showButtons = (li: HTMLElement | null) => {
    const under = box.current && li ? li.getBoundingClientRect().bottom - box.current.getBoundingClientRect().bottom : 0;
    if (box.current && under > 0) box.current.scrollTop += under;
  };
  const place = useRef<number | null>(null);
  const foundPlace = useRef(0);
  const shownAs = useRef<typeof view | null>(null);
  useLayoutEffect(() => {
    const first = shownAs.current === null;
    const same = shownAs.current === view;
    shownAs.current = view;
    const ol = box.current;
    if (!ol || same) return;
    heldUntil.current = 0;
    if (view === 'open' && picked === null && q) ol.scrollTop = foundPlace.current;
    else if (view === 'open' && picked === null && !follow && place.current !== null) ol.scrollTop = place.current;
    else if (!q) {
      centre(picked ?? (first ? startIdx() : nearIdx), 'auto');
      if (picked !== null) showButtons(rowOf(picked));
    }
    // The control that was pressed is gone: the list takes the focus, so Escape and Tab
    // still start inside the sheet. A list draws no ring.
    if (!first && (!document.activeElement || document.activeElement === document.body)) ol.focus({ preventScroll: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view]);
  // SET START / SET END open under the line that was tapped. The line stays under the finger
  // (closing another line's buttons moves it: Safari has no scroll anchoring), and the
  // buttons are in view also when it is the last line of the box.
  const tapped = useRef<{ i: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const ol = box.current;
    const was = tapped.current;
    tapped.current = null;
    const li = was && rowOf(was.i);
    if (!ol || !was || !li) return;
    ol.scrollTop += li.getBoundingClientRect().top - was.top;
    showButtons(li);
  }, [picked]);
  const wayBack = !peek && !follow && !q && picked === null;
  const press = (i: number) => {
    if (peek) { setQuery(''); onOpen(i); return; } // the words typed before could hide this line
    const li = rowOf(i);
    if (li) tapped.current = { i, top: li.getBoundingClientRect().top };
    onPick(picked === i ? null : i);
  };
  return (
    <div
      className={`flex-1 flex flex-col mt-2 border-t border-bone/10 lg:mt-0 lg:border-t-0 lg:border-l lg:col-start-2 lg:row-start-1 lg:row-span-3 ${peek ? 'min-h-12 overflow-hidden' : 'min-h-0'}`}
      onTouchStart={peek ? touchFrom : undefined}
      onTouchMove={peek ? (e) => {
        if (!scrolls(e)) return;
        touchAt.current = null;
        onOpen(null);
      } : undefined}
      onTouchEnd={peek ? () => { touchAt.current = null; } : undefined}
      onTouchCancel={peek ? () => { touchAt.current = null; } : undefined}
      onWheel={peek ? () => onOpen(null) : undefined}
    >
      {view === 'column' && <p className="px-4 pt-3 text-[11px] uppercase tracking-widest text-muted">Transcript · tap a line</p>}
      {peek ? (
        <button
          type="button"
          className="flex items-center justify-between gap-2 px-4 min-h-11 shrink-0 text-left text-[11px] uppercase tracking-widest text-bone active:bg-bone/10"
          onClick={() => onOpen(null)}
          aria-expanded={false}
          data-clip-lines-open
        >
          Transcript · tap a line
          <ChevronDownIcon className="w-5 h-5 rotate-180" />
        </button>
      ) : (
        /* The search sits apart from the lines (Chad, 2026-12-12: it "looks like it's kind of
           sitting right on top of the transcript"): space under it, and a rule above the list. */
        <div className={`px-4 pt-2 flex items-center gap-2 ${view === 'open' ? 'pb-2' : 'pb-3'}`}>
          <div className="relative flex-1">
            {/* 16px text: iOS Safari zooms the page into a smaller field on focus. */}
            {/* Not type="search": WebKit paints its own cancel control on one, beside the × below
                (components/search-bar.tsx says the same). */}
            <input
              ref={searchRef}
              type="text"
              className={`input w-full min-h-11 text-base ${SEARCH_CLEAR_PAD}`}
              placeholder="Search the transcript"
              aria-label="Search the transcript"
              value={query}
              onChange={(e) => { setQuery(e.target.value); foundPlace.current = 0; }}
              onKeyDown={(e) => {
                if (e.key === 'Escape' && query) { e.stopPropagation(); setQuery(''); }
                // The phone keyboard's own Search key puts it away: the results are here already.
                if (e.key === 'Enter' && view === 'open') e.currentTarget.blur();
              }}
              enterKeyHint="search"
              data-clip-search
            />
            <SearchClear value={query} onClear={() => setQuery('')} inputRef={searchRef} label="Clear the search" />
          </div>
          {q && <span className="text-xs text-muted tabular-nums shrink-0" aria-live="polite" data-clip-search-count>{rows.length} {rows.length === 1 ? 'line' : 'lines'}</span>}
        </div>
      )}
      <div className="relative flex-1 min-h-0 flex flex-col">
        <ol
          ref={box}
          tabIndex={-1}
          className={`flex-1 min-h-0 overscroll-contain [overflow-anchor:none] outline-none px-2 pt-2 border-t border-bone/10 ${peek ? 'overflow-hidden' : 'overflow-y-auto'} ${wayBack ? 'pb-16' : 'pb-2'}`}
          onTouchStart={peek ? undefined : (e) => { touchFrom(e); hold(); }}
          onTouchMove={peek ? undefined : (e) => { if (scrolls(e)) setFollow(false); }}
          onTouchEnd={peek ? undefined : () => { touchAt.current = null; hold(); }}
          onTouchCancel={peek ? undefined : () => { touchAt.current = null; hold(); }}
          onWheel={peek ? undefined : hold}
          onPointerDown={peek ? undefined : hold}
          onScroll={view === 'open' ? (e) => { (q ? foundPlace : place).current = e.currentTarget.scrollTop; } : undefined}
          data-clip-transcript
        >
          {q && rows.length === 0 && <li className="px-2 py-3 text-sm text-muted">No line says “{query.trim()}”.</li>}
          {rows.map(({ c, i }) => {
            const e = cueEnd(cues, i);
            const inClip = e > start && c.startTime < end;
            const now = playing && i === nowIdx;
            return (
              <li key={i} className={`border-l-2 ${inClip ? 'border-bolt bg-bolt/10' : 'border-transparent'}`} data-clip-in={inClip ? '' : undefined}>
                <button
                  type="button"
                  className={`w-full text-left px-2 py-2 min-h-11 lg:min-h-0 lg:py-1.5 text-sm leading-snug ${now ? 'text-bolt' : 'text-bone/90'}`}
                  onClick={() => press(i)}
                  aria-expanded={picked === i}
                  data-clip-cue={i}
                >
                  <span className="font-mono text-xs text-muted mr-2" data-clip-cue-time>{clipTimeLabel(c.startTime)}</span>
                  {c.text}
                </button>
                {picked === i && !peek && (
                  <div className="flex gap-2 px-2 pb-2">
                    <button type="button" className="btn-ghost btn-compact min-h-11" onClick={() => onSetStart(i)} data-clip-cue-start>SET START</button>
                    <button type="button" className="btn-ghost btn-compact min-h-11" onClick={() => onSetEnd(i)} data-clip-cue-end>SET END</button>
                  </div>
                )}
              </li>
            );
          })}
        </ol>
        {/* The way back to the line playing, only after a finger scrolled away from it. */}
        {wayBack && playing && (
          <button
            type="button"
            className="btn-ghost bg-ink absolute bottom-2 right-3 min-h-11 !px-3 normal-case"
            onClick={() => { heldUntil.current = 0; setFollow(true); centre(nearIdx, scrollBehavior()); }}
            aria-label="Now: back to the line playing"
            data-clip-follow
          >
            Now
          </button>
        )}
      </div>
    </div>
  );
}

const MY_CLIPS = '/podcasts/clips';

function SavedView({ url, clip, mayLeave, onVideo, postMakes, onLeave, children }: {
  url: string; clip: StoredClip; mayLeave: () => Promise<boolean>; onVideo: (held: VideoHeld) => void; postMakes: boolean; onLeave: () => void; children?: React.ReactNode;
}) {
  /** As on the clip page: once opened, the panel stays, so a made video is not lost. */
  const [video, setVideo] = useState<'never' | 'open' | 'shut'>('never');
  const [copied, setCopied] = useState(false);
  const router = useRouter();
  const pathname = usePathname();
  // "See all my clips" goes to the page FIRST and closes the sheet and the full player
  // once the address is there. Closed first, the sheet's history entry was stepped back
  // off (components/use-modal-history.ts, rule 3) before the push landed, and that step
  // undid the push: on a phone the press ended on the page under the player (Chad,
  // 2026-12-13; `e2e:clips` 6). After the push the current entry is no longer the
  // sheet's, so its close takes no step. The account menu's `goTo` does the same.
  const leaveOnArrival = useRef(false);
  const leave = () => { onLeave(); useApp.getState().setPlayerExpanded(false); };
  useEffect(() => {
    if (leaveOnArrival.current && pathname === MY_CLIPS) {
      leaveOnArrival.current = false;
      leave();
    }
  }); // every render: `leave` reads the current `onLeave`
  const toMyClips = async (e: React.MouseEvent<HTMLAnchorElement>) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    if (!(await mayLeave())) return;
    if (pathname === MY_CLIPS) { leave(); return; }
    leaveOnArrival.current = true;
    router.push(MY_CLIPS);
  };
  const canShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';
  return (
    <div className="p-5 flex-1 min-h-0 overflow-y-auto overscroll-contain flex flex-col gap-4 [&>*]:shrink-0" data-clip-saved>
      <p className="text-sm">Anyone with this link can listen to the clip.</p>
      <p className="font-mono text-sm break-all select-all card p-3" data-clip-url>{url}</p>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="btn-bolt min-h-11"
          onClick={() => { void navigator.clipboard?.writeText(url).then(() => setCopied(true), () => setCopied(false)); }}
          data-clip-copy
        >
          {copied ? '✓ COPIED' : 'COPY LINK'}
        </button>
        {canShare && (
          <button type="button" className="btn-ghost min-h-11" onClick={() => { void navigator.share({ url }).catch(() => {}); }}>
            SHARE
          </button>
        )}
        <SaveVideoButton open={video === 'open'} panelId="clip-saved-video" onClick={() => setVideo(video === 'open' ? 'shut' : 'open')} />
      </div>
      {video !== 'never' && (
        <div hidden={video !== 'open'}>
          {/* The clip's own file, never the player's: that can be at the next episode by now. */}
          <SaveVideo inWindow clip={clip} panelId="clip-saved-video" shown={video === 'open'} onHeld={onVideo} postMakes={postMakes} url={clip.snapshot.video?.url ?? clip.enclosureUrl} />
        </div>
      )}
      {children}
      {/* Leaves the player for the page: the sheet and the full player close on arrival
          (toMyClips), or they would cover it. */}
      <Link
        href={MY_CLIPS}
        onClick={toMyClips}
        className="text-sm underline underline-offset-4 min-h-11 inline-flex items-center self-start" data-clip-mine>
        See all my clips
      </Link>
    </div>
  );
}
