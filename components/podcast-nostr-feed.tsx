'use client';
import {
  fetchPodcastNotes,
  useVisibleNotes,
  useNostrFeed,
  indexedPodcastNotes,
  useViewerReposts,
  type DiscoveredNote,
  LocalNoteSink,
  NotesOfShow,
  SpamReplies,
  useSpamReplyIds,
} from '@/lib/nostr';
import { useApp } from '@/lib/store';
import { FeedSection } from './feed-section';
import { NoteCard } from './nostr-note-card';

/**
 * Per-podcast Nostr stream — same card UI as <GlobalNostrFeed>, but the relay
 * query is scoped to a single show via NIP-73 `#i: podcast:guid:<guid>`. Used
 * inside <EpisodeList> so selecting a podcast surfaces just that show's
 * boosts and comments.
 */
export function PodcastNostrFeed({
  podcastGuid,
  podcastTitle,
  episodeGuids,
}: {
  podcastGuid: string;
  podcastTitle?: string;
  // Track guids to fold into the `#i` filter (music albums — no per-track pages).
  episodeGuids?: string[];
}) {
  const guidsKey = episodeGuids?.join(',') ?? '';
  const { notes, loading, err, refresh, addLocal } = useNostrFeed({
    cacheKey: `podcast:${podcastGuid}`,
    fetcher: (opts) => fetchPodcastNotes(podcastGuid, opts, episodeGuids),
    indexFetcher: () => indexedPodcastNotes(podcastGuid),
    deps: [podcastGuid, guidsKey],
  });
  const identity = useApp((s) => s.identity);
  const mutedPubkeys = useApp((s) => s.mutedPubkeys);
  const mutedWords = useApp((s) => s.mutedWords);
  const repostedIds = useViewerReposts(notes, identity);
  const visibleNotes = useVisibleNotes(notes, mutedPubkeys, mutedWords);
  const spamIds = useSpamReplyIds(visibleNotes);

  return (
    <LocalNoteSink.Provider value={addLocal}>
      <SpamReplies.Provider value={spamIds}>
      <NotesOfShow.Provider value={podcastGuid}>
      <FeedSection
        className="mt-8"
        heading={
          <h3 className="font-display text-lg min-w-0 break-words">
            <span className="text-nostr">#</span> Boosts &amp; comments on Nostr
            {podcastTitle ? <span className="text-muted text-sm"> · {podcastTitle}</span> : null}
          </h3>
        }
        notes={visibleNotes}
        loading={loading}
        err={err}
        emptyMessage="no nostr notes tagged this podcast yet — be the first to boost."
        onRefresh={refresh}
        renderNote={(n: DiscoveredNote) => (
          <NoteCard key={n.id} note={n} repostedIds={repostedIds} />
        )}
      />
      </NotesOfShow.Provider>
      </SpamReplies.Provider>
    </LocalNoteSink.Provider>
  );
}
