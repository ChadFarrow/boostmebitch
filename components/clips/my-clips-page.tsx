'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useApp } from '@/lib/store';
import { useConfirm } from '@/components/confirm-dialog';
import { useGuestKey } from '@/lib/community/use-guest-key';
import { guestSigner } from '@/lib/community/guest-key';
import { resolveEpisodeByGuid } from '@/lib/podcast-meta';
import { clipErrorLine, deleteOwnClip, fetchMyClips, markClipsChanged, setClipNameHidden } from '@/lib/community/clip-client';
import { clipDisplayTitle, clipTimeLabel, type StoredClip } from '@/lib/community/clip-rules';
import type { SignOptions } from '@/lib/community/client';
import { CLIP_EVENTS_ON } from '@/lib/clips-flag';
import { MAKE_MAX_SEC, clipFileMb } from '@/lib/clip-video/looks';
import { CLIPS_CHANGED, announceClipsChanged } from './episode-clips';
import { ClipBookmarks } from './clip-bookmarks';
import { ClipNostrLine, ClipNostrResultLines } from './clip-nostr-line';
import { SaveVideo, SaveVideoButton, type VideoHeld } from './save-video';
import { useClipNostr, type ClipNostr, type ClipStanding } from './use-clip-nostr';

/** A clip that is deleted here: what is out is out, so the row offers its removal only. */
const LEFT: ClipStanding = { clip: 'saved', note: 'there' };

/**
 * "My clips". Signed in, the account's clips; signed out, the clips of this browser's
 * guest key, when it has one. Reading the list is a signed request, so a remote signer
 * (Amber, a bunker) is asked once per open: the list never loads on its own in the
 * background, only when this page is opened.
 */
