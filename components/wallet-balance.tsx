'use client';

// Shared wallet-balance hook + display components. Used by:
//   - <WalletBalanceChip> inside the AccountMenu trigger button (always-on
//     glance at the top corner)
//   - <BoostModalBalance> on the single boost sheet's "Amount to send" line,
//     and in <BoostAllModal>'s footer (with insufficient-funds coloring when
//     balance < amount-being-sent)
//
// Priority is NWC > Spark in `useWalletBalance` so the displayed balance
// reflects whichever rail actually pays per `pickRail()` in lib/v4v/boost.ts
// (`railWhenUnnamed`, lib/util.ts, which counts WebLN only when the person
// picked it, `isWeblnChosen()`, exactly as this chip does).
//
// Spark: live updates via subscribeSparkEvents (paymentSucceeded /
// claimedDeposits / newDeposits / synced) plus a 2s/5s/12s retry schedule so
// a fresh restore doesn't sit on a stale 0 (mirrors <ReadyPanel>).
//
// NWC: live updates via subscribeNwcNotifications when the wallet supports
// notifications, plus visibilitychange/focus refresh as a fallback for
// wallets that don't. NIP-47 returns msat; helper floors to whole sats.
//
// The NWC number is `nwcGetSpendable()`, NOT `get_balance` — on a connection
// to your own node the wallet's balance is the NODE's, while the grant this
// app holds is whatever budget the connection was created with. Showing the
// balance there advertised nine million spendable sats over a budget that
// would refuse the next boost.

import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { Rail } from '@/lib/v4v/boost';
import {
  hasSpark,
  sparkGetInfo,
  sparkOwner,
  sparkTurn,
  subscribeSparkEvents,
} from '@/lib/v4v/spark';
import { hasNwc, noteNwcPush, nwcConnectionId, nwcPushes } from '@/lib/v4v/nwc-state';
import type { NwcBudget } from '@/lib/util';
import {
  isWeblnChosen,
  subscribeWebln,
  weblnGetBalance,
  weblnMayReadBalance,
} from '@/lib/v4v/webln';
import { useApp } from '@/lib/store';
import { storage } from '@/lib/storage';
import { useWalletChange } from '@/lib/use-wallet-change';

/**
 * How long to sit on event-driven balance refreshes before firing one.
 *
 * Sized against two things: a multi-leg boost's `payment_sent` burst, which it
 * must collapse, and the Spark retry ladder (2s/5s/12s), whose gaps it must
 * stay below so those still land as three separate reads.
 */
const BALANCE_DEBOUNCE_MS = 1200;

/** How long a reading answers for the next page's header without a new read (`onShown` in `useWalletBalance`). */
const FRESH_MS = 60_000;

/** The header's reading outlives the header for this long: long enough for the next page to bring its own. */
const HEADER_GONE_MS = 5_000;

/**
 * WHICH wallet of this rail is open now. The rail alone does not say it: one wallet can replace another. A Spark wallet
 * belongs to one account, and it can be open without it: before a sign-up is complete, and for a moment after a
 * sign-out (`sparkDisconnect` waits). Then it is no wallet of this account: null, and nothing reads it.
 */
const walletOf = (rail: Rail | null): string | null => {
  if (rail === 'nwc') return nwcConnectionId();
  if (rail !== 'spark') return null;
  const owner = sparkOwner();
  return owner !== null && owner === useApp.getState().identity?.pubkey ? String(sparkTurn()) : null;
};

/**
 * Stands in for a budget we know applies but haven't re-read yet — the cached
 * paint on page load. Every figure is 0 because none of them is known; the
 * surfaces below render the caveat off `budget !== null` and only print the
 * numbers when `totalSats > 0`.
 */
const PLACEHOLDER_BUDGET: NwcBudget = { usedSats: 0, totalSats: 0, remainingSats: 0 };

