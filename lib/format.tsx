'use client';
import { Fragment, type ReactNode } from 'react';
import { nip19 } from 'nostr-tools';
import {
  boostSoundPlan,
  hasAudioSessionSupport,
  isExclusiveAudioPlatform,
  type BoostSoundPlan,
} from './boost-sound';
import { isImageUrl } from './util';
import { BRAND } from './brand';
import { shortNpub, type ProfileMetadata } from './nostr/profile-metadata';

// ─── Time formatting ──────────────────────────────────────────────────────────

/** Every sat there can be: 21 million bitcoin. */
const ALL_SATS = 21e14;

/** An amount as every card prints it: "1,234,567 sats", "1 sat". A stranger's note can name any
 *  number, and past `ALL_SATS` it stays in its short form: 1e300 has 400 letters with separators. */
export function fmtSats(sats: number): string {
  return `${Math.abs(sats) > ALL_SATS ? sats : sats.toLocaleString()} ${sats === 1 ? 'sat' : 'sats'}`;
}

/** Format seconds as h:mm:ss / m:ss. Returns '' for invalid/zero values. */
export function fmtDuration(t: number): string {
  if (!isFinite(t) || t <= 0) return '';
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = Math.floor(t % 60).toString().padStart(2, '0');
  if (h > 0) return `${h}:${m.toString().padStart(2, '0')}:${s}`;
  return `${m}:${s}`;
}

/** Format seconds as h:mm:ss / m:ss. Returns '0:00' for invalid values. */
export function fmt(t: number): string {
  if (!isFinite(t)) return '0:00';
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = Math.floor(t % 60).toString().padStart(2, '0');
  if (h > 0) return `${h}:${m.toString().padStart(2, '0')}:${s}`;
  return `${m}:${s}`;
}

/** Time remaining in words, e.g. "23 min left", "1 h 5 min left". '' for
 *  invalid/zero values. For the resume label on an unfinished episode. */
export function fmtTimeLeft(t: number): string {
  if (!isFinite(t) || t <= 0) return '';
  const min = Math.round(t / 60);
  if (min < 1) return '<1 min left';
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (h === 0) return `${m} min left`;
  return m ? `${h} h ${m} min left` : `${h} h left`;
}

/**
 * A file size, e.g. "162 MB". Returns `null` when there is no size to state.
 *
 * `null` rather than "0 MB" or "unknown", because both sources of a size lie:
 * RSS's `<enclosure length>` is routinely absent or `"0"`, and Podcast Index
 * mirrors the zero. A caller renders nothing for `null` — saying "0 MB" beside a
 * 160 MB file is worse than saying nothing, and the download button is a place
 * somebody decides whether to spend their data.
 *
 * MB not MiB, and 1000 not 1024: this number sits next to whatever a phone's
 * data allowance is measured in, and that is the decimal one.
 */
export function fmtBytes(bytes: number | null | undefined): string | null {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return null;
  const units = ['B', 'KB', 'MB', 'GB'];
  let n = bytes;
  let u = 0;
  while (n >= 1000 && u < units.length - 1) { n /= 1000; u += 1; }
  // One decimal below 10 so "1.4 GB" is not "1 GB"; none above, because the
  // precision is fictional at that point.
  return `${n < 10 && u > 0 ? n.toFixed(1) : Math.round(n)} ${units[u]}`;
}

