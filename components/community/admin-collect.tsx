'use client';

import { useEffect, useState, type FormEvent } from 'react';
import type { CollectFind } from '@/lib/community/collect';
import { allowedSiteProblem, allowedSiteText, parseAllowedSite, sharedHost, siteExample, type AllowedSite } from '@/lib/community/collect-rules';
import type { CheckedSite } from '@/lib/community/collect-list-rules';
import type { CollectAdmin } from '@/components/admin/use-collect-admin';

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

const SOURCE_NAME: Record<CollectFind['source'], string> = {
  list: 'an app list',
  pointer: 'a Nostr pointer',
  podping: 'a podping',
};

const NEEDS_YOU: ReadonlySet<CollectFind['state']> = new Set(['pending', 'contested']);

function stateText(f: CollectFind): string {
  if (f.state === 'withdrawn') return 'Its maker deleted it. It is off the page. If it comes back, it waits for you, unless its site is allowed';
  if (f.orphan) return 'No source names it now. Hidden by you';
  if (f.state === 'show') return f.decision === 'yes' ? 'Shown: you said yes' : `Shown: on an allowed site (${f.site})`;
  if (f.state === 'pending') {
    if (!f.withdrawn) return 'Waits for you';
    return f.source === 'pointer' ? 'Its maker deleted it, then announced it again: waits for you' : 'Its maker deleted its Nostr pointer: waits for you';
  }
  if (f.state === 'contested') return 'Another feed claims its GUID: SHOW picks this one';
  return 'Hidden by you';
}

/** "3 playlists found: 1 shown, 1 waiting for you, 1 hidden." Rows no source names now are counted apart. */
function countLine(finds: readonly CollectFind[]): string {
  const live = finds.filter((f) => !f.orphan);
  const n = (p: (f: CollectFind) => boolean) => live.filter(p).length;
  const deleted = finds.filter((f) => f.state === 'withdrawn').length;
  const orphans = finds.length - live.length - deleted;
  return `${plural(live.length, 'playlist', 'playlists')} found: ${n((f) => f.state === 'show')} shown, `
    + `${n((f) => NEEDS_YOU.has(f.state))} waiting for you, ${n((f) => f.state === 'declined')} hidden.`
    + (orphans ? ` ${plural(orphans, 'hidden feed', 'hidden feeds')} no source names now.` : '')
    + (deleted ? ` ${plural(deleted, 'playlist', 'playlists')} deleted by ${deleted === 1 ? 'its maker' : 'their makers'}.` : '');
}

/**
 * The found playlists with Chad's word on each (lib/community/collect.ts), and every state
 * of their one read. Drawn by the Found playlists section and by the whole collection
 * under Playlists (<AdminCollection>); both read the shell's one `useCollectAdmin`.
 */
