'use client';
import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Event } from 'nostr-tools';
import { subscribeLiveChat, publishLiveChat, LIVE_STREAM_RELAYS } from '@/lib/nostr';
import { fetchProfilesFor } from '@/lib/nostr';
import { parseZapReceipt, zapperIsProven, zapSats } from '@/lib/nostr/zap-receipt';
import { zapConfirmed } from '@/lib/nostr/zap-request';
import { useZapSigners } from '@/lib/use-zap-signers';
import type { ProfileMetadata } from '@/lib/nostr/auth';
import { storage } from '@/lib/storage';
import { useApp } from '@/lib/store';
import { getErrorMessage } from '@/lib/util';
import { fmtClock, mentionedPubkeys, renderNostrText } from '@/lib/format';
import { Avatar } from './avatar';
import { BlockButton } from './block-button';
import { MessageInput } from './message-input';
import type { MentionNpub } from '@/lib/nostr/mention-tags';

const MAX_MESSAGES = 200;
/** How long a new author waits for the rest of its burst before the one
 *  profile query (see the profile effect in `<LiveChat>`). */
const PROFILE_BATCH_MS = 250;
/** The most MENTIONED people one profile query names, after everybody who wrote. A
 *  single message can mention hundreds, and a relay that refuses a query that large
 *  would leave the people who wrote with no name. */
const PROFILE_MENTIONS_MAX = 100;

/**
 * Longest message the composer accepts.
 *
 * A kind:1311 has no protocol limit and this is not a boostagram — no TLV and
 * no LNURL comment carries it — so the number is ours: a chat panel is narrow
 * and a wall of text buries the room. It caps what the sender TYPES. The
 * published body can exceed it, because each `@name` becomes a 63-character
 * `nostr:npub…` at publish time, and truncating a mention would put a mangled
 * identifier on the wire.
 */
const CHAT_MAX = 500;

type Profiles = Record<string, ProfileMetadata | null>;


function authorName(p: ProfileMetadata | null | undefined, pubkey: string) {
  return p?.display_name?.trim() || p?.name?.trim() || `${pubkey.slice(0, 8)}…`;
}

// The display author of a chat item — the zapper for a zap receipt, else the
// event author. Used for profile resolution and mute filtering.
//
// `parseZapReceipt` (lib/nostr/zap-receipt.ts) replaced a private `zapInfo`
// that lived here: the boost explorer needs the same parse, and a second copy
// is how one surface comes to name a different sender for the same zap.
function itemAuthor(e: Event): string {
  return e.kind === 9735 ? parseZapReceipt(e)?.zapper ?? e.pubkey : e.pubkey;
}

// One chat row: avatar + name + timestamp + content. `badge` (a zap amount
// stamp) also tints the row, so the same row renders both messages and boosts.
//
// memo()'d: <LiveChat> re-renders on every keystroke in its composer, and
// without this every visible row reconciled with it — each one re-running
// renderNostrText(), which is a global regex scan plus an nip19.decode() per
// mention. `content` and `badge` are elements built fresh by the parent each
// render, so this only skips rows whose props are otherwise unchanged when the
// parent memoizes those too; the win that matters is the common case where the
// message list itself hasn't moved.
const ChatRow = memo(function ChatRow({
  pubkey,
  profile,
  timestamp,
  content,
  badge,
  proven = true,
}: {
  pubkey: string;
  profile?: ProfileMetadata | null;
  timestamp: number;
  content: ReactNode;
  badge?: ReactNode;
  /** False for a zap receipt whose sender nobody signed for: it offers no BLOCK. */
  proven?: boolean;
}) {
  return (
    <div className={`flex gap-2 text-sm ${badge ? 'bg-bolt/5 rounded -mx-1 px-1 py-0.5' : ''}`}>
      <Avatar
        pubkey={pubkey}
        picture={profile?.picture}
        name={profile?.name}
        className="w-6 h-6 rounded-full flex-shrink-0 mt-0.5"
      />
      <div className="min-w-0 flex-1">
        <span className="text-xs font-display text-bolt mr-1.5">{authorName(profile, pubkey)}</span>
        {badge}
        <span className="text-[11px] text-muted font-mono mr-1.5 whitespace-nowrap" title={new Date(timestamp * 1000).toLocaleString()}>
          {fmtClock(timestamp)}
        </span>
        {content}
      </div>
      {/* A column of its own, so no message text runs under it. */}
      <BlockButton
        pubkey={proven ? pubkey : null}
        name={authorName(profile, pubkey)}
        className="shrink-0 self-start h-6 w-6 text-center text-muted hover:text-stop"
      >
        <span aria-hidden>⊖</span>
      </BlockButton>
    </div>
  );
});

