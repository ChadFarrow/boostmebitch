'use client';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  localMentionCandidates,
  indexMentionCandidates,
  mergeMentionCandidates,
  warmMentionCandidates,
  MIN_MENTION_QUERY,
  type MentionCandidate,
} from '@/lib/nostr/mention-search';
import { parseNpubInput, looksLikeSecretKey } from '@/lib/nostr/npub-input';
import { MAX_MENTION_NPUBS, type MentionNpub } from '@/lib/nostr/mention-tags';
import { fetchProfilesFor } from '@/lib/nostr';
import { storage } from '@/lib/storage';
import { shortNpub } from '@/lib/nostr/profile-metadata';
import { Avatar } from './avatar';

/** How long a keystroke waits before the index is asked. */
const SEARCH_DEBOUNCE_MS = 200;

/** Tallest the candidate list may be when there is room for it. */
const LIST_MAX_H = 224;
/** Below this, a side has no usable room — roughly two 44px rows. */
const LIST_MIN_H = 96;
/** Breathing room between the list and the edge of the visible viewport. */
const LIST_GUTTER = 8;

/**
 * The boostagram's character budget, and the default only because the boost
 * modals were this component's only callers first. It is a LIGHTNING limit —
 * the keysend TLV and the LNURL comment both carry the message — so any caller
 * that is not sending sats should pass its own.
 *
 * **The binding constraint is the KEYSEND rail, not LNURL, and the obvious
 * reading has it backwards.** An LNURL leg parks the whole untruncated message
 * in BoostBox (`buildPayload`, `lib/v4v/boostbox.ts`) and the LUD-21 comment
 * carries an `rss::payment` URL pointing at that record — so the prose inside
 * the comment is a SECOND copy, and `buildLnurlComment` clipping it against a
 * tight `commentAllowed` is not a data loss. A keysend leg has no such record:
 * TLV 7629169 is the only copy, and it rides in the BOLT 4 onion, whose
 * 1300-byte hop-payload region is shared by every hop on the route.
 *
 * Measured against a realistic boostagram — the fixed fields alone are 660
 * bytes, because `sender_id` is 64 hex chars and the three guids are 36 each,
 * and `,"nostr":false` is 14 — 200 characters serialize to 860 bytes and 250 to
 * 910. The extra 50 cost roughly one hop of routing headroom. That is what puts
 * this at 250 and not at the 639 BoostBox budgets against, or the 500 a generous
 * `commentAllowed` would take: those are LNURL numbers and the keysend rail
 * never sees them.
 *
 * 250 is also what StableKraft, ITDV-Lightning and TRM-Lightning use. That is
 * the tie-break between two affordable numbers, not the reason for either.
 */
export const BOOSTAGRAM_MAX = 250;

/**
 * Tallest the box may grow before it starts to scroll.
 *
 * The height is driven by the CONTENT, not by `textareaRows`, because a fixed
 * two-row box showed a 250-character boostagram two lines at a time: the
 * sender could not read back what they were about to pay for. `textareaRows`
 * survives as the MINIMUM — `height: auto` on a textarea resolves to the
 * `rows` height, and `scrollHeight` is never less than that — so an empty box
 * still looks the way each caller asked for.
 *
 * The cap is here rather than left open because `maxLength` is a per-caller
 * number: the boostagram's is 250, and `<NoteCard>`'s reply composer passes
 * 2000, which uncapped would push its own send button off the screen.
 */
const MAX_TEXTAREA_H = 240;

/**
 * The default for `feedNpubs`, hoisted out of the destructure because a default
 * written there is a NEW ARRAY ON EVERY RENDER.
 *
 * `feedNpubs` is a dependency of the local-tier effect below, so a fresh
 * identity re-runs that effect on every render — and its idle branch calls
 * `setRows([])`, which is also a new array, so React never bails out of the
 * update. Render → effect → setState → render, until React gives up with
 * "Maximum update depth exceeded" and the tab spins.
 *
 * It is invisible to the two boost modals, which pass a `useMemo`'d list. It
 * was NOT invisible to `<NoteCard>`'s reply composer, which passes none: 847
 * loop errors were measured on one page load with a composer open. Nothing on
 * screen says so — the composer renders and types normally — which is why it
 * sat there. `<LiveChat>` passes none either.
 */
