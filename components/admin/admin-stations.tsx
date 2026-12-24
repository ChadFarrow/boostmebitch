'use client';

import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { usePathname } from 'next/navigation';
import { useApp } from '@/lib/store';
import { signedFetch } from '@/lib/community/client';
import { adminHref } from '@/lib/admin-sections';
import { canPlayNativeHlsAudio, carriesV4V, httpUrl, isHlsUrl, isPlaylistMedium } from '@/lib/util';
import { textHoldsSecret } from '@/lib/nostr/npub-input';
import { MAX_OWN_STATIONS, stationNameOf, streamKey, type FeedStation, type OwnStation, type StationDecision } from '@/lib/live-stations';
import type { Podcast } from '@/lib/types';
import { ModalShell } from '@/components/modal-shell';
import { XBox, signError } from '@/components/admin-demu-generators';

const PATH = '/api/live-shows/admin';
const TAB = 'the 24/7 tab';
/** A stream that has given no sound by then is told as one that does not play. */
const TEST_MS = 15_000;

interface Saved {
  own: OwnStation[];
  decisions: Map<string, StationDecision>;
}
interface List extends Saved {
  stations: FeedStation[];
  /** Feeds that did not answer this read. */
  unread: number;
  /** A database is set: a change can be saved. */
  store: boolean;
}
type Load = { s: 'loading' } | { s: 'forbidden' } | { s: 'error'; why: string } | { s: 'ok'; list: List };

/** The button that opens the form for an entry, or for a new one. */
const opens = (id: string) => `[data-opens-form="${CSS.escape(id)}"]`;

function readSaved(j: unknown): Saved | null {
  const a = j as { own?: unknown; decisions?: unknown } | null;
  if (!a || !Array.isArray(a.own) || !Array.isArray(a.decisions)) return null;
  return { own: a.own as OwnStation[], decisions: new Map(a.decisions as [string, StationDecision][]) };
}

/**
 * /admin › Stations: the 24/7 tab of /live (lib/live-stations.ts, docs/feeds.md "24-hour
 * stations"). Chad's own stations with ADD, CHANGE and REMOVE, and every station the feeds
 * list, hidden ones too, with why it is hidden and a box that hides or shows it.
 *
 * One signed read when the section first opens. Each change is one signed request, and the
 * page draws what the server read back from the database, never what was sent.
 */
