import type { SearchType } from '@/lib/util';

// Tiny inline icons that inherit currentColor — used in places where the ⚡
// emoji's color glyph clashes with a yellow background (e.g., .btn-bolt).
// Keep these path-only and dependency-free; lucide etc. is overkill here.

export function BoltIcon({ className = 'w-4 h-4' }: { className?: string }) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 24 24"
      className={`fill-current flex-shrink-0 ${className}`}
    >
      <path d="M13 2 3 14h7l-1 8 10-12h-7l1-8Z" />
    </svg>
  );
}

export function SunIcon({ className = 'w-4 h-4' }: { className?: string }) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`flex-shrink-0 ${className}`}
    >
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" />
    </svg>
  );
}

export function ShareIcon({ className = 'w-4 h-4' }: { className?: string }) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`flex-shrink-0 ${className}`}
    >
      <circle cx="18" cy="5" r="3" />
      <circle cx="6" cy="12" r="3" />
      <circle cx="18" cy="19" r="3" />
      <path d="M8.59 13.51l6.83 3.98M15.41 6.51l-6.82 3.98" />
    </svg>
  );
}

// Two chain links on a diagonal — the "this goes somewhere else" mark most sites
// use, and the one Chad asked for on a chapter that published a `url`. It
// replaced a `↗` there that nobody noticed. `currentColor`, like the rest.
export function LinkIcon({ className = 'w-4 h-4' }: { className?: string }) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`flex-shrink-0 ${className}`}
    >
      <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
      <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
    </svg>
  );
}

// Thumbs-up for the episode LIKE tile. Not the 👍 emoji: that is a colour glyph,
// yellow in BOTH states on every platform, so it was the one coloured icon in a
// monochrome row and could not show whether you had liked anything. This one
// takes `currentColor` — bone, then `bolt` once liked — and `filled` is the
// liked state, as ♥ is to ♡.
export function ThumbsUpIcon({ filled = false, className = 'w-4 h-4' }: { filled?: boolean; className?: string }) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 24 24"
      fill={filled ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`flex-shrink-0 ${className}`}
    >
      <path d="M14 9V5a3 3 0 0 0-3-3l-4 9v11h11.28a2 2 0 0 0 2-1.7l1.38-9a2 2 0 0 0-2-2.3zM7 22H4a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2h3" />
    </svg>
  );
}

// Coin with a "$" — the non-Lightning funding/support link (Patreon etc.),
// distinct from ShareIcon so SUPPORT and SHARE don't look alike.
export function CoinIcon({ className = 'w-4 h-4' }: { className?: string }) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`flex-shrink-0 ${className}`}
    >
      <circle cx="12" cy="12" r="9" />
      <path d="M14.5 9.4c-.6-.7-1.5-1-2.5-1-1.5 0-2.6.8-2.6 1.9 0 1.2 1.1 1.6 2.6 1.9s2.6.8 2.6 2c0 1.1-1.1 1.9-2.6 1.9-1 0-1.9-.3-2.5-1M12 6.8v10.4" />
    </svg>
  );
}

export function PipIcon({ className = 'w-4 h-4' }: { className?: string }) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`flex-shrink-0 ${className}`}
    >
      <rect x="2" y="4" width="20" height="16" rx="2" />
      <rect x="12" y="11" width="8" height="6" rx="1" fill="currentColor" stroke="none" />
    </svg>
  );
}

// The player's mute toggle (`<VolumeControl>`). One shape with two states, so
// the button never changes size: a speaker with sound waves, or the same
// speaker with an ✕ where the waves were. `currentColor`, like the others.
export function SpeakerIcon({ muted = false, className = 'w-4 h-4' }: { muted?: boolean; className?: string }) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`flex-shrink-0 ${className}`}
    >
      <path d="M4 9h4l5-4v14l-5-4H4z" fill="currentColor" />
      {muted ? (
        <path d="M16.5 9.5l5 5M21.5 9.5l-5 5" />
      ) : (
        <>
          <path d="M16 9.5a3.5 3.5 0 0 1 0 5" />
          <path d="M18.5 7a7 7 0 0 1 0 10" />
        </>
      )}
    </svg>
  );
}

