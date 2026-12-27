'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Event } from 'nostr-tools';
import { CLIP_EVENTS_ON } from '@/lib/clips-flag';
import { fetchClip } from '@/lib/community/clip-client';
import { CLIP_ID_RE, type StoredClip } from '@/lib/community/clip-rules';
import type { ClipEventsRead, ClipPart, ClipPartResult, ClipSendResult } from '@/lib/nostr/clips';
import { clipNoteText, type ClipNoteState, type ClipNostrState } from '@/lib/nostr/clip-event';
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

/** What the last press on one clip did, in words. `refused`: one line per relay that said no. */
export interface ClipNostrResult {
  ok: boolean;
  line: string;
  refused: string[];
}

export interface ClipNostr {
  /** The maker's events, or null while nothing was read. */
  read: ClipEventsRead | null;
  /** A read is on its way. */
  checking: boolean;
  busy: { id: string; op: 'send' | 'remove' } | null;
  results: Record<string, ClipNostrResult | undefined>;
  /** Clips deleted on this site that Nostr still has, with the title the event carries. */
  left: { id: string; title: string }[];
  stateOf: (c: StoredClip) => ClipStanding;
  /** True when a relay has the saved clip or its note. */
  isOut: (id: string) => boolean;
  check: () => Promise<void>;
  /** One press. `parts`: both by default, and only what is missing is sent. `fresh`: the clip
   *  was saved by the same press, so no relay can have anything of it. */
  send: (id: string, parts?: readonly ClipPart[], fresh?: boolean) => Promise<void>;
  /** `afterDelete`: the clip was just deleted or hidden here, so "nothing found" is said only when a relay did not answer. */
  remove: (id: string, afterDelete?: boolean) => Promise<void>;
}

