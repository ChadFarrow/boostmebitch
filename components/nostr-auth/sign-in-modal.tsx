'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { useFlash } from '@/lib/use-flash';
import { ModalShell } from '../modal-shell';
import dynamic from 'next/dynamic';
import Image from 'next/image';
// Lazy-loaded: <SignInModal> is imported by the header-mounted <NostrAuth> on
// every page, but the QR only renders on the "Show a QR code" screen. Dynamic
// import keeps qrcode.react out of the initial bundle.
const QRCodeSVG = dynamic(() => import('qrcode.react').then((m) => m.QRCodeSVG), { ssr: false });
import {
  loginWithExtension,
  loginWithAmber,
  loginWithBunker,
  loginWithNsec,
  loginWithNostrConnect,
  clearPendingBunkerAttempts,
  isLikelyAndroid,
  isLikelyIOS,
  claveOpenLink,
  claveUniversalLink,
  looksLikeBunkerInput,
  nostrConnectUri,
  nostrConnectReady,
  hasPendingNostrConnect,
  CLAVE_APP_STORE_URL,
  primalConnectUrl,
  PRIMAL_PLAY_URL,
  sessionEndText,
  type NostrIdentity,
} from '@/lib/nostr';
import type { EndedSession } from '@/lib/storage';
import { openAppLink } from '@/lib/app-link';
import { getLatestPendingAmber, submitManualAmberResult } from '@/lib/nostr/amber';
import { isGoogleAuthConfigured, preloadGis, startGoogleSignIn } from '@/lib/nostr/google-auth';
import { useApp } from '@/lib/store';
import { getErrorMessage, SIGNER_NO_ANSWER_TEXT } from '@/lib/util';
import { isNativeIos } from '@/lib/native/platform';
import { AmberCompletion } from './login-methods';
import { GoogleAuthPanel } from './google-auth-panel';
import { KeyIcon, PuzzleIcon, QrIcon } from '../icons';
import { BunkerScanner } from './bunker-scanner';

/**
 * WHICH SCREEN OF THE MODAL IS SHOWING.
 *
 * It replaces a two-tab strip — *Browser Extension | Remote Signer* — and the
 * reason is not tidiness. A tab HIDES half the surface: a desktop user with an
 * extension landed on that tab and never learned a bunker was possible, and in
 * the other direction, opening on the wrong tab meant every
 * return-from-the-signer effect bailed and the relay ack had nothing listening
 * for it. The strip also labelled the choice by MECHANISM ("remote signer"),
 * which is not how anyone thinks about it; and what it led to was numbered
 * rather than named — "Option 1", "Option 2" — so the two things a user might
 * actually own had no visible names at all.
 *
 * The shape is StableKraft's (ChadFarrow/stablekraft-app,
 * `components/Nostr/LoginModal.tsx`), which carries one
 * `'menu' | 'bunker' | 'primal' | 'amber' | 'nip05'` and renders a flat list of
 * named methods, each opening a detail view with `← Back`. Ours filters that
 * list by platform, which theirs does not: they offer *Amber (Android)* on a
 * desktop and on an iPhone, and a row that cannot work is worse than no row.
 *
 * `'google'` IS A SCREEN AND NOT A METHOD. Every other view prepares a pairing
 * on the way in, because reaching it IS the choice to use that signer. This one
 * prepares nothing — it mints a key for somebody who owns no signer at all, and
 * what its row starts instead is a parked consent request, inside the click.
 * It is a view rather than a flag beside one so that `goto` governs it like the
 * rest: no listener survives behind it, and the iOS Clave pairing re-arms when
 * it hands the modal back.
 */
type View = 'menu' | 'qr' | 'bunker' | 'primal' | 'google' | 'nsec';

// How long a Clave tap sits with no return signal before the box says the app
// may not be installed. Long enough to cover a cold launch of a signer that has
// to be woken; short enough to beat the user's own patience. It is a hint on a
// timer, never a detection — see lib/app-link.ts.
const CLAVE_SLOW_MS = 6_000;

// The same hint, re-armed once the user has come BACK from Clave, where it
// answers a different question — see `claveReturned`. Longer than the six
// seconds above because the wait it covers is real work rather than a silence:
// the ack has to land and `get_public_key` has to answer, and offering an
// escape hatch over the top of a handshake that is about to finish is its own
// kind of noise.
const CLAVE_RETURN_STALL_MS = 12_000;

// Did the relay handshake drop, rather than fail for a reason worth quoting?
//
// CASE-INSENSITIVE: nostr-tools throws "Subscription closed before connection
// was established." with a capital S, so the four `.includes('subscription
// closed')` tests these replace never matched and every one of these boxes
// showed the raw library sentence instead of copy telling the user what to do.
//
// `getErrorMessage` turns the handshake's `Bunker connect timed out after
// 30000ms` into SIGNER_NO_ANSWER_TEXT (lib/util.ts) before it lands in the
// state this reads, so that sentence counts as a drop too.
function connectionDropped(msg: string): boolean {
  return msg === SIGNER_NO_ANSWER_TEXT || /timed out|subscription closed/i.test(msg);
}



// ---- the method list's pieces ------------------------------------------------
//
// MODULE-LEVEL, NEVER INSIDE `<SignInModal>`. These were defined in its body,
// which makes each one a NEW component type on every render of a modal holding
// thirty-odd pieces of state — so React unmounted and remounted every row on
// each keystroke or tick: the DOM nodes replaced, keyboard focus dropped from a
// row the user had tabbed to. Whatever they need from the modal comes in as a
// prop.

/**
 * A signer's own app mark, vendored into `public/`. See `<MethodTile>` for
 * why the rows that have no app still get a tile.
 */
function AppMark({ src }: { src: string }) {
  return (
    <Image src={src} alt="" aria-hidden width={20} height={20}
      className="w-5 h-5 shrink-0 rounded object-contain" />
  );
}

/**
 * The same 20x20 rounded square, drawn rather than fetched, for the methods
 * that are not an app.
 *
 * WHY IT IS A TILE AND NOT A GLYPH. Clave and Primal arrive as filled rounded
 * squares — that is what an app icon is — and beside them a bare ◈ in the
 * accent colour read as a different KIND of thing: lighter, smaller, and
 * visibly not a peer of the two rows above it. Reported from a phone. The
 * fix is to match the silhouette, not to strip the logos back: the logos are
 * the whole reason someone finds their signer at a glance.
 *
 * Drawn from `components/icons.tsx` and the palette in `tailwind.config.ts`,
 * never as a new image: an inline SVG on a token background costs no request,
 * scales, and cannot go stale the way a bitmap of a QR code would. The colours
 * are chosen to mean something rather than to fill the square — `bone` on
 * `ink` for the QR, because a real QR is dark on light and that is what makes
 * it readable as one at 20px; `nostr` for the bunker key, the accent this app
 * already uses for identity.
 *
 * ◉ IS THE ONE CHARACTER HERE, and it is not a walk-back of "never as a new
 * image" — it is not an image. The Google row carries the same ◉ the header
 * dropdown gives it, because a Google wordmark is a fetched bitmap under a
 * brand guideline, and the two menus offering the same thing under two marks
 * is the drift this tile exists to stop. It is a glyph, not an emoji, so it
 * takes the tile's `text-on-bolt` like the SVGs do.
 */
function MethodTile({ tone, children }: { tone: string; children: React.ReactNode }) {
  return (
    <span
      aria-hidden
      className={`w-5 h-5 shrink-0 rounded flex items-center justify-center ${tone}`}
    >
      {children}
    </span>
  );
}

/**
 * One row of the method list: what you own, named, with a reason to pick it.
 *
 * EVERY ROW'S MARK IS THE SAME 20x20 ROUNDED SQUARE, whether it is an app's
 * own icon or one we draw. That is the fix for a real complaint: the two
 * signer rows arrived as filled tiles — which is what an app icon is — and
 * beside them a bare glyph in the accent colour read as a different KIND of
 * thing, lighter and visibly not a peer. Matching the silhouette is the
 * answer, not stripping the logos back; the logos are the whole reason
 * someone finds their own signer at a glance.
 *
 * The column is fixed-width so every title starts at the same x, and the mark
 * is centred against the WHOLE row rather than pinned to the title's line.
 *
 * That is a departure from `<AuthControl>`'s menu, which uses `items-start`
 * plus `leading-5`, and the difference is what the mark IS. There the mark is
 * a text glyph, so it has a line box that has to be made to match the title's
 * or it drifts down beside the subtitle. A 20x20 tile has no baseline to
 * align, so `items-start` just parks it against the first line and leaves it
 * looking top-heavy over a two-line subtitle. Do not "restore consistency"
 * with that menu by copying the rule across — the rule is about glyphs.
 *
 * NO EMOJI EITHER WAY. StableKraft use 🔌 🔑 📇 beside their app logos; a
 * colour emoji in this palette reads as a sticker next to ◆ and ⚡, the family
 * that menu and this modal's header already use. Ours are inline SVG from
 * `components/icons.tsx` on a palette background — see `<MethodTile>`.
 *
 * App marks are **vendored into `public/`**, never hot-linked: an install page
 * that goes down, changes its art or logs the request must not reach into this
 * modal. Clave's comes from Conduit, who vendored it for that exact reason
 * ("so the offline-capable apps never fetch it from clave.casa"); Primal's
 * from StableKraft's own `public/primal-logo.png`.
 */
