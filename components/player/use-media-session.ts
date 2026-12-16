'use client';

import { useEffect, useRef, useState } from 'react';
import { useApp } from '@/lib/store';
import { artCandidates, playsAsTracks } from '@/lib/util';
import { logPlayback } from '@/lib/playback-log';
import { BRAND } from '@/lib/brand';
import type { Episode, Podcast } from '@/lib/types';

/**
 * How long the now-playing artwork must hold still before the lock screen is
 * told about it. See the settle effect below for why this exists at all.
 */
const LOCK_ART_SETTLE_MS = 3000;

/**
 * The brand's own logo, the lock screen's picture when the item has none to
 * give. Square, 512 px, PNG, served by this app from `public/` — the same file
 * the web manifest names, so the size is measured, not guessed. Per brand
 * (`BRAND.iconDir`): Buddy's lock screen shows Buddy's face.
 */
const LOGO_ART = { src: `${BRAND.iconDir}/icon-512.png`, sizes: '512x512', type: 'image/png' };

/**
 * What the page found when it asked /api/art for a lock-screen picture itself
 * (PROBED, in the metadata effect): `'ok'`, `'pending'`, or the time it was
 * REFUSED. The effect skips a refused picture, so a dead chapter image no
 * longer blanks the lock screen over a cover that works. Bounded: one entry
 * per picture shown, the oldest dropped first.
 */
type LockArtVerdict = 'ok' | 'pending' | { refusedAt: number };
const lockArtVerdict = new Map<string, LockArtVerdict>();
const LOCK_ART_VERDICT_CAP = 200;
/**
 * A refusal is not forever. /api/art answers the same 502 for a host that
 * refuses (podbean's 403) and for one that timed out once, so a refused
 * picture is tried again after this long — on the next metadata change.
 */
const LOCK_ART_RETRY_MS = 10 * 60_000;
/**
 * The answers that say something about the PICTURE: a bad URL (400), a
 * document instead of an image (415), an upstream refusal or a failed decode
 * (502). A 429 or a 408 is about US, never about the data (CLAUDE.md,
 * `COULD_NOT_ASK`), and a thrown fetch is the network: those record nothing.
 */
const LOCK_ART_REFUSED = new Set([400, 415, 502]);
function rememberLockArt(src: string, v: LockArtVerdict | null): void {
  lockArtVerdict.delete(src);
  if (v === null) return;
  if (lockArtVerdict.size >= LOCK_ART_VERDICT_CAP) {
    const oldest = lockArtVerdict.keys().next().value;
    if (oldest !== undefined) lockArtVerdict.delete(oldest);
  }
  lockArtVerdict.set(src, v);
}
function lockArtRefused(src: string): boolean {
  const v = lockArtVerdict.get(src);
  return typeof v === 'object' && Date.now() - v.refusedAt < LOCK_ART_RETRY_MS;
}
/** The one URL the OS gets for a picture: its /api/art copy at 1024, else the picture itself. */
function lockSrcFor(raw: string): string {
  return artCandidates(raw, null, 1024).find((u) => u !== raw) ?? raw;
}

interface Args {
  /** The active item, or null when nothing is loaded. */
  current: { episode: Episode; podcast: Podcast } | null;
  isPlaying: boolean;
  positionSec: number;
  /** Element duration. Infinity on a live stream, NaN before metadata lands. */
  duration: number;
  /** Current artwork per `nowPlayingArt` — live, i.e. changes on every chapter. */
  nowArt: string | undefined;
  /** The element's speed, so the lock-screen scrub bar advances at the same
   *  rate as the audio instead of drifting behind it. */
  playbackRate: number;
  setPlaying: (v: boolean) => void;
  /** RELATIVE jump, clamped — shared with the in-app skip buttons. */
  skipBy: (deltaSec: number) => void;
  /** ABSOLUTE jump that counts as intent — see `seekTo` in <Player>. */
  seekTo: (t: number) => void;
}

/** Every action this hook hands the OS — and clears on unmount. */
const HANDED_OVER: MediaSessionAction[] = [
  'play', 'pause', 'previoustrack', 'nexttrack', 'seekto', 'seekbackward', 'seekforward',
];

type Callbacks = Pick<Args, 'setPlaying' | 'skipBy' | 'seekTo'>;

/**
 * Hands the OS all seven handlers in one go: the two skips as `null` for an
 * item that plays as tracks. Each handler writes its action to the playback
 * log first — a lock-screen ⏭ that reached the page and a press that never
 * arrived look the same otherwise.
 */
