'use client';
import type { ValueTimeSplit } from '@/lib/types';
import { fmtSats } from '@/lib/format';
import { PodcastCover } from '../podcast-cover';

/**
 * What the sheet names as the thing the boost pays, in its own words.
 *
 * `song`, `episode` and `track` name a remote item the show is PLAYING — a
 * window with a `remoteItem` item guid, or a live block the played list keeps
 * (`liveNoteSplit`, the boost note's own test, so the header and the note agree
 * about what a "track" is). `null` is any other block with recipients: a host
 * segment, a window that lists payees inline, the show's own block on air. The
 * sheet still names who it pays there, but never calls it a song.
 */
export type TargetNoun = 'song' | 'episode' | 'track' | null;

export function targetNoun(split: ValueTimeSplit, named: boolean, blockType?: string): TargetNoun {
  if (!named) return null;
  const medium = blockType === 'music' || blockType === 'podcast'
    ? blockType
    : split.feedMedium ?? split.remoteItem?.medium;
  if (medium === 'music') return 'song';
  if (medium === 'podcast') return 'episode';
  return 'track';
}

/** A share as the splits row prints it: 95 → "95%", 66.6999… → "66.7%". */
function pct(n: number): string {
  return `${Number(n.toFixed(2))}%`;
}

export interface BoostTargetInfo {
  split: ValueTimeSplit;
  /** The name `splitTargetLabel` gives the block. */
  label: string;
  noun: TargetNoun;
  live: boolean;
  /** Display only, from `useTrackArtist`; absent until (and unless) it is found. */
  artist?: string;
  /** Whether an artist lookup can still answer — the line keeps its height meanwhile. */
  artistPending: boolean;
  /** `boostShares`: what the track gets, in percent, above 0 whenever this renders. Null when the
   *  block mixes payees and does not say whose they are: then the header claims no share. */
  trackPct: number | null;
  /** `payeeLine`: who shares the track's part, biggest first, and how many they are. */
  payees: string;
  sharers: number;
  /** The sats each side gets at the typed amount, or null where nobody there is paid. */
  trackSats: number | null;
  hostSats: number | null;
  /** A live block before Send: the target moves with the song on air. */
  follows: boolean;
}

/**
 * The top of the boost sheet: WHO this boost pays, before anything else.
 *
 * The sheet already named a redirected target, in an 11px muted row under the
 * amount, the message, the GIF, the name and the share choices, while its
 * heading named the EPISODE. On 2026-12-15 a listener boosted 999 sats during a
 * live show; the show was playing a song, 909 sats went to the song's artist as
 * the block said, and the listener — who had read "BOOST · S02E52" — asked the
 * artist to forward them to the show. So when a boost pays a track, the heading
 * IS the track: its cover, its title, who made it, where it is playing, and the
 * share each side gets, in the splits row's own words ("<x> gets N%"), the
 * track named in its own line as "<title> by <artist>" (Chad, 2026-12-15).
 *
 * Everything here is derived from the legs the sheet pays (`primaryLeg`,
 * `hostLeg`) and the rendered target (which follows `sentView` after the
 * press), so it can never name a different payee from the rows below it.
 *
 * A live block can hold the show's payees too. `boostShares` tells them apart,
 * and where it cannot, no name here gets a percent: on 2026-12-31 this said
 * "<song> gets 100%" over a block that paid seven, the show's three among them.
 */