export function AdminStations() {
  const pubkey = useApp((s) => s.identity?.pubkey ?? null);
  // The list belongs to ONE account: another pubkey loads again.
  const [loaded, setLoaded] = useState<{ pubkey: string; load: Load } | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  const [note, setNote] = useState<{ text: string; bad: boolean } | null>(null);
  // 'new', or the id of the entry in the form.
  const [editing, setEditing] = useState<string | null>(null);
  const [removing, setRemoving] = useState<OwnStation | null>(null);
  const test = useStreamTest();
  const stopTest = test.stop;
  // A ref, so the dev build's second effect run (StrictMode) does not sign twice.
  const started = useRef<string | null>(null);

  const show = useCallback(async (pk: string) => {
    setLoaded({ pubkey: pk, load: { s: 'loading' } });
    setNote(null);
    setEditing(null);
    stopTest(); // its STOP button goes with the form or the list
    let next: Load;
    try {
      const r = await signedFetch('/api/live-shows', 'GET', undefined, { query: '?stations=all' });
      const j = r.ok ? ((await r.json()) as { stations?: FeedStation[]; unread?: number; store?: boolean }) : null;
      const saved = readSaved(j);
      next = r.status === 403 ? { s: 'forbidden' }
        : j && saved && Array.isArray(j.stations) ? { s: 'ok', list: { ...saved, stations: j.stations, unread: Number(j.unread) || 0, store: j.store === true } }
        : { s: 'error', why: 'Could not load the stations.' };
    } catch (e) {
      next = { s: 'error', why: signError(e, 'Could not load the stations.') };
    }
    setLoaded({ pubkey: pk, load: next });
  }, [stopTest]);

  useEffect(() => {
    if (!pubkey || started.current === pubkey) return;
    started.current = pubkey;
    void show(pubkey);
  }, [pubkey, show]);

  // Where the keyboard goes back to, once a change has drawn the list again: the form's
  // opener, or the X box, which moved to the other list. A removed row leaves ADD A STATION.
  const focusNext = useRef<string | null>(null);
  useEffect(() => {
    if (!focusNext.current || editing || saving) return;
    const el = document.querySelector<HTMLElement>(focusNext.current) ?? document.querySelector<HTMLElement>(opens('new'));
    el?.focus({ preventScroll: true });
    focusNext.current = null;
  }, [editing, saving]);

  if (!pubkey) return null;
  const load: Load = loaded && loaded.pubkey === pubkey ? loaded.load : { s: 'loading' };

  /** Sends one change. The answer is null when it is saved, else why not. */
  async function change(what: string, body: object, done: string): Promise<string | null> {
    if (load.s !== 'ok' || !pubkey) return null;
    setSaving(what);
    setNote(null);
    try {
      const r = await signedFetch(PATH, 'POST', body);
      const j = (await r.json().catch(() => null)) as { error?: unknown } | null;
      const saved = r.ok ? readSaved(j) : null;
      if (saved) {
        setLoaded({ pubkey, load: { s: 'ok', list: { ...load.list, ...saved } } });
        setNote({ text: done, bad: false });
        return null;
      }
      return r.status === 403 ? 'This account is not an admin.'
        : r.status === 503 ? 'No database is set up here, so nothing was saved.'
        : r.status < 500 && typeof j?.error === 'string' ? j.error
        : 'Could not save. Press LOAD AGAIN to see what is saved.';
    } catch (e) {
      return signError(e, 'Could not save. Press LOAD AGAIN to see what is saved.');
    } finally {
      setSaving(null);
    }
  }
  const closeForm = () => {
    focusNext.current = editing && opens(editing);
    test.stop();
    setEditing(null);
  };
  const press = async (what: string, body: object, done: string, focus: string) => {
    focusNext.current = focus;
    const why = await change(what, body, done);
    if (why) setNote({ text: why, bad: true });
  };

  return (
    <section aria-labelledby="admin-stations-head" data-testid="admin-stations">
      <h2 id="admin-stations-head" className="sr-only">Stations</h2>
      <p className="max-w-xl text-sm leading-relaxed text-bone/80">
        The 24/7 tab of /live. Each change saves at once, and your signer asks each time. The tab
        of this site follows within about two minutes. Our other sites can need two hours.
      </p>

      {load.s === 'loading' && <p className="mt-3 text-sm text-muted" role="status">Loading…</p>}
      {load.s === 'forbidden' && <p className="mt-3 text-sm text-bone/80" role="status">This account is not an admin.</p>}
      {load.s === 'error' && (
        <>
          <p className="mt-3 text-sm text-bone/80" role="alert">{load.why}</p>
          <button type="button" className="btn-ghost btn-compact mt-4" onClick={() => void show(pubkey)}>TRY AGAIN</button>
        </>
      )}
      {load.s === 'ok' && (() => {
        const { list } = load;
        const off = saving !== null || !list.store;
        const form = (s?: OwnStation) => (
          <StationForm
            key={s?.id ?? 'new'}
            station={s}
            test={test}
            busy={saving === 'form'}
            wait={saving !== null}
            onCancel={closeForm}
            onSave={async (body) => {
              const why = await change('form', { action: 'save', id: s?.id, ...body }, s ? 'Changed.' : 'Added.');
              if (!why) closeForm();
              return why;
            }}
          />
        );
        return (
          <>
            {!list.store && <p className="mt-3 text-sm text-bone/80" role="status">No database is set up here, so nothing can be saved.</p>}
            {/* Sticky: a change lower on the page must not fail out of sight. */}
            <div className="sticky top-[env(safe-area-inset-top)] z-10 mt-3 flex min-h-9 flex-wrap items-center gap-x-3 gap-y-1 bg-ink py-1">
              <button type="button" className="btn-ghost btn-compact" disabled={saving !== null} onClick={() => void show(pubkey)}>LOAD AGAIN</button>
              <p className={`text-sm ${note?.bad ? 'text-stop' : 'text-muted'}`} role={note?.bad ? 'alert' : 'status'} data-testid="admin-stations-note">{note?.text}</p>
            </div>

            <h3 className="mt-6 text-sm font-semibold text-bone">Your stations ({list.own.length})</h3>
            <p className="mt-1 max-w-xl text-sm text-muted">
              A pinned one is first for every visitor. The others come after the visitor&apos;s favorites, in this order.
            </p>
            <ul className="mt-2 divide-y divide-line border-y border-line" data-testid="admin-own-stations">
              {list.own.map((s) => (
                <li key={s.id} className="py-3" data-station={s.id}>
                  {editing === s.id ? form(s) : (
                    <>
                      <p className="break-words text-sm">
                        {s.name}
                        {s.pinned && <span className="stamp ml-2 text-bolt">PINNED</span>}
                      </p>
                      <p className="break-words text-xs text-muted">{s.feed ? `Show: ${s.feed.title ?? `feed ${s.feed.id}`}. BOOST pays who its feed names, if anyone.` : 'No show, so no BOOST.'}</p>
                      <p className="break-all font-mono text-[11px] text-muted">{s.url}</p>
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        <TestButton test={test} url={s.url} name={s.name} />
                        <button type="button" className="btn-mini min-h-9" disabled={off || editing !== null} data-opens-form={s.id} aria-label={`Change ${s.name}`} onClick={() => { test.stop(); setNote(null); setEditing(s.id); }}>CHANGE</button>
                        <button type="button" className="btn-mini min-h-9" disabled={off} data-remove="" aria-label={`Remove ${s.name}`} onClick={() => setRemoving(s)}>REMOVE</button>
                      </div>
                      <TestLine test={test} url={s.url} />
                    </>
                  )}
                </li>
              ))}
            </ul>
            {editing === 'new' ? <div className="mt-4">{form()}</div> : (
              <button
                type="button"
                className="btn-bolt btn-compact mt-4"
                data-opens-form="new"
                disabled={off || list.own.length >= MAX_OWN_STATIONS}
                onClick={() => { test.stop(); setNote(null); setEditing('new'); }}
              >
                ADD A STATION
              </button>
            )}
            {list.own.length >= MAX_OWN_STATIONS && <p className="mt-2 text-sm text-muted">The list is full: {MAX_OWN_STATIONS} stations.</p>}

            <FeedStations
              list={list}
              saving={saving}
              off={off}
              onToggle={(key, title, hidden) => void press(key, { action: 'feed', key, title, hidden }, hidden ? 'Hidden.' : 'Shown.', `[data-feed-station="${CSS.escape(key)}"] [role=checkbox]`)}
            />
          </>
        );
      })()}
      {removing && (
        <ModalShell onClose={() => setRemoving(null)} label="Remove this station" className="w-full max-w-sm" closeButton>
          <div className="p-5">
            <h2 className="pr-8 font-display text-xl">Remove this station?</h2>
            <p className="mt-2 break-words text-sm text-bone/80">{removing.name} leaves the 24/7 tab for everyone. You can add it again.</p>
            <div className="mt-4 flex gap-2">
              <button type="button" className="btn-ghost btn-compact" onClick={() => setRemoving(null)}>CANCEL</button>
              <button
                type="button"
                className="btn-bolt btn-compact"
                onClick={() => { setRemoving(null); test.stop(); void press(removing.id, { action: 'remove', id: removing.id }, 'Removed.', `[data-station="${CSS.escape(removing.id)}"] [data-remove]`); }}
              >
                REMOVE
              </button>
            </div>
          </div>
        </ModalShell>
      )}
    </section>
  );
}