const NO_FEED_NPUBS: readonly MentionNpub[] = [];

/** Longest `@…` run the picker still treats as a name being typed. */
const MAX_MENTION_QUERY_CHARS = 40;
/** Most spaces a name being typed may contain — "Sir TJ The Wrathful" is 3. */
const MAX_MENTION_QUERY_SPACES = 3;

/**
 * The `@…` immediately before the caret, if the caret is inside one.
 *
 * A SPACE DOES NOT END THE QUERY. Display names have spaces, and a query that
 * stopped at the first one meant "@Sir" was as far as anybody could narrow:
 * with a dozen follows called "Sir …", the one you wanted sorted below the
 * eight-row cap or under the keyboard, and typing "@Sir T" closed the list.
 * Bounded by characters and spaces instead, and `open` shows a spaced query
 * only when it has rows, so prose typed after an `@` closes the list rather
 * than announcing "Nobody here".
 *
 * `picked` are the names already attached. `pick` writes `@name ` into the
 * text, so without this every word typed after a picked mention would re-open
 * the picker on "name great show".
 */
function activeMention(
  value: string,
  caret: number,
  picked: readonly string[],
): { q: string; start: number } | null {
  const upto = value.slice(0, caret);
  // An '@' only opens a mention at the start of the text or after whitespace,
  // so an email address and a nip05 in prose do not turn into a picker.
  const m = /(?:^|\s)@([^\s@][^\n@]*|)$/.exec(upto);
  if (!m) return null;
  const q = m[1];
  if (q.length > MAX_MENTION_QUERY_CHARS) return null;
  if ((q.match(/ /g)?.length ?? 0) > MAX_MENTION_QUERY_SPACES) return null;
  const lower = q.toLowerCase();
  for (const name of picked) {
    const n = name.toLowerCase();
    if (lower.length > n.length && lower.startsWith(n)) return null;
  }
  return { q, start: caret - q.length - 1 };
}

/** Whether the index answered at all — the two empties are not the same. */
type IndexState = 'idle' | 'searching' | 'answered' | 'unavailable';