/** Time-of-day clock, e.g. "3:45 PM". Accepts unix seconds. */
export function fmtClock(unixSec: number): string {
  return new Date(unixSec * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

/** Clock time for today, else "Mon D <clock>". Accepts unix seconds. */
export function fmtLiveTime(unixSec: number): string {
  const d = new Date(unixSec * 1000);
  const sameDay = d.toDateString() === new Date().toDateString();
  return sameDay
    ? fmtClock(unixSec)
    : `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })} ${fmtClock(unixSec)}`;
}

/**
 * Absolute publish date. Accepts unix seconds.
 *
 * Exists so `new Date(x * 1000).toLocaleDateString()` isn't re-inlined at every
 * episode row — it was in two, plus a third copy inside `timeAgo` below, which
 * is three places to change if the format ever should. Same reason `fmtClock`
 * and `fmtLiveTime` live here.
 */
export function fmtDate(unixSec: number): string {
  return new Date(unixSec * 1000).toLocaleDateString();
}

/** Human-readable relative timestamp. Accepts unix seconds. */
export function timeAgo(unixSec: number): string {
  const diff = Date.now() / 1000 - unixSec;
  if (diff < 60) return 'just now';
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  if (diff < 86400 * 30) return `${Math.floor(diff / 86400)}d ago`;
  return fmtDate(unixSec);
}

/** `timeAgo` in words, for a sentence that a screen reader says too: "12 min ago", "2 hours ago". */
export function timeAgoWords(unixSec: number): string {
  const min = Math.floor((Date.now() / 1000 - unixSec) / 60);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  const [n, unit] = min < 1440 ? [Math.floor(min / 60), 'hour'] : [Math.floor(min / 1440), 'day'];
  return n > 30 ? fmtDate(unixSec) : `${n} ${unit}${n === 1 ? '' : 's'} ago`;
}

// ─── Link parsing & rendering ─────────────────────────────────────────────────

const LINK_RE = /(https?:\/\/[^\s]+)/gi;
const NOSTR_URI_RE =
  /nostr:n(?:event|ote|pub|profile|addr)1[023456789acdefghjklmnpqrstuvwxyz]+/gi;

/** Peel trailing grammar punctuation off a URL token. */
function splitTrailingPunct(token: string): { token: string; trailing: string } {
  let trailing = '';
  while (token.length > 0 && /[.,;:!?)\]]$/.test(token)) {
    trailing = token.slice(-1) + trailing;
    token = token.slice(0, -1);
  }
  return { token, trailing };
}

