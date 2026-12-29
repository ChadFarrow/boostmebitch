// The Nostr note that carries a clip as a VIDEO FILE (Chad, 2026-12-28: "native post on
// Nostr, so it's not like a link to Boost Me Bitch that's getting shared"). The MP4's own
// address is in the body, alone on the last line, because that is what every client plays in
// the timeline; the `imeta` tag (NIP-92) only describes it. No link to this site in the body.
// `noteText` is shown to the person, who may change it, before anything is signed.
//
// Pure and import-free, so a script can load it.

export interface VideoFile { url: string; sha256: string; size: number; width: number; height: number; seconds: number }
export interface VideoNoteFrom { feedGuid: string; itemGuid: string }

export function noteText(title: string, from: string): string {
  return [title.trim(), from.trim()].filter(Boolean).join('\n\n');
}

export function buildVideoNote(text: string, v: VideoFile, from: VideoNoteFrom, createdAt: number, client: string[]) {
  return {
    kind: 1,
    created_at: createdAt,
    tags: [
      ['imeta', `url ${v.url}`, 'm video/mp4', `x ${v.sha256}`, `size ${v.size}`, `dim ${v.width}x${v.height}`, `duration ${v.seconds}`],
      // NIP-73: which episode it is from, so an app that knows podcasts can say so.
      ['i', `podcast:guid:${from.feedGuid.toLowerCase()}`], ['k', 'podcast:guid'],
      ['i', `podcast:item:guid:${from.itemGuid}`], ['k', 'podcast:item:guid'],
      client,
    ],
    content: `${text.trim()}\n\n${v.url}`.trim(),
  };
}
