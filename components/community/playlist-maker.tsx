'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useApp } from '@/lib/store';
import { NEW_DRAFT_PREFIX, storage, type PlaylistDraftCache } from '@/lib/storage';
import { ModalShell } from '@/components/modal-shell';
import { RowThumb } from '@/components/chapter-ui';
import { artCandidates, mapLimit, randomId } from '@/lib/util';
import { whyNotPlayable, type SongKnown } from './song-check';
import { SongPreviewButton } from '@/components/community/song-preview-button';
import { cleanText } from '@/lib/community/clean-text';
import { coverSpots, pickCoverLinks } from '@/lib/community/cover-pick';
import { closedService } from '@/lib/moved-feeds';
import {
  ART_MIN_PX, MAX_TITLE_LEN, MAX_OWNER_NAME_LEN, addSongs, artUploadServers, MIN_SONGS, songsAddedElsewhere, validatePlaylistDraft,
  type ArtRefusal, type CommunityPlaylistSummary, type DraftProblem, type PlaylistDraft, type PlaylistSong,
} from '@/lib/community/rules';
import {
  NoSignerError, SignFailedError, SignTimeoutError, communityStoreOff, deleteOwnPlaylist, fetchCommunityPlaylists, fetchPlaylist, publishPlaylist, savePlaylist,
  type CommunitySigner,
} from '@/lib/community/client';
import { ensureGuestKey, guestSigner, loadGuestKey, type GuestKeyInfo } from '@/lib/community/guest-key';
import { useGuestKey } from '@/lib/community/use-guest-key';
import { dropLocalDraft, guestDefaultHasOwnSlot, isNewDraftSlot, moveGuestNewDrafts, nostrDraftSlot, withLabels, type DraftSong } from '@/lib/community/local-drafts';
import { NOSTR_PLAYLISTS_ON, NOSTR_PLAYLIST_POINTERS_ON } from '@/lib/nostr-playlists-flag';
import { nostrSendType } from '@/lib/nostr-send';
import { useNostrSend } from '@/lib/use-nostr-send';
import type { NostrEntry, PointerResult } from '@/lib/nostr/playlists';
import { decodeBase, encodeBase } from '@/lib/nostr/playlist-event';
import { ArtUploadError, fetchBlossomServers, uploadPlaylistArt, type ArtUploadFailure } from '@/lib/community/blossom';
import { COMMUNITY_PLAYLISTS_ON, communityCoverUrl, communityFeedUrl, communityIdFromFeedUrl, coverVersion } from '@/lib/curated-playlists';
import { textHoldsSecret } from '@/lib/nostr/npub-input';
import { PlaylistPublished } from './playlist-published';
import { AddSongsSheet } from './add-songs-sheet';
import { PublishChecklist } from './publish-checklist';
import { StartChoice, type StartChoiceFor } from './start-choice';

// The resolver's page size (`MAX_BATCH` in lib/pi-batch.ts, which is server-only and cannot be imported here).
const RESOLVE_PAGE = 100;

/**
 * How many songs the EDIT view checks for a dead file per load. Each check is
 * one `/api/audio-probe`, which allows 120 a minute per address; a check the
 * route refuses counts as "could not ask" and marks nothing, so a long playlist
 * is never marked wrongly, only partly.
 */
const MAX_EDIT_CHECKS = 200;

type Labels = Record<string, { title: string; artist?: string; image?: string }>;

/** A server refusal, per problem. */
type Refusal =
  | DraftProblem
  | { kind: 'art'; reason: ArtRefusal }
  | { kind: 'song-not-found'; itemGuid: string }
  | { kind: 'not-music'; itemGuid: string }
  | { kind: 'song-gone'; itemGuid: string; service: string };

const ART_WORDS: Record<ArtRefusal, string> = {
  'too-small': `The picture must be at least ${ART_MIN_PX} px on its shortest side.`,
  format: 'Use a PNG or JPEG picture.',
  'not-image': 'That link is not a picture we can read.',
};

const UPLOAD_WORDS: Record<ArtUploadFailure, string> = {
  'not-image': 'That file is not a picture we can read. Use a JPEG or PNG.',
  'too-small': `The picture must be at least ${ART_MIN_PX} px on its shortest side.`,
  refused: 'The picture host refused the upload. Try again, or paste a link.',
  network: 'The upload did not finish. Check your connection and try again.',
  'bad-answer': 'The picture host gave an answer we cannot use. Try again, or paste a link.',
};

function problemText(p: Refusal, labels: Labels): string {
  const song = (guid: string) => labels[guid]?.title ?? 'A song';
  switch (p.kind) {
    case 'title-missing': return 'Add a title.';
    case 'title-too-long': return 'The title is too long.';
    case 'description-too-long': return 'The description is too long.';
    case 'name-too-long': return 'The name is too long.';
    case 'too-few-songs': return `Add ${MIN_SONGS - p.have} more ${MIN_SONGS - p.have === 1 ? 'song' : 'songs'}.`;
    case 'too-many-songs': return 'The playlist has too many songs.';
    case 'duplicate-song': return `${song(p.itemGuid)} is in the playlist twice.`;
    case 'bad-song': return 'One song in the playlist is not valid. Remove it.';
    case 'art-not-https': return 'The picture link must start with https://';
    case 'art-bad-link': return 'The picture link is not a valid address.';
    // Never quotes the text: the key must not be printed again anywhere.
    case 'secret': return `The ${p.field} holds what looks like a secret key or a wallet connection. Remove it: a playlist is public.`;
    case 'art': return ART_WORDS[p.reason] ?? ART_WORDS['not-image'];
    case 'song-not-found': return `${song(p.itemGuid)} was not found. Remove it and try again.`;
    case 'not-music': return `${song(p.itemGuid)} is not a music track. Remove it and try again.`;
    case 'song-gone': return `${song(p.itemGuid)} cannot play: its host (${p.service}) closed. Remove it and try again.`;
  }
}

/**
 * What PUBLISH still needs, in one short line beside it; null when it can send.
 * A secret key in the title or description comes first: it must be removed
 * before anything is sent. Nobody needs an account to publish: signed out, the
 * playlist goes out under a key this browser makes and keeps (docs/feeds.md,
 * "Making a playlist without a Nostr account"). The full list is
 * <PublishChecklist>, opened by a press.
 */
function whyNot(v: ReturnType<typeof validatePlaylistDraft>): string | null {
  if (v.ok) return null;
  const order: DraftProblem['kind'][] = ['secret', 'too-few-songs', 'title-missing'];
  const first = order.map((k) => v.problems.find((p) => p.kind === k)).find(Boolean) ?? v.problems[0];
  return problemText(first, {}).replace(/\.$/, '');
}

/** A new-playlist draft with anything in it: only such a draft moves to the account at sign-in. */
const hasWork = (d: PlaylistDraft) => !!(d.title.trim() || d.description.trim() || d.artUrl || d.songs.length);

/** The form's owner while signed out. Never an npub, so it cannot match one. */
const GUEST = ':guest';

/** What PUBLISH and SAVE say where the deploy has no store (`storeOff`). The draft is on disk already. */
const SAVING_OFF = 'Saving playlists is off on this site for now. Your playlist stays on this device.';
/** The same, where a signed-in maker can still publish a NEW playlist to Nostr (no store needed). */
const SAVING_OFF_NOSTR = 'RSS playlists are off on this site for now. PUBLISH sends this playlist to Nostr only.';

/** How long the Nostr copy waits for the signer before it says so (a hung extension never answers). */
const MIRROR_WAIT_MS = 120_000;

/**
 * "Also send to Nostr" (lib/nostr-send.ts): offered in this build. Off for every account
 * until it ticks the box beside PUBLISH / SAVE; then it stays ticked (Chad, 2026-12-20).
 */
const NOSTR_SEND = nostrSendType('playlists');

/**
 * The Nostr copy of a playlist hosted as RSS, its POINTER (`point`, the pointer
 * switch), or its delete (docs/feeds.md, "Nostr-only playlists").
 *
 * `kept`: a SAVE with the box off left an entry on Nostr as it was (its title or picture
 * can be old), said with UPDATE IT and REMOVE IT FROM NOSTR. `unknown`: not every relay
 * answered, so whether an entry is there could not be checked; nothing was signed.
 * `removeOnly`: a delete of the Nostr entry alone, the playlist stays.
 */
type MirrorState = {
  op: 'copy' | 'point' | 'delete';
  id: string;
  feedUrl: string;
  state: 'sending' | 'sent' | 'too-large' | 'removed' | 'failed' | 'none' | 'kept' | 'unknown';
  naddr?: string;
  why?: string;
  removeOnly?: boolean;
};

/** Words for a Nostr write that failed after the signer was asked. */
function nostrWhy(e: unknown): string {
  const name = e instanceof Error ? e.name : '';
  if (e instanceof NoSignerError || (e instanceof Error && /No Nostr signer/.test(e.message))) return 'No signer is connected.';
  if (name === 'SignStoppedError' || name === 'TimeoutError') return 'Your signer did not answer.';
  if (name === 'WrongSignerError') return 'Your signer answered with another account.';
  if (name === 'NoRelayAcceptedError') return 'No relay took it.';
  if (e instanceof SignFailedError) return 'Your signer did not sign.';
  return 'It could not be sent.';
}

const ICON_BTN = 'inline-flex h-8 w-8 items-center justify-center border border-bone/30 text-bone/80 hover:border-bone/60 hover:text-bone disabled:opacity-30';

