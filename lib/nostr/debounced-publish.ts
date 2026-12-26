// IS A SAVE STILL ON ITS WAY? One answer, kept here, because every delayed
// publish of an account's list goes through `createScheduledPublish`: the mute
// list, favorites, the settings backup and the favorites privacy choice. Sign-out
// asks it (`useSignOut`): what is still waiting or still being signed belongs to
// the account that is about to leave, so the user is asked first, and "Wait"
// lets it finish (Chad, 2026-12-04: "if a process is underway and someone tries
// to log out, maybe give them a warning").
//
// A scheduled save counts from the moment it is scheduled until its publish
// settles. A signature that `signAndPublish` waits for counts too
// (`trackPending`), but only until the signer answers: the relays' half cannot
// go out under another account, and a slow relay must not stand in front of
// every sign-out. A follow counts from the press (`setFollow`): it reads the list
// first, and a sign-out in that time would drop it.

const busy = new Set<object>();
const settledWaiters = new Set<() => void>();
const fireNow = new Map<object, () => void>();

function release(token: object) {
  busy.delete(token);
  if (busy.size) return;
  const waiters = [...settledWaiters];
  settledWaiters.clear();
  for (const done of waiters) done();
}

/** True while a scheduled save waits for its timer or runs, or a signature is awaited. */
export function savesPending(): boolean {
  return busy.size > 0;
}

/** Resolves the next time nothing is pending (at once when nothing is). Never rejects. */
export function whenSavesSettled(): Promise<void> {
  if (!busy.size) return Promise.resolve();
  return new Promise((resolve) => { settledWaiters.add(resolve); });
}

/** Start every scheduled save now, instead of at the end of its wait. */
export function flushScheduledSaves(): void {
  for (const fire of [...fireNow.values()]) fire();
}

/**
 * Start a new count: sign-out calls this once the account is gone. A signature
 * the old signer never answered would otherwise stay pending for the life of
 * the tab, and every later sign-out would ask about it. Nothing is cancelled: a
 * waiting timer still fires by itself (only "Wait" can no longer start it
 * early), and its run is counted from then. Anyone waiting is answered now.
 */
export function forgetPendingSaves(): void {
  busy.clear();
  fireNow.clear();
  const waiters = [...settledWaiters];
  settledWaiters.clear();
  for (const done of waiters) done();
}

/** Count `p` as pending until it settles. Returns `p` itself, rejection and all. */
export function trackPending<T>(p: Promise<T>): Promise<T> {
  const token = {};
  busy.add(token);
  p.then(() => release(token), () => release(token));
  return p;
}

/** Returns a debounced publish scheduler for a single event type. */
export function createScheduledPublish(label: string) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let next: (() => Promise<unknown>) | null = null;
  const token = {};
  const fire = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    const fn = next;
    next = null;
    fireNow.delete(token);
    if (fn) {
      let run: Promise<unknown>;
      try { run = fn(); } catch (e) { run = Promise.reject(e); }
      // The run is counted BEFORE the wait stops counting, so the count never
      // passes through zero between the two: a sign-out that waits must not go
      // on while this publish is just starting.
      trackPending(run).catch((e: unknown) => {
        console.warn(`[${label}] publish failed:`, (e as Error)?.message ?? e);
      });
    }
    release(token);
  };
  return function schedule(fn: () => Promise<unknown>, delayMs = 1500) {
    if (timer) clearTimeout(timer);
    next = fn;
    busy.add(token);
    fireNow.set(token, fire);
    timer = setTimeout(fire, delayMs);
  };
}