export function MyClipsPage() {
  const identity = useApp((s) => s.identity);
  const setSignInOpen = useApp((s) => s.setSignInOpen);
  // The first clip of a guest makes the key, and it can be saved over this page (a bookmark's).
  const [keyRead, setKeyRead] = useState(0);
  const guest = useGuestKey(keyRead);
  const [clips, setClips] = useState<StoredClip[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirm, confirmElement] = useConfirm();
  const nostr = useClipNostr(clips);
  /** The row whose video panel is open. One at a time: a phone makes one video at a time, and a made one
   *  stays in the row until another row's panel is opened. */
  const [panel, setPanel] = useState<{ id: string; shown: boolean } | null>(null);
  const [held, setHeld] = useState<VideoHeld>(null);

  const who: 'account' | 'guest' | 'none' | 'wait' = identity ? 'account' : guest === undefined ? 'wait' : guest ? 'guest' : 'none';
  const opts: SignOptions | undefined = who === 'guest' ? { signer: guestSigner } : undefined;

  // Counts loads: an answer for an account (or guest) the page no longer shows is dropped,
  // so a slow remote signer cannot paint the last account's clips after a switch.
  const seq = useRef(0);
  const load = useCallback(async () => {
    const n = ++seq.current;
    setError(null);
    try {
      const got = await fetchMyClips(who === 'guest' ? { signer: guestSigner } : undefined);
      if (n === seq.current) setClips(got);
    } catch (e) {
      if (n === seq.current) setError(clipErrorLine(e));
    }
  }, [who]);

  useEffect(() => {
    if (who === 'account' || who === 'guest') void load();
    else { seq.current++; setClips(null); }
  }, [who, identity?.pubkey, load]);

  // A clip made from a bookmark is saved over this page.
  useEffect(() => {
    const onSaved = (e: Event) => {
      const clip = (e as CustomEvent<StoredClip | undefined>).detail;
      if (!clip) return;
      if (who === 'none' || who === 'wait') setKeyRead((n) => n + 1);
      else if (clips === null) void load();
      else setClips([clip, ...clips.filter((c) => c.id !== clip.id)]);
    };
    window.addEventListener(CLIPS_CHANGED, onSaved);
    return () => window.removeEventListener(CLIPS_CHANGED, onSaved);
  }, [who, clips, load]);

  // What the account has on Nostr, once its list is here. Relay reads only: no signer is asked.
  // Guest clips are never sent, so a guest has no Nostr line at all.
  const onNostr = CLIP_EVENTS_ON && who === 'account';
  const haveClips = clips !== null;
  const { check } = nostr;
  useEffect(() => { if (onNostr && haveClips) void check(); }, [onNostr, haveClips, check]);

  const remove = async (c: StoredClip) => {
    if (!(await confirm({
      title: 'Delete this clip?',
      body: nostr.isOut(c.id) && onNostr
        ? `Its link stops working for everyone, and it is removed from Nostr${nostr.read?.notes.get(c.id)?.length ? ', with its post under the episode' : ''}. Copies, and a video on an upload server, can stay. This cannot be undone.`
        : 'Its link stops working for everyone. This cannot be undone.',
      confirmLabel: 'Delete clip',
      danger: true,
    }))) return;
    setBusy(c.id);
    setError(null);
    try {
      await deleteOwnClip(c.id, opts);
      setClips((l) => l?.filter((x) => x.id !== c.id) ?? null);
      announceClipsChanged();
      // The site first, then Nostr: a removal that fails leaves the clip under "Still on Nostr"
      // below, with its own button.
      if (onNostr) void nostr.remove(c.id, true);
    } catch (e) {
      setError(clipErrorLine(e));
    } finally {
      setBusy(null);
    }
  };

  // "Hide my name" (Chad, 2026-12-17): the owner turns it on or off later, here. Only for a
  // Nostr account: a guest's clip shows no name unless one was typed.
  const toggleName = async (c: StoredClip) => {
    setBusy(c.id);
    setError(null);
    try {
      const out = await setClipNameHidden(c.id, !c.hideName, opts);
      setClips((l) => l?.map((x) => (x.id === c.id ? out : x)) ?? null);
      markClipsChanged();
      announceClipsChanged();
      if (onNostr && out.hideName) void nostr.remove(c.id, true);
    } catch (e) {
      setError(clipErrorLine(e));
    } finally {
      setBusy(null);
    }
  };

  // A hidden clip is still in the list, so its own row says that a copy is out.
  const left = nostr.left.filter((x) => !clips?.some((c) => c.id === x.id));

  const videoButton = (c: StoredClip, mayPost: boolean) => {
    const open = panel?.id === c.id && panel.shown;
    return (
      <SaveVideoButton open={open} panelId={`my-clip-video-${c.id}`} mayPost={mayPost} of={clipDisplayTitle(c)}
        // Another row's video is being made, or its post is on its way: opening this one would end it.
        disabled={panel?.id !== c.id && (held === 'making' || nostr.busy?.op === 'post')}
        onClick={() => setPanel({ id: c.id, shown: !open })} />
    );
  };

  return (
    <section data-my-clips>
      <h2 className="font-display text-2xl mb-1">My clips</h2>
      <ClipBookmarks />
      <p className="text-sm text-muted mb-4">
        {who === 'guest'
          ? 'The clips saved in this browser without Nostr.'
          : 'The clips you saved.'}
      </p>
      {onNostr && clips && clips.length > 0 && (
        <p className="text-xs text-muted -mt-2 mb-4" data-clip-nostr-note>
          Under POST OR SAVE VIDEO, your device makes a video of the clip. Nothing goes out before you press POST. A post is public, with your Nostr name, and your followers see it. Its video goes to a public server: up to {clipFileMb(MAKE_MAX_SEC, true)} MB for {MAKE_MAX_SEC / 60} minutes. Remove, “Hide name” and DELETE take the post off again, but the video and copies that others made can stay.
          {nostr.read && !nostr.read.complete && !nostr.checking && (
            <> Not every relay answered. <button type="button" className="btn-inline" onClick={nostr.checkAgain} data-clip-nostr-check>Check again</button></>
          )}
        </p>
      )}
      {who === 'none' && (
        <div className="flex flex-col items-start gap-3">
          <p className="text-sm">Sign in to see the clips you saved.</p>
          <button type="button" className="btn-bolt min-h-11" onClick={() => setSignInOpen(true)}>SIGN IN</button>
        </div>
      )}
      {error && (
        <div className="flex items-center gap-3 mb-3" role="alert">
          <p className="text-sm">{error}</p>
          <button type="button" className="btn-ghost min-h-11" onClick={() => void load()}>RETRY</button>
        </div>
      )}
      {(who === 'account' || who === 'guest') && clips === null && !error && (
        <p className="text-sm text-muted" role="status">Loading your clips…</p>
      )}
      {clips && clips.length === 0 && <p className="text-sm text-muted">No clips yet.</p>}
      {clips && clips.length > 0 && (
        <ul className="flex flex-col divide-y divide-bone/10">
          {clips.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center gap-x-3 py-2" data-my-clip={c.id}>
              <Link href={`/clip/${c.id}`} className="min-w-0 flex-1 min-h-11 flex flex-col justify-center">
                <span className="text-sm text-bone break-words">{clipDisplayTitle(c)}</span>
                <span className="text-xs text-muted">
                  <span className="font-mono">{clipTimeLabel(c.startSec)}–{clipTimeLabel(c.endSec)}</span>
                  {' · '}{c.snapshot.showTitle || c.snapshot.episodeTitle}
                  {c.hideName ? <> · <span data-my-clip-hidden>name hidden</span></> : null}
                </span>
              </Link>
              {who === 'account' && (
                <label className="flex items-center gap-1.5 text-xs text-muted cursor-pointer min-h-11 shrink-0">
                  <input
                    type="checkbox"
                    className="accent-bolt"
                    checked={!!c.hideName}
                    disabled={busy === c.id || nostr.busy?.id === c.id}
                    onChange={() => void toggleName(c)}
                    aria-label={`Hide name: ${clipDisplayTitle(c)}`}
                    data-my-clip-hide-name
                  />
                  <span aria-hidden="true">Hide name</span>
                </label>
              )}
              <button
                type="button"
                className="btn-ghost min-h-11 shrink-0 disabled:opacity-40"
                disabled={busy === c.id || nostr.busy?.id === c.id}
                aria-label={`Delete ${clipDisplayTitle(c)}`}
                onClick={() => void remove(c)}
                data-my-clip-delete
              >
                {busy === c.id ? '…' : 'DELETE'}
              </button>
              {/* A guest's clip and one with a hidden name are never posted, and their video can be saved. */}
              {onNostr ? (
                <ClipNostrLine id={c.id} title={clipDisplayTitle(c)} state={nostr.stateOf(c)} hidden={!!c.hideName} nostr={nostr} disabled={busy === c.id} panelOpen={panel?.id === c.id && panel.shown}>
                  {videoButton(c, !c.hideName && nostr.stateOf(c).note !== 'there')}
                </ClipNostrLine>
              ) : <div className="basis-full">{videoButton(c, false)}</div>}
              {panel?.id === c.id && (
                <div className="basis-full mt-2" hidden={!panel.shown}>
                  <RowVideo clip={c} shown={panel.shown} nostr={nostr} mayPost={onNostr && !c.hideName && nostr.stateOf(c).note !== 'there'} onHeld={setHeld} />
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {onNostr && left.length > 0 && (
        <div className="mt-6" data-clip-nostr-left>
          <h3 className="font-display text-lg mb-1">Deleted here, still on Nostr</h3>
          <ul className="flex flex-col divide-y divide-bone/10">
            {left.map((x) => (
              <li key={x.id} className="py-2" data-clip-nostr-left-id={x.id}>
                <p className="text-sm text-bone break-words">{x.title}</p>
                <ClipNostrLine id={x.id} title={x.title} state={LEFT} hidden nostr={nostr} />
              </li>
            ))}
          </ul>
        </div>
      )}
      {/* A clip that is gone from both lists still says what its removal did. */}
      {onNostr && clips && Object.entries(nostr.results).map(([id, r]) => (
        r && !clips.some((c) => c.id === id) && !left.some((x) => x.id === id)
          ? <div key={id} className="mt-3"><ClipNostrResultLines result={r} /></div> : null
      ))}
      {confirmElement}
    </section>
  );
}

/** The panel of the clip page in a row. A clip follows its episode when the feed names a new file, as ▶ does. */
function RowVideo({ clip, shown, nostr, mayPost, onHeld }: { clip: StoredClip; shown: boolean; nostr: ClipNostr; mayPost: boolean; onHeld: (held: VideoHeld) => void }) {
  const { video } = clip.snapshot;
  const [url, setUrl] = useState<string | null>(video?.file === 'alternate' ? video.url : null);
  useEffect(() => {
    if (url) return;
    let gone = false;
    void resolveEpisodeByGuid(clip.feedGuid, clip.itemGuid).catch(() => null).then((e) => { if (!gone) setUrl(e?.enclosureUrl || clip.enclosureUrl); });
    return () => { gone = true; };
  }, [url, clip]);
  if (!url) return <p className="text-sm text-muted" role="status">Loading the episode…</p>;
  return <SaveVideo clip={clip} url={url} shown={shown} panelId={`my-clip-video-${clip.id}`} nostr={nostr} mayPost={mayPost} onHeld={onHeld} />;
}