// Append a chat message to the list, de-duped by id, sorted oldest-first, capped.
function mergeMessage(prev: Event[], e: Event): Event[] {
  if (prev.some((m) => m.id === e.id)) return prev;
  const next = [...prev, e].sort((a, b) => a.created_at - b.created_at);
  return next.length > MAX_MESSAGES ? next.slice(next.length - MAX_MESSAGES) : next;
}

const NO_PAYEES: string[] = [];

export function LiveChat({ streamId, payees = NO_PAYEES }: { streamId: string; payees?: string[] }) {
  const signers = useZapSigners(payees, LIVE_STREAM_RELAYS);
  const identity = useApp((s) => s.identity);
  const mutedPubkeys = useApp((s) => s.mutedPubkeys);
  const setSignInOpen = useApp((s) => s.setSignInOpen);

  const [messages, setMessages] = useState<Event[]>([]);
  const [profiles, setProfiles] = useState<Profiles>({});
  const [draft, setDraft] = useState('');
  const [mentions, setMentions] = useState<MentionNpub[]>([]);
  const [sending, setSending] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const nearBottomRef = useRef(true);
  /**
   * The live draft, mirrored so `send`'s catch can read it.
   *
   * The failure path restores the text only when the sender has not started a
   * new message, and `draft` inside that closure is the value from the render
   * the send began in — always the text we just cleared. A functional
   * `setDraft` can see the current value but cannot decide for `mentions` at
   * the same time, and those two have to restore together (see `send`).
   */
  const draftRef = useRef('');
  const attempted = useRef<Set<string>>(new Set());
  // Authors waiting for the one profile query of their burst (see the effect).
  const pendingAuthors = useRef<Set<string>>(new Set());
  const pendingMentions = useRef<Set<string>>(new Set());
  const profileTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (profileTimer.current) clearTimeout(profileTimer.current);
    // A handle left here would read as "a batch is waiting" after a remount.
    profileTimer.current = null;
  }, []);

  // Subscribe to live chat for this stream. New streamId → fresh subscription
  // and a cleared message list.
  useEffect(() => {
    setMessages([]);
    attempted.current = new Set();
    const unsub = subscribeLiveChat(streamId, (e) => {
      setMessages((prev) => mergeMessage(prev, e));
    });
    return unsub;
  }, [streamId]);

  // Resolve profiles for message authors AND @-mentioned npubs (name + avatar).
  // Seed from cache synchronously, fetch the rest once each. fetchProfile writes
  // through storage.profile.
  useEffect(() => {
    const seed: Profiles = {};
    const consider = (pk: string, pending: Set<string>) => {
      // A forged zap receipt can name anything as its zapper, and a relay may
      // refuse the whole filter for one value that is not a key.
      if (!/^[0-9a-f]{64}$/.test(pk)) return;
      if (pk in profiles || pk in seed || attempted.current.has(pk)) return;
      const cached = storage.profile.get(pk);
      if (cached !== undefined) { seed[pk] = cached; return; }
      attempted.current.add(pk);
      pending.add(pk);
    };
    const texts: string[] = [];
    for (const m of messages) {
      const z = m.kind === 9735 ? parseZapReceipt(m) : null;
      if (m.kind === 9735 && !z) continue;
      consider(z ? z.zapper : m.pubkey, pendingAuthors.current);
      texts.push(z ? z.comment : m.content);
    }
    // Newest first, so one old message full of mentions cannot hold up a new one.
    for (const text of texts.reverse()) for (const pk of mentionedPubkeys(text)) consider(pk, pendingMentions.current);
    if (Object.keys(seed).length) setProfiles((p) => ({ ...p, ...seed }));
    if (profileTimer.current || !(pendingAuthors.current.size + pendingMentions.current.size)) return;
    // ONE query for everyone a BURST introduced, not one per author or per
    // render. `fetchProfile` opens a subscription per relay, and a busy chat
    // introduces people in bursts — a room of thirty participants was thirty
    // lookups across six relays, which relays cap and silently drop, so the
    // names that lost the race never arrived at all. Batching per RENDER is
    // luck: messages arrive one per socket frame, and React renders between
    // frames as often as the main thread is free. The same room of 40 took 2
    // queries while repeats kept the thread busy, and 11 once `subscribeLiveChat`
    // dropped them (2026-12-20, `e2e:nostrperf`). Authors wait PROFILE_BATCH_MS
    // for the rest of their burst; the timer is a ref, not this effect's
    // cleanup, so a room that never stops talking cannot keep pushing it back.
    // The broad live-stream relay set is still what it asks: chat participants'
    // profiles (and their lud16) often live on zap.stream/nostr.wine rather
    // than a viewer's default relays.
    profileTimer.current = setTimeout(() => {
      profileTimer.current = null;
      const mentioned = [...pendingMentions.current];
      // The ones past the limit are offered again with the next message.
      for (const pk of mentioned.slice(PROFILE_MENTIONS_MAX)) attempted.current.delete(pk);
      const batch = [...pendingAuthors.current, ...mentioned.slice(0, PROFILE_MENTIONS_MAX)];
      pendingAuthors.current = new Set();
      pendingMentions.current = new Set();
      fetchProfilesFor(batch, LIVE_STREAM_RELAYS).then((found) => {
        setProfiles((prev) => {
          const next = { ...prev };
          // `null`, not absent, for the ones nobody held — `consider` above skips
          // a pubkey already in `profiles`, and leaving it out would make every
          // later message re-offer an author this pass already answered for.
          for (const pk of batch) next[pk] = found.get(pk) ?? null;
          return next;
        });
      });
    }, PROFILE_BATCH_MS);
  }, [messages]); // eslint-disable-line react-hooks/exhaustive-deps

  // Auto-scroll to the newest message, but only if the user was already at the
  // bottom (don't yank them away while they scroll back through history).
  useEffect(() => {
    const el = scrollRef.current;
    if (el && nearBottomRef.current) el.scrollTop = el.scrollHeight;
  }, [messages]);

  function onScroll() {
    const el = scrollRef.current;
    if (!el) return;
    nearBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  }

  function onDraftChange(v: string) {
    setDraft(v);
    draftRef.current = v;
  }

  async function send() {
    const content = draft.trim();
    if (!content || sending) return;
    const sent = mentions;
    setSending(true);
    setErr(null);
    setDraft(''); // clear immediately — the publish round-trip can take a beat
    draftRef.current = '';
    setMentions([]);
    nearBottomRef.current = true;
    try {
      const { event } = await publishLiveChat(streamId, content, sent);
      setMessages((prev) => mergeMessage(prev, event));
    } catch (e) {
      setErr(getErrorMessage(e, 'failed to send'));
      // Restore the text so it isn't lost — but not over a new draft they've
      // already started typing.
      //
      // TEXT AND MENTIONS COME BACK TOGETHER OR NOT AT ALL, and that is a
      // notification rule rather than tidiness. A mention whose `@name` is
      // absent from the body is APPENDED as a trailing `nostr:npub…` and still
      // gets its `p` tag, so restoring these people over a message the sender
      // has since retyped would ring the phones of people that message never
      // names.
      if (!draftRef.current) {
        setDraft(content);
        draftRef.current = content;
        setMentions(sent);
      }
    } finally {
      setSending(false);
    }
  }

  // Both memoized on `messages`, because they used to be recomputed in the
  // render body and this component re-renders on EVERY KEYSTROKE in the
  // composer below (setDraft). `parseZapReceipt` runs JSON.parse over a zap request
  // blob, so an untouched typing pass was re-parsing up to MAX_MESSAGES of
  // them, per character, to arrive at the number it already had.
  const visible = useMemo(
    () => messages.filter((m) => !mutedPubkeys.has(itemAuthor(m))),
    [messages, mutedPubkeys],
  );

  // Total sats zapped to this stream (not the mute-filtered list; muting an
  // author doesn't un-raise the stream's sats). ONLY the receipts that the
  // payee's own Lightning server signed: anybody can publish a kind:9735 with
  // this stream's `a` tag and any amount. While that key is unknown there is no
  // total, rather than one that a stranger can write.
  const totalSats = useMemo(
    () => messages.reduce((n, m) => {
      if (m.kind !== 9735) return n;
      const z = zapConfirmed(m, signers) ? parseZapReceipt(m) : null;
      return z ? n + zapSats(z) : n;
    }, 0),
    [messages, signers],
  );

  return (
    <div className="flex flex-col h-full min-h-0">
      {totalSats > 0 && (
        <div data-chat-total className="font-display text-bolt text-sm flex-shrink-0 mb-1">
          ⚡ {totalSats.toLocaleString()} sats
        </div>
      )}
      <p className="text-[11px] uppercase tracking-widest text-muted mb-2 flex-shrink-0">
        Live chat {visible.length > 0 && <span className="text-bone/60">· {visible.length}</span>}
      </p>

      <div
        ref={scrollRef}
        onScroll={onScroll}
        // `overscroll-contain`: on mobile the live layout makes the overlay's
        // own row `overflow-hidden`, so this list is the outermost scroller in
        // the player and a swipe past its end would chain straight to the
        // document — which on iOS drags the fixed overlay off the screen.
        className="flex-1 min-h-0 overflow-y-auto overscroll-contain space-y-3 pr-1"
      >
        {visible.length === 0 ? (
          <p className="text-xs text-muted">No messages yet.</p>
        ) : (
          visible.map((m) => {
            // Zap receipt (boost) — same row with a bolt amount badge.
            if (m.kind === 9735) {
              const z = parseZapReceipt(m);
              if (!z) return null;
              const refuted = zapConfirmed(m, signers) === false;
              return (
                <ChatRow
                  key={m.id}
                  pubkey={z.zapper}
                  proven={zapperIsProven(m)}
                  profile={profiles[z.zapper]}
                  timestamp={m.created_at}
                  badge={
                    <>
                      <span className={`stamp text-[11px] px-1 py-0 mr-1.5 ${refuted ? 'text-muted border-bone/20' : 'text-bolt border-bolt/60 bg-bolt/10'}`}>
                        ⚡ {zapSats(z).toLocaleString()} sats
                      </span>
                      {refuted && (
                        <span className="text-[11px] text-muted mr-1.5 whitespace-nowrap" title="Not signed by the host's Lightning server, so it is not in the total">
                          not confirmed
                        </span>
                      )}
                    </>
                  }
                  content={
                    z.comment ? (
                      <span className="text-bone/90 break-words whitespace-pre-wrap">{renderNostrText(z.comment, profiles)}</span>
                    ) : null
                  }
                />
              );
            }
            return (
              <ChatRow
                key={m.id}
                pubkey={m.pubkey}
                profile={profiles[m.pubkey]}
                timestamp={m.created_at}
                content={
                  <span className="text-bone/90 break-words whitespace-pre-wrap">{renderNostrText(m.content, profiles)}</span>
                }
              />
            );
          })
        )}
      </div>

      <div className="flex-shrink-0 pt-3 mt-2 border-t border-bone/10">
        {identity ? (
          <div className="flex flex-col gap-1.5">
            <div className="flex gap-2 items-end">
              {/* `min-w-0`: the picker's list is absolutely positioned inside
                  this box, but the textarea itself is a flex item, and without
                  this a long unbroken word sets a min-content width that pushes
                  the Send button off a narrow panel. */}
              <div className="flex-1 min-w-0">
                <MessageInput
                  value={draft}
                  onChange={onDraftChange}
                  mentions={mentions}
                  onMentionsChange={setMentions}
                  label="Send a message"
                  labelHidden
                  placeholder="Send a message…"
                  maxLength={CHAT_MAX}
                  textareaRows={1}
                  // Enter sends, unless the candidate list is open — then it
                  // picks. `<MessageInput>` owns that decision; see `onEnter`.
                  onEnter={send}
                />
              </div>
              <button
                type="button"
                onClick={send}
                disabled={sending || !draft.trim()}
                className="btn-bolt text-xs disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {sending ? '…' : 'Send'}
              </button>
            </div>
            {err && <p className="text-[11px] text-nostr">⚠ {err}</p>}
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setSignInOpen(true)}
            className="btn-inline text-xs text-muted hover:text-bone text-left"
          >
            <span className="text-nostr">◆</span> Sign in with Nostr to join the chat.
          </button>
        )}
      </div>
    </div>
  );
}