// A filled disc with a down arrow cut out of it — "this plays from the file
// saved on THIS device" (`<PlaySource>`, #669). The disc is the finished state,
// the way a saved episode is a FILLED download control. Not a bare `↓`: in this
// app that arrow means a download is still RUNNING (`<DownloadMark>`'s "↓ 47%").
export function SavedIcon({ className = 'w-3 h-3' }: { className?: string }) {
  return (
    <svg aria-hidden viewBox="0 0 24 24" className={`fill-current flex-shrink-0 ${className}`}>
      <path
        fillRule="evenodd"
        d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20ZM11 6h2v7.17l2.59-2.58L17 12l-5 5-5-5 1.41-1.41L11 13.17V6Z"
      />
    </svg>
  );
}

// A cloud — "this plays over the network" (`<PlaySource>`, #669). Not `≋`:
// that glyph is the streaming-SATS meter, on the same line of the mini-bar.
export function CloudIcon({ className = 'w-3 h-3' }: { className?: string }) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`flex-shrink-0 ${className}`}
    >
      <path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z" />
    </svg>
  );
}

// Corner brackets pointing outward — enter fullscreen.
export function FullscreenIcon({ className = 'w-4 h-4' }: { className?: string }) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`flex-shrink-0 ${className}`}
    >
      <path d="M8 3H3v5M16 3h5v5M8 21H3v-5M16 21h5v-5" />
    </svg>
  );
}

// A chevron pointing down: put the fullscreen player away (its one close).
export function ChevronDownIcon({ className = 'w-4 h-4' }: { className?: string }) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.25"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`flex-shrink-0 ${className}`}
    >
      <path d="m6 9 6 6 6-6" />
    </svg>
  );
}

// The same brackets pointing inward — exit fullscreen.
export function ExitFullscreenIcon({ className = 'w-4 h-4' }: { className?: string }) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`flex-shrink-0 ${className}`}
    >
      <path d="M3 8h5V3M21 8h-5V3M3 16h5v5M21 16h-5v5" />
    </svg>
  );
}

/**
 * Skip-back / skip-forward: a broken circular arrow with the interval written
 * inside it — the idiom every podcast app uses, and the reason these are SVG
 * rather than glyphs. There is no character for "jump back fifteen seconds":
 * ⏪/⏩ mean *scan*, which is a different transport verb, and ↺/↻ beside a
 * separate number reads as two controls rather than one.
 *
 * The number is `<text>`, so it tracks the button's color with everything else
 * (`fill-current`) and the caller states the interval once — the same constant
 * that drives the seek, so the button cannot say 15 and jump 30. Rendered at
 * `fontSize` 9 against a 24-unit box: two digits fit inside the arc's gap
 * without touching it, which is why the arc is drawn open at the top.
 *
 * ONLY THE ARROW IS MIRRORED, and it is mirrored with SVG's own `transform`
 * attribute rather than a CSS one. The first version flipped the whole `<svg>`
 * with `style={{ transform: 'scaleX(-1)' }}` and flipped the label back with a
 * second CSS transform at `transformOrigin: 'center'` — and *what centre* is a
 * question CSS answers with `transform-box`, whose used value differs between
 * engines. In Chrome the 15 sat in the middle of the arc; on iOS it sat low and
 * to the right, reported from a phone as "the 10 in the skip back button is off
 * center". `translate(24,0) scale(-1,1)` on the `<g>` is the same mirror in the
 * viewBox's own coordinates — x becomes 24 − x — and it cannot reach the label,
 * because the label is not inside it.
 */
function SkipIcon({
  seconds,
  forward,
  className,
}: {
  seconds: number;
  forward: boolean;
  className: string;
}) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 24 24"
      className={`flex-shrink-0 ${className}`}
    >
      {/* Mirrored rather than drawn twice: the two icons are the same shape and
          keeping one path means they can't drift apart by a pixel.

          The path below is drawn as the FORWARD arrow — arc sweeping clockwise
          with the tip at the top right — so it is *back* that gets the mirror.
          Worth stating, because the first version had this the wrong way round
          and it is close to invisible in review: both buttons still showed a
          circular arrow with the right number, just each wearing the other's
          direction. */}
      <g
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        transform={forward ? undefined : 'translate(24,0) scale(-1,1)'}
      >
        {/* Open at the top so the digits sit in the gap, not on the stroke. */}
        <path d="M20 12a8 8 0 1 1-3.5-6.6" />
        <path d="M16.2 2.3v3.6h-3.6" />
      </g>
      {/* No transform of any kind: the mirror above is on the `<g>`, so the
          label is already upright and already centred on the 24-unit box. */}
      <text x="12" y="15.5" textAnchor="middle" fontSize="9" className="fill-current">
        {seconds}
      </text>
    </svg>
  );
}

