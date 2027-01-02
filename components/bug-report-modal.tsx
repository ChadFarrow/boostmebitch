'use client';
import { useState } from 'react';
import { ModalShell } from './modal-shell';
import { availableRails } from './rail-picker';
import { useApp } from '@/lib/store';
import { storage } from '@/lib/storage';
import { pickRail } from '@/lib/v4v/boost';
import { BRAND } from '@/lib/brand';
import { reportSite } from '@/lib/beta';
import { BUILD_ID } from '@/lib/build-id';
import { shortNpub } from '@/lib/nostr/profile-metadata';
import { playbackLogLines } from '@/lib/playback-log';
import {
  APP_INFO_KEYS,
  coarseBrowser,
  MAX_ANSWER_CHARS,
  reportPath,
  secretInReport,
  senderFromProfile,
  type AppInfo,
} from '@/lib/bug-report';

// One box for what happened, the app snapshot that goes with it, and SEND: it
// POSTs to /api/bug-report, which files the GitHub issue. Two more questions
// and a name box stood here until 2027-01-01 (Chad: "3 or 4 boxes that are
// overkill"); do not add a box back. Opened from both header menus
// (<AuthControl> signed out, <AccountMenu> signed in), each rendering it
// OUTSIDE its `open &&` block so it survives the menu closing, and from
// Settings › Help.
//
// Nothing here is persisted: a half-typed report is lost on close.
//
// "Include my Nostr name" is there only when signed in, and OFF at open: a name
// or an npub reaches the public issue only when the person ticks it. It reads
// the identity the app already holds (npub plus the loaded profile name); it
// starts no relay fetch of its own.

// The snapshot is taken ONCE, when the modal opens — the state the user saw
// the bug in, not the state after they typed for a minute. Every value is on
// the allowlist in lib/bug-report.ts; no npub, key, connection string, balance
// or URL query/fragment, and nothing about what the person listens to.
function takeSnapshot(): AppInfo {
  const s = useApp.getState();
  const rails = availableRails();
  const rail = pickRail();
  const cur = s.current;
  return {
    site: reportSite(BRAND.domain),
    build: BUILD_ID,
    page: reportPath(window.location.pathname),
    installedApp: window.matchMedia?.('(display-mode: standalone)').matches ? 'yes' : 'no',
    online: navigator.onLine ? 'yes' : 'no',
    viewport: `${window.innerWidth}×${window.innerHeight}`,
    browser: coarseBrowser(navigator.userAgent),
    signedIn: s.identity ? 'yes' : 'no',
    wallets: rails.length ? rails.join(', ') : 'none',
    boostRail: rail ? `${rail}${storage.railPref.get() ? ' (chosen)' : ''}` : undefined,
    streaming: storage.streaming.isOn() ? 'on' : 'off',
    favoritesSync: s.favoritesSync,
    medium: cur?.podcast.medium,
    playback: cur ? (s.isPlaying ? 'playing' : 'paused') : undefined,
    live: cur?.episode.liveStatus,
  };
}

type Status =
  | { kind: 'editing' }
  | { kind: 'sending' }
  | { kind: 'sent'; number: number | null }
  | { kind: 'failed'; message: string };

