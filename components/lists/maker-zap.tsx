'use client';

// The ⚡ ZAP tile's state and the dialog it opens. Loaded only for a playlist
// this site hosts: `playlist-zap.tsx` decides that (`playlistMaker`, the payee
// guard) and defers this module. docs/money-boosts.md, "A playlist maker's ZAP".

import { useEffect, useState } from 'react';
import dynamic from 'next/dynamic';
import type { FeedNpub, Podcast } from '@/lib/types';
import { useApp } from '@/lib/store';
import { receiptRefUrls } from '@/lib/nostr';
import { noteBrandFor } from '@/lib/brand';
import { COMMUNITY_FEED_ORIGIN } from '@/lib/curated-playlists';
import { useGuestKey } from '@/lib/community/use-guest-key';
import { storage } from '@/lib/storage';
import { BoltIcon } from '../icons';
import { OwnZapInfo } from './own-zap-info';
import { ZapTilePending } from './zap-tile-pending';
// The maker's kind:0 read, shared with the clip page's ZAP (one copy).
import { hintOf, readMaker, type MakerHint, type MakerRead } from './maker-read';

// DEFERRED, as `<BoostModal>` is in episode-list.tsx: most readers never open
// it, and it pulls in the payment rails.
const ZapDialog = dynamic(() => import('../zap-dialog').then((m) => m.ZapDialog), { ssr: false });