export function SkipBackIcon({ seconds, className = 'w-6 h-6' }: { seconds: number; className?: string }) {
  return <SkipIcon seconds={seconds} forward={false} className={className} />;
}

export function SkipForwardIcon({ seconds, className = 'w-6 h-6' }: { seconds: number; className?: string }) {
  return <SkipIcon seconds={seconds} forward className={className} />;
}

export function MoonIcon({ className = 'w-4 h-4' }: { className?: string }) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`flex-shrink-0 ${className}`}
    >
      <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
    </svg>
  );
}

/**
 * A QR code, and the finder squares are the whole point: three corners with a
 * ring and a filled centre is what the eye reads as "scan me" at 12 pixels.
 * The scattered modules are decoration and are deliberately sparse — a denser
 * grid turns to mud at this size.
 *
 * Filled rather than stroked, unlike most of the icons above, because it sits
 * on a light tile in the sign-in list where a 2px stroke reads as grey.
 */
export function QrIcon({ className = 'w-4 h-4' }: { className?: string }) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 24 24"
      className={`fill-current flex-shrink-0 ${className}`}
    >
      {/* Three finder squares: outer ring drawn as four bars, filled centre. */}
      <path d="M3 3h7v7H3V3Zm2 2v3h3V5H5Z" />
      <path d="M14 3h7v7h-7V3Zm2 2v3h3V5h-3Z" />
      <path d="M3 14h7v7H3v-7Zm2 2v3h3v-3H5Z" />
      {/* Sparse data modules in the free quadrant. */}
      <path d="M14 14h3v3h-3v-3Zm5 0h2v2h-2v-2Zm-5 5h2v2h-2v-2Zm4 1h3v1h-3v-1Zm2-3h1v2h-1v-2Z" />
    </svg>
  );
}

/**
 * A key — the bunker/`bunker://` mark. Every signer that hands out one of those
 * URIs draws itself with a key (Clave's own App Store icon included), so this
 * is the shape a user is already looking for rather than one invented here.
 */
export function KeyIcon({ className = 'w-4 h-4' }: { className?: string }) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 24 24"
      className={`fill-current flex-shrink-0 ${className}`}
    >
      <path d="M15 3a6 6 0 0 0-5.66 8L3 17.34V21h3.66l1.5-1.5V18h1.5v-1.5H11l2-2A6 6 0 1 0 15 3Zm2 5.5a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0Z" />
    </svg>
  );
}

/** A bug: "Report a bug" in the account menu (Chad, 2026-12-06: "put a little bug in front of" it). */
export function BugIcon({ className = 'w-4 h-4' }: { className?: string }) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`flex-shrink-0 ${className}`}
    >
      <path d="M8 2l1.88 1.88M14.12 3.88 16 2M9 7.13v-1a3 3 0 1 1 6 0v1" />
      <path d="M12 20c-3.3 0-6-2.7-6-6v-3a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v3c0 3.3-2.7 6-6 6Zm0 0v-9" />
      <path d="M6.53 9C4.6 8.8 3 7.1 3 5M6 13H2M3 21c0-2.1 1.7-3.9 3.8-4M20.97 5c0 2.1-1.6 3.8-3.5 4M22 13h-4M17.2 17c2.1.1 3.8 1.9 3.8 4" />
    </svg>
  );
}

/** A place in an episode, marked to clip later. `filled` for a moment after the tap. */
export function BookmarkIcon({ className = 'w-4 h-4', filled = false }: { className?: string; filled?: boolean }) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 24 24"
      fill={filled ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`flex-shrink-0 ${className}`}
    >
      <path d="M6 3h12v18l-6-4.5L6 21z" />
    </svg>
  );
}

/**
 * Open scissors: ✂ CLIP and "My clips". It replaced the ✂ text glyph, which most
 * fonts draw thin and small, so it was hard to see on the tile (Chad, alpha,
 * 2026-12-12: "The scissors are kind of hard to see").
 */
export function ScissorsIcon({ className = 'w-4 h-4' }: { className?: string }) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`flex-shrink-0 ${className}`}
    >
      <circle cx="6" cy="6" r="3" />
      <circle cx="6" cy="18" r="3" />
      <path d="M8.5 7.8 20 18.5M8.5 16.2 20 5.5" />
    </svg>
  );
}

