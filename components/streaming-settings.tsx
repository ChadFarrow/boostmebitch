'use client';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { Podcast } from '@/lib/types';
import { IS_ALPHA } from '@/lib/beta';
import { BRAND } from '@/lib/brand';
import { STREAM_RECEIPTS_OFFERED, storage, subscribeStreamName, subscribeStreamNostr, subscribeStreamRate, type StreamedEntry, type StreamMode } from '@/lib/storage';
import { timeAgo } from '@/lib/format';
import {
  streamShowKey,
  streamingStatus,
  subscribeStreaming,
  type StreamingStatus,
} from '@/lib/v4v/streaming';
import { STREAM_AMOUNT_MAX_SATS, STREAM_AMOUNT_MIN_SATS, STREAM_RATE_MAX_PER_MIN, streamedNostr, type StreamName } from '@/lib/v4v/stream-ledger';
import { canSignUnattended } from '@/lib/nostr/signer';
import { parseRateDraft, streamUsdLabel } from '@/lib/stream-cost';
import { useBtcUsd } from '@/lib/btc-usd-client';
import { useApp } from '@/lib/store';
import { ModalShell } from './modal-shell';
import { MenuRowFrame, OnOffBox, RowChevron } from './menu-row';
import { ChoiceRow, UnderRow } from './settings/parts';
import { AmountSyncs, DEVICE_ONLY, DeviceOnly } from './nostr-auth/site-settings';

/**
 * On/off switch.
 *
 * Local to this file rather than exported: there is exactly one consumer, and
 * the repo's rule (see the <FavHeart> note in CLAUDE.md) is to extract at two
 * surfaces, not one. Nothing reusable exists to lean on — <VideoToggle> is a
 * bespoke segmented control, <ThemeToggle> is an icon button, and the pickers
 * are pill rows — so a small bespoke switch is both necessary and consistent.
 * Tokens only, no new colors, no new globals.css class for a single use.
 *
 * **`min-h-[44px]` is the tap target, not decoration — don't collapse it back
 * to the pill's own height.** The switch graphic is 20px tall, and a 20px
 * target is under half Apple's 44pt minimum: a mouse hits it every time and a
 * thumb does not, so the control read as completely dead on a phone while
 * working perfectly on a desktop. Reported exactly that way, from both
 * surfaces at once, which is the tell that it's the shared control and not
 * either screen. The padding grows the hit area without touching the graphic;
 * it deliberately does NOT use a negative margin to claw the space back,
 * because the reclaimed strip would sit over the "Follow my default instead"
 * button directly below and start stealing ITS taps.
 */
/**
 * The colour of a switch that is ON: `bolt` (yellow) on a Lightning screen,
 * `nostr` (magenta) on a Nostr one (Chad, 2026-12-06: "anything that has to do
 * with lightning settings being yellow. And the settings for your noster stuff
 * being red"). Whole class names, so Tailwind finds each one.
 */
type SwitchTone = 'bolt' | 'nostr';
const TONE_ON: Record<SwitchTone, { track: string; knob: string; text: string }> = {
  bolt: { track: 'border-bolt bg-bolt/20', knob: 'bg-bolt', text: 'text-bolt' },
  nostr: { track: 'border-nostr bg-nostr/20', knob: 'bg-nostr', text: 'text-nostr' },
};

function StreamSwitch({
  on,
  onChange,
  dimmed = false,
  label = 'Streaming payments',
  tone = 'bolt',
  data,
}: {
  on: boolean;
  onChange: (v: boolean) => void;
  /** Rendering an inherited value rather than this scope's own opinion. */
  dimmed?: boolean;
  /** The accessible name: WHAT this switch switches. */
  label?: string;
  tone?: SwitchTone;
  /** Extra `data-*` attributes tests select by. */
  data?: Record<`data-${string}`, string>;
}) {
  const t = TONE_ON[tone];
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      // Without a name the switch's accessible name was its own visible text:
      // "On, switch, on". This says WHAT is switched; `aria-checked` says how.
      // Each switch names itself: the two receipts switches said "Streaming
      // payments" too until 2026-12-06.
      aria-label={label}
      onClick={() => onChange(!on)}
      {...data}
      className={`inline-flex items-center gap-2 min-h-[44px] py-2 ${dimmed ? 'opacity-60' : ''}`}
    >
      <span
        data-switch-track
        className={`relative w-9 h-5 rounded-full border transition-colors ${
          on ? t.track : 'border-bone/40 bg-bone/5'
        }`}
      >
        <span
          className={`absolute top-1/2 -translate-y-1/2 w-3 h-3 rounded-full transition-all ${
            on ? `left-[18px] ${t.knob}` : 'left-[3px] bg-muted'
          }`}
        />
      </span>
      <span
        className={`text-xs font-mono uppercase tracking-wider ${on ? t.text : 'text-muted'}`}
      >
        {on ? 'On' : 'Off'}
      </span>
    </button>
  );
}

/**
 * The amount and its unit, as one control. Commits on blur and Enter; never
 * touches the switch.
 *
 * The unit is a picker where the static "sats / min" text used to be, rather
 * than a second toggle beside the on/off switch. An amount and its unit read as
 * one setting; two switches read as two settings that might disagree — and this
 * panel already carries an on/off switch plus, at show scope, a "use default"
 * escape.
 *
 * The two numbers are stored SEPARATELY (`bmb:stream_rate`, `bmb:stream_amount`)
 * and this component is handed whichever is in force, so switching the unit
 * never destroys the other one — the same discipline that keeps the on/off
 * switch from wiping the rate. The ceiling follows the unit too, since a
 * per-track amount is bounded differently from a per-minute rate.
 *
 * **The 16px font floor on mobile is required, not a style choice.** iOS Safari
 * zooms the whole viewport when an input smaller than 16px takes focus, and
 * this app sets no `maximumScale` (deliberately — that would kill pinch-zoom
 * for everyone). At `text-xs` the page lurched on every tap of this field and
 * scrolled the switch out of view mid-edit, which reads as the control
 * fighting you. Desktop keeps the compact size from `sm:` up. **The `<select>`
 * carries the same floor for the same reason.**
 */
