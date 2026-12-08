'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useApp } from '@/lib/store';
import { NoSignerError, SignTimeoutError, signedFetch } from '@/lib/community/client';
import type { DemuAdminList, DemuHideKind } from '@/lib/demu-admin';

const PATH = '/api/demu/admin';

/** What `/api/demu/admin` answers, GET and POST alike. */
interface Answer extends DemuAdminList {
  code: { albums: { title: string; reason: string }[]; authors: string[] };
  /** A database is set: an X can be saved. */
  store: boolean;
}

type Load =
  | { s: 'loading' }
  | { s: 'forbidden' }
  | { s: 'error'; why: string }
  | { s: 'ok'; list: Answer };

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function readAnswer(j: unknown): Answer | null {
  const a = j as Partial<Answer> & { answered?: unknown } | null;
  if (!a || a.answered !== true || !Array.isArray(a.groups) || !Array.isArray(a.orphans) || !a.code) return null;
  return a as Answer;
}

function signError(e: unknown, fallback: string): string {
  return e instanceof SignTimeoutError ? 'The signer did not answer.'
    : e instanceof NoSignerError ? 'No signer is connected.'
    : fallback;
}

/** The red X box. `checked` = hidden from /demu. A box only draws an X the server saved. */
function XBox({ checked, label, disabled, busy, locked, onToggle }: {
  checked: boolean;
  label: string;
  disabled?: boolean;
  busy?: boolean;
  locked?: boolean;
  onToggle?: () => void;
}) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-label={label}
      aria-busy={busy || undefined}
      // The name stays the same in both states (aria-checked carries the state);
      // the hover text says the state and what a click does.
      title={locked ? 'Always hidden (code)' : checked ? 'Hidden from /demu. Click to show it.' : 'Shown on /demu. Click to hide it.'}
      disabled={disabled || locked}
      onClick={onToggle}
      data-testid="demu-x"
      className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded border-2 bg-ink ${
        checked ? 'border-stop' : 'border-muted'
      } ${locked ? 'cursor-not-allowed opacity-60' : 'disabled:opacity-50'} ${busy ? 'animate-pulse' : ''}`}
    >
      {checked && (
        <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" className="text-stop">
          <path d="M3 3l10 10M13 3L3 13" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
        </svg>
      )}
    </button>
  );
}

/**
 * /admin, second section: every generator tag on the /demu albums, grouped, each
 * album under its tag, with Chad's red X's (Chad, 2026-12-01: "list all the
 * generators that you find and then I click a box, puts a red X in the box to
 * hide"). Default is SHOW: nothing X'd leaves /demu. A tag X hides every album in
 * its group; an album X hides one album. Each click is one signed request that
 * saves at once, and the page then draws the list the server read back, so an X
 * that did not save is never drawn. The logic is in lib/demu-admin.ts.
 *
 * It is the DeMu tab of /admin (components/admin-page.tsx), which mounts it at
 * the tab's first opening, for a signed-in account only (Chad, 2026-12-01: "If
 * we're doing tabs, then just have it auto load"). So the list loads at once:
 * one signature per visit, and none on a return to the tab, because the tab
 * keeps it mounted.
 */
export function AdminDemuGenerators() {
  const identity = useApp((s) => s.identity);
  const pubkey = identity?.pubkey ?? null;
  // The list belongs to ONE account: another pubkey loads again.
  const [loaded, setLoaded] = useState<{ pubkey: string; load: Load } | null>(null);
  // The one X being saved (`kind:key`); every box waits while it is out.
  const [saving, setSaving] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  // The account whose first read went out. A ref, so the dev build's second
  // effect run (React StrictMode) does not sign a second time.
  const started = useRef<string | null>(null);

  const show = useCallback(async (pk: string) => {
    setLoaded({ pubkey: pk, load: { s: 'loading' } });
    setSaveError(null);
    let next: Load;
    try {
      const r = await signedFetch(PATH, 'GET');
      if (r.status === 403) next = { s: 'forbidden' };
      else if (!r.ok) next = { s: 'error', why: 'Could not load the DeMu list.' };
      else {
        const list = readAnswer(await r.json());
        next = list ? { s: 'ok', list } : { s: 'error', why: 'The DeMu list is not loaded yet.' };
      }
    } catch (e) {
      next = { s: 'error', why: signError(e, 'Could not load the DeMu list.') };
    }
    setLoaded({ pubkey: pk, load: next });
  }, []);

  useEffect(() => {
    if (!pubkey || started.current === pubkey) return;
    started.current = pubkey;
    void show(pubkey);
  }, [pubkey, show]);

  if (!pubkey) return null;
  const load: Load = loaded && loaded.pubkey === pubkey ? loaded.load : { s: 'loading' };

  async function toggle(pk: string, kind: DemuHideKind, key: string, hidden: boolean) {
    setSaving(`${kind}:${key}`);
    setSaveError(null);
    try {
      const r = await signedFetch(PATH, 'POST', { kind, key, hidden });
      const j: unknown = r.ok ? await r.json() : null;
      const list = readAnswer(j);
      if (list) setLoaded({ pubkey: pk, load: { s: 'ok', list } });
      else if (r.status === 403) setLoaded({ pubkey: pk, load: { s: 'forbidden' } });
      else if (r.status === 404) setSaveError('That is not on the DeMu list now. Press LOAD AGAIN.');
      else if (r.status === 503) setSaveError('No database is set up here, so the X was not saved.');
      // The server says whether it saved: an X goes on only after the roster answers.
      else if (r.ok) {
        setSaveError((j as { saved?: unknown } | null)?.saved === true
          ? 'Saved, but the DeMu list is not loaded yet. Press LOAD AGAIN.'
          : 'The DeMu list is not loaded yet, so the X was not saved. Press LOAD AGAIN.');
      }
      else setSaveError('Could not save the X. Nothing changed.');
    } catch (e) {
      setSaveError(signError(e, 'Could not save the X. Nothing changed.'));
    } finally {
      setSaving(null);
    }
  }

  return (
    <section aria-labelledby="admin-demu-head" data-testid="admin-demu">
      {/* The tab names the section; the heading stays for a screen reader's list of headings. */}
      <h2 id="admin-demu-head" className="sr-only">DeMu list</h2>
      <p className="max-w-xl text-sm leading-relaxed text-bone/80">
        Every generator tag on the /demu albums, most albums first. A red X hides from /demu:
        on a tag, every album with that tag, new versions too; on an album, that album. A box
        with no X shows. Each click saves at once, and your signer asks each time.
        /demu follows within about an hour.
      </p>
      <p className="mt-2 max-w-xl text-sm leading-relaxed text-muted">
        Always removed by code, so not listed here: Fountain, Wavlake, Podhome and Epoch Radio
        feeds, feeds with no value block, and older copies of an album.
      </p>

      {load.s === 'loading' && <p className="mt-3 text-sm text-muted" role="status">Loading…</p>}
      {load.s === 'forbidden' && <p className="mt-3 text-sm text-bone/80" role="status">This account is not an admin.</p>}
      {load.s === 'error' && (
        <>
          <p className="mt-3 text-sm text-bone/80" role="alert">{load.why}</p>
          <button type="button" className="btn-ghost btn-compact mt-4" onClick={() => void show(pubkey)}>TRY AGAIN</button>
        </>
      )}
      {load.s === 'ok' && (
        <DemuList
          list={load.list}
          saving={saving}
          saveError={saveError}
          onToggle={(kind, key, hidden) => void toggle(pubkey, kind, key, hidden)}
          onReload={() => void show(pubkey)}
        />
      )}
    </section>
  );
}

function DemuList({ list, saving, saveError, onToggle, onReload }: {
  list: Answer;
  saving: string | null;
  saveError: string | null;
  onToggle: (kind: DemuHideKind, key: string, hidden: boolean) => void;
  onReload: () => void;
}) {
  const busy = (kind: DemuHideKind, key: string) => saving === `${kind}:${key}`;
  const off = saving !== null || !list.store;
  return (
    <>
      <p className="mt-3 text-sm text-muted" role="status" data-testid="admin-demu-count">
        {plural(list.shown + list.hidden, 'album', 'albums')}: {list.shown} on /demu, {list.hidden} hidden by an X.
        {' '}{plural(list.groups.length, 'tag', 'tags')}.
      </p>
      {!list.store && (
        <p className="mt-2 text-sm text-bone/80" role="status">No database is set up here, so an X cannot be saved.</p>
      )}
      {saveError && (
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <p className="text-sm text-bone/80" role="alert">{saveError}</p>
          <button type="button" className="btn-ghost btn-compact" onClick={onReload}>LOAD AGAIN</button>
        </div>
      )}
      <ul className="mt-3 flex flex-col gap-1">
        {list.groups.map((g) => {
          const n = g.albums.length;
          const name = g.label || '(no generator tag)';
          return (
            <li key={g.key || '(blank)'} className="flex items-start gap-2" data-testid="admin-demu-group">
              {g.key ? (
                <XBox
                  checked={g.hidden}
                  label={`Hidden from /demu: the ${plural(n, 'album', 'albums')} with the tag ${name}`}
                  busy={busy('tag', g.key)}
                  disabled={off}
                  onToggle={() => onToggle('tag', g.key, !g.hidden)}
                />
              ) : (
                <span className="h-7 w-7 shrink-0" aria-hidden="true" title="No tag: no box" />
              )}
              <details className="min-w-0 flex-1">
                <summary className="min-h-[28px] cursor-pointer py-1 text-sm hover:text-bone">
                  <code className="break-words">{name}</code>
                  <span className="text-muted">
                    {' '}— {plural(n, 'album', 'albums')}{g.hidden ? <span className="text-stop">, hidden</span> : null}
                  </span>
                </summary>
                {g.texts.length > 1 && (
                  <p className="mt-1 break-words text-xs text-muted">
                    Texts: {g.texts.map((t) => `${t.text || '(none)'} (${t.count})`).join('; ')}
                  </p>
                )}
                <ul className="mb-2 mt-1 flex flex-col gap-1 text-sm">
                  {g.albums.map((a) => (
                    <li key={a.id} className="flex items-start gap-2">
                      <XBox
                        checked={a.hidden}
                        label={`Hidden from /demu: the album ${a.title || `Feed ${a.id}`}`}
                        busy={busy('album', a.key)}
                        disabled={off}
                        onToggle={() => onToggle('album', a.key, !a.hidden)}
                      />
                      <span className="min-w-0 break-words py-0.5">
                        <a
                          href={`https://podcastindex.org/podcast/${a.id}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-block underline decoration-muted underline-offset-2 hover:text-bone"
                        >
                          {a.title || `Feed ${a.id}`}
                        </a>
                        {a.author && <span className="text-muted"> · {a.author}</span>}
                        {g.texts.length > 1 && a.text && <span className="text-muted"> · {a.text}</span>}
                        {!a.hidden && g.hidden && <span className="text-muted"> · hidden by its tag</span>}
                      </span>
                    </li>
                  ))}
                </ul>
              </details>
            </li>
          );
        })}
        {list.orphans.length > 0 && (
          <li className="flex items-start gap-2" data-testid="admin-demu-orphans">
            <span className="h-7 w-7 shrink-0" aria-hidden="true" />
            <details className="min-w-0 flex-1">
              <summary className="min-h-[28px] cursor-pointer py-1 text-sm hover:text-bone">
                Saved X&apos;s that match nothing on the list now
                <span className="text-muted"> — {list.orphans.length}</span>
              </summary>
              <ul className="mb-2 mt-1 flex flex-col gap-1 text-sm">
                {list.orphans.map((o) => (
                  <li key={`${o.kind}:${o.key}`} className="flex items-start gap-2">
                    <XBox
                      checked
                      label={`Hidden from /demu: the ${o.kind} ${o.label || o.key} (not on the list now)`}
                      busy={busy(o.kind, o.key)}
                      disabled={off}
                      onToggle={() => onToggle(o.kind, o.key, false)}
                    />
                    <span className="min-w-0 break-words py-0.5">
                      {o.label || o.key}<span className="text-muted"> · {o.kind}</span>
                    </span>
                  </li>
                ))}
              </ul>
            </details>
          </li>
        )}
        <li className="flex items-start gap-2" data-testid="admin-demu-code">
          <span className="h-7 w-7 shrink-0" aria-hidden="true" />
          <details className="min-w-0 flex-1">
            <summary className="min-h-[28px] cursor-pointer py-1 text-sm hover:text-bone">
              Hidden by code (<code>lib/demu-hide-list.ts</code>)
              <span className="text-muted"> — {plural(list.code.albums.length + list.code.authors.length, 'line', 'lines')}</span>
            </summary>
            <ul className="mb-2 mt-1 flex flex-col gap-1 text-sm">
              {list.code.albums.map((c, i) => (
                <li key={`a:${i}`} className="flex items-start gap-2">
                  <XBox checked locked label={`Hidden from /demu by code: the album ${c.title}`} />
                  <span className="min-w-0 break-words py-0.5">
                    {c.title}<span className="text-muted"> · {c.reason} · always hidden (code)</span>
                  </span>
                </li>
              ))}
              {list.code.authors.map((name) => (
                <li key={`p:${name}`} className="flex items-start gap-2">
                  <XBox checked locked label={`Hidden from /demu by code: every album by ${name}`} />
                  <span className="min-w-0 break-words py-0.5">
                    Every album by {name}<span className="text-muted"> · always hidden (code)</span>
                  </span>
                </li>
              ))}
            </ul>
          </details>
        </li>
      </ul>
    </>
  );
}