/**
 * Returns the active rail's balance + the rail it came from. Pass a
 * `railOverride` to force a specific rail (e.g. the boost modal passes its
 * picker selection so the displayed balance matches the rail that will pay).
 * When omitted, follows the user's rail pref when that rail is connected,
 * else NWC > Spark > WebLN. WebLN counts only when the person PICKED it on
 * this device (`isWeblnChosen()`), exactly as pickRail() in lib/v4v/boost.ts.
 * Its balance is read only once WebLN is enabled in this page load (a reload
 * waits for the first payment or pick press) and reads are not refused —
 * `weblnGetBalance` answers null otherwise, because a read can be a box in the
 * extension — and a cached WebLN number waits for the same moment.
 *
 * `balance` is what the rail can SEND, which on NWC is the smaller of the
 * wallet's balance and the connection's remaining budget. `budget` is non-null
 * only when that budget is the BINDING limit, so a surface can say why the
 * number is smaller than the wallet holds; it is always null on Spark and
 * WebLN, neither of which has such a grant.
 *
 * `unreachable` is the NWC wallet relay's host when the last balance read
 * failed because that relay's socket never opened, else null — the pre-boost
 * connectivity check, riding the read this hook makes anyway (see
 * `nwcReadSpendable`). `recheck` runs the read again. The cached balance still
 * comes back beside it; a surface that shows `unreachable` shows it INSTEAD of
 * that number, which otherwise reads as a live, working wallet.
 *
 * `idle`: no surface shows this reading now, so ask the wallet nothing (<HeaderBalanceProvider>).
 */