export function FindRows({ collect }: { collect: CollectAdmin }) {
  const { load, saving, saveError, reload, save, start } = collect;
  useEffect(() => start(), [start]);

  if (load.s === 'loading') {
    return <p className="mt-3 text-sm text-muted" role="status">Loading… The first look reads every source and can take up to a minute.</p>;
  }
  if (load.s === 'forbidden') return <p className="mt-3 text-sm text-bone/80" role="status">This account is not an admin.</p>;
  if (load.s === 'error') {
    return (
      <>
        <p className="mt-3 text-sm text-bone/80" role="alert">{load.why}</p>
        <button type="button" className="btn-ghost btn-compact mt-4" onClick={reload}>TRY AGAIN</button>
      </>
    );
  }
  const { list } = load;
  return (
    <>
      {!list.collecting && (
        <p className="mt-3 text-sm text-bone/80" role="status" data-testid="admin-collect-off">
          The search for other apps&apos; playlists is off, so there is nothing new to approve.
        </p>
      )}
      {(list.collecting || list.finds.length > 0) && (
        <p className="mt-3 text-sm text-muted" role="status" data-testid="admin-collect-count">{countLine(list.finds)}</p>
      )}
      {list.degraded && (
        <p className="mt-2 text-sm text-bone/80" role="status">A source did not answer, so this list may be short.</p>
      )}
      {!list.store && (
        <p className="mt-2 text-sm text-bone/80" role="status">No database is set up here, so a choice cannot be saved.</p>
      )}
      {saving !== null && saving !== 'check' && (
        <p className="mt-2 text-sm text-muted" role="status" data-testid="admin-collect-saving">Saving… Your signer may ask first.</p>
      )}
      {saveError && (
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <p className="text-sm text-bone/80" role="alert">{saveError}</p>
          <button type="button" className="btn-ghost btn-compact" onClick={reload}>LOAD AGAIN</button>
        </div>
      )}
      <ul className="mt-3 flex flex-col divide-y divide-line">
        {list.finds.map((f) => {
          const off = saving !== null || !list.store;
          const name = f.title || f.feedUrl;
          return (
            <li key={f.feedUrl} className="flex flex-wrap items-center gap-x-3 gap-y-2 py-2" data-collect-row={f.feedUrl} data-state={f.state}>
              <div className="min-w-0 flex-1 basis-60">
                {/* A find with no title (most podping finds) shows its URL once. */}
                {f.title ? (
                  <>
                    <p className="break-words text-sm">{f.title}</p>
                    <p className="break-all text-xs text-muted">{f.feedUrl}</p>
                  </>
                ) : (
                  <p className="break-all text-sm">{f.feedUrl}</p>
                )}
                <p className="text-xs text-muted">
                  From {SOURCE_NAME[f.source]}{f.source === 'podping' || f.orphan ? '' : ` (${f.sourceApp})`}, found {f.foundAt.slice(0, 10)}.{' '}
                  <span className={NEEDS_YOU.has(f.state) ? 'text-bolt' : f.state === 'declined' ? 'text-stop' : 'text-bone/80'}>
                    {stateText(f)}
                  </span>
                </p>
              </div>
              {/* Nothing to press on a playlist its maker deleted: no source names it now. */}
              {f.state !== 'withdrawn' && <div className="flex shrink-0 gap-2">
                {f.state !== 'show' && (
                  <button type="button" className="btn-ghost btn-compact" disabled={off} aria-busy={saving === f.feedUrl || undefined}
                    aria-label={`Show ${name}`} data-collect-show onClick={() => void save(f.feedUrl, { feedUrl: f.feedUrl, decision: 'yes' })}>SHOW</button>
                )}
                {f.state !== 'declined' && (
                  <button type="button" className="btn-ghost btn-compact" disabled={off} aria-busy={saving === f.feedUrl || undefined}
                    aria-label={`Hide ${name}`} data-collect-hide onClick={() => void save(f.feedUrl, { feedUrl: f.feedUrl, decision: 'no' })}>HIDE</button>
                )}
              </div>}
            </li>
          );
        })}
      </ul>
      {list.collecting && !list.finds.length && <p className="mt-3 text-sm text-muted">Nothing found yet.</p>}
      <button type="button" className="btn-ghost btn-compact mt-4" onClick={reload} disabled={saving !== null}>LOAD AGAIN</button>
    </>
  );
}

/**
 * The sites whose playlists show with no yes (Chad, 2026-12-18). An entry with no path
 * lets in everybody who can publish on that host, so it asks once more, and a host that
 * is known to be shared asks for a path in words.
 */