function RateField({
  draft,
  mode,
  onDraft,
  onCommit,
  onModeChange,
  dimmed = false,
  disabled = false,
}: {
  draft: string;
  mode: StreamMode;
  onDraft: (text: string) => void;
  onCommit: () => void;
  onModeChange: (m: StreamMode) => void;
  dimmed?: boolean;
  disabled?: boolean;
}) {
  // The typed text lives in <StreamRate>, not here: the line under the control
  // and the dollar figure read it as you type. Held here, they read the STORED
  // number until blur, so the field said 25 over "Streams 10 sats/min" (Chad's
  // beta screenshot, 2026-12-16).
  return (
    <span className={`inline-flex flex-wrap items-center gap-1.5 ${dimmed ? 'opacity-60' : ''}`}>
      <input
        type="text"
        inputMode="numeric"
        pattern="[0-9]*"
        aria-label={mode === 'track' ? 'Sats per track' : 'Sats per minute'}
        className="input !py-1 !px-2 !w-20 sm:!w-16 min-h-[44px] sm:min-h-0 text-[16px] sm:text-xs text-right tabular-nums"
        value={draft}
        disabled={disabled}
        onChange={(e) => onDraft(e.target.value.replace(/\D/g, ''))}
        onBlur={onCommit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
        }}
      />
      <span className="text-[11px] text-muted">sats /</span>
      <select
        aria-label="Streaming unit"
        className="input !py-1 !pl-2 !pr-6 !w-auto min-h-[44px] sm:min-h-0 text-[16px] sm:text-xs"
        value={mode}
        disabled={disabled}
        onChange={(e) => onModeChange(e.target.value as StreamMode)}
      >
        <option value="rate">minute</option>
        <option value="track">track</option>
      </select>
    </span>
  );
}

/** Everything the sentence under the control depends on. */
interface StreamRateView {
  /** Show scope (an override) rather than the global default. */
  perShow: boolean;
  /** Show scope with no opinion of its own — inheriting the global setting. */
  following: boolean;
  on: boolean;
  mode: StreamMode;
  rate: number;
  amount: number;
  globalOn: boolean;
  globalRate: number;
  /** Shows with an explicit per-show ON override. Global scope only. */
  showsOn: number;
}

/**
 * The sentence under the switch.
 *
 * A pure function rather than an IIFE inside the component, because every branch
 * here is a PROMISE ABOUT SPENDING and the rules it encodes are the subtle ones
 * in `lib/storage.ts` — the tri-state, and the fact that a per-show override
 * outranks the global switch. Pulling it out means the copy rules can be read
 * without reading JSX, and exercised directly if they keep growing.
 *
 * Two of these strings exist because the earlier wording was wrong in the
 * expensive direction; see the notes on each.
 */
function streamRateDescription(v: StreamRateView): string {
  // Per-track pays when the payment TARGET changes, so a show that never
  // switches target has nothing to trigger on and streams nothing at all.
  // Saying so is the same obligation the global switch carries: a settings
  // screen must never let a user believe money is moving when it isn't.
  const trackCaveat =
    ' Only pays on shows that switch payment target (live V4V shows, music albums) — an ordinary podcast streams nothing in this mode.';

  if (v.following) {
    if (!v.globalOn) return 'Follows your default: streaming off.';
    return v.mode === 'track'
      ? `Follows your default: ${v.amount.toLocaleString()} sats per target change, after 30 seconds.${trackCaveat}`
      : `Follows your default: ${v.globalRate.toLocaleString()} sats/min.`;
  }
  if (v.perShow && !v.on) {
    // The ONLY place the "explicitly off outranks the global rate" rule becomes
    // legible to a human. It has to be here. (Coloured too — see `pinnedOff`.)
    return 'Never streams this show, even if your default is on.';
  }
  if (!v.on) {
    // A per-show override outranks this switch, so "nothing is sent" is a
    // promise the global control is not able to keep. Saying it anyway while a
    // show streams in the mini-bar is the worst kind of wrong: the one screen
    // the user checks to find out whether they're spending money tells them
    // they aren't.
    if (v.showsOn > 0) {
      return v.showsOn === 1
        ? 'Off by default — but 1 show you turned on individually still streams.'
        : `Off by default — but ${v.showsOn} shows you turned on individually still stream.`;
    }
    return 'Off — nothing is sent while you listen. Boosts are unaffected.';
  }
  if (v.mode === 'track') {
    // "each track" was wrong, and wrong in the expensive direction: what
    // triggers a payment is the payment TARGET changing, and on a live show the
    // host's segments between songs are targets of their own, so an interstitial
    // earns the full amount exactly like a song. A line implying otherwise
    // understates the hourly cost.
    const per = `${v.amount.toLocaleString()} sats each time the paid target changes, once it has run 30 seconds`;
    return v.perShow
      ? `Sends ${per} on this show, overriding your default.${trackCaveat}`
      : `Sends ${per} — every track, plus any host segment between them on a live show. Length doesn't matter beyond that: a two-minute song and a six-minute one earn the same, and anything the host flicks past earns nothing.${trackCaveat}`;
  }
  if (v.perShow) {
    return `Streams ${v.rate.toLocaleString()} sats/min for this show, overriding your default.`;
  }
  return `Pays the value split while you listen — batched about every 10 minutes. ~${(
    v.rate * 60
  ).toLocaleString()} sats/hour.`;
}

export type ReceiptsWithheld = 'none' | 'signed-out' | 'no-signer' | 'anonymous' | 'not-posting' | 'stream-anonymous' | 'stream-kept-off';

/**
 * Why a receipt would NOT publish now, or `'none'`. Mirrors
 * `streamingMayPublish()` + the identity and signer gates in
 * `maybePublishReceipt`, in the order those refusals actually run. Keep the
 * two in step: a state this misses is a switch that reads ON while nothing is
 * published, which is the failure this repo keeps re-learning. One test for
 * every surface that says whether receipts publish — `<StreamReceipts>`' notice
 * and any row value that names them — so a row cannot say
 * "receipts on" over a screen that says nothing is published.
 */
export function receiptsWithheld(identity: unknown): ReceiptsWithheld {
  if (!identity) return 'signed-out';
  if (!canSignUnattended()) return 'no-signer';
  if (!storage.shareNostr.get()) return 'not-posting';
  if (storage.shareNostrAs.get() === 'site') return 'anonymous';
  if (storage.streamName.get() === 'anonymous') return 'stream-anonymous';
  if (storage.streamNostr.get() === false) return 'stream-kept-off';
  return 'none';
}