function MethodRow({
  icon, title, subtitle, onClick, href, disabled,
}: {
  /** The 20x20 mark. `<AppMark>` for a signer, `<MethodTile>` for the rest. */
  icon: React.ReactNode;
  title: string;
  /** A node, not a string, so a row can carry its own live state — see the
   *  Clave row, whose subtitle turns magenta while the handshake finishes. */
  subtitle: React.ReactNode;
  onClick: () => void;
  /** Renders an `<a>` instead of a `<button>`. ONE row component either way:
   *  Clave's control must be a real anchor with a live `href`, because a
   *  Universal Link opens the app only from a genuine tap on one, and a
   *  second row component styled to match is how the two drift apart.
   *  Its subtitle sits INSIDE the anchor, so it may carry no <SignerLink>:
   *  that would put one link inside another. */
  href?: string;
  disabled?: boolean;
}) {
  const subtitleId = useId();
  const cls = 'w-full text-left border px-3 py-2.5 flex items-center gap-3 transition';
  const live = 'border-bone/15 hover:border-nostr/50 hover:bg-bone/5';
  const inner = (
    <>
      {icon}
      <span className="flex flex-col min-w-0 gap-0.5">
        <span className="text-sm leading-5">{title}</span>
        <span className="text-[11px] text-muted">{subtitle}</span>
      </span>
    </>
  );
  if (href) {
    return (
      <a href={href} target="_self" rel="noopener" onClick={onClick} className={`${cls} ${live} no-underline`}>
        {inner}
      </a>
    );
  }
  // THE BUTTON HOLDS THE TITLE ONLY, AND ITS `::after` COVERS THE ROW. A
  // subtitle may carry a <SignerLink>, and an `<a>` inside a `<button>` is
  // invalid HTML: a screen reader drops it (a button's children are
  // presentational), and a DISABLED button swallows the tap — which is the
  // "No extension detected. Install … Sidecar" row, the one place a desktop
  // user needs the link most. So the subtitle sits beside the button, its
  // links lift above the overlay with `relative z-10`, and a tap on a link
  // never reaches the button at all (it is a sibling, not an ancestor). The
  // whole row still taps as one, and the focus ring is drawn on the overlay
  // so it rings the row, not the title. The e2e scripts find a row by its
  // button's text, which starts with the title as before.
  //
  // A DISABLED ROW IS DIMMED PART BY PART, NEVER WITH `opacity` ON THE ROW: a
  // child cannot undo its parent's opacity, and the Sidecar link in the
  // disabled extension row is the one control there that works — at 40% it
  // read about 1.8:1 and looked dead. So the icon and the title take the
  // opacity, the border and the subtitle's plain text take an alpha colour,
  // and <SignerLink> sets its own full `text-muted`.
  return (
    <div className={`relative ${cls} ${disabled ? 'border-bone/5' : live}`}>
      {disabled ? <span className="flex shrink-0 opacity-40">{icon}</span> : icon}
      <span className="flex flex-col min-w-0 gap-0.5">
        <button
          type="button"
          onClick={onClick}
          disabled={disabled}
          aria-describedby={subtitleId}
          className="text-left text-sm leading-5 disabled:opacity-40 after:absolute after:inset-0 after:content-[''] focus-visible:outline-none focus-visible:after:outline focus-visible:after:outline-2 focus-visible:after:outline-offset-2 focus-visible:after:outline-bolt"
        >
          {title}
        </button>
        <span id={subtitleId} className={`text-[11px] ${disabled ? 'text-muted/40' : 'text-muted'}`}>{subtitle}</span>
      </span>
    </div>
  );
}

/** Where a new user gets each signer this modal names. Checked for a 200 on
 *  2026-12-10. Sidecar is a NIP-07 browser extension (desktop), Amber an
 *  Android signer (NIP-46 and NIP-55), Clave an iOS NIP-46 signer. */
const SIGNER_URLS = {
  Sidecar: 'https://github.com/dmnyc/sidecar',
  Amber: 'https://github.com/greenart7c3/Amber',
  Clave: 'https://github.com/DocNR/clave',
} as const;

/** A signer's name inside a row's subtitle, as a link to where it is got.
 *  Inline in the sentence, so WCAG 2.5.8 exempts it from the 24x24 floor and
 *  `.btn-inline`'s underline is its affordance (ui.md). Its own `text-muted`
 *  keeps it at full contrast inside a disabled row's dimmed sentence.
 *  `relative z-10` lifts it over <MethodRow>'s overlay; `stopPropagation` keeps the tap out of any
 *  row handler a future edit might add on the container. */
function SignerLink({ name }: { name: keyof typeof SIGNER_URLS }) {
  return (
    <a
      href={SIGNER_URLS[name]}
      target="_blank"
      rel="noopener noreferrer"
      onClick={(e) => e.stopPropagation()}
      className="btn-inline relative z-10 text-muted hover:text-bone"
    >
      {name}
    </a>
  );
}

/** A detail screen's title and its way back. Back is a teardown — see `goto`
 *  in `<SignInModal>`, which is what `onBack` calls. */
function DetailHeader({ title, onBack }: { title: string; onBack: () => void }) {
  return (
    <div className="flex flex-col gap-2">
      <button
        onClick={onBack}
        className="btn-ghost self-start text-[11px] py-1.5 px-3"
      >
        ← Back
      </button>
      <h4 className="font-display text-sm">{title}</h4>
    </div>
  );
}

/**
 * THE PRIMARY CONTROL, AND IT IS AN `<a href>` ON PURPOSE.
 *
 * A Universal Link opens the app only from a genuine tap on a real anchor;
 * dispatched from script it is an ordinary https navigation and clave.casa's
 * web page loads instead. That is not a browser quirk to route around — it is
 * the mechanism — so the control has to BE the anchor rather than a button
 * that builds one.
 *
 * Which is why the pairing is prepared before this renders. An anchor's href
 * has to exist at render time, so there is no "mint the URI inside the click"
 * step left; the effect below does it when the box opens, and this shows a
 * disabled button for the moment in between.
 *
 * Conduit (github.com/Conduit-BTC, `packages/ui/src/components`) ships exactly
 * this — `<ClaveConnectButton>` is an `<a>` around `clave.casa/connect/?uri=`,
 * fed by a pairing their `useSignerPairing` prepares on mount — and it is what
 * a user compared this against: tap, Clave opens, switch back, signed in. Ours
 * asked them to tap a scripted `clave://` instead, which shows an "Open in
 * Clave?" sheet on the way out and could not use the Universal Link at all.
 *
 * `prepareClave()` runs in the same click, but ONLY when nothing is already
 * listening. The anchor is worth no more than the subscription behind it, and
 * an attempt that has already timed out would let the ack arrive with nobody
 * home — but re-subscribing over a live attempt just opens a second socket on
 * one pairing, so `claveBusy` decides.
 */
function ClaveConnectLink({ uri, returned, busy, sent, onTap }: {
  uri: string | null;
  returned: boolean;
  busy: boolean;
  sent: boolean;
  /** Marks the trip and, when nothing is already listening, prepares the
   *  pairing — `markClaveSent()` then `prepareClave()`, in that order. */
  onTap: () => void;
}) {
  // THE STATE LIVES IN THE SUBTITLE, which is what lets this be a row like
  // every other one. It used to be a full-width yellow button with a
  // paragraph under it, and that carried a rule of its own: while the
  // handshake was finishing the button dropped to `btn-ghost`, because the
  // loudest thing on screen telling someone who had just come back to go back
  // again was wrong at exactly the moment it was wrongest. A row has no
  // emphasis to drop — the three states read out of one line instead, and the
  // rule survives as the magenta pulse rather than as a class swap.
  const subtitle = !uri
    ? 'Preparing connection…'
    : returned && busy
      ? <span className="text-nostr animate-bolt">◆ Finishing sign-in…</span>
      : sent
        ? 'Approve in Clave, then come back — this page finishes on its own.'
        : 'Use the Clave app on this phone.';
  // No `href` until the pairing exists: an anchor whose link is not yet live
  // is a tap that goes nowhere, and the Universal Link is the one mechanism
  // here that cannot be built inside the click.
  if (!uri) {
    return <MethodRow icon={<AppMark src="/clave-logo.png" />} title="Clave" subtitle={subtitle} onClick={() => {}} disabled />;
  }
  return (
    <MethodRow
      icon={<AppMark src="/clave-logo.png" />}
      title="Clave"
      subtitle={subtitle}
      href={claveUniversalLink(uri)}
      onClick={onTap}
    />
  );
}

/**
 * The escape hatch, and it is the custom scheme precisely because the primary
 * is not.
 *
 * A Universal Link can be switched off by the user without their realising
 * it: one tap on the "clave.casa" breadcrumb in Safari's top-right and iOS
 * opens the web page for that domain from then on, permanently, with no UI to
 * undo it and nothing on the page able to detect it. A custom scheme is unaffected,
 * which makes this the only cure for the one failure the primary cannot
 * report. It is a scripted click, which is fine — a custom scheme, unlike a
 * Universal Link, is dispatched from one.
 */
function ClaveSchemeButton({ uri, label, onTap }: { uri: string | null; label: string; onTap: () => void }) {
  if (!uri) return null;
  return (
    <button
      onClick={() => { onTap(); openAppLink(claveOpenLink(uri)); }}
      className="btn-ghost text-[11px] py-1 px-2"
    >
      {label}
    </button>
  );
}