export function useWalletBalance(
  railOverride?: Rail | null,
  { idle = false }: { idle?: boolean } = {},
): {
  balance: number | null;
  rail: Rail | null;
  budget: NwcBudget | null;
  unreachable: string | null;
  recheck: () => void;
  /** A surface that shows this reading came on the screen: reads again unless the reading is fresh. */
  onShown: () => void;
} {
  const npub = useApp((s) => s.identity?.npub) ?? null;
  const [sparkReady, setSparkReady] = useState(hasSpark());
  const [nwcReady, setNwcReady] = useState(hasNwc());
  const [weblnReady, setWeblnReady] = useState(isWeblnChosen());
  // A WebLN balance, live or cached, shows only when it may be read now.
  const [weblnLive, setWeblnLive] = useState(weblnMayReadBalance());
  // ONE reading, stamped with the rail that produced it — never a bare number.
  // Full-code review 2026-11-19: with `balance` as its own state, the render in
  // which `rail` moves (a switch in the wallet modal, a new wallet disconnecting
  // the old one) still held the OLD rail's number. The reset below runs in an
  // effect, after that render, so the chip painted NWC's sats labelled WebLN for
  // a frame, and the cache effect wrote them to disk UNDER WebLN in the same
  // commit — after `clearOtherWallets` had cleared that key. Between two rails
  // that are both connected nothing clears it, so a new rail whose read never
  // lands (an NWC relay that does not answer) kept the old rail's number on disk
  // under its own name, and the next load painted it there. `balance` and
  // `budget` are now derived, and a reading from another rail is no reading.
  // Pinned by `npm run e2e:walletrail`.
  const [reading, setReading] = useState<{ rail: Rail; wallet: string | null; sats: number; budget: NwcBudget | null; at: number } | null>(null);
  const [unreachable, setUnreachable] = useState<string | null>(null);
  // Bumped by `recheck`. It re-runs the whole effect, so the read asks the shared
  // client again. A failed dial is recovered inside that read (`withNwcClient`,
  // lib/v4v/nwc.ts), which also moves every notification lease to the new client.
  const [checkTick, setCheckTick] = useState(0);
  const recheck = useCallback(() => setCheckTick((t) => t + 1), []);

  const [, setPrefTick] = useState(0);

  // One subscription set, through the hook every wallet surface uses — this
  // chip was the last hand-rolled copy (see lib/use-wallet-change.ts), and a
  // rail added there reaches it without anyone editing this file. The tick is
  // for rail-pref switches, which change the effective rail without any
  // readiness flag moving, so the chip re-resolves and refetches.
  useWalletChange(() => {
    setSparkReady(hasSpark());
    setNwcReady(hasNwc());
    setWeblnReady(isWeblnChosen());
    setWeblnLive(weblnMayReadBalance());
    setPrefTick((t) => t + 1);
  }, { railPref: true });

  // Resolve effective rail. If the caller forced one, we still gate on it
  // being actually available; an override that points at a disconnected
  // rail collapses to null so the chip hides instead of showing a stale 0.
  let rail: Rail | null;
  if (railOverride === undefined) {
    const pref = storage.railPref.get();
    rail =
      (pref === 'nwc' && nwcReady) || (pref === 'spark' && sparkReady) || (pref === 'webln' && weblnReady)
        ? pref
        : nwcReady ? 'nwc' : sparkReady ? 'spark' : weblnReady ? 'webln' : null;
  } else if (railOverride === 'nwc') {
    rail = nwcReady ? 'nwc' : null;
  } else if (railOverride === 'spark') {
    rail = sparkReady ? 'spark' : null;
  } else if (railOverride === 'webln') {
    rail = weblnReady ? 'webln' : null;
  } else {
    rail = null;
  }

  // Read in the render, as `railPref` is: each wallet change (`setPrefTick`) and each new account (`npub`) renders this
  // hook. A wallet that replaces
  // another of its rail (a restored backup, another tab, Spark's two wallets at the load) is read at once.
  const wallet = walletOf(rail);
  const live = reading !== null && reading.rail === rail && reading.wallet === wallet ? reading : null;
  const balance = live?.sats ?? null;
  const budget = live?.budget ?? null;

  const liveRef = useRef(live);
  liveRef.current = live;
  const refreshRef = useRef<(() => void) | null>(null);
  // A payment reaches a fresh reading by itself: Spark and WebLN say so (the events below), and so does an NWC
  // wallet that pushes. One that does not push, or of which we do not know it, is asked each time, as before.
  const onShown = useCallback(() => {
    const r = liveRef.current;
    if (r && Date.now() - r.at < FRESH_MS && (r.rail !== 'nwc' || nwcPushes())) return;
    refreshRef.current?.();
  }, []);

  useEffect(() => {
    setReading(null);
    setUnreachable(null);
    if (rail === null || idle || (rail === 'spark' && wallet === null)) return;
    // A const for the closures below, so each reading names the rail it came
    // from even if `rail` has moved on by the time it lands.
    const from: Rail = rail;
    let cancelled = false;
    const cleanups: Array<() => void> = [];

    // The number goes on disk HERE, under the account of this moment and the rail that gave it, and never because the
    // account changed: this hook outlives a sign-out (<HeaderBalanceProvider>), and an effect on `npub` wrote the
    // leaving account's balance under the next one's key. An answer of a wallet that is gone is dropped.
    const land = (sats: number, budget: NwcBudget | null) => {
      if (walletOf(from) !== wallet) return;
      setReading({ rail: from, wallet, sats, budget, at: Date.now() });
      storage.walletBalance.set(useApp.getState().identity?.npub ?? null, from, sats, budget !== null);
    };

    const refresh = async () => {
      if (cancelled) return;
      if (rail === 'spark') {
        const info = await sparkGetInfo();
        if (!cancelled && info) land(info.balanceSats, null);
      } else if (rail === 'nwc') {
        // The SDK half, loaded on first use: this chip is in the header of
        // every route, and a static import put the NIP-47 client in the first
        // load for visitors with no wallet. See lib/v4v/nwc-state.ts.
        const { spendable, unreachableRelay } = await (await import('@/lib/v4v/nwc')).nwcReadSpendable();
        if (cancelled) return;
        // Set on a failed connect, cleared by any read that answered. A read
        // that failed for another reason leaves the last verdict alone: it
        // says nothing about the relay either way.
        if (unreachableRelay !== null) setUnreachable(unreachableRelay);
        if (spendable !== null) {
          setUnreachable(null);
          // The budget only when the BUDGET is what caps the number. A
          // connection with a 100k budget over a 5k wallet is showing 5k for
          // the ordinary reason, and calling that a budget would explain it
          // wrongly.
          land(spendable.sats, spendable.budgetLimited ? spendable.budget : null);
        }
      } else {
        const sats = await weblnGetBalance();
        if (cancelled) return;
        if (sats !== null) land(sats, null);
        // Refused: no number shows, also not the one from before (docs/wallets.md, "A WebLN read can be a box").
        else if (!weblnMayReadBalance()) { setReading(null); setWeblnLive(false); }
      }
    };

    refreshRef.current = () => { void refresh(); };
    cleanups.push(() => { refreshRef.current = null; });

    // Event-driven refreshes are debounced; the first read of each rail stays
    // immediate so the chip paints without a delay.
    //
    // A boost pays its legs serially and the wallet pushes a `payment_sent`
    // per leg, so a ten-recipient boost used to fire ten balance reads — and
    // this hook is mounted twice while boosting (header chip + boost modal),
    // making it twenty. Each read opens a NIP-47 connection, so that burst was
    // the single largest contributor to the socket leak that took payments
    // down mid-session (see lib/v4v/nwc.ts:client). Closing the clients bounds
    // it; collapsing the burst means we don't open twenty in the first place.
    //
    // Trailing edge, and deliberately shorter than the gaps in the Spark retry
    // ladder below (2s/5s/12s) so those still land as three separate reads.
    let debounce: ReturnType<typeof setTimeout> | null = null;
    const scheduleRefresh = () => {
      if (cancelled) return;
      if (debounce) clearTimeout(debounce);
      debounce = setTimeout(() => { debounce = null; void refresh(); }, BALANCE_DEBOUNCE_MS);
    };
    cleanups.push(() => { if (debounce) clearTimeout(debounce); });

    if (rail === 'spark') {
      let unsubEvents: (() => void) | null = null;
      const retryTimers: ReturnType<typeof setTimeout>[] = [];
      subscribeSparkEvents((e) => {
        if (e.type === 'paymentSucceeded'
          || e.type === 'claimedDeposits'
          || e.type === 'newDeposits'
          || e.type === 'synced') {
          scheduleRefresh();
        }
      }).then((fn) => {
        if (cancelled) { fn(); return; }
        unsubEvents = fn;
        refresh();
        for (const delay of [2000, 5000, 12000]) {
          retryTimers.push(setTimeout(refresh, delay));
        }
      });
      cleanups.push(() => {
        retryTimers.forEach(clearTimeout);
        if (unsubEvents) unsubEvents();
      });
    } else if (rail === 'nwc') {
      let unsubNotifs: (() => void) | null = null;
      refresh();
      import('@/lib/v4v/nwc').then((m) => m.subscribeNwcNotifications((e) => {
        if (e.notification_type === 'payment_received' || e.notification_type === 'payment_sent') {
          if (e.notification_type === 'payment_sent') noteNwcPush(wallet);
          scheduleRefresh();
        }
      })).then((fn) => {
        if (cancelled) { fn(); return; }
        unsubNotifs = fn;
      });
      const onFocus = () => { if (document.visibilityState === 'visible') scheduleRefresh(); };
      document.addEventListener('visibilitychange', onFocus);
      window.addEventListener('focus', onFocus);
      cleanups.push(() => {
        if (unsubNotifs) unsubNotifs();
        document.removeEventListener('visibilitychange', onFocus);
        window.removeEventListener('focus', onFocus);
      });
    } else {
      // WebLN: no notifications API, and NO tab-return refresh. A read can be a
      // box in the extension (Alby asks per method, so `getBalance` asks again
      // on every call unless the person ticked "remember"), and that box opens
      // as a window of its own, so closing it can give focus back to this page,
      // which scheduled the next read, which opened the next box, whatever the
      // person answered (reported 2026-12-17: "keeps prompting for my wallet
      // balance"; the focus return is modelled in the e2e, not measured with the
      // real extension).
      // So a WebLN read follows a press only: this mount, and the events webln.ts
      // emits (an enable, a payment this app made). The cost: a deposit made
      // outside the app shows at the next of those, not on tab return.
      // `weblnGetBalance` itself refuses to ask unless the person picked WebLN.
      // Pinned by `npm run e2e:weblnprompt`.
      refresh();
      const unsubWebln = subscribeWebln(scheduleRefresh);
      cleanups.push(unsubWebln);
    }

    return () => {
      cancelled = true;
      cleanups.forEach((fn) => fn());
    };
  }, [rail, wallet, idle, checkTick]);

  // Cache successful fetches per-npub so the next page load can paint the
  // chip instantly while the SDK / NWC client reconnects in the background.
  // The Breez Spark restore alone (relay query for kind:30078 → NIP-44
  // decrypt → WASM load → SDK connect → initial sync) routinely takes 5-10 s
  // on cold load, which leaves the chip blank for far too long otherwise.
  // `land` above writes it.
  //
  // Fall back to the cached value while the live balance hasn't landed yet.
  // Two cases we honor the cache:
  //   1. Cold load (rail === null) — we don't yet know which rail will come
  //      online; trust the cache's rail + balance to paint the chip.
  //   2. Live rail is set but its first fetch hasn't returned yet AND the
  //      cached rail matches — show the last-known balance for that rail.
  // We never pair the cached balance with a *different* live rail (e.g.
  // showing a stale Spark balance after the user just disconnected Spark
  // and only NWC remains) — that would be actively misleading.
  // Read when it is needed, not once at mount: the header's hook now lives as long as the page is open.
  const kept = balance === null ? storage.walletBalance.get(npub) : null;
  const cached = kept && railOverride && kept.rail !== railOverride ? null : kept;

  let displayBalance: number | null = null;
  let displayRail: Rail | null = null;
  if (rail !== null) {
    displayRail = rail;
    if (balance !== null) displayBalance = balance;
    else if (cached && cached.rail === rail && (rail !== 'webln' || weblnLive)) displayBalance = cached.balance;
  } else if (cached) {
    // A WebLN pick outlives a reload, but its balance is read again only after
    // the first payment or pick press of the visit (Chad's call, 2026-12-17),
    // and never after a refusal. A cached webln number waits for that too.
    if (cached.rail !== 'webln' || weblnLive) {
      displayRail = cached.rail;
      displayBalance = cached.balance;
    }
  }

  // A cached value paints before the first read lands, and it may be a
  // budget-capped number — so the cache records that it was, and the surface
  // keeps saying so. Dropping the caveat for the second it takes the live read
  // to arrive would flash "this is your wallet balance" over a number that
  // isn't one.
  const displayBudget =
    budget ?? (balance === null && cached?.limited && displayRail === 'nwc'
      ? PLACEHOLDER_BUDGET
      : null);

  return {
    balance: displayBalance,
    rail: displayRail,
    budget: displayBudget,
    unreachable: rail === 'nwc' ? unreachable : null,
    recheck,
    onShown,
  };
}