/** Remove nostr: bech32 URIs from text and clean up leftover whitespace. */
export function stripNostrUris(text: string): string {
  return text
    .replace(NOSTR_URI_RE, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Turn bare http(s) URLs in plain text into anchor elements.
 * `linkClassName` defaults to `'text-nostr'`; pass `'text-bolt'` for boost cards.
 */
export function linkify(text: string, linkClassName = 'text-nostr'): ReactNode[] {
  const parts: ReactNode[] = [];
  let cursor = 0;
  let m: RegExpExecArray | null;
  LINK_RE.lastIndex = 0;
  while ((m = LINK_RE.exec(text)) !== null) {
    if (m.index > cursor) parts.push(text.slice(cursor, m.index));
    const { token, trailing } = splitTrailingPunct(m[0]);
    parts.push(
      <a
        key={`l-${m.index}`}
        href={token}
        target="_blank"
        rel="noopener noreferrer"
        className={`${linkClassName} break-all hover:underline underline-offset-2`}
      >
        {token}
      </a>,
    );
    if (trailing) parts.push(<Fragment key={`t-${m.index}`}>{trailing}</Fragment>);
    cursor = m.index + m[0].length;
  }
  if (cursor < text.length) parts.push(text.slice(cursor));
  return parts;
}

/** Extract image URLs from text, returning cleaned body and image list. */
export function extractImages(text: string): { body: string; images: string[] } {
  const images: string[] = [];
  const body = text.replace(LINK_RE, (m) => {
    const { token, trailing } = splitTrailingPunct(m);
    if (isImageUrl(token)) {
      if (!images.includes(token)) images.push(token);
      return trailing;
    }
    return m;
  });
  return {
    body: body.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim(),
    images,
  };
}

/**
 * Drop one already-identified URL from note text, tidying the whitespace it
 * leaves behind — the same closing move `extractImages` makes for an image it
 * lifted out of the body and into its own element.
 *
 * The caller passes a token `episodeLinkInNote` returned, which is by
 * construction an exact substring of this text, so this matches on that
 * substring rather than re-tokenizing. That is deliberate: `splitTrailingPunct`
 * here and `trimUrlTail` in `lib/util.ts` disagree about a balanced `)` at the
 * end of a URL, and re-deriving the token would reintroduce that disagreement
 * as "the card rendered but the raw link stayed underneath it anyway".
 *
 * Only the first occurrence goes. A note that pastes the same link twice meant
 * to, and the card already speaks for one of them.
 */
export function removeUrl(text: string, url: string): string {
  if (!url) return text;
  const at = text.indexOf(url);
  if (at < 0) return text;
  return (text.slice(0, at) + text.slice(at + url.length))
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// ─── UI ───────────────────────────────────────────────────────────────────────

/**
 * Has the reader asked their OS for less motion?
 *
 * The CSS half of this lives in `app/globals.css`, and it cannot cover
 * everything: a `<canvas>` animation is invisible to CSS, and an explicit
 * `behavior: 'smooth'` passed to `scrollTo`/`scrollIntoView` beats the
 * `scroll-behavior` property by spec rather than losing to it. Those are
 * exactly the three motions in this app that a reduced-motion setting is most
 * likely to have been turned on FOR, so they are decided here instead.
 *
 * Read at call time, never cached: the setting is a system toggle, and someone
 * turning it on mid-session is the person it matters most to.
 *
 * Defaults to `false` when the query is unavailable (SSR, an old browser).
 * Getting that backwards would silently strip the app's feedback for everyone
 * whose browser simply cannot answer.
 */
export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

/** `behavior` for a programmatic scroll, honouring {@link prefersReducedMotion}. */
export function scrollBehavior(): ScrollBehavior {
  return prefersReducedMotion() ? 'auto' : 'smooth';
}

/**
 * Scroll `box` — and ONLY `box` — so that `row`, one of its descendants, sits
 * in the middle of it.
 *
 * Never `row.scrollIntoView()`: that walks up and scrolls EVERY scrollable
 * ancestor, so a list following playback would also move the page, or the
 * now-playing sheet on a phone, under the listener's thumb. Setting one
 * element's scroll position cannot move anything else.
 *
 * Measured with `getBoundingClientRect` relative to the box, NOT `offsetTop`:
 * `offsetTop` is relative to the nearest POSITIONED ancestor, which is not the
 * box, and it scrolled the transcript to the wrong place.
 */
export function centerInScrollBox(box: HTMLElement, row: HTMLElement, behavior: ScrollBehavior): void {
  const boxRect = box.getBoundingClientRect();
  const rowRect = row.getBoundingClientRect();
  const top = box.scrollTop + (rowRect.top - boxRect.top) - box.clientHeight / 2 + rowRect.height / 2;
  box.scrollTo({ top: Math.max(0, top), behavior });
}

/**
 * Brand-coloured confetti burst: bolt yellow, nostr magenta, bone.
 *
 * `canvas-confetti` is dynamic-imported so it stays out of the initial bundle —
 * format.tsx sits on the critical render path (imported by player, note cards,
 * live chat), but confetti only ever fires after a successful boost. Same
 * lazy-load pattern as hls.js and the Spark SDK.
 *
 * Skipped entirely under reduced motion, rather than shortened. 130 particles
 * thrown across the viewport is the single largest movement this app makes, it
 * is unprompted from the reader's point of view (it fires when the payment
 * settles, not when they tapped), and it cannot be dismissed. For someone with
 * a vestibular disorder that is the exact shape of thing the setting exists to
 * refuse. Nothing is lost by skipping it: the boost's success is already
 * reported by the modal's own ✓ and by `playBoostSound`, so the confetti is
 * decoration on top of two other signals, and the module is never even
 * downloaded.
 */
export function fireConfetti(): void {
  if (prefersReducedMotion()) return;
  const colors = ['#fae500', '#ff2d92', '#f5f1e8'];
  void import('canvas-confetti').then(({ default: confetti }) => {
    confetti({ particleCount: 80, spread: 70, startVelocity: 55, origin: { y: 0.7 }, colors });
    setTimeout(() => {
      confetti({ particleCount: 50, spread: 100, startVelocity: 45, origin: { y: 0.7 }, colors });
    }, 200);
  }).catch(() => {}); // a missing/blocked confetti module is a silent no-op
}

/**
 * The ZAP celebration: one big ⚡ strikes the middle of the screen, flickers and
 * fades in about a second (Chad, 2026-11-25: "Let's just do like a Lightning
 * bolt", in place of the confetti a boost throws). `<ZapDialog>` fires it ONCE,
 * when `sendZap` returns a preimage, with `playBoostSound`.
 *
 * Plain DOM and the Web Animations API: no component, no state, no CSS file, and
 * it outlives the dialog, which closes under it. It removes itself when the
 * animation ends, with a timer as a backstop (a hidden tab may never finish it).
 * `pointer-events: none`, so it blocks nothing. z-index 65: above
 * `<ModalShell>`'s 60, below the iOS status-bar strip's 70, the app's ceiling.
 * The bolt is the LOGO's — the face bolt of this deploy's app icon, with its
 * brows and smirk (bmb) or smile (Buddy), from `${BRAND.iconDir}/zap-bolt.svg`
 * (`brand/src/*-zap.svg`; Chad, 2026-11-25: "could we use those lightning
 * bolts?"). An `<img>`, so the file's own inked-edge filter renders as in the
 * icon; `preloadZapBolt` fetches it when Send is pressed, so it is in the cache
 * by the time a payment settles.
 *
 * **Under reduced motion it is STILL shown, by opacity alone** — no scale, no
 * flicker, no movement: it fades in over 0.3 s, holds 1.5 s, fades out over
 * 0.4 s (Chad, 2026-11-25: "I can't have Reduced motion off on my phone").
 * Returns how long it stays on screen, so the dialog stays open under it. Skipping it as the
 * confetti is skipped meant an iPhone with Reduce Motion on saw no confirmation
 * at all (Chad, 2026-11-25: "I didn't see the Lightning bolt animation", then
 * saw it once he turned the setting off). The confetti is decoration over a
 * boost's ✓; the bolt is the zap's confirmation, so it changes form, not stays
 * away.
 */
const ZAP_BOLT_SRC = `${BRAND.iconDir}/zap-bolt.svg`;

/** Fetch the zap bolt's file ahead of a payment, so it shows the moment one settles. */
export function preloadZapBolt(): void {
  if (typeof Image === 'undefined') return;
  try { new Image().src = ZAP_BOLT_SRC; } catch { /* decoration only */ }
}

export function fireZapBolt(): number {
  if (typeof document === 'undefined') return 0;
  const still = prefersReducedMotion();
  const wrap = document.createElement('div');
  wrap.setAttribute('aria-hidden', 'true');
  wrap.setAttribute('data-zap-bolt', '');
  wrap.style.cssText =
    // `padding-bottom` lifts it above the dialog's button, so the bolt never
    // covers "✓ zapped" (it hid the D at 390 x 844).
    'position:fixed;inset:0;display:flex;align-items:center;justify-content:center;padding-bottom:24vh;pointer-events:none;z-index:65';
  const img = document.createElement('img');
  img.src = ZAP_BOLT_SRC;
  img.alt = '';
  img.draggable = false;
  // 336 x 424 viewBox: the height follows the width.
  img.style.cssText =
    'width:min(52vw,220px);height:auto;' +
    'filter:drop-shadow(0 0 16px rgb(250 229 0 / .8)) drop-shadow(0 0 48px rgb(250 229 0 / .45))';
  wrap.appendChild(img);
  document.body.appendChild(wrap);
  const remove = () => wrap.remove();
  setTimeout(remove, 3000);
  if (typeof img.animate !== 'function') return 2000;
  if (still) {
    // Opacity only: a fade is not motion.
    const fade = img.animate(
      [{ opacity: 0 }, { opacity: 1, offset: 300 / 2200 }, { opacity: 1, offset: 1800 / 2200 }, { opacity: 0 }],
      { duration: 2200, easing: 'linear' },
    );
    fade.onfinish = remove;
    return 2200;
  }
  const strike = img.animate(
    [
      { transform: 'scale(0.3) rotate(-10deg)', opacity: 0 },
      { transform: 'scale(1.15) rotate(0deg)', opacity: 1, offset: 0.16 },
      { transform: 'scale(1)', opacity: 0.3, offset: 0.26 },
      { transform: 'scale(1.06)', opacity: 1, offset: 0.36 },
      { transform: 'scale(1)', opacity: 1, offset: 0.7 },
      { transform: 'scale(1.4)', opacity: 0 },
    ],
    { duration: 1100, easing: 'ease-out' },
  );
  strike.onfinish = remove;
  return 1100;
}

let boostAudio: HTMLAudioElement | null = null;
let boostAudioPrimed = false;

function ensureBoostAudio(): HTMLAudioElement | null {
  if (typeof window === 'undefined') return null;
  if (!boostAudio) {
    // Per-brand: each deploy has its own celebration ping, and both files live
    // in `public/` because both deploys are built from this one repo. A file
    // that isn't there yet costs the ping and nothing else — every play() here
    // is already a silent no-op on failure.
    boostAudio = new Audio(BRAND.boostSound);
    boostAudio.preload = 'auto';
  }
  return boostAudio;
}

type AudioSessionish = { type?: string };

/** The document's audio session, when the browser exposes one. */
function audioSession(): AudioSessionish | null {
  if (!hasAudioSessionSupport()) return null;
  return (navigator as Navigator & { audioSession?: AudioSessionish }).audioSession ?? null;
}

/** How to handle the ping right now, given live playback state. */
function planFor(appIsPlaying: boolean): BoostSoundPlan {
  return boostSoundPlan({
    appIsPlaying,
    hasAudioSession: hasAudioSessionSupport(),
    exclusiveAudioPlatform: isExclusiveAudioPlatform(),
  });
}

/**
 * Borrow a mixable `transient` session for the duration of one play(), and
 * return the restore. No-op for every plan but `'transient'` — `'as-is'` means
 * "don't touch the document's session", and retyping it while OUR player holds
 * it would demote our own playback (a transient session is what stops audio on
 * screen lock).
 *
 * The type has to be set BEFORE play(), because the session is created when
 * the element starts playing — that ordering is the whole point.
 */
function borrowTransientSession(plan: BoostSoundPlan): () => void {
  const noop = () => {};
  if (plan !== 'transient') return noop;
  const session = audioSession();
  const previousType = session?.type;
  if (!session || previousType === undefined) return noop;
  try { session.type = 'transient'; } catch { return noop; }
  let restored = false;
  return () => {
    if (restored) return;
    restored = true;
    try { session.type = previousType; } catch { /* ignore */ }
  };
}

/**
 * Unlock the boost sound within a user gesture so a LATER programmatic
 * play() isn't blocked by mobile autoplay policy. `playBoostSound()` fires
 * only after the async Lightning payment resolves — seconds after the tap —
 * by which point iOS Safari has expired the button's transient activation
 * and rejects an unprimed play(). iOS only permits play() on an element that
 * has already played inside a real gesture, so we do a silent (muted)
 * play+pause here. Call synchronously at the top of a boost click handler,
 * BEFORE any await. Desktop doesn't need this, but priming is harmless there.
 *
 * **The pause is synchronous — the element must never actually reach
 * "playing".** WebKit grants the element its permanent gesture unlock when
 * `play()` is *called* inside the activation, not when the returned promise
 * resolves, so pausing in the same turn keeps the unlock while leaving the
 * media element at a standstill. Letting it truly start (pausing in `.then()`,
 * as this did originally) is what put a SECOND live media element on the page
 * at tap time, and that is audible in three separate ways:
 *
 *  1. iOS arbitrates concurrent media elements — a second one starting can
 *     duck or interrupt our own podcast. Reported as a hit "when I clicked the
 *     button" on a boost sent while listening in-app, where the audio-session
 *     plan is `'as-is'` and nothing is retyped, so the session was never the
 *     whole story.
 *  2. `muted` is not reliably honored for `<audio>` on iOS, so "silent" wasn't
 *     guaranteed to be silent.
 *  3. A fast payment races it: `playBoostSound` unmutes and plays, then the
 *     prime's late `.then()` fires `pause()` + `currentTime = 0` and chops the
 *     ping it exists to enable.
 *
 * The sync `pause()` rejects the play promise with `AbortError`; that rejection
 * is expected and swallowed. Worst case on a browser that ties the unlock to
 * actual playback: the later ping is blocked and we lose the sound — strictly
 * better than interrupting what the user is listening to.
 *
 * `appIsPlaying` is the live value at tap time (`useApp.getState().isPlaying`),
 * and gates the session handling exactly as it does for the ping: `'skip'`
 * primes nothing (that platform never gets the ping anyway), `'transient'`
 * primes under a borrowed transient session.
 */
export function primeBoostSound(opts: { appIsPlaying: boolean }): void {
  const audio = ensureBoostAudio();
  if (!audio || boostAudioPrimed) return;
  const plan = planFor(opts.appIsPlaying);
  if (plan === 'skip') return;

  const restore = borrowTransientSession(plan);
  try {
    audio.muted = true;
    // Swallow the AbortError the synchronous pause below provokes. Nothing to
    // clean up in either arm — the pause already ran.
    void audio.play()?.catch(() => {});
    audio.pause();
    audio.currentTime = 0;
    audio.muted = false;
    boostAudioPrimed = true;
  } catch {
    audio.muted = false;
  } finally {
    restore();
  }
}

/**
 * Short celebratory sound on a successful boost. Silent no-op if the asset
 * can't load.
 *
 * `appIsPlaying` must be the LIVE value at call time (read it via
 * `useApp.getState().isPlaying`, not a value captured during render) — this
 * fires seconds after the tap, once the payment resolves, and a stale `false`
 * would retype the audio session out from under a podcast that started
 * playing in the meantime.
 *
 * See `lib/boost-sound.ts` for why the plan differs by state; the short
 * version is that an unmuted ping on an otherwise-idle page takes an
 * exclusive `playback` session and permanently kills the user's music app.
 */
export function playBoostSound(opts: { appIsPlaying: boolean }): void {
  const audio = ensureBoostAudio();
  if (!audio) return;
  const plan = planFor(opts.appIsPlaying);
  if (plan === 'skip') return;

  // Restores whatever the page had, so a podcast started later doesn't inherit
  // a transient session (which is exactly what stops audio on screen lock).
  const restore = borrowTransientSession(plan);

  try {
    audio.muted = false;
    audio.currentTime = 0;
    void audio
      .play()
      .then(() => {
        // `ended` is the accurate signal; the timeout is a backstop for a
        // stalled decode, which would otherwise leave the session retyped.
        audio.addEventListener('ended', restore, { once: true });
        setTimeout(restore, 5000);
      })
      .catch(() => restore());
  } catch {
    restore();
  }
}

// ─── Nostr mentions ───────────────────────────────────────────────────────────
//
// Lifted out of <LiveChat>, which had the only implementation. It is here
// because <NoteCard> now needs the same thing, and a second copy of "which
// bech32 forms name a PERSON, and what do you render the others as" is exactly
// the drift the one-place-per-thing rule is about — the two surfaces would have
// disagreed about the same note.

/** The bech32 forms that name a PERSON. An nevent/note/naddr names a thing. */
const MENTION_RE = /nostr:n(?:pub|profile)1[023456789acdefghjklmnpqrstuvwxyz]+/gi;
/** Any nostr: URI or http(s) link — the inline-render scan. */
const NOSTR_TOKEN_RE =
  /nostr:n(?:pub|profile|event|ote|addr)1[023456789acdefghjklmnpqrstuvwxyz]+|https?:\/\/[^\s]+/gi;

/** Profiles keyed by hex pubkey, as every mention-rendering surface holds them. */
export type MentionProfiles = Record<string, ProfileMetadata | null | undefined>;

/**
 * Hex pubkeys named by `nostr:npub…` / `nostr:nprofile…` in a body, so a caller
 * can resolve their names before rendering.
 *
 * Hand the whole list to `fetchProfilesFor` — never one `fetchProfile` per
 * pubkey. That distinction is not a micro-optimisation: relays cap concurrent
 * subscriptions per connection and drop the overflow silently, so the ones that
 * lose the race do not resolve late, they do not resolve at all.
 */
export function mentionedPubkeys(content: string): string[] {
  const out: string[] = [];
  for (const tok of content.match(MENTION_RE) ?? []) {
    try {
      const d = nip19.decode(tok.slice(6));
      if (d.type === 'npub') out.push(d.data);
      else if (d.type === 'nprofile') out.push(d.data.pubkey);
    } catch { /* ignore malformed */ }
  }
  return out;
}

/**
 * Render body text with `nostr:` person-mentions as `@name`, http(s) links as
 * anchors, and every other nostr ref dropped.
 *
 * An unresolved profile falls back to a shortened npub rather than to nothing:
 * a mention is a claim that somebody was named, and rendering it as empty space
 * makes the note read as if it never happened. Non-person refs (nevent, note,
 * naddr) ARE dropped — they name a thing, this function has no way to describe
 * it, and a raw bech32 blob is worse than silence.
 *
 * `linkClassName` matches `linkify`'s: 'text-nostr' by default, 'text-bolt' on
 * boost cards.
 */
export function renderNostrText(
  content: string,
  profiles: MentionProfiles,
  linkClassName = 'text-nostr',
): ReactNode[] {
  const parts: ReactNode[] = [];
  let cursor = 0;
  let i = 0;
  NOSTR_TOKEN_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = NOSTR_TOKEN_RE.exec(content)) !== null) {
    if (m.index > cursor) parts.push(content.slice(cursor, m.index));
    const tok = m[0];
    if (tok.startsWith('nostr:')) {
      const bech = tok.slice(6);
      let pubkey: string | null = null;
      try {
        const d = nip19.decode(bech);
        if (d.type === 'npub') pubkey = d.data;
        else if (d.type === 'nprofile') pubkey = d.data.pubkey;
      } catch { /* not a ref we render */ }
      if (pubkey) {
        const p = profiles[pubkey];
        const name = p?.display_name?.trim() || p?.name?.trim() || shortNpub(bech);
        parts.push(<span key={`m-${i}`} className="text-bolt">@{name}</span>);
      }
      // non-person nostr refs (nevent/note/naddr) are dropped
    } else {
      const { token, trailing } = splitTrailingPunct(tok);
      parts.push(
        <a
          key={`l-${i}`}
          href={token}
          target="_blank"
          rel="noopener noreferrer"
          className={`${linkClassName} break-all hover:underline underline-offset-2`}
        >
          {token}
        </a>,
      );
      if (trailing) parts.push(<Fragment key={`t-${i}`}>{trailing}</Fragment>);
    }
    cursor = m.index + tok.length;
    i++;
  }
  if (cursor < content.length) parts.push(content.slice(cursor));
  return parts;
}