function AllowedSites({ collect }: { collect: CollectAdmin }) {
  const { load, saving, save } = collect;
  const [text, setText] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  /** An entry with no path that waits for the second press. */
  const [whole, setWhole] = useState<AllowedSite | null>(null);
  if (load.s !== 'ok') return null;
  const { sites, store } = load.list;
  const off = saving !== null || !store;
  const example = whole && siteExample(whole.host);

  async function add(site: AllowedSite) {
    setProblem(null);
    const ok = await save('site', { addSite: allowedSiteText(site), ...(site.path ? {} : { wholeHost: true as const }) });
    if (ok) { setText(''); setWhole(null); }
  }
  function submit(e: FormEvent) {
    e.preventDefault();
    setWhole(null);
    const r = parseAllowedSite(text);
    if ('error' in r) { setProblem(r.error); return; }
    const why = allowedSiteProblem(r.site);
    if (why) { setProblem(why); return; }
    setProblem(null);
    if (!r.site.path) setWhole(r.site);
    else void add(r.site);
  }

  return (
    <section aria-labelledby="admin-sites-head" data-testid="admin-sites" className="mt-8 border-t border-line pt-5">
      <h2 id="admin-sites-head" className="font-display text-lg">Allowed sites</h2>
      <p className="mt-1 max-w-xl text-sm leading-relaxed text-bone/80 [overflow-wrap:anywhere]">
        A playlist from a site on this list shows with no SHOW from you, also when its maker deletes it and announces it again. HIDE still wins. Add a
        path when more than one person publishes on the site. For GitHub, name the repository and
        the branch ({siteExample('raw.githubusercontent.com')}). If that branch goes away, remove
        the entry: a stranger can then publish under the path.
      </p>
      <form onSubmit={submit} className="mt-3 flex max-w-xl flex-wrap items-center gap-2">
        <input
          className="input min-w-0 flex-1 basis-60 text-base" value={text} disabled={off} data-site-input
          onChange={(e) => { setText(e.target.value); setProblem(null); setWhole(null); }}
          aria-label="Site to allow" placeholder="example.com/playlists/" autoCapitalize="none" autoCorrect="off" spellCheck={false} inputMode="url"
        />
        <button type="submit" className="btn-ghost btn-compact" disabled={off || !text.trim()} data-site-add>ALLOW</button>
      </form>
      {problem && <p className="mt-2 max-w-xl text-sm text-bone/80 [overflow-wrap:anywhere]" role="alert" data-testid="admin-site-problem">{problem}</p>}
      {whole && (
        <div className="mt-3 max-w-xl border border-line p-3" role="alert" data-testid="admin-site-whole">
          <p className="text-sm [overflow-wrap:anywhere]">
            {sharedHost(whole.host)
              ? `Anybody can publish on ${whole.host}. With no path, every playlist there shows with no yes from you. ${example ? `Add a path, for example ${example}` : 'A path does not keep strangers out there: press SHOW on each playlist instead.'}`
              : `With no path, every playlist on ${whole.host} shows with no yes from you. Add a path if other people publish there.`}
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button type="button" className="btn-ghost btn-compact" onClick={() => setWhole(null)}>{example ? 'ADD A PATH' : 'CANCEL'}</button>
            <button type="button" className="btn-ghost btn-compact" disabled={off} data-site-whole onClick={() => void add(whole)}>ALLOW ALL OF {whole.host}</button>
          </div>
        </div>
      )}
      {sites.length === 0 ? (
        <p className="mt-3 text-sm text-muted">No site is allowed. Every found playlist waits for your SHOW.</p>
      ) : (
        <ul className="mt-3 max-w-xl divide-y divide-line">
          {sites.map((s) => {
            const name = allowedSiteText(s);
            const why = allowedSiteProblem(s);
            return (
              <li key={name} className="flex items-center justify-between gap-3 py-2" data-site-row={name}>
                <p className="min-w-0 break-all text-sm">
                  {name}
                  {!s.path && <span className="text-xs text-bolt"> the whole site{sharedHost(s.host) ? ', where anybody can publish' : ''}</span>}
                  {why && <span className="block break-normal text-xs text-bolt [overflow-wrap:anywhere]">It lets in nothing. {why}</span>}
                </p>
                <button type="button" className="btn-ghost btn-compact shrink-0" disabled={off} aria-label={`Remove ${name}`} data-site-remove
                  onClick={() => void save(name, { removeSite: name })}>REMOVE</button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

const when = (t: string | number) => new Date(t).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });

/** "69 playlists: 17 to look at, 27 that we have, 6 with no songs, 21 that their makers did not publish." */
function siteCounts(c: NonNullable<CheckedSite['counts']>): string {
  const parts = ([
    [c.kept, 'to look at below'], [c.have, 'that we have'], [c.empty, 'with no songs'], [c.noFeed, 'with no published feed'],
    [c.noAnswer, 'whose feed does not answer'], [c.notPlaylist, 'that are not a playlist feed'], [c.unread, 'not checked yet'],
  ] as const).filter(([n]) => n > 0).map(([n, what]) => `${n} ${what}`);
  return `${plural(c.listed, 'playlist', 'playlists')}${parts.length ? `: ${parts.join(', ')}` : ''}.`;
}

/** The sites whose lists are read, the last read of each, and CHECK NOW. */
function CheckedSites({ collect }: { collect: CollectAdmin }) {
  const { load, saving, save } = collect;
  const checked = load.s === 'ok' ? load.list.checked : [];
  const next = checked.length ? Math.min(...checked.map((s) => s.pressAt)) : 0;
  // The button comes back by itself when the first site may be asked again.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const ms = next - Date.now();
    const t = setTimeout(() => setNow(Date.now()), Math.min(Math.max(ms, 0) + 500, 2_000_000_000));
    return () => clearTimeout(t);
  }, [next]);
  if (load.s !== 'ok' || !checked.length) return null;
  const busy = saving === 'check';
  const wait = next > now;
  return (
    <section aria-labelledby="admin-checked-head" data-testid="admin-checked" className="mt-5 border-t border-line pt-5">
      <h2 id="admin-checked-head" className="font-display text-lg">Sites we look at</h2>
      <ul className="mt-2 max-w-xl divide-y divide-line">
        {checked.map((s) => (
          <li key={s.app} className="py-2 text-sm" data-checked-site={s.app}>
            <p className="font-bold">{s.app}</p>
            <p className="text-bone/80">{s.counts ? siteCounts(s.counts) : 'Not read yet.'}</p>
            <p className="text-xs text-muted">
              {s.okAt ? `Last read ${when(s.okAt)}.` : ''}
              {s.failed ? <span className="text-bolt"> The last try got no list. The next try is after {when(s.pressAt)}.</span> : null}
            </p>
          </li>
        ))}
      </ul>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <button type="button" className="btn-ghost btn-compact" data-check-now disabled={saving !== null || wait || !load.list.store}
          aria-busy={busy || undefined} onClick={() => void save('check', { check: true })}>CHECK NOW</button>
        <p className="text-xs text-muted" role="status">
          {busy ? 'Looking… This can take up to a minute.' : wait ? `You can look again after ${when(next)}.` : 'Looks for new playlists now.'}
        </p>
      </div>
      <p className="mt-2 max-w-xl text-xs text-muted">This page looks by itself once a day, when you open it.</p>
    </section>
  );
}

/** /admin/found: the finds that other apps made, with Chad's word on each, and the allowed sites. */
export function AdminCollect({ collect }: { collect: CollectAdmin }) {
  return (
    <section aria-label="Found playlists" data-testid="admin-collect">
      <p className="max-w-xl text-sm leading-relaxed text-bone/80">
        Playlists that other apps make, found in app lists, Nostr pointers and podpings. Each
        one waits until you press SHOW, unless it is on an allowed site. HIDE always wins. Each
        press saves at once, and your signer asks each time. The public page follows within
        about half an hour. When a maker deletes the Nostr pointer of a playlist you said yes to,
        it leaves by itself within the hour. If it comes back, it waits for a new SHOW, unless its site is allowed.
      </p>
      <CheckedSites collect={collect} />
      <FindRows collect={collect} />
      <AllowedSites collect={collect} />
    </section>
  );
}
