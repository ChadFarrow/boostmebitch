'use client';

// /demu/about — how the DeMu list is made, in words that shine a light on the
// artists who host their own music (Chad, 2026-12-02: "without it sounding like
// we're just banning people"), and the breakdown he asked for: how many feeds,
// from how many sites, made with which tools, hosted where. The numbers come
// from the same `/api/demu` answer the list uses and are counted here by
// `demuBreakdown` (lib/demu.ts, pinned by `check:demu`). No artist, host or
// platform is named as removed: this page says what IS here.

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { BRAND } from '@/lib/brand';
import { DEMU_HOST_ICONS, DEMU_HOUSE_APPS, DEMU_LIGHT_BADGE_APPS, demuBreakdown } from '@/lib/demu';
import type { DemuAlbum, DemuApp } from '@/lib/demu';
import { EmuIcon } from './icons';

type Load = { status: 'loading' } | { status: 'failed' } | { status: 'loaded'; albums: DemuAlbum[] };

/** Where each tool lives on the web (every one answered 200 on 2026-12-02). */
const TOOL_LINKS: Partial<Record<DemuApp, string>> = {
  msp: 'https://musicsideproject.com',
  // The classic tool's own site, studio.musicsideproject.com, has no DNS record any
  // more (2026-12-07); its code is public, MIT, and answered 200 that day.
  mspclassic: 'https://github.com/thebells1111/msp-studio',
  sovereign: 'https://sovereignfeeds.com',
  sunami: 'https://sunami.app',
  musicindex: 'https://github.com/InTheMorning/musicindex-studio',
  demutemplate: 'https://github.com/de-mu/demu-feed-template',
  castopod: 'https://castopod.org',
  powerpress: 'https://wordpress.org/plugins/powerpress/',
  indiesats: 'https://indiesats.com',
  peertube: 'https://joinpeertube.org',
};

/** Where the Podcast Index lives (200 on 2026-12-02). Chad: "can the word Podcast Index be a link to it?" */
const PODCAST_INDEX_URL = 'https://podcastindex.org';

function PodcastIndexLink() {
  return (
    <a href={PODCAST_INDEX_URL} target="_blank" rel="noopener noreferrer" className="underline decoration-bone/30 underline-offset-2 hover:decoration-bolt">
      Podcast Index
    </a>
  );
}

/** A link on its own line: 24 px tall to tap (docs/ui.md), in the 20 px line it had. */
const OWN_LINE_LINK = 'inline-flex items-center align-top min-h-6 -my-0.5';

/** Sites shown before "show all": the rest are one press away. */
const SITES_SHOWN = 12;

/** A host that fits a phone: a long one keeps its start and its end. */
function shortHost(host: string): string {
  if (host.endsWith('.nsite.run')) {
    const name = host.slice(0, -'.nsite.run'.length);
    return name.length > 18 ? `${name.slice(0, 10)}…${name.slice(-4)}.nsite.run` : host;
  }
  return host.length > 34 ? `${host.slice(0, 16)}…${host.slice(-14)}` : host;
}

const n = (v: number) => v.toLocaleString('en-US');
const feedsLabel = (v: number) => `${n(v)} feed${v === 1 ? '' : 's'}`;

function Picture({ src, house, light }: { src?: string; house?: boolean; light?: boolean }) {
  return (
    <span aria-hidden="true" className={`w-5 h-5 rounded-full overflow-hidden border border-ink flex items-center justify-center shrink-0 ${light ? 'bg-bone' : 'bg-ink'}`}>
      {src ? (
        // A 96 px file from /public, drawn at 20 px, as the badge on a cover is.
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} alt="" width={20} height={20} className="w-full h-full object-cover" />
      ) : house ? (
        <EmuIcon className="w-3.5 h-3.5 text-bolt" />
      ) : null}
    </span>
  );
}

