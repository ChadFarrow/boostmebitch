'use client';

import { useEffect, useRef, useState, useSyncExternalStore, type MouseEvent, type RefObject } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { useApp } from '@/lib/store';
import { IS_ALPHA } from '@/lib/beta';
import { storage, subscribeBoostShare, subscribeStreamRecordAs } from '@/lib/storage';
import { rememberListPlace } from '@/lib/list-place';
import { postsWord } from '@/lib/nostr-posts';
import { ONE_CHOICE } from '@/lib/nostr-send';
import { useNostrPosts } from '@/lib/use-nostr-posts';
import { plainPress, putStep, useArrival } from '@/lib/page-step';
import { SETTINGS_GROUPS, SETTINGS_ORIGIN, groupOfPath, settingsHref, type SettingsGroup } from '@/lib/settings-groups';
import { shortNpub } from '@/lib/nostr';
import { Avatar } from '../avatar';
import { LABEL as FAVORITES_MODE_LABEL, useFavoritesMode } from '../favorites-privacy';
import { FavoritesSettings } from '../favorites-settings';
import { MenuRowFrame, PageRows, RowChevron } from '../menu-row';
import { NostrSettingsScreen, boostPostWords } from '../nostr-auth/nostr-settings';
import { GuestStreamChoice } from '../nostr-auth/stream-record-choice';
import { PageBack } from '../page-back';
import { ScrollCue, useScrollCue } from '../scroll-cue';
import { useThemeMode } from '../theme-toggle';
import { useStreamingSummary } from '../streaming-settings';
import { AccountGroup } from './account-group';
import { GeneralGroup } from './general-group';
import { HelpGroup } from './help-group';
import { Section } from './parts';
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
  nostr: 'What the app sends to Nostr for you.',
  favorites: 'Who sees your list, and a copy of it.',
  account: 'Where your key is, and how to sign out.',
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
  const list = useRef<HTMLElement>(null);
  const cue = useScrollCue(list);
  const signedOutHere = !identity && (shown === 'nostr' || shown === 'account');

  return (
    <PageRows.Provider value={true}>
      {/* Over the hero picture, small text needs a calmer ground. At 60% the pink of an ON box had
          4.4:1 in light mode; at 75% each text colour has more than 4.5:1 (WCAG 1.4.3). */}
      <div className="bg-ink/75 pb-10 min-h-[calc(100dvh-var(--app-header-h))]">
      <main className="settings-page max-w-7xl mx-auto px-safe pt-2 [--band-reach:0.5rem]" data-settings={group ?? 'list'}>
        <PageBack origin={origin} onClick={onBack} />
        <div className="lg:grid lg:grid-cols-[17.5rem_minmax(0,40rem)] lg:gap-14 lg:items-start lg:mt-4">
          {/* On a desktop this column stays where it is while the group scrolls (Chad, 2026-12-27). Its `top`
              is its own place in the page, so it does not move at all. It ends above the dock and the
              mini-bar (`7rem`, the layout footer's number), and the list scrolls in it when the window is
              lower; a low window gives the title's room to the list. The negative margin lets it stay
              beside the end of the page: without it the footer pushes it up. */}
          <div className="lg:sticky lg:top-[calc(var(--app-header-h)+var(--back-row-h)+1.5rem)] lg:max-h-[calc(100dvh-var(--app-header-h)-var(--back-row-h)-1.5rem-var(--dock-b)-7rem)] lg:-mb-28 lg:flex lg:flex-col">
            <h1 className={`headline text-3xl sm:text-5xl pt-4 lg:pt-1 lg:pb-7 shrink-0 [@media(min-width:1024px)_and_(max-height:839px)]:sr-only ${group ? 'max-lg:sr-only' : ''}`}>
              settings<span className="text-bolt">.</span>
            </h1>
            <nav
              ref={list}
              aria-label="Settings"
              className={`${group ? 'hidden lg:block' : ''} mt-5 lg:mt-0 lg:min-h-0 lg:overflow-y-auto lg:scroll-py-10 lg:[&_:focus-visible]:outline-offset-[-2px] lg:border lg:border-bone/40 lg:bg-ink/60 lg:[&_[data-menu-row]]:px-3 lg:[&_[data-menu-row=group-help]]:border-b-0 lg:[&_[data-shown]]:shadow-[inset_3px_0_0_rgb(var(--bolt))] lg:[&_[data-shown]]:bg-bone/5`}
            >
              {mounted && <GroupList box={list} current={shown} group={group} open={open} />}
              <ScrollCue shown={cue.shown} />
            </nav>
          </div>
          <div className={group ? '' : 'hidden lg:block'} data-settings-group={shown}>
            <h2 ref={heading} tabIndex={-1} className="font-display text-[1.625rem] leading-tight outline-none mt-4 lg:mt-0">
              {SETTINGS_GROUPS[shown]}
            </h2>
            {WORDS[shown] && <p className="text-[0.8125rem] leading-normal text-muted mt-1">{WORDS[shown]}</p>}
            {!mounted ? null : signedOutHere ? (
              <>
                <div className="mt-5"><SignInCard /></div>
                {/* As with a boost, a person who is not signed in can post as the site. */}
                {IS_ALPHA && shown === 'nostr' && <Section title="Public posts"><GuestStreamChoice /></Section>}
              </>
            )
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

function GroupList({ box, current, group, open }: {
  box: RefObject<HTMLElement | null>;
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
  const posts = useNostrPosts(ONE_CHOICE ? identity?.npub ?? null : null);
  const streaming = useStreamingSummary();
  /** Signed out, the group holds this one choice ("When I stream sats"). */
  const guest = useSyncExternalStore(subscribeStreamRecordAs, () => (storage.streamRecordAs.get(null) === 'site' ? 'anonymous' : 'none'), () => 'none');
  const name = identity?.profile?.display_name || identity?.profile?.name;

  // In a low window the list scrolls, and each group is a new route, so it begins at its top again:
  // bring the open group into view, and again when a value that comes late makes a row higher.
  // Only the list moves, never the page.
  useEffect(() => {
    const nav = box.current;
    const row = nav?.querySelector<HTMLElement>('[data-shown]');
    if (!nav || !row || nav.scrollHeight <= nav.clientHeight) return;
    const below = row.getBoundingClientRect().bottom + 40 - nav.getBoundingClientRect().bottom;
    if (below > 0) nav.scrollTop += below;
  }, [box, current, identity, wallet, connecting, streaming, mode]);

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
          glyph={<Avatar own pubkey={identity.pubkey} picture={identity.profile?.picture} name={name} className="w-7 h-7 max-w-none shrink-0 rounded-full border border-nostr/40 text-xs" />}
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
      {identity ? row('nostr', '◆', 'text-nostr', posts.length ? `Posts: ${postsWord(posts)}` : `Boosts: ${boosts}`) : IS_ALPHA && row('nostr', '◆', 'text-nostr', `When I stream sats: ${guest}`)}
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

