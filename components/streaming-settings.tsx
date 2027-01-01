'use client';
import { useContext, useEffect, useId, useRef, useState } from 'react';
import type { Podcast } from '@/lib/types';
import { IS_ALPHA } from '@/lib/beta';
import { BRAND } from '@/lib/brand';
import { STREAM_RECEIPTS_OFFERED, storage, subscribeStreamName, subscribeStreamRate, type StreamedEntry } from '@/lib/storage';
import { timeAgo } from '@/lib/format';
import {
  forgetTried,
  missedStatus,
  streamShowKey,
  streamingStatus,
  subscribeStreaming,
  tryMissedAgain,
  type StreamIdle,
  type StreamingStatus,
} from '@/lib/v4v/streaming';
import { STREAM_AMOUNT_MAX_SATS, STREAM_AMOUNT_MIN_SATS, STREAM_RATE_MAX_PER_MIN, missedParts, type MissedShare, type StreamMode, type StreamName } from '@/lib/v4v/stream-ledger';
import { canSignUnattended } from '@/lib/nostr/signer';
import { parseRateDraft, streamUsdLabel } from '@/lib/stream-cost';
import { useBtcUsd } from '@/lib/btc-usd-client';
import { useWalletChange } from '@/lib/use-wallet-change';
import { pickRail } from '@/lib/v4v/boost';
import { useApp } from '@/lib/store';
import { missedWhy, payeeLineName } from '@/lib/util';
import { ModalShell } from './modal-shell';
import { MenuRowFrame, OnOffBox, PageRows, RowChevron } from './menu-row';
import { ChoiceRow, UnderRow } from './settings/parts';
import { AmountSyncs, DEVICE_ONLY, DeviceOnly } from './nostr-auth/site-settings';

/**
 * On/off switch.
 *
 * Local to this file rather than exported: there is exactly one consumer, and
 * the repo's rule (see the <FavHeart> note in CLAUDE.md) is to extract at two
 * surfaces, not one. Nothing reusable exists to lean on — <VideoToggle> is a
 * bespoke segmented control, the menu's switch is a whole row, and the pickers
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
 * because the reclaimed strip would sit over the button directly below ("Use
 * the switch in Settings again") and start stealing ITS taps.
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
  describedBy,
}: {
  on: boolean;
  onChange: (v: boolean) => void;
  /** It is on, and nothing goes out: no amount is on, or this plays no music. */
  dimmed?: boolean;
  /** The accessible name: WHAT this switch switches. */
  label?: string;
  tone?: SwitchTone;
  /** Extra `data-*` attributes tests select by. */
  data?: Record<`data-${string}`, string>;
  /** The id of the line that says why it is on or off. */
  describedBy?: string;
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
      aria-describedby={describedBy}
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
 * The text of one amount field, what a commit WOULD store, and the commit.
 *
 * The text is read by the lines around the field while the person types: read from the disk,
 * they said the STORED number until blur, so the field said 25 over "Streams 10 sats/min"
 * (Chad's beta screenshot, 2026-12-16).
 */
function useAmountField(stored: number, min: number, max: number, save: (n: number) => void) {
  const [draft, setDraft] = useState(String(stored));
  // Another surface can change the stored number underneath us.
  useEffect(() => setDraft(String(stored)), [stored]);
  // The same parse and clamp for the commit and for the lines. Junk or empty text shows the
  // stored number, because that is what a commit goes back to.
  const typed = parseRateDraft(draft, min, max);

  function commit() {
    // An empty or junk field reverts rather than being read as an amount: this number is paid
    // with no prompt.
    if (typed === null) return setDraft(String(stored));
    setDraft(String(typed));
    if (typed !== stored) save(typed);
  }
  // Closing the dialog with the text still in the field (×, Escape, the backdrop, Back) unmounts
  // it with no blur. The line said "Streams 25" the whole time, so keep that promise: store it.
  const commitRef = useRef(commit);
  commitRef.current = commit;
  useEffect(() => () => commitRef.current(), []);
  return { draft, setDraft, commit, shown: typed ?? stored };
}

/**
 * One of the two amounts, with its own number and its own ON/OFF: "Per minute" or "Per track".
 *
 * One of the two at a time (Chad, 2026-12-30: "You shouldn't have both one at once"): ON here turns
 * the other row OFF (`flip`), and both can be off. While streaming itself is off, the box of the
 * picked row is grey and says "Picked", because a yellow ON there read as money that goes out.
 *
 * The number stays, and stays editable, while its switch is off: neither switch ever costs the
 * person a number (`bmb:stream_rate`, `bmb:stream_amount`).
 *
 * **The 16px font floor on mobile is required, not a style choice.** iOS Safari zooms the whole
 * viewport when an input smaller than 16px takes focus, and this app sets no `maximumScale`
 * (deliberately — that would kill pinch-zoom for everyone). At `text-xs` the page lurched on
 * every tap of this field and scrolled the switch out of view mid-edit, which reads as the
 * control fighting you. Desktop keeps the compact size from `sm:` up.
 */
function AmountRow({ unit, field, on, idle, wide, onToggle, usd }: {
  unit: 'rate' | 'track';
  field: ReturnType<typeof useAmountField>;
  on: boolean;
  /** Why the picked row pays nothing now: streaming itself is off, or per track finds no song. */
  idle: string | null;
  /** One of the two rows says "Picked": both are as wide as that, so their numbers line up. */
  wide: boolean;
  onToggle: () => void;
  usd: string | null;
}) {
  const page = useContext(PageRows);
  const id = useId();
  return (
    <div data-stream-amount={unit} className={`py-2 border-b border-bone/15 ${page ? 'pl-8 min-h-14' : 'min-h-[52px]'}`}>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <span id={id} className={page ? 'text-base' : 'text-sm'}>{unit === 'track' ? 'Per track' : 'Per minute'}</span>
        {/* It wraps: at a text size of 200% the three do not fit on a phone (e2e:settings, `layout`). */}
        <span className="inline-flex flex-wrap items-center justify-end gap-x-2 gap-y-1 min-w-0 max-w-full">
          <input
            type="text"
            inputMode="numeric"
            pattern="[0-9]*"
            aria-label={unit === 'track' ? 'Sats per track' : 'Sats per minute'}
            className="input !py-1 !px-2 !w-20 sm:!w-16 min-h-[44px] sm:min-h-0 text-[16px] sm:text-xs text-right tabular-nums"
            value={field.draft}
            onChange={(e) => field.setDraft(e.target.value.replace(/\D/g, ''))}
            onBlur={field.commit}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur();
            }}
          />
          <span className="text-[11px] text-muted">sats</span>
          <button
            type="button"
            role="switch"
            aria-checked={on}
            aria-labelledby={id}
            aria-describedby={on && idle ? `${id}-idle` : undefined}
            onClick={onToggle}
            className={`inline-flex items-center justify-end min-h-11 ${wide ? 'min-w-[4.5rem]' : 'min-w-11'}`}
          >
            <OnOffBox on={on} tone="bolt" idleWord={idle ? 'Picked' : undefined} />
          </button>
        </span>
      </div>
      {on && idle && <p id={`${id}-idle`} className="text-[11px] text-muted" data-stream-idle>{idle}</p>}
      {usd && <p className="text-[11px] text-muted tabular-nums" data-stream-usd>{usd}</p>}
    </div>
  );
}