/**
 * Opt in to publishing a kind:3369 value-playback receipt for each streaming
 * settle.
 *
 * GLOBAL only — deliberately not offered per show. It is a disclosure decision
 * about the listener, and a per-show version would present as a choice about
 * one podcast while the thing being decided is whether this device publishes a
 * listening log at all.
 *
 * The copy names the DISCLOSURE, not the mechanism. "Share streaming payments
 * to Nostr" is true and understates it by a wide margin: what goes out is a
 * public, timestamped record of what was played, when, and for how much, one
 * event per settle, permanently.
 *
 * Two states withhold silently, and both are spelled out on screen rather than
 * left to be discovered. A signer that cannot be asked unattended (Amber,
 * bunker) publishes nothing at all, and "Anonymous", in the boost share picker
 * or in `<StreamNameChoice>`, publishes nothing either — the event is signed, so the signature is the
 * pubkey and there is no quieter version to send. A switch that reads ON while
 * nothing is ever published is the failure this repo keeps re-learning: a
 * silent correct decision is indistinguishable from a broken one.
 *
 * **One control, two groups of the settings page**: Wallet and payments, which
 * a signed-out person has too, and Nostr, beside the boost share choice it
 * depends on ("Don't post" and "Anonymous" there both withhold every receipt).
 * Both read and write the same two keys, and the two are never on screen at
 * once. The Nostr group passes `recheck`, its share choice: the choice changes
 * on the SAME screen there, so the notices re-read on each change, not only on
 * a new identity. The streaming
 * choice (`<StreamNameChoice>`) tells them itself (`subscribeStreamName`).
 *
 * **The words** were rewritten on 2026-12-06 after Chad, who added the
 * feature, read it back and "it was hard to tell what that is": the title
 * says what goes out and to whom ("Public record of my streaming payments"),
 * the text says when it applies (only while streaming sats is on), what one
 * event holds, and what they add up to. Same facts as before
 * (`docs/value-playback.md`). The totals text keeps the reverse lookup ("one
 * lookup also lists everyone who streamed to that show"): it is why totals
 * are their own switch (`storage.streamSummaries`), and the security review
 * of #827 caught a first draft that dropped it. `tone` follows the screen:
 * yellow on Wallet and payments, magenta on Nostr.
 */
export const RECEIPTS_TITLE = 'Public record of my streaming payments';
export const TOTALS_TITLE = 'Also publish a total per show or album';

type StreamReceiptsProps = { recheck?: string; tone?: SwitchTone };

/**
 * The receipts switches, or nothing while they are PARKED
 * (`STREAM_RECEIPTS_OFFERED` in `lib/storage.ts`, Chad 2026-12-06). The gate is
 * here, not in each host, so the two groups of the settings page
 * cannot disagree, and it is a wrapper because the switches hold state:
 * a return before their hooks would break the rules of hooks.
 */
export function StreamReceipts(props: StreamReceiptsProps) {
  return STREAM_RECEIPTS_OFFERED ? <StreamReceiptsSwitches {...props} /> : null;
}

function StreamReceiptsSwitches({ recheck, tone = 'bolt' }: StreamReceiptsProps) {
  const [on, setOn] = useState(() => storage.streamReceipts.get());
  const [totals, setTotals] = useState(() => storage.streamSummaries.get());
  const [landed, setLanded] = useState(true);
  // Read after mount: these depend on browser state the server render has no
  // view of, so deriving them during render is a hydration mismatch.
  //
  // **Re-read on identity, on the wallet opening and on each share choice,
  // never once on mount.** In <WalletModal>, which stays mounted across a
  // sign-in and across a trip to the boost share picker, and in the account
  // menu, where the share choice sits on the same screen as this switch, a
  // mount-only effect leaves the notices describing a state the user has
  // already left — in both directions. Saying "receipts will publish" when they
  // will not, and showing the Anonymous warning after the user turned it off,
  // are the same failure: a confident wrong statement about whether a
  // permanent public event is being written.
  const identity = useApp((st) => st.identity);
  const walletOpen = useApp((st) => st.walletOpen);
  const [withheld, setWithheld] = useState<ReceiptsWithheld>('none');
  useEffect(() => {
    const read = () => setWithheld(receiptsWithheld(identity));
    read();
    const offs = [subscribeStreamName(read), subscribeStreamNostr(read)];
    return () => offs.forEach((off) => off());
  }, [identity, walletOpen, recheck]);

  function change(v: boolean) {
    setOn(v);
    // A control with no local state renders whatever reads back, so a write
    // that never reached disk would freeze the switch with no error anywhere.
    setLanded(storage.streamReceipts.set(v));
  }

  function changeTotals(v: boolean) {
    setTotals(v);
    setLanded(storage.streamSummaries.set(v));
  }

  return (
    <div className="mt-4 pt-3 border-t border-line">
      {/* The title ABOVE its switch, as "Streaming sats" sits above the
          streaming switch: beside it, the longer title wrapped under the
          switch and read as a second, loose line (2026-12-06). */}
      <div className="text-[11px] uppercase tracking-widest text-muted">{RECEIPTS_TITLE}</div>
      <StreamSwitch on={on} onChange={change} label={RECEIPTS_TITLE} tone={tone} data={{ 'data-receipts-switch': '' }} />
      <p className="text-[11px] text-muted mt-1">
        While streaming sats is on, each payment posts a small Nostr event: the
        show or song, the sats and the time. Nostr apps do not show it in a
        feed, but it is public and permanent. Together the events are a public
        list of what you listen to.
      </p>
      {on && (
        <div className="mt-3 pl-3 border-l border-line">
          <div className="text-[11px] uppercase tracking-widest text-muted">{TOTALS_TITLE}</div>
          <StreamSwitch on={totals} onChange={changeTotals} label={TOTALS_TITLE} tone={tone} data={{ 'data-totals-switch': '' }} />
          <p className="text-[11px] text-muted mt-1">
            Anyone can see in one look how much you streamed to a show or album.
            One lookup also lists everyone who streamed to that show. A total
            can only go up, never down.
          </p>
        </div>
      )}
      {on && withheld === 'signed-out' && (
        <p className="text-[11px] text-nostr mt-2">
          Nothing is published while you are signed out. A receipt is a signed
          Nostr event, so it needs a key. Sign in to publish these.
        </p>
      )}
      {on && withheld === 'no-signer' && (
        <p className="text-[11px] text-nostr mt-2">
          Nothing is published with your current sign-in. Amber and remote
          signers ask for approval on every signature, which a payment on a timer
          cannot do. A browser extension or a key stored here can.
        </p>
      )}
      {on && withheld === 'not-posting' && (
        <p className="text-[11px] text-nostr mt-2">
          Nothing is published while boosts are set to “Don’t post”. That choice
          covers these receipts too. Set boosts back to your own feed to publish
          them.
        </p>
      )}
      {on && withheld === 'anonymous' && (
        <p className="text-[11px] text-nostr mt-2">
          Nothing is published while boosts are set to Anonymous. The receipt is
          signed by your key, so there is no anonymous version of it to send.
        </p>
      )}
      {on && withheld === 'stream-anonymous' && (
        <p className="text-[11px] text-nostr mt-2">
          Nothing is published while streamed payments are set to Anonymous. The
          receipt is signed by your key, so there is no anonymous version of it
          to send. To change it, open Settings, Wallet and payments: “Name on
          streamed payments”.
        </p>
      )}
      {on && withheld === 'stream-kept-off' && (
        <p className="text-[11px] text-nostr mt-2">
          Nothing is published while “{STREAM_NOSTR_TITLE}” is set to “Keep off Nostr”.
        </p>
      )}
      {!landed && (
        <p className="text-[11px] text-bolt/80 mt-2">
          Storage is restricted or full — this setting works now but won&apos;t
          survive a reload.
        </p>
      )}
    </div>
  );
}