/** Every station a feed lists: the hidden ones first, then the rest. */
function FeedStations({ list, saving, off, onToggle }: {
  list: List;
  saving: string | null;
  off: boolean;
  onToggle: (key: string, title: string, hidden: boolean) => void;
}) {
  const ownKeys = new Set(list.own.map((s) => `${s.feed?.id}|${streamKey(s.url)}`));
  const rows = list.stations.map((s) => {
    const choice = list.decisions.get(s.key);
    const hidden = choice?.hidden ?? s.reason !== null;
    return { ...s, hidden, why: [
      choice ? (hidden ? 'You hid it' : 'You show it') : s.reason,
      hidden && ownKeys.has(s.key) && 'still on the tab, because it is in your list',
    ].filter(Boolean).join(', ') };
  });
  const listed = new Set(rows.map((r) => r.key));
  const gone = [...list.decisions].filter(([key]) => !listed.has(key));
  const row = (key: string, title: string, sub: string, hidden: boolean) => (
    <li key={key} className="flex items-start gap-2" data-feed-station={key}>
      <XBox
        checked={hidden}
        where={TAB}
        label={`Hidden from ${TAB}: ${title}`}
        busy={saving === key}
        disabled={off}
        onToggle={() => onToggle(key, title, !hidden)}
      />
      <span className="min-w-0 break-words pt-1 text-sm">{title}{sub && <span className="text-muted"> · {sub}</span>}</span>
    </li>
  );
  const part = (heading: string, of: ReactNode[]) => of.length > 0 && (
    <>
      <h4 className="mt-4 font-mono text-xs uppercase tracking-[0.14em] text-muted">{heading} ({of.length})</h4>
      <ul className="mt-2 flex flex-col gap-1">{of}</ul>
    </>
  );
  const draw = (hidden: boolean) => rows.filter((r) => r.hidden === hidden)
    .map((r) => row(r.key, r.title, [r.feedTitle !== r.title && r.feedTitle, r.why].filter(Boolean).join(' · '), hidden));
  return (
    <div data-testid="admin-feed-stations">
      <h3 className="mt-8 text-sm font-semibold text-bone">Stations of the feeds ({rows.length})</h3>
      <p className="mt-1 max-w-xl text-sm text-muted">
        What the feeds list now. A red X hides a station from {TAB}. A show that is on air is never hidden.
      </p>
      {list.unread > 0 && <p className="mt-1 text-sm text-muted">{list.unread} {list.unread === 1 ? 'feed' : 'feeds'} did not answer now, so a station can be missing here.</p>}
      {rows.length === 0 && <p className="mt-2 text-sm text-muted">No feed lists a station now.</p>}
      {part('Hidden', draw(true))}
      {part('Shown', draw(false))}
      {part('Your choices for stations not listed now', gone.map(([key, d]) => row(key, d.title || key, d.hidden ? 'You hid it' : 'You show it', d.hidden)))}
    </div>
  );
}

