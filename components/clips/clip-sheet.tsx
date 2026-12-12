'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { ModalShell } from '@/components/modal-shell';
import { useConfirm } from '@/components/confirm-dialog';
import { StartChoice } from '@/components/community/start-choice';
import { useApp } from '@/lib/store';
import { textHoldsSecret } from '@/lib/nostr/npub-input';
import { ensureGuestKey, guestSigner, loadGuestKey } from '@/lib/community/guest-key';
import { clipErrorLine, publishClip } from '@/lib/community/clip-client';
import {
  CLIP_DEFAULT_SEC, CLIP_TITLE_MAX, clipProblemLine, clipTimeLabel, clipTimeProblems, validateClipFields,
  cueEnd, type ClipDraft, type ClipProblem, type ClipVisibility,
} from '@/lib/community/clip-rules';
import { clipTargetFor } from '@/lib/clips';
import { announceClipsChanged } from './episode-clips';
import type { TranscriptCue } from '@/lib/transcript';
import type { Episode, Podcast } from '@/lib/types';

/**
 * "Make a clip" (docs/ui.md, "Clips"; the spec's sketch in
 * docs/superpowers/specs/2026-12-12-clips-design.md). Chad's model is Podverse's mobile
 * clipper: it opens at the time playing, and a TAP ON A TIME BOX SETS IT TO NOW ("you
 * don't have to type in the times which is really nice"), so the listener plays, taps
 * START, plays on, taps END. A tap on a transcript line offers SET START / SET END.
 *
 * It drives the ONE media element `<Player>` owns (seek, skip, play/pause and the clip
 * preview through the store), never a second one: two elements would play over each other
 * and fight the lock screen.
 */