/**
 * Do streamed payments carry the listener's name and Nostr key, or neither? Until 2026-12-24
 * the boost share choice decided it, with no word about it on this screen (Chad, 2026-12-23).
 *
 * The words are about the PAYMENT, never a Nostr post: who streams posts nothing. They say
 * what the engine does (`runSettle`), so they move together: a line here that promises more
 * than the payment does is a leak that nobody sees.
 *
 * One choice for every show, so the per-show dialog shows the same one and says so.
 */
function StreamNameChoice({ page = false }: { page?: boolean }) {
  const [name, setName] = useState(() => storage.streamName.get());
  const [ephemeral, setEphemeral] = useState(() => storage.streamName.isEphemeral());
  const signedIn = useApp((st) => !!st.identity);
  useEffect(() => subscribeStreamName(() => {
    setName(storage.streamName.get());
    setEphemeral(storage.streamName.isEphemeral());
  }), []);

  const options: { value: StreamName; label: string }[] = [
    { value: 'name', label: 'My name' },
    { value: 'anonymous', label: 'Anonymous' },
  ];
  const typed = storage.senderName.get(null)?.trim();
  const says = name === 'anonymous'
    ? `Each payment says “${BRAND.senderName}”: no name, no Nostr key.`
    : signedIn
      ? 'Each payment shows your name and Nostr key. If part of it is for time on Anonymous, it shows neither.'
      : typed
        ? `You are signed out, so each payment shows no Nostr key, only the name from your boosts: “${typed}”. If part of it is for time on Anonymous, it shows no name.`
        : `You are signed out and typed no name in a boost, so each payment says “${BRAND.senderName}” and shows no Nostr key.`;
  const visitOnly = ephemeral && (
    <p className="text-[11px] text-bolt/80 mt-2">
      Storage is restricted or full — this setting works now but won&apos;t
      survive a reload.
    </p>
  );
  if (page) {
    return (
      <div data-stream-name={name}>
        <ChoiceRow
          id="stream-name"
          label="Name on streamed payments"
          options={options}
          value={name}
          onChange={(v) => storage.streamName.set(v)}
          tone="bolt"
          help={<>{says} For every show. Boosts have their own choice, in Nostr.</>}
        >
          {visitOnly}
        </ChoiceRow>
      </div>
    );
  }
  return (
    <div className="mt-4" data-stream-name={name}>
      <p id="stream-name-label" className="text-[11px] uppercase tracking-widest text-muted mb-2">Name on streamed payments</p>
      <div role="group" aria-labelledby="stream-name-label" className="flex flex-wrap gap-1.5">
        {options.map((o) => (
          <button
            key={o.value}
            type="button"
            onClick={() => storage.streamName.set(o.value)}
            aria-pressed={name === o.value}
            className={`btn-ghost !px-2.5 !py-1 min-h-[44px] sm:min-h-0 text-[11px] ${
              name === o.value ? '!border-bolt text-bolt' : ''
            }`}
          >
            {o.label}
          </button>
        ))}
      </div>
      <p className="text-[11px] text-muted mt-2 break-words">
        {says} For every show. Boosts have their own choice.
      </p>
      {visitOnly}
    </div>
  );
}

export const STREAM_NOSTR_TITLE = 'When I stream sats';

/**
 * May a payment that streaming makes go to Nostr? **ALPHA ONLY** (Chad, 2026-12-27: "yes add
 * that", to a choice for automatic payments "separate from regular boosts"). The answer goes in
 * the payment's record (`streamedNostr`), and the words say no more than that: this app posts
 * nothing for these payments, and it cannot stop who receives one.
 *
 * Its home is Settings › Nostr, under the boost choice. Signed out that group is a sign-in card,
 * and a person can stream then too, so it stands with the streaming settings instead: always one
 * place. No button is pressed until the person presses one; the line says what applies.
 */
export function StreamNostrChoice() {
  return IS_ALPHA ? <StreamNostrRow /> : null;
}

const streamNostrNow = () => [storage.streamNostr.get(), storage.shareNostr.get(), storage.streamNostr.isEphemeral()].join();

function StreamNostrRow() {
  // A string, so a value that did not change is the same snapshot. The parent's render reads it
  // again too: on Settings › Nostr the boost choice changes with no event in this tab.
  useSyncExternalStore(subscribeStreamNostr, streamNostrNow, () => '');
  const choice = storage.streamNostr.get();
  const says = choice === true ? 'Each payment says that it can go to Nostr.'
    : choice === false ? 'Each payment says to keep it off Nostr.'
      : streamedNostr(choice, storage.shareNostr.get()) === false ? 'You have not chosen. Your boosts are on “Don’t post”, so each payment says to keep it off Nostr.'
        : 'You have not chosen: each payment says nothing about Nostr, so it can go there.';
  return (
    <ChoiceRow
      id="stream-nostr"
      glyph="≋"
      glyphClass="text-bolt"
      label={STREAM_NOSTR_TITLE}
      options={[{ value: 'can', label: 'Can go to Nostr' }, { value: 'off', label: 'Keep off Nostr' }]}
      value={choice === null ? null : choice ? 'can' : 'off'}
      onChange={(v) => storage.streamNostr.set(v === 'can')}
      tone="nostr"
      help={<>
        <span role="status" className="block text-bone">{says}</span>
        This app posts nothing for streamed sats. A bot that receives them can, and this choice
        tells it what you want. Whoever you pay still sees each payment.
      </>}
    >
      {storage.streamNostr.isEphemeral() && (
        <p className="text-[11px] text-bolt mt-2">
          Storage is restricted or full — this setting works now but won&apos;t survive a reload.
        </p>
      )}
    </ChoiceRow>
  );
}

