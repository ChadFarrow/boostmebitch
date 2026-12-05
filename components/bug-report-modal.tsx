'use client';
import { useMemo, useState } from 'react';
import { ModalShell } from './modal-shell';
import { availableRails } from './rail-picker';
import { useApp } from '@/lib/store';
import { storage } from '@/lib/storage';
import { pickRail } from '@/lib/v4v/boost';
import { BRAND } from '@/lib/brand';
import { reportSite } from '@/lib/beta';
import { BUILD_ID } from '@/lib/build-id';
import { getErrorMessage } from '@/lib/util';
import { playbackLogLines } from '@/lib/playback-log';
import {
  APP_INFO_KEYS,
  cleanSender,
  coarseBrowser,
  MAX_ANSWER_CHARS,
  MAX_SENDER_CHARS,
  reportPath,
  secretInReport,
  senderFromProfile,
  type AppInfo,
  type BugReportAnswers,
} from '@/lib/bug-report';

// Asks three questions, shows the app snapshot that goes with them, and POSTs
// both to /api/bug-report, which files the GitHub issue. Opened from both
// header menus (<AuthControl> signed out, <AccountMenu> signed in), each
// rendering it OUTSIDE its `open &&` block so it survives the menu closing.
//
// Nothing here is persisted: a half-typed report is lost on close.
//
// "Who sent it" is optional and EMPTY at open, signed in or not: a name or an
// npub reaches the public issue only when the person types it or presses "Use
// my Nostr profile". The button reads the identity the app already holds (npub
// plus the loaded profile name); it starts no relay fetch of its own.

const FIELDS: { key: keyof BugReportAnswers; label: string; placeholder: string }[] = [
  { key: 'happened', label: 'What happened?', placeholder: 'I pressed BOOST and…' },
  { key: 'expected', label: 'What did you expect?', placeholder: 'The boost to send.' },
  { key: 'steps', label: 'Steps to reproduce', placeholder: '1. Open a show\n2. …' },
];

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
  const [answers, setAnswers] = useState<BugReportAnswers>({ happened: '', expected: '', steps: '' });
  const [sender, setSender] = useState('');
  const identity = useApp((s) => s.identity);
  const [info] = useState<AppInfo>(takeSnapshot);
  // Read at open for the snapshot's reason. It is under the same checkbox: it
  // says what was playing and when, which is app info.
  const [log] = useState<string[]>(playbackLogLines);
  // On by default, because it is what makes most reports fixable; the user
  // can still send the text alone. Off sends NO snapshot at all.
  const [includeInfo, setIncludeInfo] = useState(true);
  const [status, setStatus] = useState<Status>({ kind: 'editing' });

  // The refusal is RENDERED, never silent: a user told nothing retypes the key.
  // The name box is typed text too: an nsec pasted in place of an npub is
  // refused like one in an answer.
  // It is tested as the route will see it, cleaned: a zero-width character
  // inside an nsec splits it here and is deleted there.
  const secret = useMemo(
    () => secretInReport(`${answers.happened}\n${answers.expected}\n${answers.steps}\n${cleanSender(sender)}`),
    [answers, sender],
  );
  const empty = !answers.happened.trim();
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
          answers,
          info: includeInfo ? info : {},
          log: includeInfo ? log : [],
          sender: cleanSender(sender),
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
    } catch (e) {
      setStatus({ kind: 'failed', message: getErrorMessage(e, 'The report did not send.') });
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
      dismissable={!sending}
      className="w-full max-w-md p-5"
    >
      <h2 className="font-display text-xl mb-2">Report a bug</h2>
      <p className="text-sm text-bone/80 leading-relaxed">
        Reports are <strong>public</strong>. Do not include keys, wallet strings or anything private.
      </p>

      <div className="mt-4 space-y-3">
        {FIELDS.map((f) => (
          <label key={f.key} className="block">
            <span className="block text-xs font-mono uppercase tracking-wide text-muted mb-1">{f.label}</span>
            <textarea
              className="input resize-y"
              rows={f.key === 'happened' ? 3 : 2}
              maxLength={MAX_ANSWER_CHARS}
              value={answers[f.key]}
              placeholder={f.placeholder}
              disabled={sending}
              onChange={(e) => setAnswers((a) => ({ ...a, [f.key]: e.target.value }))}
            />
          </label>
        ))}
      </div>

      <div className="mt-3">
        <label className="block">
          <span className="block text-xs font-mono uppercase tracking-wide text-muted mb-1">
            Your name or npub (optional)
          </span>
          <input
            type="text"
            className="input"
            maxLength={MAX_SENDER_CHARS}
            value={sender}
            placeholder="So we can tell you when it is fixed"
            autoComplete="off"
            spellCheck={false}
            disabled={sending}
            onChange={(e) => setSender(e.target.value)}
            aria-describedby="bug-report-sender-note"
          />
        </label>
        <p id="bug-report-sender-note" className="mt-1 text-[11px] text-muted">
          This is public too: GitHub shows it with your report and any app info you send.
        </p>
        {identity && (
          <button
            type="button"
            className="btn-mini mt-2 min-h-6"
            disabled={sending}
            onClick={() => {
              // Read at press time, so a profile that loaded after the modal
              // opened is used. `display_name || name`, as the boost modal reads it.
              const id = useApp.getState().identity;
              if (!id) return;
              setSender(senderFromProfile(id.npub, id.profile?.display_name || id.profile?.name));
            }}
          >
            Use my Nostr profile
          </button>
        )}
      </div>

      <label className="mt-4 flex items-start gap-2 text-sm cursor-pointer min-h-6">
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
            Super helpful: it shows us your device, sign-in and wallet type, what was playing, and
            a log of recent playback events. No keys, wallet strings or balances.
          </span>
        </span>
      </label>

      <details className={`mt-2 text-xs ${includeInfo ? '' : 'opacity-40'}`}>
        <summary className="btn-inline text-muted cursor-pointer">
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

      {secret && (
        <p role="alert" className="mt-3 text-sm text-nostr">
          {secret === 'nsec'
            ? 'That looks like a Nostr secret key. Remove it: reports are public.'
            : secret === 'hex'
              ? 'That looks like a hex secret key. Remove it: reports are public. For a note or a profile, paste its note1… or npub1… form instead.'
              : secret === 'mnemonic'
                ? 'That looks like a wallet seed phrase. Remove it: reports are public.'
                : 'That looks like a wallet connection string. Remove it: reports are public.'}
        </p>
      )}
      {status.kind === 'failed' && (
        <p role="alert" className="mt-3 text-sm text-nostr">{status.message}</p>
      )}

      <div className="flex flex-wrap justify-end gap-2 mt-5">
        {/* Cancel first: the focus trap lands on the first focusable. */}
        <button type="button" onClick={onClose} disabled={sending} className="btn-ghost">
          Cancel
        </button>
        <button type="button" onClick={onSend} disabled={blocked} className="btn disabled:opacity-40">
          {sending ? 'Sending…' : 'Send report'}
        </button>
      </div>
    </ModalShell>
  );
}