export function PlaylistMaker() {
  const identity = useApp((s) => s.identity);
  const setSignInOpen = useApp((s) => s.setSignInOpen);
  // The guest key's PUBLIC half, read once at mount and never made by looking at
  // the page (`undefined` while it is read). It decides which playlists this browser
  // may edit signed out; the key is made only when someone publishes or uploads a
  // cover with no account (`ensureGuestKey`, below).
  const guest = useGuestKey();
  // Who signs the playlist on screen. The playlist's OWNER decides when one is
  // opened for editing (the account, or the guest key of this browser); a new
  // playlist goes out under the account, or under the guest key when signed out.
  const [signAs, setSignAs] = useState<'account' | 'guest'>('account');
  // The guest key's npub while a guest-made playlist is open: the draft slot of that
  // edit. `null` is the account's slot, or the `:guest` slot of a NEW signed-out one.
  const [guestSlot, setGuestSlot] = useState<string | null>(null);
  // After a publish without an account: did this browser keep the key? false says so, plainly.
  const [guestKept, setGuestKept] = useState<boolean | null>(null);
  // The guest key this page made (the start choice, a PUBLISH, an UPLOAD). `guest` above is
  // read once at mount and stays as it was, on purpose: the load effect runs on it, and a
  // rerun resets the form. This one only answers "does this browser hold a key now?".
  const [guestMade, setGuestMade] = useState<GuestKeyInfo | null>(null);
  // <StartChoice> was closed or answered on this page: it does not open again BY ITSELF
  // until the next visit. PUBLISH and UPLOAD still open it while no choice is made.
  const [startDone, setStartDone] = useState(false);
  // <StartChoice> opened by a press of PUBLISH or UPLOAD (null: not by a press).
  const [startFor, setStartFor] = useState<Exclude<StartChoiceFor, 'start'> | null>(null);

  // Who the form on screen belongs to: an npub, or GUEST signed out. A draft is written
  // only while this equals the current owner, so one account's form is never saved under
  // another's key. The one crossing is deliberate: a GUEST draft MOVES to the account
  // that signs in (the load effect below).
  const [formOwner, setFormOwner] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  // The NAME box: who made the playlist, printed as the feed's author. Typed, never
  // read from the Nostr profile (Chad, 2026-11-16).
  const [ownerName, setOwnerName] = useState('');
  const [artUrl, setArtUrl] = useState('');
  const [songs, setSongs] = useState<PlaylistSong[]>([]);
  const [labels, setLabels] = useState<Labels>({});
  const [editingId, setEditingId] = useState<string | null>(null);
  // `?draft=new-<id>`: a further unpublished draft started from the player's
  // "+ PLAYLIST" (`lib/community/local-drafts.ts`). Its own slot; null is the default one.
  const [localDraft, setLocalDraft] = useState<`new-${string}` | null>(null);
  // When the draft on screen was started, kept on every write so the drafts list in
  // "+ PLAYLIST" stays in order.
  const createdAt = useRef<number | null>(null);
  const [expectedUpdatedAt, setExpectedUpdatedAt] = useState<string | null>(null);
  // Set by a user change, never by a load: only then is a draft written.
  const [dirty, setDirty] = useState(false);
  // The slot's songs as this page last LOADED or WROTE them, replaced each time.
  // The player's "+ PLAYLIST" adds to the same slot behind this page (this tab or
  // another), and this form writes its WHOLE draft on every change: what is on
  // disk and in neither this list nor the form is such an add, and is taken in
  // (`songsAddedElsewhere`) — before a write, and when the slot changes. Without
  // it the next edit wrote the older list over the add (PR #673's review).
  const seen = useRef<PlaylistSong[]>([]);
  const [unsaved, setUnsaved] = useState(false);
  // Opens <AddSongsSheet>.
  const [addOpen, setAddOpen] = useState(false);
  // The UPLOAD button: in flight, and the one line under the art field.
  const [uploading, setUploading] = useState(false);
  const [uploadNote, setUploadNote] = useState<string | null>(null);
  const artFileRef = useRef<HTMLInputElement>(null);
  // Bumped on every account switch, so an upload that finishes after one never
  // writes its link into the next account's form.
  const formGen = useRef(0);
  // The EDIT view's dead-song warning. `known` holds what the row load learned
  // about each song (its file, Podcast Index's "not found"), so the check asks
  // nothing twice; `checked` is every song already asked about, so a move or a
  // remove does not ask again; `dead` is the answer.
  const known = useRef<Record<string, SongKnown>>({});
  const checked = useRef<Set<string>>(new Set());
  const [dead, setDead] = useState<Record<string, true>>({});
  const [checkReady, setCheckReady] = useState(false);
  // The signed-in user's own Blossom servers (kind:10063). `null` while the read
  // is in flight; the promise is kept so an UPLOAD pressed before it lands waits for it.
  const [userServers, setUserServers] = useState<string[] | null>(null);
  const serversRead = useRef<Promise<string[]> | null>(null);
  const [busy, setBusy] = useState(false);
  const [refusals, setRefusals] = useState<Refusal[]>([]);
  const [note, setNote] = useState<string | null>(null);
  // A whole album whose add ended after Add songs was closed: what came of it.
  const [lateAdd, setLateAdd] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  // 'nostr-gone': a Nostr playlist opened by its link was deleted (it had no feed address).
  const [deleted, setDeleted] = useState<'deleted' | 'gone' | 'nostr-gone' | null>(null);
  // Nostr, with the switch on (lib/nostr-playlists-flag.ts). `nostrEdit`: the Nostr-only
  // playlist on screen (`?naddr=`). `target`: what a NEW playlist of an ACCOUNT publishes
  // as (Chad, 2026-12-14: new ones do both; a guest key stays RSS only, his D3 answer).
  const [nostrEdit, setNostrEdit] = useState<{ naddr: string; d: string } | null>(null);
  const [target, setTarget] = useState<'rss' | 'nostr'>('rss');
  // The playlist on screen, as the relays answered for this account's own entry: read once
  // when an edit opens, and set by this page's own sends and removals (`entryGen` drops a
  // read that finished after one). Only for an account's RSS playlist, where the box shows.
  const [entry, setEntry] = useState<{ id: string; state: NostrEntry | 'checking' } | null>(null);
  const entryGen = useRef(0);
  const setEntryNow = useCallback((id: string, state: NostrEntry) => { entryGen.current += 1; setEntry({ id, state }); }, []);
  // REMOVE IT FROM NOSTR asks first: the id it removes.
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  const [nostrPublished, setNostrPublished] = useState<{ naddr: string; title: string; tracks: number } | null>(null);
  const [mirror, setMirror] = useState<MirrorState | null>(null);
  const [linkCopied, setLinkCopied] = useState<boolean | null>(null);
  const [mounted, setMounted] = useState(false);
  const [gaveUp, setGaveUp] = useState(false);
  const [published, setPublished] = useState<{
    id: string; feedUrl: string; title: string; tracks: number; summary: CommunityPlaylistSummary | null;
  } | null>(null);
  // <PublishChecklist>: PUBLISH pressed while something is missing.
  const [checkOpen, setCheckOpen] = useState(false);
  const titleRef = useRef<HTMLInputElement>(null);
  // Signed out on `?id=`: editing a stored playlist needs its owner, so the page asks for a sign-in.
  const [editNeedsSignIn, setEditNeedsSignIn] = useState(false);
  // Said once, when the draft made signed out replaced an older unsent one of this account.
  const [carryNote, setCarryNote] = useState<string | null>(null);
  // Songs added to the slot while a PUBLISH or SAVE was out, so not in it: kept as
  // the playlist's unsaved changes, and said on the published screen.
  const [lateAdds, setLateAdds] = useState(0);
  // The signed-out form as last written, for the sign-in that follows. The `:guest`
  // slot on disk covers a sign-in that leaves the page (Amber); this copy covers a
  // write the disk refused, which the slot alone would lose.
  const guestWork = useRef<PlaylistDraftCache | null>(null);
  // The server said this deploy has no store (alpha until its COMMUNITY_DB_URL is
  // set): the form works, PUBLISH and SAVE keep the playlist on this device and
  // say so, and nothing is signed or sent. Asked once, at run time, never from a
  // build-time value; a failed ask leaves saving on, so the server stays the one
  // that refuses (`communityStoreOff`).
  const [storeOff, setStoreOff] = useState(false);
  useEffect(() => {
    let live = true;
    void communityStoreOff().then((off) => { if (live && off) setStoreOff(true); });
    return () => { live = false; };
  }, []);

  const npub = identity?.npub ?? null;
  const pubkey = identity?.pubkey ?? null;
  const name = identity?.profile?.display_name || identity?.profile?.name || (npub ? `${npub.slice(0, 12)}…` : '');
  const owner = npub ?? GUEST;
  const ready = formOwner === owner;
  // "Also send to Nostr": one value with the switch on "Posting to Nostr" (lib/use-nostr-send.ts).
  const [sendOn, setSendOn, sendVisitOnly] = useNostrSend('playlists', npub);
  // Where the box shows: an account's RSS playlist, new or its own edit. Not signed out, not
  // under the browser's own key, not a Nostr-only playlist (that is its own choice above).
  const boxShown = NOSTR_SEND.offered && !!identity && !storeOff && !nostrEdit
    && (editingId ? signAs === 'account' : !NOSTR_PLAYLISTS_ON || target === 'rss');
  // Where the draft on screen is kept: the account's slot, the guest key's slot for an
  // edit of a guest-made playlist, or (null) the `:guest` slot of a new signed-out one.
  const slot = guestSlot ?? npub;

  // A stored npub with no identity yet is a restore in flight, not a signed-out visitor.
  useEffect(() => {
    setMounted(true);
    const timer = setTimeout(() => setGaveUp(true), 8000);
    return () => clearTimeout(timer);
  }, []);
  const restoring = mounted && !identity && !gaveUp && !!storage.npub.get();
  // No choice made yet: a NEW playlist, nobody signed in, and no guest key in this browser,
  // read or made. Then the only thing that makes a key is I DON'T HAVE NOSTR in
  // <StartChoice>: PUBLISH and UPLOAD open it instead (Chad, 2026-11-19: he made a playlist
  // under a browser key "without even knowing that I could tie it to my Nostr").
  const needsChoice = !identity && !editingId && !guest && !guestMade;
  // <StartChoice> opens by itself once per visit, when no sign-in is being restored (a
  // stored npub is a person who has Nostr) and the key read has answered
  // (`guest === undefined` is the read in flight: a key holder would see a flash).
  // `needsChoice` gates both: a sign-in that lands closes it, whatever opened it.
  const askStart = needsChoice
    && (startFor !== null || (!startDone && guest === null && !storage.npub.get()));
  // A sign-in answers a press of PUBLISH or UPLOAD too: forget it, so a later sign-out
  // on this page does not bring that dialog back.
  useEffect(() => { if (identity) setStartFor(null); }, [identity]);

  // ---- load: the saved draft, or the stored playlist in edit mode ----------
  useEffect(() => {
    // The guest key is still being read: an edit needs to know whose playlist is whose.
    if (guest === undefined) return;
    // An account switch: nothing of the last account's form survives.
    setSignAs('account'); setGuestSlot(null); setGuestKept(null);
    setFormOwner(null); setTitle(''); setDescription(''); setOwnerName(''); setArtUrl(''); setSongs([]); setLabels({});
    setEditingId(null); setLocalDraft(null); createdAt.current = null; setExpectedUpdatedAt(null); setDirty(false); setUnsaved(false); setRefusals([]);
    setNostrEdit(null); setTarget('rss'); setNostrPublished(null); setMirror(null); setLinkCopied(null);
    entryGen.current += 1; setEntry(null); setConfirmRemove(null);
    setNote(null); setLoadError(null); setDeleted(null); setPublished(null); setConfirmDelete(false);
    setUploadNote(null); setUploading(false); formGen.current += 1;
    setCheckOpen(false); setEditNeedsSignIn(false); setCarryNote(null); setLateAdds(0);
    known.current = {}; checked.current = new Set(); setDead({}); setCheckReady(false);
    seen.current = [];
    const params = new URLSearchParams(window.location.search);
    const id = params.get('id');
    // With the switch off the parameter does not exist: nothing reads kind 32333.
    const naddrParam = NOSTR_PLAYLISTS_ON && !id ? params.get('naddr') : null;
    let wanted = params.get('draft');
    // `?new=1`, what every "make" button links to: a NEW playlist in a slot of its own. The
    // bare address opens the unsent draft of the default slot, so a person who pressed
    // "make" got their last one back with no word (Chad, 2026-12-19). The address takes the
    // slot's name, so a reload, or a sign-in that leaves the page, comes back to this one.
    if (!id && !naddrParam && !wanted && params.get('new')) {
      wanted = `${NEW_DRAFT_PREFIX}${randomId()}`;
      window.history.replaceState(null, '', `/playlists/make?draft=${wanted}`);
    }
    const local = !id && !naddrParam && isNewDraftSlot(wanted) ? wanted : null;
    const apply = (c: PlaylistDraftCache) => {
      createdAt.current = c.createdAt ?? null;
      seen.current = c.draft.songs;
      setTitle(c.draft.title); setDescription(c.draft.description); setOwnerName(c.draft.ownerName); setArtUrl(c.draft.artUrl ?? '');
      setSongs(c.draft.songs); setLabels(c.labels); setEditingId(c.editingId); setExpectedUpdatedAt(c.expectedUpdatedAt);
    };
    if (local) {
      // A named draft from "+ PLAYLIST". Signed in, any made signed out move first.
      if (npub) moveGuestNewDrafts(npub);
      const cached = storage.playlistDraft.get(npub, local);
      if (cached) apply({ ...cached, editingId: null, expectedUpdatedAt: null });
      setLocalDraft(local);
      setFormOwner(npub ?? GUEST);
      return;
    }
    if (naddrParam && !npub) {
      // A Nostr playlist is changed only by the key that signed it.
      setEditNeedsSignIn(true);
      setFormOwner(GUEST);
      return;
    }
    if (!npub && !id) {
      // Signed out the form works on the `:guest` slot, so a visitor can build the
      // playlist first, and publish with no account (the guest key) or sign in and
      // publish as that account (Chad, 2026-11-15, 2026-11-19).
      const cached = storage.playlistDraft.get(null);
      if (cached) apply({ ...cached, editingId: null, expectedUpdatedAt: null });
      setFormOwner(GUEST);
      return;
    }
    let live = true;
    (async () => {
      if (!id && !naddrParam && npub) {
        moveGuestNewDrafts(npub);
        // The draft made signed out MOVES to this account, as the listen queue's
        // `:guest` copy does: left under `:guest`, the next account to sign in on
        // this device would take it again. Cleared only once the account's copy
        // LANDED, so a refused write never loses it from both places. An Amber
        // sign-in reloads the page, so this cannot tell a sign-in from a restore;
        // it moves at the first signed-in load either way.
        const work = guestWork.current ?? (guestDefaultHasOwnSlot(npub) ? null : storage.playlistDraft.get(null));
        guestWork.current = null;
        const own = storage.playlistDraft.get(npub);
        if (work && hasWork(work.draft)) {
          const moved: PlaylistDraftCache = { ...work, editingId: null, expectedUpdatedAt: null };
          apply(moved);
          const landed = storage.playlistDraft.set(npub, moved);
          if (landed) storage.playlistDraft.clear(null);
          setUnsaved(!landed);
          // The work just done wins over an older unsent draft, and says so.
          if (own && hasWork(own.draft) && JSON.stringify(own.draft) !== JSON.stringify(moved.draft)) {
            setCarryNote('This is the playlist you made before you signed in. It replaced an older unsent draft on this device.');
          }
        } else {
          // An emptied form leaves an empty `:guest` slot: nothing to move, so nothing to keep.
          if (work) storage.playlistDraft.clear(null);
          if (own) apply(own);
        }
        setFormOwner(npub);
        return;
      }
      // Titles for the rows from a page of the app's own resolver.
      const takeLabels = (eps: Array<{ guid?: string; title?: string; feedTitle?: string; image?: string; feedImage?: string; enclosureUrl?: string; unresolved?: string }>, l: Labels) => {
        for (const e of eps) {
          if (e.guid) {
            known.current[e.guid] = {
              ...(e.enclosureUrl ? { enclosureUrl: e.enclosureUrl } : {}),
              ...(e.unresolved === 'not-found' ? { notFound: true } : {}),
            };
          }
          if (e.guid && e.title && !e.unresolved) {
            l[e.guid] = { title: e.title, ...(e.feedTitle ? { artist: e.feedTitle } : {}), ...((e.image || e.feedImage) ? { image: e.image || e.feedImage } : {}) };
          }
        }
      };
      if (naddrParam && npub) {
        const m = await import('@/lib/nostr/playlists');
        const ptr = m.decodePlaylistNaddr(naddrParam);
        if (!live) return;
        if (!ptr) { setLoadError('That is not a playlist link.'); setFormOwner(owner); return; }
        if (ptr.pubkey !== pubkey) { setLoadError('Only the person who made this playlist can edit it.'); setFormOwner(owner); return; }
        const r = await m.fetchNostrPlaylist(naddrParam, { fresh: true });
        if (!live) return;
        if (r.state === 'deleted') { setDeleted('nostr-gone'); setFormOwner(owner); return; }
        if (r.state !== 'found') {
          setLoadError(r.state === 'unreadable' ? 'The relays did not answer. Reload the page to try again.' : 'We could not find that playlist on the relays.');
          setFormOwner(owner);
          return;
        }
        if (r.playlist.feed) {
          // The Nostr copy of an RSS playlist: its source is the stored row
          // (docs/feeds.md, "Nostr-only playlists"), so it is edited there.
          const own = communityIdFromFeedUrl(r.playlist.feed);
          if (own === ptr.d) { window.location.replace(`/playlists/make?id=${encodeURIComponent(own)}`); return; }
          setLoadError('This playlist is the copy of an RSS feed. Edit it where its feed is made.');
          setFormOwner(owner);
          return;
        }
        setNostrEdit({ naddr: naddrParam, d: ptr.d });
        const base = encodeBase(r.event.created_at, r.event.id);
        const cached = storage.playlistDraft.get(npub, nostrDraftSlot(ptr.d));
        // A restored draft keeps the version it was made against, as an RSS edit does.
        if (cached) apply({ ...cached, editingId: null, expectedUpdatedAt: cached.expectedUpdatedAt ?? base });
        else {
          // The RAW text the event holds, never the masked text Buddy shows: a SAVE
          // would publish the asterisks as the title.
          setTitle(r.playlist.title); setDescription(r.playlist.description); setOwnerName(r.playlist.maker); setArtUrl(r.playlist.image ?? '');
          setSongs(r.playlist.songs); setExpectedUpdatedAt(base);
          seen.current = r.playlist.songs;
        }
        setFormOwner(owner);
        const l: Labels = {};
        try {
          let offset: number | null = 0;
          while (offset !== null && live) {
            const j = await m.loadNostrPlaylistPage({ feedUrl: naddrParam, offset, limit: RESOLVE_PAGE });
            if (!j.episodes) break;
            takeLabels(j.episodes as Parameters<typeof takeLabels>[0], l);
            offset = typeof j.nextOffset === 'number' ? j.nextOffset : null;
          }
        } catch { /* rows keep a plain name */ }
        if (live) { setLabels((held) => ({ ...l, ...held })); setCheckReady(true); }
        return;
      }
      if (!id) return;
      const p = await fetchPlaylist(id);
      if (!live) return;
      if (!p) { setLoadError('We could not load that playlist.'); setFormOwner(owner); return; }
      // The playlist's OWNER decides who signs: this account, or the guest key this
      // browser holds. Anyone else may not edit it.
      const mine: 'account' | 'guest' | null = pubkey && p.ownerPubkey === pubkey ? 'account'
        : guest && p.ownerPubkey === guest.pubkey ? 'guest' : null;
      if (!mine) {
        if (!npub) setEditNeedsSignIn(true);
        else setLoadError('Only the person who made this playlist can edit it.');
        setFormOwner(owner);
        return;
      }
      setSignAs(mine);
      if (mine === 'guest') setGuestSlot(guest!.npub);
      const cached = storage.playlistDraft.get(mine === 'guest' ? guest!.npub : npub, id);
      // A restored draft keeps the version it was MADE against. If the playlist changed
      // elsewhere since, SAVE then gets the 409 "changed elsewhere" warning; taking the
      // server's version here would overwrite that change with no word.
      if (cached) apply({ ...cached, editingId: id, expectedUpdatedAt: cached.expectedUpdatedAt ?? p.updatedAt });
      else {
        setTitle(p.title); setDescription(p.description); setOwnerName(p.ownerName ?? ''); setArtUrl(p.artUrl ?? '');
        setSongs(p.songs); setEditingId(p.id); setExpectedUpdatedAt(p.updatedAt);
        seen.current = p.songs;
      }
      setFormOwner(owner);
      // Unsaved changes started by "+ PLAYLIST" carry labels for the songs it added
      // only, so the rows are resolved unless EVERY song has its label.
      if (cached && cached.draft.songs.every((s) => cached.labels[s.itemGuid])) { setCheckReady(true); return; }
      // Titles for the rows: the app's own resolver, one page of RESOLVE_PAGE at a time.
      const l: Labels = {};
      try {
        let offset: number | null = 0;
        while (offset !== null && live) {
          const r: Response = await fetch(`/api/playlist?url=${encodeURIComponent(communityFeedUrl(p.id))}&limit=${RESOLVE_PAGE}&offset=${offset}`);
          const j = r.ok ? await r.json() : null;
          if (!j) break;
          takeLabels(j.episodes ?? [], l);
          offset = typeof j.nextOffset === 'number' ? j.nextOffset : null;
        }
      } catch { /* rows keep a plain name */ }
      if (live) { setLabels((held) => ({ ...l, ...held })); setCheckReady(true); }
    })();
    return () => { live = false; };
    // `guest` is read once at mount, so this runs again only when that read lands.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [npub, pubkey, guest]);

  // The slot this form writes: the edit's `:<id>`, a `new-<id>` draft, or (undefined) the default one.
  const draftId = editingId ?? (nostrEdit ? nostrDraftSlot(nostrEdit.d) : null) ?? localDraft ?? undefined;

  // Take in the songs "+ PLAYLIST" added to this slot behind the form (see `seen`).
  // Songs and their labels ONLY: the title and the rest are the form's, and never
  // `expectedUpdatedAt` — the sheet may seed an edit slot from a NEWER server copy,
  // and taking its version would turn the 409 "changed elsewhere" into an overwrite.
  // True when there was something to take in.
  const takeInAdds = useCallback((onDisk: PlaylistDraftCache | null, current: PlaylistSong[]): boolean => {
    if (!onDisk) return false;
    const add = songsAddedElsewhere(seen.current, onDisk.draft.songs, current);
    if (!add.length) return false;
    setSongs((cur) => {
      const more = songsAddedElsewhere([], add, cur);
      return more.length ? [...cur, ...more] : cur;
    });
    setLabels((cur) => {
      // Own keys and `fromEntries`: a feed may name an item `__proto__`.
      const got = add.filter((a) => !Object.hasOwn(cur, a.itemGuid) && Object.hasOwn(onDisk.labels, a.itemGuid));
      return got.length ? { ...cur, ...Object.fromEntries(got.map((a) => [a.itemGuid, onDisk.labels[a.itemGuid]])) } : cur;
    });
    // So the form writes the merged list back (with any change of its own).
    setDirty(true);
    return true;
  }, []);

  // ---- follow the slot: an add from the player, in this tab or another -------
  const songsNow = useRef(songs);
  songsNow.current = songs;
  useEffect(() => {
    // Not while a PUBLISH or SAVE is out: its success moves the form from one slot to
    // another in two renders, and in between `draftId` names the DEFAULT slot — a pull
    // there merged the account's other draft into the form, and the next write put
    // the published form over it. Adds that land meanwhile are not lost: a success
    // reads them from the slot (`late`), and after a failure this runs again.
    if (!ready || busy || deleted || loadError) return;
    const pull = () => { takeInAdds(storage.playlistDraft.get(slot, draftId), songsNow.current); };
    // An add between the load (or the request) and this subscription.
    pull();
    return storage.playlistDraft.watch(slot, draftId, pull);
  }, [slot, draftId, ready, busy, deleted, loadError, takeInAdds]);

  // ---- save the draft after a user change ----------------------------------
  useEffect(() => {
    if (!ready || !dirty || published || deleted || loadError) return;
    // Merge at the WRITE, not only in the watcher: another tab's `storage` event is
    // asynchronous, so an edit right after its add can run first. Something to take
    // in repaints now, and the run that follows writes the merged list.
    if (takeInAdds(storage.playlistDraft.get(slot, draftId), songs)) return;
    const cache: PlaylistDraftCache = {
      draft: { title, description, ownerName, artUrl: artUrl.trim() === '' ? null : artUrl, songs },
      editingId, expectedUpdatedAt, labels,
      createdAt: createdAt.current ?? (createdAt.current = Date.now()),
    };
    if (!slot && !localDraft) guestWork.current = cache;
    // Before the write: `set` notifies the watcher above at once, and this page's
    // own write must not read as an add from elsewhere.
    seen.current = songs;
    const ok = storage.playlistDraft.set(slot, cache, draftId);
    setUnsaved(!ok);
  }, [slot, ready, dirty, published, deleted, loadError, title, description, ownerName, artUrl, songs, labels, editingId, localDraft, draftId, expectedUpdatedAt, takeInAdds]);

  const draft: PlaylistDraft = useMemo(
    () => ({ title, description, ownerName, artUrl: artUrl.trim() === '' ? null : artUrl.trim(), songs }),
    [title, description, ownerName, artUrl, songs],
  );
  const verdict = useMemo(() => validatePlaylistDraft(draft, textHoldsSecret), [draft]);
  const blocked = whyNot(verdict);
  // What <PublishChecklist> lists: the three requirements, then every other refusal.
  const problems = verdict.ok ? [] : verdict.problems;
  const fewSongs = problems.find((p) => p.kind === 'too-few-songs');
  const otherProblems = problems.filter((p) => p.kind !== 'title-missing' && p.kind !== 'too-few-songs');
  const cleaned = cleanText(title);
  const cleanedDesc = cleanText(description);
  const cleanedName = cleanText(ownerName);

  const edit = <T,>(set: (v: T) => void) => (v: T) => { setDirty(true); set(v); };
  const move = (i: number, by: -1 | 1) => { setDirty(true); setSongs((s) => {
    const j = i + by;
    if (j < 0 || j >= s.length) return s;
    const n = s.slice(); [n[i], n[j]] = [n[j], n[i]]; return n;
  }); };
  // A whole album from Add songs: one change, so one write of the draft. A reason when
  // it may not go in: the form changed hands (an account switch) while the album was
  // checked, the caller's closure being its press's, so `gen` is that form's; or a
  // PUBLISH, SAVE or DELETE is out, whose success clears this slot and moves the form to
  // another one: songs put in between were in neither, or in the DEFAULT slot.
  const gen = formGen.current;
  const closedNow = useRef(false);
  closedNow.current = busy || !!published || !!deleted;
  const addAlbum = (items: DraftSong[]) => {
    if (gen !== formGen.current) return 'Not added: the account changed. Add the album again.';
    if (closedNow.current) return 'Not added: the playlist was being sent. Add the album again.';
    const out = addSongs(songsNow.current, items.map((x) => x.song));
    if (out.result !== 'added') return out;
    const before = songsNow.current.length;
    // Before the render: a second album landing in the same tick counts against this list.
    songsNow.current = out.songs;
    setDirty(true);
    setSongs((cur) => addSongs(cur, out.songs.slice(before)).songs);
    setLabels((l) => withLabels(l, out.songs.slice(before), items));
    return out;
  };
  // Songs taken out in Add songs, by the press that put them in. Not while a PUBLISH, SAVE
  // or DELETE is out, as `addAlbum`.
  const removeSongs = (out: PlaylistSong[]): boolean => {
    if (gen !== formGen.current || closedNow.current) return false;
    const stays = (s: PlaylistSong) => !out.some((x) => x.feedGuid === s.feedGuid && x.itemGuid === s.itemGuid);
    songsNow.current = songsNow.current.filter(stays);
    setDirty(true);
    setSongs((cur) => cur.filter(stays));
    return true;
  };
  const remove = (i: number) => { setDirty(true); setSongs((s) => s.filter((_, k) => k !== i)); };

  // Every guest key this page makes goes through here, so <StartChoice> knows one exists.
  const makeGuestKey = useCallback(async () => {
    const k = await ensureGuestKey();
    setGuestMade(k);
    return k;
  }, []);

  // Which step failed decides the words: a signer problem must never read as a
  // server problem, or the user retries a request that never left.
  const failure = useCallback((e: unknown) => {
    // The guest key is not a signer the person connects, so its failures get their own words.
    if ((editingId ? signAs === 'guest' : !identity) && (e instanceof NoSignerError || e instanceof SignFailedError)) {
      return 'This browser could not use the key it keeps for your playlists. Try again, or make the playlist again.';
    }
    if (e instanceof NoSignerError) return 'No signer is connected. Connect your signer, then try again.';
    if (e instanceof SignTimeoutError) return 'Your signer did not answer. Open it and try again.';
    if (e instanceof SignFailedError) return 'Your signer did not sign. Check that it is connected, then try again.';
    return 'Could not reach the server. Try again.';
  }, [editingId, signAs, identity]);

  // UPLOAD: the picked file goes to the Blossom server under the user's own key,
  // and only the returned link lands in the art field (lib/community/blossom.ts).
  useEffect(() => {
    setUserServers(null);
    if (!identity) { serversRead.current = null; return; }
    let live = true;
    const p = fetchBlossomServers(identity);
    serversRead.current = p;
    void p.then((s) => { if (live) setUserServers(s); });
    return () => { live = false; };
    // The pubkey, not the identity object: a profile refresh must not read the list again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [identity?.pubkey]);

  const uploadArt = async (file: File) => {
    const gen = formGen.current;
    setUploading(true); setUploadNote(null);
    try {
      const servers = userServers ?? (serversRead.current ? await serversRead.current : []);
      // Signed out, the cover is signed with the guest key: no account to ask.
      if (!identity) await makeGuestKey();
      const r = await uploadPlaylistArt(file, servers, identity ? undefined : guestSigner);
      if (gen !== formGen.current) return;
      setDirty(true); setArtUrl(r.url);
      const host = new URL(r.server).host;
      setUploadNote(r.skipped.length
        ? `Your server ${r.skipped.map((s) => new URL(s).host).join(', ')} did not take the picture. It is on ${host}. The link is in the field above.`
        : `Uploaded to ${host}. The link is in the field above.`);
    } catch (e) {
      if (gen !== formGen.current) return;
      setUploadNote(e instanceof ArtUploadError ? UPLOAD_WORDS[e.reason] : failure(e));
    } finally {
      if (gen === formGen.current) setUploading(false);
    }
  };

  // EDIT view: which songs already in the playlist cannot play any more (Chad,
  // 2026-11-15: "make it obvious which ones are dead"). A song can die after it
  // was added — RSS Blue closed under several — and the maker otherwise learns
  // it only when the playlist stops. The same check as + ADD (`whyNotPlayable`),
  // three songs at a time, once per song per load. Only a song found dead is
  // marked: "could not ask" marks nothing.
  useEffect(() => {
    if (!(editingId || nostrEdit) || !checkReady || !ready) return;
    const todo = songs.filter((s) => !checked.current.has(s.itemGuid)).slice(0, MAX_EDIT_CHECKS - checked.current.size);
    if (!todo.length) return;
    for (const s of todo) checked.current.add(s.itemGuid);
    const gen = formGen.current;
    void mapLimit(todo, 3, async (s) => {
      const why = await whyNotPlayable(s.feedGuid, s.itemGuid, known.current[s.itemGuid] ?? {});
      if (why && gen === formGen.current) setDead((d) => ({ ...d, [s.itemGuid]: true }));
    });
  }, [editingId, nostrEdit, checkReady, ready, songs]);
  const deadCount = songs.filter((s) => dead[s.itemGuid]).length;

  // What a pointer of the stored playlist says: the text the server STORED (masked on
  // Buddy), as the feed has it; the GUID is the stored one, never recomputed.
  const pointerOf = useCallback(async (id: string, feedUrl: string) => {
    if (!identity) throw new Error('not signed in');
    const stored = await fetchPlaylist(id);
    const feedGuid = (stored as { podcastGuid?: unknown } | null)?.podcastGuid;
    if (!stored || stored.ownerPubkey !== identity.pubkey || typeof feedGuid !== 'string' || !feedGuid) {
      throw new Error('could not read the stored playlist');
    }
    // The cover the feed names: the maker's own link when there is one (app/feeds/playlists/[file]/route.ts).
    return {
      stored,
      pointer: { d: id, title: stored.title, image: stored.artUrl ?? communityCoverUrl(id, coverVersion(stored.updatedAt)), feedUrl, feedGuid },
    };
  }, [identity]);

  // The Nostr copy of a playlist hosted as RSS, after the stored row is saved: only when the
  // box beside PUBLISH / SAVE was ticked at the press, or by a press of UPDATE IT or RETRY.
  // Its own try: a copy that fails never turns a saved playlist into an error.
  const copyToNostr = useCallback(async (id: string, feedUrl: string, changed = true) => {
    if (!NOSTR_SEND.offered || !identity) return;
    const gen = formGen.current;
    // The pointer switch: a pointer (feed URL, GUID, title, cover; no songs, so no
    // size limit) replaces the full copy at the same address.
    if (NOSTR_PLAYLIST_POINTERS_ON) {
      setMirror({ op: 'point', id, feedUrl, state: 'sending' });
      try {
        const m = await import('@/lib/nostr/playlists');
        const { pointer } = await pointerOf(id, feedUrl);
        const r: PointerResult = await m.pointPlaylist(pointer, identity, { changed }, AbortSignal.timeout(MIRROR_WAIT_MS));
        if (gen !== formGen.current) return;
        setEntryNow(id, 'on-nostr');
        setMirror({ op: 'point', id, feedUrl, state: r.state === 'sent' ? 'sent' : 'none', naddr: r.naddr });
      } catch (e) {
        if (gen === formGen.current) setMirror({ op: 'point', id, feedUrl, state: 'failed', why: nostrWhy(e) });
      }
      return;
    }
    setMirror({ op: 'copy', id, feedUrl, state: 'sending' });
    try {
      const m = await import('@/lib/nostr/playlists');
      const stored = await fetchPlaylist(id);
      if (!stored || stored.ownerPubkey !== identity.pubkey) throw new Error('could not read the stored playlist');
      const r = await m.mirrorPlaylist(id, stored, feedUrl, identity, AbortSignal.timeout(MIRROR_WAIT_MS));
      if (gen !== formGen.current) return;
      setEntryNow(id, r.state === 'sent' ? 'on-nostr' : 'not-on-nostr');
      setMirror(r.state === 'sent'
        ? { op: 'copy', id, feedUrl, state: 'sent', naddr: r.naddr }
        : { op: 'copy', id, feedUrl, state: r.removed ? 'removed' : 'too-large' });
    } catch (e) {
      if (gen === formGen.current) setMirror({ op: 'copy', id, feedUrl, state: 'failed', why: nostrWhy(e) });
    }
  }, [identity, pointerOf, setEntryNow]);

  // A SAVE with the box off changed the playlist. If its entry is on Nostr, that entry is now
  // old: say so, with UPDATE IT and REMOVE IT FROM NOSTR, and change nothing there (Chad,
  // 2026-12-20: no old or wrong entry left there with no word, and nothing sent by itself).
  // A READ only. A pointer that still names this feed and title is not old: the songs come
  // from the feed.
  const tellKept = useCallback(async (id: string, feedUrl: string) => {
    if (!NOSTR_SEND.offered || !identity) return;
    const gen = formGen.current;
    const op = NOSTR_PLAYLIST_POINTERS_ON ? 'point' : 'copy';
    try {
      const m = await import('@/lib/nostr/playlists');
      const pointer = NOSTR_PLAYLIST_POINTERS_ON ? (await pointerOf(id, feedUrl)).pointer : undefined;
      const r = await m.playlistEntry(identity.pubkey, id, pointer);
      if (gen !== formGen.current) return;
      setEntryNow(id, r.state);
      if (r.state === 'unknown') setMirror({ op, id, feedUrl, state: 'unknown' });
      else if (r.state === 'on-nostr' && !r.current) setMirror({ op, id, feedUrl, state: 'kept' });
    } catch {
      if (gen === formGen.current) setMirror({ op, id, feedUrl, state: 'unknown' });
    }
  }, [identity, pointerOf, setEntryNow]);

  // The Nostr entry of an RSS playlist goes: at its DELETE (`removeOnly` false), or by a press
  // of REMOVE IT FROM NOSTR (the playlist stays). `unread: 'skip'` when this account never
  // said yes for it: a read that could not finish then signs nothing and says so.
  const dropNostrCopy = useCallback(async (id: string, opts: { removeOnly?: boolean; unread: 'delete' | 'skip' }) => {
    if (!NOSTR_SEND.offered || !identity) return;
    const removeOnly = !!opts.removeOnly;
    setMirror({ op: 'delete', id, feedUrl: '', state: 'sending', removeOnly });
    try {
      const m = await import('@/lib/nostr/playlists');
      const r = await m.deleteNostrAddress(id, identity, AbortSignal.timeout(MIRROR_WAIT_MS), { onlyIfPresent: true, unread: opts.unread });
      if (r !== 'unknown') setEntryNow(id, 'not-on-nostr');
      setMirror({ op: 'delete', id, feedUrl: '', state: r === 'sent' ? 'sent' : r === 'unknown' ? 'unknown' : 'none', removeOnly });
    } catch (e) {
      setMirror({ op: 'delete', id, feedUrl: '', state: 'failed', why: nostrWhy(e), removeOnly });
    }
  }, [identity, setEntryNow]);

  // An EDIT of this account's RSS playlist: is it on Nostr already? Asked once per opened
  // playlist, so the form can say so before a SAVE with the box off. A read: nothing signed.
  useEffect(() => {
    if (!NOSTR_SEND.offered || !identity || !editingId || signAs !== 'account' || published || deleted) return;
    if (entry?.id === editingId) return;
    const gen = ++entryGen.current;
    setEntry({ id: editingId, state: 'checking' });
    void import('@/lib/nostr/playlists')
      .then((m) => m.playlistOnNostr(identity.pubkey, editingId))
      .catch((): NostrEntry => 'unknown')
      .then((state) => { if (gen === entryGen.current) setEntry({ id: editingId, state }); });
  }, [identity, editingId, signAs, published, deleted, entry?.id]);
  const entryHere = entry && entry.id === editingId ? entry.state : null;

  // PUBLISH or SAVE of a Nostr-only playlist. Branches BEFORE `submit()`, whose
  // path is the RSS route's. Only an account reaches it (never the guest key).
  const submitNostr = useCallback(async () => {
    const v = validatePlaylistDraft(draft, textHoldsSecret);
    if (!v.ok || !identity || !NOSTR_PLAYLISTS_ON) return;
    setBusy(true); setNote(null); setRefusals([]); setLateAdds(0);
    let m: typeof import('@/lib/nostr/playlists') | null = null;
    try {
      m = await import('@/lib/nostr/playlists');
      // Before the signer is asked: a playlist past one event's size is refused here.
      if (!m.nostrDraftFits(v.draft)) {
        setNote(nostrEdit
          ? 'This playlist is too large for one Nostr event (about 300 songs). Remove some songs, then SAVE.'
          : 'This playlist is too large for one Nostr event (about 300 songs). Remove some songs, or publish it as an RSS feed.');
        return;
      }
      const sentFrom = draftId;
      let naddr: string;
      let d: string;
      let base: { createdAt: number; id: string };
      if (nostrEdit) {
        const b = decodeBase(expectedUpdatedAt);
        if (!b) { setNote('We could not tell which version you edited. Reload the page and try again.'); return; }
        base = (await m.saveNostrPlaylist(nostrEdit.naddr, v.draft, b, identity, AbortSignal.timeout(MIRROR_WAIT_MS))).base;
        ({ naddr, d } = nostrEdit);
      } else {
        ({ naddr, d, base } = await m.publishNostrPlaylist(v.draft, identity, AbortSignal.timeout(MIRROR_WAIT_MS)));
      }
      const baseText = encodeBase(base.createdAt, base.id);
      // Songs "+ PLAYLIST" added while the signer had it are in neither the event nor,
      // after the clear, the disk: they become this playlist's unsaved changes.
      const held = storage.playlistDraft.get(slot, sentFrom);
      const late = held ? songsAddedElsewhere(v.draft.songs, held.draft.songs, v.draft.songs) : [];
      dropLocalDraft(slot, sentFrom);
      setLocalDraft(null); setDirty(false); setUnsaved(false);
      setNostrEdit({ naddr, d });
      setExpectedUpdatedAt(baseText);
      seen.current = v.draft.songs;
      if (late.length && held) {
        const next = [...v.draft.songs, ...late];
        const keptLabels = { ...held.labels, ...labels };
        const landed = storage.playlistDraft.set(slot, {
          draft: { ...draft, songs: next }, editingId: null, expectedUpdatedAt: baseText, labels: keptLabels, createdAt: Date.now(),
        }, nostrDraftSlot(d));
        seen.current = next;
        setSongs(next); setLabels(keptLabels); setUnsaved(!landed);
        setLateAdds(late.length);
      }
      window.history.replaceState(null, '', `/playlists/make?naddr=${naddr}`);
      setNostrPublished({ naddr, title: v.draft.title, tracks: v.draft.songs.length });
    } catch (e) {
      if (!m) setNote('Nothing was saved. This page could not load a part it needs. Reload it and try again.');
      else if (e instanceof m.PlaylistIsCopyError) setNote('This playlist is the copy of an RSS feed. Edit it where its feed is made.');
      else if (e instanceof m.PlaylistChangedError) {
        // The maker's form stays; the base moves to the newer version, named, so a
        // second SAVE replaces it knowingly (the RSS maker's 409 does the same).
        setExpectedUpdatedAt(encodeBase(e.newer.createdAt, e.newer.id));
        setNote(`This playlist was changed somewhere else. That version is "${e.newer.title || 'Untitled playlist'}" with ${e.newer.songs.length} songs. Your edits are kept here. Press SAVE again to replace that version.`);
      } else if (e instanceof m.PlaylistUnreadableError || e instanceof m.PlaylistTooLargeError) setNote(e.message);
      else if (e instanceof m.PlaylistGoneError) setNote('This playlist is no longer on the relays. Your edits are kept on this device.');
      else setNote(`Nothing was saved. ${nostrWhy(e)} Try again.`);
    } finally {
      setBusy(false);
    }
  }, [draft, labels, identity, slot, nostrEdit, draftId, expectedUpdatedAt]);

  const submit = useCallback(async () => {
    const v = validatePlaylistDraft(draft, textHoldsSecret);
    if (!v.ok) return;
    if (storeOff) { setNote(SAVING_OFF); return; }
    // The box as it was AT THE PRESS: what the person saw beside the button they pressed.
    const toNostr = boxShown && sendOn;
    // A new press: the Nostr line of the last one no longer describes anything.
    setBusy(true); setNote(null); setRefusals([]); setLateAdds(0); setMirror(null);
    try {
      // Who signs: the playlist's owner when editing; a NEW playlist goes out under
      // the account, or under the guest key (made here, on first use) when signed out.
      const as: 'account' | 'guest' = editingId ? signAs : identity ? 'account' : 'guest';
      // An EDIT signs with the key that owns the playlist and never makes one: a key made
      // now cannot be the owner, the server would refuse it, and a key made in memory after
      // a failed read would stand in for the stored one for the rest of this tab.
      const kept = as !== 'guest' ? null : editingId ? await loadGuestKey() : await makeGuestKey();
      if (as === 'guest' && !kept) {
        setNote('This browser no longer holds the key for this playlist, so it cannot be changed here. Your edits are kept on this device.');
        return;
      }
      const so = kept ? { signer: guestSigner satisfies CommunitySigner } : undefined;
      const ownerPubkey = kept?.pubkey ?? pubkey;
      if (!ownerPubkey) return;
      let res: Response;
      if (editingId) {
        // An edit never POSTs. A missing `expectedUpdatedAt` is read from the server first.
        let expected = expectedUpdatedAt;
        if (!expected) {
          expected = (await fetchPlaylist(editingId))?.updatedAt ?? null;
          if (!expected) { setNote('We could not read the playlist. Try again.'); return; }
          setExpectedUpdatedAt(expected);
        }
        res = await savePlaylist(editingId, v.draft, expected, so);
      } else {
        res = await publishPlaylist(v.draft, so);
      }
      const body = await res.json().catch(() => null) as
        { id?: string; feedUrl?: string; error?: string; problems?: Refusal[]; playlist?: { id: string; updatedAt: string }; changed?: boolean } | null;
      if (res.ok) {
        const id = body?.id ?? body?.playlist?.id ?? editingId;
        if (!id) { setNote('Something went wrong. Try again.'); return; }
        const sentFrom = editingId ?? localDraft ?? undefined;
        // Songs added to the slot while this request was out ("+ PLAYLIST" in this
        // tab or another; a signer prompt can take a minute) are in neither the body
        // just sent nor, after the clear below, the disk. They become this
        // playlist's unsaved changes instead, and the next screen says so.
        const held = storage.playlistDraft.get(slot, sentFrom);
        const late = held ? songsAddedElsewhere(v.draft.songs, held.draft.songs, v.draft.songs) : [];
        dropLocalDraft(slot, sentFrom);
        setLocalDraft(null);
        setDirty(false); setUnsaved(false);
        if (kept) { setSignAs('guest'); setGuestSlot(kept.npub); setGuestKept(kept.persisted); }
        const list = await fetchCommunityPlaylists(ownerPubkey);
        const summary = list?.find((p) => p.id === id) ?? null;
        const updatedAt = summary?.updatedAt ?? body?.playlist?.updatedAt ?? null;
        setEditingId(id);
        setExpectedUpdatedAt(updatedAt);
        seen.current = v.draft.songs;
        if (late.length && held) {
          const next = [...v.draft.songs, ...late];
          const keptLabels = { ...held.labels, ...labels };
          // The edit slot of what was just sent, at the version just read: a SAVE
          // of these songs then meets the 409 if the playlist changes meanwhile.
          const landed = storage.playlistDraft.set(kept ? kept.npub : slot, {
            draft: { ...draft, songs: next }, editingId: id, expectedUpdatedAt: updatedAt, labels: keptLabels, createdAt: Date.now(),
          }, id);
          seen.current = next;
          setSongs(next); setLabels(keptLabels); setUnsaved(!landed);
          setLateAdds(late.length);
        }
        setPublished({ id, feedUrl: body?.feedUrl ?? communityFeedUrl(id), title: cleanText(v.draft.title), tracks: v.draft.songs.length, summary });
        // To Nostr only when the box was ticked at the press (Chad, 2026-12-20: "we shouldn't
        // be just sending stuff to Nostr for the user"); a guest key's playlist never. With
        // the pointer switch, a SAVE the server says changed nothing (`changed: false`)
        // sends nothing. A SAVE with the box off that changed the playlist says so when its
        // entry on Nostr is now old, and changes nothing there.
        if (NOSTR_SEND.offered && as === 'account') {
          const feedUrl = body?.feedUrl ?? communityFeedUrl(id);
          if (toNostr) void copyToNostr(id, feedUrl, body?.changed !== false);
          else if (editingId && body?.changed !== false && entryHere !== 'not-on-nostr') void tellKept(id, feedUrl);
        }
        return;
      }
      if (res.status === 400 && Array.isArray(body?.problems)) setRefusals(body.problems);
      // The route's body cap (MAX_PLAYLIST_BODY_BYTES): a retry sends the same bytes.
      else if (res.status === 400 && body?.error === 'payload too large') {
        setNote('This playlist is too large to save. Remove some songs and try again.');
      } else if (res.status === 409 && editingId) {
        // Changed elsewhere: keep the user's form, take the new version number.
        const cur = await fetchPlaylist(editingId);
        if (cur) setExpectedUpdatedAt(cur.updatedAt);
        setNote('This playlist changed elsewhere. Your edits are kept; SAVE again to overwrite.');
      } else if (res.status === 410) {
        storage.playlistDraft.clear(slot, editingId ?? undefined);
        setDirty(false); setDeleted('gone');
      } else if (res.status === 401) setNote(as === 'guest' ? 'The check of this browser\'s key was refused. Try again.' : 'Your sign-in was refused. Sign in again.');
      else if (res.status === 503 && body?.error === 'playlists are not configured') {
        setStoreOff(true);
        setNote(NOSTR_PLAYLISTS_ON && identity && !editingId ? SAVING_OFF_NOSTR : SAVING_OFF);
      }
      else if (res.status === 403 || res.status === 503) setNote(body?.error ? `The server said: ${body.error}.` : 'The server refused this.');
      else if (res.status === 429) setNote('Too many changes. Wait a minute and try again.');
      else setNote('Could not save the playlist. Try again.');
    } catch (e) {
      setNote(failure(e));
    } finally {
      setBusy(false);
    }
  }, [draft, labels, identity, pubkey, slot, signAs, editingId, localDraft, expectedUpdatedAt, failure, makeGuestKey, storeOff, copyToNostr, tellKept, boxShown, sendOn, entryHere]);

  // PUBLISH is never disabled for what is missing: a disabled button answers a
  // press with nothing (Chad, 2026-11-15). A press opens the list of what is
  // missing instead, and sends only a complete playlist.
  const press = () => {
    if (blocked) { setCheckOpen(true); return; }
    // Signed out with no choice made: ask first. Nothing goes out under a browser key
    // that nobody chose (<StartChoice>).
    if (needsChoice) { setStartFor('publish'); return; }
    // With no store a new playlist cannot get a feed, so it goes to Nostr only (no choice shown).
    if (NOSTR_PLAYLISTS_ON && identity && (nostrEdit || (!editingId && (target === 'nostr' || storeOff)))) { void submitNostr(); return; }
    void submit();
  };

  async function remove_() {
    if (nostrEdit && identity) {
      setConfirmDelete(false); setBusy(true); setNote(null);
      try {
        const m = await import('@/lib/nostr/playlists');
        await m.deleteNostrAddress(nostrEdit.d, identity, AbortSignal.timeout(MIRROR_WAIT_MS));
        storage.playlistDraft.clear(slot, nostrDraftSlot(nostrEdit.d)); setDirty(false); setDeleted('deleted');
      } catch (e) {
        setNote(`The delete was not sent. ${nostrWhy(e)} Try again.`);
      } finally { setBusy(false); }
      return;
    }
    if (!editingId) return;
    setMirror(null);
    setConfirmDelete(false); setBusy(true); setNote(null);
    try {
      const res = await deleteOwnPlaylist(editingId, signAs === 'guest' ? { signer: guestSigner } : undefined);
      // 410: already deleted, which is what was asked for.
      if (res.ok || res.status === 410) {
        storage.playlistDraft.clear(slot, editingId); setDirty(false); setDeleted('deleted');
        // Its entry on Nostr goes too, when there is one. When this account never said yes
        // for it (box off, and no entry seen), a read that could not finish signs nothing.
        if (NOSTR_SEND.offered && signAs === 'account') {
          void dropNostrCopy(editingId, { unread: entryHere === 'on-nostr' || sendOn ? 'delete' : 'skip' });
        }
      }
      else setNote('Could not delete the playlist. Try again.');
    } catch (e) {
      setNote(failure(e));
    } finally { setBusy(false); }
  }

  // ---- screens ---------------------------------------------------------------
  if (!COMMUNITY_PLAYLISTS_ON) return null;

  if (!identity && restoring) {
    return (
      <section>
        <h1 className="headline text-3xl sm:text-4xl">new music playlist</h1>
        <p className="mt-3 text-sm text-muted" role="status">Signing in…</p>
      </section>
    );
  }

  // Signed out, a NEW playlist gets the form (below); an edit needs its owner.
  if (!identity && editNeedsSignIn) {
    return (
      <section>
        <h1 className="headline text-3xl sm:text-4xl">edit music playlist</h1>
        <p className="mt-3 max-w-xl text-sm leading-relaxed text-bone/80" data-testid="not-yours">
          Only the person who made this playlist can change it. Open it in the browser where you made it, or sign in with the Nostr account that made it.
        </p>
        <button type="button" className="btn-bolt btn-compact mt-4" onClick={() => setSignInOpen(true)}>SIGN IN</button>
      </section>
    );
  }

  if (!ready) {
    return (
      <section>
        <h1 className="headline text-3xl sm:text-4xl">new music playlist</h1>
        <p className="mt-3 text-sm text-muted" role="status">Loading…</p>
      </section>
    );
  }

  // One line for the Nostr copy of a playlist hosted as RSS, its pointer (the pointer
  // switch: "Nostr apps were told"), or its delete. A SAVE that changed nothing sends
  // no pointer and shows no line. `kept` and `unknown` are a SAVE or DELETE with the box
  // off: nothing was signed, and the line says what is on Nostr, with a press to change it.
  const removeBtn = (id: string) => (
    <button type="button" className="btn-inline" onClick={() => setConfirmRemove(id)}>REMOVE IT FROM NOSTR</button>
  );
  // A REMOVE IT FROM NOSTR that found nothing still answers the press.
  const mirrorLine = mirror && (mirror.state !== 'none' || mirror.removeOnly) ? (
    <p role="status" className="mb-4 max-w-xl text-xs leading-relaxed text-bone/80" data-testid="nostr-copy" data-state={`${mirror.op}-${mirror.state}`}>
      {mirror.op === 'delete' ? (
        mirror.removeOnly ? (
          mirror.state === 'sending' ? 'Removing it from Nostr…'
            : mirror.state === 'sent' ? 'It was removed from Nostr. The playlist and its feed stay here.'
            : mirror.state === 'none' ? 'It was not on Nostr, so nothing was sent.'
            : mirror.state === 'unknown' ? <>Not every relay answered, so nothing was removed. <button type="button" className="btn-inline" onClick={() => void dropNostrCopy(mirror.id, { removeOnly: true, unread: 'delete' })}>REMOVE IT ANYWAY</button></>
            : <>It was not removed from Nostr. {mirror.why} <button type="button" className="btn-inline" onClick={() => void dropNostrCopy(mirror.id, { removeOnly: true, unread: 'delete' })}>RETRY</button></>
        ) : mirror.state === 'sending' ? (NOSTR_PLAYLIST_POINTERS_ON ? 'Telling Nostr apps that this playlist is deleted…' : 'Deleting the Nostr copy…')
          : mirror.state === 'sent' ? (NOSTR_PLAYLIST_POINTERS_ON ? 'Nostr apps were told that this playlist is deleted.' : 'A delete was sent for the Nostr copy too.')
          : mirror.state === 'unknown' ? <>Not every relay answered, so we could not check if this playlist was on Nostr. If you sent it there, <button type="button" className="btn-inline" onClick={() => void dropNostrCopy(mirror.id, { unread: 'delete' })}>REMOVE IT FROM NOSTR</button></>
          : <>{NOSTR_PLAYLIST_POINTERS_ON ? 'Nostr apps were not told about the delete.' : 'The Nostr copy was not deleted.'} {mirror.why} <button type="button" className="btn-inline" onClick={() => void dropNostrCopy(mirror.id, { unread: 'delete' })}>RETRY</button></>
      ) : mirror.state === 'kept' ? (
        <>Saved here. This playlist is on Nostr too, and {mirror.op === 'point' ? 'its entry there was not changed, so it can show the old title or picture' : 'its Nostr copy was not changed, so it has the old version'}.{' '}
          <button type="button" className="btn-inline" onClick={() => void copyToNostr(mirror.id, mirror.feedUrl)}>UPDATE IT</button>{' '}{removeBtn(mirror.id)}</>
      ) : mirror.state === 'unknown' ? (
        <>Saved here. Not every relay answered, so we could not check if this playlist is on Nostr too. <button type="button" className="btn-inline" onClick={() => void tellKept(mirror.id, mirror.feedUrl)}>CHECK AGAIN</button></>
      ) : mirror.op === 'point' ? (
        mirror.state === 'sending' ? 'Telling Nostr apps about this playlist…'
          : mirror.state === 'sent' ? <>Nostr apps were told about this playlist.{NOSTR_PLAYLISTS_ON && mirror.naddr ? <> <Link className="btn-inline" href={`/?playlist=${mirror.naddr}`}>Open it</Link></> : null}</>
          : <>Saved. Nostr apps were not told. {mirror.why} <button type="button" className="btn-inline" onClick={() => void copyToNostr(mirror.id, mirror.feedUrl)}>RETRY</button></>
      ) : mirror.state === 'sending' ? 'Sending the Nostr copy…'
        : mirror.state === 'sent' ? <>The Nostr copy is on the relays too. <Link className="btn-inline" href={`/?playlist=${mirror.naddr}`}>Open it</Link></>
        : mirror.state === 'too-large' ? 'This playlist is too large for one Nostr event, so it is on RSS only.'
        : mirror.state === 'removed' ? 'This playlist is now too large for one Nostr event, so its Nostr copy was deleted. The RSS feed has every song.'
        : <>Saved. The Nostr copy was not sent. {mirror.why} <button type="button" className="btn-inline" onClick={() => void copyToNostr(mirror.id, mirror.feedUrl)}>RETRY</button></>}
    </p>
  ) : null;

  // REMOVE IT FROM NOSTR asks first. The playlist and its feed stay; its entry on Nostr gets
  // an empty version and a delete, both signed with the user's key.
  const removeDialog = confirmRemove ? (
    <ModalShell onClose={() => setConfirmRemove(null)} label="Remove it from Nostr" className="w-full max-w-sm" closeButton>
      <div className="p-5">
        <h2 className="font-display text-xl">Remove it from Nostr?</h2>
        <p className="mt-2 text-sm text-bone/80">
          The playlist and its feed stay here. A delete, signed with your key, goes to the relays. Most Nostr apps then stop showing it; an app that already has it can keep a copy.
        </p>
        <div className="mt-4 flex gap-2">
          <button type="button" className="btn-ghost btn-compact" onClick={() => setConfirmRemove(null)}>CANCEL</button>
          <button type="button" className="btn-bolt btn-compact" onClick={() => {
            const id = confirmRemove;
            setConfirmRemove(null);
            void dropNostrCopy(id, { removeOnly: true, unread: 'delete' });
          }}>REMOVE</button>
        </div>
      </div>
    </ModalShell>
  ) : null;

  if (deleted) {
    return (
      <section>
        <h1 className="headline text-3xl sm:text-4xl">music playlist deleted</h1>
        <p className="mt-3 text-sm text-bone/80">
          {deleted === 'nostr-gone'
            ? 'This playlist was deleted on the relays. Its link opens nothing now.'
            : nostrEdit
            ? 'A delete was sent to the relays. An app that already loaded this playlist can show it for a while.'
            : <>{deleted === 'gone' ? 'This playlist was deleted.' : 'The playlist is gone.'} Its feed address no longer works.</>}
        </p>
        <div className="mt-3">{mirrorLine}</div>
        <Link href="/playlists" className="btn-ghost btn-compact mt-4 inline-flex">♫ BROWSE MUSIC PLAYLISTS</Link>
      </section>
    );
  }

  if (nostrPublished) {
    const link = `${window.location.origin}/?playlist=${nostrPublished.naddr}`;
    return (
      <section data-testid="nostr-published">
        {lateAdds > 0 && (
          <p role="status" className="mb-4 max-w-xl text-sm leading-relaxed text-bone/80" data-testid="late-adds">
            {lateAdds === 1 ? '1 song' : `${lateAdds} songs`} added while this was being sent {lateAdds === 1 ? 'is' : 'are'} not in it yet.
            {' '}{lateAdds === 1 ? 'It is' : 'They are'} kept on this device: press EDIT, then SAVE.
          </p>
        )}
        <h1 className="headline text-3xl sm:text-4xl">published on nostr</h1>
        <p className="mt-3 max-w-xl text-sm leading-relaxed text-bone/80">
          “{nostrPublished.title}”, {nostrPublished.tracks} songs, signed by {name || 'you'}. It lives on Nostr relays only, with no RSS feed, so podcast apps cannot follow it.
        </p>
        <p className="mt-3 max-w-xl break-all font-mono text-xs text-muted" data-testid="nostr-link">{link}</p>
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <Link href={`/?playlist=${nostrPublished.naddr}`} className="btn-bolt btn-compact">▶ OPEN</Link>
          <button type="button" className="btn-ghost btn-compact" onClick={() => {
            void navigator.clipboard?.writeText(link).then(() => setLinkCopied(true), () => setLinkCopied(false));
          }}>COPY LINK</button>
          <button type="button" className="btn-ghost btn-compact" onClick={() => setNostrPublished(null)}>EDIT</button>
        </div>
        {linkCopied !== null && (
          <p role="status" className="mt-2 text-xs text-muted">{linkCopied ? 'Link copied.' : 'This browser did not copy it. Select the link above.'}</p>
        )}
      </section>
    );
  }

  if (published) {
    return (
      <>
      {mirrorLine}
      {removeDialog}
      {lateAdd && <p role="status" className="mb-4 max-w-xl text-sm leading-relaxed text-bone/80" data-album-late>{lateAdd}</p>}
      {lateAdds > 0 && (
        <p role="status" className="mb-4 max-w-xl text-sm leading-relaxed text-bone/80" data-testid="late-adds">
          {lateAdds === 1 ? '1 song' : `${lateAdds} songs`} added while this was being sent {lateAdds === 1 ? 'is' : 'are'} not in it yet.
          {' '}{lateAdds === 1 ? 'It is' : 'They are'} kept on this device: press EDIT, then SAVE.
        </p>
      )}
      <PlaylistPublished
        feedUrl={published.feedUrl}
        title={published.title}
        byName={name || cleanedName || 'you'}
        tracks={published.tracks}
        summary={published.summary}
        guestKept={guestKept}
        onEdit={() => {
          setPublished(null);
          window.history.replaceState(null, '', `/playlists/make?id=${published.id}`);
        }}
      />
      </>
    );
  }

  if (loadError) {
    return (
      <section>
        <h1 className="headline text-3xl sm:text-4xl">edit music playlist</h1>
        <p role="alert" className="mt-3 text-sm text-bone/80">{loadError}</p>
        {/* A full load: a `<Link>` to this same page leaves the form, and its error, as it is. */}
        <button type="button" className="btn-ghost btn-compact mt-4" onClick={() => window.location.assign('/playlists/make?new=1')}>+ MAKE A NEW MUSIC PLAYLIST</button>
      </section>
    );
  }

  const art = draft.artUrl && /^https:\/\//i.test(draft.artUrl) ? draft.artUrl : null;
  // The same four the server's cover picks, as far as the links can say (cover-pick.ts).
  const pics = pickCoverLinks(songs.map((s) => labels[s.itemGuid]?.image), (u) => !!closedService(u));
  const grid = coverSpots(pics.length).map((i) => pics[i]);

  return (
    <section aria-labelledby="maker-heading">
      <h1 id="maker-heading" className="headline text-3xl sm:text-4xl">{editingId || nostrEdit ? 'edit music playlist' : 'new music playlist'}</h1>
      {carryNote && <p role="status" className="mt-3 max-w-xl text-xs text-bone/80" data-carry-note>{carryNote}</p>}
      {/* A Nostr edit needs no store: it says nothing here. */}
      {storeOff && !nostrEdit && (
        <p role="status" className="mt-3 max-w-xl text-xs text-bone/80" data-testid="saving-off">
          {NOSTR_PLAYLISTS_ON && identity && !editingId
            ? SAVING_OFF_NOSTR
            : 'Saving playlists is off on this site for now. You can make one here, and it stays on this device.'}
        </p>
      )}

      <div className="mt-4 h-32 w-32 border border-bone/30 bg-ink/40" aria-hidden data-testid="cover-preview">
        {art ? (
          <RowThumb src={artCandidates(art, null, 320)[0]} fallback={art} className="h-full w-full object-cover" />
        ) : (
          <div className="grid h-full w-full grid-cols-2 grid-rows-2">
            {[0, 1, 2, 3].map((k) => (grid[k]
              ? <RowThumb key={k} src={artCandidates(grid[k], null, 160)[0]} fallback={grid[k]} className="h-full w-full object-cover" />
              : <div key={k} className="bg-bone/10" />))}
          </div>
        )}
      </div>

      <div className="mt-5 max-w-xl space-y-4">
        <div>
          <label htmlFor="pl-title" className="block text-xs font-mono uppercase tracking-wider text-muted">TITLE</label>
          <input id="pl-title" ref={titleRef} className="input mt-1" value={title} maxLength={MAX_TITLE_LEN} onChange={(e) => edit(setTitle)(e.target.value)} />
          {title && cleaned !== title && (
            <p className="mt-1 text-xs text-muted">Will publish as: {cleaned}</p>
          )}
        </div>
        <div>
          <label htmlFor="pl-desc" className="block text-xs font-mono uppercase tracking-wider text-muted">DESCRIPTION</label>
          <textarea id="pl-desc" className="input mt-1" rows={3} value={description} onChange={(e) => edit(setDescription)(e.target.value)} />
          {description && cleanedDesc !== description && (
            <p className="mt-1 text-xs text-muted">Will publish as: {cleanedDesc}</p>
          )}
        </div>
        <div>
          <label htmlFor="pl-name" className="block text-xs font-mono uppercase tracking-wider text-muted">MADE BY</label>
          <input id="pl-name" className="input mt-1" autoComplete="nickname" maxLength={MAX_OWNER_NAME_LEN}
            aria-describedby="pl-name-hint" value={ownerName} onChange={(e) => edit(setOwnerName)(e.target.value)} />
          <p id="pl-name-hint" className="mt-1 text-xs text-muted">
            Your name, as listeners will see it under the title. Leave it empty to show no name.
          </p>
          {ownerName && cleanedName !== ownerName && (
            <p className="mt-1 text-xs text-muted">Will publish as: {cleanedName}</p>
          )}
        </div>
        <div>
          <label htmlFor="pl-art" className="block text-xs font-mono uppercase tracking-wider text-muted">PLAYLIST ART LINK</label>
          <input id="pl-art" className="input mt-1" inputMode="url" autoCapitalize="off" autoCorrect="off" spellCheck={false}
            aria-describedby="pl-art-hint" value={artUrl} onChange={(e) => edit(setArtUrl)(e.target.value)} />
          <p id="pl-art-hint" className="mt-1 text-xs text-muted">
            Square is preferred, 1400–3000 px. Empty: BMB makes the cover from your songs’ pictures.
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            {/* The input is hidden and the button opens it: a bare file input has no
                styling a phone shows as a control. */}
            <input ref={artFileRef} type="file" accept="image/*" className="hidden" data-art-file
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = '';
                if (f) void uploadArt(f);
              }} />
            {/* Signed in, the upload is signed with the user's key; signed out, with the
                guest key this browser keeps. With no choice made yet, a press opens
                <StartChoice> first: only I DON'T HAVE NOSTR makes that key. */}
            <button type="button" className="btn-ghost" disabled={uploading || busy} data-art-upload
              onClick={() => (needsChoice ? setStartFor('upload') : artFileRef.current?.click())}>
              {uploading ? 'UPLOADING…' : '↑ UPLOAD PICTURE'}
            </button>
            <span className="text-xs text-muted" data-art-upload-host>
              {!identity
                ? `to ${new URL(artUploadServers([])[0]).host}`
                : userServers === null
                  ? 'signed with your key'
                  : `to ${new URL(artUploadServers(userServers)[0]).host}${userServers.length ? ' (your Blossom server)' : ''}, signed with your key`}
            </span>
          </div>
          {uploadNote && <p className="mt-1 text-xs text-bone/80" role="status" data-art-upload-note>{uploadNote}</p>}
        </div>
      </div>

      {deadCount > 0 && (
        <p role="status" className="mt-6 max-w-xl text-xs text-nostr" data-dead-count>
          ⚠ {deadCount === 1 ? '1 song' : `${deadCount} songs`} in this playlist can&apos;t be played. {deadCount === 1 ? 'It is' : 'They are'} marked below. Remove {deadCount === 1 ? 'it' : 'them'} with ×, then SAVE.
        </p>
      )}
      <div className={`${deadCount > 0 ? 'mt-2' : 'mt-6'} max-w-xl border border-bone/15 bg-ink/90 px-3`} data-songs-panel>
      <ol className="divide-y divide-bone/15" aria-label="Songs">
        {songs.map((s, i) => {
          const l = labels[s.itemGuid];
          return (
            <li key={`${s.feedGuid}:${s.itemGuid}`} className="flex flex-wrap items-center gap-2 py-2" data-song-row {...(dead[s.itemGuid] ? { 'data-song-dead': '' } : {})}>
              {/* The track number is the row's place in the playlist, so it follows a move. */}
              <span className="w-6 shrink-0 text-right font-mono text-xs tabular-nums text-muted" data-song-number>{i + 1}</span>
              {/* The song's own cover, through /api/art with the raw URL behind it
                  (CLAUDE.md: artwork goes through /api/art). An unknown cover keeps
                  the same box, so the rows stay aligned. */}
              <SongPreviewButton feedGuid={s.feedGuid} itemGuid={s.itemGuid} title={l?.title ?? 'Song'} image={l?.image} />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm text-bone">{l?.title ?? 'Song'}</p>
                {l?.artist && <p className="truncate text-xs text-bone/70">{l.artist}</p>}
              </div>
              <button type="button" className={ICON_BTN} aria-label="Move up" disabled={i === 0} onClick={() => move(i, -1)}>↑</button>
              <button type="button" className={ICON_BTN} aria-label="Move down" disabled={i === songs.length - 1} onClick={() => move(i, 1)}>↓</button>
              <button type="button" className={ICON_BTN} aria-label="Remove" onClick={() => remove(i)}>×</button>
              {dead[s.itemGuid] && (
                <p className="basis-full pl-8 text-[11px] text-nostr">⚠ Track not found. Remove it with ×.</p>
              )}
            </li>
          );
        })}
      </ol>
      <p className="border-t border-bone/15 py-2 text-xs text-bone/70">{songs.length} {songs.length === 1 ? 'song' : 'songs'}</p>
      </div>
      <button type="button" className="btn-ghost btn-compact mt-3" aria-expanded={addOpen} onClick={() => { setLateAdd(null); setAddOpen(true); }}>+ ADD SONGS</button>
      <p role="status" className={lateAdd ? 'mt-2 max-w-xl text-xs text-bone/80' : 'sr-only'} data-album-late>{lateAdd}</p>

      {(refusals.length > 0 || note) && (
        <div role="alert" className="mt-4 max-w-xl border border-bone/30 p-3 text-sm" data-testid="refusals">
          {refusals.map((p, i) => <p key={i}>{problemText(p, labels)}</p>)}
          {note && <p>{note}</p>}
        </div>
      )}

      {/* In normal flow, not pinned: a bar pinned to the dock sits under the mini-player. */}
      <div className="mt-6 max-w-xl border-t border-bone/15 py-3">
        {NOSTR_PLAYLISTS_ON && identity && !editingId && !nostrEdit && !storeOff && (
          <fieldset className="mb-3" data-testid="publish-as">
            <legend className="text-[11px] uppercase tracking-widest text-muted">Publish as</legend>
            {([
              ['rss', 'RSS feed', 'Podcast apps follow the feed. The box below also sends it to Nostr.'],
              ['nostr', 'Nostr only', 'No feed. The playlist lives on Nostr relays, signed with your key, and podcast apps cannot follow it.'],
            ] as const).map(([value, label, help]) => (
              <label key={value} className="mt-2 flex min-h-[24px] cursor-pointer items-start gap-2 text-sm">
                <input type="radio" name="publish-as" value={value} checked={target === value} onChange={() => setTarget(value)} className="mt-1 h-4 w-4 accent-bolt" />
                <span>{label}<span className="block text-xs text-muted">{help}</span></span>
              </label>
            ))}
          </fieldset>
        )}
        {/* "Also send to Nostr" (Chad, 2026-12-20): off until the account ticks it, then it
            stays ticked for every next playlist. The switch on "Posting to Nostr" is the
            same value. The save on this site works either way. */}
        {boxShown && (
          <label className="mb-3 flex min-h-[24px] cursor-pointer items-start gap-2 text-sm" data-testid="nostr-send">
            <input type="checkbox" checked={sendOn} onChange={(e) => setSendOn(e.target.checked)} className="mt-1 h-4 w-4 shrink-0 accent-nostr" />
            <span>Also send to Nostr
              <span className="block text-xs text-muted">
                {sendOn ? NOSTR_SEND.sends : 'Off: it is saved on this site only.'}
                {sendVisitOnly && <span className="text-bolt"> This choice holds for this visit only: this browser did not keep it.</span>}
              </span>
            </span>
          </label>
        )}
        {boxShown && editingId && (entryHere === 'on-nostr' || (entryHere === 'unknown' && !sendOn)) && (
          <p className="mb-3 text-xs text-muted" data-testid="nostr-entry" data-state={entryHere}>
            {entryHere === 'unknown'
              ? 'Not every relay answered, so we could not check if this playlist is on Nostr already.'
              : <>This playlist is on Nostr already. {sendOn ? 'SAVE updates its entry there.' : 'With the box off, SAVE does not change its entry there.'} {removeBtn(editingId)}</>}
          </p>
        )}
        {!published && !deleted && mirrorLine}
        {nostrEdit && (
          <p className="mb-3 text-xs text-muted" data-testid="nostr-only-note">This playlist is on Nostr only. It has no RSS feed.</p>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className="btn-bolt btn-compact" disabled={busy} onClick={press}
            {...(blocked ? { 'aria-haspopup': 'dialog' as const } : {})} data-publish>
            {busy ? '…' : editingId || nostrEdit ? 'SAVE' : 'PUBLISH'}
          </button>
          {(editingId || nostrEdit) && (
            <button type="button" className="btn-ghost btn-compact" disabled={busy} onClick={() => setConfirmDelete(true)}>DELETE</button>
          )}
          {blocked && <span className="text-xs text-muted" data-testid="why-blocked">{blocked}</span>}
        </div>
        {editingId && signAs === 'guest' ? (
          <p className="mt-2 max-w-xl text-xs text-muted" data-testid="guest-edit-note">
            Made without an account. Only this browser can change this playlist.
          </p>
        ) : identity ? (
          <p className="mt-2 text-xs text-muted">Signed in as {name}. Only you can change this playlist.</p>
        ) : (guestMade ?? guest)?.persisted === false ? (
          <p className="mt-2 max-w-xl text-xs text-muted" data-testid="signed-out-note" data-guest-kept="false">
            You are not signed in, and this browser cannot keep a key (a private window, or site data turned off). You can publish this playlist, and you cannot edit it later.{' '}
            <button type="button" className="btn-inline" onClick={() => setSignInOpen(true)}>Sign in with Nostr</button> to tie it to your Nostr account instead.
          </p>
        ) : guestMade ?? guest ? (
          <p className="mt-2 max-w-xl text-xs text-muted" data-testid="signed-out-note" data-guest-kept="true">
            You are not signed in, so this playlist goes out under a key this browser keeps. It is not tied to a Nostr account, and you can edit it later in this browser only.{' '}
            <button type="button" className="btn-inline" onClick={() => setSignInOpen(true)}>Sign in with Nostr</button> to tie it to your Nostr account instead.
          </p>
        ) : (
          <p className="mt-2 max-w-xl text-xs text-muted" data-testid="signed-out-note">
            You are not signed in.{' '}
            <button type="button" className="btn-inline" onClick={() => setSignInOpen(true)}>Sign in with Nostr</button> to tie this playlist to your Nostr account. With no Nostr account, PUBLISH lets this browser keep a key for it.
          </p>
        )}
        {unsaved && <p className="mt-1 text-xs text-muted" data-testid="unsaved">This draft is not being saved on this device.</p>}
      </div>

      {askStart && (
        <StartChoice
          when={startFor ?? 'start'}
          onClose={() => { setStartDone(true); setStartFor(null); }}
          // The sign-in opens OVER this dialog, which stays until the account lands
          // (`needsChoice` turns false). Closing it here in the same press broke the
          // sign-in: an open modal is a history entry (components/use-modal-history.ts),
          // and this one's step back, one task later, landed after the sign-in had
          // pushed its own entry and closed it. Measured 2026-11-19: no dialog left
          // at +50 ms. Modals stack by design there; closing the sign-in shows this again.
          onSignIn={() => setSignInOpen(true)}
          onNoNostr={async () => {
            const then = startFor;
            // Before the first await: the press is the user gesture a file picker needs.
            // The upload itself waits for the key (`uploadArt` asks for it too).
            if (then === 'upload') artFileRef.current?.click();
            try {
              await makeGuestKey();
            } catch {
              return false;
            }
            setStartDone(true); setStartFor(null);
            // The press of PUBLISH that opened this goes on: the person chose.
            if (then === 'publish') void submit();
            return true;
          }}
        />
      )}

      {checkOpen && (
        <PublishChecklist
          action={editingId ? 'SAVE' : 'PUBLISH'}
          title={problems.some((p) => p.kind === 'title-missing')
            ? null
            // Never quotes a title that holds a key: ALSO FIX names the problem, and the key
            // must not be printed again anywhere (problemText's 'secret' case).
            : problems.some((p) => p.kind === 'secret' && p.field === 'title')
              ? 'Not shown: it holds what looks like a secret key.'
              : cleaned}
          songs={{ ok: !fewSongs, have: fewSongs?.kind === 'too-few-songs' ? fewSongs.have : songs.length }}
          others={otherProblems.map((p) => problemText(p, labels))}
          onClose={() => setCheckOpen(false)}
          onAddTitle={() => {
            setCheckOpen(false);
            // After the dialog hands focus back to PUBLISH on close.
            setTimeout(() => { titleRef.current?.focus(); titleRef.current?.scrollIntoView({ block: 'center' }); }, 0);
          }}
          onAddSongs={() => { setCheckOpen(false); setLateAdd(null); setAddOpen(true); }}
        />
      )}

      {addOpen && (
        <AddSongsSheet
          songs={songs}
          playlistTitle={title}
          unsaved={unsaved}
          onClose={() => setAddOpen(false)}
          onAddAlbum={addAlbum}
          onRemove={removeSongs}
          onLate={setLateAdd}
          onAdd={(song, label) => {
            setDirty(true);
            setSongs((s) => (s.some((x) => x.feedGuid === song.feedGuid && x.itemGuid === song.itemGuid) ? s : [...s, song]));
            setLabels((l) => ({ ...l, [song.itemGuid]: label }));
          }}
        />
      )}

      {removeDialog}
      {confirmDelete && (
        <ModalShell onClose={() => setConfirmDelete(false)} label="Delete this playlist" className="w-full max-w-sm" closeButton>
          <div className="p-5">
            <h2 className="font-display text-xl">Delete this playlist?</h2>
            <p className="mt-2 text-sm text-bone/80">
              {nostrEdit
                ? 'A delete goes to the relays. Most apps then stop showing it; an app that already has it can keep a copy.'
                : 'Its feed address stops working. This cannot be undone.'}
              {/* Said BEFORE the press: the delete of the entry is signed with the user's key. */}
              {!nostrEdit && NOSTR_SEND.offered && identity && signAs === 'account'
                && ' If it is on Nostr, a delete signed with your key goes there too.'}
            </p>
            <div className="mt-4 flex gap-2">
              <button type="button" className="btn-ghost btn-compact" onClick={() => setConfirmDelete(false)}>CANCEL</button>
              <button type="button" className="btn-bolt btn-compact" onClick={remove_}>DELETE</button>
            </div>
          </div>
        </ModalShell>
      )}
    </section>
  );
}