// ─── The form ────────────────────────────────────────────────────────────────

interface Pick { id: number; title: string; author?: string; pays: boolean | null }

function StationForm({ station, test, busy, wait, onSave, onCancel }: {
  station?: OwnStation;
  test: StreamTest;
  busy: boolean;
  /** Another change is on its way. */
  wait: boolean;
  onSave: (body: { name: string; url: string; image: string; pinned: boolean; feedId: number | null }) => Promise<string | null>;
  onCancel: () => void;
}) {
  const id = useId();
  const [url, setUrl] = useState(station?.url ?? '');
  const [name, setName] = useState(station?.name ?? '');
  const [image, setImage] = useState(station?.image ?? '');
  const [pinned, setPinned] = useState(station?.pinned === true);
  const [pick, setPick] = useState<Pick | null>(station?.feed ? { id: station.feed.id, title: station.feed.title ?? `Feed ${station.feed.id}`, pays: null } : null);
  const [error, setError] = useState<string | null>(null);

  // A key pasted here would go to the server and onto a public page.
  const secret = [url, name, image].some(textHoldsSecret);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (wait || secret) return;
    setError(await onSave({ url: url.trim(), name: name.trim(), image: image.trim(), pinned, feedId: pick?.id ?? null }));
  }

  const field = (key: string, label: string, hint: string, value: string, set: (v: string) => void, extra?: object) => (
    <div>
      <label htmlFor={`${id}-${key}`} className="block text-sm">{label}</label>
      <input
        id={`${id}-${key}`}
        type="text"
        className="input mt-1"
        autoComplete="off"
        autoCapitalize="off"
        spellCheck={false}
        aria-describedby={`${id}-${key}-hint`}
        data-field={key}
        value={value}
        onChange={(e) => { set(e.target.value); setError(null); }}
        {...extra}
      />
      <p id={`${id}-${key}-hint`} className="mt-1 text-xs text-muted">{hint}</p>
    </div>
  );

  return (
    <div className="card max-w-xl p-4" data-testid="station-form">
      <h3 className="text-sm font-semibold text-bone">{station ? `Change ${station.name}` : 'Add a station'}</h3>
      <form className="mt-3 flex flex-col gap-4" onSubmit={(e) => void save(e)}>
        <div>
          {field('url', 'Stream address', /^http:/i.test(url.trim()) ? 'Many browsers do not play http:// here. Try https://, and press PLAY.' : 'The address of the sound itself, not of a web page.', url, (v) => { test.stop(); setUrl(v); }, { inputMode: 'url', maxLength: 600, required: true, placeholder: 'https://', autoFocus: true })}
          <div className="mt-2"><TestButton test={test} url={secret ? '' : url.trim()} name="this address" /></div>
          <TestLine test={test} url={url.trim()} />
        </div>
        <ShowPicker pick={pick} onPick={(p) => { setPick(p); setError(null); }} />
        {field('name', 'Name', pick ? `Empty: "${stationNameOf(pick.title)}".` : 'What the card says.', name, setName, { maxLength: 100, autoCapitalize: 'words' })}
        {field('image', 'Picture address', pick ? 'Empty: the picture of the show.' : 'Empty: a plain letter.', image, setImage, { inputMode: 'url', maxLength: 600, placeholder: 'https://' })}
        <label className="flex min-h-11 cursor-pointer items-center gap-2 self-start text-sm sm:min-h-6">
          <input type="checkbox" className="h-4 w-4 accent-bolt" checked={pinned} onChange={(e) => setPinned(e.target.checked)} />
          Pin to the top, for every visitor
        </label>
        {(secret || error) && (
          <p className="text-sm text-stop" role="alert">
            {secret ? 'That is a secret key. Take it out. Nothing was sent.' : error}
          </p>
        )}
        <div className="flex gap-2">
          <button type="submit" className="btn-bolt btn-compact" disabled={wait || secret}>{busy ? 'SAVING…' : 'SAVE'}</button>
          <button type="button" className="btn-ghost btn-compact" disabled={busy} onClick={onCancel}>CANCEL</button>
        </div>
      </form>
    </div>
  );
}