export function DemuAboutPage() {
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [allSites, setAllSites] = useState(false);

  const fetchList = useCallback(async () => {
    setLoad({ status: 'loading' });
    try {
      const r = await fetch('/api/demu');
      const data = r.ok ? await r.json() : null;
      // As on /demu: an answer that read nothing is "could not load", never "0 feeds".
      if (data?.answered === true && Array.isArray(data.albums) && data.albums.length > 0) {
        setLoad({ status: 'loaded', albums: data.albums as DemuAlbum[] });
      } else {
        setLoad({ status: 'failed' });
      }
    } catch {
      setLoad({ status: 'failed' });
    }
  }, []);
  useEffect(() => { void fetchList(); }, [fetchList]);

  const b = useMemo(() => (load.status === 'loaded' ? demuBreakdown(load.albums) : null), [load]);
  const hosts = b ? (allSites ? b.hosts : b.hosts.slice(0, SITES_SHOWN)) : [];

  // A readable column (768 px: about 90 characters of this mono text a line), centered in
  // the page's content width (Chad, 2026-12-02: "can this text be wider to fit the page?",
  // then "or more centered"). Full width ran lines to 149 characters, over the bright art
  // on the right; a phone is narrower than the column, so it is unchanged.
  return (
    <article data-demu-about-article className="max-w-3xl mx-auto pb-16">
      <p className="text-sm">
        <Link href="/demu" className={`${OWN_LINE_LINK} text-muted hover:text-bone`}>← DeMu</Link>
      </p>
      <h1 data-demu-about-title className="headline text-3xl sm:text-4xl mt-3">How this list is made</h1>

      <p className="mt-4 text-lg leading-snug text-bone">DeMu, short for Decentralized Music, is made and hosted by the artists themselves.</p>
      <p className="mt-3 text-sm leading-relaxed text-bone/80">
        These feeds have no label and no big platform in between. The artist has their own website, their own feed and
        their own wallet. When you stream sats or send a boost, it is paid to the people the artist names in their own
        feed.
      </p>

      <div data-demu-about-total className="mt-5 border border-bolt/40 px-4 py-3">
        {b ? (
          <>
            <div className="text-bolt text-xl font-semibold">{n(b.feeds)} feeds from {n(b.sites)} sites</div>
            <div className="text-xs text-muted mt-1">A feed can be one single or a whole album.</div>
          </>
        ) : load.status === 'failed' ? (
          <div className="text-sm flex flex-wrap items-center gap-3">
            <span className="text-muted">Could not load the numbers.</span>
            <button type="button" onClick={() => void fetchList()} className="btn-ghost btn-compact">try again</button>
          </div>
        ) : (
          <div className="text-[11px] uppercase tracking-widest text-muted">counting…</div>
        )}
      </div>

      <h2 className="mt-8 font-mono text-[11px] font-semibold uppercase tracking-[0.18em] text-bolt">What puts a feed on this list</h2>
      <ul className="mt-2 list-disc pl-5 space-y-1.5 text-sm leading-relaxed text-bone/80">
        <li>It is a music feed in the <PodcastIndexLink />, the open directory of podcasts and music.</li>
        <li>The artist runs the feed: on their own site or server, made with a tool, or written by hand.</li>
        <li>The feed has a value block, so listeners can pay the people who made the music.</li>
      </ul>

      <h2 className="mt-8 font-mono text-[11px] font-semibold uppercase tracking-[0.18em] text-bolt">Made with</h2>
      <p className="mt-2 text-sm leading-relaxed text-bone/80">
        Artists use one of the tools listed below, or their own version. This is what the feeds on this list say they were made with.
      </p>
      {/* "Listed below" needs something below it, also while there is no list. */}
      {!b ? (
        <p data-demu-about-no-tools className="mt-3 text-sm text-muted">
          {load.status === 'failed' ? 'Could not load the list of tools.' : 'Loading the list of tools…'}
        </p>
      ) : null}
      {b ? (
        <ul data-demu-about-tools className="mt-3 divide-y divide-bone/10 border-y border-bone/10">
          {b.tools.map((t) => {
            const house = DEMU_HOUSE_APPS.includes(t.app);
            const href = TOOL_LINKS[t.app];
            return (
              <li key={t.app} data-demu-tool={t.app} className="flex items-center gap-3 py-2.5 text-sm">
                <Picture src={house ? undefined : `/demu-apps/${t.app}.png`} house={house} light={DEMU_LIGHT_BADGE_APPS.includes(t.app)} />
                <span className="min-w-0 flex-1">
                  {href ? (
                    <a href={href} target="_blank" rel="noopener noreferrer" className={`${OWN_LINE_LINK} underline decoration-bone/30 underline-offset-2 hover:decoration-bolt`}>{t.label}</a>
                  ) : (
                    t.label
                  )}
                </span>
                <span className="text-bone/80 tabular-nums">{feedsLabel(t.feeds)}</span>
              </li>
            );
          })}
        </ul>
      ) : null}

      <h2 className="mt-8 font-mono text-[11px] font-semibold uppercase tracking-[0.18em] text-bolt">Hosted on</h2>
      <p className="mt-2 text-sm leading-relaxed text-bone/80">Where these feeds live, site by site.</p>
      {b ? (
        <>
          <ul data-demu-about-hosts className="mt-3 divide-y divide-bone/10 border-y border-bone/10">
            {hosts.map((h) => {
              const icon = h.icon && DEMU_HOST_ICONS.includes(h.icon) ? h.icon : undefined;
              return (
                <li key={h.host} data-demu-host={h.host} className="flex items-center gap-3 py-2.5 text-sm">
                  <Picture src={icon ? `/demu-hosts/${icon}.png` : undefined} house={!icon} />
                  <span className="min-w-0 flex-1 truncate" title={h.host}>{shortHost(h.host)}</span>
                  <span className="text-bone/80 tabular-nums">{feedsLabel(h.feeds)}</span>
                </li>
              );
            })}
          </ul>
          {b.hosts.length > SITES_SHOWN ? (
            <button type="button" data-demu-about-all onClick={() => setAllSites((v) => !v)} className="btn-ghost btn-compact mt-3">
              {allSites ? 'show fewer sites' : `show all ${n(b.hosts.length)} sites`}
            </button>
          ) : null}
        </>
      ) : null}

      <h2 className="mt-8 font-mono text-[11px] font-semibold uppercase tracking-[0.18em] text-bolt">Where are the other albums?</h2>
      <p className="mt-2 text-sm leading-relaxed text-bone/80">
        Albums on big hosting platforms are on {BRAND.displayName} too. Search finds them, and they play like any other. This
        list is only for artists who host their own music.
      </p>

      <h2 className="mt-8 font-mono text-[11px] font-semibold uppercase tracking-[0.18em] text-bolt">Want your music here?</h2>
      <p className="mt-2 text-sm leading-relaxed text-bone/80">
        Make a feed with a tool like Music Side Project, Sovereign Feeds, Sunami or the DeMu template, or write it by
        hand. Host it on your own site, add a value block, and add the feed to the <PodcastIndexLink />. It lists a new
        feed within minutes, and this list checks it for new feeds every few minutes, so a new feed usually shows up
        within about 20 minutes. A change to a feed that is already on the list, such as a new track, can take up to six
        hours. After a quiet spell, the first visit may still show the older list: open the page again.
      </p>

      <h2 className="mt-8 font-mono text-[11px] font-semibold uppercase tracking-[0.18em] text-bolt">Something looks wrong?</h2>
      <p className="mt-2 text-sm leading-relaxed text-bone/80">
        We look over the list by hand. Tell us with “Report a bug” in the menu at the top right.
      </p>
    </article>
  );
}
