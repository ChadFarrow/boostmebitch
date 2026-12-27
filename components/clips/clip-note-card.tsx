'use client';
import { clipRangeLabel, clipTimeLabel } from '@/lib/community/clip-rules';
import type { NoteClip } from '@/lib/nostr/clip-event';
import type { Podcast } from '@/lib/types';
import { resolveClipEpisode, useClipPlay } from './use-clip-play';

/**
 * The clip a note carries (its `clip` tag, from this app or from another one), with ▶ for that
 * stretch only (docs/ui.md, "Clips on Nostr"). Every value is a STRANGER'S: `clip` comes from
 * `clipOfNote` and `title` from `clipNoteText`, which refuse what is no clip and no title. The
 * title is plain text here, never `renderNostrText`, so nothing in it becomes a link.
 */
export function ClipNoteCard({ noteId, clip, title, link, podcast }: {
  noteId: string;
  clip: NoteClip;
  title: string;
  /** The clip's own page, from `clipNoteText`: https, or ''. Its HOST is the text, so nobody is sent to a place that the card does not name. */
  link: string;
  podcast: Podcast | null;
}) {
  const name = title || 'Clip';
  const { on, state, press } = useClipPlay(
    // Not a clip id of this site: the two never read as one clip in the player.
    { id: `note:${noteId}`, startSec: clip.startSec, endSec: clip.endSec, title: name },
    () => resolveClipEpisode(clip, { podcast }),
  );
  const problem = state === 'missing' ? 'This episode could not be found right now. Press ▶ to try again.'
    : state === 'past' ? 'This clip starts after the end of the episode, so it cannot play.' : '';
  return (
    <div className="mt-2 border border-line rounded bg-ink/40 p-2.5" data-clip-note-card={noteId}>
      <div className="flex items-center gap-3">
        <button
          type="button"
          className="btn-ghost min-h-11 w-11 px-0 shrink-0"
          aria-label={title ? `Play clip ${title}` : 'Play clip'}
          aria-pressed={on}
          aria-busy={state === 'busy'}
          onClick={() => void press()}
          data-clip-note-play
        >
          {state === 'busy' ? '…' : on ? '❚❚' : '▶'}
        </button>
        <span className="min-w-0 flex-1 flex flex-col">
          <bdi className="text-sm text-bone break-words" data-clip-note-title>{name}</bdi>
          <span className="text-xs text-muted font-mono" data-clip-note-range>
            {clipRangeLabel(clip.startSec, clip.endSec)} <span className="whitespace-nowrap">· {clipTimeLabel(clip.endSec - clip.startSec)}</span>
          </span>
        </span>
      </div>
      {link && (
        <a
          href={link}
          target="_blank"
          rel="noopener noreferrer"
          className="mt-1 inline-flex items-center min-h-11 sm:min-h-6 text-xs text-nostr underline underline-offset-2 break-words"
          data-clip-note-link
        >
          <span className="sr-only">The clip&rsquo;s page on </span>{new URL(link).host} →
        </a>
      )}
      {problem && <p className="text-xs text-muted pt-2" role="status" data-clip-note-problem>{problem}</p>}
    </div>
  );
}