/** Everything the sentence under the control depends on. */
interface StreamRateView {
  /** The window of one show rather than the global setting. */
  perShow: boolean;
  on: boolean;
  mode: StreamMode;
  rate: number;
  amount: number;
  /** Shows that stream by a setting of their own (`showsExplicitlyOn`). Global scope only. */
  showsOn: number;
  /** Show scope: what the window was opened for plays no music (`noMusicIn`). */
  noSongs: boolean;
}

/**
 * What goes out, under the switch.
 *
 * A pure function rather than an IIFE inside the component, because every branch
 * here is a PROMISE ABOUT SPENDING and the rules it encodes are the subtle ones
 * in `lib/storage.ts`. Pulling it out means the copy rules can be read
 * without reading JSX, and exercised directly if they keep growing.
 *
 * Why a show is on or off is a sentence of its own, `showSwitchWords`.
 */
function streamRateDescription(v: StreamRateView): string {
  // What pays nothing is named here: a settings screen must never let a user believe money
  // is moving when it isn't. And what pays is named too: the talk of the show pays like a song.
  // Per track is only for what plays music (Chad, 2026-12-30), so what plays none is named as well.
  const perTrack = v.noSongs
    ? 'Per track is only for music, and the app found no songs here, so nothing streams.'
    : `Sends ${v.amount.toLocaleString()} sats at the end of each song, and of each part of the show between songs that runs 30 seconds or more. What you skip pays nothing. ${v.perShow
      ? 'An episode with no songs streams nothing.'
      : 'A show with no songs streams nothing. To stream one per minute, use ≋ STREAM on that show.'}`;

  if (v.perShow) {
    // Off: `showSwitchWords` says that nothing goes out.
    return !v.on ? ''
      : v.mode === 'none' ? 'Both amounts are off, so nothing streams on this show.'
      : v.mode === 'track' ? perTrack
      : `Streams ${v.rate.toLocaleString()} sats/min on this show.`;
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
  if (v.mode === 'none') {
    // On, and it pays nothing: the one ON that must not read as one. A show with its own
    // choice can still stream, so this has the same limit as "Off" above.
    return v.showsOn > 0
      ? `Both amounts are off, so nothing streams by default — but ${v.showsOn === 1 ? '1 show with a setting of its own still streams' : `${v.showsOn} shows with settings of their own still stream`}.`
      : 'Both amounts are off, so nothing streams.';
  }
  if (v.mode === 'track') return perTrack;
  return `Pays the value split while you listen — batched about every 10 minutes. ~${(
    v.rate * 60
  ).toLocaleString()} sats/hour.`;
}

/**
 * Why a show is on or off: with the switch in Settings, or by its own switch, which outranks it.
 *
 * Both halves of that have to be legible here, because the two offs (and the two ons) look the
 * same: one goes with Settings, the other stays whatever Settings says. `own` null = it has no ON
 * or OFF of its own. Off, this is the sentence that says that no sats go out.
 */
function showSwitchWords(own: boolean | null, globalOn: boolean): string {
  if (own === null) {
    return globalOn ? 'On, as in Settings. Turn streaming off there and this show stops too.'
      : 'Off, as in Settings, so no sats go out. To stream only this show, press this switch.';
  }
  return own ? 'On for this show, whatever the switch in Settings says.'
    : 'Off for this show, whatever the switch in Settings says. No sats go out.';
}

export type ReceiptsWithheld = 'none' | 'signed-out' | 'no-signer' | 'anonymous' | 'not-posting' | 'stream-anonymous';

/**
 * Why a receipt would NOT publish now, or `'none'`. Mirrors
 * `streamingMayPublish()` + the identity and signer gates in
 * `recordBy` (lib/nostr/quiet-record-run.ts), in the order those refusals actually run. Keep the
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
  if (storage.streamName.get() !== 'name') return 'stream-anonymous';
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
    return subscribeStreamName(read);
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
          Nothing is published while streamed payments are set to {storage.streamName.get() === 'none' ? 'None' : 'Anonymous'}. The
          receipt is signed by your key, so there is no anonymous version of it
          to send. To change it, open Settings, Wallet and payments: “Name on
          streamed payments”.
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
 *
 * "None" is on alpha only (Chad, 2026-12-29: "Named on streaming payments also needs a "none"
 * option", and "Yes, lightning only like boosts"). A site that finds it stored obeys it, so
 * the button is there too: a control with no button pressed would say nothing.
 */
function StreamNameChoice({ page = false }: { page?: boolean }) {
  const [name, setName] = useState(() => storage.streamName.get());
  const [ephemeral, setEphemeral] = useState(() => storage.streamName.isEphemeral());
  const signedIn = useApp((st) => !!st.identity);
  useEffect(() => subscribeStreamName(() => {
    setName(storage.streamName.get());
    setEphemeral(storage.streamName.isEphemeral());
  }), []);

  const none = IS_ALPHA || name === 'none';
  const options: { value: StreamName; label: string }[] = [
    { value: 'name', label: 'My name' },
    { value: 'anonymous', label: 'Anonymous' },
    ...(none ? [{ value: 'none' as const, label: 'None' }] : []),
  ];
  const hidden = none ? 'Anonymous or None' : 'Anonymous';
  const typed = storage.senderName.get(null)?.trim();
  const says = name === 'none'
    ? 'Each payment has no name and no Nostr key, and says to keep it off Nostr. A boost on “Don’t post” still shows your name to the people you pay.'
    : name === 'anonymous'
    ? `Each payment says “${BRAND.senderName}”: no name, no Nostr key.${none ? ' If part of it is for time on None, it goes out as None.' : ''}`
    : signedIn
      ? `Each payment shows your name and Nostr key. If part of it is for time on ${hidden}, it shows neither.`
      : typed
        ? `You are signed out, so each payment shows no Nostr key, only the name from your boosts: “${typed}”. If part of it is for time on ${hidden}, it shows no name.`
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
          help={<>{says} For every show. Boosts have their own choice, in {signedIn ? 'Nostr' : 'the boost window'}.</>}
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

/**
 * "Streaming sats — [on/off]", and its two amounts: per minute and per track.
 *
 * Two scopes from one component. `podcast` omitted = the global default
 * (Settings › Wallet and payments, as rows of that page); `podcast` given = the window of that show. What the show
 * has of its own counts there, and the default for the rest: its ON or OFF, its pick and its two
 * numbers, each by itself (`storage.streaming`). Its switch carries a third state — **explicitly
 * off, which must outrank a global ON that comes later** — and a way back to the one in Settings.
 *
 * **Nothing is ever locked** (Chad, 2027-01-01). The two amounts stay live while the switch is off,
 * and for a show with nothing of its own. Until then such a show's rows were dead, because a typed
 * number needed the show's own ON, which a later global OFF did not stop. Now it does not.
 */
export function StreamRate({
  podcast,
  noSongs = false,
  onDone,
  hasWallet = true,
}: {
  podcast?: Podcast;
  /** Show scope: see `StreamRateView`. */
  noSongs?: boolean;
  onDone?: () => void;
  /** Global scope: with no wallet, streaming that is off offers no switch, because nothing could pay. */
  hasWallet?: boolean;
}) {
  const showKey = podcast ? streamShowKey(podcast) : null;

  const read = () => ({
    globalOn: storage.streaming.isOn(),
    showOn: showKey ? storage.streaming.getShowOn(showKey) : null,
    // Which amount is on, and both numbers, resolve show → global → default, in the same
    // accessors as the engine's, so the control and the engine can't disagree.
    mode: storage.streaming.getEffectiveMode(showKey),
    rate: storage.streaming.getEffectiveRate(showKey),
    amount: storage.streaming.getEffectiveAmount(showKey),
    defaultRate: storage.streaming.getRemembered(),
    defaultAmount: storage.streaming.getAmountRemembered(),
    /** The numbers, and the pick, of this show alone: a change of the default does not reach them. */
    ownRate: !!showKey && storage.streaming.getShowRemembered(showKey) !== null,
    ownAmount: !!showKey && storage.streaming.getShowAmountRemembered(showKey) !== null,
    ownPick: !!showKey && storage.streaming.getShowMode(showKey) !== null,
    // Only the global control needs this, and only to avoid lying — see below.
    showsOn: showKey ? 0 : storage.streaming.showsExplicitlyOn(),
    // The switch couldn't be written to disk (storage blocked or full). It
    // still works for this session off the memory mirror, but saying nothing
    // would let the user discover on their next visit that streaming quietly
    // turned itself back off.
    ephemeral: storage.streaming.isEphemeral(showKey),
  });
  const [s, setS] = useState(read);

  // Any surface can change these — the other scope's control, another instance
  // of this one — so re-read rather than trusting mount-time state.
  useEffect(() => subscribeStreamRate(() => setS(read())), [showKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const on = s.showOn ?? s.globalOn;

  function setMode(m: StreamMode) {
    if (showKey) storage.streaming.setShowMode(showKey, m);
    else storage.streaming.setMode(m);
  }
  // What a screen reader hears after a press: the other row changed with no press on it.
  const [said, setSaid] = useState('');
  /** ON turns the other one OFF. OFF leaves both off. */
  function flip(unit: 'rate' | 'track') {
    const next = s.mode === unit ? 'none' : unit;
    setMode(next);
    keepTyped();
    // Counted after the press: a show that is on by itself and has no pick of its own went off with this.
    setSaid(next === 'none' ? (!showKey && storage.streaming.showsExplicitlyOn() ? 'Both amounts are off by default. A show with a setting of its own can still stream.' : 'Both amounts are off, so nothing streams.')
      : s.mode === 'none' ? ''
      : unit === 'track' ? 'Per minute is now off.' : 'Per track is now off.');
  }
  function setOn(v: boolean) {
    if (showKey) storage.streaming.setShowOn(showKey, v);
    else storage.streaming.setOn(v);
    keepTyped();
  }
  const minute = useAmountField(s.rate, 1, STREAM_RATE_MAX_PER_MIN, (n) => {
    if (showKey) storage.streaming.setShowRate(showKey, n);
    else storage.streaming.setRate(n);
  });
  const track = useAmountField(s.amount, STREAM_AMOUNT_MIN_SATS, STREAM_AMOUNT_MAX_SATS, (n) => {
    if (showKey) storage.streaming.setShowAmount(showKey, n);
    else storage.streaming.setAmount(n);
  });
  /** A tap on an iPhone does not take the focus out of a field, so there is no blur: a press on a
   *  switch stores the numbers that the lines around it already say. */
  function keepTyped() {
    minute.commit();
    track.commit();
  }

  const description = streamRateDescription({
    perShow: !!showKey,
    on,
    mode: s.mode,
    rate: minute.shown,
    amount: track.shown,
    showsOn: s.showsOn,
    noSongs,
  });

  // The dollar figure of each amount: for the number in its field, whatever the
  // switches say — the cost of THIS setting.
  const usdPerBtc = useBtcUsd(true);

  // "Pays nothing" is a promise, and the default cannot make it while a show is on by itself.
  const idle = on ? null
    : showKey ? 'Streaming is off for this show, so this pays nothing.'
    : s.showsOn > 0 ? 'Streaming is off by default, but a show that you turned on can still use this.'
    : 'Streaming is off, so this pays nothing.';
  // Not while it is off: then that is the reason.
  const songless = on && noSongs && s.mode === 'track';
  const rows = useRef<HTMLDivElement>(null);
  /** The way out of "nothing streams" for a show that plays no music. It is on already. */
  function streamPerMinute() {
    setMode('rate');
    keepTyped();
    setSaid('This show now streams per minute.');
    // The button goes away with this press, so the focus goes to the row that it turned on.
    setTimeout(() => rows.current?.querySelector<HTMLElement>('[data-stream-amount="rate"] [role="switch"]')?.focus(), 0);
  }
  // Also for a number that is typed and not stored yet.
  const notDefault = !!showKey && (minute.shown !== s.defaultRate || track.shown !== s.defaultAmount);
  // A number of its own can equal the default: builds before 2027-01-02 wrote the default's into
  // each show that somebody turned on. It is not the default: a lower one in Settings would not
  // reach it, and the show would pay on as before.
  const canFill = notDefault || s.ownRate || s.ownAmount;
  // It names the number that stays: the other one still goes with Settings, and can then cost more.
  const sameToday = `The same numbers today, but ${s.ownRate && s.ownAmount ? 'a change in Settings does not reach this show.'
    : `this show keeps its own sats per ${s.ownRate ? 'minute' : 'track'}. A change of that number in Settings does not reach it.`}`;
  const defaultsLine = useRef<HTMLParagraphElement>(null);
  const [filled, setFilled] = useState(false);
  useEffect(() => { if (canFill) setFilled(false); }, [canFill]);
  /** Fills both numbers in, and touches no switch: the show has no number of its own after it. */
  function useDefaults() {
    storage.streaming.clearShowAmounts(showKey!);
    // A typed number can still stand in a field (a tap on an iPhone is no blur), and what is stored can be the default already.
    minute.setDraft(String(s.defaultRate));
    track.setDraft(String(s.defaultAmount));
    setFilled(true);
    // The button goes away with this press, so the focus goes to the line that says what it did.
    setTimeout(() => defaultsLine.current?.focus(), 0);
  }
  /** Back to the switch in Settings. The pick and the numbers of this show stay. */
  function followSettings() {
    storage.streaming.setShowOn(showKey!, null);
    keepTyped();
    setSaid(`This show goes with the switch in Settings again. Streaming is ${s.globalOn ? 'on' : 'off'}.`);
    setTimeout(() => showSwitch.current?.querySelector<HTMLElement>('[role="switch"]')?.focus(), 0);
  }
  const showSwitch = useRef<HTMLDivElement>(null);
  const why = useId();
  const trackIdle = idle ?? (songless ? 'The app found no songs here, so this pays nothing.' : null);
  const wide = s.mode === 'rate' ? !!idle : s.mode === 'track' && !!trackIdle;
  const amounts = (
    <>
      <AmountRow unit="rate" field={minute} on={s.mode === 'rate'} idle={idle} wide={wide} onToggle={() => flip('rate')} usd={streamUsdLabel('rate', minute.shown, usdPerBtc)} />
      <AmountRow unit="track" field={track} on={s.mode === 'track'} idle={trackIdle} wide={wide} onToggle={() => flip('track')} usd={streamUsdLabel('track', track.shown, usdPerBtc)} />
      <p role="status" className="sr-only" data-stream-said>{said}</p>
    </>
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
          // On with both amounts off sends nothing, so it is not lit either.
          trailing={<OnOffBox on={on} tone="bolt" idleWord={on && s.mode === 'none' ? 'On' : undefined} />}
        />
        {amounts}
        <div className="pl-8"><AmountSyncs ownAmount={false} /></div>
        {s.ephemeral && (
          <UnderRow>
            <p className="text-[11px] text-bolt">
              Storage is restricted or full — this setting works now but won&apos;t survive a reload.
            </p>
          </UnderRow>
        )}
        <StreamNameChoice page />
        <StreamReceipts />
      </div>
    );
  }

  return (
    <div>
      <p className="text-[11px] uppercase tracking-widest text-muted mb-2">Stream this show</p>
      <div ref={showSwitch} className="flex flex-wrap items-center gap-3">
        <StreamSwitch on={on} onChange={setOn} dimmed={songless || (on && s.mode === 'none')} describedBy={why} />
        {/* The amounts sync, this switch never does; for one show nothing does. */}
        <DeviceOnly />
      </div>
      {/* Its own OFF is the one state that the switch in Settings cannot undo, and it looks like
          any other OFF, so it has the colour of an exception. */}
      <p id={why} className={`text-[11px] ${s.showOn === false ? 'text-nostr' : 'text-muted'}`} data-stream-why>
        {showSwitchWords(s.showOn, s.globalOn)}
      </p>
      {s.showOn !== null && (
        <button type="button" onClick={followSettings} className="btn-ghost mt-2 !px-2.5 !py-1 min-h-[44px] sm:min-h-0 text-[11px]">
          Use the switch in Settings again ({s.globalOn ? 'on' : 'off'})
        </button>
      )}
      {description && <p className="text-[11px] mt-2 text-muted" data-stream-pays>{description}</p>}
      {songless && (
        <button type="button" onClick={streamPerMinute} className="btn-ghost mt-2 !px-2.5 !py-1 min-h-[44px] sm:min-h-0 text-[11px]">
          Stream this show at {minute.shown.toLocaleString()} sats/min
        </button>
      )}
      <div ref={rows} className="mt-2 border-t border-bone/15">{amounts}</div>
      {canFill ? (
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
          <button type="button" onClick={useDefaults} className="btn-ghost !px-2.5 !py-1 min-h-[44px] sm:min-h-0 text-[11px]">
            Use default amounts
          </button>
          <span className="text-[11px] text-muted" data-stream-defaults>
            {notDefault ? `${s.defaultRate.toLocaleString()} sats/min, ${s.defaultAmount.toLocaleString()} sats/track`
              : sameToday}
          </span>
        </div>
      ) : (
        <p ref={defaultsLine} tabIndex={-1} className="text-[11px] text-muted mt-2 outline-none" data-stream-defaults>
          {filled ? 'Done: both numbers are your default amounts now.' : 'Both numbers are your default amounts.'} You set those in Settings, Wallet and payments.
        </p>
      )}
      <AmountSyncs ownAmount={s.ownRate || s.ownAmount || s.ownPick} />
      {s.ephemeral && (
        <p className="text-[11px] text-bolt/80 mt-2">
          Storage is restricted or full — this setting works now but won&apos;t
          survive a reload.
        </p>
      )}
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
 *
 * `noSongs` = `noMusicIn` of what the surface shows: the item, with the answer about its windows,
 * or all items of the show.
 */
export function useStreamPanel(podcast: Podcast | null | undefined, enabled: boolean, noSongs: boolean) {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  const button = enabled && podcast ? (
    <button
      type="button"
      onClick={() => setOpen(true)}
      className="btn-ghost btn-compact"
      aria-haspopup="dialog"
      title="Stream sats while this show plays"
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
        <StreamRate key={streamShowKey(podcast)} podcast={podcast} noSongs={noSongs} onDone={close} />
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

/** The amount that is on, for the meter. */
function amountNow(s: StreamingStatus): { unit: 'rate' | 'track'; sats: number; label: string } {
  return s.mode === 'track'
    ? { unit: 'track', sats: s.amountPerTrack, label: `${s.amountPerTrack.toLocaleString()} sats/track` }
    : { unit: 'rate', sats: s.ratePerMin, label: `${s.ratePerMin.toLocaleString()} sats/min` };
}

const ENDS = { track: 'the track ends', part: 'this part ends', show: 'the show ends' };
/** Per track, why no amount is named: "0 sats accrued · next in 10m" promised a payment that never came. */
const IDLE: Record<StreamIdle, string> = {
  channel: "waiting for the show's live channel, nothing is counted yet",
  payee: 'nobody to pay for this part yet',
  paid: 'this part is paid already',
  nothing: 'nothing to pay for this part',
  music: 'per track is only for music, and this has no songs. To stream it per minute: the ⋯ menu, then ≋\u00a0STREAM',
  nosong: 'per track is only for music, so this part pays only if a song comes next',
};

/**
 * What is owed, and what the block that plays adds to it at its end. The two are never one
 * number: "0 sats accrued" for a whole song, and then 100 sats go out, reads as a payment that
 * nobody announced.
 */
function owedText(s: StreamingStatus): string {
  const sats = (n: number) => `${n.toLocaleString()} sat${n === 1 ? '' : 's'}`;
  // Only "no songs" can stand beside sats that wait: minutes from before the change to per track.
  if (s.idle) return `${s.accruedSats ? `${sats(s.accruedSats)} accrued · ` : ''}${IDLE[s.idle]}`;
  if (!s.endSats) return `${sats(s.accruedSats)} accrued`;
  const ends = s.settlesOnBlockChange ? 'the block changes' : ENDS[s.ends];
  return `${s.accruedSats ? `${sats(s.accruedSats)} accrued · ` : ''}${sats(s.endSats)} when ${ends}`;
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
  const now = amountNow(status);
  // Per track in an item without music. "Streaming" beside a sum would say that money goes out.
  const songless = status.idle === 'music';
  const usd = live && !songless ? streamUsdLabel(now.unit, now.sats, usdPerBtc) : null;

  if (!status.active && !status.lastError && !status.short) return null;

  const mins = Math.ceil(status.msUntilSettle / 60_000);
  // A resolved rate of 0 means streaming is OFF for what's playing, so the only
  // reason this component is on screen is a settle that failed on the way out —
  // turning streaming off force-settles the time already listened, and that
  // last payment can fail like any other. Saying "streaming 0 sats/min" there
  // claims a live rate for a show that has none; it also read identically for a
  // show still streaming at 10 that had merely given up, which is the one
  // distinction this line has to make.
  const off = status.ratePerMin === 0;
  return (
    <div className={`text-[11px] ${className}`}>
      <span className={songless ? 'text-muted' : 'text-bolt'}>
        {off
          ? '≋ streaming off for this show'
          : songless
          ? '≋ not streaming'
          : status.active
            ? `≋ streaming ${now.label}`
            : `≋ streaming paused · ${now.label}`}
      </span>
      {usd && <span className="text-muted tabular-nums" data-stream-usd> {usd}</span>}
      {status.active && (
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
          {/* A window for a guest or for another podcast has a name too, and per track it gets nothing here. */}
          {status.currentTrack && !songless && <> · to <span className="text-bone">{status.currentTrack}</span></>}
          {' · '}
          {owedText(status)}
          {status.settling
            ? ' · sending…'
            /* `owedText` names the moment and the sum of a block that pays at its end, or why there is none. */
            : status.endSats || status.idle
            ? null
            /* A live block settles when the host moves on, which is minutes
               sooner than the interval — so showing the interval countdown
               answers "when does my money move?" with a number that is almost
               never the answer. Name the edge instead. */
            : status.settlesOnBlockChange
              ? ' · sends when the block changes'
              // Per track, nothing goes out while nothing is owed.
              : status.mode === 'track' && !status.accruedSats
              ? null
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
      {/* Not a warning: the others got theirs and streaming goes on, so it has no colour of its own. */}
      {status.short && <div className="text-muted mt-0.5 break-words" data-stream-short>{status.short}</div>}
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
  const now = amountNow(s);
  const songless = s.idle === 'music';
  const usd = live && !songless ? streamUsdLabel(now.unit, now.sats, usdPerBtc) : null;

  // Costs a streaming-off user nothing at all. Per track in an item without music is off too: this
  // mark says that money goes out, and the fullscreen player's line says why none does. Minutes from
  // before the change to per track still go out, so the mark stays until they are sent.
  if ((!s.active || (songless && !s.accruedSats && !s.settling)) && !s.stopped && !s.lastError) return null;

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
        (songless ? 'Not streaming' : `Streaming ${now.label}`)
        + (usd ? ` ${usd}` : '')
        + ` · ${owedText(s)}`
        + (s.currentTrack && !songless ? ` · to ${s.currentTrack}` : '')
        + (s.settling ? ' · sending…' : '')
      }
    >
      {/* Per track, nothing is owed before the end: a bare 0 for a whole song says that it is free. With
          no amount to come either (a gap, a part that is paid, a silent channel) the mark stands alone. */}
      {s.mode === 'track' && !s.accruedSats ? (s.endSats ? `≋ ${s.endSats.toLocaleString()}/track` : '≋') : `≋ ${s.accruedSats}`}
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
    const shows = storage.streaming.showsExplicitlyOn();
    const pays = amountWords();
    if (storage.streaming.isOn() && pays) return `on · ${pays}`;
    // On with both amounts off pays nothing, so it does not say "on" alone.
    const off = storage.streaming.isOn() ? 'on, both amounts off' : 'off';
    return shows > 0 ? `${off} · ${shows} ${shows === 1 ? 'show' : 'shows'} on` : off;
  };
  const [text, setText] = useState(read);
  useEffect(() => subscribeStreamRate(() => setText(read())), []);
  return text;
}

/**
 * The line under the menu's switch. It says what ON pays before the press, and it never says
 * "nothing" while a show with its own setting still streams, whatever the switch says.
 */
function menuRowWords(on: boolean, pays: string, shows: number): string {
  const n = `${shows} ${shows === 1 ? 'show' : 'shows'}`;
  // Off, with both amounts off: ON starts the shows with a pick of their own, and nothing else.
  const starts = !on && !pays && !shows ? storage.streaming.showsExplicitlyOn(true) : 0;
  if (starts) return `When on: ${starts === 1 ? '1 show with a setting of its own streams' : `${starts} shows with settings of their own stream`}`;
  if (!pays) return shows > 0 ? `Both amounts are off, but ${n} still ${shows === 1 ? 'streams' : 'stream'}` : 'Both amounts are off: pays nothing';
  if (on) return `Pays ${pays}`;
  return `When on: ${pays}${shows > 0 ? `. Already on for ${n}` : ''}`;
}

/** What the default pays: "10 sats/min" or "100 sats/track", or '' with both amounts off. */
function amountWords(): string {
  const mode = storage.streaming.getMode();
  if (mode === 'none') return '';
  return mode === 'track'
    ? `${storage.streaming.getAmountRemembered().toLocaleString()} sats/track`
    : `${storage.streaming.getRemembered().toLocaleString()} sats/min`;
}

/**
 * "Streaming sats" in the account menu (Chad, 2026-12-29: "We also have room to add some other
 * main items that a user might need quickly"). THE SAME stored switch as the first row of
 * `<StreamRate>`, never a second one. A press can start payments, so the line under it says
 * what ON pays before the press, and what it pays after it.
 *
 * Only for a wallet that was there when the menu opened: a row that comes in while the menu
 * is open (a wallet that reconnects at a page load) would move under a finger.
 */
export function StreamMenuRow() {
  const [, bump] = useState(0);
  useWalletChange(() => bump((n) => n + 1));
  useEffect(() => subscribeStreamRate(() => bump((n) => n + 1)), []);
  const [hadWallet] = useState(() => !!pickRail());
  if (!hadWallet || !pickRail()) return null;
  const on = storage.streaming.isOn();
  return (
    <MenuRowFrame
      id="streaming"
      role="menuitemcheckbox"
      checked={on}
      onClick={() => storage.streaming.setOn(!on)}
      glyph="≋"
      glyphClass="text-bolt"
      label="Streaming sats"
      value={menuRowWords(on, amountWords(), storage.streaming.showsExplicitlyOn())}
      note={storage.streaming.isEphemeral() ? 'Not saved: a reload undoes it.' : undefined}
      trailing={<OnOffBox on={on} tone="bolt" />}
    />
  );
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

/** One receiver of the list: all that it missed. */
interface MissedLine { name: string; sats: number; times: number; where: string[]; why: string; ts: number }
function missedLines(shares: readonly MissedShare[]): MissedLine[] {
  const byReceiver = new Map<string, MissedLine>();
  // Newest first, so the first share of a receiver says why, and when it was the last time.
  for (const m of shares) {
    const { to, sats, bucket } = missedParts(m)!;
    const { item, payees, savedMs } = m.balance;
    const where = [item!.podcast.title, payees?.[bucket]?.title].filter(Boolean).join(' · ') || 'a show';
    const key = [to.address, to.customKey, to.customValue].join('|');
    const line = byReceiver.get(key) ?? { name: payeeLineName(to as Parameters<typeof payeeLineName>[0]), sats: 0, times: 0, where: [], why: missedWhy(m.why), ts: savedMs };
    line.sats += sats;
    line.times += m.times;
    if (!line.where.includes(where)) line.where.push(where);
    byReceiver.set(key, line);
  }
  return [...byReceiver.values()].sort((a, b) => b.sats - a.sats);
}

/**
 * The shares of streamed payments that did not arrive, and one button that tries them all one time (alpha).
 *
 * One button for the whole list, and none for each line: after the press they are off the list, whatever came of
 * it, and the screen says so one time (Chad, 2027-01-01). Only what the wallet has too few sats for stays.
 * Nothing missed and nothing to say: no box at all.
 */
export function MissedRow({ npub }: { npub?: string | null }) {
  const [shares, setShares] = useState<MissedShare[]>([]);
  const [{ trying, said }, setStatus] = useState(missedStatus);
  useEffect(() => {
    const read = () => { setShares(storage.streamMissed.list(npub)); setStatus(missedStatus()); };
    read();
    return subscribeStreaming(read);
  }, [npub]);
  useEffect(() => forgetTried, []);
  if (!shares.length && !trying && !said) return null;

  const lines = missedLines(shares);
  const sats = (n: number) => `${n.toLocaleString()} sat${n === 1 ? '' : 's'}`;
  const clear = () => { storage.streamMissed.take(npub); forgetTried(); setShares([]); setStatus(missedStatus()); };
  return (
    <>
      <MenuRowFrame
        id="missed"
        glyph="↻"
        glyphClass="text-bolt"
        label="Did not arrive"
        value={trying ? 'Trying them again…' : lines.length ? `${sats(lines.reduce((n, l) => n + l.sats, 0))} · ${lines.length} recipient${lines.length === 1 ? '' : 's'}` : 'The list is empty'}
      />
      <UnderRow>
        {lines.length > 0 && (
          <ul data-missed-list className="space-y-2.5">
            {lines.map((l, i) => (
              <li key={i} className="text-xs">
                <span className="flex items-baseline gap-2">
                  <span className="truncate flex-1 min-w-0">{l.name}</span>
                  <span className="shrink-0 tabular-nums text-bolt">{sats(l.sats)}</span>
                </span>
                <span className="block text-muted break-words">
                  {l.where[0]}{l.where.length > 1 && ` and ${l.where.length - 1} more`} · {l.why} · {l.times > 1 && `${l.times} times, last `}{timeAgo(Math.floor(l.ts / 1000))}
                </span>
              </li>
            ))}
          </ul>
        )}
        <p role="status" data-missed-said className={`text-xs break-words ${said && lines.length ? 'mt-3' : ''}`}>{said}</p>
        {lines.length > 0 && (
          <>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <button type="button" className="btn-bolt min-h-11 disabled:opacity-40" disabled={trying} onClick={() => tryMissedAgain(npub ?? null)}>Try all again once</button>
              <button type="button" className="btn-ghost min-h-11 disabled:opacity-40" disabled={trying} onClick={clear}>Clear</button>
            </div>
            <p className="mt-2 text-[11px] text-muted">Each one is tried one time, and then it is off the list, also when it fails again. If your wallet has too few sats or too little budget for one, it stays.</p>
          </>
        )}
      </UnderRow>
    </>
  );
}