type Shown = ReturnType<typeof useWalletBalance>;

/** Two contexts, so that a new number does not run the chip's `hold` effect again. */
const HeaderBalance = createContext<Shown | null>(null);
const HoldHeaderBalance = createContext<(() => () => void) | null>(null);

/**
 * The header's balance, held in the root layout (docs/wallets.md, "A tab change asks the wallet nothing").
 *
 * Each page brings its own <AppHeader>, so with the hook inside the chip each tab of the dock asked the wallet
 * again (5 tab changes, 5 `get_balance`, measured 2026-12-31) and let go of its payment events. Here
 * the reading and its subscriptions stay while pages change; the chip only shows them.
 *
 * It asks only while a header is on the screen (`HEADER_GONE_MS` bridges two pages): /npub, /stream and the admin
 * page have none, and each mounted reader is one more read for each payment.
 */
export function HeaderBalanceProvider({ children }: { children: React.ReactNode }) {
  const [idle, setIdle] = useState(true);
  const shown = useWalletBalance(undefined, { idle });
  const { onShown } = shown;
  const chips = useRef(0);
  const gone = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hold = useCallback(() => {
    chips.current++;
    if (gone.current) { clearTimeout(gone.current); gone.current = null; }
    setIdle(false);
    onShown();
    return () => {
      if (--chips.current === 0) gone.current = setTimeout(() => setIdle(true), HEADER_GONE_MS);
    };
  }, [onShown]);
  return (
    <HoldHeaderBalance.Provider value={hold}>
      <HeaderBalance.Provider value={shown}>{children}</HeaderBalance.Provider>
    </HoldHeaderBalance.Provider>
  );
}


