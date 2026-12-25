'use client';
import { useEffect, useState, useSyncExternalStore } from 'react';
import type { NostrIdentity } from '@/lib/nostr';
import { answerMeeting, askAgain, placeElsewhere, siteOn, siteSigner, siteState, siteStateOnServer, startSiteSettings, subscribeSite, syncNow } from '@/lib/nostr/site-settings-run';
import { SETTINGS_SITE } from '@/lib/beta';
import { timeAgo } from '@/lib/format';
import { storage, subscribeNostrSettings } from '@/lib/storage';
import { ModalShell } from '../modal-shell';
import { otherDialogOpen } from '../whats-new';

/**
 * The settings of this site on every device (alpha only, lib/nostr/site-settings-run.ts): the
 * lines at the top of "Nostr settings", and the window of the first meeting. docs/nostr.md,
 * "The settings of a site".
 */

const SITE_NAME = (SETTINGS_SITE ?? '').toUpperCase();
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
    return JSON.stringify([siteOn(npub), siteSigner(npub), r.synced, r.wait.length]);
  }, () => 'null');
  const site = useSiteState();
  // "2 min ago" goes on while the screen is open.
  const [, tick] = useState(0);
  useEffect(() => { const t = window.setInterval(() => tick((n) => n + 1), 30_000); return () => window.clearInterval(t); }, []);
  if (!SETTINGS_SITE || key === 'null') return null;
  const [on, signer, synced, waits] = JSON.parse(key) as [boolean, string, number, number];
  const when = synced ? `Last synced ${timeAgo(Math.floor(synced / 1000))}.` : 'Not synced on this device yet.';
  const waiting = waits === 0 ? 'No change waits.' : waits === 1 ? '1 change waits.' : `${waits} changes wait.`;
  const trouble = site.question ? 'This device and your other devices have different settings. Choose which to use.'
    : site.trouble === 'relays' ? 'Not all of your relays answered, so nothing was sent. The app tries again.'
      : site.trouble === 'signer' ? 'Your signer did not answer or said no, so nothing was sent.'
        : site.trouble === 'newer' ? 'A newer version of this app wrote the synced settings. Reload this page to read them.' : null;
  const how = signer === 'self' ? null
    : signer === 'stopped' ? 'Your signer no longer answers by itself, so changes wait for this button.'
      : 'Changes wait for this button, unless your signer answers by itself.';
  return (
    <div data-site-settings={!on ? 'off' : site.question ? 'asks' : signer} className="border border-bone/20 rounded-lg p-3 mb-3">
      <p className="text-sm">These are the settings of {SITE_NAME}.</p>
      <p className="text-[11px] text-muted mt-1">
        {on
          ? `They are the same on every device where you use ${SITE_NAME} with “App settings” on. The other versions of the app keep their own. “This device only” marks what does not sync.`
          : '“App settings” is off on this device, so nothing syncs. What you change here stays here.'}
      </p>
      {on && (
        <>
          <p role="status" className="text-[11px] text-bone mt-2" data-site-status>
            {site.busy ? 'Syncing…' : `${when} ${waiting}`}
          </p>
          {trouble && <p className="text-[11px] text-nostr mt-1" data-site-trouble>{trouble}</p>}
          {how && !site.question && <p className="text-[11px] text-muted mt-1">{how}</p>}
          <button
            type="button"
            disabled={site.busy}
            onClick={() => (site.question ? askAgain() : void syncNow(identity))}
            className="btn-ghost text-xs mt-2 min-h-11 px-4"
          >
            {site.question ? 'CHOOSE' : site.busy ? 'SYNCING…' : 'SYNC NOW'}
          </button>
        </>
      )}
    </div>
  );
}

/** "Keep my place" is on on the other devices, and this one cannot follow. */
export const usePlaceElsewhere = (npub: string) => useSyncExternalStore(subscribeNostrSettings, () => placeElsewhere(npub), () => false);

/** Mounted once in app/layout.tsx: starts the sync, and asks at the first meeting. */
export function SiteSettings() {
  useEffect(startSiteSettings, []);
  const { question } = useSiteState();
  const wanted = !!question?.open;
  const [free, setFree] = useState(false);
  // Never over another dialog: it waits until that one closes.
  useEffect(() => {
    if (!wanted) { setFree(false); return; }
    if (free) return;
    if (!otherDialogOpen()) { setFree(true); return; }
    const t = window.setInterval(() => { if (!otherDialogOpen()) setFree(true); }, 1000);
    return () => window.clearInterval(t);
  }, [wanted, free]);
  if (!question || !wanted || !free) return null;
  const { differs } = question;
  return (
    <ModalShell onClose={() => answerMeeting(null)} label="Two devices, different settings" className="w-full max-w-md p-5" closeButton>
      <div data-site-meeting>
        <h2 className="font-display text-2xl leading-tight pr-10">Your devices have different settings</h2>
        <p className="text-sm text-bone/90 mt-2">
          Your settings of {SITE_NAME} now sync. Which ones do you want on all of your devices?
        </p>
        <table className="w-full text-sm mt-4">
          <thead>
            <tr className="text-[11px] uppercase tracking-widest text-muted text-left">
              <th scope="col" className="font-normal pb-1"><span className="sr-only">Setting</span></th>
              <th scope="col" className="font-normal pb-1 px-2">Other device</th>
              <th scope="col" className="font-normal pb-1">This device</th>
            </tr>
          </thead>
          <tbody>
            {differs.map((d) => (
              <tr key={d.name} data-differs={d.name} className="border-t border-bone/15 align-top">
                <th scope="row" className="font-normal text-left text-muted py-2">{d.label}</th>
                <td className="py-2 px-2 break-words">{d.there}</td>
                <td className="py-2 break-words">{d.here}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="flex flex-col gap-3 mt-5">
          <button type="button" onClick={() => answerMeeting('there')} className="btn-bolt w-full min-h-11">Use the other device&apos;s settings</button>
          <button type="button" onClick={() => answerMeeting('here')} className="btn-ghost w-full min-h-11">Keep this device&apos;s settings</button>
        </div>
        <p className="text-[11px] text-muted mt-3">
          Close this window to change nothing. The app asks again later.
        </p>
      </div>
    </ModalShell>
  );
}