export function BugReportModal({ onClose }: { onClose: () => void }) {
  const [happened, setHappened] = useState('');
  const identity = useApp((s) => s.identity);
  const [includeName, setIncludeName] = useState(false);
  const [info] = useState<AppInfo>(takeSnapshot);
  // Read at open for the snapshot's reason. It is under the same checkbox: it
  // says what was playing and when, which is app info.
  const [log] = useState<string[]>(playbackLogLines);
  // On by default, because it is what makes most reports fixable; the user
  // can still send the text alone. Off sends NO snapshot at all.
  const [includeInfo, setIncludeInfo] = useState(true);
  const [status, setStatus] = useState<Status>({ kind: 'editing' });
  // The cursor starts in the box where a keyboard is on the desk. On a phone
  // the first tap brings the keyboard up: whether iOS keeps the window's title
  // on the screen when it opens by itself was never seen on a real one.
  const [startInBox] = useState(() => window.matchMedia?.('(hover: hover) and (pointer: fine)').matches ?? false);

  // `display_name || name`, as the boost modal reads it. The line under
  // the checkbox shows it with the npub shortened; SEND sends the npub whole.
  // A name that looks like a key is left out there (`senderFromProfile`).
  const sender = identity
    ? senderFromProfile(identity.npub, identity.profile?.display_name || identity.profile?.name)
    : '';

  // The refusal is RENDERED, never silent: a user told nothing retypes the key.
  const secret = secretInReport(happened);
  const empty = !happened.trim();
  const sending = status.kind === 'sending';
  const blocked = secret !== null || empty || sending;

  async function onSend() {
    if (blocked) return;
    setStatus({ kind: 'sending' });
    try {
      const res = await fetch('/api/bug-report', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          answers: { happened },
          info: includeInfo ? info : {},
          log: includeInfo ? log : [],
          sender: includeName ? sender : '',
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { number?: number | null; error?: string };
      if (!res.ok) {
        // A 400 names what is wrong with the report; anything else is ours,
        // and the typed text is still in the form for a retry.
        const message = res.status === 429
          ? 'Too many reports from this network. Try again in a minute.'
          : res.status === 400 && data.error
            ? `The report was refused: ${data.error}.`
            : res.status === 503
              ? 'Bug reports are not set up on this site yet.'
              : 'The report did not send. Try again later.';
        setStatus({ kind: 'failed', message });
        return;
      }
      setStatus({ kind: 'sent', number: data.number ?? null });
    } catch {
      // The browser's own words here are "Load failed", which tell nobody what to do.
      setStatus({ kind: 'failed', message: 'The report did not send. Check your connection and try again.' });
    }
  }

  if (status.kind === 'sent') {
    return (
      <ModalShell onClose={onClose} label="Report sent" closeButton className="w-full max-w-md p-5">
        <h2 className="font-display text-xl mb-2">Thank you</h2>
        <p className="text-sm text-bone/80 leading-relaxed">
          Your report is sent{status.number ? ` (#${status.number})` : ''}. We read every one.
        </p>
        <div className="flex justify-end mt-5">
          <button type="button" onClick={onClose} className="btn">Done</button>
        </div>
      </ModalShell>
    );
  }

  return (
    <ModalShell
      onClose={onClose}
      label="Report a bug"
      closeButton
      aboveKeyboard
      dismissable={!sending}
      // The sticky foot must not cover the line the caret is on.
      className="w-full max-w-md scroll-pb-24"
    >
      <div className="p-5 pb-1">
        {/* `pr-6`: at 200% text the title wraps beside the ×, not under it. */}
        <h2 className="font-display text-xl mb-2 pr-6">Report a bug</h2>
        <p id="bug-report-public" className="text-sm text-bone/80 leading-relaxed">
          Reports are <strong>public</strong>, so leave out keys and anything private.
        </p>

        <label className="block mt-4">
          <span className="block text-xs font-mono uppercase tracking-wide text-muted mb-1">What happened?</span>
          <textarea
            className="input resize-y"
            rows={3}
            maxLength={MAX_ANSWER_CHARS}
            value={happened}
            placeholder="I pressed BOOST and…"
            autoFocus={startInBox}
            disabled={sending}
            onChange={(e) => setHappened(e.target.value)}
            aria-describedby="bug-report-public"
          />
        </label>

        {/* Right under the box that holds the text it refuses. */}
        {secret && (
          <p role="alert" className="mt-2 text-sm text-nostr">
            {secret === 'nsec'
              ? 'That looks like a Nostr secret key. Remove it: reports are public.'
              : secret === 'hex'
                ? 'That looks like a hex secret key. Remove it: reports are public. For a note or a profile, paste its note1… or npub1… form instead.'
                : secret === 'mnemonic'
                  ? 'That looks like a wallet seed phrase. Remove it: reports are public.'
                  : 'That looks like a wallet connection string. Remove it: reports are public.'}
          </p>
        )}

        <label className="mt-3 flex items-start gap-2 text-sm cursor-pointer min-h-11">
          <input
            type="checkbox"
            className="mt-1 accent-bolt"
            checked={includeInfo}
            disabled={sending}
            onChange={(e) => setIncludeInfo(e.target.checked)}
          />
          <span>
            Include app info
            <span className="block text-[11px] text-muted">
              Your device, sign-in, wallet type, recent playback and payments. No keys or balances.
            </span>
          </span>
        </label>

        <details className={`text-xs ${includeInfo ? '' : 'opacity-40'}`}>
          <summary className="btn-inline text-muted cursor-pointer py-1 min-h-6">
            {includeInfo ? 'See the app info we send' : 'App info (not sent)'}
          </summary>
          <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 font-mono text-[11px]">
            {APP_INFO_KEYS.filter(([k]) => info[k]).map(([k, label]) => (
              <div key={k} className="contents">
                <dt className="text-muted">{label}</dt>
                <dd className="text-bone/80 break-all">{info[k]}</dd>
              </div>
            ))}
          </dl>
          {log.length > 0 && (
            <>
              <p className="mt-3 text-muted">Playback and payment log, {log.length} events (UTC)</p>
              <pre className="mt-1 max-h-40 overflow-auto overscroll-contain whitespace-pre font-mono text-[11px] text-bone/80">
                {log.join('\n')}
              </pre>
            </>
          )}
        </details>

        {identity && (
          <label className="mt-3 flex items-start gap-2 text-sm cursor-pointer min-h-11">
            <input
              type="checkbox"
              className="mt-1 accent-bolt"
              data-include-name
              checked={includeName}
              disabled={sending}
              onChange={(e) => setIncludeName(e.target.checked)}
            />
            <span className="min-w-0">
              Include my Nostr name, so we can tell you when it&apos;s fixed
              <span className="block text-[11px] text-muted [overflow-wrap:anywhere]">
                {/* A named npub makes the app info facts about that person. */}
                Public too{includeInfo ? ', next to the app info' : ''}: {sender.replace(identity.npub, shortNpub(identity.npub))}
              </span>
            </span>
          </label>
        )}
      </div>

      {/* A direct child of the card, and sticky: on a phone with the keyboard
          up, the box and SEND are both on the screen (`aboveKeyboard`). Its
          space is px and its buttons compact, so at 200% text it stays one row
          and does not cover the box. */}
      <div data-report-foot className="sticky bottom-0 bg-ink px-[20px] pt-[12px] pb-[20px]">
        {status.kind === 'failed' && (
          <p role="alert" className="mb-3 text-sm text-nostr">{status.message}</p>
        )}
        <div className="flex flex-wrap justify-end gap-[8px]">
          <button type="button" onClick={onClose} disabled={sending} className="btn-ghost btn-compact min-h-[44px]">
            Cancel
          </button>
          <button type="button" onClick={onSend} disabled={blocked} className="btn btn-compact min-h-[44px] disabled:opacity-40">
            {sending ? 'Sending…' : 'Send'}
          </button>
        </div>
      </div>
    </ModalShell>
  );
}
