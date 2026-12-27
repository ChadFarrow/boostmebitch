'use client';

import { useEffect, useRef, useState, useSyncExternalStore, type MouseEvent } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { useApp } from '@/lib/store';
import { storage, subscribeBoostShare } from '@/lib/storage';
import { rememberListPlace } from '@/lib/list-place';
import { plainPress, putStep, useArrival } from '@/lib/page-step';
import { SETTINGS_GROUPS, SETTINGS_ORIGIN, groupOfPath, settingsHref, type SettingsGroup } from '@/lib/settings-groups';
import { shortNpub } from '@/lib/nostr';
import { Avatar } from '../avatar';
import { LABEL as FAVORITES_MODE_LABEL, useFavoritesMode } from '../favorites-privacy';
import { FavoritesSettings } from '../favorites-settings';
import { MenuRowFrame, PageRows, RowChevron } from '../menu-row';
import { NostrSettingsScreen, boostPostWords } from '../nostr-auth/nostr-settings';
import { PageBack } from '../page-back';
import { useThemeMode } from '../theme-toggle';
import { useStreamingSummary } from '../streaming-settings';
import { AccountGroup } from './account-group';
import { GeneralGroup } from './general-group';
import { HelpGroup } from './help-group';
import { WalletGroup, useWalletName } from './wallet-group';

/**
 * The settings page (Chad, 2026-12-27, layout A): the top right menu holds what is used often,
 * and this page holds every setting, in six groups. docs/ui.md, "The settings page".
 *
 * `/settings` is the list of groups; `/settings/<group>` is one group. On a phone each is a
 * screen of its own. From `lg:` the list stands at the left of the open group, and `/settings`
 * shows General beside it. Every group is a real route: music keeps playing, Back works, and
 * another screen can link to the group that owns a setting.
 *
 * ONE VALUE HAS ONE HOME. A control here writes the same storage key, through the same
 * accessor, as the place that uses it (the boost window's share choice, the hearts' list).
 */

const HOME = { path: '/', label: 'home' };

const WORDS: Record<SettingsGroup, string> = {
  general: 'How the app looks, and what it shows you.',
  wallet: 'What you pay, and with which name.',
  nostr: 'All that the app sends to Nostr in your name.',
  favorites: 'Who sees your list, and a copy of it.',
  account: 'Who you are on Nostr.',
  help: '',
};

/** The group that a phone's Back leaves, so the list can put the focus on its row. */
let left: SettingsGroup | null = null;
/** A press in the list opens this group, so its name takes the focus. */
let pressed: SettingsGroup | null = null;

export function SettingsPage({ group: named }: { group: SettingsGroup | null }) {
  const identity = useApp((s) => s.identity);
  const router = useRouter();
  // The server knows no account, no wallet and no setting. So the values come after the mount.
  const [mounted, setMounted] = useState(false);
  // With no network the worker answers a group's address with the list (`offlinePage`, app/sw.js).
  // The address then names the group, after the mount, as the list's own HTML came first.
  const inAddress = groupOfPath(usePathname());
  const group = named ?? (mounted ? inAddress : null);
  const { origin, onBack, arrived } = useArrival(group ? SETTINGS_ORIGIN : HOME);
  useEffect(() => setMounted(true), []);

  const heading = useRef<HTMLHeadingElement | null>(null);
  useEffect(() => {
    if (group) { left = group; return; }
    if (!mounted) return;
    const row = left && document.querySelector<HTMLElement>(`[data-menu-row="group-${left}"]`);
    left = null;
    row?.focus({ preventScroll: true });
  }, [group, mounted]);
  useEffect(() => {
    if (group && (arrived || pressed === group)) heading.current?.focus({ preventScroll: true });
    pressed = null;
  }, [arrived, group]);

  /**
   * A step to a group. On a phone it is one screen deeper. Beside the list it REPLACES the open
   * group, and keeps the way out: Back then leaves the settings, and not five groups first.
   */
  function open(e: MouseEvent<HTMLElement>, to: SettingsGroup) {
    if (!plainPress(e)) return;
    e.preventDefault();
    if (to === group) return;
    pressed = to;
    const url = settingsHref(to);
    if (window.matchMedia('(min-width: 1024px)').matches) {
      if (arrived) putStep(url, origin);
      router.replace(url);
      return;
    }
    putStep(url, SETTINGS_ORIGIN);
    rememberListPlace();
    router.push(url);
  }

  // `/settings` on a wide screen: the first group stands beside the list.
  const shown = group ?? 'general';
  const signedOutHere = !identity && (shown === 'nostr' || shown === 'account');

  return (
    <PageRows.Provider value={true}>
      {/* Over the hero picture, small grey text needs a calmer ground, most of all in light mode. */}
      <div className="bg-ink/60 pb-10 min-h-[calc(100dvh-var(--app-header-h))]">
      <main className="settings-page max-w-7xl mx-auto px-safe pt-2 [--band-reach:0.5rem]" data-settings={group ?? 'list'}>
        <PageBack origin={origin} onClick={onBack} />
        <h1 className={`headline text-3xl sm:text-5xl ${group ? 'max-lg:sr-only lg:pt-4' : 'pt-4'}`}>
          settings<span className="text-bolt">.</span>
        </h1>
        <div className="lg:grid lg:grid-cols-[17.5rem_minmax(0,40rem)] lg:gap-14 lg:items-start lg:mt-7">
          <nav
            aria-label="Settings"
            className={`${group ? 'hidden lg:block' : ''} mt-5 lg:mt-0 lg:sticky lg:top-[calc(var(--app-header-h)+var(--back-row-h)+1rem)] lg:border lg:border-bone/40 lg:bg-ink/60 lg:[&_[data-menu-row]]:px-3 lg:[&_[data-menu-row]:last-child]:border-b-0 lg:[&_[data-shown]]:shadow-[inset_3px_0_0_rgb(var(--bolt))] lg:[&_[data-shown]]:bg-bone/5`}
          >
            {mounted && <GroupList current={shown} group={group} open={open} />}
          </nav>
          <div className={group ? '' : 'hidden lg:block'} data-settings-group={shown}>
            <h2 ref={heading} tabIndex={-1} className="font-display text-[1.625rem] leading-tight outline-none mt-4 lg:mt-0">
              {SETTINGS_GROUPS[shown]}
            </h2>
            {WORDS[shown] && <p className="text-[0.8125rem] leading-normal text-muted mt-1">{WORDS[shown]}</p>}
            {!mounted ? null : signedOutHere ? <div className="mt-5"><SignInCard /></div>
              : shown === 'general' ? <GeneralGroup />
              : shown === 'wallet' ? <WalletGroup />
              : shown === 'nostr' ? <NostrSettingsScreen key={identity!.npub} identity={identity!} />
              : shown === 'favorites' ? <FavoritesSettings />
              : shown === 'account' ? <AccountGroup key={identity!.npub} identity={identity!} />
              : <HelpGroup />}
          </div>
        </div>
      </main>
      </div>
    </PageRows.Provider>
  );
}