/**
 * How a budget-capped number is described, in one place, because both
 * surfaces below say it and a boost that fails for budget reasons must not be
 * explained two different ways.
 */
export function budgetTitle(budget: NwcBudget): string {
  if (budget.totalSats <= 0) return 'Limited by this connection\u2019s spending budget';
  const period = budget.renewalPeriod && budget.renewalPeriod !== 'never'
    ? `, renews ${budget.renewalPeriod}`
    : '';
  return `${budget.remainingSats.toLocaleString()} of ${budget.totalSats.toLocaleString()} sats left in this app\u2019s NWC budget${period}`;
}

/**
 * Compact balance pill for the header. Hidden when no rail is connected.
 *
 * A budget-capped number carries a `≤` prefix — "you may spend at most this",
 * which is what a budget remainder is. One character, because the header has
 * no width to spare (see the `<AppHeader>` rule in CLAUDE.md), and a marker at
 * all because the number otherwise silently means something different from the
 * balance the user reads in their own wallet app: a chip showing 2,340 beside
 * a node holding 9,017,493 reads as a bug. `~` was the first draft and says
 * the wrong thing — the figure is exact, it is the ceiling that is the news.
 */
export function WalletBalanceChip() {
  const shown = useContext(HeaderBalance);
  const hold = useContext(HoldHeaderBalance);
  useEffect(() => hold?.(), [hold]);
  if (!shown || shown.rail === null || shown.balance === null) return null;
  const { balance, rail, budget } = shown;
  const formatted = balance.toLocaleString();
  const railName = rail === 'nwc' ? 'NWC' : rail === 'webln' ? 'WebLN' : 'Spark';
  const title = budget
    ? `${formatted} sats spendable (${railName}) \u2014 ${budgetTitle(budget)}`
    : `${formatted} sats (${railName})`;
  return (
    // No ⚡ here: the only call site (<AuthControl>) already renders one in the
    // button, and it has to stay there — this component returns null whenever
    // the balance is unknown (WebLN exposes none, and every rail is null mid-
    // reconnect), and that lone bolt is what still reads as "connected".
    // Rendering one in both gave the chip two.
    <span
      className="text-bolt text-[11px] font-mono tabular-nums whitespace-nowrap"
      title={title}
    >
      {budget ? '\u2264' : ''}{formatted}
    </span>
  );
}

