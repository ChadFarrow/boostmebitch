'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Event } from 'nostr-tools';
import { CLIP_EVENTS_ON } from '@/lib/clips-flag';
import { fetchClip } from '@/lib/community/clip-client';
import { CLIP_ID_RE, type StoredClip } from '@/lib/community/clip-rules';
import type { Attach, ClipEventsRead, ClipPart, ClipPartResult, ClipSendResult } from '@/lib/nostr/clips';
import { clipNoteText, noteFiles, type ClipNoteState, type ClipNostrState } from '@/lib/nostr/clip-event';
import type { FileStep, NoFileError } from '@/lib/clip-video/clip-file';
import { MAKE_MAX_SEC, tooLongForVideo } from '@/lib/clip-video/looks';
import type { MadeClip } from '@/lib/clip-video/make';
import { useApp } from '@/lib/store';

/** How long a press waits for a signer that never answers (an extension that went away hangs). */
const SIGN_WAIT_MS = 120_000;
/** Clips still on Nostr that the site must confirm as deleted, per read: one request each. */
const MAX_GONE_CHECKS = 10;

/** Where one clip stands: the saved clip (kind 35333), and the note under the episode (kind 1). */
export interface ClipStanding {
  clip: ClipNostrState | 'checking';
  note: ClipNoteState;
}
const CHECKING: ClipStanding = { clip: 'checking', note: 'unknown' };
const BOTH: readonly ClipPart[] = ['clip', 'note'];
/**
 * One press at a time, in order, for each account and for EVERY part of the page: a removal that
 * follows a DELETE waits for a send on its way, and a press on My clips waits for the one that
 * the clip sheet left at the signer. With a queue of its own, My clips found no note yet and
 * posted a second one.
 */
const queues = new Map<string, Promise<void>>();

/** `post`: the note under the episode, with the saved clip. `renew`: the saved clip only. */
export type ClipOp = 'post' | 'renew' | 'remove';

/** What the last press on one clip did, in words. `refused`: one line per relay that said no. */
export interface ClipNostrResult {
  op: ClipOp;
  ok: boolean;
  line: string;
  refused: string[];
  /** The video did not get on a server and nothing went out, so a post of the link alone can be offered.
   *  Never after a STOP or a signer's no: the person wanted no post then. */
  offerLink?: boolean;
  /** Nothing of the clip can be on a relay by this press. */
  nothingOut?: boolean;
  /** The note that this press posted, and the video in it. */
  nevent?: string;
  fileUrl?: string;
}

export interface ClipSendPress {
  /** Both by default, and only what is missing is sent. */
  parts?: readonly ClipPart[];
  /** The clip was saved in the window that this press is in, so no relay can have anything of it. */
  fresh?: boolean;
  /** The video that the person made, and the times it has. NOT GIVEN: THE POST IS A LINK WITH NO VIDEO,
   *  and only a button that says so may leave it out. */
  made?: { file: MadeClip; startSec: number; endSec: number };
  words?: string;
  /** Somebody else's clip. */
  shared?: boolean;
}

/** One press on a send. `video`: it uploads one, which ends with the page. */
interface Press { control: AbortController; video: boolean; asked: boolean; inVideo: boolean; uploaded: boolean }

export interface ClipNostr {
  /** The maker's events, or null while nothing was read. */
  read: ClipEventsRead | null;
  /** A read is on its way. */
  checking: boolean;
  /** `video`: the press uploads one. */
  busy: { id: string; op: ClipOp; video: boolean } | null;
  /** What this device does for the post on its way, or null once the post itself is at the signer. */
  step: FileStep | null;
  /** Ends the press: nothing more of it is signed or sent. */
  stop: () => void;
  /** `stop`, for a window that closes with it. False: an event was at the signer already or is out,
   *  so the window must stay and show what came of it. */
  stopToLeave: () => boolean;
  results: Record<string, ClipNostrResult | undefined>;
  /** Clips deleted on this site that Nostr still has, with the title the event carries. */
  left: { id: string; title: string }[];
  stateOf: (c: StoredClip) => ClipStanding;
  /** True when a relay has the saved clip or its note. */
  isOut: (id: string) => boolean;
  check: () => Promise<void>;
  /** The maker's own press for a new read: what the last presses said is over. */
  checkAgain: () => void;
  /** One press. */
  send: (id: string, press?: ClipSendPress) => Promise<void>;
  /** `afterDelete`: the clip was just deleted or hidden here, so "nothing found" is said only when a relay did not answer. */
  remove: (id: string, afterDelete?: boolean) => Promise<void>;
}