function GroupList({ current, group, open }: {
  current: SettingsGroup;
  group: SettingsGroup | null;
  open: (e: MouseEvent<HTMLElement>, to: SettingsGroup) => void;
}) {
  const identity = useApp((s) => s.identity);
  const hideSpam = useApp((s) => s.hideSpam);
  const muted = useApp((s) => s.mutedPubkeys.size);
  const { goingLight } = useThemeMode();
  const { mode } = useFavoritesMode();
  const wallet = useWalletName();
  const connecting = useApp((s) => s.walletRestoring);
  const boosts = useSyncExternalStore(subscribeBoostShare, boostPostWords, boostPostWords);
  const streaming = useStreamingSummary();
  const name = identity?.profile?.display_name || identity?.profile?.name;

  const row = (id: SettingsGroup, glyph: React.ReactNode, glyphClass: string, value: string) => (
    <MenuRowFrame
      id={`group-${id}`}
      glyph={glyph}
      glyphClass={glyphClass}
      label={SETTINGS_GROUPS[id]}
      value={value}
      href={settingsHref(id)}
      // On a phone the list and the group are never on screen together, so `/settings` marks none.
      current={group === id}
      data={current === id ? { 'data-shown': '' } : undefined}
      onClick={(e) => open(e, id)}
      trailing={<RowChevron />}
    />
  );

  return (
    <>
      {identity ? (
        <MenuRowFrame
          id="group-account"
          glyph={<Avatar pubkey={identity.pubkey} picture={identity.profile?.picture} name={name} className="w-7 h-7 shrink-0 rounded-full border border-nostr/40 text-xs" />}
          label={<span className="block truncate">{name || shortNpub(identity.npub, 6)}</span>}
          value={SETTINGS_GROUPS.account}
          href={settingsHref('account')}
          current={group === 'account'}
          data={current === 'account' ? { 'data-shown': '' } : undefined}
          onClick={(e) => open(e, 'account')}
          trailing={<RowChevron />}
        />
      ) : <div className="mb-2 lg:p-3"><SignInCard /></div>}
      {row('general', '◐', 'text-bone', [
        goingLight ? 'Dark' : 'Light',
        hideSpam ? 'spam hidden' : 'spam folded',
        ...(muted ? [`${muted} muted`] : []),
      ].join(' · '))}
      {row('wallet', '⚡', 'text-bolt', wallet ? `${wallet} · streaming ${streaming}` : connecting ? 'Your wallet is connecting…' : 'No wallet yet')}
      {identity && row('nostr', '◆', 'text-nostr', `Boosts: ${boosts}`)}
      {row('favorites', '♡', 'text-nostr', identity ? `${mode ? FAVORITES_MODE_LABEL[mode] : 'Not set'} · backup, import` : 'Import shows from another app')}
      {row('help', '?', 'text-bone', 'Report a bug, privacy')}
    </>
  );
}

/** In place of the groups that need an account. While a saved account opens, it asks for nothing. */
function SignInCard() {
  const setSignInOpen = useApp((s) => s.setSignInOpen);
  if (storage.npub.get()) return <p role="status" className="text-[0.8125rem] text-muted min-h-14">Opening your account…</p>;
  return (
    <div className="card p-4">
      <p className="text-base">Sign in with Nostr</p>
      <p className="text-[0.8125rem] leading-normal text-muted mt-1 mb-3">Then your favorites, mutes and settings come with you.</p>
      <button type="button" onClick={() => setSignInOpen(true)} className="btn-ghost" data-settings-sign-in>
        <span aria-hidden className="text-nostr">◆</span> Sign in
      </button>
    </div>
  );
}

