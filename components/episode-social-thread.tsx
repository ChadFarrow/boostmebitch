'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  fetchSocialInteractThread,
  noteFromEvent,
  mutedWordHit,
  resolvePublishRelays,
  NotesOfShow,
  SpamReplies,
  useSpamReplyIds,
  useViewerReposts,
  type DiscoveredNote,
} from '@/lib/nostr';
import { publishReply } from '@/lib/nostr/interactions';
import { useApp } from '@/lib/store';
import { storage } from '@/lib/storage';
import type { SocialInteract } from '@/lib/types';
import { getErrorMessage } from '@/lib/util';
import { NoteCard } from './nostr-note-card';

function countNotes(notes: DiscoveredNote[]): number {
  return notes.reduce((sum, n) => sum + 1 + countNotes(n.replies), 0);
}

type ThreadStatus = 'loading' | 'ready' | 'error';
type ActionState = 'idle' | 'busy' | 'done' | 'error';

// Re-attach any optimistic note the incoming array doesn't already contain
// (matched by id, anywhere in the tree) so a fresh fetch can't drop a comment
// the user just posted to relays we don't query.
function withMissing(arr: DiscoveredNote[], pend: DiscoveredNote[]): DiscoveredNote[] {
  if (!pend.length || !arr.length) return arr;
  const have = new Set<string>();
  const collect = (ns: DiscoveredNote[]) => {
    for (const x of ns) {
      have.add(x.id);
      collect(x.replies);
    }
  };
  collect(arr);
  const missing = pend.filter((p) => !have.has(p.id));
  if (!missing.length) return arr;
  return arr.map((n, i) =>
    i === 0 ? { ...n, replies: [...n.replies, ...missing] } : n,
  );
}

