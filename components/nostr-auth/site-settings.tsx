'use client';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
import type { NostrIdentity } from '@/lib/nostr';
import type { Differs } from '@/lib/nostr/site-settings';
import { answerMeeting, askAgain, placeElsewhere, siteOn, siteSigner, siteSignerUntested, siteState, siteStateOnServer, startSiteSettings, subscribeSite, syncNow, waitsHere, wouldWait } from '@/lib/nostr/site-settings-run';
import { IS_ALPHA, SETTINGS_SITE, SITE_STAGE } from '@/lib/beta';
import { timeAgo } from '@/lib/format';
import { storage, subscribeNostrSettings } from '@/lib/storage';
import { useApp } from '@/lib/store';
import { usePayArm } from '@/lib/use-pay-arm';
import { subscribeStreaming } from '@/lib/v4v/streaming';
import { ModalShell } from '../modal-shell';
import { otherDialogOpen } from '../whats-new';

/**
 * The settings of this site on every device (lib/nostr/site-settings-run.ts): the
 * lines under "My settings" on Settings › Nostr, and the window of the first meeting. docs/nostr.md,
 * "The settings of a site".
 */

/** ALPHA or BETA, for a tester who has two of them. The main site says no name: to a listener it
 *  is the app, and Boost Me Buddy shares its note, so "other versions keep their own" is not true. */
const STAGE_NAME = SITE_STAGE?.toUpperCase();
export const useSiteState = () => useSyncExternalStore(subscribeSite, siteState, siteStateOnServer);

/** A setting that stays here, on a site where others do not. */
export const DEVICE_ONLY = SETTINGS_SITE ? 'this device only' : null;
export function DeviceOnly() {
  return DEVICE_ONLY && <span data-device-only className="text-[11px] normal-case tracking-normal text-muted whitespace-nowrap">{DEVICE_ONLY}</span>;
}

/** What is set up where, and when it last went out. */
export function SiteSettingsHead({ identity }: { identity: NostrIdentity }) {
  const { npub } = identity;
  // One text per state, so this draws again when the switch, the record or the signer changes.
  const key = useSyncExternalStore(subscribeNostrSettings, () => {
    const r = storage.siteSettings.get(npub);
    // What a "Don't post" boost kept here (`held`) waits too: SYNC NOW sends it.
    return JSON.stringify([siteOn(npub), siteSigner(npub), r.synced, r.wait.length + (r.held?.length ?? 0), siteSignerUntested(npub)]);
  }, () => 'null');
  const site = useSiteState();
  // "2 min ago" goes on while the screen is open.
  const [, tick] = useState(0);
  useEffect(() => { const t = window.setInterval(() => tick((n) => n + 1), 30_000); return () => window.clearInterval(t); }, []);
  if (!SETTINGS_SITE || key === 'null') return null;
  const [on, signer, synced, waits, untested] = JSON.parse(key) as [boolean, string, number, number, boolean];
  const when = synced ? `Last synced ${timeAgo(Math.floor(synced / 1000))}.` : 'Not synced on this device yet.';
  // Before the first sync everything here counts as it stands, so there is no count to give.
  const waiting = site.question || (!synced && !waits) ? '' : waits === 0 ? 'No change waits.' : waits === 1 ? '1 change waits.' : `${waits} changes wait.`;
  const again = signer === 'self' ? 'The app tries again.' : 'Press SYNC NOW to try again.';
  const trouble = site.question ? 'This device and your other devices have different settings. Choose which to use.'
    : site.trouble === 'relays' ? `Not all of your relays answered, so nothing was sent. ${again}`
      : site.trouble === 'refused' ? 'Your relays did not take the settings. Press SYNC NOW to try again.'
      : site.trouble === 'link' ? 'Your signer is not connected, so nothing was sent. Connect it, then press SYNC NOW.'
      : site.trouble === 'signer' ? 'Your signer did not answer or said no, so nothing was sent. Press SYNC NOW to try again.'
        : site.trouble === 'newer' ? 'A newer version of this app wrote the synced settings. Reload this page to read them.' : null;
  const how = signer === 'self' ? null
    : signer === 'stopped' ? 'Your signer no longer answers by itself, so changes wait for this button.'
      : untested ? 'Changes wait for this button. The first press tests your signer: one that answers by itself needs no button after that.'
        : 'Your signer asks you each time, so your changes, and the ones of your other devices, wait for this button.';
  return (
    <div data-site-settings={!on ? 'off' : site.question ? 'asks' : signer} className="py-3 pl-8 border-b border-bone/15">
      <p className="text-[11px] text-muted">
        {on
          ? STAGE_NAME ? `The same on your devices that use ${STAGE_NAME}. Other versions of the app keep their own.`
            : 'The same on every device where you sign in with this account.'
          : 'What you change here waits until you turn “My settings” on again.'}
      </p>
      {on && (
        <>
          {/* The time is outside the live region: it changes each minute, and that is no news. */}
          <p className="text-[11px] text-bone mt-2" data-site-status>
            {site.busy ? null : `${when} `}
            <span role="status">{site.testing ? 'Testing your signer. If it asks, approve it, and choose “always” if you can.' : site.busy ? 'Syncing…' : waiting}</span>
          </p>
          <div role="status">
            {trouble && !site.busy && <p className="text-[11px] text-nostr mt-1" data-site-trouble>{trouble}</p>}
          </div>
          <WaitsHere npub={npub} />
          {how && !site.question && <p className="text-[11px] text-muted mt-1">{how}</p>}
          <button
            type="button"
            // Not `disabled`: that would take the focus away in the middle.
            aria-disabled={site.busy}
            onClick={() => { if (site.busy) return; if (site.question) askAgain(); else void syncNow(identity); }}
            className="btn-ghost mt-2 min-h-11 px-4 aria-disabled:opacity-60"
          >
            {site.question ? 'CHOOSE' : site.busy ? 'SYNCING…' : 'SYNC NOW'}
          </button>
        </>
      )}
    </div>
  );
}

