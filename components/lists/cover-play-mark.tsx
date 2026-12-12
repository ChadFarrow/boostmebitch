/**
 * THE TOUCH SCREEN'S PLAY MARK: a faint, see-through ▶ in the middle of an
 * idle cover that plays when pressed (`<PodcastRow>`'s `coverPlay`) and of an
 * episode row's cover that is not the current one (`<EpisodeList>`).
 *
 * Why it exists: on a phone, which has no hover, nothing on a cover said that
 * a press plays it (UI review, 2026-12-08, finding 3). Why it looks like this:
 * Chad turned down a mark BESIDE the art twice — the round 24px badge outside
 * the bottom-right corner was "too distracting" (2026-11-17), and he asked for
 * "a transparent overlay kind of on the art" then; a solid 20px square in the
 * corner "covers up the art" (2026-12-09, Telegram 583). His words for this
 * one (Telegram 585): "faint, transparent play button over the art ... I don't
 * really want a button". So: no box, no circle, no border — a bare triangle at
 * `COVER_PLAY_MARK_OPACITY`, with a soft dark shadow so it still reads on a
 * light cover.
 *
 * Touch screens only (`[@media(hover:hover)]:hidden`): with a mouse the cover
 * shows its art and the hover overlay, as before. It never changes on hover or
 * press, so iOS's held hover cannot make an idle cover read as "current". The
 * caller draws it on an idle cover only: every other state (loading, playing,
 * paused, failed, the current row) draws its full overlay, and two marks on
 * one cover would say two things. `aria-hidden`: the cover button's own label
 * says Play. An SVG, not a ▶ character: iOS can draw that character as a
 * colour emoji, and its box differs per font.
 */
const COVER_PLAY_MARK_OPACITY = 'opacity-70';

export function CoverPlayMark({ kind }: { kind: 'cover' | 'row' }) {
  return (
    <span
      aria-hidden
      data-cover-play-badge={kind === 'cover' ? '' : undefined}
      data-row-play-badge={kind === 'row' ? '' : undefined}
      className={`absolute inset-px grid place-items-center pointer-events-none text-bone ${COVER_PLAY_MARK_OPACITY} [@media(hover:hover)]:hidden`}
    >
      <svg viewBox="0 0 24 24" className="w-[42%] h-[42%] drop-shadow-[0_0_3px_rgba(0,0,0,0.75)]" fill="currentColor">
        <path d="M8 5.5v13l10.5-6.5z" />
      </svg>
    </span>
  );
}