export function BoostTargetHeader({
  target,
  episodeTitle,
  showTitle,
}: {
  target: BoostTargetInfo;
  episodeTitle?: string;
  showTitle: string;
}) {
  const { split, label, noun, live, artist, trackPct } = target;
  const hostPct = trackPct === null ? 0 : 100 - trackPct;
  const NOUN = noun?.toUpperCase();
  const stamp = live
    ? (NOUN ? `● LIVE · BOOST THE ${NOUN} ON AIR` : '● LIVE · BOOST WHAT IS ON AIR')
    : (NOUN ? `⚡ BOOST THE ${NOUN} PLAYING NOW` : '⚡ BOOST WHAT IS PLAYING NOW');
  // A single-track release titles its feed after the song: "Miaumi by Miaumi".
  const by = artist && artist.trim().toLowerCase() !== label.trim().toLowerCase() ? artist : undefined;
  const where = [episodeTitle, showTitle].filter(Boolean).join(' · ');
  return (
    <div data-boost-target={noun ?? 'block'}>
      {/* `mr-5`: the shell's × sits on this row, its glyph at the content's
          right edge. The longest badge fits on one line at 360px with this
          room kept; at 320 it wraps instead of running under the ×. */}
      <div className="stamp text-bolt border-bolt/60 mb-3 mr-5">{stamp}</div>
      {/* `flex-wrap` + the text's `basis-40`: at a large text size the words
          move under the cover instead of breaking mid-word beside it, and
          `min-w-0` lets them shrink to the card once they are on their own. */}
      <div className="flex flex-wrap gap-3 items-start">
        {/* The block's own cover: art is recognised faster than a title is
            read. <PodcastCover>, not next/image — the host is whatever the
            block names — through /api/art with the raw URL behind it. Low
            priority: it sits beside a stream that is playing. */}
        {split.image && (
          <PodcastCover image={split.image} title={label} w={160} lowPriority className="w-16 h-16 rounded shrink-0" />
        )}
        <div className="min-w-0 grow basis-40">
          <h3 className="font-display text-2xl leading-tight break-words">{label}</h3>
          {/* The line keeps its height while the lookup is out, so the shares
              under it do not move when the name arrives. */}
          {(by || target.artistPending) && (
            <p className="text-sm text-bone/80 mt-0.5 min-h-5 break-words" data-boost-artist>
              {by ? `by ${by}` : ''}
            </p>
          )}
          {where && (
            <p className="text-xs text-muted mt-1 break-words">
              {live ? 'On air in' : 'Playing in'} {where}
            </p>
          )}
        </div>
      </div>
      <div className="mt-3" data-boost-shares>
        {/* The shares as a bar, for the eye; the words under it carry them for
            everyone, so nothing here depends on colour. */}
        {trackPct !== null && (
          <div className="flex h-1.5 rounded-full overflow-hidden bg-bone/20" aria-hidden>
            <span className="bg-bolt" style={{ width: `${trackPct}%` }} />
          </div>
        )}
        <ul className="mt-2 text-xs space-y-1">
          {/* One payee shares with nobody: a row that names it has no line, and a row that names
              the song needs none. */}
          <ShareRow
            dot="bg-bolt"
            name={trackPct !== null ? (by ? `${label} by ${by}` : label)
              : target.sharers > 1 ? `Shared by ${target.sharers} payees` : `Goes to ${target.payees}`}
            pct={trackPct}
            sats={target.trackSats}
            payees={target.sharers > 1 ? target.payees : ''}
          />
          {hostPct > 0 && (
            <ShareRow dot="bg-bone/40" name={showTitle} pct={hostPct} sats={target.hostSats} />
          )}
        </ul>
        {target.follows && (
          <p className="mt-2 text-[11px] text-muted leading-snug">
            {noun
              ? `If a new ${noun} comes on air before you send, the boost goes to it.`
              : 'If what is on air changes before you send, the boost goes to it.'}
          </p>
        )}
      </div>
    </div>
  );
}

/**
 * One share: who, "gets N%", and the sats. Only the name gives way on a narrow
 * phone — it ends in "…" on one line (the whole name is in `title`, and in the
 * header above it) — so the percent and the sats are never the part cut off.
 * A null `pct` is a share that nobody can tell: the row is the words alone.
 * `payees` is the line under it: who shares this part, when two or more do. It
 * has a line of its own, because names that wrap beside the sats read as one
 * sentence with them ("nmnu 20% and 333 sats").
 */
function ShareRow({ dot, name, pct: share, sats, payees }: { dot: string; name: string; pct: number | null; sats: number | null; payees?: string }) {
  return (
    <li>
      <div className="flex items-baseline gap-2">
        <span aria-hidden className={`w-2 h-2 rounded-full shrink-0 ${dot}`} />
        <span className="min-w-0 flex-1 flex items-baseline">
          <span className="text-bone truncate" title={name}>{name}</span>
          {share !== null && <span className="shrink-0 whitespace-pre"> gets {pct(share)}</span>}
        </span>
        {sats !== null && <span className="tabular-nums text-bone shrink-0">{fmtSats(sats)}</span>}
      </div>
      {payees && <p className="pl-4 text-muted break-words" data-boost-payees>{payees}</p>}
    </li>
  );
}