function handOver(ms: MediaSession, tracks: boolean, cb: { current: Callbacks }): void {
  const logged = (action: MediaSessionAction, fn: MediaSessionActionHandler): MediaSessionActionHandler =>
    (d) => { logPlayback('ms', { action }); fn(d); };
  const set: [MediaSessionAction, MediaSessionActionHandler | null][] = [
    ['play', logged('play', () => cb.current.setPlaying(true))],
    ['pause', logged('pause', () => cb.current.setPlaying(false))],
    ['previoustrack', logged('previoustrack', () => useApp.getState().playPrev())],
    ['nexttrack', logged('nexttrack', () => useApp.getState().playNext())],
    // `seekto` goes through `seekTo`, because it is absolute — and it must
    // mark intent, or the restore undoes a lock-screen rewind.
    ['seekto', logged('seekto', (d) => { if (d.seekTime != null) cb.current.seekTo(d.seekTime); })],
    ['seekbackward', tracks ? null : logged('seekbackward', (d) => cb.current.skipBy(-(d.seekOffset || 10)))],
    ['seekforward', tracks ? null : logged('seekforward', (d) => cb.current.skipBy(d.seekOffset || 10))],
  ];
  for (const [action, handler] of set) {
    try { ms.setActionHandler(action, handler); } catch { /* unsupported action — skip */ }
  }
}

/**
 * The OS lock-screen / notification integration: transport handlers, play state,
 * scrub bar, and metadata.
 *
 * Extracted from <Player> as a unit because these four effects and the one piece
 * of state between them are entirely about Media Session and touch nothing else
 * in the player except the two seek callbacks it is handed. The rest of <Player> — the source
 * effect, the artwork gate, the HLS path, the iOS foreground resume — is
 * deliberately NOT here: those are entangled with each other and with playback
 * correctness in ways a mechanical extraction would obscure.
 */