export function MakerZap({ podcast, maker }: { podcast: Podcast; maker: FeedNpub }) {
  const identity = useApp((s) => s.identity);
  const setSignInOpen = useApp((s) => s.setSignInOpen);
  const guest = useGuestKey();
  // Keyed by pubkey, so a read for the previous playlist never paints this one.
  const [read, setRead] = useState<{ pubkey: string; r: MakerRead } | null>(null);
  // The hint, keyed by pubkey like the read. Seeded from the device's cache.
  const [hint, setHint] = useState<{ pubkey: string; h: MakerHint } | null>(() => {
    const h = hintOf(storage.profile.get(maker.pubkey));
    return h ? { pubkey: maker.pubkey, h } : null;
  });
  // WHO pressed, not "open": with another account signed in since, neither dialog stays up,
  // so the maker's info box can never turn into a payable one without a press.
  const [openFor, setOpenFor] = useState<string | null>(null);
  const [rereading, setRereading] = useState(false);

  useEffect(() => {
    let live = true;
    const cached = hintOf(storage.profile.get(maker.pubkey));
    setHint(cached ? { pubkey: maker.pubkey, h: cached } : null);
    // The hint stored with the playlist on PUBLISH or SAVE (`maker_ln`), for a
    // first visit, before any relay answers. Only for the SAME owner the feed
    // names, and only "zappable": the payee is still the settled read's.
    const guid = podcast.podcastGuid;
    if (guid) {
      void fetch(`/api/community-playlists/maker-hint?guid=${encodeURIComponent(guid)}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((b: { owner?: unknown; zappable?: unknown } | null) => {
          if (!live || !b || b.owner !== maker.pubkey || b.zappable !== true) return;
          setHint((prev) => (prev?.pubkey === maker.pubkey && prev.h.zappable ? prev : { pubkey: maker.pubkey, h: { zappable: true } }));
        })
        .catch(() => { /* a hint only */ });
    }
    void readMaker(maker.pubkey, (h) => {
      // A cached "zappable" is not taken back by a first answer: the settled
      // read decides that. Only a hint that lights the tile is kept early.
      if (live && h.zappable) setHint({ pubkey: maker.pubkey, h });
    }).then((r) => { if (live) setRead({ pubkey: maker.pubkey, r }); });
    return () => { live = false; };
  }, [maker.pubkey, podcast.podcastGuid]);

  const cur: MakerRead = read?.pubkey === maker.pubkey ? read.r : { state: 'reading' };

  // The maker is the viewer. By their ACCOUNT (`own`): the tile shows by the rule
  // below, and a press opens `<OwnZapInfo>` (Chad, 2026-12-20), which names the address
  // that was read and cannot pay. By the guest key THIS browser holds: no tile, as a guest key has no
  // profile and so no address. `undefined` is the guest key still being read, so the
  // tile waits rather than flashing on the guest's own page.
  const own = identity?.pubkey === maker.pubkey;
  const self = own || (guest != null && guest.pubkey === maker.pubkey);
  const curHint = hint?.pubkey === maker.pubkey ? hint.h : null;
  // Lit by the settled read, or EARLY by a hint while that read is still out.
  // A hint never outlives the read: once it lands, its answer alone decides.
  const lit = cur.state === 'found' || cur.state === 'unread' || (cur.state === 'reading' && !!curHint?.zappable);
  // Only the maker is told "nobody can zap this": for a reader the tile goes away.
  const off = own && cur.state === 'none';
  const showTile = own ? lit || off : !self && guest !== undefined && lit;
  // The payee is named ONLY by the settled read. A hint can be stale (a cache
  // up to seven days old, a first answer that is not the newest), so until the
  // read lands the dialog says so and offers no Send.
  const payeePending = cur.state === 'reading';
  // Until the reads answer, the tile's place is held (`<ZapTilePending>`), so
  // the row does not reflow from three tiles to four under the reader's thumb.
  const pending = (own || !self) && !showTile && ((!own && guest === undefined) || cur.state === 'reading');

  async function onPress() {
    // A zap request is signed by the viewer's key. Signed out there is none, so
    // the press opens the sign-in sheet (no anonymous zap).
    if (!identity) { setSignInOpen(true); return; }
    if (cur.state === 'unread') {
      // The page-load read was degraded. Ask again now; the dialog then says
      // what the second read found, which may still be "could not read".
      setRereading(true);
      const r = await readMaker(maker.pubkey);
      setRead({ pubkey: maker.pubkey, r });
      setRereading(false);
    }
    setOpenFor(identity.pubkey);
  }

  const makerName = (cur.state === 'found' || cur.state === 'none' ? cur.name : undefined)
    || (cur.state === 'reading' ? curHint?.name : undefined)
    || podcast.author?.trim()
    || undefined;
  const lud16 = cur.state === 'found' ? cur.lud16 : undefined;
  const lud06 = cur.state === 'found' ? cur.lud06 : undefined;
  const subtitle = `For the playlist “${podcast.title}”${lud16 ? `, to ${lud16}` : ''}.`;
  const noAddressText = cur.state === 'none'
    ? "This playlist's maker has no Lightning address on their Nostr profile, so they can't receive zaps."
    : "Could not read the maker's Nostr profile: the relays did not answer. Close this and try again.";

  return (
    <>
      {pending && <ZapTilePending />}
      {showTile && (
        <button
          type="button"
          onClick={() => { void onPress(); }}
          disabled={rereading}
          className="tile disabled:opacity-50"
          title={off ? 'Nobody can zap this playlist: see why' : own ? 'Where zaps for your playlist go' : identity ? 'Zap the maker of this playlist (NIP-57)' : 'Sign in to zap the maker of this playlist'}
          // The visible word comes first in the name (WCAG 2.5.3).
          aria-label={off ? 'ZAP OFF: see why' : own ? 'ZAP: see where zaps for your playlist go' : 'Zap the maker of this playlist'}
          data-playlist-zap={off ? 'off' : own ? 'own' : ''}
        >
          <BoltIcon className={off ? 'text-muted' : 'text-bolt'} />
          {rereading ? '…' : off ? 'ZAP OFF' : 'ZAP'}
        </button>
      )}
      {own && openFor === maker.pubkey && (
        <OwnZapInfo read={cur} playlistTitle={podcast.title} onClose={() => setOpenFor(null)} />
      )}
      {/* `!self` here too, beside the tile's own gate: nobody pays themselves. */}
      {!self && identity && openFor === identity.pubkey && (
        <ZapDialog
          recipient={{ pubkey: maker.pubkey, npub: maker.npub, name: makerName, lud16, lud06 }}
          identity={identity}
          onClose={() => setOpenFor(null)}
          // The receipt names the playlist: the recipient's server mirrors the
          // NIP-73 pairs onto it, and that is the only place it says what for.
          // The hint is the one a boost's summary receipt signs for a song from
          // this playlist (`receiptRefUrls`): `?podcast=<guid>`, on the Buddy
          // origin from either deploy (`noteBrandFor`), because a receipt is
          // never edited and must not carry beta's or a dev server's address.
          refs={{
            podcastGuid: podcast.podcastGuid,
            podcastUrl: receiptRefUrls(noteBrandFor(true, COMMUNITY_FEED_ORIGIN), podcast.podcastGuid).podcastUrl,
          }}
          subtitle={subtitle}
          noAddressText={noAddressText}
          payeePending={payeePending}
          commentPlaceholder="great playlist"
        />
      )}
    </>
  );
}