/** Why the video is on no server, so that nothing was posted (`NoFileError`). */
const NO_FILE: Record<NoFileError['why'], string> = {
  long: `A video in a post can be ${MAKE_MAX_SEC / 60} minutes long at most.`,
  network: 'The connection was lost.',
  refused: 'The upload server refused the video.',
  'too-big': 'The video is too big for the upload server.',
  'not-served': 'The upload server took the video but does not show it.',
  other: 'The video could not be uploaded.',
};

function why(e: unknown): string {
  const name = e instanceof Error ? e.name : '';
  if ((e as { problem?: string } | null)?.problem === 'no-signer') return 'No signer is connected.';
  if (e instanceof Error && /No Nostr signer/.test(e.message)) return 'No signer is connected.';
  if (name === 'NoFileError') return `${NO_FILE[(e as NoFileError).why]} Nothing was posted.`;
  if (name === 'SignStoppedError') return 'Your signer did not answer.';
  if (name === 'WrongSignerError') return 'Your signer answered with another account.';
  if (name === 'ClipNotTakenError') return 'No relay took it.';
  if (name === 'ClipNotOursError') {
    const w = (e as { why?: string }).why;
    if (w === 'gone') return 'This clip was deleted.';
    if (w === 'hidden') return 'Your name is hidden on this clip.';
    if (w === 'secret') return 'The words hold a secret key or a wallet connection.';
    if (w === 'changed') return 'The clip changed in the meantime. Load the page again, then send it.';
    if (w === 'stopped') return 'You stopped it.';
    return 'The clip could not be read. Try again.';
  }
  return 'Your signer did not sign.';
}
const refusedOf = (e: unknown): string[] => (e as { refused?: string[] } | null)?.refused ?? [];

const relays = (n: number) => `${n} ${n === 1 ? 'relay' : 'relays'}`;

/** One line for each relay that said no. One that took only one of the two says which it refused. */
function refusedLines(clip: ClipPartResult | undefined, note: ClipPartResult | undefined): string[] {
  const of = (p: ClipPartResult | undefined) => (p?.did === 'sent' ? p.refused : p?.did === 'failed' ? refusedOf(p.error) : []);
  const c = of(clip); const n = of(note);
  if (!clip || !note || clip.did === 'kept' || note.did === 'kept') return [...c, ...n];
  return [
    ...n.map((l) => (c.includes(l) ? l : `${l} (the post)`)),
    ...c.filter((l) => !n.includes(l)).map((l) => `${l} (the saved clip)`),
  ];
}

/** What a send did, in plain words, with the video or why there is none. */
function sentLine(r: ClipSendResult, { op, video, shared }: { op: ClipOp; video: boolean; shared: boolean }): ClipNostrResult {
  const out = { op, ...partsLine(r) };
  // A post cannot be changed, so a clip that went out as a link gets its video in a new post only.
  if (video && r.note?.did === 'kept' && r.note.noFile && r.clip?.did !== 'sent' && !tooLongForVideo(r.stored.endSec - r.stored.startSec)) {
    return { ...out, line: `It was on Nostr already, as a link with no video.${shared ? '' : ' To post the video, press Remove at this clip on My clips, then post it again.'}` };
  }
  // Public from the upload on, so a person must know that it is there.
  if (r.note?.did !== 'sent') return r.file ? { ...out, line: `${out.line} The video is on the upload server already.` } : out;
  return { ...out, line: `${out.line}${r.file ? ' The video is in it.' : ' It is a link with no video.'}`, nevent: r.note.nevent, fileUrl: r.file?.url };
}