// Single sign-in surface: one "Sign in with Nostr" button opens this modal,
// which lists the sign-in methods that can work on THIS device — the phone's own
// signer inline, then a QR, a bunker URI, and a browser extension when one is
// there. Each of the latter opens its own screen. See `View` for why it is a
// list rather than the two-tab strip it replaced.
//
// The login functions install whichever window.nostr polyfill they need and
// persist the session; this component just reports the resolved identity via
// onSuccess so the parent runs its usual completeSignIn (Spark disconnect on
// identity switch, profile hydration).
export function SignInModal({
  ended,
  onClose,
  onSuccess,
}: {
  /** The sign-in that this app ended by itself, if there is one to tell about. */
  ended?: EndedSession | null;
  onClose: () => void;
  onSuccess: (id: NostrIdentity, kind: 'extension' | 'amber' | 'bunker' | 'local') => void;
}) {
  const [hasExt] = useState(() => typeof window !== 'undefined' && !!window.nostr);
  const [android] = useState(() => isLikelyAndroid());
  // Lazy initializer, like `android` above: this is read once, on the client,
  // and the deferral is what keeps `navigator` off the server render.
  const [ios] = useState(() => isLikelyIOS());
  // Google onboarding is a SEPARATE path, not a Nostr sign-in method: it mints
  // a key for someone who has none. It is a SCREEN of this modal all the same —
  // `view === 'google'` — reached either by opening the modal with
  // signInIntent === 'google' (the header dropdown) or by picking the row at
  // the foot of the method list. While it is showing it owns the modal: no
  // method list, no detail screens.
  //
  // IT USED TO BE A BOOLEAN WITH NO SETTER, and that made it unreachable from
  // every surface except one dropdown. <AuthControl> renders on the <AppHeader>
  // routes only, so on `/live/<npub>` the player's own Sign in button and the
  // live chat's "sign in to join" both opened this modal with the default
  // intent — three signer methods, all of them "already have a key", for a
  // listener who has none. Reported from a live show.
  //
  // A SCREEN RATHER THAN A FLAG BESIDE ONE is what keeps the pairings honest.
  // Every effect that prepares one is guarded on `view`, so 'google' falls
  // through all of them and nothing subscribes behind the panel; and `goto`
  // tears the previous screen's listener down on the way in and re-arms the
  // iOS Clave row on the way back. A boolean would have left a live pairing
  // under the panel and, because that effect is keyed on `[ios, view]`, no
  // re-subscribe afterwards — a Clave row whose anchor nothing listens to.
  const [googleConfigured] = useState(() => isGoogleAuthConfigured());
  // The pasted-nsec row is the iOS app's alone: Google is off there, and a
  // remote signer costs a relay round trip per signature. A browser keeps
  // its extension, Amber and bunker paths (docs/signers.md, "Paste your nsec").
  const [nativeIos] = useState(() => isNativeIos());
  // "Neither phone box renders here." Not a claim that a mouse is present — an
  // unknown mobile lands here too, and a code it can scan with a SECOND device
  // is the right offer for it as well. What it gates is the one thing that
  // would be wrong on a phone: pairing by scanning a code that phone is
  // displaying, offered as the primary way in.
  const desktop = !ios && !android;
  // WHICH SCREEN THIS OPENS ON IS A CORRECTNESS QUESTION, not a preference, and
  // the menu is the answer for almost everyone: it is the whole list, so it
  // cannot hide the method you came for.
  //
  // `hasPendingNostrConnect()` is the exception, and it is about listeners
  // rather than looks. A pairing this tab LOST (a navigation, a reload) can
  // only be resumed by a screen that opens a listener for it, and each screen
  // now owns its own. On a phone the menu IS that screen — the platform's
  // signer is inline on it and prepares on open — so the menu resumes it. On a
  // desktop nothing on the menu subscribes, so a pending pairing has to land on
  // the QR view or the ack it is waiting for reaches nobody.
  //
  // The Google intent is read here, ONCE, through the same lazy initializer —
  // never a subscription, since a late store write would yank someone out of a
  // half-entered PIN. It outranks the pending-pairing rule because it is an
  // explicit request for a different path, which is what the boolean it
  // replaced did too.
  const [view, setView] = useState<View>(() =>
    (googleConfigured && useApp.getState().signInIntent === 'google'
      ? 'google'
      : hasPendingNostrConnect() && desktop ? 'qr' : 'menu'),
  );

  // Browser-extension flow.
  const [extBusy, setExtBusy] = useState(false);
  const [extErr, setExtErr] = useState<string | null>(null);
  // Amber flow, NIP-55 (`nostrsigner:` / `intent:` URL, result by callback).
  const [amberBusy, setAmberBusy] = useState(false);
  const [amberErr, setAmberErr] = useState<string | null>(null);
  // Amber flow, NIP-46: a `nostrconnect://` link opened IN Amber, the session
  // then runs over a relay like any bunker. This is the primary Android path
  // and it is how StableKraft's "Amber (Android)" button has always worked.
  // Nothing comes back by URL: no callback tab, no clipboard, no page reload,
  // and Amber routes a `nostrconnect:` intent BEFORE the browser-id check that
  // broke bare `nostrsigner:` URLs in 2026-08 (docs/signers.md). The installed
  // Amber (the `free` flavor on Zapstore and F-Droid) registers the scheme as
  // BROWSABLE; the `offline` flavor does not, which is what the NIP-55 button
  // below is still for.
  const [amberNcBusy, setAmberNcBusy] = useState(false);
  const [amberNcErr, setAmberNcErr] = useState<string | null>(null);
  // The URI this modal already handed to Amber. The memo inside
  // loginWithNostrConnect returns the same URI on a retry, and Amber already
  // holds that pairing, so the link is opened ONCE per URI — a retry after
  // the user comes back must re-subscribe, not re-launch Amber.
  const amberNcOpened = useRef<string | null>(null);
  // `startNostrConnect` memoizes the URI and the client key, but builds a FRESH
  // `ready` (a new relay subscription) on every call — so the visibility-driven
  // retry below runs alongside the click-driven attempt rather than replacing
  // it. Without this, two acks would call finalizeBunkerLogin twice (two live
  // transports, onSuccess/onClose on an unmounted modal), and the older
  // attempt's 120 s timeout would write "Connection dropped" over a session
  // that is still coming up. Only the newest attempt may report anything.
  const amberNcAttempt = useRef(0);
  const amberNcSettled = useRef(false);
  // Clave flow (iOS). NIP-46 over a `nostrconnect://` URI handed to the app by
  // a custom scheme (`claveOpenLink`: the bare `nostrconnect://` URI) — the same shape as the Android Amber
  // button above, and for the same reason: on the phone that is displaying it,
  // a QR code is not an option.
  //
  // Clave speaks NIP-46 and nothing else, so there is no NIP-55-style peer in
  // this box to fall back to. Its fallback is the Bunker URI row, which is what
  // Clave's own docs recommend for same-device iOS pairing.
  const [claveBusy, setClaveBusy] = useState(false);
  const [claveErr, setClaveErr] = useState<string | null>(null);
  // Its OWN auth-url slot rather than reusing `genAuthUrl`. The Amber branch
  // reuses it, which renders the "Approve in signer" box on the QR screen —
  // somewhere the user is not, several hundred pixels from the button they
  // actually pressed. Do not copy that into a second branch.
  const [claveAuthUrl, setClaveAuthUrl] = useState<string | null>(null);
  // Drives the "nothing happened?" hint. It is the ONLY signal available for a
  // missing app: see lib/app-link.ts.
  const [claveSlow, setClaveSlow] = useState(false);
  // The live pairing URI, in STATE, because it is now an `href`. The ref below
  // keeps the same value for the synchronous reads inside prepareClave.
  const [claveUri, setClaveUri] = useState<string | null>(null);
  // "The user has gone to Clave at least once." NOT the same thing as
  // `claveBusy`, which is true from the moment this box opens — the pairing is
  // prepared before the user touches anything, so busy cannot mean "waiting for
  // them". Only this may say "approve in Clave, then come back", and only this
  // may arm the nothing-happened timer.
  const [claveSent, setClaveSent] = useState(false);
  // The same fact, readable from inside prepareClave's closure. See its catch.
  const claveSentRef = useRef(false);
  // "AND THEY HAVE COME BACK." The third state in a sequence the box used to
  // collapse into two, which is why coming back from Clave looked like nothing
  // had happened: the button still read "Open Clave again", the sentence still
  // said "then come back here", and the only thing that DID change was the
  // six-second hint firing — so the one new thing on screen said the app might
  // not be installed, about an app the user had just been standing in.
  //
  // It also settles what the hint means. Before a return, a silence is "nothing
  // opened". After one, the app demonstrably opened and the same silence is
  // "the ack has not landed yet", which needs different words and no App Store
  // link. One flag, `claveSlow`, still carries the silence; this one says which
  // silence it is.
  const [claveReturned, setClaveReturned] = useState(false);
  // The clipboard route into the Bunker URI screen — see onPasteFromClipboard.
  const [clipErr, setClipErr] = useState<string | null>(null);
  const claveSlowTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Only the newest attempt may report — same role as amberNcAttempt above.
  //
  // There is no `claveOpened` ref beside it, and that asymmetry with the Amber
  // box is deliberate: the "have we already handed this URI to the app" record
  // lives in lib/nostr/clave.ts, because the HEADER row can launch Clave before
  // this modal exists. A ref here would start life null in that case and fire a
  // second navigation at an app the user is already standing in.
  const claveAttempt = useRef(0);
  // The pairing URI this modal last handed over, so the custom-scheme retry
  // below can re-launch the SAME one. Not derived from a fresh
  // `loginWithNostrConnect()` call, which would open another subscription.
  const claveUriRef = useRef<string | null>(null);
  // "Has ANY attempt signed in yet", which is not the same question as "is this
  // the newest attempt" — see the success path below.
  const claveSettled = useRef(false);
  // Primal (iOS + Android). The same `nostrconnect://` pairing as every other
  // method here, handed to one named app — see lib/nostr/primal.ts for why the
  // launch URL differs by platform and why Android needs the package named.
  //
  // Its refs mirror the Amber set one for one, because the rules are the same
  // rules and each was written against a real failure: launch ONCE per URI
  // (`primalOpened`), only the newest attempt may report an error
  // (`primalAttempt`), and a success from ANY attempt signs in exactly once
  // (`primalSettled`).
  const [primalBusy, setPrimalBusy] = useState(false);
  const [primalErr, setPrimalErr] = useState<string | null>(null);
  const [primalUri, setPrimalUri] = useState<string | null>(null);
  const [primalSent, setPrimalSent] = useState(false);
  const primalOpened = useRef<string | null>(null);
  const primalAttempt = useRef(0);
  const primalSettled = useRef(false);
  // THE ONE LIVE LISTENER ON THIS PAGE'S PAIRING. See startPairing below.
  const liveAttempt = useRef<{ abandon: () => void } | null>(null);
  // Set by `handleClose` and on unmount: the sheet is going away.
  const closedRef = useRef(false);
  // Paste bunker:// flow.
  const [pasteValue, setPasteValue] = useState('');
  const [nsecValue, setNsecValue] = useState('');
  const [nsecBusy, setNsecBusy] = useState(false);
  const [nsecErr, setNsecErr] = useState<string | null>(null);
  const [pasteBusy, setPasteBusy] = useState(false);
  const [pasteErr, setPasteErr] = useState<string | null>(null);
  const [pasteAuthUrl, setPasteAuthUrl] = useState<string | null>(null);
  // The pasted link's half of the rules above: only the newest attempt may report
  // (`pasteAttempt`), and `pasteStop` ends every attempt that still waits, so that an approval
  // that comes after the person left, or a second one, signs nobody in.
  const pasteAttempt = useRef(0);
  const pasteStop = useRef<AbortController | null>(null);
  // The camera of the bunker screen (<BunkerScanner>). A phone or a tablet only
  // (Chad, 2026-12-24: "Obviously that's not a desktop feature we need"), and
  // not the iOS app: iOS opens no camera for an app that states no reason for
  // it, and the shell states none.
  const canScan = !desktop && !nativeIos;
  const [scanning, setScanning] = useState(false);
  // Generate nostrconnect:// flow.
  const [genUri, setGenUri] = useState<string | null>(null);
  const [genBusy, setGenBusy] = useState(false);
  const [genErr, setGenErr] = useState<string | null>(null);
  const [genAuthUrl, setGenAuthUrl] = useState<string | null>(null);
  // THE QR SCREEN'S HALF OF THE SAME TWO RULES the Clave, Amber and Primal refs
  // above carry: only the newest attempt may report an error or clear the busy
  // state (`genAttempt`), and a success from ANY attempt signs in exactly once
  // (`genSettled`). Returning to the tab re-runs `onGenerate`, `startPairing`
  // abandons the earlier listener, and its `ready` rejects — without the
  // counter that rejection wrote "Connection dropped — approve in your signer
  // then tap Try again." and a TRY AGAIN button over the live attempt, under a
  // user coming back from approving (full-code review 2026-11-19).
  const genAttempt = useRef(0);
  const genSettled = useRef(false);
  const [copied, flashCopied, clearCopied] = useFlash<true>(1500);
  // THE RAW URI IS COLLAPSED, NOT DELETED, and the difference is a real
  // fallback. `copyGenUri` swallows a failed clipboard write — no permission,
  // no transient activation, a browser that does not implement it — and shows
  // nothing but the absence of "Copied". The selectable code block is the only
  // way left to get the link out, so it stays reachable; it just does not have
  // to be eleven lines of query string under the code by default, which is what
  // pushed the QR small and the rest of the screen down.
  const [showUri, setShowUri] = useState(false);

  // Fetch the GIS script the moment the modal is on screen rather than when the
  // user taps "Continue with Google" — a cold fetch inside the click path burns
  // its transient activation and the consent popup gets blocked. See
  // preloadGis().
  //
  // ON OPEN, NOT ON THE GOOGLE VIEW. It used to run only when the modal opened
  // straight onto the panel, which was the only way to reach it. The row at the
  // foot of the method list is now the other way, and the gesture that buys the
  // script is opening this modal — the same one gesture earlier <AuthControl>
  // spends on its dropdown. Waiting until the row is tapped puts the fetch
  // inside the click path, which is the bug this exists to avoid.
  useEffect(() => {
    if (googleConfigured) preloadGis();
  }, [googleConfigured]);


  async function onExtension() {
    setExtBusy(true);
    setExtErr(null);
    try {
      const id = await loginWithExtension();
      onSuccess(id, 'extension');
      onClose();
    } catch (e) {
      setExtErr(getErrorMessage(e, 'extension sign-in failed'));
    } finally {
      setExtBusy(false);
    }
  }

  function submitManualPaste(value: string): boolean {
    const trimmed = value.trim();
    if (!trimmed) return false;
    if (!getLatestPendingAmber()) {
      setAmberErr('No pending Amber request to attach this to.');
      return false;
    }
    return submitManualAmberResult(trimmed);
  }

  /**
   * Open a listener on the session's pairing, closing the one it replaces.
   *
   * ONE PAIRING, MANY LISTENERS, ONE LIVE AT A TIME. All three boxes in this
   * modal — Clave, Amber, the QR — call `loginWithNostrConnect`, which returns
   * the SAME memoized URI and client key every time and a FRESH subscription
   * each time. Every one of the three also re-subscribes when the tab comes
   * back from the signer app, which is the right thing to do (the socket the
   * page left with may be dead) and the wrong thing to do additively: the
   * abandoned listener kept its own SimplePool alive for the rest of the 120 s
   * pairing window, so every app switch stacked another set of sockets.
   *
   * That is not merely untidy on the device this flow is for. `lib/nostr/clave.ts`
   * records the measurement: on affected iOS builds iCloud Private Relay allows
   * only the FIRST WebSocket to a given host and port, so the replacement
   * listener's sockets can be the second to their host and never open — the ack
   * then has nowhere to land, and the flow presents as "slow", then works.
   *
   * The URI, client key and secret are untouched by the swap. That is what lets
   * the signer recognise an already-approved client and re-ack without asking
   * the user a second time. Conduit
   * (Conduit-BTC/conduit-mono, packages/core/src/protocol/remote-signer.ts) run
   * the same rule as a loop rather than a ref — "superseded listeners and their
   * sockets close before replacement" — and their tests assert the URI and the
   * key are unchanged across a foreground return.
   */
  function startPairing(onAuthUrl: (url: string) => void) {
    liveAttempt.current?.abandon();
    const attempt = loginWithNostrConnect(onAuthUrl);
    liveAttempt.current = attempt;
    return attempt;
  }

  // Same `launch` rule as onClaveConnect, and it is the SAME defect rather than
  // a precaution copied across: `amberNcOpened` is keyed on the URI, and
  // startNostrConnect clears its memo on success, so a visibility retry that
  // raced that success got a fresh URI, sailed past the guard and dispatched an
  // intent with no user activation — for a pairing Amber has never seen. The
  // iPhone report that found this is in onClaveConnect's header; nothing about
  // it is iOS-specific.
  async function onAmberConnect({ launch = true }: { launch?: boolean } = {}) {
    if (!launch && amberNcOpened.current && nostrConnectUri() !== amberNcOpened.current) {
      setAmberNcBusy(false);
      setAmberNcErr('That pairing is no longer live. Tap Sign in with Amber to start a new one.');
      return;
    }
    const attempt = ++amberNcAttempt.current;
    const isCurrent = () => amberNcAttempt.current === attempt;
    setAmberNcBusy(true);
    setAmberNcErr(null);
    try {
      const { uri, ready } = startPairing((url) => setGenAuthUrl(url));
      if (launch && amberNcOpened.current !== uri) {
        amberNcOpened.current = uri;
        openAppLink(uri);
      }
      const id = await ready;
      // Same rule as onClaveConnect: a success from ANY attempt signs in, and
      // the latch — not the newest-attempt check — is what stops two acks
      // signing in twice. Gating success on isCurrent() discarded the approval
      // the user had just given, because the visibility retry bumps the counter
      // at precisely the moment the original attempt resolves.
      if (amberNcSettled.current) return;
      amberNcSettled.current = true;
      onSuccess(id, 'bunker');
      onClose();
    } catch (e) {
      if (!isCurrent() || amberNcSettled.current) return;
      setAmberNcErr(getErrorMessage(e, 'Amber connection failed'));
    } finally {
      if (isCurrent()) setAmberNcBusy(false);
    }
  }

  /**
   * Subscribe to the pairing, and on a real tap hand it to Primal.
   *
   * The same two-mode shape as `onAmberConnect`, and the `launch` flag carries
   * the same rule: the visibility retry on the way back must RE-SUBSCRIBE and
   * never re-dispatch, because the page's socket may have died while the user
   * was in the app but Primal already holds the pairing. Sending them there a
   * second time, with no user activation, for a request the app is already
   * showing, is the defect that rule exists for.
   */
  async function onPrimalConnect({ launch = true }: { launch?: boolean } = {}) {
    if (!launch && primalOpened.current && nostrConnectUri() !== primalOpened.current) {
      setPrimalBusy(false);
      setPrimalErr('That pairing is no longer live. Tap Open Primal to start a new one.');
      return;
    }
    const attempt = ++primalAttempt.current;
    const isCurrent = () => primalAttempt.current === attempt;
    setPrimalBusy(true);
    setPrimalErr(null);
    try {
      // The prepare only (it never navigates): a tap that launches Primal
      // keeps its user activation and does not wait.
      if (!launch) {
        await nostrConnectReady();
        if (!isCurrent() || closedRef.current) return;
      }
      const { uri, ready } = startPairing((url) => setGenAuthUrl(url));
      setPrimalUri(uri);
      if (launch) {
        setPrimalSent(true);
        const link = primalConnectUrl(uri, android);
        // No link means the URI failed the shape test in lib/nostr/primal.ts,
        // which cannot happen for a pairing this app built — so say what is
        // true rather than silently doing nothing.
        if (!link) {
          setPrimalErr('Could not build a Primal link for this pairing. Use the QR or a bunker URI instead.');
        } else if (primalOpened.current !== uri) {
          primalOpened.current = uri;
          openAppLink(link);
        }
      }
      const id = await ready;
      if (primalSettled.current) return;
      primalSettled.current = true;
      onSuccess(id, 'bunker');
      onClose();
    } catch (e) {
      if (!isCurrent() || primalSettled.current) return;
      setPrimalErr(getErrorMessage(e, 'Primal connection failed'));
    } finally {
      if (isCurrent()) setPrimalBusy(false);
    }
  }

  async function onAmber() {
    setAmberBusy(true);
    setAmberErr(null);
    try {
      const id = await loginWithAmber();
      onSuccess(id, 'amber');
      onClose();
    } catch (e) {
      setAmberErr(getErrorMessage(e, 'Amber sign-in failed'));
    } finally {
      setAmberBusy(false);
    }
  }

  /**
   * SUBSCRIBE TO THE PAIRING. IT NEVER NAVIGATES ANYWHERE — that is the whole
   * shape of this flow now, and the `launch` flag this used to carry is gone.
   *
   * Reaching Clave is an `<a href>` the user taps (`<ClaveConnectLink>` below).
   * A Universal Link only opens an app from a genuine tap on a real anchor, so
   * there is nothing left for JavaScript to dispatch: this function's whole job
   * is to have a live subscription waiting before that tap happens, and to get
   * one back when the user returns.
   *
   * It is called from three places, none of which is a navigation: the
   * prepare-on-open effect, the anchor's own click (so the subscription is
   * refreshed in the same gesture that leaves for the app), and the
   * visibility retry on the way back.
   */
  async function prepareClave() {
    // Read the live pairing WITHOUT subscribing — that is what nostrConnectUri
    // is for. A retry whose pairing has been replaced must stop here, before it
    // opens a transport nothing will ever answer.
    if (claveUriRef.current && nostrConnectUri() !== claveUriRef.current) {
      setClaveBusy(false);
      setClaveErr('That pairing is no longer live. Close this and start again.');
      return;
    }
    const attempt = ++claveAttempt.current;
    const isCurrent = () => claveAttempt.current === attempt;
    setClaveBusy(true);
    setClaveErr(null);
    try {
      // Resume, not replace, a pairing a closed app left behind: its sealed
      // key is read after the page loads (`nostrConnectReady`).
      await nostrConnectReady();
      if (!isCurrent() || closedRef.current) return;
      const { uri, ready } = startPairing((url) => setClaveAuthUrl(url));
      // BOTH a ref and a state, and they answer different questions. The ref is
      // read synchronously inside this function on the next attempt; the state
      // is what puts a live URI into the anchor's href. Neither can do the
      // other's job: a ref never re-renders, and a state read inside this
      // closure would be the one from the render this attempt started in.
      claveUriRef.current = uri;
      setClaveUri(uri);
      const id = await ready;
      // A SUCCESS FROM ANY ATTEMPT COUNTS, and this deliberately does not ask
      // isCurrent(). The newest-attempt rule is right for reporting an error —
      // an older attempt's timeout must not overwrite a live one — but applied
      // to success it throws away the very thing the user did: the visibility
      // retry bumps the counter on the way back from the signer, which is
      // exactly when the original attempt is resolving with the approval. That
      // made "approve in Clave, switch back" sign in nowhere at all.
      //
      // The latch still keeps two acks from signing in twice, which is all
      // isCurrent() was buying here.
      if (claveSettled.current) return;
      claveSettled.current = true;
      onSuccess(id, 'bunker');
      onClose();
    } catch (e) {
      if (!isCurrent() || claveSettled.current) return;
      // A PREPARE THE USER NEVER ACTED ON MAY NOT REPORT A FAILURE. The pairing
      // is subscribed when the box opens, so this attempt can time out 120 s
      // later under someone who has not touched anything — and telling them
      // "no answer yet" about a request they never sent is a lie about the
      // signer. Nothing is lost by staying quiet: the anchor re-prepares on tap
      // whenever no attempt is live, so a stale subscription is repaired at the
      // exact moment it starts to matter.
      if (!claveSentRef.current) return;
      setClaveErr(getErrorMessage(e, 'Clave connection failed'));
    } finally {
      if (isCurrent()) {
        setClaveBusy(false);
        if (claveSlowTimer.current) { clearTimeout(claveSlowTimer.current); claveSlowTimer.current = null; }
      }
    }
  }

  /**
   * Take the `bunker://` URI straight off the clipboard, for ANY signer.
   *
   * It began as a Clave-only control inside the Clave box, on the argument that
   * the vendor's own docs call a pasted `bunker://` the reliable same-device
   * iOS path. That was true and the placement was wrong: the Clave box ended up
   * carrying its own "open the app" and "paste from the app" pair beside a
   * general bunker-paste screen that does the same job for every signer, so
   * the modal offered the same flow twice and the phone box was three controls
   * deep.
   *
   * The convenience was worth keeping, so it moved rather than went: this is
   * the Bunker URI screen's *Paste* button now, and nsec.app and
   * Amber-in-server-mode get it too. The tedium it removes is not Clave-specific — copy, come back, tap the
   * field, long-press, Paste, tap Connect — and the clipboard read collapses it
   * to one tap plus the browser's own paste confirmation.
   *
   * It must be called FROM A CLICK — `readText()` needs transient activation on
   * every browser that implements it, and iOS Safari additionally renders its
   * own "Paste" button that the user has to press. That system prompt is why
   * this is an explicit control rather than something the visibility listener
   * does on return: a paste sheet appearing unbidden reads as the page
   * misbehaving.
   *
   * `looksLikeBunkerInput` is a shape test, not a parse. Someone whose clipboard
   * still holds a shopping list gets a hint instead of a connect attempt and a
   * parser error about their shopping list.
   */
  async function onPasteFromClipboard() {
    setClipErr(null);
    let text: string;
    try {
      text = await navigator.clipboard.readText();
    } catch {
      // Denied, unsupported, or no activation left. The paste box below still
      // works, so say that rather than describing a permission screen.
      setClipErr('Could not read the clipboard — paste the URI into the field instead.');
      return;
    }
    const trimmed = text.trim();
    if (!looksLikeBunkerInput(trimmed)) {
      setClipErr('That does not look like a bunker:// URI. Copy it in your signer, then tap again.');
      return;
    }
    await connectLink(trimmed);
  }

  /** Either way the last attempt's error goes: while it stands, a return to the
   *  tab (from the picture chooser too) connects the old link again. */
  function switchCamera(on: boolean) {
    setPasteErr(null);
    setClipErr(null);
    setScanning(on);
  }

  /** Connect a link that was not typed: from the clipboard or from the camera.
   *  It goes through the field's own flow rather than a second one, so the field
   *  shows what is being connected and one code path owns the errors. */
  function connectLink(link: string) {
    setScanning(false);
    setPasteValue(link);
    return onPasteSubmit(link);
  }

  // What a tap on either Clave control does before the link opens: record the
  // trip, and prepare the pairing unless an attempt is already listening.
  const onClaveTap = () => { markClaveSent(); if (!claveBusy) void prepareClave(); };

  /**
   * Record that the user left for Clave, and start the only clock that can
   * report a silence.
   *
   * It is armed HERE rather than when the pairing is prepared, because the
   * question it answers is "you tapped and nothing opened" — asking it of a
   * pairing the user has not acted on yet would put a "Clave may not be
   * installed" hint under a button nobody has pressed.
   */
  function markClaveSent() {
    claveSentRef.current = true;
    setClaveSent(true);
    // A fresh trip, so we are back to "did anything open?" until they return
    // again. Tapping "Open Clave again" after a stalled handshake has to reset
    // this or the box keeps describing the previous round trip.
    setClaveReturned(false);
    setClaveSlow(false);
    if (claveSlowTimer.current) clearTimeout(claveSlowTimer.current);
    claveSlowTimer.current = setTimeout(() => setClaveSlow(true), CLAVE_SLOW_MS);
  }

  async function onGenerate() {
    const attempt = ++genAttempt.current;
    const isCurrent = () => genAttempt.current === attempt;
    setGenBusy(true);
    setGenErr(null);
    setGenAuthUrl(null);
    // Don't clear genUri — loginWithNostrConnect's session memo returns the
    // same URI on retry, so the QR the user already scanned stays valid.
    clearCopied();
    try {
      // Same as prepareClave: resume the stored pairing once its key is read.
      await nostrConnectReady();
      if (!isCurrent() || closedRef.current) return;
      const { uri, ready } = startPairing((url) => setGenAuthUrl(url));
      setGenUri(uri);
      const id = await ready;
      // ANY attempt's success counts, as in onClaveConnect: the return to the
      // tab that starts a new attempt is exactly when the old one can resolve
      // with the approval. The latch keeps two from signing in twice.
      if (genSettled.current) return;
      genSettled.current = true;
      onSuccess(id, 'bunker');
      onClose();
    } catch (e) {
      // An attempt that was replaced (or left by `goto`) says nothing about
      // the live one, so only the newest may report.
      if (!isCurrent() || genSettled.current) return;
      setGenErr(getErrorMessage(e, 'nostrconnect failed'));
    } finally {
      if (isCurrent()) setGenBusy(false);
    }
  }

  /** `again`: back from the signer app. The OS may have killed the socket of the attempt that
   *  waits, so ask once more BESIDE it; either one may bring the approval. A press starts over. */
  async function onPasteSubmit(link = pasteValue, { again = false }: { again?: boolean } = {}) {
    if (!again) leavePaste();
    const stop = pasteStop.current ??= new AbortController();
    const attempt = ++pasteAttempt.current;
    const isCurrent = () => pasteAttempt.current === attempt;
    setPasteBusy(true);
    setPasteErr(null);
    setPasteAuthUrl(null);
    try {
      const id = await loginWithBunker(link, (url) => { if (!stop.signal.aborted) setPasteAuthUrl(url); }, stop.signal);
      if (stop.signal.aborted) return; // the attempt beside this one was first
      leavePaste();
      onSuccess(id, 'bunker');
      onClose();
    } catch (e) {
      if (!isCurrent()) return;
      setPasteErr(getErrorMessage(e, 'bunker connect failed'));
    } finally {
      if (isCurrent()) setPasteBusy(false);
    }
  }

  /** Ends every attempt that waits, and none of them reports any more. The button is free at
   *  once: an attempt can need some seconds to end (`connectBunkerFromUri`). */
  function leavePaste() {
    pasteAttempt.current += 1;
    pasteStop.current?.abort();
    pasteStop.current = null;
    setPasteBusy(false);
    setPasteAuthUrl(null);
  }

  async function onNsecSubmit() {
    setNsecBusy(true);
    setNsecErr(null);
    try {
      const id = await loginWithNsec(nsecValue);
      setNsecValue('');
      onSuccess(id, 'local');
      onClose();
    } catch (e) {
      // nsecToHex's messages never quote the input; a storage failure's might
      // not be readable, so it gets a plain fallback.
      setNsecErr(getErrorMessage(e, 'Could not sign in with that key.'));
    } finally {
      setNsecBusy(false);
    }
  }

  async function copyGenUri() {
    if (!genUri) return;
    try {
      await navigator.clipboard.writeText(genUri);
      flashCopied(true);
    } catch {
      // Reveal the block rather than failing in silence: the user has just
      // asked for the link and this is the only other way to hand it over.
      setShowUri(true);
    }
  }

  // iOS Safari suspends WebSocket subscriptions the moment the user
  // backgrounds the tab to scan/paste the URI in their signer. On return,
  // re-attempt: the memoized clientSk + URI inside loginWithNostrConnect /
  // loginWithBunker mean the signer recognizes the same pairing and acks
  // immediately on the fresh subscription. Attach whenever the flow is
  // in-flight OR has already failed.
  // IT USED TO CARRY `if (claveBusy) return` AND NO LONGER NEEDS TO, which is
  // the first thing the view model buys. The Clave button and this box share one
  // pairing: both call loginWithNostrConnect, whose memo returns the SAME URI
  // but builds a FRESH `ready`, so two effects firing on one return resolved two
  // subscriptions on one pairing — two live transports, finalizeBunkerLogin
  // twice, onSuccess/onClose on an unmounted modal. It was reachable in two taps
  // because both boxes were on one tab at once. They are now on different
  // screens, so at most one pairing listener is ever attached; the guard would
  // be guarding against a state that cannot occur.
  useEffect(() => {
    if (view !== 'qr') return;
    if (!genBusy && !genErr) return;
    if (typeof document === 'undefined') return;
    const onVisible = () => {
      if (document.visibilityState === 'visible') onGenerate();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, genErr, genBusy]);

  // The Clave half of the same rule. It used to bail on `genBusy || pasteBusy`
  // as well, because the documented next moves after a failed Clave handshake —
  // the QR box and the bunker paste — sat in this same tab, and returning from
  // EITHER of those signer trips is a visibilitychange too, so restarting the
  // handshake on it disabled those controls under the user's own in-flight
  // request. Those are separate screens now and this effect is not attached
  // while either is showing, so the guard has nothing left to guard.
  useEffect(() => {
    if (!ios || view !== 'menu') return;
    if (!claveBusy && !claveErr) return;
    if (typeof document === 'undefined') return;
    const onVisible = () => {
      // Re-subscribe. Nothing here navigates — see prepareClave's header.
      if (document.visibilityState === 'visible') void prepareClave();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ios, view, claveErr, claveBusy]);

  // SAYING SO ON SCREEN IS A SEPARATE JOB FROM RE-SUBSCRIBING, and this is a
  // second listener rather than two lines inside the one above on purpose: that
  // effect bails on `genBusy || pasteBusy` and on there being no live attempt,
  // because restarting a handshake under someone's own in-flight request is
  // wrong. None of those reasons apply to TELLING THE USER WHAT IS HAPPENING —
  // a box that goes quiet exactly when its guards fire is the fault being fixed
  // here, not a case to inherit.
  //
  // Only armed once they have actually left (`claveSent`), so the very first
  // paint of the box cannot claim a return that never happened.
  useEffect(() => {
    if (!ios || view !== 'menu' || !claveSent) return;
    if (typeof document === 'undefined') return;
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      setClaveReturned(true);
      // THE APP OPENED. Whatever the six-second timer was about to claim, it is
      // not true any more, so drop the pending one and the hint it may already
      // have set before re-arming for the longer question. Without this the one
      // thing that changed on returning from Clave was "Clave may not be
      // installed", under a button the user had just used to open it.
      if (claveSlowTimer.current) clearTimeout(claveSlowTimer.current);
      setClaveSlow(false);
      claveSlowTimer.current = setTimeout(() => setClaveSlow(true), CLAVE_RETURN_STALL_MS);
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [ios, view, claveSent]);

  // Same shape for the Amber nostrconnect flow: Android suspends the page's
  // WebSocket while the user is in Amber approving, so the relay ack can land
  // on a dead subscription. Coming back re-subscribes with the memoized URI;
  // `amberNcOpened` keeps it from sending the user to Amber a second time.
  useEffect(() => {
    if (!android || view !== 'menu') return;
    if (!amberNcBusy && !amberNcErr) return;
    // `amberNcErr` keeps this listener attached after a failed relay attempt,
    // which is wanted — but the documented next move is the NIP-55 fallback in
    // the same box. Coming back from THAT trip is a visibilitychange too, and
    // restarting nostrconnect on it disables the fallback button under the
    // user's own in-flight request and relabels the primary one. A NIP-55
    // request in flight owns the return.
    if (amberBusy) return;
    if (typeof document === 'undefined') return;
    const onVisible = () => {
      // Re-subscribe only — never re-dispatch. See onAmberConnect's header.
      if (document.visibilityState === 'visible') onAmberConnect({ launch: false });
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [android, view, amberNcErr, amberNcBusy, amberBusy]);

  // Same return-from-the-signer retry as the two above, with one difference
  // that matters: this one re-submits a value the USER can still edit.
  //
  // `onPasteSubmit` reads `pasteValue` from the render the effect last ran in.
  // Without `pasteValue` in the deps, the listener attached after a FAILED
  // attempt kept that render's value forever — the deps stop changing at that
  // point, so typing a corrected URI did not re-run the effect. Pasting a bad
  // URI, fixing it, going to the signer and coming back then reconnected with
  // the OLD one and rewrote the error from it, over a box showing the new one.
  useEffect(() => {
    if (view !== 'bunker') return;
    if (!pasteBusy && !pasteErr) return;
    if (typeof document === 'undefined') return;
    const onVisible = () => {
      if (document.visibilityState === 'visible') onPasteSubmit(pasteValue, { again: pasteBusy });
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, pasteErr, pasteBusy, pasteValue]);

  // PREPARE THE PAIRING WHEN THE BOX OPENS, before the user taps anything.
  //
  // This is not an optimisation, it is what makes the primary control possible:
  // it is an `<a href>`, and an anchor's href has to exist at render time. The
  // old shape minted the URI inside the click, which forced a scripted
  // navigation, which a Universal Link cannot be dispatched from — so the whole
  // flow had to fall back to `clave://` and its confirmation sheet.
  //
  // It also resumes A PAIRING THIS TAB LOST. `prepareClave` goes through
  // `loginWithNostrConnect`, whose memo restores `storage.ncPending` when it is
  // still fresh, so a navigation or reload gets its listener back rather than
  // leaving the user on a dead "Sign in" page while the signer believes it is
  // connected.
  //
  // Once per open, hence the ref: the deps carry `tab` so switching INTO the
  // Remote Signer tab prepares it, and toggling tabs afterwards must not open a
  // second subscription on the same pairing.
  // Same return-from-the-signer retry as the others, and the same reason: the
  // OS suspends this page's WebSocket while the user is in Primal approving, so
  // the ack can land on a dead subscription. `launch: false` — re-subscribe,
  // never re-dispatch.
  useEffect(() => {
    if (view !== 'primal') return;
    if (!primalBusy && !primalErr) return;
    if (typeof document === 'undefined') return;
    const onVisible = () => {
      if (document.visibilityState === 'visible') onPrimalConnect({ launch: false });
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, primalErr, primalBusy]);

  // Subscribe when the screen opens, WITHOUT launching. Reaching it is the
  // choice to use Primal; tapping the button is the choice to leave for it, and
  // those are not the same decision — the Clave row draws the same line.
  const primalPrepared = useRef(false);
  useEffect(() => {
    if (view !== 'primal') return;
    if (primalPrepared.current) return;
    primalPrepared.current = true;
    void onPrimalConnect({ launch: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view]);

  // Reaching the QR screen IS the choice, so the code is ready when it renders.
  // This is the counterpart to the desktop revert: no pairing before a choice,
  // no redundant *Generate* press after one. Reset in `goto` so leaving and
  // coming back subscribes again rather than showing a code nothing listens for.
  const qrPrepared = useRef(false);
  useEffect(() => {
    if (view !== 'qr') return;
    if (qrPrepared.current) return;
    qrPrepared.current = true;
    void onGenerate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view]);

  const clavePrepared = useRef(false);
  useEffect(() => {
    // `ios` as well as the view: the row that reports this attempt only renders
    // on iOS, so without it a subscription would be in flight with no screen
    // attached to it — busy state nobody can see or cancel.
    if (!ios) return;
    if (view !== 'menu') return;
    if (clavePrepared.current) return;
    clavePrepared.current = true;
    void prepareClave();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ios, view]);


  // The "may not be installed" timer is the one thing here that outlives the
  // render if nobody clears it: it fires setState on an unmounted modal after
  // the user gives up and closes.
  useEffect(() => () => {
    if (claveSlowTimer.current) clearTimeout(claveSlowTimer.current);
  }, []);

  // The sheet can also go away WITHOUT `handleClose`: a sign-in that succeeds
  // (here, or by another path) flips the store's `signInOpen`. A prepare still
  // waiting on `nostrConnectReady()` would then open a listener on a pairing
  // nobody watches, and since the pairing record now outlives the ack until
  // the session key is sealed, that listener could take a replayed ack and
  // finish a sign-in a second time. Unmounting is a close for this purpose.
  // `abandon` is a no-op on the attempt that won. Reset on mount, so a dev
  // re-mount (React strict mode) does not leave the sheet closed for good.
  useEffect(() => {
    closedRef.current = false;
    return () => {
      closedRef.current = true;
      liveAttempt.current?.abandon();
      liveAttempt.current = null;
      pasteStop.current?.abort();
    };
  }, []);

  /**
   * Move between screens, and take the listener with you.
   *
   * LEAVING A SCREEN IS A TEARDOWN, not just a render change. Each screen owns a
   * pairing listener, and an abandoned one keeps its own SimplePool for the rest
   * of the 120 s pairing window — against the per-host socket limit
   * `lib/nostr/clave.ts` records, on the device this whole flow exists for. So
   * this is the same rule `handleClose` follows and `startPairing` follows,
   * applied to the third way out of a screen. StableKraft's Back does exactly
   * this too: `cleanupAmberConnection()` before `setView('menu')`.
   *
   * THE COUNTER BUMP IS THE SUBTLE HALF. Abandoning makes the in-flight `ready`
   * REJECT, and each flow's catch would then write an error — for a screen the
   * user has just left, which they would meet on the way back as if their own
   * navigation had failed. Every flow already has a monotonic attempt ref whose
   * whole job is "only the newest may report", so bumping it here makes the
   * rejection arrive at a listener that knows it is stale. Nothing new is
   * invented for it.
   *
   * `clavePrepared` resets on the way back to the menu because that screen's
   * listener was just abandoned: the once-per-open ref would otherwise leave the
   * iOS row with an anchor whose pairing nothing is listening to.
   */
  function goto(next: View) {
    claveAttempt.current += 1;
    amberNcAttempt.current += 1;
    primalAttempt.current += 1;
    genAttempt.current += 1;
    liveAttempt.current?.abandon();
    liveAttempt.current = null;
    leavePaste();
    if (next === 'menu') clavePrepared.current = false;
    if (next !== 'qr') qrPrepared.current = false;
    if (next !== 'primal') primalPrepared.current = false;
    setClaveErr(null);
    setPrimalErr(null);
    setGenErr(null);
    setPasteErr(null);
    setClipErr(null);
    setScanning(false);
    setNsecErr(null);
    // The key leaves component state as soon as its screen does.
    if (next !== 'nsec') setNsecValue('');
    setView(next);
  }

  function handleClose() {
    // Drop any half-finished paste/generate attempt so a future session
    // starts clean.
    //
    // The listener has to come down WITH the memo, not just after it.
    // `clearPendingBunkerAttempts` drops the memo and PARKS the stored URI and
    // client key for the next try (Clave may already hold a row for that key);
    // it does not touch the transport, so closing this modal used to leave a live
    // subscription and its sockets running until the pairing timed out two
    // minutes later — against the per-host socket limit the next attempt needs.
    liveAttempt.current?.abandon();
    liveAttempt.current = null;
    leavePaste();
    // A prepare still waiting for the stored pairing's key must not open a
    // listener after this (`nostrConnectReady`).
    closedRef.current = true;
    clearPendingBunkerAttempts();
    onClose();
  }





  return (
    <ModalShell onClose={handleClose} label="Sign in" className="w-full max-w-md [--modal-pad:1rem] sm:[--modal-pad:1.25rem]" closeButton>

        {/* Phones get 16px where a desktop keeps 20: with the rows, the gaps
            and the footer, that is what lets every method fit on an iPhone
            with Brave's or Safari's toolbars showing (Chad, 2026-12-09). */}
        <div className="p-4 sm:p-5 border-b border-bone/15">
          {view === 'google' ? (
            <>
              <div className="stamp text-bolt border-bolt/60 mb-2">◆ GOOGLE</div>
              <h3 className="font-display text-2xl leading-tight">Continue with Google</h3>
              {/* The wallet clause matches <AuthControl>'s menu subtitle on
                  purpose: this panel is the screen that row opens, so a wallet
                  promised there and unmentioned here reads as a promise
                  withdrawn. Both are conditioned on "new" — only the
                  new-account branch calls provisionSparkFromKey; a returning
                  user restores the wallet they already have. */}
              <p className="text-[11px] text-muted mt-2">
                New to Nostr? This creates a key for you and backs it up to your own
                Google Drive, encrypted with a PIN only you know. You get a Lightning
                wallet with it, ready to boost.
              </p>
              {/* #877: the key and the wallet seed live in this browser, where
                  any script that runs on the site can read them
                  (lib/nostr/local-key-store.ts). Fine for boosting money; a
                  signer app keeps the key off the site for more. Each name
                  links where the app is got, as in the method rows. */}
              <p className="text-[11px] text-muted mt-1.5">
                For a larger balance, a signer app is safer: it keeps your key off
                this site. <SignerLink name="Sidecar" /> on desktop, <SignerLink name="Clave" /> on
                iPhone, <SignerLink name="Amber" /> on Android.
              </p>
            </>
          ) : (
            <>
              <div className="stamp text-nostr border-nostr/60 mb-2">◆ NOSTR</div>
              <h3 className="font-display text-2xl leading-tight">Sign in with Nostr</h3>
              {ended && view === 'menu' && (
                <p className="text-[11px] text-muted mt-2 break-words">{sessionEndText(ended.via, ended.name)}</p>
              )}
            </>
          )}
        </div>

        {view === 'google' && (
          <div className="p-5 border-b border-bone/15 flex flex-col gap-2">
            <GoogleAuthPanel
              onSuccess={(id) => {
                onSuccess(id, 'local');
                onClose();
              }}
              // Back to the method list, not out of the modal. The panel's own
              // label says "← Other sign-in options" and there are some now, on
              // every route — it closed the whole modal before, which was the
              // only thing it could do while this was the modal's opening view
              // and the list was a tab strip nobody had asked for. Through
              // `goto` rather than `setView` so the teardown runs: it re-arms
              // the iOS Clave pairing the menu prepares on open.
              onCancel={() => goto('menu')}
            />
          </div>
        )}

        {view !== 'google' && (
          <div className="p-4 sm:p-5 flex flex-col gap-2 sm:gap-3">
            {view === 'menu' && (
              <>
                {/* THE PHONE'S OWN SIGNER IS INLINE AND EVERYTHING ELSE IS A ROW,
                    which is the one deliberate divergence from StableKraft, whose
                    rows are all drill-downs.

                    Clave cannot afford two taps and should not want to: a
                    Universal Link opens the app only from a genuine tap on a real
                    anchor with a live `href`, so that control has to BE the
                    anchor, which means its pairing is prepared before the row
                    renders. Amber is inline beside it for symmetry rather than
                    necessity — an Android intent survives a scripted click — but
                    the two are mutually exclusive by UA, so exactly one of them
                    is ever the first thing on this list. */}
                {android && (
                  <div className="border border-bone/15 p-3 flex flex-col gap-2">
                    <button
                      onClick={() => onAmberConnect()}
                      disabled={amberNcBusy || amberBusy}
                      className="btn-bolt w-full disabled:opacity-40"
                    >
                      {amberNcBusy ? 'Waiting for Amber…' : 'Sign in with Amber'}
                    </button>
                    {amberNcBusy && (
                      <span className="text-[11px] text-muted">
                        Approve the connection in Amber, then come back here — this
                        page finishes on its own. Nothing to paste.
                      </span>
                    )}
                    {amberNcErr && (
                      <span className="text-[11px] text-nostr/80">
                        {connectionDropped(amberNcErr)
                          ? 'Connection dropped — approve in Amber, then tap Sign in with Amber again.'
                          : amberNcErr}
                      </span>
                    )}
                    {/* NIP-55 stays as the fallback: the `offline` Amber build
                        has no nostrconnect handler, and a relay outage should
                        not lock an Android user out. */}
                    <button
                      onClick={onAmber}
                      disabled={amberBusy || amberNcBusy}
                      className="btn-ghost text-[11px] py-1 px-2 self-start disabled:opacity-40"
                    >
                      {amberBusy ? 'Connecting…' : 'Amber without a relay (nostrsigner link)'}
                    </button>
                    {amberBusy && <AmberCompletion onSubmit={submitManualPaste} />}
                    {amberErr && <span className="text-[11px] text-nostr/80">{amberErr}</span>}
                  </div>
                )}
                {ios && (
                  <>
                    <ClaveConnectLink uri={claveUri} returned={claveReturned} busy={claveBusy} sent={claveSent} onTap={onClaveTap} />
                    {claveAuthUrl && (
                      <div className="flex flex-col items-start gap-1 border border-nostr/40 bg-nostr/10 p-2">
                        <span className="text-[11px] text-bone">
                          Clave wants you to approve this connection.
                        </span>
                        <a
                          href={claveAuthUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="btn-bolt text-[11px] py-1 px-3 no-underline"
                        >
                          ◆ Approve in Clave
                        </a>
                      </div>
                    )}
                    {/* A SILENCE MEANS TWO DIFFERENT THINGS AND THE TIMER
                        CANNOT TELL THEM APART — `claveReturned` can.

                        Before a return: the app may be missing, or Safari may
                        have been told once, by a tap on the clave.casa
                        breadcrumb, to stop routing that domain to the app,
                        which no page can detect. Neither reports itself, so
                        both answers are offered rather than guessed between.

                        After one: the app plainly opened and the user came
                        back, so telling them it may not be installed is
                        simply false — and it was the ONLY thing that changed
                        on screen when they returned, because the six-second
                        timer fires around then on iOS, where a backgrounded
                        tab's timers are throttled. The App Store link goes
                        with it: nobody needs to install what they were just
                        standing in. */}
                    {claveSlow && !claveErr && (
                      <div className="flex flex-col items-start gap-1">
                        <span className="text-[11px] text-muted">
                          {claveReturned
                            ? 'Still waiting on Clave. Approve the request if it is showing, or go back and pick Bunker URI, copying the link from Clave.'
                            : 'Still nothing? Clave may not be installed, or this browser may not be handing it the link.'}
                        </span>
                        <ClaveSchemeButton uri={claveUri} label="Open the Clave app directly" onTap={onClaveTap} />
                        {!claveReturned && (
                          <span className="text-[11px] text-muted">
                            Don&apos;t have Clave?{' '}
                            <a
                              href={CLAVE_APP_STORE_URL}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-nostr underline underline-offset-2"
                            >
                              get it on the App Store ↗
                            </a>
                          </span>
                        )}
                      </div>
                    )}
                    {claveErr && (
                      <div className="flex flex-col items-start gap-1">
                        <span className="text-[11px] text-nostr/80">
                          {connectionDropped(claveErr)
                            ? 'No answer yet. Tap Open Clave again above — that re-subscribes and re-sends the request in one go. Or pick Bunker URI from the list and paste the link from Clave, which keeps this page in the foreground the whole time.'
                            : claveErr}
                        </span>
                        {/* Two different failures wear the same face here, and
                            only the user can tell them apart: an ack this page
                            was asleep for, or a request Clave never showed
                            them. Re-tapping the button above covers both — it
                            re-subscribes and asks Clave again in one gesture.
                            The scheme escape belongs here too: if Safari has
                            been told to open clave.casa as a web page, the
                            button above navigates this tab away and the user
                            lands back on THIS error, so tapping it again would
                            only repeat that. This is the way out of the loop.

                            THE COPY NAMES THE BUNKER URI ROW because this box
                            no longer carries its own paste fallback. Clave's own
                            docs call a pasted `bunker://` the reliable
                            same-device iOS path, so it must stay one sentence
                            away — but a duplicate of that screen inside this box
                            is not how you keep it reachable. */}
                        <ClaveSchemeButton uri={claveUri} label="Nothing opened? Open the Clave app directly" onTap={onClaveTap} />
                      </div>
                    )}

                  </>
                )}

                {/* The rest drill down, and their pairing is prepared on the way
                    IN rather than here. Preparing on open was tried on desktop
                    and reverted: it put a QR and a ~400-character URI on screen
                    before the user had chosen anything, and opened two relay
                    sockets for someone who may only have come to paste a
                    `bunker://`. A method nobody has picked should not hold a
                    socket. */}
                {/* SIDECAR REPLACES "NOSTR CONNECT" IN THIS LIST, and dropping
                    that one is a correction rather than a swap: Nostr Connect is
                    NIP-46 — the protocol every other row here speaks — not a
                    browser extension anyone can install, so naming it beside
                    Alby sent a desktop user looking for a product that does not
                    exist. Sidecar (sidecar.top) is a real NIP-07 signer: keys
                    encrypted behind a PIN in the browser's side panel. The row
                    now names three things a person can actually have. */}
                {desktop && (
                  <MethodRow
                    icon={<MethodTile tone="bg-bone text-ink"><PuzzleIcon className="w-3.5 h-3.5" /></MethodTile>}
                    title="Browser Extension"
                    subtitle={hasExt
                      ? <>Alby, nos2x, <SignerLink name="Sidecar" /> — the fastest way in.</>
                      : <>No extension detected. Install Alby, nos2x or <SignerLink name="Sidecar" />, or use a signer below.</>}
                    onClick={onExtension}
                    disabled={!hasExt || extBusy}
                  />
                )}
                {/* PHONES ONLY. A desktop user pairs Primal by scanning, which
                    the QR row below already is — a launch link there would open
                    nothing, because the app is on the other device. */}
                {!desktop && (
                  <MethodRow
                    icon={<AppMark src="/primal-logo.png" />}
                    title="Primal"
                    subtitle="Use the Primal app on this phone."
                    onClick={() => goto('primal')}
                  />
                )}
                <MethodRow
                  icon={<MethodTile tone="bg-bone text-ink"><QrIcon className="w-3.5 h-3.5" /></MethodTile>}
                  title="Show a QR code"
                  subtitle={desktop
                    ? <>Pair by scanning with Primal, <SignerLink name="Clave" />, nsec.app or <SignerLink name="Amber" /> on your phone.</>
                    : 'For a signer on ANOTHER device to scan.'}
                  onClick={() => goto('qr')}
                />
                <MethodRow
                  icon={<MethodTile tone="bg-nostr text-ink"><KeyIcon className="w-3.5 h-3.5" /></MethodTile>}
                  title="Bunker URI"
                  subtitle={<>{canScan ? 'Paste or scan' : 'Paste'} a bunker:// URI from <SignerLink name="Clave" />, nsec.app or <SignerLink name="Amber" /> in server mode.</>}
                  onClick={() => goto('bunker')}
                />
                {nativeIos && (
                  <MethodRow
                    icon={<MethodTile tone="bg-bolt text-on-bolt"><KeyIcon className="w-3.5 h-3.5" /></MethodTile>}
                    title="Paste your nsec"
                    subtitle="Sign in with your private key. It stays on this phone, and signing needs no other app."
                    onClick={() => goto('nsec')}
                  />
                )}
                {/* A phone with an extension is rare enough that it earns a row
                    only when one is actually there — an always-visible disabled
                    row is noise on the platform with the least room for it. */}
                {!desktop && hasExt && (
                  <MethodRow
                    icon={<MethodTile tone="bg-bone text-ink"><PuzzleIcon className="w-3.5 h-3.5" /></MethodTile>}
                    title="Browser Extension"
                    subtitle="Sign in with the NIP-07 extension in this browser."
                    onClick={onExtension}
                    disabled={extBusy}
                  />
                )}
                {extErr && <span className="text-[11px] text-nostr/80">{extErr}</span>}

                {/* LAST, AND UNDER A RULE, because it is not a fourth signer.
                    Every row above it says "I already have a key"; this one
                    MINTS one for somebody who has none, which is exactly why
                    <AuthControl>'s dropdown may list it as a peer of "Sign in
                    with Nostr" without being a second door into the same room.
                    The same argument one level down puts it below the rule
                    rather than among them.

                    IT WAS NOT REACHABLE FROM HERE AT ALL, and that is the bug
                    this fixes. <AuthControl> renders in <AppHeader>, which is
                    four routes — so on /live/<npub> the fullscreen player's own
                    Sign in button and the live chat's "sign in to join the
                    chat" both opened this modal with the default intent, and a
                    listener with no key was offered three ways to use the key
                    they do not have. Reported from a live show.

                    `startGoogleSignIn()` RUNS FIRST AND SYNCHRONOUSLY. This
                    click is the only moment the browser will let the consent
                    popup open; <GoogleAuthPanel> mounts in a later task and
                    picks the parked request up from there, and cannot start one
                    of its own. A `false` return is not a failure — it means the
                    script has not landed, and the panel falls back to its own
                    `needsTap` stage and asks for one more tap. That is what the
                    preload effect above is for.

                    THE SUBTITLE IS <AuthControl>'s, WORD FOR WORD, for the same
                    reason the panel's own header paragraph is: a wallet
                    promised in one place and unmentioned in the other reads as
                    a promise withdrawn. Change one, change all three. */}
                {googleConfigured && (
                  <div className="border-t border-bone/15 pt-2 sm:pt-3">
                    <MethodRow
                      icon={
                        <MethodTile tone="bg-bolt text-on-bolt">
                          <span className="text-[11px] leading-none">◉</span>
                        </MethodTile>
                      }
                      title="Continue with Google"
                      subtitle="New here? Creates an account and wallet for you"
                      onClick={() => { startGoogleSignIn(); goto('google'); }}
                    />
                  </div>
                )}
              </>
            )}

            {view === 'qr' && (
              <>
                <DetailHeader title="Show a QR code" onBack={() => goto('menu')} />
                {/* IT STAYS SIGNER-NEUTRAL, and that is the half of the earlier
                    experiment worth keeping. Heading this "Scan with Clave" was
                    tried for one commit and named one signer on the one platform
                    where the code genuinely is neutral: a phone can be asked
                    which app it has, a desktop browser cannot, and Primal,
                    nsec.app and Amber pair from this same code.

                    The OTHER half — preparing it before the user had chosen —
                    was the part that was wrong, and it is fixed by the choice
                    rather than by a button. Reaching this screen IS the choice,
                    so the code is generated on the way in; asking for a
                    *Generate* press after "Show a QR code" is the second tap
                    that "Option 1" used to charge for the first. */}
                <div className="border border-bone/15 p-3 flex flex-col gap-2">
                  <p className="text-[11px] text-muted">
                    Scan this with your signer app — Primal, Clave, nsec.app or
                    Amber — or copy the link and paste it there.
                  </p>
                  {!genUri && (
                    <button
                      onClick={onGenerate}
                      disabled={genBusy}
                      className="btn-bolt self-start disabled:opacity-40"
                    >
                      {genBusy ? 'Generating…' : 'Generate QR Code'}
                    </button>
                  )}
                  {genUri && (
                    <>
                      {/* 248 rather than 200. It is the one thing on this screen
                          the user has to point a camera at, and it has room now
                          that the URI is not eleven lines underneath it. Bounded
                          by the card rather than the viewport — the modal caps at
                          max-w-md and this sits inside two levels of padding, so
                          it still clears 390px. */}
                      <div className="self-stretch flex justify-center bg-bone p-3">
                        <QRCodeSVG
                          value={genUri}
                          size={248}
                          level="M"
                          fgColor="#0a0a08"
                          bgColor="#f5f1e8"
                        />
                      </div>
                      {showUri && (
                        <code className="block w-full bg-ink/40 p-2 text-[11px] leading-snug break-all select-all">
                          {genUri}
                        </code>
                      )}
                      <div className="flex flex-wrap items-center gap-2">
                        <button onClick={copyGenUri} className="btn-ghost text-[11px] py-1 px-2">
                          {copied ? 'Copied' : 'Copy link'}
                        </button>
                        <button
                          onClick={() => setShowUri((v) => !v)}
                          className="btn-ghost text-[11px] py-1 px-2"
                        >
                          {showUri ? 'Hide link' : 'Show link'}
                        </button>
                        {!genBusy && genErr && (
                          <button onClick={onGenerate} className="btn-bolt text-[11px] py-1 px-2">
                            Try again
                          </button>
                        )}
                        <span className="text-[11px] text-muted">
                          {genBusy ? 'Waiting for signer…' : ''}
                        </span>
                      </div>
                    </>
                  )}
                  {genAuthUrl && (
                    <div className="flex flex-col items-start gap-1 mt-1 border border-nostr/40 bg-nostr/10 p-2">
                      <span className="text-[11px] text-bone">
                        Your signer wants you to approve this connection.
                      </span>
                      <a
                        href={genAuthUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="btn-bolt text-[11px] py-1 px-3 no-underline"
                      >
                        ◆ Approve in signer
                      </a>
                      <span className="text-[11px] text-muted">
                        Keep this open while you approve.
                      </span>
                    </div>
                  )}
                  {genErr && (
                    <span className="text-[11px] text-nostr/80">
                      {connectionDropped(genErr)
                        ? 'Connection dropped — approve in your signer then tap Try again.'
                        : genErr}
                    </span>
                  )}
                </div>
              </>
            )}

            {view === 'primal' && (
              <>
                <DetailHeader title="Sign in with Primal" onBack={() => goto('menu')} />
                <div className="border border-bone/15 p-3 flex flex-col gap-2">
                  <button
                    onClick={() => onPrimalConnect()}
                    disabled={!primalUri}
                    className="btn-bolt w-full disabled:opacity-40"
                  >
                    {!primalUri
                      ? 'Preparing connection…'
                      : primalSent ? 'Open Primal again' : 'Open Primal'}
                  </button>
                  {/* Same three states the Clave row reports, for the same
                      reason: a screen that says the same thing before and after
                      the trip leaves the user unable to tell a finished
                      handshake from a stalled one. There is no `returned` flag
                      here because there is no equivalent of Clave's silent
                      Universal-Link failure to disambiguate — a custom scheme
                      that nothing claims is the ONE case, and the copy below
                      covers it. */}
                  <span className="text-[11px] text-muted">
                    {primalSent
                      ? 'Approve the connection in Primal, then come back here — this page finishes on its own. Nothing to paste.'
                      : 'Your keys stay in Primal. Tapping this opens the app with the connection request already in it.'}
                  </span>
                  {primalErr && (
                    <div className="flex flex-col items-start gap-1">
                      <span className="text-[11px] text-nostr/80">
                        {connectionDropped(primalErr)
                          ? 'No answer yet. Tap Open Primal again — that re-subscribes and re-sends the request in one go.'
                          : primalErr}
                      </span>
                      {android && (
                        <span className="text-[11px] text-muted">
                          Don&apos;t have Primal?{' '}
                          <a
                            href={PRIMAL_PLAY_URL}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-nostr underline underline-offset-2"
                          >
                            get it on Google Play ↗
                          </a>
                        </span>
                      )}
                    </div>
                  )}
                </div>
              </>
            )}

            {view === 'bunker' && (
              <>
                <DetailHeader title={canScan ? 'Paste or scan a bunker URI' : 'Paste a bunker URI'} onBack={() => goto('menu')} />
                {/* Paste a bunker:// URI the signer generated. */}
                <div className={`border border-bone/15 p-3 flex-col gap-2 ${scanning ? 'hidden' : 'flex'}`}>
                  <p className="text-[11px] text-muted">
                    Paste a <code className="text-[11px]">bunker://</code> URI (or{' '}
                    <code className="text-[11px]">name@example.com</code>) from your
                    signer app — e.g. Clave on iOS, nsec.app, or Amber in server
                    mode.
                  </p>
                  {/* A phone has a third button, so the field takes its own line there. */}
                  <div className={`flex gap-2 ${canScan ? 'flex-wrap' : ''}`}>
                    <input
                      value={pasteValue}
                      onChange={(e) => {
                        // Another link is another account: an approval of the old one must not
                        // sign in while the field shows the new one.
                        leavePaste();
                        setPasteValue(e.target.value);
                      }}
                      placeholder="bunker://…"
                      aria-label="bunker:// URI"
                      autoCapitalize="off"
                      autoCorrect="off"
                      spellCheck={false}
                      className={`input text-[11px] break-all ${canScan ? 'basis-full' : 'flex-1'}`}
                    />
                    {/* One tap instead of six. This lived in the iOS Clave box
                        as "2. Paste from Clave", beside its own "1. Open
                        Clave" — a second copy of this very section, for one
                        signer. The convenience was real and the duplication
                        was not worth it, so it moved here where nsec.app and
                        Amber-in-server-mode get it too. It must be a real
                        click: `readText()` needs transient activation, and
                        iOS renders its own Paste confirmation on top. */}
                    <button
                      onClick={onPasteFromClipboard}
                      disabled={pasteBusy}
                      className={`btn-ghost text-[11px] py-1 px-3 disabled:opacity-40 ${canScan ? 'flex-1 min-h-11' : ''}`}
                    >
                      Paste
                    </button>
                    {canScan && (
                      <button
                        onClick={() => switchCamera(true)}
                        disabled={pasteBusy}
                        aria-label="Scan a bunker:// QR code with the camera"
                        className="btn-ghost text-[11px] py-1 px-3 disabled:opacity-40 flex-1 min-h-11"
                      >
                        Scan
                      </button>
                    )}
                    <button
                      onClick={() => void onPasteSubmit()}
                      disabled={pasteBusy || !pasteValue.trim()}
                      className={`btn-bolt text-[11px] py-1 px-3 disabled:opacity-40 ${canScan ? 'flex-1 min-h-11' : ''}`}
                    >
                      {pasteBusy ? 'Connecting…' : 'Connect'}
                    </button>
                  </div>
                  {clipErr && (
                    <span className="text-[11px] text-nostr/80">{clipErr}</span>
                  )}
                  {pasteBusy && (
                    <span className="text-[11px] text-muted">
                      Approve in your signer if prompted, then come back here.
                    </span>
                  )}
                  {pasteAuthUrl && (
                    <div className="flex flex-col items-start gap-1 mt-1 border border-nostr/40 bg-nostr/10 p-2">
                      <span className="text-[11px] text-bone">
                        Your signer wants you to approve this connection.
                      </span>
                      <a
                        href={pasteAuthUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="btn-bolt text-[11px] py-1 px-3 no-underline"
                      >
                        ◆ Approve in signer
                      </a>
                      <span className="text-[11px] text-muted">
                        Approve in your signer, then come back here. Keep this
                        open — closing it cancels the connection.
                      </span>
                    </div>
                  )}
                  {pasteErr && (
                    <div className="flex flex-col items-start gap-1">
                      <span className="text-[11px] text-nostr/80">
                        {connectionDropped(pasteErr)
                          ? 'Connection dropped — tap Connect again, then approve in your signer once more.'
                          : pasteErr}
                      </span>
                    </div>
                  )}
                </div>
                {canScan && <BunkerScanner open={scanning} busy={pasteBusy} onOpenChange={switchCamera} onLink={connectLink} />}
              </>
            )}

            {view === 'nsec' && (
              <>
                <DetailHeader title="Paste your nsec" onBack={() => goto('menu')} />
                <form
                  className="border border-bone/15 p-3 flex flex-col gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!nsecBusy && nsecValue.trim()) void onNsecSubmit();
                  }}
                >
                  <p className="text-[11px] text-muted">
                    Paste the private key that starts with{' '}
                    <code className="text-[11px]">nsec1</code>. This app keeps it on this
                    phone, encrypted, and never sends it anywhere.
                  </p>
                  {/* #877: encrypted at rest stops a storage scrape (no plain
                      copy to pick up), not a script running in the app, a
                      dumped profile or a device backup
                      (lib/nostr/local-key-store.ts). Only the iOS app shows
                      this view, so it names Clave. */}
                  <p className="text-[11px] text-muted">
                    For a larger balance, <SignerLink name="Clave" /> is safer: it keeps
                    your key out of this app.
                  </p>
                  <p className="text-[11px] text-bolt/90">
                    Anyone who has this key is you, and a key cannot be changed. Keep a
                    copy somewhere safe: signing out erases it from this phone.
                  </p>
                  <div className="flex gap-2">
                    <input
                      type="password"
                      value={nsecValue}
                      onChange={(e) => setNsecValue(e.target.value)}
                      placeholder="nsec1…"
                      aria-label="nsec"
                      autoComplete="off"
                      autoCapitalize="off"
                      autoCorrect="off"
                      spellCheck={false}
                      className="input flex-1 text-[11px]"
                    />
                    <button
                      type="submit"
                      disabled={nsecBusy || !nsecValue.trim()}
                      className="btn-bolt text-[11px] py-1 px-3 disabled:opacity-40"
                    >
                      {nsecBusy ? 'Signing in…' : 'Sign in'}
                    </button>
                  </div>
                  {nsecErr && <span className="text-[11px] text-nostr/80">{nsecErr}</span>}
                </form>
              </>
            )}
          </div>
        )}

      <div className="p-3 sm:p-4 border-t border-bone/15 flex justify-end">
        <button onClick={handleClose} className="btn-ghost">
          Cancel
        </button>
      </div>
    </ModalShell>
  );
}