/** The record, the runner, and the streaming engine: at the start of the app its item comes last. */
const subscribeAll = (fn: () => void) => {
  const off = [subscribeNostrSettings(fn), subscribeSite(fn), subscribeStreaming(fn), useApp.subscribe(fn)];
  return () => off.forEach((f) => f());
};
const WAITS: Record<string, string> = { amount: 'streaming amount', name: 'name on streamed sats', wallet: 'wallet for boosts' };
/** `'amount name'` as words, with the verb and the end of the sentence that go with them. */
function waitWords(kinds: string) {
  const w = kinds.split(' ').map((k) => WAITS[k]);
  const many = w.length > 1;
  return { what: many ? `${w.slice(0, -1).join(', ')} and ${w[w.length - 1]}` : w[0], start: many ? 'start' : 'starts', old: kinds === 'amount' ? 'pays' : 'uses', ones: many ? 'old ones' : 'old one' };
}
/** What came from another device, and does not count here yet. */
function WaitsHere({ npub, ownAmount }: { npub: string; ownAmount?: boolean }) {
  const kinds = useSyncExternalStore(subscribeAll, () => waitsHere(npub), () => '');
  if (!kinds) return null;
  const w = waitWords(kinds);
  return <p className="text-[11px] text-bone mt-1" data-waits-here={kinds}>The new {ownAmount && kinds.startsWith('amount') ? 'default ' : ''}{w.what} {w.start} when you load the app again. Until then this device {w.old} the {w.ones}.</p>;
}

/** Beside a streaming amount: what another device does to it. Nothing where nothing syncs. */
export function AmountSyncs({ ownAmount }: { ownAmount: boolean }) {
  const syncs = useSyncExternalStore(subscribeNostrSettings, () => { const npub = storage.npub.get(); return !!npub && siteOn(npub); }, () => false);
  const { question } = useSiteState();
  return syncs && (
    <div className="mt-2" data-stream-syncs>
      <p className="text-[11px] text-muted">
        {question ? 'Another device has other settings. This device keeps what you see here until you choose in Settings, Nostr.'
          : ownAmount ? 'What you set for one show stays on this device. The name on streamed payments syncs.'
            : `The amounts, which of the two are on, and the name are the same on your other devices. Both amounts off stays on this device. A new amount from there starts when you load the app again; ${IS_ALPHA ? '“Anonymous” and “None” start' : '“Anonymous” starts'} at once.`}
      </p>
      <WaitsHere npub={storage.npub.get() ?? ''} ownAmount={ownAmount} />
    </div>
  );
}

/** "Keep my place" is on on the other devices, and this one cannot follow. */
export const usePlaceElsewhere = (npub: string) => useSyncExternalStore(subscribeNostrSettings, () => placeElsewhere(npub), () => false);