/**
 * The same number in a box of its own, for a bar with no wallet button to sit
 * inside: the fullscreen player's. It carries the ⚡ the chip leaves to its
 * caller, and the `≤` marker for a budget-capped number, for the reason the
 * chip states — a figure that is a grant rather than a balance reads as a bug
 * beside the wallet app's own number.
 *
 * A PRESS OPENS THE WALLET, as the header's balance does (Chad, 2026-11-20:
 * "when I click my wallet here it should open the wallet modal like on the main
 * page"). It was a readout with no press, on the argument that the boost modal
 * this screen opens already carries a ⚡ WALLET button; a number that looks like
 * the header's and does nothing read as broken. It flips the store's
 * `walletOpen`, and `<WalletModalHost>` in the root layout portals the modal to
 * `document.body` at `z-[60]`, ON TOP of the player (`z-50`), which stays open
 * underneath — never close the player in the same press (#617: the close's
 * history step would close the modal it just opened).
 *
 * MOUNT IT ONLY WHILE THE SURFACE IS ON SCREEN. `useWalletBalance` re-reads on
 * every `payment_sent`, and each NWC read opens a NIP-47 connection; this file
 * records that burst as the single largest contributor to the socket leak that
 * took payments down mid-session. The player's overlay is never unmounted once
 * opened, so the call site gates this on the overlay actually being open —
 * otherwise every leg of every boost would carry a third read for the rest of
 * the session. Being a button changes none of that: the press only flips a
 * store flag, and the box mounts and unmounts exactly as it did.
 */