/** A film camera: a clip that was made from the video of its episode. */
export function VideoIcon({ className = 'w-4 h-4' }: { className?: string }) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`flex-shrink-0 ${className}`}
    >
      <rect x="2" y="6" width="13" height="12" rx="2" />
      <path d="m15 11 7-4v10l-7-4" />
    </svg>
  );
}

/** A door with an arrow out of it: "Sign out" in the account menu. */
export function SignOutIcon({ className = 'w-4 h-4' }: { className?: string }) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`flex-shrink-0 ${className}`}
    >
      <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9" />
    </svg>
  );
}

/**
 * A puzzle piece — the universal browser-extension mark, which is what Chrome
 * and Firefox both put in their own toolbars. Named after what it IS rather
 * than what it means, like the rest of this file.
 */
export function PuzzleIcon({ className = 'w-4 h-4' }: { className?: string }) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 24 24"
      className={`fill-current flex-shrink-0 ${className}`}
    >
      <path d="M10 2a2.5 2.5 0 0 1 2.5 2.5V5H15a1 1 0 0 1 1 1v2.5h.5a2.5 2.5 0 1 1 0 5H16V16a1 1 0 0 1-1 1h-2.5v-.5a2.5 2.5 0 1 0-5 0V17H5a1 1 0 0 1-1-1v-2.5h.5a2.5 2.5 0 1 0 0-5H4V6a1 1 0 0 1 1-1h2.5v-.5A2.5 2.5 0 0 1 10 2Z" />
    </svg>
  );
}

/*
 * The search-type glyphs: one per option of the search box's type menu, and the
 * same shape wherever that type is named — the home page's BROWSE buttons, the
 * `PLAYLIST` stamp on a result row, the /demu page's "Self-hosted" badge.
 *
 * FILLED, like the `♫` they replace, because the menu's MUSIC note was the
 * reference ("an icon like music has"). Inline SVG rather than more characters
 * because there is no text glyph for a microphone, and because a character
 * falls back to whatever font the platform has: the `♫` drew at one width on
 * iOS and another on desktop, so labels after it never lined up.
 *
 * Sized in `em`, so one icon follows the text it sits in — 11px on a
 * `.btn-mini`, 12px in a menu row, 14px on a `.btn-ghost`.
 */
const TYPE_ICON = 'w-[1.15em] h-[1.15em]';

/** Two beamed eighth notes — `♫`, drawn. MUSIC. */
export function MusicNoteIcon({ className = TYPE_ICON }: { className?: string }) {
  return (
    <svg aria-hidden viewBox="0 0 24 24" className={`fill-current flex-shrink-0 ${className}`}>
      <path d="M8 17.5V5.6L20 2.6v12.9h-1.6V6.5L9.6 8.7v8.8Z" />
      <ellipse cx="5.6" cy="17.6" rx="3.4" ry="2.6" transform="rotate(-20 5.6 17.6)" />
      <ellipse cx="16" cy="15.6" rx="3.4" ry="2.6" transform="rotate(-20 16 15.6)" />
    </svg>
  );
}

/**
 * An emu in headphones — DEMU. A play on the name and on the emu with
 * headphones that is the de-mu GitHub account's picture (the home of the DeMu
 * feed template); a new drawing on that idea, not that artwork (Chad,
 * 2026-11-19). Also the /demu page's "Self-hosted" badge.
 */
export function EmuIcon({ className = TYPE_ICON }: { className?: string }) {
  return (
    <svg aria-hidden viewBox="0 0 24 24" className={`fill-current flex-shrink-0 ${className}`}>
      <EmuShapes />
    </svg>
  );
}

/** Head and neck, with a gap around the ear cup and the eye cut out. */
export const EMU_HEAD = 'M9.7 14.22A4.4 4.4 0 0 0 8.77 7.12L9.3 5.3 10.7 5.9 10.4 3.9 12 5.1 12.3 3.1 13.6 4.7 14.6 3.4 15 5.3 16.4 5 15.9 6.6C18.4 7.4 20.8 8.8 22.7 10.4c.5.4.3 1.1-.3 1.2C20.6 12 18.2 12.4 16 12.7C14.3 13.4 13.5 14.9 13.5 17C13.5 19.6 14.4 21.8 15.4 24H9.1C9.6 21.6 9.7 19.2 9.7 16.4ZM13.1 8.9a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0Z';
/** The headphones' band, over the crown to the far ear. */
export const EMU_BAND = 'M4.6 9.4C4.4 4.6 7.8 1.6 11.9 1.6c1.8 0 3.3.5 4.6 1.4';