export function EpisodeSocialThread({
  entries,
  feedGuid,
  label = 'Nostr comments',
}: {
  entries: SocialInteract[];
  /** The show whose clips may play in this thread (`NotesOfShow`), or null for none. */
  feedGuid: string | null;
  label?: string;
}) {
  const [status, setStatus] = useState<ThreadStatus>('loading');
  const [notes, setNotes] = useState<DiscoveredNote[] | null>(null);
  const [refreshFailed, setRefreshFailed] = useState(false); // fetch failed AFTER something was already painted
  const [loadingReplies, setLoadingReplies] = useState(false); // root painted, reply tree still streaming
  const [reloadTick, setReloadTick] = useState(0);

  const [composerOpen, setComposerOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [sendState, setSendState] = useState<ActionState>('idle');
  const [sendErr, setSendErr] = useState<string | null>(null);
  /** The send of the box on screen: CANCEL ends it while the signer has not answered. The next episode's box starts with none. */
  const sendStop = useRef<AbortController | null>(null);
  /** The episode on screen, for a send that ends after the next one came. */
  const shownUri = useRef(entries[0].uri);

  // Optimistic comments survive a wholesale setNotes (the reply-tree replace or
  // a later revalidation) until a fetch genuinely carries them back.
  const pendingOptimistic = useRef<DiscoveredNote[]>([]);

  const identity = useApp((s) => s.identity);
  const mutedPubkeys = useApp((s) => s.mutedPubkeys);
  const mutedWords = useApp((s) => s.mutedWords);

  const primary = entries[0];
  const njumpUrl = primary.uri.startsWith('nostr:')
    ? `https://njump.me/${encodeURIComponent(primary.uri.slice(6))}`
    : null;

  const applyPending = useCallback(
    (arr: DiscoveredNote[]) => withMissing(arr, pendingOptimistic.current), []);

  // Reset the composer whenever the episode (URI) changes — not on a manual
  // reload, so a retry doesn't wipe an in-progress draft.
  useEffect(() => {
    setComposerOpen(false);
    setDraft('');
    setSendState('idle');
    setSendErr(null);
    pendingOptimistic.current = [];
    sendStop.current = null;
    shownUri.current = primary.uri;
  }, [primary.uri]);

  // Stale-while-revalidate: paint cache (or the root-only progressive paint)
  // immediately, then replace with the full thread. reloadTick bumps drive the
  // retry button through the same path so cancellation stays correct.
  useEffect(() => {
    let cancelled = false;
    const cached = storage.socialThread.get(primary.uri);
    let painted = false;
    if (cached && cached.length) {
      setNotes(applyPending(cached));
      setStatus('ready');
      painted = true;
    } else {
      setNotes(null);
      setStatus('loading');
    }
    setRefreshFailed(false);
    setLoadingReplies(false);

    fetchSocialInteractThread(primary.uri, {
      onRoot: (root) => {
        if (cancelled || painted) return;
        painted = true;
        setNotes(applyPending([root]));
        setStatus('ready');
        setLoadingReplies(true);
      },
    })
      .then((fresh) => {
        if (cancelled) return;
        setNotes(applyPending(fresh));
        setStatus('ready');
        setLoadingReplies(false);
        storage.socialThread.set(primary.uri, fresh);
      })
      .catch(() => {
        if (cancelled) return;
        setLoadingReplies(false);
        if (painted) setRefreshFailed(true);
        else setStatus('error');
      });

    return () => {
      cancelled = true;
    };
  }, [primary.uri, reloadTick, applyPending]);

  const visibleNotes = useMemo(
    () => (notes
      ? notes.filter((n) => !mutedPubkeys.has(n.pubkey) && !mutedWordHit(n.content, mutedWords))
      : notes),
    [notes, mutedPubkeys, mutedWords],
  );
  const spamIds = useSpamReplyIds(visibleNotes);

  // WITHOUT THIS THE VIEWER CAN PUBLISH A SECOND kind:6, and kind:6 is not
  // deletable in practice. `repostedIds` is an OPTIONAL prop on `<NoteCard>`, so
  // omitting it type-checks and lints while `alreadyReposted` is false on every
  // card and the repost control renders enabled over a note this account has
  // already reposted. `<BoostExplorer>` is the surface CLAUDE.md records as
  // having shipped that; this one had it too, and it is worse here on two
  // counts: `<NoteCard>` forwards the prop down the reply tree, so the whole
  // thread was unmarked rather than one card, and `<FullscreenPlayer>` mounts
  // this from the ROOT LAYOUT — so it was reachable on every route while
  // anything was playing, not only on `/`.
  const repostedIds = useViewerReposts(visibleNotes, identity);

  // The root anchor always renders, so "comments" = total minus the top-level
  // note(s), not total minus 1.
  const total = visibleNotes ? countNotes(visibleNotes) : 0;
  const replyCount =
    visibleNotes && visibleNotes.length ? Math.max(0, total - visibleNotes.length) : 0;

  // Reply target is the publisher-designated thread root (notes[0], unfiltered
  // so a muted-root edge case doesn't break replying).
  const rootNote = notes && notes.length ? notes[0] : null;

  async function onSend() {
    if (!identity || !rootNote || !draft.trim()) return;
    setSendState('busy');
    setSendErr(null);
    const mine = (sendStop.current = new AbortController());
    try {
      const relays = resolvePublishRelays(identity);
      const { event } = await publishReply({
        parent: rootNote.rawEvent,
        content: draft.trim(),
        relays,
        signal: mine.signal,
      });
      const optimistic = noteFromEvent(event, relays, identity.profile ?? null);
      // Not onto the `notes` of the press: the older replies can have come while the signer took its time.
      const kept = storage.socialThread.get(primary.uri);
      storage.socialThread.set(primary.uri, withMissing(kept?.length ? kept : notes ?? [], [optimistic]));
      if (shownUri.current !== primary.uri) return; // posted, but another episode's thread and box are here now
      pendingOptimistic.current = [...pendingOptimistic.current, optimistic];
      setNotes((now) => now && applyPending(now));
      if (mine.signal.aborted || sendStop.current !== mine) return; // the box was closed, and may hold other words by now
      setDraft('');
      setComposerOpen(false);
      setSendState('done');
    } catch (e) {
      if (mine.signal.aborted || sendStop.current !== mine) return;
      setSendErr(getErrorMessage(e, 'comment failed'));
      setSendState('error');
    }
  }

  const showComposerArea = status === 'ready' && (rootNote ? true : !!identity);

  return (
    <div>
      <div className="flex items-center gap-3 mb-2">
        <p className="text-[11px] uppercase tracking-widest text-muted flex-1">
          {label}
          {status === 'ready' && replyCount > 0 && (
            <span className="ml-1 text-nostr">({replyCount})</span>
          )}
        </p>
        {refreshFailed && (
          <span className="text-[11px] text-muted">couldn&apos;t refresh</span>
        )}
        {njumpUrl && (
          <a
            href={njumpUrl}
            target="_blank"
            rel="noopener noreferrer"
            // 24px tall (WCAG 2.5.8), as on every note card's action row.
            className="btn-inline inline-flex items-center min-h-6 text-[11px] text-muted hover:text-nostr"
          >
            view on nostr →
          </a>
        )}
      </div>

      {status === 'loading' && (
        <div className="space-y-3">
          {[0, 1].map((i) => (
            <div key={i} className="card p-3 animate-pulse">
              <div className="h-3 w-24 bg-bone/10 rounded mb-2" />
              <div className="h-3 w-full bg-bone/10 rounded mb-1.5" />
              <div className="h-3 w-2/3 bg-bone/10 rounded" />
            </div>
          ))}
        </div>
      )}

      {status === 'error' && (
        <div>
          <p className="text-xs text-red-400">couldn&apos;t load this thread</p>
          <button
            onClick={() => setReloadTick((t) => t + 1)}
            className="btn-ghost text-xs mt-1"
          >
            retry
          </button>
        </div>
      )}

      {status === 'ready' && (
        <>
          {visibleNotes && visibleNotes.length > 0 && (
            <SpamReplies.Provider value={spamIds}>
              <NotesOfShow.Provider value={feedGuid}>
              <div className="space-y-3">
                {visibleNotes.map((n) => (
                  <NoteCard key={n.id} note={n} repostedIds={repostedIds} />
                ))}
              </div>
              </NotesOfShow.Provider>
            </SpamReplies.Provider>
          )}
          {loadingReplies && (
            <p className="text-xs text-muted mt-2">loading replies…</p>
          )}
          {(!visibleNotes || visibleNotes.length === 0) && !loadingReplies && (
            <p className="text-xs text-muted">no comments yet</p>
          )}

          {showComposerArea && (
            <div className="mt-3 border-t border-bone/10 pt-2">
              {!rootNote ? (
                <span className="text-muted text-xs">
                  this episode&apos;s thread root isn&apos;t on relays yet — nothing to comment on
                </span>
              ) : !identity ? (
                <span className="text-muted text-xs">sign in to comment</span>
              ) : !composerOpen ? (
                <button
                  onClick={() => {
                    setComposerOpen(true);
                    setSendState('idle');
                    setSendErr(null);
                  }}
                  className="btn-mini"
                  aria-label="Comment"
                  title="Comment on this episode"
                >
                  💬 comment
                </button>
              ) : (
                <div>
                  <textarea
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    placeholder="comment on this episode…"
                    aria-label="Comment on this episode"
                    rows={3}
                    className="input w-full resize-y text-sm"
                  />
                  <div className="flex items-center gap-2 mt-2">
                    <button
                      onClick={onSend}
                      disabled={sendState === 'busy' || !draft.trim()}
                      className="btn text-xs disabled:opacity-50"
                    >
                      {sendState === 'busy' ? 'sending…' : 'post comment'}
                    </button>
                    <button
                      onClick={() => {
                        sendStop.current?.abort();
                        setComposerOpen(false);
                        setDraft('');
                        setSendErr(null);
                        setSendState('idle');
                      }}
                      className="btn-ghost text-xs"
                    >
                      cancel
                    </button>
                    {sendErr && (
                      <span className="text-[11px] text-red-400">{sendErr}</span>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