export function WalletBalanceBox({ className = '' }: { className?: string }) {
  const { balance, rail, budget } = useWalletBalance();
  const setWalletOpen = useApp((s) => s.setWalletOpen);
  if (rail === null || balance === null) return null;
  const formatted = balance.toLocaleString();
  const railName = rail === 'nwc' ? 'NWC' : rail === 'webln' ? 'WebLN' : 'Spark';
  return (
    // ← BACK's and ✕'s shape and their `.btn-ghost` hover, so it looks like
    // the control it now is. `text-base leading-none` on the outside is what
    // makes it 26px like them — the strut, not the digits, sets the line box,
    // so the number can be 11px without the box standing shorter than its
    // neighbours. `tracking-normal` undoes `.btn-ghost`'s letter spacing, which
    // would widen the number on a bar that has no pixel to spare at 320px.
    <button
      type="button"
      onClick={() => setWalletOpen(true)}
      className={`btn-ghost inline-flex items-center gap-1.5 px-2 py-1 text-base leading-none tracking-normal whitespace-nowrap flex-shrink-0 ${className}`}
      // The header's label, so a screen reader hears one name for one control.
      aria-label="Manage Lightning wallet"
      title={budget
        ? `${formatted} sats spendable (${railName}) — ${budgetTitle(budget)}`
        : `${formatted} sats (${railName})`}
    >
      <span aria-hidden className="text-bolt text-xs lg:text-sm">⚡</span>
      {/* lg:text-sm with the box at 38px from lg: (the caller's className). */}
      <span className="text-bolt text-[11px] lg:text-sm font-mono tabular-nums">
        {budget ? '≤' : ''}{formatted}
      </span>
    </button>
  );
}

/** What `useWalletBalance` returns — handed to the two boost-modal surfaces below. */
export type WalletBalanceState = ReturnType<typeof useWalletBalance>;

/**
 * Balance display for the boost modals: the single sheet's "Amount to send"
 * line (a fixed place above the field, not the footer, where it had to move
 * aside for SEND: Chad, 2026-12-16) and <BoostAllModal>'s footer. Shows the user-selected rail's
 * balance (so it tracks the boost-modal picker, not the global priority
 * order), switching to nostr-magenta when `amountSats > balance`. Hidden when
 * no rail is connected (the modal already surfaces a "no wallet connected"
 * hint elsewhere).
 *
 * It takes the hook's result rather than calling it, because the modal also
 * renders `<WalletRelayNotice>` from the SAME read: a second mount would be a
 * second balance read on every `payment_sent`, the burst this file already
 * debounces. Hidden while the relay is unreachable — the number would be the
 * cached one, and a balance on screen reads as a wallet that works.
 */