/** The show a boost on this station goes to. A search of Podcast Index; the feed names the payee. */
function ShowPicker({ pick, onPick }: { pick: Pick | null; onPick: (p: Pick | null) => void }) {
  const id = useId();
  const [q, setQ] = useState('');
  const [found, setFound] = useState<Pick[] | 'asking' | 'failed' | null>(null);
  const asked = useRef(0);
  const secret = textHoldsSecret(q);
  // A pick or NO SHOW takes its own button away: the keyboard goes to what replaced it.
  const [moved, setMoved] = useState(false);
  const choose = (p: Pick | null) => { setMoved(true); onPick(p); };

  async function find() {
    if (!q.trim() || secret) return;
    const turn = ++asked.current;
    setFound('asking');
    let next: Pick[] | 'failed' = 'failed';
    try {
      const r = await fetch(`/api/search?q=${encodeURIComponent(q.trim())}`);
      const j = r.ok ? ((await r.json()) as { feeds?: Podcast[] }) : null;
      if (Array.isArray(j?.feeds)) {
        next = j.feeds.filter((f) => f.id > 0 && !isPlaylistMedium(f) && f.medium !== 'publisher').slice(0, 8)
          .map((f) => ({ id: f.id, title: f.title, author: f.author, pays: carriesV4V(f) }));
      }
    } catch { /* said below */ }
    if (turn === asked.current) setFound(next);
  }

  if (pick) {
    return (
      <div data-testid="station-show">
        <p className="text-sm">Show</p>
        <p className="mt-1 break-words text-sm text-bone/80">{pick.title}</p>
        <p className="text-xs text-muted">{pick.pays === false ? 'Podcast Index lists no value block for it, so BOOST will probably be closed.' : 'BOOST pays who its feed names, if anyone.'}</p>
        <button type="button" className="btn-mini mt-2 min-h-9" autoFocus={moved} onClick={() => choose(null)}>NO SHOW</button>
      </div>
    );
  }
  return (
    <div data-testid="station-show">
      <label htmlFor={`${id}-q`} className="block text-sm">Show</label>
      <div className="mt-1 flex gap-2">
        <input
          id={`${id}-q`}
          type="text"
          enterKeyHint="search"
          className="input min-w-0 flex-1"
          autoComplete="off"
          placeholder="find a show by name"
          data-field="show"
          autoFocus={moved}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void find(); } }}
        />
        <button type="button" className="btn-ghost btn-compact" disabled={!q.trim() || secret || found === 'asking'} onClick={() => void find()}>FIND</button>
      </div>
      <p className="mt-1 text-xs text-muted">Leave it empty for a station with no show. It then has no BOOST.</p>
      <div role="status" className="text-sm">
        {secret ? <p className="mt-2 text-stop">That is a secret key. Take it out. Nothing was sent.</p>
          : found === 'asking' ? <p className="mt-2 text-muted">Searching…</p>
          : found === 'failed' ? <p className="mt-2 text-stop">The search did not answer. Try again.</p>
          : found?.length === 0 ? <p className="mt-2 text-muted">No show was found.</p>
          : found ? <p className="mt-2 text-muted">{found.length === 1 ? '1 show' : `${found.length} shows`}. Pick one.</p> : null}
      </div>
      {Array.isArray(found) && found.length > 0 && (
        <ul className="mt-2 divide-y divide-line border-y border-line">
          {found.map((f) => (
            <li key={f.id}>
              <button type="button" className="min-h-11 w-full break-words py-2 text-left text-sm hover:bg-bone/5 md:min-h-9" onClick={() => { setFound(null); setQ(''); choose(f); }}>{f.title}{f.author && <span className="text-muted"> · {f.author}</span>}</button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ─── The test sound ──────────────────────────────────────────────────────────

type TestState = 'idle' | 'connecting' | 'playing' | 'failed';
interface StreamTest {
  url: string | null;
  state: TestState;
  why: string;
  play: (url: string) => void;
  stop: () => void;
}

/**
 * Plays one address in this browser, one at a time, on an audio element of its own: the
 * site's player keeps its item and its place. It is this browser's answer, as a visitor's
 * browser would give it; the server never asks a stream anything.
 */
function useStreamTest(): StreamTest {
  const [now, setNow] = useState<{ url: string | null; state: TestState; why: string }>({ url: null, state: 'idle', why: '' });
  const end = useRef<(() => void) | null>(null);

  const stop = useCallback(() => {
    end.current?.();
    end.current = null;
    setNow({ url: null, state: 'idle', why: '' });
  }, []);

  const play = useCallback((url: string) => {
    end.current?.();
    const el = document.createElement('audio');
    let hls: { destroy: () => void } | null = null;
    let over = false;
    const finish = () => {
      over = true;
      clearTimeout(timer);
      hls?.destroy();
      el.pause();
      el.removeAttribute('src');
      el.load();
      el.remove();
    };
    const fail = (why: string) => {
      if (over) return;
      finish();
      setNow({ url, state: 'failed', why });
    };
    const timer = setTimeout(() => fail(`No sound came in ${TEST_MS / 1000} seconds.`), TEST_MS);
    end.current = finish;
    setNow({ url, state: 'connecting', why: '' });

    const src = httpUrl(url);
    if (!src) { fail('It is not a web address.'); return; }
    const plain = src.startsWith('http:') && location.protocol === 'https:';
    const noSound = plain
      ? 'It starts with http://, and this site needs https://. Try the address with https://.'
      : 'No sound was found there. Is it the address of a web page?';
    // Time that moves is sound that plays; a `playing` event can come before any.
    el.ontimeupdate = () => {
      if (over || el.currentTime <= 0) return;
      clearTimeout(timer);
      setNow((n) => (n.state === 'connecting' ? { url, state: 'playing', why: '' } : n));
    };
    el.onerror = () => fail(el.error?.code === MediaError.MEDIA_ERR_NETWORK ? 'The connection broke.' : noSound);
    el.onended = () => fail('It ended. A station does not end.');
    el.dataset.stationTest = '';
    document.body.append(el);
    if (useApp.getState().isPlaying) useApp.getState().togglePlay();
    const start = () => el.play().catch((e: unknown) => {
      if (e instanceof DOMException && e.name === 'NotAllowedError') fail('The browser did not allow sound. Press PLAY again.');
      // Any other refusal also raises `error` on the element.
    });
    if (isHlsUrl(src) && !canPlayNativeHlsAudio()) {
      import('hls.js').then(({ default: Hls }) => {
        if (over) return;
        if (!Hls.isSupported()) { fail('This browser does not play HLS.'); return; }
        const h = new Hls();
        hls = h;
        h.on(Hls.Events.ERROR, (_, d) => { if (d.fatal) fail(noSound); });
        h.loadSource(src);
        h.attachMedia(el);
        void start();
      }, () => fail('Could not load the player for this kind of stream.'));
    } else {
      el.src = src;
      void start();
    }
  }, []);

  // The section stays mounted, hidden, while Chad reads another one: no sound without its button.
  const here = usePathname()?.startsWith(adminHref('stations'));
  useEffect(() => { if (!here) stop(); }, [here, stop]);
  useEffect(() => () => end.current?.(), []);

  return { ...now, play, stop };
}

function TestButton({ test, url, name }: { test: StreamTest; url: string; name: string }) {
  const on = !!url && test.url === url && (test.state === 'connecting' || test.state === 'playing');
  return (
    <button type="button" className="btn-mini min-h-9" disabled={!url} aria-label={`${on ? 'Stop' : 'Play'} ${name}`} onClick={() => (on ? test.stop() : test.play(url))}>
      <span aria-hidden>{on ? '■' : '▶'}</span> {on ? 'STOP' : 'PLAY'}
    </button>
  );
}

function TestLine({ test, url }: { test: StreamTest; url: string }) {
  const mine = !!url && test.url === url;
  return (
    <p className={`text-sm ${mine ? 'mt-2' : ''} ${mine && test.state === 'failed' ? 'text-stop' : 'text-muted'}`} role="status" data-testid="stream-test">
      {mine && (test.state === 'connecting' ? 'Connecting…' : test.state === 'playing' ? 'It plays.' : test.state === 'failed' ? `This address does not play. ${test.why}` : null)}
    </p>
  );
}
