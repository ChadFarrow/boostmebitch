'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { CLIP_EVENTS_ON } from '@/lib/clips-flag';
import { fetchClip } from '@/lib/community/clip-client';
import { CLIP_ID_RE, type StoredClip } from '@/lib/community/clip-rules';
import type { ClipEventsRead } from '@/lib/nostr/clips';
import type { ClipNostrState } from '@/lib/nostr/clip-event';
import { useApp } from '@/lib/store';

/** How long a press waits for a signer that never answers (an extension that went away hangs). */
const SIGN_WAIT_MS = 120_000;
/** Clips still on Nostr that the site must confirm as deleted, per read: one request each. */
const MAX_GONE_CHECKS = 10;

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
  stateOf: (c: StoredClip) => ClipNostrState | 'checking';
  check: () => Promise<void>;
  send: (id: string) => Promise<void>;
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
      if (current()) setRead((r) => r ?? { own: new Map(), complete: false });
    } finally {
      if (current()) setChecking(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a profile that loads is the same account
  }, [pubkey]);

  /** The read, with one address replaced by what this tab just did. */
  const patch = (id: string, own: { event: import('nostr-tools').Event | null; at: number }) => {
    reads.current++; // a read that began before this is older than it
    setChecking(false);
    setRead((r) => ({ own: new Map(r?.own ?? []).set(id, own), complete: r?.complete ?? false }));
  };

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

  const send = (id: string) => run(id, 'send', async () => {
    const m = await import('@/lib/nostr/clips');
    const r = await m.sendClipEvent(id, identity!, AbortSignal.timeout(SIGN_WAIT_MS));
    if (account.current === identity!.pubkey) patch(id, { event: r.event, at: r.event.created_at });
    return { ok: true, line: `Sent. ${relays(r.accepted)} took it.`, refused: r.refused };
  }, 'Not sent.');

  const remove = (id: string, afterDelete = false) => {
    if (afterDelete) setGone((g) => new Set(g).add(id));
    return run(id, 'remove', async () => {
      const m = await import('@/lib/nostr/clips');
      const r = await m.removeClipEvent(id, identity!, AbortSignal.timeout(SIGN_WAIT_MS));
      if (r.state === 'removed') {
        if (account.current === identity!.pubkey) patch(id, { event: null, at: r.at });
        return { ok: true, line: 'Removed from Nostr. Copies that others made can stay.', refused: r.refused };
      }
      // Found nothing, and a relay did not answer. After a delete, a whole read from before that
      // did not have it either is answer enough: most clips were never sent.
      const before = read?.complete && !read.own.get(id)?.event;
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
    const ids = [...read.own].filter(([id, o]) => o.event && CLIP_ID_RE.test(id) && !listed.has(id) && !asked.current.has(id))
      .map(([id]) => id).slice(0, MAX_GONE_CHECKS);
    for (const id of ids) {
      asked.current.add(id);
      void fetchClip(id).then((c) => { if (c === 'gone') setGone((g) => new Set(g).add(id)); });
    }
  }, [read, clips]);

  const left = [...gone].flatMap((id) => {
    const event = read?.own.get(id)?.event;
    return event ? [{ id, title: event.tags.find((t) => t[0] === 'title')?.[1] || 'A clip with no title' }] : [];
  });

  // `clipStateIn` is in the lazy module, so the state is worked out when a read lands.
  const [m, setM] = useState<typeof import('@/lib/nostr/clips') | null>(null);
  useEffect(() => { if (read && !m) void import('@/lib/nostr/clips').then((x) => setM(() => x)); }, [read, m]);
  const stateOf = (c: StoredClip): ClipNostrState | 'checking' => (read && m ? m.clipStateIn(read, c) : 'checking');

  return { read, checking, busy, results, left, stateOf, check, send, remove };
}