export function MessageInput({
  value,
  onChange,
  mentions = [],
  onMentionsChange,
  feedNpubs = NO_FEED_NPUBS,
  willNotify = true,
  label = 'Boostagram',
  labelHidden = false,
  placeholder = 'optional message…',
  maxLength = BOOSTAGRAM_MAX,
  textareaRows = 2,
  onEnter,
}: {
  value: string;
  onChange: (v: string) => void;
  /** People the sender has attached. Identity lives here, not in the text. */
  mentions?: MentionNpub[];
  onMentionsChange?: (m: MentionNpub[]) => void;
  /** The npubs the boosted feed declares for itself — the first candidates. */
  feedNpubs?: readonly MentionNpub[];
  /**
   * Will these mentions actually reach anybody? False when the note will be
   * signed by the site (signed out, or the share picker set to Anonymous), in
   * which case they appear in the note body and carry no `p` tag.
   */
  willNotify?: boolean;
  /**
   * The four presentation props, defaulted to what the boost modals had
   * inline, so this file's move out of `boost-modal/` changed nothing for them.
   *
   * `maxLength` IS NOT COSMETIC and is the reason it is a prop at all. 250 is
   * the boostagram's budget — a keysend TLV and an LNURL comment both have to
   * carry it — and it has nothing to say about a Nostr reply, which is a
   * kind:1 like any other. A reply inheriting it would truncate people's
   * sentences for a limit that does not apply to them.
   */
  label?: string;
  /**
   * Keep the label for a screen reader and take its space back.
   *
   * For a composer sitting in a column with a scrolling list above it — the
   * live chat — a visible caption costs a line of the messages it is a caption
   * for. The label element stays, because the box still needs an accessible
   * name and `aria-label` on a `combobox` is the weaker way to give it one.
   */
  labelHidden?: boolean;
  placeholder?: string;
  maxLength?: number;
  /** Named to avoid the `rows` candidate list below. */
  textareaRows?: number;
  /**
   * Enter submits, and the picker gets first refusal on the key.
   *
   * Enter-to-send belongs to the caller and the candidate list belongs here,
   * and they want the same key: while the list is open Enter picks the
   * highlighted person, and only a closed list lets Enter send. A caller cannot
   * make that call — `open` is this component's state and nothing publishes it
   * — so a caller that handled the key itself would send a half-typed message
   * the moment the sender chose somebody. Shift+Enter is always a newline.
   *
   * Omit it and Enter keeps inserting a newline, which is what the boost modals
   * and `<NoteCard>`'s reply composer already do.
   */
  onEnter?: () => void;
}) {
  const id = useId();
  const listId = useId();
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const [caret, setCaret] = useState(0);
  // WHERE THE LIST GOES, measured rather than assumed. See the effect below.
  const [placement, setPlacement] = useState<'below' | 'above'>('below');
  const [listMaxH, setListMaxH] = useState(LIST_MAX_H);
  const [rows, setRows] = useState<MentionCandidate[]>([]);
  const [indexState, setIndexState] = useState<IndexState>('idle');
  const [active, setActive] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const pickable = !!onMentionsChange;

  const pickedNames = useMemo(
    () => mentions.flatMap((m) => (m.name ? [m.name] : [])),
    [mentions],
  );
  const trigger = useMemo(
    () => (pickable ? activeMention(value, caret, pickedNames) : null),
    [pickable, value, caret, pickedNames],
  );
  const q = trigger?.q ?? '';

  /**
   * A pasted secret key, refused BEFORE any decode or fetch.
   *
   * `looksLikeSecretKey` is a prefix test that never decodes, so a truncated
   * paste is caught and this component never holds the key. The refusal is
   * RENDERED rather than a silent no-op: retyping is as dangerous as the first
   * paste, and a key that reaches a third party cannot be recalled. Checked
   * against the whole field, not just the `@…` run, because the dangerous case
   * is a paste anywhere in the box.
   */
  const secretHit = useMemo(() => looksLikeSecretKey(value), [value]);

  const full = mentions.length >= MAX_MENTION_NPUBS;

  /**
   * Warm the follow list's names ONCE, the first time the picker actually
   * opens. One batched call for the whole list — never a fetchProfile per
   * candidate.
   *
   * Two gates, and neither is optional.
   *
   * `trigger`, not `pickable`: `pickable` is `!!onMentionsChange`, a constant
   * for this component's lifetime, so gating on it warmed on MODAL MOUNT — a
   * follow-list-wide kind:0 query fired at everyone who opened the boost modal,
   * including the large majority who never type `@`. `mention-search.ts` says
   * it in its own docblock: call it when the picker opens.
   *
   * `warmed`, a ref rather than state: `fetchProfilesFor` has no in-flight
   * coalescing and opens a fresh pool subscription per call, and relays answer
   * an oversized fan-out by dropping the overflow in SILENCE. So a repeat is
   * not merely wasteful, it degrades the answer. A ref because latching it must
   * not itself cause a render.
   */
  const warmed = useRef(false);
  useEffect(() => {
    if (!trigger || warmed.current) return;
    warmed.current = true;
    void warmMentionCandidates(feedNpubs);
  }, [trigger, feedNpubs]);

  /**
   * Keep the arrow-key selection visible.
   *
   * The list is `max-h-56 overflow-y-auto`, so past the fifth row the highlight
   * moved onto a row nobody could see: arrowing down looked like it had stopped
   * working, and Enter then picked someone off screen.
   *
   * Scrolls the LIST's own `scrollTop` rather than calling
   * `el.scrollIntoView()`. That helper walks up and scrolls every scrollable
   * ancestor, and this list lives inside a modal body that scrolls — so it
   * would shift the whole form under the sender while they were choosing.
   * Touching one element's scrollTop cannot move anything else.
   *
   * `getElementById` rather than a `querySelector` on the ref: `useId()`
   * produces ids containing `:`, which is not a valid bare CSS selector.
   */
  const listRef = useRef<HTMLUListElement>(null);
  useEffect(() => {
    const list = listRef.current;
    if (!list || !rows.length) return;
    const el = document.getElementById(`${listId}-${active}`);
    if (!el || !list.contains(el)) return;
    const top = el.offsetTop;
    const bottom = top + el.offsetHeight;
    // Minimal move, and it handles the ArrowUp-from-the-top wrap too: the last
    // row is below the viewport, so the second branch scrolls straight to it.
    if (top < list.scrollTop) list.scrollTop = top;
    else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
  }, [active, rows, listId]);

  // Local tier: synchronous, every keystroke, no network.
  useEffect(() => {
    if (!pickable || dismissed || secretHit || full || q.length < MIN_MENTION_QUERY) {
      // `prev` when it is already empty, never a fresh `[]`. The stable default
      // above stops this effect re-running on every render, and this stops the
      // loop reforming if a future caller passes an inline array literal —
      // which is the natural thing to write and costs nothing to survive.
      setRows((prev) => (prev.length ? [] : prev));
      setIndexState('idle');
      return;
    }
    setRows(localMentionCandidates(q, feedNpubs));
    setActive(0);
  }, [pickable, dismissed, secretHit, full, q, feedNpubs]);

  // Index tier: debounced, merged UNDER the local rows.
  useEffect(() => {
    if (!pickable || dismissed || secretHit || full || q.length < MIN_MENTION_QUERY) return;
    let live = true;
    setIndexState('searching');
    const t = setTimeout(async () => {
      const found = await indexMentionCandidates(q);
      if (!live) return;
      // null is "no answer", [] is "answered, nobody by that name". Rendering
      // them the same way would tell somebody their friend is not on nostr
      // because a service was down.
      setIndexState(found ? 'answered' : 'unavailable');
      if (found) setRows((prev) => mergeMentionCandidates(prev, found, q));
    }, SEARCH_DEBOUNCE_MS);
    return () => { live = false; clearTimeout(t); };
  }, [pickable, dismissed, secretHit, full, q]);

  const syncCaret = useCallback(() => {
    const el = areaRef.current;
    if (el) setCaret(el.selectionStart ?? 0);
  }, []);

  /**
   * Grow the box to fit the message.
   *
   * `height: auto` first, so a DELETION shrinks it back — `scrollHeight` is
   * measured against the height the element currently has, so measuring
   * without the reset only ever ratchets upward.
   *
   * `offsetHeight - clientHeight` is the border, which `scrollHeight` leaves
   * out while `box-sizing: border-box` counts it. Omitting it makes the box one
   * border short of its own content, so every line typed leaves a scrollbar in
   * a box that looks like it has room.
   *
   * `useEffect`, not `useLayoutEffect`: this is a client component that Next
   * still renders on the server, and the value is empty on the mount that
   * matters, so there is nothing to flash.
   */
  useEffect(() => {
    const el = areaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const border = el.offsetHeight - el.clientHeight;
    el.style.height = `${Math.min(el.scrollHeight + border, MAX_TEXTAREA_H)}px`;
  }, [value]);

  /**
   * Attach somebody, and put their NAME in the text — not their npub.
   *
   * A bech32 npub is 63 characters against this field's 250, and the same
   * string becomes the boostagram TLV message and the LNURL comment, where
   * `buildLnurlComment` truncates it against the recipient's `commentAllowed`
   * with nothing reporting that it did. A `nostr:npub…` clipped mid-string is a
   * mangled identifier on the wire. The identifier only ever enters the note
   * body, added by `withMentions` at publish time from `mentions`.
   */
  function pick(c: MentionCandidate) {
    if (!onMentionsChange || !trigger) return;
    const before = value.slice(0, trigger.start);
    const after = value.slice(caret);
    const inserted = `@${c.name} `;
    const next = `${before}${inserted}${after}`;
    onChange(next);
    if (!mentions.some((m) => m.pubkey === c.pubkey)) {
      // `name` is carried so `inlineMentions` can put the identifier back
      // exactly where this wrote `@name`. It never reaches the boostagram —
      // only `msg` does, and that keeps the short readable name.
      onMentionsChange([...mentions, { npub: c.npub, pubkey: c.pubkey, name: c.name }]);
    }
    setRows([]);
    setIndexState('idle');
    requestAnimationFrame(() => {
      const el = areaRef.current;
      if (!el) return;
      const pos = before.length + inserted.length;
      el.focus();
      el.setSelectionRange(pos, pos);
      setCaret(pos);
    });
  }

  /** Attach a pasted npub / nprofile / profile URL, name resolved after. */
  function attachPasted() {
    if (!onMentionsChange || secretHit) return;
    const parsed = parseNpubInput(q);
    if (!parsed || mentions.some((m) => m.pubkey === parsed.pubkey)) return;
    const cached = storage.profile.get(parsed.pubkey);
    pick({
      pubkey: parsed.pubkey,
      npub: parsed.npub,
      name: cached?.display_name?.trim() || cached?.name?.trim() || shortNpub(parsed.npub),
      source: 'index',
    });
    // Resolve the name for the chip. Failure costs a label, never the mention.
    if (!cached) void fetchProfilesFor([parsed.pubkey]).catch(() => {});
  }

  const pastedNpub = pickable && !secretHit && !full ? parseNpubInput(q) : null;
  // A query with a space in it is as likely to be prose as a name, so it keeps
  // the list open only while somebody matches — no "Searching…", no "Nobody".
  const spaced = q.includes(' ');
  const open = pickable && !secretHit && !!trigger && q.length >= MIN_MENTION_QUERY &&
    (rows.length > 0 || (!spaced && (!!pastedNpub || indexState !== 'idle')));

  function onKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (!open) {
      // The list is closed, so Enter is the caller's. See `onEnter`.
      if (onEnter && e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); onEnter(); }
      return;
    }
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive((i) => (i + 1) % Math.max(rows.length, 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((i) => (i - 1 + rows.length) % Math.max(rows.length, 1)); }
    else if (e.key === 'Enter' && rows[active]) { e.preventDefault(); pick(rows[active]); }
    else if (e.key === 'Enter' && pastedNpub && !rows.length) { e.preventDefault(); attachPasted(); }
    else if (e.key === 'Escape') { e.preventDefault(); setDismissed(true); }
  }

  // PUT THE LIST WHERE THERE IS ACTUALLY ROOM, against the VISUAL viewport.
  //
  // It hung below the textarea at a fixed 224px, which is fine on a desktop and
  // wrong on the device this feature is mostly used from. Reported from an
  // iPhone: the on-screen keyboard covered all but the first row and a sliver
  // of the second, and `<TabBar>`'s dock took what the keyboard left. Both are
  // bottom-anchored, so "below the input" is the one place a phone has no space.
  //
  // `window.visualViewport` is the part that has to be right. `innerHeight` does
  // NOT shrink when the iOS keyboard opens — the layout viewport is unchanged
  // and only the VISUAL one contracts — so measuring against it would compute a
  // comfortable gap that is entirely underneath the keyboard, which is exactly
  // the bug. `offsetTop` is included because the visual viewport can also be
  // scrolled within the layout one.
  //
  // It re-measures on `resize` AND `scroll` of that viewport because iOS
  // ANIMATES the keyboard: the first event arrives with the keyboard part-way
  // up, so a single measurement settles on a height that is briefly right and
  // then wrong. That is the "it still moved up for a bit" half.
  //
  // NOT THE SAME QUESTION AS `lib/keyboard-inset.ts`, which reads the same API
  // and should not be folded into this. That module answers "how much of the
  // layout viewport is covered" and publishes it as `--kb-inset` so a FIXED
  // dock can park behind the keyboard. This one answers "which side of this
  // particular input has room for a 224px list", which is a question about an
  // element's rect and has a different answer for every caller. Sharing the
  // number would tie a dropdown's placement to a dock's transform.
  useEffect(() => {
    if (!open) return;
    if (typeof window === 'undefined') return;
    const measure = () => {
      const el = areaRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const vv = window.visualViewport;
      const top = vv ? vv.offsetTop : 0;
      const bottom = vv ? vv.offsetTop + vv.height : window.innerHeight;
      const below = bottom - rect.bottom - LIST_GUTTER;
      const above = rect.top - top - LIST_GUTTER;
      // Prefer below — it is where a dropdown belongs and where the eye goes —
      // and flip only when that side genuinely cannot show a usable list AND
      // the other side is better. A flip that gains nothing is just a jump.
      const flip = below < LIST_MIN_H && above > below;
      setPlacement(flip ? 'above' : 'below');
      setListMaxH(Math.max(LIST_MIN_H, Math.min(LIST_MAX_H, flip ? above : below)));
    };
    measure();
    const vv = window.visualViewport;
    vv?.addEventListener('resize', measure);
    vv?.addEventListener('scroll', measure);
    window.addEventListener('resize', measure);
    return () => {
      vv?.removeEventListener('resize', measure);
      vv?.removeEventListener('scroll', measure);
      window.removeEventListener('resize', measure);
    };
    // `value` because the box GROWS as it is typed into: the rect this measured
    // against moves down a line at a time, and a stale `listMaxH` is a list
    // that runs off the bottom of the visual viewport it was sized to fit.
  }, [open, rows.length, value]);

  return (
    <div>
      <label
        htmlFor={id}
        className={labelHidden ? 'sr-only' : 'text-[11px] uppercase tracking-widest text-muted'}
      >
        {label}
      </label>
      <div className="relative">
        <textarea
          id={id}
          ref={areaRef}
          className="input mt-1.5 resize-none overflow-y-auto"
          rows={textareaRows}
          style={{ maxHeight: MAX_TEXTAREA_H }}
          maxLength={maxLength}
          value={value}
          onChange={(e) => {
            onChange(e.target.value);
            setCaret(e.target.selectionStart ?? 0);
            setDismissed(false);
          }}
          onKeyDown={onKeyDown}
          onKeyUp={syncCaret}
          onClick={syncCaret}
          role={pickable ? 'combobox' : undefined}
          aria-expanded={pickable ? open : undefined}
          aria-controls={pickable && open ? listId : undefined}
          aria-autocomplete={pickable ? 'list' : undefined}
          aria-activedescendant={open && rows[active] ? `${listId}-${active}` : undefined}
          placeholder={pickable ? `${placeholder} @ to mention` : placeholder}
        />

        {open && (
          <ul
            ref={listRef}
            id={listId}
            role="listbox"
            aria-label="Mention someone"
            style={{ maxHeight: listMaxH }}
            className={`absolute z-10 w-full overflow-y-auto overscroll-contain rounded border border-line bg-ink shadow-lg ${
              placement === 'above' ? 'bottom-full mb-1' : 'top-full mt-1'
            }`}
          >
            {rows.map((c, i) => (
              <li key={c.pubkey} id={`${listId}-${i}`} role="option" aria-selected={i === active}>
                {/* min-h rather than padding: WCAG 2.5.8 wants 24x24, and a row
                    that merely looks tall enough is the violation nobody spots
                    in review. */}
                <button
                  type="button"
                  className={`flex min-h-[44px] w-full items-center gap-2 px-2 text-left text-sm ${
                    i === active ? 'bg-bone/10' : ''
                  }`}
                  // onMouseDown, not onClick: the textarea loses focus on
                  // mousedown and the list unmounts before a click ever lands.
                  onMouseDown={(e) => { e.preventDefault(); pick(c); }}
                  onMouseEnter={() => setActive(i)}
                >
                  <Avatar pubkey={c.pubkey} picture={c.picture} name={c.name} className="h-6 w-6 shrink-0 rounded-full" />
                  <span className="truncate text-bone">{c.name}</span>
                  <span className="ml-auto shrink-0 font-mono text-[11px] text-muted">
                    {c.source === 'feed' ? 'on this feed' : c.source === 'follow' ? 'you follow' : shortNpub(c.npub, 5)}
                  </span>
                </button>
              </li>
            ))}

            {pastedNpub && !rows.length && (
              <li role="option" aria-selected>
                <button
                  type="button"
                  className="flex min-h-[44px] w-full items-center gap-2 px-2 text-left text-sm"
                  onMouseDown={(e) => { e.preventDefault(); attachPasted(); }}
                >
                  <span className="truncate text-bone">Mention {shortNpub(pastedNpub.npub)}</span>
                </button>
              </li>
            )}

            {!rows.length && !pastedNpub && (
              <li className="px-2 py-2 text-xs text-muted">
                {indexState === 'searching' ? 'Searching…'
                  // The two empties, said differently on purpose. "Nobody here"
                  // is a claim about a corpus of people who have posted a boost
                  // — never about who exists on nostr.
                  : indexState === 'unavailable'
                    ? "Can't reach the directory — paste an npub instead."
                    : 'Nobody here by that name. Paste an npub to mention anyone.'}
              </li>
            )}
          </ul>
        )}
      </div>

      {secretHit && (
        <p className="mt-1.5 flex items-start gap-2 rounded border border-red-400/50 bg-red-400/5 px-3 py-2 text-xs text-red-300">
          <span aria-hidden className="shrink-0">⚠</span>
          <span>
            That is a <strong>secret key</strong>. Nothing was looked up and nothing was
            sent anywhere. Clear the box, and paste an <code className="font-mono">npub</code>{' '}
            instead — never an <code className="font-mono">nsec</code>.
          </span>
        </p>
      )}

      {pickable && mentions.length > 0 && (
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
          {mentions.map((m) => (
            <button
              key={m.pubkey}
              type="button"
              className="flex min-h-[24px] items-center gap-1 rounded-full border border-line px-2 text-[11px] text-muted hover:text-bone"
              onClick={() => onMentionsChange?.(mentions.filter((x) => x.pubkey !== m.pubkey))}
              aria-label={`Remove mention of ${storage.profile.get(m.pubkey)?.name ?? shortNpub(m.npub)}`}
            >
              <span className="truncate">
                @{storage.profile.get(m.pubkey)?.display_name?.trim()
                  || storage.profile.get(m.pubkey)?.name?.trim()
                  || shortNpub(m.npub, 5)}
              </span>
              <span aria-hidden>×</span>
            </button>
          ))}
          {/* A guard that withholds must SAY it withholds. Signed out or
              Anonymous, the note is signed by the site's own identity, and a
              sender-chosen `p` tag there would let one unauthenticated request
              notify strangers from a verified name. The mention still appears
              in the note; it just does not ring anybody. Silence here would be
              indistinguishable from the picker being broken. */}
          {!willNotify && (
            <span className="w-full text-[11px] text-muted">
              Mentions will show in the note but won&apos;t notify anyone unless you post as
              yourself.
            </span>
          )}
        </div>
      )}
    </div>
  );
}