/** Both events, one of the two and why, or neither. */
function partsLine({ clip, note }: ClipSendResult): Omit<ClipNostrResult, 'op'> {
  const refused = refusedLines(clip, note);
  const unsure = note?.did === 'unsure';
  const out = (p: ClipPartResult | undefined) => p?.did === 'sent' || p?.did === 'kept';
  const noteMissing = note?.did === 'unsure'
    ? 'a relay did not answer, and the post can be out already. Check again later.'
    : note?.did === 'failed' ? why(note.error) : '';
  if (clip && note) {
    if (clip.did === 'kept' && note.did === 'kept') return { ok: true, line: 'It was on Nostr already.', refused };
    if (clip.did === 'sent' && note.did === 'sent') {
      return { ok: true, line: clip.accepted === note.accepted ? `Posted. ${relays(note.accepted)} took it.` : `Posted. ${relays(note.accepted)} took the post, ${relays(clip.accepted)} the saved clip.`, refused };
    }
    if (!out(clip) && !out(note)) return { ok: false, line: unsure ? `Not sent this time: ${noteMissing}` : 'Not sent. No relay took it.', refused };
    if (!out(clip)) return { ok: false, line: 'Posted under the episode, but no relay took the saved clip.', refused };
    if (!out(note)) return { ok: false, line: unsure ? `The clip is saved on Nostr. It was not posted this time: ${noteMissing}` : `The clip is saved on Nostr, but not posted under the episode. ${noteMissing}`, refused };
  }
  const only = (clip?.did === 'sent' ? clip : note ?? clip)!; // a note that was there already says nothing new
  if (note && !out(note)) return { ok: false, line: unsure ? `Not posted this time: ${noteMissing}` : `Not posted. ${noteMissing}`, refused };
  if (clip && !out(clip)) return { ok: false, line: 'Not sent. No relay took it.', refused };
  if (only.did === 'kept') return { ok: true, line: 'It was on Nostr already.', refused };
  const took = only.did === 'sent' ? ` ${relays(only.accepted)} took it.` : '';
  if (!clip || clip.did === 'kept') return { ok: true, line: `Posted under the episode.${took}`, refused };
  return { ok: true, line: `Sent again.${took} The post under the episode stays as it was.`, refused };
}

/**
 * The signed-in maker's clips on Nostr: what is there, and the two presses. Nothing is read
 * until `check`, and nothing is sent until `send`. With the switch off, every call does nothing.
 * Every answer is dropped when the account changed while it was on its way. `clips` is the
 * maker's list, so that only a clip it does not have is looked up as deleted.
 */