/** One row for two or more shows: the note knows a show by its id only. */
function rowsOf(differs: Differs[]): Differs[] {
  const list = (rows: Differs[], side: 'there' | 'here') => rows.slice(0, 4).map((r) => r[side]).join(', ') + (rows.length > 4 ? '…' : '');
  return [...new Set(differs.map((d) => d.label))].map((label) => {
    const rows = differs.filter((d) => d.label === label);
    return rows.length === 1 ? rows[0] : { ...rows[0], label: label.replace('a show', `${rows.length} shows`), there: list(rows, 'there'), here: list(rows, 'here') };
  });
}

/** Mounted once in app/layout.tsx: starts the sync, and asks at the first meeting. */
export function SiteSettings() {
  useEffect(startSiteSettings, []);
  const { question } = useSiteState();
  const wanted = !!question?.open;
  const pressed = !!question?.pressed;
  const [free, setFree] = useState(false);
  // Never over another dialog, and not right after one: a dialog that closed takes its step back
  // in the browser history a moment later, and that step would close this window too.
  useEffect(() => {
    if (!wanted) { setFree(false); return; }
    if (free) return;
    // CHOOSE is a press: its window comes at once.
    if (pressed && !otherDialogOpen()) { setFree(true); return; }
    let clear = 0;
    // `flushSync`: the "What's new" card looks for a dialog on its own timer, maybe in this same moment.
    const t = window.setInterval(() => { clear = otherDialogOpen() ? 0 : clear + 1; if (clear >= 3) flushSync(() => setFree(true)); }, 400);
    return () => window.clearInterval(t);
  }, [wanted, free, pressed]);
  const later = useSyncExternalStore(subscribeAll, wouldWait, () => '');
  // It opens by itself, so a tap that was meant for the page answers nothing.
  const arm = usePayArm(undefined, wanted && free);
  if (!question || !wanted || !free) return null;
  const rows = rowsOf(question.differs);
  const what = question.amounts ? 'amount' : 'settings';
  const w = waitWords(later);
  const asks = siteSigner(storage.npub.get() ?? '') !== 'self';
  return (
    <ModalShell onClose={() => answerMeeting(null)} label="Two devices, different settings" className="w-full max-w-md p-5" closeButton>
      <div data-site-meeting>
        <h2 className="font-display text-2xl leading-tight pr-10">Your devices have different settings</h2>
        <p className="text-sm text-bone/90 mt-2">
          {question.amounts
            ? 'This device streams sats. Which amount do you want to pay on all of your devices?'
            : `Your settings${STAGE_NAME ? ` of ${STAGE_NAME}` : ''} now sync. Which ones do you want on all of your devices?`}
        </p>
        {/* Not a table: at a large text size the two values go under each other, and stay whole. */}
        <ul className="mt-4 border-t border-bone/15 text-sm">
          {rows.map((d) => (
            <li key={d.name} data-differs={d.name} className="border-b border-bone/15 py-2">
              <p className="text-muted">{d.label}</p>
              <dl className="flex flex-wrap gap-x-4 gap-y-1 mt-0.5">
                {[['Other device', d.there], ['This device', d.here]].map(([where, v]) => (
                  <div key={where} className="flex-1 basis-32 min-w-0">
                    <dt className="text-[11px] text-muted">{where}</dt>
                    <dd className="[overflow-wrap:anywhere]">{v}</dd>
                  </div>
                ))}
              </dl>
            </li>
          ))}
        </ul>
        {later && (
          <p className="text-sm text-bone/90 mt-4" data-site-later>
            An item is open here. So the other device&apos;s {w.what} {w.start} when you load the app again, and until then this device {w.old} its {w.ones}.
          </p>
        )}
        <div className="flex flex-col gap-3 mt-5">
          <button type="button" aria-disabled={!arm.armed} onClick={(e) => { if (arm.allows(e)) answerMeeting('there'); }} className="btn-bolt w-full min-h-11">Use the other device&apos;s {what}</button>
          <button type="button" aria-disabled={!arm.armed} onClick={(e) => { if (arm.allows(e)) answerMeeting('here'); }} className="btn-ghost w-full min-h-11">Keep this device&apos;s {what}</button>
        </div>
        <p className="text-[11px] text-muted mt-3">
          {asks && 'Your signer may ask you to approve this. '}
          Close this window to change nothing. The app asks again later.
        </p>
      </div>
    </ModalShell>
  );
}