/**
 * The emu's three shapes, in ONE place: `EmuIcon` and `HolidayEmuIcon`
 * (components/demu-costumes.tsx) both draw them, so a costume can never wear a
 * different emu (`e2e:demuholiday` compares the markup, and `e2e:typeicons`
 * holds `EmuIcon` to the menu's DEMU glyph).
 */
export function EmuShapes() {
  return (
    <>
      <path fillRule="evenodd" d={EMU_HEAD} />
      <circle cx="6.7" cy="11" r="3.3" />
      <path d={EMU_BAND} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </>
  );
}

/** The RSS mark — a podcast is a feed. PODCASTS. */
export function RssIcon({ className = TYPE_ICON }: { className?: string }) {
  return (
    <svg aria-hidden viewBox="0 0 24 24" className={`fill-current flex-shrink-0 ${className}`}>
      <circle cx="5.5" cy="18.5" r="2.3" />
      <path d="M4 11a9 9 0 0 1 9 9M4 4a16 16 0 0 1 16 16" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" />
    </svg>
  );
}

/** A list with a play triangle. PLAYLISTS — not `♫`, which is MUSIC's. */
export function PlaylistIcon({ className = TYPE_ICON }: { className?: string }) {
  return (
    <svg aria-hidden viewBox="0 0 24 24" className={`fill-current flex-shrink-0 ${className}`}>
      <rect x="2" y="4.5" width="13" height="2.2" rx="1.1" />
      <rect x="2" y="10" width="13" height="2.2" rx="1.1" />
      <rect x="2" y="15.5" width="8" height="2.2" rx="1.1" />
      <path d="M14 13.2v8.6l7-4.3Z" />
    </svg>
  );
}

/**
 * A key — an npub is a public key. NPUB, in the menu, in the search box's
 * left slot and on the "look it up" chip (Chad, 2026-11-19: the ⚡ read as
 * Lightning, not as a person's key). Stroked: the bow is a ring. Not
 * `KeyIcon`, the filled bunker mark the sign-in modal draws.
 */
export function NpubKeyIcon({ className = TYPE_ICON }: { className?: string }) {
  return (
    <svg aria-hidden viewBox="0 0 24 24" className={`fill-current flex-shrink-0 ${className}`}>
      <circle cx="7.5" cy="12" r="3.6" fill="none" stroke="currentColor" strokeWidth="2.4" />
      <path d="M11.1 12H21.5M18.5 12v3.6M15.5 12v2.6" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Three stacked layers — every kind at once. ALL. */
export function LayersIcon({ className = TYPE_ICON }: { className?: string }) {
  return (
    <svg aria-hidden viewBox="0 0 24 24" className={`fill-current flex-shrink-0 ${className}`}>
      <path d="M12 2 21.5 7 12 12 2.5 7Z" />
      <path d="M2.5 11.5 12 16.5l9.5-5M2.5 16 12 21l9.5-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** The glyph for one search type — six SVGs, one per type. */
export function SearchTypeIcon({ type }: { type: SearchType }) {
  switch (type) {
    case 'all': return <LayersIcon />;
    case 'music': return <MusicNoteIcon />;
    case 'demu': return <EmuIcon />;
    case 'podcast': return <RssIcon />;
    case 'playlist': return <PlaylistIcon />;
    case 'npub': return <NpubKeyIcon />;
  }
}

// ⤮ SHUFFLE and ↻ REPEAT on a playlist (docs/ui.md, "The playlist shuffle and
// repeat"): the standard player glyphs, two crossing arrows and a loop of two
// arrows, as SVG so they inherit `currentColor` (REPEAT's ON state is bolt).
export function ShuffleIcon({ className = 'w-5 h-5' }: { className?: string }) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`flex-shrink-0 ${className}`}
    >
      <path d="M16 3h5v5M4 20 21 3M21 16v5h-5M15 15l6 6M4 4l5 5" />
    </svg>
  );
}

export function RepeatIcon({ className = 'w-5 h-5' }: { className?: string }) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`flex-shrink-0 ${className}`}
    >
      <path d="M17 1l4 4-4 4M3 11V9a4 4 0 0 1 4-4h14M7 23l-4-4 4-4M21 13v2a4 4 0 0 1-4 4H3" />
    </svg>
  );
}