export function useClipNostr(clips: StoredClip[] | null = null): ClipNostr {
  const identity = useApp((s) => s.identity);
  const [read, setRead] = useState<ClipEventsRead | null>(null);
  const [checking, setChecking] = useState(false);
  const [busy, setBusy] = useState<ClipNostr['busy']>(null);
  const [step, setStep] = useState<FileStep | null>(null);
  /** The send on its way, for STOP. Its video ends with the page: what nobody sees, nobody can stop. */
  const press = useRef<Press | null>(null);
  useEffect(() => () => { const p = press.current; if (p?.video && !p.asked) p.control.abort(); }, []);
  const [results, setResults] = useState<ClipNostr['results']>({});
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  // Each step checks that the account is still the one that asked. The STORE says it, never
  // this component: a press that waits in the queue runs also when the person left the page, or a
  // "Hide name" behind a send at the signer was dropped with no word.
  const same = () => !!identity && useApp.getState().identity?.pubkey === identity.pubkey;
  const asked = useRef(new Set<string>());
  const reads = useRef(0);

  const pubkey = identity?.pubkey ?? null;
  useEffect(() => {
    asked.current = new Set();
    press.current?.control.abort();
    press.current = null;
    setRead(null); setBusy(null); setStep(null); setResults({}); setGone(new Set()); setChecking(false);
  }, [pubkey]);

  const check = useCallback(async () => {
    if (!CLIP_EVENTS_ON || !identity) return;
    const n = ++reads.current;
    const current = () => n === reads.current && same();
    setChecking(true);
    try {
      const got = await (await import('@/lib/nostr/clips')).readClipEvents(identity);
      if (current()) setRead(got);
    } catch {
      if (current()) setRead((r) => r ?? { own: new Map(), notes: new Map(), complete: false });
    } finally {
      if (current()) setChecking(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a profile that loads is the same account
  }, [pubkey]);

  /** The read, with one clip replaced by what this tab just did. */
  const patch = (id: string, did: { clip?: { event: Event | null; at: number }; notes?: Event[] }) => {
    reads.current++; // a read that began before this is older than it
    setChecking(false);
    setRead((r) => {
      const own = new Map(r?.own ?? []); const notes = new Map(r?.notes ?? []);
      if (did.clip) own.set(id, did.clip);
      if (did.notes) notes.set(id, did.notes);
      return { ...r, own, notes, complete: r?.complete ?? false };
    });
  };

  const checkAgain = () => { setResults({}); void check(); };

  const isOut = (id: string): boolean => !!read?.own.get(id)?.event || !!read?.notes.get(id)?.length;

  const run = (id: string, op: ClipOp, act: () => Promise<Omit<ClipNostrResult, 'op'> | null>, failed: string, mine?: Press): Promise<void> => {
    if (!CLIP_EVENTS_ON || !identity) return Promise.resolve();
    const { pubkey: who } = identity;
    setBusy((b) => b ?? { id, op, video: !!mine?.video }); // said now, also while another press is in front
    const step = (queues.get(who) ?? Promise.resolve()).then(() => runNow(id, op, act, failed, mine));
    queues.set(who, step.catch(() => {}));
    return step;
  };

  const runNow = async (id: string, op: ClipOp, act: () => Promise<Omit<ClipNostrResult, 'op'> | null>, failed: string, mine?: Press) => {
    if (!same()) return;
    setBusy({ id, op, video: !!mine?.video });
    setResults((r) => ({ ...r, [id]: undefined }));
    let out: ClipNostrResult | null;
    try {
      const did = await act();
      out = did && { op, ...did };
    } catch (e) {
      const inVideo = !!mine?.inVideo;
      // Public from the upload on, so a person must know that it is there.
      const there = mine?.uploaded ? ' The video is on the upload server already.'
        : (e as { uploading?: boolean } | null)?.uploading ? ' The video can be on the upload server already.' : '';
      out = mine?.control.signal.aborted
        ? { op, ok: false, line: `Stopped. Nothing was posted.${there}`, refused: [], nothingOut: true }
        : { op, ok: false, nothingOut: op === 'post', line: `${failed} ${inVideo ? why(e).replace('did not sign.', 'did not sign the upload.') : why(e)}${there}`, refused: refusedOf(e),
          offerLink: (e as Error | null)?.name === 'NoFileError' };
      // A removal is two events: the first may be out, so the state is read again.
      if (op === 'remove') void check();
    }
    if (!same()) return;
    setBusy(null);
    setStep(null);
    if (out) setResults((r) => ({ ...r, [id]: out }));
  };

  /** `stop`: a press on STOP must not wait for a signer that says nothing. `AbortSignal.any` is missing on
   *  iOS before 17.4. */
  const signWait = (stop?: AbortSignal) => {
    const control = new AbortController();
    const end = () => { clearTimeout(timer); control.abort(); };
    const timer = setTimeout(end, SIGN_WAIT_MS);
    if (stop?.aborted) end(); else stop?.addEventListener('abort', end, { once: true });
    return control.signal;
  };

  const send = (id: string, { parts = BOTH, fresh = false, made, words, shared = false }: ClipSendPress = {}) => {
    const op: ClipOp = parts.includes('note') ? 'post' : 'renew';
    const mine: Press = { control: new AbortController(), video: !!made, asked: false, inVideo: false, uploaded: false };
    const { signal } = mine.control;
    if (CLIP_EVENTS_ON && identity) {
      press.current = mine;
      setStep({ at: 'start', part: 0 });
    }
    return run(id, op, async () => {
      try {
        setStep({ at: 'start', part: 0 });
        // Asked once for each event, when it goes to the signer: the work before it is over.
        const wait = () => { mine.asked = true; setStep(null); return signWait(signal); };
        const m = await import('@/lib/nostr/clips');
        /** Puts the clip's video on a server for its note. Nothing is posted when it throws. */
        const attach: Attach | undefined = made && (async (stored, mayUpload) => {
          if (made.startSec !== stored.startSec || made.endSec !== stored.endSec) throw new m.ClipNotOursError('changed');
          mine.inVideo = true;
          const { clipFileForNote } = await import('@/lib/clip-video/clip-file');
          const file = await clipFileForNote(stored, identity!, made.file, { signal, mayUpload, onStep: (s) => { if (!signal.aborted) setStep(s); } });
          mine.inVideo = false;
          mine.uploaded = true;
          setStep({ at: 'start', part: 0 });
          return file;
        });
        const r = await m.sendClip(id, identity!, parts, { fresh, wait, words, shared, still: () => same() && !signal.aborted, attach });
        // The note alone was at the signer: STOP, and not a signer that gave no answer.
        // Not when a relay was asked already: it can have taken the note with no answer.
        if (signal.aborted && r.clip?.did !== 'sent' && r.note?.did === 'failed' && !(r.note.error instanceof m.ClipNotTakenError)) throw new m.ClipNotOursError('stopped');
        return sent(id, r, { op, video: mine.video, shared });
      } finally {
        if (press.current === mine) press.current = null;
      }
    }, 'Not sent.', mine);
  };

  const stop = () => press.current?.control.abort();
  const stopToLeave = () => {
    const p = press.current;
    stop();
    return !!p && !p.asked;
  };

  /** What a send left on Nostr, and its words. */
  const sent = (id: string, r: ClipSendResult, asked: { op: ClipOp; video: boolean; shared: boolean }): ClipNostrResult => {
    if (same()) {
      patch(id, {
        ...(r.clip?.did === 'sent' ? { clip: { event: r.clip.event, at: r.clip.event.created_at } } : {}),
        ...(r.note?.did === 'sent' ? { notes: [r.note.event] } : {}),
      });
      // Deleted or hidden while the signer had the second event: the first one must not stay.
      const stop = r.note?.did === 'failed' ? (r.note.error as { why?: string } | null)?.why : undefined;
      // Something was there that this list did not know, or a relay did not answer: read again.
      if ([r.clip, r.note].some((p) => p?.did === 'kept' || p?.did === 'unsure')) void check();
      if (r.clip?.did === 'sent' && (stop === 'gone' || stop === 'hidden')) void remove(id, true);
    }
    return sentLine(r, asked);
  };

  const remove = (id: string, afterDelete = false) => {
    if (afterDelete) setGone((g) => new Set(g).add(id));
    return run(id, 'remove', async () => {
      const m = await import('@/lib/nostr/clips');
      const r = await m.removeClipEvent(id, identity!, () => signWait());
      if (r.state === 'removed') {
        if (same()) patch(id, { clip: { event: null, at: r.at }, notes: [] });
        return { ok: true, line: `Removed from Nostr. Copies, and a video on an upload server, can stay.${r.sure ? '' : ' A relay did not answer: check again later.'}`, refused: r.refused };
      }
      // Found nothing, and a relay did not answer. After a delete, a whole read from before that
      // did not have it either is answer enough: most clips were never sent.
      const before = !!read && m.noneInRead(read, id);
      if (r.state === 'unknown') return afterDelete && before ? null : { ok: false, line: 'Not every relay answered, so it can still be on Nostr.', refused: [] };
      void check();
      return afterDelete ? null : { ok: true, line: 'It is not on Nostr.', refused: [] };
    }, 'Still on Nostr.');
  };

  // Clips that Nostr has and the caller's list does not are looked up here: only a clip that
  // this site says is DELETED is offered for removal, never one it could not find.
  useEffect(() => {
    if (!read || !clips) return;
    const listed = new Set(clips.map((c) => c.id));
    const out = new Set([...[...read.own].filter(([, o]) => o.event), ...[...read.notes].filter(([, n]) => n.length)].map(([id]) => id));
    const ids = [...out].filter((id) => CLIP_ID_RE.test(id) && !listed.has(id) && !asked.current.has(id)).slice(0, MAX_GONE_CHECKS);
    for (const id of ids) {
      asked.current.add(id);
      void fetchClip(id).then((c) => { if (c === 'gone') setGone((g) => new Set(g).add(id)); });
    }
  }, [read, clips]);

  const left = [...gone].flatMap((id) => {
    if (!isOut(id)) return [];
    const title = read?.own.get(id)?.event?.tags.find((t) => t[0] === 'title')?.[1]
      || clipNoteText(read?.notes.get(id)?.[0]?.content ?? '', '', noteFiles(read?.notes.get(id)?.[0]?.tags)).title;
    return [{ id, title: title || 'A clip with no title' }];
  });

  // `clipStateIn` is in the lazy module, so the state is worked out when a read lands.
  const [m, setM] = useState<typeof import('@/lib/nostr/clips') | null>(null);
  useEffect(() => { if (read && !m) void import('@/lib/nostr/clips').then((x) => setM(() => x)); }, [read, m]);
  const stateOf = (c: StoredClip): ClipStanding => (read && m ? m.clipStateIn(read, c) : CHECKING);

  return { read, checking, busy, step, stop, stopToLeave, results, left, stateOf, isOut, check, checkAgain, send, remove };
}