/**
 * "Streaming sats — [on/off] [N] sats/min."
 *
 * Two scopes from one component. `podcast` omitted = the global default
 * (Settings › Wallet and payments, as rows of that page); `podcast` given = that show's override, which carries a third
 * state — **explicitly off, which must outrank a global rate raised later** —
 * plus a "use default" escape back to following the global.
 *
 * The rate field stays live while the switch is off, on purpose: that is what
 * makes "turning it off didn't lose my number" visible, and it lets a user set
 * a rate before committing to it. The one exception is a show that FOLLOWS the
 * default: there the number and unit are the default's, read-only, and store
 * nothing; the switch gives the show its own setting.
 */
export function StreamRate({
  podcast,
  onDone,
  hasWallet = true,
}: {
  podcast?: Podcast;
  onDone?: () => void;
  /** Global scope: with no wallet, streaming that is off offers no switch, because nothing could pay. */
  hasWallet?: boolean;
}) {
  const showKey = podcast ? streamShowKey(podcast) : null;

  const read = () => ({
    globalOn: storage.streaming.isOn(),
    globalRate: storage.streaming.getRemembered(),
    showOn: showKey ? storage.streaming.getShowOn(showKey) : null,
    showRate: showKey ? storage.streaming.getShowRemembered(showKey) : null,
    // The unit and the per-track amount resolve show → global → default, the
    // same chain as the rate, so the control and the engine can't disagree.
    mode: storage.streaming.getEffectiveMode(showKey),
    amount: storage.streaming.getEffectiveAmount(showKey),
    // Only the global control needs this, and only to avoid lying — see below.
    showsOn: showKey ? 0 : storage.streaming.showsExplicitlyOn(),
    // The switch couldn't be written to disk (storage blocked or full). It
    // still works for this session off the memory mirror, but saying nothing
    // would let the user discover on their next visit that streaming quietly
    // turned itself back off.
    ephemeral: storage.streaming.isEphemeral(showKey),
  });
  const [s, setS] = useState(read);
  // While a saved account opens it counts as signed in, or the row would come and go.
  const signedOut = useApp((st) => !st.identity) && !storage.npub.get();

  // Any surface can change these — the other scope's control, another instance
  // of this one — so re-read rather than trusting mount-time state.
  useEffect(() => subscribeStreamRate(() => setS(read())), [showKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const following = !!showKey && s.showOn === null;
  // While following, the controls show the INHERITED value, muted — so the user
  // can see what this show is actually doing without having to opt in first.
  const on = showKey ? (following ? s.globalOn : s.showOn === true) : s.globalOn;
  const rate = showKey ? (following ? s.globalRate : s.showRate ?? s.globalRate) : s.globalRate;

  function setOn(v: boolean) {
    if (showKey) storage.streaming.setShowOn(showKey, v);
    else storage.streaming.setOn(v);
  }
  function setRate(n: number) {
    if (s.mode === 'track') {
      if (showKey) storage.streaming.setShowAmount(showKey, n);
      else storage.streaming.setAmount(n);
      return;
    }
    if (showKey) storage.streaming.setShowRate(showKey, n);
    else storage.streaming.setRate(n);
  }
  function setMode(m: StreamMode) {
    if (showKey) storage.streaming.setShowMode(showKey, m);
    else storage.streaming.setMode(m);
  }
  // The number the field shows follows the unit — two separate remembered
  // values, so flipping back and forth never loses either.
  const amount = s.mode === 'track' ? s.amount : rate;
  const min = s.mode === 'track' ? STREAM_AMOUNT_MIN_SATS : 1;
  const max = s.mode === 'track' ? STREAM_AMOUNT_MAX_SATS : STREAM_RATE_MAX_PER_MIN;

  // The field's text. Another surface (the other scope's control, a second
  // wallet-modal open) can change the stored number underneath us; re-sync
  // when it does. `mode` is a dep because flipping the unit swaps in an
  // entirely different remembered number.
  const [draft, setDraft] = useState(String(amount));
  // `following` too: USE DEFAULT can be pressed with a typed number still in
  // the field (a tap that does not blur it), and the default's amount can be
  // the same number, so `amount` alone would not reset the text.
  useEffect(() => setDraft(String(amount)), [amount, s.mode, following]);

  // What a commit WOULD store, through the same parse and clamp the commit
  // uses — so the line and the dollar figure say what the blur will write.
  // Junk or empty text previews the stored number, because that is what a
  // commit reverts to.
  const typed = parseRateDraft(draft, min, max);
  const shown = typed ?? amount;

  function commit() {
    // Following, the field is the DEFAULT's and read-only: nothing it holds is
    // this show's. Stored, it would be a per-show rate or amount the engine
    // pays under a line that says "Follows your default".
    if (following) {
      setDraft(String(amount));
      return;
    }
    if (typed === null) {
      // An empty or junk field reverts rather than being read as an amount —
      // this number is paid with no prompt.
      setDraft(String(amount));
      return;
    }
    setDraft(String(typed));
    if (typed !== amount) setRate(typed);
  }

  // Closing the dialog with the text still in the field (×, Escape, the
  // backdrop, Back) unmounts it with no blur. The line said "Streams 25" the
  // whole time, so keep that promise: store it.
  const commitRef = useRef(commit);
  commitRef.current = commit;
  useEffect(() => () => commitRef.current(), []);

  const description = streamRateDescription({
    perShow: !!showKey,
    following,
    on,
    mode: s.mode,
    rate: s.mode === 'rate' ? shown : rate,
    amount: s.mode === 'track' ? shown : s.amount,
    globalOn: s.globalOn,
    globalRate: s.globalRate,
    showsOn: s.showsOn,
  });

  // The dollar figure after the unit: for the number in the field, in the
  // field's unit, whatever the switch says — the cost of THIS setting.
  const usdPerBtc = useBtcUsd(true);
  const usd = streamUsdLabel(s.mode, shown, usdPerBtc);

  // A show that is explicitly OFF looks identical to one that is merely off,
  // yet it is the one state the global switch cannot undo — so it reads as
  // "streaming is off here" when it actually means "this show is pinned off
  // forever". Colour it as the standing exception it is, and label the escape
  // hatch, since [Use default] is the only way out and nothing said so.
  const pinnedOff = !!showKey && !following && !on;

  const field = (
    <RateField
      draft={draft}
      mode={s.mode}
      onDraft={setDraft}
      onCommit={commit}
      onModeChange={setMode}
      dimmed={following}
      // Following, the number and the unit are the DEFAULT's, shown so
      // the user sees what this show does. Editable, a typed number had
      // nowhere honest to go: a bare per-show rate hid behind "Follows
      // your default", and an override pinned the show ON past a later
      // global OFF from one keystroke. The switch is the way to give a
      // show its own setting.
      disabled={following}
    />
  );

  if (!showKey) {
    // Not "no wallet, no switch" alone: streaming that is ON must always offer its OFF.
    if (!hasWallet && !on) {
      return <MenuRowFrame id="streaming" glyph="≋" glyphClass="text-bolt" label="Streaming sats" value="Pays a show while you listen. Connect a wallet to use it." />;
    }
    return (
      <div data-stream-settings>
        <MenuRowFrame
          id="streaming"
          role="switch"
          checked={on}
          onClick={() => setOn(!on)}
          glyph="≋"
          glyphClass="text-bolt"
          label="Streaming sats"
          value={description}
          note={DEVICE_ONLY ? <span data-device-only>This switch: this device only</span> : undefined}
          trailing={<OnOffBox on={on} tone="bolt" />}
        />
        <div className="py-2 pl-8 min-h-14 border-b border-bone/15">
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <span className="text-base">Amount</span>
            {field}
          </div>
          {usd && <p className="text-[11px] text-muted tabular-nums" data-stream-usd>{usd}</p>}
          <AmountSyncs ownAmount={false} />
        </div>
        {s.ephemeral && (
          <UnderRow>
            <p className="text-[11px] text-bolt">
              Storage is restricted or full — this setting works now but won&apos;t survive a reload.
            </p>
          </UnderRow>
        )}
        <StreamNameChoice page />
        {signedOut && <StreamNostrChoice />}
        <StreamReceipts />
      </div>
    );
  }

  return (
    <div>
      <p className="text-[11px] uppercase tracking-widest text-muted mb-2">Stream this show</p>
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={() => storage.streaming.setShowOn(showKey, null)}
          aria-pressed={following}
          className={`btn-ghost !px-2.5 !py-1 min-h-[44px] sm:min-h-0 text-[11px] ${
            following ? '!border-bolt text-bolt' : ''
          }`}
        >
          Use default
        </button>
        <StreamSwitch on={on} onChange={setOn} dimmed={following} />
        {/* The number and the unit sync, on or off never does; for one show nothing does. */}
        <DeviceOnly />
        {field}
        {usd && (
          <span
            className={`text-[11px] text-muted tabular-nums whitespace-nowrap ${following ? 'opacity-60' : ''}`}
            data-stream-usd
          >
            {usd}
          </span>
        )}
      </div>
      <AmountSyncs ownAmount={!following} />
      {s.ephemeral && (
        <p className="text-[11px] text-bolt/80 mt-2">
          Storage is restricted or full — this setting works now but won&apos;t
          survive a reload.
        </p>
      )}
      <p className={`text-[11px] mt-2 ${pinnedOff ? 'text-nostr' : 'text-muted'}`}>
        {description}
        {pinnedOff && (
          <>
            {' '}
            <button
              type="button"
              onClick={() => storage.streaming.setShowOn(showKey, null)}
              className="btn-inline hover:text-bone"
            >
              Follow my default instead
            </button>
          </>
        )}
      </p>
      <StreamNameChoice />
      {onDone && (
        <button
          onClick={onDone}
          // `py-1.5` is a TOUCH TARGET, not spacing — see <CollapsibleHeading>
          // in lists/grouping.tsx. text-[11px] is a 16.5px line box, which is
          // under WCAG 2.5.8's 24x24 floor with no vertical padding. 16.5 + 12 = 28.5.
          className="btn-mini mt-2"
        >
          Done
        </button>
      )}
    </div>
  );
}

/**
 * The `≋ STREAM` button and the dialog it opens, wired together.
 *
 * Three surfaces open this same show-scoped control — the show header, the
 * episode page and the fullscreen player — and each grew its own copy of the
 * state, the button and the panel. That's three places for the label, the aria
 * wiring and the placement to drift apart, on a control whose whole job is to
 * start spending money unattended.
 *
 * **IT OPENS A DIALOG, NOT A PANEL IN THE PAGE.** It used to toggle an inline
 * `<StreamRate>` that each surface placed at a different point in the document
 * — below the header, after the value split, under BOOST. In the fullscreen
 * player the button lives in the top bar's `⋯` menu and the panel opened
 * below BOOST, off the bottom of a phone, so a press appeared to do nothing.
 * Reported from an iPhone: *"it opens the streaming settings just fine but it's
 * confusing since I have to scroll down to know that it opened it."* A dialog
 * is on screen wherever the button was, which is the one property the panel
 * could not have on all three surfaces at once.
 *
 * **One dialog for all three**, rather than a dialog in the player and a panel
 * elsewhere: one control drawn two ways is the drift this hook exists to stop.
 * `dialog` is portalled by <ModalShell>, so where a surface renders it does not
 * matter — and a surface must render it BARE, because a wrapper `<div>` with a
 * border and padding stays in the page while the dialog is open.
 *
 * The dialog names the SHOW. It can be opened from the player while a
 * different show is on screen, and the switch inside changes spending for
 * whatever this names.
 */
export function useStreamPanel(podcast: Podcast | null | undefined, enabled: boolean) {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  const button = enabled && podcast ? (
    <button
      type="button"
      onClick={() => setOpen(true)}
      className="btn-ghost btn-compact"
      aria-haspopup="dialog"
      title="Stream sats per minute while this show plays"
    >
      ≋ STREAM
    </button>
  ) : null;
  const dialog = open && podcast ? (
    <ModalShell onClose={close} label={`Stream sats to ${podcast.title}`} className="w-full max-w-md" closeButton>
      {/* `pr-12` keeps a long title clear of the × in the corner. */}
      <div className="p-5 pr-12 border-b border-bone/15">
        <h3 className="font-display text-xl leading-tight break-words">{podcast.title}</h3>
      </div>
      <div className="p-5">
        {/* Keyed by the show: a dialog that stays open while the show
            changes remounts, so a typed number is stored to the show it was
            typed for (the close-flush in <StreamRate> runs on unmount). */}
        <StreamRate key={streamShowKey(podcast)} podcast={podcast} onDone={close} />
      </div>
    </ModalShell>
  ) : null;
  return { button, dialog };
}

/**
 * Live readout of what streaming is doing right now — accrued-but-unsent sats
 * and when they go out.
 *
 * Not decoration. Streaming spends money on a timer with no confirmation step;
 * without a meter the only evidence it exists is a wallet balance that drifts
 * down, which is indistinguishable from a bug. The failure line is the same
 * argument: a wallet that can't pay must say so here rather than quietly
 * accruing forever.
 */
/**
 * What a failed settle can honestly say about the sats.
 *
 * Shared by <StreamMeter> and <StreamPulse> because they make the same claim in
 * two places, and a claim about money that is maintained twice is one that will
 * eventually be true in one place and false in the other.
 *
 * "nothing was sent" is only available in the third case, and getting there
 * takes two checks rather than one:
 *   - Turning streaming off FORCE-settles, and a force settle flushes every
 *     accrued bucket in one batch. Bucket 1 paying and bucket 2 failing leaves
 *     an error beside sats that are already gone.
 *   - A wallet that never answered has not refused (CLAUDE.md's
 *     NwcIndeterminateError rule). The engine still counts it as a failure, on
 *     purpose; the copy must not promote that to a statement of fact.
 * Both are silent by construction — nothing on screen distinguishes them from a
 * clean failure — which is exactly why the honest wording has to be derived
 * rather than assumed.
 */
function sentClause(s: StreamingStatus): string {
  if (s.lastErrorSentSats > 0) {
    return `${s.lastErrorSentSats.toLocaleString()} sat${
      s.lastErrorSentSats === 1 ? '' : 's'
    } had already been sent when this failed`;
  }
  if (s.lastErrorIndeterminate) {
    return 'your wallet never answered, so these sats may or may not have been sent';
  }
  return 'nothing was sent';
}

export function StreamMeter({ className = '' }: { className?: string }) {
  const [status, setStatus] = useState(streamingStatus);

  // The engine notifies on every real state change — NOT every tick — so this
  // stays live without a timer of its own and without repainting sixty times a
  // minute for a user who never opens the fullscreen player. (<FullscreenPlayer>
  // is always mounted, just translated off-screen, so this component is too.)
  useEffect(() => subscribeStreaming(() => setStatus(streamingStatus())), []);

  // The rate's cost in dollars, after the rate (Castamatic's "= USD 0.6/h").
  // Asked for only while something streams, so a listener with streaming off
  // makes no price request.
  const live = status.active && status.ratePerMin > 0;
  const usdPerBtc = useBtcUsd(live);
  const usd = live
    ? streamUsdLabel(
        status.mode,
        status.mode === 'track' ? status.amountPerTrack : status.ratePerMin,
        usdPerBtc,
      )
    : null;

  if (!status.active && !status.lastError) return null;

  const mins = Math.ceil(status.msUntilSettle / 60_000);
  // A resolved rate of 0 means streaming is OFF for what's playing, so the only
  // reason this component is on screen is a settle that failed on the way out —
  // turning streaming off force-settles the time already listened, and that
  // last payment can fail like any other. Saying "streaming 0 sats/min" there
  // claims a live rate for a show that has none; it also read identically for a
  // show still streaming at 10 that had merely given up, which is the one
  // distinction this line has to make.
  const off = status.ratePerMin === 0;
  const amountLabel =
    status.mode === 'track'
      ? `${status.amountPerTrack.toLocaleString()} sats/track`
      : `${status.ratePerMin} sats/min`;
  return (
    <div className={`text-[11px] ${className}`}>
      <span className="text-bolt">
        {off
          ? '≋ streaming off for this show'
          : status.active
            ? `≋ streaming ${amountLabel}`
            : `≋ streaming paused · ${amountLabel}`}
      </span>
      {usd && <span className="text-muted tabular-nums" data-stream-usd> {usd}</span>}
      {/* Track mode with nothing to pay for. The rate path always accrues, so a
          rising number is its own proof it's working; this mode can sit at zero
          forever on a show with no per-track splits, and silence there reads as
          "working" too. */}
      {status.trackModeIdle && (
        <span className="text-muted"> · no per-track splits on this show — nothing is sent</span>
      )}
      {status.active && !status.trackModeIdle && (
        <span className="text-muted">
          {/* Naming the track is the visible proof that a music show's
              per-track value splits are being followed — otherwise "streaming"
              looks identical whether the artist is being paid or not. The art
              is the same argument in one glance: it's the artist's own cover,
              pushed with the block, so a wrong target is obvious immediately.
              <img> not next/image — the host is whatever the block names. */}
          {status.blockImage && (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={status.blockImage}
              alt=""
              className="inline-block w-4 h-4 rounded-sm object-cover align-text-bottom mr-1 ml-1"
            />
          )}
          {status.currentTrack && <> · to <span className="text-bone">{status.currentTrack}</span></>}
          {' · '}
          {status.accruedSats} sat{status.accruedSats === 1 ? '' : 's'} accrued
          {status.settling
            ? ' · sending…'
            /* A live block settles when the host moves on, which is minutes
               sooner than the interval — so showing the interval countdown
               answers "when does my money move?" with a number that is almost
               never the answer. Name the edge instead. */
            : status.settlesOnBlockChange
              ? ' · sends when the block changes'
              : status.msUntilSettle > 0
                ? ` · next in ${mins}m`
                : ' · due'}
        </span>
      )}
      {status.lastError && (
        <div className="text-nostr mt-0.5 break-words">
          ⚠ {status.lastError}
          {/* Only ever offer a remedy that can actually work — and with
              streaming off there is nothing to remedy, so the retry copy is
              worse than none: it asks the user to re-arm spending they have
              already turned off, over an error they did nothing to cause.
              What they need to know instead is what happened to the sats and
              that nothing further will be attempted — and the first half is
              `sentClause`'s job, because a force settle can fail AFTER paying.
              'rail-cannot-pay' is a capability gap, so "change the rate to
              retry" would loop the user through the identical failure. */}
          {off
            ? ` — ${sentClause(status)}. Streaming is off for this show, so nothing further will be tried.`
            : status.stoppedReason === 'failures'
              ? ' — streaming paused for this episode. Change the rate or connect a wallet to retry.'
              : status.stoppedReason === 'rail-cannot-pay'
                ? ' — connect NWC or a WebLN extension to stream this show.'
                : null}
        </div>
      )}
    </div>
  );
}

/**
 * The mini-player's streaming indicator.
 *
 * A separate leaf from <StreamMeter> so it can live inside <Player> without
 * <Player> subscribing to anything: it reads the engine's own observable, so an
 * update re-renders these ~20 lines and nothing else. <Player> owns the
 * fullscreen player, the chapters/transcript fetches and the reverse-portal
 * <video>, and its per-field store selectors exist precisely to keep that
 * subtree off the 1 Hz path — a hook there would undo that.
 *
 * It exists because the mini-bar is where most listening happens. Without it a
 * user who never opens the fullscreen player has no signal at all that money is
 * leaving their wallet.
 */
export function StreamPulse({ roomForNote = false }: { roomForNote?: boolean }) {
  const [s, setS] = useState(streamingStatus);
  useEffect(() => subscribeStreaming(() => setS(streamingStatus())), []);
  const live = s.active && s.ratePerMin > 0;
  const usdPerBtc = useBtcUsd(live);
  const usd = live
    ? streamUsdLabel(s.mode, s.mode === 'track' ? s.amountPerTrack : s.ratePerMin, usdPerBtc)
    : null;

  // Costs a streaming-off user nothing at all.
  if (!s.active && !s.stopped && !s.lastError) return null;

  // The failure state is never hidden at any width — it's the one thing a user
  // has to be able to see.
  if (s.stopped || s.lastError) {
    const failure = s.lastError ?? 'payment failed';
    return (
      <span
        className="text-[11px] text-nostr shrink-0"
        title={
          // Same distinction <StreamMeter> makes: with streaming off for this
          // show, "stopped" reads as something the user has to go and restart.
          s.ratePerMin === 0
            ? `Streaming payment failed: ${failure} — ${sentClause(s)}, and streaming is off for this show.`
            : `Streaming stopped: ${failure}`
        }
      >
        ⚠ ≋
      </span>
    );
  }
  return (
    <span
      className={`text-[11px] text-bolt shrink-0 tabular-nums ${roomForNote ? 'hidden sm:inline' : ''} ${s.settling ? 'animate-bolt' : ''}`}
      title={
        (s.mode === 'track'
          ? `Streaming ${s.amountPerTrack.toLocaleString()} sats/track`
          : `Streaming ${s.ratePerMin} sats/min`)
        + (usd ? ` ${usd}` : '')
        + ` · ${s.accruedSats} accrued`
        + (s.currentTrack ? ` · to ${s.currentTrack}` : '')
        + (s.settling ? ' · sending…' : '')
      }
    >
      ≋ {s.accruedSats}
    </span>
  );
}

/**
 * The one line about streaming in the wallet window and in the settings list: what the GLOBAL control says, in a few
 * words, read from the same keys `<StreamRate>` reads and re-read on the same
 * `subscribeStreamRate`. A row value is a claim about money. "off" while shows
 * the listener turned on one by one still stream would be the confident wrong
 * answer docs/streaming.md forbids on the global switch, so the row counts them
 * as the switch's description does.
 */
export function useStreamingSummary(): string {
  const read = () => {
    if (storage.streaming.isOn()) {
      return storage.streaming.getEffectiveMode(null) === 'track'
        ? `on · ${storage.streaming.getEffectiveAmount(null).toLocaleString()} sats/track`
        : `on · ${storage.streaming.getRemembered().toLocaleString()} sats/min`;
    }
    const shows = storage.streaming.showsExplicitlyOn();
    return shows > 0 ? `off · ${shows} ${shows === 1 ? 'show' : 'shows'} on` : 'off';
  };
  const [text, setText] = useState(read);
  useEffect(() => subscribeStreamRate(() => setText(read())), []);
  return text;
}

/**
 * The `bmb:streamed:<npub>` log and its total, for the row
 * "Streamed so far" and the list it opens.
 */
function useStreamedLog(npub?: string | null): { entries: StreamedEntry[]; total: number } {
  // Read at mount, not only in the effect: a first render of `[]` says "none yet" for a frame
  // over a log that has entries. The settings page draws its groups after the mount, so this
  // reads no storage on the server.
  const [entries, setEntries] = useState<StreamedEntry[]>(() => storage.streamed.get(npub));
  const sentRef = useRef(streamingStatus().sessionSentSats);

  useEffect(() => {
    setEntries(storage.streamed.get(npub));
    // Re-read only when a settle actually landed. The engine notifies on every
    // real status change (track name, accrual, countdown), and re-parsing
    // localStorage for a countdown tick would be pointless work.
    return subscribeStreaming(() => {
      const sent = streamingStatus().sessionSentSats;
      if (sent === sentRef.current) return;
      sentRef.current = sent;
      setEntries(storage.streamed.get(npub));
    });
  }, [npub]);

  return { entries, total: entries.reduce((sum, e) => sum + (e.ok ? e.sats : 0), 0) };
}

/**
 * "What has streaming actually cost me" — the `bmb:streamed:<npub>` log.
 *
 * NWC and WebLN wallets have their own transaction history, and Spark's lives
 * inside the SDK — but none of them carry podcast context. This log is the only
 * record anywhere that says WHICH show and WHICH track a payment went to, which
 * is the question a listener actually has. It also records the failure that
 * stopped streaming for an item, so "why is nothing being sent?" is answerable.
 */
export function StreamedRow({ npub }: { npub?: string | null }) {
  const { entries, total } = useStreamedLog(npub);
  const [open, setOpen] = useState(false);
  const none = entries.length === 0;
  return (
    <>
      <MenuRowFrame
        id="streamed"
        glyph="◷"
        glyphClass="text-bolt"
        label="Streamed so far"
        value={none ? 'None yet on this device' : `${entries.length} · ${total.toLocaleString()} sats`}
        onClick={none ? undefined : () => setOpen(!open)}
        expanded={open}
        controls="streamed-log"
        trailing={none ? undefined : <RowChevron open={open} />}
      />
      {open && !none && (
        <UnderRow>
          <ul id="streamed-log" data-streamed-log className="space-y-1.5">
            {entries.map((e, i) => (
              <li
                key={`${e.ts}-${i}`}
                className={`flex items-center gap-2 text-xs ${e.ok ? '' : 'text-nostr'}`}
                title={e.ok ? undefined : e.error}
              >
                <span className="truncate flex-1 min-w-0">
                  {e.podcastTitle}
                  {e.episodeTitle && <span className="text-muted"> · {e.episodeTitle}</span>}
                </span>
                <span className={`shrink-0 tabular-nums ${e.ok ? 'text-bolt' : ''}`}>
                  {e.ok ? `${e.sats.toLocaleString()} sats` : 'failed'}
                </span>
                {/* timeAgo takes unix SECONDS; StreamedEntry.ts is unix MS.
                    Getting this wrong doesn't throw — every row would just
                    silently render a 1970 date. */}
                <span className="shrink-0 text-muted">{timeAgo(Math.floor(e.ts / 1000))}</span>
              </li>
            ))}
          </ul>
        </UnderRow>
      )}
    </>
  );
}