export function useMediaSession({
  current, isPlaying, positionSec, duration, nowArt, playbackRate,
  setPlaying, skipBy, seekTo,
}: Args): void {
  const episodeId = current?.episode.id;

  // Wires the system media controls to the same store actions the in-app UI
  // uses, so play/pause/skip and (for podcasts) lock-screen scrubbing work with
  // the screen off. Every handler reads the CURRENT callbacks through a ref,
  // because the same handler objects are handed over again and again below.
  //
  // The skip-interval buttons are for a PODCAST only; a track gets ⏮/⏭. Asked
  // for from the lock screen on 2026-11-13, over a favorites shuffle: "instead
  // of skip forward and back 10 or 30 seconds? Can we have previous and next
  // when listening to music?" So an item that plays as tracks (`playsAsTracks`:
  // music and musicL, the shuffle's tracks) hands over `seekbackward` and
  // `seekforward` as NULL, and a podcast keeps them — a skip is how you get
  // past an ad, and ⏮/⏭ there would leave the episode. The scrub bar
  // (`seekto`) stays for both.
  //
  // **AND EVERYTHING IS HANDED OVER AGAIN ON EVERY `playing` EVENT.** The first
  // version set the handlers once, at mount and on a change of item kind, and
  // Chad's iPhone still drew ±10 s for music (2026-11-13, #553) — the log
  // showed only `seekto` and `pause` arriving, both in WebKit's defaults.
  // WebKit sends iOS the page's handlers through a remote-command listener
  // that exists only while a media element is loading or playing
  // (`NowPlayingManager::addSupportedCommand` returns early without one), and
  // a NEW listener starts from `defaultCommands()` — play/pause, the scrubber
  // and ±skip, no ⏮/⏭ — never from what the page set before; `MediaSession`
  // never re-sends. Our mount registration ran before the audio had a source.
  // Apple's own MediaSession API test plays first and sets handlers after. The
  // listener is created when a load starts, so by `playing` it exists; the
  // commands are a set, so a repeat is harmless. Heard in the CAPTURE phase on
  // `document` (media events do not bubble), as the playback log hears them,
  // so both elements are covered with no ref. Each hand-over writes `ms.reg`
  // to the playback log, so a bug report shows it happened after playback.
  // Pinned by `npm run e2e:lockbuttons` section 5, which records what the page
  // hands `setActionHandler` after the latest `playing`. Whether iOS then
  // draws ⏮/⏭ is the phone's to show; WebKit's code says it should.
  //
  // Through `skipBy`, not `seekTo(getState().positionSec + d)`: these are
  // RELATIVE jumps and had the same stale-base bug the in-app buttons would
  // have had — hold down the lock-screen skip and every repeat recomputed from
  // the same ~4Hz-old position, so a run of them moved one interval.
  const tracks = !!current && playsAsTracks(current.podcast) && !current.episode.liveStatus;
  const tracksRef = useRef(tracks);
  tracksRef.current = tracks;
  const cb = useRef({ setPlaying, skipBy, seekTo });
  cb.current = { setPlaying, skipBy, seekTo };

  useEffect(() => {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    handOver(navigator.mediaSession, tracks, cb);
  }, [tracks]);

  useEffect(() => {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    const ms = navigator.mediaSession;
    const onPlaying = (e: Event) => {
      // EVERY `playing` hands over again — a GIF picker tile's too. A tile
      // video is a media element in the document; if its session ever makes
      // WebKit build a new remote-command listener, that listener starts from
      // the defaults, and this is what puts ⏮/⏭ back. A repeat is harmless.
      handOver(ms, tracksRef.current, cb);
      // But a tile writes NO log line: the grid plays a GIF per tile on
      // screen, and one scroll through 200 of them would push every real
      // player event out of the 150-line playback log a bug report sends.
      // Pool videos carry `data-gif-tile` (lib/gifs/video-pool.ts).
      if (e.target instanceof HTMLElement && e.target.hasAttribute('data-gif-tile')) return;
      logPlayback('ms.reg', { tracks: tracksRef.current });
    };
    document.addEventListener('playing', onPlaying, true);
    return () => {
      document.removeEventListener('playing', onPlaying, true);
      for (const action of HANDED_OVER) {
        try { ms.setActionHandler(action, null); } catch { /* skip */ }
      }
    };
  }, []);

  // Reflect play/pause to the OS so the lock-screen button shows the right state.
  useEffect(() => {
    if (typeof navigator !== 'undefined' && 'mediaSession' in navigator) {
      navigator.mediaSession.playbackState = isPlaying ? 'playing' : 'paused';
    }
  }, [isPlaying]);

  // Lock-screen scrub bar. Skipped for live streams (no finite duration).
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    if (typeof navigator.mediaSession.setPositionState !== 'function') return;
    if (!duration || !isFinite(duration)) return;
    try {
      navigator.mediaSession.setPositionState({
        duration,
        position: Math.min(positionSec, duration),
        playbackRate,
      });
    } catch { /* invalid state (e.g. position > duration mid-seek) — skip */ }
  }, [positionSec, duration, playbackRate]);

  // The lock screen follows the chapter too — but it is handed a SETTLED url,
  // never the live one.
  //
  // A MediaMetadata artwork fetch is not an <img>. The browser issues it on our
  // behalf: it takes no `fetchPriority`, `loading="lazy"` means nothing to it,
  // and it is NOT cancelled when the next chapter supersedes it — replacing the
  // metadata just adds a second fetch to the first one's queue. Homegrown Hits
  // ep. 146 carries chapter art of 20–36 MB apiece beside a 175 MB mp3, much of
  // it on the audio's OWN host sharing its HTTP/2 connection, so handing the OS
  // a new one per ⏭ starved the element to readyState 1 — playing according to
  // `paused`, silent in fact. Waiting for the art to hold still means a run of
  // skips issues nothing; only the chapter someone stops on is fetched.
  //
  // The settled value carries the episode it was settled FOR. Without that, the
  // 3 s of lag becomes a correctness bug at every episode change: the metadata
  // effect re-runs immediately on the new episode while this state still holds
  // the old one's chapter art, and the lock screen shows the previous show's
  // cover under the new title — and pays for the fetch. Comparing the id makes
  // the stale value evaluate to undefined in the SAME render, so the new
  // episode's own cover goes out first and the chapter art follows once it has
  // held still.
  const [lockArt, setLockArt] = useState<{ epId?: number; url?: string }>({});
  useEffect(() => {
    const t = setTimeout(() => setLockArt({ epId: episodeId, url: nowArt }), LOCK_ART_SETTLE_MS);
    return () => clearTimeout(t);
  }, [nowArt, episodeId]);
  const settledArt = lockArt.epId === episodeId ? lockArt.url : undefined;
  // Whether the brand logo may go out now, for an item with no art of its own
  // (the metadata effect below). Not before the first settle of an item that
  // can BRING live art, or that shows some already — chapters,
  // value-time-split tracks, a live show's blocks — because that art arrives
  // after the item starts (the chapters JSON is a fetch of its own), and the
  // logo would go out first and be swapped 3 s later. Measured in
  // `e2e:lockart` section 5: without the wait the OS got logo, then nothing,
  // then the chapter. An item that can bring none gets the logo at once.
  //
  // Once the item has settled, the logo stays until new art has settled too:
  // a first chapter with no art and a later one with art go logo -> chapter
  // art, never logo -> nothing -> chapter art. While the new art settles,
  // `settledArt` is still undefined, so this is the step that keeps the logo.
  const ep = current?.episode;
  const mayBringLiveArt = !!(ep?.chaptersUrl || ep?.valueTimeSplits?.length || ep?.liveStatus);
  const logoOk = lockArt.epId === episodeId || (!nowArt && !mayBringLiveArt);

  // The current item's DOWNLOADED cover (a blob: URL, or null), and whether the
  // browser believes it has a network. Together they decide the one case the
  // proxied entry below cannot serve — see the OFFLINE note in the effect.
  const localCover = useApp((s) => s.nowPlayingCover);
  // Bumped when a lock-screen picture fails to load, so the metadata effect
  // runs again and hands over the next picture (PROBED, below).
  const [lockArtFailed, setLockArtFailed] = useState(0);
  const [online, setOnline] = useState(() => typeof navigator === 'undefined' || navigator.onLine);
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, []);

  // Metadata for the lock-screen / notification (title, podcast, artwork).
  // Re-runs on the settled art as well as the episode, and rebuilds the whole
  // MediaMetadata rather than mutating `.artwork` in place — mutation is not
  // reliably picked up once the object has been handed over.
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    if (!current) { navigator.mediaSession.metadata = null; return; }
    const { episode, podcast } = current;
    // The first picture in this order that has not FAILED to load (PROBED,
    // below): the settled chapter or track art, the episode's, the show's.
    let art: string | undefined;
    for (const raw of [settledArt, episode.image, podcast.image, podcast.artwork]) {
      if (raw && !lockArtRefused(lockSrcFor(raw))) { art = raw; break; }
    }
    // THE PROXIED COPY, and this is the half the settle timer could not fix.
    // Holding still stopped a run of skips issuing one fetch per chapter; it
    // did nothing about the SIZE of the one fetch that is issued. Measured on
    // Mutton, Mead & Music, where two chapter covers are animated GIFs:
    // 11,555,231 bytes went out on the enclosure's own connection for a
    // lock-screen thumbnail, and no screen in this app was showing them.
    // Proxied at 1024 the same two are 151,731.
    //
    // 1024 because this is not a tile — it is what the OS paints on a lock
    // screen, which on a phone is bigger than any surface in the app.
    //
    // **ONE ENTRY, and this is the one place the "raw URL always behind the
    // proxied one" rule is inverted — on purpose.** A MediaMetadata `artwork`
    // list is not an `onError` ladder: there is no error to catch, and Chromium
    // fetches EVERY entry rather than stopping at the one it uses. Measured
    // 2026-09-21 on this episode with both entries listed: the proxied copies
    // came down (267,098 + 114,002 + 37,729) AND both originals did
    // (6,400,448 + 4,478,255). So a fallback here does not cost a retry, it
    // costs the whole file every time, which is the harm the tail exists to
    // prevent. The failure it gives up is cosmetic and off-app: if /api/art
    // cannot serve the picture, the lock screen shows none.
    // (Since 2026-12-16 the page catches that failure itself and moves on to
    // the next picture: PROBED, below. Still one entry.)
    const proxied = art ? artCandidates(art, null, 1024).find((u) => u !== art) : undefined;
    // OFFLINE, THE DOWNLOADED COVER — and only offline. Found on a Pixel 6 in
    // airplane mode, 2026-09-21: a download played from local bytes, both
    // in-app covers fell back to the stored cover, and the lock screen showed
    // none, because its one entry is an /api/art URL nothing can answer. The
    // stored cover is the only picture there is then, and a blob: URL is
    // accepted: measured through `dumpsys media_session`, offline, the proxied
    // entry left 4 metadata keys and the blob left 5 (the bitmap).
    //
    // Online nothing changes, on purpose: the proxied copy is w=1024 where the
    // stored one is w=640, and chapter art must still win. It outranks the
    // chapter offline because chapter art is never downloaded. The previous
    // episode's URL cannot paint the wrong cover at a change of episode:
    // <Player> revokes it in an effect cleanup, React runs every cleanup of a
    // commit before any new effect, and a revoked blob: loads nothing (the same
    // measurement: 4 keys).
    //
    // THE BRAND LOGO, when there is no picture to give (Chad, 2026-12-16: "Can
    // we have the Boost Me Bitch logo show up in the island at the top of my
    // iPhone?"). On an iPhone this app is a web app, so the Dynamic Island
    // shows this same artwork, and an item with no art left it empty. It is
    // the LAST step and never sits beside another entry, so the one-entry rule
    // above holds: song, episode, show and chapter art all still win, and the
    // logo comes only after every picture failed (PROBED). Our own file, 14 KB,
    // off the enclosure's connection.
    //
    // One place it shows although the item HAS art, and one place it waits:
    //   - OFFLINE with no downloaded cover. The proxied entry is an /api/art
    //     URL nothing answers then (the Pixel measurement above: no bitmap),
    //     so the logo goes out instead. Whether the OS can load the logo
    //     offline is its own cache's business; it is no worse than nothing.
    //   - It WAITS (`logoOk`, above) while chapter or track art may still
    //     come, so the first picture the OS gets is the real one. The effect
    //     reads a boolean, not `nowArt`, so a chapter change does not rebuild
    //     the metadata. Chapters that load later than the 3 s settle still
    //     show the logo first, then the chapter art. After the first settle
    //     the logo holds until new art has settled, so no gap opens.
    //
    // PROBED: ONLINE, A PICTURE THAT /api/art CANNOT SERVE IS SKIPPED. Found on
    // Chad's iPhone, 2026-12-16, Bowl After Bowl episode 472: its first
    // chapter's image is on a podbean host that answers 403, so /api/art
    // answered 502, and after the 3 s settle that chapter URL outranked the
    // episode cover, which works. The island stayed blank until chapter two.
    // An artwork fetch has no error event, and a second entry costs the whole
    // original every time (above), so the PAGE loads the one picture it hands
    // over: if /api/art REFUSES it (`LOCK_ART_REFUSED`), the URL is remembered
    // as refused for `LOCK_ART_RETRY_MS`, this effect runs again, and the next
    // picture in the order goes out instead — the episode's, then the show's,
    // then the logo. A 429, a 408 or a thrown fetch records nothing: those say
    // nothing about the picture, and a working cover must not be demoted by
    // our own rate limit. It is a `fetch`, not an `Image`, because only a
    // fetch shows the status. The service worker leaves a non-navigation
    // /api/ request alone (`cacheable`, app/sw.js), so the probe sees the
    // route's own answer, or a rejection offline. The probe is our own origin's
    // /api/art copy (tens of KB), never the enclosure's host, and a picture
    // with a verdict is not probed again. So the logo is now also the step
    // after pictures that were all refused.
    let entry: MediaImage | undefined;
    if (!online) entry = localCover ? { src: localCover } : LOGO_ART;
    else if (proxied) entry = { src: proxied, sizes: '1024x1024' };
    else if (art) entry = { src: art };
    else if (logoOk) entry = LOGO_ART;
    navigator.mediaSession.metadata = new MediaMetadata({
      title: episode.title,
      artist: podcast.title,
      album: podcast.title,
      // `sizes` only when it IS the proxied copy (or our own logo): that is the
      // one whose dimensions we asked for. Stamping a third-party URL with a
      // size nobody measured turns a guess into a claim the OS picks by.
      artwork: entry ? [entry] : undefined,
    });
    // The probe. Only the /api/art copy, online, with no verdict yet: never
    // the logo or a downloaded blob: cover (our own), and never a raw
    // third-party URL — that would fetch the whole original, the harm above.
    const probe = online && proxied && entry?.src === proxied ? proxied : undefined;
    const known = probe ? lockArtVerdict.get(probe) : undefined;
    if (probe && (known === undefined || (typeof known === 'object' && !lockArtRefused(probe)))) {
      rememberLockArt(probe, 'pending');
      fetch(probe).then(
        (res) => {
          // The body is not needed: the answer is the status.
          res.body?.cancel().catch(() => {});
          if (res.ok) rememberLockArt(probe, 'ok');
          else if (LOCK_ART_REFUSED.has(res.status)) {
            rememberLockArt(probe, { refusedAt: Date.now() });
            setLockArtFailed((n) => n + 1);
          } else rememberLockArt(probe, null);
        },
        () => rememberLockArt(probe, null),
      );
    }
  }, [episodeId, settledArt, localCover, online, logoOk, lockArtFailed]); // eslint-disable-line react-hooks/exhaustive-deps
}