export function ClipSheet({
  episode,
  podcast,
  duration,
  cues,
  onSeek,
  onSkip,
  onClose,
}: {
  episode: Episode;
  podcast: Podcast;
  duration: number;
  cues: TranscriptCue[] | null;
  onSeek: (t: number) => void;
  onSkip: (deltaSec: number) => void;
  onClose: () => void;
}) {
  const positionSec = useApp((s) => s.positionSec);
  const isPlaying = useApp((s) => s.isPlaying);
  const togglePlay = useApp((s) => s.togglePlay);
  const playClip = useApp((s) => s.playClip);
  const identity = useApp((s) => s.identity);
  const setSignInOpen = useApp((s) => s.setSignInOpen);
  const target = useMemo(() => clipTargetFor(episode, podcast), [episode, podcast]);
  const knownDuration = Number.isFinite(duration) && duration > 0 ? duration : null;

  // Opens AT THE TIME PLAYING. Nothing moves: playback keeps going.
  const [initial] = useState(() => {
    const start = Math.floor(useApp.getState().positionSec);
    const end = knownDuration ? Math.min(start + CLIP_DEFAULT_SEC, Math.floor(knownDuration)) : start + CLIP_DEFAULT_SEC;
    return { start, end: end > start ? end : start + CLIP_DEFAULT_SEC };
  });
  const [start, setStart] = useState(initial.start);
  const [end, setEnd] = useState(initial.end);
  const [title, setTitle] = useState('');
  const [visibility, setVisibility] = useState<ClipVisibility>('public');
  const [tried, setTried] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<{ id: string; url: string } | null>(null);
  const [choice, setChoice] = useState(false);
  const [picked, setPicked] = useState<number | null>(null);
  const [flash, setFlash] = useState<'start' | 'end' | null>(null);
  const [confirm, confirmElement] = useConfirm();

  const dirty = !saved && (start !== initial.start || end !== initial.end || title.trim() !== '');

  const problems: ClipProblem[] = useMemo(() => {
    const out = clipTimeProblems(start, end, knownDuration);
    const f = validateClipFields({ title, visibility, ownerName: '' }, textHoldsSecret);
    if (!f.ok) out.push(...f.problems);
    return out;
  }, [start, end, knownDuration, title, visibility]);

  // A preview started here holds the player at its end; closing the sheet lets go of it.
  useEffect(() => () => {
    if (useApp.getState().clip?.id === 'draft') useApp.getState().setClip(null);
  }, []);

  useEffect(() => {
    if (!flash) return;
    const t = setTimeout(() => setFlash(null), 600);
    return () => clearTimeout(t);
  }, [flash]);

  const close = async () => {
    if (saving) return;
    if (dirty && !(await confirm({
      title: 'Discard this clip?',
      body: 'The start, the end and the title you set are not saved.',
      confirmLabel: 'Discard',
      cancelLabel: 'Keep editing',
      danger: true,
    }))) return;
    onClose();
  };

  const now = () => Math.floor(useApp.getState().positionSec);
  const setStartAt = (t: number) => { setStart(Math.max(0, t)); setFlash('start'); };
  const setEndAt = (t: number) => {
    const cap = knownDuration ? Math.floor(knownDuration) + 1 : Infinity;
    setEnd(Math.min(Math.max(0, t), cap));
    setFlash('end');
  };

  const preview = (from: number, to: number) => {
    playClip(episode, podcast, { id: 'draft', startSec: from, endSec: to, title: title || episode.title });
  };

  const draft = (): ClipDraft | null => {
    if (!target) return null;
    return {
      ...target,
      durationSec: knownDuration,
      startSec: start,
      endSec: end,
      title: title.trim(),
      visibility,
      ownerName: identity?.profile?.name?.trim().slice(0, 80) ?? '',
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
      setSaved({ id: out.id, url: `${location.origin}${out.url}` });
      announceClipsChanged();
    } catch (e) {
      setError(clipErrorLine(e));
    } finally {
      setSaving(false);
    }
  };

  const save = async () => {
    setTried(true);
    if (problems.length || saving) return;
    if (identity) return send(false);
    if (await loadGuestKey().catch(() => null)) return send(true);
    setChoice(true);
  };

  if (!target) return null;
  const length = end > start ? end - start : 0;
  const shade = knownDuration
    ? `linear-gradient(to right, transparent ${(start / knownDuration) * 100}%, rgb(var(--bolt) / 0.35) ${(start / knownDuration) * 100}%, rgb(var(--bolt) / 0.35) ${(Math.min(end, knownDuration) / knownDuration) * 100}%, transparent ${(Math.min(end, knownDuration) / knownDuration) * 100}%)`
    : undefined;

  return (
    <ModalShell
      onClose={() => { void close(); }}
      label="Make a clip"
      dismissable={!saving}
      clearsPlayer={false}
      className="w-full max-w-lg h-full sm:h-[min(52rem,100%)] max-h-full flex flex-col overflow-hidden"
    >
      <div className="flex flex-col h-full min-h-0" data-clip-sheet>
        <header className="flex items-center justify-between gap-2 border-b border-bone/10 px-2 py-1">
          <button type="button" className="btn-inline min-h-11 px-3" onClick={() => { void close(); }} disabled={saving} data-clip-cancel>
            {saved ? 'Close' : 'Cancel'}
          </button>
          <h2 className="font-display text-lg">{saved ? 'Clip saved' : 'Make a clip'}</h2>
          {saved ? (
            <button type="button" className="btn-inline min-h-11 px-3 text-bolt" onClick={onClose} data-clip-done>Done</button>
          ) : (
            <button type="button" className="btn-inline min-h-11 px-3 text-bolt font-bold" onClick={() => { void save(); }} disabled={saving} aria-busy={saving} data-clip-save>
              {saving ? 'Saving…' : 'Save'}
            </button>
          )}
        </header>

        {saved ? (
          <SavedView url={saved.url} onLeave={onClose} />
        ) : (
          <>
            <div className="px-4 pt-3 flex flex-col gap-3">
              <p className="text-xs text-muted truncate">{episode.title}{podcast.title ? ` · ${podcast.title}` : ''}</p>
              <label className="flex flex-col gap-1">
                <span className="sr-only">Clip title</span>
                <input
                  className="input text-base"
                  placeholder="Clip title"
                  value={title}
                  maxLength={CLIP_TITLE_MAX + 20}
                  onChange={(e) => setTitle(e.target.value)}
                  enterKeyHint="done"
                  data-clip-title
                />
              </label>
              <div className="flex items-center gap-3">
                <select
                  className="input text-base w-auto min-h-11"
                  value={visibility}
                  onChange={(e) => setVisibility(e.target.value === 'link' ? 'link' : 'public')}
                  aria-label="Who can find this clip"
                  data-clip-visibility
                >
                  <option value="public">Public</option>
                  <option value="link">Link only</option>
                </select>
                <span className="text-xs text-muted">
                  {visibility === 'public' ? 'Shows on the episode. Anyone can find it.' : 'Only people with the link can open it.'}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <TimeBox
                  label="START" value={start} flash={flash === 'start'}
                  onSet={() => setStartAt(now())}
                  onNudge={(d) => setStartAt(start + d)}
                  onPreview={() => preview(start, end)}
                  previewLabel="Play the clip"
                  attr="start"
                />
                <TimeBox
                  label="END" value={end} flash={flash === 'end'}
                  onSet={() => setEndAt(now())}
                  onNudge={(d) => setEndAt(end + d)}
                  onPreview={() => preview(Math.max(start, end - 3), end)}
                  previewLabel="Play the last 3 seconds"
                  attr="end"
                />
              </div>
              <p className="text-xs text-muted">Tap START or END to set it to the time playing now.</p>
              <p className="text-sm font-mono" data-clip-length>Length {clipTimeLabel(length)}</p>
              {(tried || problems.some((p) => p !== 'end' && p !== 'too-short')) && problems.length > 0 && (
                <ul className="text-sm text-bone" role="alert" data-clip-problems>
                  {[...new Set(problems.map(clipProblemLine))].map((l) => <li key={l}>{l}</li>)}
                </ul>
              )}
              {error && <p className="text-sm text-bone" role="alert" data-clip-error>{error}</p>}
            </div>

            {cues?.length ? (
              <TranscriptPick
                cues={cues}
                positionSec={positionSec}
                start={start}
                end={end}
                picked={picked}
                onPick={setPicked}
                onSetStart={(i) => { setStartAt(Math.floor(cues[i].startTime)); setPicked(null); }}
                onSetEnd={(i) => { setEndAt(Math.ceil(cueEnd(cues, i))); setPicked(null); }}
              />
            ) : (
              <div className="flex-1 min-h-0" />
            )}

            <footer className="border-t border-bone/10 px-4 pt-2 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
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
                <span>{knownDuration ? clipTimeLabel(knownDuration) : ''}</span>
              </div>
              <div className="flex items-center justify-between mt-1">
                {[-10, -1].map((d) => (
                  <button key={d} type="button" className="btn-inline min-h-11 min-w-11 font-mono" onClick={() => onSkip(d)} aria-label={`Back ${-d} seconds`}>{d}</button>
                ))}
                <button type="button" className="btn-bolt rounded-full min-h-12 min-w-12" onClick={togglePlay} aria-label={isPlaying ? 'Pause' : 'Play'} data-clip-toggle>
                  {isPlaying ? '❚❚' : '▶'}
                </button>
                {[1, 30].map((d) => (
                  <button key={d} type="button" className="btn-inline min-h-11 min-w-11 font-mono" onClick={() => onSkip(d)} aria-label={`Forward ${d} seconds`}>+{d}</button>
                ))}
              </div>
            </footer>
          </>
        )}
      </div>
      {choice && (
        <StartChoice
          when="publish"
          thing="clip"
          onClose={() => setChoice(false)}
          onSignIn={() => { setChoice(false); setSignInOpen(true); }}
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

function TimeBox({
  label, value, flash, onSet, onNudge, onPreview, previewLabel, attr,
}: {
  label: string;
  value: number;
  flash: boolean;
  onSet: () => void;
  onNudge: (d: number) => void;
  onPreview: () => void;
  previewLabel: string;
  attr: 'start' | 'end';
}) {
  return (
    <div className={`card p-2 flex flex-col gap-1 transition-colors ${flash ? 'border-bolt' : ''}`} data-clip-box={attr}>
      <div className="flex items-stretch gap-1">
        <button
          type="button"
          className="flex-1 min-h-11 text-left px-2 rounded active:bg-bone/10"
          onClick={onSet}
          aria-label={`Set ${label.toLowerCase()} to the time playing now (${clipTimeLabel(value)})`}
          data-clip-set={attr}
        >
          <span className="block text-[11px] uppercase tracking-widest text-muted">{label}</span>
          <span className="block font-mono text-lg" data-clip-value={attr}>{clipTimeLabel(value)}</span>
        </button>
        <button type="button" className="btn-inline min-h-11 min-w-11" onClick={onPreview} aria-label={previewLabel} data-clip-preview={attr}>▶</button>
      </div>
      <div className="flex justify-between">
        <button type="button" className="btn-inline min-h-11 min-w-11 font-mono text-sm" onClick={() => onNudge(-1)} aria-label={`${label} one second earlier`}>−1s</button>
        <button type="button" className="btn-inline min-h-11 min-w-11 font-mono text-sm" onClick={() => onNudge(1)} aria-label={`${label} one second later`}>+1s</button>
      </div>
    </div>
  );
}

function TranscriptPick({
  cues, positionSec, start, end, picked, onPick, onSetStart, onSetEnd,
}: {
  cues: TranscriptCue[];
  positionSec: number;
  start: number;
  end: number;
  picked: number | null;
  onPick: (i: number | null) => void;
  onSetStart: (i: number) => void;
  onSetEnd: (i: number) => void;
}) {
  const box = useRef<HTMLOListElement | null>(null);
  // Opens with the clip's start in view; after that the listener scrolls.
  useEffect(() => {
    const ol = box.current;
    if (!ol) return;
    const i = cues.findIndex((c, k) => cueEnd(cues, k) > start);
    const li = i >= 0 ? ol.children[i] as HTMLElement | undefined : undefined;
    if (li) ol.scrollTop = Math.max(0, li.offsetTop - ol.offsetTop - 48);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div className="flex-1 min-h-0 flex flex-col mt-2 border-t border-bone/10">
      <p className="px-4 pt-2 text-[11px] uppercase tracking-widest text-muted">Transcript · tap a line</p>
      <ol ref={box} className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-2 pb-2" data-clip-transcript>
        {cues.map((c, i) => {
          const e = cueEnd(cues, i);
          const inClip = e > start && c.startTime < end;
          const now = positionSec >= c.startTime && positionSec < e;
          return (
            <li key={i} className={`rounded ${inClip ? 'bg-bolt/15' : ''}`}>
              <button
                type="button"
                className={`w-full text-left px-2 py-2 min-h-11 text-sm leading-snug ${now ? 'text-bolt' : 'text-bone/90'}`}
                onClick={() => onPick(picked === i ? null : i)}
                aria-expanded={picked === i}
                data-clip-cue={i}
              >
                <span className="font-mono text-xs text-muted mr-2">{clipTimeLabel(c.startTime)}</span>
                {c.text}
              </button>
              {picked === i && (
                <div className="flex gap-2 px-2 pb-2">
                  <button type="button" className="btn-ghost btn-compact min-h-11" onClick={() => onSetStart(i)} data-clip-cue-start>SET START</button>
                  <button type="button" className="btn-ghost btn-compact min-h-11" onClick={() => onSetEnd(i)} data-clip-cue-end>SET END</button>
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function SavedView({ url, onLeave }: { url: string; onLeave: () => void }) {
  const [copied, setCopied] = useState(false);
  const canShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';
  return (
    <div className="p-5 flex flex-col gap-4" data-clip-saved>
      <p className="text-sm">Anyone with this link can listen to the clip.</p>
      <p className="font-mono text-sm break-all select-all card p-3" data-clip-url>{url}</p>
      <div className="flex flex-wrap gap-3">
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
      </div>
      {/* Leaves the player for the page: the sheet and the full player close first,
          or they would cover it (no live page here, so no early-close race; see goTo). */}
      <Link
        href="/podcasts/clips"
        onClick={() => { onLeave(); useApp.getState().setPlayerExpanded(false); }}
        className="text-sm underline underline-offset-4 min-h-11 inline-flex items-center self-start" data-clip-mine>
        See all my clips
      </Link>
    </div>
  );
}