function why(e: unknown): string {
  const name = e instanceof Error ? e.name : '';
  if (e instanceof Error && /No Nostr signer/.test(e.message)) return 'No signer is connected.';
  if (name === 'SignStoppedError') return 'Your signer did not answer.';
  if (name === 'WrongSignerError') return 'Your signer answered with another account.';
  if (name === 'ClipNotTakenError') return 'No relay took it.';
  if (name === 'ClipNotOursError') {
    const w = (e as { why?: string }).why;
    if (w === 'gone') return 'This clip was deleted.';
    if (w === 'hidden') return 'Your name is hidden on this clip.';
    if (w === 'changed') return 'The clip changed while your signer was open. Send it again.';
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

/** What a send did, in plain words: both, one of the two and why, or neither. */
function sentLine({ clip, note }: ClipSendResult): ClipNostrResult {
  const refused = refusedLines(clip, note);
  const out = (p: ClipPartResult | undefined) => p?.did === 'sent' || p?.did === 'kept';
  const noteMissing = note?.did === 'unsure'
    ? 'A relay did not answer, so it can be posted there already. Check again later.'
    : note?.did === 'failed' ? why(note.error) : '';
  if (clip && note) {
    if (clip.did === 'kept' && note.did === 'kept') return { ok: true, line: 'It was on Nostr already.', refused };
    if (clip.did === 'sent' && note.did === 'sent') {
      return { ok: true, line: clip.accepted === note.accepted ? `Posted. ${relays(note.accepted)} took it.` : `Posted. ${relays(note.accepted)} took the post, ${relays(clip.accepted)} the saved clip.`, refused };
    }
    if (!out(clip) && !out(note)) return { ok: false, line: `Not sent. ${note.did === 'unsure' ? noteMissing : 'No relay took it.'}`, refused };
    if (!out(clip)) return { ok: false, line: 'Posted under the episode, but no relay took the saved clip.', refused };
    if (!out(note)) return { ok: false, line: `The clip is saved on Nostr, but not posted under the episode. ${noteMissing}`, refused };
  }
  const only = (note ?? clip)!;
  if (note && !out(note)) return { ok: false, line: `Not posted. ${noteMissing}`, refused };
  if (clip && !out(clip)) return { ok: false, line: 'Not sent. No relay took it.', refused };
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
  const [results, setResults] = useState<ClipNostr['results']>({});
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  // One press at a time, in order: a removal that follows a DELETE waits for a send on its way,
  // never dropped. Each step checks that the account is still the one that asked.
  const queue = useRef<Promise<void>>(Promise.resolve());
  const account = useRef<string | null>(null);
  const asked = useRef(new Set<string>());
  const reads = useRef(0);

  const pubkey = identity?.pubkey ?? null;
  useEffect(() => {
    account.current = pubkey;
    queue.current = Promise.resolve();
    asked.current = new Set();
    setRead(null); setBusy(null); setResults({}); setGone(new Set()); setChecking(false);
    return () => { account.current = null; };
  }, [pubkey]);

  const check = useCallback(async () => {
    if (!CLIP_EVENTS_ON || !identity) return;
    const n = ++reads.current;
    const current = () => n === reads.current && account.current === identity.pubkey;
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
      return { own, notes, complete: r?.complete ?? false };
    });
  };

  const isOut = (id: string): boolean => !!read?.own.get(id)?.event || !!read?.notes.get(id)?.length;

  const run = (id: string, op: 'send' | 'remove', act: () => Promise<ClipNostrResult | null>, failed: string): Promise<void> => {
    if (!CLIP_EVENTS_ON || !identity) return Promise.resolve();
    const step = queue.current.then(() => runNow(id, op, act, failed));
    queue.current = step.catch(() => {});
    return step;
  };

  const runNow = async (id: string, op: 'send' | 'remove', act: () => Promise<ClipNostrResult | null>, failed: string) => {
    if (!identity || account.current !== identity.pubkey) return;
    const mine = () => account.current === identity.pubkey;
    setBusy({ id, op });
    setResults((r) => ({ ...r, [id]: undefined }));
    let out: ClipNostrResult | null;
    try {
      out = await act();
    } catch (e) {
      out = { ok: false, line: `${failed} ${why(e)}`, refused: refusedOf(e) };
      // A removal is two events: the first may be out, so the state is read again.
      if (op === 'remove') void check();
    }
    if (!mine()) return;
    setBusy(null);
    if (out) setResults((r) => ({ ...r, [id]: out }));
  };

  const signWait = () => AbortSignal.timeout(SIGN_WAIT_MS);

  const send = (id: string, parts: readonly ClipPart[] = BOTH, fresh = false) => run(id, 'send', async () => {
    const m = await import('@/lib/nostr/clips');
    const r = await m.sendClip(id, identity!, parts, { fresh, wait: signWait });
    if (account.current === identity!.pubkey) {
      patch(id, {
        ...(r.clip?.did === 'sent' ? { clip: { event: r.clip.event, at: r.clip.event.created_at } } : {}),
        ...(r.note?.did === 'sent' ? { notes: [r.note.event] } : {}),
      });
      // Deleted or hidden while the signer had the second event: the first one must not stay.
      const stop = r.note?.did === 'failed' ? (r.note.error as { why?: string } | null)?.why : undefined;
      if (r.clip?.did === 'sent' && (stop === 'gone' || stop === 'hidden')) void remove(id, true);
    }
    return sentLine(r);
  }, 'Not sent.');

  const remove = (id: string, afterDelete = false) => {
    if (afterDelete) setGone((g) => new Set(g).add(id));
    return run(id, 'remove', async () => {
      const m = await import('@/lib/nostr/clips');
      const r = await m.removeClipEvent(id, identity!, signWait);
      if (r.state === 'removed') {
        if (account.current === identity!.pubkey) patch(id, { clip: { event: null, at: r.at }, notes: [] });
        return { ok: true, line: `Removed from Nostr. Copies that others made can stay.${r.sure ? '' : ' A relay did not answer: check again later.'}`, refused: r.refused };
      }
      // Found nothing, and a relay did not answer. After a delete, a whole read from before that
      // did not have it either is answer enough: most clips were never sent.
      const before = read?.complete && !isOut(id);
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
      || clipNoteText(read?.notes.get(id)?.[0]?.content ?? '', '').title;
    return [{ id, title: title || 'A clip with no title' }];
  });

  // `clipStateIn` is in the lazy module, so the state is worked out when a read lands.
  const [m, setM] = useState<typeof import('@/lib/nostr/clips') | null>(null);
  useEffect(() => { if (read && !m) void import('@/lib/nostr/clips').then((x) => setM(() => x)); }, [read, m]);
  const stateOf = (c: StoredClip): ClipStanding => (read && m ? m.clipStateIn(read, c) : CHECKING);

  return { read, checking, busy, results, left, stateOf, isOut, check, send, remove };
}