export function BoostModalBalance({
  amountSats,
  wallet,
}: {
  amountSats: number;
  wallet: WalletBalanceState;
}) {
  const { balance, rail, budget, unreachable } = wallet;
  if (rail === null || balance === null || unreachable) return null;
  // The insufficient test runs against the SPENDABLE number, so a boost the
  // connection's budget would refuse is flagged here rather than at the
  // wallet — the point of reading the budget at all.
  const insufficient = amountSats > balance;
  const railName = rail === 'nwc' ? 'NWC' : rail === 'spark' ? 'Spark' : 'WebLN';
  return (
    <span
      className={`text-[11px] font-mono tabular-nums whitespace-nowrap ${
        insufficient ? 'text-nostr' : 'text-muted'
      }`}
      title={budget
        ? `${balance.toLocaleString()} sats spendable on ${railName} \u2014 ${budgetTitle(budget)}`
        : `${balance.toLocaleString()} sats available on ${railName}`}
    >
      {/* The title is no name for a screen reader, and beside "Amount to
          send" a bare number could read as the amount. */}
      <span className="sr-only">Wallet balance: </span>
      <span className={insufficient ? 'text-nostr' : 'text-bolt'} aria-hidden="true">⚡</span>
      {balance.toLocaleString()}
      {/* The modal has room for the word, so it says it rather than wearing
          the chip's `≤` — a symbol beside a spelt-out caveat is noise. */}
      {budget && <span className="ml-1 text-muted/70">budget</span>}
    </span>
  );
}

/**
 * The pre-boost connectivity check, said BEFORE the user pays rather than as
 * four identical ✗ after. NWC only: it renders when the balance read the modal
 * already makes could not open the wallet relay's socket.
 *
 * A warning, never a gate — the send button stays live. The read is one
 * moment's answer and the network may be back by the tap; a false "offline"
 * that also disabled BOOST would stop a working wallet with no way round it.
 * The boost path keeps its own honest failure text either way.
 *
 * "Wait a few minutes" is there on purpose. The measured repeat cause is
 * Cloudflare answering the upgrade with `429` + `Retry-After: 600` (see
 * `lib/v4v/nwc.ts`), which a reload does not clear — so "reload the page"
 * alone reads as advice that did not work.
 */
export function WalletRelayNotice({ wallet }: { wallet: WalletBalanceState }) {
  if (!wallet.unreachable) return null;
  return (
    <p className="text-xs text-nostr/80" role="status">
      Cannot reach your wallet&rsquo;s relay ({wallet.unreachable}). A boost sent now will
      probably fail, and nothing will be sent. Check your network, or wait a few
      minutes if it keeps failing.{' '}
      <button type="button" onClick={wallet.recheck} className="btn-inline text-bone">
        Check again
      </button>
    </p>
  );
}

/**
 * The balance at the top of the wallet modal's first screen, for the NWC and
 * WebLN cards (Spark's `<ReadyPanel>` keeps its own, so a Spark wallet shows ONE
 * number). One `useWalletBalance` call for the modal: it renders inside the rail
 * card, which is mounted once per modal open and only hidden on the other
 * screens, so it reads on open and on `payment_sent` while the modal is open,
 * and never after it closes.
 *
 * It keeps the two rules the other surfaces keep. A number the connection's
 * budget caps wears `≤` and says so; and while the wallet relay is unreachable
 * it shows `<WalletRelayNotice>` INSTEAD of the number, which would be the
 * cached one and read as a wallet that works.
 */
export function RailBalance({ rail }: { rail: 'nwc' | 'webln' }) {
  const wallet = useWalletBalance(rail);
  if (wallet.unreachable) return <WalletRelayNotice wallet={wallet} />;
  if (wallet.rail === null || wallet.balance === null) return null;
  const formatted = wallet.balance.toLocaleString();
  return (
    <div className="flex items-baseline gap-2" data-wallet-balance>
      <span
        className="font-display text-3xl leading-none tabular-nums"
        title={wallet.budget ? `${formatted} sats spendable — ${budgetTitle(wallet.budget)}` : undefined}
      >
        {wallet.budget ? '≤' : ''}{formatted}
      </span>
      <span className="text-[11px] text-muted">{wallet.budget ? 'sats spendable' : 'sats'}</span>
      <button
        type="button"
        onClick={wallet.recheck}
        className="ml-auto btn-mini"
        aria-label="Refresh balance"
      >
        ↻
      </button>
    </div>
  );
}
